import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const targetDir = path.resolve(process.argv[2] || process.env.PORTABLE_TARGET_DIR || path.join(root, '..', 'AFTERGLOW午夜书屋bat'));
const appDir = path.join(targetDir, 'app');

const requiredArtifacts = [
  path.join(root, 'server', 'dist', 'index.js'),
  path.join(root, 'client', 'dist', 'index.html'),
  path.join(root, 'client', 'dist', 'pdf.worker.min.mjs'),
  path.join(root, 'scripts', 'release', 'start-portable.mjs'),
];

for (const p of requiredArtifacts) {
  if (!fs.existsSync(p)) {
    console.error(`[FAIL] 缺少必需构建产物: ${p}，请先运行 npm run build`);
    process.exit(1);
  }
}

console.log(`[..] 正在打包绿色免安装版到: ${targetDir}`);

// Prepare clean staging directory (strictly excludes workspace library_data, .env, DBs, or personal API keys)
await fsp.mkdir(targetDir, { recursive: true });
await fsp.rm(appDir, { recursive: true, force: true });
await fsp.rm(path.join(targetDir, 'library_data'), { recursive: true, force: true });

await fsp.mkdir(path.join(appDir, 'runtime'), { recursive: true });
await fsp.mkdir(path.join(appDir, 'server'), { recursive: true });
await fsp.mkdir(path.join(appDir, 'client'), { recursive: true });
await fsp.mkdir(path.join(appDir, 'scripts'), { recursive: true });

// 1. Copy current Node.js runtime executable (matches better-sqlite3 native ABI)
const runtimeNodeDst = path.join(appDir, 'runtime', 'node.exe');
await fsp.copyFile(process.execPath, runtimeNodeDst);

// 2. Copy compiled backend & frontend bundles + portable launcher
await fsp.cp(path.join(root, 'server', 'dist'), path.join(appDir, 'server', 'dist'), { recursive: true });
await fsp.cp(path.join(root, 'client', 'dist'), path.join(appDir, 'client', 'dist'), { recursive: true });
await fsp.copyFile(
  path.join(root, 'scripts', 'release', 'start-portable.mjs'),
  path.join(appDir, 'scripts', 'start-portable.mjs'),
);

// 3. Write clean server ESM descriptor & zero-book configuration (storagePath resolves to <targetDir>/library_data)
await fsp.writeFile(
  path.join(appDir, 'server', 'package.json'),
  JSON.stringify({ name: '@afterglow/server', version: '1.0.0', private: true, type: 'module' }, null, 2) + '\n',
  'utf8',
);

const cleanPortableConfig = {
  storagePath: '../library_data',
  server: {
    host: '127.0.0.1',
    port: 3000,
    allowRemote: false,
    trustProxy: false,
  },
  import: {
    maxUploadSizeMB: 2048,
  },
  seedDemoBooks: false,
  logLevel: 'info',
};

const cfgText = JSON.stringify(cleanPortableConfig, null, 2) + '\n';
await fsp.writeFile(path.join(appDir, 'server', 'config.json'), cfgText, 'utf8');
await fsp.writeFile(path.join(appDir, 'server', 'config.example.json'), cfgText, 'utf8');

// 4. Write minimal production-only package.json and install server runtime dependencies
const serverPkg = JSON.parse(await fsp.readFile(path.join(root, 'server', 'package.json'), 'utf8'));
await fsp.writeFile(
  path.join(appDir, 'package.json'),
  JSON.stringify(
    {
      name: 'afterglow-portable',
      version: serverPkg.version || '1.0.0',
      private: true,
      type: 'module',
      dependencies: serverPkg.dependencies,
    },
    null,
    2,
  ) + '\n',
  'utf8',
);

console.log('[..] 正在安装精简生产依赖 (node_modules)...');
const installRes = spawnSync('npm install --omit=dev --no-audit --no-fund', {
  cwd: appDir,
  stdio: 'inherit',
  shell: true,
});

if (installRes.status !== 0) {
  console.error('[FAIL] 便携包生产依赖安装失败');
  process.exit(1);
}

// Remove package-lock inside appDir if needed or keep clean; verify better-sqlite3 loads with bundled runtime/node.exe
console.log('[..] 验证内置 node.exe 加载 better-sqlite3 原生模块...');
const sqliteCheck = spawnSync(
  runtimeNodeDst,
  ['-e', "import('better-sqlite3').then(m => { const db = new m.default(':memory:'); db.close(); console.log('[OK]   better-sqlite3 ready'); })"],
  { cwd: appDir, stdio: 'inherit' },
);
if (sqliteCheck.status !== 0) {
  console.error('[FAIL] 内置 node.exe 无法加载 better-sqlite3');
  process.exit(1);
}

// 5. Write Windows 1-click launcher (.bat with CRLF & UTF-8)
const batContent = [
  '@echo off',
  'chcp 65001 >nul',
  'setlocal',
  'cd /d "%~dp0"',
  'title AFTERGLOW - 午夜书屋',
  '',
  'if not exist "app\\runtime\\node.exe" (',
  '  echo [FAIL] 缺少运行环境 app\\runtime\\node.exe，请重新解压完整文件夹。',
  '  pause',
  '  exit /b 1',
  ')',
  '',
  'if not exist "app\\server\\dist\\index.js" (',
  '  echo [FAIL] 缺少服务端文件 app\\server\\dist\\index.js，请重新解压完整文件夹。',
  '  pause',
  '  exit /b 1',
  ')',
  '',
  '"app\\runtime\\node.exe" "app\\scripts\\start-portable.mjs"',
  'if errorlevel 1 (',
  '  echo.',
  '  echo [FAIL] 午夜书屋启动失败或异常退出，请检查上方错误信息。',
  '  pause',
  '  exit /b 1',
  ')',
  '',
].join('\r\n');

await fsp.writeFile(path.join(targetDir, '启动午夜书屋.bat'), batContent, 'utf8');

console.log(`[OK] 绿色免安装便携包已生成: ${targetDir}`);
