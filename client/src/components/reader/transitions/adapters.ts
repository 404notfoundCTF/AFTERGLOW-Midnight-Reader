import { evaluateEasing, resolveDurationMs, resolveIntensityFactor } from '../../../utils/pageTurnSettings';
import { resolveSlideSign } from './pageFlipGeometry';
import { syncMountedSnapshotScroll } from './snapshotCapture';
import type { TransitionPerfSample, TransitionRunRequest, TransitionRunResult } from './types';

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function buildPerfSample(
  request: TransitionRunRequest,
  frameTimes: number[],
  elapsedMs: number,
): TransitionPerfSample {
  const frames = frameTimes.length;
  const durationMs = Math.max(1, Math.round(elapsedMs));
  const avgFrameMs = frames > 0 ? frameTimes.reduce((a, b) => a + b, 0) / frames : 16.6;
  const maxFrameMs = frames > 0 ? Math.max(...frameTimes) : 16.6;
  const droppedFrames = frameTimes.filter((dt) => dt > 24).length;
  return {
    effect: request.settings.effect,
    mode: request.mode,
    direction: request.direction,
    durationMs,
    frames,
    avgFrameMs: Number(avgFrameMs.toFixed(2)),
    maxFrameMs: Number(maxFrameMs.toFixed(2)),
    fps: Number(Math.min(144, (frames / Math.max(1, elapsedMs)) * 1000).toFixed(1)),
    droppedFrames,
    timestamp: Date.now(),
  };
}

export interface ActiveTransitionHandle {
  cancel: () => void;
}

/**
 * 经典平滑切换（优化版）：
 *  - 同章 TXT/MD/HTML 且为自然翻页方向时走「零克隆 GPU 合成层快路径」：
 *    直接瞬时设置目标 scrollLeft，同时用 translate3d(delta -> 0, 0, 0) 平移正文内层，
 *    全程不触发任何 scroll 事件、不重建/克隆正文 DOM、不触发 Layout/Reflow！
 *  - 跨章 / EPUB / PDF / 漫画 或 用户显式覆写了 ltr/rtl 方向时，使用合成层快照平移（无 layout 抖动）。
 */
export function runSmoothSlideTransition(
  request: TransitionRunRequest,
  onHandle: (h: ActiveTransitionHandle) => void,
): Promise<TransitionRunResult> {
  const duration = resolveDurationMs(request.settings);
  if (duration <= 0) {
    return request.commitTarget().then((moved) => ({ moved, cancelled: false }));
  }

  const sign = resolveSlideSign(request.direction, request.mode, request.settings.slideDirection);
  const intensityMul = resolveIntensityFactor(request.settings.intensity);

  // 快路径判定：仅当处于同章文本、且方向选择为 auto 或与物理翻页方向一致时启用
  const naturalSign = request.mode === 'vertical' ? (request.direction === 'next' ? 1 : -1) : request.direction === 'next' ? -1 : 1;
  if (sign === naturalSign) {
    const intra = request.prepareIntraTextSlide?.() ?? null;
    if (intra) {
      return intra.applyTargetScroll().then((moved) => {
        if (!moved) return { moved: false, cancelled: false };
        const startDelta = (intra.scrollAfter - intra.scrollBefore) * (0.85 + 0.15 * intensityMul);
        const el = intra.contentEl;
        el.style.willChange = 'transform';
        el.style.transform = `translate3d(${startDelta.toFixed(1)}px, 0, 0)`;

        return new Promise<TransitionRunResult>((resolve) => {
          let rafId: number | null = null;
          let done = false;
          const frameTimes: number[] = [];
          const startTime = performance.now();
          let prevTime = startTime;

          const finish = (cancelled: boolean) => {
            if (done) return;
            done = true;
            if (rafId !== null) cancelAnimationFrame(rafId);
            el.style.transform = '';
            el.style.willChange = 'auto';
            resolve({
              moved: true,
              cancelled,
              perf: buildPerfSample(request, frameTimes, performance.now() - startTime),
            });
          };

          onHandle({ cancel: () => finish(true) });

          const tick = (now: number) => {
            if (done) return;
            const dt = now - prevTime;
            if (dt > 0 && dt < 250) frameTimes.push(dt);
            prevTime = now;

            const rawT = clamp((now - startTime) / duration, 0, 1);
            const eased = evaluateEasing(request.settings.easing, rawT);
            const curX = startDelta * (1 - eased);
            el.style.transform = `translate3d(${curX.toFixed(2)}px, 0, 0)`;

            if (rawT < 1) {
              rafId = requestAnimationFrame(tick);
            } else {
              finish(false);
            }
          };

          rafId = requestAnimationFrame(tick);
        });
      });
    }
  }

  // 通用 GPU 快照 + 活体页面平移（适用于 EPUB / PDF / 漫画 / 跨章 / 自定义反方向）
  return runOverlayCompositedSlide(request, duration, sign, intensityMul, onHandle);
}

