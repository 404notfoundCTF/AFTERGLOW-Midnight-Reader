export interface ReaderTocItem {
  id: string;
  label: string;
  href: string;
  chapterIndex?: number;
  subitems?: ReaderTocItem[];
}

export interface ReaderSearchHit {
  locator: string;
  chapterIndex?: number;
  title: string;
  excerpt: string;
}

export interface ReaderLocationState {
  percentage: number;
  locator: string;
  chapterIndex: number;
  chapterTitle: string;
  pageNumber: number;
  totalPages: number;
}

export interface ReaderAdapter {
  readonly kind: 'foliate' | 'pdf' | 'txt' | 'markup' | 'comic';
  open(source: { bookId: string; fileUrl: string; format: string; initialLocator?: string }): Promise<void>;
  close(): Promise<void>;
  getMetadata(): Promise<{ title?: string; author?: string; pageCount?: number }>;
  getContents(): Promise<unknown>;
  getProgress(): Promise<ReaderLocationState>;
  setProgress(target: string | number): Promise<void>;
  getTOC(): Promise<ReaderTocItem[]>;
  search(query: string): Promise<ReaderSearchHit[]>;
  render(container: HTMLElement): Promise<void>;
  destroy(): Promise<void>;
}
