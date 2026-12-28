import type Database from 'better-sqlite3';
import { nowIso, uuid } from '../utils/fs.js';

export interface BookmarkRow {
  id: string;
  book_id: string;
  title: string;
  note: string;
  locator: string;
  chapter_index: number;
  percentage: number;
  excerpt: string;
  created_at: string;
  updated_at: string;
}

export interface AnnotationRow {
  id: string;
  book_id: string;
  style: 'highlight' | 'underline' | 'wavy' | 'strike' | 'strikethrough';
  color: string;
  locator: string;
  chapter_index: number;
  chapter_title: string;
  selected_text: string;
  prefix: string;
  suffix: string;
  start_offset: number | null;
  end_offset: number | null;
  note: string;
  created_at: string;
  updated_at: string;
}

export interface NoteRow {
  id: string;
  book_id: string | null;
  annotation_id: string | null;
  source: 'user' | 'ai' | 'highlight';
  title: string;
  content: string;
  locator: string;
  chapter_index: number;
  excerpt: string;
  created_at: string;
  updated_at: string;
}

export interface DrawingRow {
  id: string;
  book_id: string;
  location_key: string;
  strokes_json: string;
  width: number;
  height: number;
  updated_at: string;
}

export class KnowledgeService {
  constructor(private readonly getDb: () => Database.Database) {}
  private get db(): Database.Database {
    return this.getDb();
  }

  // ── Bookmarks ──────────────────────────────────────────────────
  listBookmarks(bookId?: string): Array<BookmarkRow & { book_title?: string; archive_no?: string }> {
    if (bookId) {
      return this.db
        .prepare(`
          SELECT bm.*, b.title AS book_title, b.archive_no
          FROM bookmarks bm
          JOIN books b ON b.id = bm.book_id
          WHERE bm.book_id = ? AND b.deleted_at IS NULL
          ORDER BY bm.created_at DESC
        `)
        .all(bookId) as Array<BookmarkRow & { book_title?: string; archive_no?: string }>;
    }
    return this.db
      .prepare(`
        SELECT bm.*, b.title AS book_title, b.archive_no
        FROM bookmarks bm
        JOIN books b ON b.id = bm.book_id
        WHERE b.deleted_at IS NULL
        ORDER BY bm.created_at DESC
      `)
      .all() as Array<BookmarkRow & { book_title?: string; archive_no?: string }>;
  }

  createBookmark(data: {
    bookId: string;
    title?: string;
    note?: string;
    locator: string;
    chapterIndex?: number;
    percentage?: number;
    excerpt?: string;
  }): BookmarkRow {
    const id = uuid();
    const ts = nowIso();
    const row: BookmarkRow = {
      id,
      book_id: data.bookId,
      title: (data.title || '书签').trim(),
      note: data.note || '',
      locator: data.locator,
      chapter_index: data.chapterIndex ?? 0,
      percentage: data.percentage ?? 0,
      excerpt: (data.excerpt || '').slice(0, 300),
      created_at: ts,
      updated_at: ts,
    };
    this.db
      .prepare(`
        INSERT INTO bookmarks (id, book_id, title, note, locator, chapter_index, percentage, excerpt, created_at, updated_at)
        VALUES (@id, @book_id, @title, @note, @locator, @chapter_index, @percentage, @excerpt, @created_at, @updated_at)
      `)
      .run(row);
    return row;
  }

  updateBookmark(id: string, patch: { title?: string; note?: string }): BookmarkRow | undefined {
    const ts = nowIso();
    const fields = ['updated_at = ?'];
    const vals: unknown[] = [ts];
    if (patch.title !== undefined) {
      fields.push('title = ?');
      vals.push(patch.title);
    }
    if (patch.note !== undefined) {
      fields.push('note = ?');
      vals.push(patch.note);
    }
    vals.push(id);
    this.db.prepare(`UPDATE bookmarks SET ${fields.join(', ')} WHERE id = ?`).run(...vals);
    return this.db.prepare('SELECT * FROM bookmarks WHERE id = ?').get(id) as BookmarkRow | undefined;
  }

  deleteBookmark(id: string): void {
    this.db.prepare('DELETE FROM bookmarks WHERE id = ?').run(id);
  }

  // ── Annotations ────────────────────────────────────────────────
  listAnnotations(bookId?: string): Array<AnnotationRow & { book_title?: string; archive_no?: string }> {
    if (bookId) {
      return this.db
        .prepare(`
          SELECT a.*, b.title AS book_title, b.archive_no
          FROM annotations a
          JOIN books b ON b.id = a.book_id
          WHERE a.book_id = ? AND b.deleted_at IS NULL
          ORDER BY a.created_at DESC
        `)
        .all(bookId) as Array<AnnotationRow & { book_title?: string; archive_no?: string }>;
    }
    return this.db
      .prepare(`
        SELECT a.*, b.title AS book_title, b.archive_no
        FROM annotations a
        JOIN books b ON b.id = a.book_id
        WHERE b.deleted_at IS NULL
        ORDER BY a.created_at DESC
      `)
      .all() as Array<AnnotationRow & { book_title?: string; archive_no?: string }>;
  }

