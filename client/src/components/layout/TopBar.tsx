import React from 'react';
import { Box, LayoutGrid, List, Search, Upload } from 'lucide-react';
import { useArchiveStore, type ViewMode } from '../../stores/archiveStore';

export const TopBar: React.FC = () => {
  const { searchQuery, setSearchQuery, viewMode, setViewMode, setImportModalOpen, tab, setTab } = useArchiveStore();

  const viewOptions: Array<{ id: ViewMode; label: string; icon: React.ReactNode }> = [
    { id: '3d', label: '3D 书架', icon: <Box className="w-3.5 h-3.5" /> },
    { id: 'grid', label: '封面网格', icon: <LayoutGrid className="w-3.5 h-3.5" /> },
    { id: 'list', label: '详情列表', icon: <List className="w-3.5 h-3.5" /> },
  ];

  return (
    <header className="sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[#0B0B0C]/95 backdrop-blur-sm">
      <div className="max-w-[1440px] mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
        {/* Left: Black-Gold Archive Emblem */}
        <button
          type="button"
          onClick={() => setTab('library')}
          className="flex items-center gap-3.5 text-left cursor-pointer group shrink-0"
        >
          <div className="w-9 h-9 border border-[var(--gold-primary)]/70 bg-[#141314] flex items-center justify-center relative">
            <div className="w-4 h-5 border border-[var(--gold-highlight)]/80 flex items-center justify-center">
              <div className="w-px h-3.5 bg-[var(--gold-primary)]" />
            </div>
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold tracking-[0.08em] text-[var(--text-primary)] group-hover:text-[var(--gold-highlight)] transition-colors">
                午夜书屋
              </span>
              <span className="hidden sm:inline font-mono-archive text-[10px] text-[var(--gold-primary)] border border-[var(--gold-primary)]/30 px-1.5 py-0.5">
                READING ROOM
              </span>
            </div>
            <div className="font-mono-archive text-[10px] text-[var(--text-secondary)] tracking-[0.14em]">
              AFTERGLOW
            </div>
          </div>
        </button>

        {/* Right: Search, View Switcher, Import */}
        <div className="flex items-center gap-2.5 sm:gap-3 flex-1 justify-end max-w-2xl">
          <div className="relative flex-1 max-w-xs">
            <Search className="w-3.5 h-3.5 text-[var(--text-secondary)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (tab !== 'library' && tab !== 'shelves') setTab('library');
              }}
              placeholder="搜索书名、作者、馆藏号..."
              className="w-full h-9 pl-8 pr-3 bg-[var(--bg-secondary)] border border-[var(--border-subtle)] focus:border-[var(--gold-primary)] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-secondary)] focus:outline-none rounded-sm"
            />
          </div>

          <div className="hidden md:flex items-center border border-[var(--border-subtle)] bg-[var(--bg-secondary)] p-0.5 rounded-sm">
            {viewOptions.map((opt) => {
              const active = viewMode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setViewMode(opt.id);
                    if (tab !== 'library' && tab !== 'shelves') setTab('library');
                  }}
                  title={opt.label}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs transition-colors rounded-sm cursor-pointer ${
                    active
                      ? 'bg-[var(--gold-primary)] text-[#0B0B0C] font-medium'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {opt.icon}
                  <span className="hidden lg:inline">{opt.label}</span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setImportModalOpen(true)}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 bg-[var(--gold-primary)] hover:bg-[var(--gold-highlight)] text-[#0B0B0C] text-xs font-medium transition-colors rounded-sm shrink-0 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>导入书籍</span>
          </button>
        </div>
      </div>
    </header>
  );
};
