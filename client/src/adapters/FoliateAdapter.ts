import type { ReaderAdapter, ReaderLocationState, ReaderSearchHit, ReaderTocItem } from './ReaderAdapter';
import type { AnnotationItem, ReaderStyleConfig } from '../types';
import { resolveFontCss, resolveThemePalette } from '../utils/readerTheme';
import { encodeFoliateScrollLocator, parseFoliateTarget } from '../utils/readerNavigation';
import { getStoredPinToken } from '../services/api';
import {
  applyDomTextAnnotations,
  extractSelectionContextFromDom,
  findDomRangeByQuote,
  hexToRgba,
  normalizeAnnotationStyle,
  resolveAnnotationHexColor,
} from '../utils/annotationAnchor';
import { clampNum, computeFoliateBookProgress } from '../utils/readingProgress';

interface FoliateTocRaw {
  label?: string;
  href?: string;
  subitems?: FoliateTocRaw[];
}

interface FoliateOverlayerInstance {
  add: (key: string, range: Range, draw: unknown, options?: Record<string, unknown>) => void;
  remove: (key: string) => void;
  redraw: () => void;
}

interface FoliateOverlayerClass {
  highlight: unknown;
  underline: unknown;
  squiggly: unknown;
  strikethrough: unknown;
  outline: unknown;
}

interface FoliateContentEntry {
  doc?: Document;
  index?: number;
  overlayer?: FoliateOverlayerInstance;
}

interface FoliateSectionMeta {
  id?: string;
  linear?: string;
  size?: number;
  load?: () => Promise<string>;
  unload?: () => void;
}

interface FoliateViewElement extends HTMLElement {
  book?: {
    metadata?: { title?: string; author?: unknown };
    toc?: FoliateTocRaw[];
    sections?: FoliateSectionMeta[];
  };
  renderer?: {
    shadowRoot?: ShadowRoot | null;
    setStyles?: (css: string) => void;
    setAttribute: (name: string, value: string) => void;
    removeAttribute?: (name: string) => void;
    getContents?: () => FoliateContentEntry[];
    page?: number;
    pages?: number;
    scrolled?: boolean;
    start?: number;
    viewSize?: number;
  };
  lastLocation?: {
    fraction?: number;
    cfi?: string;
    section?: { current?: number; total?: number };
    location?: { current?: number; next?: number; total?: number };
    tocItem?: { label?: string; href?: string };
    pageItem?: { label?: string };
  };
  history?: { canGoBack?: boolean; canGoForward?: boolean; back: () => void; forward: () => void };
  open: (book: File | string) => Promise<void>;
  init: (opts: { lastLocation?: string; showTextStart?: boolean }) => Promise<void>;
  goTo: (target: string | number) => Promise<void>;
  goToFraction?: (fraction: number) => Promise<void>;
  prev: (distance?: number) => Promise<void>;
  next: (distance?: number) => Promise<void>;
  close: () => void;
  getCFI?: (index: number, range?: Range) => string;
  resolveNavigation?: (target: string | number) => { index?: number; anchor?: (doc: Document) => Range };
  search: (opts: { query: string }) => AsyncGenerator<{ cfi?: string; excerpt?: string; subitems?: Array<{ cfi?: string; excerpt?: string }>; label?: string }>;
  addAnnotation: (ann: { value: string; color?: string }, remove?: boolean) => Promise<unknown>;
}

interface ScrollSectionEntry {
  pos: number;
  sectionIndex: number;
  title: string;
  wrapperEl: HTMLElement;
  iframeEl: HTMLIFrameElement;
  doc: Document | null;
  observer: ResizeObserver | null;
}

const MAX_SCROLL_SECTIONS = 7;

function mapToc(items: FoliateTocRaw[] = []): ReaderTocItem[] {
  return items.map((it, i) => ({
    id: it.href || `toc-${i}`,
    label: it.label || `章节 ${i + 1}`,
    href: it.href || '',
    subitems: it.subitems ? mapToc(it.subitems) : undefined,
  }));
}

function flattenToc(items: FoliateTocRaw[] = []): FoliateTocRaw[] {
  const out: FoliateTocRaw[] = [];
  for (const it of items) {
    out.push(it);
    if (it.subitems?.length) out.push(...flattenToc(it.subitems));
  }
  return out;
}

export class FoliateAdapter implements ReaderAdapter {
  readonly kind = 'foliate' as const;
  private view: FoliateViewElement | null = null;
  private container: HTMLElement | null = null;
  private book: object | null = null;
  private fileUrl = '';
  private format = 'epub';
  private initialLocator = '';
  private lastStyle: { style: ReaderStyleConfig; isNarrow: boolean } | null = null;
  /** 是否分页流：连续滚动模式使用独立多节无缝窗口流 */
  private paginatedFlow = true;
  private reloading = false;
  private pendingReloadLocator: string | null = null;
  private mountSeq = 0;
  private overlayerClass: FoliateOverlayerClass | null = null;
  private annotations: AnnotationItem[] = [];
  private drawnKeysBySection = new Map<number, Set<string>>();
  private flashTimer: number | null = null;

  // Seamless cross-section continuous scroll state
  private scrollModeActive = false;
  private scrollSeq = 0;
  private scrollHost: HTMLElement | null = null;
  private scrollInner: HTMLElement | null = null;
  private linearSectionIndices: number[] = [];
  private mountedSections = new Map<number, ScrollSectionEntry>();
  private loadingPositions = new Set<number>();
  private activeScrollSectionPos = 0;
  private activeScrollSectionRatio = 0;
  private scrollRafId: number | null = null;
  private scrollListenerCleanup: (() => void) | null = null;
  private expandingUp = false;
  private expandingDown = false;

  // Smart TTS reading helpers (does not modify paging/scroll layout)
  private ttsInteractive = false;
  private ttsHighlightTarget: { sectionIndex: number; blockIndex: number } | null = null;
  private ttsSelectHandler: ((sectionIndex: number, blockIndex: number) => void) | null = null;
  private ttsBoundDocs = new WeakMap<Document, number>();

  private location: ReaderLocationState = {
    percentage: 0,
    locator: '',
    chapterIndex: 0,
    chapterTitle: '',
    pageNumber: 0,
    totalPages: 0,
  };

  constructor(
    private readonly callbacks: {
      onRelocate?: (loc: ReaderLocationState) => void;
      onSelection?: (sel: {
        text: string;
        locator: string;
        chapterIndex: number;
        chapterTitle: string;
        prefix: string;
        suffix: string;
        startOffset: number | null;
        endOffset: number | null;
        rect: DOMRect;
      }) => void;
      /** 章节 iframe 会吞掉滚轮事件，这里把滚动意图转发给阅读器翻页 */
      onWheel?: (deltaX: number, deltaY: number, deltaMode: number) => void;
    } = {},
  ) {}

  async open(source: { bookId: string; fileUrl: string; format: string; initialLocator?: string }): Promise<void> {
    this.fileUrl = source.fileUrl;
    this.format = source.format;
    this.initialLocator = source.initialLocator || '';
  }

  async render(container: HTMLElement): Promise<void> {
    this.container = container;
    container.innerHTML = '';
    const [, overlayerMod] = await Promise.all([
      import('foliate-js/view.js'),
      import('foliate-js/overlayer.js'),
    ]);
    this.overlayerClass = (overlayerMod as unknown as { Overlayer: FoliateOverlayerClass }).Overlayer;
    await this.mount(await this.fetchBookFile());
  }

  private async fetchBookFile(): Promise<File> {
    const headers: Record<string, string> = {};
    const token = getStoredPinToken();
    if (token) headers['x-archive-pin-token'] = token;
    const resp = await fetch(this.fileUrl, { headers });
    if (!resp.ok) throw new Error(`电子书文件加载失败 (HTTP ${resp.status})`);
    const blob = await resp.blob();
    return new File([blob], `book.${this.format}`, { type: blob.type });
  }