  createAnnotation(data: {
    bookId: string;
    style?: AnnotationRow['style'];
    color?: string;
    locator: string;
    chapterIndex?: number;
    chapterTitle?: string;
    selectedText: string;
    prefix?: string;
    suffix?: string;
    startOffset?: number | null;
    endOffset?: number | null;
    note?: string;
  }): AnnotationRow {
    const id = uuid();
    const ts = nowIso();
    const normalizedStyle = data.style === 'strikethrough' ? 'strike' : (data.style ?? 'highlight');
    const row: AnnotationRow = {
      id,
      book_id: data.bookId,
      style: normalizedStyle,
      color: (data.color || 'gold').trim(),
      locator: data.locator || `ch:${data.chapterIndex ?? 0}`,
      chapter_index: data.chapterIndex ?? 0,
      chapter_title: (data.chapterTitle || '').trim(),
      selected_text: data.selectedText,
      prefix: data.prefix ?? '',
      suffix: data.suffix ?? '',
      start_offset: typeof data.startOffset === 'number' && Number.isFinite(data.startOffset) ? data.startOffset : null,
      end_offset: typeof data.endOffset === 'number' && Number.isFinite(data.endOffset) ? data.endOffset : null,
      note: data.note ?? '',
      created_at: ts,
      updated_at: ts,
    };
    this.db
      .prepare(`
        INSERT INTO annotations (
          id, book_id, style, color, locator, chapter_index, chapter_title,
          selected_text, prefix, suffix, start_offset, end_offset, note, created_at, updated_at
        )
        VALUES (
          @id, @book_id, @style, @color, @locator, @chapter_index, @chapter_title,
          @selected_text, @prefix, @suffix, @start_offset, @end_offset, @note, @created_at, @updated_at
        )
      `)
      .run(row);
    return row;
  }

  updateAnnotation(
    id: string,
    patch: { style?: string; color?: string; note?: string; chapterTitle?: string; locator?: string },
  ): AnnotationRow | undefined {
    const fields = ['updated_at = ?'];
    const vals: unknown[] = [nowIso()];
    if (patch.style !== undefined) {
      fields.push('style = ?');
      vals.push(patch.style === 'strikethrough' ? 'strike' : patch.style);
    }
    if (patch.color !== undefined) {
      fields.push('color = ?');
      vals.push(patch.color.trim());
    }
    if (patch.note !== undefined) {
      fields.push('note = ?');
      vals.push(patch.note);
    }
    if (patch.chapterTitle !== undefined) {
      fields.push('chapter_title = ?');
      vals.push(patch.chapterTitle);
    }
    if (patch.locator !== undefined) {
      fields.push('locator = ?');
      vals.push(patch.locator);
    }
    vals.push(id);
    this.db.prepare(`UPDATE annotations SET ${fields.join(', ')} WHERE id = ?`).run(...vals);
    return this.db.prepare('SELECT * FROM annotations WHERE id = ?').get(id) as AnnotationRow | undefined;
  }

  deleteAnnotation(id: string): void {
    this.db.prepare('DELETE FROM annotations WHERE id = ?').run(id);
  }

  // ── Notes ──────────────────────────────────────────────────────
  listNotes(filter: { bookId?: string; q?: string; source?: string } = {}): Array<NoteRow & { book_title?: string; archive_no?: string }> {
    const where = ['(n.book_id IS NULL OR b.deleted_at IS NULL)'];
    const params: unknown[] = [];
    if (filter.bookId) {
      where.push('n.book_id = ?');
      params.push(filter.bookId);
    }
    if (filter.source) {
      where.push('n.source = ?');
      params.push(filter.source);
    }
    if (filter.q && filter.q.trim()) {
      const like = `%${filter.q.trim()}%`;
      where.push('(n.title LIKE ? OR n.content LIKE ? OR n.excerpt LIKE ? OR COALESCE(b.title, \'\') LIKE ?)');
      params.push(like, like, like, like);
    }
    return this.db
      .prepare(`
        SELECT n.*, b.title AS book_title, b.archive_no
        FROM notes n
        LEFT JOIN books b ON b.id = n.book_id
        WHERE ${where.join(' AND ')}
        ORDER BY n.updated_at DESC
      `)
      .all(...params) as Array<NoteRow & { book_title?: string; archive_no?: string }>;
  }

