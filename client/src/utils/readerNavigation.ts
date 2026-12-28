/**
 * 阅读器翻页 / 定位相关的纯函数。
 *
 * 这里刻意不依赖 DOM 与 React，方便在 Node 环境下直接单元测试：
 *  - 文本格式（TXT / MD / HTML）的「章节 + 章内页码 / 滚动比例」定位串编解码；
 *  - EPUB / MOBI / AZW3 / FB2 的 foliate 定位串解析（CFI 或全书比例）；
 *  - 鼠标滚轮翻页的方向归一化与节流（防止一次滚动连翻十页）。
 */

export interface TextReaderPosition {
  /** 章节序号（0 起） */
  chapterIndex: number;
  /** 章内页码（0 起，分页 / 竖排模式使用） */
  page: number;
  /** 章内滚动比例 0..1（连续滚动模式使用） */
  ratio: number;
}

/** 恢复到章末（用于「上一页」跨章时回到上一章最后一页） */
export interface TextRestoreTarget extends Partial<TextReaderPosition> {
  end?: boolean;
}

const TEXT_LOCATOR_RE = /^ch:(\d+)(?:\|page:(\d+))?(?:\|ratio:([0-9]*\.?[0-9]+))?$/i;
const LEGACY_TEXT_LOCATOR_RE = /^ch:(\d+)/i;
const SECTION_LOCATOR_RE = /^fsec:(\d+)(?:\|ratio:([0-9]*\.?[0-9]+))?$/i;
const FRACTION_LOCATOR_RE = /^(?:frac:)?(0|1|0?\.[0-9]+)$/i;

/**
 * 生成文本格式的定位串，例如 `ch:12|page:3|ratio:0.2400`。
 * 旧数据只有 `ch:12`，解析时兼容。
 */
export function encodeTextLocator(chapterIndex: number, page: number, ratio: number): string {
  const ch = Math.max(0, Math.floor(Number.isFinite(chapterIndex) ? chapterIndex : 0));
  const p = Math.max(0, Math.floor(Number.isFinite(page) ? page : 0));
  const r = clamp(Number.isFinite(ratio) ? ratio : 0, 0, 1);
  return `ch:${ch}|page:${p}|ratio:${r.toFixed(4)}`;
}

export function parseTextLocator(locator: string | null | undefined): TextReaderPosition {
  const raw = String(locator ?? '').trim();
  const hit = TEXT_LOCATOR_RE.exec(raw);
  if (hit) {
    return {
      chapterIndex: toInt(hit[1]),
      page: toInt(hit[2]),
      ratio: clamp(Number(hit[3] ?? 0) || 0, 0, 1),
    };
  }
  const legacy = LEGACY_TEXT_LOCATOR_RE.exec(raw);
  if (legacy) return { chapterIndex: toInt(legacy[1]), page: 0, ratio: 0 };
  return { chapterIndex: 0, page: 0, ratio: 0 };
}

export interface FoliateTarget {
  /** 有效 CFI 定位串（含 `,,` 的区间 CFI 同样合法，曾经被误判丢弃） */
  cfi?: string;
  /** 全书比例 0..1，作为 CFI 不可用时的兜底 */
  fraction?: number;
  /** 连续滚动模式下的 spine section 索引及章内偏移 0..1 */
  sectionIndex?: number;
  sectionRatio?: number;
}

export function encodeFoliateScrollLocator(sectionIndex: number, ratio: number): string {
  const sec = Math.max(0, Math.floor(Number.isFinite(sectionIndex) ? sectionIndex : 0));
  const r = clamp(Number.isFinite(ratio) ? ratio : 0, 0, 1);
  return `fsec:${sec}|ratio:${r.toFixed(4)}`;
}

/**
 * 解析 foliate 定位串。支持 `epubcfi(...)`、连续滚动 `fsec:3|ratio:0.4200`、
 * 以及全书比例 `0.391` / `frac:0.391`。无法识别时返回 null。
 */
export function parseFoliateTarget(locator: string | null | undefined): FoliateTarget | null {
  const raw = String(locator ?? '').trim();
  if (!raw) return null;
  if (/^epubcfi\(/i.test(raw)) return { cfi: raw };
  const sec = SECTION_LOCATOR_RE.exec(raw);
  if (sec) {
    return {
      sectionIndex: toInt(sec[1]),
      sectionRatio: clamp(Number(sec[2] ?? 0) || 0, 0, 1),
    };
  }
  const fraction = FRACTION_LOCATOR_RE.exec(raw);
  if (fraction) return { fraction: clamp(Number(fraction[1]), 0, 1) };
  return null;
}

/** 把文本阅读位置换算成全书百分比（0..100）。 */
export function textPercentage(chapterIndex: number, chapterCount: number, ratioInChapter: number): number {
  const total = Math.max(1, Math.floor(chapterCount) || 1);
  const ch = clamp(Math.floor(chapterIndex) || 0, 0, total - 1);
  const ratio = clamp(Number.isFinite(ratioInChapter) ? ratioInChapter : 0, 0, 1);
  return clamp(((ch + ratio) / total) * 100, 0, 100);
}

/** 归一化 wheel 事件的 delta（行 / 页模式统一换算成像素）。 */
export function normalizeWheelDelta(delta: number, deltaMode: number, pageSize = 800): number {
  const value = Number.isFinite(delta) ? delta : 0;
  if (deltaMode === 1) return value * 16;
  if (deltaMode === 2) return value * pageSize;
  return value;
}

/**
 * 滚轮翻页节流器。
 *
 * 一次滚轮手势会连发多个 wheel 事件，这里累积位移，越过阈值且冷却结束才返回翻页方向，
 * 保证「一格滚轮 = 一页」，而不是瞬间翻掉半本书。
 */
export class WheelTurnGate {
  private accum = 0;
  private lastTurnAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly threshold = 56,
    private readonly cooldownMs = 350,
  ) {}

  reset(): void {
    this.accum = 0;
    this.lastTurnAt = Number.NEGATIVE_INFINITY;
  }

  /** @returns 1 = 下一页，-1 = 上一页，0 = 本事件不翻页 */
  push(deltaX: number, deltaY: number, now: number): -1 | 0 | 1 {
    const delta = Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY;
    if (!Number.isFinite(delta) || delta === 0) return 0;
    if (now - this.lastTurnAt < this.cooldownMs) {
      // 冷却期内吞掉位移，避免快速滚轮排队翻页
      this.accum = 0;
      return 0;
    }
    this.accum += delta;
    if (Math.abs(this.accum) < this.threshold) return 0;
    const direction: -1 | 1 = this.accum > 0 ? 1 : -1;
    this.accum = 0;
    this.lastTurnAt = now;
    return direction;
  }
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function toInt(input: string | undefined): number {
  const n = Number.parseInt(input ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}
