import { api } from '../services/api';
import type { TtsProfileDraft } from '../types';
import type { TtsChunk } from './ttsTextChunker';

export type TtsEngineKind = 'web-speech' | 'external';
export type TtsPlayState = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

export interface TtsVoiceSelection {
  engine: TtsEngineKind;
  voiceId: string;
  provider?: string;
}

export interface TtsSynthesizeTransport {
  synthesize: (
    payload: { profileId?: string; draft?: Partial<TtsProfileDraft>; text: string; speed?: number },
    signal?: AbortSignal,
  ) => Promise<Blob>;
}

export interface AudioElementLike {
  src: string;
  playbackRate: number;
  paused: boolean;
  onended: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  play: () => Promise<void>;
  pause: () => void;
  removeAttribute: (name: string) => void;
  load: () => void;
}

export interface TtsControllerCallbacks {
  onStateChange?: (state: TtsPlayState, errorMessage?: string | null) => void;
  onChunkStart?: (chunk: TtsChunk, index: number) => void;
  onQueueComplete?: () => void;
}

export interface TtsControllerDeps {
  transport?: TtsSynthesizeTransport;
  createAudio?: () => AudioElementLike;
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
}

function defaultCreateAudio(): AudioElementLike {
  const el = new Audio();
  el.preload = 'auto';
  return el as unknown as AudioElementLike;
}

/**
 * 统一听书播放引擎：
 * - 统一管理播放队列（TtsChunk[]）与当前游标
 * - 外部 API 引擎：单一复用 Audio + 双缓冲预加载（仅预拉取下一句 i+1）+ 实时 playbackRate
 * - 系统引擎：Web Speech API 朗读与停顿恢复
 * - 严格 AbortController 中断与 Blob URL 回收，杜绝切段重影与内存泄漏
 */
export class TTSController {
  private readonly transport: TtsSynthesizeTransport;
  private readonly createAudioFn: () => AudioElementLike;
  private readonly createUrl: (blob: Blob) => string;
  private readonly revokeUrl: (url: string) => void;

  private callbacks: TtsControllerCallbacks;
  private audio: AudioElementLike | null = null;
  private activeObjectUrl: string | null = null;

  private queue: TtsChunk[] = [];
  private currentIndex = 0;
  private playGen = 0;
  private status: TtsPlayState = 'idle';
  private errorMessage: string | null = null;

  private engine: TtsEngineKind = 'web-speech';
  private voiceId = '';
  private configRevision = '';
  private webVoices: SpeechSynthesisVoice[] = [];
  private rate = 1.0;
  private pitch = 1.0;

  private activeFetchAc: AbortController | null = null;
  private prefetchAc: AbortController | null = null;
  private prefetchPromise: { index: number; promise: Promise<Blob> } | null = null;
  private prefetchedBlob: { index: number; blob: Blob } | null = null;
  private activeUtterance: SpeechSynthesisUtterance | null = null;

  constructor(callbacks: TtsControllerCallbacks = {}, deps: TtsControllerDeps = {}) {
    this.callbacks = callbacks;
    this.transport = deps.transport ?? { synthesize: api.synthesizeTtsAudio };
    this.createAudioFn = deps.createAudio ?? defaultCreateAudio;
    this.createUrl = deps.createObjectUrl ?? ((b) => URL.createObjectURL(b));
    this.revokeUrl = deps.revokeObjectUrl ?? ((u) => URL.revokeObjectURL(u));
  }

  setCallbacks(callbacks: TtsControllerCallbacks): void {
    this.callbacks = callbacks;
  }

  getState(): TtsPlayState {
    return this.status;
  }

  getErrorMessage(): string | null {
    return this.errorMessage;
  }

  getCurrentChunk(): TtsChunk | null {
    return this.queue[this.currentIndex] ?? null;
  }

  getCurrentIndex(): number {
    return this.currentIndex;
  }

  getQueue(): TtsChunk[] {
    return this.queue;
  }

  setWebVoices(voices: SpeechSynthesisVoice[]): void {
    this.webVoices = voices;
  }

