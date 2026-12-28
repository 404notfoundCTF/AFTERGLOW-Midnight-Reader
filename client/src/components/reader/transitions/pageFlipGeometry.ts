import type { ShadowLevel, SlideDirectionPref, TransitionLevel } from '../../../types';
import type { ReadingLayoutMode, ThemePaperPalette, TurnDirection } from './types';

export interface Point2D {
  x: number;
  y: number;
}

export interface SinglePageCurlGeometry {
  progress: number;
  corner: 'bottom-right' | 'bottom-left';
  tip: Point2D;
  creaseStart: Point2D;
  creaseEnd: Point2D;
  creaseMid: Point2D;
  creaseAngleDeg: number;
  creaseLength: number;
  foldDepth: number;
  /** 保留未掀起的正面多边形，CSS clip-path: polygon(...) */
  frontClipPolygon: string;
  /** 翻起的纸背折角多边形，CSS clip-path: polygon(...) */
  backClipPolygon: string;
  /** 纸背反射矩阵：使背面镜像或局部透出微弱反印而保持方向自然 */
  curlFactor: number;
  archLiftPx: number;
  highlightOffsetPct: number;
  shadowSpreadPx: number;
}

export interface DualSpineFlipGeometry {
  progress: number;
  phase: 'peel' | 'settle';
  /** 正在翻转的单页（只翻半边，绝不整页双栏一起转） */
  activeLeaf: 'right' | 'left';
  /** 书脊固定中线 X 坐标（严格锁定在 W/2，绝不随翻页偏移） */
  spineX: number;
  /** 连续旋转角：right leaf 为 0 -> -180deg，left leaf 为 0 -> +180deg */
  rotateYDeg: number;
  /** 动态光影强度：仅用于 GPU transform/opacity，不触发布局重排 */
  frontShadeOpacity: number;
  backShadeOpacity: number;
  leftCastOpacity: number;
  leftCastScaleX: number;
  rightCastOpacity: number;
  rightCastScaleX: number;
  highlightOpacity: number;
  highlightShiftRatio: number;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

export function curlFactorFromLevel(level: TransitionLevel): number {
  switch (level) {
    case 'light':
      return 0.65;
    case 'strong':
      return 1.38;
    case 'normal':
    default:
      return 1.0;
  }
}

export function shadowFactorFromLevel(level: ShadowLevel): number {
  switch (level) {
    case 'off':
      return 0;
    case 'soft':
      return 0.55;
    case 'strong':
      return 1.4;
    case 'normal':
    default:
      return 1.0;
  }
}

/**
 * 计算右下角 / 左下角感应热区大小（48~72px，随页面尺寸自适应）
 */
export function computeCornerHotZone(width: number, height: number): number {
  const minDim = Math.min(Math.max(1, width), Math.max(1, height));
  return Math.round(clamp(minDim * 0.095, 48, 72));
}

/**
 * 计算平移视觉方向符号：
 *  - `next` 默认向左移动（内容向左推入，符号 -1）；竖排遵循从右向左阅读方向（next 向右掀页推进上一列，即内容向右错动符号 +1 或自然接续）
 *  - 用户在横排模式下可显式指定 ltr / rtl，竖排强制保持符合 RTL 阅读顺序的方向。
 */
export function resolveSlideSign(
  direction: TurnDirection,
  mode: ReadingLayoutMode,
  pref: SlideDirectionPref,
): 1 | -1 {
  if (mode === 'vertical') {
    // 竖排：从右向左翻页；下一页是从左侧拉入（或当前页向右推出）
    return direction === 'next' ? 1 : -1;
  }
  const baseSign = direction === 'next' ? -1 : 1;
  if (pref === 'ltr') return direction === 'next' ? 1 : -1;
  if (pref === 'rtl') return direction === 'next' ? -1 : 1;
  return baseSign;
}

/**
 * 判断拖动释放后是否应当完成翻页，否则弹性回弹
 */
export function shouldCommitFlip(
  progress: number,
  velocityPxPerMs: number,
  thresholdPct: number,
  isReversing: boolean,
): boolean {
  if (isReversing) return false;
  const threshold = clamp(thresholdPct, 25, 60) / 100;
  if (progress >= threshold) return true;
  // 快速轻扫手势：只要正向推进超过 12% 且释放瞬时速度明显即可完成
  if (velocityPxPerMs >= 0.48 && progress >= 0.12) return true;
  return false;
}

function reflectPointAcrossLine(p: Point2D, a: Point2D, b: Point2D): Point2D {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return { ...p };
  const apx = p.x - a.x;
  const apy = p.y - a.y;
  const proj = (apx * dx + apy * dy) / lenSq;
  const footX = a.x + proj * dx;
  const footY = a.y + proj * dy;
  return { x: 2 * footX - p.x, y: 2 * footY - p.y };
}

/**
 * Sutherland–Hodgman 多边形半平面裁剪：保留 `nx * x + ny * y + c >= 0` 的一侧
 */
function clipPolygonHalfPlane(poly: Point2D[], nx: number, ny: number, c: number): Point2D[] {
  if (poly.length === 0) return [];
  const out: Point2D[] = [];
  for (let i = 0; i < poly.length; i++) {
    const curr = poly[i];
    const prev = poly[(i + poly.length - 1) % poly.length];
    const dCurr = nx * curr.x + ny * curr.y + c;
    const dPrev = nx * prev.x + ny * prev.y + c;
    const inCurr = dCurr >= -1e-4;
    const inPrev = dPrev >= -1e-4;

    if (inCurr !== inPrev) {
      const denom = dPrev - dCurr;
      const t = Math.abs(denom) < 1e-7 ? 0.5 : dPrev / denom;
      out.push({
        x: prev.x + (curr.x - prev.x) * t,
        y: prev.y + (curr.y - prev.y) * t,
      });
    }
    if (inCurr) out.push(curr);
  }
  return out;
}

function formatClipPolygon(points: Point2D[], width: number, height: number): string {
  if (points.length < 3 || width <= 0 || height <= 0) return 'polygon(0% 0%, 0% 0%, 0% 0%)';
  const parts = points.map((pt) => {
    const px = ((pt.x / width) * 100).toFixed(2);
    const py = ((pt.y / height) * 100).toFixed(2);
    return `${px}% ${py}%`;
  });
  return `polygon(${parts.join(', ')})`;
}

/**
 * 单页几何纸张卷曲计算：
 * 由右下角（或竖排左下角）拖动顶点 `(tipX, tipY)` 求垂直平分折痕线，并严格约束纸脊不脱节。
 */
export function computeSinglePageCurl(
  width: number,
  height: number,
  rawTipX: number,
  rawTipY: number,
  corner: 'bottom-right' | 'bottom-left',
  curlLevel: TransitionLevel,
): SinglePageCurlGeometry {
  const w = Math.max(120, width);
  const h = Math.max(120, height);
  const curlFactor = curlFactorFromLevel(curlLevel);

  const origin: Point2D = corner === 'bottom-right' ? { x: w, y: h } : { x: 0, y: h };
  const spineAnchorX = corner === 'bottom-right' ? 0 : w;

  // 约束拖动尖端：防止纸张沿书脊断裂或飞出视口过远
  let tipX = clamp(rawTipX, -w * 0.92, w * 1.05);
  let tipY = clamp(rawTipY, h * 0.08, h * 1.06);

  // 如果是轻微拖动/初始状态，给一个极小正偏移防止零除
  if (Math.hypot(tipX - origin.x, tipY - origin.y) < 1.5) {
    tipX = corner === 'bottom-right' ? w - 1.5 : 1.5;
    tipY = h - 1.5;
  }

  // 约束书脊半径（装订线左侧不动，翻起尖端与左上/右上锚点距离不超过对角线约束）
  const topSpine: Point2D = { x: spineAnchorX, y: 0 };
  const maxSpineRadius = Math.hypot(w, h) * 0.99;
  const distToTopSpine = Math.hypot(tipX - topSpine.x, tipY - topSpine.y);
  if (distToTopSpine > maxSpineRadius) {
    const scale = maxSpineRadius / distToTopSpine;
    tipX = topSpine.x + (tipX - topSpine.x) * scale;
    tipY = topSpine.y + (tipY - topSpine.y) * scale;
  }

  const bottomSpine: Point2D = { x: spineAnchorX, y: h };
  const distToBottomSpine = Math.hypot(tipX - bottomSpine.x, tipY - bottomSpine.y);
  if (distToBottomSpine > w * 0.995) {
    const scale = (w * 0.995) / distToBottomSpine;
    tipX = bottomSpine.x + (tipX - bottomSpine.x) * scale;
    tipY = bottomSpine.y + (tipY - bottomSpine.y) * scale;
  }

  // 垂直平分折痕：所有点满足 (P - mid) · (origin - tip) = 0
  const midX = (origin.x + tipX) * 0.5;
  const midY = (origin.y + tipY) * 0.5;
  const vx = origin.x - tipX;
  const vy = origin.y - tipY;
  const vLen = Math.max(1e-4, Math.hypot(vx, vy));
  const nx = -vx / vLen;
  const ny = -vy / vLen;
  // nx*x + ny*y + c >= 0 表示「未掀起页面正面」一侧（包含书脊侧）
  const c = -(nx * midX + ny * midY);

  // 确保书脊角 (spineAnchorX, h) 在正面侧（d >= 0），若被反转则调转法线
  const dSpine = nx * spineAnchorX + ny * h + c;
  const fnx = dSpine >= 0 ? nx : -nx;
  const fny = dSpine >= 0 ? ny : -ny;
  const fc = dSpine >= 0 ? c : -c;

  const rect: Point2D[] = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];

