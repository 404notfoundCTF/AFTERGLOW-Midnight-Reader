export type TtsProviderType =
  | 'deepseek'
  | 'siliconflow'
  | 'openai'
  | 'fish-audio'
  | 'elevenlabs'
  | 'local-tts'
  | 'custom-http';

export type TtsAdapterType =
  | 'deepseek'
  | 'openai-compatible'
  | 'fish-audio'
  | 'elevenlabs'
  | 'custom-http';

export interface TtsVoicePresetOption {
  id: string;
  label: string;
}

export interface TtsProviderPreset {
  provider: TtsProviderType;
  label: string;
  adapterType: TtsAdapterType;
  defaultEndpointUrl: string;
  defaultModel: string;
  defaultVoice: string;
  voicePresets: TtsVoicePresetOption[];
  format: string;
  allowEmptyKey: boolean;
  supportsModel: boolean;
  supportsDeepSeekReuse: boolean;
  description: string;
}

export interface StoredTtsProfile {
  id: string;
  name: string;
  provider: TtsProviderType;
  adapterType: TtsAdapterType;
  endpointUrl: string;
  model: string;
  voice: string;
  format: string;
  api_key_enc: string;
  key_hint: string;
  reuseDeepSeekAiKey: boolean;
  extraBody: Record<string, unknown>;
  customHeaders?: Record<string, string>;
  customBodyTemplate?: string;
  customResponsePath?: string;
  created_at: string;
  updated_at: string;
}

export interface PublicTtsProfile {
  id: string;
  name: string;
  provider: TtsProviderType;
  adapterType: TtsAdapterType;
  endpointUrl: string;
  model: string;
  voice: string;
  format: string;
  has_key: boolean;
  key_hint: string;
  reuseDeepSeekAiKey: boolean;
  extraBody: Record<string, unknown>;
  customHeaders?: Record<string, string>;
  customBodyTemplate?: string;
  customResponsePath?: string;
  created_at: string;
  updated_at: string;
}

export interface TtsPlaybackPrefs {
  engine: 'web-speech' | 'external';
  voiceId: string;
  rate: number;
  pitch: number;
  autoFollow: boolean;
}

export interface TtsProfileInput {
  id?: string;
  name?: string;
  provider?: TtsProviderType;
  adapterType?: TtsAdapterType;
  endpointUrl?: string;
  model?: string;
  voice?: string;
  format?: string;
  apiKey?: string;
  reuseDeepSeekAiKey?: boolean;
  extraBody?: Record<string, unknown>;
  customHeaders?: Record<string, string>;
  customBodyTemplate?: string;
  customResponsePath?: string;
}

export interface TtsSynthesizeInput {
  profileId?: string;
  draft?: TtsProfileInput;
  text: string;
  speed?: number;
}

export const TTS_DEFAULT_PREFERENCES: TtsPlaybackPrefs = {
  engine: 'web-speech',
  voiceId: '',
  rate: 1.0,
  pitch: 1.0,
  autoFollow: true,
};

