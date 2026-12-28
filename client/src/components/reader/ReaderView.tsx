import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  BookOpen,
  Copy,
  History,
  Highlighter,
  Languages,
  List,
  Maximize2,
  Minimize2,
  Minus,
  NotebookPen,
  Pause,
  PenLine,
  Play,
  Search,
  Settings2,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import { api, withPinTokenQuery } from '../../services/api';
import { useArchiveStore } from '../../stores/archiveStore';
import type {
  AnnotationItem,
  BookmarkItem,
  NoteItem,
  ReaderAnimationSettings,
  ReaderManifest,
  ReaderStyleConfig,
  TtsProfileDraft,
  TtsProfileItem,
} from '../../types';
import { DEFAULT_READER_STYLE, READER_CHROME_PALETTE, resolveFontCss, resolveThemePalette } from '../../utils/readerTheme';
import { loadAnimationSettings, resetAnimationSettings, saveAnimationSettings } from '../../utils/pageTurnSettings';
import {
  HIGHLIGHTER_PRESETS,
  applyDomTextAnnotations,
  extractSelectionContextFromDom,
  hexToRgba,
  locateAnnotationInText,
  normalizeAnnotationStyle,
  normalizeHexColor,
  resolveAnnotationHexColor,
  segmentParagraphAnnotations,
  type ChapterAnnotationInterval,
} from '../../utils/annotationAnchor';
import {
  WheelTurnGate,
  encodeTextLocator,
  normalizeWheelDelta,
  parseTextLocator,
  type TextReaderPosition,
  type TextRestoreTarget,
} from '../../utils/readerNavigation';
import {
  clampNum,
  computeTextBookProgress,
  createInitialProgress,
  resolveTextRatioToTarget,
  type UnifiedReadingProgress,
} from '../../utils/readingProgress';
import { ReaderProgressBar } from './ReaderProgressBar';
import { TextContinuousStream, type TextJumpRequest } from './TextContinuousStream';
import { PdfZoomToolbar } from './PdfZoomToolbar';
import { defaultPdfZoomMode, normalizePdfMode, type PdfZoomMode } from '../../utils/pdfLayout';
import { FoliateAdapter } from '../../adapters/FoliateAdapter';
import { PdfAdapter } from '../../adapters/PdfAdapter';
import { ServerTextAdapter, renderSimpleMarkdown, sanitizeBookHtml } from '../../adapters/ServerTextAdapter';
import { ComicAdapter } from '../../adapters/ComicAdapter';
import type { ReaderLocationState, ReaderSearchHit, ReaderTocItem } from '../../adapters/ReaderAdapter';
import { ReaderStylePanel } from './ReaderStylePanel';
import { CanvasDoodleLayer } from './CanvasDoodleLayer';
import { BookNotesDrawer } from './BookNotesDrawer';
import { AiCompanionDrawer } from '../ai/AiCompanionDrawer';
import { TtsFloatingBar } from './TtsFloatingBar';
import { TtsConfigModal } from './TtsConfigModal';
import { TTSController, type TtsEngineKind, type TtsPlayState } from '../../utils/ttsController';
import { buildChunksFromBlocks, splitParagraphToChunks, type TtsChunk } from '../../utils/ttsTextChunker';
import { ReaderTransitionEngine } from './transitions/ReaderTransitionEngine';
import { buildThemePaperPalette } from './transitions/pageFlipGeometry';
import { captureOutgoingPageSnapshot } from './transitions/snapshotCapture';
import type { ReadingLayoutMode, TurnDirection } from './transitions/types';
import { useBrowserFullscreenTopInset } from '../../utils/browserFullscreen';

interface ReaderViewProps {
  bookId: string;
  initialLocator?: string | null;
  restartFromStart?: boolean;
  onExit: () => void;
}

