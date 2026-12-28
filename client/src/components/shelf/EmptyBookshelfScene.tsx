import React, { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import { Upload } from 'lucide-react';
import type * as THREE from 'three';

interface EmptyBookshelfSceneProps {
  onOpenImport: () => void;
  /** 导入第一本书过渡离场时传入 true，柔和淡出下沉 */
  exiting?: boolean;
  /** 删光最后一本切回空书架时传入 true，柔和淡入显现 */
  entering?: boolean;
}

const BOOK_COUNT = 16;
const HERO_INDEX = 6; // 中央偏左默认主书册

// 严格修长精装书册比例：宽 W = 1.50，高 H = 2.28 (1 : 1.52)，厚 T = 0.19 (宽度的 12.67%)
const BOOK_W = 1.5;
const BOOK_H = 2.28;
const BOOK_T = 0.19;
const ARRAY_PITCH = 0.305;
const HERO_RIGHT_BREATH = 0.38;

/**
 * 程序化生成瑞士极简网格封面贴图：
 * - 哑光深石墨底色 #1B1C1A
 * - 上半部约 68% 为极其低调的内嵌深灰矩形框
 * - 下半部为 3 条长短错落的极简横向短线，纯抽象排版隐喻（零靶心圆环、零任何文字）
 */
function createSwissCoverTexture(three: typeof THREE): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 768;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    // 哑光主面
    ctx.fillStyle = '#1B1C1A';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // 微弱纸纤噪点（克制颗粒质感，绝不反光）
    ctx.fillStyle = 'rgba(255, 255, 255, 0.012)';
    for (let y = 0; y < canvas.height; y += 6) {
      ctx.fillRect(0, y, canvas.width, 1);
    }

    // 上半部约 68% 内嵌极低对比度矩形框
    const padX = 52;
    const padTop = 54;
    const boxW = canvas.width - padX * 2;
    const boxH = Math.round(canvas.height * 0.65);
    ctx.fillStyle = '#161715';
    ctx.fillRect(padX, padTop, boxW, boxH);
    ctx.strokeStyle = '#272825';
    ctx.lineWidth = 2;
    ctx.strokeRect(padX + 1, padTop + 1, boxW - 2, boxH - 2);

    // 极简内部水平细分割（约黄金比例处，隐喻装帧压痕）
    const innerRuleY = Math.round(padTop + boxH * 0.62);
    ctx.fillStyle = 'rgba(58, 59, 56, 0.35)';
    ctx.fillRect(padX + 24, innerRuleY, boxW - 48, 1);

    // 下半部 3 条长短错落的极简横向短线（完全抽象，无文字）
    const baseLinesY = padTop + boxH + 54;
    ctx.fillStyle = '#333430';
    ctx.fillRect(padX, baseLinesY, Math.round(boxW * 0.68), 6);
    ctx.fillStyle = '#2B2C29';
    ctx.fillRect(padX, baseLinesY + 24, Math.round(boxW * 0.44), 4);
    ctx.fillStyle = '#252623';
    ctx.fillRect(padX, baseLinesY + 44, Math.round(boxW * 0.24), 3);
  }
  const tex = new three.CanvasTexture(canvas);
  tex.colorSpace = three.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 程序化生成极简干净书脊贴图：仅在底部保留极微弱水平细刻线
 */
function createMinimalSpineTexture(three: typeof THREE): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 768;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#151615';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // 顶部与底部的微弱装订刻痕
    ctx.fillStyle = '#262724';
    ctx.fillRect(24, 48, canvas.width - 48, 2);

    ctx.fillStyle = '#2B2C29';
    ctx.fillRect(24, canvas.height - 74, canvas.width - 48, 2);
    ctx.fillStyle = '#232421';
    ctx.fillRect(34, canvas.height - 62, canvas.width - 68, 2);
  }
  const tex = new three.CanvasTexture(canvas);
  tex.colorSpace = three.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 柔和扩散的底层落地接触阴影贴图
 */
function createContactShadowTexture(three: typeof THREE): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(256, 128, 20, 256, 128, 240);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0.62)');
    grad.addColorStop(0.45, 'rgba(0, 0, 0, 0.30)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 256);
  }
  const tex = new three.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