export const TTS_PROVIDER_PRESETS: Record<TtsProviderType, TtsProviderPreset> = {
  deepseek: {
    provider: 'deepseek',
    label: 'DeepSeek 官方',
    adapterType: 'deepseek',
    defaultEndpointUrl: 'https://api.deepseek.com/v1/tools/tts',
    defaultModel: '',
    defaultVoice: 'stella',
    voicePresets: [
      { id: 'stella', label: 'stella · 女声' },
      { id: 'tide', label: 'tide · 男声' },
    ],
    format: 'wav',
    allowEmptyKey: false,
    supportsModel: false,
    supportsDeepSeekReuse: true,
    description: 'DeepSeek 官方语音合成，支持一键复用已保存的 DeepSeek API Key；语速由播放器实时变速调节。',
  },
  siliconflow: {
    provider: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    adapterType: 'openai-compatible',
    defaultEndpointUrl: 'https://api.siliconflow.cn/v1/audio/speech',
    defaultModel: 'FunAudioLLM/CosyVoice2-0.5B',
    defaultVoice: 'FunAudioLLM/CosyVoice2-0.5B:alex',
    voicePresets: [
      { id: 'FunAudioLLM/CosyVoice2-0.5B:alex', label: 'alex · 沉稳男声' },
      { id: 'FunAudioLLM/CosyVoice2-0.5B:anna', label: 'anna · 温润女声' },
      { id: 'FunAudioLLM/CosyVoice2-0.5B:bella', label: 'bella · 清亮女声' },
      { id: 'FunAudioLLM/CosyVoice2-0.5B:benjamin', label: 'benjamin · 低沉男声' },
    ],
    format: 'mp3',
    allowEmptyKey: false,
    supportsModel: true,
    supportsDeepSeekReuse: false,
    description: '兼容 OpenAI Speech 协议，默认预置 CosyVoice2-0.5B 中文高拟真模型。',
  },
  openai: {
    provider: 'openai',
    label: 'OpenAI / 兼容中转',
    adapterType: 'openai-compatible',
    defaultEndpointUrl: 'https://api.openai.com/v1/audio/speech',
    defaultModel: 'gpt-4o-mini-tts',
    defaultVoice: 'coral',
    voicePresets: [
      { id: 'coral', label: 'coral · 自然女声' },
      { id: 'alloy', label: 'alloy · 均衡中性' },
      { id: 'sage', label: 'sage · 沉静书卷' },
      { id: 'ash', label: 'ash · 清爽叙事' },
      { id: 'shimmer', label: 'shimmer · 柔和舒缓' },
      { id: 'nova', label: 'nova · 明快朗读' },
    ],
    format: 'mp3',
    allowEmptyKey: false,
    supportsModel: true,
    supportsDeepSeekReuse: false,
    description: '支持 OpenAI 官方及任意兼容 `/v1/audio/speech` 的第三方 API 中转站。',
  },
  'fish-audio': {
    provider: 'fish-audio',
    label: 'Fish Audio',
    adapterType: 'fish-audio',
    defaultEndpointUrl: 'https://api.fish.audio/v1/tts',
    defaultModel: '',
    defaultVoice: '7f92f8afb8ec43bf81429cc1c9199cb1',
    voicePresets: [
      { id: '7f92f8afb8ec43bf81429cc1c9199cb1', label: '默认参考音色（可替换为自定义 ID）' },
    ],
    format: 'mp3',
    allowEmptyKey: false,
    supportsModel: false,
    supportsDeepSeekReuse: false,
    description: 'Fish Audio 拟真语音平台，填入音色 reference_id 与 API Key 即可使用。',
  },
  elevenlabs: {
    provider: 'elevenlabs',
    label: 'ElevenLabs',
    adapterType: 'elevenlabs',
    defaultEndpointUrl: 'https://api.elevenlabs.io/v1/text-to-speech/{voice}',
    defaultModel: 'eleven_multilingual_v2',
    defaultVoice: '21m00Tcm4TlvDq8ikWAM',
    voicePresets: [
      { id: '21m00Tcm4TlvDq8ikWAM', label: 'Rachel · 经典旁白' },
      { id: 'EXAVITQu4vr4xnSDxMaL', label: 'Bella · 温和女声' },
      { id: 'TxGEqnHWrfWFTfGW9XjX', label: 'Josh · 故事男声' },
    ],
    format: 'mp3',
    allowEmptyKey: false,
    supportsModel: true,
    supportsDeepSeekReuse: false,
    description: 'ElevenLabs 多语言高表现力 TTS，地址中的 `{voice}` 会自动替换为下方音色 ID。',
  },
  'local-tts': {
    provider: 'local-tts',
    label: '本地自建 TTS',
    adapterType: 'openai-compatible',
    defaultEndpointUrl: 'http://127.0.0.1:8880/v1/audio/speech',
    defaultModel: 'kokoro',
    defaultVoice: 'zf_xiaobei',
    voicePresets: [
      { id: 'zf_xiaobei', label: 'zf_xiaobei · Kokoro 女声' },
      { id: 'zm_yunxi', label: 'zm_yunxi · Kokoro 男声' },
    ],
    format: 'mp3',
    allowEmptyKey: true,
    supportsModel: true,
    supportsDeepSeekReuse: false,
    description: '适配 Kokoro-FastAPI、GPT-SoVITS 等本地兼容接口，允许不填 API Key 直接请求。',
  },
  'custom-http': {
    provider: 'custom-http',
    label: '自定义 HTTP 协议',
    adapterType: 'custom-http',
    defaultEndpointUrl: 'https://api.example.com/v1/tts',
    defaultModel: 'tts-1',
    defaultVoice: 'default',
    voicePresets: [],
    format: 'mp3',
    allowEmptyKey: true,
    supportsModel: true,
    supportsDeepSeekReuse: false,
    description: '完全自定义请求头与 JSON 请求体模板，支持音频二进制直出或 JSON Base64 / URL 字段提取。',
  },
};

export const DEFAULT_CUSTOM_HTTP_BODY_TEMPLATE = JSON.stringify(
  {
    text: '{{text}}',
    voice: '{{voice}}',
    model: '{{model}}',
    speed: '{{speed}}',
  },
  null,
  2,
);

export function resolveProviderPreset(provider?: string): TtsProviderPreset {
  if (provider && provider in TTS_PROVIDER_PRESETS) {
    return TTS_PROVIDER_PRESETS[provider as TtsProviderType];
  }
  return TTS_PROVIDER_PRESETS.openai;
}
