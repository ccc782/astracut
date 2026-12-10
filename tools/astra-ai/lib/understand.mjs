// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// Content understanding: ask a model what each candidate beat actually says,
// whether it stands on its own, and whether it is worth keeping.
//
// The model sees only the candidate table built from real ASR timestamps. It
// cannot add a segment, move one, or invent a time: ids outside the table are
// dropped, and every field is clamped to its documented range before use.

const SYSTEM = `你是一名资深中文短视频剪辑师，负责判断素材里哪些段落值得留下。

你要看的是「这段话本身讲了什么」，不是「它说得响不响、长不长」。

判断标准：
- 有具体信息、有观点、有故事、有冲突、有情绪转折、有笑点的段落，值得留。
- 纯感谢打赏、纯念ID、纯口播重复、纯语气词、无信息寒暄，一律删除，即使它很长、很响亮、句子很完整。
- 需要前文才能听懂、开头就半句话、结尾断在半句的段落，完整性低。
- 和别的段落说同一件事的，冗余度高。
- 不要因为「要凑够时长」而保留低价值段落。
- 转写可能有错别字，按你能理解的意思判断，不要因为错字就判为无价值。

以下这些必须 informationValue<=2 且 keep=false，不要因为「有情绪」「像聊天」就抬高：
- 猜某个人是谁、叫什么名字（「这大聪明是谁啊」「是他吗」）。
- 连续口头禅、语气词、单句重复（「没毛病吧」「哎呀兄弟」「他必须得看」）。
- 描述某人外貌、喝酒、走没走这类没有信息推进的碎片。
- 主播对观众的客套（感谢、欢迎、关注一下）。
- 由很多 3–6 字碎片拼起来的段落（看 lines 和 avgLineChars）：那是多人抢话或转写破碎，按 informationValue<=2、completeness<=2 处理。

反过来，只有同时满足「说了具体的事」或「有明确观点/冲突/转折」才算 informationValue>=3。

每个候选必须给出一行判断，不能漏，不能新增 id。

输出严格 JSON：
{
 "topic": "整段素材在讲什么，一句话",
 "title": "不超过16字的标题",
 "summary": "一句话概括",
 "segments": [
  {
   "id": <候选 id>,
   "summary": "这段具体说了什么，20字以内",
   "category": "story|opinion|banter|shoutout|intro|transition|other",
   "informationValue": <1-5>,
   "interest": <1-5>,
   "emotion": <1-5>,
   "completeness": <1-5>,
   "contextDependency": <1-5，1=独立可看，5=必须看前文>,
   "redundancy": <1-5，1=不重复，5=和别处重复>,
   "keep": <true|false>,
   "reason": "为什么留或删，一句话",
   "confidence": <0-1>
  }
 ]
}`;

const clamp = (n, lo, hi, fallback) => {
  const value = Number(n);
  if (!Number.isFinite(value)) return fallback;
  return Math.max(lo, Math.min(hi, value));
};

export function candidateScore(v) {
  // Weighted so information and interest dominate; completeness decides ties;
  // context and redundancy subtract. The model rates, this ranks.
  const info = clamp(v.informationValue, 1, 5, 1);
  const interest = clamp(v.interest, 1, 5, 1);
  const complete = clamp(v.completeness, 1, 5, 1);
  const emotion = clamp(v.emotion, 1, 5, 1);
  const context = clamp(v.contextDependency, 1, 5, 3);
  const redundancy = clamp(v.redundancy, 1, 5, 1);
  const raw =
    0.32 * info + 0.28 * interest + 0.16 * complete + 0.1 * emotion + 0.08 * (6 - context) + 0.06 * (6 - redundancy);
  return Math.round((raw / 5) * 1000) / 1000;
}

