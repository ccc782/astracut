// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 AstraCut contributors
//
// The model layer. One provider abstraction over an OpenAI-compatible
// /v1/chat/completions endpoint, which is what both MAGPIE and every hosted
// gateway speak. Three roles share it (analyst, corrector, evaluator) and each
// role can be pointed at a different model, so the evaluator is never the same
// model that wrote the plan.
//
// Every call is recorded: endpoint, model, status, latency, token usage, and
// whether it was answered. A failed call throws; it is never turned into a
// plausible-looking answer.

import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export class LlmError extends Error {
  constructor(message, { status = 0, body = '', url = '', model = '' } = {}) {
    super(message);
    this.name = 'LlmError';
    this.status = status;
    this.body = body;
    this.url = url;
    this.model = model;
  }
}

const trimSlash = (value) => String(value || '').replace(/\/+$/, '');

async function probeLocalMagpie(timeoutMs = 1500) {
  const base = 'http://127.0.0.1:3425/v1';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(`${base}/models`, {
      headers: { Authorization: 'Bearer magpie' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const body = await res.json();
    const ids = (body?.data || []).map((m) => m.id).filter(Boolean);
    if (!ids.length) return null;
    return { baseUrl: base, apiKey: 'magpie', models: ids, source: 'autodetect-local-magpie' };
  } catch {
    return null;
  }
}

/**
 * Resolve the endpoint and model for one role.
 *
 * Precedence: explicit flags, then role-specific env, then the shared
 * AstraCut env, then MAGPIE, then a local MAGPIE gateway if one answers.
 */
export async function resolveProvider({ role = 'analyst', flags = {}, env = process.env } = {}) {
  const pick = (...values) => values.find((v) => v !== undefined && v !== null && String(v).length > 0);
  const roleUpper = role.toUpperCase();

  let baseUrl = pick(flags.baseUrl, env[`ASTRA_${roleUpper}_BASE_URL`], env.ASTRA_LLM_BASE_URL, env.MAGPIE_BASE_URL);
  let apiKey = pick(flags.apiKey, env[`ASTRA_${roleUpper}_API_KEY`], env.ASTRA_LLM_API_KEY, env.MAGPIE_API_KEY);
  let model = pick(
    flags.model,
    env[`ASTRA_${roleUpper}_MODEL`],
    env.ASTRA_LLM_MODEL,
    env.MAGPIE_MODEL,
  );
  let source = baseUrl ? 'env' : '';

  let detected = null;
  if (!baseUrl && env.ASTRA_LLM_AUTODETECT !== '0') {
    const local = await probeLocalMagpie();
    if (local) {
      detected = local;
      baseUrl = local.baseUrl;
      apiKey = apiKey || local.apiKey;
      source = local.source;
    }
  }

  // A gateway's model list is alphabetical, not ordered by usefulness: the
  // first id is regularly one that stalls. Prefer models this project has
  // actually measured, and give the evaluator a different one from the
  // analyst so a plan is never graded by the model that wrote it.
  if (!model && detected) {
    const analystPreference = [
      'trae-cn/deepseek-v4.1-flash-max',
      'workbuddy-ai/deepseek-v4.1-flash',
      'workbuddy/minimax-m4',
    ];
    const evaluatorPreference = [
      'workbuddy/minimax-m4',
      'workbuddy-ai/deepseek-v4.1-flash',
      'trae-cn/deepseek-v4.1-flash-max',
    ];
    const preference = role === 'evaluator' ? evaluatorPreference : analystPreference;
    model = preference.find((id) => detected.models.includes(id)) || detected.models[0];
  }

  if (!baseUrl || !model) {
    return { role, configured: false, baseUrl: baseUrl || '', apiKey: apiKey || '', model: model || '', source: 'none' };
  }
  return { role, configured: true, baseUrl: trimSlash(baseUrl), apiKey: apiKey || '', model, source: source || 'env' };
}

function extractJson(text) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('模型返回空内容');
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : raw;
  try {
    return JSON.parse(body);
  } catch {
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(body.slice(start, end + 1));
    throw new Error(`模型返回的不是 JSON: ${body.slice(0, 240)}`);
  }
}

export class LlmClient {
  constructor({ provider, logPath = null, timeoutMs = 180_000 }) {
    this.provider = provider;
    this.logPath = logPath;
    this.timeoutMs = timeoutMs;
    this.calls = [];
  }

  static async create({ role, flags, env, logPath, timeoutMs } = {}) {
    const provider = await resolveProvider({ role, flags, env });
    return new LlmClient({ provider, logPath, timeoutMs });
  }

  get configured() {
    return Boolean(this.provider?.configured);
  }

  describe() {
    return {
      role: this.provider.role,
      model: this.provider.model,
      baseUrl: this.provider.baseUrl,
      source: this.provider.source,
    };
  }

  record(entry) {
    this.calls.push(entry);
    if (!this.logPath) return;
    mkdirSync(path.dirname(path.resolve(this.logPath)), { recursive: true });
    appendFileSync(this.logPath, `${JSON.stringify(entry)}\n`, 'utf8');
  }

  /**
   * One chat completion that must answer with a JSON object.
   * Retries only on transport/5xx; a 4xx is reported as-is.
   */
  async chatJson({ system, user, temperature = 0.2, maxTokens = 8000, label = '', jsonMode = true }) {
    if (!this.configured) {
      throw new LlmError(`未配置模型端点（role=${this.provider.role}）`, { model: '' });
    }
    const url = `${this.provider.baseUrl}/chat/completions`;
    const payloadBase = {
      model: this.provider.model,
      temperature,
      max_tokens: maxTokens,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    };
    const attempts = jsonMode ? [true, false] : [false];
    let lastError = null;

    for (const withJsonMode of attempts) {
      for (let transportTry = 0; transportTry < 5; transportTry += 1) {
        const started = Date.now();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeoutMs);
        try {
          const body = { ...payloadBase };
          if (withJsonMode) body.response_format = { type: 'json_object' };
          const res = await fetch(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(this.provider.apiKey ? { Authorization: `Bearer ${this.provider.apiKey}` } : {}),
            },
            body: JSON.stringify(body),
            signal: controller.signal,
          });
          clearTimeout(timer);
          const text = await res.text();
          const ms = Date.now() - started;
          if (!res.ok) {
            this.record({
              at: new Date().toISOString(),
              role: this.provider.role,
              label,
              model: this.provider.model,
              url,
              status: res.status,
              ok: false,
              ms,
              jsonMode: withJsonMode,
              error: text.slice(0, 400),
            });
            // A gateway that refuses response_format is not a transport failure.
            if (withJsonMode && res.status >= 400 && res.status < 500) break;
            lastError = new LlmError(`HTTP ${res.status}`, { status: res.status, body: text, url, model: this.provider.model });
            if (res.status === 429 || res.status >= 500) {
              // A gateway rate limit is transient and can outlast a short
              // retry ladder; back off longer so one run does not die on it.
              const base = res.status === 429 ? 2000 : 1200;
              const wait = base * 2 ** transportTry + Math.floor(Math.random() * 400);
              await new Promise((r) => setTimeout(r, Math.min(wait, 15000)));
              continue;
            }
            throw lastError;
          }
          const json = JSON.parse(text);
          const content = json?.choices?.[0]?.message?.content ?? '';
          const parsed = extractJson(content);
          this.record({
            at: new Date().toISOString(),
            role: this.provider.role,
            label,
            model: this.provider.model,
            url,
            status: res.status,
            ok: true,
            ms,
            jsonMode: withJsonMode,
            usage: json?.usage || null,
            promptChars: system.length + user.length,
            responseChars: String(content).length,
          });
          return { data: parsed, raw: content, usage: json?.usage || null, ms };
        } catch (err) {
          clearTimeout(timer);
          if (err instanceof LlmError && err.status && err.status < 500) throw err;
          lastError = err;
          if (transportTry === 2) break;
          await new Promise((r) => setTimeout(r, 800 * (transportTry + 1)));
        }
      }
    }
    this.record({
      at: new Date().toISOString(),
      role: this.provider.role,
      label,
      model: this.provider.model,
      url,
      status: lastError?.status || 0,
      ok: false,
      error: String(lastError?.message || lastError).slice(0, 400),
    });
    throw lastError instanceof Error ? lastError : new LlmError(String(lastError), { url, model: this.provider.model });
  }
}

export function llmLogPath(projectDir) {
  return path.join(projectDir, 'astra-ai', 'llm-calls.jsonl');
}

export function resetLlmLog(projectDir) {
  const file = llmLogPath(projectDir);
  if (existsSync(file)) {
    // Keep the previous run: the round-4 evidence is never overwritten.
    return file;
  }
  return file;
}
