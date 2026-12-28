import React from 'react';
import { BarChart3, BookMarked, FolderUp, Library, NotebookPen, User } from 'lucide-react';
import { useArchiveStore, type MainTab } from '../../stores/archiveStore';

export const CapsuleNav: React.FC = () => {
  const { tab, setTab } = useArchiveStore();

  const items: Array<{ id: MainTab; label: string; icon: React.ReactNode }> = [
    { id: 'library', label: '书馆', icon: <Library className="w-4 h-4" /> },
    { id: 'shelves', label: '书架', icon: <BookMarked className="w-4 h-4" /> },
    { id: 'import', label: '导入', icon: <FolderUp className="w-4 h-4" /> },
    { id: 'notes', label: '笔记', icon: <NotebookPen className="w-4 h-4" /> },
    { id: 'stats', label: '统计', icon: <BarChart3 className="w-4 h-4" /> },
    { id: 'me', label: '我的', icon: <User className="w-4 h-4" /> },
  ];

  return (
    <nav
      aria-label="主导航"
      className="fixed bottom-5 left-1/2 -translate-x-1/2 z-30 flex items-center gap-1 px-2 py-1.5 rounded-full bg-[#181717]/95 border border-[var(--gold-primary)]/35 shadow-[0_14px_34px_rgba(0,0,0,0.75)] backdrop-blur-sm"
    >
      {items.map((it) => {
        const active = tab === it.id;
        return (
          <button
            key={it.id}
            type="button"
            onClick={() => setTab(it.id)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-medium transition-colors cursor-pointer ${
              active
                ? 'bg-[var(--gold-primary)] text-[#0B0B0C]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            {it.icon}
            <span>{it.label}</span>
          </button>
        );
      })}
    </nav>
  );
};
