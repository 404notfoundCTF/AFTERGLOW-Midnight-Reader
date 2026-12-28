import type Database from 'better-sqlite3';
import { nowIso, uuid } from '../utils/fs.js';

export interface ShelfRow {
  id: string;
  name: string;
  slug: string;
  description: string;
  is_system: number;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export class ShelfRepository {
  constructor(private readonly getDb: () => Database.Database) {}
  private get db(): Database.Database {
    return this.getDb();
  }

  listShelves(): Array<ShelfRow & { book_count: number }> {
    const shelves = this.db.prepare('SELECT * FROM shelves ORDER BY is_system DESC, sort_order ASC, created_at ASC').all() as ShelfRow[];
    const total = (this.db.prepare('SELECT COUNT(*) AS c FROM books WHERE deleted_at IS NULL').get() as { c: number }).c;
    const recent = (
      this.db
        .prepare(
          'SELECT COUNT(*) AS c FROM books b LEFT JOIN reading_progress rp ON rp.book_id = b.id WHERE b.deleted_at IS NULL AND (b.last_read_at IS NOT NULL OR COALESCE(rp.percentage, 0) > 0)',
        )
        .get() as { c: number }
    ).c;
    const favs = (this.db.prepare('SELECT COUNT(*) AS c FROM books WHERE deleted_at IS NULL AND is_favorite = 1').get() as { c: number }).c;
    const toRead = (
      this.db
        .prepare(
          'SELECT COUNT(*) AS c FROM books b LEFT JOIN reading_progress rp ON rp.book_id = b.id WHERE b.deleted_at IS NULL AND COALESCE(rp.percentage, 0) = 0',
        )
        .get() as { c: number }
    ).c;

    return shelves.map((s) => {
      let book_count = 0;
      if (s.id === 'shelf-all') book_count = total;
      else if (s.id === 'shelf-recent') book_count = recent;
      else if (s.id === 'shelf-favorites') book_count = favs;
      else if (s.id === 'shelf-to-read') book_count = toRead;
      else if (s.id === 'shelf-literature') {
        book_count = (
          this.db
            .prepare(
              "SELECT COUNT(*) AS c FROM books WHERE deleted_at IS NULL AND (category_id = 'cat-literature' OR id IN (SELECT book_id FROM shelf_books WHERE shelf_id = ?))",
            )
            .get(s.id) as { c: number }
        ).c;
      } else if (s.id === 'shelf-tech') {
        book_count = (
          this.db
            .prepare(
              "SELECT COUNT(*) AS c FROM books WHERE deleted_at IS NULL AND (category_id = 'cat-tech' OR id IN (SELECT book_id FROM shelf_books WHERE shelf_id = ?))",
            )
            .get(s.id) as { c: number }
        ).c;
      } else if (s.id === 'shelf-history') {
        book_count = (
          this.db
            .prepare(
              "SELECT COUNT(*) AS c FROM books WHERE deleted_at IS NULL AND (category_id = 'cat-history' OR id IN (SELECT book_id FROM shelf_books WHERE shelf_id = ?))",
            )
            .get(s.id) as { c: number }
        ).c;
      } else {
        book_count = (
          this.db
            .prepare(
              'SELECT COUNT(*) AS c FROM shelf_books sb JOIN books b ON b.id = sb.book_id WHERE sb.shelf_id = ? AND b.deleted_at IS NULL',
            )
            .get(s.id) as { c: number }
        ).c;
      }
      return { ...s, book_count };
    });
  }

  createShelf(name: string, description = ''): ShelfRow {
    const id = `shelf-${uuid().slice(0, 8)}`;
    const slug = `${id}`;
    const ts = nowIso();
    const maxOrder = (this.db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM shelves').get() as { m: number }).m;
    this.db
      .prepare('INSERT INTO shelves (id, name, slug, description, is_system, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)')
      .run(id, name.trim(), slug, description.trim(), maxOrder + 1, ts, ts);
    return this.db.prepare('SELECT * FROM shelves WHERE id = ?').get(id) as ShelfRow;
  }

  renameShelf(id: string, name: string, description?: string): ShelfRow | undefined {
    const ts = nowIso();
    if (description !== undefined) {
      this.db.prepare('UPDATE shelves SET name = ?, description = ?, updated_at = ? WHERE id = ?').run(name.trim(), description.trim(), ts, id);
    } else {
      this.db.prepare('UPDATE shelves SET name = ?, updated_at = ? WHERE id = ?').run(name.trim(), ts, id);
    }
    return this.db.prepare('SELECT * FROM shelves WHERE id = ?').get(id) as ShelfRow | undefined;
  }

  deleteShelf(id: string): boolean {
    const row = this.db.prepare('SELECT is_system FROM shelves WHERE id = ?').get(id) as { is_system: number } | undefined;
    if (!row || row.is_system === 1) return false;
    this.db.prepare('DELETE FROM shelves WHERE id = ?').run(id);
    return true;
  }

  addBookToShelf(shelfId: string, bookId: string): void {
    const maxPos = (
      this.db.prepare('SELECT COALESCE(MAX(position), 0) AS m FROM shelf_books WHERE shelf_id = ?').get(shelfId) as { m: number }
    ).m;
    this.db
      .prepare('INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, position, added_at) VALUES (?, ?, ?, ?)')
      .run(shelfId, bookId, maxPos + 1, nowIso());
  }

  removeBookFromShelf(shelfId: string, bookId: string): void {
    this.db.prepare('DELETE FROM shelf_books WHERE shelf_id = ? AND book_id = ?').run(shelfId, bookId);
  }

  reorderShelfBooks(shelfId: string, orderedBookIds: string[]): void {
    const tx = this.db.transaction(() => {
      const stmt = this.db.prepare('UPDATE shelf_books SET position = ? WHERE shelf_id = ? AND book_id = ?');
      orderedBookIds.forEach((bookId, idx) => stmt.run(idx, shelfId, bookId));
    });
    tx();
  }

  listCategories(): Array<{ id: string; name: string; slug: string; sort_order: number }> {
    return this.db.prepare('SELECT id, name, slug, sort_order FROM categories ORDER BY sort_order ASC, name ASC').all() as Array<{
      id: string;
      name: string;
      slug: string;
      sort_order: number;
    }>;
  }

  listTags(): Array<{ id: string; name: string; count: number }> {
    return this.db
      .prepare(`
        SELECT t.id, t.name, COUNT(bt.book_id) AS count
        FROM tags t
        LEFT JOIN book_tags bt ON bt.tag_id = t.id
        LEFT JOIN books b ON b.id = bt.book_id AND b.deleted_at IS NULL
        GROUP BY t.id
        ORDER BY count DESC, t.name ASC
      `)
      .all() as Array<{ id: string; name: string; count: number }>;
  }
}
