import type { ReadingLayoutMode, SnapshotCaptureSpec } from './types';
import { renderSimpleMarkdown, sanitizeBookHtml } from '../../../adapters/ServerTextAdapter';
import { resolveFontCss } from '../../../utils/readerTheme';

/**
 * 采集翻页前的瞬时矢量快照（<1ms），绝不使用重型 html2canvas 截图。
 * 保持高清汉字排版、主题色、双栏与竖排结构一致。
 */
export function captureOutgoingPageSnapshot(spec: SnapshotCaptureSpec): HTMLElement {
  const width = Math.max(120, spec.container.clientWidth || 320);
  const height = Math.max(120, spec.container.clientHeight || 420);

  const root = document.createElement('div');
  root.className = 'ma-snapshot-root';
  root.style.position = 'absolute';
  root.style.left = '0';
  root.style.top = '0';
  root.style.width = `${width}px`;
  root.style.height = `${height}px`;
  root.style.overflow = 'hidden';
  root.style.backgroundColor = spec.palette.bg;
  root.style.color = spec.palette.text;
  root.style.pointerEvents = 'none';
  root.style.contain = 'layout paint style';

  // 1. TXT / Markdown / HTML（使用离屏复制或直接克隆当前可见页节点，锁定当前 scrollLeft）
  // 注意：绝不在快照内额外生成 .ma-book-gutter，统一由 ReaderView 唯一固定书脊承担中缝，避免多重竖线！
  if (spec.isTextBook && spec.textScrollEl) {
    const src = spec.textScrollEl;
    const scrollLeft = src.scrollLeft;
    const scrollTop = src.scrollTop;

    const cloneWrap = document.createElement('div');
    cloneWrap.style.position = 'absolute';
    cloneWrap.style.inset = '0';
    cloneWrap.style.overflow = 'hidden';

    const cloned = src.cloneNode(true) as HTMLElement;
    cloned.removeAttribute('id');
    // 禁用克隆节点的过渡和滚动条，将内容按原始 scrollLeft/scrollTop 冻结在可见框内
    cloned.style.width = `${src.clientWidth || width}px`;
    cloned.style.height = `${src.clientHeight || height}px`;
    cloned.style.overflow = 'hidden';
    cloned.style.pointerEvents = 'none';
    cloneWrap.appendChild(cloned);
    root.appendChild(cloneWrap);

    cloned.dataset.snapshotScrollLeft = String(scrollLeft);
    cloned.dataset.snapshotScrollTop = String(scrollTop);
    return root;
  }

  // 2. Foliate (EPUB / MOBI / AZW3 / FB2)：提取同源 iframe 当前视口 DOM + 样式
  if (spec.isFoliate && spec.adapterHostEl) {
    const iframe = spec.foliateIframe;
    const doc = spec.foliateDoc;
    if (iframe && doc?.body) {
      const hostRect = spec.adapterHostEl.getBoundingClientRect();
      const frameRect = iframe.getBoundingClientRect();
      const box = document.createElement('div');
      box.style.position = 'absolute';
      box.style.left = `${frameRect.left - hostRect.left}px`;
      box.style.top = `${frameRect.top - hostRect.top}px`;
      box.style.width = `${frameRect.width || width}px`;
      box.style.height = `${frameRect.height || height}px`;
      box.style.overflow = 'hidden';
      box.style.backgroundColor = spec.palette.bg;

      // 复制 iframe 内的样式表，保证字体、分栏、writing-mode 100% 一致
      const styleBundle = document.createElement('style');
      const cssTexts: string[] = [];
      doc.querySelectorAll('style').forEach((s) => {
        if (s.textContent) cssTexts.push(s.textContent);
      });
      styleBundle.textContent = cssTexts.join('\n');
      box.appendChild(styleBundle);

      const contentHost = document.createElement('div');
      const rootCss = doc.documentElement.style.cssText;
      if (rootCss) contentHost.style.cssText = rootCss;
      contentHost.style.width = `${doc.documentElement.clientWidth || frameRect.width || width}px`;
      contentHost.style.height = `${doc.documentElement.clientHeight || frameRect.height || height}px`;
      contentHost.style.overflow = 'hidden';
      contentHost.style.backgroundColor = spec.palette.bg;
      contentHost.style.color = spec.palette.text;
      contentHost.style.fontFamily = resolveFontCss(spec.style.fontFamily);
      contentHost.style.fontSize = `${spec.style.fontSize}px`;
      contentHost.style.lineHeight = String(spec.style.lineHeight);
      if (spec.mode === 'vertical') {
        contentHost.style.writingMode = 'vertical-rl';
      }

      const bodyInner = document.createElement('div');
      const bodyCss = doc.body.style.cssText;
      if (bodyCss) bodyInner.style.cssText = bodyCss;
      bodyInner.innerHTML = sanitizeBookHtml(doc.body.innerHTML);
      const sx = doc.documentElement.scrollLeft || doc.body.scrollLeft || 0;
      const sy = doc.documentElement.scrollTop || doc.body.scrollTop || 0;
      bodyInner.style.transform = `translate3d(${-sx}px, ${-sy}px, 0)`;
      contentHost.appendChild(bodyInner);
      box.appendChild(contentHost);
      root.appendChild(box);
      return root;
    }
  }

  // 3. PDF（复制渲染好的 canvas bitmap，像素级清晰无锯齿）
  if (spec.isPdf && spec.adapterHostEl) {
    const canvases = Array.from(spec.adapterHostEl.querySelectorAll('canvas'));
    const hostRect = spec.adapterHostEl.getBoundingClientRect();
    for (const srcCanvas of canvases) {
      if (srcCanvas.width <= 0 || srcCanvas.height <= 0) continue;
      const rect = srcCanvas.getBoundingClientRect();
      const copyCanvas = document.createElement('canvas');
      copyCanvas.width = srcCanvas.width;
      copyCanvas.height = srcCanvas.height;
      const ctx = copyCanvas.getContext('2d');
      ctx?.drawImage(srcCanvas, 0, 0);
      copyCanvas.style.position = 'absolute';
      copyCanvas.style.left = `${rect.left - hostRect.left}px`;
      copyCanvas.style.top = `${rect.top - hostRect.top}px`;
      copyCanvas.style.width = `${rect.width}px`;
      copyCanvas.style.height = `${rect.height}px`;
      root.appendChild(copyCanvas);
    }
    return root;
  }

  // 4. 漫画 CBZ / CBR（复制当前漫画展示区）
  if (spec.isComic && spec.comicHostEl) {
    const cloned = spec.comicHostEl.cloneNode(true) as HTMLElement;
    cloned.style.position = 'absolute';
    cloned.style.inset = '0';
    cloned.style.pointerEvents = 'none';
    root.appendChild(cloned);
    return root;
  }

  return root;
}

