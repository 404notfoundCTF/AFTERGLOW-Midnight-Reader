import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy, PageViewport, RenderTask, TextLayer } from 'pdfjs-dist';
import type { ReaderAdapter, ReaderLocationState, ReaderSearchHit, ReaderTocItem } from './ReaderAdapter';
import { getStoredPinToken } from '../services/api';
import { computeDiscretePageProgress, clampNum } from '../utils/readingProgress';
import {
  PDF_MAX_ZOOM,
  PDF_MIN_ZOOM,
  clampPdfScale,
  computePdfFitScale,
  defaultPdfZoomMode,
  getPdfSpread,
  stepPdfSpread,
  type PdfViewMode,
  type PdfZoomMode,
} from '../utils/pdfLayout';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';

const MAX_CANVAS_PIXELS = 16_777_216;
const SCROLL_BUFFER_RADIUS = 2;
const SCROLL_EVICT_RADIUS = 5;

export interface PdfZoomState {
  zoomMode: PdfZoomMode;
  effectiveScale: number;
  customScale: number;
  isPreview?: boolean;
}

export interface PdfViewConfig {
  mode: PdfViewMode;
  zoomMode?: PdfZoomMode;
  customScale?: number;
  coverAlone?: boolean;
}

interface ScrollPageSlot {
  pageNum: number;
  slotEl: HTMLElement;
  frameEl: HTMLElement;
  canvas: HTMLCanvasElement | null;
  state: 'idle' | 'rendering' | 'rendered';
  renderedScale: number;
}

export class PdfAdapter implements ReaderAdapter {
  readonly kind = 'pdf' as const;
  private doc: PDFDocumentProxy | null = null;
  private currentPage = 1;
  private totalPages = 1;
  private initialPage = 1;
  private host: HTMLElement | null = null;

  private viewMode: PdfViewMode = 'single';
  private zoomMode: PdfZoomMode = 'fit-page';
  private customScale = 1.0;
  private effectiveScale = 1.0;
  private coverAlone = false;

  private pageBaseSizes = new Map<number, { width: number; height: number }>();
  private defaultPageSize = { width: 595, height: 842 };

  private activeRenderTasks = new Map<number, RenderTask>();
  private textLayers = new Map<number, { layer: TextLayer; el: HTMLElement }>();
  private scrollSlots = new Map<number, ScrollPageSlot>();
  private scrollObserver: IntersectionObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private cleanupHostEvents: (() => void) | null = null;
  private renderGeneration = 0;

  // Interactive zoom preview & pan refs
  private stageEl: HTMLElement | null = null;
  private zoomPreviewScale: number | null = null;
  private zoomBaseScale = 1.0;
  private zoomCommitTimer: number | null = null;
  private resizeTimer: number | null = null;
  private scrollSyncRaf: number | null = null;
  private suppressScrollTracking = false;

  constructor(
    private readonly onRelocate?: (loc: ReaderLocationState) => void,
    private readonly onZoomChange?: (zoom: PdfZoomState) => void,
  ) {}

  async open(source: { bookId: string; fileUrl: string; format: string; initialLocator?: string }): Promise<void> {
    const headers: Record<string, string> = {};
    const token = getStoredPinToken();
    if (token) headers['x-archive-pin-token'] = token;

    const resp = await fetch(source.fileUrl, { headers });
    if (!resp.ok) throw new Error(`PDF 加载失败 (HTTP ${resp.status})`);
    const data = new Uint8Array(await resp.arrayBuffer());
    const task = pdfjsLib.getDocument({ data });
    this.doc = await task.promise;
    this.totalPages = Math.max(1, this.doc.numPages);

    const parsedPage = source.initialLocator ? Number(source.initialLocator.replace(/^page:/, '')) : 1;
    this.initialPage = Number.isFinite(parsedPage) && parsedPage >= 1 ? Math.min(this.totalPages, Math.floor(parsedPage)) : 1;
    this.currentPage = this.initialPage;

    // Measure page 1 base points cleanly so initial layout has exact proportions
    const p1 = await this.getPageBaseSize(1);
    this.defaultPageSize = p1;
  }

  async render(container: HTMLElement): Promise<void> {
    this.host = container;
    this.attachHostObservers();
    await this.renderActiveView(true);
  }

  getZoomState(): PdfZoomState {
    return {
      zoomMode: this.zoomMode,
      effectiveScale: this.effectiveScale,
      customScale: this.customScale,
    };
  }

  async setViewConfig(cfg: PdfViewConfig): Promise<void> {
    const prevMode = this.viewMode;
    const prevZoomMode = this.zoomMode;
    const prevCustom = this.customScale;
    const prevCover = this.coverAlone;

    this.viewMode = cfg.mode;
    this.coverAlone = Boolean(cfg.coverAlone);

    if (cfg.zoomMode) {
      this.zoomMode = cfg.zoomMode;
    } else if (cfg.mode !== prevMode && prevZoomMode !== 'custom') {
      this.zoomMode = defaultPdfZoomMode(cfg.mode);
    }

    if (typeof cfg.customScale === 'number' && Number.isFinite(cfg.customScale)) {
      this.customScale = clampPdfScale(cfg.customScale, PDF_MIN_ZOOM, PDF_MAX_ZOOM);
    }

    const modeChanged = prevMode !== this.viewMode;
    const coverChanged = prevCover !== this.coverAlone;
    const zoomChanged =
      prevZoomMode !== this.zoomMode ||
      (this.zoomMode === 'custom' && Math.abs(prevCustom - this.customScale) > 0.004);

    if (!this.doc || !this.host) return;
    if (modeChanged || coverChanged || zoomChanged) {
      await this.renderActiveView(modeChanged);
    }
  }