async function runOverlayCompositedSlide(
  request: TransitionRunRequest,
  duration: number,
  sign: 1 | -1,
  intensityMul: number,
  onHandle: (h: ActiveTransitionHandle) => void,
): Promise<TransitionRunResult> {
  const host = request.overlayHost;
  const width = Math.max(120, host.clientWidth || 320);

  const stage = document.createElement('div');
  stage.style.position = 'absolute';
  stage.style.inset = '0';
  stage.style.overflow = 'hidden';
  stage.style.pointerEvents = 'none';
  stage.style.zIndex = '18';
  stage.style.backgroundColor = 'transparent';

  const outLayer = document.createElement('div');
  outLayer.style.position = 'absolute';
  outLayer.style.inset = '0';
  outLayer.style.backgroundColor = request.palette.bg;
  outLayer.style.willChange = 'transform';
  outLayer.appendChild(request.outgoingSnapshot);
  stage.appendChild(outLayer);
  host.appendChild(stage);
  syncMountedSnapshotScroll(outLayer);

  const moved = await request.commitTarget();
  if (!moved) {
    stage.remove();
    return { moved: false, cancelled: false };
  }

  const incomingRoot = request.getIncomingRoot?.() ?? null;
  const travelOut = width * clamp(0.88 + 0.12 * intensityMul, 0.72, 1.08);
  const travelIn = width * clamp(0.84 + 0.16 * intensityMul, 0.62, 1.04);

  if (incomingRoot) {
    incomingRoot.style.willChange = 'transform';
    incomingRoot.style.transform = `translate3d(${(-sign * travelIn).toFixed(1)}px, 0, 0)`;
  }

  await new Promise<void>((r) => requestAnimationFrame(() => r()));

  return new Promise((resolve) => {
    let rafId: number | null = null;
    let done = false;
    const frameTimes: number[] = [];
    const startTime = performance.now();
    let prevTime = startTime;

    const finish = (cancelled: boolean) => {
      if (done) return;
      done = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      stage.remove();
      if (incomingRoot) {
        incomingRoot.style.transform = '';
        incomingRoot.style.willChange = 'auto';
      }
      resolve({
        moved: true,
        cancelled,
        perf: buildPerfSample(request, frameTimes, performance.now() - startTime),
      });
    };

    onHandle({ cancel: () => finish(true) });

    const tick = (now: number) => {
      if (done) return;
      const dt = now - prevTime;
      if (dt > 0 && dt < 250) frameTimes.push(dt);
      prevTime = now;

      const rawT = clamp((now - startTime) / duration, 0, 1);
      const p = evaluateEasing(request.settings.easing, rawT);

      outLayer.style.transform = `translate3d(${(sign * travelOut * p).toFixed(2)}px, 0, 0)`;
      if (incomingRoot) {
        incomingRoot.style.transform = `translate3d(${(-sign * travelIn * (1 - p)).toFixed(2)}px, 0, 0)`;
      }

      if (rawT < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        finish(false);
      }
    };

    rafId = requestAnimationFrame(tick);
  });
}

/**
 * 覆盖效果：
 *  - 下一页：新页面从进入侧滑入并覆盖在旧页面上方（边缘带柔和阴影）。
 *  - 上一页：旧页面向退出侧滑走，露出静止在其下的目标页面。
 */
