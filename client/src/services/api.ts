import type {
  AiConfigItem,
  AnnotationItem,
  BookItem,
  BookmarkItem,
  CategoryItem,
  ImportJobItem,
  NoteItem,
  ReaderManifest,
  ReaderStyleConfig,
  ShelfItem,
  StatisticsSummary,
  StorageUsage,
  TagItem,
  TtsPlaybackPrefs,
  TtsProfileDraft,
  TtsProfileItem,
  TtsStateResponse,
  WatcherStatus,
} from '../types';

export interface ApiEnvelope<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string };
}

const PIN_TOKEN_STORAGE_KEY = 'afterglow_pin_token';

export function getStoredPinToken(): string {
  try {
    return sessionStorage.getItem(PIN_TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setStoredPinToken(token: string): void {
  try {
    if (token) sessionStorage.setItem(PIN_TOKEN_STORAGE_KEY, token);
    else sessionStorage.removeItem(PIN_TOKEN_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export class ApiClientError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const pinToken = getStoredPinToken();
  if (pinToken && !headers.has('x-archive-pin-token')) {
    headers.set('x-archive-pin-token', pinToken);
  }
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const resp = await fetch(url, { cache: 'no-store', ...init, headers });
  const text = await resp.text();
  let json: ApiEnvelope<T> | null = null;
  try {
    json = JSON.parse(text) as ApiEnvelope<T>;
  } catch {
    if (!resp.ok) throw new ApiClientError('HTTP_ERROR', `请求失败 (HTTP ${resp.status})`, resp.status);
    throw new ApiClientError('INVALID_JSON', '服务端返回了非 JSON 响应', resp.status);
  }

  if (!resp.ok || !json.success) {
    throw new ApiClientError(
      json.error?.code || `HTTP_${resp.status}`,
      json.error?.message || `请求失败 (HTTP ${resp.status})`,
      resp.status,
    );
  }
  return json.data as T;
}

export function withPinTokenQuery(url: string): string {
  const token = getStoredPinToken();
  if (!token) return url;
  return `${url}${url.includes('?') ? '&' : '?'}pinToken=${encodeURIComponent(token)}`;
}

export const api = {
  health: () =>
    request<{
      status: string;
      name: string;
      version: string;
      database: string;
      storageWritable: boolean;
      storageRoot: string;
      watcher: WatcherStatus;
      pinEnabled: boolean;
    }>('/api/health'),

  // PIN
  pinStatus: () => request<{ enabled: boolean; unlocked: boolean; failedAttempts: number; lockedUntil: string | null }>('/api/security/pin/status'),
  pinVerify: (pin: string) => request<{ token: string }>('/api/security/pin/verify', { method: 'POST', body: JSON.stringify({ pin }) }),
  pinSet: (pin: string, currentPin?: string) =>
    request<{ token: string }>('/api/security/pin/set', { method: 'POST', body: JSON.stringify({ pin, currentPin }) }),
  pinDisable: (pin: string) => request<{ enabled: boolean }>('/api/security/pin/disable', { method: 'POST', body: JSON.stringify({ pin }) }),
  pinLock: () => request<{ locked: boolean }>('/api/security/pin/lock', { method: 'POST' }),

  // Books
  listBooks: (params: Record<string, string | boolean | undefined> = {}) => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '' && v !== false) sp.set(k, String(v));
    }
    const qs = sp.toString();
    return request<BookItem[]>(`/api/books${qs ? `?${qs}` : ''}`);
  },
  getBook: (id: string) => request<BookItem>(`/api/books/${id}`),
  updateBookMetadata: (
    id: string,
    patch: { title?: string; author?: string; description?: string; language?: string; category_id?: string | null; is_favorite?: boolean; tags?: string[] },
  ) => request<BookItem>(`/api/books/${id}/metadata`, { method: 'PATCH', body: JSON.stringify(patch) }),
  uploadBookCover: (id: string, file: File) => {
    const fd = new FormData();
    fd.append('cover', file);
    return request<BookItem>(`/api/books/${id}/cover`, { method: 'POST', body: fd });
  },
  saveProgress: (
    id: string,
    data: { percentage: number; locator: string; chapterIndex: number; chapterTitle: string; pageNumber?: number; totalPages?: number },
  ) => request<BookItem>(`/api/books/${id}/progress`, { method: 'PUT', body: JSON.stringify(data) }),
  trashBook: (id: string) => request<{ id: string; trashed: boolean }>(`/api/books/${id}/trash`, { method: 'POST' }),
  restoreBook: (id: string) => request<BookItem>(`/api/books/${id}/restore`, { method: 'POST' }),
  deleteBookPermanently: (id: string, deleteFile = true) =>
    request<{ id: string; deleted: boolean }>(`/api/books/${id}?deleteFile=${deleteFile}`, { method: 'DELETE' }),

  // Shelves, Categories, Tags
  listShelves: () => request<ShelfItem[]>('/api/shelves'),
  createShelf: (name: string, description = '') => request<ShelfItem>('/api/shelves', { method: 'POST', body: JSON.stringify({ name, description }) }),
  renameShelf: (id: string, name: string, description?: string) =>
    request<ShelfItem>(`/api/shelves/${id}`, { method: 'PATCH', body: JSON.stringify({ name, description }) }),
  deleteShelf: (id: string) => request<{ deleted: boolean }>(`/api/shelves/${id}`, { method: 'DELETE' }),
  addBookToShelf: (shelfId: string, bookId: string) =>
    request<{ added: boolean }>(`/api/shelves/${shelfId}/books`, { method: 'POST', body: JSON.stringify({ bookId }) }),
  removeBookFromShelf: (shelfId: string, bookId: string) =>
    request<{ removed: boolean }>(`/api/shelves/${shelfId}/books/${bookId}`, { method: 'DELETE' }),
  listCategories: () => request<CategoryItem[]>('/api/categories'),
  listTags: () => request<TagItem[]>('/api/tags'),

  // Import (XHR for real upload progress)
  importFiles: (files: File[], onProgress?: (pct: number) => void) =>
    new Promise<Array<{ job: ImportJobItem; book?: BookItem; duplicateOf?: BookItem }>>((resolve, reject) => {
      const fd = new FormData();
      for (const f of files) fd.append('files', f, f.name);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/api/import');
      const token = getStoredPinToken();
      if (token) xhr.setRequestHeader('x-archive-pin-token', token);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
      };
      xhr.onerror = () => reject(new ApiClientError('NETWORK_ERROR', '上传网络异常', 0));
      xhr.onload = () => {
        try {
          const parsed = JSON.parse(xhr.responseText) as ApiEnvelope<Array<{ job: ImportJobItem; book?: BookItem; duplicateOf?: BookItem }>>;
          if (xhr.status >= 400 || !parsed.success) {
            reject(new ApiClientError(parsed.error?.code || 'IMPORT_ERROR', parsed.error?.message || '导入失败', xhr.status));
            return;
          }
          resolve(parsed.data ?? []);
        } catch {
          reject(new ApiClientError('IMPORT_ERROR', `导入请求返回异常 (HTTP ${xhr.status})`, xhr.status));
        }
      };
      xhr.send(fd);
    }),
  listImportJobs: () => request<ImportJobItem[]>('/api/import/jobs'),

  // Storage & Watcher
  getStorageUsage: () => request<StorageUsage>('/api/storage/usage'),
  migrateStorage: (targetPath: string, mode: 'switch' | 'migrate') =>
    request<{ previousRoot: string; newRoot: string; mode: string; copiedFiles: number; verifiedSha256: boolean; dbIntegrity: string }>(
      '/api/storage/migrate',
      { method: 'POST', body: JSON.stringify({ targetPath, mode }) },
    ),
  getWatcherStatus: () => request<WatcherStatus>('/api/watchers/status'),
  toggleWatcher: (enabled: boolean) => request<WatcherStatus>('/api/watchers/toggle', { method: 'POST', body: JSON.stringify({ enabled }) }),

  // Reader & Fonts
  getReaderManifest: (bookId: string) => request<ReaderManifest>(`/api/reader/${bookId}`),
  getReaderContents: (bookId: string, chapter = 0) =>
    request<{
      format: string;
      chapterIndex: number;
      chapterTitle: string;
      totalChapters: number;
      content?: string;
      pages?: Array<{ index: number; url: string; name: string }>;
    }>(`/api/reader/${bookId}/contents?chapter=${chapter}`),
  reencodeTxt: (bookId: string, encoding: string) =>
    request<ReaderManifest>(`/api/reader/${bookId}/encoding`, { method: 'POST', body: JSON.stringify({ encoding }) }),
  searchReaderText: (bookId: string, q: string) =>
    request<Array<{ chapterIndex: number; chapterTitle: string; snippet: string }>>(`/api/reader/${bookId}/search?q=${encodeURIComponent(q)}`),
  listFonts: () => request<Array<{ name: string; family: string; url: string }>>('/api/fonts'),
  uploadFont: (file: File) => {
    const fd = new FormData();
    fd.append('font', file);
    return request<{ name: string; family: string; url: string }>('/api/fonts', { method: 'POST', body: fd });
  },
  getSettings: () => request<{ globalStyle: ReaderStyleConfig; watcherEnabled: boolean }>('/api/settings'),
  getBookReaderStyle: (bookId: string) =>
    request<{ bookStyle: ReaderStyleConfig | null; globalStyle: ReaderStyleConfig; effective: ReaderStyleConfig }>(`/api/settings/reader/${bookId}`),
  saveReaderStyle: (style: ReaderStyleConfig, bookId?: string) =>
    request<{ saved: boolean }>('/api/settings/reader', { method: 'PUT', body: JSON.stringify({ bookId, style }) }),
  resetBookReaderStyle: (bookId: string) => request<{ reset: boolean }>(`/api/settings/reader/${bookId}`, { method: 'DELETE' }),

  // Knowledge
  listBookmarks: (bookId?: string) => request<BookmarkItem[]>(`/api/bookmarks${bookId ? `?bookId=${encodeURIComponent(bookId)}` : ''}`),
  createBookmark: (data: { bookId: string; title?: string; note?: string; locator: string; chapterIndex?: number; percentage?: number; excerpt?: string }) =>
    request<BookmarkItem>('/api/bookmarks', { method: 'POST', body: JSON.stringify(data) }),
  deleteBookmark: (id: string) => request<{ deleted: boolean }>(`/api/bookmarks/${id}`, { method: 'DELETE' }),

  listAnnotations: (bookId?: string) => request<AnnotationItem[]>(`/api/annotations${bookId ? `?bookId=${encodeURIComponent(bookId)}` : ''}`),
  createAnnotation: (data: {
    bookId: string;
    style: string;
    color: string;
    locator: string;
    chapterIndex?: number;
    chapterTitle?: string;
    selectedText: string;
    prefix?: string;
    suffix?: string;
    startOffset?: number | null;
    endOffset?: number | null;
    note?: string;
  }) => request<AnnotationItem>('/api/annotations', { method: 'POST', body: JSON.stringify(data) }),
  updateAnnotation: (
    id: string,
    patch: { style?: string; color?: string; note?: string; chapterTitle?: string; locator?: string },
  ) => request<AnnotationItem>(`/api/annotations/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteAnnotation: (id: string) => request<{ deleted: boolean }>(`/api/annotations/${id}`, { method: 'DELETE' }),

  listNotes: (params: { bookId?: string; q?: string; source?: string } = {}) => {
    const sp = new URLSearchParams();
    if (params.bookId) sp.set('bookId', params.bookId);
    if (params.q) sp.set('q', params.q);
    if (params.source) sp.set('source', params.source);
    const qs = sp.toString();
    return request<NoteItem[]>(`/api/notes${qs ? `?${qs}` : ''}`);
  },
  createNote: (data: { bookId?: string | null; annotationId?: string | null; source?: 'user' | 'ai' | 'highlight'; title?: string; content: string; locator?: string; chapterIndex?: number; excerpt?: string }) =>
    request<NoteItem>('/api/notes', { method: 'POST', body: JSON.stringify(data) }),
  updateNote: (id: string, patch: { title?: string; content?: string }) =>
    request<NoteItem>(`/api/notes/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteNote: (id: string) => request<{ deleted: boolean }>(`/api/notes/${id}`, { method: 'DELETE' }),

  getDrawing: (bookId: string, locationKey: string) =>
    request<{ id: string; strokes_json: string; width: number; height: number } | null>(
      `/api/drawings?bookId=${encodeURIComponent(bookId)}&locationKey=${encodeURIComponent(locationKey)}`,
    ),
  saveDrawing: (data: { bookId: string; locationKey: string; strokesJson: string; width: number; height: number }) =>
    request<{ id: string }>('/api/drawings', { method: 'PUT', body: JSON.stringify(data) }),
  deleteDrawing: (bookId: string, locationKey: string) =>
    request<{ deleted: boolean }>(`/api/drawings?bookId=${encodeURIComponent(bookId)}&locationKey=${encodeURIComponent(locationKey)}`, {
      method: 'DELETE',
    }),

  // AI
  listAiConfigs: () => request<AiConfigItem[]>('/api/ai/configs'),
  createAiConfig: (data: { name: string; provider: string; baseUrl: string; model: string; apiKey?: string; isDefault?: boolean }) =>
    request<AiConfigItem>('/api/ai/configs', { method: 'POST', body: JSON.stringify(data) }),
  updateAiConfig: (id: string, patch: { name?: string; provider?: string; baseUrl?: string; model?: string; apiKey?: string; isDefault?: boolean }) =>
    request<AiConfigItem>(`/api/ai/configs/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteAiConfig: (id: string) => request<{ deleted: boolean }>(`/api/ai/configs/${id}`, { method: 'DELETE' }),
  testAiConfig: (data: { configId?: string; baseUrl?: string; model?: string; apiKey?: string }) =>
    request<{ ok: boolean; latencyMs: number; model: string; replyPreview: string }>('/api/ai/test', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  // Statistics
  getStatistics: (days = 90) => request<StatisticsSummary>(`/api/statistics?days=${days}`),
  recordReadingSession: (data: { id: string; bookId: string; startedAt: string; endedAt: string; activeSeconds: number; startPercentage: number; endPercentage: number }) =>
    request<{ id: string; activeSeconds: number }>('/api/statistics/sessions', { method: 'POST', body: JSON.stringify(data) }),

  // Backup
  previewBackup: (file: File) => {
    const fd = new FormData();
    fd.append('backup', file);
    return request<{ kind: 'json' | 'zip'; valid: boolean; createdAt?: string; includeBooks?: boolean; counts: Record<string, number>; warnings: string[] }>(
      '/api/backup/preview',
      { method: 'POST', body: fd },
    );
  },
  restoreBackup: (file: File) => {
    const fd = new FormData();
    fd.append('backup', file);
    return request<{ restoredKind: 'json' | 'zip'; safetyBackupFile: string }>('/api/backup/restore', { method: 'POST', body: fd });
  },

  // WebDAV
  getWebDavConfig: () =>
    request<{
      url: string;
      username: string;
      hasPassword: boolean;
      passwordHint: string;
      remoteDir: string;
      autoSync: boolean;
      lastSyncAt: string | null;
      lastStatus: string | null;
      lastSummary: string | null;
    }>('/api/webdav/config'),
  saveWebDavConfig: (data: { url: string; username?: string; password?: string; remoteDir?: string; autoSync?: boolean }) =>
    request('/api/webdav/config', { method: 'PUT', body: JSON.stringify(data) }),
  testWebDav: (data?: { url?: string; username?: string; password?: string; remoteDir?: string }) =>
    request<{ ok: boolean; status: number; message: string }>('/api/webdav/test', { method: 'POST', body: JSON.stringify(data ?? {}) }),
  syncWebDav: (direction: 'bidirectional' | 'upload' = 'bidirectional') =>
    request<{ ok: boolean; uploadedCount: number; downloadedCount: number; conflicts: unknown[]; syncedAt: string }>('/api/webdav/sync', {
      method: 'POST',
      body: JSON.stringify({ direction }),
    }),

  // TTS
  listTtsProfiles: () => request<TtsStateResponse>('/api/tts/profiles'),
  createTtsProfile: (data: TtsProfileDraft) =>
    request<TtsProfileItem>('/api/tts/profiles', { method: 'POST', body: JSON.stringify(data) }),
  updateTtsProfile: (id: string, patch: Partial<TtsProfileDraft>) =>
    request<TtsProfileItem>(`/api/tts/profiles/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteTtsProfile: (id: string) =>
    request<{ deleted: boolean }>(`/api/tts/profiles/${id}`, { method: 'DELETE' }),
  saveTtsPreferences: (prefs: Partial<TtsPlaybackPrefs>) =>
    request<TtsPlaybackPrefs>('/api/tts/preferences', { method: 'PUT', body: JSON.stringify(prefs) }),
  synthesizeTtsAudio: async (
    payload: { profileId?: string; draft?: Partial<TtsProfileDraft>; text: string; speed?: number },
    signal?: AbortSignal,
  ): Promise<Blob> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const pinToken = getStoredPinToken();
    if (pinToken) headers['x-archive-pin-token'] = pinToken;

    const res = await fetch('/api/tts/synthesize', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => null)) as ApiEnvelope<unknown> | null;
      const msg = json?.error?.message || `语音合成请求失败 (HTTP ${res.status})`;
      throw new ApiClientError(json?.error?.code || 'TTS_ERROR', msg, res.status);
    }
    return await res.blob();
  },
};