export const EmptyBookshelfScene: React.FC<EmptyBookshelfSceneProps> = ({
  onOpenImport,
  exiting = false,
  entering = false,
}) => {
  const reducedMotion = useReducedMotion();
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [webglFallback, setWebglFallback] = useState(false);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let disposed = false;
    let renderer: THREE.WebGLRenderer | null = null;
    let rafId: number | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let cleanupListeners: (() => void) | null = null;

    const disposables: Array<{ dispose: () => void }> = [];

    const setup = async () => {
      let three: typeof THREE;
      try {
        three = await import('three');
      } catch {
        if (!disposed) setWebglFallback(true);
        return;
      }
      if (disposed || !mountRef.current) return;

      try {
        renderer = new three.WebGLRenderer({
          antialias: true,
          alpha: true,
          powerPreference: 'high-performance',
        });
      } catch {
        if (!disposed) setWebglFallback(true);
        return;
      }

      if (disposed) {
        renderer.dispose();
        return;
      }

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      renderer.setPixelRatio(dpr);
      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = three.SRGBColorSpace;
      renderer.domElement.style.display = 'block';
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      container.innerHTML = '';
      container.appendChild(renderer.domElement);

      const scene = new three.Scene();

      // 经典左前上方三轴等轴测视角：水平偏转 ~33°，俯视 ~14°（无广角透视畸变，竖直边严格平行）
      const azimuth = three.MathUtils.degToRad(33);
      const elevation = three.MathUtils.degToRad(14);
      const camDist = 16;
      const baseCamPos = new three.Vector3(
        Math.sin(azimuth) * Math.cos(elevation) * camDist,
        Math.sin(elevation) * camDist,
        Math.cos(azimuth) * Math.cos(elevation) * camDist,
      );
      const lookTarget = new three.Vector3(0.18, 0.24, 0);

      const camera = new three.OrthographicCamera(-4, 4, 2.5, -2.5, 0.1, 60);
      camera.position.copy(baseCamPos);
      camera.lookAt(lookTarget);

      // 去油腻克制光影：柔和漫反射 + 低角度前侧掠射柔光，杜绝刺眼顶部反光
      const ambient = new three.AmbientLight('#E8E4DC', 1.25);
      scene.add(ambient);

      const grazingKey = new three.DirectionalLight('#EFEAE0', 0.52);
      grazingKey.position.set(5.2, 1.5, 6.4);
      scene.add(grazingKey);

      const subtleRim = new three.DirectionalLight('#A9895B', 0.26);
      subtleRim.position.set(-4.8, 2.2, 3.2);
      scene.add(subtleRim);

      // 共享几何体与程序化哑光纹理（高复用、低开销）
      const bookGeo = new three.BoxGeometry(BOOK_T, BOOK_H, BOOK_W);
      const edgesGeo = new three.EdgesGeometry(bookGeo, 15);
      const coverTex = createSwissCoverTexture(three);
      const spineTex = createMinimalSpineTexture(three);
      const shadowTex = createContactShadowTexture(three);
      disposables.push(bookGeo, edgesGeo, coverTex, spineTex, shadowTex);

      const coverMat = new three.MeshStandardMaterial({
        map: coverTex,
        color: '#FFFFFF',
        roughness: 0.94,
        metalness: 0.05,
      });
      const spineMat = new three.MeshStandardMaterial({
        map: spineTex,
        color: '#FFFFFF',
        roughness: 0.95,
        metalness: 0.04,
      });
      const topMat = new three.MeshStandardMaterial({
        color: '#222321',
        roughness: 0.96,
        metalness: 0.04,
      });
      const bottomMat = new three.MeshStandardMaterial({
        color: '#141514',
        roughness: 0.96,
        metalness: 0.04,
      });
      disposables.push(coverMat, spineMat, topMat, bottomMat);

      // BoxGeometry faces: +X(cover), -X(back), +Y(top), -Y(bottom), +Z(spine), -Z(fore-edge)
      const bookMaterials = [coverMat, coverMat, topMat, bottomMat, spineMat, spineMat];

      // 底部柔和接触阴影平面
      const shadowGeo = new three.PlaneGeometry(7.8, 3.2);
      const shadowMat = new three.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      });
      disposables.push(shadowGeo, shadowMat);
      const shadowPlane = new three.Mesh(shadowGeo, shadowMat);
      shadowPlane.rotation.x = -Math.PI / 2;
      shadowPlane.position.set(0.2, -BOOK_H / 2 - 0.04, 0.02);
      scene.add(shadowPlane);

      const shelfGroup = new three.Group();
      scene.add(shelfGroup);

      interface BookSlot {
        index: number;
        group: THREE.Group;
        mesh: THREE.Mesh;
        lineMat: THREE.LineBasicMaterial;
        baseX: number;
        baseY: number;
        baseZ: number;
        currentY: number;
        currentZ: number;
        currentLineOpacity: number;
        isHero: boolean;
      }

      const slots: BookSlot[] = [];
      const totalSpan = (BOOK_COUNT - 1) * ARRAY_PITCH + HERO_RIGHT_BREATH;
      const startX = -totalSpan / 2;

      for (let i = 0; i < BOOK_COUNT; i++) {
        const isHero = i === HERO_INDEX;
        const rightGap = i >= HERO_INDEX + 1 ? HERO_RIGHT_BREATH + (i === HERO_INDEX + 1 ? 0 : 0.04) : 0;
        const baseX = startX + i * ARRAY_PITCH + rightGap;
        const zSlope = (i - (BOOK_COUNT - 1) / 2) * -0.022;
        const baseY = isHero ? BOOK_H * 0.40 : 0;
        const baseZ = zSlope + (isHero ? 0.28 : 0);

        const itemGroup = new three.Group();
        itemGroup.position.set(baseX, baseY, baseZ);

        const mesh = new three.Mesh(bookGeo, bookMaterials);
        mesh.userData.bookIndex = i;
        itemGroup.add(mesh);

        const lineMat = new three.LineBasicMaterial({
          color: isHero ? '#A9895B' : '#3A3B38',
          transparent: true,
          opacity: isHero ? 0.58 : 0.64,
        });
        disposables.push(lineMat);

        const edges = new three.LineSegments(edgesGeo, lineMat);
        itemGroup.add(edges);

        shelfGroup.add(itemGroup);
        slots.push({
          index: i,
          group: itemGroup,
          mesh,
          lineMat,
          baseX,
          baseY,
          baseZ,
          currentY: baseY,
          currentZ: baseZ,
          currentLineOpacity: isHero ? 0.58 : 0.64,
          isHero,
        });
      }

      // 自适应正交视锥：确保任何桌面/笔记本/平板/移动端完整容纳全列且主书册居中饱满
      const updateCameraFrustum = () => {
        if (!renderer || !container) return;
        const w = Math.max(260, container.clientWidth);
        const h = Math.max(240, container.clientHeight);
        renderer.setSize(w, h, false);
        const aspect = w / h;
        // 保证水平覆盖足够宽度容纳 16 册，同时垂直足够高容纳上抽 40% 的主书册
        const desiredWidth = 6.95;
        const minFrustumH = 4.25;
        const frustumH = Math.max(minFrustumH, desiredWidth / Math.max(0.7, aspect));
        const frustumW = frustumH * aspect;
        camera.left = -frustumW / 2;
        camera.right = frustumW / 2;
        camera.top = frustumH / 2;
        camera.bottom = -frustumH / 2;
        camera.updateProjectionMatrix();
      };
      updateCameraFrustum();
      resizeObserver = new ResizeObserver(updateCameraFrustum);
      resizeObserver.observe(container);

      const raycaster = new three.Raycaster();
      const pointerNdc = new three.Vector2(99, 99);
      let hoveredIndex: number | null = null;
      let targetParallaxX = 0;
      let targetParallaxY = 0;
      let currentParallaxX = 0;
      let currentParallaxY = 0;
      let pointerInside = false;

      const pickHover = () => {
        if (!pointerInside) {
          hoveredIndex = null;
          return;
        }
        raycaster.setFromCamera(pointerNdc, camera);
        const hits = raycaster.intersectObjects(
          slots.map((s) => s.mesh),
          false,
        );
        if (hits.length > 0) {
          const idx = hits[0].object.userData.bookIndex;
          hoveredIndex = typeof idx === 'number' ? idx : null;
        } else {
          hoveredIndex = null;
        }
      };

      const renderFrame = () => {
        if (disposed || !renderer) return;
        renderer.render(scene, camera);
      };

      const onPointerMove = (e: PointerEvent) => {
        const rect = container.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        pointerInside = true;
        pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointerNdc.y = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
        // 极轻视差倾斜（幅度 < 1.3°）
        targetParallaxX = reducedMotion ? 0 : pointerNdc.x * 0.28;
        targetParallaxY = reducedMotion ? 0 : pointerNdc.y * 0.14;
        pickHover();
        if (reducedMotion) {
          applyTargetsImmediate();
          renderFrame();
        }
      };

      const onPointerLeave = () => {
        pointerInside = false;
        hoveredIndex = null;
        targetParallaxX = 0;
        targetParallaxY = 0;
        if (reducedMotion) {
          applyTargetsImmediate();
          renderFrame();
        }
      };

      const applyTargetsImmediate = () => {
        for (const s of slots) {
          const isHov = hoveredIndex === s.index;
          const targetY = s.isHero ? (isHov ? BOOK_H * 0.45 : s.baseY) : isHov ? BOOK_H * 0.22 : 0;
          const targetZ = s.isHero ? s.baseZ + (isHov ? 0.06 : 0) : s.baseZ + (isHov ? 0.11 : 0);
          const targetOpacity = s.isHero ? (isHov ? 0.85 : 0.58) : isHov ? 0.88 : 0.64;
          s.currentY = targetY;
          s.currentZ = targetZ;
          s.currentLineOpacity = targetOpacity;
          s.group.position.set(s.baseX, targetY, targetZ);
          s.lineMat.opacity = targetOpacity;
          s.lineMat.color.set(s.isHero ? '#A9895B' : isHov ? '#8A867C' : '#3A3B38');
        }
      };

      container.addEventListener('pointermove', onPointerMove);
      container.addEventListener('pointerleave', onPointerLeave);
      cleanupListeners = () => {
        container.removeEventListener('pointermove', onPointerMove);
        container.removeEventListener('pointerleave', onPointerLeave);
      };

      if (reducedMotion) {
        renderFrame();
        return;
      }

      // 60fps 平滑阻尼动画循环（仅负责悬停抽阅回落与 < 1.5° 微视差，无机械波浪摆动）
      let prevTime = performance.now();
      const tick = (now: number) => {
        if (disposed || !renderer) return;
        const dt = Math.min(0.05, Math.max(0.001, (now - prevTime) / 1000));
        prevTime = now;
        const lerpAlpha = 1 - Math.exp(-11 * dt);
        const camAlpha = 1 - Math.exp(-6.5 * dt);

        currentParallaxX += (targetParallaxX - currentParallaxX) * camAlpha;
        currentParallaxY += (targetParallaxY - currentParallaxY) * camAlpha;
        camera.position.set(
          baseCamPos.x + currentParallaxX,
          baseCamPos.y + currentParallaxY,
          baseCamPos.z,
        );
        camera.lookAt(lookTarget);

        for (const s of slots) {
          const isHov = hoveredIndex === s.index;
          const targetY = s.isHero ? (isHov ? BOOK_H * 0.45 : s.baseY) : isHov ? BOOK_H * 0.22 : 0;
          const targetZ = s.isHero ? s.baseZ + (isHov ? 0.06 : 0) : s.baseZ + (isHov ? 0.11 : 0);
          const targetOpacity = s.isHero ? (isHov ? 0.85 : 0.58) : isHov ? 0.88 : 0.64;

          s.currentY += (targetY - s.currentY) * lerpAlpha;
          s.currentZ += (targetZ - s.currentZ) * lerpAlpha;
          s.currentLineOpacity += (targetOpacity - s.currentLineOpacity) * lerpAlpha;

          s.group.position.set(s.baseX, s.currentY, s.currentZ);
          s.lineMat.opacity = s.currentLineOpacity;
          s.lineMat.color.set(s.isHero ? '#A9895B' : isHov ? '#8A867C' : '#3A3B38');
        }

        renderFrame();
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    };

    void setup();

    return () => {
      disposed = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      cleanupListeners?.();
      resizeObserver?.disconnect();
      for (const d of disposables) {
        try {
          d.dispose();
        } catch {
          /* ignore */
        }
      }
      if (renderer) {
        try {
          renderer.dispose();
          renderer.domElement.remove();
        } catch {
          /* ignore */
        }
      }
    };
  }, [reducedMotion]);

  return (
    <div
      data-testid="empty-bookshelf-scene"
      aria-label="午夜书屋建筑雕塑空书架"
      className={`relative select-none flex flex-col items-center justify-center pt-4 pb-8 transition-all duration-500 ease-out ${
        exiting
          ? 'opacity-0 translate-y-2.5 scale-[0.985] pointer-events-none'
          : entering
            ? 'opacity-0 scale-[0.99]'
            : 'opacity-100 translate-y-0 scale-100'
      }`}
    >
      {/* 居中放大的等轴测 Three.js 建筑书架雕塑画布（四周保留充足深色呼吸感留白） */}
      <div className="relative w-full max-w-[1040px] h-[360px] sm:h-[430px] lg:h-[480px] mx-auto">
        {webglFallback ? (
          <EmptyShelfSvgFallback />
        ) : (
          <div
            ref={mountRef}
            data-testid="empty-shelf-canvas-host"
            className="w-full h-full cursor-default"
          />
        )}
      </div>

      {/* 居中克制的引导文案与极细香槟金描边幽灵按钮（避免与顶栏实心按钮视觉打架） */}
      <div className="mt-2 flex flex-col items-center text-center px-4">
        <p className="text-[17px] sm:text-lg font-light text-[#E5E1D8] tracking-[0.14em]">
          书架尚空，等待第一段故事入座。
        </p>
        <p className="font-mono-archive text-[10px] text-[#6E6C66] tracking-[0.28em] uppercase mt-2">
          A SHELF OF STORIES AWAITS
        </p>

        <button
          type="button"
          data-testid="empty-import-first-btn"
          onClick={onOpenImport}
          className="mt-6 inline-flex items-center justify-center gap-2 px-5 py-2 border border-[#A9895B]/55 bg-transparent text-[#C69A63] hover:bg-[#A9895B]/12 hover:border-[#E0BC88]/80 hover:text-[#E0BC88] hover:-translate-y-0.5 text-xs tracking-[0.1em] transition-all duration-200 rounded-xs cursor-pointer"
        >
          <Upload className="w-3.5 h-3.5 stroke-[1.6]" />
          <span>导入第一本书</span>
        </button>
      </div>
    </div>
  );
};

