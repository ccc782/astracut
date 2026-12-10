/**
 * Rough-cut planning: turn ASR + shot boundaries into a structured edit plan.
 *
 * Two layers, both real:
 *  1. deterministic segmentation + scoring (always available, no model),
 *  2. optional LLM ranking over the candidate list (Ollama / OpenAI-compatible).
 *
 * The LLM never invents timestamps: it can only pick indices from the
 * candidate table produced by layer 1.
 */

const END_PUNCT = /[。！？!?…；;]$/;
const HOOK_WORDS = [
  '但是', '结果', '所以', '因为', '然后', '居然', '竟然', '没想到', '直接', '最后',
  '说实话', '重点', '问题', '为什么', '怎么', '其实', '告诉你', '记住', '千万',
  '证据', '报警', '起诉', '还钱', '骗', '假', '真相', '关键', '突然', '当场',
];
const FILLER = /^(嗯+|啊+|呃+|额+|哦+|那个|就是|然后呢?|对吧|是吧|这个)+$/;
// Live recordings spend a large share of their runtime on donation and
// follower shout-outs ("感谢 xx 送的火箭"). Those beats are loud and long, so a
// pure length/speech-rate score loves them, but they carry no story. Counting
// the shout-out tokens is enough to push them below real content.
const THANKS = /感谢|谢谢|多谢|送的|送我的|礼物|打赏|关注一下|点个关注|点赞|刷个|火箭|嘉年华|小心心/g;
// A take that stops on a connector is a false start: the speaker was about to
// say more and the recorder kept rolling. Prefer the take that finishes.
const DANGLING = /(而且|然后|因为|所以|但是|就是|那个|可是|不过|还有|以及|——|…|\.\.\.)[。.!?！？,，\s]*$/;

const clamp01 = (n) => Math.max(0, Math.min(1, n));
const round2 = (n) => Math.round(n * 100) / 100;
const round3 = (n) => Math.round(n * 1000) / 1000;

export function buildUnits(asr) {
  const words = [];
  for (const seg of asr?.segments || []) {
    for (const w of seg.words || []) {
      const text = String(w.word || '').trim();
      if (!text) continue;
      words.push({ start: Number(w.start), end: Number(w.end), word: text });
    }
  }
  if (!words.length) {
    return (asr?.segments || [])
      .filter((s) => String(s.text || '').trim())
      .map((s) => ({ start: s.start, end: s.end, text: String(s.text).trim() }));
  }

  const units = [];
  let current = null;
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (!current) current = { start: w.start, end: w.end, text: w.word };
    else {
      current.text += w.word;
      current.end = w.end;
    }
    const next = words[i + 1];
    const gap = next ? next.start - w.end : 0;
    const long = current.text.replace(/\s/g, '').length >= 36;
    if (!next || END_PUNCT.test(w.word) || gap > 0.62 || long) {
      const text = current.text.trim();
      if (text) units.push({ start: round3(current.start), end: round3(current.end), text });
      current = null;
    }
  }
  return units;
}

function scoreCandidate(text, duration) {
  const clean = text.replace(/\s/g, '');
  const chars = clean.length;
  const cps = chars / Math.max(0.8, duration);
  let hooks = 0;
  for (const word of HOOK_WORDS) if (clean.includes(word)) hooks += 1;
  const hasQuestion = /[？?]/.test(clean);
  const hasExclaim = /[！!]/.test(clean);
  const hasNumber = /\d|[一二三四五六七八九十百千万亿]{2,}/.test(clean);
  const complete = END_PUNCT.test(clean) || /[。！？!?]$/.test(text.trim());
  const filler = FILLER.test(clean) || chars < 6;
  // A transcript made mostly of digits is a price list or a scoreboard read
  // aloud, not a story beat. Keep it out of the rough cut unless nothing else
  // exists.
  const cjk = (clean.match(/[\u4e00-\u9fff]/g) || []).length;
  const numberHeavy = chars > 0 && cjk / chars < 0.25;
  const dangling = DANGLING.test(String(text).trim());
  const thanks = (clean.match(THANKS) || []).length;
  // Six shout-out tokens inside one beat is a pure read-out; one or two is
  // normal speech and only costs a little.
  const shoutout = Math.min(1, thanks / 6);

  let score =
    0.34 * clamp01(cps / 5.6) +
    0.28 * clamp01(hooks / 3) +
    0.12 * (hasQuestion || hasExclaim ? 1 : 0) +
    0.10 * (hasNumber ? 1 : 0) +
    0.10 * (complete ? 1 : 0) +
    0.06;
  if (filler) score -= 0.45;
  if (numberHeavy) score -= 0.3;
  if (dangling) score -= 0.22;
  score -= 0.5 * shoutout;
  if (duration < 2.5) score -= 0.25;
  if (duration > 16) score -= 0.15;

  return {
    score: Math.max(0, Math.min(1, score)),
    features: {
      chars,
      charsPerSec: round2(cps),
      hooks,
      hasQuestion,
      hasExclaim,
      hasNumber,
      complete,
      filler,
      thanks,
      shoutout: round2(shoutout),
    },
  };
}

