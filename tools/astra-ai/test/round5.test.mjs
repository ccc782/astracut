// SPDX-License-Identifier: AGPL-3.0-or-later
// Regression tests for the round-5 chain: candidate table, edge trim, trailing
// filler, caption clipping and the verdict split.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCandidateTable } from '../lib/understand.mjs';
import { applyEdgeTrims, trimTrailingFillers } from '../lib/trim.mjs';
import { buildCaptions } from '../lib/apply.mjs';
import { verdictOf } from '../lib/evaluate.mjs';
import { applyGlossary } from '../lib/correct.mjs';

const words = (text, start, step = 0.5) =>
  [...text].map((ch, i) => ({ word: ch, start: start + i * step, end: start + (i + 1) * step }));

test('candidate text comes from its own window, not from the same-numbered ASR line', () => {
  // The round-5 bug: candidate 2's text was read from ASR segment 2, which is a
  // different part of the recording. The table must pair each beat with its
  // own words.
  const candidates = [
    { id: 2, start: 16.98, end: 28.31, duration: 11.33, text: '要吃的有吃的要喝的有喝的', ruleScore: 0.4 },
  ];
  const asrSegments = [
    { index: 0, start: 0, end: 5, text: '开场白' },
    { index: 2, start: 17, end: 22, text: '要吃的有吃的要喝的有喝的' },
  ];
  // A correction on a different line must not leak into this beat.
  const corrections = { segments: [{ index: 0, original: '开场白', corrected: '开场白啊' }] };
  const table = buildCandidateTable(candidates, { asrSegments, corrections });
  assert.equal(table[0].id, 2);
  assert.equal(table[0].text, '要吃的有吃的要喝的有喝的');
  assert.deepEqual(table[0].lines, ['要吃的有吃的要喝的有喝的']);
});

test('edge trim only accepts a contiguous prefix and keeps text/lines in sync', () => {
  const asrSegments = [
    { index: 0, start: 112.0, end: 113.8, text: '我感谢悠悠姐啊' },
    { index: 1, start: 113.8, end: 115.6, text: '悠悠姐干啥呀' },
    { index: 2, start: 115.6, end: 120.9, text: '我也没有说非法拘禁' },
  ];
  const plan = {
    profile: 'standard',
    targetSeconds: 60,
    outputDuration: 8.9,
    segments: [
      { index: 13, sourceStart: 112.0, sourceEnd: 120.9, duration: 8.9, timelineStart: 0, text: '我感谢悠悠姐啊悠悠姐干啥呀我也没有说非法拘禁', lines: [] },
    ],
  };
  const ok = applyEdgeTrims(plan, { segments: [{ index: 13, dropLeading: [0, 1], reason: '客套' }] }, asrSegments);
  assert.equal(ok.trims.length, 1);
  assert.equal(ok.plan.segments[0].sourceStart, 115.6);
  assert.equal(ok.plan.segments[0].text, '我也没有说非法拘禁');
  assert.deepEqual(ok.plan.segments[0].lines, ['我也没有说非法拘禁']);

  // A hole in the middle must be refused: the model may only cut the edges.
  const hole = applyEdgeTrims(plan, { segments: [{ index: 13, dropLeading: [1] }] }, asrSegments);
  assert.equal(hole.trims.length, 0);
  assert.match(hole.plan.segments[0].trimRejected || '', /连续/);
});

test('trailing filler is cut from the tail and from text, lines and duration', () => {
  const text = '要男的要给男的你知道吗反正就是';
  const end = text.length * 0.5;
  const asr = {
    segments: [
      {
        start: 0,
        end,
        text,
        words: words(text, 0, 0.5),
      },
    ],
  };
  const plan = {
    profile: 'standard',
    targetSeconds: 60,
    outputDuration: end,
    segments: [{ index: 1, sourceStart: 0, sourceEnd: end, duration: end, timelineStart: 0, text, lines: [text] }],
  };
  const out = trimTrailingFillers(plan, asr);
  const seg = out.plan.segments[0];
  assert.equal(out.trims.length, 1);
  assert.equal(out.trims[0].removed, '你知道吗反正就是');
  assert.equal(seg.text, '要男的要给男的');
  assert.deepEqual(seg.lines, ['要男的要给男的']);
  assert.ok(seg.sourceEnd < end && seg.sourceEnd > 2, 'cut lands on the last kept word');
  assert.equal(seg.duration, seg.sourceEnd);
});

test('a subtitle is clipped to the words that survived the trim', () => {
  const text = '要男的要给男的你知道吗反正就是';
  const analysis = {
    asr: { segments: [{ start: 0, end: 10, text, words: words(text, 0, 0.5) }] },
  };
  const plan = { segments: [{ sourceStart: 0, sourceEnd: 3.5, timelineStart: 0, duration: 3.5 }] };
  const cues = buildCaptions(analysis, plan);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].text, '要男的要给男的');
  assert.equal(cues[0].end, 3.5);
});

test('a short but technically valid clip is not padded and editorial issues block a pass', () => {
  // A target is guidance, but a cut with named editorial issues is not a quality pass.
  const verdict = verdictOf({
    measurements: { checks: { durationMatchesPlan: true, durationDelta: 0, blackFrames: [], longSilences: [] } },
    review: { verdict: 'needs_work', issues: ['某段字幕断句'] },
    metrics: { shoutoutSegments: 0, forcedToTarget: false },
  });
  assert.equal(verdict.status, 'needs_work');
  assert.equal(verdict.pass, false);
  assert.equal(verdict.notes[0], '独立评审判为 needs_work');
});

test('a duration mismatch fails the verdict', () => {
  const verdict = verdictOf({
    measurements: { checks: { durationMatchesPlan: false, durationDelta: 3.28, blackFrames: [], longSilences: [] } },
    review: null,
    metrics: { shoutoutSegments: 0, forcedToTarget: false },
  });
  assert.equal(verdict.status, 'fail');
  assert.equal(verdict.pass, false);
});

test('the glossary fixes the brand spelling without touching the rest', () => {
  const { text, edits } = applyGlossary('现在已经在东东丁丁待三天了，乐不私属了', [
    { term: '东东电竞', aliases: ['东东丁丁'] },
    { term: '乐不思蜀', aliases: ['乐不私属'] },
  ]);
  assert.equal(text, '现在已经在东东电竞待三天了，乐不思蜀了');
  assert.equal(edits.length, 2);
});
