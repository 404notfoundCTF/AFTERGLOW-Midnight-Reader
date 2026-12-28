import type { ReaderAnimationSettings, ReaderStyleConfig } from '../../../types';

export type TurnDirection = 'next' | 'prev';
export type ReadingLayoutMode = 'single' | 'dual' | 'vertical';

export interface ThemePaperPalette {
  bg: string;
  surface: string;
  text: string;
  accent: string;
  border: string;
  isDark: boolean;
  /** 不透明的纸背颜色（随当前阅读主题协调，绝不透明穿透或纯黑死板） */
  backPaperBg: string;
  backPaperEdge: string;
}

export interface TransitionPerfSample {
  effect: ReaderAnimationSettings['effect'];
  mode: ReadingLayoutMode;
  direction: TurnDirection;
  durationMs: number;
  frames: number;
  avgFrameMs: number;
  maxFrameMs: number;
  fps: number;
  droppedFrames: number;
  timestamp: number;
}

export interface SnapshotCaptureSpec {
  container: HTMLElement;
  palette: ThemePaperPalette;
  mode: ReadingLayoutMode;
  isTextBook: boolean;
  isFoliate: boolean;
  isPdf: boolean;
  isComic: boolean;
  textScrollEl: HTMLElement | null;
  adapterHostEl: HTMLElement | null;
  comicHostEl: HTMLElement | null;
  foliateIframe: HTMLIFrameElement | null;
  foliateDoc: Document | null;
  dualGutterWidth: number;
  style: ReaderStyleConfig;
}

export interface IntraTextSlideSpec {
  contentEl: HTMLElement;
  scrollBefore: number;
  scrollAfter: number;
  applyTargetScroll: () => Promise<boolean>;
}

export interface TransitionRunRequest {
  direction: TurnDirection;
  mode: ReadingLayoutMode;
  settings: ReaderAnimationSettings;
  palette: ThemePaperPalette;
  overlayHost: HTMLElement;
  /** 翻页前在真实 DOM 上同步采集旧页面快照 */
  outgoingSnapshot: HTMLElement;
  /** 如果本次翻页支持零克隆同章文本横向快路径（classic smooth-slide），直接返回内部元素 */
  prepareIntraTextSlide?: () => IntraTextSlideSpec | null;
  /** 提交目标页：执行实际的页码 / 章节切换并返回是否成功移动 */
  commitTarget: () => Promise<boolean>;
  /** 可选：通知正文已就绪 */
  getIncomingRoot?: () => HTMLElement | null;
}

export interface TransitionRunResult {
  moved: boolean;
  cancelled: boolean;
  perf?: TransitionPerfSample;
}

declare global {
  interface Window {
    __MA_TRANSITION_PERF__?: TransitionPerfSample[];
  }
}
