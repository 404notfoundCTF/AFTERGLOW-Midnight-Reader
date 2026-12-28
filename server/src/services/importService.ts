import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { StorageManager } from '../storage/storageManager.js';
import { BookRepository, type BookDto } from '../repositories/bookRepository.js';
import { detectBookFormat } from '../parsers/formatDetector.js';
import { extractBookMetadata } from '../parsers/metadataExtractor.js';
import { generateVirtualCoverSvg } from '../parsers/virtualCover.js';
import { ensureDir, moveFile, nowIso, sanitizeFilename, sha256File, toRel, uuid } from '../utils/fs.js';
import { errorMessage } from '../utils/errors.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('import');

export interface ImportJobRow {
  id: string;
  file_name: string;
  file_size: number;
  format: string;
  source: string;
  status: 'pending' | 'processing' | 'success' | 'duplicate' | 'failed';
  progress: number;
  book_id: string | null;
  duplicate_book_id: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface ImportFileInput {
  tempFilePath: string;
  originalName: string;
  source: 'upload' | 'inbox' | 'seed';
  deleteTempOnDone?: boolean;
  demoKey?: string;
  overrideMeta?: {
    title?: string;
    author?: string;
    description?: string;
    categoryId?: string;
    tags?: string[];
    isFavorite?: boolean;
  };
}

export interface ImportResult {
  job: ImportJobRow;
  book?: BookDto;
  duplicateOf?: BookDto;
}

export class ImportService {
  private paused = false;

  constructor(
    private readonly getDb: () => Database.Database,
    private readonly storage: StorageManager,
    private readonly bookRepo: BookRepository,
  ) {}

  setPaused(p: boolean): void {
    this.paused = p;
  }

  isPaused(): boolean {
    return this.paused;
  }

  createJob(fileName: string, fileSize: number, source: string): ImportJobRow {
    const id = uuid();
    const ts = nowIso();
    const job: ImportJobRow = {
      id,
      file_name: fileName,
      file_size: fileSize,
      format: path.extname(fileName).replace(/^\./, '').toLowerCase(),
      source,
      status: 'pending',
      progress: 0,
      book_id: null,
      duplicate_book_id: null,
      error_message: null,
      created_at: ts,
      updated_at: ts,
    };
    this.getDb()
      .prepare(`
        INSERT INTO import_jobs (id, file_name, file_size, format, source, status, progress, book_id, duplicate_book_id, error_message, created_at, updated_at)
        VALUES (@id, @file_name, @file_size, @format, @source, @status, @progress, @book_id, @duplicate_book_id, @error_message, @created_at, @updated_at)
      `)
      .run(job);
    return job;
  }

