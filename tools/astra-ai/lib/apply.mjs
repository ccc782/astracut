// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// Apply a rough-cut plan to a real Concat project over MCP. Every call is
// an engine tool: project.create/open, media.import, clip.add, clip.trim,
// clips.move, captions.add, project.save, preview.frame, export.start/wait.
// The result is a normal Concat project the human can keep editing.
//
// Round 6 changes, all of them about keeping the project the same:
//  - the lane is chosen from the document's own lane metadata (`project_get`
//    gives a lane's order and whether it is a caption lane), so a plan never
//    lands on the caption lane of a previous run;
//  - a run only removes the clips and lanes it recorded in the manifest, so
//    re-running over the same project updates it instead of stacking a copy;
//  - the AI caption lane is removed and rebuilt, so a project keeps exactly
//    one AI caption lane;
//  - every id the run produced is written back to the manifest.

import path from 'node:path';
import { McpClient } from './mcp.mjs';
import { buildCues } from './captions.mjs';
import { classifyLanes, clearStaleLock, planCleanup, removeLanes, snapshotProject } from './tracks.mjs';
import { loadManifest, recordApplied } from './manifest.mjs';

const round3 = (n) => Math.round(Number(n) * 1000) / 1000;
const samePath = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

function clipIdOf(addResult, mediaId, start) {
  if (addResult?.createdId) return addResult.createdId;
  const clips = addResult?.timeline?.clips || [];
  const hit = clips.find((c) => c.media === mediaId && Math.abs(Number(c.start) - start) < 0.002);
  return hit?.id;
}

/**
 * The lane a picture goes on.
 *
 * `timeline_read` summarises a lane down to id/hidden/muted, which is not
 * enough to tell a caption lane from a picture lane - the caption lane that
 * a previous run left is exactly the lane a picture clip must not be dropped
 * on. So the choice is made from `project_get`, where a lane carries its stack
 * `order` and its caption look.
 */
export function choosePictureLane(doc, items) {
  const lanes = classifyLanes(doc, items);
  if (!lanes.length) return null;
  const base = lanes.filter((l) => !l.captions);
  const withMedia = base.filter((l) => l.role === 'media' && l.clipCount > 0);
  const video = base.find((l) => l.order === 'v');
  const lowest = base[0];
  return (withMedia[0] || video || lowest || lanes[0]).id;
}

