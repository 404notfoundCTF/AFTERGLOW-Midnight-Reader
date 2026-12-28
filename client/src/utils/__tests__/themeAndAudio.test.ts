import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_READER_STYLE,
  READER_CHROME_PALETTE,
  READER_THEMES,
  computeContrastRatio,
  deriveStageFromSurface,
  normalizeHexColor,
  resolveThemePalette,
} from '../readerTheme';
import {
  DEFAULT_SHELF_AUDIO_SETTINGS,
  SHELF_AUDIO_STORAGE_KEY,
  ShelfAudioEngine,
  loadShelfAudioSettings,
  sanitizeShelfAudioSettings,
  saveShelfAudioSettings,
} from '../shelfAudio';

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

describe('Three-layer reading theme system & 4-color custom palette', () => {
  it('provides independent dark-graphite UI chrome decoupled from paper themes', () => {
    expect(READER_CHROME_PALETTE.bg).toBe('#121213');
    expect(READER_CHROME_PALETTE.accent).toBe('#C9A36A');
    expect(READER_THEMES.midnight.stageBg).toBe('#0B0C0B');
    expect(READER_THEMES.midnight.bg).toBe('#11120F');
    expect(READER_THEMES.parchment.stageBg).toBe('#CFC4AE');
    expect(READER_THEMES.parchment.bg).toBe('#F0E5CE');
    expect(READER_THEMES.parchment.isDark).toBe(false);
    expect(READER_THEMES.forest.stageBg).toBe('#14211B');
    expect(READER_THEMES.forest.bg).toBe('#1A2B23');
    expect(READER_THEMES.paper.stageBg).toBe('#D8D6D0');
    expect(READER_THEMES.paper.bg).toBe('#F7F6F1');
    expect(READER_THEMES.paper.isDark).toBe(false);
  });

  it('supports 4 custom colors and gracefully migrates legacy 2-color custom settings', () => {
    const customFull = resolveThemePalette({
      ...DEFAULT_READER_STYLE,
      theme: 'custom',
      customBg: '#ECE5D8',
      customStageBg: '#C8BFA8',
      customText: '#32291F',
      customAccent: '#8C6239',
    });
    expect(customFull.bg).toBe('#ECE5D8');
    expect(customFull.stageBg).toBe('#C8BFA8');
    expect(customFull.text).toBe('#32291F');
    expect(customFull.accent).toBe('#8C6239');
    expect(customFull.isDark).toBe(false);

    // Legacy style missing customStageBg & customAccent
    const legacyCustom = resolveThemePalette({
      ...DEFAULT_READER_STYLE,
      theme: 'custom',
      customBg: '#F4F1EA',
      customStageBg: undefined,
      customText: '#2A2622',
      customAccent: undefined,
    });
    expect(legacyCustom.stageBg).toBe(deriveStageFromSurface('#F4F1EA'));
    expect(legacyCustom.accent).toBe('#A77842');
  });

  it('normalizes HEX strings and computes accurate contrast ratios', () => {
    expect(normalizeHexColor('abc', '#000000')).toBe('#AABBCC');
    expect(normalizeHexColor('#f0e5ce', '#000000')).toBe('#F0E5CE');
    expect(normalizeHexColor('invalid', '#11120F')).toBe('#11120F');

    // High contrast themes (> 7:1)
    expect(computeContrastRatio('#F0E5CE', '#403629')).toBeGreaterThan(7);
    expect(computeContrastRatio('#11120F', '#E8DDC8')).toBeGreaterThan(10);
    // Low contrast warning detection (< 4.5:1)
    expect(computeContrastRatio('#CFC4AE', '#E8DDC8')).toBeLessThan(4.5);
  });
});

describe('3D shelf slide audio persistence & engine safety', () => {
  beforeEach(() => {
    (globalThis as unknown as { localStorage: MemoryStorage }).localStorage = new MemoryStorage();
  });

  it('defaults to enabled at restrained 28% volume and persists user updates', () => {
    const initial = loadShelfAudioSettings();
    expect(initial).toEqual(DEFAULT_SHELF_AUDIO_SETTINGS);
    expect(initial.enabled).toBe(true);
    expect(initial.volume).toBe(28);

    saveShelfAudioSettings({ enabled: false, volume: 42 });
    expect(localStorage.getItem(SHELF_AUDIO_STORAGE_KEY)).toBeTruthy();

    const reloaded = loadShelfAudioSettings();
    expect(reloaded.enabled).toBe(false);
    expect(reloaded.volume).toBe(42);
  });

  it('clamps out-of-range volume and handles Node/headless environments safely without errors', () => {
    expect(sanitizeShelfAudioSettings({ enabled: true, volume: 180 }).volume).toBe(100);
    expect(sanitizeShelfAudioSettings({ enabled: true, volume: -10 }).volume).toBe(0);

    const engine = new ShelfAudioEngine({ enabled: true, volume: 28 });
    expect(engine.canPlayNow(1000)).toBe(true);
    expect(engine.playBookSlide(1, 1000)).toBe(false); // No window/AudioContext in Node -> safe no-op

    engine.updateSettings({ enabled: false, volume: 28 });
    expect(engine.canPlayNow(2000)).toBe(false);
    engine.dispose();
  });
});
