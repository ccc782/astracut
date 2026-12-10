#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// astra-ai: understand a real video, decide what to keep, and drive a real
// Concat project over MCP. No simulated timeline, no second document model.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { analyzeMedia, planRoughCut } from '../lib/pipeline.mjs';
import { applyPlan } from '../lib/apply.mjs';

const VERSION = '0.1.0';

const USAGE = `astra-ai ${VERSION}

Usage:
  astra-ai analyze --video <file> [--cache <dir>] [--out analysis.json]
  astra-ai plan --analysis <analysis.json> --target 50 [--out plan.json]
  astra-ai apply --plan <plan.json> --project <dir> [--analysis analysis.json]
                 [--concat <exe>] [--captions] [--replace]
                 [--preview preview.png] [--export out.mp4]
  astra-ai run --video <file> --location <dir> --name <project>
               [--target 50] [--cache <dir>] [--concat <exe>]
               [--captions] [--preview preview.png] [--export out.mp4]

Analysis / planning options:
  --asr-model <name>      faster-whisper model (default small)
  --language <code>       force a language, empty detects
  --device <cpu|cuda>     ASR device (default cpu)
  --compute-type <type>   int8, float16, ... (default int8)
  --scene-threshold <n>   PySceneDetect ContentDetector threshold (default 32)
  --silence-db <n>        silencedetect noise floor (default -32)
  --min-silence <sec>     shortest silence (default 0.45)
  --min-clip <sec>        shortest rough-cut beat (default 3.2)
  --max-clip <sec>        longest rough-cut beat (default 12)
  --target <sec>          wanted output length

LLM ranking (optional; timestamps still come from the candidate table):
  --judge <off|on>        off by default when no endpoint is configured
  --judge-base-url <url>  OpenAI-compatible /v1 endpoint
  --judge-api-key <key>
  --judge-model <name>
  Environment: MAGPIE_BASE_URL / MAGPIE_API_KEY / MAGPIE_MODEL take precedence,
  then ASTRA_JUDGE_BASE_URL / ASTRA_JUDGE_API_KEY / ASTRA_JUDGE_MODEL.

Environment:
  ASTRACUT_CONCAT   path to astracut.exe (or concat.exe)
  ASTRA_FFMPEG      ffmpeg binary
  ASTRA_FFPROBE     ffprobe binary
  ASTRA_PYTHON      Python with faster-whisper and PySceneDetect
`;

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) { out._.push(arg); continue; }
    let key = arg.slice(2);
    let value = true;
    const eq = key.indexOf('=');
    if (eq >= 0) { value = key.slice(eq + 1); key = key.slice(0, eq); }
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) { value = argv[++i]; }
    out[key] = value;
  }
  return out;
}

const progress = (event) => {
  const percent = event.percent === undefined ? '' : `${String(Math.round(event.percent)).padStart(3)}%`;
  process.stderr.write(`[astra-ai] ${String(event.phase || '').padEnd(8)} ${percent.padEnd(4)} ${event.message || ''}\n`);
};

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

function settingsFrom(opts) {
  return {
    ffmpegPath: opts.ffmpeg || process.env.ASTRA_FFMPEG || process.env.ASTRACUT_FFMPEG || '',
    ffprobePath: opts.ffprobe || process.env.ASTRA_FFPROBE || process.env.ASTRACUT_FFPROBE || '',
    analysis: {
      pythonPath: opts.python || process.env.ASTRA_PYTHON || process.env.ASTRACUT_PYTHON || '',
      asrModel: String(opts['asr-model'] || 'small'),
      language: String(opts.language || ''),
      device: String(opts.device || 'cpu'),
      computeType: String(opts['compute-type'] || 'int8'),
      sceneThreshold: Number(opts['scene-threshold'] ?? 32),
      minSceneSec: Number(opts['min-scene'] ?? 0.6),
      silenceDb: Number(opts['silence-db'] ?? -32),
      minSilenceSec: Number(opts['min-silence'] ?? 0.45),
      minClipSec: Number(opts['min-clip'] ?? 3.2),
      maxClipSec: Number(opts['max-clip'] ?? 12),
      maxCandidates: Number(opts['max-candidates'] ?? 120),
      judgeCandidates: Number(opts['judge-candidates'] ?? 28),
      judge: judgeFrom(opts),
    },
  };
}

