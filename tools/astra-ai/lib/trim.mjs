// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// Edge cleanup for an already-chosen segment.
//
// A beat that contains one good line is regularly wrapped in "thanks for the
// gift" chatter. Keeping the whole window drags the chatter into the cut, and
// dropping the whole window throws the good line away. So the model is asked
// which *outermost* transcript lines are pure courtesy, and this module
// enforces the answer mechanically: only a contiguous prefix/suffix may go,
// the remainder must still be a usable clip, and every decision is recorded.

const round3 = (n) => Math.round(n * 1000) / 1000;

const TRIM_SYSTEM = `你在做短视频粗剪的最后一道清理：把已选片段开头/结尾的纯客套话剪掉。

只允许剪掉"纯感谢打赏 / 念礼物 / 打招呼 / 道别 / 纯语气词"的连续行。
紧接在感谢之后、对送礼人说的回应（例如"XX姐干啥呀""谢谢老板""感谢哥"）同样算客套，一并剪掉。
不允许剪掉任何包含观点、事实、故事、冲突、笑点、转折、人物或时间地点信息的行。
只能从最外侧连续地剪：dropLeading 必须是开头连续的几行，dropTrailing 必须是结尾连续的几行，中间的行不能单独删。
开头和结尾合计最多剪掉原时长的 50%，剪完必须还剩至少 3 秒。
行号必须来自输入，不能编造，不能改写文本。

只输出 JSON：
{"segments":[{"index":<片段 id>,"dropLeading":[<行号>...],"dropTrailing":[<行号>...],"reason":"一句话"}]}
不需要剪的片段可以省略。`;

/**
 * The transcript lines that fall inside one plan segment, with absolute
 * timestamps so the model can reason about how much is being cut.
 */
export function segmentLines(segment, asrSegments, corrections = null) {
  const corrected = new Map();
  for (const c of corrections?.segments || []) {
    corrected.set(Number(c.index), c.corrected || c.original);
  }
  const from = Number(segment.sourceStart);
  const to = Number(segment.sourceEnd);
  return (asrSegments || [])
    .filter((s) => Math.min(to, Number(s.end)) - Math.max(from, Number(s.start)) > 0.12)
    .map((s) => {
      const start = Math.max(from, Number(s.start));
      const end = Math.min(to, Number(s.end));
      return {
        asrIndex: Number(s.index ?? s.id),
        start: round3(start),
        end: round3(end),
        text: String(corrected.get(Number(s.index ?? s.id)) || s.text || '').trim(),
      };
    })
    .filter((l) => l.text);
}

export async function proposeEdgeTrims({ llm, plan, asrSegments, corrections, mediaName = '' }) {
  if (!llm?.configured) throw new Error('未配置内容理解模型');
  const blocks = plan.segments.map((seg) => ({
    segment: seg,
    lines: segmentLines(seg, asrSegments, corrections),
  }));
  const payload = blocks
    .filter((b) => b.lines.length)
    .map((b) => ({
      index: b.segment.index,
      duration: b.segment.duration,
      lines: b.lines.map((l, i) => ({
        n: i,
        t: `${l.start}-${l.end}`,
        text: l.text,
      })),
    }));
  if (!payload.length) return { model: llm.describe().model, segments: [] };

  const user = `素材：${mediaName}
下面是已经选进成片的 ${payload.length} 个片段。每个片段给出它的行（n = 行序号，t = 原素材时间）。
指出每个片段开头/结尾哪些行是纯客套话，需要剪掉。

${JSON.stringify(payload, null, 1)}`;

  const { data, raw } = await llm.chatJson({
    system: TRIM_SYSTEM,
    user,
    temperature: 0.1,
    maxTokens: 2000,
    label: 'edge-trim',
  });
  const list = Array.isArray(data?.segments) ? data.segments : [];
  return { model: llm.describe().model, raw: raw.slice(0, 4000), segments: list };
}

/**
 * Apply the proposal, but only the parts that survive the mechanical rules.
 * Returns a new plan; the original stays intact for the record.
 */
