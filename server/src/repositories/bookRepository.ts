import type Database from 'better-sqlite3';
import { nowIso, uuid } from '../utils/fs.js';

export interface BookRow {
  id: string;
  archive_no: string;
  title: string;
  author: string;
  description: string;
  language: string;
  format: string;
  file_path: string;
  file_name: string;
  file_size: number;
  sha256: string;
  cover_path: string | null;
  cover_is_virtual: number;
  encoding: string | null;
  chapter_count: number;
  word_count: number;
  page_count: number;
  category_id: string | null;
  is_favorite: number;
  is_demo: number;
  demo_key: string | null;
  imported_at: string;
  updated_at: string;
  last_read_at: string | null;
  deleted_at: string | null;
}

export interface BookDto extends BookRow {
  category_name: string | null;
  progress: number;
  locator: string;
  chapter_index: number;
  chapter_title: string;
  page_number: number;
  total_pages: number;
  has_started: number;
  completed_at: string | null;
  read_count: number;
  tags: string[];
  shelves: string[];
}

export interface ListBooksFilter {
  q?: string;
  shelfId?: string;
  categoryId?: string;
  tag?: string;
  format?: string;
  favorite?: boolean;
  progressFilter?: 'all' | 'unread' | 'reading' | 'finished';
  sort?: 'recent' | 'title' | 'author' | 'imported' | 'progress' | 'archive_no';
  order?: 'asc' | 'desc';
  trash?: boolean;
}

export class BookRepository {
  constructor(private readonly getDb: () => Database.Database) {}

  private get db(): Database.Database {
    return this.getDb();
  }

