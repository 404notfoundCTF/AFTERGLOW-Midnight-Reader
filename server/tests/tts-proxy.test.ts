import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, type RuntimeConfig } from '../src/config/index.js';
import { createAppContext } from '../src/app.js';
import { setLogSilent } from '../src/utils/logger.js';

setLogSilent(true);

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn().catch(() => undefined);
  }
});

interface RecordedUpstreamCall {
  url: string;
  method: string;
  headers: http.IncomingHttpHeaders;
  bodyText: string;
  bodyJson: Record<string, unknown> | null;
}

async function startMockTtsUpstream() {
  const calls: RecordedUpstreamCall[] = [];
  let nextStatus = 200;
  let responseMode: 'binary-wav' | 'binary-mp3' | 'json-base64' = 'binary-mp3';

  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8');
      let bodyJson: Record<string, unknown> | null = null;
      try {
        bodyJson = JSON.parse(bodyText) as Record<string, unknown>;
      } catch {
        bodyJson = null;
      }
      calls.push({
        url: req.url || '/',
        method: req.method || 'POST',
        headers: req.headers,
        bodyText,
        bodyJson,
      });

      if (nextStatus !== 200) {
        res.statusCode = nextStatus;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: { message: `Mock error ${nextStatus}` } }));
        nextStatus = 200;
        return;
      }

      if (responseMode === 'json-base64') {
        const fakeMp3 = Buffer.from('FAKE_MP3_FROM_JSON_BASE64', 'utf8').toString('base64');
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ ok: true, data: { audio: fakeMp3 } }));
        return;
      }

      if (responseMode === 'binary-wav') {
        res.statusCode = 200;
        res.setHeader('Content-Type', 'audio/wav');
        res.end(Buffer.from('RIFF_FAKE_WAV_AUDIO', 'utf8'));
        return;
      }

      res.statusCode = 200;
      res.setHeader('Content-Type', 'audio/mpeg');
      res.end(Buffer.from('ID3_FAKE_MP3_AUDIO', 'utf8'));
    });
  });

  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const port = (srv.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  cleanups.push(async () => {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  });

  return {
    origin,
    calls,
    setNextStatus: (status: number) => {
      nextStatus = status;
    },
    setResponseMode: (mode: 'binary-wav' | 'binary-mp3' | 'json-base64') => {
      responseMode = mode;
    },
  };
}

async function startTestApp() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ma-tts-'));
  const storageRoot = path.join(root, 'library_data');
  const configPath = path.join(root, 'config.json');
  const cfg: RuntimeConfig = {
    ...DEFAULT_CONFIG,
    storagePath: storageRoot,
    storageRoot,
    configPath,
    storageLockedByEnv: false,
    nodeEnv: 'test',
    seedDemoBooks: false,
  };
  await fsp.writeFile(configPath, JSON.stringify(DEFAULT_CONFIG, null, 2));
  const ctx = await createAppContext(cfg, { skipWatcher: true, skipSeed: true });
  const server = await new Promise<http.Server>((resolve) => {
    const s = ctx.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  cleanups.push(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await ctx.close();
    await fsp.rm(root, { recursive: true, force: true });
  });
  return { baseUrl, ctx };
}

