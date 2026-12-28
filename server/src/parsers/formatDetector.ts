import path from 'node:path';
import fsp from 'node:fs/promises';

export type BookFormat = 'epub' | 'mobi' | 'azw3' | 'fb2' | 'cbz' | 'cbr' | 'pdf' | 'txt' | 'md' | 'html';

export const SUPPORTED_FORMATS: ReadonlySet<BookFormat> = new Set([
  'epub', 'mobi', 'azw3', 'fb2', 'cbz', 'cbr', 'pdf', 'txt', 'md', 'html',
]);

export const MAX_ARCHIVE_ENTRIES = 10_000;
export const MAX_ARCHIVE_UNCOMPRESSED_BYTES = 1024 * 1024 * 1024; // 1 GiB
export const MAX_SINGLE_ENTRY_BYTES = 100 * 1024 * 1024; // 100 MiB

export async function readMagicBytes(filePath: string, len = 64): Promise<Buffer> {
  const fh = await fsp.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(len);
    const { bytesRead } = await fh.read(buf, 0, len, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

export async function detectBookFormat(filePath: string, originalName: string): Promise<BookFormat | null> {
  const ext = path.extname(originalName).replace(/^\./, '').toLowerCase();
  const magic = await readMagicBytes(filePath, 128);
  const headStr = magic.toString('ascii');

  if (magic.subarray(0, 5).toString('ascii') === '%PDF-') return 'pdf';
  if (magic.subarray(0, 4).toString('ascii') === 'Rar!') return 'cbr';

  // ZIP container: EPUB or CBZ
  if (magic.length >= 4 && magic[0] === 0x50 && magic[1] === 0x4b && (magic[2] === 0x03 || magic[2] === 0x05)) {
    if (ext === 'cbz') return 'cbz';
    if (ext === 'epub') return 'epub';
    if (headStr.includes('mimetypeapplication/epub+zip')) return 'epub';
    return 'cbz';
  }

  // PalmDB header (offset 60..68 == BOOKMOBI)
  if (magic.length >= 68 && magic.subarray(60, 68).toString('ascii') === 'BOOKMOBI') {
    return ext === 'azw3' || ext === 'azw' || ext === 'kf8' ? 'azw3' : 'mobi';
  }

  if (ext === 'azw' || ext === 'kf8') return 'azw3';
  if (ext === 'htm') return 'html';
  if (ext === 'markdown') return 'md';

  if (SUPPORTED_FORMATS.has(ext as BookFormat)) {
    // Reject obvious binary executables disguised as txt/md/html
    if ((ext === 'txt' || ext === 'md' || ext === 'html') && magic.length >= 2) {
      if (magic[0] === 0x4d && magic[1] === 0x5a) return null; // MZ PE executable
      if (magic[0] === 0x7f && magic[1] === 0x45 && magic[2] === 0x4c && magic[3] === 0x46) return null; // ELF
    }
    return ext as BookFormat;
  }

  return null;
}

/** Reject path traversal entries inside zip/rar archives. */
export function isSafeArchiveEntryPath(entryName: string): boolean {
  if (!entryName || entryName.includes('\0')) return false;
  const normalized = entryName.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return false;
  const parts = normalized.split('/');
  return !parts.some((p) => p === '..');
}
