import { create } from 'zustand';
import { api, ApiClientError, setStoredPinToken } from '../services/api';
import { extractFirstPageCover } from '../utils/coverExtractor';
import {
  removeBookFromList,
  selectNextActiveBookId,
  sortBooksClient,
  upsertBookInList,
} from '../utils/bookshelfSync';
import type { BookItem, CategoryItem, ImportJobItem, ShelfItem, TagItem } from '../types';

export type MainTab = 'library' | 'shelves' | 'import' | 'notes' | 'stats' | 'me';
export type ViewMode = '3d' | 'grid' | 'list';
export type SortMode = 'recent' | 'title' | 'author' | 'imported' | 'progress' | 'archive_no';

export interface ToastMessage {
  id: string;
  type: 'info' | 'success' | 'error';
  text: string;
}

// Monotonic request sequence counters prevent stale in-flight responses from overwriting optimistic mutations.
let booksFetchSeq = 0;
let trashFetchSeq = 0;

interface ArchiveStore {
  tab: MainTab;
  viewMode: ViewMode;
  activeShelfId: string;
  activeCategoryId: string;
  activeTag: string;
  activeFormat: string;
  progressFilter: 'all' | 'unread' | 'reading' | 'finished';
  searchQuery: string;
  sortMode: SortMode;
  sortOrder: 'asc' | 'desc';
  showTrash: boolean;

  books: BookItem[]; // Single Source of Truth for active (non-trashed) books matching active filters
  trashedBooks: BookItem[]; // Isolated Single Source of Truth for recycle bin items
  shelves: ShelfItem[];
  categories: CategoryItem[];
  tags: TagItem[];
  importJobs: ImportJobItem[];
  loadingBooks: boolean;
  booksLoaded: boolean;
  booksError: string | null;

  activeBookId: string | null; // active 3D shelf focus
  readingBookId: string | null; // open reader book
  readingInitialLocator: string | null;
  readingRestartFromStart: boolean;
  settingsAnchor: string | null;

  pinLocked: boolean;
  pinEnabled: boolean;
  importModalOpen: boolean;
  uploadProgress: number | null;
  toasts: ToastMessage[];

  setTab: (tab: MainTab) => void;
  setViewMode: (mode: ViewMode) => void;
  setShelf: (shelfId: string) => void;
  setCategory: (categoryId: string) => void;
  setTag: (tag: string) => void;
  setFormat: (format: string) => void;
  setProgressFilter: (f: 'all' | 'unread' | 'reading' | 'finished') => void;
  setSearchQuery: (q: string) => void;
  setSort: (sort: SortMode, order?: 'asc' | 'desc') => void;
  setShowTrash: (v: boolean) => void;
  setActiveBookId: (id: string | null) => void;
  patchBookProgress: (bookId: string, patch: Partial<BookItem>) => void;
  resetLibraryFilters: () => void;
  openReader: (bookId: string, locator?: string, opts?: { restartFromStart?: boolean }) => void;
  closeReader: () => void;
  navigateToSettings: (anchor?: string) => void;
  clearSettingsAnchor: () => void;
  setImportModalOpen: (v: boolean) => void;

  notify: (type: ToastMessage['type'], text: string) => void;
  dismissToast: (id: string) => void;

  checkPinStatus: () => Promise<boolean>;
  unlockWithPin: (pin: string) => Promise<void>;
  lockApp: () => Promise<void>;

  refreshAll: () => Promise<void>;
  refreshBooks: () => Promise<void>;
  refreshTrashedBooks: () => Promise<void>;
  refreshShelvesAndMeta: () => Promise<void>;
  refreshImportJobs: () => Promise<void>;

  // Optimistic zero-refresh CRUD operations
  trashBook: (book: BookItem) => Promise<boolean>;
  restoreBook: (book: BookItem) => Promise<BookItem | null>;
  deleteBookPermanently: (book: BookItem, deleteFile?: boolean) => Promise<boolean>;
  toggleFavoriteBook: (book: BookItem) => Promise<BookItem | null>;
  updateBookMetadata: (
    bookId: string,
    patch: Parameters<typeof api.updateBookMetadata>[1],
    opts?: { silent?: boolean },
  ) => Promise<BookItem | null>;
  updateBookCover: (bookId: string, file: File) => Promise<BookItem | null>;
  uploadFiles: (files: File[]) => Promise<void>;
}

