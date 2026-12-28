import type { ReaderStyleConfig } from '../types';

export const READER_CHROME_PALETTE = {
  bg: '#121213',
  elevated: '#1A1919',
  surface: '#161516',
  text: '#E6E0D6',
  muted: '#938C84',
  border: 'rgba(201, 163, 106, 0.18)',
  accent: '#C9A36A',
  accentHover: '#E0BC88',
} as const;

export interface ResolvedThemePalette {
  id: ReaderStyleConfig['theme'];
  name: string;
  isDark: boolean;
  /** 第二层：阅读页面底色（供主体底色及翻页快照使用） */
  bg: string;
  /** 第一层：阅读环境底色 */
  stageBg: string;
  /** 第一层：阅读环境柔和渐变 */
  stageGradient: string;
  /** 第二层：阅读页面层次底色 / 材质纹理类 */
  surfaceTextureClass: string;
  /** 第二层：页面柔和外缘边框色（无黑色硬框） */
  surfaceBorder: string;
  /** 第二层：页面柔和立体阴影 */
  pageShadow: string;
  /** 双栏书脊柔和渐变阴影（跟随主题） */
  gutterBg: string;
  /** 兼容保留字段（等同页面底色 / 面板色） */
  surface: string;
  /** 正文字色 */
  text: string;
  /** 次要元数据字色 */
  muted: string;
  /** 主题强调色 */
  accent: string;
  /** 次级细线边框 */
  border: string;
}

export const DEFAULT_READER_STYLE: ReaderStyleConfig = {
  theme: 'midnight',
  mode: 'single',
  fontFamily: 'serif',
  fontSize: 18,
  fontWeight: 400,
  lineHeight: 1.85,
  paragraphSpacing: 14,
  firstLineIndent: 2,
  marginX: 48,
  marginY: 36,
  maxWidth: 760,
  brightness: 100,
  showHeader: true,
  showFooter: true,
  showPageNumber: true,
  readingRuler: false,
  mouseLineHighlight: false,
  autoPageInterval: 8,
  customBg: '#11120F',
  customStageBg: '#0B0C0B',
  customText: '#E8DDC8',
  customAccent: '#C9A36A',
  pdfCoverAlone: false,
};

export const READER_THEMES: Record<
  Exclude<ReaderStyleConfig['theme'], 'custom'>,
  ResolvedThemePalette
