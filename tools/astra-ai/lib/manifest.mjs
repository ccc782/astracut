// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// Every project AstraCut touches carries one manifest. It is the only place
// that remembers what this tool put on the timeline, so a second run can
// update its own work instead of stacking another copy on top of it.
//
// The manifest is not a second project model. It records ids, never content:
// the Concat document stays the authority on what is on the timeline.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const MANIFEST = 'manifest.json';
const HISTORY = 'plans/history';
const DECISIONS = 'caption-decisions.json';

export const artifactDir = (projectPath) => path.join(projectPath, 'astra-ai');
export const manifestPath = (projectPath) => path.join(artifactDir(projectPath), MANIFEST);

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value) {
  mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

/**
 * A media key that survives a path move but changes when the file does.
 *
 * The size and mtime are what make a re-encode look like a different source;
 * the realpath is hashed too, so two copies of the same clip stay apart.
 */
export function mediaKey(mediaPath, probe = null) {
  let stat = null;
  try {
    stat = statSync(mediaPath);
  } catch {
    stat = null;
  }
  const parts = [
    path.resolve(mediaPath).toLowerCase(),
    stat ? stat.size : 0,
    stat ? Math.round(stat.mtimeMs) : 0,
    probe ? Math.round(Number(probe.duration) * 1000) : 0,
  ];
  return createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 20);
}

export function newRunId(round = 'r6') {
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const salt = createHash('sha1').update(`${process.pid}:${Math.random()}:${Date.now()}`).digest('hex').slice(0, 6);
  const prefix = String(round || 'r6').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'run';
  return `${prefix}-${stamp}-${salt}`;
}

export function loadManifest(projectPath) {
  const raw = readJson(manifestPath(projectPath), null);
  if (raw && raw.version) return raw;
  return {
    version: 1,
    project: path.basename(projectPath),
    createdAt: new Date().toISOString(),
    mediaKey: null,
    mediaPath: null,
    runs: [],
    ownedLanes: [],
    current: null,
  };
}

export function saveManifest(projectPath, manifest) {
  writeJson(manifestPath(projectPath), manifest);
  return manifest;
}

/**
 * Start a run. A repeat is a run over the same media in the same project:
 * only then may previous AI output be replaced in place.
 */
export function beginRun(projectPath, { key, mediaPath, profile, targetSeconds, planPath = null, source = 'astra-ai', round = 'r6' }) {
  const manifest = loadManifest(projectPath);
  const repeat = Boolean(manifest.mediaKey && key && manifest.mediaKey === key && manifest.current);
  const runId = newRunId(round);
  manifest.mediaKey = key || manifest.mediaKey;
  manifest.mediaPath = mediaPath || manifest.mediaPath;
  manifest.lastRunAt = new Date().toISOString();
  const run = {
    runId,
    at: manifest.lastRunAt,
    source,
    profile: profile || null,
    targetSeconds: targetSeconds ?? null,
    planPath,
    tracks: [],
    captionLane: null,
    clips: [],
    captions: 0,
    output: null,
    repeatOf: repeat ? manifest.current.runId : null,
  };
  manifest.runs = [run, ...(manifest.runs || [])].slice(0, 40);
  saveManifest(projectPath, manifest);
  return { manifest, run, runId, repeat };
}

/** Record what the apply step actually put on the timeline. */
export function recordApplied(projectPath, runId, applied) {
  const manifest = loadManifest(projectPath);
  const run = (manifest.runs || []).find((r) => r.runId === runId);
  const lanes = new Set(manifest.ownedLanes || []);
  if (applied.trackId) lanes.add(applied.trackId);
  if (applied.captionLane) lanes.add(applied.captionLane);
  manifest.ownedLanes = [...lanes];
  if (run) {
    run.tracks = applied.trackId ? [applied.trackId] : [];
    run.captionLane = applied.captionLane || null;
    run.clips = applied.applied || [];
    run.captions = applied.captionCount || 0;
    run.duration = applied.duration ?? null;
    run.output = applied.exported?.path || applied.exported?.output || null;
  }
  manifest.current = {
    runId,
    planPath: run?.planPath || null,
    tracks: run?.tracks || [],
    captionLane: run?.captionLane || null,
    clips: run?.clips || [],
  };
  saveManifest(projectPath, manifest);
  return manifest;
}

/** Archive a plan under the run id, so a later run can show what changed. */
export function archivePlan(projectPath, plan, runId) {
  const file = path.join(artifactDir(projectPath), HISTORY, `${runId}.json`);
  writeJson(file, plan);
  return file;
}

export function listPlanHistory(projectPath) {
  const dir = path.join(artifactDir(projectPath), HISTORY);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => ({ runId: name.slice(0, -5), path: path.join(dir, name) }));
}

export const decisionsPath = (projectPath) => path.join(artifactDir(projectPath), DECISIONS);

/**
 * The caption lane is rebuilt whenever a decision is written back. Point the
 * manifest at the lane that now exists, so a later cleanup never treats the
 * old id as an owned empty lane and a repeat run finds the right captions.
 */
export function retargetCaptionLane(projectPath, { from = [], to = null, count = null } = {}) {
  const manifest = loadManifest(projectPath);
  const removed = new Set(from || []);
  manifest.ownedLanes = [...new Set(manifest.ownedLanes || [])].filter((id) => !removed.has(id));
  if (to) manifest.ownedLanes = [...new Set([...manifest.ownedLanes, to])];
  if (manifest.current) {
    manifest.current.captionLane = to;
    if (count !== null) manifest.current.captionCount = count;
  }
  const latest = (manifest.runs || [])[0];
  if (latest) {
    latest.captionLane = to;
    if (count !== null) latest.captions = count;
  }
  saveManifest(projectPath, manifest);
  return manifest;
}

export function loadDecisions(projectPath) {
  return (
    readJson(decisionsPath(projectPath), null) || {
      version: 1,
      updatedAt: null,
      items: [],
      history: [],
    }
  );
}

export function saveDecisions(projectPath, decisions) {
  decisions.updatedAt = new Date().toISOString();
  writeJson(decisionsPath(projectPath), decisions);
  return decisions;
}