  // 正面保留区域 & 掀起折角区域
  const frontPoly = clipPolygonHalfPlane(rect, fnx, fny, fc);
  const peeledOriginPoly = clipPolygonHalfPlane(rect, -fnx, -fny, -fc);

  // 计算折痕线两端交点（frontPoly 落在直线上的顶点）
  const creasePts: Point2D[] = [];
  for (const pt of frontPoly) {
    if (Math.abs(fnx * pt.x + fny * pt.y + fc) < 0.75) {
      if (!creasePts.some((q) => Math.hypot(q.x - pt.x, q.y - pt.y) < 1)) {
        creasePts.push(pt);
      }
    }
  }

  const creaseStart = creasePts[0] ?? { x: midX, y: h };
  const creaseEnd = creasePts[1] ?? { x: w, y: midY };
  const creaseMid = {
    x: (creaseStart.x + creaseEnd.x) * 0.5,
    y: (creaseStart.y + creaseEnd.y) * 0.5,
  };
  const creaseAngleDeg = (Math.atan2(creaseEnd.y - creaseStart.y, creaseEnd.x - creaseStart.x) * 180) / Math.PI;
  const creaseLength = Math.hypot(creaseEnd.x - creaseStart.x, creaseEnd.y - creaseStart.y);

  // 将被掀起的正面角按折痕线对称反射为纸背形状
  const reflectedBack = peeledOriginPoly.map((p) => reflectPointAcrossLine(p, creaseStart, creaseEnd));

