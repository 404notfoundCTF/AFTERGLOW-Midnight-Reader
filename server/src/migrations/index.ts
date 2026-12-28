import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { ensureDir } from '../utils/fs.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('migrations');

export interface Migration {
  version: number;
  name: string;
  up: (db: Database.Database) => void;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: '001_initial_schema',
    up(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS categories (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          slug TEXT NOT NULL UNIQUE,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS books (
          id TEXT PRIMARY KEY,
          archive_no TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL,
          author TEXT NOT NULL DEFAULT '佚名',
          description TEXT NOT NULL DEFAULT '',
          language TEXT NOT NULL DEFAULT 'zh',
          format TEXT NOT NULL,
          file_path TEXT NOT NULL,
          file_name TEXT NOT NULL,
          file_size INTEGER NOT NULL,
          sha256 TEXT NOT NULL UNIQUE,
          cover_path TEXT,
          cover_is_virtual INTEGER NOT NULL DEFAULT 1,
          encoding TEXT,
          chapter_count INTEGER NOT NULL DEFAULT 0,
          word_count INTEGER NOT NULL DEFAULT 0,
          page_count INTEGER NOT NULL DEFAULT 0,
          category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
          is_favorite INTEGER NOT NULL DEFAULT 0,
          is_demo INTEGER NOT NULL DEFAULT 0,
          demo_key TEXT UNIQUE,
          imported_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          last_read_at TEXT,
          deleted_at TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_books_sha256 ON books(sha256);
        CREATE INDEX IF NOT EXISTS idx_books_archive_no ON books(archive_no);
        CREATE INDEX IF NOT EXISTS idx_books_format ON books(format);
        CREATE INDEX IF NOT EXISTS idx_books_deleted_at ON books(deleted_at);
        CREATE INDEX IF NOT EXISTS idx_books_last_read ON books(last_read_at DESC);
        CREATE INDEX IF NOT EXISTS idx_books_imported ON books(imported_at DESC);

        CREATE TABLE IF NOT EXISTS shelves (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          slug TEXT NOT NULL UNIQUE,
          description TEXT NOT NULL DEFAULT '',
          is_system INTEGER NOT NULL DEFAULT 0,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS shelf_books (
          shelf_id TEXT NOT NULL REFERENCES shelves(id) ON DELETE CASCADE,
          book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          position INTEGER NOT NULL DEFAULT 0,
          added_at TEXT NOT NULL,
          PRIMARY KEY (shelf_id, book_id)
        );
        CREATE INDEX IF NOT EXISTS idx_shelf_books_book ON shelf_books(book_id);

        CREATE TABLE IF NOT EXISTS tags (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS book_tags (
          book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
          PRIMARY KEY (book_id, tag_id)
        );
        CREATE INDEX IF NOT EXISTS idx_book_tags_tag ON book_tags(tag_id);

        CREATE TABLE IF NOT EXISTS reading_progress (
          book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
          percentage REAL NOT NULL DEFAULT 0,
          locator TEXT NOT NULL DEFAULT '',
          chapter_index INTEGER NOT NULL DEFAULT 0,
          chapter_title TEXT NOT NULL DEFAULT '',
          page_number INTEGER NOT NULL DEFAULT 0,
          total_pages INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS bookmarks (
          id TEXT PRIMARY KEY,
          book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          title TEXT NOT NULL DEFAULT '书签',
          note TEXT NOT NULL DEFAULT '',
          locator TEXT NOT NULL,
          chapter_index INTEGER NOT NULL DEFAULT 0,
          percentage REAL NOT NULL DEFAULT 0,
          excerpt TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_bookmarks_book ON bookmarks(book_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS annotations (
          id TEXT PRIMARY KEY,
          book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          style TEXT NOT NULL DEFAULT 'highlight',
          color TEXT NOT NULL DEFAULT 'gold',
          locator TEXT NOT NULL,
          chapter_index INTEGER NOT NULL DEFAULT 0,
          selected_text TEXT NOT NULL,
          note TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_annotations_book ON annotations(book_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS notes (
          id TEXT PRIMARY KEY,
          book_id TEXT REFERENCES books(id) ON DELETE CASCADE,
          annotation_id TEXT REFERENCES annotations(id) ON DELETE SET NULL,
          source TEXT NOT NULL DEFAULT 'user',
          title TEXT NOT NULL DEFAULT '',
          content TEXT NOT NULL,
          locator TEXT NOT NULL DEFAULT '',
          chapter_index INTEGER NOT NULL DEFAULT 0,
          excerpt TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_notes_book ON notes(book_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS drawings (
          id TEXT PRIMARY KEY,
          book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          location_key TEXT NOT NULL,
          strokes_json TEXT NOT NULL,
          width INTEGER NOT NULL DEFAULT 800,
          height INTEGER NOT NULL DEFAULT 1000,
          updated_at TEXT NOT NULL,
          UNIQUE (book_id, location_key)
        );

        CREATE TABLE IF NOT EXISTS reading_sessions (
          id TEXT PRIMARY KEY,
          book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
          started_at TEXT NOT NULL,
          ended_at TEXT NOT NULL,
          active_seconds INTEGER NOT NULL DEFAULT 0,
          start_percentage REAL NOT NULL DEFAULT 0,
          end_percentage REAL NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_book_time ON reading_sessions(book_id, started_at);
        CREATE INDEX IF NOT EXISTS idx_sessions_started ON reading_sessions(started_at);

        CREATE TABLE IF NOT EXISTS ai_configs (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          provider TEXT NOT NULL DEFAULT 'deepseek',
          base_url TEXT NOT NULL,
          model TEXT NOT NULL,
          api_key_enc TEXT NOT NULL DEFAULT '',
          key_hint TEXT NOT NULL DEFAULT '',
          is_default INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS import_jobs (
          id TEXT PRIMARY KEY,
          file_name TEXT NOT NULL,
          file_size INTEGER NOT NULL DEFAULT 0,
          format TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL DEFAULT 'upload',
          status TEXT NOT NULL DEFAULT 'pending',
          progress INTEGER NOT NULL DEFAULT 0,
          book_id TEXT REFERENCES books(id) ON DELETE SET NULL,
          duplicate_book_id TEXT REFERENCES books(id) ON DELETE SET NULL,
          error_message TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_import_jobs_created ON import_jobs(created_at DESC);

        CREATE TABLE IF NOT EXISTS app_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS deleted_books (
          id TEXT PRIMARY KEY,
          book_id TEXT NOT NULL,
          archive_no TEXT NOT NULL,
          title TEXT NOT NULL,
          author TEXT NOT NULL,
          format TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          trash_file_path TEXT,
          deleted_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS webdav_sync_state (
          id TEXT PRIMARY KEY,
          last_sync_at TEXT,
          last_status TEXT,
          last_summary TEXT,
          remote_etag TEXT
        );
      `);

      const now = new Date().toISOString();

      // Default categories
      const defaultCategories = [
        ['cat-literature', '文学小说', 'literature', 1],
        ['cat-tech', '技术资料', 'tech', 2],
        ['cat-history', '历史人文', 'history', 3],
        ['cat-art', '画册与艺术', 'art', 4],
        ['cat-archive', '随笔与档案', 'archive', 5],
      ] as const;
      const insCat = db.prepare(
        'INSERT OR IGNORE INTO categories (id, name, slug, sort_order, created_at) VALUES (?, ?, ?, ?, ?)',
      );
      for (const [id, name, slug, order] of defaultCategories) {
        insCat.run(id, name, slug, order, now);
      }

      // Default shelves
      const defaultShelves = [
        ['shelf-all', '全部馆藏', 'all', '馆内全部现存电子书', 1, 1],
        ['shelf-recent', '最近阅读', 'recent', '按最近翻阅时间排序', 1, 2],
        ['shelf-literature', '文学小说', 'literature', '虚构叙事与文学作品', 1, 3],
        ['shelf-tech', '技术资料', 'tech', '工程文档与研究笔记', 1, 4],
        ['shelf-history', '历史人文', 'history', '人文史志与思想随笔', 1, 5],
        ['shelf-favorites', '我的收藏', 'favorites', '星标珍藏书目', 1, 6],
        ['shelf-to-read', '待读书籍', 'to-read', '尚未开启阅读的藏书', 1, 7],
      ] as const;
      const insShelf = db.prepare(
        'INSERT OR IGNORE INTO shelves (id, name, slug, description, is_system, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      );
      for (const [id, name, slug, desc, sys, order] of defaultShelves) {
        insShelf.run(id, name, slug, desc, sys, order, now, now);
      }

      // Default app settings
      const defaultSettings: Array<[string, unknown]> = [
        ['watcher.enabled', true],
        ['reader.globalStyle', {
          theme: 'midnight',
          mode: 'single',
          fontFamily: 'serif',
          fontSize: 18,
          fontWeight: 400,
          lineHeight: 1.8,
          paragraphSpacing: 14,
          firstLineIndent: 2,
          marginX: 48,
          marginY: 36,
          maxWidth: 760,
          brightness: 100,
          showHeader: true,
          showFooter: true,
          showPageNumber: true,
          readingRuler: false,
          mouseLineHighlight: false,
          autoPageInterval: 8,
          customBg: '#0B0B0C',
          customText: '#E6E0D6',
        }],
        ['security.pinEnabled', false],
        ['security.pinHash', ''],
        ['security.pinSalt', ''],
        ['security.failedAttempts', 0],
        ['security.lockedUntil', ''],
        ['webdav.config', { url: '', username: '', passwordEnc: '', remoteDir: '/Afterglow', autoSync: false }],
      ];
      const insSetting = db.prepare(
        'INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)',
      );
      for (const [k, v] of defaultSettings) {
        insSetting.run(k, JSON.stringify(v), now);
      }
    },
  },
  {
    version: 2,
    name: '002_annotation_anchoring_and_indexes',
    up: (db: Database.Database) => {
      const cols = db.prepare("PRAGMA table_info('annotations')").all() as Array<{ name: string }>;
      const existing = new Set(cols.map((c) => c.name));
      const additions: Array<[string, string]> = [
        ['chapter_title', "TEXT NOT NULL DEFAULT ''"],
        ['prefix', "TEXT NOT NULL DEFAULT ''"],
        ['suffix', "TEXT NOT NULL DEFAULT ''"],
        ['start_offset', 'INTEGER'],
        ['end_offset', 'INTEGER'],
      ];
      for (const [col, def] of additions) {
        if (!existing.has(col)) {
          db.exec(`ALTER TABLE annotations ADD COLUMN ${col} ${def};`);
        }
      }
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_annotations_book_chapter ON annotations(book_id, chapter_index, created_at);
        CREATE INDEX IF NOT EXISTS idx_notes_book_chapter ON notes(book_id, chapter_index, updated_at);
      `);
    },
  },
  {
    version: 3,
    name: '003_reading_status_history',
    up: (db: Database.Database) => {
      const cols = db.prepare("PRAGMA table_info('reading_progress')").all() as Array<{ name: string }>;
      const existing = new Set(cols.map((c) => c.name));
      const additions: Array<[string, string]> = [
        ['has_started', 'INTEGER NOT NULL DEFAULT 0'],
        ['completed_at', 'TEXT'],
        ['read_count', 'INTEGER NOT NULL DEFAULT 0'],
      ];
      for (const [col, def] of additions) {
        if (!existing.has(col)) {
          db.exec(`ALTER TABLE reading_progress ADD COLUMN ${col} ${def};`);
        }
      }
      // 向下兼容历史数据：仅当存在真实阅读位移时才标记为已开始阅读
      db.exec(`
        UPDATE reading_progress
        SET has_started = 1
        WHERE percentage > 0.05 OR chapter_index > 0 OR page_number > 1;

        UPDATE reading_progress
        SET completed_at = COALESCE(completed_at, updated_at),
            read_count = CASE WHEN read_count < 1 THEN 1 ELSE read_count END
        WHERE percentage >= 99.5;
      `);
    },
  },
];

export async function runMigrations(db: Database.Database, backupsDir: string, dbFilePath: string): Promise<void> {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
  `);

  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>).map((r) => r.version),
  );
  const pending = MIGRATIONS.filter((m) => !applied.has(m.version));
  if (pending.length === 0) return;

  // Create pre-migration backup if DB already has schema tables
  const existingTables = (
    db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='books'").get() as { c: number }
  ).c;
  if (existingTables > 0 && fs.existsSync(dbFilePath)) {
    ensureDir(backupsDir);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const preBackup = path.join(backupsDir, `pre-migration-${stamp}.db`);
    await db.backup(preBackup);
    log.info('Created pre-migration backup', { preBackup });
  }

  for (const m of pending) {
    log.info(`Applying migration v${m.version}: ${m.name}`);
    const tx = db.transaction(() => {
      m.up(db);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)').run(
        m.version,
        m.name,
        new Date().toISOString(),
      );
    });
    tx();
  }

  const integrity = db.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
  if (integrity.integrity_check !== 'ok') {
    throw new Error(`Database integrity_check failed after migration: ${integrity.integrity_check}`);
  }
}
