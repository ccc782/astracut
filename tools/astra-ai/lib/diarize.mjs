// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// Speaker diarization: who spoke when. sherpa-onnx runs the pyannote
// segmentation model and a 3D-Speaker embedding model locally on CPU; no
// Hugging Face token and no network at run time.
//
// It answers "which voice", never "which person". A cluster id is not an
// identity, and this module never invents a name for one.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { run, ffmpegBin } from './ffmpeg.mjs';
import { parseTaggedLines, runPython } from './python.mjs';

export function defaultDiarizationModels(env = process.env) {
  const root = env.ASTRA_DIARIZATION_DIR || '';
  return {
    segmentation: env.ASTRA_DIARIZATION_SEGMENTATION || (root ? path.join(root, 'sherpa-onnx-pyannote-segmentation-3-0', 'model.onnx') : ''),
    embedding: env.ASTRA_DIARIZATION_EMBEDDING || (root ? path.join(root, 'embed.onnx') : ''),
  };
}

/** Decode the audio to the one format the diarizer accepts. */
async function extractMono16k({ mediaPath, outPath, settings }) {
  mkdirSync(path.dirname(outPath), { recursive: true });
  await run(ffmpegBin(settings), ['-hide_banner', '-v', 'error', '-y', '-i', mediaPath, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', outPath]);
  return outPath;
}

export async function diarizeMedia({
  mediaPath,
  workDir,
  settings = {},
  speakers = null,
  threshold = 0.6,
  models = defaultDiarizationModels(),
  onProgress,
}) {
  if (!models.segmentation || !models.embedding) {
    throw new Error(
      '缺少说话人分离模型；设置 ASTRA_DIARIZATION_DIR 指向解压后的 pyannote 分割模型与 3D-Speaker 嵌入模型',
    );
  }
  mkdirSync(workDir, { recursive: true });
  const wav = path.join(workDir, 'audio-16k.wav');
  onProgress?.({ phase: 'diarize', percent: 2, message: '抽取 16 kHz 单声道音轨' });
  await extractMono16k({ mediaPath, outPath: wav, settings });

  const out = path.join(workDir, 'diarization.json');
  const job = path.join(workDir, 'diarize.job.json');
  writeFileSync(
    job,
    JSON.stringify({
      input: wav,
      output: out,
      segmentation: models.segmentation,
      embedding: models.embedding,
      speakers: speakers || null,
      threshold,
    }),
    'utf8',
  );
  onProgress?.({ phase: 'diarize', percent: 8, message: 'sherpa-onnx 说话人分离（CPU）' });
  await runPython(settings, 'diarize.py', job, {
    timeoutMs: 30 * 60_000,
    onStdout: (text) => {
      parseTaggedLines(text, 'PROGRESS', (p) => {
        onProgress?.({ phase: 'diarize', percent: 8 + (Number(p.percent) || 0) * 0.9, message: '说话人分离', detail: p });
      });
    },
  });
  const result = JSON.parse(readFileSync(out, 'utf8'));
  onProgress?.({
    phase: 'diarize',
    percent: 100,
    message: `${result.speakerCount} 个声纹簇 / ${result.turns.length} 段，耗时 ${result.elapsedSec}s`,
  });
  return result;
}

/**
 * Attach a speaker to each transcript segment by maximum overlap.
 *
 * A segment whose speech is mostly outside every diarized turn is `unknown`
 * rather than the nearest guess, and a segment crossed by two voices records
 * both plus the overlap, so the planner can see "this line is two people".
 */
export function alignSpeakers(segments, diarization, { minCoverage = 0.35 } = {}) {
  const turns = diarization?.turns || [];
  return segments.map((seg, i) => {
    const start = Number(seg.start) || 0;
    const end = Number(seg.end) || 0;
    const span = Math.max(0.001, end - start);
    const per = new Map();
    for (const turn of turns) {
      const overlap = Math.min(end, turn.end) - Math.max(start, turn.start);
      if (overlap <= 0.02) continue;
      per.set(turn.speakerLabel, (per.get(turn.speakerLabel) || 0) + overlap);
    }
    const ranked = [...per.entries()].sort((a, b) => b[1] - a[1]);
    const covered = ranked.reduce((n, [, v]) => n + v, 0);
    const top = ranked[0];
    const speaker = top && covered / span >= minCoverage ? top[0] : 'unknown';
    return {
      index: seg.index ?? i,
      speaker,
      speakerCoverage: Math.round((covered / span) * 1000) / 1000,
      speakerShares: ranked.map(([label, seconds]) => ({ label, seconds: Math.round(seconds * 100) / 100 })),
      overlapping: ranked.length > 1 && ranked[1][1] >= 0.6,
    };
  });
}

/** Which voice said what, as one line per speaker. */
export function speakerSummary(alignment, segments) {
  const totals = new Map();
  alignment.forEach((a, i) => {
    const seconds = (Number(segments[i]?.end) || 0) - (Number(segments[i]?.start) || 0);
    totals.set(a.speaker, (totals.get(a.speaker) || 0) + seconds);
  });
  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([label, seconds]) => ({ speaker: label, seconds: Math.round(seconds * 10) / 10 }));
}

/**
 * How confident the clustering is, from the voice embeddings the model wrote.
 *
 * A high margin means the voices are genuinely apart. This is about voice
 * stability, not identity: two different people can share a voice, and the
 * same person can be split into two clusters. It is reported, never assumed.
 */
export function speakerStability(diarization) {
  const stability = diarization?.stability;
  if (!stability) return null;
  const embeddings = diarization.turnEmbeddings || [];
  return {
    ...stability,
    turnsWithEmbeddings: embeddings.filter(Boolean).length,
    turns: (diarization.turns || []).length,
  };
}

/** Where the voice changes, and how long the pause between the voices was. */
export function speakerSwitches(turns) {
  const out = [];
  let previous = null;
  for (const turn of turns || []) {
    if (!previous || previous.speakerLabel !== turn.speakerLabel) {
      out.push({
        at: Math.round(Number(turn.start) * 100) / 100,
        from: previous?.speakerLabel ?? null,
        to: turn.speakerLabel,
        gap: previous ? Math.round((Number(turn.start) - previous.end) * 100) / 100 : 0,
        duration: Math.round((Number(turn.end) - Number(turn.start)) * 100) / 100,
      });
      previous = turn;
    } else {
      previous.end = Math.max(previous.end, Number(turn.end));
    }
  }
  return out;
}

/**
 * Turns too short to carry a voice. They are marked, not dropped: the label
 * on a 0.4s blip is noise, and it is not allowed to decide a speaker.
 */
export function shortTurns(turns, { minSeconds = 1.5 } = {}) {
  return (turns || [])
    .filter((t) => Number(t.end) - Number(t.start) < minSeconds)
    .map((t) => ({
      start: Math.round(Number(t.start) * 100) / 100,
      end: Math.round(Number(t.end) * 100) / 100,
      speakerLabel: t.speakerLabel,
      seconds: Math.round((Number(t.end) - Number(t.start)) * 100) / 100,
    }));
}
