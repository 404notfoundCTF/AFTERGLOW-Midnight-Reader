import React, { useState } from 'react';
import { ImagePlus, X } from 'lucide-react';
import type { BookItem, CategoryItem, ShelfItem } from '../../types';
import { api, withPinTokenQuery } from '../../services/api';
import { useArchiveStore } from '../../stores/archiveStore';

interface BookMetadataModalProps {
  book: BookItem;
  categories: CategoryItem[];
  shelves: ShelfItem[];
  onClose: () => void;
}

export const BookMetadataModal: React.FC<BookMetadataModalProps> = ({ book, categories, shelves, onClose }) => {
  const { notify, updateBookMetadata, updateBookCover, patchBookProgress, refreshShelvesAndMeta } = useArchiveStore();
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author);
  const [description, setDescription] = useState(book.description);
  const [categoryId, setCategoryId] = useState(book.category_id || '');
  const [tagsInput, setTagsInput] = useState(book.tags.join(', '));
  const [isFavorite, setIsFavorite] = useState(Boolean(book.is_favorite));
  const [selectedShelves, setSelectedShelves] = useState<Set<string>>(new Set(book.shelves));
  const [saving, setSaving] = useState(false);

  const customShelves = shelves.filter((s) => s.is_system === 0);

  const toggleShelf = (id: string) => {
    setSelectedShelves((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const tags = tagsInput
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const updated = await updateBookMetadata(
        book.id,
        {
          title,
          author,
          description,
          category_id: categoryId || null,
          is_favorite: isFavorite,
          tags,
        },
        { silent: true },
      );

      // Sync custom shelf membership
      const before = new Set(book.shelves);
      let shelfChanged = false;
      for (const s of customShelves) {
        const had = before.has(s.id);
        const has = selectedShelves.has(s.id);
        if (!had && has) {
          await api.addBookToShelf(s.id, book.id);
          shelfChanged = true;
        }
        if (had && !has) {
          await api.removeBookFromShelf(s.id, book.id);
          shelfChanged = true;
        }
      }
      if (shelfChanged) {
        patchBookProgress(book.id, { shelves: Array.from(selectedShelves) });
        void refreshShelvesAndMeta();
      }

      if (updated) {
        notify('success', '书籍元数据已保存');
        onClose();
      }
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleCoverUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await updateBookCover(book.id, file);
  };

  return (
    <div
      data-modal-open="true"
      className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="w-full max-w-2xl bg-[var(--bg-secondary)] border border-[var(--gold-primary)]/35 shadow-2xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--border-subtle)]">
          <div>
            <span className="font-mono-archive text-xs text-[var(--gold-primary)]">{book.archive_no}</span>
            <h3 className="text-base font-semibold text-[var(--text-primary)]">编辑书籍元数据</h3>
          </div>
          <button type="button" onClick={onClose} className="p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-6 space-y-4">
          <div className="flex flex-col sm:flex-row gap-5">
            <div className="w-32 shrink-0">
              <div className="aspect-[32/46] bg-[#0B0B0C] border border-[var(--border-subtle)] overflow-hidden">
                <img
                  src={withPinTokenQuery(`/api/books/${book.id}/cover?v=${encodeURIComponent(book.updated_at)}`)}
                  alt={book.title}
                  className="w-full h-full object-cover"
                />
              </div>
              <label className="mt-2 inline-flex items-center justify-center gap-1.5 w-full py-1.5 border border-[var(--gold-primary)]/40 text-xs text-[var(--gold-primary)] hover:bg-[var(--gold-primary)]/10 cursor-pointer">
                <ImagePlus className="w-3.5 h-3.5" />
                更换封面
                <input type="file" accept=".png,.jpg,.jpeg,.webp,.svg,.gif" onChange={handleCoverUpload} className="hidden" />
              </label>
            </div>

            <div className="flex-1 space-y-3">
              <div>
                <label className="block text-xs text-[var(--text-secondary)] mb-1">书名</label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                  className="w-full px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] focus:border-[var(--gold-primary)] text-sm text-[var(--text-primary)] focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">作者</label>
                  <input
                    value={author}
                    onChange={(e) => setAuthor(e.target.value)}
                    className="w-full px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] focus:border-[var(--gold-primary)] text-sm text-[var(--text-primary)] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs text-[var(--text-secondary)] mb-1">分类</label>
                  <select
                    value={categoryId}
                    onChange={(e) => setCategoryId(e.target.value)}
                    className="w-full px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] focus:border-[var(--gold-primary)] text-sm text-[var(--text-primary)] focus:outline-none"
                  >
                    <option value="">未分类</option>
                    {categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs text-[var(--text-secondary)] mb-1">标签（逗号分隔）</label>
                <input
                  value={tagsInput}
                  onChange={(e) => setTagsInput(e.target.value)}
                  placeholder="例如：推理, 科幻, 精装"
                  className="w-full px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] focus:border-[var(--gold-primary)] text-sm text-[var(--text-primary)] focus:outline-none"
                />
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-[var(--text-primary)] cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={isFavorite}
                  onChange={(e) => setIsFavorite(e.target.checked)}
                  className="accent-[var(--gold-primary)]"
                />
                标记为星标收藏
              </label>
            </div>
          </div>

          <div>
            <label className="block text-xs text-[var(--text-secondary)] mb-1">简介</label>
            <textarea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] focus:border-[var(--gold-primary)] text-sm text-[var(--text-primary)] focus:outline-none"
            />
          </div>

          {customShelves.length > 0 && (
            <div>
              <label className="block text-xs text-[var(--text-secondary)] mb-1.5">加入自定义书架</label>
              <div className="flex flex-wrap gap-2">
                {customShelves.map((s) => {
                  const active = selectedShelves.has(s.id);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => toggleShelf(s.id)}
                      className={`px-3 py-1 text-xs border cursor-pointer ${
                        active
                          ? 'bg-[var(--gold-primary)]/20 border-[var(--gold-primary)] text-[var(--gold-highlight)]'
                          : 'bg-[#0B0B0C] border-[var(--border-subtle)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {s.name}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-3 border-t border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 text-xs font-medium bg-[var(--gold-primary)] text-[#0B0B0C] hover:bg-[var(--gold-highlight)] disabled:opacity-50 cursor-pointer"
            >
              {saving ? '保存中...' : '保存修改'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
