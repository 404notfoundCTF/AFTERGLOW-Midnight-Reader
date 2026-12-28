import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** server/ package directory (works from both src/ and dist/). */
export const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Monorepo root. */
export const PROJECT_ROOT = path.resolve(SERVER_DIR, '..');
/** Built client (served by Express in production). */
export const CLIENT_DIST_DIR = path.join(PROJECT_ROOT, 'client', 'dist');

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

export interface FileConfig {
  storagePath: string;
  server: { host: string; port: number; allowRemote: boolean; trustProxy: boolean };
  import: { maxUploadSizeMB: number };
  seedDemoBooks: boolean;
  logLevel: LogLevel;
}

export interface RuntimeConfig extends FileConfig {
  configPath: string;
  /** absolute resolved storage root */
  storageRoot: string;
  /** true when storage path comes from env and cannot be changed in-app */
  storageLockedByEnv: boolean;
  nodeEnv: string;
}

export const DEFAULT_CONFIG: FileConfig = {
  storagePath: './library_data',
  server: { host: '127.0.0.1', port: 3000, allowRemote: false, trustProxy: false },
  import: { maxUploadSizeMB: 2048 },
  seedDemoBooks: false,
  logLevel: 'info',
};

let envLoaded = false;
/** Load PROJECT_ROOT/.env once (Node >= 20.12 built-in loader, no dependency). */
export function loadDotEnv(root = PROJECT_ROOT): void {
  if (envLoaded) return;
  envLoaded = true;
  const envFile = path.join(root, '.env');
  if (fs.existsSync(envFile) && typeof process.loadEnvFile === 'function') {
    try {
      process.loadEnvFile(envFile);
    } catch {
      /* malformed .env is reported by start scripts; ignore here */
    }
  }
}

export function resolveFromRoot(p: string): string {
  return path.isAbsolute(p) ? path.normalize(p) : path.resolve(PROJECT_ROOT, p);
}

function bool(v: string | undefined): boolean | undefined {
  if (v === undefined || v === '') return undefined;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

function mergeConfig(raw: Partial<FileConfig> | undefined): FileConfig {
  const r = raw ?? {};
  return {
    storagePath: typeof r.storagePath === 'string' && r.storagePath.trim() ? r.storagePath : DEFAULT_CONFIG.storagePath,
    server: { ...DEFAULT_CONFIG.server, ...(r.server ?? {}) },
    import: { ...DEFAULT_CONFIG.import, ...(r.import ?? {}) },
    seedDemoBooks: typeof r.seedDemoBooks === 'boolean' ? r.seedDemoBooks : DEFAULT_CONFIG.seedDemoBooks,
    logLevel: (['error', 'warn', 'info', 'debug'] as const).includes(r.logLevel as LogLevel)
      ? (r.logLevel as LogLevel)
      : DEFAULT_CONFIG.logLevel,
  };
}

export function readFileConfig(configPath: string): FileConfig {
  if (!fs.existsSync(configPath)) return mergeConfig(undefined);
  const text = fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '');
  const parsed = JSON.parse(text) as Partial<FileConfig>;
  return mergeConfig(parsed);
}

/** Atomic write: tmp file + rename (same directory). */
export function writeFileConfig(configPath: string, cfg: FileConfig): void {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const tmp = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, configPath);
}

/**
 * Ensure config.json exists (generated from config.example.json on first run),
 * then apply environment overrides.
 */
export function loadConfig(opts: { configPath?: string; env?: NodeJS.ProcessEnv } = {}): RuntimeConfig {
  const env = opts.env ?? process.env;
  if (!opts.env) loadDotEnv();
  const configPath = resolveFromRoot(opts.configPath ?? env.AFTERGLOW_CONFIG ?? 'server/config.json');

  if (!fs.existsSync(configPath)) {
    const example = path.join(SERVER_DIR, 'config.example.json');
    const base = fs.existsSync(example) ? readFileConfig(example) : DEFAULT_CONFIG;
    writeFileConfig(configPath, base);
  }
  const file = readFileConfig(configPath);

  const envData = env.AFTERGLOW_DATA_DIR?.trim();
  const host = env.HOST?.trim() || file.server.host;
  const port = env.PORT ? Number(env.PORT) : file.server.port;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`Invalid PORT: ${env.PORT}`);
  const logLevel = (['error', 'warn', 'info', 'debug'] as const).includes(env.LOG_LEVEL as LogLevel)
    ? (env.LOG_LEVEL as LogLevel)
    : file.logLevel;

  return {
    ...file,
    server: {
      ...file.server,
      host,
      port,
      allowRemote: bool(env.AFTERGLOW_ALLOW_REMOTE) ?? file.server.allowRemote,
    },
    seedDemoBooks: bool(env.AFTERGLOW_SEED_DEMO) ?? file.seedDemoBooks,
    logLevel,
    configPath,
    storageRoot: resolveFromRoot(envData || file.storagePath),
    storageLockedByEnv: Boolean(envData),
    nodeEnv: env.NODE_ENV ?? 'development',
  };
}

export function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}