export const ReaderView: React.FC<ReaderViewProps> = ({ bookId, initialLocator, restartFromStart = false, onExit }) => {
  const { notify, patchBookProgress } = useArchiveStore();
  const [manifest, setManifest] = useState<ReaderManifest | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [style, setStyle] = useState<ReaderStyleConfig>(DEFAULT_READER_STYLE);
  const [animationSettings, setAnimationSettings] = useState<ReaderAnimationSettings>(() => loadAnimationSettings());
  const [isNarrow, setIsNarrow] = useState(() => window.innerWidth < 960);
  /** 文本格式（TXT / MD / HTML）由 React 排版，页码与位置需要单独记录 */
  const isTextBook = Boolean(manifest && ['txt', 'md', 'html'].includes(manifest.format));
  const isSingleDocText = Boolean(manifest && (manifest.format === 'md' || manifest.format === 'html'));

  // Content state for server-driven formats (TXT, MD, HTML, Comic)
  const [chapterText, setChapterText] = useState('');
  const [chapterTitle, setChapterTitle] = useState('');
  const [chapterIndex, setChapterIndex] = useState(0);
  const [txtPage, setTxtPage] = useState(0);
  const [txtTotalPages, setTxtTotalPages] = useState(1);
  const [comicPages, setComicPages] = useState<Array<{ index: number; url: string; name: string }>>([]);
  const [comicIndex, setComicIndex] = useState(0);

  // Location & Unified Reading Progress (single source of truth)
  const [progress, setProgress] = useState<UnifiedReadingProgress>(() => createInitialProgress(bookId));
  const [location, setLocation] = useState<ReaderLocationState>({
    percentage: 0,
    locator: '',
    chapterIndex: 0,
    chapterTitle: '',
    pageNumber: 1,
    totalPages: 1,
  });
  const [historyStack, setHistoryStack] = useState<ReaderLocationState[]>([]);
  const [toc, setToc] = useState<ReaderTocItem[]>([]);

  // Panels / drawers
  const [tocOpen, setTocOpen] = useState(false);
  const [styleOpen, setStyleOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<ReaderSearchHit[]>([]);
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>([]);
  const [annotations, setAnnotations] = useState<AnnotationItem[]>([]);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [bookmarkPulse, setBookmarkPulse] = useState(false);
  const [highlighterMenuOpen, setHighlighterMenuOpen] = useState(false);
  const [customHighlightHex, setCustomHighlightHex] = useState('#D9B277');
  const [aiOpen, setAiOpen] = useState(false);
  const [pendingAiPrompt, setPendingAiPrompt] = useState<string | undefined>(undefined);
  const [doodleActive, setDoodleActive] = useState(false);
  const [focusMode, setFocusMode] = useState(false);

  // Reading aids
  const [autoTurn, setAutoTurn] = useState(false);
  /** 自动翻页配置浮层是否展开（收起后仍继续自动翻页） */
  const [autoTurnPanelOpen, setAutoTurnPanelOpen] = useState(false);
  const [rulerY, setRulerY] = useState<number | null>(null);
  const [selectionState, setSelectionState] = useState<{
    text: string;
    locator: string;
    chapterIndex: number;
    chapterTitle: string;
    paraIndex?: number | null;
    prefix: string;
    suffix: string;
    startOffset: number | null;
    endOffset: number | null;
    x: number;
    y: number;
  } | null>(null);
  const [noteInputOpen, setNoteInputOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');

  // Smart TTS state (Web Speech + Multi-Provider External TTS)
  const [ttsOpen, setTtsOpen] = useState(false);
  const [ttsConfigOpen, setTtsConfigOpen] = useState(false);
  const [ttsSupported] = useState(() => typeof window !== 'undefined' && 'speechSynthesis' in window);
  const [ttsVoices, setTtsVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [ttsProfiles, setTtsProfiles] = useState<TtsProfileItem[]>([]);
  const [ttsDeepSeekInfo, setTtsDeepSeekInfo] = useState({ hasKey: false, hint: '' });
  const [ttsEngine, setTtsEngine] = useState<TtsEngineKind>('web-speech');
  const [ttsVoiceId, setTtsVoiceId] = useState('');
  const [ttsRate, setTtsRate] = useState(1.0);
  const [ttsPitch, setTtsPitch] = useState(1.0);
  const [ttsAutoFollow, setTtsAutoFollow] = useState(true);
  const [ttsPlayState, setTtsPlayState] = useState<TtsPlayState>('idle');
  const [ttsErrorMsg, setTtsErrorMsg] = useState<string | null>(null);
  const [ttsActiveAnchor, setTtsActiveAnchor] = useState<{
    chapterIndex: number;
    paraIndex: number;
    startInPara?: number;
    endInPara?: number;
  } | null>(null);
  const [ttsOffViewport, setTtsOffViewport] = useState(false);
  const [pdfZoomUi, setPdfZoomUi] = useState<{ zoomMode: PdfZoomMode; effectiveScale: number }>({
    zoomMode: 'fit-page',
    effectiveScale: 1,
  });
  const [textJumpReq, setTextJumpReq] = useState<TextJumpRequest | null>(null);
  /** 当前 PDF 页的文字（来自 pdf.js getTextContent），供 AI 伴读做上下文 */
  const [pdfPageText, setPdfPageText] = useState('');
  /** 浏览器 F11 全屏时，顶部隐藏的浏览器栏会吞点击：让出一段安全区并把工具条挪进去 */
  const browserFullscreenTopInset = useBrowserFullscreenTopInset();

  // Refs for adapters & DOM containers
  const adapterHostRef = useRef<HTMLDivElement | null>(null);
  const textScrollRef = useRef<HTMLDivElement | null>(null);
  const textInnerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const transitionOverlayRef = useRef<HTMLDivElement | null>(null);
  const comicHostRef = useRef<HTMLDivElement | null>(null);
  const foliateRef = useRef<FoliateAdapter | null>(null);
  const pdfRef = useRef<PdfAdapter | null>(null);
  const serverTextRef = useRef<ServerTextAdapter | null>(null);
  const comicRef = useRef<ComicAdapter | null>(null);
  const rootStageRef = useRef<HTMLDivElement | null>(null);
  const transitionEngineRef = useRef<ReaderTransitionEngine | null>(null);
  const textMetricsRef = useRef<{ stride: number; total: number }>({ stride: 800, total: 1 });
  const suppressScrollSyncRef = useRef(false);
  const adjacentChapterCacheRef = useRef<Map<number, { title: string; content: string }>>(new Map());
  const charsPerPageCacheRef = useRef<{ sig: string; value: number } | null>(null);
  const textJumpSeqRef = useRef(0);
  const styleSaveReadyRef = useRef(false);
  const streamInitRef = useRef<{ chapterIndex: number; ratio: number; content: string; title: string }>({
    chapterIndex: 0,
    ratio: 0,
    content: '',
    title: '',
  });

  // 阅读位置 / 翻页控制 / 防竞态 ref
  const latestLocationRef = useRef<ReaderLocationState | null>(null);
  const progressReadyRef = useRef(false);
  const isSeekingRef = useRef(false);
  const bookTokenRef = useRef(0);
  const seekSeqRef = useRef(0);
  const hasNavigatedRef = useRef(false);
  const initGuardRef = useRef<{ until: number; minPercentage: number } | null>(null);
  const textPosRef = useRef<TextReaderPosition>({ chapterIndex: 0, page: 0, ratio: 0 });
  const pendingTextRestoreRef = useRef<TextRestoreTarget | null>(null);
  const chapterRef = useRef({ index: 0, title: '' });
  const chapterTextRef = useRef('');
  const manifestRef = useRef<ReaderManifest | null>(null);
  const isSingleDocTextRef = useRef(false);
  const wheelGateRef = useRef(new WheelTurnGate(56, 350));
  const autoTurnBusyRef = useRef(false);
  const autoTurnRef = useRef(false);
  const styleRef = useRef<ReaderStyleConfig>(style);
  const isNarrowRef = useRef(isNarrow);
  const handleNextRef = useRef<() => Promise<boolean>>(async () => false);
  const handlePrevRef = useRef<() => Promise<boolean>>(async () => false);

  // Smart TTS orchestration refs (avoid stale closures in audio/speech callbacks)
  const ttsControllerRef = useRef<TTSController | null>(null);
  const ttsAutoFollowRef = useRef(ttsAutoFollow);
  const ttsManualBrowsingRef = useRef(false);
  const ttsProgrammaticTurnRef = useRef(false);
  const ttsModeRef = useRef<'txt' | 'foliate' | 'pdf' | null>(null);
  const ttsChapterRef = useRef<number>(0);
  const ttsPausedAnchorRef = useRef<{ chapterIndex: number; paraIndex: number; mode: 'txt' | 'foliate' | 'pdf' } | null>(null);
  const ttsActiveAnchorRef = useRef<{ chapterIndex: number; paraIndex: number; startInPara?: number; endInPara?: number } | null>(null);
  const ttsPlayStateRef = useRef<TtsPlayState>('idle');

  useEffect(() => {
    ttsAutoFollowRef.current = ttsAutoFollow;
  }, [ttsAutoFollow]);

  useEffect(() => {
    ttsPlayStateRef.current = ttsPlayState;
  }, [ttsPlayState]);

  useEffect(() => {
    ttsActiveAnchorRef.current = ttsActiveAnchor;
  }, [ttsActiveAnchor]);

  useEffect(() => {
    chapterTextRef.current = chapterText;
  }, [chapterText]);

  useEffect(() => {
    manifestRef.current = manifest;
    isSingleDocTextRef.current = Boolean(manifest && (manifest.format === 'md' || manifest.format === 'html'));
  }, [manifest]);

  useEffect(() => {
    autoTurnRef.current = autoTurn;
    if (!autoTurn) setAutoTurnPanelOpen(false);
  }, [autoTurn]);

  useEffect(() => {
    styleRef.current = style;
    isNarrowRef.current = isNarrow;
  }, [style, isNarrow]);

  /** 用户手动改过排版后，晚到的「已保存样式」不再覆盖用户的选择 */
  const styleDirtyRef = useRef(false);
  const updateStyle = useCallback((next: React.SetStateAction<ReaderStyleConfig>) => {
    styleDirtyRef.current = true;
    setStyle((prev) => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      if (manifestRef.current?.format === 'pdf' && resolved.mode !== prev.mode) {
        const nextPdfMode = normalizePdfMode(resolved.mode, isNarrowRef.current);
        return {
          ...resolved,
          mode: nextPdfMode,
          pdfZoomMode: defaultPdfZoomMode(nextPdfMode),
        };
      }
      return resolved;
    });
  }, []);

  const updateAnimationSettings = useCallback((next: ReaderAnimationSettings) => {
    setAnimationSettings(next);
    saveAnimationSettings(next);
    transitionEngineRef.current?.updateSettings(next);
  }, []);

  const resetAnimationDefaults = useCallback(() => {
    const defaults = resetAnimationSettings();
    setAnimationSettings(defaults);
    transitionEngineRef.current?.updateSettings(defaults);
    notify('info', '已恢复默认翻页设置');
  }, [notify]);

  // Custom shortcuts (configurable via localStorage)
  const [focusKey, setFocusKey] = useState(() => localStorage.getItem('ma_shortcut_focus') || 'Tab');
  const [shortcutModalOpen, setShortcutModalOpen] = useState(false);

  // Resize listener for narrow-screen dual-column downgrade
  useEffect(() => {
    const onResize = () => setIsNarrow(window.innerWidth < 960);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Load custom fonts & auto-persist reading mode / PDF zoom preference per book
  useEffect(() => {
    api
      .listFonts()
      .then((fonts) => {
        for (const f of fonts) {
          const face = new FontFace(f.family, `url(${f.url})`);
          face.load().then((loaded) => document.fonts.add(loaded)).catch(() => undefined);
        }
      })
      .catch(() => undefined);
  }, [bookId]);

  useEffect(() => {
    if (!styleSaveReadyRef.current || !styleDirtyRef.current || loading || !manifest) return;
    const t = window.setTimeout(() => {
      void api.saveReaderStyle(style, bookId).catch(() => undefined);
    }, 380);
    return () => window.clearTimeout(t);
  }, [bookId, loading, manifest, style]);

  const refreshKnowledge = useCallback(async () => {
    const [bms, anns, nts] = await Promise.all([
      api.listBookmarks(bookId),
      api.listAnnotations(bookId),
      api.listNotes({ bookId }),
    ]);
    setBookmarks(bms);
    setAnnotations(anns);
    setNotes(nts);
  }, [bookId]);

  useEffect(() => {
    foliateRef.current?.setAnnotations(annotations);
  }, [annotations, loading]);

  // ── 阅读进度持久化 ────────────────────────────────────────────
  const saveTimerRef = useRef<number | null>(null);

  const persistProgress = useCallback(
    (loc: ReaderLocationState) => {
      if (!loc.locator) return;
      void api
        .saveProgress(bookId, {
          percentage: clampNum(loc.percentage, 0, 100),
          locator: loc.locator,
          chapterIndex: Math.max(0, loc.chapterIndex || 0),
          chapterTitle: loc.chapterTitle || '',
          pageNumber: Math.max(1, loc.pageNumber || 1),
          totalPages: Math.max(1, loc.totalPages || 1),
        })
        .then((updated) => {
          if (updated) patchBookProgress(bookId, updated);
        })
        .catch(() => undefined);
    },
    [bookId, patchBookProgress],
  );

  const commitUnifiedLocation = useCallback((loc: ReaderLocationState, markReady = false) => {
    const pct = clampNum(loc.percentage, 0, 100);
    const totalPages = Math.max(1, loc.totalPages || 1);
    const pageNumber = clampNum(loc.pageNumber || 1, 1, totalPages);
    const normalized: ReaderLocationState = {
      ...loc,
      percentage: pct,
      pageNumber,
      totalPages,
    };
    setLocation(normalized);
    setProgress({
      bookId,
      chapterIndex: Math.max(0, normalized.chapterIndex || 0),
      chapterTitle: normalized.chapterTitle || '',
      currentPage: pageNumber,
      totalPages,
      currentLocation: normalized.locator || '',
      progressRatio: pct / 100,
      progressPercent: pct,
      isProgressReady: markReady || progressReadyRef.current,
      isSeeking: isSeekingRef.current,
    });
    return normalized;
  }, [bookId]);

  const scheduleSaveProgress = useCallback(
    (loc: ReaderLocationState, options?: { forcePersist?: boolean; skipPersist?: boolean }) => {
      // 拖动预览期间拒绝后台异步 relocate 覆盖状态
      if (isSeekingRef.current && !options?.forcePersist) return;
      const normalized = commitUnifiedLocation(loc);
      // foliate 打开瞬间的 relocate 还停在开头时不落盘，避免冲掉上次的阅读位置
      const guard = initGuardRef.current;
      if (guard && Date.now() < guard.until && normalized.percentage + 0.5 < guard.minPercentage) return;
      if (!progressReadyRef.current || options?.skipPersist) return;
      if (!hasNavigatedRef.current && normalized.percentage <= 0 && !options?.forcePersist) return;
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      if (options?.forcePersist) {
        saveTimerRef.current = null;
        persistProgress(normalized);
        return;
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        persistProgress(normalized);
      }, 400);
    },
    [commitUnifiedLocation, persistProgress],
  );

  /** 立即落盘：退出阅读器 / 切换标签页 / 关闭窗口时，不丢「最后一秒」的位置 */
  const flushProgress = useCallback(() => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const loc = latestLocationRef.current;
    if (!progressReadyRef.current || !loc || isSeekingRef.current) return;
    if (!hasNavigatedRef.current && loc.percentage <= 0) return;
    persistProgress(loc);
  }, [persistProgress]);

  useEffect(() => {
    latestLocationRef.current = location;
  }, [location]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushProgress();
    };
    const onPageHide = () => flushProgress();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onPageHide);
      flushProgress();
    };
  }, [flushProgress]);

  // 全屏阅读器打开时锁住背后的页面滚动：避免页面滚动条露在全屏遮罩右侧（那 10px 不可点击）
  useEffect(() => {
    const html = document.documentElement;
    const prevOverflow = html.style.overflow;
    const prevPaddingRight = html.style.paddingRight;
    const scrollbarWidth = window.innerWidth - html.clientWidth;
    html.style.overflow = 'hidden';
    if (scrollbarWidth > 0) html.style.paddingRight = `${scrollbarWidth}px`;
    return () => {
      html.style.overflow = prevOverflow;
      html.style.paddingRight = prevPaddingRight;
    };
  }, []);

  // Real active reading session tracker (excludes hidden tab & idle > 60s)
  const sessionIdRef = useRef(`sess-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  const sessionStartIsoRef = useRef(new Date().toISOString());
  const activeSecondsRef = useRef(0);
  const lastActivityRef = useRef(Date.now());
  const startPctRef = useRef<number | null>(null);
  const latestPctRef = useRef(0);

  useEffect(() => {
    latestPctRef.current = location.percentage;
    if (startPctRef.current === null && location.percentage >= 0) {
      startPctRef.current = location.percentage;
    }
  }, [location.percentage]);

  useEffect(() => {
    const markActivity = () => {
      lastActivityRef.current = Date.now();
    };
    window.addEventListener('mousemove', markActivity);
    window.addEventListener('keydown', markActivity);
    window.addEventListener('wheel', markActivity);

    const flush = () => {
      if (activeSecondsRef.current <= 0) return;
      api
        .recordReadingSession({
          id: sessionIdRef.current,
          bookId,
          startedAt: sessionStartIsoRef.current,
          endedAt: new Date().toISOString(),
          activeSeconds: activeSecondsRef.current,
          startPercentage: startPctRef.current ?? 0,
          endPercentage: latestPctRef.current,
        })
        .catch(() => undefined);
    };

    const tick = window.setInterval(() => {
      const visible = document.visibilityState === 'visible';
      const activeRecently = Date.now() - lastActivityRef.current < 60_000;
      if (visible && (activeRecently || ttsPlayState === 'playing' || autoTurn)) {
        activeSecondsRef.current += 1;
        if (activeSecondsRef.current % 15 === 0) flush();
      }
    }, 1000);

    return () => {
      window.clearInterval(tick);
      window.removeEventListener('mousemove', markActivity);
      window.removeEventListener('keydown', markActivity);
      window.removeEventListener('wheel', markActivity);
      flush();
    };
  }, [autoTurn, bookId, ttsPlayState]);

  /** 滚轮翻页：分页 / 竖排 / 漫画模式下，一格滚轮 = 一页 */
  const turnByWheel = useCallback((deltaX: number, deltaY: number, deltaMode = 0) => {
    const dx = normalizeWheelDelta(deltaX, deltaMode);
    const dy = normalizeWheelDelta(deltaY, deltaMode);
    const dir = wheelGateRef.current.push(dx, dy, performance.now());
    if (dir === 0) return;
    if (autoTurnRef.current) setAutoTurn(false);
    void (dir > 0 ? handleNextRef.current() : handlePrevRef.current());
  }, []);

  // Open appropriate ReaderAdapter based on format
  useEffect(() => {
    let cancelled = false;
    const myBookToken = ++bookTokenRef.current;
    seekSeqRef.current += 1;
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }

    // 切书彻底清空上一本书的所有瞬态与进度缓存
    setLoading(true);
    setLoadError('');
    progressReadyRef.current = false;
    isSeekingRef.current = false;
    hasNavigatedRef.current = Boolean(initialLocator);
    initGuardRef.current = null;
    pendingTextRestoreRef.current = null;
    adjacentChapterCacheRef.current.clear();
    styleDirtyRef.current = false;
    styleSaveReadyRef.current = false;
    setTextJumpReq(null);
    textPosRef.current = { chapterIndex: 0, page: 0, ratio: 0 };
    chapterRef.current = { index: 0, title: '' };
    setManifest(null);
    setChapterText('');
    setChapterTitle('');
    setChapterIndex(0);
    setTxtPage(0);
    setTxtTotalPages(1);
    setComicPages([]);
    setComicIndex(0);
    setHistoryStack([]);
    setToc([]);
    setSelectionState(null);
    commitUnifiedLocation(
      { percentage: 0, locator: '', chapterIndex: 0, chapterTitle: '', pageNumber: 1, totalPages: 1 },
      false,
    );

    const init = async () => {
      try {
        const [m, styleRes] = await Promise.all([
          api.getReaderManifest(bookId),
          api.getBookReaderStyle(bookId).catch(() => null),
        ]);
        if (cancelled || bookTokenRef.current !== myBookToken) return;

        let effectiveStyle: ReaderStyleConfig = styleDirtyRef.current
          ? styleRef.current
          : { ...DEFAULT_READER_STYLE, ...(styleRes?.effective || {}) };
        if (m.format === 'pdf') {
          const pdfMode = normalizePdfMode(effectiveStyle.mode, isNarrowRef.current);
          effectiveStyle = {
            ...effectiveStyle,
            mode: pdfMode,
            pdfZoomMode: effectiveStyle.pdfZoomMode ?? defaultPdfZoomMode(pdfMode),
            pdfZoomScale: effectiveStyle.pdfZoomScale ?? 1,
          };
        }
        styleRef.current = effectiveStyle;
        setStyle(effectiveStyle);
        styleSaveReadyRef.current = true;

        setManifest(m);
        manifestRef.current = m;
        isSingleDocTextRef.current = m.format === 'md' || m.format === 'html';
        await refreshKnowledge();
        if (cancelled || bookTokenRef.current !== myBookToken) return;

        const isRestart = Boolean(restartFromStart && !initialLocator);
        const startLocator =
          initialLocator ||
          (isRestart
            ? ['txt', 'md', 'html'].includes(m.format)
              ? 'ch:0|page:0|ratio:0'
              : m.format === 'pdf'
                ? 'page:1'
                : m.format === 'cbz' || m.format === 'cbr'
                  ? 'comic:0'
                  : 'frac:0'
            : m.progress.locator);
        const storedPercentage = isRestart ? 0 : Math.max(0, Math.min(100, m.progress.percentage || 0));
        if (!isRestart && (startLocator || storedPercentage > 0)) hasNavigatedRef.current = true;
        const isFoliateFormat = ['epub', 'mobi', 'azw3', 'fb2'].includes(m.format);
        // 只有 foliate 会在恢复前先抛出一次「第 0 页」的 relocate，其余格式定位是确定性的
        initGuardRef.current =
          isFoliateFormat && storedPercentage > 1
            ? { until: Date.now() + 2500, minPercentage: storedPercentage - 0.5 }
            : null;

        if (isFoliateFormat) {
          const adapter = new FoliateAdapter({
            onRelocate: (loc) => {
              if (cancelled || bookTokenRef.current !== myBookToken) return;
              scheduleSaveProgress(loc);
            },
            onWheel: turnByWheel,
            onSelection: (sel) => {
              setHighlighterMenuOpen(false);
              setSelectionState({
                text: sel.text,
                locator: sel.locator,
                chapterIndex: sel.chapterIndex,
                chapterTitle: sel.chapterTitle,
                prefix: sel.prefix,
                suffix: sel.suffix,
                startOffset: sel.startOffset,
                endOffset: sel.endOffset,
                x: Math.max(20, Math.min(window.innerWidth - 400, sel.rect.left)),
                y: Math.max(64, sel.rect.top - 52),
              });
            },
          });
          foliateRef.current = adapter;
          // 先记下样式（render 会在首个章节排版前套用，竖排依赖这一点）
          adapter.applyStyle(styleRef.current, isNarrowRef.current);
          await adapter.open({ bookId, fileUrl: m.fileUrl, format: m.format, initialLocator: startLocator });
          if (cancelled || bookTokenRef.current !== myBookToken) return;
          if (adapterHostRef.current) await adapter.render(adapterHostRef.current);
          if (cancelled || bookTokenRef.current !== myBookToken) return;
          adapter.applyStyle(styleRef.current, isNarrowRef.current);
          verticalRef.current = styleRef.current.mode === 'vertical';
          setToc(await adapter.getTOC());
          let loc = await adapter.getProgress();
          // CFI 恢复失败（落回正文开头）时用全书比例再兜底一次
          if (startLocator && storedPercentage > 2 && loc.percentage + 2 < storedPercentage) {
            await adapter.setProgress(storedPercentage).catch(() => undefined);
            loc = await adapter.getProgress();
          }
          if (!cancelled && bookTokenRef.current === myBookToken) {
            progressReadyRef.current = true;
            commitUnifiedLocation(loc, true);
          }
        } else if (m.format === 'pdf') {
          const pdfMode = normalizePdfMode(styleRef.current.mode, isNarrowRef.current);
          const initialZoomMode = styleRef.current.pdfZoomMode ?? defaultPdfZoomMode(pdfMode);
          const initialCustomScale = styleRef.current.pdfZoomScale ?? 1;
          const adapter = new PdfAdapter(
            (loc) => {
              if (cancelled || bookTokenRef.current !== myBookToken) return;
              scheduleSaveProgress(loc);
            },
            (z) => {
              if (cancelled || bookTokenRef.current !== myBookToken) return;
              setPdfZoomUi({ zoomMode: z.zoomMode, effectiveScale: z.effectiveScale });
              if (z.isPreview) return;
              const cur = styleRef.current;
              if (
                cur.pdfZoomMode !== z.zoomMode ||
                (z.zoomMode === 'custom' && Math.abs((cur.pdfZoomScale ?? 1) - z.customScale) > 0.005)
              ) {
                styleDirtyRef.current = true;
                const nextS = {
                  ...cur,
                  pdfZoomMode: z.zoomMode,
                  pdfZoomScale: z.customScale,
                };
                styleRef.current = nextS;
                setStyle(nextS);
              }
            },
          );
          pdfRef.current = adapter;
          await adapter.open({ bookId, fileUrl: m.fileUrl, format: m.format, initialLocator: startLocator });
          if (cancelled || bookTokenRef.current !== myBookToken) return;
          await adapter.setViewConfig({
            mode: pdfMode,
            zoomMode: initialZoomMode,
            customScale: initialCustomScale,
            coverAlone: Boolean(styleRef.current.pdfCoverAlone),
          });
          if (adapterHostRef.current) await adapter.render(adapterHostRef.current);
          if (cancelled || bookTokenRef.current !== myBookToken) return;
          setPdfZoomUi({
            zoomMode: adapter.getZoomState().zoomMode,
            effectiveScale: adapter.getZoomState().effectiveScale,
          });
          setToc(await adapter.getTOC());
          progressReadyRef.current = true;
          commitUnifiedLocation(await adapter.getProgress(), true);
        } else if (m.format === 'cbz' || m.format === 'cbr') {
          const adapter = new ComicAdapter();
          comicRef.current = adapter;
          await adapter.open({ bookId, fileUrl: m.fileUrl, format: m.format, initialLocator: startLocator });
          if (cancelled || bookTokenRef.current !== myBookToken) return;
          setComicPages(adapter.getPages());
          setComicIndex(adapter.getCurrentIndex());
          setToc(await adapter.getTOC());
          progressReadyRef.current = true;
          commitUnifiedLocation(await adapter.getProgress(), true);
          setStyle((prev) =>
            prev.mode === 'comic-single' || prev.mode === 'comic-dual' || prev.mode === 'scroll'
              ? prev
              : { ...prev, mode: 'comic-single' },
          );
        } else {
          // TXT, MD, HTML：先加载章节与解析恢复位置，等首帧排版完成计算真实页数后再允许落盘
          const adapter = new ServerTextAdapter();
          serverTextRef.current = adapter;
          await adapter.open({ bookId, fileUrl: m.fileUrl, format: m.format, initialLocator: startLocator });
          if (cancelled || bookTokenRef.current !== myBookToken) return;
          const loc = await adapter.getProgress();
          const restored = startLocator?.startsWith('ch:')
            ? parseTextLocator(startLocator)
            : { chapterIndex: loc.chapterIndex, page: 0, ratio: 0 };
          textPosRef.current = { chapterIndex: loc.chapterIndex, page: restored.page, ratio: restored.ratio };
          pendingTextRestoreRef.current = { page: restored.page, ratio: restored.ratio };
          chapterRef.current = { index: loc.chapterIndex, title: loc.chapterTitle };
          const content = String(await adapter.getContents());
          chapterTextRef.current = content;
          streamInitRef.current = {
            chapterIndex: loc.chapterIndex,
            ratio: restored.ratio,
            content,
            title: loc.chapterTitle,
          };
          setChapterIndex(loc.chapterIndex);
          setChapterTitle(loc.chapterTitle);
          setChapterText(content);
          setToc(await adapter.getTOC());
          commitUnifiedLocation(loc, false);
        }
      } catch (err) {
        if (!cancelled && bookTokenRef.current === myBookToken) {
          setLoadError(err instanceof Error ? err.message : '打开书籍失败');
        }
      } finally {
        if (!cancelled && bookTokenRef.current === myBookToken) setLoading(false);
      }
    };

    void init();

    return () => {
      cancelled = true;
      void foliateRef.current?.destroy();
      void pdfRef.current?.destroy();
      void serverTextRef.current?.destroy();
      void comicRef.current?.destroy();
      foliateRef.current = null;
      pdfRef.current = null;
      serverTextRef.current = null;
      comicRef.current = null;
      ttsControllerRef.current?.stop();
    };
  }, [bookId, commitUnifiedLocation, initialLocator, refreshKnowledge, restartFromStart, scheduleSaveProgress, turnByWheel]);

  // Apply style dynamically to foliate-js & PDF dual view
  const verticalRef = useRef(DEFAULT_READER_STYLE.mode === 'vertical');
  useEffect(() => {
    const adapter = foliateRef.current;
    if (!adapter) return;
    const isVertical = style.mode === 'vertical';
    if (isVertical !== verticalRef.current) {
      verticalRef.current = isVertical;
      // 勿对即将销毁的旧 paginator 调用 applyStyle（其内部异步 rAF / fonts.ready 会访问已置空的 #view）
      adapter.setPendingStyle(style, isNarrow);
      const locator = latestLocationRef.current?.locator || '';
      const t = window.setTimeout(() => {
        if (foliateRef.current === adapter) {
          void adapter.reloadAt(locator).catch(() => undefined);
        }
      }, 48);
      return () => window.clearTimeout(t);
    }
    adapter.applyStyle(style, isNarrow);
  }, [style, isNarrow]);

  // Sync PDF view configuration (single / dual / scroll + zoom mode + cover pairing) & refit on panel resize
  useEffect(() => {
    const adapter = pdfRef.current;
    if (!adapter || manifest?.format !== 'pdf') return;
    const pdfMode = normalizePdfMode(style.mode, isNarrow);
    const zoomMode = style.pdfZoomMode ?? defaultPdfZoomMode(pdfMode);
    void adapter.setViewConfig({
      mode: pdfMode,
      zoomMode,
      customScale: style.pdfZoomScale ?? 1,
      coverAlone: Boolean(style.pdfCoverAlone),
    });
  }, [isNarrow, manifest?.format, style.mode, style.pdfCoverAlone, style.pdfZoomMode, style.pdfZoomScale]);

  useEffect(() => {
    if (manifest?.format !== 'pdf') return;
    pdfRef.current?.requestRefit();
  }, [aiOpen, bookmarksOpen, focusMode, manifest?.format, notesOpen, searchOpen, styleOpen, tocOpen]);

  // Recompute & cache paginated TXT metrics when chapter text / style / container size changes
  const computeTxtPages = useCallback(() => {
    const el = textScrollRef.current;
    if (!el || style.mode === 'scroll') {
      textMetricsRef.current = { stride: 800, total: 1 };
      setTxtPage(0);
      setTxtTotalPages(1);
      return;
    }
    const metrics = textPageMetrics(el, style.mode, style.marginX);
    textMetricsRef.current = metrics;
    setTxtTotalPages(metrics.total);
  }, [style.marginX, style.mode]);

  useEffect(() => {
    const t = window.setTimeout(computeTxtPages, 60);
    return () => window.clearTimeout(t);
  }, [chapterText, style, isNarrow, computeTxtPages]);

  // 监听视口尺寸变化，实时刷新分页步进缓存（避免滚轮/滚动监听里高频调用 getComputedStyle）
  useEffect(() => {
    const el = textScrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      computeTxtPages();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [computeTxtPages, loading]);

  // 后台安静预取相邻章节（仅分页模式：连续滚动由 TextContinuousStream 自行窗口化加载）
  useEffect(() => {
    const srv = serverTextRef.current;
    if (!srv || !isTextBook || (!isSingleDocText && style.mode === 'scroll')) return;
    const totalCh = manifest?.chapters.length || 0;
    const targets = [chapterIndex + 1, chapterIndex - 1].filter(
      (idx) => idx >= 0 && idx < totalCh && !adjacentChapterCacheRef.current.has(idx),
    );
    if (targets.length === 0) return;
    let cancelled = false;
    const t = window.setTimeout(() => {
      for (const idx of targets) {
        void srv
          .loadChapter(idx)
          .then((res) => {
            if (!cancelled) adjacentChapterCacheRef.current.set(idx, res);
          })
          .catch(() => undefined);
      }
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [chapterIndex, isSingleDocText, isTextBook, manifest?.chapters.length, style.mode]);

  // ── 文本格式的章内位置与统一全书百分比同步 ────────────────────────
  const saveTextLocation = useCallback(
    (
      chapterIndexValue: number,
      chapterTitleValue: string,
      pos: TextReaderPosition,
      chapterTotalPages: number,
      saveOpts?: { forcePersist?: boolean; skipPersist?: boolean },
    ) => {
      const m = manifestRef.current;
      const chapters = m?.chapters ?? [];
      const scrolled = styleRef.current.mode === 'scroll';
      const curChars = chapterTextRef.current.length;
      const densitySig = `${bookId}|${styleRef.current.mode}|${styleRef.current.fontSize}|${styleRef.current.lineHeight}|${styleRef.current.marginX}|${styleRef.current.marginY}|${styleRef.current.maxWidth}|${isNarrowRef.current}`;
      if (chapterTotalPages >= 2 && curChars > 200) {
        charsPerPageCacheRef.current = {
          sig: densitySig,
          value: clampNum(Math.round(curChars / Math.max(1, chapterTotalPages - 0.3)), 400, 6000),
        };
      }
      const scroller = textScrollRef.current;
      const vw = Math.max(320, (scroller?.clientWidth || 1000) - styleRef.current.marginX * 2);
      const vh = Math.max(240, (scroller?.clientHeight || 720) - styleRef.current.marginY * 2);
      const fs = Math.max(12, styleRef.current.fontSize);
      const lh = Math.max(1.2, styleRef.current.lineHeight);
      const viewportEst = clampNum(Math.round((vw * vh) / (fs * fs * lh * 1.15)), 500, 4500);
      const fallbackCharsPerPage =
        charsPerPageCacheRef.current?.sig === densitySig ? charsPerPageCacheRef.current.value : viewportEst;

      const computed = computeTextBookProgress({
        chapters,
        chapterIndex: chapterIndexValue,
        page: pos.page,
        chapterTotalPages,
        scrollRatio: pos.ratio,
        isScrollMode: scrolled,
        currentChapterChars: curChars,
        fallbackCharsPerPage,
        singleDocumentFlow: isSingleDocTextRef.current,
      });
      // 保留精确章内归一化偏移：切模式/改字号时绝不清零 ratio
      textPosRef.current = {
        chapterIndex: chapterIndexValue,
        page: pos.page,
        ratio: computed.inChapterRatio,
      };
      scheduleSaveProgress(
        {
          percentage: computed.progressPercent,
          locator: encodeTextLocator(chapterIndexValue, pos.page, computed.inChapterRatio),
          chapterIndex: chapterIndexValue,
          chapterTitle: chapterTitleValue,
          pageNumber: computed.currentPage,
          totalPages: computed.totalPages,
        },
        saveOpts,
      );
    },
    [scheduleSaveProgress],
  );

  /** 用缓存测量结果计算并保存文本格式的精确位置 */
  const scheduleTextSave = useCallback(
    (explicitTotalPages?: number, saveOpts?: { forcePersist?: boolean; skipPersist?: boolean }) => {
      const { index, title } = chapterRef.current;
      const el = textScrollRef.current;
      const totalPages =
        explicitTotalPages ??
        (styleRef.current.mode === 'scroll' || !el ? 1 : textMetricsRef.current.total);
      saveTextLocation(index, title, textPosRef.current, totalPages, saveOpts);
    },
    [saveTextLocation],
  );

  useEffect(() => {
    chapterRef.current = { index: chapterIndex, title: chapterTitle };
  }, [chapterIndex, chapterTitle]);

  /** 把保存的章内位置应用到当前排版上，同时保留精确比例 */
  const applyTextPosition = useCallback((el: HTMLElement, target: TextRestoreTarget, instant = true) => {
    const mode = styleRef.current.mode;
    if (mode === 'scroll') {
      const max = Math.max(0, el.scrollHeight - el.clientHeight);
      const ratio = target.end ? 1 : clampNum(target.ratio ?? 0, 0, 1);
      el.scrollTop = Math.round(ratio * max);
      textPosRef.current = { chapterIndex: chapterRef.current.index, page: 0, ratio };
      textMetricsRef.current = { stride: Math.max(320, el.clientHeight || 800), total: 1 };
      setTxtTotalPages(1);
      setTxtPage(0);
      return;
    }
    const metrics = textPageMetrics(el, mode, styleRef.current.marginX);
    textMetricsRef.current = metrics;
    const totalPages = metrics.total;
    setTxtTotalPages(totalPages);

    let page = 0;
    if (target.end) {
      page = Math.max(0, totalPages - 1);
    } else if (typeof target.ratio === 'number' && target.ratio >= 0.999) {
      page = Math.max(0, totalPages - 1);
    } else if (typeof target.ratio === 'number' && target.ratio > 0) {
      page = Math.min(totalPages - 1, Math.max(0, Math.round(target.ratio * totalPages)));
    } else if (typeof target.page === 'number' && target.page > 0) {
      page = Math.min(totalPages - 1, Math.max(0, target.page));
    }

    suppressScrollSyncRef.current = true;
    horizontalPageScroll(el, page, metrics.stride, instant);
    requestAnimationFrame(() => {
      suppressScrollSyncRef.current = false;
    });
    const exactRatio =
      page >= totalPages - 1 && totalPages > 1 ? (target.end ? 1 : page / totalPages) : totalPages > 1 ? page / totalPages : 0;
    textPosRef.current = { chapterIndex: chapterRef.current.index, page, ratio: exactRatio };
    setTxtPage(page);
  }, []);

  // 监测排版属性变更（单双栏/竖排/字体/字号/行高/边距/窗口宽），在重新测量前锁定当前章内比例
  const layoutSig = `${style.mode}|${style.fontSize}|${style.fontWeight}|${style.lineHeight}|${style.paragraphSpacing}|${style.firstLineIndent}|${style.marginX}|${style.marginY}|${style.maxWidth}|${isNarrow}`;
  const prevLayoutSigRef = useRef(layoutSig);
  useEffect(() => {
    if (prevLayoutSigRef.current === layoutSig) return;
    prevLayoutSigRef.current = layoutSig;
    if (!isTextBook || loading) return;
    if (!pendingTextRestoreRef.current) {
      const pos = textPosRef.current;
      pendingTextRestoreRef.current = { page: pos.page, ratio: pos.ratio };
    }
  }, [isTextBook, layoutSig, loading]);

  // 重新计算文本分页并在首帧应用恢复位置（无闪烁跳动，且首次测量完成后再解锁保存）
  const recomputeAndSyncTextLayout = useCallback(() => {
    const el = textScrollRef.current;
    if (!isTextBook || !el || loading) return;
    if (!isSingleDocTextRef.current && styleRef.current.mode === 'scroll') return;

    const pending = pendingTextRestoreRef.current;
    if (pending) {
      applyTextPosition(el, pending, true);
      pendingTextRestoreRef.current = null;
      const wasInitial = !progressReadyRef.current;
      progressReadyRef.current = true;
      saveTextLocation(chapterRef.current.index, chapterRef.current.title, textPosRef.current, textMetricsRef.current.total, {
        skipPersist: wasInitial && !hasNavigatedRef.current,
      });
      return;
    }

    if (styleRef.current.mode === 'scroll') {
      textMetricsRef.current = { stride: Math.max(320, el.clientHeight || 800), total: 1 };
      setTxtPage(0);
      setTxtTotalPages(1);
    } else {
      const metrics = textPageMetrics(el, styleRef.current.mode, styleRef.current.marginX);
      textMetricsRef.current = metrics;
      setTxtTotalPages(metrics.total);
      const pos = textPosRef.current;
      const mappedPage =
        pos.ratio >= 0.999
          ? Math.max(0, metrics.total - 1)
          : pos.ratio > 0
            ? Math.min(metrics.total - 1, Math.max(0, Math.round(pos.ratio * metrics.total)))
            : Math.min(metrics.total - 1, Math.max(0, pos.page));
      if (mappedPage !== pos.page) {
        suppressScrollSyncRef.current = true;
        horizontalPageScroll(el, mappedPage, metrics.stride, true);
        requestAnimationFrame(() => {
          suppressScrollSyncRef.current = false;
        });
        textPosRef.current = { chapterIndex: chapterRef.current.index, page: mappedPage, ratio: pos.ratio };
        setTxtPage(mappedPage);
      }
    }

    const wasInitial = !progressReadyRef.current;
    progressReadyRef.current = true;
    saveTextLocation(chapterRef.current.index, chapterRef.current.title, textPosRef.current, textMetricsRef.current.total, {
      skipPersist: wasInitial && !hasNavigatedRef.current,
    });
  }, [applyTextPosition, isTextBook, loading, saveTextLocation]);

  useEffect(() => {
    if (!isTextBook || loading) return;
    const t = window.setTimeout(recomputeAndSyncTextLayout, 32);
    return () => window.clearTimeout(t);
  }, [chapterText, isTextBook, layoutSig, loading, recomputeAndSyncTextLayout]);

  // 监听视口尺寸变化，实时刷新分页步进并保持同一章内位置
  useEffect(() => {
    const el = textScrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined' || !isTextBook) return;
    const ro = new ResizeObserver(() => {
      recomputeAndSyncTextLayout();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [isTextBook, loading, recomputeAndSyncTextLayout]);

  // 文本格式：仅响应真实滚动（多章 TXT 连续滚动由 TextContinuousStream 独立监听与保存）
  useEffect(() => {
    if (!isTextBook || loading) return;
    if (!isSingleDocText && style.mode === 'scroll') return;
    const el = textScrollRef.current;
    if (!el) return;
    const onScroll = () => {
      if (suppressScrollSyncRef.current || isSeekingRef.current) return;
      hasNavigatedRef.current = true;
      const mode = styleRef.current.mode;
      if (mode === 'scroll') {
        const max = Math.max(1, el.scrollHeight - el.clientHeight);
        textPosRef.current = {
          chapterIndex: chapterRef.current.index,
          page: 0,
          ratio: clampNum(el.scrollTop / max, 0, 1),
        };
      } else {
        const metrics = textMetricsRef.current;
        const page = Math.min(Math.max(1, metrics.total) - 1, horizontalPageOf(el, metrics.stride));
        const ratio = metrics.total > 1 ? clampNum(page / metrics.total, 0, 1) : 0;
        textPosRef.current = { chapterIndex: chapterRef.current.index, page, ratio };
        setTxtPage((prev) => (prev === page ? prev : page));
      }
      scheduleTextSave();
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [chapterText, isSingleDocText, isTextBook, loading, scheduleTextSave, style.mode, txtTotalPages]);

  const loadTextChapterForStream = useCallback(async (idx: number) => {
    const cached = adjacentChapterCacheRef.current.get(idx);
    if (cached) return cached;
    const srv = serverTextRef.current;
    if (!srv) return { title: `第 ${idx + 1} 章`, content: '' };
    const loaded = await srv.loadChapter(idx);
    adjacentChapterCacheRef.current.set(idx, loaded);
    return loaded;
  }, []);

  const handleStreamActiveChapterChange = useCallback(
    (chIdx: number, chTitle: string, inRatio: number, content: string, triggerSave: boolean) => {
      chapterRef.current = { index: chIdx, title: chTitle };
      if (content) chapterTextRef.current = content;
      setChapterIndex((prev) => (prev === chIdx ? prev : chIdx));
      setChapterTitle((prev) => (prev === chTitle ? prev : chTitle));
      if (content) setChapterText((prev) => (prev === content ? prev : content));
      if (triggerSave) hasNavigatedRef.current = true;
      const wasInitial = !progressReadyRef.current;
      progressReadyRef.current = true;
      saveTextLocation(chIdx, chTitle, { chapterIndex: chIdx, page: 0, ratio: inRatio }, 1, {
        skipPersist: !triggerSave || (wasInitial && !hasNavigatedRef.current),
      });
    },
    [saveTextLocation],
  );

  const jumpToLocation = useCallback(
    async (target: string | number, recordHistory = true, edge: 'start' | 'end' = 'start', forcePersist = false) => {
      if (recordHistory) setHistoryStack((h) => [...h.slice(-19), latestLocationRef.current || location]);
      hasNavigatedRef.current = true;
      const myBook = bookTokenRef.current;

      if (foliateRef.current) {
        await foliateRef.current.setProgress(target);
        if (bookTokenRef.current !== myBook) return;
        const loc = await foliateRef.current.getProgress();
        isSeekingRef.current = false;
        scheduleSaveProgress(loc, { forcePersist });
      } else if (pdfRef.current) {
        await pdfRef.current.setProgress(target);
        if (bookTokenRef.current !== myBook) return;
        const loc = await pdfRef.current.getProgress();
        isSeekingRef.current = false;
        scheduleSaveProgress(loc, { forcePersist });
      } else if (comicRef.current) {
        await comicRef.current.setProgress(target);
        if (bookTokenRef.current !== myBook) return;
        setComicIndex(comicRef.current.getCurrentIndex());
        const loc = await comicRef.current.getProgress();
        isSeekingRef.current = false;
        scheduleSaveProgress(loc, { forcePersist });
      } else if (serverTextRef.current) {
        const m = manifestRef.current;
        const chapters = m?.chapters ?? [];
        const chapterCount = Math.max(1, chapters.length || 1);
        let chapter = 0;
        let page = 0;
        let ratio = 0;
        let resolvedEdge: 'start' | 'end' | 'ratio' = edge;

        if (typeof target === 'number') {
          const resolved = resolveTextRatioToTarget(chapters, target / 100, isSingleDocTextRef.current);
          chapter = resolved.chapterIndex;
          ratio = resolved.inChapterRatio;
          resolvedEdge = resolved.edge;
        } else {
          const parsed = parseTextLocator(target);
          chapter = Math.min(chapterCount - 1, Math.max(0, parsed.chapterIndex));
          page = parsed.page;
          ratio = parsed.ratio;
          if (edge === 'end') resolvedEdge = 'end';
        }

        const cached = adjacentChapterCacheRef.current.get(chapter);
        const loaded = cached ?? (await serverTextRef.current.loadChapter(chapter));
        if (bookTokenRef.current !== myBook) return;
        adjacentChapterCacheRef.current.set(chapter, loaded);

        const isSameChapter = chapter === chapterRef.current.index && chapterTextRef.current === loaded.content;
        chapterRef.current = { index: chapter, title: loaded.title };
        chapterTextRef.current = loaded.content;

        const restoreTarget: TextRestoreTarget =
          resolvedEdge === 'end' ? { end: true } : { page, ratio };

        isSeekingRef.current = false;

        if (!isSingleDocTextRef.current && styleRef.current.mode === 'scroll') {
          textPosRef.current = { chapterIndex: chapter, page: 0, ratio };
          streamInitRef.current = { chapterIndex: chapter, ratio, content: loaded.content, title: loaded.title };
          setChapterIndex(chapter);
          setChapterTitle(loaded.title);
          setChapterText(loaded.content);
          setTextJumpReq({
            seq: ++textJumpSeqRef.current,
            chapterIndex: chapter,
            ratio,
            edge: resolvedEdge,
            instant: true,
          });
          saveTextLocation(chapter, loaded.title, textPosRef.current, 1, { forcePersist });
          return;
        }

        if (isSameChapter && textScrollRef.current) {
          applyTextPosition(textScrollRef.current, restoreTarget, true);
          saveTextLocation(chapter, loaded.title, textPosRef.current, textMetricsRef.current.total, {
            forcePersist,
          });
        } else {
          textPosRef.current = { chapterIndex: chapter, page, ratio };
          pendingTextRestoreRef.current = restoreTarget;
          setChapterIndex(chapter);
          setChapterTitle(loaded.title);
          setChapterText(loaded.content);
          setTxtPage(resolvedEdge === 'end' ? Math.max(0, txtTotalPages - 1) : page);
          if (forcePersist) {
            window.setTimeout(() => {
              if (bookTokenRef.current === myBook) {
                saveTextLocation(
                  chapterRef.current.index,
                  chapterRef.current.title,
                  textPosRef.current,
                  textMetricsRef.current.total,
                  { forcePersist: true },
                );
              }
            }, 90);
          }
        }
      }
    },
    [applyTextPosition, location, saveTextLocation, scheduleSaveProgress, txtTotalPages],
  );

  const handleSeekStart = useCallback(() => {
    isSeekingRef.current = true;
    if (autoTurnRef.current) setAutoTurn(false);
    if (ttsPlayStateRef.current === 'playing' || ttsPlayStateRef.current === 'loading') {
      ttsManualBrowsingRef.current = true;
      setTtsOffViewport(true);
    }
    setProgress((p) => ({ ...p, isSeeking: true }));
  }, []);

  const handleSeekCancel = useCallback(() => {
    isSeekingRef.current = false;
    setProgress((p) => ({ ...p, isSeeking: false }));
  }, []);

  const handleSeekCommit = useCallback(
    async (targetRatio: number) => {
      const mySeek = ++seekSeqRef.current;
      const myBook = bookTokenRef.current;
      const pct = clampNum(targetRatio * 100, 0, 100);
      try {
        await jumpToLocation(pct, true, targetRatio >= 0.9995 ? 'end' : 'start', true);
      } finally {
        if (seekSeqRef.current === mySeek && bookTokenRef.current === myBook) {
          isSeekingRef.current = false;
          setProgress((p) => ({ ...p, isSeeking: false }));
        }
      }
    },
    [jumpToLocation],
  );

  const getSeekPreviewChapterTitle = useCallback(
    (targetRatio: number): string => {
      if (foliateRef.current) return foliateRef.current.getSectionPreviewTitle(targetRatio);
      const total = Math.max(1, progress.totalPages);
      if (pdfRef.current) {
        const p = Math.max(1, Math.min(total, Math.round(targetRatio * Math.max(0, total - 1)) + 1));
        return `第 ${p} / ${total} 页`;
      }
      if (comicRef.current && comicPages.length > 0) {
        const idx = Math.max(0, Math.min(comicPages.length - 1, Math.round(targetRatio * (comicPages.length - 1))));
        return comicPages[idx]?.name || `第 ${idx + 1} 页`;
      }
      return '';
    },
    [comicPages, progress.totalPages],
  );

  const turnPrev = useCallback(
    async (instant = true): Promise<boolean> => {
      if (foliateRef.current) return foliateRef.current.prev();
      if (pdfRef.current) return pdfRef.current.prev();
      if (comicRef.current) {
        const step = styleRef.current.mode === 'comic-dual' && !isNarrowRef.current ? 2 : 1;
        const target = Math.max(0, comicIndex - step);
        if (target === comicIndex) return false;
        setComicIndex(target);
        scheduleSaveProgress(comicRef.current.setCurrentIndex(target));
        return true;
      }
      if (serverTextRef.current) {
        const el = textScrollRef.current;
        if (styleRef.current.mode === 'scroll') {
          if (el && el.scrollTop > 8) {
            el.scrollBy({ top: -el.clientHeight * 0.9, behavior: 'smooth' });
            return true;
          }
          if (chapterIndex > 0) {
            await jumpToLocation(`ch:${chapterIndex - 1}`, true, 'end');
            return true;
          }
          return false;
        }
        if (txtPage > 0 && el) {
          hasNavigatedRef.current = true;
          const target = Math.max(0, txtPage - 1);
          const metrics = textMetricsRef.current;
          suppressScrollSyncRef.current = true;
          horizontalPageScroll(el, target, metrics.stride, instant);
          requestAnimationFrame(() => {
            suppressScrollSyncRef.current = false;
          });
          setTxtPage(target);
          textPosRef.current = {
            chapterIndex,
            page: target,
            ratio: metrics.total > 1 ? Math.min(1, target / metrics.total) : 0,
          };
          scheduleTextSave(metrics.total);
          return true;
        }
        if (chapterIndex > 0) {
          await jumpToLocation(`ch:${chapterIndex - 1}`, true, 'end');
          return true;
        }
        return false;
      }
      return false;
    },
    [chapterIndex, comicIndex, jumpToLocation, scheduleSaveProgress, scheduleTextSave, txtPage],
  );

  const turnNext = useCallback(
    async (instant = true): Promise<boolean> => {
      if (foliateRef.current) return foliateRef.current.next();
      if (pdfRef.current) return pdfRef.current.next();
      if (comicRef.current) {
        const step = styleRef.current.mode === 'comic-dual' && !isNarrowRef.current ? 2 : 1;
        const target = Math.min(Math.max(0, comicPages.length - 1), comicIndex + step);
        if (target === comicIndex) return false;
        setComicIndex(target);
        scheduleSaveProgress(comicRef.current.setCurrentIndex(target));
        return true;
      }
      if (serverTextRef.current) {
        const el = textScrollRef.current;
        const chapterCount = Math.max(1, manifest?.chapters.length || 1);
        if (styleRef.current.mode === 'scroll') {
          if (el && el.scrollTop + el.clientHeight < el.scrollHeight - 8) {
            el.scrollBy({ top: el.clientHeight * 0.9, behavior: 'smooth' });
            return true;
          }
          if (chapterIndex < chapterCount - 1) {
            await jumpToLocation(`ch:${chapterIndex + 1}`, true, 'start');
            return true;
          }
          return false;
        }
        if (txtPage < txtTotalPages - 1 && el) {
          hasNavigatedRef.current = true;
          const target = txtPage + 1;
          const metrics = textMetricsRef.current;
          suppressScrollSyncRef.current = true;
          horizontalPageScroll(el, target, metrics.stride, instant);
          requestAnimationFrame(() => {
            suppressScrollSyncRef.current = false;
          });
          setTxtPage(target);
          textPosRef.current = {
            chapterIndex,
            page: target,
            ratio: metrics.total > 1 ? Math.min(1, target / metrics.total) : 0,
          };
          scheduleTextSave(metrics.total);
          return true;
        }
        if (chapterIndex < chapterCount - 1) {
          await jumpToLocation(`ch:${chapterIndex + 1}`, true, 'start');
          return true;
        }
        return false;
      }
      return false;
    },
    [chapterIndex, comicIndex, comicPages.length, jumpToLocation, manifest?.chapters.length, scheduleSaveProgress, scheduleTextSave, txtPage, txtTotalPages],
  );

  // ── 统一翻页调度系统（ReaderTransitionEngine + WebPageFlipEngine）──────────
  const resolveLayoutMode = useCallback((): ReadingLayoutMode => {
    const m = styleRef.current.mode;
    if ((m === 'dual' || m === 'comic-dual') && !isNarrowRef.current) return 'dual';
    if (m === 'vertical') return 'vertical';
    return 'single';
  }, []);

  const captureActivePageSnapshot = useCallback((): HTMLElement => {
    const container = canvasRef.current;
    const fmt = manifest?.format || 'txt';
    const isTextBookNow = ['txt', 'md', 'html'].includes(fmt);
    const isFoliateNow = ['epub', 'mobi', 'azw3', 'fb2'].includes(fmt);
    const isPdfNow = fmt === 'pdf';
    const isComicNow = fmt === 'cbz' || fmt === 'cbr';
    const pal = resolveThemePalette(styleRef.current);
    const paperPal = buildThemePaperPalette(pal);

    if (!container) {
      return document.createElement('div');
    }

    return captureOutgoingPageSnapshot({
      container,
      palette: paperPal,
      mode: resolveLayoutMode(),
      isTextBook: isTextBookNow,
      isFoliate: isFoliateNow,
      isPdf: isPdfNow,
      isComic: isComicNow,
      textScrollEl: textScrollRef.current,
      adapterHostEl: adapterHostRef.current,
      comicHostEl: comicHostRef.current,
      foliateIframe: foliateRef.current?.getPrimaryIframe() ?? null,
      foliateDoc: foliateRef.current?.getActiveDocument() ?? null,
      dualGutterWidth: styleRef.current.marginX,
      style: styleRef.current,
    });
  }, [manifest?.format, resolveLayoutMode]);

  const canTurnInDirection = useCallback(
    (dir: TurnDirection): boolean => {
      if (loading || loadError || styleRef.current.mode === 'scroll') return false;
      const fmt = manifest?.format || 'txt';
      if (['txt', 'md', 'html'].includes(fmt)) {
        const chCount = Math.max(1, manifest?.chapters.length || 1);
        const total = Math.max(1, textMetricsRef.current.total);
        const curPage = textPosRef.current.page;
        const curCh = chapterRef.current.index;
        return dir === 'next' ? curPage < total - 1 || curCh < chCount - 1 : curPage > 0 || curCh > 0;
      }
      if (fmt === 'pdf') {
        return pdfRef.current?.canTurn(dir) ?? false;
      }
      if (fmt === 'cbz' || fmt === 'cbr') {
        return dir === 'next' ? comicIndex < Math.max(0, comicPages.length - 1) : comicIndex > 0;
      }
      return true;
    },
    [comicIndex, comicPages.length, loadError, loading, manifest?.chapters.length, manifest?.format],
  );

  const captureTextUnderlay = useCallback(
    (dir: TurnDirection): HTMLElement | null => {
      const fmt = manifest?.format || 'txt';
      if (!['txt', 'md', 'html'].includes(fmt)) return null;
      const el = textScrollRef.current;
      const host = canvasRef.current;
      if (!el || !host || styleRef.current.mode === 'scroll') return null;
      const metrics = textMetricsRef.current;
      const curPage = textPosRef.current.page;
      const targetPage = dir === 'next' ? curPage + 1 : curPage - 1;
      if (targetPage < 0 || targetPage >= metrics.total) return null;

      const hostW = Math.max(120, host.clientWidth || 320);
      const hostH = Math.max(120, host.clientHeight || 420);
      const wrap = document.createElement('div');
      wrap.style.position = 'absolute';
      wrap.style.left = '0';
      wrap.style.top = '0';
      wrap.style.width = `${hostW}px`;
      wrap.style.height = `${hostH}px`;
      wrap.style.overflow = 'hidden';
      const cloned = el.cloneNode(true) as HTMLElement;
      cloned.removeAttribute('id');
      cloned.style.width = `${el.clientWidth}px`;
      cloned.style.height = `${el.clientHeight}px`;
      cloned.style.overflow = 'hidden';
      cloned.dataset.snapshotScrollLeft = String(computeTargetScrollLeft(el, targetPage, metrics.stride));
      cloned.dataset.snapshotScrollTop = String(el.scrollTop);
      wrap.appendChild(cloned);
      return wrap;
    },
    [manifest?.format],
  );

  const turnNextRef = useRef(turnNext);
  const turnPrevRef = useRef(turnPrev);
  const captureSnapRef = useRef(captureActivePageSnapshot);
  const captureUnderlayRef = useRef(captureTextUnderlay);
  const canTurnRef = useRef(canTurnInDirection);
  const resolveLayoutRef = useRef(resolveLayoutMode);

  useEffect(() => {
    turnNextRef.current = turnNext;
    turnPrevRef.current = turnPrev;
    captureSnapRef.current = captureActivePageSnapshot;
    captureUnderlayRef.current = captureTextUnderlay;
    canTurnRef.current = canTurnInDirection;
    resolveLayoutRef.current = resolveLayoutMode;
  }, [captureActivePageSnapshot, captureTextUnderlay, canTurnInDirection, resolveLayoutMode, turnNext, turnPrev]);

  useEffect(() => {
    const engine = new ReaderTransitionEngine(animationSettings, {
      getMode: () => resolveLayoutRef.current(),
      getPalette: () => buildThemePaperPalette(resolveThemePalette(styleRef.current)),
      canInteract: () =>
        !doodleActive &&
        styleRef.current.mode !== 'scroll' &&
        !loading &&
        !loadError &&
        !tocOpen &&
        !styleOpen &&
        !searchOpen &&
        !bookmarksOpen &&
        !aiOpen,
      canTurn: (dir) => canTurnRef.current(dir),
      captureCurrentSnapshot: () => captureSnapRef.current(),
      captureUnderlayPreview: (dir) => captureUnderlayRef.current(dir),
      commitTurn: (dir) => (dir === 'next' ? turnNextRef.current(true) : turnPrevRef.current(true)),
    });
    transitionEngineRef.current = engine;
    engine.pageFlipEngine.attach(canvasRef.current, transitionOverlayRef.current);

    return () => {
      engine.destroy();
      transitionEngineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, loadError]);

  useEffect(() => {
    transitionEngineRef.current?.updateSettings(animationSettings);
  }, [animationSettings]);

  const executePageTurn = useCallback(
    async (direction: TurnDirection): Promise<boolean> => {
      if (
        !ttsProgrammaticTurnRef.current &&
        (ttsPlayStateRef.current === 'playing' || ttsPlayStateRef.current === 'loading')
      ) {
        ttsManualBrowsingRef.current = true;
        setTtsOffViewport(true);
      }
      if (styleRef.current.mode === 'scroll') {
        return direction === 'next' ? turnNext(false) : turnPrev(false);
      }
      if (!canTurnInDirection(direction)) return false;

      const engine = transitionEngineRef.current;
      const overlayHost = transitionOverlayRef.current;
      if (!engine || !overlayHost) {
        return direction === 'next' ? turnNext(true) : turnPrev(true);
      }

      const layoutMode = resolveLayoutMode();
      const paperPalette = buildThemePaperPalette(resolveThemePalette(styleRef.current));
      const outgoingSnapshot = captureActivePageSnapshot();

      const fmt = manifest?.format || 'txt';
      const isTextBookNow = ['txt', 'md', 'html'].includes(fmt);

      const prepareIntraTextSlide = () => {
        if (!isTextBookNow) return null;
        const scrollEl = textScrollRef.current;
        const innerEl = textInnerRef.current;
        if (!scrollEl || !innerEl) return null;
        const metrics = textMetricsRef.current;
        const curPage = textPosRef.current.page;
        const targetPage = direction === 'next' ? curPage + 1 : curPage - 1;
        if (targetPage < 0 || targetPage >= metrics.total) return null;

        const scrollBefore = scrollEl.scrollLeft;
        const scrollAfter = computeTargetScrollLeft(scrollEl, targetPage, metrics.stride);
        return {
          contentEl: innerEl,
          scrollBefore,
          scrollAfter,
          applyTargetScroll: () => (direction === 'next' ? turnNext(true) : turnPrev(true)),
        };
      };

      const getIncomingRoot = () => {
        if (isTextBookNow) return textInnerRef.current;
        if (fmt === 'cbz' || fmt === 'cbr') return comicHostRef.current;
        return adapterHostRef.current;
      };

      const res = await engine.run({
        direction,
        mode: layoutMode,
        palette: paperPalette,
        overlayHost,
        outgoingSnapshot,
        prepareIntraTextSlide,
        getIncomingRoot,
        commitTarget: () => (direction === 'next' ? turnNext(true) : turnPrev(true)),
      });
      return res.moved;
    },
    [canTurnInDirection, captureActivePageSnapshot, manifest?.format, resolveLayoutMode, turnNext, turnPrev],
  );

  /**
   * 统一翻页入口：所有触发（按钮 / 键盘 / 滚轮 / 自动翻页）都通过 ReaderTransitionEngine 调度。
   */
  const handlePrev = useCallback(async (): Promise<boolean> => executePageTurn('prev'), [executePageTurn]);

  const handleNext = useCallback(async (): Promise<boolean> => executePageTurn('next'), [executePageTurn]);

  useEffect(() => {
    handleNextRef.current = handleNext;
    handlePrevRef.current = handlePrev;
  }, [handleNext, handlePrev]);

  // 自动翻页：按「自动翻页间隔」前进，到全书末尾自动停止
  useEffect(() => {
    if (!autoTurn) return;
    const seconds = Math.min(120, Math.max(2, Number(style.autoPageInterval) || 8));
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || autoTurnBusyRef.current) return;
      autoTurnBusyRef.current = true;
      void handleNextRef
        .current()
        .then((moved) => {
          if (!moved) {
            setAutoTurn(false);
            notify('info', '已到全书末尾，自动翻页已停止');
          }
        })
        .catch(() => undefined)
        .finally(() => {
          autoTurnBusyRef.current = false;
        });
    }, seconds * 1000);
    return () => window.clearInterval(timer);
  }, [autoTurn, notify, style.autoPageInterval]);

  // 分页 / 竖排 / 漫画模式下，滚轮翻页（连续滚动模式保留原生滚动）
  useEffect(() => {
    const host = canvasRef.current;
    if (!host || style.mode === 'scroll') return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || doodleActive) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('[data-wheel-ignore]')) return;
      // PDF 单页可能高于视口：先把整页滚完，到边界再翻页
      if (manifest?.format === 'pdf') {
        const pdfHost = adapterHostRef.current;
        if (pdfHost && pdfHost.scrollHeight - pdfHost.clientHeight > 4) {
          const atTop = pdfHost.scrollTop <= 0;
          const atBottom = pdfHost.scrollTop + pdfHost.clientHeight >= pdfHost.scrollHeight - 2;
          if (e.deltaY > 0 ? !atBottom : !atTop) return;
        }
      }
      e.preventDefault();
      turnByWheel(e.deltaX, e.deltaY, e.deltaMode);
    };
    host.addEventListener('wheel', onWheel, { passive: false });
    return () => host.removeEventListener('wheel', onWheel);
  }, [doodleActive, manifest?.format, style.mode, turnByWheel]);

  // Keyboard shortcuts (do not intercept inputs; do not hijack browser F11)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;

      if (e.key === focusKey) {
        e.preventDefault();
        setFocusMode((v) => !v);
      } else if (e.key === 'Escape') {
        if (focusMode) setFocusMode(false);
        else if (selectionState) setSelectionState(null);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        void handlePrev();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        void handleNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [focusKey, focusMode, handleNext, handlePrev, selectionState]);

  const paragraphs = useMemo(() => {
    if (!chapterText) return [];
    return chapterText
      .split(/\r?\n/)
      .map((p) => p.trim())
      .filter(Boolean);
  }, [chapterText]);

  const loadTtsPreferencesAndProfiles = useCallback(async () => {
    try {
      const state = await api.listTtsProfiles();
      setTtsProfiles(state.profiles);
      setTtsDeepSeekInfo({
        hasKey: state.hasDeepSeekAiKey,
        hint: state.deepSeekKeyHint,
      });
      const pref = state.preferences;
      setTtsRate(pref.rate);
      setTtsPitch(pref.pitch);
      setTtsAutoFollow(pref.autoFollow);

      if (pref.engine === 'external' && pref.voiceId && state.profiles.some((p) => p.id === pref.voiceId)) {
        setTtsEngine('external');
        setTtsVoiceId(pref.voiceId);
      } else {
        setTtsEngine('web-speech');
        if (pref.voiceId) setTtsVoiceId(pref.voiceId);
      }
    } catch {
      /* ignore optional backend load failure */
    }
  }, []);

  useEffect(() => {
    void loadTtsPreferencesAndProfiles();
  }, [loadTtsPreferencesAndProfiles]);

  // Instantiate unified TTSController once and keep config synced
  useEffect(() => {
    const ctrl = new TTSController();
    ttsControllerRef.current = ctrl;
    return () => {
      ctrl.destroy();
      ttsControllerRef.current = null;
    };
  }, []);

  // Load Web Speech voices
  useEffect(() => {
    if (!ttsSupported) return;
    const loadVoices = () => {
      const list = window.speechSynthesis.getVoices();
      setTtsVoices(list);
      ttsControllerRef.current?.setWebVoices(list);
      setTtsVoiceId((prev) => {
        if (prev || list.length === 0) return prev;
        const zh = list.find((v) => v.lang.toLowerCase().startsWith('zh')) ?? list[0];
        return zh.name;
      });
    };
    loadVoices();
    window.speechSynthesis.addEventListener('voiceschanged', loadVoices);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', loadVoices);
  }, [ttsSupported]);

  // Keep controller engine / voice / profile revision / rate / pitch synchronized
  useEffect(() => {
    const activeRevision =
      ttsEngine === 'external'
        ? ttsProfiles.find((p) => p.id === ttsVoiceId)?.updated_at || ''
        : '';
    ttsControllerRef.current?.configure({
      engine: ttsEngine,
      voiceId: ttsVoiceId,
      revision: activeRevision,
      rate: ttsRate,
      pitch: ttsPitch,
    });
  }, [ttsEngine, ttsPitch, ttsProfiles, ttsRate, ttsVoiceId]);

  // Turn to a specific horizontal page inside current TXT chapter (used by TTS auto-follow & 定位朗读处)
  const jumpToTextPageForTts = useCallback(
    (targetPage: number, instant = false) => {
      const el = textScrollRef.current;
      if (!el || styleRef.current.mode === 'scroll') return;
      const metrics = textPageMetrics(el, styleRef.current.mode, styleRef.current.marginX);
      textMetricsRef.current = metrics;
      const clamped = Math.max(0, Math.min(metrics.total - 1, targetPage));
      ttsProgrammaticTurnRef.current = true;
      suppressScrollSyncRef.current = true;
      horizontalPageScroll(el, clamped, metrics.stride, instant);
      window.setTimeout(() => {
        suppressScrollSyncRef.current = false;
        ttsProgrammaticTurnRef.current = false;
      }, instant ? 60 : 320);
      setTxtPage(clamped);
      setTxtTotalPages(metrics.total);
      textPosRef.current = {
        chapterIndex: chapterRef.current.index,
        page: clamped,
        ratio: metrics.total > 1 ? Math.min(1, clamped / metrics.total) : 0,
      };
      scheduleTextSave(metrics.total);
    },
    [scheduleTextSave],
  );

  // Sync reader page/scroll viewport when a spoken chunk starts
  const syncViewportToChunk = useCallback(
    async (chunk: TtsChunk, forceFollow = false) => {
      const follow = forceFollow || (ttsAutoFollowRef.current && !ttsManualBrowsingRef.current);

      if (ttsModeRef.current === 'foliate' && foliateRef.current) {
        foliateRef.current.setTtsHighlight(chunk.sectionIndex, chunk.paraIndex);
        ttsProgrammaticTurnRef.current = true;
        try {
          const vis = await foliateRef.current.ensureTtsBlockVisible(chunk.sectionIndex, chunk.paraIndex, follow);
          setTtsOffViewport(vis === 'offscreen');
        } finally {
          window.setTimeout(() => {
            ttsProgrammaticTurnRef.current = false;
          }, 120);
        }
        return;
      }

      if (ttsModeRef.current !== 'txt') return;

      const scroller = textScrollRef.current;
      if (!scroller) return;

      if (!isSingleDocTextRef.current && styleRef.current.mode === 'scroll') {
        const selector = `[data-stream-chapter="${chunk.sectionIndex}"] [data-para-index="${chunk.paraIndex}"]`;
        const el = scroller.querySelector<HTMLElement>(selector);
        if (!el) {
          if (!follow) {
            setTtsOffViewport(true);
            return;
          }
          setTextJumpReq({
            seq: ++textJumpSeqRef.current,
            chapterIndex: chunk.sectionIndex,
            ratio: 0,
            edge: 'start',
            instant: false,
          });
          setTtsOffViewport(false);
          return;
        }
        const hostRect = scroller.getBoundingClientRect();
        const r = el.getBoundingClientRect();
        const inView = r.top >= hostRect.top + 28 && r.bottom <= hostRect.bottom - 88;
        if (!inView) {
          if (!follow) {
            setTtsOffViewport(true);
            return;
          }
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        setTtsOffViewport(false);
        return;
      }

      // Paginated / Dual / Vertical TXT mode
      if (chunk.sectionIndex !== chapterRef.current.index) {
        if (!follow) {
          setTtsOffViewport(true);
          return;
        }
        await jumpToLocation(`ch:${chunk.sectionIndex}`, false, 'start', true);
        return;
      }

      const paraEl = textInnerRef.current?.querySelector<HTMLElement>(`[data-para-index="${chunk.paraIndex}"]`);
      if (!paraEl) return;

      const hostRect = scroller.getBoundingClientRect();
      const rects = Array.from(paraEl.getClientRects());
      const boxes = rects.length > 0 ? rects : [paraEl.getBoundingClientRect()];
      const isVisible = boxes.some(
        (b) => b.right > hostRect.left + 8 && b.left < hostRect.right - 8 && b.bottom > hostRect.top + 4 && b.top < hostRect.bottom - 4,
      );

      if (!isVisible) {
        if (!follow) {
          setTtsOffViewport(true);
          return;
        }
        const metrics = textPageMetrics(scroller, styleRef.current.mode, styleRef.current.marginX);
        const curPage = horizontalPageOf(scroller, metrics.stride);
        const cs = getComputedStyle(scroller);
        const padLeft = parseFloat(cs.paddingLeft) || 0;
        const padRight = parseFloat(cs.paddingRight) || 0;
        const firstBox = boxes[0];
        const isRtl = scroller.scrollLeft < -0.5 || cs.direction === 'rtl';
        const deltaPages = isRtl
          ? Math.floor(((hostRect.right - padRight) - firstBox.right) / metrics.stride)
          : Math.floor((firstBox.left - (hostRect.left + padLeft)) / metrics.stride);
        const targetPage = clampNum(
          deltaPages === 0 ? curPage + 1 : curPage + deltaPages,
          0,
          Math.max(0, metrics.total - 1),
        );
        jumpToTextPageForTts(targetPage, false);
      }
      setTtsOffViewport(false);
    },
    [jumpToLocation, jumpToTextPageForTts],
  );

  // Advance seamlessly to next chapter / section / PDF page when current queue finishes
  const advanceTtsToNextChapter = useCallback(async () => {
    const ctrl = ttsControllerRef.current;
    if (!ctrl) return;
    const mode = ttsModeRef.current;
    const follow = ttsAutoFollowRef.current && !ttsManualBrowsingRef.current;

    if (mode === 'foliate' && foliateRef.current) {
      for (let guard = 0; guard < 6; guard++) {
        const nextSec = await foliateRef.current.advanceToNextLinearSectionForTts();
        if (!nextSec) {
          setTtsActiveAnchor(null);
          foliateRef.current.setTtsHighlight(null, null);
          notify('info', '全书朗读完毕');
          return;
        }
        const built = buildChunksFromBlocks(nextSec.blocks, 0);
        if (built.chunks.length > 0) {
          ttsChapterRef.current = nextSec.sectionIndex;
          await ctrl.playQueue(built.chunks, 0);
          return;
        }
      }
      setTtsActiveAnchor(null);
      return;
    }

    if (mode === 'txt' && serverTextRef.current) {
      const totalCh = Math.max(1, manifestRef.current?.chapters.length || 1);
      for (let nextCh = ttsChapterRef.current + 1; nextCh < totalCh; nextCh++) {
        const loaded = await loadTextChapterForStream(nextCh);
        const paras = loaded.content
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        if (paras.length === 0) continue;

        const blocks = paras.map((text, idx) => ({ sectionIndex: nextCh, blockIndex: idx, text }));
        const { chunks } = buildChunksFromBlocks(blocks, 0);
        if (chunks.length === 0) continue;

        ttsChapterRef.current = nextCh;

        if (follow) {
          if (!isSingleDocTextRef.current && styleRef.current.mode === 'scroll') {
            handleStreamActiveChapterChange(nextCh, loaded.title, 0, loaded.content, true);
          } else {
            chapterRef.current = { index: nextCh, title: loaded.title };
            chapterTextRef.current = loaded.content;
            textPosRef.current = { chapterIndex: nextCh, page: 0, ratio: 0 };
            pendingTextRestoreRef.current = { page: 0, ratio: 0 };
            setChapterIndex(nextCh);
            setChapterTitle(loaded.title);
            setChapterText(loaded.content);
            setTxtPage(0);
            saveTextLocation(nextCh, loaded.title, textPosRef.current, 1, { forcePersist: true });
          }
        }

        // Let newly switched chapter render its paragraphs before playing & syncing highlight
        window.setTimeout(() => {
          if (ttsControllerRef.current === ctrl) {
            void ctrl.playQueue(chunks, 0);
          }
        }, 70);
        return;
      }
      setTtsActiveAnchor(null);
      notify('info', '全书朗读完毕');
      return;
    }

    if (mode === 'pdf' && pdfRef.current) {
      const curPage = pdfRef.current.getCurrentPageNumber();
      const totalPages = pdfRef.current.getTotalPages();
      if (follow && curPage < totalPages) {
        await pdfRef.current.setProgress(`page:${curPage + 1}`);
        const txt = (await pdfRef.current.getPageText(curPage + 1)).trim();
        if (txt) {
          ttsChapterRef.current = curPage;
          const chunks = splitParagraphToChunks(txt, curPage, 0);
          await ctrl.playQueue(chunks, 0);
          return;
        }
        notify('info', '下一页为扫描图片页或空白页，已停止连续听书');
      }
      setTtsActiveAnchor(null);
    }
  }, [handleStreamActiveChapterChange, loadTextChapterForStream, notify, saveTextLocation]);

  // Attach controller callbacks cleanly
  useEffect(() => {
    const ctrl = ttsControllerRef.current;
    if (!ctrl) return;
    ctrl.setCallbacks({
      onStateChange: (state, errMsg) => {
        setTtsPlayState(state);
        setTtsErrorMsg(errMsg ?? null);
        if (state === 'idle') {
          ttsPausedAnchorRef.current = null;
          setTtsOffViewport(false);
        }
      },
      onChunkStart: (chunk) => {
        setTtsActiveAnchor({
          chapterIndex: chunk.sectionIndex,
          paraIndex: chunk.paraIndex,
          startInPara: chunk.startInPara,
          endInPara: chunk.endInPara,
        });
        ttsChapterRef.current = chunk.sectionIndex;
        if (ttsModeRef.current) {
          ttsPausedAnchorRef.current = {
            chapterIndex: chunk.sectionIndex,
            paraIndex: chunk.paraIndex,
            mode: ttsModeRef.current,
          };
        }
        void syncViewportToChunk(chunk, false);
      },
      onQueueComplete: () => {
        void advanceTtsToNextChapter();
      },
    });
  }, [advanceTtsToNextChapter, syncViewportToChunk]);

  const startTtsFromParagraph = useCallback(
    async (
      targetChapterIdx: number,
      targetParaIdx: number,
      explicitParagraphs?: string[],
    ) => {
      const ctrl = ttsControllerRef.current;
      if (!ctrl) return;

      if (ttsEngine === 'web-speech' && (!ttsSupported || ttsVoices.length === 0)) {
        notify('info', '未检测到浏览器本地语音包，可点击「音色配置」接入 DeepSeek / 硅基流动等外部 TTS');
        setTtsOpen(true);
        return;
      }

      ttsManualBrowsingRef.current = false;
      setTtsOffViewport(false);
      setTtsErrorMsg(null);

      if (foliateRef.current) {
        ttsModeRef.current = 'foliate';
        const viewData = foliateRef.current.getTtsBlocksForSection(targetChapterIdx);
        if (!viewData || viewData.blocks.length === 0) {
          notify('info', '当前章节没有可朗读的文本');
          return;
        }
        const { chunks, startChunkIndex } = buildChunksFromBlocks(viewData.blocks, targetParaIdx);
        if (chunks.length === 0) {
          notify('info', '当前章节没有可朗读的文本');
          return;
        }
        ttsChapterRef.current = targetChapterIdx;
        await ctrl.playQueue(chunks, startChunkIndex);
        return;
      }

      if (serverTextRef.current) {
        ttsModeRef.current = 'txt';
        let paras = explicitParagraphs;
        if (!paras) {
          if (targetChapterIdx === chapterRef.current.index && paragraphs.length > 0) {
            paras = paragraphs;
          } else {
            const loaded = await loadTextChapterForStream(targetChapterIdx);
            paras = loaded.content
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean);
          }
        }
        const blocks = paras.map((text, idx) => ({
          sectionIndex: targetChapterIdx,
          blockIndex: idx,
          text,
        }));
        const { chunks, startChunkIndex } = buildChunksFromBlocks(blocks, targetParaIdx);
        if (chunks.length === 0) {
          notify('info', '当前章节没有可朗读的文本');
          return;
        }
        ttsChapterRef.current = targetChapterIdx;
        await ctrl.playQueue(chunks, startChunkIndex);
      }
    },
    [loadTextChapterForStream, notify, paragraphs, ttsEngine, ttsSupported, ttsVoices.length],
  );

  // Detect current visible start anchor for TXT / EPUB / PDF (strictly avoids starting at Ch.1 P.0)
  const startTtsFromCurrentViewport = useCallback(async () => {
    const ctrl = ttsControllerRef.current;
    if (!ctrl) return;

    if (ttsEngine === 'web-speech' && (!ttsSupported || ttsVoices.length === 0)) {
      notify('info', '未检测到浏览器本地语音包，可点击「音色配置」接入外部高拟真 TTS');
      setTtsOpen(true);
      return;
    }

    ttsManualBrowsingRef.current = false;
    setTtsOffViewport(false);
    setTtsErrorMsg(null);

    if (foliateRef.current) {
      ttsModeRef.current = 'foliate';
      const active = foliateRef.current.getTtsBlocksForActiveView();
      if (!active || active.blocks.length === 0) {
        notify('info', '当前页面没有可朗读的文本');
        return;
      }
      const { chunks, startChunkIndex } = buildChunksFromBlocks(active.blocks, active.firstVisibleBlockIndex);
      if (chunks.length === 0) {
        notify('info', '当前页面没有可朗读的文本');
        return;
      }
      ttsChapterRef.current = active.sectionIndex;
      await ctrl.playQueue(chunks, startChunkIndex);
      return;
    }

    if (pdfRef.current) {
      ttsModeRef.current = 'pdf';
      const pageNum = pdfRef.current.getCurrentPageNumber();
      const rawText = (await pdfRef.current.getPageText(pageNum)).trim();
      if (!rawText) {
        notify('info', '当前 PDF 为扫描图片页，暂无法提取语音文本');
        ctrl.stop();
        return;
      }
      const chunks = splitParagraphToChunks(rawText, pageNum - 1, 0);
      ttsChapterRef.current = pageNum - 1;
      await ctrl.playQueue(chunks, 0);
      return;
    }

    if (serverTextRef.current) {
      ttsModeRef.current = 'txt';
      const scroller = textScrollRef.current;
      if (!isSingleDocTextRef.current && styleRef.current.mode === 'scroll' && scroller) {
        const hostRect = scroller.getBoundingClientRect();
        const sections = Array.from(scroller.querySelectorAll<HTMLElement>('[data-stream-chapter]'));
        let targetCh = chapterRef.current.index;
        let targetParaIdx = 0;
        let chParas: string[] | undefined;

        for (const sec of sections) {
          const secRect = sec.getBoundingClientRect();
          if (secRect.bottom < hostRect.top + 8) continue;
          const pEls = Array.from(sec.querySelectorAll<HTMLElement>('p[data-para-index]'));
          const hit = pEls.find((p) => {
            const r = p.getBoundingClientRect();
            return r.bottom >= hostRect.top + 10 && r.top <= hostRect.bottom - 10;
          });
          if (hit) {
            targetCh = Number(sec.dataset.streamChapter || targetCh);
            targetParaIdx = Number(hit.dataset.paraIndex || 0);
            chParas = pEls.map((p) => p.textContent || '');
            break;
          }
        }
        await startTtsFromParagraph(targetCh, targetParaIdx, chParas);
        return;
      }

      // Paginated / Dual / Vertical / Single-doc TXT
      let startPara = 0;
      if (scroller && textInnerRef.current && manifest?.format === 'txt') {
        const hostRect = scroller.getBoundingClientRect();
        const pEls = Array.from(textInnerRef.current.querySelectorAll<HTMLElement>('p[data-para-index]'));
        for (const p of pEls) {
          const rects = Array.from(p.getClientRects());
          const boxes = rects.length > 0 ? rects : [p.getBoundingClientRect()];
          const visible = boxes.some(
            (b) =>
              b.right > hostRect.left + 8 &&
              b.left < hostRect.right - 8 &&
              b.bottom > hostRect.top + 8 &&
              b.top < hostRect.bottom - 8,
          );
          if (visible) {
            startPara = Number(p.dataset.paraIndex || 0);
            break;
          }
        }
      }
      await startTtsFromParagraph(chapterRef.current.index, startPara, paragraphs);
    }
  }, [manifest?.format, notify, paragraphs, startTtsFromParagraph, ttsEngine, ttsSupported, ttsVoices.length]);

  const handleTtsPlayOrResume = useCallback(() => {
    const ctrl = ttsControllerRef.current;
    if (!ctrl) return;
    if (ttsPlayState === 'paused' && ttsPausedAnchorRef.current) {
      const paused = ttsPausedAnchorRef.current;
      const sameChapter =
        (paused.mode === 'pdf' && pdfRef.current?.getCurrentPageNumber() === paused.chapterIndex + 1) ||
        (paused.mode === 'txt' && paused.chapterIndex === chapterRef.current.index && !ttsManualBrowsingRef.current) ||
        (paused.mode === 'foliate' && !ttsManualBrowsingRef.current);
      if (sameChapter) {
        ctrl.resume();
        return;
      }
    }
    void startTtsFromCurrentViewport();
  }, [startTtsFromCurrentViewport, ttsPlayState]);

  const handleTtsStop = useCallback(() => {
    ttsControllerRef.current?.stop();
    setTtsActiveAnchor(null);
    setTtsOffViewport(false);
    ttsManualBrowsingRef.current = false;
    foliateRef.current?.setTtsHighlight(null, null);
  }, []);

  const handleTtsLocateReading = useCallback(() => {
    const anchor = ttsActiveAnchorRef.current;
    if (!anchor) return;
    ttsManualBrowsingRef.current = false;
    setTtsOffViewport(false);
    void syncViewportToChunk(
      {
        id: 'locate',
        sectionIndex: anchor.chapterIndex,
        paraIndex: anchor.paraIndex,
        sentenceIndex: 0,
        startInPara: anchor.startInPara ?? 0,
        endInPara: anchor.endInPara ?? 0,
        text: '',
      },
      true,
    );
  }, [syncViewportToChunk]);

  const handleStartTtsFromSelection = useCallback(async () => {
    if (!selectionState) return;
    const selSnapshot = selectionState;
    setSelectionState(null);
    setHighlighterMenuOpen(false);
    setTtsOpen(true);

    if (foliateRef.current) {
      const matchedIdx = foliateRef.current.findTtsBlockForText(selSnapshot.chapterIndex, selSnapshot.text);
      await startTtsFromParagraph(selSnapshot.chapterIndex, matchedIdx ?? 0);
      return;
    }

    if (serverTextRef.current) {
      let targetPara = selSnapshot.paraIndex ?? null;
      if (targetPara === null || targetPara === undefined) {
        const clean = selSnapshot.text.replace(/\s+/g, '').slice(0, 24);
        const idx = paragraphs.findIndex((p) => p.replace(/\s+/g, '').includes(clean));
        targetPara = idx >= 0 ? idx : 0;
      }
      await startTtsFromParagraph(selSnapshot.chapterIndex, targetPara);
      return;
    }

    if (pdfRef.current) {
      await startTtsFromCurrentViewport();
    }
  }, [paragraphs, selectionState, startTtsFromCurrentViewport, startTtsFromParagraph]);

  // Toggle interactive click-to-read mode inside EPUB iframes whenever TTS floating bar opens/closes
  useEffect(() => {
    const adapter = foliateRef.current;
    if (!adapter || loading) return;
    adapter.setTtsInteractive(ttsOpen, (secIdx, blockIdx) => {
      void startTtsFromParagraph(secIdx, blockIdx);
    });
  }, [loading, startTtsFromParagraph, ttsOpen]);

  const anchoredAnnotationIds = useMemo(() => {
    const ids = new Set<string>();
    if (!isTextBook) {
      annotations.forEach((a) => ids.add(a.id));
      return ids;
    }
    const plain = manifest?.format === 'txt' ? paragraphs.join('\n') : chapterText;
    for (const ann of annotations) {
      if (ann.chapter_index !== chapterIndex) {
        ids.add(ann.id);
        continue;
      }
      if (locateAnnotationInText(plain, ann)) ids.add(ann.id);
    }
    return ids;
  }, [annotations, chapterIndex, chapterText, isTextBook, manifest?.format, paragraphs]);

  const activeBookmark = useMemo(() => {
    const curLoc = location.locator || (isTextBook ? `ch:${chapterIndex}` : '');
    return bookmarks.find((bm) => {
      if (curLoc && bm.locator === curLoc) return true;
      if (isTextBook && bm.chapter_index === chapterIndex && Math.abs(bm.percentage - location.percentage) < 0.08) {
        return true;
      }
      return false;
    });
  }, [bookmarks, chapterIndex, isTextBook, location.locator, location.percentage]);

  const totalNotesAndAnnotations = notes.length + annotations.length;

  const handleTextMouseUp = () => {
    const sel = window.getSelection();
    const text = sel?.toString().trim() || '';
    if (!text || !sel || sel.rangeCount === 0) {
      setSelectionState(null);
      setHighlighterMenuOpen(false);
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    const startEl =
      range.startContainer instanceof HTMLElement
        ? range.startContainer
        : range.startContainer.parentElement;
    const paraEl = startEl?.closest<HTMLElement>('[data-para-index]');
    const paraIdx = paraEl ? Number(paraEl.dataset.paraIndex) : null;
    // 文本层的选区用所在文本层作为偏移计算的根（PDF 场景没有 textInner）
    const selectionRoot =
      textInnerRef.current ?? (startEl?.closest<HTMLElement>('.ma-pdf-text-layer') ?? null);
    const ctx = selectionRoot
      ? extractSelectionContextFromDom(range, selectionRoot, 28)
      : { selectedText: text, prefix: '', suffix: '', startOffset: null, endOffset: null };

    setHighlighterMenuOpen(false);
    setSelectionState({
      text: ctx.selectedText || text,
      locator: location.locator || `ch:${chapterIndex}`,
      chapterIndex,
      chapterTitle: chapterTitle || location.chapterTitle || `第 ${chapterIndex + 1} 章`,
      paraIndex: Number.isFinite(paraIdx) ? paraIdx : null,
      prefix: ctx.prefix,
      suffix: ctx.suffix,
      startOffset: ctx.startOffset,
      endOffset: ctx.endOffset,
      x: Math.max(16, Math.min(window.innerWidth - 400, rect.left)),
      // 浏览器全屏时顶部有一段"隐藏浏览器栏"吞点击，划词工具条也要让开
      y: Math.max(60 + browserFullscreenTopInset, rect.top - 52),
    });
  };

  const handleAddAnnotation = async (annStyle: AnnotationItem['style'], color: AnnotationItem['color'], note = '') => {
    if (!selectionState) return;
    try {
      const normalizedColor = normalizeHexColor(color, resolveAnnotationHexColor(color, '#D9B277'));
      const created = await api.createAnnotation({
        bookId,
        style: annStyle,
        color: normalizedColor,
        locator: selectionState.locator,
        chapterIndex: selectionState.chapterIndex,
        chapterTitle: selectionState.chapterTitle,
        selectedText: selectionState.text,
        prefix: selectionState.prefix,
        suffix: selectionState.suffix,
        startOffset: selectionState.startOffset,
        endOffset: selectionState.endOffset,
        note,
      });
      setAnnotations((prev) => [created, ...prev]);
      const styleWord =
        annStyle === 'underline'
          ? '下划线'
          : annStyle === 'wavy'
            ? '波浪线'
            : annStyle === 'strike' || annStyle === 'strikethrough'
              ? '删除线'
              : '荧光笔高亮';
      notify('success', `已添加${styleWord}`);
      setSelectionState(null);
      setHighlighterMenuOpen(false);
      setNoteInputOpen(false);
      setNoteDraft('');
      window.getSelection()?.removeAllRanges();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '批注保存失败，请重试');
    }
  };

  /**
   * 划词「笔记」：只保存为一条笔记（笔记中心可见），**不**创建任何荧光高亮 / 下划线等标注标记。
   * 之前这里误用了 handleAddAnnotation('highlight', …)，导致只写笔记也会自动加荧光笔高亮。
   */
  const handleAddSelectionNote = async () => {
    if (!selectionState) return;
    const content = noteDraft.trim();
    if (!content) {
      notify('error', '笔记内容不能为空');
      return;
    }
    try {
      const created = await api.createNote({
        bookId,
        source: 'user',
        title: `${selectionState.chapterTitle || chapterTitle || location.chapterTitle || `第 ${selectionState.chapterIndex + 1} 章`} 笔记`,
        content,
        locator: selectionState.locator,
        chapterIndex: selectionState.chapterIndex,
        excerpt: selectionState.text.slice(0, 240),
      });
      setNotes((prev) => [created, ...prev]);
      notify('success', '笔记已保存');
      setSelectionState(null);
      setHighlighterMenuOpen(false);
      setNoteInputOpen(false);
      setNoteDraft('');
      window.getSelection()?.removeAllRanges();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '笔记保存失败，请重试');
    }
  };

  const handleAddBookmark = async () => {
    if (activeBookmark) {
      setBookmarkPulse(true);
      window.setTimeout(() => setBookmarkPulse(false), 550);
      notify('info', '该位置已有书签');
      return;
    }
    try {
      const created = await api.createBookmark({
        bookId,
        title: chapterTitle || location.chapterTitle || `进度 ${location.percentage.toFixed(1)}%`,
        locator: location.locator || `ch:${chapterIndex}`,
        chapterIndex,
        percentage: location.percentage,
        excerpt: (selectionState?.text || paragraphs[0] || '').slice(0, 160),
      });
      setBookmarks((prev) => [created, ...prev]);
      setBookmarkPulse(true);
      window.setTimeout(() => setBookmarkPulse(false), 650);
      notify('success', '书签已添加');
    } catch {
      notify('error', '书签保存失败，请重试');
    }
  };

  const handleJumpToRecord = useCallback(
    async (record: {
      kind: 'note' | 'annotation';
      chapterIndex: number;
      locator: string;
      annotation?: AnnotationItem;
      excerpt?: string;
    }) => {
      setNotesOpen(false);
      setBookmarksOpen(false);

      if (foliateRef.current) {
        if (record.annotation) {
          const ok = await foliateRef.current.jumpToAnnotation(record.annotation);
          if (!ok) notify('info', '已跳转至所在位置');
        } else {
          await foliateRef.current.setProgress(record.locator || record.chapterIndex);
        }
        return;
      }

      if (isTextBook) {
        if (!isSingleDocTextRef.current && styleRef.current.mode === 'scroll') {
          const parsed = record.locator ? parseTextLocator(record.locator) : null;
          setTextJumpReq({
            seq: ++textJumpSeqRef.current,
            chapterIndex: record.chapterIndex,
            ratio: parsed?.ratio ?? 0,
            edge: 'ratio',
            highlightAnnotationId: record.annotation?.id,
            highlightExcerpt: record.excerpt,
            instant: false,
          });
          return;
        }
        if (record.chapterIndex !== chapterIndex) {
          await jumpToLocation(record.locator || `ch:${record.chapterIndex}`);
        } else if (record.locator && !record.annotation) {
          await jumpToLocation(record.locator);
        }

        // 等待两帧让新章节 DOM 排版完成后精确定位到批注元素所在页码并闪烁提示
        window.setTimeout(() => {
          const inner = textInnerRef.current;
          const scroller = textScrollRef.current;
          if (!inner || !scroller) return;

          const annId = record.annotation?.id;
          let matchedEls: HTMLElement[] = [];
          if (annId) {
            matchedEls = Array.from(inner.querySelectorAll<HTMLElement>(`[data-annotation-ids~="${annId}"]`));
          } else if (record.excerpt) {
            const p = Array.from(inner.querySelectorAll<HTMLElement>('p')).find((node) =>
              node.textContent?.includes(record.excerpt!.slice(0, 24)),
            );
            if (p) matchedEls = [p];
          }

          const targetEl = matchedEls[0];
          if (!targetEl) {
            if (record.annotation) notify('info', '已跳转至所在章节，但原句在当前文本中定位异常');
            return;
          }

          const mode = styleRef.current.mode;
          if (mode === 'scroll') {
            targetEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
          } else {
            const metrics = textPageMetrics(scroller, mode, styleRef.current.marginX);
            textMetricsRef.current = metrics;
            const elRect = targetEl.getBoundingClientRect();
            const contRect = scroller.getBoundingClientRect();
            let targetPage = 0;
            if (mode === 'vertical') {
              const distFromRight = -scroller.scrollLeft + (contRect.right - elRect.right);
              targetPage = Math.max(0, Math.min(metrics.total - 1, Math.floor(Math.max(0, distFromRight) / Math.max(1, metrics.stride))));
            } else {
              const absX = scroller.scrollLeft + (elRect.left - contRect.left);
              targetPage = Math.max(0, Math.min(metrics.total - 1, Math.floor(Math.max(0, absX) / Math.max(1, metrics.stride))));
            }
            suppressScrollSyncRef.current = true;
            horizontalPageScroll(scroller, targetPage, metrics.stride, true);
            textPosRef.current = { chapterIndex: record.chapterIndex, page: targetPage, ratio: 0 };
            setTxtPage(targetPage);
            requestAnimationFrame(() => {
              suppressScrollSyncRef.current = false;
            });
          }

          matchedEls.forEach((el) => {
            el.classList.remove('ma-annotation-flash');
            void el.offsetWidth;
            el.classList.add('ma-annotation-flash');
          });
          window.setTimeout(() => {
            matchedEls.forEach((el) => el.classList.remove('ma-annotation-flash'));
          }, 1650);
        }, 140);
        return;
      }

      if (record.locator) {
        await jumpToLocation(record.locator);
      }
    },
    [chapterIndex, isTextBook, jumpToLocation, notify],
  );

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    if (foliateRef.current) setSearchHits(await foliateRef.current.search(searchQuery));
    else if (pdfRef.current) setSearchHits(await pdfRef.current.search(searchQuery));
    else if (serverTextRef.current) setSearchHits(await serverTextRef.current.search(searchQuery));
  };

  const handleReencode = async (encoding: string) => {
    if (!serverTextRef.current) return;
    try {
      const nextM = await api.reencodeTxt(bookId, encoding);
      setManifest(nextM);
      const loaded = await serverTextRef.current.loadChapter(chapterIndex);
      setChapterTitle(loaded.title);
      setChapterText(loaded.content);
      setToc(nextM.chapters.map((c) => ({ id: `ch-${c.index}`, label: c.title, href: `ch:${c.index}`, chapterIndex: c.index })));
      notify('success', `已使用 ${encoding.toUpperCase()} 重新解码并分章`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '编码切换失败');
    }
  };

  // PDF：把当前页文字同步给 AI 伴读作为上下文（pdf.js getTextContent；扫描件为空）
  useEffect(() => {
    if (manifest?.format !== 'pdf') {
      setPdfPageText('');
      return;
    }
    const adapter = pdfRef.current;
    if (!adapter) return;
    let cancelled = false;
    const pageNum = adapter.getCurrentPageNumber();
    void adapter
      .getPageText(pageNum)
      .then((txt) => {
        if (!cancelled) setPdfPageText(txt);
      })
      .catch(() => {
        if (!cancelled) setPdfPageText('');
      });
    return () => {
      cancelled = true;
    };
  }, [manifest?.format, location.locator, location.pageNumber, loading]);

  const surroundingContext = useMemo(() => {
    const activeText = foliateRef.current?.getActiveText() || '';
    if (!chapterText) {
      // PDF 没有 chapterText / foliate 文本：用当前页文字兜底，AI 才能“解析”到内容
      const source = activeText || pdfPageText;
      return {
        before: source.slice(0, 500),
        paragraph: selectionState?.text || source.slice(0, 600),
        after: source.slice(500, 1000),
        fullChapter: source,
      };
    }
    const anchor = selectionState?.text || '';
    const idx = anchor ? chapterText.indexOf(anchor) : 0;
    const pos = idx >= 0 ? idx : 0;
    return {
      before: chapterText.slice(Math.max(0, pos - 500), pos),
      paragraph: chapterText.slice(pos, pos + Math.max(anchor.length, 300)),
      after: chapterText.slice(pos + anchor.length, pos + anchor.length + 500),
      fullChapter: chapterText,
    };
  }, [chapterText, selectionState?.text, pdfPageText]);

  const palette = resolveThemePalette(style);
  const effectiveDual = (style.mode === 'dual' || style.mode === 'comic-dual') && !isNarrow;
  const isFoliate = manifest && ['epub', 'mobi', 'azw3', 'fb2'].includes(manifest.format);
  const isPdf = manifest?.format === 'pdf';
  const isComic = manifest && (manifest.format === 'cbz' || manifest.format === 'cbr');
  const isTextFormat = manifest && ['txt', 'md', 'html'].includes(manifest.format);
  const doodleLocationKey = location.locator || `ch:${chapterIndex}`;

  const effectiveLayoutMode: ReadingLayoutMode = effectiveDual ? 'dual' : style.mode === 'vertical' ? 'vertical' : 'single';

  return (
    <div
      ref={rootStageRef}
      onMouseMove={(e) => {
        if (style.readingRuler) setRulerY(e.clientY);
      }}
      style={
        {
          backgroundColor: READER_CHROME_PALETTE.bg,
          color: READER_CHROME_PALETTE.text,
          '--reader-stage-bg': palette.stageBg,
          '--reader-surface-bg': palette.bg,
          '--reader-text-color': palette.text,
          '--reader-muted-color': palette.muted,
          '--reader-accent-color': palette.accent,
          '--reader-page-shadow': palette.pageShadow,
          '--reader-gutter-bg': palette.gutterBg,
          '--reader-edge-border': palette.surfaceBorder,
          // 浏览器全屏安全区（0 或 40px），供面板 / 悬浮层做 top 偏移
          '--ma-fs-top': `${browserFullscreenTopInset}px`,
        } as React.CSSProperties
      }
      className="fixed inset-0 z-[150] flex flex-col overflow-hidden"
    >
      {/* Layer 3: 操作界面 UI Chrome（始终保持午夜黑金 / 深石墨稳重视觉，绝不随阅读纸张颜色反转） */}
      {!focusMode && (
        <header
          style={{
            backgroundColor: READER_CHROME_PALETTE.bg,
            borderColor: READER_CHROME_PALETTE.border,
            color: READER_CHROME_PALETTE.text,
            // 浏览器全屏：把工具条整体下移到可点击区域，同时顶部留白仍是栏头底色
            ...(browserFullscreenTopInset
              ? { paddingTop: browserFullscreenTopInset, height: 56 + browserFullscreenTopInset }
              : null),
          }}
          className="h-14 border-b px-4 flex items-center justify-between gap-3 shrink-0"
        >
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onExit}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs border border-[var(--chrome-border)] hover:border-[var(--chrome-accent)] cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              返回书架
            </button>
            <div className="min-w-0">
              <h1 className="text-sm font-medium truncate text-[var(--chrome-text)]">{manifest?.title || '加载中...'}</h1>
              <p className="text-[11px] text-[var(--chrome-muted)] truncate">
                {manifest?.author}
                {location.chapterTitle ? ` · ${location.chapterTitle}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            {manifest?.format === 'txt' && (
              <select
                value={manifest.encoding || 'utf8'}
                onChange={(e) => void handleReencode(e.target.value)}
                title="切换 TXT 字符编码（防乱码）"
                className="px-2 py-1 text-[11px] bg-[#1A1919] text-[var(--chrome-text)] border border-[var(--chrome-border)] cursor-pointer"
              >
                {manifest.supportedEncodings.map((enc) => (
                  <option key={enc} value={enc} className="bg-[#181717] text-[#E6E0D6]">
                    {enc.toUpperCase()}
                  </option>
                ))}
              </select>
            )}

            {isPdf && (
              <PdfZoomToolbar
                zoomMode={pdfZoomUi.zoomMode}
                effectiveScale={pdfZoomUi.effectiveScale}
                onZoomIn={() => void pdfRef.current?.zoomIn()}
                onZoomOut={() => void pdfRef.current?.zoomOut()}
                onPreviewScale={(scale) => pdfRef.current?.previewScale(scale)}
                onCommitScale={(scale) => void pdfRef.current?.commitPreviewScale(scale)}
                onSelectPreset={(scale) => void pdfRef.current?.setScale(scale)}
                onSelectFitMode={(fit) => void pdfRef.current?.setFitMode(fit)}
              />
            )}

            {historyStack.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const prev = historyStack[historyStack.length - 1];
                  setHistoryStack((h) => h.slice(0, -1));
                  if (prev) void jumpToLocation(prev.locator || prev.percentage, false);
                }}
                title="回退历史位置"
                className="p-2 hover:bg-white/10 cursor-pointer"
              >
                <History className="w-4 h-4" />
              </button>
            )}

            <button type="button" onClick={() => setTocOpen((v) => !v)} title="目录" className="p-2 hover:bg-white/10 cursor-pointer">
              <List className="w-4 h-4" />
            </button>
            <button type="button" onClick={() => setSearchOpen((v) => !v)} title="书内搜索" className="p-2 hover:bg-white/10 cursor-pointer">
              <Search className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => void handleAddBookmark()}
              title={activeBookmark ? '该位置已有书签' : '添加书签'}
              data-testid="reader-add-bookmark-btn"
              className={`p-2 hover:bg-white/10 cursor-pointer transition-transform duration-200 ${
                bookmarkPulse ? 'scale-125 text-[var(--gold-highlight)]' : activeBookmark ? 'text-[var(--gold-primary)]' : ''
              }`}
            >
              <Bookmark className="w-4 h-4" fill={activeBookmark ? 'currentColor' : 'none'} />
            </button>
            <button type="button" onClick={() => setBookmarksOpen((v) => !v)} title="书签列表" className="p-2 hover:bg-white/10 cursor-pointer">
              <BookOpen className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setNotesOpen((v) => !v);
                setBookmarksOpen(false);
                setStyleOpen(false);
                setTocOpen(false);
                setSearchOpen(false);
                setAiOpen(false);
              }}
              title="本书笔记"
              data-testid="reader-notes-btn"
              className={`px-2 py-1.5 flex items-center gap-1 hover:bg-white/10 cursor-pointer text-xs ${
                notesOpen ? 'text-[var(--gold-highlight)] bg-white/10' : ''
              }`}
            >
              <NotebookPen className="w-4 h-4" />
              <span className="hidden md:inline">笔记</span>
              {totalNotesAndAnnotations > 0 && (
                <span
                  data-testid="reader-notes-badge"
                  className="px-1 py-0.2 text-[10px] font-mono-archive bg-[var(--gold-primary)]/20 text-[var(--gold-highlight)] border border-[var(--gold-primary)]/40 leading-tight"
                >
                  {totalNotesAndAnnotations}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setDoodleActive((v) => !v)}
              title="页面涂鸦"
              className={`p-2 cursor-pointer ${doodleActive ? 'text-[var(--gold-highlight)] bg-white/10' : 'hover:bg-white/10'}`}
            >
              <PenLine className="w-4 h-4" />
            </button>
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  if (!autoTurn) {
                    setAutoTurn(true);
                    setAutoTurnPanelOpen(true);
                  } else {
                    // 已在自动翻页中：再次点击只是收回/调出配置，不打断翻页
                    setAutoTurnPanelOpen((v) => !v);
                  }
                }}
                aria-pressed={autoTurn}
                title={autoTurn ? `自动翻页进行中（每 ${style.autoPageInterval} 秒）· 点击${autoTurnPanelOpen ? '收起' : '展开'}设置` : '自动翻页'}
                className={`p-2 cursor-pointer ${autoTurn ? 'text-[var(--gold-highlight)] bg-white/10' : 'hover:bg-white/10'}`}
              >
                {autoTurn ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
              </button>
              {autoTurn && autoTurnPanelOpen && (
                <div
                  style={{
                    backgroundColor: READER_CHROME_PALETTE.elevated,
                    borderColor: READER_CHROME_PALETTE.border,
                    color: READER_CHROME_PALETTE.text,
                  }}
                  className="absolute right-0 top-9 z-50 w-60 border p-2.5 shadow-2xl text-[11px]"
                >
                  <div className="flex items-center justify-between mb-1.5 gap-2">
                    <span className="font-medium text-[var(--gold-highlight)]">自动翻页</span>
                    <span className="font-mono-archive text-[var(--gold-primary)]">{style.autoPageInterval} 秒/页</span>
                    <button
                      type="button"
                      onClick={() => setAutoTurnPanelOpen(false)}
                      title="最小化（继续自动翻页）"
                      className="p-0.5 border border-[var(--border-subtle)] hover:border-[var(--gold-primary)] cursor-pointer"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                  </div>
                  <input
                    type="range"
                    min={2}
                    max={90}
                    step={1}
                    value={style.autoPageInterval}
                    onChange={(e) => updateStyle((prev) => ({ ...prev, autoPageInterval: Number(e.target.value) }))}
                    className="w-full accent-[var(--gold-primary)] cursor-pointer"
                  />
                  <div className="flex items-center justify-between mt-1.5">
                    <button
                      type="button"
                      onClick={() => void handleNext()}
                      className="px-1.5 py-0.5 border border-[var(--border-subtle)] hover:border-[var(--gold-primary)] cursor-pointer"
                    >
                      立即翻一页
                    </button>
                    <button
                      type="button"
                      onClick={() => setAutoTurn(false)}
                      className="px-1.5 py-0.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      停止
                    </button>
                  </div>
                </div>
              )}
            </div>
            <button
              type="button"
              data-testid="reader-tts-btn"
              onClick={() => setTtsOpen((v) => !v)}
              title="智能听书"
              className={`p-2 cursor-pointer ${
                ttsPlayState === 'playing' || ttsPlayState === 'loading'
                  ? 'text-[var(--gold-highlight)] bg-white/10'
                  : ttsOpen
                    ? 'text-[var(--gold-primary)] bg-white/10'
                    : 'hover:bg-white/10'
              }`}
            >
              <Volume2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setAiOpen((v) => !v)}
              title="AI 伴读"
              className="p-2 text-[var(--gold-primary)] hover:bg-white/10 cursor-pointer"
            >
              <Sparkles className="w-4 h-4" />
            </button>
            <button type="button" onClick={() => setStyleOpen((v) => !v)} title="排版设置" className="p-2 hover:bg-white/10 cursor-pointer">
              <Settings2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setShortcutModalOpen(true)}
              title="快捷键设置"
              className="hidden md:inline-flex px-2 py-1 text-[10px] font-mono-archive border border-[var(--border-subtle)] hover:border-[var(--gold-primary)] cursor-pointer"
            >
              {focusKey}
            </button>
            <button type="button" onClick={() => setFocusMode(true)} title={`专注阅读 (${focusKey})`} className="p-2 hover:bg-white/10 cursor-pointer">
              <Maximize2 className="w-4 h-4" />
            </button>
          </div>
        </header>
      )}

      {/* Layer 1: 阅读环境 Reading Stage（柔和渐变与环境空间感，杜绝黑色硬边框包围纸张） */}
      <div
        data-reader-stage="true"
        style={{
          backgroundColor: palette.stageBg,
          backgroundImage: palette.stageGradient,
          filter: style.brightness !== 100 ? `brightness(${style.brightness}%)` : undefined,
        }}
        className={`relative flex-1 overflow-hidden flex items-center justify-center transition-colors duration-200 ${
          focusMode ? 'p-0 sm:px-6 sm:py-4' : 'p-0 sm:px-5 sm:py-3.5 lg:px-8 lg:py-4'
        }`}
      >
        {/* Layer 2: 阅读页面 Reading Surface（承载正文文字、纹理质感、柔和投影与主题协调中缝） */}
        <div
          ref={canvasRef}
          data-reader-surface="true"
          style={{
            backgroundColor: palette.bg,
            color: palette.text,
            boxShadow: palette.pageShadow,
            borderColor: palette.surfaceBorder,
          }}
          className={`relative w-full h-full max-w-[1440px] overflow-hidden flex flex-col border transition-shadow duration-200 ${palette.surfaceTextureClass}`}
        >
          {/* Optional Running Book Header inside Reading Surface */}
          {style.showHeader && !focusMode && (
            <div
              style={{ borderColor: palette.border, color: palette.muted }}
              className="px-6 py-1.5 text-[11px] border-b flex items-center justify-between shrink-0"
            >
              <span>{manifest?.title}</span>
              <span>{chapterTitle || location.chapterTitle}</span>
            </div>
          )}

          <div className="relative flex-1 overflow-hidden flex flex-col">
        {focusMode && (
          <button
            type="button"
            onClick={() => setFocusMode(false)}
            title={`退出专注 (${focusKey} / Esc)`}
            style={{ top: 'calc(0.75rem + var(--ma-fs-top, 0px))' }}
            className="fixed right-3 z-50 p-2 bg-[#121213]/85 border border-[var(--chrome-border)] text-[var(--chrome-accent)] hover:text-[var(--chrome-accent-hover)] cursor-pointer"
          >
            <Minimize2 className="w-4 h-4" />
          </button>
        )}

        {loading && (
          <div
            style={{ backgroundColor: palette.bg, color: palette.text }}
            className="absolute inset-0 z-[25] flex items-center justify-center text-sm opacity-80"
          >
            正在解析与排版书籍内容...
          </div>
        )}

        {loadError && (
          <div className="relative z-20 flex-1 flex flex-col items-center justify-center p-6 text-center">
            <p className="text-sm text-red-400 max-w-md">{loadError}</p>
            <button
              type="button"
              onClick={onExit}
              className="mt-4 px-4 py-2 text-xs bg-[var(--gold-primary)] text-[#0B0B0C] cursor-pointer"
            >
              返回书架
            </button>
          </div>
        )}

        {/* Foliate / PDF mount host — never use display:none while loading so foliate-js always measures real viewport dimensions */}
        <div
          ref={adapterHostRef}
          onMouseUp={isPdf ? handleTextMouseUp : undefined}
          className={`absolute inset-0 w-full h-full ${isPdf ? 'overflow-auto' : 'overflow-hidden'} ${
            !loadError && (!manifest || isFoliate || isPdf) ? 'visible' : 'invisible pointer-events-none'
          }`}
        />

        {/* TXT / Markdown / HTML viewport */}
        {!loading && !loadError && isTextFormat && (
          <div
            ref={textScrollRef}
            onMouseUp={!isSingleDocText && style.mode === 'scroll' ? undefined : handleTextMouseUp}
            style={{
              padding: `${style.marginY}px ${style.marginX}px`,
              fontFamily: resolveFontCss(style.fontFamily),
              fontSize: `${style.fontSize}px`,
              fontWeight: style.fontWeight,
              lineHeight: style.lineHeight,
              // 竖排：容器本身进入 vertical-rl + rtl，滚动原点落在右侧，向左翻页（滚动位置为负值）
              ...(style.mode === 'vertical' ? { writingMode: 'vertical-rl' as const, direction: 'rtl' as const } : null),
            }}
            className={`flex-1 ${
              style.mode === 'scroll'
                ? 'overflow-y-auto'
                : style.mode === 'vertical'
                  ? 'overflow-x-auto overflow-y-hidden'
                  : 'overflow-hidden'
            }`}
          >
            {!isSingleDocText && style.mode === 'scroll' ? (
              <TextContinuousStream
                bookId={bookId}
                totalChapters={Math.max(1, manifest.chapters.length || 1)}
                initialChapterIndex={chapterIndex}
                initialRatio={textPosRef.current.ratio}
                initialContent={chapterText || streamInitRef.current.content}
                initialTitle={chapterTitle || streamInitRef.current.title}
                loadChapter={loadTextChapterForStream}
                style={style}
                annotations={annotations}
                isDark={palette.isDark}
                accentColor={palette.accent}
                activeChapterIndex={chapterIndex}
                ttsActiveChapter={ttsActiveAnchor?.chapterIndex ?? null}
                ttsParaIdx={ttsActiveAnchor?.paraIndex ?? null}
                ttsInteractive={ttsOpen}
                jumpRequest={textJumpReq}
                scrollerRef={textScrollRef}
                onTtsSelectParagraph={(chIdx, pIdx, paras) => {
                  void startTtsFromParagraph(chIdx, pIdx, paras);
                }}
                onActiveChapterChange={handleStreamActiveChapterChange}
                onTextSelection={(sel) => {
                  setHighlighterMenuOpen(false);
                  if (!sel) {
                    setSelectionState(null);
                    return;
                  }
                  setSelectionState({
                    text: sel.text,
                    locator: location.locator || `ch:${sel.chapterIndex}`,
                    chapterIndex: sel.chapterIndex,
                    chapterTitle: sel.chapterTitle,
                    paraIndex: sel.paraIndex,
                    prefix: sel.prefix,
                    suffix: sel.suffix,
                    startOffset: sel.startOffset,
                    endOffset: sel.endOffset,
                    x: Math.max(16, Math.min(window.innerWidth - 400, sel.rect.left)),
                    y: Math.max(60, sel.rect.top - 52),
                  });
                }}
              />
            ) : (
              <TextChapterBody
                innerRef={textInnerRef}
                format={manifest.format}
                chapterText={chapterText}
                chapterIndex={chapterIndex}
                chapterTitle={chapterTitle}
                paragraphs={paragraphs}
                style={style}
                effectiveDual={effectiveDual}
                annotations={annotations}
                ttsParaIdx={ttsActiveAnchor?.chapterIndex === chapterIndex ? ttsActiveAnchor.paraIndex : null}
                ttsSentenceRange={
                  ttsActiveAnchor?.chapterIndex === chapterIndex &&
                  ttsActiveAnchor.startInPara !== undefined &&
                  ttsActiveAnchor.endInPara !== undefined
                    ? { start: ttsActiveAnchor.startInPara, end: ttsActiveAnchor.endInPara }
                    : null
                }
                ttsInteractive={ttsOpen && manifest.format === 'txt'}
                onTtsSelectParagraph={(pIdx) => {
                  void startTtsFromParagraph(chapterIndex, pIdx, paragraphs);
                }}
                isDark={palette.isDark}
                accentColor={palette.accent}
              />
            )}
          </div>
        )}

        {/* Comic CBZ / CBR Viewport */}
        {!loading && !loadError && isComic && (
          <div ref={comicHostRef} className="flex-1 overflow-auto flex items-center justify-center p-4">
            {style.mode === 'scroll' ? (
              <div className="space-y-4 max-w-4xl mx-auto">
                {comicPages.map((p) => (
                  <img
                    key={p.index}
                    src={withPinTokenQuery(p.url)}
                    alt={p.name}
                    className="w-full h-auto border border-[var(--border-subtle)]"
                  />
                ))}
              </div>
            ) : (
              <div className={`flex items-center justify-center gap-3 max-h-full ${style.mode === 'comic-dual' && !isNarrow ? 'flex-row' : ''}`}>
                {comicPages[comicIndex] && (
                  <img
                    src={withPinTokenQuery(comicPages[comicIndex].url)}
                    alt={comicPages[comicIndex].name}
                    className="max-h-[82vh] w-auto object-contain border border-[var(--border-subtle)] shadow-2xl"
                  />
                )}
                {style.mode === 'comic-dual' && !isNarrow && comicPages[comicIndex + 1] && (
                  <img
                    src={withPinTokenQuery(comicPages[comicIndex + 1].url)}
                    alt={comicPages[comicIndex + 1].name}
                    className="max-h-[82vh] w-auto object-contain border border-[var(--border-subtle)] shadow-2xl"
                  />
                )}
              </div>
            )}
          </div>
        )}

        {/* 统一翻页动画与真实纸张翻动渲染舞台 */}
        <div
          ref={transitionOverlayRef}
          aria-hidden
          className="pointer-events-none absolute inset-0 z-[18] overflow-hidden"
        />

        {/* Canvas Doodle Layer */}
        {manifest && (
          <CanvasDoodleLayer
            bookId={bookId}
            locationKey={doodleLocationKey}
            active={doodleActive}
            onClose={() => setDoodleActive(false)}
          />
        )}

        {/* 双栏对开：仅非 PDF 文本/EPUB 使用全阅读器中心书脊（PDF 双页由 PdfAdapter 仅在两页交界处绘制装订阴影） */}
        {effectiveDual && !isPdf && (
          <div
            aria-hidden
            data-book-spine="true"
            className="ma-book-gutter pointer-events-none absolute inset-y-0 left-1/2 z-[20]"
            style={{
              width: `${Math.max(16, Math.min(52, style.marginX))}px`,
              transform: 'translate3d(-50%, 0, 0)',
            }}
          />
        )}

        {/* 自动翻页已开启但配置已最小化：保留轻量状态条，随时可调出设置或停止 */}
        {autoTurn && !autoTurnPanelOpen && (
          <div
            style={{
              backgroundColor: READER_CHROME_PALETTE.elevated,
              borderColor: READER_CHROME_PALETTE.border,
              color: READER_CHROME_PALETTE.text,
            }}
            className="absolute bottom-3 right-3 z-[22] flex items-center gap-2 border px-2.5 py-1.5 text-[11px] shadow-xl"
          >
            <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--chrome-accent)] animate-pulse" />
            <span className="font-medium text-[var(--chrome-accent-hover)]">自动翻页</span>
            <span className="font-mono-archive text-[var(--chrome-accent)]">{style.autoPageInterval}s/页</span>
            <button
              type="button"
              onClick={() => setAutoTurnPanelOpen(true)}
              title="展开自动翻页设置"
              className="px-1.5 py-0.5 border border-[var(--chrome-border)] hover:border-[var(--chrome-accent)] cursor-pointer"
            >
              设置
            </button>
            <button
              type="button"
              onClick={() => setAutoTurn(false)}
              title="停止自动翻页"
              className="px-1 py-0.5 opacity-70 hover:opacity-100 cursor-pointer"
            >
              停止
            </button>
          </div>
        )}

        {/* Reading Ruler overlay */}
        {style.readingRuler && rulerY !== null && (
          <div
            style={{ top: `${rulerY - 18}px` }}
            className="pointer-events-none fixed left-0 right-0 h-9 border-y border-[var(--gold-primary)]/45 bg-[var(--gold-primary)]/[0.06] z-30"
          />
        )}
          </div>
        </div>
      </div>

      {/* Layer 3: 统一黑金底部阅读进度控制栏 */}
      {!focusMode && (
        <ReaderProgressBar
          progress={progress}
          chapters={manifest?.chapters ?? []}
          singleDocumentFlow={isSingleDocText}
          showPageNumber={style.showPageNumber}
          showFooter={style.showFooter}
          onPrev={handlePrev}
          onNext={handleNext}
          onSeekStart={handleSeekStart}
          onSeekCommit={handleSeekCommit}
          onSeekCancel={handleSeekCancel}
          getPreviewChapterTitle={getSeekPreviewChapterTitle}
        />
      )}

      {/* Selection Floating Toolbar */}
      {selectionState && (
        <div
          data-testid="selection-annotation-toolbar"
          style={{ left: `${selectionState.x}px`, top: `${selectionState.y}px` }}
          className="fixed z-50 bg-[#181717] border border-[var(--gold-primary)]/55 shadow-2xl px-2 py-1.5 flex flex-col gap-1.5 text-xs"
        >
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setHighlighterMenuOpen((v) => !v)}
              title="荧光笔（选择颜色或自定义 HEX）"
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 border cursor-pointer ${
                highlighterMenuOpen
                  ? 'border-[var(--gold-primary)] bg-[var(--gold-primary)]/20 text-[var(--gold-highlight)]'
                  : 'border-transparent hover:bg-white/10'
              }`}
            >
              <span
                style={{ backgroundColor: customHighlightHex }}
                className="w-3 h-3 border border-white/30 inline-block"
              />
              荧光笔
            </button>
            <button
              type="button"
              onClick={() => void handleAddAnnotation('underline', palette.accent)}
              className="px-1.5 py-0.5 hover:bg-white/10 underline underline-offset-4 cursor-pointer"
            >
              下划线
            </button>
            <button
              type="button"
              onClick={() => void handleAddAnnotation('wavy', '#D97706')}
              className="px-1.5 py-0.5 hover:bg-white/10 underline decoration-wavy underline-offset-4 cursor-pointer"
            >
              波浪线
            </button>
            <button
              type="button"
              onClick={() => void handleAddAnnotation('strike', '#9E9589')}
              className="px-1.5 py-0.5 hover:bg-white/10 line-through cursor-pointer"
            >
              删除线
            </button>
            <button
              type="button"
              onClick={() => setNoteInputOpen(true)}
              title="添加笔记"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 hover:bg-white/10 text-[var(--gold-primary)] cursor-pointer"
            >
              <NotebookPen className="w-3.5 h-3.5" />
              笔记
            </button>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(selectionState.text);
                notify('info', '已复制选中原文');
                setSelectionState(null);
              }}
              title="复制原文"
              className="p-1 hover:bg-white/10 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setPendingAiPrompt(`请解释以下词句的含义、出处与上下文语境：\n“${selectionState.text}”`);
                setAiOpen(true);
              }}
              title="查词 / AI 解释"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[var(--gold-highlight)] hover:bg-white/10 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" />
              释义
            </button>
            <button
              type="button"
              onClick={() => {
                setPendingAiPrompt(`请准确翻译以下文本：\n“${selectionState.text}”`);
                setAiOpen(true);
              }}
              title="翻译"
              className="p-1 hover:bg-white/10 cursor-pointer"
            >
              <Languages className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              data-testid="selection-tts-start"
              onClick={() => {
                void handleStartTtsFromSelection();
              }}
              title="从此处开始听书"
              className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[var(--gold-highlight)] hover:bg-white/10 cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5" />
              从此听书
            </button>
            <button
              type="button"
              onClick={() => {
                setSelectionState(null);
                setHighlighterMenuOpen(false);
              }}
              className="p-1 opacity-60 hover:opacity-100 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {highlighterMenuOpen && (
            <div className="pt-1.5 border-t border-[var(--border-subtle)] flex items-center gap-1.5 flex-wrap">
              {HIGHLIGHTER_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  title={preset.label}
                  onClick={() => {
                    setCustomHighlightHex(preset.hex);
                    void handleAddAnnotation('highlight', preset.hex);
                  }}
                  style={{ backgroundColor: preset.hex }}
                  className="w-5 h-5 border border-white/30 hover:scale-110 transition-transform cursor-pointer"
                />
              ))}
              <input
                type="color"
                aria-label="自定义荧光笔颜色"
                value={customHighlightHex}
                onChange={(e) => setCustomHighlightHex(e.target.value.toUpperCase())}
                className="w-6 h-5 bg-transparent border border-[var(--border-subtle)] cursor-pointer p-0"
              />
              <input
                type="text"
                aria-label="自定义颜色 HEX"
                value={customHighlightHex}
                onChange={(e) => setCustomHighlightHex(e.target.value)}
                placeholder="#F3DF9A"
                className="w-20 px-1.5 py-0.5 text-[11px] font-mono-archive bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
              />
              <button
                type="button"
                onClick={() => void handleAddAnnotation('highlight', normalizeHexColor(customHighlightHex, '#D9B277'))}
                className="px-2 py-0.5 text-[11px] bg-[var(--gold-primary)] text-[#0B0B0C] font-medium cursor-pointer"
              >
                应用
              </button>
            </div>
          )}
        </div>
      )}

      {/* Quick Markdown Note Modal */}
      {noteInputOpen && selectionState && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[#181717] border border-[var(--gold-primary)]/45 p-5 space-y-3">
            <h4 className="text-sm font-medium text-[var(--text-primary)]">添加笔记</h4>
            <p className="text-xs text-[var(--gold-primary)] border-l-2 border-[var(--gold-primary)] pl-2.5 line-clamp-3">
              {selectionState.text}
            </p>
            <textarea
              rows={4}
              autoFocus
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              placeholder="写下你的笔记或感悟（支持 Markdown）..."
              className="w-full p-2.5 bg-[#0B0B0C] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] focus:outline-none"
            />
            <p className="text-[10px] leading-relaxed text-[var(--text-secondary)]">
              仅保存为笔记，不会在正文添加高亮或下划线；需要标记文字请改用荧光笔 / 下划线 / 波浪线 / 删除线。
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setNoteInputOpen(false)} className="px-3 py-1.5 text-xs border border-[var(--border-subtle)] cursor-pointer">
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleAddSelectionNote()}
                className="px-4 py-1.5 text-xs bg-[var(--gold-primary)] text-[#0B0B0C] font-medium cursor-pointer"
              >
                保存笔记
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TOC Drawer */}
      {tocOpen && (
        <aside
          className="fixed left-0 bottom-0 w-72 z-40 bg-[#141314] border-r border-[var(--gold-primary)]/35 flex flex-col"
          style={{ top: 'calc(3.5rem + var(--ma-fs-top, 0px))' }}
        >
          <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--gold-primary)]">目录 ({toc.length})</span>
            <button type="button" onClick={() => setTocOpen(false)} className="p-1 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]">
            {toc.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  void jumpToLocation(item.href);
                  setTocOpen(false);
                }}
                className={`w-full text-left px-4 py-2.5 text-xs hover:bg-white/5 cursor-pointer ${
                  item.chapterIndex === chapterIndex ? 'text-[var(--gold-highlight)] font-medium' : 'text-[var(--text-primary)]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </aside>
      )}

      {/* Search Drawer */}
      {searchOpen && (
        <aside className="fixed right-0 bottom-0 w-80 z-40 bg-[#141314] border-l border-[var(--gold-primary)]/35 flex flex-col" style={{ top: 'calc(3.5rem + var(--ma-fs-top, 0px))' }}>
          <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--gold-primary)]">书内全文检索</span>
            <button type="button" onClick={() => setSearchOpen(false)} className="p-1 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          <form onSubmit={handleSearch} className="p-3 border-b border-[var(--border-subtle)] flex gap-2">
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="输入关键词..."
              className="flex-1 px-2.5 py-1.5 bg-[#0B0B0C] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
            />
            <button type="submit" className="px-3 py-1.5 bg-[var(--gold-primary)] text-[#0B0B0C] text-xs font-medium cursor-pointer">
              搜索
            </button>
          </form>
          <div className="flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)]">
            {searchHits.map((h, i) => (
              <button
                key={i}
                type="button"
                onClick={() => {
                  void jumpToLocation(h.locator);
                }}
                className="w-full text-left p-3 hover:bg-white/5 space-y-1 cursor-pointer"
              >
                <div className="text-[11px] font-medium text-[var(--gold-primary)]">{h.title}</div>
                <div className="text-xs text-[var(--text-secondary)] line-clamp-2">{h.excerpt}</div>
              </button>
            ))}
          </div>
        </aside>
      )}

      {/* Bookmarks & Annotations Drawer */}
      {bookmarksOpen && (
        <aside className="fixed right-0 bottom-0 w-80 z-40 bg-[#141314] border-l border-[var(--gold-primary)]/35 flex flex-col" style={{ top: 'calc(3.5rem + var(--ma-fs-top, 0px))' }}>
          <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
            <span className="text-xs font-medium text-[var(--gold-primary)]">本书书签与批注</span>
            <button type="button" onClick={() => setBookmarksOpen(false)} className="p-1 cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-3 space-y-4">
            <div>
              <h4 className="text-[11px] font-mono-archive text-[var(--text-secondary)] mb-2">BOOKMARKS ({bookmarks.length})</h4>
              <div className="space-y-2">
                {bookmarks.map((bm) => (
                  <div key={bm.id} className="p-2.5 bg-[#181717] border border-[var(--border-subtle)] flex justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void jumpToLocation(bm.locator);
                        setBookmarksOpen(false);
                      }}
                      className="text-left min-w-0 flex-1 cursor-pointer"
                    >
                      <div className="text-xs text-[var(--text-primary)] truncate">{bm.title}</div>
                      <div className="text-[11px] text-[var(--gold-primary)] font-mono-archive">{bm.percentage.toFixed(1)}%</div>
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          await api.deleteBookmark(bm.id);
                          setBookmarks((b) => b.filter((x) => x.id !== bm.id));
                          notify('info', '已移除书签');
                        } catch {
                          notify('error', '移除书签失败');
                        }
                      }}
                      className="text-xs text-[var(--text-secondary)] hover:text-red-400 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div>
              <h4 className="text-[11px] font-mono-archive text-[var(--text-secondary)] mb-2">ANNOTATIONS ({annotations.length})</h4>
              <div className="space-y-2">
                {annotations.map((a) => (
                  <div key={a.id} className="p-2.5 bg-[#181717] border border-[var(--border-subtle)] space-y-1">
                    <div className="flex justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          void jumpToLocation(a.locator);
                          setBookmarksOpen(false);
                        }}
                        className="text-left text-xs text-[var(--gold-highlight)] line-clamp-2 cursor-pointer"
                      >
                        {a.selected_text}
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await api.deleteAnnotation(a.id);
                          setAnnotations((prev) => prev.filter((x) => x.id !== a.id));
                        }}
                        className="text-[var(--text-secondary)] hover:text-red-400 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {a.note && <p className="text-[11px] text-[var(--text-secondary)]">{a.note}</p>}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </aside>
      )}

      {/* 本书笔记中心（独立入口与完整批注/笔记管理） */}
      <BookNotesDrawer
        open={notesOpen}
        bookTitle={manifest?.title || '当前书籍'}
        currentChapterIndex={chapterIndex}
        currentChapterTitle={chapterTitle || location.chapterTitle || `第 ${chapterIndex + 1} 章`}
        currentLocator={location.locator || `ch:${chapterIndex}`}
        notes={notes}
        annotations={annotations}
        anchoredAnnotationIds={anchoredAnnotationIds}
        isTextBook={isTextBook}
        onClose={() => setNotesOpen(false)}
        onCreateNote={async ({ title, content, chapterIndex: chIdx, locator: loc, excerpt }) => {
          try {
            const created = await api.createNote({
              bookId,
              source: 'user',
              title,
              content,
              chapterIndex: chIdx,
              locator: loc,
              excerpt,
            });
            setNotes((prev) => [created, ...prev]);
            notify('success', '笔记已保存');
          } catch {
            notify('error', '笔记保存失败，请重试');
          }
        }}
        onUpdateNote={async (id, patch) => {
          try {
            const updated = await api.updateNote(id, patch);
            setNotes((prev) => prev.map((n) => (n.id === id ? updated : n)));
            notify('success', '笔记已更新');
          } catch {
            notify('error', '更新笔记失败');
          }
        }}
        onDeleteNote={async (id) => {
          try {
            await api.deleteNote(id);
            setNotes((prev) => prev.filter((n) => n.id !== id));
            notify('info', '已删除笔记');
          } catch {
            notify('error', '删除笔记失败');
          }
        }}
        onUpdateAnnotationNote={async (id, noteText) => {
          try {
            const updated = await api.updateAnnotation(id, { note: noteText });
            setAnnotations((prev) => prev.map((a) => (a.id === id ? updated : a)));
            notify('success', '批注备注已更新');
          } catch {
            notify('error', '更新批注失败');
          }
        }}
        onDeleteAnnotation={async (id) => {
          try {
            await api.deleteAnnotation(id);
            setAnnotations((prev) => prev.filter((a) => a.id !== id));
            notify('info', '已删除批注');
          } catch {
            notify('error', '删除批注失败');
          }
        }}
        onJumpToRecord={handleJumpToRecord}
      />

      {/* Smart TTS Floating Bar & Voice Config Modal */}
      <TtsFloatingBar
        open={ttsOpen}
        engine={ttsEngine}
        voiceId={ttsVoiceId}
        profiles={ttsProfiles}
        webVoices={ttsVoices}
        rate={ttsRate}
        pitch={ttsPitch}
        autoFollow={ttsAutoFollow}
        playState={ttsPlayState}
        errorMessage={ttsErrorMsg}
        showLocateButton={ttsOffViewport && Boolean(ttsActiveAnchor)}
        onSelectVoice={(nextEngine, nextVoiceId) => {
          setTtsEngine(nextEngine);
          setTtsVoiceId(nextVoiceId);
          setTtsErrorMsg(null);
          void api.saveTtsPreferences({ engine: nextEngine, voiceId: nextVoiceId }).catch(() => undefined);
        }}
        onRateChange={(nextRate) => {
          setTtsRate(nextRate);
          void api.saveTtsPreferences({ rate: nextRate }).catch(() => undefined);
        }}
        onPitchChange={(nextPitch) => {
          setTtsPitch(nextPitch);
          void api.saveTtsPreferences({ pitch: nextPitch }).catch(() => undefined);
        }}
        onToggleAutoFollow={() => {
          const next = !ttsAutoFollow;
          setTtsAutoFollow(next);
          if (next) {
            ttsManualBrowsingRef.current = false;
            setTtsOffViewport(false);
          }
          void api.saveTtsPreferences({ autoFollow: next }).catch(() => undefined);
        }}
        onPlayOrResume={handleTtsPlayOrResume}
        onPause={() => ttsControllerRef.current?.pause()}
        onStop={handleTtsStop}
        onLocateReading={handleTtsLocateReading}
        onOpenConfig={() => setTtsConfigOpen(true)}
        onClose={() => setTtsOpen(false)}
      />

      <TtsConfigModal
        open={ttsConfigOpen}
        profiles={ttsProfiles}
        activeVoiceId={ttsVoiceId}
        activeEngine={ttsEngine}
        hasDeepSeekAiKey={ttsDeepSeekInfo.hasKey}
        deepSeekKeyHint={ttsDeepSeekInfo.hint}
        onClose={() => setTtsConfigOpen(false)}
        onCreateProfile={async (draft: TtsProfileDraft) => {
          const created = await api.createTtsProfile(draft);
          setTtsProfiles((prev) => [created, ...prev]);
          return created;
        }}
        onUpdateProfile={async (id: string, patch: Partial<TtsProfileDraft>) => {
          const updated = await api.updateTtsProfile(id, patch);
          setTtsProfiles((prev) => prev.map((p) => (p.id === id ? updated : p)));
          return updated;
        }}
        onDeleteProfile={async (id: string) => {
          await api.deleteTtsProfile(id);
          setTtsProfiles((prev) => prev.filter((p) => p.id !== id));
          if (ttsEngine === 'external' && ttsVoiceId === id) {
            const fallbackVoice = ttsVoices.find((v) => v.lang.toLowerCase().startsWith('zh'))?.name || ttsVoices[0]?.name || '';
            setTtsEngine('web-speech');
            setTtsVoiceId(fallbackVoice);
          }
          notify('info', '已删除音色配置');
        }}
        onActivateProfile={(id: string) => {
          setTtsEngine('external');
          setTtsVoiceId(id);
          setTtsErrorMsg(null);
          void api.saveTtsPreferences({ engine: 'external', voiceId: id }).catch(() => undefined);
        }}
        onTestDraft={async (draft: TtsProfileDraft, text: string, signal?: AbortSignal) => {
          const ctrl = ttsControllerRef.current;
          if (!ctrl) return;
          await ctrl.previewDraft({ draft, text, speed: ttsRate }, signal);
        }}
      />

      {/* Shortcut Customizer Modal */}
      {shortcutModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4" onClick={() => setShortcutModalOpen(false)}>
          <div className="w-full max-w-sm bg-[#181717] border border-[var(--gold-primary)]/40 p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <h4 className="text-sm font-semibold text-[var(--text-primary)]">阅读快捷键设置</h4>
            <p className="text-xs text-[var(--text-secondary)]">不接管浏览器原生 F11；可自定义专注模式切换键：</p>
            <select
              value={focusKey}
              onChange={(e) => {
                setFocusKey(e.target.value);
                localStorage.setItem('ma_shortcut_focus', e.target.value);
              }}
              className="w-full px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)]"
            >
              <option value="Tab">Tab（默认）</option>
              <option value="f">F 键</option>
              <option value="z">Z 键</option>
            </select>
            <div className="text-[11px] text-[var(--text-secondary)] space-y-1 pt-2 border-t border-[var(--border-subtle)]">
              <p>← / →：上一页（章）/ 下一页（章）</p>
              <p>Esc：退出专注模式或关闭划词栏</p>
            </div>
            <button type="button" onClick={() => setShortcutModalOpen(false)} className="w-full py-2 bg-[var(--gold-primary)] text-[#0B0B0C] text-xs font-medium cursor-pointer">
              确定
            </button>
          </div>
        </div>
      )}

      <ReaderStylePanel
        open={styleOpen}
        onClose={() => setStyleOpen(false)}
        bookId={bookId}
        format={manifest?.format || 'txt'}
        style={style}
        onChange={updateStyle}
        animationSettings={animationSettings}
        onChangeAnimation={updateAnimationSettings}
        onResetAnimation={resetAnimationDefaults}
        layoutMode={effectiveLayoutMode}
        palette={palette}
        onSaveScope={async (scope) => {
          await api.saveReaderStyle(style, scope === 'book' ? bookId : undefined);
          notify('success', scope === 'book' ? '已保存为本书专属排版' : '已保存为全局默认排版');
        }}
        onReset={async () => {
          await api.resetBookReaderStyle(bookId).catch(() => undefined);
          notify('info', '已恢复默认排版');
        }}
      />

      <AiCompanionDrawer
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        bookId={bookId}
        bookTitle={manifest?.title || ''}
        chapterTitle={chapterTitle || location.chapterTitle}
        chapterIndex={chapterIndex}
        locator={location.locator || `ch:${chapterIndex}`}
        selectedText={selectionState?.text || ''}
        surroundingContext={surroundingContext}
        pendingPrompt={pendingAiPrompt}
        onConsumePendingPrompt={() => setPendingAiPrompt(undefined)}
      />
    </div>
  );
};