export async function runCoverTransition(
  request: TransitionRunRequest,
  onHandle: (h: ActiveTransitionHandle) => void,
): Promise<TransitionRunResult> {
  const duration = resolveDurationMs(request.settings);
  if (duration <= 0) {
    const moved = await request.commitTarget();
    return { moved, cancelled: false };
  }

  const host = request.overlayHost;
  const width = Math.max(120, host.clientWidth || 320);
  const intensityMul = resolveIntensityFactor(request.settings.intensity);
  const isVertical = request.mode === 'vertical';

  const stage = document.createElement('div');
  stage.style.position = 'absolute';
  stage.style.inset = '0';
  stage.style.overflow = 'hidden';
  stage.style.pointerEvents = 'none';
  stage.style.zIndex = '18';

  const outLayer = document.createElement('div');
  outLayer.style.position = 'absolute';
  outLayer.style.inset = '0';
  outLayer.style.backgroundColor = request.palette.bg;
  outLayer.style.willChange = 'transform, opacity';
  outLayer.appendChild(request.outgoingSnapshot);

  // 边缘投影条（无昂贵大范围 blur，纯渐变合成）
  const edgeShadow = document.createElement('div');
  edgeShadow.style.position = 'absolute';
  edgeShadow.style.top = '0';
  edgeShadow.style.bottom = '0';
  edgeShadow.style.width = `${Math.round(28 * intensityMul)}px`;
  edgeShadow.style.pointerEvents = 'none';

  stage.appendChild(outLayer);
  host.appendChild(stage);
  syncMountedSnapshotScroll(outLayer);

  const moved = await request.commitTarget();
  if (!moved) {
    stage.remove();
    return { moved: false, cancelled: false };
  }

  const incomingRoot = request.getIncomingRoot?.() ?? null;
  const isNext = request.direction === 'next';
  // 横排 next：新页从右(+W)覆盖进来；竖排 next：新页从左(-W)覆盖进来
  const enterFromX = isVertical ? (isNext ? -width : width) : isNext ? width : -width;

  if (isNext && incomingRoot) {
    // 旧页面静止作为底图，真实新页面抬高并在上面滑入覆盖
    stage.style.zIndex = '12';
    incomingRoot.style.willChange = 'transform';
    incomingRoot.style.transform = `translate3d(${enterFromX}px, 0, 0)`;
    edgeShadow.style.left = isVertical ? '100%' : `-${Math.round(28 * intensityMul)}px`;
    edgeShadow.style.background = isVertical
      ? 'linear-gradient(90deg, rgba(0,0,0,0.34), rgba(0,0,0,0))'
      : 'linear-gradient(270deg, rgba(0,0,0,0.34), rgba(0,0,0,0))';
    outLayer.appendChild(edgeShadow);
  } else {
    // prev：新页静止于底，旧页滑开揭露新页
    outLayer.appendChild(edgeShadow);
    edgeShadow.style.left = isVertical ? `-${Math.round(28 * intensityMul)}px` : '100%';
    edgeShadow.style.background = isVertical
      ? 'linear-gradient(270deg, rgba(0,0,0,0.34), rgba(0,0,0,0))'
      : 'linear-gradient(90deg, rgba(0,0,0,0.34), rgba(0,0,0,0))';
  }

  await new Promise<void>((r) => requestAnimationFrame(() => r()));

  return new Promise((resolve) => {
    let rafId: number | null = null;
    let done = false;
    const frameTimes: number[] = [];
    const startTime = performance.now();
    let prevTime = startTime;

    const finish = (cancelled: boolean) => {
      if (done) return;
      done = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      stage.remove();
      if (incomingRoot) {
        incomingRoot.style.transform = '';
        incomingRoot.style.willChange = 'auto';
      }
      resolve({
        moved: true,
        cancelled,
        perf: buildPerfSample(request, frameTimes, performance.now() - startTime),
      });
    };

    onHandle({ cancel: () => finish(true) });

    const tick = (now: number) => {
      if (done) return;
      const dt = now - prevTime;
      if (dt > 0 && dt < 250) frameTimes.push(dt);
      prevTime = now;

      const rawT = clamp((now - startTime) / duration, 0, 1);
      const p = evaluateEasing(request.settings.easing, rawT);

      if (isNext && incomingRoot) {
        incomingRoot.style.transform = `translate3d(${(enterFromX * (1 - p)).toFixed(2)}px, 0, 0)`;
        outLayer.style.opacity = String((1 - 0.14 * intensityMul * p).toFixed(3));
        outLayer.style.transform = `translate3d(${(-Math.sign(enterFromX) * 14 * intensityMul * p).toFixed(2)}px, 0, 0)`;
      } else {
        const outTo = isVertical ? -width : width;
        outLayer.style.transform = `translate3d(${(outTo * p).toFixed(2)}px, 0, 0)`;
      }

      if (rawT < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        finish(false);
      }
    };

    rafId = requestAnimationFrame(tick);
  });
}

