// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// ASR correction with an audit trail. Two passes:
//   1. a glossary of terms this material is known to break, applied
//      deterministically with a high confidence and a named source;
//   2. a model pass for homophones the glossary does not cover.
//
// Nothing is silently rewritten. Every change keeps the original, the reason,
// the evidence and a confidence, and only changes at or above `acceptAt` reach
// the subtitles. Everything below it is kept as a suggestion for a human.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const GLOSSARY_PATH = path.join(here, '..', 'data', 'glossary.zh.json');

export function loadGlossary(file = GLOSSARY_PATH) {
  const raw = JSON.parse(readFileSync(file, 'utf8'));
  return raw.terms || [];
}

/** Apply the glossary to one string; returns the new text and the edits. */
export function applyGlossary(text, terms) {
  let out = String(text || '');
  const edits = [];
  for (const entry of terms) {
    for (const alias of entry.aliases || []) {
      if (!alias || !out.includes(alias)) continue;
      const before = out;
      out = out.split(alias).join(entry.term);
      if (out !== before) {
        edits.push({
          from: alias,
          to: entry.term,
          kind: entry.kind || 'term',
          reason: `词表：${alias} → ${entry.term}`,
          evidence: entry.source || 'glossary',
          confidence: 0.95,
          by: 'glossary',
        });
      }
    }
  }
  return { text: out, edits };
}

const CORRECTION_SYSTEM = `你是一名中文语音转写校对员。你只做一件事：找出 ASR 明显听错的地方并修正。

规则（违反任何一条都不要改）：
1. 只改专有名词、品牌、人名、机构名、成语、法律术语、平台名的同音/近音错误。
2. 不许润色、不许改语气、不许补全句子、不许删口头禅、不许把口语改成书面语。
3. 如果原句意思完整、只是啰嗦，一律不改。
4. 拿不准就不改，并把置信度写低。
5. 每条修改都要给出依据：是词表命中、上下文推断、还是同音字。

输出严格 JSON：
{"corrections":[{"index":<原句序号>,"original":"<原句>","corrected":"<改后整句>","kind":"proper_noun|brand|person|homophone|legal|idiom|other","reason":"<为什么>","evidence":"glossary|context|homophone","confidence":<0..1>}]}
没有需要修改的就返回 {"corrections":[]}。`;

const SEMANTIC_SYSTEM = `你是一名中文字幕审校员，做的是第二遍"讲不通"的检查。

第一遍已经修了明显的同音错字。这一遍只做一件事：把每一句话按它真正想表达的意思默读一遍。如果某个词按字面意思在语境里讲不通，而换成一个同音或近音的词就通顺了，就把它作为候选提出来。

重点类型：
- 法律/刑事语境里，"这软件了"这类听错常常是"这软禁了""这拘留了"。
- 宣传/通知语境里，"通电全网"常常是"通知全网"。
- 直播口语里，品牌、人名、平台功能名、成语被听成别的同音词。

规则：
1. 只做同音/近音词替换，不润色、不删口头禅、不改语气、不补全句子。
2. 候选句和原句除被替换的词以外必须一模一样；替换范围控制在两三个字内。
3. 拿不准就给低置信度，或者不要提。
4. 如果原句本来就通顺，不要为了凑数而改。

输出严格 JSON：
{"proposals":[{"index":<原句序号>,"original":"<原句>","candidate":"<候选整句>","kind":"homophone|near_homophone|context","reason":"<语境为什么讲不通，替换后为什么通顺>","confidence":<0..1>}]}
没有把握的就返回 {"proposals":[]}。`;

function bigramSimilarity(a, b) {
  const grams = (s) => {
    const set = new Set();
    for (let i = 0; i < s.length - 1; i += 1) set.add(s.slice(i, i + 2));
    return set;
  };
  const A = grams(a);
  const B = grams(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const g of A) if (B.has(g)) hit += 1;
  return hit / Math.max(A.size, B.size);
}

/**
 * Correct a transcript.
 *
 * `segments` is [{index, start, end, text}]. Returns the same list with
 * `original`, `corrected`, `applied`, `confidence`, `edits` and `suggestions`.
 */
