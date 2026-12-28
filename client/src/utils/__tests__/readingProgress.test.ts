import { describe, expect, it } from 'vitest';
import {
  buildBookWeightMap,
  buildSeekPreview,
  computeDiscretePageProgress,
  computeFoliateBookProgress,
  computeTextBookProgress,
  resolveTextRatioToTarget,
  type ChapterWeightInput,
} from '../readingProgress';

describe('readingProgress unified calculation engine', () => {
  it('starts a brand new multi-chapter TXT book at exact 0.0% (no 20% initial jump) and ends at 100.0%', () => {
    const chapters: ChapterWeightInput[] = Array.from({ length: 5 }, (_, i) => ({
      index: i,
      title: `第${i + 1}章`,
      charLength: 5000,
    }));

    const first = computeTextBookProgress({
      chapters,
      chapterIndex: 0,
      page: 0,
      chapterTotalPages: 5,
      currentChapterChars: 5000,
    });
    expect(first.progressRatio).toBe(0);
    expect(first.progressPercent).toBe(0);
    expect(first.currentPage).toBe(1);
    expect(first.totalPages).toBe(25);

    const last = computeTextBookProgress({
      chapters,
      chapterIndex: 4,
      page: 4,
      chapterTotalPages: 5,
      currentChapterChars: 5000,
    });
    expect(last.progressRatio).toBe(1);
    expect(last.progressPercent).toBe(100);
    expect(last.currentPage).toBe(last.totalPages);
  });

  it('weights non-uniform chapter lengths accurately and avoids equal-chapter distortion', () => {
    const chapters: ChapterWeightInput[] = [
      { index: 0, title: '序章', charLength: 200 },
      { index: 1, title: '正文卷', charLength: 9800 },
    ];
    const map = buildBookWeightMap(chapters);
    expect(map.totalWeight).toBe(10000);

    // Entering Chapter 1 page 0 should be ~2% (200/10000), NOT 50% (1/2)
    const ch1Start = computeTextBookProgress({
      chapters,
      chapterIndex: 1,
      page: 0,
      chapterTotalPages: 10,
      currentChapterChars: 9800,
    });
    expect(ch1Start.progressPercent).toBeCloseTo(2, 1);
    expect(ch1Start.progressPercent).toBeLessThan(5);

    // Seeking to 50% maps cleanly into Chapter 1 around ~49% into Chapter 1
    const seek50 = resolveTextRatioToTarget(chapters, 0.5);
    expect(seek50.chapterIndex).toBe(1);
    expect(seek50.inChapterRatio).toBeCloseTo((5000 - 200) / 9800, 4);

    // Seeking to 0% & 100% clamp accurately
    expect(resolveTextRatioToTarget(chapters, -0.2)).toMatchObject({ chapterIndex: 0, edge: 'start', inChapterRatio: 0 });
    expect(resolveTextRatioToTarget(chapters, 1.4)).toMatchObject({ chapterIndex: 1, edge: 'end', inChapterRatio: 1 });
  });

  it('prevents huge totalPages inflation when opening a short 1-page prologue in a long novel', () => {
    const longChapters: ChapterWeightInput[] = [
      { index: 0, title: '序章', charLength: 200 },
      { index: 1, title: '卷一', charLength: 2_000_000 },
    ];
    const ch0 = computeTextBookProgress({
      chapters: longChapters,
      chapterIndex: 0,
      page: 0,
      chapterTotalPages: 1,
      currentChapterChars: 200,
      fallbackCharsPerPage: 2000,
    });
    expect(ch0.progressPercent).toBe(0);
    expect(ch0.currentPage).toBe(1);
    expect(ch0.totalPages).toBe(1001);
  });

  it('preserves progress percentage consistently across single-column and dual-column mode switches', () => {
    const chapters: ChapterWeightInput[] = Array.from({ length: 4 }, (_, i) => ({
      index: i,
      title: `Chapter ${i + 1}`,
      charLength: 10000,
    }));

    // Single-column: Chapter 1, page 4 of 10 -> (10000 + 0.4 * 10000) / 40000 = 35.0%
    const single = computeTextBookProgress({
      chapters,
      chapterIndex: 1,
      page: 4,
      chapterTotalPages: 10,
      currentChapterChars: 10000,
    });
    expect(single.progressPercent).toBeCloseTo(35, 3);

    // Dual-column halves chapter pages to 5; mapped page = round(0.4 * 5) = 2 of 5 -> still 35.0%!
    const dual = computeTextBookProgress({
      chapters,
      chapterIndex: 1,
      page: 2,
      chapterTotalPages: 5,
      currentChapterChars: 10000,
    });
    expect(dual.progressPercent).toBeCloseTo(35, 3);
    expect(dual.totalPages).toBeLessThan(single.totalPages);
  });

  it('handles EPUB Foliate section byte weights cleanly without 20% initial offset or NaN/divide-by-zero', () => {
    const sectionSizes = [0, 2000, 8000, 10000]; // cover non-linear/0 + 3 readable sections (20k total)

    // First readable section (idx 1), page 0 -> strictly 0.0%
    const start = computeFoliateBookProgress({
      sectionSizes,
      sectionIndex: 1,
      sectionPages: 2,
      pageInSection: 0,
      isDualLayout: false,
    });
    expect(start.progressPercent).toBe(0);
    expect(start.currentPage).toBe(1);

    // Mid book: section 2 (after 2k), page 4 of 8 -> (2000 + 4/8 * 8000) / 20000 = 30.0%
    const mid = computeFoliateBookProgress({
      sectionSizes,
      sectionIndex: 2,
      sectionPages: 8,
      pageInSection: 4,
      isDualLayout: false,
    });
    expect(mid.progressPercent).toBeCloseTo(30, 3);

    // Switch same spot to dual layout (sectionPages = 4, page 2 of 4) -> still 30.0%!
    const midDual = computeFoliateBookProgress({
      sectionSizes,
      sectionIndex: 2,
      sectionPages: 4,
      pageInSection: 2,
      isDualLayout: true,
    });
    expect(midDual.progressPercent).toBeCloseTo(30, 3);

    // Last page of final section -> 100.0%
    const end = computeFoliateBookProgress({
      sectionSizes,
      sectionIndex: 3,
      sectionPages: 5,
      pageInSection: 4,
      isDualLayout: false,
    });
    expect(end.progressPercent).toBe(100);
    expect(end.currentPage).toBe(end.totalPages);

    // Guard zero/empty section arrays & NaN inputs
    const emptyGuard = computeFoliateBookProgress({
      sectionSizes: [],
      sectionIndex: Number.NaN,
      sectionPages: 0,
      pageInSection: -5,
    });
    expect(Number.isFinite(emptyGuard.progressPercent)).toBe(true);
    expect(emptyGuard.progressPercent).toBe(0);
    expect(emptyGuard.totalPages).toBeGreaterThanOrEqual(1);
  });

  it('computes discrete page progress (PDF/Comic) from 0.0% on page 1 to 100.0% on last page & builds seek preview', () => {
    expect(computeDiscretePageProgress(1, 5)).toEqual({
      progressRatio: 0,
      progressPercent: 0,
      currentPage: 1,
      totalPages: 5,
    });
    expect(computeDiscretePageProgress(3, 5).progressPercent).toBeCloseTo(50, 5);
    expect(computeDiscretePageProgress(5, 5)).toEqual({
      progressRatio: 1,
      progressPercent: 100,
      currentPage: 5,
      totalPages: 5,
    });
    expect(computeDiscretePageProgress(1, 1).progressPercent).toBe(0);

    const preview = buildSeekPreview(0.5, 100, [
      { index: 0, title: '上篇', charLength: 5000 },
      { index: 1, title: '下篇', charLength: 5000 },
    ]);
    expect(preview.progressPercent).toBe(50);
    expect(preview.previewChapterTitle).toBe('下篇');
    expect(preview.previewPage).toBe(51);
  });
});
