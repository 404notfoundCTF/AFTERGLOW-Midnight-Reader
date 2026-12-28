import React, { useState } from 'react';
import { FolderPlus, Pencil, Plus, Trash2 } from 'lucide-react';
import { useArchiveStore } from '../stores/archiveStore';
import { BookCollectionViews } from '../components/book/BookCollectionViews';
import { BookMetadataModal } from '../components/book/BookMetadataModal';
import { api } from '../services/api';
import type { BookItem } from '../types';

export const ShelvesPage: React.FC = () => {
  const {
    books,
    trashedBooks,
    shelves,
    categories,
    tags,
    activeShelfId,
    activeCategoryId,
    activeTag,
    activeFormat,
    progressFilter,
    showTrash,
    viewMode,
    setViewMode,
    setShelf,
    setCategory,
    setTag,
    setFormat,
    setProgressFilter,
    setShowTrash,
    openReader,
    refreshAll,
    trashBook,
    restoreBook,
    deleteBookPermanently,
    toggleFavoriteBook,
    notify,
  } = useArchiveStore();

  const displayBooks = showTrash ? trashedBooks : books;

  const [newShelfName, setNewShelfName] = useState('');
  const [editingBook, setEditingBook] = useState<BookItem | null>(null);
  const [confirmDeleteBook, setConfirmDeleteBook] = useState<BookItem | null>(null);

  const handleCreateShelf = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newShelfName.trim()) return;
    try {
      const created = await api.createShelf(newShelfName.trim());
      setNewShelfName('');
      notify('success', `已创建书架「${created.name}」`);
      await refreshAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '创建书架失败');
    }
  };

  const handleRenameShelf = async (id: string, oldName: string) => {
    const next = window.prompt('输入新的书架名称', oldName);
    if (!next || !next.trim() || next.trim() === oldName) return;
    await api.renameShelf(id, next.trim());
    await refreshAll();
  };

  const handleDeleteShelf = async (id: string, name: string) => {
    if (!window.confirm(`确定删除自定义书架「${name}」吗？（不会删除书库中的电子书文件）`)) return;
    await api.deleteShelf(id);
    if (activeShelfId === id) setShelf('shelf-all');
    await refreshAll();
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[260px_1fr] gap-6 pb-24">
      {/* Left Sidebar: Shelves, Categories, Tags */}
      <aside className="space-y-5">
        <div className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4">
          <div className="flex items-center justify-between mb-3">
            <span className="font-mono-archive text-[11px] text-[var(--gold-primary)]">SHELVES</span>
            <FolderPlus className="w-4 h-4 text-[var(--gold-primary)]" />
          </div>

          <div className="space-y-1">
            {shelves.map((s) => {
              const active = !showTrash && activeShelfId === s.id;
              return (
                <div
                  key={s.id}
                  className={`flex items-center justify-between px-2.5 py-2 text-xs transition-colors ${
                    active ? 'bg-[var(--gold-primary)]/15 text-[var(--gold-highlight)] border-l-2 border-[var(--gold-primary)]' : 'text-[var(--text-primary)] hover:bg-white/5'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setShelf(s.id)}
                    className="flex-1 text-left truncate cursor-pointer"
                  >
                    {s.name}
                  </button>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="font-mono-archive text-[10px] text-[var(--text-secondary)]">{s.book_count}</span>
                    {s.is_system === 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleRenameShelf(s.id, s.name)}
                          title="重命名"
                          className="p-0.5 text-[var(--text-secondary)] hover:text-[var(--gold-primary)] cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteShelf(s.id, s.name)}
                          title="删除书架"
                          className="p-0.5 text-[var(--text-secondary)] hover:text-red-400 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}

            <button
              type="button"
              data-testid="shelves-trash-btn"
              onClick={() => setShowTrash(true)}
              className={`w-full flex items-center justify-between px-2.5 py-2 text-xs mt-2 border-t border-[var(--border-subtle)] cursor-pointer ${
                showTrash ? 'text-red-300 bg-red-500/10' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <span className="inline-flex items-center gap-1.5">
                <Trash2 className="w-3.5 h-3.5" />
                回收站
              </span>
              <span className="font-mono-archive text-[10px] opacity-80">{trashedBooks.length}</span>
            </button>
          </div>

          <form onSubmit={handleCreateShelf} className="mt-3 pt-3 border-t border-[var(--border-subtle)] flex gap-1.5">
            <input
              value={newShelfName}
              onChange={(e) => setNewShelfName(e.target.value)}
              placeholder="新建自定义书架..."
              className="flex-1 min-w-0 px-2.5 py-1.5 bg-[#0B0B0C] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--gold-primary)]"
            />
            <button
              type="submit"
              className="px-2.5 py-1.5 bg-[var(--gold-primary)] text-[#0B0B0C] hover:bg-[var(--gold-highlight)] cursor-pointer"
              title="新建书架"
            >
              <Plus className="w-4 h-4" />
            </button>
          </form>
        </div>

        {/* Categories */}
        <div className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4 space-y-2">
          <span className="font-mono-archive text-[11px] text-[var(--gold-primary)]">CATEGORIES</span>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setCategory('')}
              className={`px-2.5 py-1 text-[11px] border cursor-pointer ${
                !activeCategoryId ? 'border-[var(--gold-primary)] text-[var(--gold-highlight)]' : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
              }`}
            >
              全部
            </button>
            {categories.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setCategory(activeCategoryId === c.id ? '' : c.id)}
                className={`px-2.5 py-1 text-[11px] border cursor-pointer ${
                  activeCategoryId === c.id
                    ? 'border-[var(--gold-primary)] text-[var(--gold-highlight)] bg-[var(--gold-primary)]/10'
                    : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                }`}
              >
                {c.name}
              </button>
            ))}
          </div>
        </div>

        {/* Tags */}
        {tags.length > 0 && (
          <div className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4 space-y-2">
            <span className="font-mono-archive text-[11px] text-[var(--gold-primary)]">TAGS</span>
            <div className="flex flex-wrap gap-1.5">
              {tags.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTag(activeTag === t.name ? '' : t.name)}
                  className={`px-2 py-0.5 text-[11px] border cursor-pointer ${
                    activeTag === t.name
                      ? 'border-[var(--gold-primary)] text-[var(--gold-highlight)] bg-[var(--gold-primary)]/10'
                      : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                  }`}
                >
                  #{t.name} ({t.count})
                </button>
              ))}
            </div>
          </div>
        )}
      </aside>

      {/* Main Collection Area */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={activeFormat}
              onChange={(e) => setFormat(e.target.value)}
              className="px-2.5 py-1.5 bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[var(--text-primary)]"
            >
              <option value="">所有格式</option>
              {['epub', 'txt', 'pdf', 'md', 'html', 'cbz', 'cbr', 'mobi', 'azw3', 'fb2'].map((f) => (
                <option key={f} value={f}>
                  {f.toUpperCase()}
                </option>
              ))}
            </select>

            <select
              value={progressFilter}
              onChange={(e) => setProgressFilter(e.target.value as typeof progressFilter)}
              className="px-2.5 py-1.5 bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[var(--text-primary)]"
            >
              <option value="all">全部阅读状态</option>
              <option value="unread">未开始</option>
              <option value="reading">在读中</option>
              <option value="finished">已读完</option>
            </select>
          </div>

          <div className="flex items-center gap-1 border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`px-3 py-1 cursor-pointer ${viewMode !== 'list' ? 'bg-[var(--gold-primary)] text-[#0B0B0C] font-medium' : 'text-[var(--text-secondary)]'}`}
            >
              网格
            </button>
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`px-3 py-1 cursor-pointer ${viewMode === 'list' ? 'bg-[var(--gold-primary)] text-[#0B0B0C] font-medium' : 'text-[var(--text-secondary)]'}`}
            >
              列表
            </button>
          </div>
        </div>

        <BookCollectionViews
          books={displayBooks}
          mode={viewMode === 'list' ? 'list' : 'grid'}
          isTrash={showTrash}
          onOpenBook={(b, opts) => openReader(b.id, undefined, opts)}
          onEditBook={(b) => setEditingBook(b)}
          onToggleFavorite={(b) => void toggleFavoriteBook(b)}
          onTrashBook={(b) => void trashBook(b)}
          onRestoreBook={(b) => void restoreBook(b)}
          onDeletePermanent={(b) => setConfirmDeleteBook(b)}
        />
      </section>

      {editingBook && (
        <BookMetadataModal book={editingBook} categories={categories} shelves={shelves} onClose={() => setEditingBook(null)} />
      )}

      {confirmDeleteBook && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-[var(--bg-secondary)] border border-red-500/40 p-6 space-y-4">
            <h4 className="text-base font-semibold text-[var(--text-primary)]">确认彻底删除？</h4>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              即将彻底删除 <strong className="text-[var(--text-primary)]">《{confirmDeleteBook.title}》</strong>（{confirmDeleteBook.archive_no}）及其磁盘原文件、阅读进度与笔记，此操作不可撤销。
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDeleteBook(null)}
                className="px-4 py-2 text-xs border border-[var(--border-subtle)] cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                data-testid="confirm-permanent-delete-btn"
                onClick={() => {
                  const target = confirmDeleteBook;
                  setConfirmDeleteBook(null);
                  void deleteBookPermanently(target, true);
                }}
                className="px-4 py-2 text-xs bg-red-600 text-white hover:bg-red-500 cursor-pointer"
              >
                确认彻底删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
