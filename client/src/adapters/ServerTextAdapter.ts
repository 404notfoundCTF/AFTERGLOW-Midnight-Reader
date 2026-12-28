import DOMPurify from 'dompurify';
import { api } from '../services/api';
import { parseTextLocator } from '../utils/readerNavigation';
import { computeTextBookProgress, resolveTextRatioToTarget } from '../utils/readingProgress';
import type { ReaderAdapter, ReaderLocationState, ReaderSearchHit, ReaderTocItem } from './ReaderAdapter';
import type { ReaderManifest } from '../types';

function fallbackSanitize(html: string): string {
  return html
    .replace(/<(script|iframe|object|embed|form)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
}

function safePurify(html: string, cfg?: Record<string, unknown>): string {
  if (typeof window !== 'undefined' && typeof DOMPurify?.sanitize === 'function') {
    return String(DOMPurify.sanitize(html, cfg as never));
  }
  return fallbackSanitize(html);
}

export function renderSimpleMarkdown(md: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const lines = md.split(/\r?\n/);
  const html: string[] = [];
  let inList = false;

  const closeList = () => {
    if (inList) {
      html.push('</ul>');
      inList = false;
    }
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      closeList();
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.+)$/);
    if (h) {
      closeList();
      const lvl = h[1].length;
      html.push(`<h${lvl}>${esc(h[2])}</h${lvl}>`);
      continue;
    }
    if (line.startsWith('> ')) {
      closeList();
      html.push(`<blockquote>${esc(line.slice(2))}</blockquote>`);
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      if (!inList) {
        html.push('<ul>');
        inList = true;
      }
      html.push(`<li>${esc(line.replace(/^[-*]\s+/, ''))}</li>`);
      continue;
    }
    closeList();
    const inline = esc(line)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/\*(.+?)\*/g, '<em>$1</em>')
      .replace(/`([^`]+)`/g, '<code>$1</code>');
    html.push(`<p>${inline}</p>`);
  }
  closeList();
  return safePurify(html.join('\n'));
}

export function sanitizeBookHtml(rawHtml: string): string {
  return safePurify(rawHtml, {
    FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form'],
    FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover'],
  });
}

export class ServerTextAdapter implements ReaderAdapter {
  readonly kind = 'txt' as const;
  private bookId = '';
  private manifest: ReaderManifest | null = null;
  private chapterIndex = 0;
  private chapterText = '';
  private chapterTitle = '';

  async open(source: { bookId: string; fileUrl: string; format: string; initialLocator?: string }): Promise<void> {
    this.bookId = source.bookId;
    this.manifest = await api.getReaderManifest(this.bookId);
    // 兼容 `ch:3` 与带章内页/滚动比例的 `ch:3|page:2|ratio:0.4100`
    const parsedCh = source.initialLocator?.startsWith('ch:')
      ? parseTextLocator(source.initialLocator).chapterIndex
      : this.manifest.progress.chapterIndex || 0;
    this.chapterIndex = Number.isFinite(parsedCh) ? Math.max(0, parsedCh) : 0;
    await this.loadChapter(this.chapterIndex);
  }

  async loadChapter(index: number): Promise<{ title: string; content: string; totalChapters: number; format: string }> {
    const res = await api.getReaderContents(this.bookId, index);
    this.chapterIndex = res.chapterIndex;
    this.chapterTitle = res.chapterTitle;
    this.chapterText = res.content ?? '';
    return {
      title: res.chapterTitle,
      content: this.chapterText,
      totalChapters: res.totalChapters,
      format: res.format,
    };
  }

  getManifest(): ReaderManifest | null {
    return this.manifest;
  }

  async getMetadata() {
    return { title: this.manifest?.title, author: this.manifest?.author };
  }

  async getContents() {
    return this.chapterText;
  }

  async getProgress(): Promise<ReaderLocationState> {
    const chapters = this.manifest?.chapters ?? [];
    const singleDoc = this.manifest?.format === 'md' || this.manifest?.format === 'html';
    const computed = computeTextBookProgress({
      chapters,
      chapterIndex: this.chapterIndex,
      page: 0,
      chapterTotalPages: 1,
      currentChapterChars: this.chapterText.length,
      singleDocumentFlow: singleDoc,
    });
    return {
      percentage: computed.progressPercent,
      locator: `ch:${this.chapterIndex}`,
      chapterIndex: this.chapterIndex,
      chapterTitle: this.chapterTitle,
      pageNumber: computed.currentPage,
      totalPages: computed.totalPages,
    };
  }

  async setProgress(target: string | number): Promise<void> {
    const chapters = this.manifest?.chapters ?? [];
    const singleDoc = this.manifest?.format === 'md' || this.manifest?.format === 'html';
    const ch =
      typeof target === 'number'
        ? resolveTextRatioToTarget(chapters, target / 100, singleDoc).chapterIndex
        : parseTextLocator(String(target)).chapterIndex;
    await this.loadChapter(ch);
  }

  async getTOC(): Promise<ReaderTocItem[]> {
    return (this.manifest?.chapters ?? []).map((c) => ({
      id: `ch-${c.index}`,
      label: c.title,
      href: `ch:${c.index}`,
      chapterIndex: c.index,
    }));
  }

  async search(query: string): Promise<ReaderSearchHit[]> {
    const hits = await api.searchReaderText(this.bookId, query);
    return hits.map((h) => ({
      locator: `ch:${h.chapterIndex}`,
      chapterIndex: h.chapterIndex,
      title: h.chapterTitle,
      excerpt: h.snippet,
    }));
  }

  async render(_container: HTMLElement): Promise<void> {
    /* Rendered declaratively by React in ReaderView for crisp pagination, vertical writing, TTS paragraph highlighting, and inline annotations */
  }

  async close(): Promise<void> {}
  async destroy(): Promise<void> {}
}
