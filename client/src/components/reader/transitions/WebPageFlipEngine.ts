import type { ReaderAnimationSettings } from '../../../types';
import { evaluateEasing, resolveDurationMs } from '../../../utils/pageTurnSettings';
import { DualPageFlipStage } from './DualPageFlipStage';
import {
  computeCornerHotZone,
  computeSinglePageCurl,
  curlFactorFromLevel,
  shadowFactorFromLevel,
  shouldCommitFlip,
} from './pageFlipGeometry';
import { syncMountedSnapshotScroll } from './snapshotCapture';
import type { ReadingLayoutMode, ThemePaperPalette, TransitionPerfSample, TurnDirection } from './types';

export interface WebPageFlipCallbacks {
  getSettings: () => ReaderAnimationSettings;
  getMode: () => ReadingLayoutMode;
  getPalette: () => ThemePaperPalette;
  canInteract: () => boolean;
  /** 检查指定方向是否还能继续翻页（页首/书尾禁止无意义掀起） */
  canTurn: (direction: TurnDirection) => boolean;
  /** 采集当前显示页的矢量 DOM 快照 */
  captureCurrentSnapshot: () => HTMLElement;
  /** 可选：采集用于交互拖动底层预览的目标页快照（同章 TXT/预览器极速支持） */
  captureUnderlayPreview?: (direction: TurnDirection) => HTMLElement | null;
  /** 真正提交翻页并更新阅读器状态与页码 */
  commitTurn: (direction: TurnDirection) => Promise<boolean>;
  onPerfSample?: (sample: TransitionPerfSample) => void;
}

interface InteractiveDragState {
  pointerId: number;
  direction: TurnDirection;
  corner: 'bottom-right' | 'bottom-left';
  mode: ReadingLayoutMode;
  isDual: boolean;
  width: number;
  height: number;
  startX: number;
  startY: number;
  lastX: number;
  lastTime: number;
  velocityPxPerMs: number;
  progress: number;
  tipX: number;
  tipY: number;
  isReversing: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export class WebPageFlipEngine {
  private stageEl: HTMLElement | null = null;
  private surfaceEl: HTMLElement | null = null;
  private dragState: InteractiveDragState | null = null;
  private pendingDragPointer: { clientX: number; clientY: number } | null = null;
  private dragRafId: number | null = null;
  private hoverRafId: number | null = null;
  private activeRafId: number | null = null;
  private hoverCorner: 'bottom-right' | 'bottom-left' | null = null;
  private hoverHalfRegion: 'full' | 'left' | 'right' = 'full';
  private hoverAmount = 0; // 0..1
  private hoverTarget = 0;
  private isAnimating = false;
  private activeReject: (() => void) | null = null;

  // Dual-column dedicated 3D spread stage
  private dualStage: DualPageFlipStage | null = null;

  // Single / Vertical curl overlay nodes (DOM-only, zero React re-renders)
  private rootLayer: HTMLDivElement | null = null;
  private underlayWrap: HTMLDivElement | null = null;
  private frontClipWrap: HTMLDivElement | null = null;
  private frontSheenEl: HTMLDivElement | null = null;
  private castShadowEl: HTMLDivElement | null = null;
  private backClipWrap: HTMLDivElement | null = null;
  private backShadeEl: HTMLDivElement | null = null;
  private creaseHighlightEl: HTMLDivElement | null = null;

  constructor(private readonly callbacks: WebPageFlipCallbacks) {}

  attach(surfaceEl: HTMLElement | null, overlayHostEl: HTMLElement | null): void {
    this.detach();
    this.surfaceEl = surfaceEl;
    this.stageEl = overlayHostEl;
    if (!surfaceEl) return;

    surfaceEl.addEventListener('pointermove', this.onPointerMove);
    surfaceEl.addEventListener('pointerleave', this.onPointerLeave);
    surfaceEl.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onWindowPointerMove);
    window.addEventListener('pointerup', this.onWindowPointerUp);
    window.addEventListener('pointercancel', this.onWindowPointerCancel);
  }

  detach(): void {
    if (this.surfaceEl) {
      this.surfaceEl.removeEventListener('pointermove', this.onPointerMove);
      this.surfaceEl.removeEventListener('pointerleave', this.onPointerLeave);
      this.surfaceEl.removeEventListener('pointerdown', this.onPointerDown);
    }
    window.removeEventListener('pointermove', this.onWindowPointerMove);
    window.removeEventListener('pointerup', this.onWindowPointerUp);
    window.removeEventListener('pointercancel', this.onWindowPointerCancel);
    this.cancel();
    this.surfaceEl = null;
    this.stageEl = null;
  }