  requestRefit(): void {
    if (!this.doc || !this.host || this.zoomMode === 'custom') return;
    if (this.resizeTimer) window.clearTimeout(this.resizeTimer);
    this.resizeTimer = window.setTimeout(() => {
      void this.handleViewportResize();
    }, 80);
  }

  previewScale(nextScale: number): void {
    const base = this.zoomPreviewScale ?? this.effectiveScale;
    if (this.zoomPreviewScale === null) {
      this.zoomBaseScale = base;
    }
    const next = clampPdfScale(nextScale, PDF_MIN_ZOOM, PDF_MAX_ZOOM);
    this.zoomPreviewScale = next;
    this.zoomMode = 'custom';
    this.customScale = next;
    this.effectiveScale = next;

    if (this.stageEl && this.zoomBaseScale > 0) {
      const ratio = next / this.zoomBaseScale;
      this.stageEl.style.transform = `scale(${ratio.toFixed(4)})`;
    }
    this.emitZoomChange(next, true);

    if (this.zoomCommitTimer) window.clearTimeout(this.zoomCommitTimer);
    this.zoomCommitTimer = window.setTimeout(() => {
      this.zoomCommitTimer = null;
      void this.commitPreviewScale();
    }, 140);
  }

  async commitPreviewScale(explicitScale?: number): Promise<void> {
    if (this.zoomCommitTimer) {
      window.clearTimeout(this.zoomCommitTimer);
      this.zoomCommitTimer = null;
    }
    const target =
      typeof explicitScale === 'number' && Number.isFinite(explicitScale)
        ? clampPdfScale(explicitScale, PDF_MIN_ZOOM, PDF_MAX_ZOOM)
        : this.effectiveScale;

    const alreadyCommitted =
      this.zoomPreviewScale === null && Math.abs(target - this.effectiveScale) < 0.002;

    if (this.stageEl) this.stageEl.style.transform = '';
    this.zoomPreviewScale = null;
    this.zoomMode = 'custom';
    this.customScale = target;
    this.effectiveScale = target;
    this.emitZoomChange(target, false);

    if (alreadyCommitted || !this.doc || !this.host) return;
    await this.renderActiveView(false);
  }

  async setScale(nextScale: number): Promise<void> {
    if (this.zoomCommitTimer) {
      window.clearTimeout(this.zoomCommitTimer);
      this.zoomCommitTimer = null;
    }
    if (this.stageEl) this.stageEl.style.transform = '';
    this.zoomPreviewScale = null;
    this.zoomMode = 'custom';
    this.customScale = clampPdfScale(nextScale, PDF_MIN_ZOOM, PDF_MAX_ZOOM);
    if (this.doc && this.host) {
      await this.renderActiveView(false);
    } else {
      this.effectiveScale = this.customScale;
      this.emitZoomChange(this.effectiveScale, false);
    }
  }

  async setFitMode(mode: 'fit-page' | 'fit-width'): Promise<void> {
    if (this.zoomCommitTimer) {
      window.clearTimeout(this.zoomCommitTimer);
      this.zoomCommitTimer = null;
    }
    if (this.stageEl) this.stageEl.style.transform = '';
    this.zoomPreviewScale = null;
    this.zoomMode = mode;
    if (this.doc && this.host) {
      await this.renderActiveView(false);
    }
  }

  async zoomIn(): Promise<void> {
    const cur = this.effectiveScale || 1;
    const next = clampPdfScale(Math.round((cur + 0.1) * 100) / 100, PDF_MIN_ZOOM, PDF_MAX_ZOOM);
    await this.setScale(next);
  }

  async zoomOut(): Promise<void> {
    const cur = this.effectiveScale || 1;
    const next = clampPdfScale(Math.round((cur - 0.1) * 100) / 100, PDF_MIN_ZOOM, PDF_MAX_ZOOM);
    await this.setScale(next);
  }

  /** Whether a discrete page/spread turn is possible in the given direction */
  canTurn(dir: 'prev' | 'next'): boolean {
    if (!this.doc || this.viewMode === 'scroll') return false;
    if (this.viewMode === 'dual') {
      return dir === 'next'
        ? stepPdfSpread(this.currentPage, this.totalPages, 1, this.coverAlone) !== this.currentPage
        : stepPdfSpread(this.currentPage, this.totalPages, -1, this.coverAlone) !== this.currentPage;
    }
    return dir === 'next' ? this.currentPage < this.totalPages : this.currentPage > 1;
  }

  /** Backward-compatible renderPage signature used by discrete seek & callers */
  async renderPage(pageNum: number, dual?: boolean): Promise<void> {
    if (dual !== undefined) {
      this.viewMode = dual ? 'dual' : this.viewMode === 'scroll' ? 'scroll' : 'single';
    }
    this.currentPage = Math.max(1, Math.min(this.totalPages, Math.floor(pageNum)));
    if (this.viewMode === 'scroll') {
      await this.scrollToPage(this.currentPage, true);
      return;
    }
    await this.renderPaginatedPages();
  }

