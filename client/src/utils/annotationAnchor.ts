import type { AnnotationItem, AnnotationStyle } from '../types';

export interface HighlighterColorPreset {
  id: string;
  label: string;
  hex: string;
}

/** 柔和、高可读性荧光笔预设色（兼顾黑金、羊皮纸、墨绿、纯白四种主题） */
export const HIGHLIGHTER_PRESETS: HighlighterColorPreset[] = [
  { id: 'cream', label: '柔和米黄', hex: '#F3DF9A' },
  { id: 'gold', label: '暖金色', hex: '#D9B277' },
  { id: 'sky', label: '浅蓝色', hex: '#9CC8F5' },
  { id: 'mint', label: '柔和绿色', hex: '#9BD6A8' },
  { id: 'blush', label: '淡粉色', hex: '#F2B4C6' },
  { id: 'lavender', label: '浅紫色', hex: '#C8B3F2' },
];

const LEGACY_COLOR_HEX: Record<string, string> = {
  gold: '#C69A63',
  amber: '#D97706',
  slate: '#6495ED',
  olive: '#6B8E23',
};

export function normalizeAnnotationStyle(style?: string | null): 'highlight' | 'underline' | 'wavy' | 'strike' {
  if (style === 'strikethrough' || style === 'strike') return 'strike';
  if (style === 'underline') return 'underline';
  if (style === 'wavy') return 'wavy';
  return 'highlight';
}

export function normalizeHexColor(input?: string | null, fallback = '#D9B277'): string {
  const raw = (input || '').trim();
  if (!raw) return fallback;
  const legacy = LEGACY_COLOR_HEX[raw.toLowerCase()];
  if (legacy) return legacy;
  const clean = raw.startsWith('#') ? raw : `#${raw}`;
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) return clean.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(clean)) {
    const [, r, g, b] = clean;
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return fallback;
}

export function resolveAnnotationHexColor(color?: string | null, defaultAccent = '#C69A63'): string {
  return normalizeHexColor(color, defaultAccent);
}

export function hexToRgba(hex: string, alpha: number): string {
  const norm = normalizeHexColor(hex, '#D9B277').slice(1);
  const r = Number.parseInt(norm.slice(0, 2), 16);
  const g = Number.parseInt(norm.slice(2, 4), 16);
  const b = Number.parseInt(norm.slice(4, 6), 16);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

export interface SelectionContextSnapshot {
  selectedText: string;
  prefix: string;
  suffix: string;
  startOffset: number | null;
  endOffset: number | null;
}

const BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'SECTION', 'ARTICLE']);

function getClosestBlock(node: Node, root: HTMLElement): HTMLElement | null {
  let cur: Node | null = node;
  while (cur && cur !== root) {
    if (cur.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((cur as HTMLElement).tagName)) {
      return cur as HTMLElement;
    }
    cur = cur.parentNode;
  }
  return null;
}

/**
 * 在容器内安全提取 Range 的前缀/后缀上下文与字符偏移，避免依赖易失效的裸 DOM 索引。
 *
 * 注意：这里用 text-node 遍历拼出的 fullText 会在「块边界」插入 `\n`（与渲染时
 * paragraphs.join('\n') / applyDomTextAnnotations / findDomRangeByQuote 的坐标空间一致），
 * 而 `Range.toString()` 只做文本节点拼接、**不会**补换行。选区跨段时两者不一致，
 * 所以 selectedText 必须取 fullText 的同区间切片，保证 quote 与 offset/prefix/suffix
 * 处于同一坐标空间。
 */
