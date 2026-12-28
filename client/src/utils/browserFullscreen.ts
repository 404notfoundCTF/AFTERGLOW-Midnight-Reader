import { useEffect, useState } from 'react';

/**
 * 浏览器原生全屏（F11 / Edge 全屏窗口）检测。
 *
 * Chromium/Edge 在 F11 全屏时会隐藏地址栏与标签栏，但屏幕顶部那条"隐藏栏"区域
 * 在部分配置下（已确认：Edge 开启垂直标签页）会吞掉页面元素的点击：
 * 鼠标悬停有高亮、点击事件却不会送给页面。页面自身无法拦截（事件根本没到达），
 * 唯一可靠的办法是把交互控件挪到该区域之外。
 *
 * 页面无法直接感知 F11（document.fullscreenElement 为 null），但浏览器全屏时
 * 视口尺寸会等于屏幕尺寸，可据此近似判断。
 */
export function isBrowserFullscreen(): boolean {
  if (typeof window === 'undefined' || typeof screen === 'undefined') return false;
  const sw = screen.width || window.screen?.width || 0;
  const sh = screen.height || window.screen?.height || 0;
  if (sw <= 0 || sh <= 0) return false;
  return window.innerWidth >= sw - 1 && window.innerHeight >= sh - 1;
}

/** 浏览器全屏时顶部需要让出的高度（隐藏的浏览器栏 ≈ 32–40px） */
export const BROWSER_FULLSCREEN_TOP_SAFE = 40;

/** 返回当前应让出的顶部高度（px）：仅浏览器全屏时为 40，否则为 0 */
export function useBrowserFullscreenTopInset(): number {
  const [inset, setInset] = useState<number>(() =>
    isBrowserFullscreen() ? BROWSER_FULLSCREEN_TOP_SAFE : 0,
  );

  useEffect(() => {
    const update = () => {
      setInset(isBrowserFullscreen() ? BROWSER_FULLSCREEN_TOP_SAFE : 0);
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('fullscreenchange', update);
    window.addEventListener('orientationchange', update);
    // 浏览器缩放 / 窗口在不同 DPI 的显示器之间移动时屏幕尺寸可能变化
    const screenTarget = window.screen as Screen & {
      addEventListener?: (type: string, listener: EventListener) => void;
      removeEventListener?: (type: string, listener: EventListener) => void;
    };
    screenTarget?.addEventListener?.('change', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('fullscreenchange', update);
      window.removeEventListener('orientationchange', update);
      screenTarget?.removeEventListener?.('change', update);
    };
  }, []);

  return inset;
}
