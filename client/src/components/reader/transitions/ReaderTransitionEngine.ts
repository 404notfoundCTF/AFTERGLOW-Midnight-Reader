import type { ReaderAnimationSettings } from '../../../types';
import { isAnimationActive } from '../../../utils/pageTurnSettings';
import {
  type ActiveTransitionHandle,
  runCoverTransition,
  runFadeTransition,
  runParagraphContinuityTransition,
  runSmoothSlideTransition,
} from './adapters';
import type { TransitionPerfSample, TransitionRunRequest, TransitionRunResult } from './types';
import { WebPageFlipEngine, type WebPageFlipCallbacks } from './WebPageFlipEngine';

export class ReaderTransitionEngine {
  readonly pageFlipEngine: WebPageFlipEngine;
  private activeHandle: ActiveTransitionHandle | null = null;
  private settings: ReaderAnimationSettings;

  constructor(
    initialSettings: ReaderAnimationSettings,
    pageFlipCallbacks: Omit<WebPageFlipCallbacks, 'getSettings'>,
  ) {
    this.settings = initialSettings;
    this.pageFlipEngine = new WebPageFlipEngine({
      ...pageFlipCallbacks,
      getSettings: () => this.settings,
    });
  }

  getSettings(): ReaderAnimationSettings {
    return this.settings;
  }

  /**
   * 实时更新设置：如果此时刚好有进行中的翻页动画，先安全结束它再更新配置，
   * 绝不会把页面卡在半翻转状态。
   */
  updateSettings(next: ReaderAnimationSettings): void {
    this.cancelInFlight();
    this.settings = next;
  }

  cancelInFlight(): void {
    if (this.activeHandle) {
      this.activeHandle.cancel();
      this.activeHandle = null;
    }
    this.pageFlipEngine.cancel();
  }

  async run(request: Omit<TransitionRunRequest, 'settings'>): Promise<TransitionRunResult> {
    const fullReq: TransitionRunRequest = {
      ...request,
      settings: this.settings,
    };

    // 先安全结束前一帧未落定的动画（快速连翻不堵塞、不撕裂）
    this.cancelInFlight();

    // 优先级：总开关关闭 OR 选择「无动画」 -> 立即切换
    if (!isAnimationActive(this.settings)) {
      const moved = await fullReq.commitTarget();
      return { moved, cancelled: false };
    }

    let result: TransitionRunResult;
    const setHandle = (h: ActiveTransitionHandle) => {
      this.activeHandle = h;
    };

    switch (this.settings.effect) {
      case 'page-flip':
        result = await this.pageFlipEngine.animateTurn(
          fullReq.direction,
          fullReq.outgoingSnapshot,
          fullReq.commitTarget,
        );
        break;
      case 'cover':
        result = await runCoverTransition(fullReq, setHandle);
        break;
      case 'fade':
        result = await runFadeTransition(fullReq, setHandle);
        break;
      case 'paragraph':
        result = await runParagraphContinuityTransition(fullReq, setHandle);
        break;
      case 'smooth-slide':
      default:
        result = await runSmoothSlideTransition(fullReq, setHandle);
        break;
    }

    this.activeHandle = null;
    if (result.perf) {
      recordTransitionPerf(result.perf);
      fullReq.overlayHost.dataset.lastPerf = JSON.stringify(result.perf);
      fullReq.overlayHost.dataset.perfHistory = JSON.stringify((window.__MA_TRANSITION_PERF__ || []).slice(-10));
    }
    return result;
  }

  destroy(): void {
    this.cancelInFlight();
    this.pageFlipEngine.detach();
  }
}

export function recordTransitionPerf(sample: TransitionPerfSample): void {
  if (typeof window === 'undefined') return;
  const list = (window.__MA_TRANSITION_PERF__ ??= []);
  list.push(sample);
  if (list.length > 30) {
    list.splice(0, list.length - 30);
  }
}