export function extractSelectionContextFromDom(
  range: Range,
  root: HTMLElement,
  contextLen = 28,
): SelectionContextSnapshot {
  const selectedRaw = range.toString();
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (parent?.closest('[data-chapter-heading="1"]')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let cursor = 0;
  let prevBlock: HTMLElement | null = null;
  let fullText = '';
  let startOffset: number | null = null;
  let endOffset: number | null = null;

  let current = walker.nextNode() as Text | null;
  while (current) {
    const block = getClosestBlock(current, root);
    if (prevBlock && block && prevBlock !== block) {
      fullText += '\n';
      cursor += 1;
    }
    if (block) prevBlock = block;

    const val = current.nodeValue ?? '';
    if (current === range.startContainer) {
      startOffset = cursor + Math.max(0, Math.min(val.length, range.startOffset));
    }
    if (current === range.endContainer) {
      endOffset = cursor + Math.max(0, Math.min(val.length, range.endOffset));
    }
    fullText += val;
    cursor += val.length;
    current = walker.nextNode() as Text | null;
  }

  // Fallback when start/end containers were element nodes rather than direct Text nodes
  if (startOffset === null || endOffset === null) {
    const rawTrim = selectedRaw.trim();
    const exactIdx = rawTrim ? fullText.indexOf(rawTrim) : -1;
    if (exactIdx >= 0) {
      startOffset = exactIdx;
      endOffset = exactIdx + rawTrim.length;
    } else {
      // 跨段选区：range.toString() 没有块间换行，退化为忽略空白差异的宽松匹配
      const loose = findLooseQuoteMatches(fullText, rawTrim, 1)[0];
      if (loose) {
        startOffset = loose.start;
        endOffset = loose.end;
      }
    }
  }

  if (startOffset !== null && endOffset !== null && endOffset >= startOffset) {
    const prefix = fullText.slice(Math.max(0, startOffset - contextLen), startOffset);
    const suffix = fullText.slice(endOffset, Math.min(fullText.length, endOffset + contextLen));
    // 与 offsets 同一坐标空间：跨段时保留块间换行（否则恢复定位会因 quote 缺少换行而失败）
    const sliced = fullText.slice(startOffset, endOffset).trim();
    return {
      selectedText: sliced || selectedRaw.trim(),
      prefix,
      suffix,
      startOffset,
      endOffset,
    };
  }

  return {
    selectedText: selectedRaw.trim(),
    prefix: '',
    suffix: '',
    startOffset: null,
    endOffset: null,
  };
}

/** 去掉所有空白字符（用于跨段选区的宽松匹配） */
function stripWhitespace(text: string): string {
  return text.replace(/\s+/g, '');
}

interface LooseQuoteMatch {
  start: number;
  end: number;
}

/**
 * 把 fullText 压缩成「去空白」版本并记录每个字符在原串中的下标，
 * 在压缩串里查找 quote，再映射回原串的 [start, end)。
 * 用于：quote 丢掉了段落间的 `\n`（Range.toString() 的行为）但正文里有换行的情况。
 */
export function findLooseQuoteMatches(fullText: string, quote: string, limit = 20): LooseQuoteMatch[] {
  const compactQuote = stripWhitespace(quote);
  if (!compactQuote) return [];
  const chars: string[] = [];
  const map: number[] = [];
  for (let i = 0; i < fullText.length; i++) {
    const ch = fullText[i];
    if (/\s/.test(ch)) continue;
    chars.push(ch);
    map.push(i);
  }
  const compact = chars.join('');
  const out: LooseQuoteMatch[] = [];
  let from = 0;
  while (out.length < limit) {
    const idx = compact.indexOf(compactQuote, from);
    if (idx < 0) break;
    const start = map[idx];
    const end = map[idx + compactQuote.length - 1] + 1;
    out.push({ start, end });
    from = idx + 1;
  }
  return out;
}

export interface LocatedRange {
  start: number;
  end: number;
}

function suffixPrefixScore(fullText: string, start: number, end: number, prefix?: string, suffix?: string): number {
  let score = 0;
  if (prefix) {
    const before = fullText.slice(Math.max(0, start - prefix.length), start);
    for (let i = 1; i <= Math.min(prefix.length, before.length); i++) {
      if (prefix[prefix.length - i] === before[before.length - i]) score += 2;
      else break;
    }
  }
  if (suffix) {
    const after = fullText.slice(end, Math.min(fullText.length, end + suffix.length));
    for (let i = 0; i < Math.min(suffix.length, after.length); i++) {
      if (suffix[i] === after[i]) score += 2;
      else break;
    }
  }
  return score;
}

/**
 * 依据 offset + prefix/suffix + selected_text 在当前章节全文中精准定位批注。
 * 支持跨段落文本与重复短语的消歧。
 */
export function locateAnnotationInText(
  fullText: string,
  ann: Pick<AnnotationItem, 'selected_text' | 'prefix' | 'suffix' | 'start_offset' | 'end_offset'>,
): LocatedRange | null {
  const quote = (ann.selected_text || '').trim();
  if (!quote || !fullText) return null;

  // 1) Fast exact offset check
  if (
    typeof ann.start_offset === 'number' &&
    typeof ann.end_offset === 'number' &&
    ann.start_offset >= 0 &&
    ann.end_offset <= fullText.length &&
    ann.end_offset > ann.start_offset
  ) {
    const slice = fullText.slice(ann.start_offset, ann.end_offset);
    if (slice === quote || slice.trim() === quote) {
      return { start: ann.start_offset, end: ann.end_offset };
    }
    // 1.5) 旧数据兼容：选区跨段时 selected_text 可能丢掉了段落之间的换行
    // （历史版本用 Range.toString() 取文本，它不补换行），而正文里是 '\n'。
    // 忽略空白差异后若区间内容一致，就认为 offset 命中，并把首尾空白收紧。
    const compactQuote = stripWhitespace(quote);
    if (compactQuote && stripWhitespace(slice) === compactQuote) {
      let s = ann.start_offset;
      let e = ann.end_offset;
      while (s < e && /\s/.test(fullText[s])) s++;
      while (e > s && /\s/.test(fullText[e - 1])) e--;
      if (e > s) return { start: s, end: e };
    }
  }

  // 2) Collect all exact candidate matches
  const candidates: Array<{ start: number; end: number; score: number }> = [];
  let from = 0;
  while (from <= fullText.length) {
    const idx = fullText.indexOf(quote, from);
    if (idx < 0) break;
    const end = idx + quote.length;
    let score = suffixPrefixScore(fullText, idx, end, ann.prefix, ann.suffix);
    if (typeof ann.start_offset === 'number') {
      score -= Math.min(12, Math.abs(idx - ann.start_offset) / 200);
    }
    candidates.push({ start: idx, end, score });
    from = idx + Math.max(1, quote.length);
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.score - a.score || a.start - b.start);
    return { start: candidates[0].start, end: candidates[0].end };
  }

  // 3) Cross-line whitespace flexible fallback (e.g. multiple newlines between paragraphs)
  const lines = quote
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length > 1) {
    const escaped = lines.map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    try {
      const rx = new RegExp(escaped.join('\\s+'), 'g');
      let m: RegExpExecArray | null;
      const flexCandidates: Array<{ start: number; end: number; score: number }> = [];
      while ((m = rx.exec(fullText)) !== null) {
        const start = m.index;
        const end = start + m[0].length;
        flexCandidates.push({
          start,
          end,
          score: suffixPrefixScore(fullText, start, end, ann.prefix, ann.suffix),
        });
        if (flexCandidates.length >= 20) break;
      }
      if (flexCandidates.length > 0) {
        flexCandidates.sort((a, b) => b.score - a.score || a.start - b.start);
        return { start: flexCandidates[0].start, end: flexCandidates[0].end };
      }
    } catch {
      // ignore invalid regex
    }
  }

  // 4) 忽略所有空白差异的宽松匹配（跨段选区丢换行、段落间空白不一致等）
  const looseMatches = findLooseQuoteMatches(fullText, quote, 20);
  if (looseMatches.length > 0) {
    const ranked = looseMatches.map((m) => ({
      ...m,
      score:
        suffixPrefixScore(fullText, m.start, m.end, ann.prefix, ann.suffix) -
        (typeof ann.start_offset === 'number' ? Math.min(12, Math.abs(m.start - ann.start_offset) / 200) : 0),
    }));
    ranked.sort((a, b) => b.score - a.score || a.start - b.start);
    return { start: ranked[0].start, end: ranked[0].end };
  }

  return null;
}

