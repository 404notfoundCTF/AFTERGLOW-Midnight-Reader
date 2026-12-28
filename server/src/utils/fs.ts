import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export async function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file, { highWaterMark: 1024 * 1024 });
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export function sha256Buffer(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

/** True when `child` is the same as or located inside `parent` (after normalisation). */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Join a storage-relative path safely — throws on traversal. */
export function safeJoin(root: string, rel: string): string {
  if (!rel || path.isAbsolute(rel) || rel.includes('\0')) throw new Error(`Unsafe relative path: ${rel}`);
  const full = path.resolve(root, rel);
  if (!isInside(root, full) || full === path.resolve(root)) throw new Error(`Path escapes storage root: ${rel}`);
  return full;
}

/** Storage-relative POSIX path. */
export function toRel(root: string, full: string): string {
  return path.relative(root, full).split(path.sep).join('/');
}

export async function moveFile(src: string, dest: string): Promise<void> {
  ensureDir(path.dirname(dest));
  try {
    await fsp.rename(src, dest);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EXDEV' || code === 'EPERM' || code === 'EBUSY') {
      await fsp.copyFile(src, dest);
      await fsp.unlink(src).catch(() => undefined);
    } else throw e;
  }
}

export async function dirSize(dir: string): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  async function walk(d: string): Promise<void> {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) {
        try {
          bytes += (await fsp.stat(full)).size;
          files++;
        } catch {
          /* ignore vanished file */
        }
      }
    }
  }
  await walk(dir);
  return { bytes, files };
}

/** Recursively list files (relative POSIX paths) under dir. */
export async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  async function walk(d: string): Promise<void> {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile()) out.push(toRel(dir, full));
    }
  }
  await walk(dir);
  return out;
}

/** Filename safe for headers / downloads (keeps CJK). */
export function sanitizeFilename(name: string, fallback = 'file'): string {
  const base = path.basename(name || '').replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_').trim();
  const clean = base.replace(/^\.+/, '').slice(0, 180);
  return clean || fallback;
}

export function contentDisposition(filename: string, inline = false): string {
  const safe = sanitizeFilename(filename);
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'");
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function uuid(): string {
  return crypto.randomUUID();
}