export function applyEdgeTrims(plan, proposal, asrSegments, corrections = null, { minSeconds = 3, keepRatio = 0.45 } = {}) {
  const byIndex = new Map();
  for (const item of proposal?.segments || []) byIndex.set(Number(item.index), item);

  const trims = [];
  const segments = [];
  let cursor = 0;
  for (const seg of plan.segments) {
    const lines = segmentLines(seg, asrSegments, corrections);
    const item = byIndex.get(Number(seg.index));
    let dropLeading = [];
    let dropTrailing = [];
    let reason = '';
    let rejected = '';

    if (item && lines.length) {
      const wanted = (v) => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n)) : []);
      const lead = [...new Set(wanted(item.dropLeading))].sort((a, b) => a - b);
      const trail = [...new Set(wanted(item.dropTrailing))].sort((a, b) => a - b);

      // A prefix must start at 0 and have no gaps.
      const isPrefix = lead.every((n, i) => n === i);
      // A suffix must end at the last line and have no gaps.
      const isSuffix = trail.every((n, i) => n === lines.length - trail.length + i);
      if (!isPrefix) rejected = 'dropLeading 不是从第一行开始的连续区间';
      else if (!isSuffix) rejected = 'dropTrailing 不是到最后一行为止的连续区间';
      else if (lead.length + trail.length >= lines.length) rejected = '会把整段剪空';
      else {
        const kept = lines.slice(lead.length, lines.length - trail.length);
        const duration = kept[kept.length - 1].end - kept[0].start;
        const original = seg.duration;
        if (duration < minSeconds) rejected = `剪完只剩 ${round3(duration)}s，低于 ${minSeconds}s`;
        else if (duration < original * keepRatio) rejected = `剪掉超过 ${Math.round((1 - keepRatio) * 100)}%（${round3(original - duration)}s）`;
        else {
          dropLeading = lead;
          dropTrailing = trail;
          reason = String(item.reason || '').slice(0, 200);
        }
      }
    }

    const keptLines = lines.slice(dropLeading.length, lines.length - dropTrailing.length);
    const sourceStart = keptLines.length ? round3(keptLines[0].start) : round3(seg.sourceStart);
    const sourceEnd = keptLines.length ? round3(keptLines[keptLines.length - 1].end) : round3(seg.sourceEnd);
    const duration = round3(Math.max(0.05, sourceEnd - sourceStart));
    const next = {
      ...seg,
      sourceStart,
      sourceEnd,
      duration,
      timelineStart: round3(cursor),
      lines: keptLines.map((l) => l.text),
    };
    // Keep `text` and `lines` describing the same audio. A trim that updates
    // one but not the other is what the reviewer flagged as "text 与 lines
    // 内容不一致".
    if (keptLines.length) next.text = keptLines.map((l) => l.text).join('');
    if (dropLeading.length || dropTrailing.length) {
      next.trim = {
        removedLeading: dropLeading.length,
        removedTrailing: dropTrailing.length,
        removedSeconds: round3(seg.duration - duration),
        reason,
      };
      trims.push({
        index: seg.index,
        from: [seg.sourceStart, seg.sourceEnd],
        to: [sourceStart, sourceEnd],
        removedLeading: dropLeading.length,
        removedTrailing: dropTrailing.length,
        removedSeconds: round3(seg.duration - duration),
        reason,
        removedLines: [
          ...dropLeading.map((n) => lines[n].text),
          ...dropTrailing.map((n) => lines[n].text),
        ],
      });
    }
    if (rejected) next.trimRejected = rejected;
    segments.push(next);
    cursor += duration;
  }

  return {
    plan: { ...plan, segments, outputDuration: round3(cursor), meetsTarget: cursor >= plan.targetSeconds * 0.9 },
    trims,
  };
}