export interface TextAnnotationSegment {
  text: string;
  annotations: AnnotationItem[];
}

export interface ChapterAnnotationInterval {
  annotation: AnnotationItem;
  start: number;
  end: number;
}

export function resolveChapterAnnotationIntervals(
  fullText: string,
  chapterIndex: number,
  annotations: AnnotationItem[],
): Map<string, LocatedRange> {
  const map = new Map<string, LocatedRange>();
  for (const ann of annotations) {
    if (ann.chapter_index !== chapterIndex) continue;
    const hit = locateAnnotationInText(fullText, ann);
    if (hit) map.set(ann.id, hit);
  }
  return map;
}

/**
 * 将一段文字按照所有相交/重叠的批注区间切割为互不重叠的扁平区间，
 * 支持单段多处批注、跨段批注、同段叠加下划线+波浪线+删除线+荧光笔，完全无数量上限。
 */
export function segmentParagraphAnnotations(
  paragraphText: string,
  paragraphStartOffset: number,
  intervals: ChapterAnnotationInterval[],
): TextAnnotationSegment[] {
  const len = paragraphText.length;
  if (len === 0) return [{ text: '', annotations: [] }];

  const paraEnd = paragraphStartOffset + len;
  const local: Array<{ start: number; end: number; ann: AnnotationItem }> = [];
  const cuts = new Set<number>([0, len]);

  for (const it of intervals) {
    if (it.end <= paragraphStartOffset || it.start >= paraEnd) continue;
    const s = Math.max(0, it.start - paragraphStartOffset);
    const e = Math.min(len, it.end - paragraphStartOffset);
    if (e > s) {
      local.push({ start: s, end: e, ann: it.annotation });
      cuts.add(s);
      cuts.add(e);
    }
  }

  if (local.length === 0) {
    return [{ text: paragraphText, annotations: [] }];
  }

  const sortedCuts = Array.from(cuts).sort((a, b) => a - b);
  const segments: TextAnnotationSegment[] = [];
  for (let i = 0; i < sortedCuts.length - 1; i++) {
    const a = sortedCuts[i];
    const b = sortedCuts[i + 1];
    if (b <= a) continue;
    const covering = local.filter((l) => l.start <= a && l.end >= b).map((l) => l.ann);
    const prev = segments[segments.length - 1];
    if (
      prev &&
      prev.annotations.length === covering.length &&
      prev.annotations.every((p, idx) => p.id === covering[idx].id)
    ) {
      prev.text += paragraphText.slice(a, b);
    } else {
      segments.push({ text: paragraphText.slice(a, b), annotations: covering });
    }
  }
  return segments;
}

