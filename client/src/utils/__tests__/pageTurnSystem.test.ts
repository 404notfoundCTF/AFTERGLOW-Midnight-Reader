import { describe, expect, it, beforeEach } from 'vitest';
import {
  ANIMATION_SETTINGS_STORAGE_KEY,
  DEFAULT_ANIMATION_SETTINGS,
  evaluateEasing,
  isAnimationActive,
  loadAnimationSettings,
  resetAnimationSettings,
  resolveDurationMs,
  sanitizeAnimationSettings,
  saveAnimationSettings,
} from '../pageTurnSettings';
import {
  buildThemePaperPalette,
  computeCornerHotZone,
  computeDualSpineFlip,
  computeSinglePageCurl,
  resolveSlideSign,
  shouldCommitFlip,
} from '../../components/reader/transitions/pageFlipGeometry';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, val: string) {
    this.map.set(key, val);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  clear() {
    this.map.clear();
  }
}

describe('pageTurnSettings persistence, migration & DIY duration', () => {
  beforeEach(() => {
    const store = new MemoryStorage();
    (globalThis as unknown as { localStorage: MemoryStorage }).localStorage = store;
  });

  it('uses classic smooth-slide as default and persists across reloads', () => {
    const initial = loadAnimationSettings();
    expect(initial).toEqual(DEFAULT_ANIMATION_SETTINGS);
    expect(initial.effect).toBe('smooth-slide');

    const customized = {
      ...initial,
      effect: 'page-flip' as const,
      speed: 'slow' as const,
      flipCurl: 'strong' as const,
      flipShadow: 'strong' as const,
      flipThreshold: 45,
      cornerLift: false,
      paperTexture: 'enhanced' as const,
    };
    saveAnimationSettings(customized);

    const reloaded = loadAnimationSettings();
    expect(reloaded).toEqual(customized);
  });

  it('preserves user effect & DIY params when master toggle is switched off and back on', () => {
    const custom = {
      ...DEFAULT_ANIMATION_SETTINGS,
      effect: 'page-flip' as const,
      flipThreshold: 52,
      flipSensitivity: 1.4,
      enabled: false,
    };
    saveAnimationSettings(custom);

    expect(isAnimationActive(custom)).toBe(false);
    expect(resolveDurationMs(custom)).toBe(0);

    const reEnabled = { ...loadAnimationSettings(), enabled: true };
    expect(isAnimationActive(reEnabled)).toBe(true);
    expect(reEnabled.effect).toBe('page-flip');
    expect(reEnabled.flipThreshold).toBe(52);
    expect(reEnabled.flipSensitivity).toBe(1.4);
    expect(resolveDurationMs(reEnabled)).toBeGreaterThan(400);
  });

  it('migrates legacy smooth/slide preferences cleanly to smooth-slide', () => {
    localStorage.setItem('ma_reader_animation', JSON.stringify({ effect: 'smooth', speed: 'fast' }));
    const migrated = loadAnimationSettings();
    expect(migrated.effect).toBe('smooth-slide');
    expect(migrated.speed).toBe('fast');
    expect(localStorage.getItem(ANIMATION_SETTINGS_STORAGE_KEY)).toBeTruthy();
  });

  it('clamps DIY custom durations and resets only animation defaults', () => {
    const clamped = sanitizeAnimationSettings({
      effect: 'cover',
      customDuration: 2500,
      flipThreshold: 95,
      flipSensitivity: 9,
    });
    expect(clamped.customDuration).toBe(1200);
    expect(clamped.flipThreshold).toBe(60);
    expect(clamped.flipSensitivity).toBe(1.8);

    const restored = resetAnimationSettings();
    expect(restored).toEqual(DEFAULT_ANIMATION_SETTINGS);
  });

  it('evaluates easing curves within 0..1 boundaries', () => {
    for (const easing of ['standard', 'natural', 'soft', 'linear'] as const) {
      expect(evaluateEasing(easing, 0)).toBeCloseTo(0, 5);
      expect(evaluateEasing(easing, 1)).toBeCloseTo(1, 5);
      expect(evaluateEasing(easing, 0.5)).toBeGreaterThan(0);
      expect(evaluateEasing(easing, 0.5)).toBeLessThanOrEqual(1);
    }
  });
});

