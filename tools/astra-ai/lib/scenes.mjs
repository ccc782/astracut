import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { ffmpegBin, run } from './ffmpeg.mjs';
import { runPython } from './python.mjs';

/**
 * Shot boundaries via PySceneDetect (BSD-3-Clause). Returns an empty list with
 * an `error` field when detection fails, so the pipeline can keep going with
 * speech-based segmentation only.
 */
export async function detectScenes(mediaPath, settings, workDir, { threshold = 32, minSceneSec = 0.6 } = {}) {
  mkdirSync(workDir, { recursive: true });
  const outPath = path.join(workDir, 'scenes.json');
  const jobPath = path.join(workDir, 'scenes.job.json');
  writeFileSync(
    jobPath,
    JSON.stringify({ input: mediaPath, output: outPath, threshold, minSceneSec }),
    'utf8',
  );
  try {
    await runPython(settings, 'analyze_scenes.py', jobPath, { timeoutMs: 10 * 60_000 });
    const data = JSON.parse(readFileSync(outPath, 'utf8'));
    return { engine: data.engine, version: data.version, scenes: data.scenes || [], error: null };
  } catch (err) {
    return { engine: 'PySceneDetect', version: null, scenes: [], error: err.message };
  }
}

/**
 * Speech pauses via FFmpeg's silencedetect filter. Used to prefer cutting in
 * silence instead of mid-word.
 */
export async function detectSilences(mediaPath, settings, { noiseDb = -32, minSeconds = 0.45 } = {}) {
  const args = [
    '-hide_banner', '-nostats', '-i', mediaPath,
    '-af', `silencedetect=noise=${noiseDb}dB:d=${minSeconds}`,
    '-f', 'null', process.platform === 'win32' ? 'NUL' : '/dev/null',
  ];
  try {
    const { stderr } = await run(ffmpegBin(settings), args);
    const out = [];
    let open = null;
    for (const line of stderr.split(/\r?\n/)) {
      const start = /silence_start:\s*(-?[\d.]+)/.exec(line);
      if (start) {
        open = { start: Math.max(0, Number(start[1])) };
        continue;
      }
      const end = /silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/.exec(line);
      if (end && open) {
        const e = Number(end[1]);
        out.push({ start: open.start, end: e, duration: Number(end[2]) });
        open = null;
      }
    }
    return { engine: 'ffmpeg silencedetect', silences: out, error: null };
  } catch (err) {
    return { engine: 'ffmpeg silencedetect', silences: [], error: err.message };
  }
}

/** Pick the nearest silence midpoint to a boundary, within tolerance. */
export function snapToSilence(time, silences, tolerance = 0.5) {
  let best = null;
  for (const gap of silences) {
    const mid = (gap.start + gap.end) / 2;
    const d = Math.abs(mid - time);
    if (d <= tolerance && (!best || d < best.d)) best = { t: mid, d };
  }
  return best ? best.t : time;
}

/** Pick the nearest shot cut to a boundary, within tolerance. */
export function snapToScene(time, scenes, tolerance = 0.55) {
  let best = null;
  for (const scene of scenes) {
    for (const t of [scene.start, scene.end]) {
      const d = Math.abs(t - time);
      if (d <= tolerance && (!best || d < best.d)) best = { t, d };
    }
  }
  return best ? best.t : time;
}
