import React, { useEffect, useState } from 'react';
import {
  Check,
  Cloud,
  Copy,
  Database,
  Download,
  HardDrive,
  KeyRound,
  Lock,
  Plus,
  Rss,
  Shield,
  Trash2,
  Upload,
} from 'lucide-react';
import { api, getStoredPinToken, setStoredPinToken } from '../services/api';
import { useArchiveStore } from '../stores/archiveStore';
import type { AiConfigItem, StorageUsage } from '../types';
import { formatBytes } from '../utils/readerTheme';

export const MeSettingsPage: React.FC = () => {
  const { notify, refreshAll, lockApp, books, settingsAnchor, clearSettingsAnchor } = useArchiveStore();

  // Storage
  const [usage, setUsage] = useState<StorageUsage | null>(null);
  const [targetPath, setTargetPath] = useState('');
  const [migrateMode, setMigrateMode] = useState<'migrate' | 'switch'>('migrate');
  const [migrating, setMigrating] = useState(false);

  // AI configs
  const [aiConfigs, setAiConfigs] = useState<AiConfigItem[]>([]);
  const [aiForm, setAiForm] = useState({
    name: 'DeepSeek 官方',
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    apiKey: '',
    isDefault: true,
  });
  const [aiTestMsg, setAiTestMsg] = useState('');

  // PIN
  const [pinEnabled, setPinEnabled] = useState(false);
  const [newPin, setNewPin] = useState('');
  const [currentPin, setCurrentPin] = useState('');

  // Backup & Restore
  const [includeBooksBackup, setIncludeBooksBackup] = useState(true);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restorePreview, setRestorePreview] = useState<{
    kind: string;
    valid: boolean;
    createdAt?: string;
    counts: Record<string, number>;
    warnings: string[];
  } | null>(null);

  // WebDAV
  const [dav, setDav] = useState({
    url: '',
    username: '',
    password: '',
    remoteDir: '/Afterglow',
    hasPassword: false,
    passwordHint: '',
    lastSyncAt: null as string | null,
    lastSummary: null as string | null,
  });
  const [davReport, setDavReport] = useState('');
  const [copiedOpds, setCopiedOpds] = useState(false);

  const loadSettingsData = async () => {
    const [u, ai, pin, wd] = await Promise.all([
      api.getStorageUsage(),
      api.listAiConfigs(),
      api.pinStatus(),
      api.getWebDavConfig(),
    ]);
    setUsage(u);
    setTargetPath(u.storageRoot);
    setAiConfigs(ai);
    setPinEnabled(pin.enabled);
    setDav((prev) => ({
      ...prev,
      url: wd.url,
      username: wd.username,
      remoteDir: wd.remoteDir,
      hasPassword: wd.hasPassword,
      passwordHint: wd.passwordHint,
      lastSyncAt: wd.lastSyncAt,
      lastSummary: wd.lastSummary,
    }));
  };

  useEffect(() => {
    void loadSettingsData().catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!settingsAnchor) return;
    const t = window.setTimeout(() => {
      document.getElementById(settingsAnchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      clearSettingsAnchor();
    }, 80);
    return () => window.clearTimeout(t);
  }, [settingsAnchor, clearSettingsAnchor]);

  const handleMigrate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetPath.trim()) return;
    if (
      !window.confirm(
        migrateMode === 'migrate'
          ? `确认将书库与数据库安全迁移至 "${targetPath}"？（原目录文件会保留直到您自行确认清理）`
          : `确认仅将活动目录切换至 "${targetPath}"？`,
      )
    ) {
      return;
    }
    setMigrating(true);
    try {
      const res = await api.migrateStorage(targetPath.trim(), migrateMode);
      notify('success', `存储已更新至 ${res.newRoot}（校验 ${res.copiedFiles} 个文件，DB: ${res.dbIntegrity}）`);
      await loadSettingsData();
      await refreshAll();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '路径迁移失败');
    } finally {
      setMigrating(false);
    }
  };

  const handleSaveAi = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.createAiConfig(aiForm);
      setAiForm((p) => ({ ...p, apiKey: '' }));
      notify('success', 'AI 配置已安全保存于本地服务端');
      await loadSettingsData();
    } catch (err) {
      notify('error', err instanceof Error ? err.message : '保存失败');
    }
  };

  const handleDownloadJsonBackup = async () => {
    const headers: Record<string, string> = {};
    const token = getStoredPinToken();
    if (token) headers['x-archive-pin-token'] = token;
    const resp = await fetch('/api/backup/json', { headers });
    const blob = await resp.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `afterglow-metadata-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    notify('success', 'JSON 元数据备份已下载（不含 API Key）');
  };

  const handleDownloadZipBackup = async () => {
    notify('info', '正在打包 ZIP 完整书库备份，请稍候...');
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = getStoredPinToken();
    if (token) headers['x-archive-pin-token'] = token;
    const resp = await fetch('/api/backup/zip', {
      method: 'POST',
      headers,
      body: JSON.stringify({ includeBooks: includeBooksBackup }),
    });
    if (!resp.ok) {
      notify('error', '打包备份失败');
      return;
    }
    const blob = await resp.blob();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `afterglow-backup-${new Date().toISOString().slice(0, 10)}.zip`;
    a.click();
    URL.revokeObjectURL(a.href);
    notify('success', 'ZIP 完整备份已下载');
  };

  const opdsUrl = `${window.location.origin}/api/opds`;

  return (
    <div className="space-y-8 pb-28 max-w-5xl mx-auto">
      <div className="border-b border-[var(--border-subtle)] pb-4 flex items-center justify-between">
        <div>
          <span className="font-mono-archive text-xs text-[var(--gold-primary)]">PERSONAL ARCHIVE & SYSTEM</span>
          <h2 className="text-xl font-semibold text-[var(--text-primary)] mt-1">我的 · 存储、AI、安全与同步</h2>
        </div>
        <div className="text-right text-xs text-[var(--text-secondary)]">
          <div>现存藏书：{books.length} 册</div>
          <div className="font-mono-archive text-[10px] text-[var(--gold-primary)]">LOCAL-FIRST VAULT</div>
        </div>
      </div>

      {/* 1. Storage Path & Migration */}
      <section className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
          <HardDrive className="w-4 h-4 text-[var(--gold-primary)]" />
          本地存储路径与安全迁移
        </div>

        {usage && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3 bg-[#0B0B0C] border border-[var(--border-subtle)]">
              <div className="text-[var(--text-secondary)]">书库占用</div>
              <div className="font-mono-archive text-[var(--gold-highlight)] mt-1">{formatBytes(usage.libraryBytes)}</div>
            </div>
            <div className="p-3 bg-[#0B0B0C] border border-[var(--border-subtle)]">
              <div className="text-[var(--text-secondary)]">磁盘可用空间</div>
              <div className="font-mono-archive text-[var(--text-primary)] mt-1">
                {usage.diskFreeBytes !== null ? formatBytes(usage.diskFreeBytes) : '未知'}
              </div>
            </div>
            <div className="p-3 bg-[#0B0B0C] border border-[var(--border-subtle)]">
              <div className="text-[var(--text-secondary)]">SQLite 数据库</div>
              <div className="font-mono-archive text-[var(--text-primary)] mt-1">{formatBytes(usage.databaseBytes)}</div>
            </div>
            <div className="p-3 bg-[#0B0B0C] border border-[var(--border-subtle)]">
              <div className="text-[var(--text-secondary)]">读写状态</div>
              <div className={`font-mono-archive mt-1 ${usage.writable ? 'text-emerald-400' : 'text-red-400'}`}>
                {usage.writable ? 'READ / WRITE OK' : 'NOT WRITABLE'}
              </div>
            </div>
          </div>
        )}

        <form onSubmit={handleMigrate} className="space-y-3 text-xs">
          <div>
            <label className="block text-[var(--text-secondary)] mb-1">
              当前路径：<code className="text-[var(--gold-primary)]">{usage?.storageRoot}</code>
              {usage?.lockedByEnv && <span className="ml-2 text-amber-300">(已被环境变量 AFTERGLOW_DATA_DIR 锁定)</span>}
            </label>
            <input
              value={targetPath}
              onChange={(e) => setTargetPath(e.target.value)}
              disabled={usage?.lockedByEnv}
              placeholder="例如：D:\AfterglowBooks 或 ./library_data"
              className="w-full px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)] disabled:opacity-50"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-4">
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  checked={migrateMode === 'migrate'}
                  onChange={() => setMigrateMode('migrate')}
                  className="accent-[var(--gold-primary)]"
                />
                自动安全迁移（SQLite 一致性备份 + SHA-256 校验 + 失败回滚）
              </label>
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="radio"
                  checked={migrateMode === 'switch'}
                  onChange={() => setMigrateMode('switch')}
                  className="accent-[var(--gold-primary)]"
                />
                仅切换目录
              </label>
            </div>
            <button
              type="submit"
              disabled={migrating || usage?.lockedByEnv}
              className="px-4 py-2 bg-[var(--gold-primary)] text-[#0B0B0C] font-medium hover:bg-[var(--gold-highlight)] disabled:opacity-40 cursor-pointer"
            >
              {migrating ? '处理中...' : '应用路径更改'}
            </button>
          </div>
        </form>
      </section>

      {/* 2. DeepSeek & OpenAI-compatible AI Configs */}
      <section id="ai-config" className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 space-y-4 scroll-mt-20">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <KeyRound className="w-4 h-4 text-[var(--gold-primary)]" />
            AI 伴读模型配置（Key 仅保存在本地服务端）
          </div>
          <div className="flex gap-2 text-[11px]">
            <button
              type="button"
              onClick={() =>
                setAiForm({
                  name: 'DeepSeek Chat',
                  provider: 'deepseek',
                  baseUrl: 'https://api.deepseek.com',
                  model: 'deepseek-chat',
                  apiKey: aiForm.apiKey,
                  isDefault: true,
                })
              }
              className="px-2.5 py-1 border border-[var(--gold-primary)]/40 text-[var(--gold-primary)] cursor-pointer"
            >
              DeepSeek Chat 预设
            </button>
            <button
              type="button"
              onClick={() =>
                setAiForm({
                  name: 'DeepSeek Reasoner',
                  provider: 'deepseek',
                  baseUrl: 'https://api.deepseek.com',
                  model: 'deepseek-reasoner',
                  apiKey: aiForm.apiKey,
                  isDefault: true,
                })
              }
              className="px-2.5 py-1 border border-[var(--gold-primary)]/40 text-[var(--gold-primary)] cursor-pointer"
            >
              DeepSeek Reasoner 预设
            </button>
          </div>
        </div>

        <div className="space-y-2">
          {aiConfigs.map((c) => (
            <div key={c.id} className="p-3 bg-[#0B0B0C] border border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <span className="font-medium text-[var(--text-primary)]">{c.name}</span>
                {c.is_default && (
                  <span className="ml-2 px-1.5 py-0.5 text-[10px] font-mono-archive bg-[var(--gold-primary)]/20 text-[var(--gold-highlight)]">
                    DEFAULT
                  </span>
                )}
                <div className="text-[11px] text-[var(--text-secondary)] mt-0.5 font-mono-archive">
                  {c.base_url} · {c.model} · Key: {c.key_hint || '未填'}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {!c.is_default && (
                  <button
                    type="button"
                    onClick={async () => {
                      await api.updateAiConfig(c.id, { isDefault: true });
                      await loadSettingsData();
                    }}
                    className="px-2.5 py-1 border border-[var(--border-subtle)] hover:border-[var(--gold-primary)] cursor-pointer"
                  >
                    设为默认
                  </button>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    setAiTestMsg('正在测试连通性...');
                    try {
                      const r = await api.testAiConfig({ configId: c.id });
                      setAiTestMsg(`✓ ${c.name} 连通正常 (${r.latencyMs}ms): ${r.replyPreview}`);
                    } catch (err) {
                      setAiTestMsg(`✗ 测试失败: ${err instanceof Error ? err.message : String(err)}`);
                    }
                  }}
                  className="px-2.5 py-1 border border-[var(--gold-primary)]/40 text-[var(--gold-primary)] cursor-pointer"
                >
                  测试连通性
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await api.deleteAiConfig(c.id);
                    await loadSettingsData();
                  }}
                  className="p-1 text-[var(--text-secondary)] hover:text-red-400 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>

        <form onSubmit={handleSaveAi} className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs pt-2 border-t border-[var(--border-subtle)]">
          <input
            value={aiForm.name}
            onChange={(e) => setAiForm({ ...aiForm, name: e.target.value })}
            placeholder="配置名称"
            className="px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
          />
          <input
            value={aiForm.baseUrl}
            onChange={(e) => setAiForm({ ...aiForm, baseUrl: e.target.value })}
            placeholder="Base URL (例如 https://api.deepseek.com)"
            className="px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
          />
          <input
            value={aiForm.model}
            onChange={(e) => setAiForm({ ...aiForm, model: e.target.value })}
            placeholder="Model (deepseek-chat / deepseek-reasoner / qwen2.5)"
            className="px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
          />
          <input
            type="password"
            value={aiForm.apiKey}
            onChange={(e) => setAiForm({ ...aiForm, apiKey: e.target.value })}
            placeholder="API Key（本地 Ollama 可留空）"
            className="px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
          />
          <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={async () => {
                setAiTestMsg('正在测试...');
                try {
                  const r = await api.testAiConfig({ baseUrl: aiForm.baseUrl, model: aiForm.model, apiKey: aiForm.apiKey });
                  setAiTestMsg(`✓ 连通成功 (${r.latencyMs}ms): ${r.replyPreview}`);
                } catch (err) {
                  setAiTestMsg(`✗ ${err instanceof Error ? err.message : String(err)}`);
                }
              }}
              className="px-3.5 py-2 border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--gold-primary)] cursor-pointer"
            >
              测试当前表单连通性
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-[var(--gold-primary)] text-[#0B0B0C] font-medium hover:bg-[var(--gold-highlight)] cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              保存 AI 配置
            </button>
          </div>
          {aiTestMsg && <p className="sm:col-span-2 text-xs text-[var(--gold-highlight)]">{aiTestMsg}</p>}
        </form>
      </section>

      {/* 3. Backup & Restore */}
      <section className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 space-y-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
          <Database className="w-4 h-4 text-[var(--gold-primary)]" />
          本地备份与校验恢复（默认不含敏感 API Key 与密码）
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <button
            type="button"
            onClick={() => void handleDownloadJsonBackup()}
            className="inline-flex items-center gap-1.5 px-4 py-2 border border-[var(--gold-primary)]/45 text-[var(--text-primary)] hover:border-[var(--gold-highlight)] cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 text-[var(--gold-primary)]" />
            导出 JSON 元数据
          </button>

          <button
            type="button"
            onClick={() => void handleDownloadZipBackup()}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-[var(--gold-primary)] text-[#0B0B0C] font-medium hover:bg-[var(--gold-highlight)] cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            导出 ZIP 完整备份
          </button>

          <label className="inline-flex items-center gap-1.5 cursor-pointer text-[var(--text-secondary)]">
            <input
              type="checkbox"
              checked={includeBooksBackup}
              onChange={(e) => setIncludeBooksBackup(e.target.checked)}
              className="accent-[var(--gold-primary)]"
            />
            ZIP 包含原始电子书文件
          </label>
        </div>

        <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3 text-xs">
          <label className="inline-flex items-center gap-2 px-3.5 py-2 border border-[var(--border-subtle)] bg-[#0B0B0C] hover:border-[var(--gold-primary)] cursor-pointer">
            <Upload className="w-3.5 h-3.5 text-[var(--gold-primary)]" />
            选择备份文件预览恢复 (.json / .zip)
            <input
              type="file"
              accept=".json,.zip"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setRestoreFile(f);
                try {
                  const prev = await api.previewBackup(f);
                  setRestorePreview(prev);
                } catch (err) {
                  setRestorePreview(null);
                  notify('error', err instanceof Error ? err.message : '备份校验失败');
                }
              }}
              className="hidden"
            />
          </label>

          {restorePreview && restoreFile && (
            <div className="p-4 bg-[#0B0B0C] border border-[var(--gold-primary)]/40 space-y-2">
              <div className="font-medium text-[var(--gold-highlight)]">
                恢复预览 ({restorePreview.kind.toUpperCase()}) · 校验{restorePreview.valid ? '通过' : '异常'}
              </div>
              <div className="text-[var(--text-secondary)]">
                包含记录：{JSON.stringify(restorePreview.counts)}
              </div>
              {restorePreview.warnings.map((w, i) => (
                <p key={i} className="text-amber-300">
                  • {w}
                </p>
              ))}
              {restorePreview.valid && (
                <button
                  type="button"
                  onClick={async () => {
                    if (!window.confirm('系统将在恢复前自动生成当前书库安全备份。确认执行恢复吗？')) return;
                    const r = await api.restoreBackup(restoreFile);
                    setRestorePreview(null);
                    setRestoreFile(null);
                    notify('success', `备份恢复完成！已自动保存恢复前快照：${r.safetyBackupFile}`);
                    await refreshAll();
                  }}
                  className="px-4 py-2 bg-[var(--gold-primary)] text-[#0B0B0C] font-medium cursor-pointer"
                >
                  确认执行恢复
                </button>
              )}
            </div>
          )}
        </div>
      </section>

      {/* 4. WebDAV Sync */}
      <section className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <Cloud className="w-4 h-4 text-[var(--gold-primary)]" />
            WebDAV 双向增量同步（带冲突检测）
          </div>
          {dav.lastSyncAt && (
            <span className="text-[11px] text-[var(--text-secondary)]">最近同步：{dav.lastSummary}</span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <input
            value={dav.url}
            onChange={(e) => setDav({ ...dav, url: e.target.value })}
            placeholder="WebDAV 地址（如 https://dav.jianguoyun.com/dav/）"
            className="px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
          />
          <input
            value={dav.remoteDir}
            onChange={(e) => setDav({ ...dav, remoteDir: e.target.value })}
            placeholder="远端目录（默认 /Afterglow）"
            className="px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
          />
          <input
            value={dav.username}
            onChange={(e) => setDav({ ...dav, username: e.target.value })}
            placeholder="用户名"
            className="px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
          />
          <input
            type="password"
            value={dav.password}
            onChange={(e) => setDav({ ...dav, password: e.target.value })}
            placeholder={dav.hasPassword ? `已保存密码 (${dav.passwordHint})，留空保留` : '应用专用密码'}
            className="px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={async () => {
              await api.saveWebDavConfig(dav);
              notify('success', 'WebDAV 配置已保存');
              await loadSettingsData();
            }}
            className="px-3.5 py-2 border border-[var(--border-subtle)] hover:border-[var(--gold-primary)] cursor-pointer"
          >
            保存配置
          </button>
          <button
            type="button"
            onClick={async () => {
              try {
                const r = await api.testWebDav(dav);
                setDavReport(`✓ ${r.message}`);
              } catch (err) {
                setDavReport(`✗ ${err instanceof Error ? err.message : String(err)}`);
              }
            }}
            className="px-3.5 py-2 border border-[var(--gold-primary)]/40 text-[var(--gold-primary)] cursor-pointer"
          >
            测试连接
          </button>
          <button
            type="button"
            onClick={async () => {
              try {
                await api.saveWebDavConfig(dav);
                const r = await api.syncWebDav('bidirectional');
                setDavReport(`✓ 同步完成：上传 ${r.uploadedCount} 条，合并拉取 ${r.downloadedCount} 条，冲突 ${r.conflicts.length} 项`);
                await loadSettingsData();
              } catch (err) {
                setDavReport(`✗ ${err instanceof Error ? err.message : String(err)}`);
              }
            }}
            className="px-4 py-2 bg-[var(--gold-primary)] text-[#0B0B0C] font-medium hover:bg-[var(--gold-highlight)] cursor-pointer"
          >
            立即双向同步
          </button>
        </div>
        {davReport && <p className="text-xs text-[var(--gold-highlight)]">{davReport}</p>}
      </section>

      {/* 5. PIN Lock & OPDS */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <section className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 space-y-3 text-xs">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <Shield className="w-4 h-4 text-[var(--gold-primary)]" />
            PIN 码访问锁
          </div>
          <p className="text-[var(--text-secondary)]">
            当前状态：{pinEnabled ? '已启用（重启服务自动恢复锁定）' : '未启用'}。采用加盐 scrypt 哈希保存。
          </p>
          {pinEnabled && (
            <input
              type="password"
              inputMode="numeric"
              value={currentPin}
              onChange={(e) => setCurrentPin(e.target.value)}
              placeholder="当前 PIN 码"
              className="w-full px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
            />
          )}
          <input
            type="password"
            inputMode="numeric"
            value={newPin}
            onChange={(e) => setNewPin(e.target.value)}
            placeholder="设置新 PIN 码（4-12 位数字）"
            className="w-full px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--text-primary)]"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={async () => {
                try {
                  const res = await api.pinSet(newPin, pinEnabled ? currentPin : undefined);
                  setStoredPinToken(res.token);
                  setNewPin('');
                  setCurrentPin('');
                  notify('success', 'PIN 码已生效');
                  await loadSettingsData();
                } catch (err) {
                  notify('error', err instanceof Error ? err.message : '设置失败');
                }
              }}
              className="px-3.5 py-2 bg-[var(--gold-primary)] text-[#0B0B0C] font-medium cursor-pointer"
            >
              {pinEnabled ? '修改 PIN' : '启用 PIN 锁'}
            </button>
            {pinEnabled && (
              <>
                <button
                  type="button"
                  onClick={() => void lockApp()}
                  className="inline-flex items-center gap-1 px-3 py-2 border border-[var(--gold-primary)]/40 text-[var(--gold-primary)] cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5" />
                  立即锁定
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await api.pinDisable(currentPin);
                      setStoredPinToken('');
                      setCurrentPin('');
                      notify('info', '已关闭 PIN 锁');
                      await loadSettingsData();
                    } catch (err) {
                      notify('error', err instanceof Error ? err.message : '关闭失败');
                    }
                  }}
                  className="px-3 py-2 border border-red-500/40 text-red-400 cursor-pointer"
                >
                  关闭 PIN
                </button>
              </>
            )}
          </div>
        </section>

        <section className="border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-6 space-y-3 text-xs">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]">
            <Rss className="w-4 h-4 text-[var(--gold-primary)]" />
            OPDS 1.2 书库订阅目录
          </div>
          <p className="text-[var(--text-secondary)]">
            可在 Koreader、静读天下、KyBook 等支持 OPDS 1.2 的设备中订阅本机书库：
          </p>
          <div className="flex items-center gap-2">
            <code className="flex-1 px-3 py-2 bg-[#0B0B0C] border border-[var(--border-subtle)] text-[var(--gold-primary)] truncate">
              {opdsUrl}
            </code>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(opdsUrl);
                setCopiedOpds(true);
                setTimeout(() => setCopiedOpds(false), 2000);
              }}
              className="px-3 py-2 border border-[var(--gold-primary)]/40 text-[var(--gold-primary)] cursor-pointer"
            >
              {copiedOpds ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            </button>
          </div>
          <div className="pt-4 border-t border-[var(--border-subtle)] space-y-1">
            <div className="font-semibold text-[var(--text-primary)]">AFTERGLOW｜午夜书屋</div>
            <div className="text-[var(--gold-primary)]">书藏静处，世界于此展开。</div>
            <div className="font-mono-archive text-[10px] text-[var(--text-secondary)]">WHERE BOOKS REST, WORLDS UNFOLD.</div>
          </div>
        </section>
      </div>
    </div>
  );
};
