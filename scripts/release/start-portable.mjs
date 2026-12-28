import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(appDir, 'server', 'dist', 'index.js');

if (!fs.existsSync(entry)) {
  console.error('[FAIL] 未找到服务端构建产物 app/server/dist/index.js');
  process.exit(1);
}

function isPortFree(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', () => resolve(false));
    srv.listen({ port, host }, () => {
      srv.close(() => resolve(true));
    });
  });
}

async function pickPort(preferred, host) {
  for (let p = preferred; p <= preferred + 20; p++) {
    if (await isPortFree(p, host)) return p;
  }
  throw new Error(`端口 ${preferred}-${preferred + 20} 均已被占用`);
}

function checkHealth(url) {
  return new Promise((resolve) => {
    const req = http.get(`${url}/api/health`, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(1000, () => {
      req.destroy();
      resolve(false);
    });
  });
}

function openBrowser(url) {
  if (process.env.NO_OPEN_BROWSER === '1') return;
  if (process.platform === 'win32') {
    const child = spawn('cmd.exe', ['/c', 'start', '""', url], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
  } else if (process.platform === 'darwin') {
    const child = spawn('open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
  } else {
    const child = spawn('xdg-open', [url], { detached: true, stdio: 'ignore' });
    child.unref();
  }
}

const host = process.env.HOST?.trim() || '127.0.0.1';
const preferredPort = Number(process.env.PORT) || 3000;
const port = await pickPort(preferredPort, host);
const url = `http://${host}:${port}`;

if (port !== preferredPort) {
  console.log(`[INFO] 端口 ${preferredPort} 已被占用，已自动切换至空闲端口 ${port}`);
}

const child = spawn(process.execPath, [entry], {
  cwd: path.join(appDir, 'server'),
  stdio: 'inherit',
  env: {
    ...process.env,
    NODE_ENV: 'production',
    HOST: host,
    PORT: String(port),
  },
});

let exiting = false;
const stopChild = (signal = 'SIGTERM') => {
  if (exiting) return;
  exiting = true;
  if (!child.killed) child.kill(signal);
};

process.on('SIGINT', () => stopChild('SIGINT'));
process.on('SIGTERM', () => stopChild('SIGTERM'));

child.on('exit', (code) => {
  process.exit(code ?? 0);
});

// Poll /api/health until ready, then open browser automatically
const startedAt = Date.now();
while (!exiting && Date.now() - startedAt < 15000) {
  if (await checkHealth(url)) {
    console.log(`\n[OK]   已启动！浏览器访问地址：${url}`);
    console.log('[TIP]  请保持本窗口运行；阅读结束后直接关闭此窗口或按 Ctrl+C 即可安全退出。\n');
    openBrowser(url);
    break;
  }
  await new Promise((r) => setTimeout(r, 250));
}
