/**
 * 统一全书阅读进度计算引擎（纯函数，无 DOM / React 依赖）
 *
 * 设计核心：
 *  - 单一可信数据源 UnifiedReadingProgress：页码、百分比、进度条滑块与持久化均从此导出；
 *  - 新书首页恒为 0.0%（禁止沿用「章号+1 / 总章数」造成 20% 初始偏移）；
 *  - 按真实内容权重（字符长度 charLength / EPUB 线性 section size）归一化计算全书偏移，
 *    避免不同章节长短悬殊造成的百分比跳变，并在单栏/双栏/竖排/改字号后维持同一全书位置。
 */

export interface ChapterWeightInput {
  index: number;
  title: string;
  charLength?: number;
}

export interface UnifiedReadingProgress {
  bookId: string;
  chapterIndex: number;
  chapterTitle: string;
  currentPage: number;
  totalPages: number;
  currentLocation: string;
  /** 全书归一化进度 [0, 1]，唯一主状态 */
  progressRatio: number;
  /** 百分比 [0, 100]，严格由 progressRatio * 100 导出 */
  progressPercent: number;
  isProgressReady: boolean;
  isSeeking: boolean;
}

export function createInitialProgress(bookId = ''): UnifiedReadingProgress {
  return {
    bookId,
    chapterIndex: 0,
    chapterTitle: '',
    currentPage: 1,
    totalPages: 1,
    currentLocation: '',
    progressRatio: 0,
    progressPercent: 0,
    isProgressReady: false,
    isSeeking: false,
  };
}

