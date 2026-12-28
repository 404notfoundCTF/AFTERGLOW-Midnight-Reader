import type {
  PageTurnEffect,
  PageTurnSpeed,
  PaperTextureLevel,
  ReaderAnimationSettings,
  ShadowLevel,
  SlideDirectionPref,
  TransitionEasing,
  TransitionLevel,
} from '../types';

export const ANIMATION_SETTINGS_STORAGE_KEY = 'ma_reader_animation_v2';
const LEGACY_ANIMATION_STORAGE_KEYS = ['ma_reader_animation', 'ma_page_turn_settings'];

export const DEFAULT_ANIMATION_SETTINGS: ReaderAnimationSettings = {
  enabled: true,
  effect: 'smooth-slide',
  speed: 'normal',
  customDuration: null,
  easing: 'standard',
  intensity: 'normal',
  slideDirection: 'auto',
  flipCurl: 'normal',
  flipShadow: 'normal',
  flipSensitivity: 1.0,
  flipThreshold: 38,
  cornerLift: true,
  paperTexture: 'natural',
  paragraphSpeed: 'normal',
  paragraphStrength: 'normal',
};

export const SPEED_PRESET_MS: Record<PageTurnSpeed, Record<PageTurnEffect, number>> = {
  slow: {
    'smooth-slide': 950,
    cover: 960,
    'page-flip': 1020,
    fade: 920,
    paragraph: 900,
    none: 0,
  },
  normal: {
    'smooth-slide': 680,
    cover: 700,
    'page-flip': 760,
    fade: 650,
    paragraph: 680,
    none: 0,
  },
  fast: {
    'smooth-slide': 420,
    cover: 440,
    'page-flip': 480,
    fade: 400,
    paragraph: 420,
    none: 0,
  },
};

const VALID_EFFECTS: ReadonlySet<PageTurnEffect> = new Set([
  'paragraph',
  'none',
  'smooth-slide',
  'cover',
  'page-flip',
  'fade',
]);

const VALID_SPEEDS: ReadonlySet<PageTurnSpeed> = new Set(['slow', 'normal', 'fast']);
const VALID_EASINGS: ReadonlySet<TransitionEasing> = new Set(['standard', 'natural', 'soft', 'linear']);
const VALID_LEVELS: ReadonlySet<TransitionLevel> = new Set(['light', 'normal', 'strong']);
const VALID_SHADOWS: ReadonlySet<ShadowLevel> = new Set(['off', 'soft', 'normal', 'strong']);
const VALID_TEXTURES: ReadonlySet<PaperTextureLevel> = new Set(['minimal', 'natural', 'enhanced']);
const VALID_DIRS: ReadonlySet<SlideDirectionPref> = new Set(['auto', 'ltr', 'rtl']);

function clampNum(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function mapLegacyEffect(raw: unknown): PageTurnEffect | null {
  if (typeof raw !== 'string') return null;
  const val = raw.trim().toLowerCase();
  if (VALID_EFFECTS.has(val as PageTurnEffect)) return val as PageTurnEffect;
  if (val === 'smooth' || val === 'slide' || val === 'horizontal' || val === 'shift') return 'smooth-slide';
  if (val === 'simulation' || val === 'curl' || val === 'paper' || val === 'flip') return 'page-flip';
  if (val === 'scroll' || val === 'continue' || val === 'continuity') return 'paragraph';
  if (val === 'off' || val === 'instant') return 'none';
  return null;
}

export function sanitizeAnimationSettings(
  raw?: Partial<ReaderAnimationSettings> | Record<string, unknown> | null,
): ReaderAnimationSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_ANIMATION_SETTINGS };
  const obj = raw as Record<string, unknown>;

  const mappedEffect =
    mapLegacyEffect(obj.effect) ??
    mapLegacyEffect(obj.pageTurnEffect) ??
    mapLegacyEffect(obj.pageTransition) ??
    DEFAULT_ANIMATION_SETTINGS.effect;

  const speed = VALID_SPEEDS.has(obj.speed as PageTurnSpeed)
    ? (obj.speed as PageTurnSpeed)
    : DEFAULT_ANIMATION_SETTINGS.speed;

  const customDuration =
    obj.customDuration === null || obj.customDuration === undefined || obj.customDuration === ''
      ? null
      : Math.round(clampNum(obj.customDuration, 150, 1200, SPEED_PRESET_MS[speed]['smooth-slide']));

  const easing = VALID_EASINGS.has(obj.easing as TransitionEasing)
    ? (obj.easing as TransitionEasing)
    : DEFAULT_ANIMATION_SETTINGS.easing;

  const intensity = VALID_LEVELS.has(obj.intensity as TransitionLevel)
    ? (obj.intensity as TransitionLevel)
    : DEFAULT_ANIMATION_SETTINGS.intensity;

  const slideDirection = VALID_DIRS.has(obj.slideDirection as SlideDirectionPref)
    ? (obj.slideDirection as SlideDirectionPref)
    : DEFAULT_ANIMATION_SETTINGS.slideDirection;

  const flipCurl = VALID_LEVELS.has(obj.flipCurl as TransitionLevel)
    ? (obj.flipCurl as TransitionLevel)
    : DEFAULT_ANIMATION_SETTINGS.flipCurl;

  const flipShadow = VALID_SHADOWS.has(obj.flipShadow as ShadowLevel)
    ? (obj.flipShadow as ShadowLevel)
    : DEFAULT_ANIMATION_SETTINGS.flipShadow;

  const flipSensitivity = Number(clampNum(obj.flipSensitivity, 0.6, 1.8, DEFAULT_ANIMATION_SETTINGS.flipSensitivity).toFixed(2));
  const flipThreshold = Math.round(clampNum(obj.flipThreshold, 25, 60, DEFAULT_ANIMATION_SETTINGS.flipThreshold));
  const cornerLift = typeof obj.cornerLift === 'boolean' ? obj.cornerLift : DEFAULT_ANIMATION_SETTINGS.cornerLift;

  const paperTexture = VALID_TEXTURES.has(obj.paperTexture as PaperTextureLevel)
    ? (obj.paperTexture as PaperTextureLevel)
    : DEFAULT_ANIMATION_SETTINGS.paperTexture;

  const paragraphSpeed = VALID_SPEEDS.has(obj.paragraphSpeed as PageTurnSpeed)
    ? (obj.paragraphSpeed as PageTurnSpeed)
    : DEFAULT_ANIMATION_SETTINGS.paragraphSpeed;

  const paragraphStrength = VALID_LEVELS.has(obj.paragraphStrength as TransitionLevel)
    ? (obj.paragraphStrength as TransitionLevel)
    : DEFAULT_ANIMATION_SETTINGS.paragraphStrength;

  const enabled = typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_ANIMATION_SETTINGS.enabled;

  return {
    enabled,
    effect: mappedEffect,
    speed,
    customDuration,
    easing,
    intensity,
    slideDirection,
    flipCurl,
    flipShadow,
    flipSensitivity,
    flipThreshold,
    cornerLift,
    paperTexture,
    paragraphSpeed,
    paragraphStrength,
  };
}