function doesBookMatchActiveFilters(book: BookItem, state: ArchiveStore): boolean {
  if (book.deleted_at) return false;
  if (state.activeShelfId && state.activeShelfId !== 'shelf-all') {
    if (state.activeShelfId === 'shelf-favorites' && !book.is_favorite) return false;
    if (state.activeShelfId === 'shelf-unread' && (book.progress || 0) > 0) return false;
    if (
      state.activeShelfId !== 'shelf-favorites' &&
      state.activeShelfId !== 'shelf-unread' &&
      !book.shelves.includes(state.activeShelfId)
    ) {
      return false;
    }
  }
  if (state.activeCategoryId && book.category_id !== state.activeCategoryId) return false;
  if (state.activeTag && !book.tags.includes(state.activeTag)) return false;
  if (state.activeFormat && book.format !== state.activeFormat) return false;
  if (state.progressFilter === 'unread' && (book.progress || 0) > 0) return false;
  if (state.progressFilter === 'reading' && ((book.progress || 0) <= 0 || (book.progress || 0) >= 99.5)) return false;
  if (state.progressFilter === 'finished' && (book.progress || 0) < 99.5) return false;
  if (state.searchQuery.trim()) {
    const q = state.searchQuery.trim().toLowerCase();
    const hay = `${book.title} ${book.author} ${book.archive_no}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

export const useArchiveStore = create<ArchiveStore>((set, get) => ({
  tab: 'library',
  viewMode: '3d',
  activeShelfId: 'shelf-all',
  activeCategoryId: '',
  activeTag: '',
  activeFormat: '',
  progressFilter: 'all',
  searchQuery: '',
  sortMode: 'recent',
  sortOrder: 'desc',
  showTrash: false,

  books: [],
  trashedBooks: [],
  shelves: [],
  categories: [],
  tags: [],
  importJobs: [],
  loadingBooks: false,
  booksLoaded: false,
  booksError: null,

  activeBookId: null,
  readingBookId: null,
  readingInitialLocator: null,
  readingRestartFromStart: false,
  settingsAnchor: null,

  pinLocked: false,
  pinEnabled: false,
  importModalOpen: false,
  uploadProgress: null,
  toasts: [],

  setTab: (tab) => {
    set({ tab, showTrash: false });
    if (tab === 'library') {
      // Ensure active books are verified in background without blanking existing state
      void get().refreshBooks();
    } else if (tab === 'shelves') {
      void get().refreshBooks();
      void get().refreshTrashedBooks();
    }
  },
  setViewMode: (viewMode) => set({ viewMode }),
  setShelf: (activeShelfId) => {
    set({ activeShelfId, showTrash: false });
    void get().refreshBooks();
  },
  setCategory: (activeCategoryId) => {
    set({ activeCategoryId });
    void get().refreshBooks();
  },
  setTag: (activeTag) => {
    set({ activeTag });
    void get().refreshBooks();
  },
  setFormat: (activeFormat) => {
    set({ activeFormat });
    void get().refreshBooks();
  },
  setProgressFilter: (progressFilter) => {
    set({ progressFilter });
    void get().refreshBooks();
  },
  setSearchQuery: (searchQuery) => {
    set({ searchQuery });
    void get().refreshBooks();
  },
  setSort: (sortMode, sortOrder) => {
    set({
      sortMode,
      sortOrder: sortOrder ?? (sortMode === 'title' || sortMode === 'author' || sortMode === 'archive_no' ? 'asc' : 'desc'),
    });
    void get().refreshBooks();
  },
  setShowTrash: (showTrash) => {
    set({ showTrash });
    if (showTrash) {
      void get().refreshTrashedBooks();
    } else {
      void get().refreshBooks();
    }
  },
  setActiveBookId: (activeBookId) => set({ activeBookId }),
  patchBookProgress: (bookId, patch) =>
    set((s) => ({
      books: s.books.map((b) => (b.id === bookId ? { ...b, ...patch } : b)),
      trashedBooks: s.trashedBooks.map((b) => (b.id === bookId ? { ...b, ...patch } : b)),
    })),
  resetLibraryFilters: () => {
    set({
      searchQuery: '',
      activeShelfId: 'shelf-all',
      activeCategoryId: '',
      activeTag: '',
      activeFormat: '',
      progressFilter: 'all',
      showTrash: false,
    });
    void get().refreshBooks();
  },
  openReader: (bookId, locator, opts) =>
    set({
      readingBookId: bookId,
      readingInitialLocator: locator ?? null,
      readingRestartFromStart: Boolean(opts?.restartFromStart),
    }),
  closeReader: () => {
    set({ readingBookId: null, readingInitialLocator: null, readingRestartFromStart: false });
    void get().refreshAll();
  },
  navigateToSettings: (anchor) => {
    set({ readingBookId: null, readingInitialLocator: null, tab: 'me', showTrash: false, settingsAnchor: anchor ?? null });
    void get().refreshAll();
  },
  clearSettingsAnchor: () => set({ settingsAnchor: null }),
  setImportModalOpen: (importModalOpen) => set({ importModalOpen }),

  notify: (type, text) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, type, text }] }));
    setTimeout(() => get().dismissToast(id), 4500);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  checkPinStatus: async () => {
    try {
      const st = await api.pinStatus();
      set({ pinEnabled: st.enabled, pinLocked: st.enabled && !st.unlocked });
      return !st.enabled || st.unlocked;
    } catch {
      return true;
    }
  },

  unlockWithPin: async (pin) => {
    const res = await api.pinVerify(pin);
    setStoredPinToken(res.token);
    set({ pinLocked: false });
    await get().refreshAll();
  },

  lockApp: async () => {
    await api.pinLock().catch(() => undefined);
    setStoredPinToken('');
    set({ pinLocked: true });
  },

  refreshBooks: async () => {
    const seq = ++booksFetchSeq;
    const s = get();
    set({ loadingBooks: true, booksError: null });
    try {
      const books = await api.listBooks({
        q: s.searchQuery || undefined,
        shelfId: s.activeShelfId,
        categoryId: s.activeCategoryId || undefined,
        tag: s.activeTag || undefined,
        format: s.activeFormat || undefined,
        progress: s.progressFilter !== 'all' ? s.progressFilter : undefined,
        sort: s.sortMode,
        order: s.sortOrder,
      });
      if (seq !== booksFetchSeq) return; // Ignore stale response superseded by newer mutation or fetch
      const currentActiveId = get().activeBookId;
      const nextActiveBookId =
        books.length === 0
          ? null
          : currentActiveId && books.some((b) => b.id === currentActiveId)
            ? currentActiveId
            : books[0].id;
      set({ books, activeBookId: nextActiveBookId, loadingBooks: false, booksLoaded: true, booksError: null });
    } catch (e) {
      if (seq !== booksFetchSeq) return;
      const msg = e instanceof Error ? e.message : '加载书库失败，请检查服务连接后重试';
      set({ loadingBooks: false, booksError: msg });
      if (e instanceof ApiClientError && e.code === 'LOCKED') {
        set({ pinLocked: true });
      }
    }
  },

  refreshTrashedBooks: async () => {
    const seq = ++trashFetchSeq;
    try {
      const trashedBooks = await api.listBooks({ trash: 'true', sort: 'imported', order: 'desc' });
      if (seq !== trashFetchSeq) return;
      set({ trashedBooks });
    } catch (e) {
      if (seq !== trashFetchSeq) return;
      if (e instanceof ApiClientError && e.code === 'LOCKED') {
        set({ pinLocked: true });
      }
    }
  },

  refreshShelvesAndMeta: async () => {
    try {
      const [shelves, categories, tags] = await Promise.all([
        api.listShelves(),
        api.listCategories(),
        api.listTags(),
      ]);
      set({ shelves, categories, tags });
    } catch {
      /* ignore background metadata refresh errors */
    }
  },

  refreshAll: async () => {
    const unlocked = await get().checkPinStatus();
    if (!unlocked) return;
    try {
      const [shelves, categories, tags, importJobs] = await Promise.all([
        api.listShelves(),
        api.listCategories(),
        api.listTags(),
        api.listImportJobs(),
      ]);
      set({ shelves, categories, tags, importJobs });
      await Promise.all([get().refreshBooks(), get().refreshTrashedBooks()]);
    } catch (e) {
      if (e instanceof ApiClientError && e.code === 'LOCKED') {
        set({ pinLocked: true });
      }
    }
  },

  refreshImportJobs: async () => {
    try {
      const importJobs = await api.listImportJobs();
      set({ importJobs });
    } catch {
      /* ignore */
    }
  },

  trashBook: async (book) => {
    const prev = get();
    const prevBooks = prev.books;
    const prevTrashed = prev.trashedBooks;
    const prevActiveBookId = prev.activeBookId;
    const prevShelves = prev.shelves;

    const nextBooks = removeBookFromList(prevBooks, book.id);
    const nextActiveBookId = selectNextActiveBookId(prevBooks, book.id, prevActiveBookId);
    const trashedSnapshot: BookItem = { ...book, deleted_at: new Date().toISOString() };
    const nextTrashed = upsertBookInList(prevTrashed, trashedSnapshot, 'start');
    const nextShelves = prevShelves.map((sh) => {
      if (sh.id === 'shelf-all') return { ...sh, book_count: Math.max(0, sh.book_count - 1) };
      if (sh.id === 'shelf-favorites' && book.is_favorite) return { ...sh, book_count: Math.max(0, sh.book_count - 1) };
      if (sh.id === 'shelf-unread' && (book.progress || 0) <= 0) return { ...sh, book_count: Math.max(0, sh.book_count - 1) };
      if (book.shelves.includes(sh.id)) return { ...sh, book_count: Math.max(0, sh.book_count - 1) };
      return sh;
    });

    // Invalidate any in-flight list fetches so older snapshots cannot undo this mutation
    booksFetchSeq++;
    trashFetchSeq++;

    set({
      books: nextBooks,
      trashedBooks: nextTrashed,
      activeBookId: nextActiveBookId,
      shelves: nextShelves,
    });

    try {
      await api.trashBook(book.id);
      get().notify('info', `已将《${book.title}》移入回收站`);
      void get().refreshShelvesAndMeta();
      return true;
    } catch (e) {
      // Rollback cleanly if backend rejected
      set({
        books: prevBooks,
        trashedBooks: prevTrashed,
        activeBookId: prevActiveBookId,
        shelves: prevShelves,
      });
      get().notify('error', e instanceof Error ? e.message : '移入回收站失败，已恢复原状态');
      return false;
    }
  },

  restoreBook: async (book) => {
    const prev = get();
    const prevBooks = prev.books;
    const prevTrashed = prev.trashedBooks;
    const prevActiveBookId = prev.activeBookId;
    const prevShelves = prev.shelves;

    const nextTrashed = removeBookFromList(prevTrashed, book.id);
    const optimisticRestored: BookItem = { ...book, deleted_at: null };
    const matchesFilters = doesBookMatchActiveFilters(optimisticRestored, prev);
    const nextBooks = matchesFilters
      ? sortBooksClient(upsertBookInList(prevBooks, optimisticRestored, 'start'), prev.sortMode, prev.sortOrder)
      : prevBooks;
    const nextActiveBookId = matchesFilters ? optimisticRestored.id : prevActiveBookId;
    const nextShelves = prevShelves.map((sh) => {
      if (sh.id === 'shelf-all') return { ...sh, book_count: sh.book_count + 1 };
      if (sh.id === 'shelf-favorites' && book.is_favorite) return { ...sh, book_count: sh.book_count + 1 };
      if (sh.id === 'shelf-unread' && (book.progress || 0) <= 0) return { ...sh, book_count: sh.book_count + 1 };
      if (book.shelves.includes(sh.id)) return { ...sh, book_count: sh.book_count + 1 };
      return sh;
    });

    booksFetchSeq++;
    trashFetchSeq++;

    set({
      books: nextBooks,
      trashedBooks: nextTrashed,
      activeBookId: nextActiveBookId,
      shelves: nextShelves,
      booksLoaded: true,
    });

    try {
      const restored = await api.restoreBook(book.id);
      set((s) => {
        const shouldInclude = doesBookMatchActiveFilters(restored, s);
        const syncedBooks = shouldInclude
          ? sortBooksClient(upsertBookInList(s.books, restored, 'start'), s.sortMode, s.sortOrder)
          : removeBookFromList(s.books, restored.id);
        return {
          books: syncedBooks,
          trashedBooks: removeBookFromList(s.trashedBooks, restored.id),
          activeBookId: shouldInclude ? restored.id : s.activeBookId,
        };
      });
      get().notify('success', `已恢复藏书：《${restored.title}》`);
      void get().refreshShelvesAndMeta();
      return restored;
    } catch (e) {
      set({
        books: prevBooks,
        trashedBooks: prevTrashed,
        activeBookId: prevActiveBookId,
        shelves: prevShelves,
      });
      get().notify('error', e instanceof Error ? e.message : '恢复藏书失败，已回滚');
      return null;
    }
  },

  deleteBookPermanently: async (book, deleteFile = true) => {
    const prev = get();
    const prevBooks = prev.books;
    const prevTrashed = prev.trashedBooks;
    const prevActiveBookId = prev.activeBookId;

    const nextBooks = removeBookFromList(prevBooks, book.id);
    const nextTrashed = removeBookFromList(prevTrashed, book.id);
    const nextActiveBookId = selectNextActiveBookId(prevBooks, book.id, prevActiveBookId);

    booksFetchSeq++;
    trashFetchSeq++;

    set({
      books: nextBooks,
      trashedBooks: nextTrashed,
      activeBookId: nextActiveBookId,
    });

    try {
      await api.deleteBookPermanently(book.id, deleteFile);
      get().notify('info', `已彻底删除《${book.title}》`);
      void get().refreshShelvesAndMeta();
      return true;
    } catch (e) {
      set({
        books: prevBooks,
        trashedBooks: prevTrashed,
        activeBookId: prevActiveBookId,
      });
      get().notify('error', e instanceof Error ? e.message : '彻底删除失败，已回滚');
      return false;
    }
  },

  toggleFavoriteBook: async (book) => {
    const nextFav = !book.is_favorite;
    const patch: Partial<BookItem> = { is_favorite: nextFav ? 1 : 0 };
    const prevBooks = get().books;
    set((s) => ({
      books: s.books.map((b) => (b.id === book.id ? { ...b, ...patch } : b)),
    }));
    try {
      const updated = await api.updateBookMetadata(book.id, { is_favorite: nextFav });
      set((s) => ({
        books: doesBookMatchActiveFilters(updated, s)
          ? upsertBookInList(s.books, updated, 'start')
          : removeBookFromList(s.books, updated.id),
      }));
      void get().refreshShelvesAndMeta();
      return updated;
    } catch (e) {
      set({ books: prevBooks });
      get().notify('error', e instanceof Error ? e.message : '收藏状态更新失败');
      return null;
    }
  },

  updateBookMetadata: async (bookId, patch, opts) => {
    const prevBooks = get().books;
    const prevTrashed = get().trashedBooks;
    const optimisticPatch: Partial<BookItem> = {
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.author !== undefined ? { author: patch.author } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.category_id !== undefined ? { category_id: patch.category_id } : {}),
      ...(patch.is_favorite !== undefined ? { is_favorite: patch.is_favorite ? 1 : 0 } : {}),
      ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
    };
    set((s) => ({
      books: s.books.map((b) => (b.id === bookId ? { ...b, ...optimisticPatch } : b)),
      trashedBooks: s.trashedBooks.map((b) => (b.id === bookId ? { ...b, ...optimisticPatch } : b)),
    }));
    try {
      const updated = await api.updateBookMetadata(bookId, patch);
      set((s) => ({
        books: updated.deleted_at
          ? s.books
          : doesBookMatchActiveFilters(updated, s)
            ? upsertBookInList(s.books, updated, 'start')
            : removeBookFromList(s.books, updated.id),
        trashedBooks: updated.deleted_at ? upsertBookInList(s.trashedBooks, updated, 'start') : s.trashedBooks,
      }));
      if (!opts?.silent) {
        get().notify('success', '书籍元数据已保存');
      }
      void get().refreshShelvesAndMeta();
      return updated;
    } catch (e) {
      set({ books: prevBooks, trashedBooks: prevTrashed });
      get().notify('error', e instanceof Error ? e.message : '保存元数据失败');
      return null;
    }
  },

  updateBookCover: async (bookId, file) => {
    try {
      const updated = await api.uploadBookCover(bookId, file);
      set((s) => ({
        books: s.books.some((b) => b.id === updated.id) ? upsertBookInList(s.books, updated, 'start') : s.books,
        trashedBooks: s.trashedBooks.some((b) => b.id === updated.id)
          ? upsertBookInList(s.trashedBooks, updated, 'start')
          : s.trashedBooks,
      }));
      get().notify('success', '封面已更新');
      return updated;
    } catch (e) {
      get().notify('error', e instanceof Error ? e.message : '更换封面失败');
      return null;
    }
  },

  uploadFiles: async (files) => {
    if (files.length === 0) return;
    set({ uploadProgress: 0 });
    try {
      const results = await api.importFiles(files, (pct) => set({ uploadProgress: pct }));
      const okItems = results.filter((r) => r.job.status === 'success' && r.book);
      const dupCount = results.filter((r) => r.job.status === 'duplicate').length;
      const failCount = results.filter((r) => r.job.status === 'failed').length;

      // Immediately push imported books into active store + focus first imported book (0ms delay!)
      if (okItems.length > 0) {
        booksFetchSeq++;
        set((s) => {
          let nextBooks = s.books.slice();
          for (const item of okItems) {
            const book = item.book!;
            if (doesBookMatchActiveFilters(book, s)) {
              nextBooks = upsertBookInList(nextBooks, book, 'start');
            }
          }
          return {
            books: sortBooksClient(nextBooks, s.sortMode, s.sortOrder),
            activeBookId: okItems[0].book!.id,
            booksLoaded: true,
            booksError: null,
          };
        });
      }

      // Extract first-page covers asynchronously & update each book in place as soon as uploaded
      let extractedCoverCount = 0;
      for (const item of okItems) {
        const book = item.book!;
        if (book.cover_is_virtual === 1 && ['pdf', 'mobi', 'azw3', 'epub', 'fb2'].includes(book.format)) {
          const srcFile = files.find((f) => f.name === item.job.file_name || f.size === item.job.file_size);
          if (srcFile) {
            const coverFile = await extractFirstPageCover(srcFile, book.format);
            if (coverFile) {
              const updatedBook = await api.uploadBookCover(book.id, coverFile).catch(() => null);
              if (updatedBook) {
                extractedCoverCount++;
                set((s) => ({
                  books: s.books.some((b) => b.id === updatedBook.id)
                    ? upsertBookInList(s.books, updatedBook, 'start')
                    : s.books,
                }));
              }
            }
          }
        }
      }

      if (okItems.length > 0) {
        get().notify(
          'success',
          `成功入库 ${okItems.length} 册藏书${extractedCoverCount > 0 ? `（已自动识别 ${extractedCoverCount} 册首页封面）` : ''}`,
        );
      }
      if (dupCount > 0) get().notify('info', `跳过 ${dupCount} 册内容完全相同的重复书籍 (SHA-256)`);
      if (failCount > 0) get().notify('error', `${failCount} 个文件导入失败，请在导入队列查看原因`);

      // Sync import jobs & shelf counters cleanly in background without overwriting live focus
      void Promise.all([get().refreshImportJobs(), get().refreshShelvesAndMeta()]);
    } catch (e) {
      get().notify('error', e instanceof Error ? e.message : '导入失败');
    } finally {
      set({ uploadProgress: null });
    }
  },
}));
