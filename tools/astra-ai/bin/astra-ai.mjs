#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// astra-ai: understand a real video, decide what to keep, and drive a real
// Concat project over MCP. No simulated timeline, no second document model.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { analyzeMedia, planRoughCut } from '../lib/pipeline.mjs';
import { applyPlan } from '../lib/apply.mjs';
import { LlmClient } from '../lib/llm.mjs';
import { runProduction } from '../lib/round5.mjs';
import { createVersion, listVersions, restoreVersion } from '../lib/versions.mjs';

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
               [--ai auto|on|off] [--profile tight|standard|rich]
               [--round r6] [--cutpoints off] [--cleanup off]

  astra-ai captions --project <dir> [--list-pending]
                    [--accept <id>] [--reject <id>]
                    [--accept-all-above <confidence>]
                    [--apply] [--undo] [--concat <exe>]
                    [--note "备注"]

  astra-ai versions --project <dir> [--create <label>] [--restore <version-id>]
    创建检查点或恢复版本前，工程必须已在 Concat 中关闭；恢复会先保留当前状态并另建分支。

  captions 管低置信度纠错：原始 ASR 永久保留，候选带置信度，
  高置信度自动应用，中低置信度进待确认；确认后用 --apply 写回真实
  Concat 字幕轨，导出即用确认后的版本。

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

Content understanding (round 5):
  --ai <auto|on|off>      auto: use the model when one is configured, else rules
  --profile <name>        which plan to cut: tight | standard | rich (default standard)
  --speakers <n>          tell the diarizer how many voices to expect
  --diar-threshold <n>    clustering threshold (default 0.6; higher = fewer speakers)
  --no-diarize            skip speaker diarization
  --analyst-model <name>  model that decides what is worth keeping
  --corrector-model <name> model that fixes ASR spelling
  --evaluator-model <name> independent reviewer (must differ from the analyst)
  --base-url / --api-key  override the endpoint for every role

LLM ranking (optional; timestamps still come from the candidate table):
  --judge <off|on>        off by default when no endpoint is configured
  --judge-base-url <url>  OpenAI-compatible /v1 endpoint
  --judge-api-key <key>
  --judge-model <name>
  Environment: MAGPIE_BASE_URL / MAGPIE_API_KEY / MAGPIE_MODEL take precedence,
  then ASTRA_JUDGE_BASE_URL / ASTRA_JUDGE_API_KEY / ASTRA_JUDGE_MODEL.
  Round-5 roles read ASTRA_ANALYST_MODEL / ASTRA_CORRECTOR_MODEL /
  ASTRA_EVALUATOR_MODEL, then ASTRA_LLM_*, then MAGPIE_*. With nothing set,
  a local MAGPIE gateway on 127.0.0.1:3425 is used when it answers.

Speaker diarization:
  ASTRA_DIARIZATION_DIR   folder with the pyannote segmentation model and the
                          3D-Speaker embedding model (sherpa-onnx, CPU)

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

const onProgressNote = (message) => {
  process.stderr.write(`[astra-ai] note     ${message}\n`);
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
      topicHint: String(opts['topic-hint'] || ''),
    },
    exportCodec: String(opts.codec || 'h264'),
    exportCrf: Number(opts.crf ?? 20),
    exportPreset: String(opts.preset || 'medium'),
  };
}

