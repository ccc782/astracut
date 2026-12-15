// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applyCutpoints, auditCutpoints } from '../lib/cutpoints.mjs';
import { classifyLanes, planCleanup } from '../lib/tracks.mjs';
import { choosePictureLane } from '../lib/apply.mjs';
import { beginRun, loadManifest, recordApplied, mediaKey, newRunId } from '../lib/manifest.mjs';
import { collectPending, effectiveText, buildCues } from '../lib/captions.mjs';

test('the extended count matches the boundaries that actually moved', () => {
  const asr = asrFor([
    { index: 0, start: 20, end: 24, text: '他说明天就回来', words: [word('他', 20, 20.4), word('说明天', 20.4, 21.4), word('就回来', 21.4, 24)] },
  ]);
  const plan = {
    targetSeconds: 5,
    segments: [{ index: 0, sourceStart: 20.4, sourceEnd: 24, duration: 3.6, timelineStart: 0, text: '说明天就回来' }],
  };
  const { plan: out, extended } = applyCutpoints(plan, { asr, apply: true });
  assert.equal(extended, 1, '回了一段就要数一段');
  assert.equal(out.segments[0].sourceStart, 20);
});

test('an accepted correction reaches the cue when the transcript keys on id', () => {
  const analysis = {
    asr: {
      segments: [
        { id: 0, start: 0, end: 4, text: '来通电全网', words: [word('来', 0, 1), word('通电', 1, 2.6), word('全网', 2.6, 4)] },
      ],
    },
  };
  const plan = { segments: [{ index: 0, sourceStart: 0, sourceEnd: 4, duration: 4, timelineStart: 0 }] };
  const corrections = { segments: [{ index: 0, start: 0, end: 4, original: '来通电全网', corrected: '来通电全网', suggestions: [] }] };
  const decisions = { items: [{ id: 'p0', asrIndex: 0, status: 'accepted', candidate: '来通知全网', original: '来通电全网' }] };
  const cues = buildCues(analysis, plan, { corrections, decisions });
  assert.equal(cues[0].text, '来通知全网', '确认过的纠错必须进字幕');
});

const word = (word, start, end) => ({ word, start, end });

function asrFor(segments) {
  return { segments };
}

test('a boundary that cuts into a sentence is pulled back to the utterance start', () => {
  const asr = asrFor([
    {
      index: 0,
      start: 58.42,
      end: 61.98,
      text: '人过来学习了一直大将军来的第一天就跟我说',
      words: [
        word('人', 58.42, 58.78), word('过', 58.78, 58.96), word('来', 58.96, 59.08),
        word('学', 59.08, 59.26), word('习', 59.26, 59.50), word('了', 59.50, 59.68),
        word('一直', 59.68, 60.22), word('大将军', 60.22, 60.66), word('来的', 60.66, 60.98),
        word('第一天', 60.98, 61.40), word('就', 61.40, 61.54), word('跟我', 61.54, 61.72),
        word('说', 61.72, 61.98),
      ],
    },
    { index: 1, start: 62.58, end: 67.50, text: '啥时候开庭', words: [word('啥', 62.58, 62.94)] },
  ]);
  const plan = {
    targetSeconds: 30,
    segments: [{ index: 7, sourceStart: 61.72, sourceEnd: 68.12, duration: 6.4, timelineStart: 0, text: '说啥时候开庭' }],
  };
  const { plan: out, reports } = applyCutpoints(plan, { asr, apply: true });
  assert.equal(out.segments[0].sourceStart, 58.42, '回补到本句语音起点');
  assert.equal(reports[0].quality.opening, 'extended');
  assert.equal(reports[0].adjustments[0].kind, 'extend-start');
  assert.ok(out.segments[0].cutpoint.quality.adjusted);
  assert.ok(out.segments[0].sourceEnd <= 68.12, '结尾不能借到整段转录的最后一个词');
});