export function buildCandidateTable(candidates, { alignment = null, corrections = null, asrSegments = null } = {}) {
  const correctionByIndex = new Map((corrections?.segments || []).map((s) => [Number(s.index), s]));
  return candidates.map((c, i) => {
    const id = c.id ?? i;
    const speaker = alignment?.[id]?.speaker || 'unknown';
    // The raw ASR lines inside the beat. A chain of nine six-character
    // fragments reads very differently from one sentence, and both models
    // need to see that shape to judge it.
    const lines = (asrSegments || [])
      .filter((s) => Math.min(c.end, s.end) - Math.max(c.start, s.start) > 0.15)
      .map((s) => {
        const fixed = correctionByIndex.get(Number(s.index))?.corrected;
        return String(fixed || s.text || '').trim();
      })
      .filter(Boolean)
      .slice(0, 10);
    const avgLineChars = lines.length ? lines.reduce((n, t) => n + t.length, 0) / lines.length : 0;
    return {
      id,
      start: c.start,
      end: c.end,
      duration: c.duration,
      speaker,
      // The candidate already carries the text for its own window. Looking it
      // up by candidate id would read a different ASR segment's correction.
      text: String(c.text || '').replace(/\s+/g, ''),
      lines,
      fragmentation: Math.round(avgLineChars * 10) / 10,
      ruleScore: c.ruleScore,
    };
  });
}

const TITLE_SYSTEM = `你给一条已经剪好的短视频起标题。只输出 JSON：
{"topic":"整段在讲什么，一句话","title":"不超过16字","summary":"一句话概括"}`;

/**
 * Judge the candidates in batches.
 *
 * One call over the whole table made the model drift: the same material kept
 * six beats in one run and eight in the next, because each verdict was
 * influenced by everything else in the prompt. Six beats per call keeps the
 * comparison local and the answers repeatable, and it costs the same.
 */
export async function understandContent({ llm, candidates, mediaName, duration, topicHint = '', batchSize = 24, maxKeep = 6 }) {
  if (!llm?.configured) throw new Error('未配置内容理解模型');
  const table = candidates.map((c) => ({
    id: c.id,
    t: `${c.start.toFixed(2)}-${c.end.toFixed(2)}`,
    speaker: c.speaker,
    text: c.text,
    lines: c.lines,
    avgLineChars: c.fragmentation,
  }));

  const batches = [];
  for (let i = 0; i < table.length; i += batchSize) batches.push(table.slice(i, i + batchSize));

  const rawVerdicts = [];
  const calls = [];
  for (let b = 0; b < batches.length; b += 1) {
    const batch = batches[b];
    const user = [
      `素材：${mediaName}，总长 ${duration.toFixed(1)} 秒。`,
      topicHint ? `已知背景：${topicHint}` : '',
      `这是第 ${b + 1}/${batches.length} 批候选，共 ${batch.length} 条，逐条判断：`,
      JSON.stringify(batch, null, 0),
    ]
      .filter(Boolean)
      .join('\n');
    const result = await llm.chatJson({
      system: SYSTEM,
      user: `${user}\n\n只返回 JSON。segments 必须覆盖这 ${batch.length} 个 id。${
        maxKeep ? `整条素材最多保留 ${maxKeep} 段，必须真的取舍：先挑最好的，剩下的即使不难看也要 keep=false。` : ''
      }`,
      temperature: 0,
      maxTokens: 4000,
      label: `understand#${b + 1}`,
    });
    calls.push({ batch: b + 1, ids: batch.map((c) => c.id), ms: result.ms, usage: result.usage });
    for (const v of result.data?.segments || []) rawVerdicts.push(v);
  }

  const data = { segments: rawVerdicts };
  const byId = new Map();
  for (const v of data.segments || []) {
    const id = Number(v.id);
    if (!Number.isFinite(id)) continue;
    byId.set(id, v);
  }
  const known = new Set(candidates.map((c) => c.id));
  const unknownIds = [...byId.keys()].filter((id) => !known.has(id));

  const verdicts = candidates.map((c) => {
    const v = byId.get(c.id);
    if (!v) {
      return {
        id: c.id,
        start: c.start,
        end: c.end,
        duration: c.duration,
        speaker: c.speaker,
        text: c.text,
        summary: '',
        category: 'other',
        informationValue: 1,
        interest: 1,
        emotion: 1,
        completeness: 1,
        contextDependency: 5,
        redundancy: 1,
        keep: false,
        reason: '模型未评估该候选（缺失），按删除处理',
        confidence: 0,
        score: 0,
        missing: true,
      };
    }
    const normalized = {
      id: c.id,
      start: c.start,
      end: c.end,
      duration: c.duration,
      speaker: c.speaker,
      text: c.text,
      lines: c.lines || [],
      fragmentation: c.fragmentation ?? null,
      summary: String(v.summary || '').slice(0, 80),
      category: String(v.category || 'other'),
      informationValue: clamp(v.informationValue, 1, 5, 1),
      interest: clamp(v.interest, 1, 5, 1),
      emotion: clamp(v.emotion, 1, 5, 1),
      completeness: clamp(v.completeness, 1, 5, 1),
      contextDependency: clamp(v.contextDependency, 1, 5, 3),
      redundancy: clamp(v.redundancy, 1, 5, 1),
      keep: Boolean(v.keep),
      reason: String(v.reason || '').slice(0, 160),
      confidence: clamp(v.confidence, 0, 1, 0.5),
      missing: false,
    };
    normalized.score = candidateScore(normalized);
    return normalized;
  });

  const keptSummaries = verdicts.filter((v) => v.keep).map((v) => `- ${v.summary || v.text.slice(0, 40)}`);
  let headline = { topic: '', title: '', summary: '' };
  try {
    const head = await llm.chatJson({
      system: TITLE_SYSTEM,
      user: `素材：${mediaName}\n保留段落：\n${keptSummaries.join('\n') || '（无）'}\n\n只返回 JSON。`,
      temperature: 0,
      maxTokens: 400,
      label: 'headline',
    });
    headline = {
      topic: String(head.data?.topic || ''),
      title: String(head.data?.title || '').slice(0, 40),
      summary: String(head.data?.summary || ''),
    };
  } catch {
    headline = { topic: '', title: '', summary: '' };
  }

  return {
    version: 1,
    model: llm.describe().model,
    topic: headline.topic,
    title: headline.title,
    summary: headline.summary,
    batches: calls,
    candidates: verdicts.length,
    kept: verdicts.filter((v) => v.keep).length,
    unknownIds,
    ms: calls.reduce((n, c) => n + (c.ms || 0), 0),
    verdicts,
  };
}

