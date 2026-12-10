// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// Independent quality assessment.
//
// Two halves, on purpose:
//   * measurements — ffprobe / blackdetect / silencedetect / caption coverage,
//     which cannot be argued with;
//   * a review by a *different* model than the one that chose the segments,
//     which must answer per segment and quote what it saw.
//
// Neither half is allowed to say "looks good" without naming the evidence.

import { run, ffmpegBin, ffprobeBin } from './ffmpeg.mjs';

const round3 = (n) => Math.round(n * 1000) / 1000;

async function probeExport(file, settings) {
  const { stdout } = await run(ffprobeBin(settings), [
    '-v',
    'error',
    '-show_entries',
    'format=duration,size,bit_rate',
    '-show_entries',
    'stream=index,codec_type,codec_name,width,height,r_frame_rate,nb_frames,sample_rate,channels',
    '-of',
    'json',
    file,
  ]);
  const data = JSON.parse(stdout);
  const video = (data.streams || []).find((s) => s.codec_type === 'video') || null;
  const audio = (data.streams || []).find((s) => s.codec_type === 'audio') || null;
  return {
    duration: Number(data.format?.duration) || 0,
    size: Number(data.format?.size) || 0,
    bitRate: Number(data.format?.bit_rate) || 0,
    video,
    audio,
  };
}

function parseBlackDetect(stderr) {
  const hits = [];
  for (const line of stderr.split('\n')) {
    if (!line.includes('black_start')) continue;
    const start = Number((line.match(/black_start:([\d.]+)/) || [])[1]);
    const end = Number((line.match(/black_end:([\d.]+)/) || [])[1]);
    const dur = Number((line.match(/black_duration:([\d.]+)/) || [])[1]);
    if (Number.isFinite(start)) hits.push({ start: round3(start), end: round3(end), duration: round3(dur) });
  }
  return hits;
}

function parseSilenceDetect(stderr) {
  const starts = [];
  const hits = [];
  for (const line of stderr.split('\n')) {
    const s = line.match(/silence_start:\s*(-?[\d.]+)/);
    if (s) starts.push(Number(s[1]));
    const e = line.match(/silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/);
    if (e && starts.length) {
      hits.push({ start: round3(starts.pop()), end: round3(Number(e[1])), duration: round3(Number(e[2])) });
    }
  }
  return hits;
}

export async function measureExport({ exportPath, plan, settings = {}, onProgress }) {
  onProgress?.({ phase: 'measure', percent: 5, message: 'ffprobe 读取成片' });
  const probe = await probeExport(exportPath, settings);
  onProgress?.({ phase: 'measure', percent: 25, message: '黑帧检测' });
  const black = parseBlackDetect(
    (await run(ffmpegBin(settings), ['-hide_banner', '-v', 'info', '-i', exportPath, '-vf', 'blackdetect=d=0.08:pix_th=0.10', '-an', '-f', 'null', process.platform === 'win32' ? 'NUL' : '/dev/null'])).stderr,
  );
  onProgress?.({ phase: 'measure', percent: 55, message: '长静音检测' });
  const silences = parseSilenceDetect(
    (await run(ffmpegBin(settings), ['-hide_banner', '-v', 'info', '-i', exportPath, '-af', 'silencedetect=n=-45dB:d=1.2', '-vn', '-f', 'null', process.platform === 'win32' ? 'NUL' : '/dev/null'])).stderr,
  );

  const plannedDuration = Number(plan?.outputDuration) || 0;
  const durationDelta = round3(probe.duration - plannedDuration);
  const checks = {
    durationMatchesPlan: Math.abs(durationDelta) <= 0.15,
    durationDelta,
    noBlackFrames: black.length === 0,
    blackFrames: black,
    noLongSilence: silences.length === 0,
    longSilences: silences,
    hasVideo: Boolean(probe.video),
    hasAudio: Boolean(probe.audio),
    videoDurationOk: Boolean(probe.video),
    audioPresent: Boolean(probe.audio),
  };
  onProgress?.({
    phase: 'measure',
    percent: 100,
    message: `成片 ${probe.duration}s，黑帧 ${black.length}，长静音 ${silences.length}`,
  });
  return { probe, checks };
}