  private async mount(source: File | object): Promise<void> {
    if (!this.container) return;
    this.exitScrollMode();
    const seq = ++this.mountSeq;
    const el = document.createElement('foliate-view') as FoliateViewElement;
    el.style.display = 'block';
    el.style.width = '100%';
    el.style.height = '100%';
    this.container.appendChild(el);
    this.view = el;

    el.addEventListener('relocate', (ev: Event) => {
      if (this.scrollModeActive || seq !== this.mountSeq || this.view !== el || !el.isConnected) return;
      const detail = (ev as CustomEvent).detail as FoliateViewElement['lastLocation'] & { index?: number };
      const r = this.view?.renderer;
      const sections = this.view?.book?.sections ?? [];
      const activeIdx =
        r?.getContents?.()?.[0]?.index ??
        detail?.section?.current ??
        detail?.index ??
        this.location.chapterIndex;

      const sectionSizes = sections.map((s) => (s.linear !== 'no' && (s.size ?? 0) > 0 ? Number(s.size) : 0));
      const rawPages = Number(r?.pages ?? 0);
      const rawPage = Number(r?.page ?? 1);
      const sectionPages = Math.max(1, rawPages > 2 ? rawPages - 2 : rawPages || 1);
      const pageInSection = Math.max(0, Math.min(sectionPages - 1, rawPage > 0 && rawPages > 2 ? rawPage - 1 : rawPage));
      const isDualLayout = Boolean(this.lastStyle && this.lastStyle.style.mode === 'dual' && !this.lastStyle.isNarrow);

      const computed = computeFoliateBookProgress({
        sectionSizes,
        sectionIndex: activeIdx,
        sectionPages,
        pageInSection,
        isScrollMode: false,
        scrollFraction: 0,
        isDualLayout,
      });

      this.location = {
        percentage: computed.progressPercent,
        locator: detail?.cfi || `frac:${computed.progressRatio.toFixed(6)}`,
        chapterIndex: activeIdx,
        chapterTitle: detail?.tocItem?.label || this.resolveSectionTitle(activeIdx),
        pageNumber: computed.currentPage,
        totalPages: computed.totalPages,
      };
      this.callbacks.onRelocate?.(this.location);
      requestAnimationFrame(() => {
        if (!this.scrollModeActive && seq === this.mountSeq && this.view === el && el.isConnected) {
          this.redrawExistingOverlayers();
        }
      });
    });

    el.addEventListener('create-overlay', () => {
      if (this.scrollModeActive || seq !== this.mountSeq || this.view !== el || !el.isConnected) return;
      this.renderOverlayers();
    });

    el.addEventListener('load', (ev: Event) => {
      if (this.scrollModeActive || seq !== this.mountSeq || this.view !== el || !el.isConnected) return;
      const detail = (ev as CustomEvent).detail as { doc?: Document; index?: number };
      const doc = detail?.doc;
      if (!doc) return;
      if (this.lastStyle && this.lastStyle.style.mode !== 'scroll') {
        this.applyStyleToPaginator(this.lastStyle.style, this.lastStyle.isNarrow);
      }
      requestAnimationFrame(() => {
        if (!this.scrollModeActive && seq === this.mountSeq && this.view === el && el.isConnected) {
          this.renderOverlayers();
        }
      });
      doc.addEventListener('mouseup', () => {
        const sel = doc.getSelection();
        const text = sel?.toString().trim() || '';
        if (!text || !sel || sel.rangeCount === 0) return;
        const range = sel.getRangeAt(0);
        const rect = range.getBoundingClientRect();
        const frameRect = el.getBoundingClientRect();
        const absRect = new DOMRect(frameRect.left + rect.left, frameRect.top + rect.top, rect.width, rect.height);
        const sectionIdx = detail?.index ?? this.location.chapterIndex ?? 0;
        let cfi = '';
        try {
          cfi = el.getCFI?.(sectionIdx, range) || '';
        } catch {
          cfi = '';
        }
        const ctx = extractSelectionContextFromDom(range, doc.body, 28);
        this.callbacks.onSelection?.({
          text: ctx.selectedText || text,
          locator: cfi || this.location.locator || `sec:${sectionIdx}`,
          chapterIndex: sectionIdx,
          chapterTitle: this.location.chapterTitle || this.resolveSectionTitle(sectionIdx),
          prefix: ctx.prefix,
          suffix: ctx.suffix,
          startOffset: ctx.startOffset,
          endOffset: ctx.endOffset,
          rect: absRect,
        });
      });
      doc.addEventListener(
        'wheel',
        (ev: WheelEvent) => {
          if (!this.paginatedFlow || this.scrollModeActive || ev.ctrlKey) return;
          ev.preventDefault();
          this.callbacks.onWheel?.(ev.deltaX, ev.deltaY, ev.deltaMode);
        },
        { passive: false },
      );
      this.syncTtsDocState(doc, detail?.index ?? this.location.chapterIndex ?? 0);
    });

    await el.open(source as File);
    if (seq !== this.mountSeq || this.view !== el || !el.isConnected) return;
    this.book = el.book ?? null;

    if (this.lastStyle?.style.mode === 'scroll') {
      await this.enterScrollModeFromLocator(this.initialLocator);
      return;
    }

    if (this.lastStyle) this.applyStyleToPaginator(this.lastStyle.style, this.lastStyle.isNarrow);
    await this.restoreInitialLocation(el);
  }

  async reloadAt(locator: string): Promise<void> {
    const book = this.book;
    if (!book || !this.container) return;
    const nextLoc = locator || this.location.locator;
    if (this.reloading) {
      this.pendingReloadLocator = nextLoc;
      return;
    }
    this.reloading = true;
    try {
      let targetLoc: string | null = nextLoc;
      while (targetLoc !== null && this.container?.isConnected) {
        this.pendingReloadLocator = null;
        this.initialLocator = targetLoc;
        this.mountSeq++;
        this.exitScrollMode();
        try {
          this.view?.close();
          this.view?.remove();
        } catch {
          /* ignore */
        }
        this.view = null;
        this.container.innerHTML = '';
        await this.mount(book);
        targetLoc = this.pendingReloadLocator;
      }
    } finally {
      this.reloading = false;
      this.pendingReloadLocator = null;
    }
  }

  private getFirstLinearSectionIndex(el: FoliateViewElement): number {
    const sections = el.book?.sections ?? [];
    const withSize = sections.findIndex((s) => s.linear !== 'no' && (s.size ?? 0) > 0);
    if (withSize >= 0) return withSize;
    const anyLinear = sections.findIndex((s) => s.linear !== 'no');
    return anyLinear >= 0 ? anyLinear : 0;
  }

  private getLastLinearSectionIndex(el: FoliateViewElement): number {
    const sections = el.book?.sections ?? [];
    for (let i = sections.length - 1; i >= 0; i--) {
      if (sections[i].linear !== 'no' && (sections[i].size ?? 0) > 0) return i;
    }
    for (let i = sections.length - 1; i >= 0; i--) {
      if (sections[i].linear !== 'no') return i;
    }
    return Math.max(0, sections.length - 1);
  }

  private resolveSectionTitle(sectionIndex: number): string {
    const sections = this.view?.book?.sections ?? [];
    const secId = sections[sectionIndex]?.id;
    const flatToc = flattenToc(this.view?.book?.toc ?? []);
    if (secId) {
      const bareSec = secId.split('#')[0];
      const hit = flatToc.find((t) => t.href && (t.href.split('#')[0] === bareSec || bareSec.includes(t.href.split('#')[0])));
      if (hit?.label) return hit.label;
    }
    return flatToc[Math.min(flatToc.length - 1, sectionIndex)]?.label || `第 ${sectionIndex + 1} 节`;
  }

  private buildLinearSectionIndices(): number[] {
    const sections = this.view?.book?.sections ?? [];
    const indices: number[] = [];
    for (let i = 0; i < sections.length; i++) {
      if (sections[i].linear !== 'no') indices.push(i);
    }
    if (indices.length === 0) {
      for (let i = 0; i < sections.length; i++) indices.push(i);
    }
    return indices;
  }

