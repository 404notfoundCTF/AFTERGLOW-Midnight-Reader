import fsp from 'node:fs/promises';
import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import type { BookFormat } from './formatDetector.js';
import { parseEpubMetadata } from './epubParser.js';
import { inspectCbz, inspectCbr } from './comicParser.js';
import { buildTxtIndex, decodeBuffer, detectTxtEncoding } from './txtParser.js';

export interface ParsedBookMetadata {
  title: string;
  author: string;
  description: string;
  language: string;
  encoding?: string;
  chapterCount: number;
  wordCount: number;
  pageCount: number;
  coverBuffer?: Buffer;
  coverExt?: string;
  txtIndex?: unknown;
}

function stripExt(name: string): string {
  return path.basename(name, path.extname(name)).replace(/[_]+/g, ' ').trim() || '未命名藏书';
}

function escapeReg(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function parsePdfMeta(filePath: string): Promise<{ title?: string; author?: string; pageCount: number }> {
  try {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const data = new Uint8Array(await fsp.readFile(filePath));
    const loadingTask = pdfjs.getDocument({ data, verbosity: 0, disableFontFace: true, isEvalSupported: false });
    const doc = await loadingTask.promise;
    const meta = await doc.getMetadata().catch(() => null);
    const info = (meta?.info ?? {}) as Record<string, unknown>;
    const pageCount = doc.numPages || 0;
    await doc.destroy();
    return {
      title: typeof info.Title === 'string' && info.Title.trim() ? info.Title.trim() : undefined,
      author: typeof info.Author === 'string' && info.Author.trim() ? info.Author.trim() : undefined,
      pageCount,
    };
  } catch {
    return { pageCount: 0 };
  }
}

async function parseMarkdownMeta(filePath: string): Promise<{ title?: string; description: string; wordCount: number; chapters: number }> {
  const buf = await fsp.readFile(filePath);
  const enc = detectTxtEncoding(buf.subarray(0, 65536));
  const text = decodeBuffer(buf, enc);
  const h1 = text.match(/^\s*#\s+(.+)$/m);
  const headings = text.match(/^\s{0,3}#{1,3}\s+.+$/gm) ?? [];
  const plain = text.replace(/[#>*`_\-\[\]()]/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    title: h1?.[1]?.trim(),
    description: plain.slice(0, 220),
    wordCount: text.replace(/\s+/g, '').length,
    chapters: Math.max(1, headings.length),
  };
}

async function parseHtmlMeta(filePath: string): Promise<{ title?: string; description: string; wordCount: number }> {
  const buf = await fsp.readFile(filePath);
  const enc = detectTxtEncoding(buf.subarray(0, 65536));
  const html = decodeBuffer(buf, enc);
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return {
    title: titleMatch?.[1]?.trim(),
    description: text.slice(0, 220),
    wordCount: text.replace(/\s+/g, '').length,
  };
}

async function parseFb2Meta(filePath: string): Promise<{
  title?: string;
  author?: string;
  description?: string;
  language?: string;
  coverBuffer?: Buffer;
  coverExt?: string;
}> {
  try {
    const buf = await fsp.readFile(filePath);
    const enc = detectTxtEncoding(buf.subarray(0, 8192));
    const xmlStr = decodeBuffer(buf, enc);
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', textNodeName: '#text', removeNSPrefix: true });
    const parsed = parser.parse(xmlStr);
    const fb = parsed?.FictionBook;
    const ti = fb?.description?.['title-info'];
    const title = typeof ti?.['book-title'] === 'string' ? ti['book-title'].trim() : undefined;
    const au = Array.isArray(ti?.author) ? ti.author[0] : ti?.author;
    const author = au ? [au['first-name'], au['middle-name'], au['last-name']].filter(Boolean).join(' ').trim() : undefined;
    const lang = typeof ti?.lang === 'string' ? ti.lang.trim() : undefined;

    let coverBuffer: Buffer | undefined;
    let coverExt: string | undefined;
    const covImg = ti?.coverpage?.image;
    const hrefRaw = String(covImg?.['@_href'] ?? covImg?.['@_l:href'] ?? '').replace(/^#/, '');
    if (hrefRaw && fb?.binary) {
      const binaries = Array.isArray(fb.binary) ? fb.binary : [fb.binary];
      const match = binaries.find((b: Record<string, unknown>) => String(b?.['@_id'] ?? '') === hrefRaw) as Record<string, unknown> | undefined;
      const b64 = typeof match?.['#text'] === 'string' ? match['#text'] : '';
      if (b64) {
        coverBuffer = Buffer.from(b64.replace(/\s+/g, ''), 'base64');
        const ct = String(match?.['@_content-type'] ?? '');
        coverExt = ct.includes('png') ? '.png' : ct.includes('webp') ? '.webp' : '.jpg';
      }
    }

    return { title, author, language: lang, coverBuffer, coverExt };
  } catch {
    return {};
  }
}

export async function extractBookMetadata(opts: {
  filePath: string;
  originalName: string;
  format: BookFormat;
  utf8CachePath: string;
}): Promise<ParsedBookMetadata> {
  const fallbackTitle = stripExt(opts.originalName);

  switch (opts.format) {
    case 'epub': {
      const m = await parseEpubMetadata(opts.filePath);
      return {
        title: m.title || fallbackTitle,
        author: m.author || '佚名',
        description: m.description || '',
        language: m.language || 'zh',
        chapterCount: m.spineCount || 0,
        wordCount: 0,
        pageCount: 0,
        coverBuffer: m.coverBuffer,
        coverExt: m.coverExt,
      };
    }
    case 'txt': {
      const { index, previewDescription } = await buildTxtIndex(opts.filePath, opts.utf8CachePath);
      return {
        title: fallbackTitle,
        author: '佚名',
        description: previewDescription,
        language: /[\u4e00-\u9fa5]/.test(previewDescription) ? 'zh' : 'en',
        encoding: index.encoding,
        chapterCount: index.chapters.length,
        wordCount: index.wordCount,
        pageCount: 0,
        txtIndex: index,
      };
    }
    case 'pdf': {
      const m = await parsePdfMeta(opts.filePath);
      return {
        title: m.title || fallbackTitle,
        author: m.author || '佚名',
        description: `PDF 文档 · 共 ${m.pageCount || '?'} 页`,
        language: 'zh',
        chapterCount: 0,
        wordCount: 0,
        pageCount: m.pageCount,
      };
    }
    case 'cbz': {
      const m = await inspectCbz(opts.filePath);
      return {
        title: fallbackTitle,
        author: '画集归档',
        description: `CBZ 图像档案 · 共 ${m.pages.length} 页`,
        language: 'zh',
        chapterCount: 0,
        wordCount: 0,
        pageCount: m.pages.length,
        coverBuffer: m.coverBuffer,
        coverExt: m.coverExt,
      };
    }
    case 'cbr': {
      const m = await inspectCbr(opts.filePath);
      return {
        title: fallbackTitle,
        author: '画集归档',
        description: `CBR (RAR) 图像档案 · 共 ${m.pages.length} 页`,
        language: 'zh',
        chapterCount: 0,
        wordCount: 0,
        pageCount: m.pages.length,
        coverBuffer: m.coverBuffer,
        coverExt: m.coverExt,
      };
    }
    case 'md': {
      const m = await parseMarkdownMeta(opts.filePath);
      return {
        title: m.title || fallbackTitle,
        author: '佚名',
        description: m.description,
        language: /[\u4e00-\u9fa5]/.test(m.description) ? 'zh' : 'en',
        encoding: 'utf8',
        chapterCount: m.chapters,
        wordCount: m.wordCount,
        pageCount: 0,
      };
    }
    case 'html': {
      const m = await parseHtmlMeta(opts.filePath);
      return {
        title: m.title || fallbackTitle,
        author: '佚名',
        description: m.description,
        language: /[\u4e00-\u9fa5]/.test(m.description) ? 'zh' : 'en',
        encoding: 'utf8',
        chapterCount: 1,
        wordCount: m.wordCount,
        pageCount: 0,
      };
    }
    case 'fb2': {
      const m = await parseFb2Meta(opts.filePath);
      return {
        title: m.title || fallbackTitle,
        author: m.author || '佚名',
        description: m.description || '',
        language: m.language || 'zh',
        chapterCount: 0,
        wordCount: 0,
        pageCount: 0,
        coverBuffer: m.coverBuffer,
        coverExt: m.coverExt,
      };
    }
    case 'mobi':
    case 'azw3': {
      // Extract clean PalmDOC header title (bytes 0..32) if ASCII/UTF-8 readable
      const fh = await fsp.open(opts.filePath, 'r');
      let headerTitle = '';
      try {
        const buf = Buffer.alloc(32);
        await fh.read(buf, 0, 32, 0);
        const raw = buf.toString('utf8').replace(/\0[\s\S]*/, '').replace(/[^\x20-\x7e\u4e00-\u9fa5]/g, '').trim();
        if (raw.length >= 2) headerTitle = raw;
      } finally {
        await fh.close();
      }
      const cleanName = fallbackTitle.replace(new RegExp(`^${escapeReg(headerTitle)}$`), '').trim();
      return {
        title: headerTitle && !cleanName ? headerTitle : fallbackTitle,
        author: '佚名',
        description: `${opts.format.toUpperCase()} 电子书`,
        language: 'zh',
        chapterCount: 0,
        wordCount: 0,
        pageCount: 0,
      };
    }
  }
}
