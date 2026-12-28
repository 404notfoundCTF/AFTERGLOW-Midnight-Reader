import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowUpRight, Bookmark, Download, Highlighter, NotebookPen, Search, Sparkles, Trash2 } from 'lucide-react';
import { api, getStoredPinToken } from '../services/api';
import { useArchiveStore } from '../stores/archiveStore';
import type { AnnotationItem, BookmarkItem, NoteItem } from '../types';

export const NotesCenterPage: React.FC = () => {
  const { books, openReader, notify } = useArchiveStore();
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [annotations, setAnnotations] = useState<AnnotationItem[]>([]);
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>([]);
  const [selectedBookId, setSelectedBookId] = useState('');
  const [filterKind, setFilterKind] = useState<'all' | 'note' | 'ai' | 'highlight' | 'bookmark'>('all');
  const [q, setQ] = useState('');
  const [sortAsc, setSortAsc] = useState(false);

  const loadAll = useCallback(async () => {
    const [n, a, b] = await Promise.all([
      api.listNotes({ bookId: selectedBookId || undefined, q: q || undefined }),
      api.listAnnotations(selectedBookId || undefined),
      api.listBookmarks(selectedBookId || undefined),
    ]);
    setNotes(n);
    setAnnotations(a);
    setBookmarks(b);
  }, [q, selectedBookId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleExport = async (fmt: 'md' | 'html' | 'csv' | 'txt') => {
    try {
      const headers: Record<string, string> = {};
      const token = getStoredPinToken();
      if (token) headers['x-archive-pin-token'] = token;
      const url = `/api/notes/export?format=${fmt}${selectedBookId ? `&bookId=${encodeURIComponent(selectedBookId)}` : ''}`;
      const resp = await fetch(url, { headers });
      if (!resp.ok) throw new Error(`导出失败 (HTTP ${resp.status})`);
      const blob = await resp.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `afterglow-notes-${new Date().toISOString().slice(0, 10)}.${fmt}`;
      a.click();
      URL.revokeObjectURL(a.href);
      notify('success', `已导出 ${fmt.toUpperCase()} 文件`);
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '导出失败');
    }
  };

  type UnifiedItem = {
    id: string;
    kind: 'note' | 'ai' | 'highlight' | 'bookmark';
    bookId: string | null;
    bookTitle: string;
    archiveNo: string;
    title: string;
    excerpt: string;
    content: string;
    locator: string;
    updatedAt: string;
  };

  const unified = useMemo(() => {
    const items: UnifiedItem[] = [];
    const ql = q.trim().toLowerCase();

    for (const n of notes) {
      items.push({
        id: `n-${n.id}`,
        kind: n.source === 'ai' ? 'ai' : 'note',
        bookId: n.book_id,
        bookTitle: n.book_title || '通用笔记',
        archiveNo: n.archive_no || '',
        title: n.title || (n.source === 'ai' ? 'AI 伴读笔记' : 'Markdown 笔记'),
        excerpt: n.excerpt,
        content: n.content,
        locator: n.locator,
        updatedAt: n.updated_at,
      });
    }
    for (const a of annotations) {
      if (ql && !`${a.selected_text} ${a.note} ${a.book_title ?? ''}`.toLowerCase().includes(ql)) continue;
      items.push({
        id: `a-${a.id}`,
        kind: 'highlight',
        bookId: a.book_id,
        bookTitle: a.book_title || '',
        archiveNo: a.archive_no || '',
        title: `原文批注 (${a.style}/${a.color})`,
        excerpt: a.selected_text,
        content: a.note,
        locator: a.locator,
        updatedAt: a.updated_at,
      });
    }
    for (const bm of bookmarks) {
      if (ql && !`${bm.title} ${bm.note} ${bm.excerpt} ${bm.book_title ?? ''}`.toLowerCase().includes(ql)) continue;
      items.push({
        id: `bm-${bm.id}`,
        kind: 'bookmark',
        bookId: bm.book_id,
        bookTitle: bm.book_title || '',
        archiveNo: bm.archive_no || '',
        title: `书签 · ${bm.title} (${bm.percentage.toFixed(1)}%)`,
        excerpt: bm.excerpt,
        content: bm.note,
        locator: bm.locator,
        updatedAt: bm.updated_at,
      });
    }

    return items
      .filter((it) => filterKind === 'all' || it.kind === filterKind)
      .sort((a, b) => (sortAsc ? a.updatedAt.localeCompare(b.updatedAt) : b.updatedAt.localeCompare(a.updatedAt)));
  }, [annotations, bookmarks, filterKind, notes, q, sortAsc]);

  const handleDelete = async (it: UnifiedItem) => {
    const rawId = it.id.replace(/^(n|a|bm)-/, '');
    if (it.kind === 'bookmark') await api.deleteBookmark(rawId);
    else if (it.kind === 'highlight') await api.deleteAnnotation(rawId);
    else await api.deleteNote(rawId);
    notify('info', '已删除记录');
    await loadAll();
  };

  return (
    <div className="space-y-6 pb-24 max-w-5xl mx-auto">
      <div className="border-b border-[var(--border-subtle)] pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="font-mono-archive text-xs text-[var(--gold-primary)]">KNOWLEDGE ARCHIVE</span>
          <h2 className="text-xl font-semibold text-[var(--text-primary)] mt-1">笔记中心</h2>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {(['md', 'html', 'csv', 'txt'] as const).map((fmt) => (
            <button
              key={fmt}
              type="button"
              onClick={() => void handleExport(fmt)}
              className="inline-flex items-center gap-1 px-3 py-1.5 border border-[var(--gold-primary)]/35 hover:border-[var(--gold-highlight)] text-[var(--text-primary)] cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[var(--gold-primary)]" />
              导出 {fmt.toUpperCase()}
            </button>
          ))}
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索笔记、批注原文、书签..."
            className="w-full pl-8 pr-3 py-2 bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:outline-none focus:border-[var(--gold-primary)]"
          />
        </div>

        <select
          value={selectedBookId}
          onChange={(e) => setSelectedBookId(e.target.value)}
          className="px-3 py-2 bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[var(--text-primary)]"
        >
          <option value="">全部书籍</option>
          {books.map((b) => (
            <option key={b.id} value={b.id}>
              {b.title} ({b.archive_no})
            </option>
          ))}
        </select>

        <div className="flex items-center border border-[var(--border-subtle)] bg-[var(--bg-secondary)]">
          {[
            { id: 'all', label: '全部' },
            { id: 'highlight', label: '高亮批注' },
            { id: 'note', label: 'Markdown 笔记' },
            { id: 'ai', label: 'AI 伴读' },
            { id: 'bookmark', label: '书签' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setFilterKind(t.id as typeof filterKind)}
              className={`px-2.5 py-1.5 cursor-pointer ${
                filterKind === t.id ? 'bg-[var(--gold-primary)] text-[#0B0B0C] font-medium' : 'text-[var(--text-secondary)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setSortAsc((v) => !v)}
          className="px-3 py-2 border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          {sortAsc ? '按时间升序' : '按时间降序'}
        </button>
      </div>

      {/* Items */}
      {unified.length === 0 ? (
        <div className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/60 py-16 text-center text-xs text-[var(--text-secondary)]">
          暂无匹配的笔记、批注或书签。在阅读器中划选文本或添加书签，即可在此统一检索与导出。
        </div>
      ) : (
        <div className="space-y-3">
          {unified.map((it) => (
            <article key={it.id} className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs min-w-0">
                  {it.kind === 'ai' ? (
                    <Sparkles className="w-3.5 h-3.5 text-[var(--gold-primary)] shrink-0" />
                  ) : it.kind === 'highlight' ? (
                    <Highlighter className="w-3.5 h-3.5 text-[var(--gold-primary)] shrink-0" />
                  ) : it.kind === 'bookmark' ? (
                    <Bookmark className="w-3.5 h-3.5 text-[var(--gold-primary)] shrink-0" />
                  ) : (
                    <NotebookPen className="w-3.5 h-3.5 text-[var(--gold-primary)] shrink-0" />
                  )}
                  <span className="font-medium text-[var(--text-primary)] truncate">{it.bookTitle}</span>
                  {it.archiveNo && <span className="font-mono-archive text-[10px] text-[var(--gold-primary)]">{it.archiveNo}</span>}
                  <span className="text-[var(--text-secondary)] truncate">· {it.title}</span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {it.bookId && (
                    <button
                      type="button"
                      onClick={() => openReader(it.bookId!, it.locator || undefined)}
                      className="inline-flex items-center gap-1 text-[11px] text-[var(--gold-primary)] hover:text-[var(--gold-highlight)] cursor-pointer"
                    >
                      回到原文
                      <ArrowUpRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleDelete(it)}
                    className="p-1 text-[var(--text-secondary)] hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {it.excerpt && (
                <blockquote className="border-l-2 border-[var(--gold-primary)]/60 pl-3 text-xs text-[var(--gold-highlight)]/90 leading-relaxed">
                  {it.excerpt}
                </blockquote>
              )}

              {it.content && (
                <div className="text-xs text-[var(--text-primary)] whitespace-pre-wrap leading-relaxed">{it.content}</div>
              )}

              <div className="text-[10px] font-mono-archive text-[var(--text-secondary)]">{it.updatedAt}</div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
};
