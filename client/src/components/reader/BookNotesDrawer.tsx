import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Check,
  Edit3,
  Highlighter,
  NotebookPen,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { AnnotationItem, NoteItem } from '../../types';
import { READER_CHROME_PALETTE } from '../../utils/readerTheme';
import {
  normalizeAnnotationStyle,
  resolveAnnotationHexColor,
  styleLabel,
} from '../../utils/annotationAnchor';

export type BookNoteFilter = 'all' | 'note' | 'underline' | 'wavy' | 'strike' | 'highlight';

interface BookNotesDrawerProps {
  open: boolean;
  bookTitle: string;
  currentChapterIndex: number;
  currentChapterTitle: string;
  currentLocator: string;
  notes: NoteItem[];
  annotations: AnnotationItem[];
  anchoredAnnotationIds: Set<string>;
  isTextBook: boolean;
  onClose: () => void;
  onCreateNote: (data: { title: string; content: string; chapterIndex: number; locator: string; excerpt?: string }) => Promise<void>;
  onUpdateNote: (id: string, patch: { title?: string; content?: string }) => Promise<void>;
  onDeleteNote: (id: string) => Promise<void>;
  onUpdateAnnotationNote: (id: string, note: string) => Promise<void>;
  onDeleteAnnotation: (id: string) => Promise<void>;
  onJumpToRecord: (record: {
    kind: 'note' | 'annotation';
    chapterIndex: number;
    locator: string;
    annotation?: AnnotationItem;
    excerpt?: string;
  }) => Promise<void> | void;
}

