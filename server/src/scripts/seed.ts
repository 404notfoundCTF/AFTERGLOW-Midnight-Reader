import { loadConfig } from '../config/index.js';
import { createAppContext } from '../app.js';

async function run(): Promise<void> {
  const cfg = loadConfig();
  const ctx = await createAppContext({ ...cfg, seedDemoBooks: true }, { skipWatcher: true });
  const books = ctx.bookRepo.list({});
  console.log(`[OK] Library ready with ${books.length} active books.`);
  await ctx.close();
}

void run();
