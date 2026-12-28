import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookItem } from '../../types';
import {
  diffBookIds,
  removeBookFromList,
  selectNextActiveBookId,
  upsertBookInList,
} from '../bookshelfSync';
import { useArchiveStore } from '../../stores/archiveStore';
import { api } from '../../services/api';

function makeBook(id: string, overrides: Partial<BookItem> = {}): BookItem {
  return {
    id,
    archive_no: `MA-${id}`,
    title: `测试书籍 ${id}`,
    author: '测试作者',
    description: '',
    language: 'zh-CN',
    format: 'txt',
    file_path: `${id}.txt`,
    file_name: `${id}.txt`,
    file_size: 1024,
    sha256: `sha-${id}`,
    cover_path: null,
    cover_is_virtual: 1,
    encoding: 'utf-8',
    chapter_count: 3,
    word_count: 1500,
    page_count: 5,
    category_id: null,
    category_name: null,
    is_favorite: 0,
    is_demo: 0,
    imported_at: `2026-01-01T00:00:0${id.slice(-1) || '0'}Z`,
    updated_at: '2026-01-01T00:00:00Z',
    last_read_at: null,
    deleted_at: null,
    progress: 0,
    locator: '',
    chapter_index: 0,
    chapter_title: '',
    tags: [],
    shelves: [],
    ...overrides,
  };
}

describe('bookshelfSync pure helpers', () => {
  it('selectNextActiveBookId selects adjacent neighbor or null cleanly', () => {
    const b1 = makeBook('1');
    const b2 = makeBook('2');
    const b3 = makeBook('3');
    const list = [b1, b2, b3];

    // Deleting focused middle book selects next neighbor
    expect(selectNextActiveBookId(list, '2', '2')).toBe('3');
    // Deleting focused tail book selects previous neighbor
    expect(selectNextActiveBookId(list, '3', '3')).toBe('2');
    // Deleting non-focused book preserves active focus
    expect(selectNextActiveBookId(list, '1', '3')).toBe('3');
    // Deleting sole remaining book returns null
    expect(selectNextActiveBookId([b1], '1', '1')).toBeNull();
  });

  it('diffBookIds detects added, removed, and retained IDs without index confusion', () => {
    const b1 = makeBook('a');
    const b2 = makeBook('b');
    const b3 = makeBook('c');
    const b4 = makeBook('d');

    expect(diffBookIds(['a', 'b', 'c'], [b1, b3, b4])).toEqual({
      addedIds: ['d'],
      removedIds: ['b'],
      retainedIds: ['a', 'c'],
    });

    expect(diffBookIds([], [b1])).toEqual({
      addedIds: ['a'],
      removedIds: [],
      retainedIds: [],
    });

    expect(diffBookIds(['a'], [])).toEqual({
      addedIds: [],
      removedIds: ['a'],
      retainedIds: [],
    });
  });

  it('upsertBookInList & removeBookFromList keep book.id unique', () => {
    const b1 = makeBook('x', { title: 'V1' });
    const b1Updated = makeBook('x', { title: 'V2' });
    const b2 = makeBook('y');

    const added = upsertBookInList([b2], b1, 'start');
    expect(added.map((b) => b.id)).toEqual(['x', 'y']);

    const updated = upsertBookInList(added, b1Updated, 'start');
    expect(updated).toHaveLength(2);
    expect(updated[0].title).toBe('V2');

    expect(removeBookFromList(updated, 'x').map((b) => b.id)).toEqual(['y']);
  });
});