  configure(opts: { engine: TtsEngineKind; voiceId: string; revision?: string; rate?: number; pitch?: number }): void {
    const rev = opts.revision ?? '';
    const engineChanged =
      this.engine !== opts.engine || this.voiceId !== opts.voiceId || (rev !== '' && this.configRevision !== rev);
    this.engine = opts.engine;
    this.voiceId = opts.voiceId;
    this.configRevision = rev;
    if (typeof opts.rate === 'number') this.setRate(opts.rate);
    if (typeof opts.pitch === 'number') this.setPitch(opts.pitch);

    if (engineChanged) {
      this.abortNetworkAndClearPrefetch();
      if (this.status === 'playing' || this.status === 'loading') {
        const idx = this.currentIndex;
        this.stopAudioPlayback();
        this.stopWebSpeech();
        if (this.queue.length > 0) {
          void this.playIndex(idx);
        } else {
          this.setState('idle', null);
        }
      } else if (this.status === 'paused') {
        // Clear old voice audio buffer so next Resume re-synthesizes with the updated voice
        this.stopAudioPlayback();
        this.stopWebSpeech();
      }
    }
  }

  setRate(rate: number): void {
    const clamped = Math.max(0.5, Math.min(2.0, Math.round(rate * 100) / 100));
    this.rate = clamped;
    if (this.audio) {
      this.audio.playbackRate = clamped;
    }
  }

  setPitch(pitch: number): void {
    this.pitch = Math.max(0.5, Math.min(1.6, Math.round(pitch * 100) / 100));
  }

  async playQueue(chunks: TtsChunk[], startIndex = 0): Promise<void> {
    this.stopInternal(false);
    this.queue = chunks;
    this.currentIndex = Math.max(0, Math.min(chunks.length - 1, startIndex));
    if (chunks.length === 0) {
      this.setState('idle', null);
      return;
    }
    await this.playIndex(this.currentIndex);
  }

  async jumpToIndex(index: number): Promise<void> {
    if (index < 0 || index >= this.queue.length) return;
    this.abortNetworkAndClearPrefetch();
    this.stopAudioPlayback();
    this.stopWebSpeech();
    await this.playIndex(index);
  }

