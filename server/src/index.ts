import fs from 'node:fs';
import { CLIENT_DIST_DIR, isLoopbackHost, loadConfig } from './config/index.js';
import { createAppContext } from './app.js';
import { setLogLevel, createLogger } from './utils/logger.js';

const log = createLogger('boot');

function printBanner(checks: {
  envOk: boolean;
  dbOk: boolean;
  storageOk: boolean;
  apiOk: boolean;
  url: string;
  storageRoot: string;
  warning?: string;
  /** 开发模式下 Vite 前端地址（client/dist 尚未构建时） */
  devClientUrl?: string;
}) {
  const tag = (ok: boolean) => (ok ? '[OK]  ' : '[FAIL]');
  console.log(`
╔══════════════════════════════════════╗
║                                      ║
║       AFTERGLOW               ║
║             午夜书屋                 ║
║                                      ║
║    书藏静处，世界于此展开。           ║
║                                      ║
╚══════════════════════════════════════╝

${tag(checks.envOk)} Environment ready
${tag(checks.dbOk)} Database connected
${tag(checks.storageOk)} Storage initialized (${checks.storageRoot})
${tag(checks.apiOk)} API server running

Local: ${checks.url}`);
  if (checks.devClientUrl) {
    console.log(`Frontend (Vite dev): ${checks.devClientUrl}`);
  }
  if (checks.warning) {
    console.warn(`[WARN] ${checks.warning}`);
  }
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  setLogLevel(cfg.logLevel);

  if (!isLoopbackHost(cfg.server.host) && !cfg.server.allowRemote) {
    console.error(
      `[FAIL] Refusing to bind to non-loopback host "${cfg.server.host}" without AFTERGLOW_ALLOW_REMOTE=true.\n` +
        '       Keep HOST=127.0.0.1 for local use, or read docs/DEPLOYMENT.md before enabling remote access.',
    );
    process.exit(1);
  }

  let ctx;
  try {
    ctx = await createAppContext(cfg);
  } catch (err) {
    printBanner({
      envOk: true,
      dbOk: false,
      storageOk: false,
      apiOk: false,
      url: `http://${cfg.server.host}:${cfg.server.port}`,
      storageRoot: cfg.storageRoot,
    });
    log.error('Startup initialization failed', { error: err instanceof Error ? err.message : String(err) });
    process.exit(1);
  }

  const dbOk = Boolean((ctx.getDb().prepare('SELECT 1 AS v').get() as { v: number }).v === 1);
  const storageOk = await ctx.storage.checkWritable();

  let warning: string | undefined;
  if (!isLoopbackHost(cfg.server.host) && !ctx.pinService.isEnabled()) {
    warning = 'Remote binding is enabled without a PIN lock! Please enable a PIN in "我的 -> PIN 锁" and place behind HTTPS reverse proxy.';
  }

  const server = ctx.app.listen(cfg.server.port, cfg.server.host, () => {
    const url = `http://${cfg.server.host}:${cfg.server.port}`;
    printBanner({
      envOk: true,
      dbOk,
      storageOk,
      apiOk: true,
      url,
      storageRoot: ctx.storage.getRoot(),
      warning,
      devClientUrl: fs.existsSync(CLIENT_DIST_DIR) ? undefined : `http://${cfg.server.host}:5173`,
    });
  });

  server.on('error', (err: NodeJS.ErrnoException) => {
    printBanner({
      envOk: true,
      dbOk,
      storageOk,
      apiOk: false,
      url: `http://${cfg.server.host}:${cfg.server.port}`,
      storageRoot: ctx.storage.getRoot(),
    });
    if (err.code === 'EADDRINUSE') {
      console.error(`[FAIL] Port ${cfg.server.port} is already in use. Set PORT in .env or server/config.json.`);
    } else {
      console.error(`[FAIL] HTTP server error: ${err.message}`);
    }
    process.exit(1);
  });

  const shutdown = async () => {
    log.info('Shutting down AFTERGLOW...');
    await new Promise<void>((r) => server.close(() => r()));
    await ctx.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main();