  private resolveTargetToSection(targetRaw: string | number): { sectionIndex: number; ratio: number } {
    const linear = this.buildLinearSectionIndices();
    const first = linear[0] ?? 0;
    const last = linear[linear.length - 1] ?? 0;

    if (typeof targetRaw === 'number') {
      const ratio = clampNum(targetRaw / 100, 0, 1);
      if (ratio <= 0.0005) return { sectionIndex: first, ratio: 0 };
      if (ratio >= 0.9995) return { sectionIndex: last, ratio: 1 };

      const sections = this.view?.book?.sections ?? [];
      const sizes = linear.map((idx) => Math.max(1, Number(sections[idx]?.size ?? 1500)));
      const total = sizes.reduce((a, b) => a + b, 0);
      const targetBytes = ratio * total;
      let acc = 0;
      for (let pos = 0; pos < linear.length; pos++) {
        const start = acc;
        acc += sizes[pos];
        if (targetBytes < acc || pos === linear.length - 1) {
          return {
            sectionIndex: linear[pos],
            ratio: clampNum((targetBytes - start) / sizes[pos], 0, 1),
          };
        }
      }
      return { sectionIndex: first, ratio: 0 };
    }

    const parsed = parseFoliateTarget(targetRaw);
    if (parsed?.sectionIndex !== undefined) {
      return { sectionIndex: parsed.sectionIndex, ratio: parsed.sectionRatio ?? 0 };
    }
    if (typeof parsed?.fraction === 'number') {
      return this.resolveTargetToSection(parsed.fraction * 100);
    }
    if (this.view?.resolveNavigation) {
      try {
        const nav = this.view.resolveNavigation(targetRaw);
        if (typeof nav?.index === 'number') {
          return { sectionIndex: nav.index, ratio: 0 };
        }
      } catch {
        /* ignore */
      }
    }
    return { sectionIndex: first, ratio: 0 };
  }

  private async restoreInitialLocation(el: FoliateViewElement): Promise<void> {
    const target = parseFoliateTarget(this.initialLocator);
    const firstLinear = this.getFirstLinearSectionIndex(el);
    let restored = false;

    if (target?.cfi) {
      try {
        await el.init({ lastLocation: target.cfi, showTextStart: false });
        restored = true;
      } catch {
        restored = false;
      }
    } else if (target?.sectionIndex !== undefined) {
      try {
        await el.goTo(target.sectionIndex);
        restored = true;
      } catch {
        restored = false;
      }
    } else if (typeof target?.fraction === 'number') {
      try {
        if (target.fraction <= 0.0005) {
          await el.goTo(firstLinear);
        } else if (el.goToFraction) {
          await el.goToFraction(target.fraction);
        } else {
          await el.goTo(target.fraction);
        }
        restored = true;
      } catch {
        restored = false;
      }
    }

    if (!restored) {
      try {
        await el.goTo(firstLinear);
      } catch {
        await el.init({ showTextStart: true }).catch(() => undefined);
      }
    }
  }

  setPendingStyle(style: ReaderStyleConfig, isNarrow: boolean): void {
    this.lastStyle = { style, isNarrow };
  }

  applyStyle(style: ReaderStyleConfig, isNarrow: boolean): void {
    this.lastStyle = { style, isNarrow };
    if (!this.view) return;

    const wantsScroll = style.mode === 'scroll';
    this.paginatedFlow = !wantsScroll;

    if (wantsScroll && !this.scrollModeActive) {
      if (this.view.book && this.container) {
        const curFrac = clampNum((this.location.percentage || 0) / 100, 0, 1);
        const curSec = this.location.chapterIndex;
        const loc = this.location.locator;
        if (loc && parseFoliateTarget(loc)?.sectionIndex !== undefined) {
          void this.enterScrollModeFromLocator(loc);
        } else if (this.view.book.sections?.[curSec]) {
          void this.enterScrollMode(curSec, curFrac);
        } else {
          void this.enterScrollModeFromLocator(`frac:${curFrac}`);
        }
      }
      return;
    }

    if (!wantsScroll && this.scrollModeActive) {
      const secIdx = this.linearSectionIndices[this.activeScrollSectionPos] ?? this.location.chapterIndex;
      const frac = clampNum((this.location.percentage || 0) / 100, 0, 1);
      this.exitScrollMode();
      this.view.style.display = 'block';
      this.applyStyleToPaginator(style, isNarrow);
      if (frac > 0.0005 && this.view.goToFraction) {
        void this.view.goToFraction(frac).catch(() => this.view?.goTo(secIdx));
      } else {
        void this.view.goTo(secIdx).catch(() => undefined);
      }
      return;
    }

    if (wantsScroll && this.scrollModeActive) {
      this.updateAllScrollSectionStyles();
      return;
    }

    this.applyStyleToPaginator(style, isNarrow);
  }

  private applyStyleToPaginator(style: ReaderStyleConfig, isNarrow: boolean): void {
    if (!this.view?.renderer) return;
    const palette = resolveThemePalette(style);
    const fontCss = resolveFontCss(style.fontFamily);
    const effectiveCols = style.mode === 'dual' && !isNarrow ? '2' : '1';
    const flow = 'paginated';
    this.paginatedFlow = true;

    this.view.renderer.setAttribute('flow', flow);
    this.view.renderer.setAttribute('max-column-count', effectiveCols);
    this.view.renderer.setAttribute('max-inline-size', `${style.maxWidth}px`);
    this.view.renderer.setAttribute('gap', `${Math.max(4, Math.round(style.marginX / 8))}%`);
    this.view.renderer.removeAttribute?.('animated');

    const verticalCss =
      style.mode === 'vertical'
        ? 'html, body { writing-mode: vertical-rl !important; -webkit-writing-mode: vertical-rl !important; }'
        : '';

    this.view.renderer.setStyles?.(`
      :root {
        --theme-bg-color: transparent !important;
        color-scheme: ${palette.isDark ? 'dark' : 'light'};
      }
      html, body {
        background: transparent !important;
        background-color: transparent !important;
        color: ${palette.text} !important;
        font-family: ${fontCss} !important;
        font-size: ${style.fontSize}px !important;
        font-weight: ${style.fontWeight} !important;
        line-height: ${style.lineHeight} !important;
      }
      p {
        margin-bottom: ${style.paragraphSpacing}px !important;
        text-indent: ${style.firstLineIndent}em !important;
      }
      img, svg {
        max-width: 100% !important;
        max-height: 86vh !important;
        height: auto !important;
        object-fit: contain !important;
        display: block;
        margin-left: auto;
        margin-right: auto;
      }
      a { color: ${palette.accent} !important; }
      ${verticalCss}
    `);

    const activeView = this.view;
    this.clearPaginatorBackground();
    requestAnimationFrame(() => {
      if (!activeView || this.view !== activeView || !activeView.isConnected || this.scrollModeActive) return;
      this.clearPaginatorBackground();
      this.renderOverlayers();
    });
  }

  // ── Seamless Multi-Section Continuous Scroll Mode ─────────────────────────────────

  private async enterScrollModeFromLocator(locator: string): Promise<void> {
    const resolved = this.resolveTargetToSection(locator || 'frac:0');
    await this.enterScrollMode(resolved.sectionIndex, resolved.ratio);
  }

