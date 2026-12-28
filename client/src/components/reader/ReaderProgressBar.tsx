import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { READER_CHROME_PALETTE } from '../../utils/readerTheme';
import {
  buildSeekPreview,
  clampNum,
  type ChapterWeightInput,
  type UnifiedReadingProgress,
} from '../../utils/readingProgress';

interface ReaderProgressBarProps {
  progress: UnifiedReadingProgress;
  chapters: ChapterWeightInput[];
  singleDocumentFlow?: boolean;
  showPageNumber: boolean;
  showFooter: boolean;
  onPrev: () => void | Promise<unknown>;
  onNext: () => void | Promise<unknown>;
  onSeekStart: () => void;
  onSeekCommit: (targetRatio: number) => Promise<void>;
  onSeekCancel?: () => void;
  getPreviewChapterTitle?: (targetRatio: number) => string;
}

export const ReaderProgressBar: React.FC<ReaderProgressBarProps> = ({
  progress,
  chapters,
  singleDocumentFlow = false,
  showPageNumber,
  showFooter,
  onPrev,
  onNext,
  onSeekStart,
  onSeekCommit,
  onSeekCancel,
  getPreviewChapterTitle,
}) => {
  const railRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const latestClientXRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const commitSeqRef = useRef(0);

  const [isDragging, setIsDragging] = useState(false);
  const [dragRatio, setDragRatio] = useState(0);
  const [committedHoldRatio, setCommittedHoldRatio] = useState<number | null>(null);

  // 切书或外部彻底刷新时清空拖动锁存
  useEffect(() => {
    setCommittedHoldRatio(null);
    draggingRef.current = false;
    setIsDragging(false);
  }, [progress.bookId]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  const clientXToRatio = useCallback((clientX: number): number => {
    const rail = railRef.current;
    if (!rail) return 0;
    const rect = rail.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return clampNum((clientX - rect.left) / rect.width, 0, 1);
  }, []);

  const flushRafRatio = useCallback(() => {
    rafRef.current = null;
    if (!draggingRef.current) return;
    setDragRatio(clientXToRatio(latestClientXRef.current));
  }, [clientXToRatio]);

  const scheduleRafRatio = useCallback(() => {
    if (rafRef.current !== null) return;
    rafRef.current = requestAnimationFrame(flushRafRatio);
  }, [flushRafRatio]);

  const activeRatio = isDragging
    ? dragRatio
    : committedHoldRatio !== null
      ? committedHoldRatio
      : clampNum(progress.progressRatio, 0, 1);

  const preview = useMemo(
    () => buildSeekPreview(activeRatio, progress.totalPages, chapters, singleDocumentFlow),
    [activeRatio, chapters, progress.totalPages, singleDocumentFlow],
  );

  const previewTitle = useMemo(() => {
    if (!isDragging && committedHoldRatio === null) return progress.chapterTitle;
    if (getPreviewChapterTitle) {
      const custom = getPreviewChapterTitle(activeRatio);
      if (custom) return custom;
    }
    return preview.previewChapterTitle || progress.chapterTitle;
  }, [activeRatio, committedHoldRatio, getPreviewChapterTitle, isDragging, preview.previewChapterTitle, progress.chapterTitle]);

  const commitRatio = useCallback(
    async (finalRatio: number) => {
      const clamped = clampNum(finalRatio, 0, 1);
      const seq = ++commitSeqRef.current;
      setCommittedHoldRatio(clamped);
      try {
        await onSeekCommit(clamped);
      } finally {
        if (commitSeqRef.current === seq) {
          setCommittedHoldRatio(null);
        }
      }
    },
    [onSeekCommit],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.preventDefault();
    e.stopPropagation();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* ignore unsupported pointer capture */
    }
    draggingRef.current = true;
    const r = clientXToRatio(e.clientX);
    latestClientXRef.current = e.clientX;
    setDragRatio(r);
    setIsDragging(true);
    onSeekStart();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    e.stopPropagation();
    latestClientXRef.current = e.clientX;
    scheduleRafRatio();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    e.stopPropagation();
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    draggingRef.current = false;
    const finalRatio = clientXToRatio(e.clientX);
    setDragRatio(finalRatio);
    setIsDragging(false);
    void commitRatio(finalRatio);
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    draggingRef.current = false;
    setIsDragging(false);
    setCommittedHoldRatio(null);
    onSeekCancel?.();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = progress.totalPages > 1 ? 1 / (progress.totalPages - 1) : 0.01;
    let next: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      next = clampNum(activeRatio + step, 0, 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      next = clampNum(activeRatio - step, 0, 1);
    } else if (e.key === 'Home') {
      next = 0;
    } else if (e.key === 'End') {
      next = 1;
    }
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    onSeekStart();
    void commitRatio(next);
  };

  const pctNum = isDragging || committedHoldRatio !== null ? preview.progressPercent : progress.progressPercent;
  const displayPercent = clampNum(Number.isFinite(pctNum) ? pctNum : 0, 0, 100);
  const displayPage =
    isDragging || committedHoldRatio !== null
      ? preview.previewPage
      : clampNum(progress.currentPage || 1, 1, Math.max(1, progress.totalPages));
  const displayTotalPages = Math.max(1, progress.totalPages || 1);
  const disableTransition = isDragging || committedHoldRatio !== null;
  const tooltipLeftPct = clampNum(displayPercent, 7, 93);

  return (
    <footer
      data-testid="reader-progress-footer"
      style={{
        backgroundColor: READER_CHROME_PALETTE.bg,
        borderColor: READER_CHROME_PALETTE.border,
        color: READER_CHROME_PALETTE.text,
      }}
      className="border-t px-4 py-2 flex items-center gap-3 text-xs shrink-0 select-none"
    >
      <button
        type="button"
        onClick={() => void onPrev()}
        title="上一页"
        data-testid="reader-prev-btn"
        className="p-1.5 border border-[var(--chrome-border)] hover:border-[var(--chrome-accent)] cursor-pointer shrink-0"
      >
        <ChevronLeft className="w-4 h-4" />
      </button>

      {/* 精确等比指针轨道：左右预留 8px 边距匹配滑块半径，保证 0% / 50% / 100% 几何严格居中对齐 */}
      <div
        role="slider"
        tabIndex={0}
        aria-label="阅读进度"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Number(displayPercent.toFixed(1))}
        aria-valuetext={`${displayPercent.toFixed(1)}% (${displayPage}/${displayTotalPages})`}
        data-testid="reader-progress-slider"
        data-seeking={isDragging ? 'true' : 'false'}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onKeyDown={handleKeyDown}
        className="group relative flex-1 h-7 flex items-center px-2 cursor-pointer touch-none outline-none focus-visible:ring-1 focus-visible:ring-[var(--gold-primary)]/60"
      >
        {/* 轻量拖动预览气泡（仅拖动或等待提交落点时出现） */}
        {(isDragging || committedHoldRatio !== null) && (
          <div
            data-testid="reader-seek-preview"
            style={{
              left: `${tooltipLeftPct}%`,
              backgroundColor: READER_CHROME_PALETTE.elevated,
              borderColor: 'rgba(198, 154, 99, 0.5)',
              color: READER_CHROME_PALETTE.text,
            }}
            className="pointer-events-none absolute -top-11 -translate-x-1/2 z-50 border px-2.5 py-1 shadow-2xl whitespace-nowrap flex items-center gap-2 text-[11px]"
          >
            <span className="font-mono-archive text-[var(--gold-highlight)] tabular-nums">
              {displayPercent.toFixed(1)}%
            </span>
            <span className="font-mono-archive opacity-80 tabular-nums">
              {displayPage} / {displayTotalPages}
            </span>
            {previewTitle && (
              <span className="max-w-[160px] truncate text-[var(--text-secondary)]">
                · {previewTitle}
              </span>
            )}
          </div>
        )}

        {/* 轨道本体 */}
        <div
          ref={railRef}
          data-testid="reader-progress-rail"
          className="relative w-full h-1.5 rounded-full bg-[#2B2928] border border-white/[0.06]"
        >
          {/* 已读进度填充 */}
          <div
            data-testid="reader-progress-fill"
            style={{
              width: `${displayPercent}%`,
              backgroundColor: '#C69A63',
            }}
            className={`absolute inset-y-0 left-0 rounded-full ${
              disableTransition ? 'transition-none' : 'transition-[width] duration-150 ease-out'
            }`}
          />

          {/* 居中圆形抓手滑块 */}
          <div
            data-testid="reader-progress-thumb"
            style={{
              left: `${displayPercent}%`,
              backgroundColor: isDragging ? '#E0BC88' : '#C69A63',
              borderColor: '#0B0B0C',
            }}
            className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 shadow-sm ${
              isDragging
                ? 'w-4 h-4 scale-105 ring-2 ring-[#C69A63]/35 transition-none'
                : 'w-3.5 h-3.5 group-hover:w-4 group-hover:h-4 group-hover:bg-[#E0BC88] transition-[left,width,height,background-color] duration-150 ease-out'
            }`}
          />
        </div>
      </div>

      <button
        type="button"
        onClick={() => void onNext()}
        title="下一页"
        data-testid="reader-next-btn"
        className="p-1.5 border border-[var(--chrome-border)] hover:border-[var(--chrome-accent)] cursor-pointer shrink-0"
      >
        <ChevronRight className="w-4 h-4" />
      </button>

      {(showFooter || showPageNumber) && (
        <div
          data-testid="reader-progress-readout"
          className="font-mono-archive text-[11px] opacity-90 shrink-0 tabular-nums flex items-center gap-2.5 min-w-[92px] justify-end"
        >
          {showPageNumber && (
            <span data-testid="reader-page-counter" className="text-[var(--text-primary)]">
              {displayPage} / {displayTotalPages}
            </span>
          )}
          {showFooter && (
            <span data-testid="reader-percent-readout" className="text-[var(--gold-highlight)] w-[46px] text-right">
              {displayPercent.toFixed(1)}%
            </span>
          )}
        </div>
      )}
    </footer>
  );
};
