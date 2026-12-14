import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { probeMedia } from './ffmpeg.mjs';
import { runPython, parseTaggedLines } from './python.mjs';
import { detectScenes, detectSilences } from './scenes.mjs';
import {
  buildCandidates,
  buildUnits,
  composePlan,
  estimateTarget,
  judgePicks,
  shortlist,
} from './roughcut.mjs';

const CACHE_VERSION = 2;

export function analysisKey(mediaPath, { asrModel = 'small', sceneThreshold = 32 } = {}) {
  const stat = statSync(mediaPath);
  return createHash('sha1')
    .update([mediaPath, stat.size, Math.round(stat.mtimeMs), asrModel, sceneThreshold, CACHE_VERSION].join('|'))
    .digest('hex')
    .slice(0, 24);
}

function readCache(file) {
  if (!existsSync(file)) return null;
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    return data.version === CACHE_VERSION ? data : null;
  } catch {
    return null;
  }
}

function writeCache(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(data), 'utf8');
  renameSync(tmp, file);
}

/**
 * Run (or load from cache) ASR + shot boundaries + silence gaps for one media.
 */
export async function analyzeMedia({ mediaPath, settings, cacheDir, onProgress, force = false }) {
  if (!existsSync(mediaPath)) throw new Error(`素材不存在: ${mediaPath}`);
  const cfg = settings?.analysis || {};
  const asrModel = cfg.asrModel || 'small';
  const sceneThreshold = Number(cfg.sceneThreshold ?? 32);

  const probe = await probeMedia(mediaPath, settings);
  const key = analysisKey(mediaPath, { asrModel, sceneThreshold });
  const cacheFile = path.join(cacheDir, `${key}.json`);

  if (!force) {
    const cached = readCache(cacheFile);
    if (cached) {
      onProgress?.({ phase: 'cache', percent: 100, message: '命中分析缓存' });
      return { ...cached, cached: true };
    }
  }

  const workDir = path.join(cacheDir, key);
  mkdirSync(workDir, { recursive: true });
  const engines = {};
  let asr = { segments: [], text: '', language: null, segmentCount: 0, wordCount: 0 };
  let sceneResult = { scenes: [], engine: 'PySceneDetect', version: null, error: null };
  let silenceResult = { silences: [], engine: 'ffmpeg silencedetect', error: null };

  if (probe.hasAudio) {
    const asrOut = path.join(workDir, 'asr.json');
    const jobPath = path.join(workDir, 'asr.job.json');
    writeFileSync(
      jobPath,
      JSON.stringify({
        input: mediaPath,
        output: asrOut,
        model: asrModel,
        language: cfg.language || '',
        device: cfg.device || 'cpu',
        computeType: cfg.computeType || 'int8',
      }),
      'utf8',
    );
    onProgress?.({ phase: 'asr', percent: 0, message: `faster-whisper ${asrModel} 转写中` });
    const started = Date.now();
    await runPython(settings, 'transcribe.py', jobPath, {
      timeoutMs: Math.min(40 * 60_000, Math.max(5 * 60_000, probe.duration * 3000)),
      onStdout: (text) => {
        parseTaggedLines(text, 'PROGRESS', (p) => {
          onProgress?.({ phase: 'asr', percent: Math.min(80, p.percent * 0.8), message: '语音转写', detail: p });
        });
      },
    });
    asr = JSON.parse(readFileSync(asrOut, 'utf8'));
    engines.asr = {
      engine: asr.engine,
      model: asr.model,
      device: asr.device || cfg.device || 'cpu',
      computeType: asr.computeType || cfg.computeType || 'int8',
      cudaDevices: asr.cudaDevices ?? null,
      language: asr.language,
      elapsedSec: asr.elapsedSec ?? Math.round((Date.now() - started) / 100) / 10,
    };
    onProgress?.({ phase: 'asr', percent: 80, message: `转写完成 ${asr.segmentCount} 段` });
  } else {
    engines.asr = { engine: 'none', model: null, reason: '素材没有音轨' };
    onProgress?.({ phase: 'asr', percent: 80, message: '无音轨，跳过转写' });
  }

  onProgress?.({ phase: 'scenes', percent: 82, message: 'PySceneDetect 检测镜头切点' });
  sceneResult = await detectScenes(mediaPath, settings, workDir, {
    threshold: sceneThreshold,
    minSceneSec: Number(cfg.minSceneSec ?? 0.6),
  });
  engines.scenes = {
    engine: sceneResult.engine,
    version: sceneResult.version,
    count: sceneResult.scenes.length,
    error: sceneResult.error,
  };
  onProgress?.({ phase: 'scenes', percent: 90, message: `镜头切点 ${sceneResult.scenes.length} 个` });

  onProgress?.({ phase: 'silence', percent: 92, message: '检测语音停顿' });
  silenceResult = await detectSilences(mediaPath, settings, {
    noiseDb: Number(cfg.silenceDb ?? -32),
    minSeconds: Number(cfg.minSilenceSec ?? 0.45),
  });
  engines.silence = { engine: silenceResult.engine, count: silenceResult.silences.length, error: silenceResult.error };

  const result = {
    version: CACHE_VERSION,
    key,
    mediaPath,
    analyzedAt: new Date().toISOString(),
    probe: {
      duration: probe.duration,
      width: probe.width,
      height: probe.height,
      fps: probe.fps,
      hasAudio: probe.hasAudio,
      hasVideo: probe.hasVideo,
    },
    asr,
    scenes: sceneResult.scenes,
    silences: silenceResult.silences,
    engines,
  };
  writeCache(cacheFile, result);
  onProgress?.({ phase: 'analyze', percent: 100, message: '素材分析完成' });
  return { ...result, cached: false };
}

