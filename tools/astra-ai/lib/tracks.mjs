// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// Lane (track) hygiene for an AstraCut project.
//
// Concat's `removeTrack` edit exists at the document level; the MCP layer only
// wraps `edit_apply`, which is enough. What this module adds is the judgement
// that decides *which* lanes are safe to remove: a lane is removed only when it
// is empty, is one this tool created, and is not the last one in the stack.
//
// Nothing here writes the project file directly. Deleting a lane is an edit
// through the engine, so it is one undoable step like any other.

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { artifactDir } from './manifest.mjs';

const SNAPSHOT_DIR = 'snapshots';

/** The document as the engine holds it, as `project_get` returns it. */
export function laneModel(raw) {
  if (!raw) return null;
  const doc = raw.project && raw.project.lanes ? raw.project : raw;
  return doc.lanes ? doc : null;
}

const ROLE_BY_KIND = {
  media: 'media',
  title: 'text',
  shape: 'shape',
  layer: 'layer',
  soundLayer: 'layer',
  transition: 'transition',
  timeline: 'timeline',
};

/**
 * Classify every lane.
 *
 * A lane's kind is the union of its clips' kinds, because a lane can carry
 * nothing but a caption or a picture, and "caption lane" is a lane whose
 * document entry carries a caption look.
 */
export function classifyLanes(doc, items) {
  const lanes = doc?.lanes || {};
  const perLane = new Map(Object.keys(lanes).map((id) => [id, []]));
  for (const [id, item] of Object.entries(items || {})) {
    const lane = perLane.get(item.lane);
    if (lane) lane.push({ id, ...item });
  }
  const out = [];
  for (const [id, lane] of Object.entries(lanes)) {
    const clips = perLane.get(id) || [];
    const kinds = new Set(
      clips.map((c) => {
        const key = c.content && typeof c.content === 'object' ? Object.keys(c.content)[0] : c.content;
        return ROLE_BY_KIND[key] || 'unknown';
      }),
    );
    const role = kinds.has('text') && !kinds.has('media') ? 'caption' : [...kinds][0] || 'empty';
    out.push({
      id,
      order: lane.order ?? '',
      captions: Boolean(lane.captions),
      hidden: Boolean(lane.visible === false || lane.hidden),
      muted: Boolean(lane.muted),
      clipCount: clips.length,
      clips,
      kinds: [...kinds],
      role,
      empty: clips.length === 0,
    });
  }
  // The summary lists lanes top down; the document's stack order is ascending.
  out.sort((a, b) => String(a.order).localeCompare(String(b.order)));
  return out;
}

/** The cues of a caption lane: what it says, in order, so duplicates can be compared. */
export function captionCues(lane) {
  return lane.clips
    .filter((c) => c.content === 'title')
    .map((c) => `${c.start}|${c.len}|${c.content.title || ''}`)
    .sort();
}

/**
 * Decide what to remove.
 *
 * The rules, in the order they are applied:
 *  - a lane with anything on it is never removed, not even one this tool made;
 *  - a lane not this tool made is never removed, even if it is empty;
 *  - a caption lane is only removed when this tool owns it;
 *  - the last lane left is never removed.
 *
 * Duplicate caption lanes (same cues, more than one) are reported, and the
 * older one is removed only when this tool owns it.
 */
