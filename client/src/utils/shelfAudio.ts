/**
 * 午夜书屋 · 3D 书架横向滑动拟真音效引擎（Web Audio API 单例）
 *
 * 设计目标：
 *  - 低调、温和、带有纸张 / 精装书脊摩擦与木质书架微触感的高级图书馆听觉反馈；
 *  - 纯本地程序化合成，无第三方音效库、无外网请求；
 *  - 单例 AudioContext，在首次真实用户交互时激活/恢复，绝不进入动画每帧循环，
 *    内置 90ms 触发节流与同时发声数限制，确保 3D 书架 60fps 流畅运行零卡顿。
 */

export interface ShelfAudioSettings {
  enabled: boolean;
  /** 音量百分比：0..100（默认 28%，克制温和） */
  volume: number;
}

export const SHELF_AUDIO_STORAGE_KEY = 'ma_shelf_audio_v1';

export const DEFAULT_SHELF_AUDIO_SETTINGS: ShelfAudioSettings = {
  enabled: true,
  volume: 28,
};

function clampVolume(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return DEFAULT_SHELF_AUDIO_SETTINGS.volume;
  return Math.min(100, Math.max(0, Math.round(n)));
}

export function sanitizeShelfAudioSettings(raw?: Partial<ShelfAudioSettings> | null): ShelfAudioSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SHELF_AUDIO_SETTINGS };
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_SHELF_AUDIO_SETTINGS.enabled,
    volume: clampVolume(raw.volume),
  };
}

export function loadShelfAudioSettings(): ShelfAudioSettings {
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_SHELF_AUDIO_SETTINGS };
    const stored = localStorage.getItem(SHELF_AUDIO_STORAGE_KEY);
    if (!stored) return { ...DEFAULT_SHELF_AUDIO_SETTINGS };
    return sanitizeShelfAudioSettings(JSON.parse(stored) as Partial<ShelfAudioSettings>);
  } catch {
    return { ...DEFAULT_SHELF_AUDIO_SETTINGS };
  }
}

export function saveShelfAudioSettings(settings: ShelfAudioSettings): ShelfAudioSettings {
  const clean = sanitizeShelfAudioSettings(settings);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SHELF_AUDIO_STORAGE_KEY, JSON.stringify(clean));
    }
  } catch {
    /* ignore quota / SSR errors */
  }
  return clean;
}