  cancel(): void {
    if (this.dragRafId !== null) {
      cancelAnimationFrame(this.dragRafId);
      this.dragRafId = null;
    }
    this.pendingDragPointer = null;
    if (this.hoverRafId !== null) {
      cancelAnimationFrame(this.hoverRafId);
      this.hoverRafId = null;
    }
    if (this.activeRafId !== null) {
      cancelAnimationFrame(this.activeRafId);
      this.activeRafId = null;
    }
    this.hoverAmount = 0;
    this.hoverTarget = 0;
    this.hoverCorner = null;
    this.hoverHalfRegion = 'full';
    this.dragState = null;
    this.isAnimating = false;
    this.clearOverlayDom();
    if (this.activeReject) {
      const done = this.activeReject;
      this.activeReject = null;
      done();
    }
  }

  isBusy(): boolean {
    return this.isAnimating || Boolean(this.dragState);
  }

  /**
   * 编程式翻页（按钮 / 键盘 / 滚轮 / 自动翻页触发）：
   *  - 双栏模式使用 DualPageFlipStage（在动画第 1 帧开始前完成一次性构建，途中零 DOM 创建与重排）
   *  - 单栏/竖排使用单页纸张卷曲引擎
   */
  async animateTurn(
    direction: TurnDirection,
    outgoingSnapshot: HTMLElement,
    commitTarget: () => Promise<boolean>,
  ): Promise<{ moved: boolean; cancelled: boolean; perf?: TransitionPerfSample }> {
    const settings = this.callbacks.getSettings();
    const duration = resolveDurationMs(settings);
    if (!settings.enabled || settings.effect === 'none' || duration <= 0 || !this.stageEl) {
      const moved = await commitTarget();
      return { moved, cancelled: false };
    }

    this.stopHoverImmediate();
    if (this.isBusy()) this.cancel();

    const stage = this.stageEl;
    const width = Math.max(120, stage.clientWidth || 320);
    const height = Math.max(120, stage.clientHeight || 420);
    const mode = this.callbacks.getMode();
    const palette = this.callbacks.getPalette();
    const useDual = mode === 'dual' && width >= 440;

    this.isAnimating = true;

    let dualStage: DualPageFlipStage | null = null;
    if (useDual) {
      dualStage = new DualPageFlipStage({
        hostEl: stage,
        width,
        height,
        direction,
        mode,
        palette,
        settings,
        outgoingSpread: outgoingSnapshot,
      });
      this.dualStage = dualStage;
    } else {
      this.buildSingleOverlayDom(stage, 'full', palette, settings);
      if (this.frontClipWrap) {
        this.frontClipWrap.appendChild(outgoingSnapshot);
        syncMountedSnapshotScroll(this.frontClipWrap);
      }
    }

    const moved = await commitTarget();
    if (!moved) {
      this.isAnimating = false;
      this.clearOverlayDom();
      return { moved: false, cancelled: false };
    }

    // 等一帧让目标页完成挂载，一次性填充双栏背面与下层后，动画循环期间再无任何 DOM 操作
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    if (!this.isAnimating) {
      return { moved: true, cancelled: true };
    }

    if (dualStage) {
      const incoming = this.callbacks.captureCurrentSnapshot();
      dualStage.setIncomingSpread(incoming);
    }

    const corner = this.resolveCornerForDirection(direction, mode);
    const frameTimes: number[] = [];
    const startTime = performance.now();
    let prevTime = startTime;

    return new Promise((resolve) => {
      let settled = false;
      const finish = (cancelled: boolean) => {
        if (settled) return;
        settled = true;
        this.activeRafId = null;
        this.activeReject = null;
        this.isAnimating = false;
        this.clearOverlayDom();

        const frames = frameTimes.length;
        const totalElapsed = Math.max(1, performance.now() - startTime);
        const avgFrameMs = frames > 0 ? frameTimes.reduce((a, b) => a + b, 0) / frames : 16.6;
        const maxFrameMs = frames > 0 ? Math.max(...frameTimes) : 16.6;
        const droppedFrames = frameTimes.filter((dt) => dt > 24).length;
        const perf: TransitionPerfSample = {
          effect: 'page-flip',
          mode,
          direction,
          durationMs: Math.round(totalElapsed),
          frames,
          avgFrameMs: Number(avgFrameMs.toFixed(2)),
          maxFrameMs: Number(maxFrameMs.toFixed(2)),
          fps: Number(Math.min(144, (frames / totalElapsed) * 1000).toFixed(1)),
          droppedFrames,
          timestamp: Date.now(),
        };
        this.callbacks.onPerfSample?.(perf);
        stage.dataset.lastPerf = JSON.stringify(perf);
        resolve({ moved: true, cancelled, perf });
      };

      this.activeReject = () => finish(true);

      const tick = (now: number) => {
        if (!this.isAnimating) {
          finish(true);
          return;
        }
        const dt = now - prevTime;
        if (dt > 0 && dt < 250) frameTimes.push(dt);
        prevTime = now;

        const rawT = clamp((now - startTime) / duration, 0, 1);
        const p = evaluateEasing(settings.easing, rawT);

        if (dualStage) {
          dualStage.render(p);
        } else {
          const tip = this.trajectoryTipForProgress(width, height, p, corner, settings.flipCurl);
          this.renderSingleCurl(width, height, tip.x, tip.y, corner, palette, settings);
        }

        if (rawT < 1) {
          this.activeRafId = requestAnimationFrame(tick);
        } else {
          finish(false);
        }
      };

      this.activeRafId = requestAnimationFrame(tick);
    });
  }

