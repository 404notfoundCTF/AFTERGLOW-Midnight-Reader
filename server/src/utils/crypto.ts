import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { StorageManager } from '../storage/storageManager.js';

const KEY_FILE = '.archive-secret.key';

/**
 * Derive or load a local 32-byte machine-storage key inside library_data/ so API keys
 * and WebDAV passwords are encrypted at rest in SQLite without hardcoding keys in source.
 */
function getSecretKey(storage: StorageManager): Buffer {
  const file = path.join(storage.getRoot(), KEY_FILE);
  if (fs.existsSync(file)) {
    const raw = fs.readFileSync(file, 'utf8').trim();
    const buf = Buffer.from(raw, 'hex');
    if (buf.length === 32) return buf;
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(file, key.toString('hex'), { mode: 0o600 });
  return key;
}

export function encryptSecret(storage: StorageManager, plaintext: string): string {
  if (!plaintext) return '';
  const key = getSecretKey(storage);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

export function decryptSecret(storage: StorageManager, encoded: string): string {
  if (!encoded) return '';
  if (!encoded.startsWith('v1:')) return encoded;
  const parts = encoded.split(':');
  if (parts.length !== 4) return '';
  const key = getSecretKey(storage);
  const iv = Buffer.from(parts[1], 'hex');
  const tag = Buffer.from(parts[2], 'hex');
  const data = Buffer.from(parts[3], 'hex');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export function maskSecret(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return '****';
  return `${key.slice(0, 4)}••••${key.slice(-4)}`;
}

export function hashPin(pin: string, existingSalt?: string): { hash: string; salt: string } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pin, salt, 64).toString('hex');
  return { hash: derived, salt };
}

export function verifyPinHash(pin: string, salt: string, expectedHash: string): boolean {
  if (!pin || !salt || !expectedHash) return false;
  const derived = crypto.scryptSync(pin, salt, 64);
  const expected = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}
