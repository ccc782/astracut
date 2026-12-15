// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors

// Immutable checkpoints for Concat projects. The Concat document remains the
// only timeline model; snapshots are byte-for-byte recovery points, not an
// alternate editor format.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

const VERSION_DIR = path.join('astra-ai', 'versions');
const DOCUMENT = 'project.concat';
const MANIFEST = 'concat.json';
const AI_FILES = [
  'manifest.json', 'plan.json', 'plans.json', 'plan-proposed.json',
  'caption-decisions.json', 'corrections.json', 'understanding.json',
  'trim.json', 'cutpoints-before.json', 'cutpoints-final.json',
  'apply.json', 'analysis.json', 'diarization.json', 'evaluation.json', 'measurements.json',
  'llm-calls.jsonl',
].map((file) => path.join('astra-ai', file));
const STATE_FILES = [DOCUMENT, MANIFEST, ...AI_FILES];

function isVersionedFile(relative) {
  return STATE_FILES.includes(relative)
    || (relative.startsWith(`${path.join('astra-ai', 'plans', 'history')}${path.sep}`)
      && relative.endsWith('.json'));
}

function filesToSnapshot(root) {
  const historyDir = path.join(root, 'astra-ai', 'plans', 'history');
  const history = existsSync(historyDir)
    ? readdirSync(historyDir).filter((name) => name.endsWith('.json')).map((name) => path.join('astra-ai', 'plans', 'history', name))
    : [];
  return [...new Set([...STATE_FILES, ...history])];
}

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function atomicJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
  renameSync(temp, file);
}

function versionRoot(projectPath) {
  return path.join(path.resolve(projectPath), VERSION_DIR);
}

function versionId(name = 'checkpoint') {
  const safe = String(name || 'checkpoint').trim().replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'checkpoint';
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `${stamp}-${safe}-${randomUUID().slice(0, 8)}`;
}

function assertProjectClosed(projectPath) {
  const lock = path.join(path.resolve(projectPath), 'concat.lock');
  if (existsSync(lock)) {
    let owner = '未知进程';
    try { owner = readFileSync(lock, 'utf8').slice(0, 300).replace(/\s+/g, ' '); } catch { /* report generic owner */ }
    throw new Error(`工程有 Concat 锁，拒绝直接恢复磁盘文件：${owner}。先在 Concat 中关闭工程再恢复。`);
  }
}

/** Save a byte-exact, immutable project checkpoint. Does not copy source media. */
export function createVersion(projectPath, { label = 'checkpoint', reason = 'manual', parent = null } = {}) {
  const root = path.resolve(projectPath);
  assertProjectClosed(root);
  const document = path.join(root, DOCUMENT);
  const manifest = path.join(root, MANIFEST);
  if (!existsSync(document) || !existsSync(manifest)) throw new Error(`不是已保存的 Concat 工程：${root}`);

  const id = versionId(label);
  const dir = path.join(versionRoot(root), id);
  mkdirSync(dir, { recursive: true });
  const files = [];
  for (const relative of filesToSnapshot(root)) {
    const source = path.join(root, relative);
    if (!existsSync(source)) continue;
    const destination = path.join(dir, relative);
    mkdirSync(path.dirname(destination), { recursive: true });
    const before = sha256(source);
    copyFileSync(source, destination);
    const hash = sha256(destination);
    if (hash !== before || sha256(source) !== before) throw new Error(`快照期间文件变化，请重试：${relative}`);
    files.push({ relative, sha256: hash, bytes: statSync(destination).size });
  }
  const docCopy = path.join(dir, DOCUMENT);
  const manifestCopy = path.join(dir, MANIFEST);
  const metadata = {
    schemaVersion: 1,
    id,
    label: String(label),
    reason,
    parent,
    createdAt: new Date().toISOString(),
    projectPath: root,
    document: DOCUMENT,
    documentSha256: sha256(docCopy),
    documentBytes: statSync(docCopy).size,
    manifestSha256: sha256(manifestCopy),
    files,
  };
  atomicJson(path.join(dir, 'version.json'), metadata);
  return metadata;
}

export function listVersions(projectPath) {
  const root = versionRoot(projectPath);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const metadataFile = path.join(root, entry.name, 'version.json');
      if (!existsSync(metadataFile)) return null;
      try {
        const metadata = JSON.parse(readFileSync(metadataFile, 'utf8'));
        const doc = path.join(root, entry.name, DOCUMENT);
        return {
          ...metadata,
          path: doc,
          valid: (metadata.files || []).length >= 2 && metadata.files.every((file) => {
            if (!isVersionedFile(file.relative)) return false;
            const saved = path.join(root, entry.name, file.relative);
            return existsSync(saved) && sha256(saved) === file.sha256;
          }),
        };
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Restore a checkpoint as a new branch, preserving the current disk state first. */
export function restoreVersion(projectPath, id) {
  const root = path.resolve(projectPath);
  assertProjectClosed(root);
  const entry = listVersions(root).find((version) => version.id === id);
  if (!entry) throw new Error(`版本不存在：${id}`);
  if (!entry.valid) throw new Error(`版本文件校验失败：${id}`);

  const current = createVersion(root, { label: 'before-restore', reason: `restore:${id}` });
  const restoreFiles = (version) => {
    const saved = new Set(version.files.map((file) => file.relative));
    const historyDir = path.join(root, 'astra-ai', 'plans', 'history');
    const existingHistory = existsSync(historyDir)
      ? readdirSync(historyDir).filter((name) => name.endsWith('.json')).map((name) => path.join('astra-ai', 'plans', 'history', name))
      : [];
    const allKnownFiles = [...new Set([...STATE_FILES, ...existingHistory, ...saved])].filter(isVersionedFile);
    for (const relative of allKnownFiles) {
      const target = path.join(root, relative);
      if (!saved.has(relative)) {
        if (existsSync(target)) rmSync(target);
        continue;
      }
      mkdirSync(path.dirname(target), { recursive: true });
      const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
      copyFileSync(path.join(versionRoot(root), version.id, relative), temporary);
      renameSync(temporary, target);
    }
  };
  // Durable journal survives an interrupted restore. A later launch can show
  // the exact recovery checkpoint rather than silently open mixed state.
  const journal = path.join(versionRoot(root), 'restore-in-progress.json');
  atomicJson(journal, { source: entry.id, rollback: current.id, at: new Date().toISOString() });
  try {
    restoreFiles(entry);
  } catch (error) {
    restoreFiles(current);
    rmSync(journal);
    throw error;
  }
  const restored = createVersion(root, { label: `restored-${id.slice(-16)}`, reason: `restore:${id}`, parent: id });
  rmSync(journal);
  return { previous: current, restored, source: entry };
}