> = {
  midnight: {
    id: 'midnight',
    name: '午夜黑金',
    isDark: true,
    bg: '#11120F',
    stageBg: '#0B0C0B',
    stageGradient:
      'radial-gradient(ellipse at 50% 34%, rgba(28, 26, 22, 0.72) 0%, rgba(11, 12, 11, 0.96) 72%, #080908 100%)',
    surfaceTextureClass: 'ma-surface-tex-midnight',
    surfaceBorder: 'rgba(201, 163, 106, 0.14)',
    pageShadow: '0 22px 54px rgba(0, 0, 0, 0.56), inset 0 1px 0 rgba(201, 163, 106, 0.06)',
    gutterBg:
      'linear-gradient(90deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.22) 32%, rgba(0,0,0,0.46) 49%, rgba(201,163,106,0.28) 50%, rgba(0,0,0,0.46) 51%, rgba(0,0,0,0.22) 68%, rgba(0,0,0,0) 100%)',
    surface: '#141512',
    text: '#E8DDC8',
    muted: '#9A9081',
    accent: '#C9A36A',
    border: 'rgba(201, 163, 106, 0.16)',
  },
  parchment: {
    id: 'parchment',
    name: '暖羊皮纸',
    isDark: false,
    bg: '#F0E5CE',
    stageBg: '#CFC4AE',
    stageGradient:
      'radial-gradient(ellipse at 50% 36%, rgba(223, 212, 190, 0.85) 0%, rgba(207, 196, 174, 0.96) 66%, #BFAf95 100%)',
    surfaceTextureClass: 'ma-surface-tex-parchment',
    surfaceBorder: 'rgba(130, 102, 66, 0.2)',
    pageShadow: '0 16px 42px rgba(74, 57, 36, 0.16), 0 2px 10px rgba(74, 57, 36, 0.08)',
    gutterBg:
      'linear-gradient(90deg, rgba(96,74,46,0) 0%, rgba(96,74,46,0.06) 28%, rgba(96,74,46,0.16) 48%, rgba(167,120,66,0.26) 50%, rgba(96,74,46,0.16) 52%, rgba(96,74,46,0.06) 72%, rgba(96,74,46,0) 100%)',
    surface: '#E6D9BE',
    text: '#403629',
    muted: '#7B6B56',
    accent: '#A77842',
    border: 'rgba(130, 102, 66, 0.2)',
  },
  forest: {
    id: 'forest',
    name: '墨绿护眼',
    isDark: true,
    bg: '#1A2B23',
    stageBg: '#14211B',
    stageGradient:
      'radial-gradient(ellipse at 50% 35%, rgba(28, 46, 37, 0.8) 0%, rgba(20, 33, 27, 0.96) 68%, #0F1A15 100%)',
    surfaceTextureClass: 'ma-surface-tex-forest',
    surfaceBorder: 'rgba(164, 198, 173, 0.16)',
    pageShadow: '0 18px 46px rgba(8, 16, 12, 0.44), inset 0 1px 0 rgba(164, 198, 173, 0.07)',
    gutterBg:
      'linear-gradient(90deg, rgba(8,16,12,0) 0%, rgba(8,16,12,0.14) 28%, rgba(8,16,12,0.34) 48%, rgba(164,198,173,0.22) 50%, rgba(8,16,12,0.34) 52%, rgba(8,16,12,0.14) 72%, rgba(8,16,12,0) 100%)',
    surface: '#1F332A',
    text: '#D2E0D2',
    muted: '#8CA895',
    accent: '#A4C6AD',
    border: 'rgba(164, 198, 173, 0.18)',
  },
  paper: {
    id: 'paper',
    name: '纸质纯白',
    isDark: false,
    bg: '#F7F6F1',
    stageBg: '#D8D6D0',
    stageGradient:
      'radial-gradient(ellipse at 50% 36%, rgba(226, 224, 218, 0.85) 0%, rgba(216, 214, 208, 0.96) 68%, #CAC7C0 100%)',
    surfaceTextureClass: 'ma-surface-tex-paper',
    surfaceBorder: 'rgba(41, 42, 39, 0.11)',
    pageShadow: '0 14px 36px rgba(45, 42, 36, 0.12), 0 2px 8px rgba(45, 42, 36, 0.06)',
    gutterBg:
      'linear-gradient(90deg, rgba(60,56,50,0) 0%, rgba(60,56,50,0.05) 28%, rgba(60,56,50,0.13) 48%, rgba(164,122,67,0.22) 50%, rgba(60,56,50,0.13) 52%, rgba(60,56,50,0.05) 72%, rgba(60,56,50,0) 100%)',
    surface: '#EFEDE6',
    text: '#292A27',
    muted: '#6E6E68',
    accent: '#A47A43',
    border: 'rgba(41, 42, 39, 0.12)',
  },
};

function clampByte(n: number): number {
  return Math.min(255, Math.max(0, Math.round(n)));
}

