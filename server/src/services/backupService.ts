import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type Database from 'better-sqlite3';
import yazl from 'yazl';
import type { StorageManager } from '../storage/storageManager.js';
import { openSafeZip } from '../parsers/epubParser.js';
import { ensureDir, listFiles, sha256Buffer, sha256File } from '../utils/fs.js';
import { badRequest } from '../utils/errors.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('backup');

export interface BackupManifest {
  format: 'afterglow-backup';
  version: 1;
  createdAt: string;
  includeBooks: boolean;
  counts: Record<string, number>;
  checksums: Record<string, string>;
  note: string;
}

const SAFE_SETTINGS_PREFIXES = ['reader.', 'watcher.'];

export class BackupService {
  constructor(
    private readonly getDb: () => Database.Database,
    private readonly storage: StorageManager,
  ) {}

  private get db(): Database.Database {
    return this.getDb();
  }

  /** Export clean JSON metadata backup (excludes API keys, PIN hashes, WebDAV passwords). */
  exportJsonMetadata() {
    const db = this.db;
    const settingsRows = (db.prepare('SELECT key, value, updated_at FROM app_settings').all() as Array<{
      key: string;
      value: string;
      updated_at: string;
    }>).filter((s) => SAFE_SETTINGS_PREFIXES.some((p) => s.key.startsWith(p)));

    const payload = {
      manifest: {
        format: 'afterglow-json-backup',
        version: 1,
        createdAt: new Date().toISOString(),
        excludesSensitiveSecrets: true,
      },
      data: {
        categories: db.prepare('SELECT * FROM categories').all(),
        shelves: db.prepare('SELECT * FROM shelves').all(),
        books: db.prepare('SELECT * FROM books').all(),
        shelf_books: db.prepare('SELECT * FROM shelf_books').all(),
        tags: db.prepare('SELECT * FROM tags').all(),
        book_tags: db.prepare('SELECT * FROM book_tags').all(),
        reading_progress: db.prepare('SELECT * FROM reading_progress').all(),
        bookmarks: db.prepare('SELECT * FROM bookmarks').all(),
        annotations: db.prepare('SELECT * FROM annotations').all(),
        notes: db.prepare('SELECT * FROM notes').all(),
        drawings: db.prepare('SELECT * FROM drawings').all(),
        reading_sessions: db.prepare('SELECT * FROM reading_sessions').all(),
        app_settings: settingsRows,
        // Metadata only — api_key_enc deliberately cleared
        ai_configs: db
          .prepare('SELECT id, name, provider, base_url, model, key_hint, is_default, created_at, updated_at FROM ai_configs')
          .all(),
      },
    };
    return payload;
  }

