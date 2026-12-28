import type Database from 'better-sqlite3';
import type { StorageManager } from '../storage/storageManager.js';
import type { SettingsRepository } from '../repositories/settingsRepository.js';
import { decryptSecret, encryptSecret, maskSecret } from '../utils/crypto.js';
import { nowIso, sha256Buffer } from '../utils/fs.js';
import { badRequest } from '../utils/errors.js';

export interface WebDavStoredConfig {
  url: string;
  username: string;
  passwordEnc: string;
  remoteDir: string;
  autoSync: boolean;
}

export interface WebDavPublicConfig {
  url: string;
  username: string;
  hasPassword: boolean;
  passwordHint: string;
  remoteDir: string;
  autoSync: boolean;
  lastSyncAt: string | null;
  lastStatus: string | null;
  lastSummary: string | null;
}

export interface WebDavSyncConflict {
  entity: 'progress' | 'note' | 'bookmark' | 'annotation';
  id: string;
  localUpdatedAt: string;
  remoteUpdatedAt: string;
  resolution: 'kept_newer_remote' | 'kept_newer_local';
}

export interface WebDavSyncReport {
  ok: boolean;
  uploadedCount: number;
  downloadedCount: number;
  conflicts: WebDavSyncConflict[];
  syncedAt: string;
  remoteManifestPath: string;
}

interface SyncSnapshot {
  version: 1;
  updatedAt: string;
  progress: Array<Record<string, unknown> & { book_id: string; updated_at: string }>;
  notes: Array<Record<string, unknown> & { id: string; updated_at: string }>;
  bookmarks: Array<Record<string, unknown> & { id: string; updated_at: string }>;
  annotations: Array<Record<string, unknown> & { id: string; updated_at: string }>;
}

export class WebDavService {
  constructor(
    private readonly getDb: () => Database.Database,
    private readonly storage: StorageManager,
    private readonly settingsRepo: SettingsRepository,
  ) {}

  private get db(): Database.Database {
    return this.getDb();
  }

  private getStored(): WebDavStoredConfig {
    return this.settingsRepo.get<WebDavStoredConfig>('webdav.config', {
      url: '',
      username: '',
      passwordEnc: '',
      remoteDir: '/Afterglow',
      autoSync: false,
    });
  }

  getConfig(): WebDavPublicConfig {
    const cfg = this.getStored();
    const pass = decryptSecret(this.storage, cfg.passwordEnc);
    const state = this.db.prepare('SELECT * FROM webdav_sync_state WHERE id = ?').get('default') as
      | { last_sync_at: string | null; last_status: string | null; last_summary: string | null }
      | undefined;

    return {
      url: cfg.url,
      username: cfg.username,
      hasPassword: Boolean(pass),
      passwordHint: maskSecret(pass),
      remoteDir: cfg.remoteDir || '/Afterglow',
      autoSync: Boolean(cfg.autoSync),
      lastSyncAt: state?.last_sync_at ?? null,
      lastStatus: state?.last_status ?? null,
      lastSummary: state?.last_summary ?? null,
    };
  }

  saveConfig(input: { url: string; username?: string; password?: string; remoteDir?: string; autoSync?: boolean }): WebDavPublicConfig {
    const prev = this.getStored();
    const url = input.url.trim().replace(/\/+$/, '');
    if (url) {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw badRequest('WebDAV 地址格式无效', 'INVALID_WEBDAV_URL');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw badRequest('WebDAV 仅支持 HTTP / HTTPS 地址', 'INVALID_WEBDAV_PROTOCOL');
      }
    }
    const nextPass =
      input.password !== undefined && input.password !== ''
        ? encryptSecret(this.storage, input.password)
        : prev.passwordEnc;

