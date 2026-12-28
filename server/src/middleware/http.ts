import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { isAppError, errorMessage } from '../utils/errors.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('http');

export function ok<T>(res: Response, data: T, status = 200): void {
  res.status(status).json({ success: true, data });
}

export function asyncHandler(fn: (req: Request, res: Response, next: NextFunction) => Promise<void> | void): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function errorMiddleware(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) return;
  if (isAppError(err)) {
    res.status(err.status).json({
      success: false,
      error: { code: err.code, message: err.message },
    });
    return;
  }

  // Multer file limit errors
  if (err && typeof err === 'object' && 'code' in err && (err as { code?: string }).code === 'LIMIT_FILE_SIZE') {
    res.status(413).json({
      success: false,
      error: { code: 'FILE_TOO_LARGE', message: '上传文件超出允许的最大体积限制' },
    });
    return;
  }

  log.error('Unhandled API error', { method: req.method, path: req.path, error: errorMessage(err) });
  res.status(500).json({
    success: false,
    error: { code: 'INTERNAL_ERROR', message: errorMessage(err) || '服务器内部错误，请查看服务端日志' },
  });
}
