// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// Where a segment starts and stops, judged.
//
// A candidate's boundary is where the ASR segmenter happened to break the
// audio. That is a speech boundary, not a content boundary: a segment can
// open on "so, he said..." because the silence before it was long, and end
// mid-clause because the speaker paused. Both make a clip that cannot be
// watched on its own.
//
// This module takes every boundary of a plan and decides, per segment:
//
//   contentStart/contentEnd - where the content selection said the segment was
//   speechStart/speechEnd    - the word the audio actually begins and ends on
//   pictureStart/pictureEnd  - snapped to the nearest shot change, never looser
//   finalStart/finalEnd      - what the plan will carry after any extension
//
// Extension is deliberately narrow. It only pulls the boundary back to the
// start of the utterance the segment already starts inside, and it refuses to
// reach into words that contain thanks/donation tokens, so it cannot bring
// a shout-out back into the cut.

const round3 = (n) => Math.round(Number(n) * 1000) / 1000;

// A start that depends on what came before. "This", "that" and pronouns are
// the classic mid-sentence cuts; connectives are the speaker restarting a
// sentence that began earlier.
const DEPENDENT_HEADS = [
  '他', '她', '它', '这', '那', '其', '该', '此', '们',
  '所以', '但是', '但', '然后', '因为', '而且', '不过', '可是', '还有',
  '以及', '于是', '接着', '反正', '就是', '如果', '虽然', '要是', '结果',
  '其实', '所以说', '那就', '那么', '哎', '哎呦', '唉',
];

// A tail that says the speaker kept going.
const DANGLING_TAILS = [
  '而且', '然后', '因为', '所以', '但是', '可是', '不过', '还有', '以及',
  '就是', '那个', '这个', '反正', '所以说', '—', '…', '...',
];

// Words that would drag donation chatter back into the clip.
const THANK_WORDS = [
  '感谢', '谢谢', '多谢', '送的', '礼物', '打赏', '关注一下', '点个关注',
  '点赞', '火箭', '嘉年华', '小心心', '老铁来', '谢谢老板',
];

const MIN_GAP_FOR_COMPLETE = 0.12;
// Pulling a boundary back a whole utterance is the point of the pass; four
// seconds is the longest utterance worth rewriting a cut for, and anything
// that would drag a shout-out in is refused before it gets that far.
const MAX_EXTEND_SECONDS = 4.0;