/**
 * 文本分页的几何参数。
 *
 * 分页容器带左右内边距（页边距），CSS 多栏内容只铺在内容盒里，多栏之间还会再插入一列间距，
 * 因此「一页」的步进是 内容宽 + 列间距，而不是 clientWidth。用 clientWidth 步进会每页偏移
 * 一个页边距，翻几页后正文被裁掉（双栏尤其明显）。竖排是连续列流，按内容宽步进即可。
 */
function textPageMetrics(
  el: HTMLElement,
  mode: ReaderStyleConfig['mode'],
  columnGapPx: number,
): { stride: number; total: number } {
  const cs = getComputedStyle(el);
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const content = Math.max(1, el.clientWidth - padX);
  const stride = Math.max(1, mode === 'vertical' ? content : content + Math.max(0, columnGapPx));
  const span = Math.max(1, el.scrollWidth - padX);
  return { stride, total: Math.max(1, Math.ceil(span / stride)) };
}

/** 当前横向分页位置对应的页码 */
function horizontalPageOf(el: HTMLElement, stride: number): number {
  return Math.round(Math.abs(el.scrollLeft) / Math.max(1, stride));
}

/** 计算指定页码对应的精确横向 scrollLeft（兼容正序与竖排 RTL） */
function computeTargetScrollLeft(el: HTMLElement, page: number, stride: number): number {
  const max = Math.max(0, el.scrollWidth - el.clientWidth);
  const pos = Math.min(max, Math.max(0, page * stride));
  const negative = el.scrollLeft < -0.5 || getComputedStyle(el).direction === 'rtl';
  return negative ? -pos : pos;
}