export const BookNotesDrawer: React.FC<BookNotesDrawerProps> = ({
  open,
  bookTitle,
  currentChapterIndex,
  currentChapterTitle,
  currentLocator,
  notes,
  annotations,
  anchoredAnnotationIds,
  isTextBook,
  onClose,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
  onUpdateAnnotationNote,
  onDeleteAnnotation,
  onJumpToRecord,
}) => {
  const [filter, setFilter] = useState<BookNoteFilter>('all');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'chapter' | 'recent'>('chapter');

  // Standalone new note creation
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newContent, setNewContent] = useState('');
  const [submittingNew, setSubmittingNew] = useState(false);

  // Inline editing state (works for both standalone notes & annotation notes)
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editContent, setEditContent] = useState('');

  const stats = useMemo(() => {
    const highlightCount = annotations.filter((a) => normalizeAnnotationStyle(a.style) === 'highlight').length;
    const markCount = annotations.length - highlightCount;
    const chapterSet = new Set<number>();
    notes.forEach((n) => chapterSet.add(n.chapter_index));
    annotations.forEach((a) => chapterSet.add(a.chapter_index));
    return {
      total: notes.length + annotations.length,
      notesCount: notes.length,
      marksCount: markCount,
      highlightsCount: highlightCount,
      chaptersCount: chapterSet.size,
    };
  }, [annotations, notes]);

  type UnifiedEntry =
    | {
        key: string;
        kind: 'note';
        chapterIndex: number;
        chapterTitle: string;
        locator: string;
        createdAt: string;
        updatedAt: string;
        item: NoteItem;
      }
    | {
        key: string;
        kind: 'annotation';
        styleNorm: 'highlight' | 'underline' | 'wavy' | 'strike';
        chapterIndex: number;
        chapterTitle: string;
        locator: string;
        createdAt: string;
        updatedAt: string;
        item: AnnotationItem;
        unanchored: boolean;
      };

  const entries = useMemo(() => {
    const list: UnifiedEntry[] = [];
    const q = search.trim().toLowerCase();

    for (const n of notes) {
      if (filter !== 'all' && filter !== 'note') continue;
      if (q && !`${n.title} ${n.content} ${n.excerpt}`.toLowerCase().includes(q)) continue;
      list.push({
        key: `note:${n.id}`,
        kind: 'note',
        chapterIndex: n.chapter_index,
        chapterTitle: n.chapter_index === currentChapterIndex && currentChapterTitle ? currentChapterTitle : `第 ${n.chapter_index + 1} 章`,
        locator: n.locator,
        createdAt: n.created_at,
        updatedAt: n.updated_at,
        item: n,
      });
    }

    for (const a of annotations) {
      const styleNorm = normalizeAnnotationStyle(a.style);
      const hasPersonalNote = Boolean(a.note?.trim());
      if (filter !== 'all' && filter !== styleNorm && !(filter === 'note' && hasPersonalNote)) continue;
      if (q && !`${a.selected_text} ${a.note} ${a.chapter_title ?? ''}`.toLowerCase().includes(q)) continue;
      // Detect unanchored state cleanly for active text chapter
      const isCurrentTxtChapter = isTextBook && a.chapter_index === currentChapterIndex;
      const unanchored = isCurrentTxtChapter ? !anchoredAnnotationIds.has(a.id) : !a.selected_text?.trim();
      list.push({
        key: `ann:${a.id}`,
        kind: 'annotation',
        styleNorm,
        chapterIndex: a.chapter_index,
        chapterTitle: a.chapter_title || (a.chapter_index === currentChapterIndex && currentChapterTitle ? currentChapterTitle : `第 ${a.chapter_index + 1} 章`),
        locator: a.locator,
        createdAt: a.created_at,
        updatedAt: a.updated_at,
        item: a,
        unanchored,
      });
    }

    list.sort((a, b) => {
      if (sortBy === 'chapter') {
        if (a.chapterIndex !== b.chapterIndex) return a.chapterIndex - b.chapterIndex;
        return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
      }
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
    return list;
  }, [anchoredAnnotationIds, annotations, currentChapterIndex, currentChapterTitle, filter, isTextBook, notes, search, sortBy]);

  if (!open) return null;

  const handleCreate = async () => {
    if (!newContent.trim()) return;
    setSubmittingNew(true);
    try {
      await onCreateNote({
        title: newTitle.trim() || `${currentChapterTitle || `第 ${currentChapterIndex + 1} 章`} 笔记`,
        content: newContent.trim(),
        chapterIndex: currentChapterIndex,
        locator: currentLocator,
      });
      setNewTitle('');
      setNewContent('');
      setCreating(false);
    } finally {
      setSubmittingNew(false);
    }
  };

  const filterTabs: Array<{ id: BookNoteFilter; label: string }> = [
    { id: 'all', label: '全部' },
    { id: 'note', label: '个人笔记' },
    { id: 'underline', label: '下划线' },
    { id: 'wavy', label: '波浪线' },
    { id: 'strike', label: '删除线' },
    { id: 'highlight', label: '荧光笔' },
  ];

  return (
    <aside
      data-testid="book-notes-drawer"
      style={{
        backgroundColor: READER_CHROME_PALETTE.bg,
        borderColor: READER_CHROME_PALETTE.border,
        color: READER_CHROME_PALETTE.text,
        top: 'calc(3.5rem + var(--ma-fs-top, 0px))',
      }}
      className="fixed bottom-12 right-0 z-40 w-[380px] max-w-[92vw] border-l flex flex-col shadow-2xl"
    >
      {/* Header */}
      <div
        style={{ borderColor: READER_CHROME_PALETTE.border }}
        className="px-4 py-3 border-b flex items-center justify-between shrink-0"
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <NotebookPen className="w-4 h-4 text-[var(--gold-primary)] shrink-0" />
            <span className="text-sm font-medium text-[var(--gold-highlight)]">本书笔记</span>
          </div>
          <div className="text-[11px] text-[var(--text-secondary)] truncate mt-0.5">{bookTitle}</div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setCreating((v) => !v)}
            className="px-2 py-1 text-[11px] border border-[var(--gold-primary)]/45 text-[var(--gold-highlight)] hover:bg-[var(--gold-primary)]/15 flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3 h-3" /> 新建本章笔记
          </button>
          <button type="button" onClick={onClose} title="关闭" className="p-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Compact Stats Bar */}
      <div
        style={{ borderColor: READER_CHROME_PALETTE.border }}
        className="px-4 py-2 border-b grid grid-cols-4 gap-2 text-center text-[11px] bg-[#141313] shrink-0"
      >
        <div>
          <div className="font-mono-archive text-[var(--gold-highlight)] text-xs">{stats.total}</div>
          <div className="text-[10px] text-[var(--text-secondary)]">笔记/标注</div>
        </div>
        <div>
          <div className="font-mono-archive text-[var(--text-primary)] text-xs">{stats.notesCount}</div>
          <div className="text-[10px] text-[var(--text-secondary)]">个人笔记</div>
        </div>
        <div>
          <div className="font-mono-archive text-[var(--text-primary)] text-xs">{stats.marksCount}</div>
          <div className="text-[10px] text-[var(--text-secondary)]">文本批注</div>
        </div>
        <div>
          <div className="font-mono-archive text-[var(--text-primary)] text-xs">{stats.highlightsCount}</div>
          <div className="text-[10px] text-[var(--text-secondary)]">荧光高亮 ({stats.chaptersCount}章)</div>
        </div>
      </div>

      {/* Standalone New Note Composer */}
      {creating && (
        <div
          style={{ borderColor: READER_CHROME_PALETTE.border }}
          className="px-4 py-3 border-b bg-[#181717] space-y-2 shrink-0"
        >
          <input
            type="text"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder={`标题（默认：${currentChapterTitle || `第 ${currentChapterIndex + 1} 章`} 笔记）`}
            className="w-full px-2.5 py-1.5 text-xs bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)] outline-none focus:border-[var(--gold-primary)]"
          />
          <textarea
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
            rows={3}
            placeholder="记录本章感想、设定梳理或人物线索…"
            className="w-full px-2.5 py-1.5 text-xs bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)] outline-none focus:border-[var(--gold-primary)]"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setCreating(false);
                setNewTitle('');
                setNewContent('');
              }}
              className="px-2.5 py-1 text-xs border border-[var(--border-subtle)] text-[var(--text-secondary)] cursor-pointer"
            >
              取消
            </button>
            <button
              type="button"
              disabled={submittingNew || !newContent.trim()}
              onClick={() => void handleCreate()}
              className="px-3 py-1 text-xs bg-[var(--gold-primary)] text-[#0B0B0C] font-medium disabled:opacity-45 cursor-pointer"
            >
              {submittingNew ? '保存中...' : '保存笔记'}
            </button>
          </div>
        </div>
      )}

      {/* Search & Filters */}
      <div
        style={{ borderColor: READER_CHROME_PALETTE.border }}
        className="px-4 py-2.5 border-b space-y-2 shrink-0"
      >
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-[var(--text-secondary)] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索原文摘录或笔记..."
              className="w-full pl-8 pr-2.5 py-1.5 text-xs bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)] outline-none focus:border-[var(--gold-primary)]"
            />
          </div>
          <button
            type="button"
            onClick={() => setSortBy((s) => (s === 'chapter' ? 'recent' : 'chapter'))}
            className="px-2 py-1.5 text-[11px] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--gold-highlight)] whitespace-nowrap cursor-pointer"
          >
            {sortBy === 'chapter' ? '按章节' : '按最近'}
          </button>
        </div>

        <div className="flex flex-wrap gap-1">
          {filterTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setFilter(t.id)}
              className={`px-2 py-0.5 text-[11px] border cursor-pointer transition-colors ${
                filter === t.id
                  ? 'border-[var(--gold-primary)] bg-[var(--gold-primary)]/20 text-[var(--gold-highlight)]'
                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Entries List */}
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
        {entries.length === 0 ? (
          <div className="py-12 text-center space-y-2">
            <Highlighter className="w-6 h-6 text-[var(--text-secondary)]/50 mx-auto" />
            <p className="text-xs text-[var(--text-secondary)]">
              {stats.total === 0 ? '本书尚无任何笔记或文本批注' : '没有符合当前筛选条件的记录'}
            </p>
            <p className="text-[11px] text-[var(--text-secondary)]/70">
              可在阅读正文中划选文字添加荧光笔/线型批注，或点击右上角新建本章笔记
            </p>
          </div>
        ) : (
          entries.map((entry, idx) => {
            const showChapterHeader =
              sortBy === 'chapter' && (idx === 0 || entries[idx - 1].chapterIndex !== entry.chapterIndex);
            const isEditing = editingKey === entry.key;

            return (
              <React.Fragment key={entry.key}>
                {showChapterHeader && (
                  <div className="pt-1 pb-0.5 border-b border-[var(--border-subtle)] text-[11px] font-mono-archive text-[var(--gold-primary)] flex items-center justify-between">
                    <span className="truncate">{entry.chapterTitle}</span>
                    <span className="opacity-70">CH.{entry.chapterIndex + 1}</span>
                  </div>
                )}

                {entry.kind === 'note' ? (
                  <div className="p-2.5 bg-[#181717] border border-[var(--border-subtle)] space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="px-1.5 py-0.5 text-[10px] bg-[var(--gold-primary)]/20 text-[var(--gold-highlight)] border border-[var(--gold-primary)]/40">
                            {entry.item.source === 'ai' ? 'AI 笔记' : '个人笔记'}
                          </span>
                          <span className="text-xs font-medium text-[var(--text-primary)] truncate">
                            {entry.item.title || '无标题笔记'}
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingKey(entry.key);
                            setEditTitle(entry.item.title);
                            setEditContent(entry.item.content);
                          }}
                          title="编辑"
                          className="p-1 text-[var(--text-secondary)] hover:text-[var(--gold-highlight)] cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteNote(entry.item.id)}
                          title="删除"
                          className="p-1 text-[var(--text-secondary)] hover:text-red-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {entry.item.excerpt && (
                      <blockquote className="text-[11px] text-[var(--text-secondary)] border-l-2 border-[var(--gold-primary)]/50 pl-2 italic line-clamp-2">
                        {entry.item.excerpt}
                      </blockquote>
                    )}

                    {isEditing ? (
                      <div className="space-y-1.5 pt-1">
                        <input
                          type="text"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          className="w-full px-2 py-1 text-xs bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
                        />
                        <textarea
                          value={editContent}
                          onChange={(e) => setEditContent(e.target.value)}
                          rows={3}
                          className="w-full px-2 py-1 text-xs bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
                        />
                        <div className="flex justify-end gap-1.5">
                          <button type="button" onClick={() => setEditingKey(null)} className="px-2 py-0.5 text-[11px] border border-[var(--border-subtle)] cursor-pointer">
                            取消
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await onUpdateNote(entry.item.id, { title: editTitle, content: editContent });
                              setEditingKey(null);
                            }}
                            className="px-2 py-0.5 text-[11px] bg-[var(--gold-primary)] text-[#0B0B0C] flex items-center gap-1 cursor-pointer"
                          >
                            <Check className="w-3 h-3" /> 保存
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-[var(--text-primary)]/90 whitespace-pre-wrap leading-relaxed">
                        {entry.item.content}
                      </p>
                    )}

                    <div className="flex items-center justify-between pt-1 text-[10px] text-[var(--text-secondary)]">
                      <span className="font-mono-archive">
                        {entry.chapterTitle} · {new Date(entry.updatedAt).toLocaleString()}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void onJumpToRecord({
                            kind: 'note',
                            chapterIndex: entry.chapterIndex,
                            locator: entry.locator,
                            excerpt: entry.item.excerpt,
                          })
                        }
                        className="text-[var(--gold-primary)] hover:text-[var(--gold-highlight)] flex items-center gap-0.5 cursor-pointer"
                      >
                        跳转原文 <ArrowUpRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="p-2.5 bg-[#181717] border border-[var(--border-subtle)] space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span
                          style={{
                            backgroundColor: resolveAnnotationHexColor(entry.item.color),
                          }}
                          className="w-2.5 h-2.5 shrink-0 border border-white/25"
                        />
                        <span className="text-[11px] text-[var(--gold-highlight)]">
                          {styleLabel(entry.item.style)}
                        </span>
                        {entry.unanchored && (
                          <span
                            title="正文排版变动或节选不在当前可定位范围内"
                            className="px-1 py-0.5 text-[10px] bg-amber-500/15 text-amber-300 border border-amber-500/35 flex items-center gap-0.5"
                          >
                            <AlertTriangle className="w-2.5 h-2.5" /> 定位异常
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingKey(entry.key);
                            setEditContent(entry.item.note || '');
                          }}
                          title="编辑批注备注"
                          className="p-1 text-[var(--text-secondary)] hover:text-[var(--gold-highlight)] cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void onDeleteAnnotation(entry.item.id)}
                          title="删除批注"
                          className="p-1 text-[var(--text-secondary)] hover:text-red-400 cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() =>
                        void onJumpToRecord({
                          kind: 'annotation',
                          chapterIndex: entry.chapterIndex,
                          locator: entry.locator,
                          annotation: entry.item,
                        })
                      }
                      className="text-left w-full text-xs text-[var(--text-primary)] leading-relaxed hover:text-[var(--gold-highlight)] cursor-pointer"
                    >
                      <span
                        style={{
                          borderLeft: `2px solid ${resolveAnnotationHexColor(entry.item.color)}`,
                          paddingLeft: '8px',
                          display: 'block',
                        }}
                      >
                        {entry.item.selected_text}
                      </span>
                    </button>

                    {isEditing ? (
                      <div className="space-y-1.5 pt-1">
                        <textarea
                          value={editContent}
                          onChange={(e) => setEditContent(e.target.value)}
                          rows={2}
                          placeholder="为这条原文标记补充笔记..."
                          className="w-full px-2 py-1 text-xs bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
                        />
                        <div className="flex justify-end gap-1.5">
                          <button type="button" onClick={() => setEditingKey(null)} className="px-2 py-0.5 text-[11px] border border-[var(--border-subtle)] cursor-pointer">
                            取消
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await onUpdateAnnotationNote(entry.item.id, editContent);
                              setEditingKey(null);
                            }}
                            className="px-2 py-0.5 text-[11px] bg-[var(--gold-primary)] text-[#0B0B0C] flex items-center gap-1 cursor-pointer"
                          >
                            <Check className="w-3 h-3" /> 保存
                          </button>
                        </div>
                      </div>
                    ) : (
                      entry.item.note && (
                        <p className="text-[11px] text-[var(--text-secondary)] bg-[#141313] px-2 py-1 border border-[var(--border-subtle)] whitespace-pre-wrap">
                          {entry.item.note}
                        </p>
                      )
                    )}

                    <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)]">
                      <span className="font-mono-archive">
                        {entry.chapterTitle} · {new Date(entry.createdAt).toLocaleString()}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          void onJumpToRecord({
                            kind: 'annotation',
                            chapterIndex: entry.chapterIndex,
                            locator: entry.locator,
                            annotation: entry.item,
                          })
                        }
                        className="text-[var(--gold-primary)] hover:text-[var(--gold-highlight)] flex items-center gap-0.5 cursor-pointer"
                      >
                        跳转原文 <ArrowUpRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                )}
              </React.Fragment>
            );
          })
        )}
      </div>
    </aside>
  );
};