/**
 * 同步已挂载快照内部滚动条位置（需在 append 到真实 DOM 后调用）
 */
export function syncMountedSnapshotScroll(root: HTMLElement): void {
  const targets = root.querySelectorAll<HTMLElement>('[data-snapshot-scroll-left]');
  targets.forEach((el) => {
    const sl = Number(el.dataset.snapshotScrollLeft || 0);
    const st = Number(el.dataset.snapshotScrollTop || 0);
    if (Number.isFinite(sl)) el.scrollLeft = sl;
    if (Number.isFinite(st)) el.scrollTop = st;
  });
}

/**
 * 构建带轻量排版风格的示例文本页（供设置面板的真实翻页引擎预览器使用）
 */
export function buildPreviewPageDom(options: {
  pageLabel: string;
  chapterTitle: string;
  paragraphs: string[];
  bg: string;
  text: string;
  accent: string;
  mode: ReadingLayoutMode;
  isMarkdown?: boolean;
}): HTMLElement {
  const el = document.createElement('div');
  el.style.position = 'absolute';
  el.style.inset = '0';
  el.style.padding = '14px 16px';
  el.style.backgroundColor = options.bg;
  el.style.color = options.text;
  el.style.fontSize = '11px';
  el.style.lineHeight = '1.65';
  el.style.overflow = 'hidden';
  el.style.userSelect = 'none';

  if (options.mode === 'vertical') {
    el.style.writingMode = 'vertical-rl';
    el.style.direction = 'ltr';
  } else if (options.mode === 'dual') {
    el.style.columnCount = '2';
    el.style.columnGap = '20px';
  }

  const header = document.createElement('div');
  header.style.fontSize = '10px';
  header.style.opacity = '0.65';
  header.style.marginBottom = '8px';
  header.style.color = options.accent;
  header.textContent = `${options.chapterTitle} · ${options.pageLabel}`;
  el.appendChild(header);

  if (options.isMarkdown) {
    const mdWrap = document.createElement('div');
    mdWrap.innerHTML = renderSimpleMarkdown(options.paragraphs.join('\n\n'));
    el.appendChild(mdWrap);
  } else {
    for (const para of options.paragraphs) {
      const p = document.createElement('p');
      p.style.marginBottom = '8px';
      p.style.textIndent = options.mode === 'vertical' ? '1.5em' : '2em';
      p.textContent = para;
      el.appendChild(p);
    }
  }

  return el;
}