  private async enterScrollMode(initialSectionIndex: number, initialRatio = 0): Promise<void> {
    if (!this.container || !this.view?.book) return;
    this.exitScrollMode();
    const mySeq = ++this.scrollSeq;
    this.scrollModeActive = true;
    this.paginatedFlow = false;
    this.view.style.display = 'none';

    this.linearSectionIndices = this.buildLinearSectionIndices();
    const totalLinear = Math.max(1, this.linearSectionIndices.length);
    let startPos = this.linearSectionIndices.indexOf(initialSectionIndex);
    if (startPos < 0) startPos = 0;
    this.activeScrollSectionPos = startPos;
    this.activeScrollSectionRatio = clampNum(initialRatio, 0, 1);

    const style = this.lastStyle?.style;
    const host = document.createElement('div');
    host.dataset.testid = 'epub-continuous-stream';
    host.style.position = 'absolute';
    host.style.inset = '0';
    host.style.overflowY = 'auto';
    host.style.overflowX = 'hidden';

    const inner = document.createElement('div');
    inner.style.margin = '0 auto';
    inner.style.maxWidth = `${style?.maxWidth ?? 760}px`;
    inner.style.padding = `${style?.marginY ?? 36}px ${style?.marginX ?? 48}px 96px`;
    host.appendChild(inner);
    this.container.appendChild(host);

    this.scrollHost = host;
    this.scrollInner = inner;

    // Attach rAF-throttled scroll tracking + window expansion
    const onScroll = () => {
      if (this.scrollRafId !== null) return;
      this.scrollRafId = requestAnimationFrame(() => {
        this.scrollRafId = null;
        this.syncScrollProgressAndWindow(mySeq);
      });
    };
    host.addEventListener('scroll', onScroll, { passive: true });
    this.scrollListenerCleanup = () => {
      host.removeEventListener('scroll', onScroll);
      if (this.scrollRafId !== null) {
        cancelAnimationFrame(this.scrollRafId);
        this.scrollRafId = null;
      }
    };

    // Load initial section cleanly first, scroll to exact offset, then pre-mount next section
    await this.mountScrollSection(startPos, 'append', mySeq);
    if (!this.scrollModeActive || this.scrollSeq !== mySeq) return;

    const firstEntry = this.mountedSections.get(startPos);
    if (firstEntry && this.scrollHost) {
      const targetOffset = Math.max(
        0,
        firstEntry.wrapperEl.offsetTop + clampNum(initialRatio, 0, 1) * Math.max(0, firstEntry.wrapperEl.offsetHeight - 120),
      );
      this.scrollHost.scrollTop = targetOffset;
    }
    this.emitScrollRelocate();

    if (startPos + 1 < totalLinear) {
      await this.mountScrollSection(startPos + 1, 'append', mySeq);
    }
    if (startPos > 0 && (this.scrollHost?.scrollTop ?? 0) < (this.scrollHost?.clientHeight ?? 700) * 1.4) {
      await this.mountScrollSection(startPos - 1, 'prepend', mySeq);
    }
  }

  private exitScrollMode(): void {
    this.scrollSeq++;
    this.scrollModeActive = false;
    this.expandingUp = false;
    this.expandingDown = false;
    this.scrollListenerCleanup?.();
    this.scrollListenerCleanup = null;
    for (const entry of this.mountedSections.values()) {
      entry.observer?.disconnect();
      entry.wrapperEl.remove();
    }
    this.mountedSections.clear();
    this.loadingPositions.clear();
    this.scrollHost?.remove();
    this.scrollHost = null;
    this.scrollInner = null;
  }

  private buildScrollIframeCss(): string {
    const style = this.lastStyle?.style;
    const palette = style ? resolveThemePalette(style) : resolveThemePalette({ ...({} as ReaderStyleConfig), theme: 'midnight' });
    const fontCss = resolveFontCss(style?.fontFamily || 'serif');
    return `
      :root { color-scheme: ${palette.isDark ? 'dark' : 'light'}; }
      html, body {
        background: transparent !important;
        background-color: transparent !important;
        color: ${palette.text} !important;
        font-family: ${fontCss} !important;
        font-size: ${style?.fontSize ?? 18}px !important;
        font-weight: ${style?.fontWeight ?? 400} !important;
        line-height: ${style?.lineHeight ?? 1.85} !important;
        margin: 0 !important;
        padding: 0 !important;
        overflow: hidden !important;
        height: auto !important;
      }
      p {
        margin-bottom: ${style?.paragraphSpacing ?? 14}px !important;
        text-indent: ${style?.firstLineIndent ?? 2}em !important;
      }
      img, svg {
        max-width: 100% !important;
        height: auto !important;
        display: block;
        margin: 0.75em auto;
      }
      a { color: ${palette.accent} !important; }
    `;
  }

  private updateAllScrollSectionStyles(): void {
    const style = this.lastStyle?.style;
    if (this.scrollInner && style) {
      this.scrollInner.style.maxWidth = `${style.maxWidth}px`;
      this.scrollInner.style.padding = `${style.marginY}px ${style.marginX}px 96px`;
    }
    const cssText = this.buildScrollIframeCss();
    for (const entry of this.mountedSections.values()) {
      const doc = entry.doc;
      if (!doc) continue;
      let styleEl = doc.getElementById('ma-scroll-theme') as HTMLStyleElement | null;
      if (!styleEl) {
        styleEl = doc.createElement('style');
        styleEl.id = 'ma-scroll-theme';
        (doc.head || doc.documentElement).appendChild(styleEl);
      }
      styleEl.textContent = cssText;
      this.resizeScrollIframe(entry);
    }
  }

  private resizeScrollIframe(entry: ScrollSectionEntry): void {
    const doc = entry.doc;
    if (!doc) return;
    const h = Math.max(48, Math.ceil(doc.documentElement.scrollHeight || doc.body?.scrollHeight || 120));
    entry.iframeEl.style.height = `${h}px`;
  }

