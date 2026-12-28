import type { LogLevel } from '../config/index.js';

const ORDER: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 };
let current: LogLevel = 'info';
let silent = false;

export function setLogLevel(level: LogLevel): void {
  current = level;
}
export function setLogSilent(v: boolean): void {
  silent = v;
}

/** Redact secrets that might accidentally end up in log arguments. */
const SECRET_KEYS = /(api[_-]?key|authorization|password|passwd|pin|secret|token)/i;
function redact(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.replace(/(sk-[A-Za-z0-9_-]{6})[A-Za-z0-9_-]+/g, '$1…').replace(/(Bearer\s+)\S+/gi, '$1***');
  }
  if (value instanceof Error) {
    return { name: value.name, message: redact(value.message), code: (value as NodeJS.ErrnoException).code };
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEYS.test(k) ? '***' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}

function emit(level: LogLevel, scope: string, msg: string, meta?: unknown): void {
  if (silent || ORDER[level] > ORDER[current]) return;
  const ts = new Date().toISOString();
  const line = `${ts} ${level.toUpperCase().padEnd(5)} [${scope}] ${redact(msg) as string}`;
  const extra = meta === undefined ? '' : ' ' + JSON.stringify(redact(meta));
  if (level === 'error') console.error(line + extra);
  else if (level === 'warn') console.warn(line + extra);
  else console.log(line + extra);
}

export interface Logger {
  error(msg: string, meta?: unknown): void;
  warn(msg: string, meta?: unknown): void;
  info(msg: string, meta?: unknown): void;
  debug(msg: string, meta?: unknown): void;
}

export function createLogger(scope: string): Logger {
  return {
    error: (m, x) => emit('error', scope, m, x),
    warn: (m, x) => emit('warn', scope, m, x),
    info: (m, x) => emit('info', scope, m, x),
    debug: (m, x) => emit('debug', scope, m, x),
  };
}
