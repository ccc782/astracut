// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// Apply a rough-cut plan to a real Concat project over MCP. Every call is
// an engine tool: project.create/open, media.import, clip.add, clip.trim,
// clips.move, captions.add, project.save, preview.frame, export.start/wait.
// The result is a normal Concat project the human can keep editing.

import path from 'node:path';
import { McpClient } from './mcp.mjs';

const round3 = (n) => Math.round(Number(n) * 1000) / 1000;
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

function clipIdOf(addResult, mediaId, start) {
  if (addResult?.createdId) return addResult.createdId;
  const clips = addResult?.timeline?.clips || [];
  const hit = clips.find((c) => c.media === mediaId && Math.abs(Number(c.start) - start) < 0.002);
  return hit?.id;
}

export function buildCaptions(analysis, plan, { max = 300, corrections = null } = {}) {
  const cues = [];
  const asr = analysis?.asr?.segments || [];
  // Corrected spelling wins over the raw transcript, but only where the
  // correction was accepted; otherwise the subtitle keeps what was heard.
  const correctedByStart = new Map();
  for (const c of corrections?.segments || []) {
    correctedByStart.set(Math.round(Number(c.start) * 100), c.corrected || c.original);
  }
  for (const seg of plan.segments) {
    const from = Number(seg.sourceStart);
    const to = Number(seg.sourceEnd);
    const base = Number(seg.timelineStart);
    for (const part of asr) {
      const start = Math.max(Number(part.start), from);
      const end = Math.min(Number(part.end), to);
      if (end - start < 0.12) continue;
      let text = String(correctedByStart.get(Math.round(Number(part.start) * 100)) || part.text || '').trim();
      // A trimmed segment cuts through an ASR line. Showing the whole line
      // would put words on screen that the cut removed from the audio, so the
      // subtitle is clipped to the words that survived the trim.
      if ((start > Number(part.start) + 0.01 || end < Number(part.end) - 0.01) && Array.isArray(part.words) && part.words.length) {
        const clipped = sliceByWords(part, start, end, text);
        if (clipped) text = clipped;
      }
      if (!text) continue;
      cues.push({
        start: round3(base + (start - from)),
        end: round3(base + (end - from)),
        text,
      });
    }
  }
  cues.sort((a, b) => a.start - b.start);
  for (let i = 1; i < cues.length; i += 1) {
    if (cues[i].start < cues[i - 1].end) cues[i - 1].end = round3(Math.max(cues[i - 1].start + 0.05, cues[i].start - 0.01));
  }
  // Whisper occasionally repeats a line across two segments. Two identical
  // captions stacked on the same frame look like a rendering bug, so merge
  // neighbours that say the same thing; then drop pure number lists.
  const merged = [];
  for (const cue of cues) {
    const prev = merged[merged.length - 1];
    if (prev && cue.text === prev.text && cue.start <= prev.end + 0.25) {
      prev.end = Math.max(prev.end, cue.end);
      continue;
    }
    merged.push({ ...cue });
  }
  return merged
    .filter((cue) => cue.end > cue.start + 0.05)
    .filter((cue) => !/^[\d\s.,，、:：;；%+\-]+$/.test(cue.text))
    .slice(0, max);
}

/**
 * Slice a transcript line to the words inside [start, end].
 *
 * The corrected text may differ from the raw words by a homophone fix, so the
 * character offsets are scaled when the lengths disagree. Word timestamps are
 * the authority for what was actually spoken inside the window.
 */
function sliceByWords(part, start, end, text) {
  const words = part.words || [];
  let raw = '';
  const spans = [];
  for (const w of words) {
    const t = String(w.word || '');
    if (!t) continue;
    spans.push({ s: raw.length, e: raw.length + t.length, ws: Number(w.start), we: Number(w.end) });
    raw += t;
  }
  if (!spans.length) return null;
  const first = spans.find((sp) => sp.we > start + 0.02);
  let last = null;
  for (const sp of spans) if (sp.ws < end - 0.02) last = sp;
  if (!first || !last || last.e <= first.s) return null;
  let s = first.s;
  let e = last.e;
  if (text.length !== raw.length) {
    const ratio = text.length / raw.length;
    s = Math.round(s * ratio);
    e = Math.round(e * ratio);
  }
  return text.slice(s, e).trim() || null;
}

