export type BookFormat = 'epub' | 'mobi' | 'azw3' | 'fb2' | 'cbz' | 'cbr' | 'pdf' | 'txt' | 'md' | 'html';

export interface BookItem {
  id: string;
  archive_no: string;
  title: string;
  author: string;
  description: string;
  language: string;
  format: BookFormat;
  file_path: string;
  file_name: string;
  file_size: number;
  sha256: string;
  cover_path: string | null;
  cover_is_virtual: number;
  encoding: string | null;
  chapter_count: number;
  word_count: number;
  page_count: number;
  category_id: string | null;
  category_name: string | null;
  is_favorite: number;
  is_demo: number;
  imported_at: string;
  updated_at: string;
  last_read_at: string | null;
  deleted_at: string | null;
  progress: number;
  locator: string;
  chapter_index: number;
  chapter_title: string;
  page_number?: number;
  total_pages?: number;
  has_started?: number;
  completed_at?: string | null;
  read_count?: number;
  tags: string[];
  shelves: string[];
}

export interface ShelfItem {
  id: string;
  name: string;
  slug: string;
  description: string;
  is_system: number;
  sort_order: number;
  book_count: number;
}

export interface CategoryItem {
  id: string;
  name: string;
  slug: string;
  sort_order: number;
}

export interface TagItem {
  id: string;
  name: string;
  count: number;
}