/** Metrics that compare two plans without asking a model anything. */
export function planMetrics(plan) {
  const segments = plan?.segments || [];
  const total = segments.reduce((n, s) => n + (Number(s.duration) || 0), 0);
  const shoutout = segments.filter((s) => s.category === 'shoutout');
  const chatter = segments.filter((s) => s.category === 'banter' || s.category === 'other');
  const lowValue = segments.filter((s) => Number(s.score) > 0 && Number(s.score) < 0.45);
  return {
    segments: segments.length,
    duration: round3(total),
    targetSeconds: plan?.targetSeconds ?? null,
    padding: plan?.targetSeconds ? round3(Math.max(0, total - plan.targetSeconds)) : 0,
    forcedToTarget: Boolean(plan?.targetSeconds && total >= plan.targetSeconds * 0.98 && lowValue.length > 0),
    shoutoutSegments: shoutout.length,
    shoutoutSeconds: round3(shoutout.reduce((n, s) => n + (Number(s.duration) || 0), 0)),
    chatterSegments: chatter.length,
    chatterSeconds: round3(chatter.reduce((n, s) => n + (Number(s.duration) || 0), 0)),
    lowValueSegments: lowValue.length,
    avgScore: segments.length
      ? round3(segments.reduce((n, s) => n + (Number(s.score) || 0), 0) / segments.length)
      : 0,
  };
}

const REVIEW_SYSTEM = `你是独立审片人。你没有参与剪辑，现在要挑毛病。

你会看到：成片的时间线（每段：时间、说话人、内容摘要、原始台词）、以及原素材的主题。

重要：这是剪辑后的成片。每段的 t 是它在**原素材**里的位置，成片里的顺序由时间线决定，两者本来就不一样。不要把「原素材位置」当成「成片位置」，更不要因此判定字幕错位。

逐段检查：
1. 这段是否独立可看？开头/结尾是否断在半句？
2. 这段是否有实际信息、观点、故事或情绪？还是纯寒暄、纯感谢、纯重复？
3. 这段是否和别的段落说同一件事？
4. 这段的台词是否和摘要对得上？
5. 这段的台词是不是由一堆 3–6 字碎片拼起来的（看 lines 与 avgLineChars）？是的话多半是抢话或转写破碎，判 low。

整体检查：
- 有没有为了凑时长塞进来的低价值段落？
- 有没有上下文跳跃（上一段和下一段接不上）？
- 字幕是否有明显错字（只报你能确认的）？
- 叙事是否连贯？

不要给"整体感觉不错"这种空话，每条结论都要指向具体段落 id。

输出严格 JSON：
{
 "verdict": "ship|needs_work|reject",
 "scores": {"coherence":<1-5>,"information":<1-5>,"redundancy":<1-5，5=非常重复>,"subtitleAccuracy":<1-5>},
 "segments": [{"id":<id>,"standalone":<true|false>,"value":"high|medium|low","duplicateOf":<id|null>,"issue":"<具体问题或空字符串>"}],
 "issues": ["<问题，指向 id>"],
 "summary": "两句话结论"
}`;

export async function reviewPlan({ llm, plan, understanding, transcriptSample = '' }) {
  if (!llm?.configured) throw new Error('未配置独立评审模型');
  const table = (plan.segments || []).map((s) => ({
    id: s.index,
    t: `${s.sourceStart}-${s.sourceEnd}`,
    dur: s.duration,
    speaker: s.speaker || 'unknown',
    summary: s.summary || '',
    text: String(s.text || '').slice(0, 160),
    lines: s.lines || [],
    avgLineChars: s.fragmentation ?? null,
    category: s.category || '',
    plannerScore: s.score,
  }));
  const user = [
    `素材主题：${understanding?.topic || ''}`,
    `成片共 ${table.length} 段，合计 ${plan.outputDuration}s，目标 ${plan.targetSeconds}s。`,
    JSON.stringify(table, null, 0),
    transcriptSample ? `\n原素材全文（节选，供判断上下文）：\n${transcriptSample}` : '',
  ].join('\n');
  const result = await llm.chatJson({
    system: REVIEW_SYSTEM,
    user: `${user}\n\n只返回 JSON，segments 覆盖全部 id。`,
    temperature: 0.15,
    // The reviewer is a reasoning model; 6000 was entirely spent on thinking
    // and the gateway returned an empty reply.
    maxTokens: 16000,
    label: 'review',
  });
  const data = result.data || {};
  const byId = new Map((data.segments || []).map((s) => [Number(s.id), s]));
  const perSegment = (plan.segments || []).map((s) => {
    const r = byId.get(s.index);
    return {
      id: s.index,
      start: s.sourceStart,
      end: s.sourceEnd,
      standalone: r ? Boolean(r.standalone) : null,
      value: r?.value || 'unknown',
      duplicateOf: r?.duplicateOf ?? null,
      issue: r?.issue || '',
      reviewed: Boolean(r),
    };
  });
  return {
    engine: 'independent-review',
    model: llm.describe().model,
    verdict: data.verdict || 'unknown',
    scores: data.scores || {},
    issues: data.issues || [],
    summary: data.summary || '',
    segments: perSegment,
    ms: result.ms,
    usage: result.usage,
  };
}