  const dragDist = Math.hypot(origin.x - tipX, origin.y - tipY);
  const maxTravel = w * 1.48;
  const progress = clamp(dragDist / maxTravel, 0, 1);
  const foldDepth = clamp(dragDist * 0.5 * curlFactor, 0, Math.min(w, h) * 0.85);
  const archLiftPx = Math.sin(progress * Math.PI) * 18 * curlFactor;

  return {
    progress,
    corner,
    tip: { x: tipX, y: tipY },
    creaseStart,
    creaseEnd,
    creaseMid,
    creaseAngleDeg,
    creaseLength,
    foldDepth,
    frontClipPolygon: formatClipPolygon(frontPoly, w, h),
    backClipPolygon: formatClipPolygon(reflectedBack, w, h),
    curlFactor,
    archLiftPx,
    highlightOffsetPct: clamp(32 + curlFactor * 14, 24, 65),
    shadowSpreadPx: clamp(18 + dragDist * 0.14 * curlFactor, 8, 96),
  };
}

/**
 * 双栏对开书籍单叶翻动几何（统一书本坐标系：左页 [0, W/2]、右页 [W/2, W]、固定书脊 x = W/2）
 * 纸张以连续 0 -> ∓180° 围绕中线书脊旋转，过 90° 时无坐标跳变，绝不脱离或平移书脊。
 */
