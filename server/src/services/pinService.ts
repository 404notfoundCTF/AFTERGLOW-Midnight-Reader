import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { SettingsRepository } from '../repositories/settingsRepository.js';
import { hashPin, verifyPinHash } from '../utils/crypto.js';
import { badRequest, forbidden, unauthorized } from '../utils/errors.js';

const MAX_ATTEMPTS = 5;
const LOCKOUT_MS = 5 * 60 * 1000;

export interface PinStatus {
  enabled: boolean;
  unlocked: boolean;
  failedAttempts: number;
  lockedUntil: string | null;
}

export class PinService {
  /** Session unlock tokens live in process memory and expire on server restart or lock(). */
  private validTokens = new Set<string>();

  constructor(private readonly settingsRepo: SettingsRepository) {}

  isEnabled(): boolean {
    return Boolean(this.settingsRepo.get<boolean>('security.pinEnabled', false));
  }

  getStatus(token?: string): PinStatus {
    const enabled = this.isEnabled();
    const failedAttempts = this.settingsRepo.get<number>('security.failedAttempts', 0);
    const lockedUntilRaw = this.settingsRepo.get<string>('security.lockedUntil', '');
    const lockedUntil = lockedUntilRaw && Date.parse(lockedUntilRaw) > Date.now() ? lockedUntilRaw : null;
    const unlocked = !enabled || Boolean(token && this.validTokens.has(token));
    return { enabled, unlocked, failedAttempts, lockedUntil };
  }

  setPin(newPin: string, currentPin?: string): { token: string } {
    if (!/^\d{4,12}$/.test(newPin)) {
      throw badRequest('PIN 码必须为 4 到 12 位数字', 'INVALID_PIN_FORMAT');
    }
    if (this.isEnabled()) {
      if (!currentPin) throw badRequest('修改 PIN 码前请先验证当前 PIN 码', 'CURRENT_PIN_REQUIRED');
      this.assertPinMatches(currentPin);
    }
    const { hash, salt } = hashPin(newPin);
    this.settingsRepo.set('security.pinEnabled', true);
    this.settingsRepo.set('security.pinHash', hash);
    this.settingsRepo.set('security.pinSalt', salt);
    this.settingsRepo.set('security.failedAttempts', 0);
    this.settingsRepo.set('security.lockedUntil', '');
    const token = crypto.randomBytes(24).toString('hex');
    this.validTokens.clear();
    this.validTokens.add(token);
    return { token };
  }

  disablePin(currentPin: string): void {
    if (!this.isEnabled()) return;
    this.assertPinMatches(currentPin);
    this.settingsRepo.set('security.pinEnabled', false);
    this.settingsRepo.set('security.pinHash', '');
    this.settingsRepo.set('security.pinSalt', '');
    this.settingsRepo.set('security.failedAttempts', 0);
    this.settingsRepo.set('security.lockedUntil', '');
    this.validTokens.clear();
  }

  verify(pin: string): { token: string } {
    if (!this.isEnabled()) {
      const token = crypto.randomBytes(24).toString('hex');
      this.validTokens.add(token);
      return { token };
    }
    this.assertPinMatches(pin);
    const token = crypto.randomBytes(24).toString('hex');
    this.validTokens.add(token);
    return { token };
  }

  lock(token?: string): void {
    if (token) this.validTokens.delete(token);
    else this.validTokens.clear();
  }

  isTokenValid(token?: string): boolean {
    if (!this.isEnabled()) return true;
    return Boolean(token && this.validTokens.has(token));
  }

  private assertPinMatches(pin: string): void {
    const lockedUntilRaw = this.settingsRepo.get<string>('security.lockedUntil', '');
    if (lockedUntilRaw) {
      const untilMs = Date.parse(lockedUntilRaw);
      if (untilMs > Date.now()) {
        const remainSec = Math.ceil((untilMs - Date.now()) / 1000);
        throw forbidden(`连续输入错误次数过多，请 ${remainSec} 秒后再试`, 'PIN_LOCKOUT');
      }
      this.settingsRepo.set('security.lockedUntil', '');
      this.settingsRepo.set('security.failedAttempts', 0);
    }

    const salt = this.settingsRepo.get<string>('security.pinSalt', '');
    const hash = this.settingsRepo.get<string>('security.pinHash', '');
    if (!verifyPinHash(pin, salt, hash)) {
      const nextAttempts = this.settingsRepo.get<number>('security.failedAttempts', 0) + 1;
      this.settingsRepo.set('security.failedAttempts', nextAttempts);
      if (nextAttempts >= MAX_ATTEMPTS) {
        const until = new Date(Date.now() + LOCKOUT_MS).toISOString();
        this.settingsRepo.set('security.lockedUntil', until);
        throw forbidden('连续错误 5 次，书库已锁定 5 分钟', 'PIN_LOCKOUT');
      }
      throw unauthorized(`PIN 码不正确（剩余尝试次数：${MAX_ATTEMPTS - nextAttempts}）`, 'PIN_INVALID');
    }

    this.settingsRepo.set('security.failedAttempts', 0);
    this.settingsRepo.set('security.lockedUntil', '');
  }
}

export function extractPinToken(req: Request): string | undefined {
  const header = req.header('x-archive-pin-token');
  if (header) return header;
  const q = req.query.pinToken;
  return typeof q === 'string' ? q : undefined;
}

export function pinGuardMiddleware(pinService: PinService) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!pinService.isEnabled()) return next();
    const p = req.path;
    if (
      p === '/health' ||
      p === '/security/pin/status' ||
      p === '/security/pin/verify'
    ) {
      return next();
    }
    const token = extractPinToken(req);
    if (!pinService.isTokenValid(token)) {
      return next(unauthorized());
    }
    next();
  };
}
