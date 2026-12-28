import fs from 'node:fs';
import fsp from 'node:fs/promises';
import chardet from 'chardet';
import iconv from 'iconv-lite';

export interface TxtChapter {
  index: number;
  title: string;
  /** Byte offset in original file (or decoded UTF-8 cache — always exact UTF-8 byte offsets of cache/original) */
  byteStart: number;
  byteEnd: number;
  charLength: number;
}

export interface TxtIndexData {
  encoding: string;
  totalBytes: number;
  wordCount: number;
  chapters: TxtChapter[];
  /** When original file is non-UTF-8, we also store a normalized UTF-8 companion file path for O(1) byte slicing without splitting multi-byte chars. */
  utf8CacheRel?: string;
}

export const SUPPORTED_TXT_ENCODINGS = [
  'utf8',
  'utf-8-bom',
  'utf16le',
  'utf16be',
  'gb18030',
  'gbk',
  'big5',
  'shift_jis',
] as const;

export function normalizeEncodingName(raw: string | null | undefined): string {
  const s = (raw || 'utf8').toLowerCase().trim();
  if (s === 'utf-8' || s === 'utf8' || s === 'ascii') return 'utf8';
  if (s === 'utf-8-bom') return 'utf-8-bom';
  if (s === 'utf-16le' || s === 'utf16le') return 'utf16le';
  if (s === 'utf-16be' || s === 'utf16be') return 'utf16be';
  if (s === 'gb2312' || s === 'gbk') return 'gbk';
  if (s === 'gb18030') return 'gb18030';
  if (s === 'big5' || s === 'big5-hkscs') return 'big5';
  if (iconv.encodingExists(s)) return s;
  return 'utf8';
}

function isStrictUtf8(buf: Buffer): boolean {
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decoder.decode(buf);
    return true;
  } catch {
    return false;
  }
}

export function detectTxtEncoding(sample: Buffer): string {
  if (sample.length >= 3 && sample[0] === 0xef && sample[1] === 0xbb && sample[2] === 0xbf) return 'utf-8-bom';
  if (sample.length >= 2 && sample[0] === 0xff && sample[1] === 0xfe) return 'utf16le';
  if (sample.length >= 2 && sample[0] === 0xfe && sample[1] === 0xff) return 'utf16be';

  if (isStrictUtf8(sample)) return 'utf8';

  const detected = chardet.detect(sample);
  const norm = normalizeEncodingName(detected);
  // Prefer gb18030 superset when chardet returns gbk/gb2312 so rare CJK chars never turn into '?'
  if (norm === 'gbk') return 'gb18030';
  return norm;
}

export function decodeBuffer(buf: Buffer, encoding: string): string {
  const norm = normalizeEncodingName(encoding);
  if (norm === 'utf-8-bom') {
    const sliced = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? buf.subarray(3) : buf;
    return sliced.toString('utf8');
  }
  if (norm === 'utf8') {
    const sliced = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? buf.subarray(3) : buf;
    return sliced.toString('utf8');
  }
  if (norm === 'utf16le') {
    const sliced = buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe ? buf.subarray(2) : buf;
    return iconv.decode(sliced, 'utf16le');
  }
  if (norm === 'utf16be') {
    const sliced = buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff ? buf.subarray(2) : buf;
    return iconv.decode(sliced, 'utf16be');
  }
  return iconv.decode(buf, norm);
}

const CHAPTER_PATTERNS = [
  /^\s*第[零一二三四五六七八九十百千万两〇0-9]{1,9}[章节卷回部集篇](?:[\s：:·—\-]+.{0,60})?$/,
  /^\s*[卷部篇][零一二三四五六七八九十百千万0-9]+(?:[\s：:·—\-]+.{0,60})?$/,
  /^\s*(?:Chapter|CHAPTER|Part|PART|Book|BOOK|Volume|VOLUME|Prologue|Epilogue)\s*[0-9IVXLCDMivxlcdm]+(?:[\s：:\-—]+.{0,60})?$/,
  /^\s*(?:序章|楔子|引子|尾声|后记|番外|前言|目录)(?:[\s：:·—\-]+.{0,40})?$/,
];