export function computeDualSpineFlip(
  width: number,
  _height: number,
  rawProgress: number,
  direction: TurnDirection,
  mode: ReadingLayoutMode,
  curlLevel: TransitionLevel,
): DualSpineFlipGeometry {
  const progress = clamp(rawProgress, 0, 1);
  const curlFactor = curlFactorFromLevel(curlLevel);
  const spineX = Math.round(Math.max(120, width) * 0.5);
  const verticalRtl = mode === 'vertical';

  // 横排双栏：next 翻右页向左（activeLeaf='right'）；prev 翻左页向右（activeLeaf='left'）
  const activeLeaf: 'right' | 'left' =
    direction === 'next' ? (verticalRtl ? 'left' : 'right') : verticalRtl ? 'right' : 'left';

  const phase: 'peel' | 'settle' = progress <= 0.5 ? 'peel' : 'settle';
  // 连续旋转：右叶 0° -> -180°，左叶 0° -> +180°，正反两面一次性挂载，无 90° 跳变
  const rotateYDeg = activeLeaf === 'right' ? -progress * 180 : progress * 180;

  const archFactor = Math.sin(progress * Math.PI);
  const peelArch = progress < 0.5 ? Math.sin((progress / 0.5) * Math.PI * 0.5) : 0;
  const settleArch = progress >= 0.5 ? Math.sin(((1 - progress) / 0.5) * Math.PI * 0.5) : 0;

  const frontShadeOpacity = progress < 0.5 ? clamp(peelArch * 0.42 * curlFactor, 0, 0.55) : 0;
  const backShadeOpacity = progress >= 0.5 ? clamp(settleArch * 0.42 * curlFactor, 0, 0.55) : 0;

  let leftCastOpacity = 0;
  let leftCastScaleX = 0.25;
  let rightCastOpacity = 0;
  let rightCastScaleX = 0.25;

  if (activeLeaf === 'right') {
    rightCastOpacity = progress < 0.5 ? clamp((1 - progress * 2) * 0.52 * curlFactor + archFactor * 0.16, 0, 0.65) : 0;
    rightCastScaleX = clamp(0.4 + archFactor * 0.72 * curlFactor, 0.25, 1.35);
    leftCastOpacity = progress >= 0.5 ? clamp(settleArch * 0.54 * curlFactor, 0, 0.65) : 0;
    leftCastScaleX = clamp(0.35 + (1 - progress) * 1.15 * curlFactor, 0.25, 1.35);
  } else {
    leftCastOpacity = progress < 0.5 ? clamp((1 - progress * 2) * 0.52 * curlFactor + archFactor * 0.16, 0, 0.65) : 0;
    leftCastScaleX = clamp(0.4 + archFactor * 0.72 * curlFactor, 0.25, 1.35);
    rightCastOpacity = progress >= 0.5 ? clamp(settleArch * 0.54 * curlFactor, 0, 0.65) : 0;
    rightCastScaleX = clamp(0.35 + (1 - progress) * 1.15 * curlFactor, 0.25, 1.35);
  }

  return {
    progress,
    phase,
    activeLeaf,
    spineX,
    rotateYDeg,
    frontShadeOpacity,
    backShadeOpacity,
    leftCastOpacity,
    leftCastScaleX,
    rightCastOpacity,
    rightCastScaleX,
    highlightOpacity: clamp(archFactor * 0.36 * curlFactor, 0, 0.6),
    highlightShiftRatio: progress,
  };
}

/**
 * 基于当前阅读主题推导完全不透明且视觉协调的纸张背面色
 */
export function buildThemePaperPalette(palette: {
  bg: string;
  surface: string;
  text: string;
  accent: string;
  border: string;
}): ThemePaperPalette {
  const hex = palette.bg.trim();
  const isDark = isColorDark(hex);
  const backPaperBg = isDark ? shiftHexLuminance(hex, +11) : shiftHexLuminance(hex, -6);
  const backPaperEdge = isDark ? shiftHexLuminance(hex, +18) : shiftHexLuminance(hex, -14);
  return {
    bg: palette.bg,
    surface: palette.surface,
    text: palette.text,
    accent: palette.accent,
    border: palette.border,
    isDark,
    backPaperBg,
    backPaperEdge,
  };
}

function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = hex.replace('#', '').trim();
  if (clean.length === 3) {
    const r = Number.parseInt(clean[0] + clean[0], 16);
    const g = Number.parseInt(clean[1] + clean[1], 16);
    const b = Number.parseInt(clean[2] + clean[2], 16);
    return Number.isNaN(r + g + b) ? null : [r, g, b];
  }
  if (clean.length >= 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    return Number.isNaN(r + g + b) ? null : [r, g, b];
  }
  return null;
}

function isColorDark(hex: string): boolean {
  const rgb = parseHexRgb(hex);
  if (!rgb) return true;
  const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
  return lum < 0.52;
}

function shiftHexLuminance(hex: string, delta: number): string {
  const rgb = parseHexRgb(hex);
  if (!rgb) return delta >= 0 ? '#181717' : '#EAE3D2';
  const [r, g, b] = rgb.map((c) => Math.round(clamp(c + delta, 12, 248)));
  return `rgb(${r}, ${g}, ${b})`;
}
