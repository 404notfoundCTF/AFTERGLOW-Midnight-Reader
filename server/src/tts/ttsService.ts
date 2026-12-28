import crypto from 'node:crypto';
import type Database from 'better-sqlite3';
import type { SettingsRepository } from '../repositories/settingsRepository.js';
import type { StorageManager } from '../storage/storageManager.js';
import { decryptSecret, encryptSecret, maskSecret } from '../utils/crypto.js';
import { AppError, badRequest, notFound } from '../utils/errors.js';
import { nowIso, uuid } from '../utils/fs.js';
import { createLogger } from '../utils/logger.js';
import {
  DEFAULT_CUSTOM_HTTP_BODY_TEMPLATE,
  TTS_DEFAULT_PREFERENCES,
  resolveProviderPreset,
  type PublicTtsProfile,
  type StoredTtsProfile,
  type TtsAdapterType,
  type TtsPlaybackPrefs,
  type TtsProfileInput,
  type TtsProviderType,
  type TtsSynthesizeInput,
} from './ttsPresets.js';

const log = createLogger('tts');

const SETTINGS_PROFILES_KEY = 'tts.profiles';
const SETTINGS_PREFS_KEY = 'tts.preferences';
const TTS_LRU_MAX_ENTRIES = 28;
const TTS_REQUEST_TIMEOUT_MS = 25_000;
const TTS_MAX_TEXT_CHARS = 2_000;

interface CachedAudioEntry {
  buffer: Buffer;
  contentType: string;
}

export interface TtsSynthesizeResult {
  buffer: Buffer;
  contentType: string;
  cacheHit: boolean;
}

export interface TtsStateResult {
  profiles: PublicTtsProfile[];
  preferences: TtsPlaybackPrefs;
  hasDeepSeekAiKey: boolean;
  deepSeekKeyHint: string;
}

function clampSpeed(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 1.0;
  return Math.max(0.5, Math.min(2.0, Math.round(num * 100) / 100));
}

function clampPitch(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 1.0;
  return Math.max(0.5, Math.min(1.6, Math.round(num * 100) / 100));
}

