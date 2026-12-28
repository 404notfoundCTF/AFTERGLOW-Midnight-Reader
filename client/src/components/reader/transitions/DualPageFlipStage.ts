import type { ReaderAnimationSettings } from '../../../types';
import { computeDualSpineFlip, shadowFactorFromLevel } from './pageFlipGeometry';
import { syncMountedSnapshotScroll } from './snapshotCapture';
import type { ReadingLayoutMode, ThemePaperPalette, TurnDirection } from './types';

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

export interface DualPageFlipStageOptions {
  hostEl: HTMLElement;
  width: number;
  height: number;
  direction: TurnDirection;
  mode: ReadingLayoutMode;
  palette: ThemePaperPalette;
  settings: ReaderAnimationSettings;
  outgoingSpread: HTMLElement;
  /** 若已知下一/上一对开页内容则一次性填充；为空时先垫协调纸面，待 commitTurn 后调用 setIncomingSpread 补入 */
  incomingSpread?: HTMLElement | null;
}

/**
 * 双栏对开专用 3D 纸张翻页舞台：
 *
 * 严格遵循统一书本坐标系 (W × H)：
 *  - 左半区 [0, spineX]，右半区 [spineX, W]，中心书脊固定在 spineX = Math.round(W / 2)
 *  - 不绘制任何额外书脊线条（唯一书脊由 ReaderView 的 z-[20] .ma-book-gutter 承担）
 *  - 静态左页 / 静态右页 / 旋转纸叶正反面 / 动态投影层 全部在动画开始前一次性构建
 *  - 每帧仅更新合成层属性 (transform / opacity)，零 DOM 克隆、零 Layout、零渐变字符串重建
 */
export class DualPageFlipStage {
  readonly rootEl: HTMLDivElement;
  readonly width: number;
  readonly height: number;
  readonly spineX: number;
  readonly rightW: number;

  private readonly direction: TurnDirection;
  private readonly mode: ReadingLayoutMode;
  private readonly palette: ThemePaperPalette;
  private readonly settings: ReaderAnimationSettings;

  private readonly leftStaticEl: HTMLDivElement;
  private readonly rightStaticEl: HTMLDivElement;
  private readonly leftCastEl: HTMLDivElement;
  private readonly rightCastEl: HTMLDivElement;
  private readonly leafContainerEl: HTMLDivElement;
  private readonly frontFaceEl: HTMLDivElement;
  private readonly backFaceEl: HTMLDivElement;
  private readonly frontShadeEl: HTMLDivElement;
  private readonly backContentHost: HTMLDivElement;
  private readonly backShadeEl: HTMLDivElement;
  private readonly frontHighlightEl: HTMLDivElement;
  private readonly backHighlightEl: HTMLDivElement;

  private disposed = false;

