import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import chokidar, { type FSWatcher } from 'chokidar';
import type { StorageManager } from '../storage/storageManager.js';
import type { ImportService } from '../services/importService.js';
import type { SettingsRepository } from '../repositories/settingsRepository.js';
import { createLogger } from '../utils/logger.js';
import { errorMessage } from '../utils/errors.js';

const log = createLogger('watcher');

export interface WatcherStatus {
  enabled: boolean;
  running: boolean;
  inboxDir: string;
  queuedCount: number;
  activeCount: number;
  lastEventAt: string | null;
  lastImportedFile: string | null;
  lastError: string | null;
}

export class InboxWatcher {
  private watcher: FSWatcher | null = null;
  private running = false;
  private enabled = true;
  private queue: string[] = [];
  private inFlight = new Set<string>();
  private debounceTimers = new Map<string, NodeJS.Timeout>();
  private retryCounts = new Map<string, number>();
  private lastEventAt: string | null = null;
  private lastImportedFile: string | null = null;
  private lastError: string | null = null;
  private readonly concurrency = 2;

  constructor(
    private readonly storage: StorageManager,
    private readonly importService: ImportService,
    private readonly settingsRepo: SettingsRepository,
  ) {}

  getStatus(): WatcherStatus {
    return {
      enabled: this.enabled,
      running: this.running,
      inboxDir: this.storage.dir('inbox'),
      queuedCount: this.queue.length,
      activeCount: this.inFlight.size,
      lastEventAt: this.lastEventAt,
      lastImportedFile: this.lastImportedFile,
      lastError: this.lastError,
    };
  }

  async initFromSettings(): Promise<void> {
    this.enabled = this.settingsRepo.get<boolean>('watcher.enabled', true);
    if (this.enabled) {
      await this.start();
    }
  }

  async setEnabled(next: boolean): Promise<WatcherStatus> {
    this.enabled = next;
    this.settingsRepo.set('watcher.enabled', next);
    if (next) {
      await this.start();
    } else {
      await this.stop();
    }
    return this.getStatus();
  }

  async start(): Promise<void> {
    if (this.watcher) return;
    const inboxDir = this.storage.dir('inbox');
    this.storage.ensureStructure();

    // Only watch inbox/, never books/covers/database to avoid infinite loops
    this.watcher = chokidar.watch(inboxDir, {
      ignoreInitial: false,
      depth: 3,
      ignored: /(^|[\/\\])\..|\.imported$|\.failed$/,
      awaitWriteFinish: {
        stabilityThreshold: 450,
        pollInterval: 100,
      },
    });

    this.watcher.on('add', (filePath) => this.scheduleFile(filePath));
    this.watcher.on('error', (err) => {
      this.lastError = errorMessage(err);
      log.warn('Inbox watcher error', { error: this.lastError });
    });

    await new Promise<void>((resolve) => {
      if (!this.watcher) return resolve();
      this.watcher.once('ready', () => resolve());
      setTimeout(resolve, 1500);
    });
    this.running = true;
    log.info('Inbox watcher started', { inboxDir });
  }

  async stop(): Promise<void> {
    for (const t of this.debounceTimers.values()) clearTimeout(t);
    this.debounceTimers.clear();
    if (this.watcher) {
      await this.watcher.close();
      this.watcher = null;
    }
    this.running = false;
  }

  private scheduleFile(filePath: string): void {
    const norm = path.resolve(filePath);
    if (this.inFlight.has(norm) || this.queue.includes(norm)) return;

    const existing = this.debounceTimers.get(norm);
    if (existing) clearTimeout(existing);

    this.debounceTimers.set(
      norm,
      setTimeout(() => {
        this.debounceTimers.delete(norm);
        if (!this.inFlight.has(norm) && !this.queue.includes(norm)) {
          this.queue.push(norm);
          void this.drain();
        }
      }, 250),
    );
  }

  private async waitFileStable(filePath: string): Promise<boolean> {
    try {
      const s1 = await fsp.stat(filePath);
      await new Promise((r) => setTimeout(r, 180));
      const s2 = await fsp.stat(filePath);
      return s1.size === s2.size && s2.size > 0;
    } catch {
      return false;
    }
  }

  private async drain(): Promise<void> {
    if (this.importService.isPaused()) return;
    while (this.inFlight.size < this.concurrency && this.queue.length > 0) {
      const filePath = this.queue.shift()!;
      if (!fs.existsSync(filePath) || this.inFlight.has(filePath)) continue;
      this.inFlight.add(filePath);
      void this.processOne(filePath);
    }
  }

  private async processOne(filePath: string): Promise<void> {
    try {
      this.lastEventAt = new Date().toISOString();
      const stable = await this.waitFileStable(filePath);
      if (!stable) {
        const tries = (this.retryCounts.get(filePath) ?? 0) + 1;
        if (tries <= 3 && fs.existsSync(filePath)) {
          this.retryCounts.set(filePath, tries);
          setTimeout(() => this.scheduleFile(filePath), 600 * tries);
        }
        return;
      }

      const res = await this.importService.importSingleFile({
        tempFilePath: filePath,
        originalName: path.basename(filePath),
        source: 'inbox',
        deleteTempOnDone: true,
      });

      this.retryCounts.delete(filePath);
      if (res.job.status === 'success' || res.job.status === 'duplicate') {
        this.lastImportedFile = path.basename(filePath);
        this.lastError = null;
      } else {
        this.lastError = res.job.error_message || '导入失败';
      }
    } catch (e) {
      this.lastError = errorMessage(e);
      const tries = (this.retryCounts.get(filePath) ?? 0) + 1;
      if (tries <= 2 && fs.existsSync(filePath)) {
        this.retryCounts.set(filePath, tries);
        setTimeout(() => this.scheduleFile(filePath), 1000 * tries);
      }
    } finally {
      this.inFlight.delete(filePath);
      void this.drain();
    }
  }
}