function judgeFrom(opts) {
  if (String(opts.judge || '').toLowerCase() === 'off') return { provider: 'off', baseUrl: '', apiKey: '', model: '' };
  const baseUrl = String(
    opts['judge-base-url'] || process.env.MAGPIE_BASE_URL || process.env.ASTRA_JUDGE_BASE_URL || '',
  );
  const apiKey = String(
    opts['judge-api-key'] || process.env.MAGPIE_API_KEY || process.env.ASTRA_JUDGE_API_KEY || '',
  );
  const model = String(
    opts['judge-model'] || process.env.MAGPIE_MODEL || process.env.ASTRA_JUDGE_MODEL || '',
  );
  const provider = baseUrl && model ? 'openai-compatible' : 'off';
  return { provider, baseUrl, apiKey, model };
}

function resolveConcat(opts) {
  const candidates = [
    opts.concat,
    process.env.ASTRACUT_CONCAT,
    process.env.ASTRA_CONCAT,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Concat', 'concat.exe') : null,
    path.join(path.dirname(process.execPath), 'astracut.exe'),
    path.join(path.dirname(process.execPath), 'concat.exe'),
    'astracut.exe',
    'concat.exe',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (candidate.includes(path.sep) || candidate.includes('/')) {
      if (existsSync(candidate)) return candidate;
    } else {
      return candidate;
    }
  }
  throw new Error('找不到 Concat 可执行文件；用 --concat 或 ASTRACUT_CONCAT 指定');
}

function defaultCacheDir(video, opts) {
  if (opts.cache) return path.resolve(String(opts.cache));
  return path.join(path.dirname(path.resolve(video)), '.astra-ai-cache');
}

async function commandAnalyze(opts) {
  const video = opts.video || opts._[0];
  if (!video) throw new Error('analyze 需要 --video');
  const settings = settingsFrom(opts);
  const cacheDir = defaultCacheDir(video, opts);
  const analysis = await analyzeMedia({
    mediaPath: path.resolve(String(video)),
    settings,
    cacheDir,
    onProgress: progress,
    force: Boolean(opts.force),
  });
  const out = opts.out || path.join(cacheDir, `analysis-${analysis.key}.json`);
  writeJson(out, analysis);
  process.stdout.write(`${JSON.stringify({
    out,
    cached: Boolean(analysis.cached),
    mediaPath: analysis.mediaPath,
    duration: analysis.probe.duration,
    width: analysis.probe.width,
    height: analysis.probe.height,
    fps: analysis.probe.fps,
    asr: analysis.engines?.asr,
    scenes: analysis.engines?.scenes,
    silences: analysis.engines?.silence,
  }, null, 2)}\n`);
}

async function commandPlan(opts) {
  const file = opts.analysis;
  if (!file) throw new Error('plan 需要 --analysis');
  const analysis = readJson(file);
  const settings = settingsFrom(opts);
  const plan = await planRoughCut({
    analysis,
    settings,
    mediaPath: analysis.mediaPath,
    mediaName: path.basename(analysis.mediaPath),
    targetSeconds: opts.target === undefined ? undefined : Number(opts.target),
    onProgress: progress,
  });
  const out = opts.out || path.join(path.dirname(path.resolve(file)), `plan-${plan.id}.json`);
  writeJson(out, plan);
  process.stdout.write(`${JSON.stringify({
    out,
    id: plan.id,
    title: plan.title,
    summary: plan.summary,
    outputDuration: plan.outputDuration,
    targetSeconds: plan.targetSeconds,
    segments: plan.segments.length,
    judge: plan.engine?.judge,
    mode: plan.mode,
  }, null, 2)}\n`);
}

