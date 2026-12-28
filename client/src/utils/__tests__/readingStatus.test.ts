import { describe, expect, it } from 'vitest';
import { getBookReadingStatus, hasNonStartLocator } from '../readingStatus';

describe('readingStatus unified state & action derivation', () => {
  it('treats brand-new or peeked-at-0% books as unread with 进入阅读 (never uses last_read_at alone)', () => {
    expect(
      getBookReadingStatus({
        progress: 0,
        locator: '',
        chapter_index: 0,
        page_number: 0,
        total_pages: 100,
        has_started: 0,
        completed_at: null,
        read_count: 0,
      }),
    ).toEqual({
      status: 'unread',
      actionLabel: '进入阅读',
      statusBadge: '未开启阅读',
      restartFromStart: false,
      progressPercent: 0,
      hasStarted: false,
      isCompleted: false,
      readCount: 0,
    });

    // Opened EPUB or TXT page 1 at 0% (locator pointing to page 0) still remains unread
    expect(
      getBookReadingStatus({
        progress: 0,
        locator: 'ch:0|page:0|ratio:0.0000',
        chapter_index: 0,
        page_number: 1,
        total_pages: 50,
      }).status,
    ).toBe('unread');

    expect(
      getBookReadingStatus({
        progress: 0,
        locator: 'epubcfi(/6/2!/4/2,/1:0,/1:0)',
        chapter_index: 0,
        page_number: 1,
        total_pages: 80,
      }).status,
    ).toBe('unread');
  });

  it('identifies active reading books (including legacy progress/locator records) with 继续阅读', () => {
    const mid = getBookReadingStatus({
      progress: 25.4,
      locator: 'ch:2|page:3|ratio:0.3000',
      chapter_index: 2,
      page_number: 18,
      total_pages: 72,
    });
    expect(mid.status).toBe('reading');
    expect(mid.actionLabel).toBe('继续阅读');
    expect(mid.statusBadge).toBe('已读 25.4%');
    expect(mid.restartFromStart).toBe(false);
    expect(mid.hasStarted).toBe(true);

    // Legacy record without page_number / has_started
    const legacy = getBookReadingStatus({
      progress: 42,
      locator: '',
      chapter_index: 0,
    });
    expect(legacy.status).toBe('reading');
    expect(legacy.actionLabel).toBe('继续阅读');
  });

  it('identifies completed books with 已读完 and 再次阅读 + restartFromStart', () => {
    const done = getBookReadingStatus({
      progress: 100,
      locator: 'ch:9|page:5|ratio:1.0000',
      chapter_index: 9,
      page_number: 120,
      total_pages: 120,
      read_count: 2,
    });
    expect(done.status).toBe('completed');
    expect(done.actionLabel).toBe('再次阅读');
    expect(done.statusBadge).toBe('已读完');
    expect(done.restartFromStart).toBe(true);
    expect(done.isCompleted).toBe(true);
    expect(done.readCount).toBe(2);

    // Threshold at 99.5%
    expect(
      getBookReadingStatus({
        progress: 99.6,
        locator: 'frac:0.996',
        chapter_index: 4,
      }).status,
    ).toBe('completed');
  });

  it('correctly distinguishes non-start locators from start locators', () => {
    expect(hasNonStartLocator('')).toBe(false);
    expect(hasNonStartLocator('ch:0|page:0|ratio:0.0000')).toBe(false);
    expect(hasNonStartLocator('page:1')).toBe(false);
    expect(hasNonStartLocator('comic:0')).toBe(false);
    expect(hasNonStartLocator('frac:0.000000')).toBe(false);

    expect(hasNonStartLocator('ch:0|page:2|ratio:0.2500')).toBe(true);
    expect(hasNonStartLocator('ch:1')).toBe(true);
    expect(hasNonStartLocator('page:3')).toBe(true);
    expect(hasNonStartLocator('comic:1')).toBe(true);
    expect(hasNonStartLocator('frac:0.350000')).toBe(true);
  });
});
