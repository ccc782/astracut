// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// The round-5 production chain, in one place:
//   analyze -> diarize -> correct -> understand -> three plans -> apply ->
//   export -> measure -> independent review.
//
// Every stage writes its own artifact next to the project, so a later run (or a
// human) can see exactly what the model was told and what it answered.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { analyzeMedia } from './pipeline.mjs';
import { diarizeMedia, alignSpeakers, speakerSummary, defaultDiarizationModels } from './diarize.mjs';
import { correctTranscript, correctedTextForWindow, loadGlossary } from './correct.mjs';
import { applyGuards, buildCandidateTable, understandContent } from './understand.mjs';
import { buildPlans, planSummaryLine } from './plans.mjs';
import { applyPlan } from './apply.mjs';
import { applyReview, measureExport, reviewPlan, planMetrics, verdictOf } from './evaluate.mjs';
import { LlmClient, llmLogPath } from './llm.mjs';
import { proposeEdgeTrims, applyEdgeTrims, trimTrailingFillers } from './trim.mjs';
import { buildCandidates, buildUnits } from './roughcut.mjs';
import { applyCutpoints, auditCutpoints } from './cutpoints.mjs';
import {
  beginRun,
  archivePlan,
  mediaKey as mediaKeyOf,
  loadDecisions,
  listPlanHistory,
} from './manifest.mjs';
import { speakerSwitches, speakerStability, shortTurns } from './diarize.mjs';
import { createVersion } from './versions.mjs';

const round3 = (n) => Math.round(n * 1000) / 1000;

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

function cachePath(cacheDir, key, name) {
  return path.join(cacheDir, key, roundTag, name);
}

let roundTag = 'r5';

