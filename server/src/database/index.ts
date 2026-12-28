import path from 'node:path';
import Database from 'better-sqlite3';
import { ensureDir } from '../utils/fs.js';
import { runMigrations } from '../migrations/index.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('db');

export function openSqliteConnection(dbFilePath: string): Database.Database {
  ensureDir(path.dirname(dbFilePath));
  const db = new Database(dbFilePath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  return db;
}

export async function initDatabase(dbFilePath: string, backupsDir: string): Promise<Database.Database> {
  const db = openSqliteConnection(dbFilePath);
  await runMigrations(db, backupsDir, dbFilePath);
  log.info('SQLite database connected', { dbFilePath, wal: db.pragma('journal_mode', { simple: true }) });
  return db;
}
