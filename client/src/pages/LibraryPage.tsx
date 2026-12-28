import React, { useState } from 'react';
import { AlertCircle, Box, FilterX, LayoutGrid, List, RefreshCw, SlidersHorizontal } from 'lucide-react';
import { useArchiveStore, type SortMode } from '../stores/archiveStore';
import { ArchiveShelf3D } from '../components/shelf/ArchiveShelf3D';
import { BookCollectionViews } from '../components/book/BookCollectionViews';
import { BookMetadataModal } from '../components/book/BookMetadataModal';
import type { BookItem } from '../types';

export const LibraryPage: React.FC = () => {
  const {
    books,
    shelves,
    categories,
    activeShelfId,
    activeCategoryId,
    activeTag,
    activeFormat,
    progressFilter,
    searchQuery,
    showTrash,
    loadingBooks,
    booksLoaded,
    booksError,
    activeBookId,
    setActiveBookId,
    viewMode,
    setViewMode,
    sortMode,
    setSort,
    openReader,
    setImportModalOpen,
    resetLibraryFilters,
    refreshAll,
    trashBook,
    toggleFavoriteBook,
    uploadProgress,
  } = useArchiveStore();

  const hasActiveFilters = Boolean(
    searchQuery.trim() ||
      activeShelfId !== 'shelf-all' ||
      activeCategoryId ||
      activeTag ||
      activeFormat ||
      progressFilter !== 'all' ||
      showTrash,
  );
  // 真实空书库（非加载、非报错、非筛选结果为空）进入画廊级极简空状态，隐藏顶部排序栏与底部重复 Slogan
  const isTrulyEmptyHome = booksLoaded && !booksError && !hasActiveFilters && books.length === 0;

  const [editingBook, setEditingBook] = useState<BookItem | null>(null);
  const currentShelf = shelves.find((s) => s.id === activeShelfId);

  const sortOptions: Array<{ id: SortMode; label: string }> = [
    { id: 'recent', label: '最近阅读' },
    { id: 'title', label: '书名' },
    { id: 'author', label: '作者' },
    { id: 'imported', label: '导入时间' },
    { id: 'progress', label: '阅读进度' },
  ];

  const handleToggleFavorite = (book: BookItem) => {
    void toggleFavoriteBook(book);
  };

  const handleTrash = (book: BookItem) => {
    void trashBook(book);
  };

  return (
    <div className="space-y-4 pb-28">
      {/* Index Rail：空书库状态下隐藏冗余目录与排序栏，把空间完整还给 3D 书架雕塑 */}
      {!isTrulyEmptyHome && (
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
        <div className="flex items-center gap-4">
          <div className="flex items-center gap-2">
            <span className="w-2 h-2 rounded-full bg-[var(--gold-primary)]" />
            <span className="font-mono-archive text-xs text-[var(--gold-primary)]">01 / CATALOG</span>
          </div>
          <span className="h-3.5 w-px bg-[var(--gold-primary)]/30" />
          <span className="text-sm text-[var(--text-primary)] font-medium">
            {currentShelf?.name || '全部馆藏'}
          </span>
          <span className="font-mono-archive text-xs text-[var(--text-secondary)]">
            ({books.length})
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Mobile view toggle */}
          <div className="flex md:hidden items-center border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-0.5">
            {(['3d', 'grid', 'list'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setViewMode(m)}
                className={`p-1.5 cursor-pointer ${viewMode === m ? 'bg-[var(--gold-primary)] text-[#0B0B0C]' : 'text-[var(--text-secondary)]'}`}
              >
                {m === '3d' ? <Box className="w-3.5 h-3.5" /> : m === 'grid' ? <LayoutGrid className="w-3.5 h-3.5" /> : <List className="w-3.5 h-3.5" />}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 text-xs text-[var(--text-secondary)]">
            <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--gold-primary)] mr-1" />
            {sortOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSort(opt.id)}
                className={`px-2.5 py-1 transition-colors cursor-pointer ${
                  sortMode === opt.id
                    ? 'text-[var(--gold-highlight)] border-b border-[var(--gold-primary)] font-medium'
                    : 'hover:text-[var(--text-primary)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      )}

      {uploadProgress !== null && (
        <div className="border border-[var(--gold-primary)]/40 bg-[var(--bg-secondary)] px-4 py-2.5">
          <div className="flex justify-between text-xs text-[var(--gold-highlight)] mb-1">
            <span>正在上传并解析电子书...</span>
            <span className="font-mono-archive">{uploadProgress}%</span>
          </div>
          <div className="h-1 bg-[#0B0B0C] overflow-hidden">
            <div className="h-full bg-[var(--gold-primary)] transition-all" style={{ width: `${uploadProgress}%` }} />
          </div>
        </div>
      )}

      {/* Main Stage: Loading / Error (never misclassified as empty) / Filter-Empty / 3D Shelf OR Grid OR List */}
      {!booksLoaded && loadingBooks ? (
        <div
          data-testid="library-loading-state"
          className="h-[430px] border border-[var(--border-subtle)] bg-[#111011]/45 flex flex-col items-center justify-center gap-3"
        >
          <div className="w-8 h-8 border-2 border-[var(--gold-primary)]/30 border-t-[var(--gold-primary)] rounded-full animate-spin" />
          <p className="font-mono-archive text-xs text-[var(--text-secondary)] tracking-widest">
            正在读取馆藏档案...
          </p>
        </div>
      ) : booksError ? (
        <div
          data-testid="library-error-state"
          className="h-[430px] border border-red-500/35 bg-[#191213]/80 flex flex-col items-center justify-center px-6 text-center space-y-3"
        >
          <AlertCircle className="w-7 h-7 text-red-400" />
          <h3 className="text-base font-medium text-[var(--text-primary)]">书库读取失败</h3>
          <p className="text-xs text-[var(--text-secondary)] max-w-md">{booksError}</p>
          <button
            type="button"
            data-testid="library-retry-btn"
            onClick={() => void refreshAll()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[var(--gold-primary)] text-[#0B0B0C] hover:bg-[var(--gold-highlight)] cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            重试加载
          </button>
        </div>
      ) : books.length === 0 && hasActiveFilters ? (
        <div
          data-testid="library-filter-empty-state"
          className="h-[380px] border border-[var(--border-subtle)] bg-[#111011]/55 flex flex-col items-center justify-center px-6 text-center space-y-3"
        >
          <FilterX className="w-6 h-6 text-[var(--gold-primary)]/70" />
          <h3 className="text-base font-medium text-[var(--text-primary)]">当前筛选条件下暂无藏书</h3>
          <p className="text-xs text-[var(--text-secondary)] max-w-md">
            可调整关键词或清除当前分类/书架筛选条件以浏览全部馆藏。
          </p>
          <button
            type="button"
            onClick={() => resetLibraryFilters()}
            className="px-4 py-2 text-xs border border-[var(--gold-primary)]/50 text-[var(--gold-highlight)] hover:bg-[var(--gold-primary)]/15 cursor-pointer"
          >
            查看全部馆藏
          </button>
        </div>
      ) : viewMode === '3d' ? (
        <ArchiveShelf3D
          books={books}
          activeBookId={activeBookId}
          onActiveChange={setActiveBookId}
          onOpenBook={(b, opts) => openReader(b.id, undefined, opts)}
          onEditBook={(b) => setEditingBook(b)}
          onTrashBook={handleTrash}
          onOpenImport={() => setImportModalOpen(true)}
        />
      ) : (
        <BookCollectionViews
          books={books}
          mode={viewMode}
          onOpenBook={(b, opts) => openReader(b.id, undefined, opts)}
          onEditBook={(b) => setEditingBook(b)}
          onToggleFavorite={handleToggleFavorite}
          onTrashBook={handleTrash}
          onRestoreBook={async () => undefined}
          onDeletePermanent={async () => undefined}
          onOpenImport={() => setImportModalOpen(true)}
        />
      )}

      {/* Subtle Brand Footer Quote on Library Home（空书库时隐藏，全屏只保留唯一一套引导文案） */}
      {!isTrulyEmptyHome && (
        <div className="pt-6 text-center">
          <p className="text-xs text-[var(--text-secondary)] tracking-[0.2em]">
            书藏静处，世界于此展开。
            <span className="hidden sm:inline font-mono-archive text-[10px] text-[var(--gold-primary)]/60 ml-3">
              WHERE BOOKS REST, WORLDS UNFOLD.
            </span>
          </p>
        </div>
      )}

      {editingBook && (
        <BookMetadataModal
          book={editingBook}
          categories={categories}
          shelves={shelves}
          onClose={() => setEditingBook(null)}
        />
      )}
    </div>
  );
};
