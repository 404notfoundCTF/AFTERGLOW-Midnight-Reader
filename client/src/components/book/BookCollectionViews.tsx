import React from 'react';
import { BookOpen, Edit3, RotateCcw, Star, Trash2, Upload } from 'lucide-react';
import type { BookItem } from '../../types';
import { withPinTokenQuery } from '../../services/api';
import { formatBytes } from '../../utils/readerTheme';
import { getBookReadingStatus } from '../../utils/readingStatus';

interface BookViewsProps {
  books: BookItem[];
  mode: 'grid' | 'list';
  isTrash?: boolean;
  onOpenBook: (book: BookItem, opts?: { restartFromStart?: boolean }) => void;
  onEditBook: (book: BookItem) => void;
  onToggleFavorite: (book: BookItem) => void;
  onTrashBook: (book: BookItem) => void;
  onRestoreBook: (book: BookItem) => void;
  onDeletePermanent: (book: BookItem) => void;
  onOpenImport?: () => void;
}

export const BookCollectionViews: React.FC<BookViewsProps> = ({
  books,
  mode,
  isTrash,
  onOpenBook,
  onEditBook,
  onToggleFavorite,
  onTrashBook,
  onRestoreBook,
  onDeletePermanent,
  onOpenImport,
}) => {
  if (books.length === 0) {
    return (
      <div className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/60 py-20 text-center space-y-4">
        <p className="text-sm text-[var(--text-secondary)]">
          {isTrash ? '回收站为空' : '书架尚空，等待第一段故事入座。'}
        </p>
        {!isTrash && onOpenImport && (
          <button
            type="button"
            onClick={onOpenImport}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[var(--gold-primary)] text-[#0B0B0C] hover:bg-[var(--gold-highlight)] cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            导入第一本书
          </button>
        )}
      </div>
    );
  }

  if (mode === 'grid') {
    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-5">
        {books.map((book) => {
          const rs = getBookReadingStatus(book);
          return (
          <div
            key={book.id}
            className="group bg-[var(--bg-secondary)] border border-[var(--border-subtle)] hover:border-[var(--gold-primary)]/50 transition-colors flex flex-col"
          >
            <div
              onClick={() => !isTrash && onOpenBook(book, { restartFromStart: rs.restartFromStart })}
              className={`relative aspect-[32/46] bg-[#0B0B0C] overflow-hidden ${isTrash ? '' : 'cursor-pointer'}`}
            >
              <img
                src={withPinTokenQuery(`/api/books/${book.id}/cover?v=${encodeURIComponent(book.updated_at)}`)}
                alt={book.title}
                loading="lazy"
                className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
              />
              <div className="absolute top-2 left-2 px-1.5 py-0.5 text-[10px] font-mono-archive bg-[#0B0B0C]/85 border border-[var(--gold-primary)]/35 text-[var(--gold-primary)] uppercase">
                {book.format}
              </div>
              {rs.status === 'completed' && (
                <div className="absolute top-2 right-2 px-1.5 py-0.5 text-[10px] font-mono-archive bg-[#0B0B0C]/85 border border-[var(--gold-primary)]/55 text-[var(--gold-highlight)]">
                  已读完
                </div>
              )}
              {rs.hasStarted && (
                <div className="absolute bottom-0 left-0 right-0 h-1 bg-black/70">
                  <div className="h-full bg-[var(--gold-primary)]" style={{ width: `${Math.min(100, rs.progressPercent)}%` }} />
                </div>
              )}
            </div>

            <div className="p-3 flex-1 flex flex-col justify-between">
              <div>
                <div className="flex items-start justify-between gap-1">
                  <h3
                    onClick={() => !isTrash && onOpenBook(book, { restartFromStart: rs.restartFromStart })}
                    className="text-sm font-medium text-[var(--text-primary)] line-clamp-2 cursor-pointer hover:text-[var(--gold-highlight)]"
                  >
                    {book.title}
                  </h3>
                  {!isTrash && (
                    <button
                      type="button"
                      onClick={() => onToggleFavorite(book)}
                      title={book.is_favorite ? '取消收藏' : '加入收藏'}
                      className="shrink-0 p-1 text-[var(--text-secondary)] hover:text-[var(--gold-highlight)] cursor-pointer"
                    >
                      <Star className={`w-3.5 h-3.5 ${book.is_favorite ? 'fill-[var(--gold-primary)] text-[var(--gold-primary)]' : ''}`} />
                    </button>
                  )}
                </div>
                <p className="text-xs text-[var(--text-secondary)] mt-1 truncate">{book.author}</p>
              </div>

              {!isTrash && (
                <div className="mt-2.5 flex items-center justify-between gap-2 text-[11px]">
                  <span className={`font-mono-archive ${rs.status === 'unread' ? 'text-[var(--text-secondary)]' : 'text-[var(--gold-highlight)]'}`}>
                    {rs.statusBadge}
                  </span>
                  <button
                    type="button"
                    data-testid={`grid-open-book-${book.id}`}
                    onClick={() => onOpenBook(book, { restartFromStart: rs.restartFromStart })}
                    className="px-2 py-0.5 border border-[var(--gold-primary)]/45 text-[var(--gold-highlight)] hover:bg-[var(--gold-primary)]/15 transition-colors cursor-pointer"
                  >
                    {rs.actionLabel}
                  </button>
                </div>
              )}

              <div className="mt-2.5 pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between text-[11px]">
                <span className="font-mono-archive text-[var(--gold-primary)]/80">{book.archive_no}</span>
                <div className="flex items-center gap-1">
                  {isTrash ? (
                    <>
                      <button
                        type="button"
                        onClick={() => onRestoreBook(book)}
                        title="恢复"
                        className="p-1 text-[var(--gold-primary)] hover:text-[var(--gold-highlight)] cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeletePermanent(book)}
                        title="彻底删除"
                        className="p-1 text-red-400 hover:text-red-300 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => onEditBook(book)}
                        title="编辑元数据"
                        className="p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onTrashBook(book)}
                        title="移入回收站"
                        className="p-1 text-[var(--text-secondary)] hover:text-red-400 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] divide-y divide-[var(--border-subtle)]">
      {books.map((book) => {
        const rs = getBookReadingStatus(book);
        return (
        <div
          key={book.id}
          className="flex items-center gap-4 px-4 py-3 hover:bg-[var(--bg-elevated)]/70 transition-colors"
        >
          <img
            src={withPinTokenQuery(`/api/books/${book.id}/cover?v=${encodeURIComponent(book.updated_at)}`)}
            alt={book.title}
            loading="lazy"
            onClick={() => !isTrash && onOpenBook(book, { restartFromStart: rs.restartFromStart })}
            className={`w-11 h-16 object-cover border border-[var(--border-subtle)] shrink-0 ${isTrash ? '' : 'cursor-pointer'}`}
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="font-mono-archive text-[11px] text-[var(--gold-primary)]">{book.archive_no}</span>
              <h3
                onClick={() => !isTrash && onOpenBook(book, { restartFromStart: rs.restartFromStart })}
                className={`text-sm font-medium text-[var(--text-primary)] truncate ${isTrash ? '' : 'cursor-pointer hover:text-[var(--gold-highlight)]'}`}
              >
                {book.title}
              </h3>
              <span className="px-1.5 py-0.5 text-[10px] font-mono-archive uppercase border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                {book.format}
              </span>
              {book.category_name && (
                <span className="text-[11px] text-[var(--gold-primary)]/80">{book.category_name}</span>
              )}
              {rs.status === 'completed' && (
                <span className="px-1.5 py-0.5 text-[10px] font-mono-archive border border-[var(--gold-primary)]/45 bg-[var(--gold-primary)]/10 text-[var(--gold-highlight)]">
                  已读完
                </span>
              )}
            </div>
            <p className="text-xs text-[var(--text-secondary)] mt-1 truncate">
              {book.author} · {formatBytes(book.file_size)}
              {book.chapter_count > 0 ? ` · ${book.chapter_count} 章` : ''}
              {book.page_count > 0 ? ` · ${book.page_count} 页` : ''}
              {book.encoding ? ` · ${book.encoding.toUpperCase()}` : ''}
            </p>
          </div>

          <div className="hidden md:flex items-center gap-3 w-36 shrink-0">
            <div className="flex-1 h-1.5 bg-[#0B0B0C] overflow-hidden">
              <div className="h-full bg-[var(--gold-primary)]" style={{ width: `${Math.min(100, rs.progressPercent)}%` }} />
            </div>
            <span className="font-mono-archive text-xs text-[var(--text-secondary)] w-12 text-right">
              {rs.status === 'completed' ? '100%' : `${rs.progressPercent.toFixed(0)}%`}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isTrash ? (
              <>
                <button
                  type="button"
                  onClick={() => onRestoreBook(book)}
                  className="px-2.5 py-1.5 text-xs border border-[var(--gold-primary)]/40 text-[var(--gold-primary)] hover:bg-[var(--gold-primary)]/10 cursor-pointer"
                >
                  恢复
                </button>
                <button
                  type="button"
                  onClick={() => onDeletePermanent(book)}
                  className="px-2.5 py-1.5 text-xs border border-red-500/40 text-red-400 hover:bg-red-500/10 cursor-pointer"
                >
                  彻底删除
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  data-testid={`list-open-book-${book.id}`}
                  onClick={() => onOpenBook(book, { restartFromStart: rs.restartFromStart })}
                  className="inline-flex items-center justify-center gap-1 min-w-[92px] px-3 py-1.5 text-xs bg-[var(--gold-primary)] text-[#0B0B0C] hover:bg-[var(--gold-highlight)] font-medium cursor-pointer"
                >
                  {rs.status === 'completed' ? <RotateCcw className="w-3.5 h-3.5" /> : <BookOpen className="w-3.5 h-3.5" />}
                  {rs.actionLabel}
                </button>
                <button
                  type="button"
                  onClick={() => onToggleFavorite(book)}
                  title="星标"
                  className="p-1.5 text-[var(--text-secondary)] hover:text-[var(--gold-highlight)] cursor-pointer"
                >
                  <Star className={`w-4 h-4 ${book.is_favorite ? 'fill-[var(--gold-primary)] text-[var(--gold-primary)]' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => onEditBook(book)}
                  title="编辑元数据"
                  className="p-1.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <Edit3 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onTrashBook(book)}
                  title="移入回收站"
                  className="p-1.5 text-[var(--text-secondary)] hover:text-red-400 cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </>
            )}
          </div>
        </div>
        );
      })}
    </div>
  );
};