/**
 * Partition the transcript into non-overlapping "beats" of roughly 6-12s,
 * aligned to sentence boundaries. Non-overlap is what makes a rough cut feel
 * like an edit instead of "take the first N seconds".
 */
export function buildCandidates(units, duration, { minSec = 4, maxSec = 12, softTarget = 7.5, maxCandidates = 120 } = {}) {
  const out = [];
  let i = 0;
  while (i < units.length) {
    let j = i;
    let end = units[i].end;
    while (j + 1 < units.length) {
      const nextEnd = units[j + 1].end;
      if (nextEnd - units[i].start > maxSec) break;
      if (end - units[i].start >= softTarget) break;
      j += 1;
      end = nextEnd;
    }
    const text = units
      .slice(i, j + 1)
      .map((u) => u.text)
      .join('');
    const dur = end - units[i].start;
    const { score, features } = scoreCandidate(text, dur);
    out.push({
      start: round2(units[i].start),
      end: round2(end),
      duration: round2(dur),
      text,
      ruleScore: round3(score),
      features,
    });
    i = j + 1;
  }

  // A single beat shorter than minSec is usually a stray word; merge it into
  // its predecessor so it cannot win selection on a technicality.
  for (let k = out.length - 1; k > 0; k -= 1) {
    if (out[k].duration < Math.min(2.2, minSec)) {
      const prev = out[k - 1];
      const merged = { ...prev, end: out[k].end, duration: round2(out[k].end - prev.start), text: prev.text + out[k].text };
      if (merged.duration <= maxSec * 1.3) {
        const scored = scoreCandidate(merged.text, merged.duration);
        out[k - 1] = { ...merged, ruleScore: round3(scored.score), features: scored.features };
        out.splice(k, 1);
      }
    }
  }

  if (!out.length && duration > 0) {
    const text = units.map((u) => u.text).join('');
    const score = scoreCandidate(text, duration);
    out.push({
      start: 0,
      end: round2(duration),
      duration: round2(duration),
      text,
      ruleScore: round3(score.score),
      features: score.features,
    });
  }
  return out.slice(0, maxCandidates);
}

/** Keep rule-diverse candidates for the prompt: top scored + even time coverage. */
export function shortlist(candidates, limit = 40) {
  if (candidates.length <= limit) return [...candidates].sort((a, b) => a.start - b.start);
  const byScore = [...candidates].sort((a, b) => b.ruleScore - a.ruleScore);
  const picked = [];
  const seen = new Set();
  const take = (c) => {
    const key = `${c.start}|${c.end}`;
    if (seen.has(key) || picked.length >= limit) return false;
    seen.add(key);
    picked.push(c);
    return true;
  };
  // Half from the top of the ranking.
  for (const c of byScore.slice(0, Math.floor(limit * 0.6))) take(c);
  // Half spread across the timeline so the model sees the whole story.
  const ordered = [...candidates].sort((a, b) => a.start - b.start);
  const step = Math.max(1, Math.floor(ordered.length / (limit - picked.length + 1)));
  for (let i = 0; i < ordered.length && picked.length < limit; i += step) take(ordered[i]);
  return picked.sort((a, b) => a.start - b.start);
}

