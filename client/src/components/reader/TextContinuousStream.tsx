import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AnnotationItem, ReaderStyleConfig } from '../../types';
import {
  extractSelectionContextFromDom,
  hexToRgba,
  locateAnnotationInText,
  normalizeAnnotationStyle,
  resolveAnnotationHexColor,
  segmentParagraphAnnotations,
  type ChapterAnnotationInterval,
} from '../../utils/annotationAnchor';
import { clampNum } from '../../utils/readingProgress';
import { resolveFontCss } from '../../utils/readerTheme';

export interface TextJumpRequest {
  seq: number;
  chapterIndex: number;
  ratio?: number;
  edge?: 'start' | 'end' | 'ratio';
  highlightAnnotationId?: string;
  highlightExcerpt?: string;
  instant?: boolean;
}

interface LoadedChapterData {
  index: number;
  title: string;
  content: string;
  paragraphs: string[];
}

interface TextContinuousStreamProps {
  bookId: string;
  totalChapters: number;
  initialChapterIndex: number;
  initialRatio: number;
  initialContent?: string;
  initialTitle?: string;
  loadChapter: (index: number) => Promise<{ title: string; content: string }>;
  style: ReaderStyleConfig;
  annotations: AnnotationItem[];
  isDark: boolean;
  accentColor: string;
  activeChapterIndex: number;
  ttsActiveChapter?: number | null;
  ttsParaIdx: number | null;
  ttsInteractive?: boolean;
  jumpRequest: TextJumpRequest | null;
  scrollerRef: React.MutableRefObject<HTMLDivElement | null>;
  onTtsSelectParagraph?: (chapterIndex: number, paraIndex: number, paragraphs: string[], title: string) => void;
  onActiveChapterChange: (
    chapterIndex: number,
    chapterTitle: string,
    inChapterRatio: number,
    content: string,
    triggerSave: boolean,
  ) => void;
  onTextSelection: (
    payload: {
      chapterIndex: number;
      chapterTitle: string;
      paraIndex: number | null;
      text: string;
      prefix: string;
      suffix: string;
      startOffset: number | null;
      endOffset: number | null;
      rect: DOMRect;
    } | null,
  ) => void;
}

const MAX_MOUNTED_CHAPTERS = 7;
const WINDOW_RADIUS = 3;
const MAX_CACHED_CHAPTERS = 32;

