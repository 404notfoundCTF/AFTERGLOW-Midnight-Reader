import path from 'node:path';
import fsp from 'node:fs/promises';
import { createExtractorFromData } from 'node-unrar-js';
import { openSafeZip } from './epubParser.js';
import { isSafeArchiveEntryPath, MAX_ARCHIVE_ENTRIES, MAX_ARCHIVE_UNCOMPRESSED_BYTES, MAX_SINGLE_ENTRY_BYTES } from './formatDetector.js';
import type yauzl from 'yauzl';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.svg']);

function naturalSort(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

function readZipEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Buffer> {
  if (entry.uncompressedSize > MAX_SINGLE_ENTRY_BYTES) {
    return Promise.reject(new Error(`页面图片超过大小限制: ${entry.fileName}`));
  }
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => {
      if (err || !stream) return reject(err ?? new Error('无法读取压缩图片'));
      const chunks: Buffer[] = [];
      let total = 0;
      stream.on('data', (c: Buffer) => {
        total += c.length;
        if (total > MAX_SINGLE_ENTRY_BYTES) {
          stream.destroy(new Error('图片解压超出安全体积上限'));
          return;
        }
        chunks.push(c);
      });
      stream.on('error', reject);
      stream.on('end', () => resolve(Buffer.concat(chunks)));
    });
  });
}

export interface ComicListResult {
  pages: string[];
  coverBuffer?: Buffer;
  coverExt?: string;
}

export async function inspectCbz(filePath: string): Promise<ComicListResult> {
  const { zip, entries } = await openSafeZip(filePath);
  try {
    const pages = Array.from(entries.keys())
      .filter((k) => IMAGE_EXTS.has(path.posix.extname(k).toLowerCase()) && !k.includes('__MACOSX/'))
      .sort(naturalSort);
    if (pages.length === 0) return { pages: [] };
    const firstEntry = entries.get(pages[0])!;
    const coverBuffer = await readZipEntry(zip, firstEntry);
    const coverExt = path.posix.extname(pages[0]).toLowerCase() || '.png';
    return { pages, coverBuffer, coverExt };
  } finally {
    zip.close();
  }
}

export async function readCbzPage(filePath: string, pageIndex: number): Promise<{ buffer: Buffer; ext: string }> {
  const { zip, entries } = await openSafeZip(filePath);
  try {
    const pages = Array.from(entries.keys())
      .filter((k) => IMAGE_EXTS.has(path.posix.extname(k).toLowerCase()) && !k.includes('__MACOSX/'))
      .sort(naturalSort);
    if (pageIndex < 0 || pageIndex >= pages.length) {
      throw new Error(`页码越界 (${pageIndex + 1}/${pages.length})`);
    }
    const name = pages[pageIndex];
    const buffer = await readZipEntry(zip, entries.get(name)!);
    return { buffer, ext: path.posix.extname(name).toLowerCase() || '.png' };
  } finally {
    zip.close();
  }
}

export async function inspectCbr(filePath: string): Promise<ComicListResult> {
  const stat = await fsp.stat(filePath);
  if (stat.size > 512 * 1024 * 1024) {
    throw new Error('CBR 文件超过 512MB 解码安全上限');
  }
  const raw = await fsp.readFile(filePath);
  const data = Uint8Array.from(raw).buffer;
  let extractor: Awaited<ReturnType<typeof createExtractorFromData>>;
  try {
    extractor = await createExtractorFromData({ data });
  } catch (e) {
    throw new Error(`CBR (RAR) 容器无法解码：${e instanceof Error ? e.message : String(e)}`);
  }

  const list = extractor.getFileList();
  const headers = Array.from(list.fileHeaders);
  if (headers.length > MAX_ARCHIVE_ENTRIES) {
    throw new Error('CBR 条目数超出安全上限');
  }

  let totalUnpacked = 0;
  const pages: string[] = [];
  for (const h of headers) {
    if (h.flags.encrypted) {
      throw new Error('暂不支持已加密的 CBR (RAR) 压缩包');
    }
    if (h.flags.directory) continue;
    if (!isSafeArchiveEntryPath(h.name)) {
      throw new Error(`CBR 包含不安全的路径: ${h.name}`);
    }
    totalUnpacked += h.unpSize;
    if (totalUnpacked > MAX_ARCHIVE_UNCOMPRESSED_BYTES) {
      throw new Error('CBR 解压总体积超出安全限制');
    }
    if (IMAGE_EXTS.has(path.posix.extname(h.name).toLowerCase())) {
      pages.push(h.name);
    }
  }
  pages.sort(naturalSort);
  if (pages.length === 0) return { pages: [] };

  const extracted = extractor.extract({ files: [pages[0]] });
  const first = Array.from(extracted.files)[0];
  const coverBuffer = first?.extraction ? Buffer.from(first.extraction) : undefined;
  const coverExt = path.posix.extname(pages[0]).toLowerCase() || '.png';
  return { pages, coverBuffer, coverExt };
}

export async function readCbrPage(filePath: string, pageIndex: number): Promise<{ buffer: Buffer; ext: string }> {
  const raw = await fsp.readFile(filePath);
  const data = Uint8Array.from(raw).buffer;
  const extractor = await createExtractorFromData({ data });
  const headers = Array.from(extractor.getFileList().fileHeaders);
  const pages = headers
    .filter((h) => !h.flags.directory && !h.flags.encrypted && isSafeArchiveEntryPath(h.name) && IMAGE_EXTS.has(path.posix.extname(h.name).toLowerCase()))
    .map((h) => h.name)
    .sort(naturalSort);
  if (pageIndex < 0 || pageIndex >= pages.length) {
    throw new Error(`页码越界 (${pageIndex + 1}/${pages.length})`);
  }
  const target = pages[pageIndex];
  const extracted = extractor.extract({ files: [target] });
  const fileObj = Array.from(extracted.files)[0];
  if (!fileObj?.extraction) {
    throw new Error(`无法提取 CBR 页面: ${target}（可能使用了不支持的 RAR 版本或压缩算法）`);
  }
  return {
    buffer: Buffer.from(fileObj.extraction),
    ext: path.posix.extname(target).toLowerCase() || '.png',
  };
}
