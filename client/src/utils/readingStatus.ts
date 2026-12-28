import type { BookItem } from '../types';
import { clampNum } from './readingProgress';

export type ReadingStatus = 'unread' | 'reading' | 'completed';

export interface BookReadingStateInfo {
  status: ReadingStatus;
  /** 主行动按钮文案：进入阅读 / 继续阅读 / 再次阅读 */
  actionLabel: '进入阅读' | '继续阅读' | '再次阅读';
  /** 状态提示文案：未开启阅读 / 已读 XX.X% / 已读完 */
  statusBadge: string;
  /** 点击主按钮后是否从第 1 章第 1 页重新开始（仅 completed 时为 true） */
  restartFromStart: boolean;
  progressPercent: number;
  hasStarted: boolean;
  isCompleted: boolean;
  readCount: number;
}

/**
 * 判定定位串是否指向非首页的有效阅读位置（用于兼容历史版本，同时避免仅仅打开第 1 页就被误判为正在阅读）。
 */
export function hasNonStartLocator(locator?: string | null): boolean {
  const raw = String(locator ?? '').trim();
  if (!raw) return false;

  // TXT / MD / HTML: ch:<idx>|page:<p>|ratio:<r>
  const chMatch = /^ch:(\d+)(?:\|page:(\d+))?(?:\|ratio:([0-9]*\.?[0-9]+))?/i.exec(raw);
  if (chMatch) {
    const ch = Number.parseInt(chMatch[1], 10);
    const page = Number.parseInt(chMatch[2] ?? '0', 10);
    const ratio = Number.parseFloat(chMatch[3] ?? '0');
    return ch > 0 || page > 0 || ratio > 0.005;
  }

  // PDF: page:<1-based>
  const pdfMatch = /^page:(\d+)$/i.exec(raw);
  if (pdfMatch) {
    return Number.parseInt(pdfMatch[1], 10) > 1;
  }

  // Comic: comic:<0-based>
  const comicMatch = /^comic:(\d+)$/i.exec(raw);
  if (comicMatch) {
    return Number.parseInt(comicMatch[1], 10) > 0;
  }

  // Foliate frac:<0..1> or bare decimal
  const fracMatch = /^(?:frac:)?([0-9]*\.?[0-9]+)$/i.exec(raw);
  if (fracMatch) {
    return Number.parseFloat(fracMatch[1]) > 0.005;
  }

  // epubcfi(...) 仅结合百分比 / 页码判断，避免刚打开封面/首段生成 CFI 即误判为正在阅读
  return false;
}

/**
 * 统一全应用唯一的书籍阅读状态判断函数（3D 书架、封面网格、详情列表、详情栏均复用此函数）：
 * - 不以 `last_read_at != null` 作为已读依据（打开即退出仍属于 unread）。
 * - 兼容只有旧版本 `progress` / `locator` 数据的书籍。
 */
export function getBookReadingStatus(
  book: Pick<
    BookItem,
    'progress' | 'locator' | 'chapter_index' | 'page_number' | 'total_pages' | 'has_started' | 'completed_at' | 'read_count'
  >,
): BookReadingStateInfo {
  const pct = clampNum(Number(book.progress ?? 0), 0, 100);
  const pageNum = Math.max(0, Number(book.page_number ?? 0));
  const totalPages = Math.max(0, Number(book.total_pages ?? 0));
  const chIdx = Math.max(0, Number(book.chapter_index ?? 0));
  const readCount = Math.max(0, Number(book.read_count ?? 0));

  const isCompleted =
    pct >= 99.5 || (totalPages > 1 && pageNum >= totalPages && pct >= 98);

  if (isCompleted) {
    return {
      status: 'completed',
      actionLabel: '再次阅读',
      statusBadge: '已读完',
      restartFromStart: true,
      progressPercent: 100,
      hasStarted: true,
      isCompleted: true,
      readCount: Math.max(1, readCount),
    };
  }

  const realMovement =
    pct > 0.05 ||
    chIdx > 0 ||
    pageNum > 1 ||
    hasNonStartLocator(book.locator);

  if (realMovement) {
    return {
      status: 'reading',
      actionLabel: '继续阅读',
      statusBadge: `已读 ${pct.toFixed(1)}%`,
      restartFromStart: false,
      progressPercent: pct,
      hasStarted: true,
      isCompleted: false,
      readCount,
    };
  }

  return {
    status: 'unread',
    actionLabel: '进入阅读',
    statusBadge: '未开启阅读',
    restartFromStart: false,
    progressPercent: 0,
    hasStarted: false,
    isCompleted: false,
    readCount,
  };
}