function splitParagraphs(text: string): string[] {
  if (!text) return [];
  return text
    .split(/\r?\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

function renderSegmentedSpan(
  text: string,
  covering: AnnotationItem[],
  isDark: boolean,
  accentColor: string,
  keyPrefix: string,
): React.ReactNode {
  if (covering.length === 0) return text;
  const highlights = covering.filter((c) => normalizeAnnotationStyle(c.style) === 'highlight');
  const decos = covering.filter((c) => normalizeAnnotationStyle(c.style) !== 'highlight');
  const idsAttr = covering.map((c) => c.id).join(' ');

  const bgImage =
    highlights.length > 0
      ? highlights
          .map((h) => {
            const rgba = hexToRgba(resolveAnnotationHexColor(h.color, accentColor), isDark ? 0.34 : 0.42);
            return `linear-gradient(${rgba}, ${rgba})`;
          })
          .join(', ')
      : undefined;

  let inner: React.ReactNode = text;
  for (let i = decos.length - 1; i >= 0; i--) {
    const d = decos[i];
    const kind = normalizeAnnotationStyle(d.style);
    const hex = resolveAnnotationHexColor(d.color, accentColor);
    const cls = kind === 'underline' ? 'ma-ann-underline' : kind === 'wavy' ? 'ma-ann-wavy' : 'ma-ann-strike';
    inner = (
      <span key={`${keyPrefix}-d${i}`} className={cls} style={{ textDecorationColor: hex }}>
        {inner}
      </span>
    );
  }

  return (
    <span
      key={keyPrefix}
      data-ma-ann-wrap="1"
      data-annotation-ids={idsAttr}
      style={{
        backgroundImage: bgImage,
        borderRadius: bgImage ? '2px' : undefined,
        padding: bgImage ? '0 1px' : undefined,
        boxDecorationBreak: bgImage ? 'clone' : undefined,
      }}
    >
      {inner}
    </span>
  );
}

interface StreamChapterSectionProps {
  chapter: LoadedChapterData;
  isFirstMounted: boolean;
  style: ReaderStyleConfig;
  annotations: AnnotationItem[];
  isDark: boolean;
  accentColor: string;
  isTtsChapter: boolean;
  ttsParaIdx: number | null;
  ttsInteractive?: boolean;
  onTtsSelectParagraph?: (chapterIndex: number, paraIndex: number, paragraphs: string[], title: string) => void;
}

const StreamChapterSection: React.FC<StreamChapterSectionProps> = React.memo(
  ({
    chapter,
    isFirstMounted,
    style,
    annotations,
    isDark,
    accentColor,
    isTtsChapter,
    ttsParaIdx,
    ttsInteractive,
    onTtsSelectParagraph,
  }) => {
    const { paragraphOffsets, chapterIntervals } = useMemo(() => {
      const offsets: number[] = [];
      let cursor = 0;
      for (let i = 0; i < chapter.paragraphs.length; i++) {
        offsets.push(cursor);
        cursor += chapter.paragraphs[i].length + 1;
      }
      const fullPlain = chapter.paragraphs.join('\n');
      const ivs: ChapterAnnotationInterval[] = [];
      for (const ann of annotations) {
        if (ann.chapter_index !== chapter.index) continue;
        const located = locateAnnotationInText(fullPlain, ann);
        if (located) ivs.push({ annotation: ann, start: located.start, end: located.end });
      }
      return { paragraphOffsets: offsets, chapterIntervals: ivs };
    }, [annotations, chapter.index, chapter.paragraphs]);

    const renderAnnotated = (para: string, paraIdx: number) => {
      if (chapterIntervals.length === 0) return para;
      const paraStart = paragraphOffsets[paraIdx] ?? 0;
      const segments = segmentParagraphAnnotations(para, paraStart, chapterIntervals);
      if (segments.length === 1 && segments[0].annotations.length === 0) return para;
      return segments.map((seg, sIdx) =>
        seg.annotations.length === 0
          ? seg.text
          : renderSegmentedSpan(seg.text, seg.annotations, isDark, accentColor, `ch${chapter.index}-p${paraIdx}-s${sIdx}`),
      );
    };

    return (
      <section
        data-stream-chapter={chapter.index}
        data-chapter-title={chapter.title}
        className="relative"
      >
        {!isFirstMounted && (
          <div className="my-12 flex items-center gap-4 select-none opacity-80">
            <div className="h-px flex-1 bg-gradient-to-r from-transparent via-[var(--reader-accent-color)]/35 to-[var(--reader-accent-color)]/15" />
            <span className="font-mono-archive text-[10px] tracking-[0.24em] text-[var(--reader-accent-color)]">
              CHAPTER {String(chapter.index + 1).padStart(2, '0')}
            </span>
            <div className="h-px flex-1 bg-gradient-to-l from-transparent via-[var(--reader-accent-color)]/35 to-[var(--reader-accent-color)]/15" />
          </div>
        )}

        <div data-stream-chapter-body={chapter.index}>
          <h2
            data-chapter-heading="1"
            className="text-xl font-semibold mb-5 opacity-95 tracking-wide"
            style={{ color: accentColor }}
          >
            {chapter.title}
          </h2>

          {chapter.paragraphs.length === 0 ? (
            <p className="opacity-50 text-sm py-4">（本章暂无正文）</p>
          ) : (
            chapter.paragraphs.map((p, idx) => {
              const isTtsActive = isTtsChapter && ttsParaIdx === idx;
              return (
                <p
                  key={idx}
                  data-para-index={idx}
                  onClick={() => {
                    if (!ttsInteractive || !onTtsSelectParagraph) return;
                    const sel = window.getSelection()?.toString().trim();
                    if (sel) return;
                    onTtsSelectParagraph(chapter.index, idx, chapter.paragraphs, chapter.title);
                  }}
                  style={{
                    marginBottom: `${style.paragraphSpacing}px`,
                    textIndent: `${style.firstLineIndent}em`,
                  }}
                  className={`${isTtsActive ? 'ma-tts-active-para' : ''} ${
                    style.mouseLineHighlight ? 'hover:bg-[rgba(198,154,99,0.1)] transition-colors px-1 -mx-1 rounded-xs' : ''
                  }`}
                >
                  {renderAnnotated(p, idx)}
                </p>
              );
            })
          )}
        </div>
      </section>
    );
  },
);

export const TextContinuousStream: React.FC<TextContinuousStreamProps> = ({
  bookId,
  totalChapters,
  initialChapterIndex,
  initialRatio,
  initialContent,
  initialTitle,
  loadChapter,
  style,
  annotations,
  isDark,
  accentColor,
  activeChapterIndex,
  ttsActiveChapter,
  ttsParaIdx,
  ttsInteractive,
  jumpRequest,
  scrollerRef,
  onTtsSelectParagraph,
  onActiveChapterChange,
  onTextSelection,
}) => {
  const safeTotal = Math.max(1, totalChapters);
  const cacheRef = useRef<Map<number, LoadedChapterData>>(new Map());
  const inFlightRef = useRef<Map<number, Promise<LoadedChapterData | null>>>(new Map());
  const mountedRef = useRef(true);
  const sessionSeqRef = useRef(0);

  const [windowRange, setWindowRange] = useState<{ start: number; end: number }>(() => {
    const ch = Math.max(0, Math.min(safeTotal - 1, initialChapterIndex));
    return { start: ch, end: ch };
  });
  const [chaptersVersion, setChaptersVersion] = useState(0);
  const [loadingAbove, setLoadingAbove] = useState(false);
  const [loadingBelow, setLoadingBelow] = useState(false);

  const windowRangeRef = useRef(windowRange);
  windowRangeRef.current = windowRange;

  const anchorPendingRef = useRef<{ ch: number; prevTop: number } | null>(null);
  const initialRestoredRef = useRef(false);
  const seededInitialRef = useRef<string>('');
  const pendingScrollTargetRef = useRef<{
    chapterIndex: number;
    ratio?: number;
    edge?: 'start' | 'end' | 'ratio';
    highlightAnnotationId?: string;
    highlightExcerpt?: string;
    instant?: boolean;
  } | null>({
    chapterIndex: Math.max(0, Math.min(safeTotal - 1, initialChapterIndex)),
    ratio: initialRatio,
    edge: 'ratio',
    instant: true,
  });
  const lastReportedRef = useRef<{ ch: number; ratio: number }>({
    ch: Math.max(0, Math.min(safeTotal - 1, initialChapterIndex)),
    ratio: initialRatio,
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Seed initial chapter ONLY on first mount for this bookId so subsequent scroll updates never overwrite LRU
  useMemo(() => {
    if (seededInitialRef.current === bookId) return;
    seededInitialRef.current = bookId;
    const ch = Math.max(0, Math.min(safeTotal - 1, initialChapterIndex));
    if (initialContent !== undefined && !cacheRef.current.has(ch)) {
      cacheRef.current.set(ch, {
        index: ch,
        title: initialTitle || `第 ${ch + 1} 章`,
        content: initialContent,
        paragraphs: splitParagraphs(initialContent),
      });
    }
  }, [bookId, initialChapterIndex, initialContent, initialTitle, safeTotal]);

  // Reset cleanly on bookId change
  useEffect(() => {
    sessionSeqRef.current += 1;
    cacheRef.current.clear();
    inFlightRef.current.clear();
    initialRestoredRef.current = false;
    const ch = Math.max(0, Math.min(safeTotal - 1, initialChapterIndex));
    if (initialContent !== undefined) {
      cacheRef.current.set(ch, {
        index: ch,
        title: initialTitle || `第 ${ch + 1} 章`,
        content: initialContent,
        paragraphs: splitParagraphs(initialContent),
      });
    }
    setWindowRange({ start: ch, end: ch });
    setChaptersVersion((v) => v + 1);
  }, [bookId]); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchChapterCached = useCallback(
    async (index: number): Promise<LoadedChapterData | null> => {
      if (index < 0 || index >= safeTotal) return null;
      const existing = cacheRef.current.get(index);
      if (existing) {
        // Refresh LRU insertion order
        cacheRef.current.delete(index);
        cacheRef.current.set(index, existing);
        return existing;
      }
      const pending = inFlightRef.current.get(index);
      if (pending) return pending;

      const seqAtStart = sessionSeqRef.current;
      const promise = loadChapter(index)
        .then((res) => {
          if (!mountedRef.current || seqAtStart !== sessionSeqRef.current) return null;
          const entry: LoadedChapterData = {
            index,
            title: res.title || `第 ${index + 1} 章`,
            content: res.content || '',
            paragraphs: splitParagraphs(res.content || ''),
          };
          cacheRef.current.set(index, entry);
          if (cacheRef.current.size > MAX_CACHED_CHAPTERS) {
            for (const oldKey of cacheRef.current.keys()) {
              if (oldKey < windowRangeRef.current.start - 2 || oldKey > windowRangeRef.current.end + 2) {
                cacheRef.current.delete(oldKey);
                if (cacheRef.current.size <= MAX_CACHED_CHAPTERS) break;
              }
            }
          }
          return entry;
        })
        .catch(() => null)
        .finally(() => {
          inFlightRef.current.delete(index);
        });

      inFlightRef.current.set(index, promise);
      return promise;
    },
    [loadChapter, safeTotal],
  );

  const captureTopAnchor = useCallback(
    (anchorChapterIdx: number) => {
      const scroller = scrollerRef.current;
      if (!scroller) return;
      const el = scroller.querySelector<HTMLElement>(`[data-stream-chapter="${anchorChapterIdx}"]`);
      if (el) {
        anchorPendingRef.current = {
          ch: anchorChapterIdx,
          prevTop: el.getBoundingClientRect().top,
        };
      }
    },
    [scrollerRef],
  );

  // Synchronous scrollTop compensation BEFORE browser paints newly prepended/trimmed above chapters
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const anchor = anchorPendingRef.current;
    if (!scroller || !anchor) return;
    anchorPendingRef.current = null;
    const el = scroller.querySelector<HTMLElement>(`[data-stream-chapter="${anchor.ch}"]`);
    if (!el) return;
    const delta = el.getBoundingClientRect().top - anchor.prevTop;
    if (Math.abs(delta) > 0.5) {
      scroller.scrollTop += delta;
    }
  }, [chaptersVersion, scrollerRef, windowRange]);

  const loadingUpRef = useRef(false);
  const loadingDownRef = useRef(false);

  const expandDown = useCallback(async () => {
    const { end } = windowRangeRef.current;
    if (loadingDownRef.current || end >= safeTotal - 1) return;
    const nextIdx = end + 1;
    loadingDownRef.current = true;
    setLoadingBelow(true);
    try {
      const loaded = await fetchChapterCached(nextIdx);
      if (!loaded || !mountedRef.current) return;
      setWindowRange((prev) => {
        if (nextIdx !== prev.end + 1) return prev;
        let nextStart = prev.start;
        if (nextIdx - nextStart + 1 > MAX_MOUNTED_CHAPTERS) {
          const trimTo = nextStart + 1;
          captureTopAnchor(trimTo);
          nextStart = trimTo;
        }
        return { start: nextStart, end: nextIdx };
      });
      setChaptersVersion((v) => v + 1);
    } finally {
      loadingDownRef.current = false;
      if (mountedRef.current) setLoadingBelow(false);
    }
  }, [captureTopAnchor, fetchChapterCached, safeTotal]);

  const expandUp = useCallback(async () => {
    const { start } = windowRangeRef.current;
    if (loadingUpRef.current || start <= 0) return;
    const prevIdx = start - 1;
    loadingUpRef.current = true;
    setLoadingAbove(true);
    try {
      const loaded = await fetchChapterCached(prevIdx);
      if (!loaded || !mountedRef.current) return;
      // Anchor on current top chapter so prepending prevIdx shifts scrollTop cleanly with 0 visual jump
      captureTopAnchor(start);
      setWindowRange((prev) => {
        if (prevIdx !== prev.start - 1) return prev;
        let nextEnd = prev.end;
        if (nextEnd - prevIdx + 1 > MAX_MOUNTED_CHAPTERS) {
          nextEnd = prevIdx + MAX_MOUNTED_CHAPTERS - 1;
        }
        return { start: prevIdx, end: nextEnd };
      });
      setChaptersVersion((v) => v + 1);
    } finally {
      loadingUpRef.current = false;
      if (mountedRef.current) setLoadingAbove(false);
    }
  }, [captureTopAnchor, fetchChapterCached]);

  // Execute pending scroll restore or TOC/seek/bookmark/annotation jump once target chapter is mounted
  useEffect(() => {
    const pending = pendingScrollTargetRef.current;
    const scroller = scrollerRef.current;
    if (!pending || !scroller) return;

    const targetEl = scroller.querySelector<HTMLElement>(`[data-stream-chapter="${pending.chapterIndex}"]`);
    if (!targetEl) return;

    pendingScrollTargetRef.current = null;
    initialRestoredRef.current = true;

    const loaded = cacheRef.current.get(pending.chapterIndex);
    const chTitle = loaded?.title || `第 ${pending.chapterIndex + 1} 章`;
    const chContent = loaded?.content || '';

    requestAnimationFrame(() => {
      if (!mountedRef.current || !scrollerRef.current) return;

      if (pending.highlightAnnotationId || pending.highlightExcerpt) {
        let matched: HTMLElement[] = [];
        if (pending.highlightAnnotationId) {
          matched = Array.from(
            targetEl.querySelectorAll<HTMLElement>(`[data-annotation-ids~="${pending.highlightAnnotationId}"]`),
          );
        } else if (pending.highlightExcerpt) {
          const hitP = Array.from(targetEl.querySelectorAll<HTMLElement>('p')).find((node) =>
            node.textContent?.includes(pending.highlightExcerpt!.slice(0, 24)),
          );
          if (hitP) matched = [hitP];
        }
        if (matched[0]) {
          matched[0].scrollIntoView({ block: 'center', behavior: pending.instant ? 'auto' : 'smooth' });
          matched.forEach((node) => {
            node.classList.remove('ma-annotation-flash');
            void node.offsetWidth;
            node.classList.add('ma-annotation-flash');
          });
          window.setTimeout(() => {
            matched.forEach((node) => node.classList.remove('ma-annotation-flash'));
          }, 1650);
          return;
        }
      }

      const secTop = targetEl.offsetTop;
      const secH = Math.max(1, targetEl.offsetHeight);
      const maxInside = Math.max(0, secH - scroller.clientHeight * 0.45);
      const targetRatio = pending.edge === 'end' ? 0.92 : clampNum(pending.ratio ?? 0, 0, 1);
      const top = Math.max(0, secTop + targetRatio * maxInside - (pending.ratio ? 16 : 0));
      scroller.scrollTo({ top, behavior: pending.instant ? 'auto' : 'smooth' });

      lastReportedRef.current = { ch: pending.chapterIndex, ratio: targetRatio };
      onActiveChapterChange(pending.chapterIndex, chTitle, targetRatio, chContent, false);

      // Proactively pre-mount neighbors so short chapters always fill the viewport cleanly
      const wr = windowRangeRef.current;
      if (wr.end < safeTotal - 1 && scroller.scrollHeight - (scroller.scrollTop + scroller.clientHeight) < scroller.clientHeight * 1.5) {
        void expandDown();
      }
      if (wr.start > 0 && scroller.scrollTop < scroller.clientHeight * 1.5) {
        void expandUp();
      }
    });
  }, [chaptersVersion, expandDown, expandUp, onActiveChapterChange, safeTotal, scrollerRef, windowRange]);

  // Handle external jumps (TOC / progress seek / bookmarks / notes)
  const lastJumpSeqRef = useRef<number>(-1);
  useEffect(() => {
    if (!jumpRequest || jumpRequest.seq === lastJumpSeqRef.current) return;
    lastJumpSeqRef.current = jumpRequest.seq;

    const targetCh = Math.max(0, Math.min(safeTotal - 1, jumpRequest.chapterIndex));
    pendingScrollTargetRef.current = {
      chapterIndex: targetCh,
      ratio: jumpRequest.ratio,
      edge: jumpRequest.edge,
      highlightAnnotationId: jumpRequest.highlightAnnotationId,
      highlightExcerpt: jumpRequest.highlightExcerpt,
      instant: jumpRequest.instant ?? true,
    };

    const wr = windowRangeRef.current;
    if (targetCh >= wr.start && targetCh <= wr.end && cacheRef.current.has(targetCh)) {
      setChaptersVersion((v) => v + 1);
      return;
    }

    const seqAtJump = sessionSeqRef.current;
    void fetchChapterCached(targetCh).then((loaded) => {
      if (!loaded || !mountedRef.current || seqAtJump !== sessionSeqRef.current) return;
      anchorPendingRef.current = null;
      setWindowRange({
        start: Math.max(0, targetCh - 1),
        end: Math.min(safeTotal - 1, targetCh + 1),
      });
      setChaptersVersion((v) => v + 1);
      if (targetCh > 0) void fetchChapterCached(targetCh - 1);
      if (targetCh < safeTotal - 1) void fetchChapterCached(targetCh + 1);
    });
  }, [fetchChapterCached, jumpRequest, safeTotal]);

  // Initial neighbor pre-warm
  useEffect(() => {
    const wr = windowRangeRef.current;
    const ch = wr.start;
    let alive = true;
    const run = async () => {
      await fetchChapterCached(ch);
      if (!alive) return;
      setChaptersVersion((v) => v + 1);
      // After initial chapter is positioned, warm next chapter silently if short or near bottom
      if (ch + 1 < safeTotal) {
        await expandDown();
      }
    };
    void run();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookId]);

  // Real-time scroll tracking: compute active chapter + in-chapter ratio & trigger edge preload
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;

    let rafId: number | null = null;
    const measureAndSync = () => {
      rafId = null;
      if (!mountedRef.current || !scroller) return;

      const sections = Array.from(scroller.querySelectorAll<HTMLElement>('[data-stream-chapter]'));
      if (sections.length === 0) return;

      const scrollerRect = scroller.getBoundingClientRect();
      const readingY = scrollerRect.top + Math.min(180, scrollerRect.height * 0.28);

      let activeSection = sections[0];
      for (const sec of sections) {
        const rect = sec.getBoundingClientRect();
        if (rect.top <= readingY && rect.bottom >= readingY) {
          activeSection = sec;
          break;
        }
        if (rect.top <= readingY) {
          activeSection = sec;
        }
      }

      const activeCh = Number(activeSection.dataset.streamChapter || 0);
      const secRect = activeSection.getBoundingClientRect();
      const rawRatio = (readingY - secRect.top) / Math.max(1, secRect.height);
      const nearBottomEdge = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4 && activeCh >= safeTotal - 1;
      const inRatio = nearBottomEdge ? 1 : clampNum(rawRatio, 0, 1);

      if (
        activeCh !== lastReportedRef.current.ch ||
        Math.abs(inRatio - lastReportedRef.current.ratio) >= 0.008
      ) {
        lastReportedRef.current = { ch: activeCh, ratio: inRatio };
        const cached = cacheRef.current.get(activeCh);
        onActiveChapterChange(
          activeCh,
          cached?.title || activeSection.dataset.chapterTitle || `第 ${activeCh + 1} 章`,
          inRatio,
          cached?.content || '',
          initialRestoredRef.current,
        );
      }

      // Trigger sliding window expansion near edges (< 1.5 * viewportHeight)
      const distBottom = scroller.scrollHeight - (scroller.scrollTop + scroller.clientHeight);
      const distTop = scroller.scrollTop;
      const threshold = Math.max(600, scroller.clientHeight * 1.5);

      if (distBottom < threshold && windowRangeRef.current.end < safeTotal - 1) {
        void expandDown();
      }
      if (distTop < threshold && windowRangeRef.current.start > 0) {
        void expandUp();
      }

      // Trim far sections if mounted window exceeds radius
      const wr = windowRangeRef.current;
      if (wr.end - wr.start + 1 > MAX_MOUNTED_CHAPTERS) {
        const nextStart = Math.max(wr.start, activeCh - WINDOW_RADIUS);
        const nextEnd = Math.min(wr.end, activeCh + WINDOW_RADIUS);
        if (nextStart > wr.start || nextEnd < wr.end) {
          if (nextStart > wr.start) captureTopAnchor(nextStart);
          setWindowRange({ start: nextStart, end: nextEnd });
          setChaptersVersion((v) => v + 1);
        }
      }
    };

    const onScroll = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(measureAndSync);
    };

    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [captureTopAnchor, expandDown, expandUp, onActiveChapterChange, safeTotal, scrollerRef]);

  const mountedChapters = useMemo(() => {
    const list: LoadedChapterData[] = [];
    for (let idx = windowRange.start; idx <= windowRange.end; idx++) {
      const ch = cacheRef.current.get(idx);
      if (ch) list.push(ch);
    }
    return list;
  }, [windowRange, chaptersVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleMouseUp = () => {
    const sel = window.getSelection();
    const text = sel?.toString().trim() || '';
    if (!text || !sel || sel.rangeCount === 0) {
      onTextSelection(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    let node: Node | null = range.commonAncestorContainer;
    let bodyRoot: HTMLElement | null = null;
    while (node) {
      if (node instanceof HTMLElement && node.dataset.streamChapterBody !== undefined) {
        bodyRoot = node;
        break;
      }
      node = node.parentNode;
    }
    const chIdx = bodyRoot ? Number(bodyRoot.dataset.streamChapterBody || activeChapterIndex) : activeChapterIndex;
    const chMeta = cacheRef.current.get(chIdx);
    const startEl =
      range.startContainer instanceof HTMLElement
        ? range.startContainer
        : range.startContainer.parentElement;
    const paraEl = startEl?.closest<HTMLElement>('[data-para-index]');
    const paraIdx = paraEl ? Number(paraEl.dataset.paraIndex) : null;
    const ctx = bodyRoot
      ? extractSelectionContextFromDom(range, bodyRoot, 28)
      : { selectedText: text, prefix: '', suffix: '', startOffset: null, endOffset: null };

    onTextSelection({
      chapterIndex: chIdx,
      chapterTitle: chMeta?.title || `第 ${chIdx + 1} 章`,
      paraIndex: Number.isFinite(paraIdx) ? paraIdx : null,
      text: ctx.selectedText || text,
      prefix: ctx.prefix,
      suffix: ctx.suffix,
      startOffset: ctx.startOffset,
      endOffset: ctx.endOffset,
      rect,
    });
  };

  return (
    <div
      data-testid="txt-continuous-stream"
      onMouseUp={handleMouseUp}
      style={{
        maxWidth: `${style.maxWidth}px`,
        fontFamily: resolveFontCss(style.fontFamily),
        fontSize: `${style.fontSize}px`,
        fontWeight: style.fontWeight,
        lineHeight: style.lineHeight,
      }}
      className={`mx-auto pb-24 ${ttsInteractive ? 'ma-tts-interactive' : ''}`}
    >
      {windowRange.start > 0 && (
        <div className="pb-6 text-center text-[11px] font-mono-archive opacity-55">
          {loadingAbove ? '正在向上衔接上一章...' : `↑ 向上滚动加载第 ${windowRange.start} 章`}
        </div>
      )}

      {mountedChapters.map((ch, idx) => (
        <StreamChapterSection
          key={ch.index}
          chapter={ch}
          isFirstMounted={idx === 0 && windowRange.start === 0}
          style={style}
          annotations={annotations}
          isDark={isDark}
          accentColor={accentColor}
          isTtsChapter={(ttsActiveChapter ?? activeChapterIndex) === ch.index}
          ttsParaIdx={ttsParaIdx}
          ttsInteractive={ttsInteractive}
          onTtsSelectParagraph={onTtsSelectParagraph}
        />
      ))}

      {windowRange.end < safeTotal - 1 ? (
        <div className="pt-8 pb-4 text-center text-[11px] font-mono-archive opacity-60">
          {loadingBelow ? '正在预加载下一章...' : `↓ 继续下滑进入下一章（${windowRange.end + 2} / ${safeTotal}）`}
        </div>
      ) : (
        mountedChapters.length > 0 && (
          <div className="mt-12 pt-6 border-t border-[var(--reader-edge-border)] text-center text-xs font-mono-archive opacity-55">
            — 全书完 —
          </div>
        )
      )}
    </div>
  );
};