function bigrams(text) {
  const set = new Set();
  const clean = String(text || '').replace(/\s+/g, '');
  for (let i = 0; i < clean.length - 1; i += 1) set.add(clean.slice(i, i + 2));
  return set;
}

function containment(a, b) {
  const A = bigrams(a);
  const B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const g of A) if (B.has(g)) hit += 1;
  return hit / A.size;
}

/**
 * Deterministic guards applied after the model has spoken.
 *
 * These exist because a model rating a chatty clip as "story" once is enough
 * to put filler in the cut. They only ever *remove* a keep, never add one, and
 * every removal is recorded so the plan can explain itself.
 */
export function applyGuards(verdicts) {
  const out = verdicts.map((v) => ({ ...v, guarded: null }));
  for (const v of out) {
    if (!v.keep) continue;
    if (v.category === 'shoutout') {
      v.keep = false;
      v.guarded = '打赏/念ID 段落一律不保留';
      continue;
    }
    if (v.informationValue <= 2 && v.interest <= 2) {
      v.keep = false;
      v.guarded = '信息量与趣味性都 <=2，按低价值处理';
    }
  }
  const kept = out.filter((v) => v.keep).sort((a, b) => b.score - a.score);
  for (let i = 0; i < kept.length; i += 1) {
    for (let j = i + 1; j < kept.length; j += 1) {
      const a = kept[i];
      const b = kept[j];
      if (!b.keep) continue;
      const sim = Math.max(containment(a.text, b.text), containment(b.text, a.text));
      if (sim >= 0.6) {
        b.keep = false;
        b.guarded = `与 #${a.id} 内容重复（相似度 ${sim.toFixed(2)}），保留分数更高的一条`;
      }
    }
  }
  return out;
}