export interface ImportJobItem {
  id: string;
  file_name: string;
  file_size: number;
  format: string;
  source: string;
  status: 'pending' | 'processing' | 'success' | 'duplicate' | 'failed';
  progress: number;
  book_id: string | null;
  duplicate_book_id: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export type PageTurnEffect = 'paragraph' | 'none' | 'smooth-slide' | 'cover' | 'page-flip' | 'fade';
export type PageTurnSpeed = 'slow' | 'normal' | 'fast';
export type TransitionEasing = 'standard' | 'natural' | 'soft' | 'linear';
export type TransitionLevel = 'light' | 'normal' | 'strong';
export type ShadowLevel = 'off' | 'soft' | 'normal' | 'strong';
export type PaperTextureLevel = 'minimal' | 'natural' | 'enhanced';
export type SlideDirectionPref = 'auto' | 'ltr' | 'rtl';

export interface ReaderAnimationSettings {
  /** 翻页动画总开关：关闭后保留其它所有选择，仅直接切换页面 */
  enabled: boolean;
  /** 翻页效果 */
  effect: PageTurnEffect;
  /** 预设翻页速度 */
  speed: PageTurnSpeed;
  /** 自定义动画时长（ms），null 表示跟随预设速度 */
  customDuration: number | null;
  /** 动画缓动曲线 */
  easing: TransitionEasing;
  /** 平移 / 覆盖 / 渐隐动效强度 */
  intensity: TransitionLevel;
  /** 平移方向偏好：auto 自动适配阅读方向，ltr / rtl 仅作用于横排 */
  slideDirection: SlideDirectionPref;
  /** 纸页翻动：卷曲程度 */
  flipCurl: TransitionLevel;
  /** 纸页翻动：阴影强度 */
  flipShadow: ShadowLevel;
  /** 纸页翻动：拖动灵敏度 (0.6..1.8) */
  flipSensitivity: number;
  /** 纸页翻动：完成阈值百分比 (25..60) */
  flipThreshold: number;
  /** 纸页翻动：悬停角落翘起 */
  cornerLift: boolean;
  /** 纸页翻动：纸张质感 */
  paperTexture: PaperTextureLevel;
  /** 段落接续：衔接速度 */
  paragraphSpeed: PageTurnSpeed;
  /** 段落接续：过渡强度 */
  paragraphStrength: TransitionLevel;
}

export interface ReaderStyleConfig {
  theme: 'midnight' | 'parchment' | 'forest' | 'paper' | 'custom';
  mode: 'single' | 'dual' | 'scroll' | 'vertical' | 'comic-single' | 'comic-dual';
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  lineHeight: number;
  paragraphSpacing: number;
  firstLineIndent: number;
  marginX: number;
  marginY: number;
  maxWidth: number;
  brightness: number;
  showHeader: boolean;
  showFooter: boolean;
  showPageNumber: boolean;
  readingRuler: boolean;
  mouseLineHighlight: boolean;
  /** 自动翻页间隔（秒/页） */
  autoPageInterval: number;
  customBg: string;
  customStageBg?: string;
  customText: string;
  customAccent?: string;
  /** PDF 阅读缩放偏好（'fit-page' | 'fit-width' | 'custom'） */
  pdfZoomMode?: 'fit-page' | 'fit-width' | 'custom';
  /** PDF 自定义缩放倍率（0.5 ~ 3.0） */
  pdfZoomScale?: number;
  /** PDF 双栏对开：第 1 页是否作为封面单独展示 */
  pdfCoverAlone?: boolean;
}

export interface ReaderManifest {
  bookId: string;
  title: string;
  author: string;
  format: BookFormat;
  encoding: string | null;
  supportedEncodings: string[];
  chapters: Array<{ index: number; title: string; charLength?: number }>;
  pageCount: number;
  fileUrl: string;
  progress: {
    percentage: number;
    locator: string;
    chapterIndex: number;
    chapterTitle: string;
    pageNumber: number;
    totalPages: number;
  };
}

export interface BookmarkItem {
  id: string;
  book_id: string;
  book_title?: string;
  archive_no?: string;
  title: string;
  note: string;
  locator: string;
  chapter_index: number;
  percentage: number;
  excerpt: string;
  created_at: string;
  updated_at: string;
}

export type AnnotationStyle = 'highlight' | 'underline' | 'wavy' | 'strike' | 'strikethrough';

export interface AnnotationItem {
  id: string;
  book_id: string;
  book_title?: string;
  archive_no?: string;
  style: AnnotationStyle;
  color: string;
  locator: string;
  chapter_index: number;
  chapter_title?: string;
  selected_text: string;
  prefix?: string;
  suffix?: string;
  start_offset?: number | null;
  end_offset?: number | null;
  note: string;
  created_at: string;
  updated_at: string;
}

export interface NoteItem {
  id: string;
  book_id: string | null;
  book_title?: string;
  archive_no?: string;
  annotation_id: string | null;
  source: 'user' | 'ai' | 'highlight';
  title: string;
  content: string;
  locator: string;
  chapter_index: number;
  excerpt: string;
  created_at: string;
  updated_at: string;
}

export interface AiConfigItem {
  id: string;
  name: string;
  provider: string;
  base_url: string;
  model: string;
  has_key: boolean;
  key_hint: string;
  is_default: boolean;
  created_at: string;
  updated_at: string;
}

export interface StorageUsage {
  storageRoot: string;
  writable: boolean;
  lockedByEnv: boolean;
  diskTotalBytes: number | null;
  diskFreeBytes: number | null;
  libraryBytes: number;
  booksBytes: number;
  coversBytes: number;
  fontsBytes: number;
  backupsBytes: number;
  databaseBytes: number;
  bookCount: number;
  trashCount: number;
}

export interface WatcherStatus {
  enabled: boolean;
  running: boolean;
  inboxDir: string;
  queuedCount: number;
  activeCount: number;
  lastEventAt: string | null;
  lastImportedFile: string | null;
  lastError: string | null;
}

export interface StatisticsSummary {
  totalSeconds: number;
  booksReadCount: number;
  finishedBooksCount: number;
  sessionCount: number;
  daily: Array<{ day: string; seconds: number; minutes: number; books: number }>;
  weekly: Array<{ week: string; seconds: number; minutes: number; sessions: number }>;
  monthly: Array<{ month: string; seconds: number; minutes: number; books: number }>;
  leaderboard: Array<{
    id: string;
    archive_no: string;
    title: string;
    author: string;
    format: string;
    seconds: number;
    minutes: number;
    progress: number;
    last_session_at: string;
  }>;
}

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

export interface TtsProfileItem {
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

export interface TtsProfileDraft {
  id?: string;
  name: string;
  provider: TtsProviderType;
  adapterType: TtsAdapterType;
  endpointUrl: string;
  model: string;
  voice: string;
  format: string;
  apiKey?: string;
  reuseDeepSeekAiKey: boolean;
  extraBody?: Record<string, unknown>;
  customHeaders?: Record<string, string>;
  customBodyTemplate?: string;
  customResponsePath?: string;
}

export interface TtsPlaybackPrefs {
  engine: 'web-speech' | 'external';
  voiceId: string;
  rate: number;
  pitch: number;
  autoFollow: boolean;
}

export interface TtsStateResponse {
  profiles: TtsProfileItem[];
  preferences: TtsPlaybackPrefs;
  hasDeepSeekAiKey: boolean;
  deepSeekKeyHint: string;
}
