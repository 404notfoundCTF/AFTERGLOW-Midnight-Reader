import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type { TtsProfileDraft, TtsProfileItem, TtsProviderType } from '../../types';
import {
  DEFAULT_CUSTOM_HTTP_BODY_TEMPLATE,
  TTS_PROVIDER_ORDER,
  TTS_TEST_SENTENCE,
  createDraftFromPreset,
  getProviderPreset,
} from '../../utils/ttsPresets';

interface TtsConfigModalProps {
  open: boolean;
  profiles: TtsProfileItem[];
  activeVoiceId: string;
  activeEngine: 'web-speech' | 'external';
  hasDeepSeekAiKey: boolean;
  deepSeekKeyHint: string;
  onClose: () => void;
  onCreateProfile: (draft: TtsProfileDraft) => Promise<TtsProfileItem>;
  onUpdateProfile: (id: string, patch: Partial<TtsProfileDraft>) => Promise<TtsProfileItem>;
  onDeleteProfile: (id: string) => Promise<void>;
  onActivateProfile: (id: string) => void;
  onTestDraft: (draft: TtsProfileDraft, text: string, signal?: AbortSignal) => Promise<void>;
}

export const TtsConfigModal: React.FC<TtsConfigModalProps> = ({
  open,
  profiles,
  activeVoiceId,
  activeEngine,
  hasDeepSeekAiKey,
  deepSeekKeyHint,
  onClose,
  onCreateProfile,
  onUpdateProfile,
  onDeleteProfile,
  onActivateProfile,
  onTestDraft,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<TtsProfileDraft>(() => createDraftFromPreset('deepseek', hasDeepSeekAiKey));
  const [showKey, setShowKey] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [extraBodyText, setExtraBodyText] = useState('{}');
  const [customHeadersText, setCustomHeadersText] = useState('{}');
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [statusFeedback, setStatusFeedback] = useState<{ kind: 'ok' | 'error'; msg: string } | null>(null);
  const testAcRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) {
      testAcRef.current?.abort();
      testAcRef.current = null;
      return;
    }
    setStatusFeedback(null);
    const active =
      activeEngine === 'external'
        ? profiles.find((p) => p.id === activeVoiceId) ?? profiles[0]
        : profiles[0];
    if (active) {
      loadProfileIntoForm(active);
    } else {
      startNewDraft('deepseek');
    }
  }, [open]);

  const loadProfileIntoForm = (profile: TtsProfileItem) => {
    setEditingId(profile.id);
    setDraft({
      id: profile.id,
      name: profile.name,
      provider: profile.provider,
      adapterType: profile.adapterType,
      endpointUrl: profile.endpointUrl,
      model: profile.model,
      voice: profile.voice,
      format: profile.format,
      apiKey: '',
      reuseDeepSeekAiKey: profile.reuseDeepSeekAiKey,
      extraBody: profile.extraBody || {},
      customHeaders: profile.customHeaders,
      customBodyTemplate: profile.customBodyTemplate,
      customResponsePath: profile.customResponsePath,
    });
    setExtraBodyText(JSON.stringify(profile.extraBody || {}, null, 2));
    setCustomHeadersText(JSON.stringify(profile.customHeaders || {}, null, 2));
    setAdvancedOpen(profile.provider === 'custom-http' || Object.keys(profile.extraBody || {}).length > 0);
    setShowKey(false);
    setStatusFeedback(null);
  };

  const startNewDraft = (provider: TtsProviderType) => {
    setEditingId(null);
    const next = createDraftFromPreset(provider, hasDeepSeekAiKey);
    setDraft(next);
    setExtraBodyText('{}');
    setCustomHeadersText('{}');
    setAdvancedOpen(provider === 'custom-http');
    setShowKey(false);
    setStatusFeedback(null);
  };

  const switchProviderPreset = (provider: TtsProviderType) => {
    const fresh = createDraftFromPreset(provider, hasDeepSeekAiKey);
    setDraft((prev) => ({
      ...fresh,
      id: editingId ?? undefined,
      name: editingId ? prev.name : fresh.name,
      apiKey: prev.apiKey,
    }));
    if (provider === 'custom-http') {
      setAdvancedOpen(true);
    }
    setStatusFeedback(null);
  };

  const buildValidatedPayload = (): TtsProfileDraft | null => {
    let parsedExtra: Record<string, unknown> = {};
    const extraTrim = extraBodyText.trim();
    if (extraTrim) {
      try {
        const obj = JSON.parse(extraTrim);
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
          setStatusFeedback({ kind: 'error', msg: '附加 JSON 参数必须是一个 JSON 对象（例如 {"sample_rate": 24000}）' });
          return null;
        }
        parsedExtra = obj as Record<string, unknown>;
      } catch {
        setStatusFeedback({ kind: 'error', msg: '附加 JSON 参数格式错误，请检查引号或逗号' });
        return null;
      }
    }

    let parsedHeaders: Record<string, string> | undefined;
    if (draft.provider === 'custom-http' && customHeadersText.trim()) {
      try {
        const hObj = JSON.parse(customHeadersText);
        if (!hObj || typeof hObj !== 'object' || Array.isArray(hObj)) {
          setStatusFeedback({ kind: 'error', msg: '自定义请求头必须为 JSON 对象' });
          return null;
        }
        parsedHeaders = hObj as Record<string, string>;
      } catch {
        setStatusFeedback({ kind: 'error', msg: '自定义请求头 JSON 格式有误' });
        return null;
      }
    }

    const endpoint = draft.endpointUrl.trim();
    if (!/^https?:\/\//i.test(endpoint)) {
      setStatusFeedback({ kind: 'error', msg: 'API 接口地址必须以 http:// 或 https:// 开头' });
      return null;
    }

    return {
      ...draft,
      id: editingId ?? undefined,
      name: draft.name.trim() || `${getProviderPreset(draft.provider).shortLabel} 音色`,
      endpointUrl: endpoint,
      model: draft.model.trim(),
      voice: draft.voice.trim(),
      format: draft.format.trim() || getProviderPreset(draft.provider).format,
      extraBody: parsedExtra,
      customHeaders: parsedHeaders,
      customBodyTemplate:
        draft.provider === 'custom-http'
          ? draft.customBodyTemplate || DEFAULT_CUSTOM_HTTP_BODY_TEMPLATE
          : undefined,
      customResponsePath: draft.provider === 'custom-http' ? draft.customResponsePath?.trim() : undefined,
    };
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const payload = buildValidatedPayload();
    if (!payload) return;

    setSaving(true);
    setStatusFeedback(null);
    try {
      let saved: TtsProfileItem;
      if (editingId) {
        saved = await onUpdateProfile(editingId, payload);
      } else {
        saved = await onCreateProfile(payload);
      }
      onActivateProfile(saved.id);
      setEditingId(saved.id);
      setDraft((prev) => ({ ...prev, id: saved.id, apiKey: '' }));
      setStatusFeedback({ kind: 'ok', msg: `已保存并启用「${saved.name}」` });
    } catch (err) {
      setStatusFeedback({
        kind: 'error',
        msg: err instanceof Error ? err.message : '保存音色配置失败',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (testing) {
      testAcRef.current?.abort();
      testAcRef.current = null;
      setTesting(false);
      return;
    }
    const payload = buildValidatedPayload();
    if (!payload) return;

    const ac = new AbortController();
    testAcRef.current = ac;
    setTesting(true);
    setStatusFeedback(null);
    try {
      await onTestDraft(payload, TTS_TEST_SENTENCE, ac.signal);
      if (!ac.signal.aborted) {
        setStatusFeedback({ kind: 'ok', msg: '试听成功，音色与接口均可用。' });
      }
    } catch (err) {
      if (!ac.signal.aborted) {
        setStatusFeedback({
          kind: 'error',
          msg: err instanceof Error ? err.message : '试听合成失败',
        });
      }
    } finally {
      if (testAcRef.current === ac) testAcRef.current = null;
      setTesting(false);
    }
  };

  if (!open) return null;

  const preset = getProviderPreset(draft.provider);
  const editedStoredProfile = editingId ? profiles.find((p) => p.id === editingId) ?? null : null;

  return (
    <div
      data-testid="tts-config-modal"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[88vh] bg-[#141314] border border-[var(--gold-primary)]/45 shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <Volume2 className="w-4 h-4 text-[var(--gold-primary)]" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)] tracking-wide">
              外部高拟真 TTS 引擎与音色配置
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto grid grid-cols-1 md:grid-cols-[220px_1fr]">
          {/* Left sidebar: Saved voice profiles */}
          <aside className="border-b md:border-b-0 md:border-r border-[var(--border-subtle)] bg-[#101011] p-3 flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[var(--text-secondary)] uppercase tracking-wider">
                已保存音色 ({profiles.length})
              </span>
              <button
                type="button"
                data-testid="tts-new-profile-btn"
                onClick={() => startNewDraft('deepseek')}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] border border-[var(--gold-primary)]/45 text-[var(--gold-highlight)] hover:bg-[var(--gold-primary)]/15 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                新建
              </button>
            </div>

            {profiles.length === 0 ? (
              <p className="text-[11px] text-[var(--text-secondary)]/75 py-4 text-center leading-relaxed">
                尚未添加外部音色。请在右侧选择服务商并填入 Key 保存。
              </p>
            ) : (
              <div className="space-y-1.5">
                {profiles.map((p) => {
                  const isSelectedForEdit = editingId === p.id;
                  const isActivePlayback = activeEngine === 'external' && activeVoiceId === p.id;
                  return (
                    <div
                      key={p.id}
                      onClick={() => loadProfileIntoForm(p)}
                      className={`p-2 border text-xs cursor-pointer transition-colors ${
                        isSelectedForEdit
                          ? 'border-[var(--gold-primary)] bg-[var(--gold-primary)]/12'
                          : 'border-[var(--border-subtle)] bg-[#161517] hover:border-[var(--gold-primary)]/45'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-medium text-[var(--text-primary)] truncate">{p.name}</span>
                        {isActivePlayback && (
                          <span className="shrink-0 text-[9px] px-1 py-0.2 bg-[var(--gold-primary)] text-[#0B0B0C] font-medium">
                            当前使用
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                        <span className="truncate">{getProviderPreset(p.provider).shortLabel}</span>
                        <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                          {!isActivePlayback && (
                            <button
                              type="button"
                              onClick={() => onActivateProfile(p.id)}
                              className="px-1.5 py-0.2 border border-[var(--border-subtle)] hover:border-[var(--gold-primary)] text-[var(--gold-highlight)] cursor-pointer"
                              title="切换到此音色"
                            >
                              启用
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              void onDeleteProfile(p.id).then(() => {
                                if (editingId === p.id) startNewDraft('deepseek');
                              });
                            }}
                            className="p-0.5 text-[var(--text-secondary)] hover:text-red-400 cursor-pointer"
                            title="删除此音色"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </aside>

          {/* Right pane: Preset Tabs & Form */}
          <form onSubmit={handleSave} className="p-4 sm:p-5 space-y-4">
            {/* Provider preset tabs */}
            <div>
              <div className="text-[11px] text-[var(--text-secondary)] mb-1.5">选择服务商预设（自动预填接口与默认音色，支持自由修改）</div>
              <div className="flex flex-wrap gap-1.5">
                {TTS_PROVIDER_ORDER.map((pv) => {
                  const info = getProviderPreset(pv);
                  const active = draft.provider === pv;
                  return (
                    <button
                      key={pv}
                      type="button"
                      data-testid={`tts-provider-tab-${pv}`}
                      onClick={() => switchProviderPreset(pv)}
                      className={`px-2.5 py-1 text-[11px] border transition-colors cursor-pointer ${
                        active
                          ? 'bg-[var(--gold-primary)] text-[#0B0B0C] border-[var(--gold-primary)] font-medium'
                          : 'bg-[#0B0B0C] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:text-[var(--text-primary)] hover:border-[var(--gold-primary)]/45'
                      }`}
                    >
                      {info.shortLabel}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1.5 text-[11px] text-[var(--text-secondary)]/85 leading-relaxed">{preset.description}</p>
            </div>

            {/* Name & Voice format */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="sm:col-span-2 block">
                <span className="block text-[11px] text-[var(--text-secondary)] mb-1">音色显示名称</span>
                <input
                  data-testid="tts-input-name"
                  value={draft.name}
                  onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
                  placeholder="例如：DeepSeek 沉稳女声"
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--gold-primary)]"
                />
              </label>

              <label className="block">
                <span className="block text-[11px] text-[var(--text-secondary)] mb-1">返回音频格式</span>
                <select
                  value={draft.format}
                  onChange={(e) => setDraft((prev) => ({ ...prev, format: e.target.value }))}
                  className="w-full px-2.5 py-1.5 text-xs bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--gold-primary)]"
                >
                  {draft.provider === 'deepseek' ? (
                    <option value="wav">wav (浏览器可直接播放)</option>
                  ) : (
                    <>
                      <option value="mp3">mp3</option>
                      <option value="wav">wav</option>
                      <option value="opus">opus</option>
                      <option value="aac">aac</option>
                      <option value="flac">flac</option>
                    </>
                  )}
                </select>
              </label>
            </div>

            {/* API Key (+ optional DeepSeek reuse) */}
            <div className="space-y-2">
              {preset.supportsDeepSeekReuse && (
                <div className="flex items-center justify-between gap-2 px-2.5 py-2 bg-[#1A1815] border border-[var(--gold-primary)]/35 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <Sparkles className="w-3.5 h-3.5 text-[var(--gold-primary)] shrink-0" />
                    <span className="text-[11px] text-[var(--text-primary)] truncate">
                      {hasDeepSeekAiKey
                        ? `检测到已配置的 DeepSeek AI Key (${deepSeekKeyHint})，可直接复用`
                        : '若已在 AI 伴读配置 DeepSeek Key，可在此勾选一键复用'}
                    </span>
                  </div>
                  <label className="inline-flex items-center gap-1.5 shrink-0 cursor-pointer text-[11px] text-[var(--gold-highlight)]">
                    <input
                      type="checkbox"
                      checked={draft.reuseDeepSeekAiKey}
                      onChange={(e) => setDraft((prev) => ({ ...prev, reuseDeepSeekAiKey: e.target.checked }))}
                      className="accent-[var(--gold-primary)]"
                    />
                    复用 AI Key
                  </label>
                </div>
              )}

              {(!preset.supportsDeepSeekReuse || !draft.reuseDeepSeekAiKey) && (
                <label className="block">
                  <span className="block text-[11px] text-[var(--text-secondary)] mb-1">
                    API Key {preset.allowEmptyKey ? '（本地 / 无鉴权接口可留空）' : '（加密保存于本地数据库）'}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      data-testid="tts-input-apikey"
                      type={showKey ? 'text' : 'password'}
                      value={draft.apiKey || ''}
                      onChange={(e) => setDraft((prev) => ({ ...prev, apiKey: e.target.value }))}
                      placeholder={
                        editedStoredProfile?.has_key
                          ? `已加密保存 (${editedStoredProfile.key_hint})，留空保持不变`
                          : preset.allowEmptyKey
                            ? '可留空；如需鉴权请填写密钥'
                            : '请粘贴服务商 API Key'
                      }
                      className="flex-1 px-2.5 py-1.5 text-xs bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--gold-primary)]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowKey((v) => !v)}
                      className="p-1.5 border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      title={showKey ? '隐藏密钥' : '显示密钥'}
                    >
                      {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                </label>
              )}
            </div>

            {/* Editable Endpoint URL + Restore Default */}
            <div>
              <div className="flex items-center justify-between mb-1">
                <span className="text-[11px] text-[var(--text-secondary)]">
                  API 接口地址（Endpoint URL · 支持随时手动修改为官方新版地址或中转站）
                </span>
                <button
                  type="button"
                  data-testid="tts-restore-endpoint-btn"
                  onClick={() => setDraft((prev) => ({ ...prev, endpointUrl: preset.defaultEndpointUrl }))}
                  className="inline-flex items-center gap-1 text-[11px] text-[var(--gold-highlight)] hover:underline cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  恢复默认
                </button>
              </div>
              <input
                data-testid="tts-input-endpoint"
                value={draft.endpointUrl}
                onChange={(e) => setDraft((prev) => ({ ...prev, endpointUrl: e.target.value }))}
                placeholder={preset.defaultEndpointUrl}
                className="w-full px-2.5 py-1.5 text-xs font-mono-archive bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--gold-primary)]"
              />
            </div>

            {/* Model & Voice ID */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {preset.supportsModel && (
                <label className="block">
                  <span className="block text-[11px] text-[var(--text-secondary)] mb-1">模型名 (Model)</span>
                  <input
                    data-testid="tts-input-model"
                    value={draft.model}
                    onChange={(e) => setDraft((prev) => ({ ...prev, model: e.target.value }))}
                    placeholder={preset.defaultModel || '可选'}
                    className="w-full px-2.5 py-1.5 text-xs font-mono-archive bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--gold-primary)]"
                  />
                </label>
              )}

              <label className={`block ${preset.supportsModel ? '' : 'sm:col-span-2'}`}>
                <span className="block text-[11px] text-[var(--text-secondary)] mb-1">音色 ID (Voice / Reference ID)</span>
                <input
                  data-testid="tts-input-voice"
                  value={draft.voice}
                  onChange={(e) => setDraft((prev) => ({ ...prev, voice: e.target.value }))}
                  placeholder={preset.defaultVoice}
                  className="w-full px-2.5 py-1.5 text-xs font-mono-archive bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--gold-primary)]"
                />
              </label>
            </div>

            {preset.voicePresets.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] text-[var(--text-secondary)]">推荐音色：</span>
                {preset.voicePresets.map((vp) => (
                  <button
                    key={vp.id}
                    type="button"
                    onClick={() => {
                      const voiceTag = vp.id.split(':').pop() || vp.id;
                      const autoName = `${preset.shortLabel} · ${voiceTag}`;
                      const autoPrefix = `${preset.shortLabel} · `;
                      setDraft((prev) => ({
                        ...prev,
                        voice: vp.id,
                        name:
                          !prev.name.trim() || prev.name.startsWith(autoPrefix) || prev.name === `${preset.shortLabel} 音色`
                            ? autoName
                            : prev.name,
                      }));
                    }}
                    className={`px-2 py-0.5 text-[10px] border cursor-pointer ${
                      draft.voice === vp.id
                        ? 'border-[var(--gold-primary)] text-[var(--gold-highlight)] bg-[var(--gold-primary)]/12'
                        : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {vp.label}
                  </button>
                ))}
              </div>
            )}

            {/* Collapsible Advanced JSON / Custom HTTP */}
            <div className="border border-[var(--border-subtle)] bg-[#101011]">
              <button
                type="button"
                onClick={() => setAdvancedOpen((v) => !v)}
                className="w-full px-3 py-2 flex items-center justify-between text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <span>高级协议参数（附加 JSON 参数{draft.provider === 'custom-http' ? ' / 自定义请求体与响应路径' : ''}）</span>
                {advancedOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>

              {advancedOpen && (
                <div className="px-3 pb-3 space-y-3 border-t border-[var(--border-subtle)] pt-2.5">
                  {draft.provider === 'custom-http' && (
                    <>
                      <label className="block">
                        <span className="block text-[10px] text-[var(--text-secondary)] mb-1">
                          自定义请求头 JSON（支持 {'{{apiKey}}'} 占位符）
                        </span>
                        <textarea
                          rows={2}
                          value={customHeadersText}
                          onChange={(e) => setCustomHeadersText(e.target.value)}
                          className="w-full p-2 text-[11px] font-mono-archive bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
                        />
                      </label>

                      <label className="block">
                        <span className="block text-[10px] text-[var(--text-secondary)] mb-1">
                          JSON 请求体模板（可用变量：{'{{text}} {{voice}} {{model}} {{speed}} {{apiKey}}'}）
                        </span>
                        <textarea
                          rows={4}
                          value={draft.customBodyTemplate ?? DEFAULT_CUSTOM_HTTP_BODY_TEMPLATE}
                          onChange={(e) => setDraft((prev) => ({ ...prev, customBodyTemplate: e.target.value }))}
                          className="w-full p-2 text-[11px] font-mono-archive bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
                        />
                      </label>

                      <label className="block">
                        <span className="block text-[10px] text-[var(--text-secondary)] mb-1">
                          JSON 响应音频字段路径（若接口直接返回二进制音频可留空；返回 JSON 时例如 data.audio）
                        </span>
                        <input
                          value={draft.customResponsePath ?? ''}
                          onChange={(e) => setDraft((prev) => ({ ...prev, customResponsePath: e.target.value }))}
                          placeholder="data.audio"
                          className="w-full px-2.5 py-1.5 text-xs font-mono-archive bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
                        />
                      </label>
                    </>
                  )}

                  <label className="block">
                    <span className="block text-[10px] text-[var(--text-secondary)] mb-1">
                      附加 JSON 参数（将合并到请求体中，例如 {'{"sample_rate": 24000}'}）
                    </span>
                    <textarea
                      rows={2}
                      value={extraBodyText}
                      onChange={(e) => setExtraBodyText(e.target.value)}
                      className="w-full p-2 text-[11px] font-mono-archive bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
                    />
                  </label>
                </div>
              )}
            </div>

            {statusFeedback && (
              <div
                data-testid="tts-modal-feedback"
                className={`px-3 py-2 text-xs border ${
                  statusFeedback.kind === 'ok'
                    ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                    : 'bg-red-950/45 border-red-500/45 text-red-200'
                }`}
              >
                {statusFeedback.msg}
              </div>
            )}

            <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                data-testid="tts-test-btn"
                onClick={() => void handleTest()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs border border-[var(--gold-primary)]/55 text-[var(--gold-highlight)] hover:bg-[var(--gold-primary)]/15 cursor-pointer"
              >
                {testing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Volume2 className="w-3.5 h-3.5" />}
                {testing ? '停止试听' : '试听测试'}
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3 py-1.5 text-xs border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  关闭
                </button>
                <button
                  type="submit"
                  data-testid="tts-save-btn"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs bg-[var(--gold-primary)] text-[#0B0B0C] font-medium hover:bg-[var(--gold-highlight)] cursor-pointer disabled:opacity-60"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                  {editingId ? '保存修改' : '保存并启用'}
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