describe('pageFlipGeometry across Single, Dual & Vertical modes', () => {
  it('computes corner hot zone strictly within 48..72px', () => {
    expect(computeCornerHotZone(320, 480)).toBe(48);
    expect(computeCornerHotZone(1280, 900)).toBe(72);
    expect(computeCornerHotZone(600, 700)).toBe(57);
  });

  it('generates valid clip-path polygons & non-zero crease length when curling single corner', () => {
    const geom = computeSinglePageCurl(1000, 720, 740, 620, 'bottom-right', 'normal');
    expect(geom.progress).toBeGreaterThan(0.1);
    expect(geom.progress).toBeLessThan(0.4);
    expect(geom.creaseLength).toBeGreaterThan(80);
    expect(geom.frontClipPolygon.startsWith('polygon(')).toBe(true);
    expect(geom.backClipPolygon.startsWith('polygon(')).toBe(true);

    const strongGeom = computeSinglePageCurl(1000, 720, 740, 620, 'bottom-right', 'strong');
    expect(strongGeom.archLiftPx).toBeGreaterThan(geom.archLiftPx);
  });

  it('rotates only a single leaf continuously around fixed center spine x=W/2 in Dual mode', () => {
    const start = computeDualSpineFlip(1200, 800, 0, 'next', 'dual', 'normal');
    const peel = computeDualSpineFlip(1200, 800, 0.25, 'next', 'dual', 'normal');
    const mid = computeDualSpineFlip(1200, 800, 0.5, 'next', 'dual', 'normal');
    const settle = computeDualSpineFlip(1200, 800, 0.75, 'next', 'dual', 'normal');
    const end = computeDualSpineFlip(1200, 800, 1, 'next', 'dual', 'normal');

    expect(peel.spineX).toBe(600);
    expect(peel.activeLeaf).toBe('right');
    expect(peel.phase).toBe('peel');
    expect(start.rotateYDeg).toBeCloseTo(0, 5);
    expect(peel.rotateYDeg).toBeCloseTo(-45, 1);
    expect(mid.rotateYDeg).toBeCloseTo(-90, 1);
    expect(settle.phase).toBe('settle');
    expect(settle.rotateYDeg).toBeCloseTo(-135, 1);
    expect(end.rotateYDeg).toBeCloseTo(-180, 1);

    // Shadow fades smoothly to 0 at start & finish with zero abrupt jump
    expect(start.leftCastOpacity).toBe(0);
    expect(end.leftCastOpacity).toBe(0);
    expect(peel.rightCastOpacity).toBeGreaterThan(0);
    expect(settle.leftCastOpacity).toBeGreaterThan(0);

    // Mirror axis for previous turn
    const prevMid = computeDualSpineFlip(1201, 800, 0.25, 'prev', 'dual', 'normal');
    expect(prevMid.spineX).toBe(601);
    expect(prevMid.activeLeaf).toBe('left');
    expect(prevMid.rotateYDeg).toBeCloseTo(45, 1);
  });

  it('respects RTL reading order in vertical mode and allows LTR/RTL override only in horizontal mode', () => {
    expect(resolveSlideSign('next', 'vertical', 'ltr')).toBe(1);
    expect(resolveSlideSign('prev', 'vertical', 'ltr')).toBe(-1);
    expect(resolveSlideSign('next', 'single', 'auto')).toBe(-1);
    expect(resolveSlideSign('next', 'single', 'ltr')).toBe(1);
  });

  it('commits flip above threshold or rapid flick and rebounds when below threshold or reversing', () => {
    expect(shouldCommitFlip(0.42, 0.05, 38, false)).toBe(true);
    expect(shouldCommitFlip(0.28, 0.05, 38, false)).toBe(false);
    expect(shouldCommitFlip(0.18, 0.65, 38, false)).toBe(true);
    expect(shouldCommitFlip(0.5, 0.6, 38, true)).toBe(false);
  });

  it('derives opaque theme-matched back paper colors (never transparent)', () => {
    const darkPal = buildThemePaperPalette({
      bg: '#0B0B0C',
      surface: '#141314',
      text: '#E6E0D6',
      accent: '#C69A63',
      border: 'rgba(198,154,99,0.18)',
    });
    expect(darkPal.isDark).toBe(true);
    expect(darkPal.backPaperBg).not.toBe('transparent');

    const lightPal = buildThemePaperPalette({
      bg: '#F3EBD8',
      surface: '#EAE0C8',
      text: '#362A1E',
      accent: '#9A6B32',
      border: 'rgba(122,104,85,0.22)',
    });
    expect(lightPal.isDark).toBe(false);
    expect(lightPal.backPaperBg).not.toBe('transparent');
  });
});