  private resolveCornerForDirection(
    direction: TurnDirection,
    mode: ReadingLayoutMode,
  ): 'bottom-right' | 'bottom-left' {
    if (mode === 'vertical') {
      return direction === 'next' ? 'bottom-left' : 'bottom-right';
    }
    return direction === 'next' ? 'bottom-right' : 'bottom-left';
  }

  private trajectoryTipForProgress(
    width: number,
    height: number,
    progress: number,
    corner: 'bottom-right' | 'bottom-left',
    curlLevel: ReaderAnimationSettings['flipCurl'],
  ): { x: number; y: number } {
    const curl = curlFactorFromLevel(curlLevel);
    const arcLift = Math.sin(progress * Math.PI) * Math.min(height * 0.24, 150) * curl;
    if (corner === 'bottom-right') {
      return {
        x: width - progress * width * 1.48,
        y: height - arcLift - progress * height * 0.08,
      };
    }
    return {
      x: progress * width * 1.48,
      y: height - arcLift - progress * height * 0.08,
    };
  }

  // ── Corner Hover Lift (48~72px 感应区) ────────────────────────────────────
  private onPointerMove = (e: PointerEvent) => {
    const settings = this.callbacks.getSettings();
    if (!settings.enabled || settings.effect !== 'page-flip' || !settings.cornerLift) {
      if (this.hoverTarget > 0) this.startHoverEase(0);
      return;
    }
    if (this.dragState || this.isAnimating || !this.callbacks.canInteract()) return;
    if (!this.surfaceEl || !this.stageEl) return;

    const rect = this.surfaceEl.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    const hotSize = computeCornerHotZone(rect.width, rect.height);
    const mode = this.callbacks.getMode();

    const inBottomZone = localY >= rect.height - hotSize && localY <= rect.height;
    const inRightCorner = inBottomZone && localX >= rect.width - hotSize && localX <= rect.width;
    const inLeftCorner = inBottomZone && localX >= 0 && localX <= hotSize;

    const primaryDir: TurnDirection = mode === 'vertical' ? (inLeftCorner ? 'next' : 'prev') : inRightCorner ? 'next' : 'prev';
    const hitCorner: 'bottom-right' | 'bottom-left' | null =
      inRightCorner ? 'bottom-right' : inLeftCorner ? 'bottom-left' : null;

    if (hitCorner && this.callbacks.canTurn(primaryDir)) {
      const halfRegion: 'full' | 'left' | 'right' =
        mode === 'dual' && rect.width >= 440 ? (hitCorner === 'bottom-right' ? 'right' : 'left') : 'full';
      this.hoverCorner = hitCorner;
      this.hoverHalfRegion = halfRegion;
      this.surfaceEl.style.cursor = 'grab';
      if (this.hoverTarget !== 1) {
        this.ensureHoverOverlay(hitCorner, halfRegion);
        this.startHoverEase(1);
      }
    } else if (this.hoverTarget !== 0) {
      this.surfaceEl.style.cursor = '';
      this.startHoverEase(0);
    }
  };