export class ShelfAudioEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private settings: ShelfAudioSettings;
  private lastPlayAt = Number.NEGATIVE_INFINITY;
  private activeVoices = 0;
  private readonly minIntervalMs = 90;
  private readonly maxVoices = 3;

  constructor(initial?: ShelfAudioSettings) {
    this.settings = initial ? sanitizeShelfAudioSettings(initial) : loadShelfAudioSettings();
  }

  getSettings(): ShelfAudioSettings {
    return { ...this.settings };
  }

  updateSettings(next: ShelfAudioSettings): ShelfAudioSettings {
    this.settings = saveShelfAudioSettings(next);
    return this.getSettings();
  }

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;

    try {
      if (!this.ctx) {
        this.ctx = new AudioCtx();
      }
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => undefined);
      }
      return this.ctx;
    } catch {
      return null;
    }
  }

  private ensureNoiseBuffer(ctx: AudioContext): AudioBuffer | null {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    try {
      const durationSec = 0.16;
      const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      // 柔和的粉噪 / 褐噪混合波形：避免白噪刺耳高频，更接近纸页/布面精装摩擦
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.95 * b2 + white * 0.048;
        data[i] = Math.max(-0.9, Math.min(0.9, (b0 + b1 + b2 + white * 0.06) * 1.4));
      }
      this.noiseBuffer = buffer;
      return buffer;
    } catch {
      return null;
    }
  }

  /**
   * 播放一次轻柔的书册滑动摩擦 + 微弱木架接触共鸣声（自带频率节流与静音判定）。
   * @param speedFactor 横向滚动速度系数 (0.7..1.4)
   */
  playBookSlide(speedFactor = 1, now = typeof performance !== 'undefined' ? performance.now() : Date.now()): boolean {
    if (!this.settings.enabled || this.settings.volume <= 0) return false;
    if (now - this.lastPlayAt < this.minIntervalMs) return false;
    if (this.activeVoices >= this.maxVoices) return false;

    const ctx = this.ensureContext();
    if (!ctx || ctx.state !== 'running') {
      // 首次用户手势时 resume 尚未完成，记录节流时间戳并不抛任何错
      if (ctx && ctx.state === 'suspended') {
        void ctx.resume().catch(() => undefined);
      }
      return false;
    }

    const buffer = this.ensureNoiseBuffer(ctx);
    if (!buffer) return false;

    this.lastPlayAt = now;
    this.activeVoices += 1;

    try {
      const t0 = ctx.currentTime;
      const clampedSpeed = Math.min(1.4, Math.max(0.7, speedFactor));
      // 对数缩放音量，保持最高输出仍然温和不刺耳
      const masterGainLevel = Math.pow(this.settings.volume / 100, 1.55) * 0.28;
      // 每次触发附加轻微随机微差，避免连续翻书机械重复
      const jitter = 0.9 + Math.random() * 0.2;

      const voiceOut = ctx.createGain();
      voiceOut.gain.setValueAtTime(masterGainLevel * jitter, t0);
      voiceOut.connect(ctx.destination);

      // ── 声部 A：纸张 / 书脊布面柔和摩擦声 ──
      const frictionDur = (0.068 + Math.random() * 0.026) / Math.sqrt(clampedSpeed);
      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = buffer;
      noiseSrc.playbackRate.setValueAtTime(0.88 + Math.random() * 0.24, t0);

      const bandpass = ctx.createBiquadFilter();
      bandpass.type = 'bandpass';
      bandpass.frequency.setValueAtTime((580 + Math.random() * 210) * Math.sqrt(clampedSpeed), t0);
      bandpass.Q.setValueAtTime(1.15, t0);

      const hiCut = ctx.createBiquadFilter();
      hiCut.type = 'lowpass';
      hiCut.frequency.setValueAtTime(1850, t0);

      const frictionGain = ctx.createGain();
      frictionGain.gain.setValueAtTime(0.0001, t0);
      frictionGain.gain.exponentialRampToValueAtTime(0.72, t0 + 0.014);
      frictionGain.gain.exponentialRampToValueAtTime(0.0001, t0 + frictionDur);

      noiseSrc.connect(bandpass);
      bandpass.connect(hiCut);
      hiCut.connect(frictionGain);
      frictionGain.connect(voiceOut);

      noiseSrc.start(t0);
      noiseSrc.stop(t0 + frictionDur + 0.015);

      // ── 声部 B：极轻柔的木质书架微触共鸣（非电子哔声，非硬撞击） ──
      const woodDur = 0.038;
      const woodOsc = ctx.createOscillator();
      woodOsc.type = 'triangle';
      const basePitch = 162 + Math.random() * 34;
      woodOsc.frequency.setValueAtTime(basePitch * 1.12, t0);
      woodOsc.frequency.exponentialRampToValueAtTime(basePitch * 0.78, t0 + woodDur);

      const woodFilter = ctx.createBiquadFilter();
      woodFilter.type = 'lowpass';
      woodFilter.frequency.setValueAtTime(340, t0);

      const woodGain = ctx.createGain();
      woodGain.gain.setValueAtTime(0.0001, t0);
      woodGain.gain.linearRampToValueAtTime(0.24, t0 + 0.004);
      woodGain.gain.exponentialRampToValueAtTime(0.0001, t0 + woodDur);

      woodOsc.connect(woodFilter);
      woodFilter.connect(woodGain);
      woodGain.connect(voiceOut);

      woodOsc.start(t0);
      woodOsc.stop(t0 + woodDur + 0.01);

      let released = false;
      const releaseVoice = () => {
        if (released) return;
        released = true;
        this.activeVoices = Math.max(0, this.activeVoices - 1);
        try {
          noiseSrc.disconnect();
          bandpass.disconnect();
          hiCut.disconnect();
          frictionGain.disconnect();
          woodOsc.disconnect();
          woodFilter.disconnect();
          woodGain.disconnect();
          voiceOut.disconnect();
        } catch {
          /* ignore */
        }
      };

      noiseSrc.onended = releaseVoice;
      window.setTimeout(releaseVoice, Math.ceil((frictionDur + 0.05) * 1000));
      return true;
    } catch {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      return false;
    }
  }

  /** 仅用于测试和诊断 */
  canPlayNow(now: number): boolean {
    return this.settings.enabled && this.settings.volume > 0 && now - this.lastPlayAt >= this.minIntervalMs;
  }

  dispose(): void {
    try {
      if (this.ctx && this.ctx.state !== 'closed') {
        void this.ctx.close().catch(() => undefined);
      }
    } catch {
      /* ignore */
    }
    this.ctx = null;
    this.noiseBuffer = null;
    this.activeVoices = 0;
  }
}

let singletonEngine: ShelfAudioEngine | null = null;

export function getShelfAudioEngine(): ShelfAudioEngine {
  if (!singletonEngine) {
    singletonEngine = new ShelfAudioEngine();
  }
  return singletonEngine;
}
