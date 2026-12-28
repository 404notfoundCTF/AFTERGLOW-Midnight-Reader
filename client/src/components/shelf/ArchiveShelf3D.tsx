import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import { ArrowUpRight, ChevronLeft, ChevronRight, RotateCcw, Trash2, Volume2, VolumeX } from 'lucide-react';
import type { BookItem } from '../../types';
import { withPinTokenQuery } from '../../services/api';
import { getBookReadingStatus } from '../../utils/readingStatus';
import { diffBookIds } from '../../utils/bookshelfSync';
import { EmptyBookshelfScene } from './EmptyBookshelfScene';
import {
  getShelfAudioEngine,
  loadShelfAudioSettings,
  type ShelfAudioSettings,
} from '../../utils/shelfAudio';

interface ArchiveShelf3DProps {
  books: BookItem[];
  activeBookId: string | null;
  onActiveChange: (bookId: string) => void;
  onOpenBook: (book: BookItem, opts?: { restartFromStart?: boolean }) => void;
  onEditBook?: (book: BookItem) => void;
  onTrashBook?: (book: BookItem) => void;
  onOpenImport: () => void;
}

interface ExitingShelfBook {
  exitKey: string;
  book: BookItem;
  x: number;
  y: number;
  zIndex: number;
  displayOrder: string;
}

// Wenku8_Flutter ArchiveShelfGeometry oblique axonometric constants (calibrated for 768p–1080p desktop)
const DEPTH_X = 0.66;
const DEPTH_Y = -0.30;
const SPINE_W = 32;
const COVER_W = 200;
const BOOK_H = 264;
const PITCH = SPINE_W + 14; // 46px tight bank spacing
const RIGHT_OPEN_PX = 80;
// Center the whole shelf bank + extracted focus + right exposed cover optically around horizontal midpoint
const CENTER_SHIFT_X = -(RIGHT_OPEN_PX + COVER_W * DEPTH_X) / 2;

function mod(n: number, m: number): number {
  return ((n % m) + m) % m;
}

/** Smoothstep lift curve: w^2 * (3 - 2 * w) */
function smoothLift(w: number): number {
  return w * w * (3 - 2 * w);
}

/** Oblique pull curve: w * (1.24 - 0.24 * w) */
function pullCurve(w: number): number {
  return w * (1.24 - 0.24 * w);
}

/** Vertical rail curvature: d * 2.5 + d^2 * 0.45 */
function railArcY(dist: number): number {
  const d = Math.max(-7, Math.min(7, dist));
  return d * 2.5 + d * d * 0.45;
}

/** 非焦点真实书册的自然波浪起伏（非机械正弦，随聚焦抬升平滑消退至 0） */
function organicWaveY(slotIndex: number, lift: number): number {
  const wave = Math.sin(slotIndex * 0.95) * 6.5 + Math.cos(slotIndex * 0.45) * 3.5;
  return wave * (1 - lift);
}

function getEffectivePitch(n: number): number {
  return n === 2 ? 78 : n === 3 ? 62 : n <= 7 ? 52 : PITCH;
}

function computeSlotGeometry(
  slotIndex: number,
  virtualFloat: number,
  n: number,
  isCyclic: boolean,
  effectivePitch: number,
  baseSlot: number,
) {
  const dist = slotIndex - virtualFloat;
  const absDist = Math.abs(dist);
  const w = Math.max(0, 1 - absDist);
  const lift = smoothLift(w);
  const pull = COVER_W * 0.84 * pullCurve(w);
  const rightOpen = n > 1 && dist > 0 ? Math.min(1, dist) * RIGHT_OPEN_PX : 0;
  const localCenterShift = n === 1 ? -(COVER_W * DEPTH_X) / 2 : CENTER_SHIFT_X;
  const x = dist * effectivePitch + rightOpen - pull * DEPTH_X + localCenterShift;
  const y = railArcY(dist) + (n >= 3 ? organicWaveY(slotIndex, lift) : 0) - pull * DEPTH_Y - BOOK_H * 0.36 * lift;
  const isFocused = absDist < 0.45;
  const zIndex = isFocused ? 120 : 30 + (slotIndex - baseSlot);
  const opacity = isCyclic && absDist > 6.8 ? Math.max(0, 1 - (absDist - 6.8) * 1.1) : 1;
  return { x, y, zIndex, opacity, isFocused };
}