  allocateArchiveNo(): string {
    const rows = this.db
      .prepare("SELECT archive_no FROM books WHERE archive_no LIKE 'MA-%'")
      .all() as Array<{ archive_no: string }>;
    let max = 0;
    for (const r of rows) {
      const m = r.archive_no.match(/^MA-(\d+)$/);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return `MA-${String(max + 1).padStart(5, '0')}`;
  }

  findBySha256(sha256: string): BookRow | undefined {
    return this.db.prepare('SELECT * FROM books WHERE sha256 = ?').get(sha256) as BookRow | undefined;
  }

  findByDemoKey(demoKey: string): BookRow | undefined {
    return this.db.prepare('SELECT * FROM books WHERE demo_key = ?').get(demoKey) as BookRow | undefined;
  }

  findById(id: string): BookDto | undefined {
    const row = this.db
      .prepare(`
        SELECT b.*,
               c.name AS category_name,
               COALESCE(rp.percentage, 0) AS progress,
               COALESCE(rp.locator, '') AS locator,
               COALESCE(rp.chapter_index, 0) AS chapter_index,
               COALESCE(rp.chapter_title, '') AS chapter_title,
               COALESCE(rp.page_number, 0) AS page_number,
               COALESCE(rp.total_pages, 0) AS total_pages,
               COALESCE(rp.has_started, 0) AS has_started,
               rp.completed_at AS completed_at,
               COALESCE(rp.read_count, 0) AS read_count
        FROM books b
        LEFT JOIN categories c ON c.id = b.category_id
        LEFT JOIN reading_progress rp ON rp.book_id = b.id
        WHERE b.id = ?
      `)
      .get(id) as Omit<BookDto, 'tags' | 'shelves'> | undefined;
    if (!row) return undefined;
    const tags = (
      this.db
        .prepare('SELECT t.name FROM tags t JOIN book_tags bt ON bt.tag_id = t.id WHERE bt.book_id = ? ORDER BY t.name')
        .all(id) as Array<{ name: string }>
    ).map((r) => r.name);
    const shelves = (
      this.db
        .prepare('SELECT shelf_id FROM shelf_books WHERE book_id = ?')
        .all(id) as Array<{ shelf_id: string }>
    ).map((r) => r.shelf_id);
    return { ...row, tags, shelves };
  }

  list(filter: ListBooksFilter = {}): BookDto[] {
    const where: string[] = [];
    const params: unknown[] = [];

    if (filter.trash) {
      where.push('b.deleted_at IS NOT NULL');
    } else {
      where.push('b.deleted_at IS NULL');
    }

    if (filter.q && filter.q.trim()) {
      const like = `%${filter.q.trim()}%`;
      where.push('(b.title LIKE ? OR b.author LIKE ? OR b.archive_no LIKE ? OR b.description LIKE ?)');
      params.push(like, like, like, like);
    }

    if (filter.categoryId) {
      where.push('b.category_id = ?');
      params.push(filter.categoryId);
    }

    if (filter.format) {
      where.push('b.format = ?');
      params.push(filter.format.toLowerCase());
    }

    if (filter.favorite) {
      where.push('b.is_favorite = 1');
    }

    if (filter.shelfId && filter.shelfId !== 'shelf-all') {
      if (filter.shelfId === 'shelf-recent') {
        where.push('(b.last_read_at IS NOT NULL OR COALESCE(rp.percentage, 0) > 0)');
      } else if (filter.shelfId === 'shelf-favorites') {
        where.push('b.is_favorite = 1');
      } else if (filter.shelfId === 'shelf-to-read') {
        where.push('COALESCE(rp.percentage, 0) = 0');
      } else if (filter.shelfId === 'shelf-literature') {
        where.push("(b.category_id = 'cat-literature' OR EXISTS (SELECT 1 FROM shelf_books sb WHERE sb.book_id = b.id AND sb.shelf_id = ?))");
        params.push(filter.shelfId);
      } else if (filter.shelfId === 'shelf-tech') {
        where.push("(b.category_id = 'cat-tech' OR EXISTS (SELECT 1 FROM shelf_books sb WHERE sb.book_id = b.id AND sb.shelf_id = ?))");
        params.push(filter.shelfId);
      } else if (filter.shelfId === 'shelf-history') {
        where.push("(b.category_id = 'cat-history' OR EXISTS (SELECT 1 FROM shelf_books sb WHERE sb.book_id = b.id AND sb.shelf_id = ?))");
        params.push(filter.shelfId);
      } else {
        where.push('EXISTS (SELECT 1 FROM shelf_books sb WHERE sb.book_id = b.id AND sb.shelf_id = ?)');
        params.push(filter.shelfId);
      }
    }

    if (filter.tag && filter.tag.trim()) {
      where.push(
        'EXISTS (SELECT 1 FROM book_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.book_id = b.id AND t.name = ?)',
      );
      params.push(filter.tag.trim());
    }

    if (filter.progressFilter === 'unread') where.push('COALESCE(rp.percentage, 0) = 0');
    else if (filter.progressFilter === 'reading')
      where.push('COALESCE(rp.percentage, 0) > 0 AND COALESCE(rp.percentage, 0) < 99.5');
    else if (filter.progressFilter === 'finished') where.push('COALESCE(rp.percentage, 0) >= 99.5');

    const dir = filter.order === 'asc' ? 'ASC' : 'DESC';
    let orderBy = `COALESCE(b.last_read_at, b.imported_at) ${dir}, b.archive_no ASC`;
    switch (filter.sort) {
      case 'title':
        orderBy = `b.title COLLATE NOCASE ${filter.order === 'desc' ? 'DESC' : 'ASC'}`;
        break;
      case 'author':
        orderBy = `b.author COLLATE NOCASE ${filter.order === 'desc' ? 'DESC' : 'ASC'}`;
        break;
      case 'imported':
        orderBy = `b.imported_at ${dir}`;
        break;
      case 'progress':
        orderBy = `COALESCE(rp.percentage, 0) ${dir}, b.imported_at DESC`;
        break;
      case 'archive_no':
        orderBy = `b.archive_no ${filter.order === 'desc' ? 'DESC' : 'ASC'}`;
        break;
      case 'recent':
      default:
        orderBy = `CASE WHEN b.last_read_at IS NULL THEN 1 ELSE 0 END ASC, b.last_read_at DESC, b.imported_at DESC`;
        break;
    }

    const rows = this.db
      .prepare(`
        SELECT b.*,
               c.name AS category_name,
               COALESCE(rp.percentage, 0) AS progress,
               COALESCE(rp.locator, '') AS locator,
               COALESCE(rp.chapter_index, 0) AS chapter_index,
               COALESCE(rp.chapter_title, '') AS chapter_title,
               COALESCE(rp.page_number, 0) AS page_number,
               COALESCE(rp.total_pages, 0) AS total_pages,
               COALESCE(rp.has_started, 0) AS has_started,
               rp.completed_at AS completed_at,
               COALESCE(rp.read_count, 0) AS read_count
        FROM books b
        LEFT JOIN categories c ON c.id = b.category_id
        LEFT JOIN reading_progress rp ON rp.book_id = b.id
        WHERE ${where.join(' AND ')}
        ORDER BY ${orderBy}
      `)
      .all(...params) as Array<Omit<BookDto, 'tags' | 'shelves'>>;

    if (rows.length === 0) return [];

    const allTagRows = this.db
      .prepare('SELECT bt.book_id, t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id')
      .all() as Array<{ book_id: string; name: string }>;
    const tagMap = new Map<string, string[]>();
    for (const r of allTagRows) {
      const arr = tagMap.get(r.book_id) ?? [];
      arr.push(r.name);
      tagMap.set(r.book_id, arr);
    }

    const allShelfRows = this.db
      .prepare('SELECT book_id, shelf_id FROM shelf_books')
      .all() as Array<{ book_id: string; shelf_id: string }>;
    const shelfMap = new Map<string, string[]>();
    for (const r of allShelfRows) {
      const arr = shelfMap.get(r.book_id) ?? [];
      arr.push(r.shelf_id);
      shelfMap.set(r.book_id, arr);
    }

    return rows.map((r) => ({
      ...r,
      tags: tagMap.get(r.id) ?? [],
      shelves: shelfMap.get(r.id) ?? [],
    }));
  }

  insert(book: Omit<BookRow, 'updated_at'>): void {
    const ts = book.imported_at || nowIso();
    this.db
      .prepare(`
        INSERT INTO books (
          id, archive_no, title, author, description, language, format,
          file_path, file_name, file_size, sha256, cover_path, cover_is_virtual,
          encoding, chapter_count, word_count, page_count, category_id,
          is_favorite, is_demo, demo_key, imported_at, updated_at, last_read_at, deleted_at
        ) VALUES (
          @id, @archive_no, @title, @author, @description, @language, @format,
          @file_path, @file_name, @file_size, @sha256, @cover_path, @cover_is_virtual,
          @encoding, @chapter_count, @word_count, @page_count, @category_id,
          @is_favorite, @is_demo, @demo_key, @imported_at, @updated_at, @last_read_at, @deleted_at
        )
      `)
      .run({ ...book, updated_at: ts });
  }

  updateMetadata(
    id: string,
    patch: {
      title?: string;
      author?: string;
      description?: string;
      language?: string;
      category_id?: string | null;
      is_favorite?: boolean;
      tags?: string[];
    },
  ): BookDto | undefined {
    const tx = this.db.transaction(() => {
      const fields: string[] = ['updated_at = ?'];
      const vals: unknown[] = [nowIso()];

      if (patch.title !== undefined) {
        fields.push('title = ?');
        vals.push(patch.title.trim() || '未命名藏书');
      }
      if (patch.author !== undefined) {
        fields.push('author = ?');
        vals.push(patch.author.trim() || '佚名');
      }
      if (patch.description !== undefined) {
        fields.push('description = ?');
        vals.push(patch.description);
      }
      if (patch.language !== undefined) {
        fields.push('language = ?');
        vals.push(patch.language);
      }
      if (patch.category_id !== undefined) {
        fields.push('category_id = ?');
        vals.push(patch.category_id || null);
      }
      if (patch.is_favorite !== undefined) {
        fields.push('is_favorite = ?');
        vals.push(patch.is_favorite ? 1 : 0);
      }

      vals.push(id);
      this.db.prepare(`UPDATE books SET ${fields.join(', ')} WHERE id = ?`).run(...vals);

      if (patch.tags !== undefined) {
        this.db.prepare('DELETE FROM book_tags WHERE book_id = ?').run(id);
        const cleanTags = Array.from(new Set(patch.tags.map((t) => t.trim()).filter(Boolean)));
        for (const tName of cleanTags) {
          let tagRow = this.db.prepare('SELECT id FROM tags WHERE name = ?').get(tName) as { id: string } | undefined;
          if (!tagRow) {
            const tid = uuid();
            this.db.prepare('INSERT INTO tags (id, name, created_at) VALUES (?, ?, ?)').run(tid, tName, nowIso());
            tagRow = { id: tid };
          }
          this.db.prepare('INSERT OR IGNORE INTO book_tags (book_id, tag_id) VALUES (?, ?)').run(id, tagRow.id);
        }
      }
    });
    tx();
    return this.findById(id);
  }

  updateCover(id: string, coverRelPath: string, isVirtual: boolean): void {
    this.db
      .prepare('UPDATE books SET cover_path = ?, cover_is_virtual = ?, updated_at = ? WHERE id = ?')
      .run(coverRelPath, isVirtual ? 1 : 0, nowIso(), id);
  }

  updateProgress(
    id: string,
    data: { percentage: number; locator: string; chapterIndex: number; chapterTitle: string; pageNumber?: number; totalPages?: number },
  ): void {
    const ts = nowIso();
    const rawPct = Number(data.percentage);
    const pct = Number.isFinite(rawPct) ? Math.max(0, Math.min(100, rawPct)) : 0;
    const locator = String(data.locator || '').trim();
    const chapterIndex = Math.max(0, Number(data.chapterIndex) || 0);
    const chapterTitle = String(data.chapterTitle || '');
    const pageNumber = Math.max(0, Number(data.pageNumber) || 0);
    const totalPages = Math.max(0, Number(data.totalPages) || 0);

    const hasMoved = pct > 0.05 || chapterIndex > 0 || pageNumber > 1;
    const nowCompleted = pct >= 99.5 || (totalPages > 1 && pageNumber >= totalPages && pct >= 98);

    const tx = this.db.transaction(() => {
      const existing = this.db
        .prepare('SELECT percentage, has_started, completed_at, read_count FROM reading_progress WHERE book_id = ?')
        .get(id) as
        | { percentage: number; has_started: number; completed_at: string | null; read_count: number }
        | undefined;

      const prevPct = existing?.percentage ?? 0;
      const prevCount = existing?.read_count ?? 0;
      const isExplicitReset = pct <= 0 && !locator && chapterIndex === 0 && pageNumber <= 1;
      const hasStarted = isExplicitReset ? 0 : (hasMoved || (existing?.has_started ?? 0) === 1 ? 1 : 0);

      let completedAt = existing?.completed_at ?? null;
      let readCount = prevCount;
      if (nowCompleted) {
        if (!completedAt || prevPct < 99.5) {
          completedAt = ts;
          readCount = prevCount + 1;
        }
      }

      this.db
        .prepare(`
          INSERT INTO reading_progress (
            book_id, percentage, locator, chapter_index, chapter_title,
            page_number, total_pages, has_started, completed_at, read_count, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(book_id) DO UPDATE SET
            percentage = excluded.percentage,
            locator = excluded.locator,
            chapter_index = excluded.chapter_index,
            chapter_title = excluded.chapter_title,
            page_number = excluded.page_number,
            total_pages = excluded.total_pages,
            has_started = excluded.has_started,
            completed_at = excluded.completed_at,
            read_count = excluded.read_count,
            updated_at = excluded.updated_at
        `)
        .run(
          id,
          pct,
          locator,
          chapterIndex,
          chapterTitle,
          pageNumber,
          totalPages,
          hasStarted,
          completedAt,
          readCount,
          ts,
        );

      if (hasMoved || nowCompleted) {
        this.db.prepare('UPDATE books SET last_read_at = ?, updated_at = ? WHERE id = ?').run(ts, ts, id);
      } else {
        this.db.prepare('UPDATE books SET updated_at = ? WHERE id = ?').run(ts, id);
      }
    });
    tx();
  }

  moveToTrash(id: string): void {
    const ts = nowIso();
    this.db.prepare('UPDATE books SET deleted_at = ?, updated_at = ? WHERE id = ?').run(ts, ts, id);
  }

  restoreFromTrash(id: string): void {
    this.db.prepare('UPDATE books SET deleted_at = NULL, updated_at = ? WHERE id = ?').run(nowIso(), id);
  }

  hardDelete(id: string): void {
    const book = this.db.prepare('SELECT * FROM books WHERE id = ?').get(id) as BookRow | undefined;
    if (!book) return;
    const tx = this.db.transaction(() => {
      this.db
        .prepare(`
          INSERT INTO deleted_books (id, book_id, archive_no, title, author, format, sha256, trash_file_path, deleted_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .run(uuid(), book.id, book.archive_no, book.title, book.author, book.format, book.sha256, book.file_path, nowIso());
      this.db.prepare('DELETE FROM books WHERE id = ?').run(id);
    });
    tx();
  }

  countFilePathRefs(relPath: string): number {
    const r = this.db
      .prepare('SELECT COUNT(*) AS c FROM books WHERE file_path = ? OR cover_path = ?')
      .get(relPath, relPath) as { c: number };
    return r.c;
  }
}