  private onPointerLeave = () => {
    if (this.surfaceEl) this.surfaceEl.style.cursor = '';
    if (!this.dragState && !this.isAnimating && this.hoverTarget !== 0) {
      this.startHoverEase(0);
    }
  };

  private ensureHoverOverlay(
    corner: 'bottom-right' | 'bottom-left',
    region: 'full' | 'left' | 'right',
  ): void {
    if (!this.stageEl || this.rootLayer || this.dualStage) return;
    const settings = this.callbacks.getSettings();
    const palette = this.callbacks.getPalette();
    this.buildSingleOverlayDom(this.stageEl, region, palette, settings);
    const width = Math.max(120, this.stageEl.clientWidth || 320);
    const spineX = Math.round(width * 0.5);

    if (this.frontClipWrap) {
      const snap = this.callbacks.captureCurrentSnapshot();
      if (region === 'right') snap.style.left = `-${spineX}px`;
      this.frontClipWrap.appendChild(snap);
      syncMountedSnapshotScroll(this.frontClipWrap);
    }
    if (this.underlayWrap) {
      const mode = this.callbacks.getMode();
      const dir: TurnDirection =
        mode === 'vertical'
          ? corner === 'bottom-left'
            ? 'next'
            : 'prev'
          : corner === 'bottom-right'
            ? 'next'
            : 'prev';
      const peek = this.callbacks.captureUnderlayPreview?.(dir);
      this.underlayWrap.style.backgroundColor = palette.bg;
      if (peek) {
        if (region === 'right') peek.style.left = `-${spineX}px`;
        this.underlayWrap.appendChild(peek);
        syncMountedSnapshotScroll(this.underlayWrap);
      }
    }
  }

  private startHoverEase(target: number): void {
    this.hoverTarget = target;
    if (this.hoverRafId !== null) return;

    const step = () => {
      if (this.dragState || this.isAnimating) {
        this.hoverRafId = null;
        return;
      }
      const diff = this.hoverTarget - this.hoverAmount;
      if (Math.abs(diff) < 0.015) {
        this.hoverAmount = this.hoverTarget;
      } else {
        this.hoverAmount += diff * 0.22;
      }

      if (this.stageEl && this.rootLayer && this.hoverCorner) {
        const fullW = Math.max(120, this.stageEl.clientWidth || 320);
        const spineX = Math.round(fullW * 0.5);
        const w =
          this.hoverHalfRegion === 'right'
            ? fullW - spineX
            : this.hoverHalfRegion === 'left'
              ? spineX
              : fullW;
        const h = Math.max(120, this.stageEl.clientHeight || 420);
        const palette = this.callbacks.getPalette();
        const settings = this.callbacks.getSettings();
        const curlAmt = 26 * this.hoverAmount * curlFactorFromLevel(settings.flipCurl);
        const tipX = this.hoverCorner === 'bottom-right' ? w - curlAmt : curlAmt;
        const tipY = h - curlAmt * 0.78;
        this.renderSingleCurl(w, h, tipX, tipY, this.hoverCorner, palette, settings);
      }

      if (this.hoverAmount !== this.hoverTarget) {
        this.hoverRafId = requestAnimationFrame(step);
      } else {
        this.hoverRafId = null;
        if (this.hoverTarget === 0 && !this.dragState && !this.isAnimating) {
          this.clearOverlayDom();
          this.hoverCorner = null;
          this.hoverHalfRegion = 'full';
        }
      }
    };

    this.hoverRafId = requestAnimationFrame(step);
  }

  private stopHoverImmediate(): void {
    if (this.hoverRafId !== null) {
      cancelAnimationFrame(this.hoverRafId);
      this.hoverRafId = null;
    }
    this.hoverAmount = 0;
    this.hoverTarget = 0;
    this.hoverCorner = null;
    this.hoverHalfRegion = 'full';
  }