export function normalizeTtsEndpointUrl(raw: string): string {
  const cleaned = raw.trim();
  if (!cleaned) {
    throw badRequest('TTS 接口地址不能为空', 'INVALID_TTS_URL');
  }
  let parsed: URL;
  try {
    // Allow {voice} placeholder in URL template for ElevenLabs validation
    parsed = new URL(cleaned.replace(/\{voice\}/g, 'voice-placeholder'));
  } catch {
    throw badRequest('TTS 接口地址格式无效，请填写以 http:// 或 https:// 开头的完整 URL', 'INVALID_TTS_URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw badRequest('TTS 接口地址仅支持 http:// 或 https:// 协议', 'INVALID_TTS_PROTOCOL');
  }
  return cleaned.replace(/\/+$/, '');
}

function sanitizeExtraBody(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return { ...(raw as Record<string, unknown>) };
}

function sanitizeHeaders(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    if (!key) continue;
    out[key] = typeof v === 'string' ? v : String(v ?? '');
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function toPublicProfile(p: StoredTtsProfile): PublicTtsProfile {
  return {
    id: p.id,
    name: p.name,
    provider: p.provider,
    adapterType: p.adapterType,
    endpointUrl: p.endpointUrl,
    model: p.model,
    voice: p.voice,
    format: p.format,
    has_key: Boolean(p.api_key_enc),
    key_hint: p.key_hint || '',
    reuseDeepSeekAiKey: Boolean(p.reuseDeepSeekAiKey),
    extraBody: p.extraBody || {},
    customHeaders: p.customHeaders,
    customBodyTemplate: p.customBodyTemplate,
    customResponsePath: p.customResponsePath,
    created_at: p.created_at,
    updated_at: p.updated_at,
  };
}

function extractByDotPath(obj: unknown, pathExpr: string): unknown {
  const parts = pathExpr
    .split('.')
    .map((s) => s.trim())
    .filter(Boolean);
  let cur: unknown = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function renderCustomTemplate(
  template: string,
  vars: { text: string; voice: string; model: string; speed: number; apiKey: string },
  jsonEscapeStrings: boolean,
): string {
  const encodeStr = (val: string) => {
    if (!jsonEscapeStrings) return val;
    const jsonWrapped = JSON.stringify(val);
    return jsonWrapped.slice(1, -1);
  };

  let rendered = template;
  // When speed is written unquoted (`"speed": {{speed}}`) or quoted (`"speed": "{{speed}}"`), replace safely
  rendered = rendered.replace(/"\{\{speed\}\}"/g, String(vars.speed));
  rendered = rendered.replace(/\{\{speed\}\}/g, String(vars.speed));
  rendered = rendered.replace(/\{\{text\}\}/g, () => encodeStr(vars.text));
  rendered = rendered.replace(/\{\{voice\}\}/g, () => encodeStr(vars.voice));
  rendered = rendered.replace(/\{\{model\}\}/g, () => encodeStr(vars.model));
  rendered = rendered.replace(/\{\{apiKey\}\}/g, () => encodeStr(vars.apiKey));
  return rendered;
}

function combineSignals(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  isTimedOut: () => boolean;
  cleanup: () => void;
} {
  const ac = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort(new Error('TTS_TIMEOUT'));
  }, timeoutMs);

  const onExternalAbort = () => {
    ac.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      ac.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: ac.signal,
    isTimedOut: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export class TtsService {
  private readonly cache = new Map<string, CachedAudioEntry>();

  constructor(
    private readonly getDb: () => Database.Database,
    private readonly storage: StorageManager,
    private readonly settingsRepo: SettingsRepository,
  ) {}

  private readStoredProfiles(): StoredTtsProfile[] {
    const raw = this.settingsRepo.get<StoredTtsProfile[]>(SETTINGS_PROFILES_KEY, []);
    if (!Array.isArray(raw)) return [];
    return raw.filter((item) => item && typeof item.id === 'string');
  }

  private writeStoredProfiles(profiles: StoredTtsProfile[]): void {
    this.settingsRepo.set(SETTINGS_PROFILES_KEY, profiles);
  }

  private readPreferences(): TtsPlaybackPrefs {
    const raw = this.settingsRepo.get<Partial<TtsPlaybackPrefs>>(SETTINGS_PREFS_KEY, TTS_DEFAULT_PREFERENCES);
    return {
      engine: raw?.engine === 'external' ? 'external' : 'web-speech',
      voiceId: typeof raw?.voiceId === 'string' ? raw.voiceId : '',
      rate: clampSpeed(raw?.rate ?? 1.0),
      pitch: clampPitch(raw?.pitch ?? 1.0),
      autoFollow: raw?.autoFollow !== false,
    };
  }

  private getDeepSeekAiRow(): { api_key_enc: string; key_hint: string } | null {
    try {
      const row = this.getDb()
        .prepare(
          `SELECT api_key_enc, key_hint
           FROM ai_configs
           WHERE provider = 'deepseek' AND api_key_enc != ''
           ORDER BY is_default DESC, updated_at DESC
           LIMIT 1`,
        )
        .get() as { api_key_enc: string; key_hint: string } | undefined;
      return row ?? null;
    } catch {
      return null;
    }
  }

  listState(): TtsStateResult {
    const profiles = this.readStoredProfiles().map(toPublicProfile);
    const preferences = this.readPreferences();
    const dsRow = this.getDeepSeekAiRow();
    return {
      profiles,
      preferences,
      hasDeepSeekAiKey: Boolean(dsRow?.api_key_enc),
      deepSeekKeyHint: dsRow?.key_hint || '',
    };
  }

  createProfile(input: TtsProfileInput): PublicTtsProfile {
    const provider = (input.provider || 'openai') as TtsProviderType;
    const preset = resolveProviderPreset(provider);
    const endpointUrl = normalizeTtsEndpointUrl(input.endpointUrl || preset.defaultEndpointUrl);
    const rawKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
    const now = nowIso();
    const adapterType: TtsAdapterType = input.adapterType || preset.adapterType;

    const record: StoredTtsProfile = {
      id: uuid(),
      name: (input.name || `${preset.label}音色`).trim().slice(0, 60),
      provider: preset.provider,
      adapterType,
      endpointUrl,
      model: (input.model ?? preset.defaultModel).trim(),
      voice: (input.voice ?? preset.defaultVoice).trim(),
      format: (input.format ?? preset.format).trim() || preset.format,
      api_key_enc: rawKey ? encryptSecret(this.storage, rawKey) : '',
      key_hint: rawKey ? maskSecret(rawKey) : '',
      reuseDeepSeekAiKey: Boolean(input.reuseDeepSeekAiKey && preset.supportsDeepSeekReuse),
      extraBody: sanitizeExtraBody(input.extraBody),
      customHeaders: sanitizeHeaders(input.customHeaders),
      customBodyTemplate:
        typeof input.customBodyTemplate === 'string' && input.customBodyTemplate.trim()
          ? input.customBodyTemplate
          : preset.provider === 'custom-http'
            ? DEFAULT_CUSTOM_HTTP_BODY_TEMPLATE
            : undefined,
      customResponsePath:
        typeof input.customResponsePath === 'string' && input.customResponsePath.trim()
          ? input.customResponsePath.trim()
          : undefined,
      created_at: now,
      updated_at: now,
    };

    const existing = this.readStoredProfiles();
    existing.unshift(record);
    this.writeStoredProfiles(existing);
    return toPublicProfile(record);
  }

  updateProfile(id: string, input: TtsProfileInput): PublicTtsProfile {
    const existing = this.readStoredProfiles();
    const idx = existing.findIndex((p) => p.id === id);
    if (idx < 0) throw notFound('音色配置不存在');

    const prev = existing[idx];
    const provider = (input.provider || prev.provider) as TtsProviderType;
    const preset = resolveProviderPreset(provider);
    const endpointUrl =
      input.endpointUrl !== undefined ? normalizeTtsEndpointUrl(input.endpointUrl) : prev.endpointUrl;

    let apiKeyEnc = prev.api_key_enc;
    let keyHint = prev.key_hint;
    if (typeof input.apiKey === 'string') {
      const trimmed = input.apiKey.trim();
      if (trimmed) {
        apiKeyEnc = encryptSecret(this.storage, trimmed);
        keyHint = maskSecret(trimmed);
      } else if (input.apiKey === '') {
        // Explicit empty string keeps existing key unless caller switches to reuse DeepSeek key or clears intentionally?
        // Leave existing encrypted key untouched when apiKey === '' (edit form leaves password field blank).
      }
    }

    const updated: StoredTtsProfile = {
      ...prev,
      name: input.name !== undefined ? input.name.trim().slice(0, 60) || prev.name : prev.name,
      provider: preset.provider,
      adapterType: input.adapterType || (input.provider ? preset.adapterType : prev.adapterType),
      endpointUrl,
      model: input.model !== undefined ? input.model.trim() : prev.model,
      voice: input.voice !== undefined ? input.voice.trim() : prev.voice,
      format: input.format !== undefined ? input.format.trim() || preset.format : prev.format,
      api_key_enc: apiKeyEnc,
      key_hint: keyHint,
      reuseDeepSeekAiKey:
        input.reuseDeepSeekAiKey !== undefined
          ? Boolean(input.reuseDeepSeekAiKey && preset.supportsDeepSeekReuse)
          : prev.reuseDeepSeekAiKey,
      extraBody: input.extraBody !== undefined ? sanitizeExtraBody(input.extraBody) : prev.extraBody,
      customHeaders:
        input.customHeaders !== undefined ? sanitizeHeaders(input.customHeaders) : prev.customHeaders,
      customBodyTemplate:
        input.customBodyTemplate !== undefined ? input.customBodyTemplate : prev.customBodyTemplate,
      customResponsePath:
        input.customResponsePath !== undefined
          ? input.customResponsePath.trim() || undefined
          : prev.customResponsePath,
      updated_at: nowIso(),
    };

    existing[idx] = updated;
    this.writeStoredProfiles(existing);
    return toPublicProfile(updated);
  }

  deleteProfile(id: string): void {
    const existing = this.readStoredProfiles();
    const next = existing.filter((p) => p.id !== id);
    if (next.length === existing.length) throw notFound('音色配置不存在');
    this.writeStoredProfiles(next);

    const prefs = this.readPreferences();
    if (prefs.engine === 'external' && prefs.voiceId === id) {
      this.savePreferences({ ...prefs, engine: 'web-speech', voiceId: '' });
    }
  }

  savePreferences(partial: Partial<TtsPlaybackPrefs>): TtsPlaybackPrefs {
    const cur = this.readPreferences();
    const next: TtsPlaybackPrefs = {
      engine: partial.engine === 'external' || partial.engine === 'web-speech' ? partial.engine : cur.engine,
      voiceId: typeof partial.voiceId === 'string' ? partial.voiceId : cur.voiceId,
      rate: partial.rate !== undefined ? clampSpeed(partial.rate) : cur.rate,
      pitch: partial.pitch !== undefined ? clampPitch(partial.pitch) : cur.pitch,
      autoFollow: partial.autoFollow !== undefined ? Boolean(partial.autoFollow) : cur.autoFollow,
    };
    this.settingsRepo.set(SETTINGS_PREFS_KEY, next);
    return next;
  }

  private resolveSecretKey(storedProfile: StoredTtsProfile | null, draft?: TtsProfileInput, reuseDeepSeek = false): string {
    const rawDraftKey = typeof draft?.apiKey === 'string' ? draft.apiKey.trim() : '';
    if (rawDraftKey) return rawDraftKey;

    if (reuseDeepSeek) {
      const dsRow = this.getDeepSeekAiRow();
      if (!dsRow?.api_key_enc) {
        throw badRequest('尚未配置 DeepSeek AI Key，请先在 AI 伴读设置或此处填写 API Key', 'TTS_MISSING_DEEPSEEK_KEY');
      }
      return decryptSecret(this.storage, dsRow.api_key_enc);
    }

    if (storedProfile?.api_key_enc) {
      return decryptSecret(this.storage, storedProfile.api_key_enc);
    }

    return '';
  }

  private mapUpstreamError(status: number, rawBody: string, providerLabel: string): AppError {
    let detail = '';
    try {
      const parsed = JSON.parse(rawBody) as { error?: { message?: string } | string; message?: string; detail?: string };
      if (typeof parsed.error === 'string') detail = parsed.error;
      else if (parsed.error?.message) detail = parsed.error.message;
      else if (parsed.message) detail = parsed.message;
      else if (parsed.detail) detail = parsed.detail;
    } catch {
      detail = rawBody.trim().slice(0, 180);
    }

    const suffix = detail ? ` (${detail.slice(0, 120)})` : '';
    if (status === 401 || status === 403) {
      return new AppError(401, 'TTS_AUTH_FAILED', `${providerLabel} API Key 无效或无访问权限，请检查密钥${suffix}`);
    }
    if (status === 402) {
      return new AppError(402, 'TTS_QUOTA_EXCEEDED', `${providerLabel} 账户额度不足或已欠费${suffix}`);
    }
    if (status === 404) {
      return new AppError(404, 'TTS_ENDPOINT_NOT_FOUND', `${providerLabel} 接口地址不存在 (404)，请检查或修正 Endpoint URL${suffix}`);
    }
    if (status === 429) {
      return new AppError(429, 'TTS_RATE_LIMITED', `${providerLabel} 请求过于频繁或超出速率限制 (429)，请稍后再试${suffix}`);
    }
    return new AppError(502, 'TTS_UPSTREAM_ERROR', `${providerLabel} 语音合成失败 (HTTP ${status})${suffix}`);
  }

  private getLru(cacheKey: string): CachedAudioEntry | undefined {
    const hit = this.cache.get(cacheKey);
    if (!hit) return undefined;
    // Refresh LRU recency
    this.cache.delete(cacheKey);
    this.cache.set(cacheKey, hit);
    return hit;
  }

  private setLru(cacheKey: string, entry: CachedAudioEntry): void {
    if (this.cache.has(cacheKey)) {
      this.cache.delete(cacheKey);
    } else if (this.cache.size >= TTS_LRU_MAX_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) this.cache.delete(oldestKey);
    }
    this.cache.set(cacheKey, entry);
  }

  async synthesize(input: TtsSynthesizeInput, externalSignal?: AbortSignal): Promise<TtsSynthesizeResult> {
    const text = typeof input.text === 'string' ? input.text.trim() : '';
    if (!text) throw badRequest('朗读文本不能为空', 'TTS_EMPTY_TEXT');
    if (text.length > TTS_MAX_TEXT_CHARS) {
      throw badRequest(`单段朗读文本超过上限 (${TTS_MAX_TEXT_CHARS} 字)`, 'TTS_TEXT_TOO_LONG');
    }

    const profiles = this.readStoredProfiles();
    const targetId = input.profileId || input.draft?.id;
    const storedProfile = targetId ? profiles.find((p) => p.id === targetId) ?? null : null;
    if (input.profileId && !storedProfile && !input.draft) {
      throw notFound('选中的外部音色配置不存在');
    }

    const draft = input.draft;
    const provider = ((draft?.provider || storedProfile?.provider || 'openai') as TtsProviderType);
    const preset = resolveProviderPreset(provider);
    const adapterType: TtsAdapterType = draft?.adapterType || (draft?.provider ? preset.adapterType : storedProfile?.adapterType) || preset.adapterType;
    const endpointUrl = normalizeTtsEndpointUrl(
      draft?.endpointUrl || storedProfile?.endpointUrl || preset.defaultEndpointUrl,
    );
    const model = (draft?.model ?? storedProfile?.model ?? preset.defaultModel).trim();
    const voice = (draft?.voice ?? storedProfile?.voice ?? preset.defaultVoice).trim();
    const format = (draft?.format ?? storedProfile?.format ?? preset.format).trim() || preset.format;
    const reuseDeepSeekAiKey =
      draft?.reuseDeepSeekAiKey !== undefined
        ? Boolean(draft.reuseDeepSeekAiKey && preset.supportsDeepSeekReuse)
        : Boolean(storedProfile?.reuseDeepSeekAiKey && preset.supportsDeepSeekReuse);
    const extraBody = sanitizeExtraBody(draft?.extraBody ?? storedProfile?.extraBody);
    const customHeaders = sanitizeHeaders(draft?.customHeaders ?? storedProfile?.customHeaders);
    const customBodyTemplate =
      draft?.customBodyTemplate ?? storedProfile?.customBodyTemplate ?? DEFAULT_CUSTOM_HTTP_BODY_TEMPLATE;
    const customResponsePath = (draft?.customResponsePath ?? storedProfile?.customResponsePath ?? '').trim();

    const apiKey = this.resolveSecretKey(storedProfile, draft, reuseDeepSeekAiKey);
    if (!preset.allowEmptyKey && adapterType !== 'custom-http' && !apiKey) {
      throw badRequest(`${preset.label} 需要填写 API Key 后才能合成语音`, 'TTS_MISSING_KEY');
    }

    const speed = clampSpeed(input.speed ?? 1.0);
    // DeepSeek endpoint does not take `speed` parameter; client adjusts `playbackRate` dynamically,
    // so speed is intentionally omitted from DeepSeek's cache key too.
    const cacheSpeed = adapterType === 'deepseek' ? 'client-rate' : String(speed);
    const resolvedUrl =
      adapterType === 'elevenlabs'
        ? endpointUrl.replace(/\{voice\}/g, encodeURIComponent(voice || preset.defaultVoice))
        : endpointUrl;

    const cacheKey = crypto
      .createHash('sha256')
      .update(
        JSON.stringify({
          adapterType,
          resolvedUrl,
          model,
          voice,
          cacheSpeed,
          format,
          extraBody,
          customHeaders,
          customBodyTemplate: adapterType === 'custom-http' ? customBodyTemplate : '',
          customResponsePath: adapterType === 'custom-http' ? customResponsePath : '',
          text,
        }),
      )
      .digest('hex');

    const cached = this.getLru(cacheKey);
    if (cached) {
      return { buffer: cached.buffer, contentType: cached.contentType, cacheHit: true };
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    let requestBodyStr = '';

    if (adapterType === 'deepseek') {
      headers.Authorization = `Bearer ${apiKey}`;
      requestBodyStr = JSON.stringify({
        ...extraBody,
        text,
        voice_id: voice || 'stella',
        format: format === 'pcm' ? 'pcm' : 'wav',
        filter_markdown: true,
      });
    } else if (adapterType === 'openai-compatible') {
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      requestBodyStr = JSON.stringify({
        ...extraBody,
        model: model || preset.defaultModel || 'tts-1',
        input: text,
        voice: voice || preset.defaultVoice || 'alloy',
        response_format: format || 'mp3',
        speed,
      });
    } else if (adapterType === 'fish-audio') {
      headers.Authorization = `Bearer ${apiKey}`;
      requestBodyStr = JSON.stringify({
        ...extraBody,
        text,
        reference_id: voice || preset.defaultVoice,
        format: format || 'mp3',
      });
    } else if (adapterType === 'elevenlabs') {
      headers['xi-api-key'] = apiKey;
      headers.Accept = 'audio/mpeg';
      requestBodyStr = JSON.stringify({
        ...extraBody,
        text,
        model_id: model || 'eleven_multilingual_v2',
      });
    } else {
      // custom-http
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      if (customHeaders) {
        for (const [k, v] of Object.entries(customHeaders)) {
          headers[k] = renderCustomTemplate(v, { text, voice, model, speed, apiKey }, false);
        }
      }
      requestBodyStr = renderCustomTemplate(
        customBodyTemplate || DEFAULT_CUSTOM_HTTP_BODY_TEMPLATE,
        { text, voice, model, speed, apiKey },
        true,
      );
    }

    const { signal, isTimedOut, cleanup } = combineSignals(TTS_REQUEST_TIMEOUT_MS, externalSignal);
    try {
      const upstreamRes = await fetch(resolvedUrl, {
        method: 'POST',
        headers,
        body: requestBodyStr,
        signal,
      });

      if (!upstreamRes.ok) {
        const errBody = await upstreamRes.text().catch(() => '');
        throw this.mapUpstreamError(upstreamRes.status, errBody, preset.label);
      }

      const rawCt = (upstreamRes.headers.get('content-type') || '').toLowerCase();
      let audioBuffer: Buffer;
      let contentType = rawCt.split(';')[0].trim() || (format === 'wav' ? 'audio/wav' : 'audio/mpeg');

      if (rawCt.includes('application/json')) {
        const json = (await upstreamRes.json().catch(() => null)) as unknown;
        if (!json) {
          throw new AppError(502, 'TTS_INVALID_JSON', `${preset.label} 返回了无法解析的 JSON 响应`);
        }
        const candidatePath = customResponsePath || 'data.audio';
        let extracted = extractByDotPath(json, candidatePath);
        if (extracted === undefined && !customResponsePath) {
          extracted = extractByDotPath(json, 'audio') ?? extractByDotPath(json, 'data.url') ?? extractByDotPath(json, 'url');
        }
        if (typeof extracted !== 'string' || !extracted.trim()) {
          throw new AppError(
            502,
            'TTS_JSON_NO_AUDIO',
            `${preset.label} 返回 JSON 但未在字段 "${candidatePath}" 中找到音频数据`,
          );
        }

        const val = extracted.trim();
        if (val.startsWith('http://') || val.startsWith('https://')) {
          const audioResp = await fetch(val, { signal });
          if (!audioResp.ok) {
            throw new AppError(502, 'TTS_AUDIO_URL_FAILED', `下载音频文件失败 (HTTP ${audioResp.status})`);
          }
          audioBuffer = Buffer.from(await audioResp.arrayBuffer());
          contentType = (audioResp.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim();
        } else {
          const match = /^data:([^;]+);base64,(.+)$/i.exec(val);
          if (match) {
            contentType = match[1];
            audioBuffer = Buffer.from(match[2], 'base64');
          } else {
            audioBuffer = Buffer.from(val, 'base64');
            contentType = format === 'wav' ? 'audio/wav' : 'audio/mpeg';
          }
        }
      } else {
        audioBuffer = Buffer.from(await upstreamRes.arrayBuffer());
      }

      if (!audioBuffer || audioBuffer.byteLength === 0) {
        throw new AppError(502, 'TTS_EMPTY_AUDIO', `${preset.label} 返回了空的音频流`);
      }

      this.setLru(cacheKey, { buffer: audioBuffer, contentType });
      return { buffer: audioBuffer, contentType, cacheHit: false };
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (externalSignal?.aborted && !isTimedOut()) {
        throw new AppError(499, 'TTS_ABORTED', '语音合成已取消');
      }
      if (isTimedOut() || (err instanceof Error && err.name === 'AbortError')) {
        throw new AppError(504, 'TTS_TIMEOUT', `${preset.label} 语音合成超时（25秒未响应），请检查网络或接口地址`);
      }
      const msg = err instanceof Error ? err.message : String(err);
      log.warn('TTS upstream request failed', { provider, resolvedUrl, error: msg });
      throw new AppError(502, 'TTS_NETWORK_ERROR', `无法连接到 ${preset.label} 接口：${msg}`);
    } finally {
      cleanup();
    }
  }
}
