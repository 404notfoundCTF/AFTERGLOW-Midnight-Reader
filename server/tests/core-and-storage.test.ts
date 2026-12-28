import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import iconv from 'iconv-lite';
import yazl from 'yazl';
import { DEFAULT_CONFIG, type RuntimeConfig } from '../src/config/index.js';
import { createAppContext } from '../src/app.js';
import { switchOrMigrateStorage } from '../src/storage/storageManager.js';
import { setLogSilent } from '../src/utils/logger.js';

setLogSilent(true);

const tempRoots: string[] = [];

async function makeTempCfg(seedDemoBooks = true): Promise<{ root: string; cfg: RuntimeConfig }> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ma-test-'));
  tempRoots.push(root);
  const storageRoot = path.join(root, 'library_data');
  const configPath = path.join(root, 'config.json');
  const cfg: RuntimeConfig = {
    ...DEFAULT_CONFIG,
    storagePath: storageRoot,
    storageRoot,
    configPath,
    storageLockedByEnv: false,
    nodeEnv: 'test',
    seedDemoBooks,
  };
  await fsp.writeFile(configPath, JSON.stringify(DEFAULT_CONFIG, null, 2));
  return { root, cfg };
}

afterEach(async () => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()!;
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe('Phase 1: SQLite, Demo Books, Import, TXT Encoding, Migration & Watcher', () => {
  it('initializes WAL + FK + migrations, seeds 6 real demo books idempotently, and persists across restart', async () => {
    const { cfg } = await makeTempCfg(true);
    const ctx1 = await createAppContext(cfg, { skipWatcher: true });

    const wal = ctx1.getDb().pragma('journal_mode', { simple: true });
    const fk = ctx1.getDb().pragma('foreign_keys', { simple: true });
    expect(String(wal).toLowerCase()).toBe('wal');
    expect(fk).toBe(1);

    const books1 = ctx1.bookRepo.list({});
    expect(books1.length).toBe(6);
    for (const b of books1) {
      const absBook = path.join(cfg.storageRoot, b.file_path);
      expect(fs.existsSync(absBook)).toBe(true);
      expect(fs.statSync(absBook).size).toBeGreaterThan(0);
    }

    // Verify GBK demo book decoded cleanly without mojibake
    const gbkBook = books1.find((b) => b.file_name.includes('GBK'));
    expect(gbkBook).toBeDefined();
    expect(gbkBook!.encoding).toMatch(/gbk|gb18030/i);
    const gbkCh = await ctx1.readerService.getContents(gbkBook!.id, 0);
    expect(gbkCh.content).toContain('第一回 深夜投递窗口');
    expect(gbkCh.content).toContain('星尘投递处');

    // Verify EPUB extracted title & cover
    const epubBook = books1.find((b) => b.format === 'epub');
    expect(epubBook).toBeDefined();
    expect(epubBook!.title).toBe('玻璃海纪事');
    expect(epubBook!.cover_is_virtual).toBe(0);

    await ctx1.close();

    // Restart on same DB: count must stay 6 (idempotent seed)
    const ctx2 = await createAppContext(cfg, { skipWatcher: true });
    expect(ctx2.bookRepo.list({}).length).toBe(6);
    await ctx2.close();
  });

  it('deduplicates identical content via SHA-256 regardless of filename & handles GBK chapter splitting', async () => {
    const { root, cfg } = await makeTempCfg(false);
    const ctx = await createAppContext(cfg, { skipWatcher: true });

    const sampleGbk = path.join(root, 'book_one.txt');
    const txt = '第一章 启程\n这是第一段中文。\n\n第二章 归来\n这是第二段中文。';
    await fsp.writeFile(sampleGbk, iconv.encode(txt, 'gbk'));

    const r1 = await ctx.importService.importSingleFile({
      tempFilePath: sampleGbk,
      originalName: 'book_one.txt',
      source: 'upload',
    });
    expect(r1.job.status).toBe('success');
    expect(r1.book?.chapter_count).toBe(2);

    // Different filename, identical content -> SHA-256 duplicate
    const copyPath = path.join(root, 'renamed_copy.txt');
    await fsp.copyFile(sampleGbk, copyPath);
    const r2 = await ctx.importService.importSingleFile({
      tempFilePath: copyPath,
      originalName: 'renamed_copy.txt',
      source: 'upload',
    });
    expect(r2.job.status).toBe('duplicate');
    expect(r2.duplicateOf?.id).toBe(r1.book?.id);
    expect(ctx.bookRepo.list({}).length).toBe(1);

    await ctx.close();
  });

  it('performs safe atomic storage migration with SHA-256 verification and rolls back cleanly on failure', async () => {
    const { root, cfg } = await makeTempCfg(true);
    const ctx = await createAppContext(cfg, { skipWatcher: true });
    const origRoot = ctx.storage.getRoot();
    const failTarget = path.join(root, 'fail_target');
    const okTarget = path.join(root, 'migrated_library');

    let liveDb = ctx.getDb();
    const getDb = () => liveDb;
    const reconnectDb = (p: string) => {
      try {
        liveDb.close();
      } catch {
        /* ignore */
      }
      const DatabaseCtor = Database;
      liveDb = new DatabaseCtor(p);
      return liveDb;
    };

    // 1. Injected failure -> must rollback and preserve original 6 books
    await expect(
      switchOrMigrateStorage({
        targetPath: failTarget,
        mode: 'migrate',
        cfg,
        storage: ctx.storage,
        getDb,
        reconnectDb,
        pauseBackground: async () => undefined,
        resumeBackground: async () => undefined,
        __simulateFailureAfterCopy: true,
      }),
    ).rejects.toThrow();

    expect(ctx.storage.getRoot()).toBe(origRoot);
    expect((getDb().prepare('SELECT COUNT(*) AS c FROM books').get() as { c: number }).c).toBe(6);

    // 2. Real migration -> must copy files, verify SHA-256 & integrity_check, and switch root
    const res = await switchOrMigrateStorage({
      targetPath: okTarget,
      mode: 'migrate',
      cfg,
      storage: ctx.storage,
      getDb,
      reconnectDb,
      pauseBackground: async () => undefined,
      resumeBackground: async () => undefined,
    });
    expect(res.verifiedSha256).toBe(true);
    expect(res.dbIntegrity).toBe('ok');
    expect(res.copiedFiles).toBeGreaterThanOrEqual(6);
    expect(ctx.storage.getRoot()).toBe(okTarget);
    expect(fs.existsSync(path.join(okTarget, 'database', 'afterglow.db'))).toBe(true);
    expect((getDb().prepare('SELECT COUNT(*) AS c FROM books').get() as { c: number }).c).toBe(6);

    try {
      liveDb.close();
    } catch {
      /* ignore */
    }
    await ctx.close().catch(() => undefined);
  });

  it('auto-imports files dropped into library_data/inbox/ via Chokidar watcher', async () => {
    const { cfg } = await makeTempCfg(false);
    const ctx = await createAppContext(cfg, { skipWatcher: false, skipSeed: true });

    const inboxFile = path.join(cfg.storageRoot, 'inbox', 'auto_watched.md');
    await fsp.writeFile(inboxFile, '# 自动入库测试\n\n由 Chokidar 监听自动归档。\n', 'utf8');

    // Wait up to 6s for chokidar awaitWriteFinish + debounce + import
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      if (ctx.bookRepo.list({}).length >= 1) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    const books = ctx.bookRepo.list({});
    expect(books.length).toBe(1);
    expect(books[0].title).toBe('自动入库测试');
    await ctx.close();
  });

  it('extracts EPUB first-spine-page <img> cover automatically when OPF has no cover-image meta', async () => {
    const { root, cfg } = await makeTempCfg(false);
    const ctx = await createAppContext(cfg, { skipWatcher: true });

    const epubPath = path.join(root, 'first_page_cover.epub');
    const png1x1 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8bQAAAAASUVORK5CYII=',
      'base64',
    );
    await new Promise<void>((resolve, reject) => {
      const zip = new yazl.ZipFile();
      const out = fs.createWriteStream(epubPath);
      out.on('error', reject);
      out.on('close', resolve);
      zip.outputStream.pipe(out);
      zip.addBuffer(Buffer.from('application/epub+zip', 'ascii'), 'mimetype', { compress: false });
      zip.addBuffer(
        Buffer.from(
          '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
          'utf8',
        ),
        'META-INF/container.xml',
      );
      zip.addBuffer(
        Buffer.from(
          `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>首页封面测试</dc:title><dc:creator>测试作者</dc:creator></metadata>
  <manifest>
    <item id="p1" href="text/p1.xhtml" media-type="application/xhtml+xml"/>
    <item id="img1" href="images/titlepage.png" media-type="image/png"/>
  </manifest>
  <spine><itemref idref="p1"/></spine>
</package>`,
          'utf8',
        ),
        'OEBPS/content.opf',
      );
      zip.addBuffer(
        Buffer.from('<html xmlns="http://www.w3.org/1999/xhtml"><body><div><img src="../images/titlepage.png" alt="cover"/></div></body></html>', 'utf8'),
        'OEBPS/text/p1.xhtml',
      );
      zip.addBuffer(png1x1, 'OEBPS/images/titlepage.png');
      zip.end();
    });

    const res = await ctx.importService.importSingleFile({
      tempFilePath: epubPath,
      originalName: 'first_page_cover.epub',
      source: 'upload',
    });
    expect(res.job.status).toBe('success');
    expect(res.book?.cover_is_virtual).toBe(0);
    expect(res.book?.cover_path).toMatch(/\.png$/i);
    await ctx.close();
  });
});