  pause(): void {
    if (this.status !== 'playing' && this.status !== 'loading') return;
    this.playGen++;
    this.abortPrefetch();

    if (this.engine === 'external') {
      this.activeFetchAc?.abort();
      this.activeFetchAc = null;
      if (this.audio && !this.audio.paused) {
        this.audio.pause();
      }
      this.setState('paused', null);
      return;
    }

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.pause();
      } catch {
        window.speechSynthesis.cancel();
      }
    }
    this.setState('paused', null);
  }

  resume(): void {
    if (this.status !== 'paused') return;
    if (this.queue.length === 0) return;

    if (this.engine === 'external') {
      if (this.audio && this.audio.src && this.activeObjectUrl) {
        const myGen = ++this.playGen;
        this.audio.playbackRate = this.rate;
        this.setState('playing', null);
        this.audio.onended = () => {
          if (myGen !== this.playGen) return;
          void this.advanceAfterChunkEnd(myGen);
        };
        this.audio.onerror = () => {
          if (myGen !== this.playGen) return;
          this.setState('error', '音频播放失败');
        };
        void this.audio.play().catch((err) => {
          if (myGen !== this.playGen) return;
          this.setState('error', err instanceof Error ? err.message : '无法恢复播放');
        });
        this.prefetchNext(this.currentIndex + 1, myGen);
        return;
      }
      void this.playIndex(this.currentIndex);
      return;
    }

    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        if (window.speechSynthesis.paused) {
          window.speechSynthesis.resume();
          this.setState('playing', null);
          return;
        }
      } catch {
        /* fallback to re-speaking current chunk */
      }
    }
    void this.playIndex(this.currentIndex);
  }

  stop(): void {
    this.stopInternal(true);
  }

  destroy(): void {
    this.stopInternal(true);
    this.audio = null;
  }

  async previewDraft(
    payload: { profileId?: string; draft?: Partial<TtsProfileDraft>; text: string; speed?: number },
    signal?: AbortSignal,
  ): Promise<void> {
    this.pause();
    const blob = await this.transport.synthesize(payload, signal);
    if (signal?.aborted) return;

    const url = this.createUrl(blob);
    const el = this.ensureAudio();
    this.revokeActiveUrl();
    this.activeObjectUrl = url;
    el.src = url;
    el.playbackRate = payload.speed ?? 1.0;

    await new Promise<void>((resolve, reject) => {
      const cleanListeners = () => {
        el.onended = null;
        el.onerror = null;
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        cleanListeners();
        el.pause();
        this.revokeActiveUrl();
        resolve();
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });
      el.onended = () => {
        cleanListeners();
        this.revokeActiveUrl();
        resolve();
      };
      el.onerror = () => {
        cleanListeners();
        this.revokeActiveUrl();
        reject(new Error('试听音频解码失败，请检查接口返回的格式是否正确'));
      };
      void el.play().catch((err) => {
        cleanListeners();
        this.revokeActiveUrl();
        reject(err instanceof Error ? err : new Error('浏览器拒绝自动播放音频'));
      });
    });
  }

  private ensureAudio(): AudioElementLike {
    if (!this.audio) {
      this.audio = this.createAudioFn();
    }
    return this.audio;
  }

  private setState(next: TtsPlayState, errorMsg: string | null = null): void {
    this.status = next;
    this.errorMessage = errorMsg;
    this.callbacks.onStateChange?.(next, errorMsg);
  }

  private revokeActiveUrl(): void {
    if (this.activeObjectUrl) {
      try {
        this.revokeUrl(this.activeObjectUrl);
      } catch {
        /* ignore */
      }
      this.activeObjectUrl = null;
    }
  }

  private abortPrefetch(): void {
    if (this.prefetchAc) {
      this.prefetchAc.abort();
      this.prefetchAc = null;
    }
    this.prefetchPromise = null;
    this.prefetchedBlob = null;
  }

  private abortNetworkAndClearPrefetch(): void {
    if (this.activeFetchAc) {
      this.activeFetchAc.abort();
      this.activeFetchAc = null;
    }
    this.abortPrefetch();
  }

  private stopAudioPlayback(): void {
    if (this.audio) {
      this.audio.onended = null;
      this.audio.onerror = null;
      try {
        this.audio.pause();
        this.audio.removeAttribute('src');
        this.audio.load();
      } catch {
        /* ignore */
      }
    }
    this.revokeActiveUrl();
  }

  private stopWebSpeech(): void {
    this.activeUtterance = null;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        /* ignore */
      }
    }
  }

  private stopInternal(resetQueue: boolean): void {
    this.playGen++;
    this.abortNetworkAndClearPrefetch();
    this.stopAudioPlayback();
    this.stopWebSpeech();
    if (resetQueue) {
      this.queue = [];
      this.currentIndex = 0;
    }
    this.setState('idle', null);
  }

  private async playIndex(index: number): Promise<void> {
    if (index < 0 || index >= this.queue.length) {
      this.stopInternal(false);
      this.callbacks.onQueueComplete?.();
      return;
    }

    const myGen = ++this.playGen;
    this.currentIndex = index;
    const chunk = this.queue[index];
    this.callbacks.onChunkStart?.(chunk, index);

    if (this.engine === 'external') {
      await this.playExternalChunk(chunk, index, myGen);
      return;
    }
    this.playWebSpeechChunk(chunk, myGen);
  }

  private async advanceAfterChunkEnd(myGen: number): Promise<void> {
    if (myGen !== this.playGen) return;
    const nextIdx = this.currentIndex + 1;
    if (nextIdx >= this.queue.length) {
      this.revokeActiveUrl();
      this.setState('idle', null);
      this.callbacks.onQueueComplete?.();
      return;
    }
    await this.playIndex(nextIdx);
  }

  private playWebSpeechChunk(chunk: TtsChunk, myGen: number): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      this.setState('error', '当前浏览器不支持系统语音合成，请配置外部 TTS 引擎');
      return;
    }

    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(chunk.text);
    const chosen = this.webVoices.find((v) => v.name === this.voiceId);
    if (chosen) utter.voice = chosen;
    utter.rate = this.rate;
    utter.pitch = this.pitch;
    this.activeUtterance = utter;

    this.setState('playing', null);

    utter.onend = () => {
      if (myGen !== this.playGen || this.activeUtterance !== utter) return;
      void this.advanceAfterChunkEnd(myGen);
    };
    utter.onerror = (ev) => {
      if (myGen !== this.playGen || this.activeUtterance !== utter) return;
      const errType = (ev as SpeechSynthesisErrorEvent | undefined)?.error;
      if (errType === 'interrupted' || errType === 'canceled') return;
      this.setState('error', '系统语音朗读中断');
    };

    window.speechSynthesis.speak(utter);
  }

  private prefetchNext(nextIdx: number, myGen: number): void {
    if (myGen !== this.playGen) return;
    if (nextIdx >= this.queue.length) return;
    if (this.prefetchedBlob?.index === nextIdx) return;
    if (this.prefetchPromise?.index === nextIdx) return;

    this.abortPrefetch();
    const ac = new AbortController();
    this.prefetchAc = ac;
    const nextChunk = this.queue[nextIdx];

    const promise = this.transport
      .synthesize(
        {
          profileId: this.voiceId,
          text: nextChunk.text,
          speed: this.rate,
        },
        ac.signal,
      )
      .then((blob) => {
        if (!ac.signal.aborted && myGen === this.playGen) {
          this.prefetchedBlob = { index: nextIdx, blob };
        }
        return blob;
      })
      .finally(() => {
        if (this.prefetchPromise?.promise === promise) {
          this.prefetchPromise = null;
        }
      });

    this.prefetchPromise = { index: nextIdx, promise };
    void promise.catch(() => undefined);
  }

  private async resolveExternalBlob(chunk: TtsChunk, index: number, myGen: number): Promise<Blob> {
    if (this.prefetchedBlob?.index === index) {
      const hit = this.prefetchedBlob.blob;
      this.prefetchedBlob = null;
      return hit;
    }

    if (this.prefetchPromise?.index === index) {
      const pending = this.prefetchPromise.promise;
      return await pending;
    }

    this.abortPrefetch();
    const ac = new AbortController();
    this.activeFetchAc = ac;
    try {
      const blob = await this.transport.synthesize(
        {
          profileId: this.voiceId,
          text: chunk.text,
          speed: this.rate,
        },
        ac.signal,
      );
      if (myGen !== this.playGen) {
        throw new DOMException('Aborted', 'AbortError');
      }
      return blob;
    } finally {
      if (this.activeFetchAc === ac) {
        this.activeFetchAc = null;
      }
    }
  }

  private async playExternalChunk(chunk: TtsChunk, index: number, myGen: number): Promise<void> {
    if (!this.voiceId) {
      this.setState('error', '请先选择或配置一个外部语音音色');
      return;
    }

    this.setState('loading', null);
    let blob: Blob;
    try {
      blob = await this.resolveExternalBlob(chunk, index, myGen);
    } catch (err) {
      if (myGen !== this.playGen) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (err instanceof Error && err.name === 'AbortError') return;
      const msg = err instanceof Error ? err.message : '外部 TTS 合成失败';
      this.setState('error', msg);
      return;
    }

    if (myGen !== this.playGen) return;

    const audio = this.ensureAudio();
    this.revokeActiveUrl();
    const objectUrl = this.createUrl(blob);
    this.activeObjectUrl = objectUrl;

    audio.src = objectUrl;
    audio.playbackRate = this.rate;
    audio.onended = () => {
      if (myGen !== this.playGen) return;
      this.revokeActiveUrl();
      void this.advanceAfterChunkEnd(myGen);
    };
    audio.onerror = () => {
      if (myGen !== this.playGen) return;
      this.revokeActiveUrl();
      this.setState('error', '外部 TTS 音频解码播放失败');
    };

    try {
      await audio.play();
    } catch (err) {
      if (myGen !== this.playGen) return;
      this.revokeActiveUrl();
      this.setState('error', err instanceof Error ? err.message : '浏览器阻止了音频播放');
      return;
    }

    if (myGen !== this.playGen) return;
    this.setState('playing', null);
    this.prefetchNext(index + 1, myGen);
  }
}
