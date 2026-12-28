export type PdfViewMode = 'single' | 'dual' | 'scroll';
export type PdfZoomMode = 'fit-page' | 'fit-width' | 'custom';

export interface PdfSpread {
  /** 1-based PDF page numbers displayed side by side (1 or 2 pages; never duplicates). */
  pages: number[];
  /** Canonical 1-based anchor page of this spread. */
  primaryPage: number;
  /** Human-readable readout e.g. `第 1-2 / 88 页` or `第 88 / 88 页`. */
  label: string;
}

export interface PdfFitScaleInput {
  mode: PdfViewMode;
  zoomMode: PdfZoomMode;
  customScale?: number;
  viewportWidth: number;
  viewportHeight: number;
  pageWidth: number;
  pageHeight: number;
  secondPageWidth?: number;
  secondPageHeight?: number;
}

export const PDF_MIN_ZOOM = 0.5;
export const PDF_MAX_ZOOM = 3.0;
export const PDF_MAX_SCROLL_FIT_WIDTH = 1060;

export function clampPdfScale(scale: number, min = PDF_MIN_ZOOM, max = PDF_MAX_ZOOM): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(max, Math.max(min, scale));
}

export function normalizePdfMode(mode: string | undefined, isNarrow: boolean): PdfViewMode {
  if (mode === 'scroll') return 'scroll';
  if (mode === 'dual' && !isNarrow) return 'dual';
  return 'single';
}

export function defaultPdfZoomMode(mode: PdfViewMode): PdfZoomMode {
  return mode === 'scroll' ? 'fit-width' : 'fit-page';
}

/**
 * Resolve true side-by-side PDF spread pairs.
 * - coverAlone = false: [1, 2], [3, 4], ..., odd trailing [N]
 * - coverAlone = true:  [1], [2, 3], [4, 5], ..., odd trailing [N]
 */
export function getPdfSpread(page: number, totalPages: number, coverAlone = false): PdfSpread {
  const safeTotal = Math.max(1, Math.floor(Number.isFinite(totalPages) ? totalPages : 1));
  const safePage = Math.max(1, Math.min(safeTotal, Math.floor(Number.isFinite(page) ? page : 1)));

  let pages: number[];
  if (coverAlone) {
    if (safePage === 1) {
      pages = [1];
    } else {
      const left = safePage % 2 === 0 ? safePage : safePage - 1;
      pages = left < safeTotal ? [left, left + 1] : [left];
    }
  } else {
    const left = safePage % 2 === 1 ? safePage : safePage - 1;
    pages = left < safeTotal ? [left, left + 1] : [left];
  }

  const primaryPage = pages[0];
  const label =
    pages.length === 2
      ? `第 ${pages[0]}-${pages[1]} / ${safeTotal} 页`
      : `第 ${pages[0]} / ${safeTotal} 页`;

  return { pages, primaryPage, label };
}

/**
 * Step cleanly forward (+1) or backward (-1) by whole 2-page spreads in Dual mode.
 */
export function stepPdfSpread(
  currentPage: number,
  totalPages: number,
  direction: 1 | -1,
  coverAlone = false,
): number {
  const safeTotal = Math.max(1, Math.floor(Number.isFinite(totalPages) ? totalPages : 1));
  const spread = getPdfSpread(currentPage, safeTotal, coverAlone);
  const left = spread.primaryPage;

  if (direction > 0) {
    const lastDisplayed = spread.pages[spread.pages.length - 1];
    if (lastDisplayed >= safeTotal) return left;
    return getPdfSpread(Math.min(safeTotal, lastDisplayed + 1), safeTotal, coverAlone).primaryPage;
  }

  if (left <= 1) return 1;
  return getPdfSpread(Math.max(1, left - 1), safeTotal, coverAlone).primaryPage;
}

/**
 * Compute optimal display scale factor (PDF user-space points -> CSS px) for initial fit,
 * window resize, drawer toggles, or explicit zoom controls.
 */
export function computePdfFitScale(input: PdfFitScaleInput): number {
  const vw = Math.max(240, Number.isFinite(input.viewportWidth) ? input.viewportWidth : 800);
  const vh = Math.max(200, Number.isFinite(input.viewportHeight) ? input.viewportHeight : 600);
  const pw = Math.max(1, Number.isFinite(input.pageWidth) ? input.pageWidth : 600);
  const ph = Math.max(1, Number.isFinite(input.pageHeight) ? input.pageHeight : 800);

  if (input.zoomMode === 'custom') {
    return clampPdfScale(input.customScale ?? 1, PDF_MIN_ZOOM, PDF_MAX_ZOOM);
  }

  if (input.mode === 'dual') {
    const pw2 = Math.max(1, input.secondPageWidth ?? pw);
    const ph2 = Math.max(1, input.secondPageHeight ?? ph);
    const maxPageH = Math.max(ph, ph2);
    // Right page normalized to match left page height at scale=1
    const secondWidthNorm = pw2 * (ph / ph2);
    const totalSpreadW = input.secondPageWidth ? pw + secondWidthNorm : pw;
    const availW = Math.max(180, vw - 48);
    const availH = Math.max(160, vh - 36);

    if (input.zoomMode === 'fit-width') {
      return clampPdfScale(availW / totalSpreadW, 0.25, PDF_MAX_ZOOM);
    }
    return clampPdfScale(Math.min(availW / totalSpreadW, availH / maxPageH), 0.25, PDF_MAX_ZOOM);
  }

  if (input.zoomMode === 'fit-width') {
    const maxReadableW = input.mode === 'scroll' ? PDF_MAX_SCROLL_FIT_WIDTH : vw - 40;
    const targetW = Math.max(200, Math.min(vw - 40, maxReadableW));
    return clampPdfScale(targetW / pw, 0.25, PDF_MAX_ZOOM);
  }

  // fit-page (single)
  const availW = Math.max(200, vw - 44);
  const availH = Math.max(180, vh - 36);
  return clampPdfScale(Math.min(availW / pw, availH / ph), 0.25, PDF_MAX_ZOOM);
}