function extractJson(text) {
  const raw = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(raw);
  } catch {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(raw.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function callJudge(judge, messages, timeoutMs = 120_000) {
  const base = String(judge.baseUrl || '').replace(/\/+$/, '');
  const headers = { 'content-type': 'application/json' };
  if (judge.apiKey) headers.authorization = `Bearer ${judge.apiKey}`;
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: judge.model,
      messages,
      temperature: 0.3,
      max_tokens: 1600,
      stream: false,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`judge ${res.status}: ${text.slice(0, 400)}`);
  const data = JSON.parse(text);
  return String(data?.choices?.[0]?.message?.content || '');
}

export async function judgePicks({ mediaName, candidates, targetSeconds, judge, onProgress }) {
  if (!judge || judge.provider === 'off' || !judge.baseUrl || !judge.model) {
    return { picks: null, title: '', summary: '', engine: 'rules' };
  }
  const list = candidates.map((c, i) => ({
    i,
    s: c.start,
    e: c.end,
    t: c.text.slice(0, 70),
  }));
  const maxPicks = Math.max(3, Math.min(10, Math.ceil(targetSeconds / 7)));
  const prompt = [
    `你在给一条视频做粗剪。素材名：${mediaName}。`,
    `下面是自动切出的候选片段（i=编号，s/e=源视频秒数，t=台词）。`,
    JSON.stringify(list),
    '',
    `任务：选出总时长约 ${Math.round(targetSeconds)} 秒的片段，组成叙事完整、开头有钩子的一条粗剪。`,
    '规则：',
    '- 只能从上面的列表里选，i 必须是列表中的编号。',
    `- 最多选 ${maxPicks} 段；选中的片段之间不能有时间重叠。`,
    '- 优先保留冲突、反转、数字、金句、提问、证据；删掉寒暄、重复、无信息量的片段。',
    '- 选中片段按时间先后能连成一个完整故事。',
    '- 不要编造列表以外的时间或台词。',
    '只输出 JSON，不要任何解释文字：',
    '{"title":"不超过16字的标题","summary":"一句话概括","picks":[{"i":0,"score":9,"reason":"保留原因"}]}',
    `picks 数组长度必须 <= ${maxPicks}，score 用 1-10 表示重要程度且不要全部相同。`,
  ].join('\n');

  onProgress?.({ phase: 'judge', percent: 0, message: `调用 ${judge.model} 评估 ${candidates.length} 个候选` });
  const content = await callJudge(judge, [
    { role: 'system', content: '你是严谨的短视频剪辑师，只输出合法 JSON。' },
    { role: 'user', content: prompt },
  ]);
  const parsed = extractJson(content);
  if (!parsed || !Array.isArray(parsed.picks)) {
    throw new Error(`模型没有返回可解析的 picks: ${content.slice(0, 200)}`);
  }
  const picks = parsed.picks
    .map((p) => ({
      index: Number(p.i),
      score: Number(p.score) || 0,
      reason: String(p.reason || `模型评分 ${Number(p.score) || 0}/10`),
    }))
    .filter((p) => Number.isInteger(p.index) && p.index >= 0 && p.index < candidates.length);
  if (!picks.length) throw new Error('模型没有选中任何合法候选');
  picks.sort((a, b) => b.score - a.score);
  if (picks.length > maxPicks) picks.length = maxPicks;
  return {
    picks,
    title: String(parsed.title || '').slice(0, 40),
    summary: String(parsed.summary || '').slice(0, 160),
    engine: `llm:${judge.model}`,
  };
}

function pickByRules(candidates, targetSeconds) {
  const ranked = [...candidates].sort((a, b) => b.ruleScore - a.ruleScore);
  const chosen = [];
  let total = 0;
  for (const c of ranked) {
    if (chosen.length >= 12) break;
    if (total >= targetSeconds * 0.98) break;
    chosen.push({ candidate: c, score: c.ruleScore * 10, reason: `规则评分 ${c.ruleScore.toFixed(2)}` });
    total += c.duration;
  }
  return chosen;
}

/** Normalise transcript text for repeat detection: letters and digits only. */
function textKey(text) {
  return String(text || '').replace(/[^\p{L}\p{N}]/gu, '');
}

function bigrams(text) {
  const out = new Set();
  for (let i = 0; i + 1 < text.length; i += 1) out.add(text.slice(i, i + 2));
  return out;
}

/** Containment similarity: how much of the shorter line is in the longer. */
function similarText(a, b) {
  const left = bigrams(a);
  const right = bigrams(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const gram of left) if (right.has(gram)) shared += 1;
  return shared / Math.min(left.size, right.size);
}

/**
 * Raw footage repeats itself: a false start, then the take again, then the
 * same sentence later. Overlap removal does not catch that because the
 * timestamps differ. This pass compares the words and keeps the higher-ranked
 * of two near-identical beats, so a rough cut does not say the same thing
 * twice.
 */
function dedupeRepeats(entries) {
  const kept = [];
  for (const entry of [...entries].sort((a, b) => b.rank - a.rank)) {
    const key = textKey(entry.candidate.text);
    const duplicate = kept.find((other) => {
      const otherKey = textKey(other.candidate.text);
      if (!key || !otherKey) return false;
      if (Math.abs(other.candidate.start - entry.candidate.start) < 1.2) return false;
      if (similarText(key, otherKey) >= 0.72) return true;
      return key.length >= 6 && otherKey.length >= 6 && (key.includes(otherKey) || otherKey.includes(key));
    });
    if (!duplicate) kept.push(entry);
    else if (!DANGLING.test(String(entry.candidate.text).trim()) && DANGLING.test(String(duplicate.candidate.text).trim())) {
      // The kept take is the false start; the one just seen finishes the
      // thought, so it wins even though the false start scored higher.
      kept[kept.indexOf(duplicate)] = entry;
    }
  }
  return kept;
}

/** Drop heavy overlaps, keep the higher-scored one. */
function dedupeOverlaps(entries) {
  const sorted = [...entries].sort((a, b) => b.score - a.score);
  const kept = [];
  for (const entry of sorted) {
    const c = entry.candidate;
    const clash = kept.find((k) => {
      const o = k.candidate;
      const inter = Math.min(c.end, o.end) - Math.max(c.start, o.start);
      if (inter <= 0) return false;
      const shorter = Math.min(c.duration, o.duration);
      return inter > Math.min(0.55, shorter * 0.18);
    });
    if (!clash) kept.push(entry);
  }
  return kept;
}

export function composePlan({
  mediaPath,
  mediaName,
  mediaDuration,
  candidates,
  judged,
  targetSeconds,
  asrMeta,
  sceneMeta,
  silenceMeta,
}) {
  const useLlm = Boolean(judged?.picks);
  let entries;
  if (useLlm) {
    entries = judged.picks.map((p) => {
      const candidate = candidates[p.index];
      return {
        candidate,
        score: p.score,
        reason: p.reason,
        // Hybrid rank: the model judges meaning, the rule layer keeps it honest
        // when a small model returns flat scores.
        rank: 0.62 * Math.min(1, Math.max(0, p.score / 10)) + 0.38 * candidate.ruleScore,
      };
    });
  } else {
    entries = pickByRules(candidates, targetSeconds).map((e) => ({ ...e, rank: e.candidate.ruleScore }));
  }
  entries = dedupeOverlaps(entries);
  entries = dedupeRepeats(entries);

  // Story-arc coverage: a rough cut that only uses the first minute of a
  // three-minute story is not a cut. Make sure setup / middle / ending each
  // have a representative beat when one exists.
  const actOf = (t) => Math.min(2, Math.floor((t / Math.max(0.1, mediaDuration)) * 3));
  const covered = new Set(entries.map((e) => actOf((e.candidate.start + e.candidate.end) / 2)));
  const coverageEntries = [];
  if (entries.length >= 2 && mediaDuration > 20) {
    for (let act = 0; act < 3; act += 1) {
      if (covered.has(act)) continue;
      const pool = candidates
        .filter((c) => actOf((c.start + c.end) / 2) === act)
        .sort((a, b) => b.ruleScore - a.ruleScore)[0];
      if (!pool || pool.ruleScore < 0.35) continue;
      const poolKey = textKey(pool.text);
      if (entries.some((e) => similarText(poolKey, textKey(e.candidate.text)) >= 0.72)) continue;
      coverageEntries.push({
        candidate: pool,
        score: Math.round(pool.ruleScore * 10),
        reason: '叙事覆盖：补足该段落（规则）',
        rank: 0.35 + 0.45 * pool.ruleScore,
        coverage: true,
      });
      covered.add(act);
    }
  }

  // Coverage beats are mandatory; the rest fill the remaining budget by rank.
  entries.sort((a, b) => b.rank - a.rank);
  let capped = [];
  let total = 0;
  for (const entry of coverageEntries) {
    capped.push(entry);
    total += entry.candidate.duration;
  }
  for (const entry of entries) {
    if (capped.length >= 12) break;
    if (total + entry.candidate.duration > targetSeconds * 1.2) continue;
    capped.push(entry);
    total += entry.candidate.duration;
  }

  // Post-pass: budget trimming may have removed the only beat from an act.
  // Backfill it by replacing the weakest non-coverage beat, so the finished
  // cut still spans setup / middle / ending.
  for (let act = 0; act < 3 && capped.length >= 3; act += 1) {
    if (capped.some((e) => actOf((e.candidate.start + e.candidate.end) / 2) === act)) continue;
    const pool = candidates
      .filter((c) => actOf((c.start + c.end) / 2) === act)
      .sort((a, b) => b.ruleScore - a.ruleScore)
      .find((c) => !capped.some((e) => similarText(textKey(c.text), textKey(e.candidate.text)) >= 0.72));
    if (!pool || pool.ruleScore < 0.4) continue;
    const victim = [...capped]
      .filter((e) => !e.coverage)
      .sort((a, b) => a.rank - b.rank)[0];
    if (!victim || pool.ruleScore < victim.candidate.ruleScore * 0.8) continue;
    capped = capped.filter((e) => e !== victim);
    capped.push({
      candidate: pool,
      score: Math.round(pool.ruleScore * 10),
      reason: '叙事覆盖：补足该段落（规则）',
      rank: 0.35 + 0.45 * pool.ruleScore,
      coverage: true,
    });
  }

  // Guarantee an opening hook: if everything starts late, add the best early
  // candidate as the first beat of the cut.
  if (capped.length) {
    const earliest = Math.min(...capped.map((e) => e.candidate.start));
    if (earliest > 12) {
      const opener = candidates
        .filter((c) => c.start < 12 && !capped.some((e) => Math.abs(e.candidate.start - c.start) < 3))
        .sort((a, b) => b.ruleScore - a.ruleScore)
        .find((c) => !capped.some((e) => similarText(textKey(c.text), textKey(e.candidate.text)) >= 0.72));
      if (opener) capped.push({ candidate: opener, score: opener.ruleScore * 10, reason: '开头钩子（规则补位）' });
    }
  }
  capped.sort((a, b) => a.candidate.start - b.candidate.start);

  let cursor = 0;
  const segments = capped.map((entry, index) => {
    const c = entry.candidate;
    const start = round2(Math.max(0, c.start - 0.08));
    const end = round2(Math.min(mediaDuration, c.end + 0.12));
    const out = {
      index,
      sourceStart: start,
      sourceEnd: end,
      duration: round2(end - start),
      timelineStart: round2(cursor),
      text: c.text,
      score: Math.round(entry.score * 10) / 10,
      reason: entry.reason,
      ruleScore: c.ruleScore,
    };
    cursor = round2(cursor + out.duration);
    return out;
  });

  const firstText = segments[0]?.text?.replace(/\s/g, '').slice(0, 16) || '';
  return {
    version: 1,
    id: `plan_${Date.now().toString(36)}`,
    createdAt: new Date().toISOString(),
    mediaPath,
    mediaName,
    mediaDuration,
    targetSeconds,
    title: judged?.title || (firstText ? `${firstText}…` : '粗剪方案'),
    summary:
      judged?.summary ||
      `规则粗剪：从 ${candidates.length} 个候选中选择 ${segments.length} 段，共 ${round2(cursor)} 秒`,
    outputDuration: round2(cursor),
    engine: {
      asr: asrMeta,
      scenes: sceneMeta,
      silences: silenceMeta,
      judge: useLlm ? judged.engine : 'rules',
    },
    stats: {
      candidates: candidates.length,
      picked: segments.length,
      coverage: round2(segments.reduce((sum, s) => sum + s.duration, 0)),
    },
    segments,
  };
}

export function estimateTarget(duration, requested) {
  if (Number.isFinite(requested) && requested > 0) return Math.min(requested, duration);
  // Rough-cut default: enough to tell the story, not the whole source.
  return Math.max(15, Math.min(60, duration * 0.24));
}