  // ── Real-Time Pointer / Touch Drag (RAF 节流，每帧至多更新一次) ─────────────
  private onPointerDown = (e: PointerEvent) => {
    const settings = this.callbacks.getSettings();
    if (!settings.enabled || settings.effect !== 'page-flip') return;
    if (e.button !== 0 || this.isAnimating || !this.callbacks.canInteract()) return;
    if (!this.surfaceEl || !this.stageEl) return;

    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, textarea, select, a, [data-no-flip]')) return;

    const rect = this.surfaceEl.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;
    const hotSize = computeCornerHotZone(rect.width, rect.height);
    const mode = this.callbacks.getMode();

    const inRightHot =
      (localX >= rect.width - hotSize && localY >= rect.height - hotSize) ||
      (e.pointerType === 'touch' && localX >= rect.width - 36);
    const inLeftHot =
      (localX <= hotSize && localY >= rect.height - hotSize) ||
      (e.pointerType === 'touch' && localX <= 36);

    if (!inRightHot && !inLeftHot) return;

    const corner: 'bottom-right' | 'bottom-left' = inRightHot ? 'bottom-right' : 'bottom-left';
    const direction: TurnDirection =
      mode === 'vertical'
        ? corner === 'bottom-left'
          ? 'next'
          : 'prev'
        : corner === 'bottom-right'
          ? 'next'
          : 'prev';

    if (!this.callbacks.canTurn(direction)) return;

    e.preventDefault();
    this.stopHoverImmediate();
    this.clearOverlayDom();

    const width = Math.max(120, rect.width);
    const height = Math.max(120, rect.height);
    const palette = this.callbacks.getPalette();
    const isDual = mode === 'dual' && width >= 440;

    const outgoing = this.callbacks.captureCurrentSnapshot();
    const underlay = this.callbacks.captureUnderlayPreview?.(direction) ?? null;

    if (isDual) {
      this.dualStage = new DualPageFlipStage({
        hostEl: this.stageEl,
        width,
        height,
        direction,
        mode,
        palette,
        settings,
        outgoingSpread: outgoing,
        incomingSpread: underlay,
      });
      this.dualStage.render(0.02);
    } else {
      this.buildSingleOverlayDom(this.stageEl, 'full', palette, settings);
      if (this.underlayWrap) {
        this.underlayWrap.style.backgroundColor = palette.bg;
        if (underlay) {
          this.underlayWrap.appendChild(underlay);
          syncMountedSnapshotScroll(this.underlayWrap);
        } else {
          const blankSheet = document.createElement('div');
          blankSheet.style.position = 'absolute';
          blankSheet.style.inset = '0';
          blankSheet.style.backgroundColor = palette.bg;
          blankSheet.style.backgroundImage = palette.isDark
            ? 'radial-gradient(circle at 50% 45%, rgba(198,154,99,0.06), transparent 70%)'
            : 'radial-gradient(circle at 50% 45%, rgba(122,104,85,0.06), transparent 70%)';
          this.underlayWrap.appendChild(blankSheet);
        }
      }
      if (this.frontClipWrap) {
        this.frontClipWrap.appendChild(outgoing);
        syncMountedSnapshotScroll(this.frontClipWrap);
      }
    }

    this.surfaceEl.style.cursor = 'grabbing';
    this.dragState = {
      pointerId: e.pointerId,
      direction,
      corner,
      mode,
      isDual,
      width,
      height,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastTime: performance.now(),
      velocityPxPerMs: 0,
      progress: 0.02,
      tipX: corner === 'bottom-right' ? width - 22 : 22,
      tipY: height - 16,
      isReversing: false,
    };

    if (!isDual) {
      this.renderSingleCurl(width, height, this.dragState.tipX, this.dragState.tipY, corner, palette, settings);
    }
  };

  private onWindowPointerMove = (e: PointerEvent) => {
    const drag = this.dragState;
    if (!drag || e.pointerId !== drag.pointerId) return;
    // 只记录最新指针位置，将几何与合成属性写入收敛到每帧至多一次 RAF
    this.pendingDragPointer = { clientX: e.clientX, clientY: e.clientY };
    if (this.dragRafId === null) {
      this.dragRafId = requestAnimationFrame(this.flushDragFrame);
    }
  };

