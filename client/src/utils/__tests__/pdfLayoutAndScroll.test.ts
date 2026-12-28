import { describe, expect, it } from 'vitest';
import {
  clampPdfScale,
  computePdfFitScale,
  defaultPdfZoomMode,
  getPdfSpread,
  normalizePdfMode,
  stepPdfSpread,
} from '../pdfLayout';
import { encodeFoliateScrollLocator, parseFoliateTarget } from '../readerNavigation';

describe('pdfLayout dual spread, adaptive zoom & normalization', () => {
  it('pairs side-by-side spreads cleanly without duplicating odd trailing pages', () => {
    // coverAlone = false: [1,2], [3,4], [5]
    expect(getPdfSpread(1, 5, false)).toEqual({ pages: [1, 2], primaryPage: 1, label: '第 1-2 / 5 页' });
    expect(getPdfSpread(2, 5, false)).toEqual({ pages: [1, 2], primaryPage: 1, label: '第 1-2 / 5 页' });
    expect(getPdfSpread(3, 5, false)).toEqual({ pages: [3, 4], primaryPage: 3, label: '第 3-4 / 5 页' });
    expect(getPdfSpread(5, 5, false)).toEqual({ pages: [5], primaryPage: 5, label: '第 5 / 5 页' });

    // coverAlone = true: [1], [2,3], [4,5]
    expect(getPdfSpread(1, 5, true)).toEqual({ pages: [1], primaryPage: 1, label: '第 1 / 5 页' });
    expect(getPdfSpread(2, 5, true)).toEqual({ pages: [2, 3], primaryPage: 2, label: '第 2-3 / 5 页' });
    expect(getPdfSpread(3, 5, true)).toEqual({ pages: [2, 3], primaryPage: 2, label: '第 2-3 / 5 页' });
    expect(getPdfSpread(4, 5, true)).toEqual({ pages: [4, 5], primaryPage: 4, label: '第 4-5 / 5 页' });
  });

  it('steps strictly by 2-page spreads in Dual mode and respects edges', () => {
    expect(stepPdfSpread(1, 88, 1, false)).toBe(3);
    expect(stepPdfSpread(3, 88, 1, false)).toBe(5);
    expect(stepPdfSpread(87, 88, 1, false)).toBe(87);
    expect(stepPdfSpread(5, 88, -1, false)).toBe(3);
    expect(stepPdfSpread(3, 88, -1, false)).toBe(1);
    expect(stepPdfSpread(1, 88, -1, false)).toBe(1);

    expect(stepPdfSpread(1, 88, 1, true)).toBe(2);
    expect(stepPdfSpread(2, 88, 1, true)).toBe(4);
    expect(stepPdfSpread(2, 88, -1, true)).toBe(1);
  });

  it('computes initial fit-page and capped fit-width scales accurately', () => {
    const fitPage = computePdfFitScale({
      mode: 'single',
      zoomMode: 'fit-page',
      viewportWidth: 1200,
      viewportHeight: 800,
      pageWidth: 600,
      pageHeight: 800,
    });
    expect(fitPage).toBeCloseTo((800 - 36) / 800, 3);

    // Ultrawide viewport caps scroll fit-width at 1060px so scans stay readable
    const fitWidthUltrawide = computePdfFitScale({
      mode: 'scroll',
      zoomMode: 'fit-width',
      viewportWidth: 1920,
      viewportHeight: 900,
      pageWidth: 530,
      pageHeight: 750,
    });
    expect(fitWidthUltrawide).toBeCloseTo(1060 / 530, 3);

    // Dual spread fits both pages side-by-side inside available viewport
    const fitDual = computePdfFitScale({
      mode: 'dual',
      zoomMode: 'fit-page',
      viewportWidth: 1048,
      viewportHeight: 800,
      pageWidth: 500,
      pageHeight: 700,
      secondPageWidth: 500,
      secondPageHeight: 700,
    });
    expect(fitDual).toBeCloseTo(1.0, 2);

    expect(clampPdfScale(5.0)).toBe(3.0);
    expect(clampPdfScale(0.1)).toBe(0.5);
  });

  it('normalizes unsupported PDF modes cleanly and picks scientific default zoom', () => {
    expect(normalizePdfMode('vertical', false)).toBe('single');
    expect(normalizePdfMode('dual', false)).toBe('dual');
    expect(normalizePdfMode('dual', true)).toBe('single');
    expect(normalizePdfMode('scroll', true)).toBe('scroll');

    expect(defaultPdfZoomMode('single')).toBe('fit-page');
    expect(defaultPdfZoomMode('dual')).toBe('fit-page');
    expect(defaultPdfZoomMode('scroll')).toBe('fit-width');
  });
});

describe('foliate continuous scroll locator serialization', () => {
  it('encodes and decodes fsec:<index>|ratio:<r> alongside CFI and fraction', () => {
    const loc = encodeFoliateScrollLocator(4, 0.375);
    expect(loc).toBe('fsec:4|ratio:0.3750');
    expect(parseFoliateTarget(loc)).toEqual({ sectionIndex: 4, sectionRatio: 0.375 });
    expect(parseFoliateTarget('fsec:7')).toEqual({ sectionIndex: 7, sectionRatio: 0 });
    expect(parseFoliateTarget('sec:3')).toBeNull();
    expect(parseFoliateTarget('epubcfi(/6/8!/4/2,/1:0,/1:0)')).toEqual({
      cfi: 'epubcfi(/6/8!/4/2,/1:0,/1:0)',
    });
    expect(parseFoliateTarget('frac:0.42')).toEqual({ fraction: 0.42 });
  });
});
