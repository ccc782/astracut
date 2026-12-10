// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// A JSON-RPC over stdio client for Concat's MCP server. The sidecar never
// invents a second edit model: every operation here is one of the 50 tools
// the engine already exposes, applied to the real project.

import { spawn } from 'node:child_process';
import readline from 'node:readline';

export class McpClient {
  constructor(exe) {
    this.exe = exe;
    this.seq = 0;
    this.pending = new Map();
    this.stderr = '';
  }

  static async start(exe) {
    const client = new McpClient(exe);
    await client.open();
    return client;
  }

  async open() {
    this.proc = spawn(this.exe, ['--mcp', 'headless'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk) => {
      this.stderr += chunk;
      if (this.stderr.length > 24000) this.stderr = this.stderr.slice(-24000);
    });
    this.proc.on('error', (err) => this.failAll(new Error(`无法启动 ${this.exe}: ${err.message}`)));
    this.proc.on('exit', (code) => this.failAll(new Error(`Concat MCP 退出 (${code}): ${this.stderr.slice(-1200)}`)));

    this.rl = readline.createInterface({ input: this.proc.stdout });
    this.rl.on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg.id === undefined || msg.id === null) return; // a server event
      const slot = this.pending.get(msg.id);
      if (!slot) return;
      this.pending.delete(msg.id);
      clearTimeout(slot.timer);
      if (msg.error) slot.reject(new Error(`MCP ${slot.method}: ${JSON.stringify(msg.error).slice(0, 1200)}`));
      else slot.resolve(msg.result);
    });

    await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'astracut-ai', version: '0.1.0' },
    });
    this.notify('notifications/initialized', {});
  }

  failAll(error) {
    for (const slot of this.pending.values()) {
      clearTimeout(slot.timer);
      slot.reject(error);
    }
    this.pending.clear();
  }

  request(method, params = {}, timeoutMs = 600_000) {
    if (!this.proc || this.proc.exitCode !== null) {
      return Promise.reject(new Error(`Concat MCP 已退出: ${this.stderr.slice(-800)}`));
    }
    const id = ++this.seq;
    const message = { jsonrpc: '2.0', id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP ${method} 超时（${Math.round(timeoutMs / 1000)}s）`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      this.proc.stdin.write(`${JSON.stringify(message)}\n`);
    });
  }

  notify(method, params = {}) {
    if (!this.proc || this.proc.exitCode !== null) return;
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async callTool(name, args = {}, timeoutMs = 600_000) {
    const result = await this.request('tools/call', { name, arguments: args }, timeoutMs);
    const texts = (result?.content || [])
      .filter((part) => part.type === 'text')
      .map((part) => part.text);
    let parsed = texts.length === 1 ? texts[0] : texts;
    if (typeof parsed === 'string') {
      try { parsed = JSON.parse(parsed); } catch { /* keep the text */ }
    }
    if (result?.isError) {
      const detail = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
      throw new Error(`MCP ${name} 失败: ${detail.slice(0, 1200)}`);
    }
    return parsed;
  }

  close() {
    try { this.rl?.close(); } catch { /* already closed */ }
    try { this.proc?.stdin.end(); } catch { /* already closed */ }
    try { this.proc?.kill(); } catch { /* already gone */ }
  }
}