describe('archiveStore single-source-of-truth optimistic sync', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useArchiveStore.setState({
      tab: 'library',
      viewMode: '3d',
      activeShelfId: 'shelf-all',
      activeCategoryId: '',
      activeTag: '',
      activeFormat: '',
      progressFilter: 'all',
      searchQuery: '',
      sortMode: 'imported',
      sortOrder: 'desc',
      showTrash: false,
      books: [],
      trashedBooks: [],
      shelves: [
        { id: 'shelf-all', name: '全部馆藏', slug: 'all', description: '', is_system: 1, sort_order: 0, book_count: 0 },
      ],
      categories: [],
      tags: [],
      importJobs: [],
      activeBookId: null,
      booksLoaded: true,
      booksError: null,
      toasts: [],
    });
  });

  it('trashBook updates books, activeBookId, and trashedBooks optimistically and rolls back on failure', async () => {
    const b1 = makeBook('b1', { imported_at: '2026-01-03T00:00:00Z' });
    const b2 = makeBook('b2', { imported_at: '2026-01-02T00:00:00Z' });
    const b3 = makeBook('b3', { imported_at: '2026-01-01T00:00:00Z' });

    useArchiveStore.setState({
      books: [b1, b2, b3],
      activeBookId: 'b2',
      shelves: [
        { id: 'shelf-all', name: '全部馆藏', slug: 'all', description: '', is_system: 1, sort_order: 0, book_count: 3 },
      ],
    });

    const trashSpy = vi.spyOn(api, 'trashBook').mockResolvedValue({ id: 'b2', trashed: true });
    vi.spyOn(api, 'listShelves').mockResolvedValue([]);
    vi.spyOn(api, 'listCategories').mockResolvedValue([]);
    vi.spyOn(api, 'listTags').mockResolvedValue([]);

    const ok = await useArchiveStore.getState().trashBook(b2);
    expect(ok).toBe(true);
    expect(trashSpy).toHaveBeenCalledWith('b2');
    expect(useArchiveStore.getState().books.map((b) => b.id)).toEqual(['b1', 'b3']);
    expect(useArchiveStore.getState().activeBookId).toBe('b3');
    expect(useArchiveStore.getState().trashedBooks.map((b) => b.id)).toEqual(['b2']);
    expect(useArchiveStore.getState().shelves[0].book_count).toBe(2);

    // Rollback on failure
    vi.spyOn(api, 'trashBook').mockRejectedValueOnce(new Error('DB write error'));
    const failed = await useArchiveStore.getState().trashBook(b3);
    expect(failed).toBe(false);
    expect(useArchiveStore.getState().books.map((b) => b.id)).toEqual(['b1', 'b3']);
    expect(useArchiveStore.getState().activeBookId).toBe('b3');
  });

  it('restoreBook + setTab(library) keeps active books and trash strictly isolated (zero stale overwrite)', async () => {
    const b1 = makeBook('b1', { progress: 42.5, chapter_title: '第三章' });

    useArchiveStore.setState({
      tab: 'shelves',
      showTrash: true,
      books: [],
      trashedBooks: [b1],
      activeBookId: null,
    });

    vi.spyOn(api, 'restoreBook').mockResolvedValue({ ...b1, deleted_at: null });
    vi.spyOn(api, 'listBooks').mockImplementation(async (params) => {
      if (params?.trash === 'true') return [];
      return [{ ...b1, deleted_at: null }];
    });
    vi.spyOn(api, 'listShelves').mockResolvedValue([]);
    vi.spyOn(api, 'listCategories').mockResolvedValue([]);
    vi.spyOn(api, 'listTags').mockResolvedValue([]);

    const restored = await useArchiveStore.getState().restoreBook(b1);
    expect(restored?.id).toBe('b1');
    expect(useArchiveStore.getState().trashedBooks).toHaveLength(0);
    expect(useArchiveStore.getState().books.map((b) => b.id)).toEqual(['b1']);
    expect(useArchiveStore.getState().activeBookId).toBe('b1');

    // Switching back to library MUST reset showTrash and never show stale trash list
    useArchiveStore.getState().setTab('library');
    expect(useArchiveStore.getState().showTrash).toBe(false);
    expect(useArchiveStore.getState().books.map((b) => b.id)).toEqual(['b1']);
    expect(useArchiveStore.getState().books[0].progress).toBe(42.5);
  });

  it('handles rapid consecutive 2 deletes + 2 restores cleanly without ghost books or stale race overwrites', async () => {
    const b1 = makeBook('b1', { imported_at: '2026-01-03T00:00:00Z' });
    const b2 = makeBook('b2', { imported_at: '2026-01-02T00:00:00Z' });
    const b3 = makeBook('b3', { imported_at: '2026-01-01T00:00:00Z' });

    useArchiveStore.setState({
      books: [b1, b2, b3],
      trashedBooks: [],
      activeBookId: 'b1',
    });

    vi.spyOn(api, 'trashBook').mockImplementation(async (id) => ({ id, trashed: true }));
    vi.spyOn(api, 'restoreBook').mockImplementation(async (id) => ({
      ...[b1, b2, b3].find((b) => b.id === id)!,
      deleted_at: null,
    }));
    vi.spyOn(api, 'listShelves').mockResolvedValue([]);
    vi.spyOn(api, 'listCategories').mockResolvedValue([]);
    vi.spyOn(api, 'listTags').mockResolvedValue([]);

    const s = useArchiveStore.getState();
    await Promise.all([s.trashBook(b1), s.trashBook(b2)]);
    expect(useArchiveStore.getState().books.map((b) => b.id)).toEqual(['b3']);
    expect(useArchiveStore.getState().trashedBooks.map((b) => b.id).sort()).toEqual(['b1', 'b2']);

    await Promise.all([s.restoreBook(b1), s.restoreBook(b2)]);
    expect(useArchiveStore.getState().books.map((b) => b.id)).toEqual(['b1', 'b2', 'b3']);
    expect(useArchiveStore.getState().trashedBooks).toHaveLength(0);
  });
});
