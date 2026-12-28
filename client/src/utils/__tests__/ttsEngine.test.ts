import { describe, expect, it, vi } from 'vitest';
import { buildChunksFromBlocks, splitParagraphToChunks } from '../ttsTextChunker';
import { CLIENT_TTS_PROVIDER_PRESETS, createDraftFromPreset } from '../ttsPresets';
import { TTSController, type AudioElementLike } from '../ttsController';

describe('ttsTextChunker smart sentence segmentation', () => {
  it('merges short adjacent sentences into ~60-140 char chunks while preserving paragraph offsets', () => {
    const para =
      '夜幕低垂。街灯一盏盏亮起。远处的钟楼敲响了十一下。克莱恩站在窗前，注视着雾气弥漫的街道，思绪在各种线索之间快速穿梭，试图理清今晚发生的一切异常事件。';
    const chunks = splitParagraphToChunks(para, 3, 7);
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    expect(chunks[0].sectionIndex).toBe(3);
    expect(chunks[0].paraIndex).toBe(7);
    expect(chunks[0].startInPara).toBe(0);
    expect(chunks[0].text.length).toBeLessThanOrEqual(140);
    expect(chunks.map((c) => c.text).join('')).toContain('克莱恩站在窗前');
  });

  it('splits overly long punctuation-free spans cleanly under maxLen', () => {
    const longPara = `${'这是一段很长很长但是没有句号只有逗号的叙事描写，'.repeat(10)}`;
    const chunks = splitParagraphToChunks(longPara, 0, 0, { minLen: 60, maxLen: 120 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.text.length).toBeLessThanOrEqual(120);
    }
  });

  it('computes correct startChunkIndex from startBlockIndex across paragraph blocks', () => {
    const blocks = [
      { sectionIndex: 2, blockIndex: 0, text: '第一段导语内容。' },
      { sectionIndex: 2, blockIndex: 1, text: '第二段主角出场，走在午夜街道上。' },
      { sectionIndex: 2, blockIndex: 2, text: '第三段故事正式展开。' },
    ];
    const { chunks, startChunkIndex } = buildChunksFromBlocks(blocks, 1);
    expect(chunks).toHaveLength(3);
    expect(startChunkIndex).toBe(1);
    expect(chunks[startChunkIndex].paraIndex).toBe(1);
    expect(chunks[startChunkIndex].text).toContain('第二段主角出场');
  });
});

describe('ttsPresets defaults & restore behavior', () => {
  it('pre-fills DeepSeek, SiliconFlow, OpenAI, Fish Audio, ElevenLabs, Local TTS, and Custom HTTP', () => {
    expect(CLIENT_TTS_PROVIDER_PRESETS.deepseek.defaultEndpointUrl).toBe('https://api.deepseek.com/v1/tools/tts');
    expect(CLIENT_TTS_PROVIDER_PRESETS.siliconflow.defaultEndpointUrl).toBe('https://api.siliconflow.cn/v1/audio/speech');
    expect(CLIENT_TTS_PROVIDER_PRESETS.openai.defaultEndpointUrl).toBe('https://api.openai.com/v1/audio/speech');
    expect(CLIENT_TTS_PROVIDER_PRESETS['fish-audio'].defaultEndpointUrl).toBe('https://api.fish.audio/v1/tts');
    expect(CLIENT_TTS_PROVIDER_PRESETS.elevenlabs.defaultEndpointUrl).toContain('{voice}');
    expect(CLIENT_TTS_PROVIDER_PRESETS['local-tts'].allowEmptyKey).toBe(true);

    const dsDraft = createDraftFromPreset('deepseek', true);
    expect(dsDraft.reuseDeepSeekAiKey).toBe(true);
    expect(dsDraft.voice).toBe('stella');
  });
});