  private flushDragFrame = () => {
    this.dragRafId = null;
    const drag = this.dragState;
    const pt = this.pendingDragPointer;
    if (!drag || !pt || !this.surfaceEl) return;
    this.pendingDragPointer = null;

    const settings = this.callbacks.getSettings();
    const palette = this.callbacks.getPalette();
    const rect = this.surfaceEl.getBoundingClientRect();
    const sens = clamp(settings.flipSensitivity, 0.6, 1.8);

    const now = performance.now();
    const dt = Math.max(1, now - drag.lastTime);
    const dxStep = pt.clientX - drag.lastX;
    const forwardStep = drag.corner === 'bottom-right' ? -dxStep : dxStep;
    drag.isReversing = forwardStep < -1.2;
    drag.velocityPxPerMs = (forwardStep * sens) / dt;
    drag.lastX = pt.clientX;
    drag.lastTime = now;

    const deltaFromStartX = (pt.clientX - drag.startX) * sens;
    const localY = pt.clientY - rect.top;

    if (drag.isDual && this.dualStage) {
      const rawTravel = drag.corner === 'bottom-right' ? -deltaFromStartX : deltaFromStartX;
      drag.progress = clamp(rawTravel / Math.max(200, drag.width * 0.78), 0, 1);
      this.dualStage.render(drag.progress);
    } else {
      const tipX =
        drag.corner === 'bottom-right'
          ? drag.width - 18 + deltaFromStartX
          : 18 + deltaFromStartX;
      const tipY = clamp(localY, drag.height * 0.14, drag.height * 0.99);
      drag.tipX = tipX;
      drag.tipY = tipY;
      const geom = this.renderSingleCurl(drag.width, drag.height, tipX, tipY, drag.corner, palette, settings);
      drag.progress = geom.progress;
    }
  };

  private onWindowPointerUp = (e: PointerEvent) => {
    const drag = this.dragState;
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (this.dragRafId !== null) {
      cancelAnimationFrame(this.dragRafId);
      this.dragRafId = null;
      if (this.pendingDragPointer) this.flushDragFrame();
    }
    this.finishDragRelease(drag);
  };

  private onWindowPointerCancel = (e: PointerEvent) => {
    const drag = this.dragState;
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (this.dragRafId !== null) {
      cancelAnimationFrame(this.dragRafId);
      this.dragRafId = null;
    }
    this.pendingDragPointer = null;
    this.finishDragRelease({ ...drag, progress: 0, isReversing: true });
  };

  private finishDragRelease(drag: InteractiveDragState): void {
    this.dragState = null;
    this.pendingDragPointer = null;
    if (this.surfaceEl) this.surfaceEl.style.cursor = '';

    const settings = this.callbacks.getSettings();
    const palette = this.callbacks.getPalette();
    const commit = shouldCommitFlip(drag.progress, drag.velocityPxPerMs, settings.flipThreshold, drag.isReversing);

    const baseDuration = Math.max(180, resolveDurationMs(settings) * 0.68);
    const remaining = commit ? Math.max(0.15, 1 - drag.progress) : Math.max(0.15, drag.progress);
    const settleMs = Math.round(clamp(baseDuration * remaining, 160, 620));

    this.isAnimating = true;
    const isDual = drag.isDual && Boolean(this.dualStage);
    const dualStage = this.dualStage;
    const startP = drag.progress;
    const endP = commit ? 1 : 0;
    const startTime = performance.now();

    if (commit) {
      void this.callbacks.commitTurn(drag.direction).then((ok) => {
        if (!ok) return;
        requestAnimationFrame(() => {
          if (!this.isAnimating) return;
          if (dualStage) {
            dualStage.setIncomingSpread(this.callbacks.captureCurrentSnapshot());
          } else if (this.underlayWrap) {
            this.underlayWrap.innerHTML = '';
            this.underlayWrap.style.backgroundColor = 'transparent';
          }
        });
      });
    }

    const step = (now: number) => {
      if (!this.isAnimating) {
        this.clearOverlayDom();
        return;
      }
      const rawT = clamp((now - startTime) / settleMs, 0, 1);
      const eased = evaluateEasing('natural', rawT);
      const p = startP + (endP - startP) * eased;

      if (isDual && dualStage) {
        dualStage.render(p);
      } else {
        const targetTip = this.trajectoryTipForProgress(
          drag.width,
          drag.height,
          commit ? p : Math.max(0, startP * (1 - eased)),
          drag.corner,
          settings.flipCurl,
        );
        const startWeight = 1 - eased;
        const tipX = drag.tipX * startWeight + targetTip.x * eased;
        const tipY = drag.tipY * startWeight + targetTip.y * eased;
        this.renderSingleCurl(drag.width, drag.height, tipX, tipY, drag.corner, palette, settings);
      }

      if (rawT < 1) {
        this.activeRafId = requestAnimationFrame(step);
      } else {
        this.activeRafId = null;
        this.isAnimating = false;
        this.clearOverlayDom();
      }
    };

    this.activeRafId = requestAnimationFrame(step);
  }

