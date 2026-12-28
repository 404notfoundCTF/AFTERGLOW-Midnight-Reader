import type Database from 'better-sqlite3';
import { nowIso } from '../utils/fs.js';

export class SettingsRepository {
  constructor(private readonly getDb: () => Database.Database) {}
  private get db(): Database.Database {
    return this.getDb();
  }

  get<T>(key: string, fallback: T): T {
    const row = this.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
    if (!row) return fallback;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return fallback;
    }
  }

  set(key: string, value: unknown): void {
    this.db
      .prepare(`
        INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
      `)
      .run(key, JSON.stringify(value), nowIso());
  }
}