  async next(): Promise<boolean> {
    if (!this.doc) return false;
    if (this.viewMode === 'scroll' && this.host) {
      const beforeTop = this.host.scrollTop;
      const maxTop = Math.max(0, this.host.scrollHeight - this.host.clientHeight);
      if (beforeTop >= maxTop - 4 && this.currentPage >= this.totalPages) return false;
      this.host.scrollBy({ top: this.host.clientHeight * 0.86, behavior: 'smooth' });
      return true;
    }

    const before = this.currentPage;
    if (this.viewMode === 'dual') {
      const nextPage = stepPdfSpread(this.currentPage, this.totalPages, 1, this.coverAlone);
      if (nextPage === before) return false;
      await this.renderPage(nextPage);
      return true;
    }

    if (this.currentPage < this.totalPages) {
      await this.renderPage(this.currentPage + 1);
      return true;
    }
    return false;
  }

  async prev(): Promise<boolean> {
    if (!this.doc) return false;
    if (this.viewMode === 'scroll' && this.host) {
      if (this.host.scrollTop <= 4 && this.currentPage <= 1) return false;
      this.host.scrollBy({ top: -this.host.clientHeight * 0.86, behavior: 'smooth' });
      return true;
    }

    const before = this.currentPage;
    if (this.viewMode === 'dual') {
      const prevPage = stepPdfSpread(this.currentPage, this.totalPages, -1, this.coverAlone);
      if (prevPage === before) return false;
      await this.renderPage(prevPage);
      return true;
    }

    if (this.currentPage > 1) {
      await this.renderPage(this.currentPage - 1);
      return true;
    }
    return false;
  }

  private async getPageBaseSize(pageNum: number): Promise<{ width: number; height: number }> {
    const cached = this.pageBaseSizes.get(pageNum);
    if (cached) return cached;
    if (!this.doc) return this.defaultPageSize;
    try {
      const page = await this.doc.getPage(pageNum);
      const vp = page.getViewport({ scale: 1 });
      const size = { width: Math.max(100, vp.width), height: Math.max(100, vp.height) };
      this.pageBaseSizes.set(pageNum, size);
      return size;
    } catch {
      return this.defaultPageSize;
    }
  }

  private cancelTextLayer(pageNum: number): void {
    const entry = this.textLayers.get(pageNum);
    if (!entry) return;
    try {
      entry.layer.cancel();
    } catch {
      /* ignore */
    }
    entry.el.remove();
    this.textLayers.delete(pageNum);
  }

  private cancelAllTextLayers(): void {
    for (const pageNum of Array.from(this.textLayers.keys())) {
      this.cancelTextLayer(pageNum);
    }
  }

  /**
   * 在页面容器（已定位为 relative）上叠加 pdf.js 文本层：
   * 文字透明、可选中 / 复制 / 供选区工具条与 AI 解析使用，视觉上仍由下方 canvas 呈现。
   */
  private async mountTextLayer(
    page: PDFPageProxy,
    pageNum: number,
    viewport: PageViewport,
    layerHost: HTMLElement,
    gen: number,
  ): Promise<void> {
    this.cancelTextLayer(pageNum);
    const container = document.createElement('div');
    container.className = 'ma-pdf-text-layer';
    container.dataset.pdfTextPage = String(pageNum);
    container.style.setProperty('--scale-factor', String(viewport.scale));
    container.style.width = `${Math.round(viewport.width)}px`;
    container.style.height = `${Math.round(viewport.height)}px`;
    layerHost.appendChild(container);
    try {
      const layer = new pdfjsLib.TextLayer({
        textContentSource: page.streamTextContent(),
        container,
        viewport,
      });
      this.textLayers.set(pageNum, { layer, el: container });
      await layer.render();
      if (gen !== this.renderGeneration || !container.isConnected) {
        this.cancelTextLayer(pageNum);
      }
    } catch {
      container.remove();
      if (this.textLayers.get(pageNum)?.el === container) this.textLayers.delete(pageNum);
    }
  }

  private cancelAllRenderTasks(): void {
    for (const task of this.activeRenderTasks.values()) {
      try {
        task.cancel();
      } catch {
        /* ignore */
      }
    }
    this.activeRenderTasks.clear();
    this.cancelAllTextLayers();
  }

  private clearScrollInfra(): void {
    this.scrollObserver?.disconnect();
    this.scrollObserver = null;
    for (const [p, slot] of this.scrollSlots.entries()) {
      this.cancelTextLayer(p);
      if (slot.canvas) {
        slot.canvas.width = 0;
        slot.canvas.height = 0;
      }
    }
    this.scrollSlots.clear();
  }

  private async computeCurrentEffectiveScale(): Promise<number> {
    const host = this.host;
    const vw = host?.clientWidth || 960;
    const vh = host?.clientHeight || 700;

    if (this.zoomMode === 'custom') {
      return clampPdfScale(this.customScale, PDF_MIN_ZOOM, PDF_MAX_ZOOM);
    }

    if (this.viewMode === 'dual') {
      const spread = getPdfSpread(this.currentPage, this.totalPages, this.coverAlone);
      const p1 = await this.getPageBaseSize(spread.pages[0]);
      const p2 = spread.pages[1] ? await this.getPageBaseSize(spread.pages[1]) : undefined;
      return computePdfFitScale({
        mode: 'dual',
        zoomMode: this.zoomMode,
        customScale: this.customScale,
        viewportWidth: vw,
        viewportHeight: vh,
        pageWidth: p1.width,
        pageHeight: p1.height,
        secondPageWidth: p2?.width,
        secondPageHeight: p2?.height,
      });
    }

    const base = this.viewMode === 'scroll' ? this.defaultPageSize : await this.getPageBaseSize(this.currentPage);
    return computePdfFitScale({
      mode: this.viewMode,
      zoomMode: this.zoomMode,
      customScale: this.customScale,
      viewportWidth: vw,
      viewportHeight: vh,
      pageWidth: base.width,
      pageHeight: base.height,
    });
  }