  private async mountScrollSection(pos: number, insertEdge: 'append' | 'prepend', mySeq: number): Promise<void> {
    if (!this.scrollModeActive || this.scrollSeq !== mySeq || !this.scrollInner || !this.view?.book?.sections) return;
    if (pos < 0 || pos >= this.linearSectionIndices.length) return;
    if (this.mountedSections.has(pos) || this.loadingPositions.has(pos)) return;

    this.loadingPositions.add(pos);
    const sectionIndex = this.linearSectionIndices[pos];
    const section = this.view.book.sections[sectionIndex];
    const title = this.resolveSectionTitle(sectionIndex);

    try {
      const src = await section?.load?.();
      if (!src || !this.scrollModeActive || this.scrollSeq !== mySeq || !this.scrollInner) return;

      // Capture top anchor BEFORE prepending so scrollTop remains visually pinned
      let anchorEl: HTMLElement | null = null;
      let anchorPrevTop = 0;
      if (insertEdge === 'prepend' && this.mountedSections.size > 0) {
        const minMountedPos = Math.min(...this.mountedSections.keys());
        anchorEl = this.mountedSections.get(minMountedPos)?.wrapperEl ?? null;
        if (anchorEl) anchorPrevTop = anchorEl.getBoundingClientRect().top;
      }

      const wrapper = document.createElement('section');
      wrapper.dataset.scrollSectionPos = String(pos);
      wrapper.dataset.scrollSectionIndex = String(sectionIndex);
      wrapper.style.position = 'relative';

      if (pos > 0) {
        const divider = document.createElement('div');
        divider.className = 'my-10 flex items-center gap-4 select-none opacity-80';
        const lineL = document.createElement('div');
        lineL.className = 'h-px flex-1 bg-gradient-to-r from-transparent via-[var(--reader-accent-color)]/35 to-[var(--reader-accent-color)]/15';
        const tag = document.createElement('span');
        tag.className = 'font-mono-archive text-[10px] tracking-[0.2em] text-[var(--reader-accent-color)]';
        tag.textContent = title;
        const lineR = document.createElement('div');
        lineR.className = 'h-px flex-1 bg-gradient-to-l from-transparent via-[var(--reader-accent-color)]/35 to-[var(--reader-accent-color)]/15';
        divider.append(lineL, tag, lineR);
        wrapper.appendChild(divider);
      }

      const iframe = document.createElement('iframe');
      iframe.setAttribute('sandbox', 'allow-same-origin allow-scripts');
      iframe.setAttribute('scrolling', 'no');
      iframe.style.width = '100%';
      iframe.style.height = '360px';
      iframe.style.border = 'none';
      iframe.style.display = 'block';
      iframe.style.background = 'transparent';
      wrapper.appendChild(iframe);

      if (insertEdge === 'prepend' && this.scrollInner.firstChild) {
        this.scrollInner.insertBefore(wrapper, this.scrollInner.firstChild);
      } else {
        this.scrollInner.appendChild(wrapper);
      }

      if (insertEdge === 'prepend' && anchorEl && this.scrollHost) {
        const delta = anchorEl.getBoundingClientRect().top - anchorPrevTop;
        if (Math.abs(delta) > 0.5) this.scrollHost.scrollTop += delta;
      }

      const entry: ScrollSectionEntry = {
        pos,
        sectionIndex,
        title,
        wrapperEl: wrapper,
        iframeEl: iframe,
        doc: null,
        observer: null,
      };
      this.mountedSections.set(pos, entry);

      await new Promise<void>((resolve) => {
        iframe.addEventListener(
          'load',
          () => {
            if (!this.scrollModeActive || this.scrollSeq !== mySeq) {
              resolve();
              return;
            }
            const doc = iframe.contentDocument;
            entry.doc = doc;
            if (doc) {
              const styleEl = doc.createElement('style');
              styleEl.id = 'ma-scroll-theme';
              styleEl.textContent = this.buildScrollIframeCss();
              (doc.head || doc.documentElement).appendChild(styleEl);

              const syncHeight = () => {
                if (!this.scrollModeActive || this.scrollSeq !== mySeq) return;
                let aTop = 0;
                const shouldAnchor = Boolean(
                  insertEdge === 'prepend' && anchorEl && this.scrollHost && pos < this.activeScrollSectionPos,
                );
                if (shouldAnchor && anchorEl) aTop = anchorEl.getBoundingClientRect().top;
                this.resizeScrollIframe(entry);
                if (shouldAnchor && anchorEl && this.scrollHost) {
                  const d = anchorEl.getBoundingClientRect().top - aTop;
                  if (Math.abs(d) > 0.5) this.scrollHost.scrollTop += d;
                }
              };

              syncHeight();
              void doc.fonts?.ready?.then(syncHeight);

              if (typeof ResizeObserver !== 'undefined' && doc.body) {
                const ro = new ResizeObserver(syncHeight);
                ro.observe(doc.body);
                entry.observer = ro;
              }

              // Text selection inside scroll section iframe
              doc.addEventListener('mouseup', () => {
                const sel = doc.getSelection();
                const text = sel?.toString().trim() || '';
                if (!text || !sel || sel.rangeCount === 0) return;
                const range = sel.getRangeAt(0);
                const rect = range.getBoundingClientRect();
                const frameRect = iframe.getBoundingClientRect();
                const absRect = new DOMRect(frameRect.left + rect.left, frameRect.top + rect.top, rect.width, rect.height);
                let cfi = '';
                try {
                  cfi = this.view?.getCFI?.(sectionIndex, range) || '';
                } catch {
                  cfi = '';
                }
                const ctx = extractSelectionContextFromDom(range, doc.body, 28);
                this.callbacks.onSelection?.({
                  text: ctx.selectedText || text,
                  locator: cfi || encodeFoliateScrollLocator(sectionIndex, this.activeScrollSectionRatio),
                  chapterIndex: sectionIndex,
                  chapterTitle: title,
                  prefix: ctx.prefix,
                  suffix: ctx.suffix,
                  startOffset: ctx.startOffset,
                  endOffset: ctx.endOffset,
                  rect: absRect,
                });
              });

              this.renderAnnotationsInScrollDoc(doc, sectionIndex);
              this.syncTtsDocState(doc, sectionIndex);
            }
            resolve();
          },
          { once: true },
        );
        iframe.src = src;
      });
    } finally {
      this.loadingPositions.delete(pos);
    }
  }

  private trimFarScrollSections(activePos: number): void {
    if (this.mountedSections.size <= MAX_SCROLL_SECTIONS) return;
    const sorted = Array.from(this.mountedSections.keys()).sort((a, b) => a - b);
    for (const pos of sorted) {
      if (this.mountedSections.size <= MAX_SCROLL_SECTIONS) break;
      if (Math.abs(pos - activePos) <= 3) continue;
      const entry = this.mountedSections.get(pos);
      if (!entry) continue;

      const isAbove = pos < activePos;
      const h = isAbove ? entry.wrapperEl.offsetHeight : 0;
      entry.observer?.disconnect();
      entry.wrapperEl.remove();
      this.mountedSections.delete(pos);
      if (isAbove && this.scrollHost && h > 0) {
        this.scrollHost.scrollTop = Math.max(0, this.scrollHost.scrollTop - h);
      }
    }
  }

  private syncScrollProgressAndWindow(mySeq: number): void {
    const host = this.scrollHost;
    if (!host || !this.scrollModeActive || this.scrollSeq !== mySeq) return;

    const entries = Array.from(this.mountedSections.values()).sort((a, b) => a.pos - b.pos);
    if (entries.length === 0) return;

    const hostRect = host.getBoundingClientRect();
    const readingY = hostRect.top + Math.min(180, hostRect.height * 0.28);

    let active = entries[0];
    for (const ent of entries) {
      const r = ent.wrapperEl.getBoundingClientRect();
      if (r.top <= readingY && r.bottom >= readingY) {
        active = ent;
        break;
      }
      if (r.top <= readingY) active = ent;
    }

    const r = active.wrapperEl.getBoundingClientRect();
    const atBottom =
      host.scrollTop + host.clientHeight >= host.scrollHeight - 6 &&
      active.pos >= this.linearSectionIndices.length - 1;
    const secRatio = atBottom ? 1 : clampNum((readingY - r.top) / Math.max(1, r.height), 0, 1);

    this.activeScrollSectionPos = active.pos;
    this.activeScrollSectionRatio = secRatio;
    this.emitScrollRelocate();

    // Preload next / prev chapters within 1.5 viewport heights
    const threshold = Math.max(600, host.clientHeight * 1.5);
    const maxPos = Math.max(...entries.map((e) => e.pos));
    const minPos = Math.min(...entries.map((e) => e.pos));

    if (!this.expandingDown && maxPos < this.linearSectionIndices.length - 1) {
      const distBottom = host.scrollHeight - (host.scrollTop + host.clientHeight);
      if (distBottom < threshold) {
        this.expandingDown = true;
        void this.mountScrollSection(maxPos + 1, 'append', mySeq).finally(() => {
          this.expandingDown = false;
          this.trimFarScrollSections(this.activeScrollSectionPos);
        });
      }
    }

    if (!this.expandingUp && minPos > 0 && host.scrollTop < threshold) {
      this.expandingUp = true;
      void this.mountScrollSection(minPos - 1, 'prepend', mySeq).finally(() => {
        this.expandingUp = false;
        this.trimFarScrollSections(this.activeScrollSectionPos);
      });
    }
  }

  private emitScrollRelocate(): void {
    const sections = this.view?.book?.sections ?? [];
    const sectionIndex = this.linearSectionIndices[this.activeScrollSectionPos] ?? 0;
    const sectionSizes = sections.map((s) => (s.linear !== 'no' && (s.size ?? 0) > 0 ? Number(s.size) : 0));
    const computed = computeFoliateBookProgress({
      sectionSizes,
      sectionIndex,
      sectionPages: 1,
      pageInSection: 0,
      isScrollMode: true,
      scrollFraction: this.activeScrollSectionRatio,
      isDualLayout: false,
    });
    const title = this.mountedSections.get(this.activeScrollSectionPos)?.title || this.resolveSectionTitle(sectionIndex);
    this.location = {
      percentage: computed.progressPercent,
      locator: encodeFoliateScrollLocator(sectionIndex, this.activeScrollSectionRatio),
      chapterIndex: sectionIndex,
      chapterTitle: title,
      pageNumber: computed.currentPage,
      totalPages: computed.totalPages,
    };
    this.callbacks.onRelocate?.(this.location);
  }

  private renderAnnotationsInScrollDoc(doc: Document, sectionIndex: number): void {
    const palette = this.lastStyle ? resolveThemePalette(this.lastStyle.style) : null;
    const isDark = palette ? palette.isDark : true;
    const accent = palette?.accent || '#C69A63';
    if (doc.body) {
      applyDomTextAnnotations(doc.body, sectionIndex, this.annotations, isDark, accent);
    }
  }

  /**
   * 同步并绘制 EPUB Overlayer / 滚动批注（支持荧光笔自定义颜色、下划线、波浪线、删除线，支持横排与竖排）
   */
  setAnnotations(annotations: AnnotationItem[]): void {
    this.annotations = annotations;
    if (this.scrollModeActive) {
      for (const entry of this.mountedSections.values()) {
        if (entry.doc) this.renderAnnotationsInScrollDoc(entry.doc, entry.sectionIndex);
      }
      return;
    }
    this.renderOverlayers();
  }

