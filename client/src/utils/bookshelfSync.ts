import type { BookItem } from '../types';

export type ClientSortMode = 'recent' | 'title' | 'author' | 'imported' | 'progress' | 'archive_no';

/**
 * Compute the next focused `activeBookId` after `removedId` leaves `prevBooks`:
 * - Keeps `currentActiveId` if another book is focused and still exists.
 * - If the focused book itself was removed, selects the adjacent neighbor (next slot, or previous if it was the tail),
 *   or `null` when no books remain.
 */
export function selectNextActiveBookId(
  prevBooks: readonly BookItem[],
  removedId: string,
  currentActiveId: string | null,
): string | null {
  const remaining = prevBooks.filter((b) => b.id !== removedId);
  if (remaining.length === 0) return null;

  if (currentActiveId && currentActiveId !== removedId && remaining.some((b) => b.id === currentActiveId)) {
    return currentActiveId;
  }

  const removedIdx = prevBooks.findIndex((b) => b.id === removedId);
  if (removedIdx >= 0) {
    const nextIdx = Math.min(removedIdx, remaining.length - 1);
    return remaining[nextIdx]?.id ?? remaining[0].id;
  }

  return remaining[0].id;
}

/**
 * Insert or update a book strictly keyed by `book.id` (never duplicates IDs).
 */
export function upsertBookInList(
  list: readonly BookItem[],
  book: BookItem,
  insertAt: 'start' | 'end' = 'start',
): BookItem[] {
  const idx = list.findIndex((b) => b.id === book.id);
  if (idx >= 0) {
    const next = list.slice();
    next[idx] = book;
    return next;
  }
  return insertAt === 'start' ? [book, ...list] : [...list, book];
}

export function removeBookFromList(list: readonly BookItem[], bookId: string): BookItem[] {
  return list.filter((b) => b.id !== bookId);
}

/**
 * Diff previous ordered book IDs against the latest `nextBooks` array for incremental 3D scene updates.
 */
export function diffBookIds(
  prevIds: readonly string[],
  nextBooks: readonly BookItem[],
): { addedIds: string[]; removedIds: string[]; retainedIds: string[] } {
  const prevSet = new Set(prevIds);
  const nextIds = nextBooks.map((b) => b.id);
  const nextSet = new Set(nextIds);

  const addedIds = nextIds.filter((id) => !prevSet.has(id));
  const removedIds = prevIds.filter((id) => !nextSet.has(id));
  const retainedIds = nextIds.filter((id) => prevSet.has(id));

  return { addedIds, removedIds, retainedIds };
}

export function sortBooksClient(
  books: readonly BookItem[],
  sortMode: ClientSortMode,
  sortOrder: 'asc' | 'desc',
): BookItem[] {
  const dir = sortOrder === 'asc' ? 1 : -1;
  const copy = books.slice();
  copy.sort((a, b) => {
    switch (sortMode) {
      case 'title':
        return a.title.localeCompare(b.title, 'zh-CN') * dir;
      case 'author':
        return a.author.localeCompare(b.author, 'zh-CN') * dir;
      case 'archive_no':
        return a.archive_no.localeCompare(b.archive_no) * dir;
      case 'progress':
        return ((a.progress || 0) - (b.progress || 0)) * dir;
      case 'imported':
        return (a.imported_at || '').localeCompare(b.imported_at || '') * dir;
      case 'recent':
      default: {
        const at = a.last_read_at || a.imported_at || '';
        const bt = b.last_read_at || b.imported_at || '';
        return at.localeCompare(bt) * dir;
      }
    }
  });
  return copy;
}