// Speakers trail off. Whisper faithfully transcribes the trailing "反正就是"
// and then a pause, so a candidate that ends on a sentence still ends on a
// dangling filler. Cutting those few characters is mechanical: only the tail,
// only known fillers, and only when a usable sentence is left.
const TAIL_FILLERS = [
  '反正就是',
  '你知道吗',
  '你懂吗',
  '你懂吧',
  '对不对',
  '对吧',
  '是吧',
  '反正',
  '然后',
  '就是',
  '这个',
  '那个',
  '所以说',
  '啊',
  '呀',
  '呢',
  '嘛',
  '嗯',
  '呃',
];

function wordsInWindow(asr, from, to) {
  const words = [];
  for (const seg of asr?.segments || []) {
    for (const w of seg.words || []) {
      const text = String(w.word || '').trim();
      if (!text) continue;
      const start = Number(w.start);
      const end = Number(w.end);
      if (end <= from + 0.02 || start >= to - 0.02) continue;
      words.push({ start, end, word: text });
    }
  }
  return words.sort((a, b) => a.start - b.start);
}

function trailingFillerChars(words) {
  const text = words.map((w) => w.word).join('');
  for (const filler of TAIL_FILLERS) {
    if (text.endsWith(filler)) return filler.length;
  }
  return 0;
}

export function trimTrailingFillers(plan, asr, { minSeconds = 3, maxDrop = 3 } = {}) {
  const trims = [];
  const segments = [];
  let cursor = 0;
  for (const seg of plan.segments) {
    let sourceEnd = round3(seg.sourceEnd);
    let removed = '';
    const originalEnd = sourceEnd;
    const words = wordsInWindow(asr, seg.sourceStart, seg.sourceEnd);
    for (let round = 0; round < 6 && words.length; round += 1) {
      const dropChars = trailingFillerChars(words);
      if (!dropChars) break;
      // Map the trailing characters back to words so the cut lands on a word
      // boundary instead of inside a syllable.
      let need = dropChars;
      let cut = words.length;
      while (need > 0 && cut > 0) {
        cut -= 1;
        need -= words[cut].word.length;
      }
      if (need !== 0 || cut === 0) break;
      const nextEnd = round3(words[cut - 1].end);
      if (sourceEnd - nextEnd > maxDrop) break;
      if (originalEnd - nextEnd > 4.5) break;
      if (nextEnd - seg.sourceStart < minSeconds) break;
      removed = words.slice(cut).map((w) => w.word).join('') + removed;
      words.splice(cut);
      sourceEnd = nextEnd;
    }
    const duration = round3(Math.max(0.05, sourceEnd - seg.sourceStart));
    const next = { ...seg, sourceEnd, duration, timelineStart: round3(cursor) };
    if (removed) {
      if (typeof seg.text === 'string' && seg.text.endsWith(removed)) {
        next.text = seg.text.slice(0, seg.text.length - removed.length);
      }
      if (Array.isArray(seg.lines) && seg.lines.length) {
        const idx = seg.lines.length - 1;
        const last = String(seg.lines[idx] || '');
        if (last.endsWith(removed)) {
          next.lines = [...seg.lines.slice(0, idx), last.slice(0, last.length - removed.length)].filter(Boolean);
        } else {
          const joined = seg.lines.join('');
          if (joined.endsWith(removed)) next.lines = [joined.slice(0, joined.length - removed.length)];
        }
      }
      next.trim = {
        ...(seg.trim || {}),
        removedTrailingFiller: removed,
        removedSeconds: round3((seg.trim?.removedSeconds || 0) + (seg.sourceEnd - sourceEnd)),
      };
      trims.push({
        index: seg.index,
        kind: 'trailing-filler',
        from: [seg.sourceStart, seg.sourceEnd],
        to: [seg.sourceStart, sourceEnd],
        removed,
        removedSeconds: round3(seg.sourceEnd - sourceEnd),
      });
    }
    segments.push(next);
    cursor += duration;
  }
  return {
    plan: { ...plan, segments, outputDuration: round3(cursor), meetsTarget: cursor >= plan.targetSeconds * 0.9 },
    trims,
  };
}
