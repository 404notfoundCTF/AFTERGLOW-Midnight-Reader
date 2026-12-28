import path from 'node:path';
import yauzl from 'yauzl';
import { XMLParser } from 'fast-xml-parser';
import {
  isSafeArchiveEntryPath,
  MAX_ARCHIVE_ENTRIES,
  MAX_ARCHIVE_UNCOMPRESSED_BYTES,
  MAX_SINGLE_ENTRY_BYTES,
} from './formatDetector.js';

export interface EpubExtractedMeta {
  title?: string;
  author?: string;
  description?: string;
  language?: string;
  coverBuffer?: Buffer;
  coverExt?: string;
  spineCount?: number;
}

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  removeNSPrefix: true,
});

function readZipEntryBuffer(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Buffer> {
  if (entry.uncompressedSize > MAX_SINGLE_ENTRY_BYTES) {
    return Promise.reject(new Error(`压缩包内单文件体积超出限制 (${entry.fileName})`));
  }
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => {
      if (err || !stream) return reject(err ?? new Error('无法读取压缩条目'));
      const chunks: Buffer[] = [];
      let total = 0;
      stream.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_SINGLE_ENTRY_BYTES) {
          stream.destroy(new Error('解压条目超出安全大小上限'));
          return;
        }
        chunks.push(chunk);
      });
      stream.on('error', reject);
      stream.on('end', () => resolve(Buffer.concat(chunks)));
    });
  });
}

export function openSafeZip(filePath: string): Promise<{ zip: yauzl.ZipFile; entries: Map<string, yauzl.Entry> }> {
  return new Promise((resolve, reject) => {
    yauzl.open(filePath, { lazyEntries: true, autoClose: false }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error('无法打开 ZIP 容器'));
      const entries = new Map<string, yauzl.Entry>();
      let count = 0;
      let totalSize = 0;

      zip.on('entry', (entry: yauzl.Entry) => {
        count++;
        totalSize += entry.uncompressedSize;
        if (count > MAX_ARCHIVE_ENTRIES) {
          zip.close();
          return reject(new Error('压缩包条目数量超过安全限制'));
        }
        if (totalSize > MAX_ARCHIVE_UNCOMPRESSED_BYTES) {
          zip.close();
          return reject(new Error('压缩包解压总体积超过安全限制（防压缩炸弹保护）'));
        }
        if (!isSafeArchiveEntryPath(entry.fileName)) {
          zip.close();
          return reject(new Error(`检测到不安全的压缩包路径: ${entry.fileName}`));
        }
        if (!entry.fileName.endsWith('/')) {
          entries.set(entry.fileName.replace(/\\/g, '/'), entry);
        }
        zip.readEntry();
      });

      zip.on('error', reject);
      zip.on('end', () => resolve({ zip, entries }));
      zip.readEntry();
    });
  });
}