  private emitZoomChange(overrideScale?: number, isPreview = false): void {
    const eff = overrideScale ?? this.effectiveScale;
    this.onZoomChange?.({
      zoomMode: this.zoomMode,
      effectiveScale: eff,
      customScale: this.zoomMode === 'custom' ? eff : this.customScale,
      isPreview,
    });
  }

  private computeDprForViewport(cssWidth: number, cssHeight: number): number {
    const desired = Math.min(window.devicePixelRatio || 1, 2.5);
    const totalPixels = cssWidth * cssHeight * desired * desired;
    if (totalPixels <= MAX_CANVAS_PIXELS) return desired;
    return Math.max(1, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, cssWidth * cssHeight)));
  }

  private async renderActiveView(scrollToTargetPage: boolean): Promise<void> {
    if (!this.doc || !this.host) return;
    if (this.viewMode === 'scroll') {
      await this.renderContinuousScrollView(scrollToTargetPage ? this.currentPage : undefined);
    } else {
      await this.renderPaginatedPages();
    }
  }

  /** Single-page OR true side-by-side Dual Spread rendering */
  private async renderPaginatedPages(): Promise<void> {
    if (!this.doc || !this.host) return;
    const gen = ++this.renderGeneration;
    this.cancelAllRenderTasks();
    this.clearScrollInfra();

    const host = this.host;
    const prevScrollRelX =
      host.scrollWidth > host.clientWidth
        ? (host.scrollLeft + host.clientWidth / 2) / Math.max(1, host.scrollWidth)
        : 0.5;
    const prevScrollRelY =
      host.scrollHeight > host.clientHeight
        ? (host.scrollTop + host.clientHeight / 2) / Math.max(1, host.scrollHeight)
        : 0.5;

    const targetScale = await this.computeCurrentEffectiveScale();
    if (gen !== this.renderGeneration || !this.doc || !this.host) return;
    this.effectiveScale = targetScale;
    this.zoomBaseScale = targetScale;
    this.zoomPreviewScale = null;
    this.emitZoomChange();

    const spread =
      this.viewMode === 'dual'
        ? getPdfSpread(this.currentPage, this.totalPages, this.coverAlone)
        : {
            pages: [this.currentPage],
            primaryPage: this.currentPage,
            label: `第 ${this.currentPage} / ${this.totalPages} 页`,
          };
    this.currentPage = spread.primaryPage;

    // Outer container fills at least 100% width/height so margin:auto centers when smaller,
    // and collapses to 0 cleanly when zoomed larger than viewport (reaching all 4 corners!)
    const outer = document.createElement('div');
    outer.style.display = 'flex';
    outer.style.minWidth = '100%';
    outer.style.minHeight = '100%';
    outer.style.width = 'fit-content';
    outer.style.padding = '18px 20px';
    outer.style.boxSizing = 'border-box';

    const stage = document.createElement('div');
    stage.dataset.testid = this.viewMode === 'dual' ? 'pdf-dual-spread' : 'pdf-single-stage';
    stage.style.margin = 'auto';
    stage.style.display = 'inline-flex';
    stage.style.alignItems = 'stretch';
    stage.style.justifyContent = 'center';
    stage.style.position = 'relative';
    stage.style.transformOrigin = 'top center';
    this.stageEl = stage;

    const leftNum = spread.pages[0];
    const leftSize = await this.getPageBaseSize(leftNum);
    const leftCssW = Math.round(leftSize.width * targetScale);
    const leftCssH = Math.round(leftSize.height * targetScale);

    const renderedItems: Array<{
      num: number;
      scale: number;
      canvas: HTMLCanvasElement;
      holder: HTMLElement;
      w: number;
      h: number;
    }> = [];

    const makeCanvas = (w: number, h: number) => {
      const c = document.createElement('canvas');
      const dpr = this.computeDprForViewport(w, h);
      c.width = Math.max(1, Math.floor(w * dpr));
      c.height = Math.max(1, Math.floor(h * dpr));
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
      c.style.display = 'block';
      c.className = 'block bg-white shrink-0';
      return { c, dpr };
    };

    // 页面容器：负责阴影与描边（用 box-shadow 画 1px 边，不占布局），
    // 让 canvas 与文本层的坐标系都是精确的 w×h，文字选区不会错位。
    const makeHolder = (w: number, h: number, shadow: string) => {
      const holder = document.createElement('div');
      holder.style.position = 'relative';
      holder.style.width = `${w}px`;
      holder.style.height = `${h}px`;
      holder.style.flex = '0 0 auto';
      holder.style.background = '#fff';
      holder.style.boxShadow = shadow;
      return holder;
    };
    const edgeRing = '0 0 0 1px var(--reader-edge-border, rgba(198,154,99,0.22))';

    if (this.viewMode === 'dual') {
      stage.className = 'shadow-[0_20px_50px_rgba(0,0,0,0.45)]';
      const leftBuilt = makeCanvas(leftCssW, leftCssH);
      const leftHolder = makeHolder(leftCssW, leftCssH, `0 20px 50px rgba(0,0,0,0.45), ${edgeRing}`);
      leftHolder.appendChild(leftBuilt.c);
      stage.appendChild(leftHolder);
      renderedItems.push({ num: leftNum, scale: targetScale, canvas: leftBuilt.c, holder: leftHolder, w: leftCssW, h: leftCssH });

      const rightNum = spread.pages[1];
      if (rightNum) {
        // Subtle binding shadow ONLY at the seam between the two distinct pages
        const seam = document.createElement('div');
        seam.setAttribute('aria-hidden', 'true');
        seam.dataset.testid = 'pdf-dual-seam';
        seam.style.width = '18px';
        seam.style.marginLeft = '-9px';
        seam.style.marginRight = '-9px';
        seam.style.zIndex = '3';
        seam.style.pointerEvents = 'none';
        seam.style.position = 'relative';
        seam.style.background =
          'linear-gradient(90deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.16) 44%, rgba(0,0,0,0.34) 50%, rgba(0,0,0,0.16) 56%, rgba(0,0,0,0) 100%)';
        stage.appendChild(seam);

        const rightSize = await this.getPageBaseSize(rightNum);
        const rightScale = targetScale * (leftSize.height / rightSize.height);
        const rightCssW = Math.round(rightSize.width * rightScale);
        const rightBuilt = makeCanvas(rightCssW, leftCssH);
        const rightHolder = makeHolder(rightCssW, leftCssH, `0 20px 50px rgba(0,0,0,0.45), ${edgeRing}`);
        rightHolder.appendChild(rightBuilt.c);
        stage.appendChild(rightHolder);
        renderedItems.push({ num: rightNum, scale: rightScale, canvas: rightBuilt.c, holder: rightHolder, w: rightCssW, h: leftCssH });
      } else if (this.totalPages > 1 && leftNum > 1) {
        // Trailing odd page: keep clean blank right placeholder instead of duplicating
        const blank = document.createElement('div');
        blank.dataset.testid = 'pdf-dual-blank-right';
        blank.style.width = `${leftCssW}px`;
        blank.style.height = `${leftCssH}px`;
        blank.style.backgroundColor = 'rgba(255,255,255,0.03)';
        blank.style.borderLeft = '1px solid rgba(198,154,99,0.15)';
        stage.appendChild(blank);
      }
    } else {
      const built = makeCanvas(leftCssW, leftCssH);
      const holder = makeHolder(leftCssW, leftCssH, `0 14px 38px rgba(0,0,0,0.28), ${edgeRing}`);
      holder.appendChild(built.c);
      stage.appendChild(holder);
      renderedItems.push({ num: leftNum, scale: targetScale, canvas: built.c, holder, w: leftCssW, h: leftCssH });
    }

    outer.appendChild(stage);
    host.innerHTML = '';
    host.appendChild(outer);

    // Restore pan center when re-rendering after zoom
    if (host.scrollWidth > host.clientWidth) {
      host.scrollLeft = Math.max(0, prevScrollRelX * host.scrollWidth - host.clientWidth / 2);
    }
    if (host.scrollHeight > host.clientHeight) {
      host.scrollTop = Math.max(0, prevScrollRelY * host.scrollHeight - host.clientHeight / 2);
    }

    for (const item of renderedItems) {
      if (gen !== this.renderGeneration || !this.doc) return;
      const page = await this.doc.getPage(item.num);
      if (gen !== this.renderGeneration) return;
      const vp = page.getViewport({ scale: item.scale });
      const dpr = item.canvas.width / Math.max(1, item.w);
      const ctx = item.canvas.getContext('2d');
      if (!ctx) continue;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const renderTask = page.render({ canvasContext: ctx, viewport: vp });
      this.activeRenderTasks.set(item.num, renderTask);
      try {
        await renderTask.promise;
      } catch (err) {
        if ((err as { name?: string })?.name !== 'RenderingCancelledException') throw err;
      } finally {
        if (this.activeRenderTasks.get(item.num) === renderTask) {
          this.activeRenderTasks.delete(item.num);
        }
      }
      if (gen !== this.renderGeneration) return;
      // 叠加可选中文本层（文字透明，视觉仍由 canvas 呈现）
      await this.mountTextLayer(page, item.num, vp, item.holder, gen);
    }

    if (gen !== this.renderGeneration) return;
    this.emitRelocate(this.currentPage, spread.label);
  }

  /** Multi-page vertical virtualized scroll list */
  private async renderContinuousScrollView(anchorPage?: number): Promise<void> {
    if (!this.doc || !this.host) return;
    const gen = ++this.renderGeneration;
    this.cancelAllRenderTasks();
    this.clearScrollInfra();

    const host = this.host;
    const pageBefore = anchorPage ?? this.currentPage;

    const targetScale = await this.computeCurrentEffectiveScale();
    if (gen !== this.renderGeneration || !this.doc || !this.host) return;
    this.effectiveScale = targetScale;
    this.zoomBaseScale = targetScale;
    this.zoomPreviewScale = null;
    this.emitZoomChange();

    const stack = document.createElement('div');
    stack.dataset.testid = 'pdf-continuous-scroll';
    stack.style.display = 'flex';
    stack.style.flexDirection = 'column';
    stack.style.gap = '20px';
    stack.style.padding = '20px';
    stack.style.width = 'fit-content';
    stack.style.minWidth = '100%';
    stack.style.boxSizing = 'border-box';
    stack.style.transformOrigin = 'top center';
    this.stageEl = stack;

    for (let p = 1; p <= this.totalPages; p++) {
      const base = this.pageBaseSizes.get(p) ?? this.defaultPageSize;
      const w = Math.round(base.width * targetScale);
      const h = Math.round(base.height * targetScale);

      const slot = document.createElement('div');
      slot.dataset.pdfPage = String(p);
      slot.style.marginLeft = 'auto';
      slot.style.marginRight = 'auto';
      slot.style.position = 'relative';

      const frame = document.createElement('div');
      frame.style.width = `${w}px`;
      frame.style.height = `${h}px`;
      frame.style.backgroundColor = 'rgba(255,255,255,0.03)';
      frame.style.boxShadow = '0 12px 32px rgba(0,0,0,0.28), 0 0 0 1px var(--reader-edge-border, rgba(198,154,99,0.2))';
      frame.style.position = 'relative';
      frame.style.overflow = 'hidden';

      const badge = document.createElement('span');
      badge.textContent = `${p} / ${this.totalPages}`;
      badge.className =
        'pointer-events-none absolute bottom-2 right-2 px-1.5 py-0.5 text-[10px] font-mono-archive bg-black/55 text-[#E8DDC8]/75 border border-white/10';
      frame.appendChild(badge);

      slot.appendChild(frame);
      stack.appendChild(slot);

      this.scrollSlots.set(p, {
        pageNum: p,
        slotEl: slot,
        frameEl: frame,
        canvas: null,
        state: 'idle',
        renderedScale: 0,
      });
    }

    host.innerHTML = '';
    host.appendChild(stack);

    // Set up IntersectionObserver for lazy high-DPI rendering + buffer eviction
    if (typeof IntersectionObserver !== 'undefined') {
      this.scrollObserver = new IntersectionObserver(
        (entries) => {
          if (gen !== this.renderGeneration || this.viewMode !== 'scroll') return;
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const p = Number((entry.target as HTMLElement).dataset.pdfPage || 0);
            if (p >= 1) {
              void this.ensureScrollRangeRendered(p, gen);
            }
          }
        },
        { root: host, rootMargin: '900px 0px', threshold: 0.01 },
      );

      for (const s of this.scrollSlots.values()) {
        this.scrollObserver.observe(s.slotEl);
      }
    }

    await this.scrollToPage(pageBefore, true);
    void this.ensureScrollRangeRendered(this.currentPage, gen);
    this.emitRelocate(this.currentPage, `第 ${this.currentPage} / ${this.totalPages} 页`);
  }

  private async ensureScrollRangeRendered(centerPage: number, gen: number): Promise<void> {
    if (gen !== this.renderGeneration || this.viewMode !== 'scroll' || !this.doc) return;
    const minKeep = Math.max(1, centerPage - SCROLL_EVICT_RADIUS);
    const maxKeep = Math.min(this.totalPages, centerPage + SCROLL_EVICT_RADIUS);

    // Evict distant canvases cleanly to keep memory flat on 100+ page scanned PDFs
    for (const [p, slot] of this.scrollSlots.entries()) {
      if (p >= minKeep && p <= maxKeep) continue;
      const inFlight = this.activeRenderTasks.get(p);
      if (inFlight) {
        try {
          inFlight.cancel();
        } catch {
          /* ignore */
        }
        this.activeRenderTasks.delete(p);
      }
      if (slot.canvas) {
        slot.canvas.width = 0;
        slot.canvas.height = 0;
        slot.canvas.remove();
        slot.canvas = null;
      }
      this.cancelTextLayer(p);
      slot.state = 'idle';
      slot.renderedScale = 0;
    }

    const start = Math.max(1, centerPage - SCROLL_BUFFER_RADIUS);
    const end = Math.min(this.totalPages, centerPage + SCROLL_BUFFER_RADIUS);
    const order = [centerPage];
    for (let offset = 1; offset <= SCROLL_BUFFER_RADIUS; offset++) {
      if (centerPage + offset <= end) order.push(centerPage + offset);
      if (centerPage - offset >= start) order.push(centerPage - offset);
    }

    for (const p of order) {
      if (gen !== this.renderGeneration || this.viewMode !== 'scroll') return;
      await this.renderScrollPage(p, gen);
    }
  }

  private async renderScrollPage(pageNum: number, gen: number): Promise<void> {
    if (gen !== this.renderGeneration || !this.doc) return;
    const slot = this.scrollSlots.get(pageNum);
    if (!slot) return;
    const scale = this.effectiveScale;
    if (slot.state === 'rendered' && Math.abs(slot.renderedScale - scale) < 0.002) return;
    if (slot.state === 'rendering') return;

    slot.state = 'rendering';
    try {
      const page = await this.doc.getPage(pageNum);
      if (gen !== this.renderGeneration || this.viewMode !== 'scroll') {
        slot.state = 'idle';
        return;
      }

      const baseVp = page.getViewport({ scale: 1 });
      this.pageBaseSizes.set(pageNum, { width: baseVp.width, height: baseVp.height });

      const vp = page.getViewport({ scale });
      const cssW = Math.round(vp.width);
      const cssH = Math.round(vp.height);

      // Update slot frame size with synchronous scrollTop anchor adjustment if above current scroll position
      const prevH = slot.frameEl.offsetHeight;
      if (Math.abs(prevH - cssH) > 2 && this.host && slot.slotEl.offsetTop < this.host.scrollTop) {
        this.host.scrollTop += cssH - prevH;
      }
      slot.frameEl.style.width = `${cssW}px`;
      slot.frameEl.style.height = `${cssH}px`;

      const dpr = this.computeDprForViewport(cssW, cssH);
      let canvas = slot.canvas;
      if (!canvas) {
        canvas = document.createElement('canvas');
        canvas.className = 'block bg-white';
        slot.frameEl.insertBefore(canvas, slot.frameEl.firstChild);
        slot.canvas = canvas;
      }
      canvas.width = Math.max(1, Math.floor(cssW * dpr));
      canvas.height = Math.max(1, Math.floor(cssH * dpr));
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        slot.state = 'idle';
        return;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const renderTask = page.render({ canvasContext: ctx, viewport: vp });
      this.activeRenderTasks.set(pageNum, renderTask);
      await renderTask.promise;

      if (this.activeRenderTasks.get(pageNum) === renderTask) {
        this.activeRenderTasks.delete(pageNum);
      }
      if (gen !== this.renderGeneration) return;
      slot.state = 'rendered';
      slot.renderedScale = scale;
      // 叠加可选中文本层（文字透明，视觉仍由 canvas 呈现）
      await this.mountTextLayer(page, pageNum, vp, slot.frameEl, gen);
    } catch (err) {
      if ((err as { name?: string })?.name !== 'RenderingCancelledException') {
        slot.state = 'idle';
      } else {
        slot.state = 'idle';
      }
    }
  }

  private async scrollToPage(pageNum: number, instant = true): Promise<void> {
    const clamped = Math.max(1, Math.min(this.totalPages, Math.floor(pageNum)));
    this.currentPage = clamped;
    const host = this.host;
    const slot = this.scrollSlots.get(clamped);
    if (host && slot) {
      this.suppressScrollTracking = true;
      const top = Math.max(0, slot.slotEl.offsetTop - 16);
      host.scrollTo({ top, behavior: instant ? 'auto' : 'smooth' });
      window.setTimeout(() => {
        this.suppressScrollTracking = false;
      }, instant ? 60 : 360);
    }
    void this.ensureScrollRangeRendered(clamped, this.renderGeneration);
    this.emitRelocate(clamped, `第 ${clamped} / ${this.totalPages} 页`);
  }

  private handleScrollPositionUpdate(): void {
    if (this.suppressScrollTracking || this.viewMode !== 'scroll' || !this.host) return;
    const host = this.host;
    const hostRect = host.getBoundingClientRect();
    const readingY = hostRect.top + Math.min(220, hostRect.height * 0.35);

    let activePage = this.currentPage;
    let bestDist = Infinity;
    for (const slot of this.scrollSlots.values()) {
      const r = slot.slotEl.getBoundingClientRect();
      if (r.top <= readingY && r.bottom >= readingY) {
        activePage = slot.pageNum;
        bestDist = 0;
        break;
      }
      const dist = Math.min(Math.abs(r.top - readingY), Math.abs(r.bottom - readingY));
      if (dist < bestDist) {
        bestDist = dist;
        activePage = slot.pageNum;
      }
    }

    if (host.scrollTop + host.clientHeight >= host.scrollHeight - 8) {
      activePage = this.totalPages;
    }

    if (activePage !== this.currentPage) {
      this.currentPage = activePage;
      this.emitRelocate(activePage, `第 ${activePage} / ${this.totalPages} 页`);
      void this.ensureScrollRangeRendered(activePage, this.renderGeneration);
    }
  }

  private async handleViewportResize(): Promise<void> {
    if (!this.doc || !this.host || this.zoomMode === 'custom') return;
    const nextScale = await this.computeCurrentEffectiveScale();
    if (Math.abs(nextScale - this.effectiveScale) > 0.015) {
      await this.renderActiveView(false);
    }
  }

  private attachHostObservers(): void {
    const host = this.host;
    if (!host) return;
    this.detachHostObservers();

    // 1. Ctrl/Cmd + Wheel zoom (smooth preview transform + 140ms crisp PDF re-render)
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();

      const base = this.zoomPreviewScale ?? this.effectiveScale;
      const deltaFactor = Math.exp(-e.deltaY * 0.0022);
      this.previewScale(base * deltaFactor);
    };

    // 2. Drag-to-pan when zoomed content overflows viewport
    let panning = false;
    let panStartX = 0;
    let panStartY = 0;
    let panScrollLeft = 0;
    let panScrollTop = 0;

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('button, input, select, a')) return;
      // 在文本层文字上按下时不抢指针：让用户正常拖选文字；空白处仍可拖动平移
      if (target?.closest('.ma-pdf-text-layer span')) return;
      const canPan = host.scrollWidth > host.clientWidth + 4 || host.scrollHeight > host.clientHeight + 4;
      if (!canPan) return;
      panning = true;
      panStartX = e.clientX;
      panStartY = e.clientY;
      panScrollLeft = host.scrollLeft;
      panScrollTop = host.scrollTop;
      host.style.cursor = 'grabbing';
      try {
        host.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!panning) return;
      host.scrollLeft = panScrollLeft - (e.clientX - panStartX);
      host.scrollTop = panScrollTop - (e.clientY - panStartY);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!panning) return;
      panning = false;
      host.style.cursor = '';
      try {
        if (host.hasPointerCapture(e.pointerId)) host.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    };

    // 3. Continuous scroll position sync
    const onScroll = () => {
      if (this.viewMode !== 'scroll') return;
      if (this.scrollSyncRaf !== null) return;
      this.scrollSyncRaf = requestAnimationFrame(() => {
        this.scrollSyncRaf = null;
        this.handleScrollPositionUpdate();
      });
    };

    host.addEventListener('wheel', onWheel, { passive: false });
    host.addEventListener('pointerdown', onPointerDown);
    host.addEventListener('pointermove', onPointerMove);
    host.addEventListener('pointerup', onPointerUp);
    host.addEventListener('pointercancel', onPointerUp);
    host.addEventListener('scroll', onScroll, { passive: true });

    this.cleanupHostEvents = () => {
      host.removeEventListener('wheel', onWheel);
      host.removeEventListener('pointerdown', onPointerDown);
      host.removeEventListener('pointermove', onPointerMove);
      host.removeEventListener('pointerup', onPointerUp);
      host.removeEventListener('pointercancel', onPointerUp);
      host.removeEventListener('scroll', onScroll);
    };

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.requestRefit();
      });
      this.resizeObserver.observe(host);
    }
  }

  private detachHostObservers(): void {
    this.cleanupHostEvents?.();
    this.cleanupHostEvents = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    if (this.zoomCommitTimer) {
      window.clearTimeout(this.zoomCommitTimer);
      this.zoomCommitTimer = null;
    }
    if (this.resizeTimer) {
      window.clearTimeout(this.resizeTimer);
      this.resizeTimer = null;
    }
    if (this.scrollSyncRaf !== null) {
      cancelAnimationFrame(this.scrollSyncRaf);
      this.scrollSyncRaf = null;
    }
  }

  private emitRelocate(pageNum: number, label: string): void {
    const prog = computeDiscretePageProgress(pageNum, this.totalPages);
    this.onRelocate?.({
      percentage: prog.progressPercent,
      locator: `page:${pageNum}`,
      chapterIndex: pageNum - 1,
      chapterTitle: label,
      pageNumber: prog.currentPage,
      totalPages: prog.totalPages,
    });
  }

  async getPageText(pageNum = this.currentPage): Promise<string> {
    if (!this.doc) return '';
    const page = await this.doc.getPage(pageNum);
    const tc = await page.getTextContent();
    return tc.items.map((it) => ('str' in it ? it.str : '')).join(' ');
  }

  getCurrentPageNumber(): number {
    return this.currentPage;
  }

  getTotalPages(): number {
    return this.totalPages;
  }

  async getMetadata() {
    const meta = await this.doc?.getMetadata().catch(() => null);
    const info = (meta?.info ?? {}) as Record<string, unknown>;
    return {
      title: typeof info.Title === 'string' ? info.Title : undefined,
      author: typeof info.Author === 'string' ? info.Author : undefined,
      pageCount: this.totalPages,
    };
  }

  async getContents() {
    return this.getPageText(this.currentPage);
  }

  async getProgress(): Promise<ReaderLocationState> {
    const spread =
      this.viewMode === 'dual'
        ? getPdfSpread(this.currentPage, this.totalPages, this.coverAlone)
        : {
            pages: [this.currentPage],
            primaryPage: this.currentPage,
            label: `第 ${this.currentPage} / ${this.totalPages} 页`,
          };
    const prog = computeDiscretePageProgress(this.currentPage, this.totalPages);
    return {
      percentage: prog.progressPercent,
      locator: `page:${this.currentPage}`,
      chapterIndex: this.currentPage - 1,
      chapterTitle: spread.label,
      pageNumber: prog.currentPage,
      totalPages: prog.totalPages,
    };
  }

  async setProgress(target: string | number): Promise<void> {
    const page =
      typeof target === 'number'
        ? Math.max(
            1,
            Math.min(
              this.totalPages,
              Math.round((clampNum(target, 0, 100) / 100) * Math.max(0, this.totalPages - 1)) + 1,
            ),
          )
        : Number(String(target).replace(/^page:/, '')) || 1;
    await this.renderPage(page);
  }

  async getTOC(): Promise<ReaderTocItem[]> {
    if (!this.doc) return [];
    const doc = this.doc;
    const outline = await doc.getOutline().catch(() => null);
    if (outline && outline.length > 0) {
      const resolveOutlinePage = async (dest: unknown): Promise<number | null> => {
        try {
          let resolvedDest = dest;
          if (typeof dest === 'string') {
            resolvedDest = await doc.getDestination(dest);
          }
          if (Array.isArray(resolvedDest) && resolvedDest[0]) {
            const idx = await doc.getPageIndex(resolvedDest[0] as never);
            if (typeof idx === 'number' && Number.isFinite(idx)) return idx + 1;
          }
        } catch {
          /* ignore unresolvable outline destination */
        }
        return null;
      };

      const mapped: ReaderTocItem[] = [];
      for (let i = 0; i < outline.length; i++) {
        const o = outline[i];
        const pageNum = (await resolveOutlinePage(o.dest)) ?? Math.min(this.totalPages, i + 1);
        mapped.push({
          id: `pdf-toc-${i}`,
          label: o.title,
          href: `page:${pageNum}`,
          chapterIndex: pageNum - 1,
        });
      }
      return mapped;
    }

    return Array.from({ length: Math.min(this.totalPages, 200) }, (_, i) => ({
      id: `pdf-p-${i + 1}`,
      label: `第 ${i + 1} 页`,
      href: `page:${i + 1}`,
      chapterIndex: i,
    }));
  }

  async search(query: string): Promise<ReaderSearchHit[]> {
    if (!this.doc || !query.trim()) return [];
    const hits: ReaderSearchHit[] = [];
    const q = query.toLowerCase();
    const limit = Math.min(this.totalPages, 150);
    for (let p = 1; p <= limit; p++) {
      const txt = await this.getPageText(p);
      const idx = txt.toLowerCase().indexOf(q);
      if (idx >= 0) {
        hits.push({
          locator: `page:${p}`,
          chapterIndex: p - 1,
          title: `第 ${p} 页`,
          excerpt: txt.slice(Math.max(0, idx - 30), idx + q.length + 50),
        });
      }
      if (hits.length >= 40) break;
    }
    return hits;
  }

  async close(): Promise<void> {
    this.renderGeneration++;
    this.cancelAllRenderTasks();
    this.clearScrollInfra();
    this.detachHostObservers();
    await this.doc?.destroy();
    this.doc = null;
  }

  async destroy(): Promise<void> {
    await this.close();
    if (this.host) this.host.innerHTML = '';
    this.host = null;
  }
}
