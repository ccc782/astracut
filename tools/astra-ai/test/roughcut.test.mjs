// SPDX-License-Identifier: AGPL-3.0-or-later
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUnits, buildCandidates, composePlan, estimateTarget } from '../lib/roughcut.mjs';

const words = (text, start, step = 0.32) =>
  [...text].map((ch, i) => ({ word: ch, start: start + i * step, end: start + (i + 1) * step }));

function sampleAsr() {
  return {
    segments: [
      { start: 0, end: 6, text: '我跟你说一个重点，这件事的结果完全没想到。', words: words('我跟你说一个重点，这件事的结果完全没想到。', 0) },
      { start: 7, end: 14, text: '他借了几十万，后来居然反过来说我收利息。', words: words('他借了几十万，后来居然反过来说我收利息。', 7) },
      { start: 15, end: 23, text: '证据都在这里，报警记录也有，大家可以自己看。', words: words('证据都在这里，报警记录也有，大家可以自己看。', 15) },
    ],
  };
}

test('candidate beats never overlap and stay inside the source', () => {
  const candidates = buildCandidates(buildUnits(sampleAsr()), 24, { minSec: 2, maxSec: 9 });
  assert.ok(candidates.length >= 2);
  for (let i = 0; i < candidates.length; i += 1) {
    assert.ok(candidates[i].end <= 24.01);
    if (i) assert.ok(candidates[i].start >= candidates[i - 1].end - 0.001);
  }
});

test('composePlan keeps source timestamps from the candidate table', () => {
  const candidates = buildCandidates(buildUnits(sampleAsr()), 24, { minSec: 2, maxSec: 9 });
  const plan = composePlan({
    mediaPath: 'C:/media/demo.mp4',
    mediaName: 'demo.mp4',
    mediaDuration: 24,
    candidates,
    judged: { picks: null, engine: 'rules' },
    targetSeconds: 12,
  });
  assert.ok(plan.segments.length >= 1);
  for (const segment of plan.segments) {
    assert.ok(segment.sourceStart >= 0 && segment.sourceEnd <= 24.01);
    assert.ok(segment.sourceEnd > segment.sourceStart);
    const match = candidates.find((c) => Math.abs(c.start - segment.sourceStart) < 0.2 || Math.abs(c.end - segment.sourceEnd) < 0.2);
    assert.ok(match, 'segment must come from a candidate');
  }
});

test('estimateTarget respects an explicit request', () => {
  assert.equal(estimateTarget(200, 50), 50);
  assert.equal(estimateTarget(200, 0), 48);
});
test('a repeated take is kept once even at a different timestamp', () => {
  const candidates = [
    { start: 0, end: 6, duration: 6, text: '这条素材里有三段重复，中间还有大量停顿', ruleScore: 0.8, features: {} },
    { start: 12, end: 18, duration: 6, text: '这条素材里有三段重复，中间还有大量停顿。', ruleScore: 0.75, features: {} },
    { start: 24, end: 30, duration: 6, text: '真正有价值的信息是只保留最完整的一段', ruleScore: 0.7, features: {} },
  ];
  const plan = composePlan({
    mediaPath: 'C:/media/raw.mp4',
    mediaName: 'raw.mp4',
    mediaDuration: 36,
    candidates,
    judged: { picks: null, engine: 'rules' },
    targetSeconds: 30,
  });
  const repeated = plan.segments.filter((s) => s.text.includes('三段重复'));
  assert.equal(repeated.length, 1, 'the repeated take must appear once');
});

test('donation shout-outs score below real content of the same length', () => {
  const asr = {
    segments: [
      { start: 0, end: 7, text: '感谢感谢感谢悠悠哥送的抖音号感谢感谢感谢没毛病啊感谢哥', words: words('感谢感谢感谢悠悠哥送的抖音号感谢感谢感谢没毛病啊感谢哥', 0) },
      { start: 8, end: 15, text: '人家来了三天发现这里确实好，所以明天也不打算走了。', words: words('人家来了三天发现这里确实好，所以明天也不打算走了。', 8) },
    ],
  };
  const candidates = buildCandidates(buildUnits(asr), 16, { minSec: 2, maxSec: 9 });
  const shout = candidates.find((c) => c.text.includes('悠悠哥'));
  const content = candidates.find((c) => c.text.includes('确实好'));
  assert.ok(shout && content, 'both beats must be segmented');
  assert.ok(shout.features.thanks >= 6, 'shout-out tokens must be counted');
  assert.ok(content.ruleScore > shout.ruleScore, 'content beat must outrank the shout-out');
});
