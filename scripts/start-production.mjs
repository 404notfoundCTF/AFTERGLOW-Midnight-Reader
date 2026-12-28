import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(root, 'server', 'dist', 'index.js');

if (!fs.existsSync(entry)) {
  console.error('[FAIL] Production build not found (server/dist/index.js). Run "npm run build" first.');
  process.exit(1);
}

const child = spawn(process.execPath, [entry], {
  cwd: path.join(root, 'server'),
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: process.env.NODE_ENV || 'production' },
});

child.on('exit', (code) => process.exit(code ?? 0));