  private redrawExistingOverlayers(): void {
    const contents = this.view?.renderer?.getContents?.() ?? [];
    for (const item of contents) {
      try {
        item.overlayer?.redraw?.();
      } catch {
        /* ignore */
      }
    }
  }

  private resolveRangeInContent(doc: Document, sectionIndex: number, ann: AnnotationItem): Range | null {
    if (ann.locator && ann.locator.startsWith('epubcfi(') && this.view?.resolveNavigation) {
      try {
        const resolved = this.view.resolveNavigation(ann.locator);
        if (resolved && resolved.index === sectionIndex && resolved.anchor) {
          const r = resolved.anchor(doc);
          if (r && !r.collapsed) return r;
        }
      } catch {
        /* fallback to quote */
      }
    }
    if (ann.chapter_index === sectionIndex || !ann.locator.startsWith('epubcfi(')) {
      try {
        const r = findDomRangeByQuote(doc, ann);
        if (r && !r.collapsed) return r;
      } catch {
        /* ignore */
      }
    }
    return null;
  }

  private renderOverlayers(): void {
    const view = this.view;
    const Overlayer = this.overlayerClass;
    if (!view || !Overlayer || this.scrollModeActive) return;
    const contents = view.renderer?.getContents?.() ?? [];
    const palette = this.lastStyle ? resolveThemePalette(this.lastStyle.style) : null;
    const isDark = palette ? palette.isDark : true;
    const defaultAccent = palette?.accent || '#C69A63';

    for (const entry of contents) {
      const { doc, index, overlayer } = entry;
      if (!doc || typeof index !== 'number' || !overlayer) continue;

      const prevKeys = this.drawnKeysBySection.get(index) ?? new Set<string>();
      for (const k of prevKeys) {
        try {
          overlayer.remove(k);
        } catch {
          /* ignore */
        }
      }
      const nextKeys = new Set<string>();
      const writingMode = doc.defaultView?.getComputedStyle(doc.body).writingMode || '';

      for (const ann of this.annotations) {
        const range = this.resolveRangeInContent(doc, index, ann);
        if (!range) continue;
        const kind = normalizeAnnotationStyle(ann.style);
        const hex = resolveAnnotationHexColor(ann.color, defaultAccent);
        try {
          if (kind === 'highlight') {
            overlayer.add(ann.id, range, Overlayer.highlight, {
              color: hexToRgba(hex, isDark ? 0.36 : 0.42),
              padding: 2,
            });
          } else if (kind === 'underline') {
            overlayer.add(ann.id, range, Overlayer.underline, {
              color: hex,
              width: 1.8,
              padding: 1,
              writingMode,
            });
          } else if (kind === 'wavy') {
            overlayer.add(ann.id, range, Overlayer.squiggly, {
              color: hex,
              width: 1.5,
              padding: 1,
              writingMode,
            });
          } else if (kind === 'strike') {
            overlayer.add(ann.id, range, Overlayer.strikethrough, {
              color: hex,
              width: 1.8,
              writingMode,
            });
          }
          nextKeys.add(ann.id);
        } catch {
          /* skip unresolvable range safely */
        }
      }
      this.drawnKeysBySection.set(index, nextKeys);
    }
  }

  async jumpToAnnotation(ann: AnnotationItem): Promise<boolean> {
    if (!this.view) return false;
    const target = ann.locator?.startsWith('epubcfi(') ? ann.locator : ann.chapter_index;
    await this.setProgress(target);

    if (this.scrollModeActive) {
      await new Promise((r) => setTimeout(r, 150));
      for (const entry of this.mountedSections.values()) {
        if (entry.sectionIndex !== ann.chapter_index || !entry.doc) continue;
        const hit = entry.doc.querySelector<HTMLElement>(`[data-annotation-ids~="${ann.id}"]`);
        if (hit && this.scrollHost) {
          const frameTop = entry.iframeEl.offsetTop + hit.getBoundingClientRect().top;
          this.scrollHost.scrollTo({ top: Math.max(0, entry.wrapperEl.offsetTop + frameTop - 120), behavior: 'smooth' });
          hit.classList.remove('ma-annotation-flash');
          void hit.offsetWidth;
          hit.classList.add('ma-annotation-flash');
          return true;
        }
      }
      return false;
    }

    await new Promise((r) => setTimeout(r, 120));
    this.renderOverlayers();

    const Overlayer = this.overlayerClass;
    const contents = this.view.renderer?.getContents?.() ?? [];
    for (const entry of contents) {
      if (!entry.doc || typeof entry.index !== 'number' || !entry.overlayer) continue;
      const range = this.resolveRangeInContent(entry.doc, entry.index, ann);
      if (range && Overlayer) {
        if (this.flashTimer) window.clearTimeout(this.flashTimer);
        try {
          entry.overlayer.add('__ma_flash__', range, Overlayer.outline, {
            color: '#E0BC88',
            width: 2.5,
            padding: 3,
          });
          this.flashTimer = window.setTimeout(() => {
            try {
              entry.overlayer?.remove('__ma_flash__');
            } catch {
              /* ignore */
            }
          }, 1500);
        } catch {
          /* ignore */
        }
        return true;
      }
    }
    return false;
  }

  private clearPaginatorBackground(): void {
    const rendererEl = this.view?.renderer as unknown as HTMLElement | undefined;
    const sr = rendererEl?.shadowRoot;
    if (!sr) return;
    const bgHost = sr.getElementById('background');
    if (!bgHost) return;
    bgHost.style.background = 'transparent';
    bgHost.style.backgroundColor = 'transparent';
    for (const child of Array.from(bgHost.children)) {
      const div = child as HTMLElement;
      div.style.background = 'transparent';
      div.style.backgroundColor = 'transparent';
    }
  }

  private positionKey(): string {
    return `${this.location.locator}@${this.location.percentage.toFixed(4)}@${this.location.chapterTitle}`;
  }

  async next(): Promise<boolean> {
    if (this.scrollModeActive && this.scrollHost) {
      const before = this.scrollHost.scrollTop;
      const maxTop = Math.max(0, this.scrollHost.scrollHeight - this.scrollHost.clientHeight);
      this.scrollHost.scrollBy({ top: this.scrollHost.clientHeight * 0.88, behavior: 'smooth' });
      return before < maxTop - 4 || this.activeScrollSectionPos < this.linearSectionIndices.length - 1;
    }
    if (!this.view) return false;
    const before = this.positionKey();
    await this.view.next();
    return this.positionKey() !== before;
  }

  async prev(): Promise<boolean> {
    if (this.scrollModeActive && this.scrollHost) {
      const before = this.scrollHost.scrollTop;
      this.scrollHost.scrollBy({ top: -this.scrollHost.clientHeight * 0.88, behavior: 'smooth' });
      return before > 4 || this.activeScrollSectionPos > 0;
    }
    if (!this.view) return false;
    const before = this.positionKey();
    await this.view.prev();
    return this.positionKey() !== before;
  }

  canGoBack(): boolean {
    return Boolean(!this.scrollModeActive && this.view?.history?.canGoBack);
  }

  goBack(): void {
    this.view?.history?.back();
  }

  getActiveDocument(): Document | null {
    if (this.scrollModeActive) {
      return this.mountedSections.get(this.activeScrollSectionPos)?.doc ?? null;
    }
    return this.view?.renderer?.getContents?.()?.[0]?.doc ?? null;
  }

  getPrimaryIframe(): HTMLIFrameElement | null {
    if (this.scrollModeActive) {
      return this.mountedSections.get(this.activeScrollSectionPos)?.iframeEl ?? null;
    }
    if (!this.view) return null;
    const shadow = this.view.shadowRoot;
    const fromView = shadow?.querySelector('iframe') ?? this.view.querySelector('iframe');
    if (fromView) return fromView;
    const paginator = shadow?.querySelector('foliate-paginator') as HTMLElement | null;
    return paginator?.shadowRoot?.querySelector('iframe') ?? paginator?.querySelector('iframe') ?? null;
  }