describe('TTSController external playback, prefetch, abort, and playbackRate', () => {
  function createMockAudio(): AudioElementLike & { triggerEnded: () => void } {
    const audio: AudioElementLike & { triggerEnded: () => void } = {
      src: '',
      playbackRate: 1,
      paused: true,
      onended: null,
      onerror: null,
      play: vi.fn(async () => {
        audio.paused = false;
      }),
      pause: vi.fn(() => {
        audio.paused = true;
      }),
      removeAttribute: vi.fn((attr: string) => {
        if (attr === 'src') audio.src = '';
      }),
      load: vi.fn(),
      triggerEnded: () => {
        audio.paused = true;
        audio.onended?.();
      },
    };
    return audio;
  }

  it('prefetches chunk i+1 during playback, updates playbackRate live, and aborts + revokes URLs cleanly on stop', async () => {
    const mockAudio = createMockAudio();
    const abortedSignals: boolean[] = [];
    const revokedUrls: string[] = [];
    let urlCounter = 0;

    const synthesize = vi.fn(async (payload: { text: string }, signal?: AbortSignal) => {
      signal?.addEventListener('abort', () => {
        abortedSignals.push(true);
      });
      return new Blob([payload.text], { type: 'audio/mpeg' });
    });

    const states: string[] = [];
    const startedChunks: string[] = [];
    let queueCompleted = false;

    const ctrl = new TTSController(
      {
        onStateChange: (s) => states.push(s),
        onChunkStart: (chunk) => startedChunks.push(chunk.id),
        onQueueComplete: () => {
          queueCompleted = true;
        },
      },
      {
        transport: { synthesize },
        createAudio: () => mockAudio,
        createObjectUrl: () => `blob:mock-${++urlCounter}`,
        revokeObjectUrl: (u) => revokedUrls.push(u),
      },
    );

    ctrl.configure({ engine: 'external', voiceId: 'prof-1', revision: 'rev-1', rate: 1.25 });

    const { chunks } = buildChunksFromBlocks(
      [
        { sectionIndex: 0, blockIndex: 0, text: '第一句测试朗读。' },
        { sectionIndex: 0, blockIndex: 1, text: '第二句提前预加载。' },
      ],
      0,
    );

    await ctrl.playQueue(chunks, 0);

    // Wait microtask tick so prefetch(1) fires
    await Promise.resolve();
    expect(startedChunks).toEqual(['s0-p0-c0']);
    expect(synthesize).toHaveBeenCalledTimes(2); // chunk 0 + prefetched chunk 1!
    expect(mockAudio.playbackRate).toBe(1.25);

    // Editing the currently active profile (updated revision) immediately invalidates prefetch & re-synthesizes
    ctrl.configure({ engine: 'external', voiceId: 'prof-1', revision: 'rev-2', rate: 1.25 });
    await vi.waitFor(() => {
      expect(synthesize).toHaveBeenCalledTimes(4); // re-fetched chunk 0 + re-prefetched chunk 1
    });

    // Real-time rate adjustment applies immediately to active audio element
    ctrl.setRate(1.6);
    expect(mockAudio.playbackRate).toBe(1.6);

    // Advance to chunk 1 should reuse newly prefetched blob without calling synthesize again
    mockAudio.triggerEnded();
    await vi.waitFor(() => {
      expect(startedChunks).toEqual(['s0-p0-c0', 's0-p0-c0', 's0-p1-c0']);
    });
    expect(synthesize).toHaveBeenCalledTimes(4);
    expect(revokedUrls).toContain('blob:mock-2');

    // Finish queue -> invokes onQueueComplete
    mockAudio.triggerEnded();
    await vi.waitFor(() => {
      expect(queueCompleted).toBe(true);
    });
    expect(revokedUrls).toContain('blob:mock-3');

    // Verify abort controller fires on stop during pending request
    let resolveSlow!: (b: Blob) => void;
    synthesize.mockImplementationOnce(
      (_p, sig) =>
        new Promise<Blob>((resolve, reject) => {
          sig?.addEventListener('abort', () => {
            abortedSignals.push(true);
            reject(new DOMException('Aborted', 'AbortError'));
          });
          resolveSlow = resolve;
        }),
    );

    const playPromise = ctrl.playQueue(chunks, 0);
    await Promise.resolve();
    ctrl.stop();
    await playPromise;
    expect(abortedSignals.length).toBeGreaterThanOrEqual(1);
    expect(ctrl.getState()).toBe('idle');
    void resolveSlow;
  });
});