export function clampNum(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export interface BookWeightMap {
  chapters: ChapterWeightInput[];
  weights: number[];
  starts: number[];
  totalWeight: number;
}

export function buildBookWeightMap(chapters: ChapterWeightInput[]): BookWeightMap {
  const safeChapters =
    chapters.length > 0 ? chapters : [{ index: 0, title: '全文', charLength: 1 }];
  const weights = safeChapters.map((c) => {
    const len = Number(c.charLength);
    return Number.isFinite(len) && len > 0 ? len : 1000;
  });
  const starts: number[] = [];
  let sum = 0;
  for (const w of weights) {
    starts.push(sum);
    sum += w;
  }
  const totalWeight = Math.max(1, sum);
  return { chapters: safeChapters, weights, starts, totalWeight };
}

export interface TextProgressComputeInput {
  chapters: ChapterWeightInput[];
  chapterIndex: number;
  /** 0-based page inside current chapter */
  page: number;
  /** total paginated pages in current chapter (>= 1) */
  chapterTotalPages: number;
  /** 0..1 continuous scroll ratio inside current chapter */
  scrollRatio?: number;
  isScrollMode?: boolean;
  /** 当前章节真实字符数，用于依据当前排版估算全书页数 */
  currentChapterChars?: number;
  /** 1 页短章（如 200 字序章）缺少多页采样时的每页容纳字数兜底值 */
  fallbackCharsPerPage?: number;
  /** MD/HTML 等整篇一次性渲染格式（尽管章节目录可能有多个标题） */
  singleDocumentFlow?: boolean;
}

export interface TextProgressComputeResult {
  progressRatio: number;
  progressPercent: number;
  currentPage: number;
  totalPages: number;
  inChapterRatio: number;
}

export function computeTextBookProgress(input: TextProgressComputeInput): TextProgressComputeResult {
  const safeTotalChPages = Math.max(1, Math.floor(Number.isFinite(input.chapterTotalPages) ? input.chapterTotalPages : 1));
  const safePage = clampNum(Math.floor(Number.isFinite(input.page) ? input.page : 0), 0, safeTotalChPages - 1);
  const isScroll = Boolean(input.isScrollMode);

  if (input.singleDocumentFlow || input.chapters.length <= 1) {
    const ratio = isScroll
      ? clampNum(input.scrollRatio ?? 0, 0, 1)
      : safeTotalChPages <= 1
        ? 0
        : clampNum(safePage / (safeTotalChPages - 1), 0, 1);
    const currentPage = isScroll
      ? safeTotalChPages
      : clampNum(safePage + 1, 1, safeTotalChPages);
    return {
      progressRatio: ratio,
      progressPercent: ratio * 100,
      currentPage,
      totalPages: safeTotalChPages,
      inChapterRatio: ratio,
    };
  }

  const map = buildBookWeightMap(input.chapters);
  const lastCh = map.chapters.length - 1;
  const ch = clampNum(Math.floor(Number.isFinite(input.chapterIndex) ? input.chapterIndex : 0), 0, lastCh);

  let inChapterRatio: number;
  let progressRatio: number;

  if (isScroll) {
    inChapterRatio = clampNum(input.scrollRatio ?? 0, 0, 1);
    progressRatio = clampNum((map.starts[ch] + inChapterRatio * map.weights[ch]) / map.totalWeight, 0, 1);
  } else if (ch === 0 && safePage === 0) {
    // 明确锚定全书首页为 0.0%，杜绝任意初始偏移
    inChapterRatio = 0;
    progressRatio = 0;
  } else if (ch === lastCh && safePage >= safeTotalChPages - 1) {
    // 最后一章最后一页精确到达 100.0%
    inChapterRatio = 1;
    progressRatio = 1;
  } else {
    // 章节内按页起始推进：使跨章时第 N-1 章末页自然衔接到第 N 章第 0 页，同时在单章内部单调递增
    inChapterRatio = safeTotalChPages > 1 ? clampNum(safePage / safeTotalChPages, 0, 1) : 0;
    progressRatio = clampNum((map.starts[ch] + inChapterRatio * map.weights[ch]) / map.totalWeight, 0, 1);
  }

  // 根据当前章节真实字数与当前排版页数推算当前视口字号/模式下的全书页数；
  // 若当前章极短只有 1 页（例如 200 字序章），禁止用 200 字/页放大长篇全书总页数
  const measuredChars =
    typeof input.currentChapterChars === 'number' && Number.isFinite(input.currentChapterChars) && input.currentChapterChars > 0
      ? input.currentChapterChars
      : map.weights[ch];
  const defaultFallback = clampNum(input.fallbackCharsPerPage ?? 1600, 400, 6000);
  const charsPerPage =
    safeTotalChPages >= 2
      ? clampNum(measuredChars / Math.max(1, safeTotalChPages - 0.3), 180, 12000)
      : Math.max(defaultFallback, measuredChars);

  let pagesBefore = 0;
  let totalBookPages = 0;
  for (let i = 0; i < map.chapters.length; i++) {
    const chPages = i === ch ? safeTotalChPages : Math.max(1, Math.round(map.weights[i] / charsPerPage));
    if (i < ch) pagesBefore += chPages;
    totalBookPages += chPages;
  }
  totalBookPages = Math.max(1, totalBookPages);

  let currentBookPage: number;
  if (progressRatio >= 1) {
    currentBookPage = totalBookPages;
  } else {
    currentBookPage = clampNum(pagesBefore + safePage + 1, 1, totalBookPages);
  }

  return {
    progressRatio,
    progressPercent: progressRatio * 100,
    currentPage: currentBookPage,
    totalPages: totalBookPages,
    inChapterRatio,
  };
}

export interface TextSeekTarget {
  chapterIndex: number;
  chapterTitle: string;
  inChapterRatio: number;
  edge: 'start' | 'end' | 'ratio';
}

export function resolveTextRatioToTarget(
  chapters: ChapterWeightInput[],
  rawRatio: number,
  singleDocumentFlow = false,
): TextSeekTarget {
  const ratio = clampNum(rawRatio, 0, 1);
  if (singleDocumentFlow || chapters.length <= 1) {
    return {
      chapterIndex: 0,
      chapterTitle: chapters[0]?.title || '',
      inChapterRatio: ratio,
      edge: ratio <= 0 ? 'start' : ratio >= 0.9995 ? 'end' : 'ratio',
    };
  }

  const map = buildBookWeightMap(chapters);
  const lastCh = map.chapters.length - 1;
  if (ratio <= 0) {
    return { chapterIndex: 0, chapterTitle: map.chapters[0].title, inChapterRatio: 0, edge: 'start' };
  }
  if (ratio >= 0.9995) {
    return { chapterIndex: lastCh, chapterTitle: map.chapters[lastCh].title, inChapterRatio: 1, edge: 'end' };
  }

  const targetOffset = ratio * map.totalWeight;
  let ch = 0;
  for (let i = 0; i < map.chapters.length; i++) {
    const end = map.starts[i] + map.weights[i];
    if (targetOffset < end || i === lastCh) {
      ch = i;
      break;
    }
  }
  const inCh = clampNum((targetOffset - map.starts[ch]) / map.weights[ch], 0, 1);
  return {
    chapterIndex: ch,
    chapterTitle: map.chapters[ch].title,
    inChapterRatio: inCh,
    edge: 'ratio',
  };
}

export interface FoliateProgressInput {
  /** 各 section 的线性字节权重（non-linear 记为 0） */
  sectionSizes: number[];
  sectionIndex: number;
  /** 当前 paginator 内部不含首尾哨兵页的正文总页数 (>= 1) */
  sectionPages: number;
  /** 0-based 正文页码 [0, sectionPages - 1] */
  pageInSection: number;
  isScrollMode?: boolean;
  scrollFraction?: number;
  isDualLayout?: boolean;
}

export interface FoliateProgressResult {
  progressRatio: number;
  progressPercent: number;
  currentPage: number;
  totalPages: number;
  inSectionRatio: number;
}

/**
 * 计算 EPUB / foliate 全书归一化进度：
 * - 修复 foliate 默认 SectionProgress 把首页当作 nextSize/sizeTotal（~20%）的问题；
 * - 使用有效线性 section 字节权重，确保单双页切换与章节长短变化下百分比连续一致。
 */
export function computeFoliateBookProgress(input: FoliateProgressInput): FoliateProgressResult {
  const rawSizes = input.sectionSizes.length > 0 ? input.sectionSizes : [1500];
  const hasAnyPositive = rawSizes.some((s) => Number.isFinite(s) && s > 0);
  const sizes = hasAnyPositive
    ? rawSizes.map((s) => (Number.isFinite(s) && s > 0 ? s : 0))
    : rawSizes.map(() => 1500);

  let firstValid = sizes.findIndex((s) => s > 0);
  if (firstValid < 0) firstValid = 0;
  let lastValid = sizes.length - 1;
  while (lastValid > firstValid && sizes[lastValid] <= 0) lastValid--;

  const secIdx = clampNum(Math.floor(Number.isFinite(input.sectionIndex) ? input.sectionIndex : 0), 0, sizes.length - 1);
  const totalBytes = Math.max(1, sizes.reduce((a, b) => a + b, 0));
  const bytesBefore = sizes.slice(0, secIdx).reduce((a, b) => a + b, 0);
  const secBytes = sizes[secIdx] || 0;

  const safePages = Math.max(1, Math.floor(Number.isFinite(input.sectionPages) ? input.sectionPages : 1));
  const safePage = clampNum(Math.floor(Number.isFinite(input.pageInSection) ? input.pageInSection : 0), 0, safePages - 1);

  let inSectionRatio: number;
  let progressRatio: number;

  if (input.isScrollMode) {
    inSectionRatio = clampNum(input.scrollFraction ?? 0, 0, 1);
    progressRatio = clampNum((bytesBefore + inSectionRatio * secBytes) / totalBytes, 0, 1);
  } else if (secIdx <= firstValid && safePage === 0) {
    inSectionRatio = 0;
    progressRatio = 0;
  } else if (secIdx >= lastValid && safePage >= safePages - 1 && (safePages > 1 || lastValid > firstValid)) {
    inSectionRatio = 1;
    progressRatio = 1;
  } else {
    inSectionRatio = safePages > 1 ? clampNum(safePage / safePages, 0, 1) : 0;
    progressRatio = clampNum((bytesBefore + inSectionRatio * secBytes) / totalBytes, 0, 1);
  }

  // 依据当前节密度或阅读模式默认字节密度推算全书稳定总页数
  const defaultDensity = input.isDualLayout ? 2800 : 1500;
  const localDensity =
    secBytes >= 800 && safePages >= 2 ? clampNum(secBytes / safePages, 700, 6000) : defaultDensity;
  const totalPages = Math.max(1, Math.round(totalBytes / localDensity));
  const currentPage =
    progressRatio >= 1
      ? totalPages
      : totalPages <= 1
        ? 1
        : clampNum(Math.floor(progressRatio * totalPages) + 1, 1, totalPages);

  return {
    progressRatio,
    progressPercent: progressRatio * 100,
    currentPage,
    totalPages,
    inSectionRatio,
  };
}

/**
 * 离散页码文档（PDF / 漫画）：
 * 首页为 0.0%（而不是 1/N * 100 造成 5 页书刚打开就是 20%），末页为 100.0%。
 */
export function computeDiscretePageProgress(pageOneBased: number, totalPages: number): {
  progressRatio: number;
  progressPercent: number;
  currentPage: number;
  totalPages: number;
} {
  const safeTotal = Math.max(1, Math.floor(Number.isFinite(totalPages) ? totalPages : 1));
  const safePage = clampNum(Math.floor(Number.isFinite(pageOneBased) ? pageOneBased : 1), 1, safeTotal);
  const progressRatio = safeTotal <= 1 ? 0 : clampNum((safePage - 1) / (safeTotal - 1), 0, 1);
  return {
    progressRatio,
    progressPercent: progressRatio * 100,
    currentPage: safePage,
    totalPages: safeTotal,
  };
}

export interface SeekPreviewInfo {
  progressRatio: number;
  progressPercent: number;
  previewPage: number;
  totalPages: number;
  previewChapterTitle: string;
}

export function buildSeekPreview(
  targetRatio: number,
  totalPages: number,
  chapters: ChapterWeightInput[],
  singleDocumentFlow = false,
): SeekPreviewInfo {
  const ratio = clampNum(targetRatio, 0, 1);
  const safeTotal = Math.max(1, Math.floor(Number.isFinite(totalPages) ? totalPages : 1));
  const previewPage =
    ratio >= 1
      ? safeTotal
      : ratio <= 0
        ? 1
        : clampNum(Math.round(ratio * (safeTotal - 1)) + 1, 1, safeTotal);

  let previewChapterTitle = '';
  if (chapters.length > 0 && !singleDocumentFlow) {
    previewChapterTitle = resolveTextRatioToTarget(chapters, ratio, false).chapterTitle;
  } else if (chapters.length > 0) {
    previewChapterTitle = chapters[0].title || '';
  }

  return {
    progressRatio: ratio,
    progressPercent: ratio * 100,
    previewPage,
    totalPages: safeTotal,
    previewChapterTitle,
  };
}