export function wordsOf(asr) {
  const out = [];
  for (const seg of asr?.segments || []) {
    for (const w of seg.words || []) {
      const text = String(w.word || '').trim();
      if (!text) continue;
      out.push({ start: Number(w.start), end: Number(w.end), word: text, segment: seg });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

function findSegmentContaining(asrSegments, time) {
  for (const seg of asrSegments) {
    const start = Number(seg.start);
    const end = Number(seg.end);
    if (time >= start - 0.02 && time <= end + 0.02) return seg;
  }
  return null;
}

function containsThankWords(text) {
  const clean = String(text || '').replace(/\s/g, '');
  return THANK_WORDS.some((word) => clean.includes(word));
}

function headClass(text) {
  const clean = String(text || '').replace(/\s/g, '');
  if (!clean) return 'empty';
  for (const w of DEPENDENT_HEADS) {
    if (clean.startsWith(w)) return w === '他' || w === '她' || w === '它' || w === '这' || w === '那' ? 'pronoun' : 'connective';
  }
  return 'complete';
}

function tailClass(text) {
  const clean = String(text || '').replace(/\s/g, '').trimEnd();
  if (!clean) return 'empty';
  if (/[。！？!?；;…]$/.test(clean)) return 'complete';
  for (const w of DANGLING_TAILS) {
    if (clean.endsWith(w)) return 'dangling';
  }
  return 'complete';
}

/**
 * Judge one boundary.
 *
 * `extension` is the plan's own guard rail: the words the cut may be pulled
 * over, and the neighbours it must not run into.
 */
export function assessBoundary({ from, to, words, asrSegments, segments, scenes, neighbours }) {
  const idx = words.findIndex((w) => w.end > from + 0.01);
  const lastIdx = (() => {
    // Walk back over words that start at or after the boundary; the last one
    // left is the final word the cut actually contains. The comparison must
    // skip the outside, not the inside, or every segment ends on the end of
    // the whole transcript.
    let i = words.length - 1;
    while (i >= 0 && words[i].start >= to - 0.01) i -= 1;
    return i;
  })();

  const first = idx >= 0 ? words[idx] : null;
  const last = lastIdx >= 0 ? words[lastIdx] : null;
  const previous = idx > 0 ? words[idx - 1] : null;
  const following = lastIdx >= 0 && lastIdx + 1 < words.length ? words[lastIdx + 1] : null;

  // A boundary that cuts a word is not a boundary at all: snap to the word.
  let speechStart = from;
  let speechEnd = to;
  if (first && first.start < from - 0.005) speechStart = round3(first.start);
  if (last && last.end > to + 0.005) speechEnd = round3(last.end);

  let opening = 'complete';
  if (!first) opening = 'empty';
  else if (first.word && first.start - (previous?.end ?? first.start) < MIN_GAP_FOR_COMPLETE) {
    // No pause before it: the speaker did not start a new sentence here.
    opening = 'mid-utterance';
  } else if (headClass(first.word) !== 'complete') opening = headClass(first.word);

  let closing = 'complete';
  if (!last) closing = 'empty';
  else if (tailClass(last.word) === 'dangling') closing = 'dangling';
  else if (following && following.start - last.end < MIN_GAP_FOR_COMPLETE) closing = 'mid-utterance';

  // Extend the head: to the start of the utterance this boundary sits inside.
  const extensions = [];
  let finalStart = speechStart;
  let finalEnd = speechEnd;

  if (opening !== 'complete' && first) {
    const seg = findSegmentContaining(asrSegments, first.start);
    if (seg && seg.start < finalStart - 0.05) {
      const gap = finalStart - seg.start;
      if (gap <= MAX_EXTEND_SECONDS) {
        const crossed = asrSegments
          .filter((s) => Number(s.end) > seg.start && Number(s.start) < finalStart && Number(s.end) <= seg.end + 0.01)
          .map((s) => s.text)
          .join('');
        const blocked = containsThankWords(crossed);
        const occupied = segments.some((s) => {
          const other = Number(s.sourceStart);
          const otherEnd = Number(s.sourceEnd);
          return other !== seg.start && otherEnd > seg.start + 0.05 && other < finalStart - 0.05;
        });
        if (!blocked && !occupied) {
          finalStart = round3(seg.start);
          opening = 'extended';
          extensions.push({
            kind: 'extend-start',
            from: round3(speechStart),
            to: finalStart,
            seconds: round3(speechStart - finalStart),
            reason: '开头不是完整句子（代词/连接词或断在句中），回补到本句语音起点',
          });
        }
      }
    }
  }

  if (closing !== 'complete' && last) {
    const seg = findSegmentContaining(asrSegments, last.end);
    if (seg && seg.end > finalEnd + 0.05) {
      const gap = seg.end - finalEnd;
      if (gap <= MAX_EXTEND_SECONDS) {
        const crossed = asrSegments
          .filter((s) => Number(s.start) >= finalEnd && Number(s.start) < seg.end)
          .map((s) => s.text)
          .join('');
        const blocked = containsThankWords(crossed);
        const occupied = segments.some((s) => {
          const other = Number(s.sourceStart);
          return other > finalEnd + 0.05 && other < seg.end + 0.05;
        });
        if (!blocked && !occupied) {
          finalEnd = round3(seg.end);
          closing = 'extended';
          extensions.push({
            kind: 'extend-end',
            from: round3(speechEnd),
            to: finalEnd,
            seconds: round3(finalEnd - speechEnd),
            reason: '结尾被截断，回补到本句语音终点',
          });
        }
      }
    }
  }

  // Picture boundary: snap to a shot change only when it is close and never
  // looser than the speech boundary.
  let pictureStart = finalStart;
  let pictureEnd = finalEnd;
  if (scenes && scenes.length) {
    const sceneAt = (t) => scenes.find((s) => Math.abs(Number(s.start) - t) <= 0.25);
    const near = sceneAt(finalStart);
    if (near && Number(near.start) < finalStart) pictureStart = round3(Number(near.start));
    const nearEnd = sceneAt(finalEnd);
    if (nearEnd && Number(nearEnd.start) > finalEnd && Number(nearEnd.start) - finalEnd <= 0.25) pictureEnd = round3(Number(nearEnd.start));
  }

  // Boundary type: did the cut land on a natural place?
  let boundary = 'word-boundary';
  const turns = (neighbours?.turns || []).map((t) => Number(t.start));
  if (turns.some((t) => Math.abs(t - finalStart) <= 0.18)) boundary = 'speaker-change';
  else if ((previous && finalStart - previous.end >= 0.4) || finalStart === 0) boundary = 'pause';

  const quality = {
    score: (() => {
      let score = 1;
      if (opening === 'pronoun' || opening === 'connective') score -= 0.3;
      if (opening === 'mid-utterance') score -= 0.35;
      if (opening === 'extended') score -= 0.08;
      if (closing === 'dangling') score -= 0.25;
      if (closing === 'mid-utterance') score -= 0.3;
      if (closing === 'extended') score -= 0.06;
      if (boundary === 'word-boundary') score -= 0.1;
      return Math.max(0, Math.round(score * 100) / 100);
    })(),
    opening,
    closing,
    boundary,
    adjusted: extensions.length > 0,
  };

  return {
    contentStart: round3(from),
    contentEnd: round3(to),
    speechStart,
    speechEnd,
    pictureStart,
    pictureEnd,
    finalStart,
    finalEnd,
    quality,
    adjustments: extensions,
    words: first ? first.word : null,
    lastWord: last ? last.word : null,
  };
}

/**
 * Apply cut-point judgement to a whole plan.
 *
 * Returns a new plan whose segments carry a `cutpoint` record. When
 * `apply` is true the plan's boundaries move; otherwise the boundaries stay
 * and only the assessment is recorded (a read-only audit).
 */
export function applyCutpoints(plan, { asr, scenes = null, turns = [], apply = true } = {}) {
  const words = wordsOf(asr);
  const asrSegments = asr?.segments || [];
  const segments = plan.segments || [];
  const sceneBounds = (scenes || [])
    .map((s) => ({ start: Number(s.start), end: Number(s.end) }))
    .sort((a, b) => a.start - b.start);
  const turnStarts = turns.map((t) => Number(t.start));

  const assessed = segments.map((seg) => ({
    seg,
    report: assessBoundary({
      from: Number(seg.sourceStart),
      to: Number(seg.sourceEnd),
      words,
      asrSegments,
      segments,
      scenes: sceneBounds,
      neighbours: { turns },
    }),
  }));

  let cursor = 0;
  const out = [];
  for (const { seg, report } of assessed) {
    const sourceStart = apply ? report.finalStart : round3(seg.sourceStart);
    const sourceEnd = apply ? report.finalEnd : round3(seg.sourceEnd);
    const duration = round3(Math.max(0.05, sourceEnd - sourceStart));
    const next = {
      ...seg,
      sourceStart,
      sourceEnd,
      duration,
      timelineStart: round3(cursor),
      cutpoint: report,
    };
    cursor += duration;
    out.push(next);
  }

  return {
    plan: { ...plan, segments: out, outputDuration: round3(cursor), meetsTarget: cursor >= plan.targetSeconds * 0.9 },
    reports: assessed.map(({ seg, report }) => ({ index: seg.index, sourceStart: report.contentStart, sourceEnd: report.contentEnd, ...report })),
    extended: assessed.filter(({ report }) => report.quality.adjusted).length,
  };
}

/** Read-only audit: record the quality of boundaries without moving them. */
export function auditCutpoints(plan, ctx) {
  return applyCutpoints(plan, { ...ctx, apply: false });
}
