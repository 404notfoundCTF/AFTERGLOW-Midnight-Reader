import { describe, expect, it } from 'vitest';
import type { AnnotationItem } from '../../types';
import {
  HIGHLIGHTER_PRESETS,
  findLooseQuoteMatches,
  hexToRgba,
  locateAnnotationInText,
  normalizeAnnotationStyle,
  normalizeHexColor,
  resolveAnnotationHexColor,
  resolveChapterAnnotationIntervals,
  segmentParagraphAnnotations,
} from '../annotationAnchor';

function makeAnn(overrides: Partial<AnnotationItem> & { id: string; selected_text: string }): AnnotationItem {
  return {
    book_id: 'book-1',
    style: 'highlight',
    color: '#D9B277',
    locator: 'ch:0',
    chapter_index: 0,
    note: '',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('annotationAnchor & unlimited overlapping annotations', () => {
  it('normalizes legacy colors, custom HEX, and RGBA conversion', () => {
    expect(HIGHLIGHTER_PRESETS.length).toBe(6);
    expect(normalizeHexColor('f2b4c6')).toBe('#F2B4C6');
    expect(normalizeHexColor('#abc')).toBe('#AABBCC');
    expect(resolveAnnotationHexColor('gold')).toBe('#C69A63');
    expect(resolveAnnotationHexColor('#9CC8F5')).toBe('#9CC8F5');
    expect(hexToRgba('#F2B4C6', 0.35)).toBe('rgba(242, 180, 198, 0.35)');
    expect(normalizeAnnotationStyle('strikethrough')).toBe('strike');
    expect(normalizeAnnotationStyle('wavy')).toBe('wavy');
  });

  it('disambiguates repeated occurrences using prefix/suffix/offset', () => {
    const text = '第一段中的灯火微弱地闪烁。第二段里的灯火照亮了夜航图。第三段还有灯火在远处。';
    const first = makeAnn({
      id: 'a1',
      selected_text: '灯火',
      prefix: '第一段中的',
      suffix: '微弱地闪烁',
      start_offset: text.indexOf('灯火'),
      end_offset: text.indexOf('灯火') + 2,
    });
    const secondIdx = text.indexOf('灯火', 10);
    const second = makeAnn({
      id: 'a2',
      selected_text: '灯火',
      prefix: '第二段里的',
      suffix: '照亮了夜航图',
      start_offset: secondIdx,
      end_offset: secondIdx + 2,
    });
    // Even if offset shifts slightly after editing earlier text, prefix+suffix finds the 2nd match cleanly
    const shiftedSecond = makeAnn({
      ...second,
      id: 'a2-shifted',
      start_offset: secondIdx + 5,
      end_offset: secondIdx + 7,
    });

    expect(locateAnnotationInText(text, first)).toEqual({ start: text.indexOf('灯火'), end: text.indexOf('灯火') + 2 });
    expect(locateAnnotationInText(text, second)).toEqual({ start: secondIdx, end: secondIdx + 2 });
    expect(locateAnnotationInText(text, shiftedSecond)).toEqual({ start: secondIdx, end: secondIdx + 2 });
  });

  it('supports overlapping highlight + underline + wavy + strike on a paragraph without dropping any mark', () => {
    const para = '凌晨四点半，东方的海平面出现一道极淡的琥珀色光带。';
    const anns: AnnotationItem[] = [
      makeAnn({ id: 'h1', style: 'highlight', color: '#F2B4C6', selected_text: '东方的海平面出现一道极淡的琥珀色光带' }),
      makeAnn({ id: 'u1', style: 'underline', color: '#C69A63', selected_text: '海平面出现一道' }),
      makeAnn({ id: 'w1', style: 'wavy', color: '#D97706', selected_text: '一道极淡的琥珀色' }),
      makeAnn({ id: 's1', style: 'strike', color: '#9E9589', selected_text: '极淡的' }),
    ];

    const locatedMap = resolveChapterAnnotationIntervals(para, 0, anns);
    const intervals = anns.map((a) => ({ annotation: a, ...locatedMap.get(a.id)! }));
    const segments = segmentParagraphAnnotations(para, 0, intervals);

    // Every annotation ID must appear in rendered segments
    const seenIds = new Set(segments.flatMap((s) => s.annotations.map((a) => a.id)));
    expect(seenIds).toEqual(new Set(['h1', 'u1', 'w1', 's1']));

    // Overlapping middle slice "极淡的" carries highlight + wavy + strike together
    const middleSeg = segments.find((s) => s.text === '极淡的');
    expect(middleSeg).toBeTruthy();
    expect(middleSeg?.annotations.map((a) => a.id)).toEqual(['h1', 'w1', 's1']);
  });

  it('handles cross-paragraph annotations and 50+ annotations in one chapter with no limit', () => {
    const paragraphs = Array.from({ length: 60 }, (_, i) => `第${i + 1}段航行日志记录：编号N${i + 10}信号正常。`);
    const fullPlain = paragraphs.join('\n');

    const anns: AnnotationItem[] = paragraphs.map((_, i) =>
      makeAnn({
        id: `bulk-${i}`,
        style: i % 4 === 0 ? 'highlight' : i % 4 === 1 ? 'underline' : i % 4 === 2 ? 'wavy' : 'strike',
        color: i % 4 === 0 ? '#9CC8F5' : '#C69A63',
        selected_text: `编号N${i + 10}`,
      }),
    );
    // Add a cross-paragraph selection spanning paragraph 0 end -> paragraph 1 start
    anns.push(
      makeAnn({
        id: 'cross-para',
        style: 'underline',
        color: '#D9B277',
        selected_text: `信号正常。\n第2段航行日志`,
      }),
    );

    const located = resolveChapterAnnotationIntervals(fullPlain, 0, anns);
    expect(located.size).toBe(61);

    const intervals = anns.map((a) => ({ annotation: a, ...located.get(a.id)! }));
    let offset = 0;
    const foundPerPara: string[] = [];
    for (const p of paragraphs) {
      const segs = segmentParagraphAnnotations(p, offset, intervals);
      segs.forEach((s) => s.annotations.forEach((a) => foundPerPara.push(a.id)));
      offset += p.length + 1;
    }

    for (let i = 0; i < 60; i++) {
      expect(foundPerPara).toContain(`bulk-${i}`);
    }
    expect(foundPerPara.filter((id) => id === 'cross-para').length).toBe(2);
  });

  it('跨段选区丢失段间换行时，仍能凭 offset 恢复定位（旧数据兼容）', () => {
    const paragraphs = ['卷首　河岸札记', '灯塔沿革', '清晨的潮水漫过旧石阶，只留下细微的盐痕；', '正午的风穿过长堤，只带走半页纸鸢；', '黄昏的雨落在船坞，只敲响三更灯火。', '------附录'];
    const fullPlain = paragraphs.join('\n');
    const start = paragraphs[0].length + 1 + paragraphs[1].length + 1;
    const end = start + paragraphs[2].length + 1 + paragraphs[3].length + 1 + paragraphs[4].length;
    // 历史版本存下的 selected_text：没有段落之间的 '\n'
    const legacy = makeAnn({
      id: 'legacy',
      selected_text: `${paragraphs[2]}${paragraphs[3]}${paragraphs[4]}`,
      prefix: `${paragraphs[0]}\n${paragraphs[1]}\n`,
      suffix: `\n${paragraphs[5]}`,
      start_offset: start,
      end_offset: end,
    });
    expect(locateAnnotationInText(fullPlain, legacy)).toEqual({ start, end });
  });

  it('没有 offset 时也能跨段宽松匹配（忽略空白差异）', () => {
    const fullPlain = '第一段开头的句子。\n第二段中间的话，\n第三段结尾。\n无关内容。\n第一段开头的句子。\n第二段中间的话，\n第三段结尾。';
    const quoteNoBreaks = '第二段中间的话，第三段结尾。';
    const ann = makeAnn({
      id: 'loose-near-first',
      selected_text: quoteNoBreaks,
      prefix: '第一段开头的句子。\n',
      suffix: '\n无关内容。',
    });
    const hit = locateAnnotationInText(fullPlain, ann);
    const expectedStart = fullPlain.indexOf('第二段中间的话，');
    const expectedEnd = fullPlain.indexOf('第三段结尾。', expectedStart) + '第三段结尾。'.length;
    expect(hit).toEqual({ start: expectedStart, end: expectedEnd });
  });

  it('findLooseQuoteMatches 把压缩串的匹配位置映射回原串', () => {
    const text = 'A  B\nC';
    expect(findLooseQuoteMatches(text, 'ABC')).toEqual([{ start: 0, end: text.length }]);
    // 匹配跨越了中间的换行：区间覆盖 B、换行、C
    expect(findLooseQuoteMatches(text, 'B C')).toEqual([{ start: 3, end: 6 }]);
    expect(findLooseQuoteMatches(text, '   ')).toEqual([]);
    expect(findLooseQuoteMatches(text, 'ABCD')).toEqual([]);
  });
});
