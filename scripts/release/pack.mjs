import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = process.env.RELEASE_VERSION || `v${pkg.version}`;
const outDir = path.join(root, 'release');
const stageDir = path.join(outDir, `afterglow-${version}`);
const zipPath = path.join(outDir, `afterglow-${version}.zip`);

// Verify build artifacts exist before packing
for (const p of [
  path.join(root, 'server', 'dist', 'index.js'),
  path.join(root, 'client', 'dist', 'index.html'),
  path.join(root, 'client', 'dist', 'pdf.worker.min.mjs'),
]) {
  if (!fs.existsSync(p)) {
    console.error(`[FAIL] Missing build artifact: ${p}. Run "npm run build" first.`);
    process.exit(1);
  }
}

await fsp.rm(stageDir, { recursive: true, force: true });
await fsp.rm(zipPath, { force: true });
await fsp.mkdir(stageDir, { recursive: true });

// Whitelisted files ONLY — guarantees zero personal library_data, .env, config.json, SQLite DBs, API keys, or devDependencies
const copyItems = [
  'package.json',
  'package-lock.json',
  '.env.example',
  '.gitignore',
  '.gitattributes',
  'README.md',
  'CHANGELOG.md',
  '说明.md',
  'install.bat',
  'start.bat',
  'build.bat',
  'update.bat',
  'install.sh',
  'start.sh',
  'build.sh',
  'update.sh',
  'docs',
  'scripts',
  'server/package.json',
  'server/config.example.json',
  'server/dist',
  'client/package.json',
  'client/dist',
];

for (const rel of copyItems) {
  const src = path.join(root, rel);
  if (!fs.existsSync(src)) continue;
  const dst = path.join(stageDir, rel);
  await fsp.mkdir(path.dirname(dst), { recursive: true });
  await fsp.cp(src, dst, { recursive: true });
}

// Write a concise release quick-start note
await fsp.writeFile(
  path.join(stageDir, 'RELEASE_INSTALL.txt'),
  [
    `AFTERGLOW ${version} — Production Release Bundle`,
    '====================================================',
    '1. Ensure Node.js >= 20.19.0 is installed.',
    '2. Install production dependencies only:',
    '     npm ci --omit=dev',
    '3. Copy .env.example to .env (optional) and run:',
    '     npm run start',
    '   Or on Windows run start.bat; on Linux/macOS run ./start.sh',
    '',
    'This bundle excludes node_modules, .env, server/config.json, library_data, and any personal secrets.',
  ].join('\n'),
  'utf8',
);

// Pack with yazl from hoisted or workspace node_modules
const yazlPath = require.resolve('yazl', { paths: [root, path.join(root, 'server')] });
const yazl = require(yazlPath);

async function addDirToZip(zip, baseDir, currentDir) {
  const entries = await fsp.readdir(currentDir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(currentDir, e.name);
    const arc = path.relative(baseDir, full).split(path.sep).join('/');
    if (e.isDirectory()) {
      await addDirToZip(zip, baseDir, full);
    } else if (e.isFile()) {
      zip.addFile(full, `afterglow-${version}/${arc}`);
    }
  }
}

await new Promise((resolve, reject) => {
  const zip = new yazl.ZipFile();
  const out = fs.createWriteStream(zipPath);
  out.on('error', reject);
  out.on('close', resolve);
  zip.outputStream.on('error', reject);
  zip.outputStream.pipe(out);
  addDirToZip(zip, stageDir, stageDir)
    .then(() => zip.end())
    .catch(reject);
});

await fsp.rm(stageDir, { recursive: true, force: true });
console.log(`[OK] Release bundle created: ${zipPath} (${fs.statSync(zipPath).size} bytes)`);
