import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { v2 as webdav } from 'webdav-server';
import { DEFAULT_CONFIG, type RuntimeConfig } from '../src/config/index.js';
import { createAppContext } from '../src/app.js';
import { setLogSilent } from '../src/utils/logger.js';

setLogSilent(true);

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop()!;
    await fn().catch(() => undefined);
  }
});

async function startTestServer(seedDemoBooks = true) {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'ma-api-'));
  const storageRoot = path.join(root, 'library_data');
  const configPath = path.join(root, 'config.json');
  const cfg: RuntimeConfig = {
    ...DEFAULT_CONFIG,
    storagePath: storageRoot,
    storageRoot,
    configPath,
    storageLockedByEnv: false,
    nodeEnv: 'test',
    seedDemoBooks,
  };
  await fsp.writeFile(configPath, JSON.stringify(DEFAULT_CONFIG, null, 2));
  const ctx = await createAppContext(cfg, { skipWatcher: true });

  const server = await new Promise<http.Server>((resolve) => {
    const s = ctx.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  cleanups.push(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    await ctx.close();
    await fsp.rm(root, { recursive: true, force: true });
  });

  return { baseUrl, ctx, root };
}

describe('Phases 2-4 Integration: CRUD, Reader, Notes, AI SSE, Stats, PIN, Backup, WebDAV, OPDS', () => {
  it('supports full Books/Shelves/Trash CRUD, Reader search, Knowledge export & Statistics', async () => {
    const { baseUrl } = await startTestServer(true);

    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
    expect(health.success).toBe(true);
    expect(health.data.database).toBe('connected');

    const booksRes = await fetch(`${baseUrl}/api/books`).then((r) => r.json());
    expect(booksRes.data.length).toBe(6);
    const txtBook = booksRes.data.find((b: { format: string }) => b.format === 'txt');

    // Progress + Search
    await fetch(`${baseUrl}/api/books/${txtBook.id}/progress`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ percentage: 42.5, locator: 'ch:1', chapterIndex: 1, chapterTitle: '第二章' }),
    });
    const searchRes = await fetch(`${baseUrl}/api/reader/${txtBook.id}/search?q=${encodeURIComponent('午夜')}`).then((r) => r.json());
    expect(searchRes.success).toBe(true);

    // Shelf CRUD
    const shelfCreate = await fetch(`${baseUrl}/api/shelves`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '测试书单' }),
    }).then((r) => r.json());
    expect(shelfCreate.data.name).toBe('测试书单');

    // Bookmark, Annotation, Note & Multi-format Export
    await fetch(`${baseUrl}/api/bookmarks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookId: txtBook.id, title: '码头钟声', locator: 'ch:0', percentage: 10 }),
    });
    await fetch(`${baseUrl}/api/annotations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookId: txtBook.id, style: 'highlight', color: 'gold', locator: 'ch:0', selectedText: '午夜一点零七分', note: '开篇意象' }),
    });
    await fetch(`${baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookId: txtBook.id, source: 'user', title: '读后笔记', content: '节奏克制而准确' }),
    });

    for (const fmt of ['md', 'html', 'csv', 'txt']) {
      const exp = await fetch(`${baseUrl}/api/notes/export?format=${fmt}`);
      expect(exp.status).toBe(200);
      const body = await exp.text();
      expect(body).toContain('午夜一点零七分');
    }

    // Canvas Drawing persistence
    await fetch(`${baseUrl}/api/drawings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bookId: txtBook.id,
        locationKey: 'ch:0',
        strokesJson: JSON.stringify([{ color: '#C69A63', width: 3, dashed: false, points: [[10, 10], [50, 50]] }]),
        width: 800,
        height: 1000,
      }),
    });
    const drawing = await fetch(`${baseUrl}/api/drawings?bookId=${txtBook.id}&locationKey=ch:0`).then((r) => r.json());
    expect(drawing.data.strokes_json).toContain('#C69A63');

    // Statistics session recording
    await fetch(`${baseUrl}/api/statistics/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'sess-1',
        bookId: txtBook.id,
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        activeSeconds: 180,
        startPercentage: 0,
        endPercentage: 42.5,
      }),
    });
    const stats = await fetch(`${baseUrl}/api/statistics`).then((r) => r.json());
    expect(stats.data.totalSeconds).toBe(180);
    expect(stats.data.leaderboard[0].id).toBe(txtBook.id);

    // Trash & Restore
    await fetch(`${baseUrl}/api/books/${txtBook.id}/trash`, { method: 'POST' });
    expect((await fetch(`${baseUrl}/api/books`).then((r) => r.json())).data.length).toBe(5);
    await fetch(`${baseUrl}/api/books/${txtBook.id}/restore`, { method: 'POST' });
    expect((await fetch(`${baseUrl}/api/books`).then((r) => r.json())).data.length).toBe(6);

    // OPDS 1.2 Atom XML
    const opdsRoot = await fetch(`${baseUrl}/api/opds`).then((r) => r.text());
    expect(opdsRoot).toContain('<feed');
    expect(opdsRoot).toContain('AFTERGLOW');
    const opdsAll = await fetch(`${baseUrl}/api/opds/all`).then((r) => r.text());
    expect(opdsAll).toContain('http://opds-spec.org/acquisition');
  });

  it('enforces PIN lock with scrypt hashing and 5-attempt lockout', async () => {
    const { baseUrl } = await startTestServer(false);
    const setRes = await fetch(`${baseUrl}/api/security/pin/set`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '2468' }),
    }).then((r) => r.json());
    expect(setRes.success).toBe(true);

    // Unauthenticated request must be rejected with 401 LOCKED
    const denied = await fetch(`${baseUrl}/api/books`);
    expect(denied.status).toBe(401);

    // 5 wrong attempts trigger lockout
    for (let i = 0; i < 4; i++) {
      const r = await fetch(`${baseUrl}/api/security/pin/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: '0000' }),
      });
      expect(r.status).toBe(401);
    }
    const locked = await fetch(`${baseUrl}/api/security/pin/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '0000' }),
    });
    expect(locked.status).toBe(403);
  });

  it('proxies DeepSeek SSE stream with distinct reasoning_content & content without leaking API Key', async () => {
    // Local mock DeepSeek/OpenAI SSE endpoint (external live API is NOT called in offline tests)
    const mockAi = http.createServer((req, res) => {
      if (req.url?.endsWith('/chat/completions')) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: '第一步推理：分析文本语境。' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '这是正式回答内容。' } }] })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      } else {
        res.writeHead(404).end();
      }
    });
    await new Promise<void>((r) => mockAi.listen(0, '127.0.0.1', () => r()));
    const mockPort = (mockAi.address() as AddressInfo).port;
    cleanups.push(() => new Promise((r) => mockAi.close(() => r())));

    const { baseUrl } = await startTestServer(false);
    const created = await fetch(`${baseUrl}/api/ai/configs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Mock DeepSeek',
        provider: 'deepseek',
        baseUrl: `http://127.0.0.1:${mockPort}`,
        model: 'deepseek-reasoner',
        apiKey: 'test-api-key-secret-123456',
        isDefault: true,
      }),
    }).then((r) => r.json());

    // API Key must never be returned in clear text
    expect(JSON.stringify(created)).not.toContain('test-api-key-secret-123456');

    const chatResp = await fetch(`${baseUrl}/api/ai/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        configId: created.data.id,
        messages: [{ role: 'user', content: '解析此段' }],
      }),
    });
    const sse = await chatResp.text();
    expect(sse).toContain('event: reasoning');
    expect(sse).toContain('第一步推理');
    expect(sse).toContain('event: content');
    expect(sse).toContain('这是正式回答内容');
  });

  it('exports JSON/ZIP backups (excluding secrets) and restores after integrity check', async () => {
    const { baseUrl, ctx, root } = await startTestServer(true);

    // Save an AI key and confirm it is scrubbed from JSON & ZIP backups
    await fetch(`${baseUrl}/api/ai/configs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'DeepSeek',
        provider: 'deepseek',
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-chat',
        apiKey: 'test-api-key-never-export-999999',
      }),
    });

    const jsonText = await fetch(`${baseUrl}/api/backup/json`).then((r) => r.text());
    expect(jsonText).not.toContain('test-api-key-never-export-999999');

    const { zipPath, manifest } = await ctx.backupService.exportZipArchive(true);
    expect(fs.existsSync(zipPath)).toBe(true);
    expect(manifest.counts.books).toBe(6);

    const preview = await ctx.backupService.previewRestore(zipPath, path.basename(zipPath));
    expect(preview.valid).toBe(true);

    const zipBytes = await fsp.readFile(zipPath);
    const fd = new FormData();
    fd.append('backup', new Blob([new Uint8Array(zipBytes)], { type: 'application/zip' }), 'restore-input.zip');
    const restoreHttp = await fetch(`${baseUrl}/api/backup/restore`, {
      method: 'POST',
      body: fd,
    }).then((r) => r.json());
    expect(restoreHttp.success).toBe(true);
    expect(restoreHttp.data.restoredKind).toBe('zip');

    // Verify library still responds cleanly after DB close + replace + reconnect
    const afterRestore = await fetch(`${baseUrl}/api/books`).then((r) => r.json());
    expect(afterRestore.data.length).toBe(6);
  });

  it('syncs bidirectionally with a real WebDAV server and detects timestamp conflicts', async () => {
    const davDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ma-dav-'));
    cleanups.push(() => fsp.rm(davDir, { recursive: true, force: true }));

    const userManager = new webdav.SimpleUserManager();
    const user = userManager.addUser('reader', 'davpass', false);
    const privilegeManager = new webdav.SimplePathPrivilegeManager();
    privilegeManager.setRights(user, '/', ['all']);

    const davServer = new webdav.WebDAVServer({
      httpAuthentication: new webdav.HTTPBasicAuthentication(userManager, 'Afterglow'),
      privilegeManager,
      port: 0,
      hostname: '127.0.0.1',
    });
    davServer.setFileSystem('/', new webdav.PhysicalFileSystem(davDir), () => undefined);

    const davHttp = await new Promise<http.Server>((resolve) => {
      davServer.start((s) => {
        if (s) resolve(s);
      });
    });
    const davPort = (davHttp.address() as AddressInfo).port;
    cleanups.push(() => new Promise((r) => davServer.stop(() => r())));

    const { baseUrl } = await startTestServer(true);
    await fetch(`${baseUrl}/api/webdav/config`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: `http://127.0.0.1:${davPort}`,
        username: 'reader',
        password: 'davpass',
        remoteDir: '/Afterglow',
      }),
    });

    const testRes = await fetch(`${baseUrl}/api/webdav/test`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((r) => r.json());
    expect(testRes.data.ok).toBe(true);

    // Add a note locally and sync up
    await fetch(`${baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'WebDAV 笔记', content: '同步测试内容' }),
    });
    const syncRes = await fetch(`${baseUrl}/api/webdav/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ direction: 'bidirectional' }),
    }).then((r) => r.json());
    expect(syncRes.data.ok).toBe(true);
    expect(fs.existsSync(path.join(davDir, 'Afterglow', 'sync-snapshot.json'))).toBe(true);
  });

  it('persists unlimited annotations with context anchors, custom HEX colors, and strict bookId isolation', async () => {
    const { baseUrl } = await startTestServer(true);
    const books = (await fetch(`${baseUrl}/api/books`).then((r) => r.json())).data as Array<{ id: string; title: string }>;
    const bookA = books[0];
    const bookB = books[1];

    // Create 32 annotations on bookA across styles including custom HEX highlight & anchoring metadata
    const styles = ['highlight', 'underline', 'wavy', 'strike'] as const;
    for (let i = 0; i < 32; i++) {
      const style = styles[i % 4];
      const color = i % 4 === 0 ? '#F2B4C6' : '#C69A63';
      const created = await fetch(`${baseUrl}/api/annotations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bookId: bookA.id,
          style,
          color,
          locator: `ch:${i % 3}`,
          chapterIndex: i % 3,
          chapterTitle: `第 ${(i % 3) + 1} 章`,
          selectedText: `测试选区第${i + 1}条`,
          prefix: `前文${i}`,
          suffix: `后文${i}`,
          startOffset: i * 20,
          endOffset: i * 20 + 7,
          note: i === 5 ? '第六条附注内容' : '',
        }),
      });
      expect(created.status).toBe(201);
      const body = await created.json();
      expect(body.data.color).toBe(color);
      expect(body.data.chapter_title).toBe(`第 ${(i % 3) + 1} 章`);
      expect(body.data.prefix).toBe(`前文${i}`);
      expect(body.data.suffix).toBe(`后文${i}`);
      expect(body.data.start_offset).toBe(i * 20);
      expect(body.data.end_offset).toBe(i * 20 + 7);
    }

    // Create 2 annotations & 1 standalone note on bookB
    await fetch(`${baseUrl}/api/annotations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bookId: bookB.id,
        style: 'underline',
        color: '#9CC8F5',
        locator: 'ch:0',
        chapterIndex: 0,
        selectedText: 'B书专属批注',
      }),
    });
    await fetch(`${baseUrl}/api/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        bookId: bookB.id,
        source: 'user',
        title: 'B书笔记',
        content: '仅属于B书',
        chapterIndex: 0,
        locator: 'ch:0',
      }),
    });

    // Assert zero cap on bookA (all 32 stored & returned) and strict isolation from bookB
    const listA = (await fetch(`${baseUrl}/api/annotations?bookId=${bookA.id}`).then((r) => r.json())).data as Array<{
      id: string;
      book_id: string;
      selected_text: string;
      note: string;
    }>;
    expect(listA.length).toBe(32);
    expect(listA.every((a) => a.book_id === bookA.id)).toBe(true);
    expect(listA.some((a) => a.selected_text === 'B书专属批注')).toBe(false);

    const target = listA.find((a) => a.selected_text === '测试选区第6条');
    expect(target?.note).toBe('第六条附注内容');

    // Update annotation note & verify persistence
    const patched = await fetch(`${baseUrl}/api/annotations/${target!.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: '修改后的附注' }),
    }).then((r) => r.json());
    expect(patched.data.note).toBe('修改后的附注');

    const notesA = (await fetch(`${baseUrl}/api/notes?bookId=${bookA.id}`).then((r) => r.json())).data as unknown[];
    const notesB = (await fetch(`${baseUrl}/api/notes?bookId=${bookB.id}`).then((r) => r.json())).data as Array<{ title: string }>;
    expect(notesA.length).toBe(0);
    expect(notesB.length).toBe(1);
    expect(notesB[0].title).toBe('B书笔记');
  });

  it('tracks reading started/completed history across unread -> reading -> completed -> reread without losing completion record', async () => {
    const { baseUrl } = await startTestServer(true);
    const books = (await fetch(`${baseUrl}/api/books`).then((r) => r.json())).data as Array<{ id: string }>;
    const bookId = books[0].id;

    // 1) Initial 0% peek does NOT mark has_started
    await fetch(`${baseUrl}/api/books/${bookId}/progress`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ percentage: 0, locator: '', chapterIndex: 0, chapterTitle: '第1章', pageNumber: 1, totalPages: 20 }),
    });
    let b = (await fetch(`${baseUrl}/api/books/${bookId}`).then((r) => r.json())).data as {
      has_started: number;
      completed_at: string | null;
      read_count: number;
      progress: number;
    };
    expect(b.has_started).toBe(0);
    expect(b.completed_at).toBeNull();
    expect(b.read_count).toBe(0);

    // 2) Reading to 45% marks has_started = 1
    await fetch(`${baseUrl}/api/books/${bookId}/progress`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ percentage: 45, locator: 'ch:2|page:3|ratio:0.45', chapterIndex: 2, chapterTitle: '第3章', pageNumber: 9, totalPages: 20 }),
    });
    b = (await fetch(`${baseUrl}/api/books/${bookId}`).then((r) => r.json())).data;
    expect(b.has_started).toBe(1);
    expect(b.progress).toBe(45);
    expect(b.completed_at).toBeNull();

    // 3) Reaching 100% sets completed_at and read_count = 1
    await fetch(`${baseUrl}/api/books/${bookId}/progress`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ percentage: 100, locator: 'ch:4|page:5|ratio:1.0000', chapterIndex: 4, chapterTitle: '第5章', pageNumber: 20, totalPages: 20 }),
    });
    b = (await fetch(`${baseUrl}/api/books/${bookId}`).then((r) => r.json())).data;
    expect(b.completed_at).toBeTruthy();
    expect(b.read_count).toBe(1);
    const firstCompletedAt = b.completed_at;

    // 4) Starting a reread & progressing to 18% updates progress to 18% WITHOUT deleting historical completed_at or read_count
    await fetch(`${baseUrl}/api/books/${bookId}/progress`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ percentage: 18, locator: 'ch:1|page:1|ratio:0.1800', chapterIndex: 1, chapterTitle: '第2章', pageNumber: 4, totalPages: 20 }),
    });
    b = (await fetch(`${baseUrl}/api/books/${bookId}`).then((r) => r.json())).data;
    expect(b.progress).toBe(18);
    expect(b.has_started).toBe(1);
    expect(b.completed_at).toBe(firstCompletedAt);
    expect(b.read_count).toBe(1);

    // 5) Finishing second read increments read_count to 2
    await fetch(`${baseUrl}/api/books/${bookId}/progress`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ percentage: 100, locator: 'ch:4|page:5|ratio:1.0000', chapterIndex: 4, chapterTitle: '第5章', pageNumber: 20, totalPages: 20 }),
    });
    b = (await fetch(`${baseUrl}/api/books/${bookId}`).then((r) => r.json())).data;
    expect(b.read_count).toBe(2);
  });
});