  // ── Single / Vertical Curl DOM Builders ───────────────────────────────────
  private buildSingleOverlayDom(
    stage: HTMLElement,
    region: 'full' | 'left' | 'right',
    palette: ThemePaperPalette,
    settings: ReaderAnimationSettings,
  ): void {
    this.clearOverlayDom();
    const fullW = Math.max(120, stage.clientWidth || 320);
    const spineX = Math.round(fullW * 0.5);

    const root = document.createElement('div');
    root.className = `ma-flip-stage ma-paper-tex-${settings.paperTexture}`;
    root.style.position = 'absolute';
    root.style.top = '0';
    root.style.bottom = '0';
    if (region === 'right') {
      root.style.left = `${spineX}px`;
      root.style.width = `${fullW - spineX}px`;
    } else if (region === 'left') {
      root.style.left = '0';
      root.style.width = `${spineX}px`;
    } else {
      root.style.left = '0';
      root.style.width = '100%';
    }
    root.style.overflow = 'hidden';
    root.style.pointerEvents = 'none';
    root.style.zIndex = '18';
    root.style.contain = 'layout style paint';

    const underlay = document.createElement('div');
    underlay.style.position = 'absolute';
    underlay.style.inset = '0';
    underlay.style.backgroundColor = 'transparent';
    underlay.style.overflow = 'hidden';

    const castShadow = document.createElement('div');
    castShadow.style.position = 'absolute';
    castShadow.style.pointerEvents = 'none';
    castShadow.style.zIndex = '2';

    const frontClip = document.createElement('div');
    frontClip.style.position = 'absolute';
    frontClip.style.inset = '0';
    frontClip.style.backgroundColor = palette.bg;
    frontClip.style.zIndex = '3';
    frontClip.style.willChange = 'clip-path';

    const frontSheen = document.createElement('div');
    frontSheen.style.position = 'absolute';
    frontSheen.style.pointerEvents = 'none';
    frontSheen.style.zIndex = '5';
    frontClip.appendChild(frontSheen);

    const backClip = document.createElement('div');
    backClip.className = `ma-flip-back ma-paper-tex-${settings.paperTexture}`;
    backClip.style.position = 'absolute';
    backClip.style.inset = '0';
    backClip.style.backgroundColor = palette.backPaperBg;
    backClip.style.zIndex = '6';
    backClip.style.willChange = 'clip-path';

    const backShade = document.createElement('div');
    backShade.style.position = 'absolute';
    backShade.style.inset = '0';
    backShade.style.pointerEvents = 'none';
    backClip.appendChild(backShade);

    const creaseHi = document.createElement('div');
    creaseHi.style.position = 'absolute';
    creaseHi.style.pointerEvents = 'none';
    creaseHi.style.zIndex = '7';

    root.appendChild(underlay);
    root.appendChild(castShadow);
    root.appendChild(frontClip);
    root.appendChild(backClip);
    root.appendChild(creaseHi);

    this.underlayWrap = underlay;
    this.castShadowEl = castShadow;
    this.frontClipWrap = frontClip;
    this.frontSheenEl = frontSheen;
    this.backClipWrap = backClip;
    this.backShadeEl = backShade;
    this.creaseHighlightEl = creaseHi;

    stage.appendChild(root);
    this.rootLayer = root;
  }

