import React, { useMemo } from 'react';
import {
  Crosshair,
  Loader2,
  Pause,
  Play,
  Settings2,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import type { TtsProfileItem } from '../../types';
import type { TtsEngineKind, TtsPlayState } from '../../utils/ttsController';
import { getProviderPreset } from '../../utils/ttsPresets';

interface TtsFloatingBarProps {
  open: boolean;
  engine: TtsEngineKind;
  voiceId: string;
  profiles: TtsProfileItem[];
  webVoices: SpeechSynthesisVoice[];
  rate: number;
  pitch: number;
  autoFollow: boolean;
  playState: TtsPlayState;
  errorMessage: string | null;
  showLocateButton: boolean;
  onSelectVoice: (engine: TtsEngineKind, voiceId: string) => void;
  onRateChange: (rate: number) => void;
  onPitchChange: (pitch: number) => void;
  onToggleAutoFollow: () => void;
  onPlayOrResume: () => void;
  onPause: () => void;
  onStop: () => void;
  onLocateReading: () => void;
  onOpenConfig: () => void;
  onClose: () => void;
}

export const TtsFloatingBar: React.FC<TtsFloatingBarProps> = ({
  open,
  engine,
  voiceId,
  profiles,
  webVoices,
  rate,
  pitch,
  autoFollow,
  playState,
  errorMessage,
  showLocateButton,
  onSelectVoice,
  onRateChange,
  onPitchChange,
  onToggleAutoFollow,
  onPlayOrResume,
  onPause,
  onStop,
  onLocateReading,
  onOpenConfig,
  onClose,
}) => {
  const selectValue = useMemo(() => {
    if (engine === 'external' && voiceId && profiles.some((p) => p.id === voiceId)) {
      return `ext:${voiceId}`;
    }
    return `web:${voiceId}`;
  }, [engine, profiles, voiceId]);

  const activeProfile = useMemo(
    () => (engine === 'external' ? profiles.find((p) => p.id === voiceId) ?? null : null),
    [engine, profiles, voiceId],
  );

  const engineBadge = useMemo(() => {
    if (activeProfile) {
      return `${getProviderPreset(activeProfile.provider).shortLabel} · 外部拟真`;
    }
    return 'Web Speech · 系统引擎';
  }, [activeProfile]);

  if (!open) return null;

  const isExternal = engine === 'external';
  const hasAnyVoice = profiles.length > 0 || webVoices.length > 0;

  return (
    <div
      data-testid="tts-floating-bar"
      className="fixed bottom-14 left-1/2 -translate-x-1/2 z-40 w-[94%] max-w-2xl bg-[#141314]/95 backdrop-blur-md border border-[var(--gold-primary)]/45 px-3.5 py-2.5 shadow-2xl"
    >
      {/* Header strip */}
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-2 min-w-0">
          <Volume2 className="w-3.5 h-3.5 text-[var(--gold-primary)] shrink-0" />
          <span className="text-[11px] font-medium text-[var(--gold-highlight)] truncate">
            智能听书 · {engineBadge}
          </span>
          <span className="hidden sm:inline text-[10px] text-[var(--text-secondary)]/80">
            · 点击正文段落即可从该处起读
          </span>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {showLocateButton && (
            <button
              type="button"
              onClick={onLocateReading}
              className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] border border-[var(--gold-primary)]/50 text-[var(--gold-highlight)] bg-[var(--gold-primary)]/12 hover:bg-[var(--gold-primary)]/20 cursor-pointer"
              title="回到正在朗读的位置并恢复自动跟随"
            >
              <Crosshair className="w-3 h-3" />
              定位朗读处
            </button>
          )}
          <button
            type="button"
            data-testid="tts-open-config"
            onClick={onOpenConfig}
            className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] border border-[var(--border-subtle)] hover:border-[var(--gold-primary)]/70 text-[var(--text-primary)] cursor-pointer"
            title="配置外部 TTS 引擎、API Key 与自定义音色"
          >
            <Settings2 className="w-3 h-3 text-[var(--gold-primary)]" />
            音色配置
          </button>
          <button
            type="button"
            onClick={onClose}
            className="p-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            title="收起听书栏"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Controls row */}
      <div className="flex flex-wrap items-center gap-2.5 text-xs">
        {hasAnyVoice ? (
          <select
            data-testid="tts-voice-select"
            value={selectValue}
            onChange={(e) => {
              const raw = e.target.value;
              if (raw.startsWith('ext:')) {
                onSelectVoice('external', raw.slice(4));
              } else {
                onSelectVoice('web-speech', raw.slice(4));
              }
            }}
            className="flex-1 min-w-[170px] px-2 py-1.5 bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)] text-xs focus:outline-none focus:border-[var(--gold-primary)]/70"
          >
            {profiles.length > 0 && (
              <optgroup label="自定义外部音色">
                {profiles.map((p) => (
                  <option key={p.id} value={`ext:${p.id}`}>
                    {p.name} ({getProviderPreset(p.provider).shortLabel})
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="内置系统音色 (Web Speech API)">
              {webVoices.length === 0 ? (
                <option value="web:" disabled>
                  未检测到系统本地语音包
                </option>
              ) : (
                webVoices.map((v) => (
                  <option key={v.name} value={`web:${v.name}`}>
                    {v.name} ({v.lang})
                  </option>
                ))
              )}
            </optgroup>
          </select>
        ) : (
          <div className="flex-1 min-w-[170px] text-[11px] text-amber-300/90">
            未检测到系统音色，请点击右侧「音色配置」添加外部 TTS 引擎。
          </div>
        )}

        {/* Speed slider (always active) */}
        <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
          <span>语速</span>
          <span className="font-mono-archive text-[var(--text-primary)] w-7 text-right">{rate.toFixed(1)}x</span>
          <input
            data-testid="tts-rate-slider"
            type="range"
            min={0.5}
            max={2.0}
            step={0.1}
            value={rate}
            onChange={(e) => onRateChange(Number(e.target.value))}
            className="w-16 accent-[var(--gold-primary)] cursor-pointer"
          />
        </label>

        {/* Pitch slider (disabled for external engines) */}
        <label
          title={isExternal ? '仅系统内置音色支持' : '调节系统朗读音调'}
          className={`flex items-center gap-1.5 text-[11px] ${
            isExternal ? 'opacity-45 cursor-not-allowed text-[var(--text-secondary)]' : 'text-[var(--text-secondary)]'
          }`}
        >
          <span>音调</span>
          <input
            type="range"
            min={0.6}
            max={1.6}
            step={0.1}
            value={pitch}
            disabled={isExternal}
            onChange={(e) => onPitchChange(Number(e.target.value))}
            className={`w-12 accent-[var(--gold-primary)] ${isExternal ? 'cursor-not-allowed' : 'cursor-pointer'}`}
          />
          {isExternal && <span className="text-[10px] hidden md:inline">仅系统音色支持</span>}
        </label>

        {/* Auto-follow toggle */}
        <button
          type="button"
          data-testid="tts-autofollow-toggle"
          onClick={onToggleAutoFollow}
          title="朗读跨越页尾或滚动出视野时自动翻页 / 跟随滚动"
          className={`px-2 py-1 text-[11px] border cursor-pointer transition-colors ${
            autoFollow
              ? 'border-[var(--gold-primary)]/60 bg-[var(--gold-primary)]/14 text-[var(--gold-highlight)]'
              : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
          }`}
        >
          {autoFollow ? '自动跟随: 开' : '自动跟随: 关'}
        </button>

        {/* Playback buttons */}
        <div className="flex items-center gap-1.5 ml-auto">
          {playState === 'playing' || playState === 'loading' ? (
            <button
              type="button"
              data-testid="tts-pause-btn"
              onClick={onPause}
              className="inline-flex items-center gap-1 px-3 py-1.5 bg-[var(--gold-primary)] text-[#0B0B0C] font-medium cursor-pointer"
            >
              {playState === 'loading' ? <Loader2 className="w-3 h-3 animate-spin" /> : <Pause className="w-3 h-3" />}
              {playState === 'loading' ? '合成中' : '暂停'}
            </button>
          ) : playState === 'paused' ? (
            <button
              type="button"
              data-testid="tts-resume-btn"
              onClick={onPlayOrResume}
              className="inline-flex items-center gap-1 px-3 py-1.5 bg-[var(--gold-primary)] text-[#0B0B0C] font-medium cursor-pointer"
            >
              <Play className="w-3 h-3" />
              继续
            </button>
          ) : (
            <button
              type="button"
              data-testid="tts-play-btn"
              onClick={onPlayOrResume}
              className="inline-flex items-center gap-1 px-3 py-1.5 bg-[var(--gold-primary)] text-[#0B0B0C] font-medium cursor-pointer"
            >
              <Play className="w-3 h-3" />
              朗读
            </button>
          )}

          <button
            type="button"
            data-testid="tts-stop-btn"
            onClick={onStop}
            className="p-1.5 border border-[var(--border-subtle)] hover:border-red-400 text-[var(--text-secondary)] hover:text-red-300 cursor-pointer"
            title="停止听书"
          >
            <Square className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Error banner */}
      {errorMessage && (
        <div
          data-testid="tts-error-banner"
          className="mt-2 px-2.5 py-1.5 text-[11px] bg-red-950/50 border border-red-500/40 text-red-200 flex items-center justify-between gap-2"
        >
          <span className="truncate">{errorMessage}</span>
          {isExternal && (
            <button
              type="button"
              onClick={onOpenConfig}
              className="shrink-0 underline text-[var(--gold-highlight)] cursor-pointer"
            >
              检查配置
            </button>
          )}
        </div>
      )}
    </div>
  );
};
