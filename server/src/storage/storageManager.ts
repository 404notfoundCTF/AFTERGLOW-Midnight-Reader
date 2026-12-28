import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { writeFileConfig, readFileConfig, resolveFromRoot, type RuntimeConfig } from '../config/index.js';
import { ensureDir, dirSize, isInside, sha256File, listFiles } from '../utils/fs.js';
import { badRequest, conflict, errorMessage } from '../utils/errors.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('storage');

export const STORAGE_SUBDIRS = [
  'books',
  'covers',
  'fonts',
  'inbox',
  'database',
  'backups',
  'trash',
  'temp',
] as const;

export type StorageSubdir = (typeof STORAGE_SUBDIRS)[number];

export interface StorageUsage {
  storageRoot: string;
  writable: boolean;
  lockedByEnv: boolean;
  diskTotalBytes: number | null;
  diskFreeBytes: number | null;
  libraryBytes: number;
  booksBytes: number;
  coversBytes: number;
  fontsBytes: number;
  backupsBytes: number;
  databaseBytes: number;
  bookCount: number;
  trashCount: number;
}

export class StorageManager {
  constructor(private root: string) {
    this.ensureStructure();
  }

  getRoot(): string {
    return this.root;
  }

  setRoot(nextRoot: string): void {
    this.root = nextRoot;
    this.ensureStructure();
  }

  dir(sub: StorageSubdir): string {
    return path.join(this.root, sub);
  }

  dbPath(): string {
    return path.join(this.dir('database'), 'afterglow.db');
  }

  ensureStructure(targetRoot = this.root): void {
    ensureDir(targetRoot);
    for (const sub of STORAGE_SUBDIRS) {
      ensureDir(path.join(targetRoot, sub));
    }
  }

  async checkWritable(targetRoot = this.root): Promise<boolean> {
    try {
      ensureDir(targetRoot);
      const probe = path.join(targetRoot, `.write-probe-${process.pid}-${Date.now()}`);
      await fsp.writeFile(probe, 'ok', 'utf8');
      await fsp.unlink(probe);
      return true;
    } catch {
      return false;
    }
  }

  async getUsage(db: Database.Database, lockedByEnv: boolean): Promise<StorageUsage> {
    const writable = await this.checkWritable(this.root);
    let diskTotalBytes: number | null = null;
    let diskFreeBytes: number | null = null;
    try {
      const stats = fs.statfsSync(this.root);
      diskTotalBytes = Number(stats.blocks) * Number(stats.bsize);
      diskFreeBytes = Number(stats.bavail) * Number(stats.bsize);
    } catch {
      /* ignore on platforms without statfs */
    }

    const [books, covers, fonts, backups, dbDir] = await Promise.all([
      dirSize(this.dir('books')),
      dirSize(this.dir('covers')),
      dirSize(this.dir('fonts')),
      dirSize(this.dir('backups')),
      dirSize(this.dir('database')),
    ]);
    const libraryBytes = books.bytes + covers.bytes + fonts.bytes + backups.bytes + dbDir.bytes;

    const bookCount = (db.prepare('SELECT COUNT(*) AS c FROM books WHERE deleted_at IS NULL').get() as { c: number }).c;
    const trashCount = (db.prepare('SELECT COUNT(*) AS c FROM books WHERE deleted_at IS NOT NULL').get() as { c: number }).c;

    return {
      storageRoot: this.root,
      writable,
      lockedByEnv,
      diskTotalBytes,
      diskFreeBytes,
      libraryBytes,
      booksBytes: books.bytes,
      coversBytes: covers.bytes,
      fontsBytes: fonts.bytes,
      backupsBytes: backups.bytes,
      databaseBytes: dbDir.bytes,
      bookCount,
      trashCount,
    };
  }
}

export interface MigrateOptions {
  targetPath: string;
  mode: 'switch' | 'migrate';
  cfg: RuntimeConfig;
  storage: StorageManager;
  getDb: () => Database.Database;
  reconnectDb: (newDbFile: string) => Database.Database;
  pauseBackground: () => Promise<void>;
  resumeBackground: () => Promise<void>;
  /** Internal test hook: inject failure before atomic config switch to verify rollback */
  __simulateFailureAfterCopy?: boolean;
}

export interface MigrateResult {
  previousRoot: string;
  newRoot: string;
  mode: 'switch' | 'migrate';
  copiedFiles: number;
  verifiedSha256: boolean;
  dbIntegrity: string;
}

const COPY_DIRS: StorageSubdir[] = ['books', 'covers', 'fonts', 'backups', 'trash', 'inbox'];