  getActiveText(): string {
    if (this.scrollModeActive) {
      return (this.mountedSections.get(this.activeScrollSectionPos)?.doc?.body?.innerText || '').trim();
    }
    const docs = this.view?.renderer?.getContents?.() ?? [];
    return docs.map((d) => d.doc?.body?.innerText || '').join('\n\n').trim();
  }

  async getMetadata() {
    const meta = this.view?.book?.metadata;
    return { title: meta?.title, author: typeof meta?.author === 'string' ? meta.author : undefined };
  }

  async getContents() {
    return this.getActiveText();
  }

  async getProgress(): Promise<ReaderLocationState> {
    return this.location;
  }

  async setProgress(target: string | number): Promise<void> {
    if (!this.view) return;
    if (this.scrollModeActive) {
      const resolved = this.resolveTargetToSection(target);
      await this.enterScrollMode(resolved.sectionIndex, resolved.ratio);
      return;
    }

    if (typeof target === 'number') {
      const fraction = Math.max(0, Math.min(1, target / 100));
      if (fraction <= 0.0005) {
        await this.view.goTo(this.getFirstLinearSectionIndex(this.view));
        return;
      }
      if (fraction >= 0.9995) {
        const lastIdx = this.getLastLinearSectionIndex(this.view);
        if (this.view.goToFraction) await this.view.goToFraction(0.999999);
        else await this.view.goTo(lastIdx);
        return;
      }
      if (this.view.goToFraction) await this.view.goToFraction(fraction);
      else await this.view.goTo(fraction);
    } else {
      const parsed = parseFoliateTarget(target);
      if (parsed?.sectionIndex !== undefined) {
        await this.view.goTo(parsed.sectionIndex);
      } else {
        await this.view.goTo(target);
      }
    }
  }

  async getTOC(): Promise<ReaderTocItem[]> {
    return mapToc(this.view?.book?.toc ?? []);
  }

  getSectionPreviewTitle(ratio: number): string {
    const book = this.view?.book;
    const sections = book?.sections ?? [];
    if (sections.length === 0) return this.location.chapterTitle || '';
    const sizes = sections.map((s) => (s.linear !== 'no' && (s.size ?? 0) > 0 ? Number(s.size) : 0));
    const total = sizes.reduce((a, b) => a + b, 0);
    if (total <= 0) return this.location.chapterTitle || '';
    const target = Math.max(0, Math.min(1, ratio)) * total;
    let acc = 0;
    let secIdx = 0;
    for (let i = 0; i < sizes.length; i++) {
      acc += sizes[i];
      if (target <= acc || i === sizes.length - 1) {
        secIdx = i;
        break;
      }
    }
    return this.resolveSectionTitle(secIdx);
  }

  async search(query: string): Promise<ReaderSearchHit[]> {
    if (!this.view || !query.trim()) return [];
    const hits: ReaderSearchHit[] = [];
    for await (const item of this.view.search({ query })) {
      if (item.subitems?.length) {
        for (const sub of item.subitems) {
          if (sub.cfi) {
            hits.push({
              locator: sub.cfi,
              title: item.label || '匹配位置',
              excerpt: String(sub.excerpt || ''),
            });
          }
          if (hits.length >= 50) break;
        }
      } else if (item.cfi) {
        hits.push({
          locator: item.cfi,
          title: item.label || '匹配位置',
          excerpt: String(item.excerpt || ''),
        });
      }
      if (hits.length >= 50) break;
    }
    return hits;
  }

  async close(): Promise<void> {
    this.exitScrollMode();
    try {
      this.view?.close();
    } catch {
      /* ignore */
    }
  }

  async destroy(): Promise<void> {
    this.mountSeq++;
    this.pendingReloadLocator = null;
    await this.close();
    if (this.container) this.container.innerHTML = '';
    this.view = null;
  }

  // ── Smart TTS Helpers (Viewport Anchor, Highlight, Click-to-Read, Auto-Follow) ──

  private collectTtsElements(doc: Document): HTMLElement[] {
    if (!doc.body) return [];
    const selector = 'p, h1, h2, h3, h4, h5, h6, blockquote, li, pre';
    const raw = Array.from(doc.body.querySelectorAll<HTMLElement>(selector));
    const filtered = raw.filter((el) => {
      const txt = (el.innerText || el.textContent || '').trim();
      if (!txt) return false;
      // Avoid parent wrapping another selectable block (e.g., blockquote > p or li > p)
      if (el.querySelector(selector)) return false;
      return true;
    });

    const targetList =
      filtered.length > 0
        ? filtered
        : Array.from(doc.body.querySelectorAll<HTMLElement>('div, section')).filter((el) => {
            const txt = (el.innerText || el.textContent || '').trim();
            return Boolean(txt) && el.children.length === 0;
          });

    targetList.forEach((el, idx) => {
      el.dataset.maTtsBlock = String(idx);
    });
    return targetList;
  }

  private ensureTtsStyleInDoc(doc: Document): void {
    if (!doc.head && !doc.documentElement) return;
    if (doc.getElementById('ma-tts-style')) return;
    const style = doc.createElement('style');
    style.id = 'ma-tts-style';
    style.textContent = `
      .ma-tts-active-block {
        background-color: rgba(169, 137, 91, 0.14) !important;
        box-shadow: inset 2.5px 0 0 rgba(169, 137, 91, 0.72);
        border-radius: 2px;
      }
      .ma-tts-interactive [data-ma-tts-block]:hover {
        background-color: rgba(169, 137, 91, 0.07) !important;
        box-shadow: inset 2px 0 0 rgba(169, 137, 91, 0.55);
        cursor: pointer;
      }
    `;
    (doc.head || doc.documentElement).appendChild(style);
  }

  private syncTtsDocState(doc: Document, sectionIndex: number): void {
    if (!doc.body) return;
    this.ensureTtsStyleInDoc(doc);
    this.collectTtsElements(doc);

    doc.body.classList.toggle('ma-tts-interactive', this.ttsInteractive);
    if (!this.ttsBoundDocs.has(doc)) {
      this.ttsBoundDocs.set(doc, sectionIndex);
      doc.addEventListener('click', (ev) => {
        if (!this.ttsInteractive || !this.ttsSelectHandler) return;
        const sel = doc.getSelection()?.toString().trim();
        if (sel) return;
        const target = ev.target as HTMLElement | null;
        if (!target) return;
        if (target.closest('a')) return;
        const blockEl = target.closest<HTMLElement>('[data-ma-tts-block]');
        if (!blockEl) return;
        const blkIdx = Number(blockEl.dataset.maTtsBlock);
        const secIdx = this.ttsBoundDocs.get(doc) ?? sectionIndex;
        if (Number.isFinite(blkIdx) && blkIdx >= 0) {
          this.ttsSelectHandler(secIdx, blkIdx);
        }
      });
    } else {
      this.ttsBoundDocs.set(doc, sectionIndex);
    }

    const oldHighlighted = doc.querySelectorAll('.ma-tts-active-block');
    oldHighlighted.forEach((n) => n.classList.remove('ma-tts-active-block'));
    if (this.ttsHighlightTarget && this.ttsHighlightTarget.sectionIndex === sectionIndex) {
      const match = doc.querySelector<HTMLElement>(`[data-ma-tts-block="${this.ttsHighlightTarget.blockIndex}"]`);
      match?.classList.add('ma-tts-active-block');
    }
  }

  private syncAllTtsDocs(): void {
    if (this.scrollModeActive) {
      for (const entry of this.mountedSections.values()) {
        if (entry.doc) this.syncTtsDocState(entry.doc, entry.sectionIndex);
      }
      return;
    }
    const contents = this.view?.renderer?.getContents?.() ?? [];
    for (const c of contents) {
      if (c.doc && typeof c.index === 'number') {
        this.syncTtsDocState(c.doc, c.index);
      }
    }
  }

