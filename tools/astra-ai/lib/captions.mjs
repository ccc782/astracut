// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// Caption corrections, with a decision trail.
//
// The ASR text is never overwritten. A correction is a proposal: the original
// stays in `corrections.json`, the proposal is recorded with a confidence and
// a reason, and only an accepted one reaches the subtitles. Accepting a
// proposal writes real captions into the Concat project (native
// `captions_add`), never into a sidecar file.
//
// Concat's document layer has an `editCaptions` command, but the wire layer
// (which is what MCP reaches through) does not expose it, and the binary in
// use here predates it. So the write-back is the engine's own caption path:
// the AI caption lane is removed and the corrected cues are placed again on
// a fresh lane. It is one native edit, it is undoable, and it stays inside the
// project model.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { McpClient } from './mcp.mjs';
import { artifactDir, loadDecisions, loadManifest, saveDecisions, retargetCaptionLane } from './manifest.mjs';

const round3 = (n) => Math.round(Number(n) * 1000) / 1000;

const AUTO_APPLY_AT = 0.9;

/** The proposals a correction run left behind, in one shape. */
export function collectPending(corrections) {
  const pending = [];
  for (const seg of corrections?.segments || []) {
    for (const suggestion of seg.suggestions || []) {
      pending.push({
        id: `p${seg.index}`,
        asrIndex: seg.index,
        start: seg.start,
        end: seg.end,
        original: seg.original,
        current: seg.corrected,
        candidate: suggestion.corrected,
        kind: suggestion.kind,
        reason: suggestion.reason,
        evidence: suggestion.evidence,
        confidence: Number(suggestion.confidence) || 0,
        status: 'pending',
        note: suggestion.rejectedBecause || '',
      });
    }
  }
  return pending;
}

/**
 * Turn a correction list plus the user's decisions into the text that will be
 * subtitled.
 *
 * Accepted proposals replace the segment's text; rejected and still-pending
 * ones leave the corrected ASR text alone. Nothing here invents a reading:
 * the text is either what the ASR heard or a candidate a human approved.
 */
export function effectiveText(corrections, decisions = null) {
  const byIndex = new Map((decisions?.items || []).filter((d) => d.status === 'accepted').map((d) => [Number(d.asrIndex), d.candidate]));
  const out = [];
  for (const seg of corrections?.segments || []) {
    const accepted = byIndex.get(Number(seg.index));
    out.push({
      index: seg.index,
      start: seg.start,
      end: seg.end,
      original: seg.original,
      corrected: seg.corrected,
      effective: accepted && String(accepted).trim() ? String(accepted).trim() : seg.corrected,
      decision: accepted ? 'accepted' : null,
    });
  }
  return out;
}