export async function switchOrMigrateStorage(opts: MigrateOptions): Promise<MigrateResult> {
  if (opts.cfg.storageLockedByEnv) {
    throw conflict('当前存储路径由环境变量 AFTERGLOW_DATA_DIR 锁定，请在 .env 中修改后重启', 'STORAGE_LOCKED_BY_ENV');
  }
  const rawTarget = opts.targetPath?.trim();
  if (!rawTarget) throw badRequest('请提供有效的目标存储路径', 'INVALID_PATH');

  const resolvedTarget = resolveFromRoot(rawTarget);
  const currentRoot = path.resolve(opts.storage.getRoot());

  if (path.resolve(resolvedTarget) === currentRoot) {
    throw badRequest('目标路径与当前存储路径相同', 'SAME_PATH');
  }
  if (opts.mode === 'migrate' && (isInside(currentRoot, resolvedTarget) || isInside(resolvedTarget, currentRoot))) {
    throw badRequest('迁移目标路径不能与当前存储目录互相包含', 'NESTED_PATH');
  }

  // 1. Validate target exists or can be created and is writable
  try {
    opts.storage.ensureStructure(resolvedTarget);
  } catch (e) {
    throw badRequest(`无法创建目标目录：${errorMessage(e)}`, 'TARGET_NOT_CREATABLE');
  }
  if (!(await opts.storage.checkWritable(resolvedTarget))) {
    throw badRequest('目标目录不可写，请检查磁盘权限', 'TARGET_NOT_WRITABLE');
  }

  const prevFileCfg = readFileConfig(opts.cfg.configPath);
  const nextDbFile = path.join(resolvedTarget, 'database', 'afterglow.db');

  if (opts.mode === 'switch') {
    await opts.pauseBackground();
    try {
      opts.reconnectDb(nextDbFile);
      opts.storage.setRoot(resolvedTarget);
      writeFileConfig(opts.cfg.configPath, { ...prevFileCfg, storagePath: resolvedTarget });
      opts.cfg.storagePath = resolvedTarget;
      opts.cfg.storageRoot = resolvedTarget;
      log.info('Switched storage root', { previousRoot: currentRoot, newRoot: resolvedTarget });
      return {
        previousRoot: currentRoot,
        newRoot: resolvedTarget,
        mode: 'switch',
        copiedFiles: 0,
        verifiedSha256: false,
        dbIntegrity: 'ok',
      };
    } catch (e) {
      // Rollback to previous root
      opts.storage.setRoot(currentRoot);
      opts.reconnectDb(path.join(currentRoot, 'database', 'afterglow.db'));
      writeFileConfig(opts.cfg.configPath, prevFileCfg);
      throw e;
    } finally {
      await opts.resumeBackground();
    }
  }

  // ── Safe atomic migration ────────────────────────────────────────
  await opts.pauseBackground();
  const copiedTargets: string[] = [];
  let copiedFiles = 0;

  try {
    // 2. Consistent SQLite snapshot via Backup API (safe with WAL)
    const liveDb = opts.getDb();
    if (fs.existsSync(nextDbFile)) {
      throw conflict('目标目录 database/ 中已存在数据库文件，为防止覆盖请清空或改用“仅切换目录”', 'TARGET_DB_EXISTS');
    }
    await liveDb.backup(nextDbFile);
    copiedTargets.push(nextDbFile);

    // 3. Copy books, covers, fonts, backups, trash, inbox and verify SHA-256
    for (const sub of COPY_DIRS) {
      const srcDir = path.join(currentRoot, sub);
      const dstDir = path.join(resolvedTarget, sub);
      const relFiles = await listFiles(srcDir);
      for (const rel of relFiles) {
        const srcFile = path.join(srcDir, rel);
        const dstFile = path.join(dstDir, rel);
        ensureDir(path.dirname(dstFile));
        const srcHash = await sha256File(srcFile);
        await fsp.copyFile(srcFile, dstFile);
        copiedTargets.push(dstFile);
        const dstHash = await sha256File(dstFile);
        if (srcHash !== dstHash) {
          throw new Error(`SHA-256 校验失败: ${rel}`);
        }
        copiedFiles++;
      }
    }

    // Also copy machine secret key file if present
    const keyName = '.archive-secret.key';
    const srcKey = path.join(currentRoot, keyName);
    if (fs.existsSync(srcKey)) {
      const dstKey = path.join(resolvedTarget, keyName);
      const h1 = await sha256File(srcKey);
      await fsp.copyFile(srcKey, dstKey);
      copiedTargets.push(dstKey);
      if ((await sha256File(dstKey)) !== h1) throw new Error('密钥文件 SHA-256 校验失败');
      copiedFiles++;
    }

    if (opts.__simulateFailureAfterCopy) {
      throw new Error('Injected migration failure for rollback verification');
    }

    // 4. Reconnect to target DB and run PRAGMA integrity_check
    const newDb = opts.reconnectDb(nextDbFile);
    const check = newDb.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    if (!check || check.integrity_check !== 'ok') {
      throw new Error(`目标数据库完整性校验未通过: ${JSON.stringify(check)}`);
    }

    // 5. Atomically update config.json and verify query succeeds
    const testCount = (newDb.prepare('SELECT COUNT(*) AS c FROM books').get() as { c: number }).c;
    log.info('Target DB verified', { bookRows: testCount, copiedFiles });

    writeFileConfig(opts.cfg.configPath, { ...prevFileCfg, storagePath: resolvedTarget });
    opts.storage.setRoot(resolvedTarget);
    opts.cfg.storagePath = resolvedTarget;
    opts.cfg.storageRoot = resolvedTarget;

    return {
      previousRoot: currentRoot,
      newRoot: resolvedTarget,
      mode: 'migrate',
      copiedFiles,
      verifiedSha256: true,
      dbIntegrity: check.integrity_check,
    };
  } catch (e) {
    log.error('Storage migration failed, rolling back', { error: errorMessage(e) });
    // Rollback config & reconnect original DB (original files were never deleted!)
    try {
      opts.storage.setRoot(currentRoot);
      opts.reconnectDb(path.join(currentRoot, 'database', 'afterglow.db'));
      writeFileConfig(opts.cfg.configPath, prevFileCfg);
    } catch (rbErr) {
      log.error('Rollback step encountered error', { error: errorMessage(rbErr) });
    }
    // Clean partial files written to target during failed attempt
    for (const f of copiedTargets.reverse()) {
      await fsp.unlink(f).catch(() => undefined);
    }
    throw badRequest(`存储迁移失败并已安全回滚到原目录：${errorMessage(e)}`, 'MIGRATION_ROLLED_BACK');
  } finally {
    await opts.resumeBackground();
  }
}