export async function applyPlan({
  plan,
  projectPath,
  create = null,
  concatExe,
  captions = false,
  analysis = null,
  corrections = null,
  decisions = null,
  replace = false,
  runId = null,
  mediaKey = null,
  profile = null,
  targetSeconds = null,
  cleanup = true,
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
    clearStaleLock(pathToUse);
    await mcp.callTool('project_open', { path: pathToUse });

    const raw = await mcp.callTool('project_get', { path: pathToUse });
    const doc = raw?.project && raw.project.lanes ? raw.project : raw;
    const lanes = classifyLanes(doc, doc.items || {});
    const manifestCopy = loadManifest(pathToUse);
    const isOwned = (id) => (manifestCopy.ownedLanes || []).includes(id);

    // Idempotent replace. Without a manifest (the project is new, or the AI
    // never touched it) a `replace` run clears the timeline as before.
    let state = await mcp.callTool('timeline_read', { path: pathToUse });
    const existing = state.timeline?.clips || [];
    let removedClips = [];
    if (replace) {
      const mine = (manifestCopy.current?.clips || []).map((c) => c.clipId || c.id).filter(Boolean);
      const toRemove = mine.length ? mine : existing.map((c) => c.id);
      if (toRemove.length) {
        await mcp.callTool('clips_remove', { path: pathToUse, clipIds: toRemove, ripple: false });
        removedClips = toRemove;
        state = await mcp.callTool('timeline_read', { path: pathToUse });
      }
    }

    await mcp.callTool('media_import', { path: pathToUse, file: plan.mediaPath });
    state = await mcp.callTool('timeline_read', { path: pathToUse });
    const media = (state.media || []).find((m) => samePath(m.path, plan.mediaPath));
    if (!media) throw new Error(`素材没有进入素材池: ${plan.mediaPath}`);
    const mediaDuration = Number(media.duration) || Number(plan.mediaDuration);

    const trackId = choosePictureLane(doc, doc.items || {});
    if (!trackId) throw new Error('工程没有轨道');

    // The AI caption lane of the previous run is removed before the new one is
    // placed, so a project never carries two AI caption lanes.
    const previousCaptionLane = manifestCopy.current?.captionLane;
    const ownedEmptyCaptionLanes = lanes
      .filter((l) => l.empty && l.captions && isOwned(l.id))
      .map((l) => l.id);
    const removeBefore = [...(previousCaptionLane ? [previousCaptionLane] : []), ...ownedEmptyCaptionLanes];
    const removedLanes = [];
    for (const id of removeBefore) {
      try {
        await mcp.callTool('edit_apply', { path: pathToUse, command: { op: 'removeTrack', trackId: id } });
        removedLanes.push(id);
      } catch (error) {
        onProgress?.({ phase: 'tracks', percent: 100, message: `删除旧轨道 ${id} 失败：${error.message.slice(0, 80)}` });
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
    let captionLane = null;
    if (captions) {
      const cues = buildCues(analysis || plan.analysis || {}, plan, { corrections, decisions });
      if (cues.length) {
        const added = await mcp.callTool('captions_add', { path: pathToUse, captions: cues, offsetY: 0.35 });
        captionLane = added?.createdId || null;
        captionCount = cues.length;
        onProgress?.({ phase: 'captions', percent: 100, message: `字幕 ${cues.length} 条，轨 ${captionLane}` });
      }
    }

    // Clean up the empty AI lanes this run did not need, and report what was
    // left untouched. Removal goes through the engine, so it is undoable.
    let cleanupReport = { remove: [], keep: [], report: [], removed: [] };
    if (cleanup) {
      // Save first so the snapshot is the applied timeline, not the empty
      // project Concat still has on disk before this save.
      await mcp.callTool('project_save', { path: pathToUse });
      const snap = snapshotProject(pathToUse, runId || 'cleanup');
      const after = await mcp.callTool('project_get', { path: pathToUse });
      const doc2 = after?.project && after.project.lanes ? after.project : after;
      const plan2 = planCleanup(classifyLanes(doc2, doc2.items || {}), manifestCopy, { keepTemplates: true });
      cleanupReport = {
        ...plan2,
        snapshot: snap.file,
        removed: await removeLanes(mcp, pathToUse, plan2.remove.map((l) => l.id)),
      };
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

    const result = {
      projectPath: pathToUse,
      mediaId: media.id,
      trackId,
      clips,
      duration,
      applied,
      captionCount,
      captionLane,
      removedClips,
      removedLanes,
      cleanup: cleanupReport,
      preview,
      exported,
    };
    if (runId) {
      recordApplied(pathToUse, runId, {
        trackId,
        captionLane,
        applied,
        duration,
        captionCount,
        exported: exported ? { path: exportPath, ...exported } : null,
      });
      const updated = loadManifest(pathToUse);
      const run = (updated.runs || []).find((r) => r.runId === runId);
      if (run && (mediaKey || profile || targetSeconds != null)) {
        if (mediaKey) run.mediaKey = mediaKey;
        if (profile) run.profile = profile;
        if (targetSeconds != null) run.targetSeconds = targetSeconds;
        recordApplied(pathToUse, runId, result);
      }
    }
    await mcp.callTool('project_close', { path: pathToUse, save: true });
    return result;
  } finally {
    mcp.close();
  }
}

/** Legacy name: the cue builder now lives with the caption decision trail. */
export const buildCaptions = buildCues;