/**
 * 横向滚动到指定页。
 * 翻页引擎驱动动画时直接瞬时定位 scrollLeft（instant=true），避免触发 Chromium 原生 smooth scroll 的每帧重排。
 */
function horizontalPageScroll(el: HTMLElement, page: number, stride: number, instant = true): void {
  const left = computeTargetScrollLeft(el, page, stride);
  if (instant) {
    el.scrollLeft = left;
  } else {
    el.scrollTo({ left, behavior: 'smooth' });
  }
}

interface TextChapterBodyProps {
  innerRef: React.MutableRefObject<HTMLDivElement | null>;
  format: ReaderManifest['format'];
  chapterText: string;
  chapterIndex: number;
  chapterTitle: string;
  paragraphs: string[];
  style: ReaderStyleConfig;
  effectiveDual: boolean;
  annotations: AnnotationItem[];
  ttsParaIdx: number | null;
  ttsSentenceRange?: { start: number; end: number } | null;
  ttsInteractive?: boolean;
  onTtsSelectParagraph?: (paraIndex: number) => void;
  isDark: boolean;
  accentColor: string;
}

/**
 * 嵌套构建文本片段的多重批注装饰（高亮叠加梯度 + 互不覆盖的下划线/波浪线/删除线）
 */
function renderSegmentedContent(
  text: string,
  covering: AnnotationItem[],
  isDark: boolean,
  accentColor: string,
  keyPrefix: string,
): React.ReactNode {
  if (covering.length === 0) return text;

  const highlights = covering.filter((c) => normalizeAnnotationStyle(c.style) === 'highlight');
  const decos = covering.filter((c) => normalizeAnnotationStyle(c.style) !== 'highlight');
  const idsAttr = covering.map((c) => c.id).join(' ');

  const bgImage =
    highlights.length > 0
      ? highlights
          .map((h) => {
            const rgba = hexToRgba(resolveAnnotationHexColor(h.color, accentColor), isDark ? 0.34 : 0.42);
            return `linear-gradient(${rgba}, ${rgba})`;
          })
          .join(', ')
      : undefined;

  let inner: React.ReactNode = text;
  for (let i = decos.length - 1; i >= 0; i--) {
    const d = decos[i];
    const kind = normalizeAnnotationStyle(d.style);
    const hex = resolveAnnotationHexColor(d.color, accentColor);
    const cls = kind === 'underline' ? 'ma-ann-underline' : kind === 'wavy' ? 'ma-ann-wavy' : 'ma-ann-strike';
    inner = (
      <span key={`${keyPrefix}-d${i}`} className={cls} style={{ textDecorationColor: hex }}>
        {inner}
      </span>
    );
  }

  return (
    <span
      key={keyPrefix}
      data-ma-ann-wrap="1"
      data-annotation-ids={idsAttr}
      style={{
        backgroundImage: bgImage,
        borderRadius: bgImage ? '2px' : undefined,
        padding: bgImage ? '0 1px' : undefined,
        boxDecorationBreak: bgImage ? 'clone' : undefined,
      }}
    >
      {inner}
    </span>
  );
}

