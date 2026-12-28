import React, { useState } from 'react';
import { Lock } from 'lucide-react';
import { useArchiveStore } from '../../stores/archiveStore';

export const PinLockScreen: React.FC = () => {
  const { unlockWithPin } = useArchiveStore();
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await unlockWithPin(pin);
      setPin('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PIN 验证失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen archive-grid-bg flex items-center justify-center p-6">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-sm bg-[var(--bg-secondary)] border border-[var(--gold-primary)]/40 p-8 text-center shadow-2xl"
      >
        <div className="w-12 h-12 mx-auto border border-[var(--gold-primary)]/50 bg-[#0B0B0C] flex items-center justify-center mb-4">
          <Lock className="w-5 h-5 text-[var(--gold-primary)]" />
        </div>
        <p className="font-mono-archive text-[11px] text-[var(--gold-primary)] tracking-[0.2em]">AFTERGLOW</p>
        <h1 className="text-lg font-semibold text-[var(--text-primary)] mt-1">午夜书屋已锁定</h1>
        <p className="text-xs text-[var(--text-secondary)] mt-2">请输入您设置的访问 PIN 码以解锁书库</p>

        <input
          type="password"
          inputMode="numeric"
          autoFocus
          value={pin}
          onChange={(e) => setPin(e.target.value)}
          placeholder="输入 PIN 码"
          className="mt-5 w-full px-4 py-2.5 text-center font-mono-archive tracking-[0.3em] bg-[#0B0B0C] border border-[var(--border-subtle)] focus:border-[var(--gold-primary)] text-[var(--text-primary)] focus:outline-none"
        />

        {error && <p className="text-xs text-red-400 mt-3">{error}</p>}

        <button
          type="submit"
          disabled={busy || !pin}
          className="mt-5 w-full py-2.5 bg-[var(--gold-primary)] hover:bg-[var(--gold-highlight)] text-[#0B0B0C] text-sm font-medium disabled:opacity-50 cursor-pointer"
        >
          {busy ? '验证中...' : '解锁书库'}
        </button>

        <p className="text-[11px] text-[var(--text-secondary)] mt-5 leading-relaxed">
          单机 PIN 锁用于应用访问控制，无法抵御拥有本机管理员磁盘权限的直接文件读取。
        </p>
      </form>
    </div>
  );
};
