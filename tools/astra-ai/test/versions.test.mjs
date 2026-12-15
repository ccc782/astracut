// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createVersion, listVersions, restoreVersion } from '../lib/versions.mjs';

test('versions preserve immutable snapshots and restoration creates a branch', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'astracut-version-root-'));
  try {
    writeFileSync(path.join(dir, 'concat.json'), '{"name":"Test"}\n');
    writeFileSync(path.join(dir, 'project.concat'), 'baseline');
    mkdirSync(path.join(dir, 'astra-ai', 'plans', 'history'), { recursive: true });
    writeFileSync(path.join(dir, 'astra-ai', 'llm-calls.jsonl'), 'model-call-1');
    writeFileSync(path.join(dir, 'astra-ai', 'plans', 'history', 'run-1.json'), '{"id":"run-1"}');
    const original = createVersion(dir, { label: 'original' });
    writeFileSync(path.join(dir, 'project.concat'), 'changed');
    writeFileSync(path.join(dir, 'astra-ai', 'llm-calls.jsonl'), 'model-call-2');
    writeFileSync(path.join(dir, 'astra-ai', 'plans', 'history', 'run-1.json'), '{"id":"changed"}');
    const current = createVersion(dir, { label: 'current' });

    const result = restoreVersion(dir, original.id);
    assert.equal(readFileSync(path.join(dir, 'project.concat'), 'utf8'), 'baseline');
    assert.equal(readFileSync(path.join(dir, 'astra-ai', 'llm-calls.jsonl'), 'utf8'), 'model-call-1');
    assert.equal(readFileSync(path.join(dir, 'astra-ai', 'plans', 'history', 'run-1.json'), 'utf8'), '{"id":"run-1"}');
    assert.equal(readFileSync(path.join(dir, 'astra-ai', 'versions', current.id, 'project.concat'), 'utf8'), 'changed');
    assert.equal(result.previous.documentSha256, current.documentSha256);
    assert.equal(result.restored.parent, original.id);
    assert.equal(listVersions(dir).length, 4);
    assert.ok(listVersions(dir).every((entry) => entry.valid));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('restore refuses a project held open by Concat', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'astracut-version-lock-'));
  try {
    writeFileSync(path.join(dir, 'concat.json'), '{"name":"Test"}\n');
    writeFileSync(path.join(dir, 'project.concat'), 'baseline');
    const version = createVersion(dir, { label: 'original' });
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'concat.lock'), 'owner=window');
    assert.throws(() => restoreVersion(dir, version.id), /拒绝直接恢复磁盘文件/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('snapshot fails clearly for an unsaved or invalid project folder', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'astracut-version-invalid-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => createVersion(dir), /不是已保存的 Concat 工程/);
});