  private updateJob(id: string, patch: Partial<ImportJobRow>): ImportJobRow {
    const fields: string[] = ['updated_at = ?'];
    const vals: unknown[] = [nowIso()];
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'id' || k === 'created_at' || k === 'updated_at') continue;
      fields.push(`${k} = ?`);
      vals.push(v);
    }
    vals.push(id);
    this.getDb().prepare(`UPDATE import_jobs SET ${fields.join(', ')} WHERE id = ?`).run(...vals);
    return this.getDb().prepare('SELECT * FROM import_jobs WHERE id = ?').get(id) as ImportJobRow;
  }

  listJobs(limit = 60): ImportJobRow[] {
    return this.getDb()
      .prepare('SELECT * FROM import_jobs ORDER BY created_at DESC LIMIT ?')
      .all(limit) as ImportJobRow[];
  }

  getJob(id: string): ImportJobRow | undefined {
    return this.getDb().prepare('SELECT * FROM import_jobs WHERE id = ?').get(id) as ImportJobRow | undefined;
  }

  async importSingleFile(input: ImportFileInput, existingJobId?: string): Promise<ImportResult> {
    if (this.paused) {
      throw new Error('存储迁移正在进行中，暂时无法导入书籍');
    }

    const stat = await fsp.stat(input.tempFilePath);
    const job = existingJobId
      ? this.updateJob(existingJobId, { status: 'processing', progress: 10, file_size: stat.size })
      : this.createJob(input.originalName, stat.size, input.source);

    this.updateJob(job.id, { status: 'processing', progress: 15 });

    const cleanupTemp = async () => {
      if (input.deleteTempOnDone && fs.existsSync(input.tempFilePath)) {
        await fsp.unlink(input.tempFilePath).catch(() => undefined);
      }
    };

    try {
      if (stat.size === 0) {
        throw new Error('文件为空（0 字节），无法导入');
      }

      // 1. Detect format by magic bytes + extension
      const format = await detectBookFormat(input.tempFilePath, input.originalName);
      if (!format) {
        throw new Error(`不支持的文件格式或损坏文件: ${input.originalName}`);
      }
      this.updateJob(job.id, { format, progress: 30 });

      // 2. Compute SHA-256 and check deduplication
      const sha256 = await sha256File(input.tempFilePath);
      const existing = this.bookRepo.findBySha256(sha256);
      if (existing) {
        await cleanupTemp();
        const dupDto = this.bookRepo.findById(existing.id);
        const updatedJob = this.updateJob(job.id, {
          status: 'duplicate',
          progress: 100,
          duplicate_book_id: existing.id,
          error_message: `书库中已存在相同内容：《${existing.title}》(${existing.archive_no})${existing.deleted_at ? ' [位于回收站]' : ''}`,
        });
        return { job: updatedJob, duplicateOf: dupDto };
      }

      this.updateJob(job.id, { progress: 50 });

      // 3. Move/copy book file into books/
      const bookId = uuid();
      const archiveNo = this.bookRepo.allocateArchiveNo();
      const safeName = sanitizeFilename(input.originalName, `${archiveNo}.${format}`);
      const storedFileName = `${archiveNo}_${bookId.slice(0, 8)}_${safeName}`;
      const bookDir = this.storage.dir('books');
      ensureDir(bookDir);
      const finalBookPath = path.join(bookDir, storedFileName);

      if (input.deleteTempOnDone) {
        await moveFile(input.tempFilePath, finalBookPath);
      } else {
        await fsp.copyFile(input.tempFilePath, finalBookPath);
      }

      const utf8CachePath = path.join(bookDir, `${bookId}.utf8.txt`);
      const indexJsonPath = path.join(bookDir, `${bookId}.chapters.json`);

      // 4. Extract metadata & cover
      this.updateJob(job.id, { progress: 70 });
      let meta;
      try {
        meta = await extractBookMetadata({
          filePath: finalBookPath,
          originalName: input.originalName,
          format,
          utf8CachePath,
        });
      } catch (parseErr) {
        await fsp.unlink(finalBookPath).catch(() => undefined);
        await fsp.unlink(utf8CachePath).catch(() => undefined);
        throw parseErr;
      }

      if (meta.txtIndex) {
        const idxObj = meta.txtIndex as { utf8CacheRel?: string; [k: string]: unknown };
        if (idxObj.utf8CacheRel) {
          idxObj.utf8CacheRel = toRel(this.storage.getRoot(), idxObj.utf8CacheRel);
        }
        await fsp.writeFile(indexJsonPath, JSON.stringify(idxObj), 'utf8');
      }

      const finalTitle = input.overrideMeta?.title || meta.title;
      const finalAuthor = input.overrideMeta?.author || meta.author;
      const finalDesc = input.overrideMeta?.description ?? meta.description;

      // 5. Save real cover or generate virtual SVG cover
      const coversDir = this.storage.dir('covers');
      ensureDir(coversDir);
      let coverRelPath: string;
      let coverIsVirtual = 0;

      if (meta.coverBuffer && meta.coverBuffer.length > 0) {
        const ext = (meta.coverExt || '.jpg').replace(/[^a-z0-9.]/gi, '');
        const coverFile = path.join(coversDir, `${bookId}${ext}`);
        await fsp.writeFile(coverFile, meta.coverBuffer);
        coverRelPath = toRel(this.storage.getRoot(), coverFile);
      } else {
        const svg = generateVirtualCoverSvg({
          title: finalTitle,
          author: finalAuthor,
          archiveNo,
          format,
        });
        const coverFile = path.join(coversDir, `${bookId}.svg`);
        await fsp.writeFile(coverFile, svg, 'utf8');
        coverRelPath = toRel(this.storage.getRoot(), coverFile);
        coverIsVirtual = 1;
      }

      this.updateJob(job.id, { progress: 90 });

      // 6. Persist to SQLite
      const importedAt = nowIso();
      this.bookRepo.insert({
        id: bookId,
        archive_no: archiveNo,
        title: finalTitle,
        author: finalAuthor,
        description: finalDesc,
        language: meta.language,
        format,
        file_path: toRel(this.storage.getRoot(), finalBookPath),
        file_name: safeName,
        file_size: stat.size,
        sha256,
        cover_path: coverRelPath,
        cover_is_virtual: coverIsVirtual,
        encoding: meta.encoding ?? null,
        chapter_count: meta.chapterCount,
        word_count: meta.wordCount,
        page_count: meta.pageCount,
        category_id: input.overrideMeta?.categoryId ?? null,
        is_favorite: input.overrideMeta?.isFavorite ? 1 : 0,
        is_demo: input.source === 'seed' ? 1 : 0,
        demo_key: input.demoKey ?? null,
        imported_at: importedAt,
        last_read_at: null,
        deleted_at: null,
      });

      if (input.overrideMeta?.tags?.length) {
        this.bookRepo.updateMetadata(bookId, { tags: input.overrideMeta.tags });
      }

      const book = this.bookRepo.findById(bookId);
      const doneJob = this.updateJob(job.id, {
        status: 'success',
        progress: 100,
        book_id: bookId,
      });
      log.info('Imported book', { archiveNo, title: finalTitle, format, source: input.source });
      return { job: doneJob, book };
    } catch (e) {
      await cleanupTemp();
      const msg = errorMessage(e);
      const failJob = this.updateJob(job.id, {
        status: 'failed',
        progress: 100,
        error_message: msg,
      });
      log.warn('Book import failed', { fileName: input.originalName, error: msg });
      return { job: failJob };
    }
  }
}