export function verdictOf({ measurements, review, metrics }) {
  // Two different things are being reported here. `problems` are hard
  // failures of the render or of the plan, and they flip the verdict. The
  // reviewer's "needs_work" is a judgement with named issues, not a broken
  // export, so it is surfaced as `notes` and keeps the run in
  // pass_with_notes instead of pretending everything is perfect.
  const problems = [];
  const notes = [];
  if (measurements && !measurements.checks.durationMatchesPlan) {
    problems.push(`成片时长与时间线差 ${measurements.checks.durationDelta}s`);
  }
  if (measurements && measurements.checks.blackFrames.length) problems.push(`黑帧 ${measurements.checks.blackFrames.length} 处`);
  if (measurements && measurements.checks.longSilences.length) problems.push(`长静音 ${measurements.checks.longSilences.length} 处`);
  if (metrics.shoutoutSegments) problems.push(`成片含打赏念稿 ${metrics.shoutoutSegments} 段`);
  if (metrics.forcedToTarget) problems.push('疑似为凑时长塞入低分段落');
  if (review?.verdict === 'reject') problems.push('独立评审判为 reject');
  if (review?.verdict === 'needs_work') {
    notes.push('独立评审判为 needs_work');
    for (const issue of (review.issues || []).slice(0, 6)) notes.push(String(issue));
  }
  const status = problems.length ? 'fail' : notes.length ? 'pass_with_notes' : 'pass';
  return {
    status,
    pass: problems.length === 0,
    problems,
    notes,
  };
}

/**
 * Let the independent reviewer remove what it called worthless.
 *
 * Only segments it marked `low` *and* explained are cut, and never more than
 * `maxRemovalRatio` of the plan: a reviewer that hates everything is a bug,
 * not an editor. The proposal is kept beside the result so the difference is
 * visible.
 */
export function applyReview(plan, review, { maxRemovalRatio = 0.4 } = {}) {
  if (!review || !Array.isArray(review.segments)) return { plan, removed: [], applied: false };
  const flagged = review.segments.filter((s) => s.value === 'low' && (s.issue || s.duplicateOf !== null));
  const cap = Math.max(1, Math.floor((plan.segments || []).length * maxRemovalRatio));
  const toRemove = new Set(flagged.slice(0, cap).map((s) => s.id));
  if (!toRemove.size) return { plan, removed: [], applied: false };

  const kept = [];
  let cursor = 0;
  for (const seg of plan.segments) {
    if (toRemove.has(seg.index)) continue;
    kept.push({ ...seg, timelineStart: round3(cursor) });
    cursor += Number(seg.duration) || 0;
  }
  const removed = (plan.segments || [])
    .filter((s) => toRemove.has(s.index))
    .map((s) => ({
      id: s.index,
      start: s.sourceStart,
      end: s.sourceEnd,
      duration: s.duration,
      summary: s.summary,
      why: (flagged.find((f) => f.id === s.index) || {}).issue || '独立评审判为低价值',
    }));
  const next = {
    ...plan,
    segments: kept,
    outputDuration: round3(cursor),
    meetsTarget: cursor >= (plan.targetSeconds || 0) * 0.9,
    reviewRemoved: removed,
  };
  return { plan: next, removed, applied: true };
}