test('a segment keeps its own end even when the transcript runs far past it', () => {
  const asr = asrFor([
    { index: 0, start: 0, end: 9, text: '开场铺垫', words: [word('开场', 0, 2), word('铺垫', 2, 4)] },
    { index: 1, start: 10, end: 20, text: '这里是要保留的内容', words: [word('这里', 10, 11), word('是', 11, 11.4), word('要', 11.4, 12), word('保留的', 12, 14), word('内容', 14, 20)] },
    { index: 2, start: 40, end: 120, text: '很久之后的闲聊', words: [word('很久', 40, 42), word('之后', 42, 44), word('的', 44, 44.4), word('闲聊', 44.4, 120)] },
  ]);
  const plan = {
    targetSeconds: 10,
    segments: [{ index: 0, sourceStart: 10, sourceEnd: 20, duration: 10, timelineStart: 0, text: '这里是要保留的内容' }],
  };
  const { plan: out } = applyCutpoints(plan, { asr, apply: true });
  assert.ok(out.segments[0].sourceStart >= 9.9, '开头落在本片段内');
  assert.ok(out.segments[0].sourceEnd <= 20.05 && out.segments[0].sourceEnd >= 19.9, '结尾落在本片段内，不跳到转录末尾');
});

test('a shout-out the boundary sits inside is never pulled back in', () => {
  const asr = asrFor([
    {
      index: 0,
      start: 40.0,
      end: 45.0,
      text: '感谢老板送的火箭啊大家点点关注',
      words: [
        word('感', 40.0, 40.2), word('谢', 40.2, 40.4), word('老板', 40.4, 40.8),
        word('送的', 40.8, 41.2), word('火箭', 42.4, 42.6), word('啊', 42.6, 42.8),
        word('大', 42.8, 43.0), word('家', 43.0, 43.2), word('点', 44.6, 44.8),
      ],
    },
  ]);
  const plan = {
    targetSeconds: 30,
    segments: [{ index: 3, sourceStart: 43.0, sourceEnd: 46.5, duration: 3.5, timelineStart: 0, text: '火箭啊大家点点关注' }],
  };
  const { plan: out, reports } = applyCutpoints(plan, { asr, apply: true });
  assert.equal(out.segments[0].sourceStart, 43.0, '不能把打赏段拉进来');
  assert.equal(reports[0].quality.opening, 'mid-utterance');
  assert.equal(reports[0].adjustments.length, 0);
});

test('audit records the quality without moving anything', () => {
  const asr = asrFor([
    { index: 0, start: 10.0, end: 14.0, text: '他过来了', words: [word('他', 10.0, 10.2), word('过', 10.2, 10.4)] },
  ]);
  const plan = {
    targetSeconds: 10,
    segments: [{ index: 0, sourceStart: 10.2, sourceEnd: 14.0, duration: 3.8, timelineStart: 0, text: '过' }],
  };
  const { plan: out } = auditCutpoints(plan, { asr });
  assert.equal(out.segments[0].sourceStart, 10.2);
  assert.equal(out.segments[0].cutpoint.finalStart, 10, '只给建议，不改边界');
});

test('lanes are classified by order and caption look, and a picture goes on a non-caption lane', () => {
  const doc = {
    lanes: {
      t2: { order: 'i' },
      t4: { order: 'v' },
      t61: { order: 'zr', captions: { title: { font_size: 0.04 }, offset_y: 0.35 } },
    },
    items: {
      c1: { lane: 't2', start: 0, len: 500, content: { media: { media: 'm1' } } },
      c2: { lane: 't61', start: 0, len: 500, content: { title: { content: 'x' } } },
    },
  };
  const lanes = classifyLanes(doc, doc.items);
  assert.equal(lanes.find((l) => l.id === 't61').captions, true);
  assert.equal(lanes.find((l) => l.id === 't2').role, 'media');
  assert.equal(choosePictureLane(doc, doc.items), 't2', '选有媒体的非字幕轨，而不是字幕轨');
});