  /** Export full ZIP archive into backups/ and return file path + manifest. */
  async exportZipArchive(includeBooks = true): Promise<{ zipPath: string; filename: string; manifest: BackupManifest }> {
    const backupsDir = this.storage.dir('backups');
    const tempDir = this.storage.dir('temp');
    ensureDir(backupsDir);
    ensureDir(tempDir);

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `afterglow-backup-${stamp}.zip`;
    const zipPath = path.join(backupsDir, filename);
    const snapshotDb = path.join(tempDir, `backup-snap-${Date.now()}.db`);

    try {
      // Consistent WAL-safe snapshot, with sensitive secrets scrubbed inside the snapshot copy
      await this.db.backup(snapshotDb);
      const { openSqliteConnection } = await import('../database/index.js');
      const snap = openSqliteConnection(snapshotDb);
      try {
        snap.prepare("UPDATE ai_configs SET api_key_enc = '', key_hint = ''").run();
        snap.prepare("DELETE FROM app_settings WHERE key LIKE 'security.%' OR key LIKE 'webdav.%'").run();
        snap.pragma('wal_checkpoint(TRUNCATE)');
      } finally {
        snap.close();
      }

      const checksums: Record<string, string> = {};
      checksums['database/afterglow.db'] = await sha256File(snapshotDb);

      const jsonBackup = this.exportJsonMetadata();
      const jsonStr = JSON.stringify(jsonBackup, null, 2);
      checksums['metadata.json'] = sha256Buffer(jsonStr);

      const fileEntries: Array<{ abs: string; arc: string }> = [];
      const subdirs: Array<'covers' | 'fonts' | 'books'> = includeBooks ? ['covers', 'fonts', 'books'] : ['covers', 'fonts'];
      for (const sub of subdirs) {
        const dir = this.storage.dir(sub);
        const rels = await listFiles(dir);
        for (const r of rels) {
          const abs = path.join(dir, r);
          const arc = `${sub}/${r}`;
          checksums[arc] = await sha256File(abs);
          fileEntries.push({ abs, arc });
        }
      }

      const manifest: BackupManifest = {
        format: 'afterglow-backup',
        version: 1,
        createdAt: new Date().toISOString(),
        includeBooks,
        counts: {
          books: (jsonBackup.data.books as unknown[]).length,
          notes: (jsonBackup.data.notes as unknown[]).length,
          annotations: (jsonBackup.data.annotations as unknown[]).length,
          bookmarks: (jsonBackup.data.bookmarks as unknown[]).length,
          files: fileEntries.length,
        },
        checksums,
        note: 'Excludes API keys, PIN hashes, and WebDAV passwords by default.',
      };

      await new Promise<void>((resolve, reject) => {
        const zip = new yazl.ZipFile();
        const out = fs.createWriteStream(zipPath);
        out.on('error', reject);
        out.on('close', resolve);
        zip.outputStream.on('error', reject);
        zip.outputStream.pipe(out);

        zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'), 'manifest.json');
        zip.addBuffer(Buffer.from(jsonStr, 'utf8'), 'metadata.json');
        zip.addFile(snapshotDb, 'database/afterglow.db');
        for (const f of fileEntries) {
          zip.addFile(f.abs, f.arc);
        }
        zip.end();
      });

      return { zipPath, filename, manifest };
    } finally {
      await fsp.unlink(snapshotDb).catch(() => undefined);
      await fsp.unlink(`${snapshotDb}-wal`).catch(() => undefined);
      await fsp.unlink(`${snapshotDb}-shm`).catch(() => undefined);
    }
  }

  /** Validate an uploaded JSON or ZIP backup without modifying live data. */
  async previewRestore(filePath: string, originalName: string): Promise<{
    kind: 'json' | 'zip';
    valid: boolean;
    createdAt?: string;
    includeBooks?: boolean;
    counts: Record<string, number>;
    warnings: string[];
  }> {
    const ext = path.extname(originalName).toLowerCase();
    if (ext === '.json') {
      const raw = JSON.parse(await fsp.readFile(filePath, 'utf8')) as {
        manifest?: { format?: string; createdAt?: string };
        data?: Record<string, unknown[]>;
      };
      if (raw?.manifest?.format !== 'afterglow-json-backup' || !raw.data) {
        throw badRequest('不是有效的 AFTERGLOW JSON 备份文件', 'INVALID_BACKUP');
      }
      return {
        kind: 'json',
        valid: true,
        createdAt: raw.manifest.createdAt,
        includeBooks: false,
        counts: {
          books: Array.isArray(raw.data.books) ? raw.data.books.length : 0,
          notes: Array.isArray(raw.data.notes) ? raw.data.notes.length : 0,
          annotations: Array.isArray(raw.data.annotations) ? raw.data.annotations.length : 0,
          bookmarks: Array.isArray(raw.data.bookmarks) ? raw.data.bookmarks.length : 0,
        },
        warnings: ['JSON 备份仅恢复书目元数据、阅读进度、笔记、批注与书签，不包含原始电子书文件。'],
      };
    }

    const { zip, entries } = await openSafeZip(filePath);
    try {
      const manifestEntry = entries.get('manifest.json');
      if (!manifestEntry) {
        throw badRequest('ZIP 备份缺少 manifest.json，拒绝恢复', 'INVALID_BACKUP_MANIFEST');
      }
      const manifestBuf = await new Promise<Buffer>((resolve, reject) => {
        zip.openReadStream(manifestEntry, (err, s) => {
          if (err || !s) return reject(err);
          const chunks: Buffer[] = [];
          s.on('data', (c: Buffer) => chunks.push(c));
          s.on('error', reject);
          s.on('end', () => resolve(Buffer.concat(chunks)));
        });
      });
      const manifest = JSON.parse(manifestBuf.toString('utf8')) as BackupManifest;
      if (manifest.format !== 'afterglow-backup') {
        throw badRequest('备份 manifest 格式不匹配', 'INVALID_BACKUP_MANIFEST');
      }

      const warnings: string[] = [];
      for (const reqKey of Object.keys(manifest.checksums ?? {})) {
        if (!entries.has(reqKey)) warnings.push(`备份缺失条目: ${reqKey}`);
      }
      if (!manifest.includeBooks) {
        warnings.push('此备份未包含原始电子书文件，仅恢复数据库、封面、字体与笔记。');
      }

      return {
        kind: 'zip',
        valid: warnings.filter((w) => w.startsWith('备份缺失')).length === 0,
        createdAt: manifest.createdAt,
        includeBooks: manifest.includeBooks,
        counts: manifest.counts ?? {},
        warnings,
      };
    } finally {
      zip.close();
    }
  }