    const remoteDir = '/' + (input.remoteDir ?? prev.remoteDir ?? '/Afterglow').replace(/^\/+|\/+$/g, '');
    this.settingsRepo.set('webdav.config', {
      url,
      username: input.username ?? prev.username,
      passwordEnc: nextPass,
      remoteDir,
      autoSync: input.autoSync ?? prev.autoSync,
    });
    return this.getConfig();
  }

  private authHeaders(cfg: WebDavStoredConfig): Record<string, string> {
    const pass = decryptSecret(this.storage, cfg.passwordEnc);
    if (!cfg.username && !pass) return {};
    const token = Buffer.from(`${cfg.username}:${pass}`, 'utf8').toString('base64');
    return { Authorization: `Basic ${token}` };
  }

  private async davFetch(url: string, init: RequestInit, retries = 2): Promise<globalThis.Response> {
    let lastErr: unknown;
    for (let i = 0; i <= retries; i++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        const resp = await fetch(url, { ...init, signal: controller.signal });
        clearTimeout(timer);
        if (resp.status >= 500 && i < retries) {
          await new Promise((r) => setTimeout(r, 350 * (i + 1)));
          continue;
        }
        return resp;
      } catch (e) {
        clearTimeout(timer);
        lastErr = e;
        if (i < retries) await new Promise((r) => setTimeout(r, 350 * (i + 1)));
      }
    }
    throw lastErr;
  }

  private joinUrl(base: string, ...parts: string[]): string {
    const cleanBase = base.replace(/\/+$/, '');
    const suffix = parts
      .map((p) => p.replace(/^\/+|\/+$/g, ''))
      .filter(Boolean)
      .join('/');
    return suffix ? `${cleanBase}/${suffix}` : cleanBase;
  }

  async testConnection(override?: { url?: string; username?: string; password?: string; remoteDir?: string }): Promise<{
    ok: boolean;
    status: number;
    message: string;
  }> {
    const stored = this.getStored();
    const cfg: WebDavStoredConfig = {
      url: (override?.url ?? stored.url).trim().replace(/\/+$/, ''),
      username: override?.username ?? stored.username,
      passwordEnc: override?.password ? encryptSecret(this.storage, override.password) : stored.passwordEnc,
      remoteDir: override?.remoteDir ?? stored.remoteDir,
      autoSync: stored.autoSync,
    };
    if (!cfg.url) throw badRequest('请先填写 WebDAV 服务地址', 'WEBDAV_NOT_CONFIGURED');

    const resp = await this.davFetch(cfg.url, {
      method: 'PROPFIND',
      headers: { ...this.authHeaders(cfg), Depth: '0' },
    });
    if (resp.status === 207 || resp.status === 200 || resp.status === 204) {
      return { ok: true, status: resp.status, message: 'WebDAV 连接与鉴权验证通过' };
    }
    if (resp.status === 401 || resp.status === 403) {
      throw badRequest(`WebDAV 鉴权失败 (HTTP ${resp.status})，请检查用户名与密码`, 'WEBDAV_AUTH_FAILED');
    }
    throw badRequest(`WebDAV 服务器返回异常状态码: HTTP ${resp.status}`, 'WEBDAV_ERROR');
  }

  private async ensureRemoteDir(cfg: WebDavStoredConfig): Promise<void> {
    const segments = (cfg.remoteDir || '/Afterglow').split('/').filter(Boolean);
    let cur = cfg.url;
    for (const seg of segments) {
      cur = this.joinUrl(cur, seg);
      const r = await this.davFetch(cur, {
        method: 'MKCOL',
        headers: this.authHeaders(cfg),
      });
      // 201 created, 405 already exists, 301/302/409 acceptable if parent exists
      if (![200, 201, 204, 405].includes(r.status) && r.status >= 400) {
        const probe = await this.davFetch(cur, { method: 'PROPFIND', headers: { ...this.authHeaders(cfg), Depth: '0' } });
        if (probe.status !== 207 && probe.status !== 200) {
          throw badRequest(`无法创建远端同步目录 ${cur} (HTTP ${r.status})`, 'WEBDAV_MKCOL_FAILED');
        }
      }
    }
  }

  private collectLocalSnapshot(): SyncSnapshot {
    return {
      version: 1,
      updatedAt: nowIso(),
      progress: this.db.prepare('SELECT * FROM reading_progress').all() as SyncSnapshot['progress'],
      notes: this.db.prepare('SELECT * FROM notes').all() as SyncSnapshot['notes'],
      bookmarks: this.db.prepare('SELECT * FROM bookmarks').all() as SyncSnapshot['bookmarks'],
      annotations: this.db.prepare('SELECT * FROM annotations').all() as SyncSnapshot['annotations'],
    };
  }

  async syncNow(direction: 'bidirectional' | 'upload' = 'bidirectional'): Promise<WebDavSyncReport> {
    const cfg = this.getStored();
    if (!cfg.url) throw badRequest('尚未配置 WebDAV 服务地址', 'WEBDAV_NOT_CONFIGURED');

    await this.ensureRemoteDir(cfg);
    const snapshotUrl = this.joinUrl(cfg.url, cfg.remoteDir, 'sync-snapshot.json');
    const headers = this.authHeaders(cfg);

    let remote: SyncSnapshot | null = null;
    if (direction === 'bidirectional') {
      const getResp = await this.davFetch(snapshotUrl, { method: 'GET', headers });
      if (getResp.status === 200) {
        try {
          remote = JSON.parse(await getResp.text()) as SyncSnapshot;
        } catch {
          remote = null;
        }
      } else if (getResp.status !== 404) {
        throw badRequest(`读取远端同步清单失败: HTTP ${getResp.status}`, 'WEBDAV_READ_FAILED');
      }
    }

    const local = this.collectLocalSnapshot();
    const conflicts: WebDavSyncConflict[] = [];
    let downloadedCount = 0;

    if (remote && direction === 'bidirectional') {
      const db = this.db;
      const tx = db.transaction(() => {
        // Merge reading_progress by updated_at (conflict-aware)
        const localProgressMap = new Map(local.progress.map((p) => [p.book_id, p]));
        for (const rp of remote.progress ?? []) {
          const exists = db.prepare('SELECT 1 FROM books WHERE id = ?').get(rp.book_id);
          if (!exists) continue;
          const loc = localProgressMap.get(rp.book_id);
          if (!loc) {
            db.prepare(
              'INSERT INTO reading_progress (book_id, percentage, locator, chapter_index, chapter_title, page_number, total_pages, updated_at) VALUES (@book_id, @percentage, @locator, @chapter_index, @chapter_title, @page_number, @total_pages, @updated_at)',
            ).run(rp);
            downloadedCount++;
          } else if (rp.updated_at !== loc.updated_at && sha256Buffer(JSON.stringify(rp)) !== sha256Buffer(JSON.stringify(loc))) {
            if (rp.updated_at > loc.updated_at) {
              db.prepare(
                'UPDATE reading_progress SET percentage=@percentage, locator=@locator, chapter_index=@chapter_index, chapter_title=@chapter_title, page_number=@page_number, total_pages=@total_pages, updated_at=@updated_at WHERE book_id=@book_id',
              ).run(rp);
              downloadedCount++;
              conflicts.push({
                entity: 'progress',
                id: rp.book_id,
                localUpdatedAt: loc.updated_at,
                remoteUpdatedAt: rp.updated_at,
                resolution: 'kept_newer_remote',
              });
            } else {
              conflicts.push({
                entity: 'progress',
                id: rp.book_id,
                localUpdatedAt: loc.updated_at,
                remoteUpdatedAt: rp.updated_at,
                resolution: 'kept_newer_local',
              });
            }
          }
        }

        // Merge notes
        const localNotesMap = new Map(local.notes.map((n) => [n.id, n]));
        for (const rn of remote.notes ?? []) {
          if (rn.book_id && !db.prepare('SELECT 1 FROM books WHERE id = ?').get(rn.book_id)) continue;
          const ln = localNotesMap.get(rn.id);
          if (!ln) {
            db.prepare(
              'INSERT INTO notes (id, book_id, annotation_id, source, title, content, locator, chapter_index, excerpt, created_at, updated_at) VALUES (@id, @book_id, @annotation_id, @source, @title, @content, @locator, @chapter_index, @excerpt, @created_at, @updated_at)',
            ).run(rn);
            downloadedCount++;
          } else if (rn.updated_at !== ln.updated_at && rn.content !== ln.content) {
            if (rn.updated_at > ln.updated_at) {
              db.prepare('UPDATE notes SET title=@title, content=@content, updated_at=@updated_at WHERE id=@id').run(rn);
              downloadedCount++;
              conflicts.push({
                entity: 'note',
                id: rn.id,
                localUpdatedAt: ln.updated_at,
                remoteUpdatedAt: rn.updated_at,
                resolution: 'kept_newer_remote',
              });
            } else {
              conflicts.push({
                entity: 'note',
                id: rn.id,
                localUpdatedAt: ln.updated_at,
                remoteUpdatedAt: rn.updated_at,
                resolution: 'kept_newer_local',
              });
            }
          }
        }

        // Merge bookmarks
        const localBmMap = new Map(local.bookmarks.map((b) => [b.id, b]));
        for (const rb of remote.bookmarks ?? []) {
          if (!db.prepare('SELECT 1 FROM books WHERE id = ?').get(rb.book_id)) continue;
          const lb = localBmMap.get(rb.id);
          if (!lb) {
            db.prepare(
              'INSERT INTO bookmarks (id, book_id, title, note, locator, chapter_index, percentage, excerpt, created_at, updated_at) VALUES (@id, @book_id, @title, @note, @locator, @chapter_index, @percentage, @excerpt, @created_at, @updated_at)',
            ).run(rb);
            downloadedCount++;
          } else if (rb.updated_at > lb.updated_at) {
            db.prepare('UPDATE bookmarks SET title=@title, note=@note, updated_at=@updated_at WHERE id=@id').run(rb);
            downloadedCount++;
          }
        }

        // Merge annotations
        const localAnnMap = new Map(local.annotations.map((a) => [a.id, a]));
        for (const ra of remote.annotations ?? []) {
          if (!db.prepare('SELECT 1 FROM books WHERE id = ?').get(ra.book_id)) continue;
          const la = localAnnMap.get(ra.id);
          if (!la) {
            db.prepare(
              'INSERT INTO annotations (id, book_id, style, color, locator, chapter_index, selected_text, note, created_at, updated_at) VALUES (@id, @book_id, @style, @color, @locator, @chapter_index, @selected_text, @note, @created_at, @updated_at)',
            ).run(ra);
            downloadedCount++;
          } else if (ra.updated_at > la.updated_at) {
            db.prepare('UPDATE annotations SET style=@style, color=@color, note=@note, updated_at=@updated_at WHERE id=@id').run(ra);
            downloadedCount++;
          }
        }
      });
      tx();
    }

    const merged = this.collectLocalSnapshot();
    const putResp = await this.davFetch(snapshotUrl, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(merged, null, 2),
    });
    if (![200, 201, 204].includes(putResp.status)) {
      throw badRequest(`上传同步快照失败: HTTP ${putResp.status}`, 'WEBDAV_WRITE_FAILED');
    }

    const syncedAt = nowIso();
    const uploadedCount = merged.progress.length + merged.notes.length + merged.bookmarks.length + merged.annotations.length;
    const summary = `上传 ${uploadedCount} 条记录，合并拉取 ${downloadedCount} 条，冲突处理 ${conflicts.length} 项`;

    this.db
      .prepare(`
        INSERT INTO webdav_sync_state (id, last_sync_at, last_status, last_summary, remote_etag)
        VALUES ('default', ?, 'success', ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          last_sync_at = excluded.last_sync_at,
          last_status = excluded.last_status,
          last_summary = excluded.last_summary,
          remote_etag = excluded.remote_etag
      `)
      .run(syncedAt, summary, putResp.headers.get('etag') ?? '');

    return {
      ok: true,
      uploadedCount,
      downloadedCount,
      conflicts,
      syncedAt,
      remoteManifestPath: snapshotUrl,
    };
  }
}