/**
 * 渐隐效果：当前页温和淡出，目标页平滑淡入（可选微幅呼吸位移，全 GPU opacity）
 */
export async function runFadeTransition(
  request: TransitionRunRequest,
  onHandle: (h: ActiveTransitionHandle) => void,
): Promise<TransitionRunResult> {
  const duration = resolveDurationMs(request.settings);
  if (duration <= 0) {
    const moved = await request.commitTarget();
    return { moved, cancelled: false };
  }

  const host = request.overlayHost;
  const intensityMul = resolveIntensityFactor(request.settings.intensity);
  const driftPx = Math.round(12 * intensityMul);
  const sign = request.mode === 'vertical' ? (request.direction === 'next' ? 1 : -1) : request.direction === 'next' ? -1 : 1;

  const stage = document.createElement('div');
  stage.style.position = 'absolute';
  stage.style.inset = '0';
  stage.style.overflow = 'hidden';
  stage.style.pointerEvents = 'none';
  stage.style.zIndex = '18';

  const outLayer = document.createElement('div');
  outLayer.style.position = 'absolute';
  outLayer.style.inset = '0';
  outLayer.style.backgroundColor = request.palette.bg;
  outLayer.style.willChange = 'opacity, transform';
  outLayer.appendChild(request.outgoingSnapshot);
  stage.appendChild(outLayer);
  host.appendChild(stage);
  syncMountedSnapshotScroll(outLayer);

  const moved = await request.commitTarget();
  if (!moved) {
    stage.remove();
    return { moved: false, cancelled: false };
  }

  const incomingRoot = request.getIncomingRoot?.() ?? null;
  if (incomingRoot) {
    incomingRoot.style.willChange = 'opacity, transform';
    incomingRoot.style.opacity = '0';
  }

  await new Promise<void>((r) => requestAnimationFrame(() => r()));

  return new Promise((resolve) => {
    let rafId: number | null = null;
    let done = false;
    const frameTimes: number[] = [];
    const startTime = performance.now();
    let prevTime = startTime;

    const finish = (cancelled: boolean) => {
      if (done) return;
      done = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      stage.remove();
      if (incomingRoot) {
        incomingRoot.style.opacity = '';
        incomingRoot.style.transform = '';
        incomingRoot.style.willChange = 'auto';
      }
      resolve({
        moved: true,
        cancelled,
        perf: buildPerfSample(request, frameTimes, performance.now() - startTime),
      });
    };

    onHandle({ cancel: () => finish(true) });

    const tick = (now: number) => {
      if (done) return;
      const dt = now - prevTime;
      if (dt > 0 && dt < 250) frameTimes.push(dt);
      prevTime = now;

      const rawT = clamp((now - startTime) / duration, 0, 1);
      const p = evaluateEasing(request.settings.easing, rawT);

      outLayer.style.opacity = String(clamp(1 - p * 1.12, 0, 1).toFixed(3));
      outLayer.style.transform = `translate3d(${(sign * driftPx * p).toFixed(1)}px, 0, 0)`;

      if (incomingRoot) {
        const inOp = clamp((p - 0.15) / 0.85, 0, 1);
        incomingRoot.style.opacity = String(inOp.toFixed(3));
        incomingRoot.style.transform = `translate3d(${(-sign * driftPx * (1 - inOp)).toFixed(1)}px, 0, 0)`;
      }

      if (rawT < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        finish(false);
      }
    };

    rafId = requestAnimationFrame(tick);
  });
}

/**
 * 段落接续效果：
 *  模拟阅读视线的自然承接——旧页沿阅读方向轻柔退出，新页正文（按段落或竖排列感节奏）
 *  在低幅位移与渐明中逐序衔接，避免生硬切页感，适合长时间沉浸阅读。
 */