  createNote(data: {
    bookId?: string | null;
    annotationId?: string | null;
    source?: NoteRow['source'];
    title?: string;
    content: string;
    locator?: string;
    chapterIndex?: number;
    excerpt?: string;
  }): NoteRow {
    const id = uuid();
    const ts = nowIso();
    const row: NoteRow = {
      id,
      book_id: data.bookId ?? null,
      annotation_id: data.annotationId ?? null,
      source: data.source ?? 'user',
      title: (data.title || '').trim(),
      content: data.content,
      locator: data.locator ?? '',
      chapter_index: data.chapterIndex ?? 0,
      excerpt: data.excerpt ?? '',
      created_at: ts,
      updated_at: ts,
    };
    this.db
      .prepare(`
        INSERT INTO notes (id, book_id, annotation_id, source, title, content, locator, chapter_index, excerpt, created_at, updated_at)
        VALUES (@id, @book_id, @annotation_id, @source, @title, @content, @locator, @chapter_index, @excerpt, @created_at, @updated_at)
      `)
      .run(row);
    return row;
  }

  updateNote(id: string, patch: { title?: string; content?: string }): NoteRow | undefined {
    const fields = ['updated_at = ?'];
    const vals: unknown[] = [nowIso()];
    if (patch.title !== undefined) {
      fields.push('title = ?');
      vals.push(patch.title);
    }
    if (patch.content !== undefined) {
      fields.push('content = ?');
      vals.push(patch.content);
    }
    vals.push(id);
    this.db.prepare(`UPDATE notes SET ${fields.join(', ')} WHERE id = ?`).run(...vals);
    return this.db.prepare('SELECT * FROM notes WHERE id = ?').get(id) as NoteRow | undefined;
  }

  deleteNote(id: string): void {
    this.db.prepare('DELETE FROM notes WHERE id = ?').run(id);
  }

  // ── Canvas Drawings ────────────────────────────────────────────
  getDrawing(bookId: string, locationKey: string): DrawingRow | undefined {
    return this.db
      .prepare('SELECT * FROM drawings WHERE book_id = ? AND location_key = ?')
      .get(bookId, locationKey) as DrawingRow | undefined;
  }

  saveDrawing(data: { bookId: string; locationKey: string; strokesJson: string; width?: number; height?: number }): DrawingRow {
    const id = uuid();
    const ts = nowIso();
    this.db
      .prepare(`
        INSERT INTO drawings (id, book_id, location_key, strokes_json, width, height, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(book_id, location_key) DO UPDATE SET
          strokes_json = excluded.strokes_json,
          width = excluded.width,
          height = excluded.height,
          updated_at = excluded.updated_at
      `)
      .run(id, data.bookId, data.locationKey, data.strokesJson, data.width ?? 800, data.height ?? 1000, ts);
    return this.getDrawing(data.bookId, data.locationKey)!;
  }

  deleteDrawing(bookId: string, locationKey: string): void {
    this.db.prepare('DELETE FROM drawings WHERE book_id = ? AND location_key = ?').run(bookId, locationKey);
  }