export async function applyPlan({
  plan,
  projectPath,
  create = null,
  concatExe,
  captions = false,
  analysis = null,
  corrections = null,
  replace = false,
  previewPath = null,
  exportPath = null,
  exportCodec = 'h264',
  exportCrf = 20,
  exportPreset = 'medium',
  onProgress = null,
}) {
  if (!concatExe) throw new Error('缺少 Concat 可执行文件路径');
  const mcp = await McpClient.start(concatExe);
  try {
    let pathToUse = projectPath;
    if (create) {
      const canvas = create.video || { width: 1920, height: 1080, rateNum: 30, rateDen: 1 };
      const made = await mcp.callTool('project_create', {
        location: create.location,
        name: create.name,
        video: canvas,
      });
      pathToUse = made?.path || made?.project?.path || path.join(create.location, create.name);
      onProgress?.({ phase: 'project', percent: 100, message: `已创建工程 ${pathToUse}` });
    }
    await mcp.callTool('project_open', { path: pathToUse });
    await mcp.callTool('media_import', { path: pathToUse, file: plan.mediaPath });
    let state = await mcp.callTool('timeline_read', { path: pathToUse });
    const media = (state.media || []).find((m) => samePath(m.path, plan.mediaPath));
    if (!media) throw new Error(`素材没有进入素材池: ${plan.mediaPath}`);
    const mediaDuration = Number(media.duration) || Number(plan.mediaDuration);
    const lanes = state.timeline?.tracks || [];
    if (!lanes.length) throw new Error('工程没有轨道');
    // Pick the lane the cut lives on, not "whatever is first". After a run
    // that added captions, the first lane can be a caption layer, and clips
    // written there render as subtitles instead of picture.
    const isCaptionLane = (lane) => Boolean(lane?.captions) || lane?.order === 'y';
    const previousClips = state.timeline?.clips || [];
    const usedLane = previousClips.find((c) => !isCaptionLane(lanes.find((l) => l.id === c.track)))?.track;
    const trackId =
      (usedLane && lanes.some((l) => l.id === usedLane) && usedLane) ||
      lanes.find((l) => l.order === 'v')?.id ||
      lanes.find((l) => !isCaptionLane(l))?.id ||
      lanes[0].id;

    if (replace) {
      // Clear every lane, not just the one being written: a previous run may
      // have left its cut on another lane, and a stale lane would be exported
      // on top of the new one.
      const existing = state.timeline?.clips || [];
      if (existing.length) {
        await mcp.callTool('clips_remove', { path: pathToUse, clipIds: existing.map((c) => c.id), ripple: false });
        state = await mcp.callTool('timeline_read', { path: pathToUse });
      }
    }

    const applied = [];
    for (const seg of plan.segments) {
      const start = round3(seg.timelineStart);
      const sourceStart = Math.max(0, Number(seg.sourceStart) || 0);
      const want = Math.max(0.05, Number(seg.duration) || (Number(seg.sourceEnd) - sourceStart));
      const add = await mcp.callTool('clip_add', { path: pathToUse, mediaId: media.id, trackId, start });
      const clipId = clipIdOf(add, media.id, start);
      if (!clipId) throw new Error('clip_add 没有返回片段 id');
      if (sourceStart > 0.001) {
        await mcp.callTool('clip_trim', { path: pathToUse, clipId, edge: 'start', delta: sourceStart, ripple: false });
      }
      const tail = (mediaDuration - sourceStart) - want;
      if (tail > 0.001) {
        await mcp.callTool('clip_trim', { path: pathToUse, clipId, edge: 'end', delta: -tail, ripple: false });
      }
      if (sourceStart > 0.001) {
        await mcp.callTool('clips_move', { path: pathToUse, moves: [{ clipId, start }] });
      }
      applied.push({ index: seg.index, clipId, start, duration: want, sourceStart, sourceEnd: round3(sourceStart + want) });
      onProgress?.({
        phase: 'apply',
        percent: Math.round((applied.length / plan.segments.length) * 100),
        message: `片段 ${applied.length}/${plan.segments.length} 已落在时间线`,
      });
    }

    let captionCount = 0;
    if (captions) {
    const cues = buildCaptions(analysis || plan.analysis || {}, plan, { corrections });
      if (cues.length) {
        await mcp.callTool('captions_add', { path: pathToUse, captions: cues, offsetY: 0.35 });
        captionCount = cues.length;
        onProgress?.({ phase: 'captions', percent: 100, message: `字幕 ${cues.length} 条` });
      }
    }

    await mcp.callTool('project_save', { path: pathToUse });
    state = await mcp.callTool('timeline_read', { path: pathToUse });
    const duration = Number(state.timeline?.duration) || 0;
    const clips = state.timeline?.clips?.length || 0;

    let preview = null;
    if (previewPath) {
      const at = plan.segments.length ? plan.segments[0].timelineStart + Math.min(2, plan.segments[0].duration / 2) : 0.5;
      await mcp.callTool('preview_frame', { path: pathToUse, time: round3(at), output: previewPath });
      preview = { path: previewPath, time: round3(at) };
      onProgress?.({ phase: 'preview', percent: 100, message: `预览帧 ${previewPath}` });
    }

    let exported = null;
    if (exportPath) {
      const started = await mcp.callTool('export_start', {
        path: pathToUse,
        output: exportPath,
        codec: exportCodec,
        crf: exportCrf,
        preset: exportPreset,
      });
      const job = started?.job || started?.id;
      if (!job) throw new Error('export_start 没有返回任务名');
      onProgress?.({ phase: 'export', percent: 0, message: `导出任务 ${job}` });
      exported = await mcp.callTool('export_wait', { job, timeoutSeconds: 600 }, 660_000);
      onProgress?.({ phase: 'export', percent: 100, message: `导出结束: ${exported?.state || 'done'}` });
    }

    return {
      projectPath: pathToUse,
      mediaId: media.id,
      trackId,
      clips,
      duration,
      applied,
      captionCount,
      preview,
      exported,
    };
  } finally {
    mcp.close();
  }
}