describe('Multi-Provider TTS proxy & encrypted profile persistence', () => {
  it('encrypts saved profile API keys, supports DeepSeek AI key reuse without speed field, and maps editable endpoints', async () => {
    const upstream = await startMockTtsUpstream();
    const { baseUrl, ctx } = await startTestApp();

    // Save a DeepSeek AI config so TTS can reuse its encrypted key server-side
    ctx.aiService.createConfig({
      name: 'DeepSeek Reading',
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat',
      apiKey: 'test-api-key-ds-123456',
      isDefault: true,
    });

    // 1. Check initial state detects reusable DeepSeek AI key
    const initialRes = await fetch(`${baseUrl}/api/tts/profiles`);
    const initialJson = (await initialRes.json()) as {
      data: { hasDeepSeekAiKey: boolean; profiles: unknown[] };
    };
    expect(initialRes.status).toBe(200);
    expect(initialJson.data.hasDeepSeekAiKey).toBe(true);
    expect(initialJson.data.profiles).toHaveLength(0);

    // 2. Create DeepSeek TTS profile reusing saved AI key + custom proxy endpoint
    const createRes = await fetch(`${baseUrl}/api/tts/profiles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'DeepSeek 官方测试',
        provider: 'deepseek',
        adapterType: 'deepseek',
        endpointUrl: `${upstream.origin}/v2/custom-ds-tts`,
        voice: 'stella',
        format: 'wav',
        reuseDeepSeekAiKey: true,
      }),
    });
    const created = (await createRes.json()) as {
      data: { id: string; apiKey?: string; api_key_enc?: string; endpointUrl: string };
    };
    expect(createRes.status).toBe(201);
    expect(created.data.apiKey).toBeUndefined();
    expect(created.data.api_key_enc).toBeUndefined();
    expect(created.data.endpointUrl).toBe(`${upstream.origin}/v2/custom-ds-tts`);

    // 3. Synthesize with speed override -> DeepSeek adapter must omit speed in upstream JSON body & hit LRU cache on 2nd call
    upstream.setResponseMode('binary-wav');
    const syn1 = await fetch(`${baseUrl}/api/tts/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profileId: created.data.id,
        text: '你好，午夜书屋。',
        speed: 1.4,
      }),
    });
    expect(syn1.status).toBe(200);
    expect(syn1.headers.get('x-tts-cache')).toBe('MISS');
    expect(syn1.headers.get('content-type')).toContain('audio/wav');
    expect(upstream.calls).toHaveLength(1);
    expect(upstream.calls[0].url).toBe('/v2/custom-ds-tts');
    expect(upstream.calls[0].headers.authorization).toBe('Bearer test-api-key-ds-123456');
    expect(upstream.calls[0].bodyJson).toEqual({
      text: '你好，午夜书屋。',
      voice_id: 'stella',
      format: 'wav',
      filter_markdown: true,
    });
    expect(upstream.calls[0].bodyJson).not.toHaveProperty('speed');

    // Second identical request should hit LRU cache (upstream call count stays 1)
    const syn2 = await fetch(`${baseUrl}/api/tts/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profileId: created.data.id,
        text: '你好，午夜书屋。',
        speed: 1.7,
      }),
    });
    expect(syn2.status).toBe(200);
    expect(syn2.headers.get('x-tts-cache')).toBe('HIT');
    expect(upstream.calls).toHaveLength(1);

    // 4. Switch voice from stella -> tide and update endpoint URL; must send voice_id: 'tide' and bypass old voice cache
    const patchRes = await fetch(`${baseUrl}/api/tts/profiles/${created.data.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        voice: 'tide',
        endpointUrl: `${upstream.origin}/v3/new-ds-path`,
      }),
    });
    expect(patchRes.status).toBe(200);

    const syn3 = await fetch(`${baseUrl}/api/tts/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profileId: created.data.id,
        text: '你好，午夜书屋。',
      }),
    });
    expect(syn3.status).toBe(200);
    expect(syn3.headers.get('x-tts-cache')).toBe('MISS');
    expect(upstream.calls).toHaveLength(2);
    expect(upstream.calls[1].url).toBe('/v3/new-ds-path');
    expect(upstream.calls[1].bodyJson).toEqual({
      text: '你好，午夜书屋。',
      voice_id: 'tide',
      format: 'wav',
      filter_markdown: true,
    });
  });

  it('supports SiliconFlow/OpenAI, Local TTS (optional empty key), Fish Audio, ElevenLabs, Custom HTTP JSON, and error mapping', async () => {
    const upstream = await startMockTtsUpstream();
    const { baseUrl } = await startTestApp();

    // A. OpenAI / SiliconFlow compatible
    const sfRes = await fetch(`${baseUrl}/api/tts/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '硅基流动测试。',
        speed: 1.2,
        draft: {
          provider: 'siliconflow',
          adapterType: 'openai-compatible',
          endpointUrl: `${upstream.origin}/v1/audio/speech`,
          model: 'FunAudioLLM/CosyVoice2-0.5B',
          voice: 'FunAudioLLM/CosyVoice2-0.5B:alex',
          format: 'mp3',
          apiKey: 'sf-key-999',
        },
      }),
    });
    expect(sfRes.status).toBe(200);
    expect(upstream.calls.at(-1)?.headers.authorization).toBe('Bearer sf-key-999');
    expect(upstream.calls.at(-1)?.bodyJson).toMatchObject({
      model: 'FunAudioLLM/CosyVoice2-0.5B',
      input: '硅基流动测试。',
      voice: 'FunAudioLLM/CosyVoice2-0.5B:alex',
      response_format: 'mp3',
      speed: 1.2,
    });

    // B. Local TTS without API key must NOT send empty Authorization header
    const localRes = await fetch(`${baseUrl}/api/tts/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '本地 Kokoro 朗读。',
        draft: {
          provider: 'local-tts',
          adapterType: 'openai-compatible',
          endpointUrl: `${upstream.origin}/local/speech`,
          model: 'kokoro',
          voice: 'zf_xiaobei',
          format: 'mp3',
          apiKey: '',
        },
      }),
    });
    expect(localRes.status).toBe(200);
    expect(upstream.calls.at(-1)?.headers.authorization).toBeUndefined();

    // C. Fish Audio
    const fishRes = await fetch(`${baseUrl}/api/tts/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'Fish 测试。',
        draft: {
          provider: 'fish-audio',
          adapterType: 'fish-audio',
          endpointUrl: `${upstream.origin}/v1/tts`,
          voice: 'ref-voice-123',
          format: 'mp3',
          apiKey: 'fish-key-123',
        },
      }),
    });
    expect(fishRes.status).toBe(200);
    expect(upstream.calls.at(-1)?.bodyJson).toMatchObject({
      text: 'Fish 测试。',
      reference_id: 'ref-voice-123',
      format: 'mp3',
    });

    // D. ElevenLabs substitutes {voice} & uses xi-api-key header
    const elRes = await fetch(`${baseUrl}/api/tts/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: 'ElevenLabs test.',
        draft: {
          provider: 'elevenlabs',
          adapterType: 'elevenlabs',
          endpointUrl: `${upstream.origin}/v1/text-to-speech/{voice}`,
          model: 'eleven_multilingual_v2',
          voice: 'RachelID',
          apiKey: 'el-secret-key',
        },
      }),
    });
    expect(elRes.status).toBe(200);
    expect(upstream.calls.at(-1)?.url).toBe('/v1/text-to-speech/RachelID');
    expect(upstream.calls.at(-1)?.headers['xi-api-key']).toBe('el-secret-key');

    // E. Custom HTTP template substitution + JSON base64 extraction
    upstream.setResponseMode('json-base64');
    const customRes = await fetch(`${baseUrl}/api/tts/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '自定义 "引号"\n换行文本',
        speed: 1.25,
        draft: {
          provider: 'custom-http',
          adapterType: 'custom-http',
          endpointUrl: `${upstream.origin}/custom-api`,
          model: 'custom-v1',
          voice: 'alice',
          customHeaders: { 'X-Custom-Token': '{{apiKey}}' },
          customBodyTemplate: '{"msg":"{{text}}","spk":"{{voice}}","rate":{{speed}}}',
          customResponsePath: 'data.audio',
          apiKey: 'custom-secret',
        },
      }),
    });
    expect(customRes.status).toBe(200);
    const decoded = await customRes.text();
    expect(decoded).toBe('FAKE_MP3_FROM_JSON_BASE64');
    expect(upstream.calls.at(-1)?.headers['x-custom-token']).toBe('custom-secret');
    expect(upstream.calls.at(-1)?.bodyJson).toEqual({
      msg: '自定义 "引号"\n换行文本',
      spk: 'alice',
      rate: 1.25,
    });

    // F. Clear Chinese error mapping for 401 / 402 / 429 / 404
    upstream.setResponseMode('binary-mp3');
    for (const [status, snippet] of [
      [401, 'API Key 无效'],
      [402, '额度不足'],
      [429, '速率限制'],
      [404, '404'],
    ] as const) {
      upstream.setNextStatus(status);
      const errRes = await fetch(`${baseUrl}/api/tts/synthesize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: `err-${status}`,
          draft: {
            provider: 'openai',
            adapterType: 'openai-compatible',
            endpointUrl: `${upstream.origin}/v1/audio/speech`,
            apiKey: 'bad-key',
          },
        }),
      });
      expect(errRes.status).toBe(status);
      const errJson = (await errRes.json()) as { error: { message: string } };
      expect(errJson.error.message).toContain(snippet);
    }
  });
});