  // ── Export Notes Center ────────────────────────────────────────
  exportKnowledge(format: 'md' | 'html' | 'csv' | 'txt', bookId?: string): { filename: string; contentType: string; body: string } {
    const notes = this.listNotes({ bookId });
    const annotations = this.listAnnotations(bookId);
    const bookmarks = this.listBookmarks(bookId);
    const stamp = new Date().toISOString().slice(0, 10);

    if (format === 'csv') {
      const escCsv = (s: string) => `"${String(s ?? '').replace(/"/g, '""')}"`;
      const lines = ['type,book,archive_no,title_or_style,excerpt,content,locator,updated_at'];
      for (const n of notes) {
        lines.push([
          `note:${n.source}`,
          n.book_title ?? '',
          n.archive_no ?? '',
          n.title,
          n.excerpt,
          n.content,
          n.locator,
          n.updated_at,
        ].map(escCsv).join(','));
      }
      for (const a of annotations) {
        lines.push([
          `annotation:${a.style}:${a.color}`,
          a.book_title ?? '',
          a.archive_no ?? '',
          a.style,
          a.selected_text,
          a.note,
          a.locator,
          a.updated_at,
        ].map(escCsv).join(','));
      }
      for (const b of bookmarks) {
        lines.push([
          'bookmark',
          b.book_title ?? '',
          b.archive_no ?? '',
          b.title,
          b.excerpt,
          b.note,
          b.locator,
          b.updated_at,
        ].map(escCsv).join(','));
      }
      return {
        filename: `afterglow-notes-${stamp}.csv`,
        contentType: 'text/csv; charset=utf-8',
        body: '\uFEFF' + lines.join('\r\n'),
      };
    }

    if (format === 'txt') {
      const parts: string[] = [`AFTERGLOW 读书笔记导出 (${stamp})`, '='.repeat(48), ''];
      for (const n of notes) {
        parts.push(`[笔记/${n.source}] ${n.book_title ?? '通用'} — ${n.title || '无标题'}`);
        if (n.excerpt) parts.push(`  摘录: ${n.excerpt}`);
        parts.push(`  内容: ${n.content}`);
        parts.push(`  时间: ${n.updated_at}`, '');
      }
      for (const a of annotations) {
        parts.push(`[批注/${a.style}/${a.color}] ${a.book_title ?? ''}`);
        parts.push(`  原文: ${a.selected_text}`);
        if (a.note) parts.push(`  批注: ${a.note}`);
        parts.push(`  时间: ${a.updated_at}`, '');
      }
      for (const b of bookmarks) {
        parts.push(`[书签] ${b.book_title ?? ''} — ${b.title} (${b.percentage.toFixed(1)}%)`);
        if (b.note) parts.push(`  备注: ${b.note}`);
        parts.push('');
      }
      return {
        filename: `afterglow-notes-${stamp}.txt`,
        contentType: 'text/plain; charset=utf-8',
        body: parts.join('\n'),
      };
    }

    if (format === 'html') {
      const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const itemsHtml = [
        ...notes.map(
          (n) => `<article class="card"><h3>${escHtml(n.book_title ?? '通用笔记')} · ${escHtml(n.title || n.source)}</h3>${n.excerpt ? `<blockquote>${escHtml(n.excerpt)}</blockquote>` : ''}<pre>${escHtml(n.content)}</pre><small>${escHtml(n.updated_at)}</small></article>`,
        ),
        ...annotations.map(
          (a) => `<article class="card"><h3>${escHtml(a.book_title ?? '')} · 批注 (${escHtml(a.style)}/${escHtml(a.color)})</h3><blockquote>${escHtml(a.selected_text)}</blockquote>${a.note ? `<p>${escHtml(a.note)}</p>` : ''}<small>${escHtml(a.updated_at)}</small></article>`,
        ),
        ...bookmarks.map(
          (b) => `<article class="card"><h3>${escHtml(b.book_title ?? '')} · 书签：${escHtml(b.title)}</h3>${b.excerpt ? `<blockquote>${escHtml(b.excerpt)}</blockquote>` : ''}${b.note ? `<p>${escHtml(b.note)}</p>` : ''}<small>${b.percentage.toFixed(1)}% · ${escHtml(b.updated_at)}</small></article>`,
        ),
      ].join('\n');
      const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>AFTERGLOW 笔记导出</title><style>body{background:#0B0B0C;color:#E6E0D6;font-family:Inter,"PingFang SC",sans-serif;max-width:860px;margin:40px auto;padding:0 20px;line-height:1.7}h1{color:#C69A63;border-bottom:1px solid rgba(198,154,99,.25);padding-bottom:12px}.card{background:#181717;border:1px solid rgba(198,154,99,.2);padding:16px 20px;margin:16px 0;border-radius:6px}blockquote{border-left:2px solid #C69A63;margin:8px 0;padding-left:12px;color:#E0BC88}pre{white-space:pre-wrap;font-family:inherit}small{color:#8E8880}</style></head><body><h1>午夜书屋 · 笔记与批注档案 (${stamp})</h1>${itemsHtml || '<p>暂无记录</p>'}</body></html>`;
      return {
        filename: `afterglow-notes-${stamp}.html`,
        contentType: 'text/html; charset=utf-8',
        body: html,
      };
    }

    // Default: Markdown
    const md: string[] = [`# 午夜书屋 · 笔记与批注档案 (${stamp})`, ''];
    if (notes.length) {
      md.push('## 读书笔记', '');
      for (const n of notes) {
        md.push(`### ${n.book_title ?? '通用'} — ${n.title || (n.source === 'ai' ? 'AI 伴读笔记' : 'Markdown 笔记')}`);
        if (n.excerpt) md.push(`> ${n.excerpt.replace(/\n/g, '\n> ')}`, '');
        md.push(n.content, '', `*更新时间：${n.updated_at}*`, '');
      }
    }
    if (annotations.length) {
      md.push('## 原文高亮与批注', '');
      for (const a of annotations) {
        md.push(`- **${a.book_title ?? ''}** [${a.style}/${a.color}]：${a.selected_text}`);
        if (a.note) md.push(`  - 批注：${a.note}`);
      }
      md.push('');
    }
    if (bookmarks.length) {
      md.push('## 书签', '');
      for (const b of bookmarks) {
        md.push(`- **${b.book_title ?? ''}** — ${b.title} (${b.percentage.toFixed(1)}%)${b.note ? `：${b.note}` : ''}`);
      }
      md.push('');
    }
    return {
      filename: `afterglow-notes-${stamp}.md`,
      contentType: 'text/markdown; charset=utf-8',
      body: md.join('\n'),
    };
  }
}