/**
 * 清理并安全重绘 MD / HTML DOM 容器内的批注标记。
 * 逐一在叶级 Text 节点内部切片，不使用 Range.surroundContents()，安全兼容跨标签与重叠批注。
 */
export function applyDomTextAnnotations(
  root: HTMLElement,
  chapterIndex: number,
  annotations: AnnotationItem[],
  isDark: boolean,
  defaultAccent = '#C69A63',
): Map<string, HTMLElement> {
  // 1) Unwrap previous annotation spans without altering original markup
  const prevWraps = Array.from(root.querySelectorAll('span[data-ma-ann-wrap="1"]'));
  for (const span of prevWraps) {
    const parent = span.parentNode;
    if (!parent) continue;
    while (span.firstChild) {
      parent.insertBefore(span.firstChild, span);
    }
    parent.removeChild(span);
  }
  root.normalize();

  const firstElements = new Map<string, HTMLElement>();
  const chapterAnns = annotations.filter((a) => a.chapter_index === chapterIndex);
  if (chapterAnns.length === 0) return firstElements;

  // 2) Index all leaf Text nodes
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (parent?.closest('[data-chapter-heading="1"]')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const nodes: Array<{ node: Text; start: number; end: number; text: string }> = [];
  let fullText = '';
  let cursor = 0;
  let prevBlock: HTMLElement | null = null;
  let cur = walker.nextNode() as Text | null;
  while (cur) {
    const block = getClosestBlock(cur, root);
    if (prevBlock && block && prevBlock !== block) {
      fullText += '\n';
      cursor += 1;
    }
    if (block) prevBlock = block;
    const text = cur.nodeValue ?? '';
    nodes.push({ node: cur, start: cursor, end: cursor + text.length, text });
    fullText += text;
    cursor += text.length;
    cur = walker.nextNode() as Text | null;
  }

  // 3) Resolve intervals in fullText
  const intervals: Array<{ start: number; end: number; ann: AnnotationItem }> = [];
  for (const ann of chapterAnns) {
    const hit = locateAnnotationInText(fullText, ann);
    if (hit) intervals.push({ start: hit.start, end: hit.end, ann });
  }
  if (intervals.length === 0) return firstElements;

  // 4) Split each Text node according to intersecting intervals
  for (const item of nodes) {
    if (!item.text) continue;
    const cuts = new Set<number>([0, item.text.length]);
    const local: Array<{ start: number; end: number; ann: AnnotationItem }> = [];
    for (const iv of intervals) {
      if (iv.end <= item.start || iv.start >= item.end) continue;
      const s = Math.max(0, iv.start - item.start);
      const e = Math.min(item.text.length, iv.end - item.start);
      if (e > s) {
        local.push({ start: s, end: e, ann: iv.ann });
        cuts.add(s);
        cuts.add(e);
      }
    }
    if (local.length === 0) continue;

    const parent = item.node.parentNode;
    if (!parent) continue;
    const frag = doc.createDocumentFragment();
    const sorted = Array.from(cuts).sort((a, b) => a - b);
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i];
      const b = sorted[i + 1];
      if (b <= a) continue;
      const slice = item.text.slice(a, b);
      const covering = local.filter((l) => l.start <= a && l.end >= b).map((l) => l.ann);
      if (covering.length === 0) {
        frag.appendChild(doc.createTextNode(slice));
        continue;
      }
      const el = buildStackedAnnotationElement(doc, slice, covering, isDark, defaultAccent);
      frag.appendChild(el);
      for (const ann of covering) {
        if (!firstElements.has(ann.id)) firstElements.set(ann.id, el);
      }
    }
    parent.replaceChild(frag, item.node);
  }

  return firstElements;
}

