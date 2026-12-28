import type { Response } from 'express';
import type Database from 'better-sqlite3';
import type { StorageManager } from '../storage/storageManager.js';
import { decryptSecret, encryptSecret, maskSecret } from '../utils/crypto.js';
import { nowIso, uuid } from '../utils/fs.js';
import { badRequest, notFound } from '../utils/errors.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('ai');

export interface AiConfigRow {
  id: string;
  name: string;
  provider: string;
  base_url: string;
  model: string;
  api_key_enc: string;
  key_hint: string;
  is_default: number;
  created_at: string;
  updated_at: string;
}

export interface AiConfigPublic {
  id: string;
  name: string;
  provider: string;
  base_url: string;
  model: string;
  has_key: boolean;
  key_hint: string;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export function normalizeBaseUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw badRequest('AI Base URL 格式无效，请填写以 http:// 或 https:// 开头的完整地址', 'INVALID_AI_URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw badRequest('仅支持 HTTP / HTTPS 协议的 AI 接口地址', 'INVALID_AI_PROTOCOL');
  }
  return u.toString().replace(/\/+$/, '');
}

function buildCompletionsEndpoint(baseUrl: string): string {
  const clean = normalizeBaseUrl(baseUrl);
  if (clean.endsWith('/chat/completions')) return clean;
  if (clean.endsWith('/v1')) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

export class AiService {
  constructor(
    private readonly getDb: () => Database.Database,
    private readonly storage: StorageManager,
  ) {}

  private get db(): Database.Database {
    return this.getDb();
  }

  private toPublic(r: AiConfigRow): AiConfigPublic {
    return {
      id: r.id,
      name: r.name,
      provider: r.provider,
      base_url: r.base_url,
      model: r.model,
      has_key: Boolean(r.api_key_enc),
      key_hint: r.key_hint,
      is_default: r.is_default === 1,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  }

  listConfigs(): AiConfigPublic[] {
    const rows = this.db.prepare('SELECT * FROM ai_configs ORDER BY is_default DESC, created_at ASC').all() as AiConfigRow[];
    return rows.map((r) => this.toPublic(r));
  }

  createConfig(input: {
    name: string;
    provider?: string;
    baseUrl: string;
    model: string;
    apiKey?: string;
    isDefault?: boolean;
  }): AiConfigPublic {
    const base_url = normalizeBaseUrl(input.baseUrl);
    const id = uuid();
    const ts = nowIso();
    const rawKey = (input.apiKey ?? '').trim();
    const enc = rawKey ? encryptSecret(this.storage, rawKey) : '';
    const hint = maskSecret(rawKey);
    const existingCount = (this.db.prepare('SELECT COUNT(*) AS c FROM ai_configs').get() as { c: number }).c;
    const makeDefault = input.isDefault || existingCount === 0 ? 1 : 0;

    const tx = this.db.transaction(() => {
      if (makeDefault === 1) this.db.prepare('UPDATE ai_configs SET is_default = 0').run();
      this.db
        .prepare(`
          INSERT INTO ai_configs (id, name, provider, base_url, model, api_key_enc, key_hint, is_default, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          id,
          input.name.trim() || 'DeepSeek',
          input.provider || 'deepseek',
          base_url,
          input.model.trim() || 'deepseek-chat',
          enc,
          hint,
          makeDefault,
          ts,
          ts,
        );
    });
    tx();
    return this.toPublic(this.db.prepare('SELECT * FROM ai_configs WHERE id = ?').get(id) as AiConfigRow);
  }

  updateConfig(
    id: string,
    patch: { name?: string; provider?: string; baseUrl?: string; model?: string; apiKey?: string; isDefault?: boolean },
  ): AiConfigPublic {
    const existing = this.db.prepare('SELECT * FROM ai_configs WHERE id = ?').get(id) as AiConfigRow | undefined;
    if (!existing) throw notFound('未找到该 AI 配置');

    const fields = ['updated_at = ?'];
    const vals: unknown[] = [nowIso()];
    if (patch.name !== undefined) {
      fields.push('name = ?');
      vals.push(patch.name.trim() || existing.name);
    }
    if (patch.provider !== undefined) {
      fields.push('provider = ?');
      vals.push(patch.provider);
    }
    if (patch.baseUrl !== undefined) {
      fields.push('base_url = ?');
      vals.push(normalizeBaseUrl(patch.baseUrl));
    }
    if (patch.model !== undefined) {
      fields.push('model = ?');
      vals.push(patch.model.trim() || existing.model);
    }
    if (patch.apiKey !== undefined && patch.apiKey.trim() !== '') {
      const k = patch.apiKey.trim();
      fields.push('api_key_enc = ?', 'key_hint = ?');
      vals.push(encryptSecret(this.storage, k), maskSecret(k));
    }

    const tx = this.db.transaction(() => {
      if (patch.isDefault) {
        this.db.prepare('UPDATE ai_configs SET is_default = 0').run();
        fields.push('is_default = ?');
        vals.push(1);
      }
      vals.push(id);
      this.db.prepare(`UPDATE ai_configs SET ${fields.join(', ')} WHERE id = ?`).run(...vals);
    });
    tx();
    return this.toPublic(this.db.prepare('SELECT * FROM ai_configs WHERE id = ?').get(id) as AiConfigRow);
  }

  deleteConfig(id: string): void {
    this.db.prepare('DELETE FROM ai_configs WHERE id = ?').run(id);
  }

  private resolveConfig(configId?: string): { row: AiConfigRow; apiKey: string } {
    const row = configId
      ? (this.db.prepare('SELECT * FROM ai_configs WHERE id = ?').get(configId) as AiConfigRow | undefined)
      : (this.db.prepare('SELECT * FROM ai_configs ORDER BY is_default DESC, created_at ASC LIMIT 1').get() as
          | AiConfigRow
          | undefined);
    if (!row) throw notFound('尚未配置 AI 模型服务，请先在“我的 -> AI 伴读配置”中添加配置');
    const apiKey = decryptSecret(this.storage, row.api_key_enc);
    const isLocalOllama = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(row.base_url);
    if (!apiKey && !isLocalOllama) {
      throw badRequest('当前 AI 配置尚未填写 API Key，请前往设置完善后再试', 'MISSING_API_KEY');
    }
    return { row, apiKey };
  }

  async testConnection(input: { configId?: string; baseUrl?: string; model?: string; apiKey?: string }): Promise<{
    ok: boolean;
    latencyMs: number;
    model: string;
    replyPreview: string;
  }> {
    let baseUrl = input.baseUrl;
    let model = input.model;
    let apiKey = input.apiKey?.trim() || '';

    if (input.configId) {
      const row = this.db.prepare('SELECT * FROM ai_configs WHERE id = ?').get(input.configId) as AiConfigRow | undefined;
      if (!row) throw notFound('未找到该 AI 配置');
      baseUrl = baseUrl || row.base_url;
      model = model || row.model;
      if (!apiKey) apiKey = decryptSecret(this.storage, row.api_key_enc);
    }

    if (!baseUrl) throw badRequest('请提供 Base URL');
    const endpoint = buildCompletionsEndpoint(baseUrl);
    const chosenModel = (model || 'deepseek-chat').trim();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    const started = Date.now();
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const resp = await fetch(endpoint, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model: chosenModel,
          messages: [{ role: 'user', content: 'Reply with OK.' }],
          max_tokens: 16,
          stream: false,
        }),
      });
      const text = await resp.text();
      if (!resp.ok) {
        throw badRequest(`接口返回错误 HTTP ${resp.status}: ${text.slice(0, 260)}`, 'AI_TEST_FAILED');
      }
      let preview = 'OK';
      try {
        const json = JSON.parse(text) as { choices?: Array<{ message?: { content?: string } }> };
        preview = json.choices?.[0]?.message?.content?.trim() || 'OK';
      } catch {
        preview = text.slice(0, 120);
      }
      return { ok: true, latencyMs: Date.now() - started, model: chosenModel, replyPreview: preview };
    } catch (e) {
      if ((e as Error).name === 'AbortError') {
        throw badRequest('AI 接口连通性测试超时（15 秒）', 'AI_TIMEOUT');
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  async streamChat(opts: {
    res: Response;
    configId?: string;
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    context?: {
      selectedText?: string;
      paragraph?: string;
      surroundingBefore?: string;
      surroundingAfter?: string;
      fullChapterText?: string;
      includeFullChapter?: boolean;
      bookTitle?: string;
      chapterTitle?: string;
    };
    signal: AbortSignal;
  }): Promise<void> {
    const { row, apiKey } = this.resolveConfig(opts.configId);
    const endpoint = buildCompletionsEndpoint(row.base_url);

    // Build token-saving context (or explicit full chapter if user checked it)
    const ctx = opts.context;
    const contextParts: string[] = [];
    if (ctx?.bookTitle) contextParts.push(`《${ctx.bookTitle}》${ctx.chapterTitle ? ` · ${ctx.chapterTitle}` : ''}`);
    if (ctx?.includeFullChapter && ctx.fullChapterText) {
      contextParts.push(`【整章上下文】\n${ctx.fullChapterText.slice(0, 40_000)}`);
    } else if (ctx) {
      const snippet = [
        ctx.surroundingBefore ? ctx.surroundingBefore.slice(-500) : '',
        ctx.paragraph || '',
        ctx.surroundingAfter ? ctx.surroundingAfter.slice(0, 500) : '',
      ]
        .filter(Boolean)
        .join('\n');
      if (snippet) contextParts.push(`【邻近正文上下文（省 Token 模式）】\n${snippet}`);
    }
    if (ctx?.selectedText) {
      contextParts.push(`【用户划选文本】\n${ctx.selectedText}`);
    }

    const systemMsg = {
      role: 'system' as const,
      content:
        '你是“午夜书屋 (AFTERGLOW)”的私人阅读伴读助手。请基于提供的原文片段进行准确、克制、富有洞察力的解答，不编造原文不存在的情节。\n\n' +
        (contextParts.length ? contextParts.join('\n\n') : ''),
    };

    const payloadMessages = [systemMsg, ...opts.messages.filter((m) => m.role !== 'system')];

    opts.res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    opts.res.setHeader('Cache-Control', 'no-cache, no-transform');
    opts.res.setHeader('Connection', 'keep-alive');
    opts.res.flushHeaders?.();

    const sendEvent = (event: string, data: unknown) => {
      if (opts.res.writableEnded) return;
      opts.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    const upstreamAbort = new AbortController();
    const timeout = setTimeout(() => upstreamAbort.abort(new Error('UPSTREAM_TIMEOUT')), 90_000);
    const onClientAbort = () => upstreamAbort.abort(new Error('CLIENT_ABORTED'));
    opts.signal.addEventListener('abort', onClientAbort, { once: true });

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const upstream = await fetch(endpoint, {
        method: 'POST',
        headers,
        signal: upstreamAbort.signal,
        body: JSON.stringify({
          model: row.model,
          messages: payloadMessages,
          stream: true,
        }),
      });

      if (!upstream.ok || !upstream.body) {
        const errBody = await upstream.text().catch(() => '');
        sendEvent('error', {
          code: `HTTP_${upstream.status}`,
          message: `上游 AI 服务返回错误 (${upstream.status}): ${errBody.slice(0, 300)}`,
        });
        sendEvent('done', { ok: false });
        opts.res.end();
        return;
      }

      sendEvent('meta', { model: row.model, provider: row.provider });

      const reader = upstream.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith('data:')) continue;
          const raw = trimmed.slice(5).trim();
          if (raw === '[DONE]') {
            sendEvent('done', { ok: true });
            opts.res.end();
            return;
          }
          try {
            const parsed = JSON.parse(raw) as {
              choices?: Array<{
                delta?: { content?: string; reasoning_content?: string };
                finish_reason?: string | null;
              }>;
              error?: { message?: string };
            };
            if (parsed.error?.message) {
              sendEvent('error', { code: 'UPSTREAM_ERROR', message: parsed.error.message });
              continue;
            }
            const delta = parsed.choices?.[0]?.delta;
            if (delta?.reasoning_content) {
              sendEvent('reasoning', { text: delta.reasoning_content });
            }
            if (delta?.content) {
              sendEvent('content', { text: delta.content });
            }
          } catch {
            /* ignore partial SSE keepalive comments */
          }
        }
      }

      sendEvent('done', { ok: true });
      opts.res.end();
    } catch (e) {
      if (!opts.signal.aborted) {
        const msg = e instanceof Error ? e.message : String(e);
        log.warn('AI chat stream failed', { error: msg });
        sendEvent('error', { code: 'STREAM_ERROR', message: msg === 'UPSTREAM_TIMEOUT' ? 'AI 响应超时（90 秒）' : msg });
        sendEvent('done', { ok: false });
      }
      if (!opts.res.writableEnded) opts.res.end();
    } finally {
      clearTimeout(timeout);
      opts.signal.removeEventListener('abort', onClientAbort);
    }
  }
}