test('cleanup removes only empty lanes this tool owns, never user lanes', () => {
  const lanes = classifyLanes(
    {
      lanes: {
        t4: { order: 'v' },
        t12: { order: 'y', captions: {} },
        t29: { order: 'z', captions: {} },
      },
      items: {},
    },
    {},
  );
  const manifest = { ownedLanes: ['t12'] };
  const plan = planCleanup(lanes, manifest);
  assert.deepEqual(plan.remove.map((r) => r.id), ['t12']);
  assert.ok(plan.keep.some((k) => k.id === 't29' && k.reason.includes('不动')));
  assert.ok(plan.keep.some((k) => k.id === 't4'));
});

test('a run records its ids and a second run over the same media is a repeat', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'astra-r6-'));
  try {
  const key = 'same-key';
  const first = beginRun(dir, { key, mediaPath: 'a.mp4', profile: 'standard', targetSeconds: 60 });
  assert.equal(first.repeat, false);
  recordApplied(dir, first.runId, { trackId: 't4', captionLane: 't61', applied: [{ clipId: 'c1' }], duration: 30, captionCount: 5 });
  const manifest = loadManifest(dir);
  assert.equal(manifest.current.tracks[0], 't4');
  assert.equal(manifest.current.captionLane, 't61');
  assert.ok(manifest.ownedLanes.includes('t4'));
  const second = beginRun(dir, { key, mediaPath: 'a.mp4', profile: 'standard', targetSeconds: 60 });
  assert.equal(second.repeat, true, '同素材同工程的第二次运行被识别为重复');
  assert.equal(second.run.repeatOf, first.runId);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('media key changes when the file changes and not when it is copied', () => {
  const a = mediaKey('C:/x/a.mp4', { duration: 10 });
  const b = mediaKey('C:/x/a.mp4', { duration: 10 });
  const c = mediaKey('C:/x/a.mp4', { duration: 11 });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('a correction proposal is a decision, not a silent edit', () => {
  const corrections = {
    segments: [
      {
        index: 10,
        start: 92.02,
        end: 97.74,
        original: '搞搞的对吧这软件了这差不多了',
        corrected: '搞搞的对吧这软件了这差不多了',
        suggestions: [
          { corrected: '搞搞的对吧这软禁了这差不多了', kind: 'context', reason: '语境是拘禁', evidence: 'context-semantic', confidence: 0.62 },
        ],
      },
    ],
  };
  const pending = collectPending(corrections);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].candidate, '搞搞的对吧这软禁了这差不多了');
  assert.equal(pending[0].status, 'pending');

  assert.equal(effectiveText(corrections).length, 1);
  const still = effectiveText(corrections)[0];
  assert.equal(still.effective, still.corrected, '未确认时保留 ASR 文本');

  const accepted = effectiveText(corrections, { items: [{ asrIndex: 10, candidate: '搞搞的对吧这软禁了这差不多了', status: 'accepted' }] });
  assert.equal(accepted[0].effective, '搞搞的对吧这软禁了这差不多了');

  const plan = {
    segments: [{ index: 10, sourceStart: 92.02, sourceEnd: 97.74, timelineStart: 0, duration: 5.72 }],
  };
  const analysis = {
    asr: {
      segments: [
        { index: 10, start: 92.02, end: 97.74, text: '搞搞的对吧这软件了这差不多了', words: [{ word: '搞', start: 92.02, end: 92.2 }] },
      ],
    },
  };
  const cues = buildCues(analysis, plan, {
    corrections,
    decisions: { items: [{ asrIndex: 10, candidate: '搞搞的对吧这软禁了这差不多了', status: 'accepted' }] },
  });
  assert.equal(cues[0].text, '搞搞的对吧这软禁了这差不多了');
});

test('a run id is unique and stable across calls', () => {
  const ids = new Set(Array.from({ length: 200 }, () => newRunId()));
  assert.equal(ids.size, 200);
  assert.match(newRunId('r7'), /^r7-/);
});