  constructor(opts: DualPageFlipStageOptions) {
    this.width = Math.max(240, opts.width);
    this.height = Math.max(160, opts.height);
    this.spineX = Math.round(this.width * 0.5);
    this.rightW = this.width - this.spineX;
    this.direction = opts.direction;
    this.mode = opts.mode;
    this.palette = opts.palette;
    this.settings = opts.settings;

    const root = document.createElement('div');
    root.className = `ma-dual-flip-stage ma-paper-tex-${opts.settings.paperTexture}`;
    root.style.position = 'absolute';
    root.style.left = '0';
    root.style.top = '0';
    root.style.width = `${this.width}px`;
    root.style.height = `${this.height}px`;
    root.style.overflow = 'hidden';
    root.style.pointerEvents = 'none';
    root.style.perspective = '2200px';
    root.style.perspectiveOrigin = `${this.spineX}px 50%`;
    root.style.contain = 'layout style paint';

    const activeLeaf = computeDualSpineFlip(
      this.width,
      this.height,
      0,
      this.direction,
      this.mode,
      this.settings.flipCurl,
    ).activeLeaf;

    // 1. 左侧静态页 [0, spineX]
    const leftStatic = document.createElement('div');
    leftStatic.style.position = 'absolute';
    leftStatic.style.left = '0';
    leftStatic.style.top = '0';
    leftStatic.style.width = `${this.spineX}px`;
    leftStatic.style.height = `${this.height}px`;
    leftStatic.style.overflow = 'hidden';
    leftStatic.style.zIndex = '2';
    leftStatic.style.contain = 'layout style paint';

    // 2. 右侧静态页 [spineX, W]
    const rightStatic = document.createElement('div');
    rightStatic.style.position = 'absolute';
    rightStatic.style.left = `${this.spineX}px`;
    rightStatic.style.top = '0';
    rightStatic.style.width = `${this.rightW}px`;
    rightStatic.style.height = `${this.height}px`;
    rightStatic.style.overflow = 'hidden';
    rightStatic.style.zIndex = '2';
    rightStatic.style.contain = 'layout style paint';

    // 分配两侧静态页内容：
    //  - 下一页 (activeLeaf='right'): 左页显示当前左半边；右页显示下组右半边（若暂空则在揭开时先垫纸面，提交后透出真页）
    //  - 上一页 (activeLeaf='left'):  右页显示当前右半边；左页显示上组左半边
    if (activeLeaf === 'right') {
      leftStatic.style.backgroundColor = this.palette.bg;
      leftStatic.appendChild(this.mountHalf(opts.outgoingSpread, 'left'));
      if (opts.incomingSpread) {
        rightStatic.style.backgroundColor = this.palette.bg;
        rightStatic.appendChild(this.mountHalf(opts.incomingSpread, 'right'));
      } else {
        rightStatic.style.backgroundColor = this.palette.bg;
      }
    } else {
      rightStatic.style.backgroundColor = this.palette.bg;
      rightStatic.appendChild(this.mountHalf(opts.outgoingSpread, 'right'));
      if (opts.incomingSpread) {
        leftStatic.style.backgroundColor = this.palette.bg;
        leftStatic.appendChild(this.mountHalf(opts.incomingSpread, 'left'));
      } else {
        leftStatic.style.backgroundColor = this.palette.bg;
      }
    }

    // 3. 两侧预先创建好的静态渐变投影层（仅改 GPU scaleX 与 opacity，绝不重算梯度字符串或宽度）
    const leftCast = document.createElement('div');
    leftCast.style.position = 'absolute';
    leftCast.style.top = '0';
    leftCast.style.right = '0';
    leftCast.style.width = `${Math.min(Math.round(this.spineX * 0.45), 140)}px`;
    leftCast.style.height = `${this.height}px`;
    leftCast.style.pointerEvents = 'none';
    leftCast.style.zIndex = '4';
    leftCast.style.transformOrigin = 'right center';
    leftCast.style.opacity = '0';
    leftCast.style.willChange = 'transform, opacity';
    leftCast.style.background = `linear-gradient(270deg, rgba(0,0,0,${this.palette.isDark ? '0.58' : '0.30'}) 0%, rgba(0,0,0,${this.palette.isDark ? '0.22' : '0.10'}) 45%, rgba(0,0,0,0) 100%)`;
    leftStatic.appendChild(leftCast);

    const rightCast = document.createElement('div');
    rightCast.style.position = 'absolute';
    rightCast.style.top = '0';
    rightCast.style.left = '0';
    rightCast.style.width = `${Math.min(Math.round(this.rightW * 0.45), 140)}px`;
    rightCast.style.height = `${this.height}px`;
    rightCast.style.pointerEvents = 'none';
    rightCast.style.zIndex = '4';
    rightCast.style.transformOrigin = 'left center';
    rightCast.style.opacity = '0';
    rightCast.style.willChange = 'transform, opacity';
    rightCast.style.background = `linear-gradient(90deg, rgba(0,0,0,${this.palette.isDark ? '0.58' : '0.30'}) 0%, rgba(0,0,0,${this.palette.isDark ? '0.22' : '0.10'}) 45%, rgba(0,0,0,0) 100%)`;
    rightStatic.appendChild(rightCast);

    // 4. 正在翻转的双面 3D 纸叶（轴心严格锁定在中线 spineX，绝不发生垂直漂移或中途切换 left）
    const leafContainer = document.createElement('div');
    leafContainer.style.position = 'absolute';
    leafContainer.style.top = '0';
    leafContainer.style.left = activeLeaf === 'right' ? `${this.spineX}px` : '0px';
    leafContainer.style.width = `${activeLeaf === 'right' ? this.rightW : this.spineX}px`;
    leafContainer.style.height = `${this.height}px`;
    leafContainer.style.transformOrigin = activeLeaf === 'right' ? '0% 50%' : '100% 50%';
    leafContainer.style.transformStyle = 'preserve-3d';
    leafContainer.style.zIndex = '6';
    leafContainer.style.willChange = 'transform';

    // 4A. 纸叶正面（朝向初始一侧）
    const frontFace = document.createElement('div');
    frontFace.style.position = 'absolute';
    frontFace.style.inset = '0';
    frontFace.style.overflow = 'hidden';
    frontFace.style.backgroundColor = this.palette.bg;
    frontFace.style.backfaceVisibility = 'hidden';
    frontFace.style.webkitBackfaceVisibility = 'hidden';
    frontFace.style.transform = 'rotateY(0deg)';
    frontFace.appendChild(this.mountHalf(opts.outgoingSpread, activeLeaf));

    const frontShade = document.createElement('div');
    frontShade.style.position = 'absolute';
    frontShade.style.inset = '0';
    frontShade.style.pointerEvents = 'none';
    frontShade.style.opacity = '0';
    frontShade.style.willChange = 'opacity';
    frontShade.style.background =
      activeLeaf === 'right'
        ? 'linear-gradient(90deg, rgba(0,0,0,0.42) 0%, rgba(0,0,0,0.06) 22%, rgba(255,255,255,0.07) 58%, rgba(0,0,0,0.18) 100%)'
        : 'linear-gradient(270deg, rgba(0,0,0,0.42) 0%, rgba(0,0,0,0.06) 22%, rgba(255,255,255,0.07) 58%, rgba(0,0,0,0.18) 100%)';
    frontFace.appendChild(frontShade);

    const frontHi = this.buildHighlightBand(activeLeaf === 'right' ? this.rightW : this.spineX);
    frontFace.appendChild(frontHi);

    // 4B. 纸叶背面（随主题协调的不透明纸色 + 落定后的对侧目标页，一次性挂入，无需在 90° 时重构 DOM）
    const backFace = document.createElement('div');
    backFace.className = `ma-flip-back ma-paper-tex-${opts.settings.paperTexture}`;
    backFace.style.position = 'absolute';
    backFace.style.inset = '0';
    backFace.style.overflow = 'hidden';
    backFace.style.backgroundColor = this.palette.backPaperBg;
    backFace.style.backfaceVisibility = 'hidden';
    backFace.style.webkitBackfaceVisibility = 'hidden';
    backFace.style.transform = 'rotateY(180deg)';

    const backContentHost = document.createElement('div');
    backContentHost.style.position = 'absolute';
    backContentHost.style.inset = '0';
    backContentHost.style.overflow = 'hidden';
    if (opts.incomingSpread) {
      const targetSide = activeLeaf === 'right' ? 'left' : 'right';
      backContentHost.appendChild(this.mountHalf(opts.incomingSpread, targetSide));
    }
    backFace.appendChild(backContentHost);

    const backShade = document.createElement('div');
    backShade.style.position = 'absolute';
    backShade.style.inset = '0';
    backShade.style.pointerEvents = 'none';
    backShade.style.opacity = '0';
    backShade.style.willChange = 'opacity';
    backShade.style.background =
      activeLeaf === 'right'
        ? 'linear-gradient(270deg, rgba(0,0,0,0.42) 0%, rgba(0,0,0,0.06) 24%, rgba(255,255,255,0.08) 62%, rgba(0,0,0,0.18) 100%)'
        : 'linear-gradient(90deg, rgba(0,0,0,0.42) 0%, rgba(0,0,0,0.06) 24%, rgba(255,255,255,0.08) 62%, rgba(0,0,0,0.18) 100%)';
    backFace.appendChild(backShade);

    const backHi = this.buildHighlightBand(activeLeaf === 'right' ? this.spineX : this.rightW);
    backFace.appendChild(backHi);

    leafContainer.appendChild(frontFace);
    leafContainer.appendChild(backFace);

    root.appendChild(leftStatic);
    root.appendChild(rightStatic);
    root.appendChild(leafContainer);
    opts.hostEl.appendChild(root);

    syncMountedSnapshotScroll(leftStatic);
    syncMountedSnapshotScroll(rightStatic);
    syncMountedSnapshotScroll(frontFace);
    syncMountedSnapshotScroll(backContentHost);

    this.rootEl = root;
    this.leftStaticEl = leftStatic;
    this.rightStaticEl = rightStatic;
    this.leftCastEl = leftCast;
    this.rightCastEl = rightCast;
    this.leafContainerEl = leafContainer;
    this.frontFaceEl = frontFace;
    this.backFaceEl = backFace;
    this.frontShadeEl = frontShade;
    this.backContentHost = backContentHost;
    this.backShadeEl = backShade;
    this.frontHighlightEl = frontHi;
    this.backHighlightEl = backHi;
  }