/** 极少数不支持 WebGL 环境的纯等轴测建筑细线静态降级 */
const EmptyShelfSvgFallback: React.FC = () => {
  const indices = Array.from({ length: BOOK_COUNT }, (_, i) => i);
  return (
    <svg viewBox="0 0 920 420" className="w-full h-full" aria-hidden="true">
      <defs>
        <radialGradient id="maEmptyShadow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#000000" stopOpacity="0.6" />
          <stop offset="100%" stopColor="#000000" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="460" cy="345" rx="340" ry="34" fill="url(#maEmptyShadow)" />
      {indices.map((i) => {
        const isHero = i === HERO_INDEX;
        const rightGap = i > HERO_INDEX ? 32 : 0;
        const x = 185 + i * 26 + rightGap;
        const y = isHero ? 42 : 122;
        const coverDx = 78;
        const coverDy = -28;
        const spineW = 16;
        const h = 196;
        const edge = isHero ? '#A9895B' : '#3A3B38';
        return (
          <g key={i} transform={`translate(${x}, ${y})`}>
            {/* 书脊 */}
            <rect x="0" y="0" width={spineW} height={h} fill="#151615" stroke={edge} strokeWidth="0.9" strokeOpacity={isHero ? 0.65 : 0.62} />
            {/* 顶面 */}
            <polygon points={`0,0 ${spineW},0 ${spineW + coverDx},${coverDy} ${coverDx},${coverDy}`} fill="#222321" stroke={edge} strokeWidth="0.85" strokeOpacity={0.55} />
            {/* 封面 */}
            <polygon points={`${spineW},0 ${spineW + coverDx},${coverDy} ${spineW + coverDx},${h + coverDy} ${spineW},${h}`} fill="#1B1C1A" stroke={edge} strokeWidth="0.9" strokeOpacity={isHero ? 0.65 : 0.62} />
          </g>
        );
      })}
    </svg>
  );
};
