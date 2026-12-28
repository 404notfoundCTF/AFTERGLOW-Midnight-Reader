import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import express, { type Express } from 'express';
import multer from 'multer';
import type Database from 'better-sqlite3';
import { CLIENT_DIST_DIR, isLoopbackHost, type RuntimeConfig } from './config/index.js';
import { openSqliteConnection } from './database/index.js';
import { runMigrations } from './migrations/index.js';
import { StorageManager, switchOrMigrateStorage } from './storage/storageManager.js';
import { BookRepository } from './repositories/bookRepository.js';
import { ShelfRepository } from './repositories/shelfRepository.js';
import { SettingsRepository } from './repositories/settingsRepository.js';
import { ImportService } from './services/importService.js';
import { InboxWatcher } from './watchers/inboxWatcher.js';
import { ReaderService } from './services/readerService.js';
import { KnowledgeService } from './services/knowledgeService.js';
import { AiService } from './ai/aiService.js';
import { TtsService } from './tts/ttsService.js';
import { StatisticsService } from './services/statisticsService.js';
import { PinService, extractPinToken, pinGuardMiddleware } from './services/pinService.js';
import { BackupService } from './services/backupService.js';
import { WebDavService } from './services/webdavService.js';
import { OpdsService } from './services/opdsService.js';
import { ensureDemoBooksSeeded } from './seeds/demoBooks.js';
import { asyncHandler, errorMiddleware, ok } from './middleware/http.js';
import { badRequest, notFound } from './utils/errors.js';
import { contentDisposition, ensureDir, safeJoin, sanitizeFilename, uuid } from './utils/fs.js';

export interface AppContext {
  app: Express;
  cfg: RuntimeConfig;
  storage: StorageManager;
  getDb: () => Database.Database;
  bookRepo: BookRepository;
  shelfRepo: ShelfRepository;
  settingsRepo: SettingsRepository;
  importService: ImportService;
  watcher: InboxWatcher;
  readerService: ReaderService;
  knowledgeService: KnowledgeService;
  aiService: AiService;
  ttsService: TtsService;
  statsService: StatisticsService;
  pinService: PinService;
  backupService: BackupService;
  webdavService: WebDavService;
  opdsService: OpdsService;
  close: () => Promise<void>;
}

const CONTENT_TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.epub': 'application/epub+zip',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.cbz': 'application/vnd.comicbook+zip',
  '.cbr': 'application/vnd.comicbook-rar',
};

function decodeUploadFilename(name: string): string {
  // Multer decodes multipart filenames as latin1 in some browsers; recover UTF-8 when appropriate
  try {
    const recovered = Buffer.from(name, 'latin1').toString('utf8');
    if (recovered && !recovered.includes('\ufffd') && /[\u4e00-\u9fa5]/.test(recovered)) {
      return recovered;
    }
  } catch {
    /* ignore */
  }
  return name;
}