export async function runParagraphContinuityTransition(
  request: TransitionRunRequest,
  onHandle: (h: ActiveTransitionHandle) => void,
): Promise<TransitionRunResult> {
  const duration = resolveDurationMs(request.settings);
  if (duration <= 0) {
    const moved = await request.commitTarget();
    return { moved, cancelled: false };
  }

  const host = request.overlayHost;
  const strength = resolveIntensityFactor(request.settings.paragraphStrength);
  const shiftPx = Math.round(42 * strength);
  const isVertical = request.mode === 'vertical';
  const sign = isVertical ? (request.direction === 'next' ? 1 : -1) : request.direction === 'next' ? -1 : 1;

  const stage = document.createElement('div');
  stage.style.position = 'absolute';
  stage.style.inset = '0';
  stage.style.overflow = 'hidden';
  stage.style.pointerEvents = 'none';
  stage.style.zIndex = '18';

  const outLayer = document.createElement('div');
  outLayer.style.position = 'absolute';
  outLayer.style.inset = '0';
  outLayer.style.backgroundColor = request.palette.bg;
  outLayer.style.willChange = 'transform, opacity';
  outLayer.appendChild(request.outgoingSnapshot);
  stage.appendChild(outLayer);
  host.appendChild(stage);
  syncMountedSnapshotScroll(outLayer);

  const moved = await request.commitTarget();
  if (!moved) {
    stage.remove();
    return { moved: false, cancelled: false };
  }

  const incomingRoot = request.getIncomingRoot?.() ?? null;
  if (incomingRoot) {
    incomingRoot.style.willChange = 'transform, opacity';
    incomingRoot.style.opacity = '0.08';
  }

  // 获取可见段落节点做轻量级接力 stagger（最多 10 段以防长章节遍历开销）
  const paraTargets: Array<{ el: HTMLElement; delayRatio: number }> = [];
  if (incomingRoot) {
    const nodes = Array.from(incomingRoot.querySelectorAll<HTMLElement>('p, h2, h3')).slice(0, 10);
    nodes.forEach((node, i) => {
      node.style.willChange = 'transform, opacity';
      paraTargets.push({ el: node, delayRatio: i * 0.032 });
    });
  }

  await new Promise<void>((r) => requestAnimationFrame(() => r()));

  return new Promise((resolve) => {
    let rafId: number | null = null;
    let done = false;
    const frameTimes: number[] = [];
    const startTime = performance.now();
    let prevTime = startTime;

    const finish = (cancelled: boolean) => {
      if (done) return;
      done = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      stage.remove();
      if (incomingRoot) {
        incomingRoot.style.opacity = '';
        incomingRoot.style.transform = '';
        incomingRoot.style.willChange = 'auto';
      }
      for (const item of paraTargets) {
        item.el.style.transform = '';
        item.el.style.opacity = '';
        item.el.style.willChange = 'auto';
      }
      resolve({
        moved: true,
        cancelled,
        perf: buildPerfSample(request, frameTimes, performance.now() - startTime),
      });
    };

    onHandle({ cancel: () => finish(true) });

    const tick = (now: number) => {
      if (done) return;
      const dt = now - prevTime;
      if (dt > 0 && dt < 250) frameTimes.push(dt);
      prevTime = now;

      const rawT = clamp((now - startTime) / duration, 0, 1);
      const p = evaluateEasing('natural', rawT);

      outLayer.style.opacity = String(clamp(1 - p * 1.45, 0, 1).toFixed(3));
      outLayer.style.transform = `translate3d(${(sign * shiftPx * p).toFixed(1)}px, 0, 0)`;

      if (incomingRoot) {
        const rootOp = clamp((p - 0.08) / 0.92, 0, 1);
        incomingRoot.style.opacity = String(rootOp.toFixed(3));
        incomingRoot.style.transform = `translate3d(${(-sign * shiftPx * 0.55 * (1 - p)).toFixed(1)}px, 0, 0)`;
      }

      for (const item of paraTargets) {
        const localT = clamp((rawT - item.delayRatio) / Math.max(0.25, 1 - item.delayRatio), 0, 1);
        const lp = evaluateEasing('standard', localT);
        const localShift = (-sign * shiftPx * 0.45 * (1 - lp)).toFixed(1);
        item.el.style.transform = `translate3d(${localShift}px, 0, 0)`;
        item.el.style.opacity = String(clamp(0.4 + 0.6 * lp, 0, 1).toFixed(3));
      }

      if (rawT < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        finish(false);
      }
    };

    rafId = requestAnimationFrame(tick);
  });
}
