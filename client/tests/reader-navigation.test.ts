import { describe, expect, it } from 'vitest';
import {
  WheelTurnGate,
  encodeTextLocator,
  normalizeWheelDelta,
  parseFoliateTarget,
  parseTextLocator,
  textPercentage,
} from '../src/utils/readerNavigation';

describe('阅读器翻页 / 定位辅助函数', () => {
  it('文本定位串可往返编解码，并兼容只有章节号的旧数据', () => {
    const locator = encodeTextLocator(3, 2, 0.4567);
    expect(locator).toBe('ch:3|page:2|ratio:0.4567');
    expect(parseTextLocator(locator)).toEqual({ chapterIndex: 3, page: 2, ratio: 0.4567 });
    expect(parseTextLocator('ch:12')).toEqual({ chapterIndex: 12, page: 0, ratio: 0 });
    expect(parseTextLocator('')).toEqual({ chapterIndex: 0, page: 0, ratio: 0 });
    expect(parseTextLocator('ch:5|page:0|ratio:1.5').ratio).toBe(1);
  });

  it('接受含 ",,/" 的区间 CFI（此前被误判为无效定位串，导致无法续读）', () => {
    const cfi = 'epubcfi(/6/12!/4/2,/30,/58/1:81)';
    expect(parseFoliateTarget(cfi)?.cfi).toBe(cfi);
    const emptyStart = 'epubcfi(/6/2!/4/2,,/6/1:39)';
    expect(parseFoliateTarget(emptyStart)?.cfi).toBe(emptyStart);
    expect(parseFoliateTarget('0.3910')).toEqual({ fraction: 0.391 });
    expect(parseFoliateTarget('frac:0.75')).toEqual({ fraction: 0.75 });
    expect(parseFoliateTarget('sec:3')).toBeNull();
    expect(parseFoliateTarget('')).toBeNull();
  });

  it('把章节内位置换算为全书百分比', () => {
    expect(textPercentage(0, 10, 0)).toBe(0);
    expect(textPercentage(9, 10, 1)).toBe(100);
    expect(textPercentage(4, 10, 0.5)).toBeCloseTo(45, 5);
    expect(textPercentage(99, 10, 1)).toBe(100);
  });

  it('一次滚轮手势只翻一页（节流 + 冷却）', () => {
    const gate = new WheelTurnGate(50, 300);
    expect(gate.push(0, 10, 1000)).toBe(0);
    expect(gate.push(0, 30, 1010)).toBe(0);
    expect(gate.push(0, 20, 1020)).toBe(1);
    expect(gate.push(0, 120, 1100)).toBe(0);
    expect(gate.push(0, 120, 1200)).toBe(0);
    expect(gate.push(0, 120, 1400)).toBe(1);
    expect(gate.push(0, -120, 2000)).toBe(-1);
    gate.reset();
    expect(gate.push(0, 20, 2100)).toBe(0);
  });

  it('归一化行模式 / 页模式的滚轮增量', () => {
    expect(normalizeWheelDelta(3, 1)).toBe(48);
    expect(normalizeWheelDelta(1, 2, 800)).toBe(800);
    expect(normalizeWheelDelta(120, 0)).toBe(120);
  });
});
