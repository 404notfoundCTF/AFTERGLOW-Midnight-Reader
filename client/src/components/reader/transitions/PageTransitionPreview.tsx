import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { ReaderAnimationSettings } from '../../../types';
import { buildThemePaperPalette } from './pageFlipGeometry';
import { ReaderTransitionEngine } from './ReaderTransitionEngine';
import { buildPreviewPageDom } from './snapshotCapture';
import type { ReadingLayoutMode, TurnDirection } from './types';

interface PageTransitionPreviewProps {
  settings: ReaderAnimationSettings;
  layoutMode: ReadingLayoutMode;
  palette: { bg: string; surface: string; text: string; accent: string; border: string };
}

const PREVIEW_SAMPLES = [
  {
    label: '第 1 页',
    chapterTitle: '第一章 · 午夜航线',
    paragraphs: [
      '凌晨四点半，东方的海平面出现一道极淡的琥珀色微光。校准罗盘后，船身稳稳切入主航道。',
      '纸页在台灯的暖影里微卷起一角，墨迹与海风一同被妥帖地保存在私人档案柜中。',
    ],
  },
  {
    label: '第 2 页',
    chapterTitle: '第一章 · 午夜航线',
    paragraphs: [
      '旧式航海日志按月编号，每一则批注都用铅笔细细描在栏外，既克制又保留时间质感。',
      '翻过这一页之后，风声从西侧山谷穿过，记录下了这个秋天最后一次潮汐的刻度。',
    ],
  },
  {
    label: '第 3 页',
    chapterTitle: '第一章 · 午夜航线',
    paragraphs: [
      '书藏静处，世界于此展开。无论横排、双栏对开或直排竖读，文字始终保持清晰锐利。',
      '若启用了纸页翻动，你也可以直接把鼠标移至下方预览卡右下角试着抓起书角拖动。',
    ],
  },
];

/**
 * 真实翻页预览组件：直接挂载 ReaderTransitionEngine 与 WebPageFlipEngine，
 * 保证用户在设置栏里看到和拖动到的就是真实阅读器的同一套物理与渲染引擎。
 */