async function commandApply(opts) {
  const file = opts.plan;
  if (!file) throw new Error('apply 需要 --plan');
  if (!opts.project) throw new Error('apply 需要 --project');
  const plan = readJson(file);
  const analysis = opts.analysis ? readJson(opts.analysis) : null;
  const result = await applyPlan({
    plan,
    analysis,
    projectPath: path.resolve(String(opts.project)),
    concatExe: resolveConcat(opts),
    captions: Boolean(opts.captions),
    replace: Boolean(opts.replace),
    previewPath: opts.preview ? path.resolve(String(opts.preview)) : null,
    exportPath: opts.export ? path.resolve(String(opts.export)) : null,
    exportCodec: String(opts.codec || 'h264'),
    exportCrf: Number(opts.crf ?? 20),
    exportPreset: String(opts.preset || 'medium'),
    onProgress: progress,
  });
  const out = opts.out || path.join(path.resolve(String(opts.project)), 'astra-ai', 'apply.json');
  writeJson(out, result);
  process.stdout.write(`${JSON.stringify({ out, ...result }, null, 2)}\n`);
}

async function commandRun(opts) {
  const video = opts.video || opts._[0];
  if (!video) throw new Error('run 需要 --video');
  if (!opts.location) throw new Error('run 需要 --location');
  if (!opts.name) throw new Error('run 需要 --name');
  const mediaPath = path.resolve(String(video));
  const location = path.resolve(String(opts.location));
  const name = String(opts.name);
  const settings = settingsFrom(opts);
  const cacheDir = defaultCacheDir(mediaPath, opts);

  const analysis = await analyzeMedia({ mediaPath, settings, cacheDir, onProgress: progress, force: Boolean(opts.force) });
  const plan = await planRoughCut({
    analysis,
    settings,
    mediaPath,
    mediaName: path.basename(mediaPath),
    targetSeconds: opts.target === undefined ? undefined : Number(opts.target),
    onProgress: progress,
  });
  plan.analysis = undefined;

  const existing = path.join(location, name);
  const create = existsSync(existing)
    ? null
    : {
        location,
        name,
        video: {
          width: analysis.probe.width || 1920,
          height: analysis.probe.height || 1080,
          rateNum: Math.max(1, Math.round(analysis.probe.fps || 30)),
          rateDen: 1,
        },
      };
  const projectPath = existing;
  const previewPath = opts.preview ? path.resolve(String(opts.preview)) : path.join(projectPath, 'astra-ai', 'preview.png');
  const exportPath = opts.export ? path.resolve(String(opts.export)) : path.join(projectPath, 'astra-ai', 'export.mp4');

  const result = await applyPlan({
    plan,
    analysis,
    projectPath,
    create,
    concatExe: resolveConcat(opts),
    captions: Boolean(opts.captions),
    replace: true,
    previewPath,
    exportPath,
    exportCodec: String(opts.codec || 'h264'),
    exportCrf: Number(opts.crf ?? 20),
    exportPreset: String(opts.preset || 'medium'),
    onProgress: progress,
  });

  const artifactDir = path.join(result.projectPath, 'astra-ai');
  writeJson(path.join(artifactDir, 'analysis.json'), analysis);
  writeJson(path.join(artifactDir, 'plan.json'), plan);
  writeJson(path.join(artifactDir, 'apply.json'), result);
  process.stdout.write(`${JSON.stringify({
    projectPath: result.projectPath,
    analysis: path.join(artifactDir, 'analysis.json'),
    plan: path.join(artifactDir, 'plan.json'),
    apply: path.join(artifactDir, 'apply.json'),
    title: plan.title,
    summary: plan.summary,
    segments: plan.segments.length,
    duration: result.duration,
    clips: result.clips,
    captions: result.captionCount,
    preview: result.preview,
    export: result.exported,
    judge: plan.engine?.judge,
    mode: plan.mode,
  }, null, 2)}\n`);
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length || argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    process.stdout.write(USAGE);
    return;
  }
  if (argv[0] === '--version' || argv[0] === 'version') {
    process.stdout.write(`astra-ai ${VERSION}\n`);
    return;
  }
  const command = argv[0];
  const opts = parseArgs(argv.slice(1));
  if (command === 'analyze') return commandAnalyze(opts);
  if (command === 'plan') return commandPlan(opts);
  if (command === 'apply') return commandApply(opts);
  if (command === 'run') return commandRun(opts);
  throw new Error(`未知命令: ${command}\n${USAGE}`);
}

main().catch((error) => {
  process.stderr.write(`astra-ai: ${error.stack || error.message}\n`);
  process.exitCode = 1;
});