export function isChapterHeading(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 68) return false;
  return CHAPTER_PATTERNS.some((re) => re.test(trimmed));
}

/**
 * Index a TXT file by UTF-8 byte offsets so chapters can be lazy-loaded via `fs.read`
 * without ever loading 10MB+ files per page turn and without slicing mid-codepoint.
 */
export async function buildTxtIndex(
  sourceFilePath: string,
  utf8CachePath: string,
  forcedEncoding?: string,
): Promise<{ index: TxtIndexData; previewDescription: string; inferredTitle?: string }> {
  const stat = await fsp.stat(sourceFilePath);
  const sampleSize = Math.min(stat.size, 256 * 1024);
  const sampleBuf = Buffer.alloc(sampleSize);
  const fh = await fsp.open(sourceFilePath, 'r');
  try {
    await fh.read(sampleBuf, 0, sampleSize, 0);
  } finally {
    await fh.close();
  }

  const encoding = forcedEncoding ? normalizeEncodingName(forcedEncoding) : detectTxtEncoding(sampleBuf);

  // Produce a UTF-8 file (either direct copy if pure UTF-8 without BOM or streaming iconv conversion)
  let targetReadFile = sourceFilePath;
  let usedCache = false;
  if (encoding !== 'utf8') {
    await new Promise<void>((resolve, reject) => {
      const rs = fs.createReadStream(sourceFilePath);
      const ws = fs.createWriteStream(utf8CachePath);
      const dec = iconv.decodeStream(encoding === 'utf-8-bom' ? 'utf8' : encoding);
      const enc = iconv.encodeStream('utf8');
      rs.on('error', reject);
      dec.on('error', reject);
      ws.on('error', reject);
      ws.on('finish', resolve);
      rs.pipe(dec).pipe(enc).pipe(ws);
    });
    targetReadFile = utf8CachePath;
    usedCache = true;
  }

  // Stream line-by-line over UTF-8 file and compute exact UTF-8 byte offsets
  const utf8Stat = await fsp.stat(targetReadFile);
  const rawChapters: Array<{ title: string; byteStart: number; charOffset: number }> = [];
  let byteOffset = 0;
  let totalChars = 0;
  let nonWhitespaceChars = 0;
  let previewLines: string[] = [];
  let remainder = Buffer.alloc(0);

  const rs = fs.createReadStream(targetReadFile, { highWaterMark: 256 * 1024 });
  for await (const rawChunk of rs as AsyncIterable<Buffer>) {
    let chunk = remainder.length ? Buffer.concat([remainder, rawChunk]) : rawChunk;
    // Strip UTF-8 BOM at byte 0 if present
    if (byteOffset === 0 && chunk.length >= 3 && chunk[0] === 0xef && chunk[1] === 0xbb && chunk[2] === 0xbf) {
      chunk = chunk.subarray(3);
      byteOffset += 3;
    }

    let lineStart = 0;
    for (let i = 0; i < chunk.length; i++) {
      if (chunk[i] === 0x0a) {
        // '\n' is always ASCII 0x0A, never appears as UTF-8 continuation byte
        const lineBuf = chunk.subarray(lineStart, i);
        const lineByteLen = lineBuf.length + 1;
        const lineStr = lineBuf.toString('utf8').replace(/\r$/, '');
        if (previewLines.length < 12 && lineStr.trim()) {
          previewLines.push(lineStr.trim());
        }
        if (isChapterHeading(lineStr)) {
          rawChapters.push({ title: lineStr.trim(), byteStart: byteOffset, charOffset: totalChars });
        }
        totalChars += lineStr.length + 1;
        nonWhitespaceChars += lineStr.replace(/\s+/g, '').length;
        byteOffset += lineByteLen;
        lineStart = i + 1;
      }
    }
    remainder = lineStart < chunk.length ? Buffer.from(chunk.subarray(lineStart)) : Buffer.alloc(0);
  }

  if (remainder.length > 0) {
    const lineStr = remainder.toString('utf8').replace(/\r$/, '');
    if (previewLines.length < 12 && lineStr.trim()) previewLines.push(lineStr.trim());
    if (isChapterHeading(lineStr)) {
      rawChapters.push({ title: lineStr.trim(), byteStart: byteOffset, charOffset: totalChars });
    }
    totalChars += lineStr.length;
    nonWhitespaceChars += lineStr.replace(/\s+/g, '').length;
    byteOffset += remainder.length;
  }

  const chapters: TxtChapter[] = [];
  if (rawChapters.length === 0) {
    // Fallback: split large plain text into ~32KB UTF-8 byte chunks on newline/codepoint boundaries
    const chunkBytes = 32 * 1024;
    if (utf8Stat.size <= chunkBytes) {
      chapters.push({ index: 0, title: '全文', byteStart: 0, byteEnd: utf8Stat.size, charLength: totalChars });
    } else {
      const f = await fsp.open(targetReadFile, 'r');
      try {
        let pos = 0;
        let idx = 0;
        const probe = Buffer.alloc(256);
        while (pos < utf8Stat.size) {
          let end = Math.min(utf8Stat.size, pos + chunkBytes);
          if (end < utf8Stat.size) {
            const readLen = Math.min(256, utf8Stat.size - end);
            await f.read(probe, 0, readLen, end);
            // Advance to next newline or UTF-8 lead byte so we never cut a multi-byte char
            let offset = 0;
            const nlIdx = probe.subarray(0, readLen).indexOf(0x0a);
            if (nlIdx >= 0) {
              offset = nlIdx + 1;
            } else {
              while (offset < readLen && (probe[offset] & 0xc0) === 0x80) offset++;
            }
            end += offset;
          }
          chapters.push({
            index: idx,
            title: `第 ${idx + 1} 节`,
            byteStart: pos,
            byteEnd: end,
            charLength: Math.max(1, Math.round((end - pos) / 3)),
          });
          pos = end;
          idx++;
        }
      } finally {
        await f.close();
      }
    }
  } else {
    // If there is substantial front-matter before chapter 1, keep it as "序 / 卷首"
    if (rawChapters[0].byteStart > 64) {
      chapters.push({
        index: 0,
        title: '卷首',
        byteStart: 0,
        byteEnd: rawChapters[0].byteStart,
        charLength: rawChapters[0].charOffset,
      });
    }
    for (let i = 0; i < rawChapters.length; i++) {
      const cur = rawChapters[i];
      const next = rawChapters[i + 1];
      const byteEnd = next ? next.byteStart : utf8Stat.size;
      const charLength = (next ? next.charOffset : totalChars) - cur.charOffset;
      chapters.push({
        index: chapters.length,
        title: cur.title,
        byteStart: cur.byteStart,
        byteEnd,
        charLength: Math.max(0, charLength),
      });
    }
  }

  const previewDescription = previewLines.slice(0, 4).join(' ').slice(0, 220);
  return {
    index: {
      encoding,
      totalBytes: utf8Stat.size,
      wordCount: nonWhitespaceChars,
      chapters,
      utf8CacheRel: usedCache ? utf8CachePath : undefined,
    },
    previewDescription,
  };
}

export async function readTxtChapterSlice(
  filePath: string,
  chapter: TxtChapter,
): Promise<string> {
  const len = Math.max(0, chapter.byteEnd - chapter.byteStart);
  if (len === 0) return '';
  const buf = Buffer.alloc(len);
  const fh = await fsp.open(filePath, 'r');
  try {
    const { bytesRead } = await fh.read(buf, 0, len, chapter.byteStart);
    let slice = buf.subarray(0, bytesRead);
    if (chapter.byteStart === 0 && slice.length >= 3 && slice[0] === 0xef && slice[1] === 0xbb && slice[2] === 0xbf) {
      slice = slice.subarray(3);
    }
    return slice.toString('utf8');
  } finally {
    await fh.close();
  }
}