export async function createAppContext(cfg: RuntimeConfig, opts: { skipWatcher?: boolean; skipSeed?: boolean } = {}): Promise<AppContext> {
  const storage = new StorageManager(cfg.storageRoot);
  let db = openSqliteConnection(storage.dbPath());
  await runMigrations(db, storage.dir('backups'), storage.dbPath());

  const getDb = () => db;
  const reconnectDb = (newDbFile: string) => {
    try {
      db.close();
    } catch {
      /* ignore if already closed */
    }
    db = openSqliteConnection(newDbFile);
    return db;
  };

  const bookRepo = new BookRepository(getDb);
  const shelfRepo = new ShelfRepository(getDb);
  const settingsRepo = new SettingsRepository(getDb);
  const importService = new ImportService(getDb, storage, bookRepo);
  const watcher = new InboxWatcher(storage, importService, settingsRepo);
  const readerService = new ReaderService(getDb, storage, bookRepo);
  const knowledgeService = new KnowledgeService(getDb);
  const aiService = new AiService(getDb, storage);
  const ttsService = new TtsService(getDb, storage, settingsRepo);
  const statsService = new StatisticsService(getDb);
  const pinService = new PinService(settingsRepo);
  const backupService = new BackupService(getDb, storage);
  const webdavService = new WebDavService(getDb, storage, settingsRepo);
  const opdsService = new OpdsService(bookRepo, shelfRepo);

  if (!opts.skipSeed) {
    await ensureDemoBooksSeeded({ storage, bookRepo, importService, enabled: cfg.seedDemoBooks });
  }
  if (!opts.skipWatcher) {
    await watcher.initFromSettings();
  }

  const app = express();
  if (cfg.server.trustProxy) app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16mb' }));

  // Local origin guard for non-remote mode
  app.use('/api', (req, res, next) => {
    if (!cfg.server.allowRemote && isLoopbackHost(cfg.server.host)) {
      const origin = req.header('origin');
      if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(origin)) {
        res.status(403).json({ success: false, error: { code: 'ORIGIN_DENIED', message: '本地模式下拒绝非本机来源请求' } });
        return;
      }
    }
    next();
  });

  // Multer uploads stored inside current storageRoot/temp
  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => {
        const t = storage.dir('temp');
        ensureDir(t);
        cb(null, t);
      },
      filename: (_req, file, cb) => {
        cb(null, `${Date.now()}-${uuid().slice(0, 8)}-${sanitizeFilename(decodeUploadFilename(file.originalname))}`);
      },
    }),
    limits: { fileSize: cfg.import.maxUploadSizeMB * 1024 * 1024, files: 200 },
  });

  // ── Public / Health & PIN routes ────────────────────────────────
  const api = express.Router();

  api.get('/health', asyncHandler(async (_req, res) => {
    const dbOk = Boolean((getDb().prepare('SELECT 1 AS v').get() as { v: number }).v === 1);
    const writable = await storage.checkWritable();
    ok(res, {
      status: dbOk && writable ? 'ok' : 'degraded',
      name: 'AFTERGLOW',
      version: '1.0.0',
      database: dbOk ? 'connected' : 'error',
      storageWritable: writable,
      storageRoot: storage.getRoot(),
      watcher: watcher.getStatus(),
      pinEnabled: pinService.isEnabled(),
    });
  }));

  api.get('/security/pin/status', (req, res) => {
    ok(res, pinService.getStatus(extractPinToken(req)));
  });

  api.post('/security/pin/verify', (req, res) => {
    const pin = String(req.body?.pin ?? '');
    const result = pinService.verify(pin);
    ok(res, result);
  });

  // Enforce PIN lock on all remaining /api/* routes when enabled
  api.use(pinGuardMiddleware(pinService));

  api.post('/security/pin/set', (req, res) => {
    const newPin = String(req.body?.pin ?? '');
    const currentPin = req.body?.currentPin !== undefined ? String(req.body.currentPin) : undefined;
    ok(res, pinService.setPin(newPin, currentPin));
  });

  api.post('/security/pin/disable', (req, res) => {
    const currentPin = String(req.body?.pin ?? '');
    pinService.disablePin(currentPin);
    ok(res, { enabled: false });
  });

  api.post('/security/pin/lock', (req, res) => {
    pinService.lock(extractPinToken(req));
    ok(res, { locked: true });
  });

  // ── Books CRUD & Files ──────────────────────────────────────────
  api.get('/books', (req, res) => {
    const books = bookRepo.list({
      q: typeof req.query.q === 'string' ? req.query.q : undefined,
      shelfId: typeof req.query.shelfId === 'string' ? req.query.shelfId : undefined,
      categoryId: typeof req.query.categoryId === 'string' ? req.query.categoryId : undefined,
      tag: typeof req.query.tag === 'string' ? req.query.tag : undefined,
      format: typeof req.query.format === 'string' ? req.query.format : undefined,
      favorite: req.query.favorite === 'true' || req.query.favorite === '1',
      progressFilter: (req.query.progress as 'all' | 'unread' | 'reading' | 'finished') || undefined,
      sort: (req.query.sort as 'recent' | 'title' | 'author' | 'imported' | 'progress' | 'archive_no') || undefined,
      order: req.query.order === 'asc' || req.query.order === 'desc' ? req.query.order : undefined,
      trash: req.query.trash === 'true' || req.query.trash === '1',
    });
    ok(res, books);
  });

  api.get('/books/:id', (req, res) => {
    const book = bookRepo.findById(String(req.params.id));
    if (!book) throw notFound('未找到该书籍');
    ok(res, book);
  });

  api.patch('/books/:id/metadata', (req, res) => {
    const id = String(req.params.id);
    if (!bookRepo.findById(id)) throw notFound('未找到该书籍');
    const updated = bookRepo.updateMetadata(id, {
      title: req.body?.title,
      author: req.body?.author,
      description: req.body?.description,
      language: req.body?.language,
      category_id: req.body?.category_id,
      is_favorite: req.body?.is_favorite,
      tags: Array.isArray(req.body?.tags) ? req.body.tags : undefined,
    });
    ok(res, updated);
  });

  api.get('/books/:id/cover', asyncHandler(async (req, res) => {
    const book = bookRepo.findById(String(req.params.id));
    if (!book) throw notFound('未找到该书籍');
    if (!book.cover_path) throw notFound('该书籍暂无封面');
    const abs = safeJoin(storage.getRoot(), book.cover_path);
    if (!fs.existsSync(abs)) throw notFound('封面文件不存在');
    const ext = path.extname(abs).toLowerCase();
    res.setHeader('Content-Type', CONTENT_TYPES[ext] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(abs);
  }));

  api.post('/books/:id/cover', upload.single('cover'), asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const book = bookRepo.findById(id);
    if (!book) throw notFound('未找到该书籍');
    if (!req.file) throw badRequest('请选择封面图片文件');
    const ext = path.extname(req.file.originalname).toLowerCase() || '.png';
    if (!['.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif'].includes(ext)) {
      await fsp.unlink(req.file.path).catch(() => undefined);
      throw badRequest('封面仅支持 PNG / JPG / WEBP / SVG / GIF 格式');
    }
    const coversDir = storage.dir('covers');
    ensureDir(coversDir);
    const dest = path.join(coversDir, `${id}_custom_${Date.now()}${ext}`);
    await fsp.rename(req.file.path, dest).catch(async () => {
      await fsp.copyFile(req.file!.path, dest);
      await fsp.unlink(req.file!.path).catch(() => undefined);
    });
    const rel = path.relative(storage.getRoot(), dest).split(path.sep).join('/');
    // Remove old cover only if not shared
    if (book.cover_path && book.cover_path !== rel && bookRepo.countFilePathRefs(book.cover_path) <= 1) {
      const oldAbs = safeJoin(storage.getRoot(), book.cover_path);
      await fsp.unlink(oldAbs).catch(() => undefined);
    }
    bookRepo.updateCover(id, rel, false);
    ok(res, bookRepo.findById(id));
  }));

  api.get('/books/:id/file', asyncHandler(async (req, res) => {
    const book = bookRepo.findById(String(req.params.id));
    if (!book) throw notFound('未找到该书籍');
    const abs = safeJoin(storage.getRoot(), book.file_path);
    if (!fs.existsSync(abs)) throw notFound('电子书原文件缺失');
    const ext = `.${book.format}`;
    res.setHeader('Content-Type', CONTENT_TYPES[ext] || 'application/octet-stream');
    res.setHeader('Content-Disposition', contentDisposition(book.file_name, req.query.download !== '1'));
    res.sendFile(abs);
  }));

  api.put('/books/:id/progress', (req, res) => {
    const id = String(req.params.id);
    if (!bookRepo.findById(id)) throw notFound('未找到该书籍');
    bookRepo.updateProgress(id, {
      percentage: Number(req.body?.percentage ?? 0),
      locator: String(req.body?.locator ?? ''),
      chapterIndex: Number(req.body?.chapterIndex ?? 0),
      chapterTitle: String(req.body?.chapterTitle ?? ''),
      pageNumber: Number(req.body?.pageNumber ?? 0),
      totalPages: Number(req.body?.totalPages ?? 0),
    });
    ok(res, bookRepo.findById(id));
  });

  api.post('/books/:id/trash', (req, res) => {
    const id = String(req.params.id);
    if (!bookRepo.findById(id)) throw notFound('未找到该书籍');
    bookRepo.moveToTrash(id);
    ok(res, { id, trashed: true });
  });

  api.post('/books/:id/restore', (req, res) => {
    const id = String(req.params.id);
    if (!bookRepo.findById(id)) throw notFound('未找到该书籍');
    bookRepo.restoreFromTrash(id);
    ok(res, bookRepo.findById(id));
  });

  api.delete('/books/:id', asyncHandler(async (req, res) => {
    const id = String(req.params.id);
    const book = bookRepo.findById(id);
    if (!book) throw notFound('未找到该书籍');
    const deleteFile = req.query.deleteFile !== 'false';
    // Check shared references before deleting files on disk
    const fileRefs = bookRepo.countFilePathRefs(book.file_path);
    const coverRefs = book.cover_path ? bookRepo.countFilePathRefs(book.cover_path) : 0;
    bookRepo.hardDelete(id);
    if (deleteFile) {
      if (fileRefs <= 1) {
        const abs = safeJoin(storage.getRoot(), book.file_path);
        await fsp.unlink(abs).catch(() => undefined);
        await fsp.unlink(path.join(storage.dir('books'), `${id}.chapters.json`)).catch(() => undefined);
        await fsp.unlink(path.join(storage.dir('books'), `${id}.utf8.txt`)).catch(() => undefined);
      }
      if (book.cover_path && coverRefs <= 1) {
        const coverAbs = safeJoin(storage.getRoot(), book.cover_path);
        await fsp.unlink(coverAbs).catch(() => undefined);
      }
    }
    ok(res, { id, deleted: true });
  }));

  // ── Shelves, Categories, Tags ───────────────────────────────────
  api.get('/shelves', (_req, res) => ok(res, shelfRepo.listShelves()));
  api.post('/shelves', (req, res) => {
    const name = String(req.body?.name ?? '').trim();
    if (!name) throw badRequest('书架名称不能为空');
    ok(res, shelfRepo.createShelf(name, String(req.body?.description ?? '')), 201);
  });
  api.patch('/shelves/:id', (req, res) => {
    const updated = shelfRepo.renameShelf(String(req.params.id), String(req.body?.name ?? ''), req.body?.description);
    if (!updated) throw notFound('书架不存在');
    ok(res, updated);
  });
  api.delete('/shelves/:id', (req, res) => {
    const deleted = shelfRepo.deleteShelf(String(req.params.id));
    if (!deleted) throw badRequest('系统内置书架不可删除，或书架不存在');
    ok(res, { deleted: true });
  });
  api.post('/shelves/:id/books', (req, res) => {
    shelfRepo.addBookToShelf(String(req.params.id), String(req.body?.bookId ?? ''));
    ok(res, { added: true });
  });
  api.delete('/shelves/:id/books/:bookId', (req, res) => {
    shelfRepo.removeBookFromShelf(String(req.params.id), String(req.params.bookId));
    ok(res, { removed: true });
  });
  api.put('/shelves/:id/reorder', (req, res) => {
    const ids = Array.isArray(req.body?.bookIds) ? (req.body.bookIds as string[]) : [];
    shelfRepo.reorderShelfBooks(String(req.params.id), ids);
    ok(res, { reordered: true });
  });
  api.get('/categories', (_req, res) => ok(res, shelfRepo.listCategories()));
  api.get('/tags', (_req, res) => ok(res, shelfRepo.listTags()));

  // ── Import ──────────────────────────────────────────────────────
  api.post('/import', upload.array('files', 200), asyncHandler(async (req, res) => {
    const files = (req.files as Express.Multer.File[]) ?? [];
    if (files.length === 0) throw badRequest('未接收到任何上传文件');
    const results = [];
    for (const f of files) {
      const originalName = decodeUploadFilename(f.originalname);
      const r = await importService.importSingleFile({
        tempFilePath: f.path,
        originalName,
        source: 'upload',
        deleteTempOnDone: true,
      });
      results.push(r);
    }
    ok(res, results);
  }));
  api.get('/import/jobs', (_req, res) => ok(res, importService.listJobs()));
  api.get('/import/jobs/:id', (req, res) => {
    const job = importService.getJob(String(req.params.id));
    if (!job) throw notFound('未找到该导入任务');
    ok(res, job);
  });

  // ── Storage & Migration ─────────────────────────────────────────
  api.get('/storage', asyncHandler(async (_req, res) => ok(res, await storage.getUsage(getDb(), cfg.storageLockedByEnv))));
  api.get('/storage/usage', asyncHandler(async (_req, res) => ok(res, await storage.getUsage(getDb(), cfg.storageLockedByEnv))));
  api.post('/storage/migrate', asyncHandler(async (req, res) => {
    const targetPath = String(req.body?.targetPath ?? '');
    const mode = req.body?.mode === 'switch' ? 'switch' : 'migrate';
    const wasWatcherRunning = watcher.getStatus().running;
    const result = await switchOrMigrateStorage({
      targetPath,
      mode,
      cfg,
      storage,
      getDb,
      reconnectDb,
      pauseBackground: async () => {
        importService.setPaused(true);
        await watcher.stop();
      },
      resumeBackground: async () => {
        importService.setPaused(false);
        if (wasWatcherRunning || watcher.getStatus().enabled) await watcher.start();
      },
    });
    ok(res, result);
  }));

  // ── Watchers ────────────────────────────────────────────────────
  api.get('/watchers/status', (_req, res) => ok(res, watcher.getStatus()));
  api.post('/watchers/toggle', asyncHandler(async (req, res) => {
    const next = Boolean(req.body?.enabled);
    ok(res, await watcher.setEnabled(next));
  }));

  // ── Reader & Custom Fonts ───────────────────────────────────────
  api.get('/reader/:id', asyncHandler(async (req, res) => ok(res, await readerService.getManifest(String(req.params.id)))));
  api.get('/reader/:id/contents', asyncHandler(async (req, res) => {
    const ch = Number(req.query.chapter ?? 0);
    ok(res, await readerService.getContents(String(req.params.id), Number.isFinite(ch) ? ch : 0));
  }));
  api.get('/reader/:id/page/:index', asyncHandler(async (req, res) => {
    const idx = Number(req.params.index);
    const { buffer, ext } = await readerService.getComicPage(String(req.params.id), idx);
    res.setHeader('Content-Type', CONTENT_TYPES[ext] || 'image/png');
    res.send(buffer);
  }));
  api.post('/reader/:id/encoding', asyncHandler(async (req, res) => {
    ok(res, await readerService.reencodeTxt(String(req.params.id), String(req.body?.encoding ?? 'utf8')));
  }));
  api.get('/reader/:id/search', asyncHandler(async (req, res) => {
    ok(res, await readerService.searchTxt(String(req.params.id), String(req.query.q ?? '')));
  }));

  api.get('/fonts', asyncHandler(async (_req, res) => {
    const dir = storage.dir('fonts');
    ensureDir(dir);
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const list = entries
      .filter((e) => e.isFile() && /\.(ttf|otf|woff|woff2)$/i.test(e.name))
      .map((e) => ({ name: e.name, family: path.basename(e.name, path.extname(e.name)), url: `/api/fonts/${encodeURIComponent(e.name)}` }));
    ok(res, list);
  }));

  api.post('/fonts', upload.single('font'), asyncHandler(async (req, res) => {
    if (!req.file) throw badRequest('请选择字体文件 (.ttf/.otf/.woff/.woff2)');
    const safe = sanitizeFilename(decodeUploadFilename(req.file.originalname));
    if (!/\.(ttf|otf|woff|woff2)$/i.test(safe)) {
      await fsp.unlink(req.file.path).catch(() => undefined);
      throw badRequest('仅支持 TTF / OTF / WOFF / WOFF2 字体文件');
    }
    const dest = path.join(storage.dir('fonts'), safe);
    ensureDir(storage.dir('fonts'));
    await fsp.rename(req.file.path, dest).catch(async () => {
      await fsp.copyFile(req.file!.path, dest);
      await fsp.unlink(req.file!.path).catch(() => undefined);
    });
    ok(res, { name: safe, family: path.basename(safe, path.extname(safe)), url: `/api/fonts/${encodeURIComponent(safe)}` }, 201);
  }));

  api.get('/fonts/:name', (req, res) => {
    const safe = sanitizeFilename(String(req.params.name));
    const abs = safeJoin(storage.dir('fonts'), safe);
    if (!fs.existsSync(abs)) throw notFound('字体文件不存在');
    res.setHeader('Content-Type', CONTENT_TYPES[path.extname(abs).toLowerCase()] || 'application/octet-stream');
    res.sendFile(abs);
  });

  // ── Settings (Reader Style etc.) ────────────────────────────────
  api.get('/settings', (_req, res) => {
    ok(res, {
      globalStyle: settingsRepo.get('reader.globalStyle', {}),
      watcherEnabled: settingsRepo.get('watcher.enabled', true),
    });
  });
  api.put('/settings/reader', (req, res) => {
    const bookId = typeof req.body?.bookId === 'string' ? req.body.bookId : '';
    const style = req.body?.style ?? {};
    if (bookId) settingsRepo.set(`reader.bookStyle.${bookId}`, style);
    else settingsRepo.set('reader.globalStyle', style);
    ok(res, { saved: true });
  });
  api.get('/settings/reader/:bookId', (req, res) => {
    const bookStyle = settingsRepo.get<Record<string, unknown> | null>(`reader.bookStyle.${req.params.bookId}`, null);
    const globalStyle = settingsRepo.get<Record<string, unknown>>('reader.globalStyle', {});
    ok(res, { bookStyle, globalStyle, effective: bookStyle ?? globalStyle });
  });
  api.delete('/settings/reader/:bookId', (req, res) => {
    getDb().prepare('DELETE FROM app_settings WHERE key = ?').run(`reader.bookStyle.${req.params.bookId}`);
    ok(res, { reset: true });
  });

  // ── Bookmarks, Annotations, Notes, Drawings ─────────────────────
  api.get('/bookmarks', (req, res) => ok(res, knowledgeService.listBookmarks(typeof req.query.bookId === 'string' ? req.query.bookId : undefined)));
  api.post('/bookmarks', (req, res) => {
    if (!req.body?.bookId) throw badRequest('缺少 bookId');
    ok(res, knowledgeService.createBookmark(req.body), 201);
  });
  api.patch('/bookmarks/:id', (req, res) => ok(res, knowledgeService.updateBookmark(String(req.params.id), req.body)));
  api.delete('/bookmarks/:id', (req, res) => {
    knowledgeService.deleteBookmark(String(req.params.id));
    ok(res, { deleted: true });
  });

  api.get('/annotations', (req, res) => ok(res, knowledgeService.listAnnotations(typeof req.query.bookId === 'string' ? req.query.bookId : undefined)));
  api.post('/annotations', (req, res) => {
    if (!req.body?.bookId || !req.body?.selectedText) throw badRequest('批注必须关联书籍与选中文本');
    ok(res, knowledgeService.createAnnotation(req.body), 201);
  });
  api.patch('/annotations/:id', (req, res) => ok(res, knowledgeService.updateAnnotation(String(req.params.id), req.body)));
  api.delete('/annotations/:id', (req, res) => {
    knowledgeService.deleteAnnotation(String(req.params.id));
    ok(res, { deleted: true });
  });

  api.get('/notes', (req, res) => ok(res, knowledgeService.listNotes({
    bookId: typeof req.query.bookId === 'string' ? req.query.bookId : undefined,
    q: typeof req.query.q === 'string' ? req.query.q : undefined,
    source: typeof req.query.source === 'string' ? req.query.source : undefined,
  })));
  api.post('/notes', (req, res) => {
    if (!req.body?.content) throw badRequest('笔记内容不能为空');
    ok(res, knowledgeService.createNote(req.body), 201);
  });
  api.patch('/notes/:id', (req, res) => ok(res, knowledgeService.updateNote(String(req.params.id), req.body)));
  api.delete('/notes/:id', (req, res) => {
    knowledgeService.deleteNote(String(req.params.id));
    ok(res, { deleted: true });
  });
  api.get('/notes/export', (req, res) => {
    const fmt = (String(req.query.format ?? 'md').toLowerCase()) as 'md' | 'html' | 'csv' | 'txt';
    if (!['md', 'html', 'csv', 'txt'].includes(fmt)) throw badRequest('导出格式仅支持 md / html / csv / txt');
    const out = knowledgeService.exportKnowledge(fmt, typeof req.query.bookId === 'string' ? req.query.bookId : undefined);
    res.setHeader('Content-Type', out.contentType);
    res.setHeader('Content-Disposition', contentDisposition(out.filename, false));
    res.send(out.body);
  });

  api.get('/drawings', (req, res) => {
    const bookId = String(req.query.bookId ?? '');
    const locationKey = String(req.query.locationKey ?? '');
    if (!bookId || !locationKey) throw badRequest('缺少 bookId 或 locationKey');
    ok(res, knowledgeService.getDrawing(bookId, locationKey) ?? null);
  });
  api.put('/drawings', (req, res) => {
    if (!req.body?.bookId || !req.body?.locationKey) throw badRequest('缺少涂鸦定位信息');
    ok(res, knowledgeService.saveDrawing(req.body));
  });
  api.delete('/drawings', (req, res) => {
    knowledgeService.deleteDrawing(String(req.query.bookId ?? ''), String(req.query.locationKey ?? ''));
    ok(res, { deleted: true });
  });

  // ── AI Companion (DeepSeek & OpenAI-compatible) ─────────────────
  api.get('/ai/configs', (_req, res) => ok(res, aiService.listConfigs()));
  api.post('/ai/configs', (req, res) => ok(res, aiService.createConfig(req.body), 201));
  api.patch('/ai/configs/:id', (req, res) => ok(res, aiService.updateConfig(String(req.params.id), req.body)));
  api.delete('/ai/configs/:id', (req, res) => {
    aiService.deleteConfig(String(req.params.id));
    ok(res, { deleted: true });
  });
  api.post('/ai/test', asyncHandler(async (req, res) => ok(res, await aiService.testConnection(req.body ?? {}))));
  api.post('/ai/chat', asyncHandler(async (req, res) => {
    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });
    await aiService.streamChat({
      res,
      configId: req.body?.configId,
      messages: Array.isArray(req.body?.messages) ? req.body.messages : [],
      context: req.body?.context,
      signal: ac.signal,
    });
  }));

  // ── Multi-Provider TTS Proxy & Profile Management ───────────────
  api.get('/tts/profiles', (_req, res) => ok(res, ttsService.listState()));
  api.post('/tts/profiles', (req, res) => ok(res, ttsService.createProfile(req.body ?? {}), 201));
  api.patch('/tts/profiles/:id', (req, res) => ok(res, ttsService.updateProfile(String(req.params.id), req.body ?? {})));
  api.delete('/tts/profiles/:id', (req, res) => {
    ttsService.deleteProfile(String(req.params.id));
    ok(res, { deleted: true });
  });
  api.put('/tts/preferences', (req, res) => ok(res, ttsService.savePreferences(req.body ?? {})));
  api.post('/tts/synthesize', asyncHandler(async (req, res) => {
    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });
    const result = await ttsService.synthesize(
      {
        profileId: typeof req.body?.profileId === 'string' ? req.body.profileId : undefined,
        draft: req.body?.draft,
        text: typeof req.body?.text === 'string' ? req.body.text : '',
        speed: req.body?.speed,
      },
      ac.signal,
    );
    res.setHeader('Content-Type', result.contentType || 'audio/mpeg');
    res.setHeader('X-TTS-Cache', result.cacheHit ? 'HIT' : 'MISS');
    res.setHeader('Cache-Control', 'no-store');
    res.send(result.buffer);
  }));

  // ── Reading Statistics ──────────────────────────────────────────
  api.get('/statistics', (req, res) => {
    const days = Number(req.query.days ?? 90);
    ok(res, statsService.getSummary(Number.isFinite(days) ? days : 90));
  });
  api.post('/statistics/sessions', (req, res) => {
    if (!req.body?.bookId) throw badRequest('缺少 bookId');
    ok(res, statsService.recordSession(req.body));
  });

  // ── Backup & Restore ────────────────────────────────────────────
  api.get('/backup/json', (_req, res) => {
    const payload = backupService.exportJsonMetadata();
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', contentDisposition(`afterglow-metadata-${stamp}.json`, false));
    res.send(JSON.stringify(payload, null, 2));
  });
  api.post('/backup/zip', asyncHandler(async (req, res) => {
    const includeBooks = req.body?.includeBooks !== false;
    const { zipPath, filename } = await backupService.exportZipArchive(includeBooks);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDisposition(filename, false));
    res.sendFile(zipPath);
  }));
  api.post('/backup/preview', upload.single('backup'), asyncHandler(async (req, res) => {
    if (!req.file) throw badRequest('请上传备份文件 (.json 或 .zip)');
    try {
      const preview = await backupService.previewRestore(req.file.path, decodeUploadFilename(req.file.originalname));
      ok(res, preview);
    } finally {
      await fsp.unlink(req.file.path).catch(() => undefined);
    }
  }));
  api.post('/backup/restore', upload.single('backup'), asyncHandler(async (req, res) => {
    if (!req.file) throw badRequest('请上传备份文件 (.json 或 .zip)');
    const wasWatcherRunning = watcher.getStatus().running;
    try {
      const result = await backupService.restoreBackup({
        filePath: req.file.path,
        originalName: decodeUploadFilename(req.file.originalname),
        reconnectDb,
        pauseBackground: async () => {
          importService.setPaused(true);
          await watcher.stop();
        },
        resumeBackground: async () => {
          importService.setPaused(false);
          if (wasWatcherRunning || watcher.getStatus().enabled) await watcher.start();
        },
      });
      ok(res, result);
    } finally {
      await fsp.unlink(req.file.path).catch(() => undefined);
    }
  }));

  // ── WebDAV ──────────────────────────────────────────────────────
  api.get('/webdav/config', (_req, res) => ok(res, webdavService.getConfig()));
  api.put('/webdav/config', (req, res) => ok(res, webdavService.saveConfig(req.body ?? {})));
  api.post('/webdav/test', asyncHandler(async (req, res) => ok(res, await webdavService.testConnection(req.body))));
  api.post('/webdav/sync', asyncHandler(async (req, res) => {
    const dir = req.body?.direction === 'upload' ? 'upload' : 'bidirectional';
    ok(res, await webdavService.syncNow(dir));
  }));

  // ── OPDS 1.2 Catalog ────────────────────────────────────────────
  api.get('/opds', (req, res) => opdsService.sendRoot(req, res));
  api.get('/opds/all', (req, res) => opdsService.sendAll(req, res));
  api.get('/opds/recent', (req, res) => opdsService.sendRecent(req, res));
  api.get('/opds/shelf/:id', (req, res) => opdsService.sendShelf(req, res));
  api.get('/opds/search', (req, res) => opdsService.sendSearch(req, res));

  api.use((_req, _res, next) => next(notFound('API 接口不存在')));
  api.use(errorMiddleware);

  app.use('/api', api);

  // Unified production hosting: serve built React SPA + PDF worker from Express
  if (fs.existsSync(CLIENT_DIST_DIR)) {
    app.use(express.static(CLIENT_DIST_DIR, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api).*/, (_req, res) => {
      // index.html 每次都要重新校验：重新构建后，普通刷新（F5）就能拿到新的带 hash 的资源
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(CLIENT_DIST_DIR, 'index.html'));
    });
  } else {
    // 开发模式（npm run dev）：前端由 Vite 提供（默认 127.0.0.1:5173），本服务只跑 API。
    // 直接访问 API 端口时自动跳转到前端，避免出现 "Cannot GET /"。
    const devClientPort = Number(process.env.AFTERGLOW_CLIENT_PORT || 5173);
    app.get(/^(?!\/api).*/, (req, res) => {
      const host = req.hostname || '127.0.0.1';
      res.redirect(302, `http://${host}:${devClientPort}/`);
    });
  }

  return {
    app,
    cfg,
    storage,
    getDb,
    bookRepo,
    shelfRepo,
    settingsRepo,
    importService,
    watcher,
    readerService,
    knowledgeService,
    aiService,
    ttsService,
    statsService,
    pinService,
    backupService,
    webdavService,
    opdsService,
    async close() {
      await watcher.stop();
      try {
        db.close();
      } catch {
        /* ignore */
      }
    },
  };
}
