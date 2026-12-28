/** Application error carrying a stable code, HTTP status and user-friendly message (Chinese). */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (message: string, code = 'BAD_REQUEST', details?: unknown) =>
  new AppError(400, code, message, details);
export const notFound = (message = '请求的资源不存在', code = 'NOT_FOUND') => new AppError(404, code, message);
export const conflict = (message: string, code = 'CONFLICT', details?: unknown) =>
  new AppError(409, code, message, details);
export const forbidden = (message = '没有权限执行该操作', code = 'FORBIDDEN') => new AppError(403, code, message);
export const unauthorized = (message = '书库已锁定，请先输入 PIN 解锁', code = 'LOCKED') =>
  new AppError(401, code, message);
export const unavailable = (message: string, code = 'SERVICE_UNAVAILABLE') => new AppError(503, code, message);
export const unsupported = (message: string, code = 'UNSUPPORTED_FORMAT') => new AppError(415, code, message);

export function isAppError(e: unknown): e is AppError {
  return e instanceof AppError;
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
