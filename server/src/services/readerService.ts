import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { StorageManager } from '../storage/storageManager.js';
import type { BookRepository } from '../repositories/bookRepository.js';
import {
  buildTxtIndex,
  decodeBuffer,
  detectTxtEncoding,
  readTxtChapterSlice,
  SUPPORTED_TXT_ENCODINGS,
  type TxtIndexData,
} from '../parsers/txtParser.js';
import { inspectCbz, inspectCbr, readCbzPage, readCbrPage } from '../parsers/comicParser.js';
import { safeJoin } from '../utils/fs.js';
import { badRequest, notFound } from '../utils/errors.js';

export interface ReaderManifest {
  bookId: string;
  title: string;
  author: string;
  format: string;
  encoding: string | null;
  supportedEncodings: readonly string[];
  chapters: Array<{ index: number; title: string; charLength?: number }>;
  pageCount: number;
  fileUrl: string;
  progress: {
    percentage: number;
    locator: string;
    chapterIndex: number;
    chapterTitle: string;
    pageNumber: number;
    totalPages: number;
  };
}

export class ReaderService {
  constructor(
    private readonly getDb: () => Database.Database,
    private readonly storage: StorageManager,
    private readonly bookRepo: BookRepository,
  ) {}

  private bookFileAbs(rel: string): string {
    return safeJoin(this.storage.getRoot(), rel);
  }

  private txtPaths(bookId: string): { indexPath: string; utf8Path: string } {
    const booksDir = this.storage.dir('books');
    return {
      indexPath: path.join(booksDir, `${bookId}.chapters.json`),
      utf8Path: path.join(booksDir, `${bookId}.utf8.txt`),
    };
  }

  private async ensureTxtIndex(bookId: string, originalAbs: string, encodingOverride?: string): Promise<TxtIndexData> {
    const { indexPath, utf8Path } = this.txtPaths(bookId);
    if (!encodingOverride && fs.existsSync(indexPath)) {
      const raw = JSON.parse(await fsp.readFile(indexPath, 'utf8')) as TxtIndexData;
      return raw;
    }
    const { index } = await buildTxtIndex(originalAbs, utf8Path, encodingOverride);
    if (index.utf8CacheRel) {
      index.utf8CacheRel = path.relative(this.storage.getRoot(), utf8Path).split(path.sep).join('/');
    }
    await fsp.writeFile(indexPath, JSON.stringify(index), 'utf8');
    this.getDb()
      .prepare('UPDATE books SET encoding = ?, chapter_count = ?, word_count = ? WHERE id = ?')
      .run(index.encoding, index.chapters.length, index.wordCount, bookId);
    return index;
  }

  private getTxtReadTarget(bookId: string, originalAbs: string, idx: TxtIndexData): string {
    if (idx.utf8CacheRel) {
      const p = this.bookFileAbs(idx.utf8CacheRel);
      if (fs.existsSync(p)) return p;
    }
    const { utf8Path } = this.txtPaths(bookId);
    if (idx.encoding !== 'utf8' && fs.existsSync(utf8Path)) return utf8Path;
    return originalAbs;
  }

