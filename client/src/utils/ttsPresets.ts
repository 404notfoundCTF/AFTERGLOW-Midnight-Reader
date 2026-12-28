import type { TtsAdapterType, TtsProfileDraft, TtsProviderType } from '../types';

export interface TtsVoicePresetOption {
  id: string;
  label: string;
}

export interface ClientTtsProviderPreset {
  provider: TtsProviderType;
  label: string;
  shortLabel: string;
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

export const TTS_TEST_SENTENCE = '午夜书屋，愿每一页文字都有温度。';

export const CLIENT_TTS_PROVIDER_PRESETS: Record<TtsProviderType, ClientTtsProviderPreset> = {
  deepseek: {
    provider: 'deepseek',
    label: 'DeepSeek 官方',
    shortLabel: 'DeepSeek',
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
    description: '支持一键复用已保存的 DeepSeek API Key；接口地址可随时修改，语速通过音频倍率无损调节。',
  },
  siliconflow: {
    provider: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    shortLabel: '硅基流动',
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
    description: '预填 CosyVoice2-0.5B 中文拟真模型与标准接口地址，填 Key 即可试听使用。',
  },
  openai: {
    provider: 'openai',
    label: 'OpenAI / 兼容中转',
    shortLabel: 'OpenAI/中转',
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
    description: '兼容 OpenAI Speech 协议与任意中转站，可直接修改 Endpoint URL 与模型名。',
  },
  'fish-audio': {
    provider: 'fish-audio',
    label: 'Fish Audio',
    shortLabel: 'Fish Audio',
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
    description: '填入 Fish Audio API Key 与音色 reference_id 即可合成高质量中文语音。',
  },
  elevenlabs: {
    provider: 'elevenlabs',
    label: 'ElevenLabs',
    shortLabel: 'ElevenLabs',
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
    description: 'URL 中的 `{voice}` 会自动替换为所选音色 ID，支持自定义中转地址。',
  },
  'local-tts': {
    provider: 'local-tts',
    label: '本地自建 TTS',
    shortLabel: '本地 TTS',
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
    description: '支持 Kokoro-FastAPI、GPT-SoVITS OpenAI 兼容服务等本地部署，可不填 API Key。',
  },
  'custom-http': {
    provider: 'custom-http',
    label: '自定义 HTTP 协议',
    shortLabel: '自定义 HTTP',
    adapterType: 'custom-http',
    defaultEndpointUrl: 'https://api.example.com/v1/tts',
    defaultModel: 'tts-1',
    defaultVoice: 'default',
    voicePresets: [],
    format: 'mp3',
    allowEmptyKey: true,
    supportsModel: true,
    supportsDeepSeekReuse: false,
    description: '自定义 Headers 与 JSON Body 模板（支持 {{text}} / {{voice}} / {{model}} / {{speed}} / {{apiKey}}），支持二进制流或 JSON 字段提取。',
  },
};

export const TTS_PROVIDER_ORDER: TtsProviderType[] = [
  'deepseek',
  'siliconflow',
  'openai',
  'fish-audio',
  'elevenlabs',
  'local-tts',
  'custom-http',
];

export function getProviderPreset(provider: TtsProviderType): ClientTtsProviderPreset {
  return CLIENT_TTS_PROVIDER_PRESETS[provider] || CLIENT_TTS_PROVIDER_PRESETS.openai;
}

export function createDraftFromPreset(provider: TtsProviderType, reuseDeepSeekIfAvailable = false): TtsProfileDraft {
  const preset = getProviderPreset(provider);
  const firstVoice = preset.voicePresets[0];
  return {
    name: firstVoice ? `${preset.shortLabel} · ${firstVoice.id.split(':').pop()}` : `${preset.shortLabel} 音色`,
    provider: preset.provider,
    adapterType: preset.adapterType,
    endpointUrl: preset.defaultEndpointUrl,
    model: preset.defaultModel,
    voice: preset.defaultVoice,
    format: preset.format,
    apiKey: '',
    reuseDeepSeekAiKey: preset.supportsDeepSeekReuse && reuseDeepSeekIfAvailable,
    extraBody: {},
    customHeaders: provider === 'custom-http' ? {} : undefined,
    customBodyTemplate: provider === 'custom-http' ? DEFAULT_CUSTOM_HTTP_BODY_TEMPLATE : undefined,
    customResponsePath: provider === 'custom-http' ? 'data.audio' : undefined,
  };
}
