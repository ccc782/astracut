// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// Turning verdicts into three real edit plans.
//
// The target length is a hint, not a quota. A plan is allowed to come in
// short; it is never padded with material the model judged worthless. Each
// plan says which segments it dropped and why, so a human can argue with it.

const round3 = (n) => Math.round(n * 1000) / 1000;

function overlaps(a, b) {
  return Math.min(a.sourceEnd, b.sourceEnd) - Math.max(a.sourceStart, b.sourceStart) > 0.05;
}

function toSegment(v, timelineStart) {
  return {
    index: v.id,
    sourceStart: round3(v.start),
    sourceEnd: round3(v.end),
    duration: round3(v.end - v.start),
    timelineStart: round3(timelineStart),
    text: v.text,
    speaker: v.speaker,
    lines: v.lines || [],
    fragmentation: v.fragmentation ?? null,
    score: v.score,
    category: v.category,
    summary: v.summary,
    reason: v.reason,
    confidence: v.confidence,
  };
}

function assemble(verdicts, chosen) {
  const ordered = [...chosen].sort((a, b) => a.start - b.start);
  let cursor = 0;
  const segments = [];
  for (const v of ordered) {
    segments.push(toSegment(v, cursor));
    cursor += v.end - v.start;
  }
  return { segments, duration: round3(cursor) };
}

function describeDrops(verdicts, keptIds) {
  return verdicts
    .filter((v) => !keptIds.has(v.id))
    .map((v) => ({
      id: v.id,
      start: round3(v.start),
      end: round3(v.end),
      score: v.score,
      category: v.category,
      reason: v.reason || (v.missing ? '模型未评估' : '未达到本方案的保留门槛'),
    }));
}

/**
 * Build the three plans. `profile` names them for the UI; the numbers are the
 * only difference between them, and every threshold is recorded in the plan.
 */
export function buildPlans({ verdicts, targetSeconds, mediaPath, mediaName, mediaDuration, understanding, meta = {} }) {
  const eligible = verdicts.filter((v) => !v.missing && v.keep && v.category !== 'shoutout');
  const byScore = [...eligible].sort((a, b) => b.score - a.score);

  const pickWithin = (predicate, budget) => {
    const chosen = [];
    let total = 0;
    for (const v of byScore) {
      if (!predicate(v)) continue;
      if (chosen.some((c) => overlaps(c, v))) continue;
      if (budget && total + (v.end - v.start) > budget) continue;
      chosen.push(v);
      total += v.end - v.start;
    }
    return chosen;
  };

  const profiles = [
    {
      key: 'tight',
      label: '高质量精简版',
      note: '只留信息量最高、最独立成段的几条；允许明显短于目标时长。',
      chosen: pickWithin((v) => v.score >= 0.55 && v.informationValue >= 3 && v.completeness >= 2, targetSeconds * 0.55),
    },
    {
      key: 'standard',
      label: '信息完整版',
      note: '保留模型判定值得留的段落；超过目标时长 15% 时从最低分开始砍，不向下补齐。',
      chosen: pickWithin((v) => v.score >= 0.5, targetSeconds * 1.15),
    },
    {
      key: 'rich',
      label: '相对丰富版',
      note: '门槛降到 0.42，允许补入分数尚可的过渡段落，上限为目标时长的 1.35 倍。',
      chosen: pickWithin((v) => v.score >= 0.42, targetSeconds * 1.35),
    },
  ];

  const plans = profiles.map((profile) => {
    let chosen = profile.chosen;
    let fallback = null;
    if (!chosen.length) {
      // Nothing cleared the bar. Say so and keep the single best beat rather
      // than inventing a plan out of noise.
      chosen = byScore.slice(0, 1);
      fallback = '没有段落达到保留门槛，只保留最高分的一条作为素材摘要';
    }
    const { segments, duration } = assemble(verdicts, chosen);
    const keptIds = new Set(segments.map((s) => s.index));
    return {
      id: `plan_${profile.key}`,
      profile: profile.key,
      label: profile.label,
      note: profile.note,
      title: understanding?.title || mediaName,
      summary: understanding?.summary || '',
      mediaPath,
      mediaName,
      mediaDuration,
      targetSeconds,
      outputDuration: duration,
      meetsTarget: duration >= targetSeconds * 0.9,
      fallback,
      thresholds: { tight: 'score>=0.55 & info>=3', standard: 'score>=0.5', rich: 'score>=0.42' },
      segments,
      dropped: describeDrops(verdicts, keptIds),
      engine: {
        ...meta,
        plan: 'llm-verdicts',
      },
    };
  });

  return { plans, eligible: eligible.length, total: verdicts.length };
}

export function planSummaryLine(plan) {
  return `${plan.label}：${plan.segments.length} 段 / ${plan.outputDuration}s（目标 ${plan.targetSeconds}s${
    plan.meetsTarget ? '' : '，未凑满'
  }）`;
}