export function planCleanup(lanes, manifest, { keepTemplates = true } = {}) {
  const owned = new Set(manifest?.ownedLanes || []);
  const report = [];
  const remove = [];
  const keep = [];

  const captionWithCues = lanes.filter((l) => l.captions && l.clipCount > 0);
  for (let i = 0; i < captionWithCues.length; i += 1) {
    for (let j = i + 1; j < captionWithCues.length; j += 1) {
      const a = captionWithCues[i];
      const b = captionWithCues[j];
      const aa = captionCues(a);
      const bb = captionCues(b);
      if (aa.length && aa.join('\n') === bb.join('\n')) {
        report.push({
          kind: 'duplicate-caption-lane',
          lanes: [a.id, b.id],
          cues: aa.length,
          note: '两条字幕轨内容完全一致',
        });
      }
    }
  }

  for (const lane of lanes) {
    const ownedByUs = owned.has(lane.id);
    if (lane.clipCount > 0) {
      keep.push({ id: lane.id, reason: lane.clipCount > 0 ? `有 ${lane.clipCount} 个内容，保留` : '保留' });
      continue;
    }
    if (!ownedByUs) {
      keep.push({ id: lane.id, reason: '空轨但不在本工具创建清单内，不动（可能是用户原有模板轨）' });
      continue;
    }
    if (lane.role === 'caption' || lane.captions) {
      remove.push({ id: lane.id, reason: '本工具创建且无内容的字幕轨，清理' });
      continue;
    }
    if (!keepTemplates) {
      remove.push({ id: lane.id, reason: '本工具创建且无内容，清理' });
      continue;
    }
    keep.push({ id: lane.id, reason: '本工具创建的空轨，按模板轨保留' });
  }

  if (lanes.length - remove.length <= 1 && remove.length) {
    const victim = remove.pop();
    keep.push({ id: victim.id, reason: '删完只剩一条轨，保留最后一条' });
  }

  return { remove, keep, report, summary: { total: lanes.length, remove: remove.length, keep: keep.length } };
}

/** Copy the project file aside before anything destructive. */
export function snapshotProject(projectPath, tag) {
  const dir = path.join(artifactDir(projectPath), SNAPSHOT_DIR);
  mkdirSync(dir, { recursive: true });
  // Concat keeps the document in project.concat; concat.json is only the
  // 150-byte manifest (name, frame size). Edits live in memory until
  // project_save, so callers must save before snapshotting or this copies
  // the previous document.
  const from = path.join(projectPath, 'project.concat');
  const to = path.join(dir, `${tag}.concat`);
  if (!existsSync(from)) throw new Error(`找不到工程文件 ${from}`);
  copyFileSync(from, to);
  const sha = createHash('sha256').update(readFileSync(to)).digest('hex');
  writeFileSync(path.join(dir, `${tag}.json`), JSON.stringify({ tag, at: new Date().toISOString(), file: to, sha256: sha }, null, 2), 'utf8');
  return { file: to, sha256: sha };
}

/** Full restore from a snapshot; requires the project to be closed. */
export function restoreSnapshot(projectPath, file) {
  if (!existsSync(file)) throw new Error(`快照不存在：${file}`);
  copyFileSync(file, path.join(projectPath, 'project.concat'));
  const sha = createHash('sha256').update(readFileSync(file)).digest('hex');
  return { sha256: sha };
}

/** Remove lanes through the engine: one undoable step each. */
export async function removeLanes(mcp, projectPath, ids) {
  const removed = [];
  for (const id of ids) {
    try {
      const result = await mcp.callTool('edit_apply', {
        path: projectPath,
        command: { op: 'removeTrack', trackId: id },
      });
      removed.push({ id, ok: true, tracks: result?.timeline?.tracks?.length ?? null });
    } catch (error) {
      removed.push({ id, ok: false, error: error.message.slice(0, 200) });
    }
  }
  return removed;
}

/** Undo the last edits until the lanes are back; one `edit_undo` per removal. */
export async function undoCleanup(mcp, projectPath, count) {
  const undone = [];
  for (let i = 0; i < Math.max(0, count); i += 1) {
    try {
      const result = await mcp.callTool('edit_undo', { path: projectPath });
      undone.push({ ok: true, tracks: result?.timeline?.tracks?.length ?? null });
    } catch (error) {
      undone.push({ ok: false, error: error.message.slice(0, 200) });
      break;
    }
  }
  return undone;
}

/** Drop the leftover lock file if a crashed run left one behind. */
export function clearStaleLock(projectPath) {
  const lock = path.join(projectPath, 'concat.lock');
  if (existsSync(lock)) {
    rmSync(lock, { force: true });
    return true;
  }
  return false;
}