export function loadAnimationSettings(legacyHint?: Record<string, unknown> | null): ReaderAnimationSettings {
  try {
    const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(ANIMATION_SETTINGS_STORAGE_KEY) : null;
    if (stored) {
      return sanitizeAnimationSettings(JSON.parse(stored) as Record<string, unknown>);
    }

    if (typeof localStorage !== 'undefined') {
      for (const legacyKey of LEGACY_ANIMATION_STORAGE_KEYS) {
        const legacyRaw = localStorage.getItem(legacyKey);
        if (legacyRaw) {
          const parsed = JSON.parse(legacyRaw) as Record<string, unknown>;
          const migrated = sanitizeAnimationSettings(parsed);
          saveAnimationSettings(migrated);
          return migrated;
        }
      }
    }
  } catch {
    /* ignore storage errors */
  }

  if (legacyHint && typeof legacyHint === 'object') {
    const migrated = sanitizeAnimationSettings(legacyHint);
    return migrated;
  }

  return { ...DEFAULT_ANIMATION_SETTINGS };
}

export function saveAnimationSettings(settings: ReaderAnimationSettings): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(ANIMATION_SETTINGS_STORAGE_KEY, JSON.stringify(sanitizeAnimationSettings(settings)));
    }
  } catch {
    /* ignore quota / SSR errors */
  }
}

export function resetAnimationSettings(): ReaderAnimationSettings {
  const defaults = { ...DEFAULT_ANIMATION_SETTINGS };
  saveAnimationSettings(defaults);
  return defaults;
}

export function isAnimationActive(settings: ReaderAnimationSettings): boolean {
  return Boolean(settings.enabled && settings.effect !== 'none');
}

export function resolveDurationMs(settings: ReaderAnimationSettings): number {
  if (!settings.enabled || settings.effect === 'none') return 0;

  if (
    settings.customDuration !== null &&
    (settings.effect === 'smooth-slide' || settings.effect === 'cover' || settings.effect === 'fade')
  ) {
    return Math.round(clampNum(settings.customDuration, 150, 1200, SPEED_PRESET_MS[settings.speed][settings.effect]));
  }

  if (settings.effect === 'paragraph') {
    const base = SPEED_PRESET_MS[settings.speed].paragraph;
    const speedFactor = settings.paragraphSpeed === 'slow' ? 1.25 : settings.paragraphSpeed === 'fast' ? 0.72 : 1.0;
    return Math.round(clampNum(base * speedFactor, 260, 1300, base));
  }

  return SPEED_PRESET_MS[settings.speed][settings.effect];
}

export function evaluateEasing(easing: TransitionEasing, rawT: number): number {
  const t = Math.min(1, Math.max(0, Number.isFinite(rawT) ? rawT : 0));
  switch (easing) {
    case 'linear':
      return t;
    case 'natural': {
      // Smooth ease-out quintic feel for natural book deceleration
      const inv = 1 - t;
      return 1 - inv * inv * inv * (1 - t * 0.2);
    }
    case 'soft':
      // Sine ease-in-out
      return -(Math.cos(Math.PI * t) - 1) / 2;
    case 'standard':
    default:
      // Smooth cubic ease-out
      return 1 - Math.pow(1 - t, 3);
  }
}

export function resolveCssEasing(easing: TransitionEasing): string {
  switch (easing) {
    case 'linear':
      return 'linear';
    case 'natural':
      return 'cubic-bezier(0.16, 1, 0.3, 1)';
    case 'soft':
      return 'cubic-bezier(0.45, 0, 0.55, 1)';
    case 'standard':
    default:
      return 'cubic-bezier(0.22, 1, 0.36, 1)';
  }
}

export function resolveIntensityFactor(level: TransitionLevel): number {
  switch (level) {
    case 'light':
      return 0.62;
    case 'strong':
      return 1.35;
    case 'normal':
    default:
      return 1.0;
  }
}