  private mountHalf(spreadSnapshot: HTMLElement, side: 'left' | 'right'): HTMLDivElement {
    const holder = document.createElement('div');
    holder.style.position = 'absolute';
    holder.style.top = '0';
    holder.style.left = side === 'left' ? '0px' : `-${this.spineX}px`;
    holder.style.width = `${this.width}px`;
    holder.style.height = `${this.height}px`;
    holder.style.overflow = 'hidden';
    const cloned = spreadSnapshot.cloneNode(true) as HTMLElement;
    cloned.style.position = 'absolute';
    cloned.style.left = '0';
    cloned.style.top = '0';
    cloned.style.width = `${this.width}px`;
    cloned.style.height = `${this.height}px`;
    holder.appendChild(cloned);
    return holder;
  }

  private buildHighlightBand(leafWidth: number): HTMLDivElement {
    const hi = document.createElement('div');
    hi.style.position = 'absolute';
    hi.style.top = '0';
    hi.style.left = '0';
    hi.style.width = `${Math.max(44, Math.round(leafWidth * 0.16))}px`;
    hi.style.height = `${this.height}px`;
    hi.style.pointerEvents = 'none';
    hi.style.opacity = '0';
    hi.style.willChange = 'transform, opacity';
    hi.style.background = this.palette.isDark
      ? 'linear-gradient(90deg, rgba(224,188,136,0) 0%, rgba(224,188,136,0.12) 50%, rgba(224,188,136,0) 100%)'
      : 'linear-gradient(90deg, rgba(255,255,255,0) 0%, rgba(255,255,255,0.42) 50%, rgba(255,255,255,0) 100%)';
    return hi;
  }