/**
 * Full round-2 pipeline: analyze -> candidates -> LLM ranking -> edit plan.
 */
export async function planRoughCut({ analysis, settings, mediaPath, mediaName, targetSeconds, onProgress }) {
  const cfg = settings?.analysis || {};
  const duration = analysis.probe.duration;
  const target = estimateTarget(duration, targetSeconds);

  onProgress?.({ phase: 'plan', percent: 2, message: '构建候选片段' });
  let units = buildUnits(analysis.asr);
  let mode = 'speech';
  if (!units.length) {
    mode = analysis.scenes.length ? 'visual' : 'none';
    units = (analysis.scenes.length ? analysis.scenes : [{ start: 0, end: duration }]).map((s, i) => ({
      start: s.start,
      end: s.end,
      text: analysis.scenes.length ? `镜头 ${i + 1}` : '整段素材',
    }));
  }

  let candidates = buildCandidates(units, duration, {
    minSec: Number(cfg.minClipSec ?? 3.2),
    maxSec: Number(cfg.maxClipSec ?? 16),
    maxCandidates: Number(cfg.maxCandidates ?? 120),
  });
  if (!candidates.length) throw new Error('没有生成任何候选片段');
  onProgress?.({ phase: 'plan', percent: 10, message: `候选 ${candidates.length} 个` });

  const judgeCfg = {
    provider: cfg.judge?.provider || 'off',
    baseUrl: cfg.judge?.baseUrl || '',
    apiKey: cfg.judge?.apiKey || '',
    model: cfg.judge?.model || '',
  };

  let judged = { picks: null, title: '', summary: '', engine: 'rules' };
  if (mode === 'speech' && judgeCfg.provider !== 'off' && judgeCfg.baseUrl && judgeCfg.model) {
    const list = shortlist(candidates, Number(cfg.judgeCandidates ?? 40));
    try {
      judged = await judgePicks({
        mediaName,
        candidates: list,
        targetSeconds: target,
        judge: judgeCfg,
        onProgress,
      });
      // Judge indices refer to the shortlist; map back to the full candidate array.
      if (judged.picks) {
        const mapped = judged.picks
          .map((p) => ({ ...p, index: candidates.indexOf(list[p.index]) }))
          .filter((p) => p.index >= 0);
        judged = {
          ...judged,
          picks: mapped.length ? mapped : null,
        };
        onProgress?.({
          phase: 'judge',
          percent: 95,
          message: judged.picks ? `模型选中 ${judged.picks.length} 段` : '模型未选中合法片段，回退规则',
        });
      }
    } catch (err) {
      onProgress?.({ phase: 'judge', percent: 95, message: `模型评估失败，回退规则：${err.message.slice(0, 120)}` });
      judged = { picks: null, title: '', summary: '', engine: 'rules', error: err.message };
    }
  } else {
    onProgress?.({ phase: 'judge', percent: 95, message: '规则评分（未启用模型）' });
  }

  const plan = composePlan({
    mediaPath,
    mediaName,
    mediaDuration: duration,
    candidates,
    judged,
    targetSeconds: target,
    asrMeta: analysis.engines?.asr || null,
    sceneMeta: analysis.engines?.scenes || null,
    silenceMeta: analysis.engines?.silence || null,
  });
  plan.mode = mode;
  plan.cached = Boolean(analysis.cached);
  plan.judgeError = judged.error || null;
  onProgress?.({ phase: 'plan', percent: 100, message: `方案完成 ${plan.segments.length} 段 / ${plan.outputDuration}s` });
  return plan;
}