function buildStackedAnnotationElement(
  doc: Document,
  text: string,
  covering: AnnotationItem[],
  isDark: boolean,
  defaultAccent: string,
): HTMLElement {
  const outer = doc.createElement('span');
  outer.setAttribute('data-ma-ann-wrap', '1');
  outer.setAttribute('data-annotation-ids', covering.map((c) => c.id).join(' '));

  const highlights = covering.filter((c) => normalizeAnnotationStyle(c.style) === 'highlight');
  if (highlights.length > 0) {
    const layers = highlights.map((h) => {
      const rgba = hexToRgba(resolveAnnotationHexColor(h.color, defaultAccent), isDark ? 0.34 : 0.42);
      return `linear-gradient(${rgba}, ${rgba})`;
    });
    outer.style.backgroundImage = layers.join(', ');
    outer.style.borderRadius = '2px';
    outer.style.padding = '0 1px';
    outer.style.boxDecorationBreak = 'clone';
  }

  const decos = covering.filter((c) => normalizeAnnotationStyle(c.style) !== 'highlight');
  if (decos.length === 0) {
    outer.appendChild(doc.createTextNode(text));
    return outer;
  }

  let innermost: HTMLElement = outer;
  decos.forEach((d, idx) => {
    const target = idx === 0 ? outer : doc.createElement('span');
    if (idx > 0) {
      target.setAttribute('data-ma-ann-wrap', '1');
      innermost.appendChild(target);
      innermost = target;
    }
    const kind = normalizeAnnotationStyle(d.style);
    const hex = resolveAnnotationHexColor(d.color, defaultAccent);
    if (kind === 'underline') target.className = 'ma-ann-underline';
    else if (kind === 'wavy') target.className = 'ma-ann-wavy';
    else if (kind === 'strike') target.className = 'ma-ann-strike';
    target.style.textDecorationColor = hex;
  });
  innermost.appendChild(doc.createTextNode(text));
  return outer;
}

/**
 * 在纯 DOM（如 foliate 章节 iframe Document）中依据引用原文+上下文精确还原 Range，用于文本批注恢复或跳转闪烁。
 */
export function findDomRangeByQuote(
  doc: Document,
  ann: Pick<AnnotationItem, 'selected_text' | 'prefix' | 'suffix' | 'start_offset' | 'end_offset'>,
): Range | null {
  const body = doc.body;
  if (!body) return null;
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  const entries: Array<{ node: Text; start: number; end: number; text: string }> = [];
  let fullText = '';
  let cursor = 0;
  let prevBlock: HTMLElement | null = null;
  let cur = walker.nextNode() as Text | null;
  while (cur) {
    const block = getClosestBlock(cur, body);
    if (prevBlock && block && prevBlock !== block) {
      fullText += '\n';
      cursor += 1;
    }
    if (block) prevBlock = block;
    const text = cur.nodeValue ?? '';
    entries.push({ node: cur, start: cursor, end: cursor + text.length, text });
    fullText += text;
    cursor += text.length;
    cur = walker.nextNode() as Text | null;
  }

  const located = locateAnnotationInText(fullText, ann);
  if (!located) return null;

  let startNode: Text | null = null;
  let startOffset = 0;
  let endNode: Text | null = null;
  let endOffset = 0;

  for (const e of entries) {
    if (!startNode && located.start >= e.start && located.start <= e.end) {
      startNode = e.node;
      startOffset = Math.max(0, Math.min(e.text.length, located.start - e.start));
    }
    if (located.end >= e.start && located.end <= e.end) {
      endNode = e.node;
      endOffset = Math.max(0, Math.min(e.text.length, located.end - e.start));
      break;
    }
  }

  if (!startNode || !endNode) return null;
  const range = doc.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  return range;
}

export function styleLabel(style: AnnotationStyle): string {
  switch (normalizeAnnotationStyle(style)) {
    case 'underline':
      return '下划线';
    case 'wavy':
      return '波浪线';
    case 'strike':
      return '删除线';
    default:
      return '荧光笔';
  }
}