/**
 * 正文渲染层独立 React.memo 化：
 * 翻页进度变化、页码计数刷新或阅读尺移动时不会重新遍历数百段正文。
 */
const TextChapterBody: React.FC<TextChapterBodyProps> = React.memo(
  ({
    innerRef,
    format,
    chapterText,
    chapterIndex,
    chapterTitle,
    paragraphs,
    style,
    effectiveDual,
    annotations,
    ttsParaIdx,
    ttsSentenceRange,
    ttsInteractive,
    onTtsSelectParagraph,
    isDark,
    accentColor,
  }) => {
    const mdHtml = useMemo(() => (format === 'md' ? renderSimpleMarkdown(chapterText) : ''), [chapterText, format]);
    const rawHtml = useMemo(() => (format === 'html' ? sanitizeBookHtml(chapterText) : ''), [chapterText, format]);

    // 为 TXT 段落预计算章节全文偏移与批注重叠区间（无数量上限）
    const { paragraphOffsets, chapterIntervals } = useMemo(() => {
      if (format !== 'txt') {
        return { paragraphOffsets: [] as number[], chapterIntervals: [] as ChapterAnnotationInterval[] };
      }
      const offsets: number[] = [];
      let cursor = 0;
      for (let i = 0; i < paragraphs.length; i++) {
        offsets.push(cursor);
        cursor += paragraphs[i].length + 1;
      }
      const fullPlain = paragraphs.join('\n');
      const ivs: ChapterAnnotationInterval[] = [];
      for (const ann of annotations) {
        if (ann.chapter_index !== chapterIndex) continue;
        const located = locateAnnotationInText(fullPlain, ann);
        if (located) ivs.push({ annotation: ann, start: located.start, end: located.end });
      }
      return { paragraphOffsets: offsets, chapterIntervals: ivs };
    }, [annotations, chapterIndex, format, paragraphs]);

    // MD / HTML 使用安全叶节点 TextWalker 叠加批注
    React.useLayoutEffect(() => {
      if ((format !== 'md' && format !== 'html') || !innerRef.current) return;
      applyDomTextAnnotations(innerRef.current, chapterIndex, annotations, isDark, accentColor);
    }, [accentColor, annotations, chapterIndex, format, innerRef, isDark, mdHtml, rawHtml]);

    const renderAnnotated = (para: string, paraIdx: number) => {
      if (chapterIntervals.length === 0) {
        if (
          ttsParaIdx === paraIdx &&
          ttsSentenceRange &&
          ttsSentenceRange.end > ttsSentenceRange.start &&
          ttsSentenceRange.start >= 0 &&
          ttsSentenceRange.end <= para.length
        ) {
          return (
            <>
              {para.slice(0, ttsSentenceRange.start)}
              <span className="ma-tts-active-sentence">{para.slice(ttsSentenceRange.start, ttsSentenceRange.end)}</span>
              {para.slice(ttsSentenceRange.end)}
            </>
          );
        }
        return para;
      }
      const paraStart = paragraphOffsets[paraIdx] ?? 0;
      const segments = segmentParagraphAnnotations(para, paraStart, chapterIntervals);
      if (segments.length === 1 && segments[0].annotations.length === 0) return para;
      return segments.map((seg, sIdx) =>
        seg.annotations.length === 0
          ? seg.text
          : renderSegmentedContent(seg.text, seg.annotations, isDark, accentColor, `p${paraIdx}-s${sIdx}`),
      );
    };

    if (format === 'md') {
      return (
        <div
          ref={innerRef}
          style={{
            maxWidth: style.mode === 'scroll' ? `${style.maxWidth}px` : undefined,
            columnCount: effectiveDual ? 2 : style.mode === 'single' ? 1 : undefined,
            columnGap: `${style.marginX}px`,
            height: style.mode === 'scroll' ? 'auto' : '100%',
            writingMode: style.mode === 'vertical' ? 'vertical-rl' : undefined,
            direction: style.mode === 'vertical' ? 'ltr' : undefined,
          }}
          className={`${style.mode === 'scroll' ? 'mx-auto' : 'h-full'} prose ${
            isDark ? 'prose-invert' : ''
          } max-w-none [&_h1]:text-2xl [&_h1]:mb-4 [&_h2]:text-xl [&_h2]:mt-6 [&_h2]:mb-3 [&_blockquote]:border-l-2 [&_blockquote]:border-[var(--reader-accent-color)] [&_blockquote]:pl-4 [&_blockquote]:opacity-85 [&_p]:mb-3`}
          dangerouslySetInnerHTML={{ __html: mdHtml }}
        />
      );
    }

    if (format === 'html') {
      return (
        <div
          ref={innerRef}
          style={{
            maxWidth: style.mode === 'scroll' ? `${style.maxWidth}px` : undefined,
            columnCount: effectiveDual ? 2 : style.mode === 'single' ? 1 : undefined,
            columnGap: `${style.marginX}px`,
            height: style.mode === 'scroll' ? 'auto' : '100%',
            writingMode: style.mode === 'vertical' ? 'vertical-rl' : undefined,
            direction: style.mode === 'vertical' ? 'ltr' : undefined,
          }}
          className={`${style.mode === 'scroll' ? 'mx-auto' : 'h-full'} leading-relaxed`}
          dangerouslySetInnerHTML={{ __html: rawHtml }}
        />
      );
    }

    return (
      <div
        ref={innerRef}
        style={{
          maxWidth: style.mode === 'scroll' ? `${style.maxWidth}px` : undefined,
          columnCount: effectiveDual ? 2 : style.mode === 'single' ? 1 : undefined,
          columnGap: `${style.marginX}px`,
          height: style.mode === 'scroll' ? 'auto' : '100%',
          writingMode: style.mode === 'vertical' ? 'vertical-rl' : undefined,
          direction: style.mode === 'vertical' ? 'ltr' : undefined,
        }}
        className={`${style.mode === 'scroll' ? 'mx-auto' : 'h-full'} ${ttsInteractive ? 'ma-tts-interactive' : ''}`}
      >
        <h2 data-chapter-heading="1" className="text-xl font-semibold mb-5 opacity-90">{chapterTitle}</h2>
        {paragraphs.map((p, idx) => (
          <p
            key={idx}
            data-para-index={idx}
            onClick={() => {
              if (!ttsInteractive || !onTtsSelectParagraph) return;
              const sel = window.getSelection()?.toString().trim();
              if (sel) return;
              onTtsSelectParagraph(idx);
            }}
            style={{
              marginBottom: `${style.paragraphSpacing}px`,
              textIndent: `${style.firstLineIndent}em`,
            }}
            className={`${ttsParaIdx === idx ? 'ma-tts-active-para' : ''} ${
              style.mouseLineHighlight ? 'hover:bg-[rgba(198,154,99,0.1)] transition-colors px-1 -mx-1 rounded-xs' : ''
            }`}
          >
            {renderAnnotated(p, idx)}
          </p>
        ))}
      </div>
    );
  },
);
