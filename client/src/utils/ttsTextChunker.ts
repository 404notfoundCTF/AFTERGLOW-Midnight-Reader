export interface TtsBlockInput {
  sectionIndex: number;
  blockIndex: number;
  text: string;
}

export interface TtsChunk {
  id: string;
  sectionIndex: number;
  paraIndex: number;
  sentenceIndex: number;
  startInPara: number;
  endInPara: number;
  text: string;
}

export interface SplitParagraphOptions {
  minLen?: number;
  maxLen?: number;
}

const HARD_SPLIT_RE = /[^。！？；…!?;]+[。！？；…!?;]*[”’"'」』）)]*/g;
const SOFT_BREAK_CHARS = new Set(['，', ',', '、', '：', ':', ' ', '\t', '—', '─', ')']);

function splitLongSegment(segment: string, baseOffset: number, maxLen: number): Array<{ text: string; start: number; end: number }> {
  if (segment.length <= maxLen) {
    return [{ text: segment, start: baseOffset, end: baseOffset + segment.length }];
  }

  const out: Array<{ text: string; start: number; end: number }> = [];
  let cursor = 0;

  while (cursor < segment.length) {
    const remaining = segment.length - cursor;
    if (remaining <= maxLen) {
      out.push({
        text: segment.slice(cursor),
        start: baseOffset + cursor,
        end: baseOffset + segment.length,
      });
      break;
    }

    // Prefer splitting cleanly on a soft pause punctuation mark inside [maxLen * 0.55 .. maxLen]
    const minCut = Math.max(24, Math.floor(maxLen * 0.55));
    let cut = -1;
    for (let i = cursor + maxLen; i >= cursor + minCut; i--) {
      if (SOFT_BREAK_CHARS.has(segment[i - 1])) {
        cut = i;
        break;
      }
    }
    if (cut === -1) {
      cut = cursor + maxLen;
    }

    out.push({
      text: segment.slice(cursor, cut),
      start: baseOffset + cursor,
      end: baseOffset + cut,
    });
    cursor = cut;
  }

  return out;
}

/**
 * 将单个自然段拆分为适合流式语音合成的句块（默认 60~140 字）。
 * 保持与原文的精确偏移映射，用于朗读高亮定位。
 */
export function splitParagraphToChunks(
  paragraphText: string,
  sectionIndex: number,
  paraIndex: number,
  opts: SplitParagraphOptions = {},
): TtsChunk[] {
  const minLen = opts.minLen ?? 60;
  const maxLen = opts.maxLen ?? 140;
  const cleaned = paragraphText.trim();
  if (!cleaned) return [];

  const leadingTrim = paragraphText.indexOf(cleaned);
  const rawMatches: Array<{ text: string; start: number; end: number }> = [];

  for (const m of cleaned.matchAll(HARD_SPLIT_RE)) {
    const raw = m[0];
    const idx = m.index ?? 0;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const trimDelta = raw.indexOf(trimmed);
    const absStart = leadingTrim + idx + trimDelta;
    rawMatches.push(...splitLongSegment(trimmed, absStart, maxLen));
  }

  if (rawMatches.length === 0) {
    rawMatches.push(...splitLongSegment(cleaned, leadingTrim, maxLen));
  }

  // Merge adjacent short clauses until they sit comfortably around [minLen, maxLen]
  const merged: Array<{ text: string; start: number; end: number }> = [];
  for (const piece of rawMatches) {
    if (merged.length === 0) {
      merged.push({ ...piece });
      continue;
    }
    const last = merged[merged.length - 1];
    const combinedLen = last.text.length + piece.text.length;
    if ((last.text.length < minLen || piece.text.length < 16) && combinedLen <= maxLen) {
      last.text = paragraphText.slice(last.start, piece.end).trim() || `${last.text} ${piece.text}`;
      last.end = piece.end;
    } else {
      merged.push({ ...piece });
    }
  }

  return merged.map((seg, sentenceIndex) => ({
    id: `s${sectionIndex}-p${paraIndex}-c${sentenceIndex}`,
    sectionIndex,
    paraIndex,
    sentenceIndex,
    startInPara: seg.start,
    endInPara: seg.end,
    text: seg.text,
  }));
}

export function buildChunksFromBlocks(
  blocks: TtsBlockInput[],
  startBlockIndex = 0,
  opts?: SplitParagraphOptions,
): { chunks: TtsChunk[]; startChunkIndex: number } {
  const chunks: TtsChunk[] = [];
  let startChunkIndex = 0;
  let foundStart = false;

  for (const blk of blocks) {
    const sub = splitParagraphToChunks(blk.text, blk.sectionIndex, blk.blockIndex, opts);
    if (!foundStart && blk.blockIndex >= startBlockIndex && sub.length > 0) {
      startChunkIndex = chunks.length;
      foundStart = true;
    }
    chunks.push(...sub);
  }

  return { chunks, startChunkIndex };
}