  async getManifest(bookId: string): Promise<ReaderManifest> {
    const book = this.bookRepo.findById(bookId);
    if (!book || book.deleted_at) throw notFound('未找到该藏书');

    const absFile = this.bookFileAbs(book.file_path);
    if (!fs.existsSync(absFile)) throw notFound('书籍原文件缺失，请检查存储目录');

    let chapters: Array<{ index: number; title: string; charLength?: number }> = [];
    let pageCount = book.page_count;

    if (book.format === 'txt') {
      const idx = await this.ensureTxtIndex(book.id, absFile);
      chapters = idx.chapters.map((c) => ({ index: c.index, title: c.title, charLength: c.charLength }));
    } else if (book.format === 'md' || book.format === 'html') {
      const buf = await fsp.readFile(absFile);
      const text = decodeBuffer(buf, detectTxtEncoding(buf.subarray(0, 65536)));
      if (book.format === 'md') {
        const matches = Array.from(text.matchAll(/^\s{0,3}(#{1,3})\s+(.+)$/gm));
        if (matches.length > 0) {
          chapters = matches.map((m, i) => {
            const start = m.index ?? 0;
            const end = i + 1 < matches.length ? (matches[i + 1].index ?? text.length) : text.length;
            return {
              index: i,
              title: m[2].trim(),
              charLength: Math.max(1, end - start),
            };
          });
        } else {
          chapters = [{ index: 0, title: book.title, charLength: Math.max(1, text.length) }];
        }
      } else {
        chapters = [{ index: 0, title: book.title, charLength: Math.max(1, text.length) }];
      }
    } else if (book.format === 'cbz') {
      const info = await inspectCbz(absFile);
      pageCount = info.pages.length;
      chapters = info.pages.map((p, i) => ({ index: i, title: `P.${String(i + 1).padStart(3, '0')} ${path.posix.basename(p)}` }));
    } else if (book.format === 'cbr') {
      const info = await inspectCbr(absFile);
      pageCount = info.pages.length;
      chapters = info.pages.map((p, i) => ({ index: i, title: `P.${String(i + 1).padStart(3, '0')} ${path.posix.basename(p)}` }));
    }

    const rp = this.getDb()
      .prepare('SELECT * FROM reading_progress WHERE book_id = ?')
      .get(bookId) as
      | { percentage: number; locator: string; chapter_index: number; chapter_title: string; page_number: number; total_pages: number }
      | undefined;

    return {
      bookId: book.id,
      title: book.title,
      author: book.author,
      format: book.format,
      encoding: book.encoding,
      supportedEncodings: SUPPORTED_TXT_ENCODINGS,
      chapters,
      pageCount,
      fileUrl: `/api/books/${book.id}/file`,
      progress: {
        percentage: rp?.percentage ?? 0,
        locator: rp?.locator ?? '',
        chapterIndex: rp?.chapter_index ?? 0,
        chapterTitle: rp?.chapter_title ?? '',
        pageNumber: rp?.page_number ?? 0,
        totalPages: rp?.total_pages ?? pageCount,
      },
    };
  }

  async getContents(bookId: string, chapterIndex = 0): Promise<{
    format: string;
    chapterIndex: number;
    chapterTitle: string;
    totalChapters: number;
    content?: string;
    pages?: Array<{ index: number; url: string; name: string }>;
  }> {
    const book = this.bookRepo.findById(bookId);
    if (!book || book.deleted_at) throw notFound('未找到该藏书');
    const absFile = this.bookFileAbs(book.file_path);

    if (book.format === 'txt') {
      const idx = await this.ensureTxtIndex(book.id, absFile);
      const safeIdx = Math.max(0, Math.min(chapterIndex, idx.chapters.length - 1));
      const ch = idx.chapters[safeIdx];
      const readTarget = this.getTxtReadTarget(book.id, absFile, idx);
      const content = ch ? await readTxtChapterSlice(readTarget, ch) : '';
      return {
        format: 'txt',
        chapterIndex: safeIdx,
        chapterTitle: ch?.title ?? '全文',
        totalChapters: idx.chapters.length,
        content,
      };
    }

    if (book.format === 'md' || book.format === 'html') {
      const buf = await fsp.readFile(absFile);
      const enc = detectTxtEncoding(buf.subarray(0, 65536));
      const content = decodeBuffer(buf, enc);
      return {
        format: book.format,
        chapterIndex: 0,
        chapterTitle: book.title,
        totalChapters: 1,
        content,
      };
    }

    if (book.format === 'cbz' || book.format === 'cbr') {
      const info = book.format === 'cbz' ? await inspectCbz(absFile) : await inspectCbr(absFile);
      return {
        format: book.format,
        chapterIndex: 0,
        chapterTitle: book.title,
        totalChapters: info.pages.length,
        pages: info.pages.map((name, i) => ({
          index: i,
          name: path.posix.basename(name),
          url: `/api/reader/${book.id}/page/${i}`,
        })),
      };
    }

    throw badRequest(`格式 ${book.format.toUpperCase()} 请通过 /api/books/${bookId}/file 在客户端适配器中加载`);
  }

  async getComicPage(bookId: string, pageIndex: number): Promise<{ buffer: Buffer; ext: string }> {
    const book = this.bookRepo.findById(bookId);
    if (!book || book.deleted_at) throw notFound('未找到该藏书');
    const absFile = this.bookFileAbs(book.file_path);
    if (book.format === 'cbz') return readCbzPage(absFile, pageIndex);
    if (book.format === 'cbr') return readCbrPage(absFile, pageIndex);
    throw badRequest('该书籍不是漫画压缩格式');
  }

  async reencodeTxt(bookId: string, encoding: string): Promise<ReaderManifest> {
    const book = this.bookRepo.findById(bookId);
    if (!book || book.deleted_at) throw notFound('未找到该藏书');
    if (book.format !== 'txt') throw badRequest('仅 TXT 文件支持手动切换字符编码');
    const absFile = this.bookFileAbs(book.file_path);
    await this.ensureTxtIndex(book.id, absFile, encoding);
    return this.getManifest(bookId);
  }

  async searchTxt(bookId: string, query: string): Promise<Array<{ chapterIndex: number; chapterTitle: string; snippet: string }>> {
    const q = query.trim();
    if (!q) return [];
    const book = this.bookRepo.findById(bookId);
    if (!book || book.deleted_at) throw notFound('未找到该藏书');
    const absFile = this.bookFileAbs(book.file_path);
    const results: Array<{ chapterIndex: number; chapterTitle: string; snippet: string }> = [];
    const lowerQ = q.toLowerCase();

    if (book.format === 'txt') {
      const idx = await this.ensureTxtIndex(book.id, absFile);
      const readTarget = this.getTxtReadTarget(book.id, absFile, idx);
      for (const ch of idx.chapters) {
        if (results.length >= 60) break;
        const text = await readTxtChapterSlice(readTarget, ch);
        let pos = 0;
        const lower = text.toLowerCase();
        while (results.length < 60) {
          const hit = lower.indexOf(lowerQ, pos);
          if (hit === -1) break;
          const start = Math.max(0, hit - 36);
          const end = Math.min(text.length, hit + q.length + 54);
          results.push({
            chapterIndex: ch.index,
            chapterTitle: ch.title,
            snippet: text.slice(start, end).replace(/\s+/g, ' '),
          });
          pos = hit + q.length;
        }
      }
      return results;
    }

    if (book.format === 'md' || book.format === 'html') {
      const buf = await fsp.readFile(absFile);
      const text = decodeBuffer(buf, detectTxtEncoding(buf.subarray(0, 65536)));
      const lower = text.toLowerCase();
      let pos = 0;
      while (results.length < 60) {
        const hit = lower.indexOf(lowerQ, pos);
        if (hit === -1) break;
        const start = Math.max(0, hit - 36);
        const end = Math.min(text.length, hit + q.length + 54);
        results.push({
          chapterIndex: 0,
          chapterTitle: book.title,
          snippet: text.slice(start, end).replace(/\s+/g, ' '),
        });
        pos = hit + q.length;
      }
    }

    return results;
  }
}