export const ArchiveShelf3D: React.FC<ArchiveShelf3DProps> = ({
  books,
  activeBookId,
  onActiveChange,
  onOpenBook,
  onEditBook,
  onTrashBook,
  onOpenImport,
}) => {
  const reducedMotion = useReducedMotion();
  const n = books.length;

  const [virtualFloat, setVirtualFloat] = useState(0);
  const floatRef = useRef(0);
  const targetRef = useRef(0);
  const velRef = useRef(0);
  const draggingRef = useRef(false);
  const dragMovedRef = useRef(false);
  const pointerIdRef = useRef<number | null>(null);
  const lastXRef = useRef(0);
  const lastTimeRef = useRef(0);
  const rafRef = useRef<number | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const wheelSnapTimerRef = useRef<number | null>(null);
  const userMotionActiveRef = useRef(false);
  const lastAudioSlotRef = useRef(0);
  const prevCountRef = useRef<number>(n);

  // Incremental ID-based reconciliation state for instant zero-refresh shelf updates
  const prevBooksRef = useRef<BookItem[]>(books);
  const [enteringIds, setEnteringIds] = useState<Set<string>>(() => new Set());
  const [exitingBooks, setExitingBooks] = useState<ExitingShelfBook[]>([]);
  const [isReflowing, setIsReflowing] = useState(false);
  const reflowTimerRef = useRef<number | null>(null);

  const [exitingEmpty, setExitingEmpty] = useState(false);
  const [enteringEmpty, setEnteringEmpty] = useState(false);
  const [enteringFromEmpty, setEnteringFromEmpty] = useState(false);
  const [stageScale, setStageScale] = useState(1);

  const isCyclic = n >= 8;
  const effectivePitch = getEffectivePitch(n);

  const stopAnimation = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  // 0 <-> 1 临界热切换：共享同一 React 节点位置，避免重建/泄漏 Three.js WebGLRenderer
  useEffect(() => {
    const prev = prevCountRef.current;
    prevCountRef.current = n;
    if (prev === 0 && n > 0) {
      setEnteringEmpty(false);
      if (!reducedMotion) {
        setExitingEmpty(true);
        setEnteringFromEmpty(true);
        const raf = requestAnimationFrame(() => setEnteringFromEmpty(false));
        const t = window.setTimeout(() => setExitingEmpty(false), 520);
        return () => {
          cancelAnimationFrame(raf);
          window.clearTimeout(t);
        };
      }
      setExitingEmpty(false);
      setEnteringFromEmpty(false);
      return undefined;
    }
    if (prev > 0 && n === 0) {
      stopAnimation();
      setExitingEmpty(false);
      setEnteringFromEmpty(false);
      if (!reducedMotion) {
        setEnteringEmpty(true);
        const raf = requestAnimationFrame(() => setEnteringEmpty(false));
        return () => cancelAnimationFrame(raf);
      }
      setEnteringEmpty(false);
    }
    return undefined;
  }, [n, reducedMotion, stopAnimation]);

  // Incremental diff reconciler: tracks addedIds, removedIds (exiting ghost-free animation), and retained reflow
  useEffect(() => {
    const prevBooks = prevBooksRef.current;
    const prevIds = prevBooks.map((b) => b.id);
    const { addedIds, removedIds } = diffBookIds(prevIds, books);
    prevBooksRef.current = books;

    if (addedIds.length === 0 && removedIds.length === 0) return;

    const cleanupTimers: number[] = [];

    if (!reducedMotion) {
      setIsReflowing(true);
      if (reflowTimerRef.current) window.clearTimeout(reflowTimerRef.current);
      reflowTimerRef.current = window.setTimeout(() => setIsReflowing(false), 360);
    }

    if (addedIds.length > 0 && prevBooks.length > 0 && !reducedMotion) {
      const addedSet = new Set(addedIds);
      setEnteringIds((prev) => {
        const next = new Set(prev);
        for (const id of addedIds) next.add(id);
        return next;
      });
      const tEnter = window.setTimeout(() => {
        setEnteringIds((prev) => {
          const next = new Set(prev);
          for (const id of addedSet) next.delete(id);
          return next;
        });
      }, 390);
      cleanupTimers.push(tEnter);
    }

    if (removedIds.length > 0 && !reducedMotion) {
      const prevN = prevBooks.length;
      const prevCyclic = prevN >= 8;
      const prevPitch = getEffectivePitch(prevN);
      const prevFloat = floatRef.current;
      const prevBase = prevCyclic ? Math.round(prevFloat) : 0;

      const batchKeys: string[] = [];
      const newExiting: ExitingShelfBook[] = [];

      for (const removedId of removedIds) {
        const idx = prevBooks.findIndex((b) => b.id === removedId);
        if (idx < 0) continue;
        const removedBook = prevBooks[idx];

        let renderSlot = idx;
        if (prevCyclic) {
          // Pick copy closest to current viewport center so exit animation fires at exact visual slot
          const k = Math.round((prevBase - idx) / prevN);
          renderSlot = idx + k * prevN;
        }
        const geom = computeSlotGeometry(renderSlot, prevFloat, prevN, prevCyclic, prevPitch, prevBase);
        const exitKey = `${removedId}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        batchKeys.push(exitKey);
        newExiting.push({
          exitKey,
          book: removedBook,
          x: geom.x,
          y: geom.y,
          zIndex: Math.max(geom.zIndex, 130),
          displayOrder: String(idx + 1).padStart(2, '0'),
        });
      }

      if (newExiting.length > 0) {
        setExitingBooks((prev) => [...prev.slice(-6), ...newExiting]);
        const keySet = new Set(batchKeys);
        const tExit = window.setTimeout(() => {
          setExitingBooks((prev) => prev.filter((item) => !keySet.has(item.exitKey)));
        }, 310);
        cleanupTimers.push(tExit);
      }
    } else if (removedIds.length > 0) {
      setExitingBooks([]);
    }

    return () => {
      for (const t of cleanupTimers) window.clearTimeout(t);
    };
  }, [books, reducedMotion]);

  // 响应式缩放：确保笔记本/平板/手机宽度下焦点与波浪两翼清晰不被裁切
  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const w = el.clientWidth || 1080;
      const next = Math.max(0.48, Math.min(1.0, w / 980));
      setStageScale(next);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [n]);

  const [audioSettings, setAudioSettings] = useState<ShelfAudioSettings>(() => loadShelfAudioSettings());
  const [audioPanelOpen, setAudioPanelOpen] = useState(false);
  const audioControlRef = useRef<HTMLDivElement | null>(null);

  const updateAudioSettings = useCallback((patch: Partial<ShelfAudioSettings>) => {
    setAudioSettings((prev) => {
      const next = getShelfAudioEngine().updateSettings({ ...prev, ...patch });
      return next;
    });
  }, []);

  const maybePlaySlideSound = useCallback((slotVal: number, speedFactor = 1) => {
    if (!userMotionActiveRef.current) return;
    if (Math.abs(slotVal - lastAudioSlotRef.current) >= 0.45) {
      lastAudioSlotRef.current = slotVal;
      getShelfAudioEngine().playBookSlide(speedFactor);
    }
  }, []);

  useEffect(() => {
    if (!audioPanelOpen) return;
    const onOutside = (e: PointerEvent) => {
      if (audioControlRef.current && !audioControlRef.current.contains(e.target as Node)) {
        setAudioPanelOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAudioPanelOpen(false);
    };
    window.addEventListener('pointerdown', onOutside);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onOutside);
      window.removeEventListener('keydown', onKey);
    };
  }, [audioPanelOpen]);

  const clampSlot = useCallback(
    (val: number) => {
      if (!Number.isFinite(val) || n <= 1) return 0;
      return isCyclic ? val : Math.max(0, Math.min(n - 1, val));
    },
    [isCyclic, n],
  );

  // 数量减少或切换为少量书模式时，将浮标钳制回有效区间
  useEffect(() => {
    if (n === 0) {
      floatRef.current = 0;
      targetRef.current = 0;
      velRef.current = 0;
      setVirtualFloat(0);
      return;
    }
    if (!isCyclic) {
      const clamped = clampSlot(floatRef.current);
      if (clamped !== floatRef.current) {
        floatRef.current = clamped;
        targetRef.current = Math.round(clamped);
        velRef.current = 0;
        setVirtualFloat(clamped);
      }
    }
  }, [clampSlot, isCyclic, n]);

  const notifyFocusIfNeeded = useCallback(
    (slotVal: number) => {
      if (n <= 0) return;
      const idx = isCyclic ? mod(Math.round(slotVal), n) : Math.max(0, Math.min(n - 1, Math.round(slotVal)));
      const bookId = books[idx]?.id;
      if (bookId && bookId !== activeBookId) {
        onActiveChange(bookId);
      }
    },
    [activeBookId, books, isCyclic, n, onActiveChange],
  );

  // Unified critically-damped 60fps spring (omega = 12.5, zeta = 1) toward targetRef
  const animateToTarget = useCallback(
    (rawTarget: number, initialVelocity?: number, fromUserInteraction = false) => {
      const nextTarget = clampSlot(rawTarget);
      targetRef.current = nextTarget;
      if (initialVelocity !== undefined) velRef.current = initialVelocity;
      if (fromUserInteraction) {
        userMotionActiveRef.current = true;
      }

      if (reducedMotion || n <= 1) {
        stopAnimation();
        floatRef.current = nextTarget;
        velRef.current = 0;
        setVirtualFloat(nextTarget);
        if (fromUserInteraction) {
          maybePlaySlideSound(nextTarget, 1);
          userMotionActiveRef.current = false;
        }
        lastAudioSlotRef.current = nextTarget;
        notifyFocusIfNeeded(nextTarget);
        return;
      }

      if (rafRef.current !== null) return; // existing spring loop will smoothly track updated targetRef

      let prevTime = performance.now();
      const omega = 12.5;

      const step = (now: number) => {
        const dt = Math.min(0.035, Math.max(0.001, (now - prevTime) / 1000));
        prevTime = now;

        const cur = floatRef.current;
        const target = targetRef.current;
        const diff = target - cur;
        const accel = omega * omega * diff - 2 * omega * velRef.current;
        velRef.current += accel * dt;
        const next = cur + velRef.current * dt;

        if (Math.abs(target - next) < 0.002 && Math.abs(velRef.current) < 0.015) {
          floatRef.current = target;
          velRef.current = 0;
          setVirtualFloat(target);
          maybePlaySlideSound(target, 0.9);
          userMotionActiveRef.current = false;
          lastAudioSlotRef.current = target;
          notifyFocusIfNeeded(target);
          rafRef.current = null;
          return;
        }

        floatRef.current = next;
        maybePlaySlideSound(next, 0.8 + Math.min(0.55, Math.abs(velRef.current) * 0.08));
        setVirtualFloat(next);
        rafRef.current = requestAnimationFrame(step);
      };

      rafRef.current = requestAnimationFrame(step);
    },
    [clampSlot, maybePlaySlideSound, n, notifyFocusIfNeeded, reducedMotion, stopAnimation],
  );

  // Sync external activeBookId changes (initial load, import focus, restore focus, or deletion neighbor focus)
  useEffect(() => {
    if (n === 0) return;
    if (activeBookId) {
      const targetMod = books.findIndex((b) => b.id === activeBookId);
      if (targetMod >= 0) {
        const curSlot = Math.round(targetRef.current);
        const curBookIdx = isCyclic ? mod(curSlot, n) : Math.max(0, Math.min(n - 1, curSlot));
        if (curBookIdx !== targetMod) {
          let next = targetMod;
          if (isCyclic) {
            let delta = targetMod - curBookIdx;
            if (delta > n / 2) delta -= n;
            if (delta < -n / 2) delta += n;
            next = curSlot + delta;
          }
          userMotionActiveRef.current = false;
          lastAudioSlotRef.current = floatRef.current;
          animateToTarget(next, undefined, false);
        }
      } else {
        onActiveChange(books[0].id);
      }
    } else {
      onActiveChange(books[0].id);
    }
  }, [activeBookId, animateToTarget, books, isCyclic, n, onActiveChange]);

  const stepBy = useCallback(
    (delta: number) => {
      if (n <= 1 || delta === 0) return;
      const next = clampSlot(Math.round(targetRef.current) + delta);
      if (next === Math.round(targetRef.current)) return;
      userMotionActiveRef.current = true;
      lastAudioSlotRef.current = floatRef.current;
      getShelfAudioEngine().playBookSlide(1);
      lastAudioSlotRef.current = next;
      animateToTarget(next, undefined, true);
    },
    [animateToTarget, clampSlot, n],
  );

  useEffect(() => {
    return () => {
      stopAnimation();
      if (wheelSnapTimerRef.current) window.clearTimeout(wheelSnapTimerRef.current);
      if (reflowTimerRef.current) window.clearTimeout(reflowTimerRef.current);
    };
  }, [stopAnimation]);

  // Non-passive native wheel listener: converts vertical/horizontal wheel cleanly into smooth horizontal wave scroll
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      if (n <= 1) return;
      const raw = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (Math.abs(raw) < 0.5) return;

      e.preventDefault();
      e.stopPropagation();

      let deltaPx = raw;
      if (e.deltaMode === 1) deltaPx *= 32;
      else if (e.deltaMode === 2) deltaPx *= 400;

      const clampedStep = Math.max(-1.6, Math.min(1.6, deltaPx / 100));
      const nextContinuous = targetRef.current + clampedStep;
      animateToTarget(nextContinuous, undefined, true);

      if (wheelSnapTimerRef.current) window.clearTimeout(wheelSnapTimerRef.current);
      wheelSnapTimerRef.current = window.setTimeout(() => {
        animateToTarget(Math.round(targetRef.current), undefined, true);
      }, 130);
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [animateToTarget, n]);

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        stepBy(-1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepBy(1);
      } else if (e.key === 'Enter' && n > 0) {
        const activeModal = document.querySelector('[data-modal-open="true"]');
        if (activeModal) return;
        e.preventDefault();
        const idx = isCyclic ? mod(Math.round(targetRef.current), n) : Math.max(0, Math.min(n - 1, Math.round(targetRef.current)));
        const focused = books[idx];
        if (focused) {
          const st = getBookReadingStatus(focused);
          onOpenBook(focused, { restartFromStart: st.restartFromStart });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [books, isCyclic, n, onOpenBook, stepBy]);

  const handlePointerDown = (e: React.PointerEvent) => {
    if (n <= 1 || e.button !== 0) return;
    stopAnimation();
    draggingRef.current = true;
    dragMovedRef.current = false;
    pointerIdRef.current = e.pointerId;
    lastXRef.current = e.clientX;
    lastTimeRef.current = performance.now();
    velRef.current = 0;
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!draggingRef.current) return;
    const dx = e.clientX - lastXRef.current;
    if (!dragMovedRef.current && Math.abs(dx) > 6) {
      dragMovedRef.current = true;
      if (pointerIdRef.current !== null) {
        try {
          (e.currentTarget as HTMLElement).setPointerCapture(pointerIdRef.current);
        } catch {
          /* ignore */
        }
      }
    }
    if (!dragMovedRef.current) return;
    userMotionActiveRef.current = true;
    const now = performance.now();
    const dt = Math.max(0.008, (now - lastTimeRef.current) / 1000);
    const slotDelta = -dx / 56;
    velRef.current = slotDelta / dt;
    const next = clampSlot(floatRef.current + slotDelta);
    floatRef.current = next;
    targetRef.current = next;
    maybePlaySlideSound(next, 0.8 + Math.min(0.55, Math.abs(velRef.current) * 0.08));
    setVirtualFloat(next);
    lastXRef.current = e.clientX;
    lastTimeRef.current = now;
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (pointerIdRef.current !== null) {
      try {
        if ((e.currentTarget as HTMLElement).hasPointerCapture(pointerIdRef.current)) {
          (e.currentTarget as HTMLElement).releasePointerCapture(pointerIdRef.current);
        }
      } catch {
        /* ignore */
      }
      pointerIdRef.current = null;
    }
    if (!dragMovedRef.current) return;
    const clampedVel = Math.max(-18, Math.min(18, velRef.current));
    const predicted = floatRef.current + (Math.abs(clampedVel) > 0.6 ? clampedVel / 4.4 : 0);
    animateToTarget(Math.round(clampSlot(predicted)), clampedVel, true);
  };

  const safeFloat = Number.isFinite(virtualFloat) ? virtualFloat : 0;
  const focusedIdx = n > 0 ? (isCyclic ? mod(Math.round(safeFloat), n) : Math.max(0, Math.min(n - 1, Math.round(safeFloat)))) : 0;
  const focusedBook = n > 0 ? (books[focusedIdx] ?? null) : null;
  const focusedReadingState = useMemo(() => (focusedBook ? getBookReadingStatus(focusedBook) : null), [focusedBook]);

  const baseSlot = isCyclic ? Math.round(safeFloat) : 0;

  // 0本：空数组；1~7本：严格仅渲染真实 0..n-1 册；8+本：无限循环波浪 [-8..8]
  const visibleSlots = useMemo(() => {
    if (n === 0) return [];
    if (!isCyclic) return Array.from({ length: n }, (_, i) => i);
    return [-8, -7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 8].map((rel) => baseSlot + rel);
  }, [baseSlot, isCyclic, n]);

  const shouldTransitionSlots = isReflowing && !draggingRef.current && rafRef.current === null;

  return (
    <div className="relative select-none isolate z-0">
      {/* Slot 0: Three.js 等轴测空书架雕塑，始终稳定挂载于固定树位置，避免 0 <-> 1 重复创建/黑屏 */}
      {(n === 0 || exitingEmpty) && (
        <div
          className={
            n > 0 && exitingEmpty
              ? 'absolute inset-0 z-[150] pointer-events-none'
              : 'relative z-10'
          }
        >
          <EmptyBookshelfScene onOpenImport={onOpenImport} exiting={exitingEmpty} entering={enteringEmpty} />
        </div>
      )}

      {/* Slot 1: 真实藏书 3D 书架舞台（当 1 -> 0 删空最后一本时保留退场动效 300ms） */}
      {(n > 0 || exitingBooks.length > 0) && (
        <div
          className={
            n === 0 && exitingBooks.length > 0
              ? 'pointer-events-none absolute inset-0 z-[145]'
              : 'relative z-0'
          }
        >
          {/* Subtle architectural crosshair markers + Shelf Audio Control */}
          {n > 0 && (
            <div className="pointer-events-none absolute inset-x-0 top-0 z-[140] flex items-start justify-between px-4 pt-3">
              <span className="text-[10px] font-mono-archive text-[var(--gold-primary)]/25">+ 01 / STAGE</span>

              <div className="flex items-center gap-3 pointer-events-auto" ref={audioControlRef}>
                <span className="hidden sm:inline pointer-events-none text-[10px] font-mono-archive text-[var(--gold-primary)]/25">
                  AXONOMETRIC 0.66:-0.30 · RIGHT-CLICK TO EDIT
                </span>

                <div className="relative" onPointerDown={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={() => setAudioPanelOpen((v) => !v)}
                    aria-label="书架滑动音效设置"
                    aria-expanded={audioPanelOpen}
                    title={
                      audioSettings.enabled && audioSettings.volume > 0
                        ? `书架滑动音效：开启 (${audioSettings.volume}%)`
                        : '书架滑动音效：静音'
                    }
                    className={`inline-flex items-center gap-1.5 px-2 py-1 border text-[11px] font-mono-archive transition-colors cursor-pointer ${
                      audioSettings.enabled && audioSettings.volume > 0
                        ? 'border-[var(--gold-primary)]/40 bg-[#141314]/90 text-[var(--gold-primary)] hover:border-[var(--gold-highlight)]'
                        : 'border-[var(--border-subtle)] bg-[#141314]/85 text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {audioSettings.enabled && audioSettings.volume > 0 ? (
                      <Volume2 className="w-3.5 h-3.5" />
                    ) : (
                      <VolumeX className="w-3.5 h-3.5" />
                    )}
                    <span>{audioSettings.enabled && audioSettings.volume > 0 ? `${audioSettings.volume}%` : 'OFF'}</span>
                  </button>

                  {audioPanelOpen && (
                    <div
                      data-shelf-audio-panel="true"
                      className="absolute right-0 top-9 z-40 w-56 bg-[#121213] border border-[var(--gold-primary)]/35 p-3 shadow-2xl space-y-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[var(--text-primary)] font-medium">书架滑动音效</span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={audioSettings.enabled}
                          onClick={() => {
                            const nextEnabled = !audioSettings.enabled;
                            updateAudioSettings({ enabled: nextEnabled });
                            if (nextEnabled) {
                              getShelfAudioEngine().playBookSlide(1);
                            }
                          }}
                          className={`px-2 py-0.5 border text-[11px] cursor-pointer transition-colors ${
                            audioSettings.enabled
                              ? 'bg-[var(--gold-primary)] text-[#0B0B0C] border-[var(--gold-primary)] font-medium'
                              : 'bg-[#181717] text-[var(--text-secondary)] border-[var(--border-subtle)]'
                          }`}
                        >
                          {audioSettings.enabled ? '开启' : '关闭'}
                        </button>
                      </div>

                      <div className={audioSettings.enabled ? '' : 'opacity-45'}>
                        <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)] mb-1">
                          <span>音量</span>
                          <span className="font-mono-archive text-[var(--gold-primary)]">{audioSettings.volume}%</span>
                        </div>
                        <input
                          type="range"
                          aria-label="书架滑动音效音量"
                          min={0}
                          max={100}
                          step={2}
                          value={audioSettings.volume}
                          onChange={(e) => updateAudioSettings({ volume: Number(e.target.value), enabled: true })}
                          className="w-full accent-[var(--gold-primary)] cursor-pointer"
                        />
                        <div className="flex items-center justify-between text-[9px] font-mono-archive text-[var(--text-secondary)]/70 mt-1">
                          <span>轻声</span>
                          <span>适中</span>
                          <span>清晰</span>
                        </div>
                      </div>

                      <p className="text-[10px] leading-relaxed text-[var(--text-secondary)] border-t border-[var(--border-subtle)] pt-1.5">
                        仅在横向滑动、按键或拖拽书架发生实际位移时触发。
                      </p>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Oblique Axonometric 3D Shelf Stage */}
          <div
            ref={stageRef}
            data-testid="real-bookshelf-stage"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className={`relative h-[410px] sm:h-[425px] xl:h-[465px] w-full overflow-x-hidden overflow-y-visible cursor-grab active:cursor-grabbing touch-pan-y overscroll-contain transition-all duration-500 ease-out ${
              enteringFromEmpty ? 'opacity-0 translate-y-3' : 'opacity-100 translate-y-0'
            }`}
          >
            <div
              className="absolute inset-0"
              style={{
                left: '50%',
                top: '132px',
                transform: `scale(${stageScale.toFixed(3)})`,
                transformOrigin: '0 80px',
              }}
            >
              {/* Active Book Meshes (strictly keyed by book.id + wrap cycle so retained covers never reload) */}
              {visibleSlots.map((slotIndex) => {
                const bookIndex = isCyclic ? mod(slotIndex, n) : slotIndex;
                const book = books[bookIndex];
                if (!book) return null;

                const { x, y, zIndex, opacity, isFocused } = computeSlotGeometry(
                  slotIndex,
                  safeFloat,
                  n,
                  isCyclic,
                  effectivePitch,
                  baseSlot,
                );
                const displayOrder = String(bookIndex + 1).padStart(2, '0');
                const bookReadState = getBookReadingStatus(book);
                const cycle = isCyclic ? Math.floor(slotIndex / n) : 0;
                const stableKey = cycle === 0 ? book.id : `${book.id}__c${cycle}`;
                const isEntering = enteringIds.has(book.id);

                return (
                  <div
                    key={stableKey}
                    data-book-id={book.id}
                    data-testid={cycle === 0 ? `shelf-book-${book.id}` : undefined}
                    role="button"
                    tabIndex={isFocused ? 0 : -1}
                    aria-label={`${book.title} (${book.archive_no})`}
                    onClick={() => {
                      if (dragMovedRef.current) return;
                      if (isFocused) {
                        onOpenBook(book, { restartFromStart: bookReadState.restartFromStart });
                      } else {
                        animateToTarget(slotIndex, undefined, true);
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      onEditBook?.(book);
                    }}
                    style={{
                      position: 'absolute',
                      left: `-${SPINE_W / 2}px`,
                      top: 0,
                      width: `${SPINE_W + COVER_W * DEPTH_X}px`,
                      height: `${BOOK_H}px`,
                      transform: `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`,
                      opacity,
                      zIndex,
                      willChange: 'transform',
                      transition: shouldTransitionSlots
                        ? 'transform 320ms cubic-bezier(0.22, 1, 0.36, 1), opacity 260ms ease'
                        : undefined,
                    }}
                    className="group cursor-pointer focus:outline-none"
                  >
                    <div className={`relative w-full h-full ${isEntering ? 'ma-shelf-book-enter' : ''}`}>
                      {/* Soft Oblique Ground Shadow */}
                      <div
                        style={{
                          left: '4px',
                          top: `${BOOK_H - 10}px`,
                          width: `${SPINE_W + COVER_W * DEPTH_X}px`,
                          height: '20px',
                          transform: 'skewX(-45deg)',
                          opacity: isFocused ? 0.55 : 0.35,
                        }}
                        className="pointer-events-none absolute bg-black/75 blur-md"
                      />

                      {/* 1. Upright Left Spine Face */}
                      <div
                        style={{
                          width: `${SPINE_W}px`,
                          height: `${BOOK_H}px`,
                          left: 0,
                          top: 0,
                        }}
                        className={`absolute flex flex-col items-center justify-between py-2.5 px-1 border transition-colors ${
                          isFocused
                            ? 'bg-[#1D1B1A] border-[var(--gold-highlight)]/75'
                            : 'bg-[#151414] border-[var(--gold-primary)]/35 group-hover:border-[var(--gold-highlight)]/65'
                        }`}
                      >
                        <span className="font-mono-archive text-[10px] text-[var(--gold-primary)] leading-none">
                          {displayOrder}
                        </span>

                        <div className="flex-1 flex items-center justify-center overflow-hidden my-2">
                          <span
                            className="vertical-spine-text text-[12px] tracking-[0.14em] text-[var(--text-primary)] font-medium max-h-[180px] overflow-hidden text-ellipsis"
                            style={{ textRendering: 'geometricPrecision' }}
                          >
                            {book.title}
                          </span>
                        </div>

                        <div className="w-3 h-3 rounded-full border border-[var(--gold-primary)]/70 flex items-center justify-center">
                          <div className="w-1 h-1 rounded-full bg-[var(--gold-primary)]/80" />
                        </div>
                      </div>

                      {/* 2. Oblique Front Cover Face */}
                      <div
                        style={{
                          position: 'absolute',
                          left: `${SPINE_W}px`,
                          top: 0,
                          width: `${COVER_W}px`,
                          height: `${BOOK_H}px`,
                          transformOrigin: '0 0',
                          transform: `matrix(${DEPTH_X}, ${DEPTH_Y}, 0, 1, 0, 0)`,
                        }}
                        className={`bg-[#141314] border transition-colors flex flex-col justify-between p-3 overflow-hidden ${
                          isFocused
                            ? 'border-[var(--gold-highlight)]/75 shadow-[12px_18px_36px_rgba(0,0,0,0.88)]'
                            : 'border-[var(--gold-primary)]/30 shadow-[6px_10px_24px_rgba(0,0,0,0.68)]'
                        }`}
                      >
                        <div className="flex items-center justify-between text-[11px] font-mono-archive text-[var(--gold-primary)]">
                          <span>NO.{displayOrder}</span>
                          <span className="uppercase text-[10px] text-[var(--text-secondary)]">{book.format}</span>
                        </div>

                        <div className="relative my-2 flex-1 bg-[#0B0B0C] border border-[var(--border-subtle)] overflow-hidden flex items-center justify-center">
                          <img
                            src={withPinTokenQuery(`/api/books/${book.id}/cover?v=${encodeURIComponent(book.updated_at)}`)}
                            alt={book.title}
                            loading="lazy"
                            draggable={false}
                            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                          />
                          {book.progress > 0 && (
                            <div className="absolute bottom-0 left-0 right-0 h-1 bg-black/75">
                              <div
                                className="h-full bg-[var(--gold-primary)]"
                                style={{ width: `${Math.min(100, book.progress)}%` }}
                              />
                            </div>
                          )}
                        </div>

                        <div>
                          <div className="text-[14px] font-medium text-[var(--text-primary)] truncate leading-snug">
                            {book.title}
                          </div>
                          <div className="flex items-center justify-between mt-1">
                            <span className="text-[11px] text-[var(--text-secondary)] truncate max-w-[100px]">
                              {book.author}
                            </span>
                            <span className="text-[11px] font-mono-archive text-[var(--gold-primary)]/90">
                              {book.archive_no}
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* 3. Oblique Top Paper Edge */}
                      <div
                        style={{
                          position: 'absolute',
                          left: 0,
                          top: 0,
                          width: `${SPINE_W}px`,
                          height: `${COVER_W}px`,
                          transformOrigin: '0 0',
                          transform: `matrix(1, 0, ${DEPTH_X}, ${DEPTH_Y}, 0, 0)`,
                          background: 'repeating-linear-gradient(90deg, #EFEAE0 0px, #EFEAE0 2px, #D7D0C3 3px)',
                        }}
                        className="pointer-events-none border border-[#9E9484]/50"
                      />
                    </div>
                  </div>
                );
              })}

              {/* Exiting Books (pointer-events stripped immediately; cleaned up strictly after 310ms) */}
              {exitingBooks.map((ex) => (
                <div
                  key={ex.exitKey}
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    left: `-${SPINE_W / 2}px`,
                    top: 0,
                    width: `${SPINE_W + COVER_W * DEPTH_X}px`,
                    height: `${BOOK_H}px`,
                    transform: `translate3d(${ex.x.toFixed(2)}px, ${ex.y.toFixed(2)}px, 0)`,
                    zIndex: ex.zIndex,
                  }}
                  className="pointer-events-none"
                >
                  <div className="relative w-full h-full ma-shelf-book-exit">
                    <div
                      style={{ width: `${SPINE_W}px`, height: `${BOOK_H}px`, left: 0, top: 0 }}
                      className="absolute flex flex-col items-center justify-between py-2.5 px-1 border bg-[#191716] border-[var(--gold-primary)]/45"
                    >
                      <span className="font-mono-archive text-[10px] text-[var(--gold-primary)] leading-none">
                        {ex.displayOrder}
                      </span>
                      <div className="flex-1 flex items-center justify-center overflow-hidden my-2">
                        <span className="vertical-spine-text text-[12px] tracking-[0.14em] text-[var(--text-primary)] font-medium max-h-[180px] overflow-hidden">
                          {ex.book.title}
                        </span>
                      </div>
                      <div className="w-3 h-3 rounded-full border border-[var(--gold-primary)]/50" />
                    </div>
                    <div
                      style={{
                        position: 'absolute',
                        left: `${SPINE_W}px`,
                        top: 0,
                        width: `${COVER_W}px`,
                        height: `${BOOK_H}px`,
                        transformOrigin: '0 0',
                        transform: `matrix(${DEPTH_X}, ${DEPTH_Y}, 0, 1, 0, 0)`,
                      }}
                      className="bg-[#141314] border border-[var(--gold-primary)]/40 flex flex-col justify-between p-3 overflow-hidden"
                    >
                      <div className="flex items-center justify-between text-[11px] font-mono-archive text-[var(--gold-primary)]">
                        <span>NO.{ex.displayOrder}</span>
                        <span className="uppercase text-[10px] text-[var(--text-secondary)]">{ex.book.format}</span>
                      </div>
                      <div className="relative my-2 flex-1 bg-[#0B0B0C] border border-[var(--border-subtle)] overflow-hidden" />
                      <div className="text-[14px] font-medium text-[var(--text-primary)] truncate">{ex.book.title}</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Bottom Info Bar */}
          {n > 0 && focusedBook && focusedReadingState && (
            <div className="mt-1 pt-3.5 border-t border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-3 flex-wrap">
                  <h2 data-testid="shelf-focused-title" className="text-xl font-semibold text-[var(--text-primary)] tracking-tight truncate">
                    {focusedBook.title}
                  </h2>
                  <span className="px-2 py-0.5 text-[10px] font-mono-archive uppercase border border-[var(--gold-primary)]/35 text-[var(--gold-primary)] bg-[var(--bg-secondary)]">
                    {focusedBook.format}
                  </span>
                  {focusedReadingState.status === 'completed' ? (
                    <span
                      data-testid="shelf-reading-status-badge"
                      className="px-2 py-0.5 text-[11px] font-mono-archive border border-[var(--gold-primary)]/45 bg-[var(--gold-primary)]/12 text-[var(--gold-highlight)]"
                    >
                      已读完{focusedReadingState.readCount > 1 ? ` · ${focusedReadingState.readCount}次` : ''}
                    </span>
                  ) : focusedReadingState.status === 'reading' ? (
                    <span
                      data-testid="shelf-reading-status-badge"
                      className="text-xs font-mono-archive text-[var(--gold-highlight)]"
                    >
                      {focusedReadingState.statusBadge}
                    </span>
                  ) : (
                    <span
                      data-testid="shelf-reading-status-badge"
                      className="text-xs font-mono-archive text-[var(--text-secondary)]"
                    >
                      {focusedReadingState.statusBadge}
                    </span>
                  )}
                </div>
                <p className="text-sm text-[var(--text-secondary)] mt-1 truncate">
                  {focusedBook.author}
                  {focusedBook.category_name ? ` · ${focusedBook.category_name}` : ''}
                  {focusedReadingState.hasStarted && focusedBook.chapter_title ? ` · ${focusedBook.chapter_title}` : ''}
                </p>
              </div>

              <div className="flex items-center gap-3 sm:gap-4 shrink-0">
                <span className="font-mono-archive text-xs text-[var(--gold-primary)]">{focusedBook.archive_no}</span>

                <div className="flex items-center gap-1.5 border border-[var(--border-subtle)] bg-[var(--bg-secondary)] px-2 py-1">
                  <button
                    type="button"
                    disabled={n <= 1}
                    onClick={() => stepBy(-1)}
                    aria-label="上一册"
                    className="p-1 text-[var(--text-secondary)] hover:text-[var(--gold-highlight)] disabled:opacity-35 disabled:cursor-default cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span data-testid="shelf-index-indicator" className="font-mono-archive text-xs text-[var(--text-primary)] px-1.5">
                    {String(focusedIdx + 1).padStart(2, '0')} / {String(n).padStart(2, '0')}
                  </span>
                  <button
                    type="button"
                    disabled={n <= 1}
                    onClick={() => stepBy(1)}
                    aria-label="下一册"
                    className="p-1 text-[var(--text-secondary)] hover:text-[var(--gold-highlight)] disabled:opacity-35 disabled:cursor-default cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                {onTrashBook && (
                  <button
                    type="button"
                    data-testid="shelf-trash-book-btn"
                    title="将当前藏书移入回收站"
                    aria-label="将当前藏书移入回收站"
                    onClick={() => onTrashBook(focusedBook)}
                    className="p-2 border border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-red-400 hover:border-red-500/45 transition-colors rounded-sm cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}

                <button
                  type="button"
                  data-testid="shelf-open-book-btn"
                  onClick={() => onOpenBook(focusedBook, { restartFromStart: focusedReadingState.restartFromStart })}
                  className="inline-flex items-center justify-center gap-1.5 min-w-[116px] px-4 py-2 bg-[var(--gold-primary)] text-[#0B0B0C] hover:bg-[var(--gold-highlight)] text-sm font-medium transition-colors rounded-sm cursor-pointer"
                >
                  <span>{focusedReadingState.actionLabel}</span>
                  {focusedReadingState.status === 'completed' ? (
                    <RotateCcw className="w-3.5 h-3.5" />
                  ) : (
                    <ArrowUpRight className="w-4 h-4" />
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