function llmFlagsFrom(opts) {
  const shared = { baseUrl: opts['base-url'] || '', apiKey: opts['api-key'] || '' };
  return {
    analyst: { ...shared, model: opts['analyst-model'] || '' },
    corrector: { ...shared, model: opts['corrector-model'] || '' },
    evaluator: { ...shared, model: opts['evaluator-model'] || '' },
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

async function commandCaptions(opts) {
  if (!opts.project) throw new Error('captions 需要 --project');
  const projectPath = path.resolve(String(opts.project));
  const artifactDir = path.join(projectPath, 'astra-ai');
  const corrections = readJson(path.join(artifactDir, 'corrections.json'));
  const { collectPending, decide, applyDecisions } = await import('../lib/captions.mjs');
  const { loadDecisions } = await import('../lib/manifest.mjs');

  let pending = collectPending(corrections);
  const existing = loadDecisions(projectPath);
  for (const item of existing.items || []) {
    const known = pending.find((p) => p.id === item.id);
    if (known && item.status !== 'pending') known.status = item.status;
    else if (!known) pending.push({ ...item, current: item.current || item.corrected });
  }

  const list = pending.filter((p) => p.status === 'pending');
  if (opts.accept) {
    const record = decide(projectPath, { action: 'accepted', itemId: String(opts.accept), note: String(opts.note || '') });
    process.stdout.write(`已接受 ${record.id}: ${record.original} → ${record.candidate}（置信度 ${record.confidence}）\n`);
    return;
  }
  if (opts.reject) {
    const record = decide(projectPath, { action: 'rejected', itemId: String(opts.reject), note: String(opts.note || '') });
    process.stdout.write(`已拒绝 ${record.id}，保留原文 ${record.original}\n`);
    return;
  }
  if (opts['accept-all-above'] !== undefined) {
    const floor = Number(opts['accept-all-above']);
    const accepted = list.filter((p) => Number(p.confidence) >= floor);
    for (const p of accepted) {
      decide(projectPath, { action: 'accepted', itemId: p.id, note: `置信度 ${p.confidence} >= ${floor}` });
    }
    process.stdout.write(`接受 ${accepted.length} 条（>= ${floor}），其余保留原文\n`);
    if (!accepted.length) {
      process.stdout.write(`没有达到阈值 ${floor} 的候选\n`);
    }
    return;
  }
  if (opts.apply || opts.undo) {
    if (opts.apply) {
      clearLock(projectPath);
      const plan = readJson(path.join(artifactDir, 'plan.json'));
      const analysisPath = path.join(artifactDir, 'analysis.json');
      const analysis = existsSync(analysisPath) ? readJson(analysisPath) : null;
      const decisions = loadDecisions(projectPath);
      const outcome = await applyDecisions({
        projectPath,
        corrections,
        decisions,
        plan,
        analysis,
        concatExe: resolveConcat(opts),
      });
      process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
      return;
    }
    const { McpClient } = await import('../lib/mcp.mjs');
    clearLock(projectPath);
    const mcp = await McpClient.start(resolveConcat(opts));
    try {
      await mcp.callTool('project_open', { path: projectPath });
      const result = await mcp.callTool('edit_undo', { path: projectPath });
      process.stdout.write(`撤销一步，轨道 ${result?.timeline?.tracks?.length} 条\n`);
    } finally {
      mcp.close();
    }
    return;
  }
  process.stdout.write(`${JSON.stringify({
    pending: list.length,
    items: list,
    decided: (existing.items || []).filter((i) => i.status !== 'pending'),
  }, null, 2)}\n`);
}

function commandVersions(opts) {
  if (!opts.project) throw new Error('versions 需要 --project');
  const projectPath = path.resolve(String(opts.project));
  if (opts.create) {
    const version = createVersion(projectPath, { label: String(opts.create), reason: '手动版本' });
    process.stdout.write(`${JSON.stringify({ created: version, versions: listVersions(projectPath) }, null, 2)}\n`);
    return;
  }
  if (opts.restore) {
    const restored = restoreVersion(projectPath, String(opts.restore));
    process.stdout.write(`${JSON.stringify({ ...restored, versions: listVersions(projectPath) }, null, 2)}\n`);
    return;
  }
  process.stdout.write(`${JSON.stringify({ projectPath, versions: listVersions(projectPath) }, null, 2)}\n`);
}

function clearLock(projectPath) {
  const lock = path.join(projectPath, 'concat.lock');
  if (existsSync(lock)) rmSync(lock, { force: true });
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

  const aiMode = String(opts.ai || 'auto').toLowerCase();
  const existing = path.join(location, name);
  const previewPath = opts.preview ? path.resolve(String(opts.preview)) : path.join(existing, 'astra-ai', 'preview.png');
  const exportPath = opts.export ? path.resolve(String(opts.export)) : path.join(existing, 'astra-ai', 'export.mp4');

  if (aiMode !== 'off') {
    const analyst = await LlmClient.create({ role: 'analyst', flags: llmFlagsFrom(opts).analyst });
    if (analyst.configured) {
      onProgressNote(`模型端点 ${analyst.describe().baseUrl} · ${analyst.describe().model}（${analyst.describe().source}）`);
      const analysisProbe = await analyzeMedia({ mediaPath, settings, cacheDir, onProgress: progress, force: Boolean(opts.force) });
      // A project is its folder plus concat.json. A folder left behind by a
      // failed run is not a project; creating into it is the repair, not an
      // error, so the decision keys on the project file, never the directory.
      const create = existsSync(path.join(existing, 'concat.json'))
        ? null
        : {
            location,
            name,
            video: {
              width: analysisProbe.probe.width || 1920,
              height: analysisProbe.probe.height || 1080,
              rateNum: Math.max(1, Math.round(analysisProbe.probe.fps || 30)),
              rateDen: 1,
            },
          };
      const result = await runProduction({
        mediaPath,
        projectPath: existing,
        create,
        concatExe: resolveConcat(opts),
        targetSeconds: opts.target === undefined ? 60 : Number(opts.target),
        settings,
        cacheDir,
        profile: String(opts.profile || 'standard'),
        captions: opts.captions !== undefined ? Boolean(opts.captions) : true,
        cutpoints: String(opts.cutpoints || 'on') !== 'off',
        round: String(opts.round || 'r6'),
        cleanup: String(opts.cleanup || 'on') !== 'off',
        previewPath,
        exportPath,
        diarization: {
          speakers: opts.speakers === undefined ? null : Number(opts.speakers),
          threshold: opts['diar-threshold'] === undefined ? 0.6 : Number(opts['diar-threshold']),
          enabled: opts['no-diarize'] === undefined,
        },
        llmFlags: llmFlagsFrom(opts),
        force: Boolean(opts.force),
        onProgress: progress,
      });
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return;
    }
    if (aiMode === 'on') {
      throw new Error('--ai on 但没有任何模型端点可用；设置 MAGPIE_BASE_URL / MAGPIE_API_KEY / MAGPIE_MODEL');
    }
    onProgressNote('没有可用的模型端点，回退规则方案（未调用任何模型）');
  }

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
  if (command === 'captions') return commandCaptions(opts);
  if (command === 'versions') return commandVersions(opts);
  throw new Error(`未知命令: ${command}\n${USAGE}`);
}

main().catch((error) => {
  process.stderr.write(`astra-ai: ${error.stack || error.message}\n`);
  process.exitCode = 1;
});
