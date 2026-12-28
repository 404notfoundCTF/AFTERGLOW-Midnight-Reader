import React, { useEffect } from 'react';
import { MotionConfig } from 'framer-motion';
import { X } from 'lucide-react';
import { useArchiveStore } from './stores/archiveStore';
import { TopBar } from './components/layout/TopBar';
import { CapsuleNav } from './components/layout/CapsuleNav';
import { DropOverlay } from './components/layout/DropOverlay';
import { PinLockScreen } from './components/layout/PinLockScreen';
import { ImportModal } from './components/book/ImportModal';
import { ReaderView } from './components/reader/ReaderView';
import { LibraryPage } from './pages/LibraryPage';
import { ShelvesPage } from './pages/ShelvesPage';
import { ImportPage } from './pages/ImportPage';
import { NotesCenterPage } from './pages/NotesCenterPage';
import { StatisticsPage } from './pages/StatisticsPage';
import { MeSettingsPage } from './pages/MeSettingsPage';
import { useBrowserFullscreenTopInset } from './utils/browserFullscreen';

export const App: React.FC = () => {
  const {
    tab,
    pinLocked,
    readingBookId,
    readingInitialLocator,
    readingRestartFromStart,
    closeReader,
    refreshAll,
    toasts,
    dismissToast,
    setImportModalOpen,
    setTab,
  } = useArchiveStore();
  // 浏览器 F11 全屏时，隐藏的浏览器栏会吞掉页面顶部的点击：给应用让出一段安全区
  const browserFullscreenTopInset = useBrowserFullscreenTopInset();

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // Global Esc to close modals or return to library tab
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (readingBookId) return;
      setImportModalOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [readingBookId, setImportModalOpen, setTab]);

  if (pinLocked) {
    return <PinLockScreen />;
  }

  return (
    <MotionConfig reducedMotion="user">
      <div
        className="min-h-screen archive-grid-bg text-[var(--text-primary)] flex flex-col"
        style={browserFullscreenTopInset ? { paddingTop: browserFullscreenTopInset } : undefined}
      >
        <TopBar />

        <main className="flex-1 max-w-[1440px] w-full mx-auto px-5 sm:px-8 pt-4">
          {tab === 'library' && <LibraryPage />}
          {tab === 'shelves' && <ShelvesPage />}
          {tab === 'import' && <ImportPage />}
          {tab === 'notes' && <NotesCenterPage />}
          {tab === 'stats' && <StatisticsPage />}
          {tab === 'me' && <MeSettingsPage />}
        </main>

        <CapsuleNav />
        <DropOverlay />
        <ImportModal />

        {readingBookId && (
          <ReaderView
            bookId={readingBookId}
            initialLocator={readingInitialLocator}
            restartFromStart={readingRestartFromStart}
            onExit={closeReader}
          />
        )}

        {/* Toast Stack (above ReaderView z-[150] & modals) */}
        <div className="fixed top-20 right-5 z-[260] space-y-2 max-w-sm pointer-events-none">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={`pointer-events-auto px-4 py-2.5 border text-xs flex items-center justify-between gap-3 shadow-2xl backdrop-blur-sm ${
                t.type === 'error'
                  ? 'bg-[#221414]/95 border-red-500/55 text-red-200'
                  : t.type === 'success'
                    ? 'bg-[#171A16]/95 border-[var(--gold-primary)]/65 text-[var(--gold-highlight)]'
                    : 'bg-[#181717]/95 border-[var(--border-subtle)] text-[var(--text-primary)]'
              }`}
            >
              <span>{t.text}</span>
              <button type="button" onClick={() => dismissToast(t.id)} className="opacity-60 hover:opacity-100 cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>
    </MotionConfig>
  );
};

export default App;