export async function runProduction({
  mediaPath,
  projectPath,
  create = null,
  concatExe,
  targetSeconds,
  settings,
  cacheDir,
  profile = 'standard',
  captions = true,
  cutpoints = true,
  round = 'r5',
  cleanup = true,
  previewPath = null,
  exportPath = null,
  diarization = {},
  llmFlags = {},
  force = false,
  onProgress,
}) {
  const previousVersion = existsSync(path.join(projectPath, 'project.concat'))
    ? createVersion(projectPath, { label: `${round}-before`, reason: 'AI 剪辑前自动保存' })
    : null;
  const artifactDir = path.join(projectPath, 'astra-ai');
  mkdirSync(artifactDir, { recursive: true });
  const llmLog = llmLogPath(projectPath);
  roundTag = round;

  // ---------------------------------------------------------------- analysis
  const analysis = await analyzeMedia({ mediaPath, settings, cacheDir, onProgress, force });
  const mediaName = path.basename(mediaPath);
  const duration = analysis.probe.duration;
  const key = mediaKeyOf(mediaPath, analysis.probe);
  const { runId, run, repeat } = beginRun(projectPath, {
    key,
    mediaPath,
    profile,
    targetSeconds,
    round,
  });
  onProgress?.({ phase: 'analyze', percent: 100, message: `素材 ${duration.toFixed(1)}s` });

  // ------------------------------------------------------------- diarization
  const diarFile = cachePath(cacheDir, analysis.key, 'diarization.json');
  let diar = null;
  let diarError = null;
  if (analysis.probe.hasAudio && diarization.enabled !== false) {
    if (!force && existsSync(diarFile)) {
      diar = readJson(diarFile);
      onProgress?.({ phase: 'diarize', percent: 100, message: `命中缓存：${diar.speakerCount} 个声纹簇` });
    } else {
      try {
        diar = await diarizeMedia({
          mediaPath,
          workDir: path.join(cacheDir, analysis.key, 'r5'),
          settings,
          speakers: diarization.speakers ?? null,
          threshold: Number(diarization.threshold ?? 0.6),
          models: defaultDiarizationModels(),
          onProgress,
        });
        writeJson(diarFile, diar);
      } catch (err) {
        diarError = err.message;
        onProgress?.({ phase: 'diarize', percent: 100, message: `说话人分离失败：${err.message.slice(0, 120)}` });
      }
    }
  } else if (analysis.probe.hasAudio) {
    onProgress?.({ phase: 'diarize', percent: 100, message: '按设置跳过说话人分离' });
  }

  const asrSegments = (analysis.asr?.segments || []).map((s, i) => ({
    index: i,
    start: s.start,
    end: s.end,
    text: s.text,
  }));
  const alignment = diar ? alignSpeakers(asrSegments, diar) : asrSegments.map((s) => ({ index: s.index ?? s.id, speaker: 'unknown' }));
  const speakers = diar ? speakerSummary(alignment, asrSegments) : [];

  // -------------------------------------------------------------- correction
  const corrector = await LlmClient.create({ role: 'corrector', flags: llmFlags.corrector, logPath: llmLog });
  // The glossary is part of the input: editing it must invalidate the cache,
  // otherwise a fixed term keeps the old wrong spelling forever.
  const glossaryHash = createHash('sha1').update(JSON.stringify(loadGlossary())).digest('hex').slice(0, 8);
  const corrFile = cachePath(
    cacheDir,
    analysis.key,
    `corrections-${(corrector.describe().model || 'none').replace(/[^\w.-]+/g, '_')}-${glossaryHash}.json`,
  );
  let corrections = null;
  if (!force && existsSync(corrFile)) {
    corrections = readJson(corrFile);
    onProgress?.({ phase: 'correct', percent: 100, message: `命中缓存：纠错 ${corrections.stats.applied} 句` });
  } else {
    corrections = await correctTranscript({
      segments: asrSegments,
      llm: corrector.configured ? corrector : null,
      onProgress,
    });
    writeJson(corrFile, corrections);
  }

  // ------------------------------------------------------------- candidates
  const cfg = settings?.analysis || {};
  const units = buildUnits(analysis.asr);
  const raw = buildCandidates(units, duration, {
    minSec: Number(cfg.minClipSec ?? 3.2),
    maxSec: Number(cfg.maxClipSec ?? 12),
    maxCandidates: Number(cfg.maxCandidates ?? 120),
  });
  if (!raw.length) throw new Error('没有生成任何候选片段');
  const candidates = raw.map((c, i) => ({
    ...c,
    id: i,
    text: correctedTextForWindow(corrections, c.start, c.end) || c.text,
  }));
  onProgress?.({ phase: 'plan', percent: 5, message: `候选 ${candidates.length} 个` });

  // ---------------------------------------------------------- understanding
  const analyst = await LlmClient.create({ role: 'analyst', flags: llmFlags.analyst, logPath: llmLog });
  if (!analyst.configured) throw new Error('未配置内容理解模型；设置 MAGPIE_BASE_URL / MAGPIE_API_KEY / MAGPIE_MODEL');
  const table = buildCandidateTable(candidates, { alignment, corrections, asrSegments });
  const tableHash = createHash('sha1')
    .update(JSON.stringify(table.map((c) => [c.id, c.text, c.speaker, c.lines, c.fragmentation])))
    .digest('hex')
    .slice(0, 16);
  const understandFile = cachePath(
    cacheDir,
    analysis.key,
    `understanding-${(analyst.describe().model || 'none').replace(/[^\w.-]+/g, '_')}-${tableHash}.json`,
  );
  let understanding = null;
  if (!force && existsSync(understandFile)) {
    understanding = readJson(understandFile);
    onProgress?.({ phase: 'understand', percent: 100, message: `命中缓存：保留 ${understanding.kept} 段` });
  } else {
    understanding = await understandContent({
      llm: analyst,
      candidates: table,
      mediaName,
      duration,
      topicHint: settings?.topicHint || '',
    });
    writeJson(understandFile, understanding);
  }
  // The model rates; these guards only remove keeps that the rubric already
  // calls worthless, and record why they went.
  understanding.verdicts = applyGuards(understanding.verdicts);
  understanding.kept = understanding.verdicts.filter((v) => v.keep).length;
  understanding.guarded = understanding.verdicts.filter((v) => v.guarded).length;
  understanding.candidates = table.length;
  writeJson(path.join(artifactDir, 'understanding.json'), understanding);
  onProgress?.({
    phase: 'understand',
    percent: 100,
    message: `模型保留 ${understanding.kept}/${table.length} 段：${understanding.title}`,
  });

  // ------------------------------------------------------------------ plans
  const built = buildPlans({
    verdicts: understanding.verdicts,
    targetSeconds,
    mediaPath,
    mediaName,
    mediaDuration: duration,
    understanding,
    meta: {
      analyst: analyst.describe(),
      corrector: corrector.describe(),
      diarization: diar ? { engine: diar.engine, speakers: diar.speakerCount, threshold: diar.threshold ?? null } : null,
    },
  });
  writeJson(path.join(artifactDir, 'plans.json'), built);
  for (const p of built.plans) onProgress?.({ phase: 'plan', percent: 60, message: planSummaryLine(p) });

  let chosen = built.plans.find((p) => p.profile === profile) || built.plans.find((p) => p.profile === 'standard') || built.plans[0];
  writeJson(path.join(artifactDir, 'plan-proposed.json'), chosen);

  // ---------------------------------------------------------- cut points
  // Judge where each segment starts and stops, against the word timestamps,
  // and pull a boundary back to the utterance it cuts into when it starts on
  // a pronoun, a connective or the middle of a sentence. Recorded before and
  // after, so the report can show the difference.
  let cutpointBefore = chosen;
  let cutpointsReport = null;
  if (cutpoints) {
    cutpointBefore = JSON.parse(JSON.stringify(chosen));
    const result = applyCutpoints(chosen, {
      asr: analysis.asr,
      scenes: analysis.scenes || null,
      turns: diar ? diar.turns || [] : [],
    });
    chosen = result.plan;
    cutpointsReport = {
      extended: result.extended,
      reports: result.reports,
    };
    writeJson(path.join(artifactDir, 'cutpoints-before.json'), {
      plan: cutpointBefore,
      reports: result.reports.map((r) => ({ index: r.index, sourceStart: r.contentStart, sourceEnd: r.contentEnd })),
    });
    onProgress?.({
      phase: 'cutpoints',
      percent: 100,
      message: `切点评估 ${result.reports.length} 段，回补 ${result.extended} 段`,
    });
  }
  archivePlan(projectPath, { ...chosen, runId, history: 'plan' }, runId);

  // ------------------------------------------------------------ edge cleanup
  // A kept beat often opens on "thanks for the gift" chatter. The analyst names
  // the outer courtesy lines; applyEdgeTrims enforces the mechanical limits, so
  // a model mistake can only ever trim an edge, never punch a hole.
  // This runs before the review so the reviewer grades the cut that will
  // actually be rendered, not the untrimmed proposal.
  let trimProposal = null;
  let trimError = null;
  let trims = [];
  let trimmedPlan = chosen;
  try {
    const trimmer = await LlmClient.create({ role: 'analyst', flags: llmFlags.analyst, logPath: llmLog });
    if (trimmer.configured) {
      trimProposal = await proposeEdgeTrims({
        llm: trimmer,
        plan: trimmedPlan,
        asrSegments,
        corrections,
        mediaName,
      });
      const cleaned = applyEdgeTrims(trimmedPlan, trimProposal, asrSegments, corrections);
      trimmedPlan = cleaned.plan;
      trims = cleaned.trims;
    }
  } catch (err) {
    trimError = err.message;
    onProgress?.({ phase: 'trim', percent: 100, message: `边缘修剪失败：${err.message.slice(0, 120)}` });
  }
  // Trailing "反正就是" is a mechanical cleanup and runs even when the model
  // edge pass is unavailable.
  const tail = trimTrailingFillers(trimmedPlan, analysis.asr);
  trimmedPlan = tail.plan;
  trims = [...trims, ...tail.trims];
  onProgress?.({
    phase: 'trim',
    percent: 100,
    message: trims.length
      ? `剪掉 ${trims.length} 处边缘（客套话/尾音），共 ${round3(trims.reduce((n, t) => n + t.removedSeconds, 0))}s`
      : '边缘客套话：无需修剪',
  });
  writeJson(path.join(artifactDir, 'trim.json'), { proposal: trimProposal, applied: trims, error: trimError });

  // ------------------------------------------------- independent review pass
  // The reviewer sees the trimmed cut before anything is rendered, and what it
  // calls worthless is cut. The exported file is therefore the reviewed plan,
  // not the proposal.
  const reviewer = await LlmClient.create({ role: 'evaluator', flags: llmFlags.evaluator, logPath: llmLog });
  let review = null;
  let reviewError = null;
  let finalPlan = trimmedPlan;
  let reviewRemovals = [];
  if (reviewer.configured) {
    const transcriptSample = candidates
      .map((c) => `${c.start.toFixed(0)}s ${c.text}`)
      .join('\n')
      .slice(0, 6000);
    try {
      review = await reviewPlan({ llm: reviewer, plan: trimmedPlan, understanding, transcriptSample });
      const applied = applyReview(trimmedPlan, review);
      finalPlan = applied.plan;
      reviewRemovals = applied.removed;
      onProgress?.({
        phase: 'review',
        percent: 100,
        message: `独立评审 ${review.verdict}，移除 ${reviewRemovals.length} 段`,
      });
    } catch (err) {
      reviewError = err.message;
      onProgress?.({ phase: 'review', percent: 100, message: `独立评审失败：${err.message.slice(0, 120)}` });
    }
  }
  writeJson(path.join(artifactDir, 'plan.json'), finalPlan);

  // The boundaries that actually go on the timeline are the trimmed ones, so
  // they are audited again - read only - to record the final cut-point quality.
  if (cutpoints) {
    const audit = auditCutpoints(finalPlan, {
      asr: analysis.asr,
      scenes: analysis.scenes || null,
      turns: diar ? diar.turns || [] : [],
    });
    cutpointsReport = { ...cutpointsReport, before: cutpointsReport?.reports || [], after: audit.reports };
    writeJson(path.join(artifactDir, 'cutpoints-final.json'), {
      reports: audit.reports,
      extended: audit.extended,
      trimmed: trims,
    });
  }

  // ------------------------------------------------------------------ apply
  const decisions = loadDecisions(projectPath);
  const applied = await applyPlan({
    plan: finalPlan,
    analysis,
    corrections,
    projectPath,
    create,
    concatExe,
    captions,
    decisions,
    replace: true,
    runId,
    mediaKey: key,
    profile: finalPlan.profile,
    targetSeconds,
    cleanup,
    previewPath,
    exportPath,
    exportCodec: String(settings?.exportCodec || 'h264'),
    exportCrf: Number(settings?.exportCrf ?? 20),
    exportPreset: String(settings?.exportPreset || 'medium'),
    onProgress,
  });
  writeJson(path.join(artifactDir, 'apply.json'), applied);

  // ------------------------------------------------------------- evaluation
  let measurements = null;
  if (exportPath && existsSync(exportPath)) {
    measurements = await measureExport({ exportPath, plan: finalPlan, settings, onProgress });
    writeJson(path.join(artifactDir, 'measurements.json'), measurements);
  }

  const metrics = planMetrics(finalPlan);
  const verdict = verdictOf({ measurements, review, metrics });
  const evaluation = {
    version: 1,
    at: new Date().toISOString(),
    planProfile: finalPlan.profile,
    metrics,
    measurements,
    review,
    reviewError,
    reviewRemovals,
    reviewer: reviewer.describe(),
    independent: Boolean(review && reviewer.describe().model !== analyst.describe().model),
    verdict,
  };
  writeJson(path.join(artifactDir, 'evaluation.json'), evaluation);

  // ------------------------------------------------------------------ report
  const result = {
    projectPath,
    analysis: path.join(artifactDir, 'analysis.json'),
    diarization: diar ? path.join(artifactDir, 'diarization.json') : null,
    corrections: path.join(artifactDir, 'corrections.json'),
    understanding: path.join(artifactDir, 'understanding.json'),
    plans: path.join(artifactDir, 'plans.json'),
    plan: path.join(artifactDir, 'plan.json'),
    evaluation: path.join(artifactDir, 'evaluation.json'),
    llmLog,
    title: chosen.title,
    summary: chosen.summary,
    topic: understanding.topic,
    runId,
    repeat,
    speakers,
    diarizationStability: diar ? speakerStability(diar) : null,
    diarizationSwitches: diar ? speakerSwitches(diar.turns || []) : [],
    diarizationShortTurns: diar ? shortTurns(diar.turns || []) : [],
    diarizationError: diarError,
    correctionStats: corrections.stats,
    correctionPending: corrections.segments.reduce((n, s) => n + (s.suggestions?.length || 0), 0),
    kept: understanding.kept,
    candidates: understanding.candidates,
    profiles: built.plans.map((p) => ({
      profile: p.profile,
      label: p.label,
      segments: p.segments.length,
      duration: p.outputDuration,
      meetsTarget: p.meetsTarget,
    })),
    chosen: {
      profile: finalPlan.profile,
      segments: finalPlan.segments.length,
      duration: finalPlan.outputDuration,
      meetsTarget: finalPlan.meetsTarget,
      proposedSegments: chosen.segments.length,
      proposedDuration: chosen.outputDuration,
      reviewRemoved: reviewRemovals.length,
      trimmed: trims.length,
    },
    trims,
    trimError,
    cutpoints: cutpointsReport,
    clips: applied.clips,
    captionLane: applied.captionLane,
    removedClips: applied.removedClips,
    removedLanes: applied.removedLanes,
    cleanup: applied.cleanup,
    captions: applied.captionCount,
    preview: applied.preview,
    export: applied.exported,
    verdict,
  };

  // Keep every artifact next to the project, not only in the cache.
  writeJson(path.join(artifactDir, 'analysis.json'), analysis);
  if (diar) writeJson(path.join(artifactDir, 'diarization.json'), diar);
  writeJson(path.join(artifactDir, 'corrections.json'), corrections);
  result.versions = {
    before: previousVersion,
    after: createVersion(projectPath, {
      label: `${round}-after`,
      reason: 'AI 剪辑完成',
      parent: previousVersion?.id || null,
    }),
  };
  return result;
}
