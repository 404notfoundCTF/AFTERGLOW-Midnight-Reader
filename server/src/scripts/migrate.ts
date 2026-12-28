import { loadConfig } from '../config/index.js';
import { StorageManager } from '../storage/storageManager.js';
import { initDatabase } from '../database/index.js';

async function run(): Promise<void> {
  const cfg = loadConfig();
  const storage = new StorageManager(cfg.storageRoot);
  const db = await initDatabase(storage.dbPath(), storage.dir('backups'));
  const ver = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: number | null };
  console.log(`[OK] Database migrated cleanly (schema v${ver?.v ?? 0}) at ${storage.dbPath()}`);
  db.close();
}

void run();
