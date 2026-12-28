import { api } from '../services/api';
import type { ReaderAdapter, ReaderLocationState, ReaderSearchHit, ReaderTocItem } from './ReaderAdapter';
import { computeDiscretePageProgress } from '../utils/readingProgress';

export class ComicAdapter implements ReaderAdapter {
  readonly kind = 'comic' as const;
  private bookId = '';
  private title = '';
  private pages: Array<{ index: number; url: string; name: string }> = [];
  private currentPage = 0;

  async open(source: { bookId: string; fileUrl: string; format: string; initialLocator?: string }): Promise<void> {
    this.bookId = source.bookId;
    const manifest = await api.getReaderManifest(this.bookId);
    this.title = manifest.title;
    const res = await api.getReaderContents(this.bookId, 0);
    this.pages = res.pages ?? [];
    const parsed = source.initialLocator?.startsWith('comic:')
      ? Number(source.initialLocator.replace(/^comic:/, ''))
      : manifest.progress.chapterIndex || 0;
    this.currentPage = Number.isFinite(parsed) ? Math.max(0, Math.min(Math.max(0, this.pages.length - 1), parsed)) : 0;
  }

  getPages() {
    return this.pages;
  }

  getCurrentIndex(): number {
    return this.currentPage;
  }

  setCurrentIndex(idx: number): ReaderLocationState {
    const maxIdx = Math.max(0, this.pages.length - 1);
    this.currentPage = Math.max(0, Math.min(maxIdx, idx));
    const total = Math.max(1, this.pages.length);
    const prog = computeDiscretePageProgress(this.currentPage + 1, total);
    return {
      percentage: prog.progressPercent,
      locator: `comic:${this.currentPage}`,
      chapterIndex: this.currentPage,
      chapterTitle: this.pages[this.currentPage]?.name || `第 ${this.currentPage + 1} 页`,
      pageNumber: prog.currentPage,
      totalPages: prog.totalPages,
    };
  }

  async getMetadata() {
    return { title: this.title, pageCount: this.pages.length };
  }
  async getContents() {
    return this.pages;
  }
  async getProgress(): Promise<ReaderLocationState> {
    return this.setCurrentIndex(this.currentPage);
  }
  async setProgress(target: string | number): Promise<void> {
    const idx =
      typeof target === 'number'
        ? Math.floor((target / 100) * Math.max(0, this.pages.length - 1))
        : Number(String(target).replace(/^comic:/, '')) || 0;
    this.setCurrentIndex(idx);
  }
  async getTOC(): Promise<ReaderTocItem[]> {
    return this.pages.map((p) => ({
      id: `comic-${p.index}`,
      label: `P.${String(p.index + 1).padStart(3, '0')} ${p.name}`,
      href: `comic:${p.index}`,
      chapterIndex: p.index,
    }));
  }
  async search(): Promise<ReaderSearchHit[]> {
    return [];
  }
  async render(): Promise<void> {}
  async close(): Promise<void> {}
  async destroy(): Promise<void> {}
}