export async function correctTranscript({ segments, llm = null, glossary = null, acceptAt = 0.75, semantic = true, onProgress }) {
  const terms = glossary || loadGlossary();
  const work = segments.map((seg, i) => {
    const index = seg.index ?? i;
    const original = String(seg.text || '');
    const { text, edits } = applyGlossary(original, terms);
    return {
      index,
      start: seg.start,
      end: seg.end,
      original,
      corrected: text,
      confidence: edits.length ? 0.95 : 1,
      applied: edits.length > 0,
      edits,
      suggestions: [],
    };
  });

  const glossaryHits = work.reduce((n, s) => n + s.edits.length, 0);
  onProgress?.({ phase: 'correct', percent: 30, message: `词表命中 ${glossaryHits} 处` });

  let llmMeta = { used: false, model: null, error: null };
  if (llm?.configured && work.length) {
    const numbered = work.map((s) => `${s.index}\t${s.corrected}`).join('\n');
    const glossaryList = terms.map((t) => `${t.term}（常见错写：${(t.aliases || []).join('、')}）`).join('\n');
    try {
      const result = await llm.chatJson({
        system: CORRECTION_SYSTEM,
        user: `已知词表：\n${glossaryList}\n\n转写全文（序号\\t文本）：\n${numbered}\n\n只返回 JSON。`,
        temperature: 0.1,
        maxTokens: 6000,
        label: 'correct',
      });
      llmMeta = { used: true, model: llm.describe().model, error: null, ms: result.ms, usage: result.usage };
      const byIndex = new Map(work.map((s) => [s.index, s]));
      for (const c of result.data?.corrections || []) {
        const target = byIndex.get(Number(c.index));
        if (!target) continue;
        const corrected = String(c.corrected || '').trim();
        if (!corrected || corrected === target.corrected) continue;
        const confidence = Math.max(0, Math.min(1, Number(c.confidence) || 0));
        // Guard against a model that rewrites instead of correcting: a genuine
        // homophone fix keeps most of the sentence.
        const similarity = bigramSimilarity(target.corrected, corrected);
        if (similarity < 0.55) {
          target.suggestions.push({
            corrected,
            kind: c.kind || 'other',
            reason: c.reason || '',
            evidence: c.evidence || 'model',
            confidence,
            rejectedBecause: `改动过大（相似度 ${similarity.toFixed(2)}），疑似改写而非纠错`,
          });
          continue;
        }
        if (confidence >= acceptAt) {
          target.edits.push({
            from: target.corrected,
            to: corrected,
            kind: c.kind || 'other',
            reason: c.reason || '模型纠错',
            evidence: c.evidence || 'model',
            confidence,
            by: 'model',
          });
          target.corrected = corrected;
          target.confidence = Math.min(target.confidence, confidence);
          target.applied = true;
        } else {
          target.suggestions.push({
            corrected,
            kind: c.kind || 'other',
            reason: c.reason || '',
            evidence: c.evidence || 'model',
            confidence,
            rejectedBecause: `置信度 ${confidence.toFixed(2)} 低于采纳阈值 ${acceptAt}`,
          });
        }
      }
    } catch (err) {
      llmMeta = { used: false, model: llm.describe().model, error: err.message };
      onProgress?.({ phase: 'correct', percent: 40, message: `纠错模型失败，仅用词表：${err.message.slice(0, 80)}` });
    }
  }

  // Second pass: words that read as gibberish in context. These are never
  // applied on their own; they become proposals a human decides on, which is
  // what keeps a model's guess out of the subtitles when it is only plausible.
  let semanticMeta = { used: false, model: null, error: null, proposals: 0 };
  if (semantic && llm?.configured && work.length) {
    const numbered = work.map((s) => `${s.index}\t${s.corrected}`).join('\n');
    try {
      const result = await llm.chatJson({
        system: SEMANTIC_SYSTEM,
        user: `转写全文（序号\\t文本）：\n${numbered}\n\n只返回 JSON。`,
        temperature: 0,
        maxTokens: 6000,
        label: 'correct-semantic',
      });
      semanticMeta = {
        used: true,
        model: llm.describe().model,
        error: null,
        proposals: 0,
        ms: result.ms,
        usage: result.usage,
      };
      const byIndex = new Map(work.map((s) => [s.index, s]));
      const seen = new Set();
      for (const p of result.data?.proposals || []) {
        const target = byIndex.get(Number(p.index));
        if (!target) continue;
        const candidate = String(p.candidate || '').trim();
        if (!candidate || candidate === target.corrected) continue;
        const similarity = bigramSimilarity(target.corrected, candidate);
        if (similarity < 0.45) continue;
        const key = `${target.index}|${candidate}`;
        if (seen.has(key)) continue;
        seen.add(key);
        target.suggestions.push({
          corrected: candidate,
          kind: p.kind || 'homophone',
          reason: p.reason || '',
          evidence: 'context-semantic',
          confidence: Math.max(0, Math.min(1, Number(p.confidence) || 0)),
        });
        semanticMeta.proposals += 1;
      }
    } catch (err) {
      semanticMeta = { used: false, model: llm.describe().model, error: err.message, proposals: 0 };
      onProgress?.({ phase: 'correct', percent: 60, message: `语义纠错候选失败，忽略：${err.message.slice(0, 80)}` });
    }
  }

  const applied = work.filter((s) => s.applied).length;
  const suggestions = work.reduce((n, s) => n + s.suggestions.length, 0);
  onProgress?.({
    phase: 'correct',
    percent: 100,
    message: `纠错 ${applied} 句，待人工确认 ${suggestions} 条（语义候选 ${semanticMeta.proposals}）`,
  });
  return {
    version: 1,
    engine: llmMeta.used ? 'glossary+model' : 'glossary',
    model: llmMeta.model,
    modelError: llmMeta.error,
    semantic,
    semanticMeta,
    acceptAt,
    glossaryTerms: terms.length,
    stats: { segments: work.length, applied, suggestions, glossaryEdits: glossaryHits, semanticProposals: semanticMeta.proposals },
    segments: work,
  };
}

/**
 * Text for an arbitrary window, taken from the corrected segments that fall
 * inside it. Used to hand a candidate beat to the understanding model with the
 * fixed spelling while keeping the timestamps the ASR produced.
 */
export function correctedTextForWindow(corrections, start, end, { minOverlap = 0.2 } = {}) {
  const parts = [];
  for (const seg of corrections?.segments || []) {
    const overlap = Math.min(end, seg.end) - Math.max(start, seg.start);
    if (overlap <= minOverlap) continue;
    parts.push(seg.corrected || seg.original);
  }
  return parts.join('');
}