function asArray<T>(v: T | T[] | undefined): T[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

function textValue(v: unknown): string {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number') return String(v);
  if (v && typeof v === 'object' && '#text' in (v as Record<string, unknown>)) {
    return String((v as Record<string, unknown>)['#text']).trim();
  }
  return '';
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export async function parseEpubMetadata(filePath: string): Promise<EpubExtractedMeta> {
  const { zip, entries } = await openSafeZip(filePath);
  try {
    const containerEntry = entries.get('META-INF/container.xml');
    let opfPath = '';
    if (containerEntry) {
      const buf = await readZipEntryBuffer(zip, containerEntry);
      const parsed = xml.parse(buf.toString('utf8'));
      const rootfiles = asArray(parsed?.container?.rootfiles?.rootfile);
      opfPath = String(rootfiles[0]?.['@_full-path'] ?? '').replace(/\\/g, '/');
    }
    if (!opfPath || !entries.has(opfPath)) {
      const fallbackOpf = Array.from(entries.keys()).find((k) => k.toLowerCase().endsWith('.opf'));
      if (fallbackOpf) opfPath = fallbackOpf;
    }
    if (!opfPath || !entries.has(opfPath)) return {};

    const opfBuf = await readZipEntryBuffer(zip, entries.get(opfPath)!);
    const opf = xml.parse(opfBuf.toString('utf8'));
    const pkg = opf?.package ?? opf;
    const meta = pkg?.metadata ?? {};

    const title = textValue(asArray(meta.title)[0]);
    const creatorRaw = asArray(meta.creator);
    const author = creatorRaw.map(textValue).filter(Boolean).join(' / ');
    const description = stripTags(textValue(asArray(meta.description)[0]));
    const language = textValue(asArray(meta.language)[0]);

    const manifestItems = asArray(pkg?.manifest?.item) as Array<Record<string, string>>;
    const spineItems = asArray(pkg?.spine?.itemref);
    const opfDir = path.posix.dirname(opfPath);
    const resolveHref = (href: string) => {
      const clean = decodeURIComponent(href.split('#')[0]).replace(/\\/g, '/');
      return opfDir === '.' ? clean : path.posix.normalize(path.posix.join(opfDir, clean));
    };

    const findEntry = (targetKey: string) => {
      if (entries.has(targetKey)) return entries.get(targetKey);
      const lower = targetKey.toLowerCase();
      for (const [k, v] of entries.entries()) {
        if (k.toLowerCase() === lower) return v;
      }
      return undefined;
    };

    const resolveFromFile = (baseFile: string, href: string) => {
      const clean = decodeURIComponent(href.split('#')[0].split('?')[0]).replace(/\\/g, '/');
      const dir = path.posix.dirname(baseFile);
      return dir === '.' ? path.posix.normalize(clean) : path.posix.normalize(path.posix.join(dir, clean));
    };

    // Locate cover item:
    // 1) EPUB 3 properties="cover-image"
    // 2) EPUB 2 <meta name="cover" content="id">
    // 3) Manifest image item matching "cover"
    let coverItem = manifestItems.find((it) => String(it['@_properties'] ?? '').split(/\s+/).includes('cover-image'));
    if (!coverItem) {
      const metaEntries = asArray(meta.meta) as Array<Record<string, string>>;
      const coverMeta = metaEntries.find((m) => m['@_name'] === 'cover');
      const coverId = coverMeta?.['@_content'];
      if (coverId) coverItem = manifestItems.find((it) => it['@_id'] === coverId);
    }
    if (!coverItem) {
      coverItem = manifestItems.find(
        (it) =>
          String(it['@_media-type'] ?? '').startsWith('image/') &&
          /cover/i.test(`${it['@_id'] ?? ''} ${it['@_href'] ?? ''}`),
      );
    }

    let coverBuffer: Buffer | undefined;
    let coverExt: string | undefined;
    if (coverItem?.['@_href'] && String(coverItem['@_media-type'] ?? '').startsWith('image/')) {
      const coverKey = resolveHref(coverItem['@_href']);
      const coverEntry = findEntry(coverKey);
      if (coverEntry) {
        coverBuffer = await readZipEntryBuffer(zip, coverEntry);
        coverExt = path.posix.extname(coverKey).toLowerCase() || '.jpg';
      }
    }

    // 4) Fallback: inspect guide cover page OR first spine XHTML page for embedded <img> / SVG <image>
    if (!coverBuffer) {
      const candidatePages: string[] = [];
      if (coverItem?.['@_href'] && /html|xml|svg/i.test(String(coverItem['@_media-type'] ?? ''))) {
        candidatePages.push(resolveHref(coverItem['@_href']));
      }
      const guideRefs = asArray(pkg?.guide?.reference) as Array<Record<string, string>>;
      const guideCover = guideRefs.find((r) => String(r['@_type'] ?? '').toLowerCase() === 'cover');
      if (guideCover?.['@_href']) candidatePages.push(resolveHref(guideCover['@_href']));

      const firstSpineId = (spineItems[0] as Record<string, string> | undefined)?.['@_idref'];
      const firstSpineItem = firstSpineId ? manifestItems.find((it) => it['@_id'] === firstSpineId) : undefined;
      if (firstSpineItem?.['@_href']) candidatePages.push(resolveHref(firstSpineItem['@_href']));

      for (const pageKey of candidatePages) {
        const pageEntry = findEntry(pageKey);
        if (!pageEntry) continue;
        const pageBuf = await readZipEntryBuffer(zip, pageEntry);
        const pageHtml = pageBuf.toString('utf8');
        const imgMatch =
          pageHtml.match(/<img[^>]+src=["']([^"']+)["']/i) ??
          pageHtml.match(/<image[^>]+(?:xlink:)?href=["']([^"']+)["']/i);
        if (imgMatch?.[1]) {
          const imgKey = resolveFromFile(pageKey, imgMatch[1]);
          const imgEntry = findEntry(imgKey);
          if (imgEntry) {
            coverBuffer = await readZipEntryBuffer(zip, imgEntry);
            coverExt = path.posix.extname(imgKey).toLowerCase() || '.jpg';
            break;
          }
        }
      }
    }

    return {
      title: title || undefined,
      author: author || undefined,
      description: description || undefined,
      language: language || undefined,
      coverBuffer,
      coverExt,
      spineCount: spineItems.length || undefined,
    };
  } finally {
    zip.close();
  }
}