  private renderSingleCurl(
    width: number,
    height: number,
    tipX: number,
    tipY: number,
    corner: 'bottom-right' | 'bottom-left',
    palette: ThemePaperPalette,
    settings: ReaderAnimationSettings,
  ) {
    const geom = computeSinglePageCurl(width, height, tipX, tipY, corner, settings.flipCurl);
    const shadowMul = shadowFactorFromLevel(settings.flipShadow);
    const texBoost = settings.paperTexture === 'enhanced' ? 1.32 : settings.paperTexture === 'minimal' ? 0.55 : 1.0;

    if (this.frontClipWrap) {
      this.frontClipWrap.style.clipPath = geom.frontClipPolygon;
    }

    if (this.backClipWrap) {
      this.backClipWrap.style.clipPath = geom.backClipPolygon;
      this.backClipWrap.style.backgroundColor = palette.backPaperBg;
    }

    const dx = geom.creaseEnd.x - geom.creaseStart.x;
    const dy = geom.creaseEnd.y - geom.creaseStart.y;
    const angleRad = Math.atan2(dy, dx);
    let nx = -Math.sin(angleRad);
    let ny = Math.cos(angleRad);
    const toTipX = geom.tip.x - geom.creaseMid.x;
    const toTipY = geom.tip.y - geom.creaseMid.y;
    if (nx * toTipX + ny * toTipY < 0) {
      nx = -nx;
      ny = -ny;
    }
    const normalDeg = (Math.atan2(ny, nx) * 180) / Math.PI + 90;
    const settleFade = 1 - Math.pow(clamp(geom.progress, 0, 1), 2.4) * 0.55;

    if (this.backShadeEl) {
      const darkTrough = clamp(0.32 * shadowMul * settleFade, 0, 0.62);
      const brightCrest = clamp(0.16 * texBoost * geom.curlFactor, 0.04, 0.34);
      const edgeLip = clamp(0.14 * shadowMul, 0, 0.28);
      this.backShadeEl.style.background = `linear-gradient(${normalDeg.toFixed(1)}deg, rgba(0,0,0,${darkTrough.toFixed(3)}) 0%, rgba(255,255,255,${brightCrest.toFixed(3)}) ${geom.highlightOffsetPct}%, rgba(0,0,0,0.03) 76%, rgba(0,0,0,${edgeLip.toFixed(3)}) 100%)`;
    }

    if (this.frontSheenEl) {
      const bandW = Math.round(geom.shadowSpreadPx * 1.15);
      const len = Math.max(width + height, geom.creaseLength + 120);
      this.frontSheenEl.style.width = `${len}px`;
      this.frontSheenEl.style.height = `${bandW}px`;
      this.frontSheenEl.style.left = `${geom.creaseMid.x - len * 0.5}px`;
      this.frontSheenEl.style.top = `${geom.creaseMid.y - bandW * 0.5}px`;
      const sheenAlpha = clamp(0.14 * shadowMul * settleFade, 0, 0.28);
      this.frontSheenEl.style.background = `linear-gradient(180deg, transparent 0%, rgba(0,0,0,${sheenAlpha.toFixed(3)}) 50%, transparent 100%)`;
      this.frontSheenEl.style.transform = `rotate(${geom.creaseAngleDeg.toFixed(2)}deg)`;
    }

    if (this.castShadowEl) {
      if (shadowMul <= 0) {
        this.castShadowEl.style.opacity = '0';
      } else {
        const len = Math.max(width + height, geom.creaseLength + 180);
        const sW = Math.round(geom.shadowSpreadPx * (1.2 + shadowMul * 0.35));
        this.castShadowEl.style.opacity = String(clamp(settleFade, 0, 1));
        this.castShadowEl.style.width = `${len}px`;
        this.castShadowEl.style.height = `${sW}px`;
        this.castShadowEl.style.left = `${geom.creaseMid.x - len * 0.5}px`;
        this.castShadowEl.style.top = `${geom.creaseMid.y - sW * 0.5}px`;
        const peakAlpha = clamp((palette.isDark ? 0.56 : 0.34) * shadowMul * settleFade, 0, 0.72);
        this.castShadowEl.style.background = `linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,${peakAlpha.toFixed(3)}) 48%, rgba(0,0,0,0) 100%)`;
        this.castShadowEl.style.transform = `rotate(${geom.creaseAngleDeg.toFixed(2)}deg)`;
      }
    }

    if (this.creaseHighlightEl) {
      const len = Math.max(80, geom.creaseLength);
      this.creaseHighlightEl.style.width = `${len}px`;
      this.creaseHighlightEl.style.height = '2px';
      this.creaseHighlightEl.style.left = `${geom.creaseMid.x - len * 0.5}px`;
      this.creaseHighlightEl.style.top = `${geom.creaseMid.y - 1}px`;
      this.creaseHighlightEl.style.background = palette.isDark
        ? `linear-gradient(90deg, transparent 0%, rgba(224,188,136,${(0.32 * texBoost).toFixed(2)}) 50%, transparent 100%)`
        : `linear-gradient(90deg, transparent 0%, rgba(255,255,255,${(0.68 * texBoost).toFixed(2)}) 50%, transparent 100%)`;
      this.creaseHighlightEl.style.transform = `rotate(${geom.creaseAngleDeg.toFixed(2)}deg)`;
    }

    return geom;
  }

  private clearOverlayDom(): void {
    if (this.dualStage) {
      this.dualStage.destroy();
      this.dualStage = null;
    }
    if (this.rootLayer) {
      this.rootLayer.remove();
      this.rootLayer = null;
    }
    this.underlayWrap = null;
    this.frontClipWrap = null;
    this.frontSheenEl = null;
    this.castShadowEl = null;
    this.backClipWrap = null;
    this.backShadeEl = null;
    this.creaseHighlightEl = null;
  }
}
