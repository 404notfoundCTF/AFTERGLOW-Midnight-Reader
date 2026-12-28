import type { Request, Response } from 'express';
import type { BookRepository, BookDto } from '../repositories/bookRepository.js';
import type { ShelfRepository } from '../repositories/shelfRepository.js';

function escXml(s: string): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const MIME_BY_FORMAT: Record<string, string> = {
  epub: 'application/epub+zip',
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  html: 'text/html; charset=utf-8',
  cbz: 'application/vnd.comicbook+zip',
  cbr: 'application/vnd.comicbook-rar',
  mobi: 'application/x-mobipocket-ebook',
  azw3: 'application/vnd.amazon.ebook',
  fb2: 'application/x-fictionbook+xml',
};

function renderAcquisitionFeed(opts: {
  id: string;
  title: string;
  selfHref: string;
  baseUrl: string;
  books: BookDto[];
}): string {
  const updated = new Date().toISOString();
  const entries = opts.books
    .map((b) => {
      const mime = MIME_BY_FORMAT[b.format] ?? 'application/octet-stream';
      const coverUrl = `${opts.baseUrl}/api/books/${b.id}/cover`;
      const downloadUrl = `${opts.baseUrl}/api/books/${b.id}/file`;
      return `  <entry>
    <id>urn:afterglow:book:${escXml(b.id)}</id>
    <title>${escXml(b.title)}</title>
    <updated>${escXml(b.updated_at || b.imported_at)}</updated>
    <author><name>${escXml(b.author)}</name></author>
    <dc:language>${escXml(b.language || 'zh')}</dc:language>
    <dc:identifier>${escXml(b.archive_no)}</dc:identifier>
    <summary type="text">${escXml(b.description || `${b.format.toUpperCase()} · ${b.archive_no}`)}</summary>
    <link rel="http://opds-spec.org/image" href="${escXml(coverUrl)}" type="image/svg+xml"/>
    <link rel="http://opds-spec.org/image/thumbnail" href="${escXml(coverUrl)}" type="image/svg+xml"/>
    <link rel="http://opds-spec.org/acquisition" href="${escXml(downloadUrl)}" type="${escXml(mime)}" length="${b.file_size}"/>
  </entry>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/terms/" xmlns:opds="http://opds-spec.org/2010/catalog">
  <id>${escXml(opts.id)}</id>
  <title>${escXml(opts.title)}</title>
  <subtitle>AFTERGLOW｜午夜书屋 · 书藏静处，世界于此展开。</subtitle>
  <updated>${updated}</updated>
  <link rel="self" href="${escXml(opts.selfHref)}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  <link rel="start" href="${escXml(opts.baseUrl)}/api/opds" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  <link rel="search" href="${escXml(opts.baseUrl)}/api/opds/search?q={searchTerms}" type="application/atom+xml"/>
${entries}
</feed>`;
}

export class OpdsService {
  constructor(
    private readonly bookRepo: BookRepository,
    private readonly shelfRepo: ShelfRepository,
  ) {}

  private baseUrl(req: Request): string {
    const proto = req.protocol || 'http';
    const host = req.get('host') || '127.0.0.1:3000';
    return `${proto}://${host}`;
  }

  sendRoot(req: Request, res: Response): void {
    const base = this.baseUrl(req);
    const updated = new Date().toISOString();
    const shelves = this.shelfRepo.listShelves();

    const navEntries = [
      `  <entry>
    <id>urn:afterglow:opds:all</id>
    <title>全部馆藏 (${this.bookRepo.list({}).length})</title>
    <updated>${updated}</updated>
    <content type="text">浏览午夜书屋全部电子书与采集下载</content>
    <link rel="http://opds-spec.org/sort/new" href="${escXml(base)}/api/opds/all" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  </entry>`,
      `  <entry>
    <id>urn:afterglow:opds:recent</id>
    <title>最近阅读</title>
    <updated>${updated}</updated>
    <content type="text">按最近翻阅时间排序的书目</content>
    <link rel="subsection" href="${escXml(base)}/api/opds/recent" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  </entry>`,
      ...shelves
        .filter((s) => s.id !== 'shelf-all' && s.id !== 'shelf-recent')
        .map(
          (s) => `  <entry>
    <id>urn:afterglow:opds:shelf:${escXml(s.id)}</id>
    <title>${escXml(s.name)} (${s.book_count})</title>
    <updated>${escXml(s.updated_at || updated)}</updated>
    <content type="text">${escXml(s.description || s.name)}</content>
    <link rel="subsection" href="${escXml(base)}/api/opds/shelf/${escXml(s.id)}" type="application/atom+xml;profile=opds-catalog;kind=acquisition"/>
  </entry>`,
        ),
    ].join('\n');

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:opds="http://opds-spec.org/2010/catalog">
  <id>urn:afterglow:opds:root</id>
  <title>AFTERGLOW｜午夜书屋 OPDS 1.2 书库目录</title>
  <subtitle>Where Books Rest, Worlds Unfold.</subtitle>
  <updated>${updated}</updated>
  <author><name>AFTERGLOW</name></author>
  <link rel="self" href="${escXml(base)}/api/opds" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  <link rel="start" href="${escXml(base)}/api/opds" type="application/atom+xml;profile=opds-catalog;kind=navigation"/>
  <link rel="search" href="${escXml(base)}/api/opds/search?q={searchTerms}" type="application/atom+xml"/>
${navEntries}
</feed>`;

    res.setHeader('Content-Type', 'application/atom+xml; charset=utf-8');
    res.send(xml);
  }

  sendAll(req: Request, res: Response): void {
    const base = this.baseUrl(req);
    const books = this.bookRepo.list({ sort: 'imported', order: 'desc' });
    res.setHeader('Content-Type', 'application/atom+xml; charset=utf-8');
    res.send(
      renderAcquisitionFeed({
        id: 'urn:afterglow:opds:all',
        title: '午夜书屋 · 全部馆藏',
        selfHref: `${base}/api/opds/all`,
        baseUrl: base,
        books,
      }),
    );
  }

  sendRecent(req: Request, res: Response): void {
    const base = this.baseUrl(req);
    const books = this.bookRepo.list({ shelfId: 'shelf-recent', sort: 'recent' });
    res.setHeader('Content-Type', 'application/atom+xml; charset=utf-8');
    res.send(
      renderAcquisitionFeed({
        id: 'urn:afterglow:opds:recent',
        title: '午夜书屋 · 最近阅读',
        selfHref: `${base}/api/opds/recent`,
        baseUrl: base,
        books,
      }),
    );
  }

  sendShelf(req: Request, res: Response): void {
    const base = this.baseUrl(req);
    const shelfId = String(req.params.id ?? '');
    const books = this.bookRepo.list({ shelfId });
    res.setHeader('Content-Type', 'application/atom+xml; charset=utf-8');
    res.send(
      renderAcquisitionFeed({
        id: `urn:afterglow:opds:shelf:${shelfId}`,
        title: `午夜书屋 · 书架 ${shelfId}`,
        selfHref: `${base}/api/opds/shelf/${shelfId}`,
        baseUrl: base,
        books,
      }),
    );
  }

  sendSearch(req: Request, res: Response): void {
    const base = this.baseUrl(req);
    const q = String(req.query.q ?? '');
    const books = this.bookRepo.list({ q });
    res.setHeader('Content-Type', 'application/atom+xml; charset=utf-8');
    res.send(
      renderAcquisitionFeed({
        id: `urn:afterglow:opds:search:${q}`,
        title: `午夜书屋 · 搜索 "${q}"`,
        selfHref: `${base}/api/opds/search?q=${encodeURIComponent(q)}`,
        baseUrl: base,
        books,
      }),
    );
  }
}
