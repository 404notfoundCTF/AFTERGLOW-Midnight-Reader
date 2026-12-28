import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Clock, CopyCheck, FileUp, FolderOpen, FolderSync, RefreshCw, XCircle } from 'lucide-react';
import { api } from '../services/api';
import { useArchiveStore } from '../stores/archiveStore';
import type { WatcherStatus } from '../types';
import { formatBytes } from '../utils/readerTheme';

export const ImportPage: React.FC = () => {
  const { importJobs, uploadFiles, uploadProgress, refreshImportJobs, refreshAll, notify } = useArchiveStore();
  const [watcher, setWatcher] = useState<WatcherStatus | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);

  const loadWatcher = () => api.getWatcherStatus().then(setWatcher).catch(() => undefined);

  useEffect(() => {
    void refreshImportJobs();
    void loadWatcher();
    const t = window.setInterval(() => {
      void refreshImportJobs();
      void loadWatcher();
    }, 3000);
    return () => window.clearInterval(t);
  }, [refreshImportJobs]);

  const toggleWatcher = async () => {
    if (!watcher) return;
    try {
      const next = await api.toggleWatcher(!watcher.enabled);
      setWatcher(next);
      notify('info', next.enabled ? '已开启 inbox 文件夹自动监听' : '已暂停 inbox 文件夹自动监听');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '切换监听失败');
    }
  };

  const statusBadge = (st: string) => {
    switch (st) {
      case 'success':
        return (
          <span className="inline-flex items-center gap-1 text-emerald-400">
            <CheckCircle2 className="w-3.5 h-3.5" />
            导入成功
          </span>
        );
      case 'duplicate':
        return (
          <span className="inline-flex items-center gap-1 text-[var(--gold-primary)]">
            <CopyCheck className="w-3.5 h-3.5" />
            SHA-256 重复跳过
          </span>
        );
      case 'failed':
        return (
          <span className="inline-flex items-center gap-1 text-red-400">
            <XCircle className="w-3.5 h-3.5" />
            导入失败
          </span>
        );
      case 'processing':
        return (
          <span className="inline-flex items-center gap-1 text-sky-400">
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            处理中
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
            <Clock className="w-3.5 h-3.5" />
            等待中
          </span>
        );
    }
  };

  return (
    <div className="space-y-6 pb-24 max-w-5xl mx-auto">
      <div className="border-b border-[var(--border-subtle)] pb-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="font-mono-archive text-xs text-[var(--gold-primary)]">INGESTION QUEUE</span>
          <h2 className="text-xl font-semibold text-[var(--text-primary)] mt-1">导入中心与文件夹监听</h2>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-[var(--gold-primary)] hover:bg-[var(--gold-highlight)] text-[#0B0B0C] text-xs font-medium cursor-pointer"
          >
            <FileUp className="w-4 h-4" />
            选择电子书
          </button>
          <button
            type="button"
            onClick={() => folderRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-4 py-2 border border-[var(--gold-primary)]/40 text-[var(--text-primary)] hover:border-[var(--gold-highlight)] text-xs cursor-pointer"
          >
            <FolderOpen className="w-4 h-4 text-[var(--gold-primary)]" />
            导入文件夹
          </button>
        </div>
      </div>

      {uploadProgress !== null && (
        <div className="border border-[var(--gold-primary)]/40 bg-[var(--bg-secondary)] p-4">
          <div className="flex justify-between text-xs text-[var(--gold-highlight)] mb-1.5">
            <span>正在上传电子书到服务端临时区并解析入库...</span>
            <span className="font-mono-archive">{uploadProgress}%</span>
          </div>
          <div className="h-2 bg-[#0B0B0C]">
            <div className="h-full bg-[var(--gold-primary)] transition-all" style={{ width: `${uploadProgress}%` }} />
          </div>
        </div>
      )}

      {/* Chokidar Inbox Watcher Card */}
      {watcher && (
        <div className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <FolderSync className="w-4 h-4 text-[var(--gold-primary)]" />
              <span className="text-sm font-medium text-[var(--text-primary)]">自动监听本地导入文件夹 (Chokidar)</span>
              <span
                className={`px-2 py-0.5 text-[10px] font-mono-archive ${
                  watcher.running ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30' : 'bg-zinc-800 text-[var(--text-secondary)]'
                }`}
              >
                {watcher.running ? 'ACTIVE' : 'PAUSED'}
              </span>
            </div>
            <p className="text-xs text-[var(--text-secondary)]">
              监听目录：<code className="text-[var(--gold-primary)]">{watcher.inboxDir}</code>（将电子书放入此目录即可自动校验、去重并入库）
            </p>
            {watcher.lastImportedFile && (
              <p className="text-[11px] text-[var(--text-secondary)]">最近自动入库：{watcher.lastImportedFile}</p>
            )}
          </div>

          <button
            type="button"
            onClick={() => void toggleWatcher()}
            className={`px-4 py-2 text-xs font-medium border cursor-pointer shrink-0 ${
              watcher.enabled
                ? 'border-[var(--gold-primary)] text-[var(--gold-highlight)] bg-[var(--gold-primary)]/10'
                : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
            }`}
          >
            {watcher.enabled ? '关闭自动监听' : '开启自动监听'}
          </button>
        </div>
      )}

      {/* Import Queue Table */}
      <div className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)]">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <span className="text-xs font-medium text-[var(--text-primary)]">导入任务队列 ({importJobs.length})</span>
          <button
            type="button"
            onClick={() => void refreshAll()}
            className="text-xs text-[var(--gold-primary)] hover:text-[var(--gold-highlight)] inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            刷新
          </button>
        </div>

        <div className="divide-y divide-[var(--border-subtle)]">
          {importJobs.length === 0 ? (
            <div className="p-12 text-center text-xs text-[var(--text-secondary)]">
              暂无导入记录。将文件拖入页面任意位置，或点击上方按钮选择电子书。
            </div>
          ) : (
            importJobs.map((j) => (
              <div key={j.id} className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="px-1.5 py-0.5 text-[10px] font-mono-archive uppercase border border-[var(--border-subtle)] text-[var(--gold-primary)]">
                      {j.format || '?'}
                    </span>
                    <span className="font-medium text-[var(--text-primary)] truncate">{j.file_name}</span>
                    <span className="text-[var(--text-secondary)] font-mono-archive">{formatBytes(j.file_size)}</span>
                  </div>
                  {j.error_message && <p className="text-[11px] text-[var(--text-secondary)] mt-1">{j.error_message}</p>}
                </div>

                <div className="flex items-center gap-4 shrink-0">
                  <span className="font-mono-archive text-[11px] text-[var(--text-secondary)]">{j.progress}%</span>
                  {statusBadge(j.status)}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        multiple
        accept=".epub,.txt,.pdf,.cbz,.cbr,.md,.markdown,.html,.htm,.mobi,.azw3,.azw,.kf8,.fb2"
        onChange={(e) => {
          if (e.target.files?.length) void uploadFiles(Array.from(e.target.files));
        }}
        className="hidden"
      />
      <input
        ref={folderRef}
        type="file"
        // @ts-expect-error webkitdirectory is supported on desktop browsers
        webkitdirectory=""
        multiple
        onChange={(e) => {
          if (e.target.files?.length) void uploadFiles(Array.from(e.target.files));
        }}
        className="hidden"
      />
    </div>
  );
};