/** Subtitle cues for a plan, honouring accepted corrections. */
export function buildCues(analysis, plan, { corrections = null, decisions = null, max = 300 } = {}) {
  const cues = [];
  const asr = analysis?.asr?.segments || [];
  const byIndex = new Map(effectiveText(corrections, decisions).map((s) => [s.index, s]));
  for (const seg of plan.segments) {
    const from = Number(seg.sourceStart);
    const to = Number(seg.sourceEnd);
    const base = Number(seg.timelineStart);
    for (const part of asr) {
      const start = Math.max(Number(part.start), from);
      const end = Math.min(Number(part.end), to);
      if (end - start < 0.12) continue;
      // Analysis stores transcript ids as `id`; correction records use
      // `index`. Without the fallback every lookup misses and the cue falls
      // back to the raw ASR text, silently dropping accepted corrections.
      const record = byIndex.get(Number(part.index ?? part.id));
      let text = String((record?.effective || part.text || '').trim());
      // A trimmed segment cuts through an ASR line. Showing the whole line
      // would put words on screen that the cut removed from the audio, so the
      // subtitle is clipped to the words that survived the trim.
      if ((start > Number(part.start) + 0.01 || end < Number(part.end) - 0.01) && Array.isArray(part.words) && part.words.length) {
        const clipped = sliceByWords(part, start, end, text);
        if (clipped) text = clipped;
      }
      if (!text) continue;
      cues.push({ start: round3(base + (start - from)), end: round3(base + (end - from)), text });
    }
  }
  cues.sort((a, b) => a.start - b.start);
  for (let i = 1; i < cues.length; i += 1) {
    if (cues[i].start < cues[i - 1].end) cues[i - 1].end = round3(Math.max(cues[i - 1].start + 0.05, cues[i].start - 0.01));
  }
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
export function sliceByWords(part, start, end, text) {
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

/** Record a decision without touching the project. */
export function decide(projectPath, { action, itemId, note = '', confidence } = {}) {
  const decisions = loadDecisions(projectPath);
  const pending = collectPending(readCorrections(projectPath));
  const target = pending.find((p) => p.id === itemId) || (decisions.items || []).find((d) => d.id === itemId);
  if (!target) throw new Error(`没有这个待确认项: ${itemId}`);
  const record = {
    id: target.id,
    asrIndex: target.asrIndex,
    start: target.start,
    end: target.end,
    original: target.original,
    current: target.current || target.corrected,
    candidate: target.candidate,
    kind: target.kind,
    reason: target.reason,
    evidence: target.evidence,
    confidence: Number(target.confidence || confidence || 0),
    status: action,
    note,
    decidedAt: new Date().toISOString(),
  };
  decisions.items = [
    ...(decisions.items || []).filter((d) => d.id !== record.id),
    record,
  ];
  decisions.history = [...(decisions.history || []), record].slice(-200);
  saveDecisions(projectPath, decisions);
  return record;
}

export function readCorrections(projectPath) {
  return JSON.parse(readFileSync(path.join(artifactDir(projectPath), 'corrections.json'), 'utf8'));
}

/**
 * Write accepted corrections into the project.
 *
 * The AI caption lane the last run left is removed first, so the project keeps
 * one caption lane and no stale copies of it.
 */
export async function applyDecisions({
  projectPath,
  corrections,
  decisions,
  plan,
  analysis = null,
  concatExe,
  captions = true,
  keepLanes = [],
}) {
  const mcp = await McpClient.start(concatExe);
  try {
    await mcp.callTool('project_open', { path: projectPath });
    const raw = await mcp.callTool('project_get', { path: projectPath });
    const doc = raw?.project && raw.project.lanes ? raw.project : raw;
    // buildCues reads the ASR words from analysis; without it every cue is
    // empty, which would remove the old lane and add nothing back.
    const cues = buildCues(analysis || plan.analysis || plan, plan, { corrections, decisions });
    // Only lanes this tool created are swapped. A caption lane the user made
    // by hand must survive every write-back.
    const manifest = loadManifest(projectPath);
    const owned = new Set(
      [...(manifest.ownedLanes || []), manifest.current?.captionLane].filter(Boolean),
    );
    const lanes = Object.entries(doc.lanes || {})
      .filter(([id, lane]) => lane.captions && owned.has(id) && !keepLanes.includes(id))
      .map(([id]) => id);
    let removed = [];
    for (const id of lanes) {
      try {
        await mcp.callTool('edit_apply', {
          path: projectPath,
          command: { op: 'removeTrack', trackId: id },
        });
        removed.push(id);
      } catch (error) {
        throw new Error(`删除旧字幕轨失败 ${id}: ${error.message}`);
      }
    }
    let count = 0;
    if (captions && cues.length) {
      const added = await mcp.callTool('captions_add', { path: projectPath, captions: cues, offsetY: 0.35 });
      count = cues.length;
      // Concat holds edits in memory until saved; closing without this drops
      // the lane swap and the next apply would see the old captions again.
      await mcp.callTool('project_save', { path: projectPath });
      const captionLane = added?.createdId || null;
      retargetCaptionLane(projectPath, { from: removed, to: captionLane, count });
      return { projectPath, removed, captionLane, captionCount: count, cues };
    }
    await mcp.callTool('project_save', { path: projectPath });
    retargetCaptionLane(projectPath, { from: removed, to: null, count: 0 });
    return { projectPath, removed, captionLane: null, captionCount: 0, cues };
  } finally {
    mcp.close();
  }
}
