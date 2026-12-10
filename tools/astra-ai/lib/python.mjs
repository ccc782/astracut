// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// The Python bridge contract kept from AstraCut v0.1: one JSON job file in,
// tagged progress lines on stdout, a JSON result file out.

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** tools/astra-ai */
export const sidecarRoot = path.resolve(__dirname, '..');

export function pythonBin(settings = {}) {
  return (
    settings?.pythonPath ||
    process.env.ASTRA_PYTHON ||
    process.env.ASTRACUT_PYTHON ||
    (process.platform === 'win32' ? 'python' : 'python3')
  );
}

export function pythonScript(name) {
  return path.join(sidecarRoot, 'python', name);
}

export function runPython(settings, scriptName, jobPath, { timeoutMs = 30 * 60_000, onStdout } = {}) {
  return new Promise((resolve, reject) => {
    const bin = pythonBin(settings);
    const script = pythonScript(scriptName);
    const child = spawn(bin, [script, '--job', jobPath], {
      cwd: sidecarRoot,
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`${scriptName} 超时（${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      stdout += text;
      onStdout?.(text);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`${bin} 启动失败: ${err.message}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(Object.assign(new Error(`${scriptName} 退出码 ${code}\n${(stderr || stdout).slice(-2500)}`), { code, stdout, stderr }));
    });
  });
}

export function parseTaggedLines(text, tag, onPayload) {
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith(`@@${tag} `)) continue;
    try {
      onPayload(JSON.parse(line.slice(tag.length + 3)));
    } catch {
      /* malformed progress line: ignore */
    }
  }
}