export const PageTransitionPreview: React.FC<PageTransitionPreviewProps> = ({
  settings,
  layoutMode,
  palette,
}) => {
  const [pageIdx, setPageIdx] = useState(0);
  const stageHostRef = useRef<HTMLDivElement | null>(null);
  const contentHostRef = useRef<HTMLDivElement | null>(null);
  const overlayHostRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<ReaderTransitionEngine | null>(null);
  const pageIdxRef = useRef(0);
  const layoutModeRef = useRef<ReadingLayoutMode>(layoutMode);
  const paletteRef = useRef(palette);

  useEffect(() => {
    pageIdxRef.current = pageIdx;
  }, [pageIdx]);

  useEffect(() => {
    layoutModeRef.current = layoutMode;
    paletteRef.current = palette;
  }, [layoutMode, palette]);

  const paperPalette = useMemo(() => buildThemePaperPalette(palette), [palette]);

  const makePageEl = useCallback(
    (idx: number) => {
      const sample = PREVIEW_SAMPLES[((idx % PREVIEW_SAMPLES.length) + PREVIEW_SAMPLES.length) % PREVIEW_SAMPLES.length];
      return buildPreviewPageDom({
        pageLabel: sample.label,
        chapterTitle: sample.chapterTitle,
        paragraphs: sample.paragraphs,
        bg: paletteRef.current.bg,
        text: paletteRef.current.text,
        accent: paletteRef.current.accent,
        mode: layoutModeRef.current,
      });
    },
    [],
  );

  // 渲染静态预览页内容
  const mountStaticPage = useCallback(
    (idx: number) => {
      const host = contentHostRef.current;
      if (!host) return;
      host.innerHTML = '';
      host.appendChild(makePageEl(idx));
    },
    [makePageEl],
  );

  useEffect(() => {
    mountStaticPage(pageIdx);
  }, [layoutMode, mountStaticPage, pageIdx, palette]);

  useEffect(() => {
    const engine = new ReaderTransitionEngine(settings, {
      getMode: () => layoutModeRef.current,
      getPalette: () => buildThemePaperPalette(paletteRef.current),
      canInteract: () => true,
      canTurn: () => true,
      captureCurrentSnapshot: () => makePageEl(pageIdxRef.current),
      captureUnderlayPreview: (dir) => {
        const nextIdx =
          dir === 'next'
            ? (pageIdxRef.current + 1) % PREVIEW_SAMPLES.length
            : (pageIdxRef.current - 1 + PREVIEW_SAMPLES.length) % PREVIEW_SAMPLES.length;
        return makePageEl(nextIdx);
      },
      commitTurn: async (dir) => {
        const nextIdx =
          dir === 'next'
            ? (pageIdxRef.current + 1) % PREVIEW_SAMPLES.length
            : (pageIdxRef.current - 1 + PREVIEW_SAMPLES.length) % PREVIEW_SAMPLES.length;
        pageIdxRef.current = nextIdx;
        mountStaticPage(nextIdx);
        setPageIdx(nextIdx);
        return true;
      },
    });
    engineRef.current = engine;
    engine.pageFlipEngine.attach(stageHostRef.current, overlayHostRef.current);

    return () => {
      engine.destroy();
      engineRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    engineRef.current?.updateSettings(settings);
  }, [settings]);

  const triggerTurn = (dir: TurnDirection) => {
    const engine = engineRef.current;
    const overlay = overlayHostRef.current;
    if (!engine || !overlay) return;

    const outgoing = makePageEl(pageIdxRef.current);
    void engine.run({
      direction: dir,
      mode: layoutModeRef.current,
      palette: paperPalette,
      overlayHost: overlay,
      outgoingSnapshot: outgoing,
      getIncomingRoot: () => contentHostRef.current,
      commitTarget: async () => {
        const nextIdx =
          dir === 'next'
            ? (pageIdxRef.current + 1) % PREVIEW_SAMPLES.length
            : (pageIdxRef.current - 1 + PREVIEW_SAMPLES.length) % PREVIEW_SAMPLES.length;
        pageIdxRef.current = nextIdx;
        mountStaticPage(nextIdx);
        setPageIdx(nextIdx);
        return true;
      },
    });
  };

  return (
    <div className="border border-[var(--border-subtle)] bg-[#0B0B0C] p-2.5 space-y-2">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-[var(--text-secondary)]">实时翻页引擎预览</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => triggerTurn('prev')}
            className="px-1.5 py-0.5 border border-[var(--border-subtle)] hover:border-[var(--gold-primary)] cursor-pointer inline-flex items-center gap-0.5"
            title="预览上一页"
          >
            <ChevronLeft className="w-3 h-3" />
            上页
          </button>
          <button
            type="button"
            onClick={() => triggerTurn('next')}
            className="px-1.5 py-0.5 border border-[var(--border-subtle)] hover:border-[var(--gold-primary)] cursor-pointer inline-flex items-center gap-0.5"
            title="预览下一页"
          >
            下页
            <ChevronRight className="w-3 h-3" />
          </button>
        </div>
      </div>

      <div
        ref={stageHostRef}
        className="relative h-36 overflow-hidden border border-[var(--border-subtle)] select-none"
        style={{ backgroundColor: palette.bg }}
      >
        <div ref={contentHostRef} className="absolute inset-0" />
        <div ref={overlayHostRef} className="absolute inset-0 pointer-events-none" />
      </div>

      <p className="text-[10px] text-[var(--text-secondary)] leading-relaxed">
        {settings.enabled && settings.effect === 'page-flip'
          ? '提示：可直接将鼠标悬停或按住预览框右下角拖动，体验实时卷曲与松手回弹。'
          : '提示：点上方「上页 / 下页」即可用真实引擎测试当前参数效果。'}
      </p>
    </div>
  );
};