export function normalizeHexColor(input: string | undefined, fallback: string): string {
  const raw = String(input ?? '').trim();
  const shortHit = /^#?([0-9a-fA-F]{3})$/.exec(raw);
  if (shortHit) {
    const [r, g, b] = shortHit[1].split('');
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  const fullHit = /^#?([0-9a-fA-F]{6})$/.exec(raw);
  if (fullHit) {
    return `#${fullHit[1].toUpperCase()}`;
  }
  return fallback;
}

export function hexToRgb(hex: string): [number, number, number] {
  const norm = normalizeHexColor(hex, '#11120F');
  return [
    Number.parseInt(norm.slice(1, 3), 16),
    Number.parseInt(norm.slice(3, 5), 16),
    Number.parseInt(norm.slice(5, 7), 16),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function isDarkHexColor(hex: string): boolean {
  return relativeLuminance(hexToRgb(hex)) < 0.36;
}

export function computeContrastRatio(bgHex: string, fgHex: string): number {
  const l1 = relativeLuminance(hexToRgb(bgHex));
  const l2 = relativeLuminance(hexToRgb(fgHex));
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

function shiftHex(hex: string, delta: number): string {
  const [r, g, b] = hexToRgb(hex);
  const toHex = (v: number) => clampByte(v).toString(16).padStart(2, '0').toUpperCase();
  return `#${toHex(r + delta)}${toHex(g + delta)}${toHex(b + delta)}`;
}

export function deriveStageFromSurface(surfaceHex: string): string {
  const dark = isDarkHexColor(surfaceHex);
  return shiftHex(surfaceHex, dark ? -8 : -28);
}

export function resolveThemePalette(style: ReaderStyleConfig): ResolvedThemePalette {
  if (style.theme === 'custom') {
    const bg = normalizeHexColor(style.customBg, '#11120F');
    const isDark = isDarkHexColor(bg);
    const stageBg = style.customStageBg
      ? normalizeHexColor(style.customStageBg, deriveStageFromSurface(bg))
      : deriveStageFromSurface(bg);
    const text = normalizeHexColor(style.customText, isDark ? '#E8DDC8' : '#292A27');
    const accent = normalizeHexColor(style.customAccent, isDark ? '#C9A36A' : '#A77842');
    const [sr, sg, sb] = hexToRgb(stageBg);
    const [ar, ag, ab] = hexToRgb(accent);
    const [tr, tg, tb] = hexToRgb(text);

    return {
      id: 'custom',
      name: '自定义',
      isDark,
      bg,
      stageBg,
      stageGradient: `radial-gradient(ellipse at 50% 35%, rgba(${sr}, ${sg}, ${sb}, 0.84) 0%, ${stageBg} 72%, ${shiftHex(stageBg, isDark ? -6 : -14)} 100%)`,
      surfaceTextureClass: isDark ? 'ma-surface-tex-midnight' : 'ma-surface-tex-paper',
      surfaceBorder: `rgba(${ar}, ${ag}, ${ab}, ${isDark ? 0.2 : 0.24})`,
      pageShadow: isDark
        ? '0 20px 50px rgba(0, 0, 0, 0.5)'
        : '0 16px 38px rgba(45, 38, 28, 0.14), 0 2px 8px rgba(45, 38, 28, 0.06)',
      gutterBg: isDark
        ? `linear-gradient(90deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.18) 28%, rgba(0,0,0,0.4) 48%, rgba(${ar},${ag},${ab},0.28) 50%, rgba(0,0,0,0.4) 52%, rgba(0,0,0,0.18) 72%, rgba(0,0,0,0) 100%)`
        : `linear-gradient(90deg, rgba(60,54,46,0) 0%, rgba(60,54,46,0.06) 28%, rgba(60,54,46,0.15) 48%, rgba(${ar},${ag},${ab},0.24) 50%, rgba(60,54,46,0.15) 52%, rgba(60,54,46,0.06) 72%, rgba(60,54,46,0) 100%)`,
      surface: shiftHex(bg, isDark ? 6 : -10),
      text,
      muted: `rgba(${tr}, ${tg}, ${tb}, 0.62)`,
      accent,
      border: `rgba(${ar}, ${ag}, ${ab}, 0.22)`,
    };
  }
  return READER_THEMES[style.theme] ?? READER_THEMES.midnight;
}

export function resolveFontCss(fontFamily: string): string {
  switch (fontFamily) {
    case 'serif':
      return '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", Georgia, serif';
    case 'sans':
      return 'Inter, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
    case 'kai':
      return '"LXGW WenKai", "Kaiti SC", "STKaiti", KaiTi, serif';
    case 'mono':
      return '"JetBrains Mono", ui-monospace, monospace';
    default:
      return `"${fontFamily}", Inter, "Noto Serif SC", serif`;
  }
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const val = bytes / Math.pow(1024, i);
  return `${val >= 10 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
}

export function formatDuration(seconds: number): string {
  if (!seconds || seconds < 60) return `${Math.max(0, Math.round(seconds))} 秒`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0) return `${h} 小时 ${m} 分钟`;
  return `${m} 分钟`;
}