  /** Restore validated JSON or ZIP backup after creating an automatic safety backup. */
  async restoreBackup(opts: {
    filePath: string;
    originalName: string;
    reconnectDb: (dbPath: string) => Database.Database;
    pauseBackground: () => Promise<void>;
    resumeBackground: () => Promise<void>;
  }): Promise<{ restoredKind: 'json' | 'zip'; safetyBackupFile: string }> {
    const preview = await this.previewRestore(opts.filePath, opts.originalName);
    if (!preview.valid) {
      throw badRequest(`备份完整性校验失败: ${preview.warnings.join('; ')}`, 'BACKUP_CORRUPTED');
    }

    // Create safety backup of current state first
    const safety = await this.exportZipArchive(false);
    log.info('Created pre-restore safety backup', { safety: safety.filename });

    if (preview.kind === 'json') {
      const raw = JSON.parse(await fsp.readFile(opts.filePath, 'utf8')) as {
        data: {
          categories?: Array<Record<string, unknown>>;
          shelves?: Array<Record<string, unknown>>;
          reading_progress?: Array<Record<string, unknown>>;
          bookmarks?: Array<Record<string, unknown>>;
          annotations?: Array<Record<string, unknown>>;
          notes?: Array<Record<string, unknown>>;
        };
      };
      const db = this.db;
      const tx = db.transaction(() => {
        for (const c of raw.data.categories ?? []) {
          db.prepare('INSERT OR IGNORE INTO categories (id, name, slug, sort_order, created_at) VALUES (@id, @name, @slug, @sort_order, @created_at)').run(c);
        }
        for (const s of raw.data.shelves ?? []) {
          db.prepare('INSERT OR IGNORE INTO shelves (id, name, slug, description, is_system, sort_order, created_at, updated_at) VALUES (@id, @name, @slug, @description, @is_system, @sort_order, @created_at, @updated_at)').run(s);
        }
        for (const rp of raw.data.reading_progress ?? []) {
          const exists = db.prepare('SELECT 1 FROM books WHERE id = ?').get(rp.book_id);
          if (!exists) continue;
          db.prepare(`
            INSERT INTO reading_progress (book_id, percentage, locator, chapter_index, chapter_title, page_number, total_pages, updated_at)
            VALUES (@book_id, @percentage, @locator, @chapter_index, @chapter_title, @page_number, @total_pages, @updated_at)
            ON CONFLICT(book_id) DO UPDATE SET
              percentage = CASE WHEN excluded.updated_at > reading_progress.updated_at THEN excluded.percentage ELSE reading_progress.percentage END,
              locator = CASE WHEN excluded.updated_at > reading_progress.updated_at THEN excluded.locator ELSE reading_progress.locator END,
              updated_at = CASE WHEN excluded.updated_at > reading_progress.updated_at THEN excluded.updated_at ELSE reading_progress.updated_at END
          `).run(rp);
        }
        for (const bm of raw.data.bookmarks ?? []) {
          const exists = db.prepare('SELECT 1 FROM books WHERE id = ?').get(bm.book_id);
          if (!exists) continue;
          db.prepare('INSERT OR IGNORE INTO bookmarks (id, book_id, title, note, locator, chapter_index, percentage, excerpt, created_at, updated_at) VALUES (@id, @book_id, @title, @note, @locator, @chapter_index, @percentage, @excerpt, @created_at, @updated_at)').run(bm);
        }
        for (const a of raw.data.annotations ?? []) {
          const exists = db.prepare('SELECT 1 FROM books WHERE id = ?').get(a.book_id);
          if (!exists) continue;
          db.prepare('INSERT OR IGNORE INTO annotations (id, book_id, style, color, locator, chapter_index, selected_text, note, created_at, updated_at) VALUES (@id, @book_id, @style, @color, @locator, @chapter_index, @selected_text, @note, @created_at, @updated_at)').run(a);
        }
        for (const n of raw.data.notes ?? []) {
          if (n.book_id && !db.prepare('SELECT 1 FROM books WHERE id = ?').get(n.book_id)) continue;
          db.prepare('INSERT OR IGNORE INTO notes (id, book_id, annotation_id, source, title, content, locator, chapter_index, excerpt, created_at, updated_at) VALUES (@id, @book_id, @annotation_id, @source, @title, @content, @locator, @chapter_index, @excerpt, @created_at, @updated_at)').run(n);
        }
      });
      tx();
      return { restoredKind: 'json', safetyBackupFile: safety.filename };
    }

    // ZIP restore
    await opts.pauseBackground();
    const stageDir = path.join(this.storage.dir('temp'), `restore-${Date.now()}`);
    ensureDir(stageDir);

    try {
      const { zip, entries } = await openSafeZip(opts.filePath);
      let manifest: BackupManifest;
      try {
        const readBuf = (entryName: string) =>
          new Promise<Buffer>((resolve, reject) => {
            const entry = entries.get(entryName);
            if (!entry) return reject(new Error(`缺失条目 ${entryName}`));
            zip.openReadStream(entry, (err, s) => {
              if (err || !s) return reject(err);
              const chunks: Buffer[] = [];
              s.on('data', (c: Buffer) => chunks.push(c));
              s.on('error', reject);
              s.on('end', () => resolve(Buffer.concat(chunks)));
            });
          });

        manifest = JSON.parse((await readBuf('manifest.json')).toString('utf8')) as BackupManifest;
        for (const [arc, entry] of entries.entries()) {
          if (arc === 'manifest.json') continue;
          const dest = path.resolve(stageDir, arc);
          if (!dest.startsWith(path.resolve(stageDir))) throw new Error(`非法恢复路径: ${arc}`);
          ensureDir(path.dirname(dest));
          const buf = await readBuf(arc);
          const expectedSha = manifest.checksums?.[arc];
          if (expectedSha && sha256Buffer(buf) !== expectedSha) {
            throw new Error(`文件校验失败 (SHA-256 不匹配): ${arc}`);
          }
          await fsp.writeFile(dest, buf);
        }
      } finally {
        zip.close();
      }

      const stagedDbPath = path.join(stageDir, 'database', 'afterglow.db');
      if (!fs.existsSync(stagedDbPath)) {
        throw new Error('ZIP 备份中缺少 database/afterglow.db');
      }

      // Preserve current PIN & WebDAV settings across restore
      const preservedKeys = this.db
        .prepare("SELECT key, value, updated_at FROM app_settings WHERE key LIKE 'security.%' OR key LIKE 'webdav.%'")
        .all() as Array<{ key: string; value: string; updated_at: string }>;

      const liveDbPath = this.storage.dbPath();
      // Close current DB before replacing database file
      this.db.close();
      await fsp.unlink(`${liveDbPath}-wal`).catch(() => undefined);
      await fsp.unlink(`${liveDbPath}-shm`).catch(() => undefined);
      await fsp.copyFile(stagedDbPath, liveDbPath);

      const restoreDirs: Array<'covers' | 'fonts' | 'books'> = manifest.includeBooks
        ? ['covers', 'fonts', 'books']
        : ['covers', 'fonts'];
      for (const sub of restoreDirs) {
        const srcSub = path.join(stageDir, sub);
        if (!fs.existsSync(srcSub)) continue;
        const files = await listFiles(srcSub);
        for (const r of files) {
          const dst = path.join(this.storage.dir(sub), r);
          ensureDir(path.dirname(dst));
          await fsp.copyFile(path.join(srcSub, r), dst);
        }
      }

      const nextDb = opts.reconnectDb(liveDbPath);
      const check = nextDb.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
      if (check.integrity_check !== 'ok') {
        throw new Error('恢复后的数据库完整性检查失败');
      }
      const ins = nextDb.prepare(
        'INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
      );
      for (const row of preservedKeys) ins.run(row.key, row.value, row.updated_at);

      return { restoredKind: 'zip', safetyBackupFile: safety.filename };
    } finally {
      await fsp.rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
      await opts.resumeBackground();
    }
  }
}
