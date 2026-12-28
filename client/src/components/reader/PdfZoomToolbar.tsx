import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Minus, Plus } from 'lucide-react';
import { PDF_MAX_ZOOM, PDF_MIN_ZOOM, type PdfZoomMode } from '../../utils/pdfLayout';

interface PdfZoomToolbarProps {
  zoomMode: PdfZoomMode;
  effectiveScale: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onPreviewScale: (scale: number) => void;
  onCommitScale: (scale: number) => void;
  onSelectPreset: (scale: number) => void;
  onSelectFitMode: (mode: 'fit-page' | 'fit-width') => void;
}

const MIN_PCT = Math.round(PDF_MIN_ZOOM * 100);
const MAX_PCT = Math.round(PDF_MAX_ZOOM * 100);
const ZOOM_PRESETS = [0.75, 1.0, 1.25, 1.5, 2.0, 3.0];

export const PdfZoomToolbar: React.FC<PdfZoomToolbarProps> = ({
  zoomMode,
  effectiveScale,
  onZoomIn,
  onZoomOut,
  onPreviewScale,
  onCommitScale,
  onSelectPreset,
  onSelectFitMode,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const draggingSliderRef = useRef(false);

  useEffect(() => {
    if (!menuOpen) return;
    const onOutside = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('pointerdown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const pct = Math.max(MIN_PCT, Math.min(MAX_PCT, Math.round(effectiveScale * 100)));
  const fillPct = ((pct - MIN_PCT) / Math.max(1, MAX_PCT - MIN_PCT)) * 100;

  const handleSliderInput = (rawVal: string) => {
    const val = Number(rawVal);
    if (!Number.isFinite(val)) return;
    onPreviewScale(val / 100);
  };

  const handleSliderCommit = (rawVal: string) => {
    const val = Number(rawVal);
    if (!Number.isFinite(val)) return;
    draggingSliderRef.current = false;
    onCommitScale(val / 100);
  };

  return (
    <div
      ref={rootRef}
      data-testid="pdf-zoom-toolbar"
      className="relative flex items-center gap-1 border border-[var(--chrome-border)] bg-[#1A1919] px-1.5 py-0.5 text-[11px] shrink-0 select-none"
    >
      <button
        type="button"
        data-testid="pdf-zoom-out"
        title="缩小 10% (Ctrl + 滚轮)"
        aria-label="缩小"
        onClick={onZoomOut}
        className="p-1 text-[var(--chrome-text)] hover:text-[#D4B483] hover:bg-white/5 cursor-pointer"
      >
        <Minus className="w-3.5 h-3.5" />
      </button>

      {/* 无级缩放滑块（桌面端内联展示；窄屏收纳至下拉菜单顶部） */}
      <div className="hidden lg:flex items-center px-1">
        <input
          type="range"
          data-testid="pdf-zoom-slider"
          aria-label="PDF 无级缩放滑块"
          min={MIN_PCT}
          max={MAX_PCT}
          step={1}
          value={pct}
          style={{ '--slider-pct': `${fillPct.toFixed(2)}%` } as React.CSSProperties}
          onPointerDown={() => {
            draggingSliderRef.current = true;
          }}
          onChange={(e) => handleSliderInput(e.target.value)}
          onPointerUp={(e) => handleSliderCommit((e.currentTarget as HTMLInputElement).value)}
          onKeyUp={(e) => {
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              handleSliderCommit((e.currentTarget as HTMLInputElement).value);
            }
          }}
          className="ma-pdf-zoom-slider w-[104px]"
        />
      </div>

      <button
        type="button"
        data-testid="pdf-zoom-in"
        title="放大 10% (Ctrl + 滚轮)"
        aria-label="放大"
        onClick={onZoomIn}
        className="p-1 text-[var(--chrome-text)] hover:text-[#D4B483] hover:bg-white/5 cursor-pointer"
      >
        <Plus className="w-3.5 h-3.5" />
      </button>

      <button
        type="button"
        data-testid="pdf-zoom-value"
        onClick={() => setMenuOpen((v) => !v)}
        onDoubleClick={(e) => {
          e.preventDefault();
          setMenuOpen(false);
          onSelectPreset(1.0);
        }}
        title="点击选择预设比例 · 双击重置为 100%"
        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 font-mono-archive text-[#D4B483] hover:bg-white/5 cursor-pointer min-w-[50px] justify-center tabular-nums"
      >
        <span>{pct}%</span>
        <ChevronDown className="w-3 h-3 opacity-75" />
      </button>

      <span className="hidden md:inline-block h-3.5 w-px bg-[var(--chrome-border)] mx-0.5" />

      <button
        type="button"
        data-testid="pdf-fit-page"
        onClick={() => onSelectFitMode('fit-page')}
        className={`hidden md:inline-flex px-2 py-0.5 transition-colors cursor-pointer ${
          zoomMode === 'fit-page'
            ? 'bg-[#A9895B] text-[#0B0B0C] font-medium'
            : 'text-[var(--chrome-muted)] hover:text-[var(--chrome-text)]'
        }`}
      >
        适合页面
      </button>

      <button
        type="button"
        data-testid="pdf-fit-width"
        onClick={() => onSelectFitMode('fit-width')}
        className={`hidden md:inline-flex px-2 py-0.5 transition-colors cursor-pointer ${
          zoomMode === 'fit-width'
            ? 'bg-[#A9895B] text-[#0B0B0C] font-medium'
            : 'text-[var(--chrome-muted)] hover:text-[var(--chrome-text)]'
        }`}
      >
        适合宽度
      </button>

      {menuOpen && (
        <div
          data-testid="pdf-zoom-menu"
          className="absolute right-0 top-8 z-50 w-44 bg-[#141314] border border-[#A9895B]/45 shadow-2xl py-1.5 text-xs"
        >
          {/* 窄屏响应兜底：空间不足时将无级滑块与适配模式收纳进下拉顶部 */}
          <div className="lg:hidden px-3 pt-1 pb-2 border-b border-[var(--border-subtle)] space-y-2">
            <div className="flex items-center justify-between text-[10px] font-mono-archive text-[var(--chrome-muted)]">
              <span>无级缩放</span>
              <span className="text-[#D4B483]">{pct}%</span>
            </div>
            <input
              type="range"
              data-testid="pdf-zoom-slider-menu"
              aria-label="PDF 缩放滑块"
              min={MIN_PCT}
              max={MAX_PCT}
              step={1}
              value={pct}
              style={{ '--slider-pct': `${fillPct.toFixed(2)}%` } as React.CSSProperties}
              onChange={(e) => handleSliderInput(e.target.value)}
              onPointerUp={(e) => handleSliderCommit((e.currentTarget as HTMLInputElement).value)}
              className="ma-pdf-zoom-slider w-full"
            />
          </div>

          <div className="md:hidden py-1 border-b border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onSelectFitMode('fit-page');
              }}
              className={`w-full text-left px-3 py-1.5 hover:bg-white/10 cursor-pointer flex items-center justify-between ${
                zoomMode === 'fit-page' ? 'text-[#D4B483] font-medium' : 'text-[var(--chrome-text)]'
              }`}
            >
              <span>适合页面</span>
              {zoomMode === 'fit-page' && <span>✓</span>}
            </button>
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onSelectFitMode('fit-width');
              }}
              className={`w-full text-left px-3 py-1.5 hover:bg-white/10 cursor-pointer flex items-center justify-between ${
                zoomMode === 'fit-width' ? 'text-[#D4B483] font-medium' : 'text-[var(--chrome-text)]'
              }`}
            >
              <span>适合宽度</span>
              {zoomMode === 'fit-width' && <span>✓</span>}
            </button>
          </div>

          {ZOOM_PRESETS.map((preset) => {
            const label = `${Math.round(preset * 100)}%`;
            const active = zoomMode === 'custom' && Math.abs(effectiveScale - preset) < 0.02;
            return (
              <button
                key={preset}
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  onSelectPreset(preset);
                }}
                className={`w-full text-left px-3 py-1.5 font-mono-archive hover:bg-white/10 cursor-pointer flex items-center justify-between ${
                  active ? 'text-[#D4B483] font-medium' : 'text-[var(--chrome-text)]'
                }`}
              >
                <span>{label}</span>
                {active && <span>✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