  /**
   * 仅当交互拖动初起时尚未拿到目标对开页、并在松手提交 commitTurn 后补入真实新页时调用。
   * 不影响正在运行的 rotateY 坐标，保证零闪烁落定。
   */
  setIncomingSpread(incomingSpread: HTMLElement | null): void {
    if (this.disposed) return;
    const activeLeaf = computeDualSpineFlip(
      this.width,
      this.height,
      0,
      this.direction,
      this.mode,
      this.settings.flipCurl,
    ).activeLeaf;

    if (incomingSpread) {
      // 补入纸叶背面的目标对侧文字
      this.backContentHost.innerHTML = '';
      const backSide = activeLeaf === 'right' ? 'left' : 'right';
      this.backContentHost.appendChild(this.mountHalf(incomingSpread, backSide));
      syncMountedSnapshotScroll(this.backContentHost);
    }

    // 露出静止底层的实时目标页，同时保留阴影节点
    if (activeLeaf === 'right') {
      this.rightStaticEl.style.backgroundColor = 'transparent';
      Array.from(this.rightStaticEl.children).forEach((ch) => {
        if (ch !== this.rightCastEl) ch.remove();
      });
    } else {
      this.leftStaticEl.style.backgroundColor = 'transparent';
      Array.from(this.leftStaticEl.children).forEach((ch) => {
        if (ch !== this.leftCastEl) ch.remove();
      });
    }
  }

  /**
   * 每帧刷新：仅修改 GPU transform 与 opacity，绝不读写 DOM 几何、不创建节点。
   */
  render(progress: number): void {
    if (this.disposed) return;
    const geom = computeDualSpineFlip(
      this.width,
      this.height,
      progress,
      this.direction,
      this.mode,
      this.settings.flipCurl,
    );
    const shadowMul = shadowFactorFromLevel(this.settings.flipShadow);

    this.leafContainerEl.style.transform = `rotateY(${geom.rotateYDeg.toFixed(2)}deg)`;
    const showFront = geom.progress <= 0.5;
    this.frontFaceEl.style.visibility = showFront ? 'visible' : 'hidden';
    this.backFaceEl.style.visibility = showFront ? 'hidden' : 'visible';
    this.frontShadeEl.style.opacity = String(clamp(geom.frontShadeOpacity * shadowMul, 0, 0.72).toFixed(3));
    this.backShadeEl.style.opacity = String(clamp(geom.backShadeOpacity * shadowMul, 0, 0.72).toFixed(3));

    if (shadowMul <= 0) {
      this.leftCastEl.style.opacity = '0';
      this.rightCastEl.style.opacity = '0';
    } else {
      this.leftCastEl.style.opacity = String(clamp(geom.leftCastOpacity * shadowMul, 0, 0.75).toFixed(3));
      this.leftCastEl.style.transform = `scaleX(${geom.leftCastScaleX.toFixed(3)})`;
      this.rightCastEl.style.opacity = String(clamp(geom.rightCastOpacity * shadowMul, 0, 0.75).toFixed(3));
      this.rightCastEl.style.transform = `scaleX(${geom.rightCastScaleX.toFixed(3)})`;
    }

    const leafW = geom.activeLeaf === 'right' ? this.rightW : this.spineX;
    const shiftX = (geom.activeLeaf === 'right' ? 1 - geom.highlightShiftRatio : geom.highlightShiftRatio) * (leafW * 0.85);
    this.frontHighlightEl.style.opacity = geom.progress < 0.5 ? String(geom.highlightOpacity.toFixed(3)) : '0';
    this.frontHighlightEl.style.transform = `translate3d(${shiftX.toFixed(1)}px, 0, 0)`;
    this.backHighlightEl.style.opacity = geom.progress >= 0.5 ? String(geom.highlightOpacity.toFixed(3)) : '0';
    this.backHighlightEl.style.transform = `translate3d(${shiftX.toFixed(1)}px, 0, 0)`;
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rootEl.remove();
  }
}