  setTtsInteractive(enabled: boolean, onSelect?: (sectionIndex: number, blockIndex: number) => void): void {
    this.ttsInteractive = enabled;
    if (onSelect) this.ttsSelectHandler = onSelect;
    this.syncAllTtsDocs();
  }

  setTtsHighlight(sectionIndex: number | null, blockIndex: number | null): void {
    this.ttsHighlightTarget =
      sectionIndex !== null && blockIndex !== null ? { sectionIndex, blockIndex } : null;
    this.syncAllTtsDocs();
  }

  private getIframeScreenRect(doc: Document): DOMRect | null {
    const frame = doc.defaultView?.frameElement as HTMLElement | null;
    if (!frame) return null;
    return frame.getBoundingClientRect();
  }

  private isElementInHostViewport(el: HTMLElement, doc: Document, hostRect: DOMRect): boolean {
    const frameRect = this.getIframeScreenRect(doc);
    if (!frameRect) return false;
    const rects = Array.from(el.getClientRects());
    const box = rects.length > 0 ? rects : [el.getBoundingClientRect()];
    return box.some((r) => {
      if (r.width === 0 && r.height === 0) return false;
      const absL = frameRect.left + r.left;
      const absR = frameRect.left + r.right;
      const absT = frameRect.top + r.top;
      const absB = frameRect.top + r.bottom;
      return (
        absR > hostRect.left + 6 &&
        absL < hostRect.right - 6 &&
        absB > hostRect.top + 6 &&
        absT < hostRect.bottom - 6
      );
    });
  }

  getTtsBlocksForSection(sectionIndex: number): {
    sectionIndex: number;
    blocks: Array<{ sectionIndex: number; blockIndex: number; text: string }>;
    firstVisibleBlockIndex: number;
  } | null {
    let doc: Document | null = null;
    let hostRect: DOMRect | null = null;

    if (this.scrollModeActive) {
      for (const entry of this.mountedSections.values()) {
        if (entry.sectionIndex === sectionIndex && entry.doc) {
          doc = entry.doc;
          break;
        }
      }
      hostRect = this.scrollHost?.getBoundingClientRect() ?? null;
    } else {
      const contents = this.view?.renderer?.getContents?.() ?? [];
      const found = contents.find((c) => c.index === sectionIndex && c.doc);
      doc = found?.doc ?? null;
      hostRect = this.view?.getBoundingClientRect() ?? null;
    }

    if (!doc) return null;
    const els = this.collectTtsElements(doc);
    const blocks = els.map((el, idx) => ({
      sectionIndex,
      blockIndex: idx,
      text: (el.innerText || el.textContent || '').trim(),
    }));

    let firstVisibleBlockIndex = 0;
    if (hostRect) {
      for (let i = 0; i < els.length; i++) {
        if (this.isElementInHostViewport(els[i], doc, hostRect)) {
          firstVisibleBlockIndex = i;
          break;
        }
      }
    }

    return { sectionIndex, blocks, firstVisibleBlockIndex };
  }

  getTtsBlocksForActiveView(): {
    sectionIndex: number;
    blocks: Array<{ sectionIndex: number; blockIndex: number; text: string }>;
    firstVisibleBlockIndex: number;
  } | null {
    const activeSecIdx = this.scrollModeActive
      ? (this.linearSectionIndices[this.activeScrollSectionPos] ?? this.location.chapterIndex)
      : (this.view?.renderer?.getContents?.()?.[0]?.index ?? this.location.chapterIndex);
    return this.getTtsBlocksForSection(activeSecIdx);
  }

  findTtsBlockForText(sectionIndex: number, snippet: string): number | null {
    const res = this.getTtsBlocksForSection(sectionIndex);
    if (!res || !snippet.trim()) return null;
    const clean = snippet.replace(/\s+/g, '').slice(0, 32);
    for (const b of res.blocks) {
      const norm = b.text.replace(/\s+/g, '');
      if (norm.includes(clean)) return b.blockIndex;
    }
    return null;
  }

  async ensureTtsBlockVisible(
    sectionIndex: number,
    blockIndex: number,
    autoFollow: boolean,
  ): Promise<'visible' | 'turned' | 'offscreen'> {
    if (this.scrollModeActive && this.scrollHost) {
      for (const entry of this.mountedSections.values()) {
        if (entry.sectionIndex !== sectionIndex || !entry.doc) continue;
        const el = entry.doc.querySelector<HTMLElement>(`[data-ma-tts-block="${blockIndex}"]`);
        if (!el) return 'offscreen';
        const hostRect = this.scrollHost.getBoundingClientRect();
        const frameRect = entry.iframeEl.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        const absTop = frameRect.top + elRect.top;
        const absBottom = frameRect.top + elRect.bottom;
        const comfortableTop = hostRect.top + 36;
        const comfortableBottom = hostRect.bottom - 96;
        if (absTop >= comfortableTop && absBottom <= comfortableBottom) {
          return 'visible';
        }
        if (!autoFollow) return 'offscreen';
        const delta = absTop - (hostRect.top + hostRect.height * 0.36);
        this.scrollHost.scrollBy({ top: delta, behavior: 'smooth' });
        return 'turned';
      }
      return 'offscreen';
    }

    const contents = this.view?.renderer?.getContents?.() ?? [];
    const entry = contents.find((c) => c.index === sectionIndex && c.doc);
    const hostRect = this.view?.getBoundingClientRect() ?? null;
    if (!entry?.doc || !hostRect) {
      if (!autoFollow || !this.view) return 'offscreen';
      await this.view.goTo(sectionIndex);
      return 'turned';
    }

    const el = entry.doc.querySelector<HTMLElement>(`[data-ma-tts-block="${blockIndex}"]`);
    if (!el) return 'offscreen';
    if (this.isElementInHostViewport(el, entry.doc, hostRect)) {
      return 'visible';
    }
    if (!autoFollow || !this.view) return 'offscreen';

    try {
      const range = entry.doc.createRange();
      range.selectNodeContents(el);
      const cfi = this.view.getCFI?.(sectionIndex, range);
      if (cfi) {
        await this.view.goTo(cfi);
        return 'turned';
      }
    } catch {
      /* fallback below */
    }
    await this.view.next();
    return 'turned';
  }

  async advanceToNextLinearSectionForTts(): Promise<{
    sectionIndex: number;
    blocks: Array<{ sectionIndex: number; blockIndex: number; text: string }>;
  } | null> {
    const linear = this.buildLinearSectionIndices();
    const curSec = this.scrollModeActive
      ? (this.linearSectionIndices[this.activeScrollSectionPos] ?? this.location.chapterIndex)
      : (this.view?.renderer?.getContents?.()?.[0]?.index ?? this.location.chapterIndex);
    const curPos = linear.indexOf(curSec);
    const nextPos = curPos >= 0 ? curPos + 1 : -1;
    if (nextPos < 0 || nextPos >= linear.length) return null;

    const nextSec = linear[nextPos];
    if (this.scrollModeActive) {
      await this.mountScrollSection(nextPos, 'append', this.scrollSeq);
      this.activeScrollSectionPos = nextPos;
      this.activeScrollSectionRatio = 0;
      const ent = this.mountedSections.get(nextPos);
      if (ent && this.scrollHost) {
        this.scrollHost.scrollTo({ top: Math.max(0, ent.wrapperEl.offsetTop - 24), behavior: 'smooth' });
        this.emitScrollRelocate();
      }
      const res = this.getTtsBlocksForSection(nextSec);
      return res ? { sectionIndex: nextSec, blocks: res.blocks } : null;
    }

    if (!this.view) return null;
    await this.view.goTo(nextSec);
    // Wait briefly for section iframe load event to register doc
    for (let attempt = 0; attempt < 20; attempt++) {
      const res = this.getTtsBlocksForSection(nextSec);
      if (res && res.blocks.length > 0) {
        return { sectionIndex: nextSec, blocks: res.blocks };
      }
      await new Promise((r) => setTimeout(r, 60));
    }
    const fallback = this.getTtsBlocksForSection(nextSec);
    return fallback ? { sectionIndex: nextSec, blocks: fallback.blocks } : null;
  }
}
