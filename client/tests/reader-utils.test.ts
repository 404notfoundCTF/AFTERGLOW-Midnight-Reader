import { describe, expect, it } from 'vitest';
import { renderSimpleMarkdown, sanitizeBookHtml } from '../src/adapters/ServerTextAdapter';
import { DEFAULT_READER_STYLE, formatBytes, formatDuration, resolveThemePalette } from '../src/utils/readerTheme';

describe('Client reader utilities & sanitization', () => {
  it('sanitizes dangerous script tags from book HTML & Markdown', () => {
    const dirty = '<p>正文</p><script>window.alert(1)</script><img src="x" onerror="fetch(\'/api/books\')">';
    const clean = sanitizeBookHtml(dirty);
    expect(clean).toContain('<p>正文</p>');
    expect(clean.toLowerCase()).not.toContain('<script');
    expect(clean.toLowerCase()).not.toContain('onerror');

    const mdHtml = renderSimpleMarkdown('# 标题\n\n> 引文\n\n**加粗**');
    expect(mdHtml).toContain('<h1>标题</h1>');
    expect(mdHtml).toContain('<blockquote>引文</blockquote>');
    expect(mdHtml).toContain('<strong>加粗</strong>');
  });

  it('resolves all built-in and custom reading themes and formatters', () => {
    const midnight = resolveThemePalette(DEFAULT_READER_STYLE);
    expect(midnight.bg).toBe('#11120F');
    expect(midnight.stageBg).toBe('#0B0C0B');

    const parchment = resolveThemePalette({ ...DEFAULT_READER_STYLE, theme: 'parchment' });
    expect(parchment.bg).toBe('#F0E5CE');
    expect(parchment.stageBg).toBe('#CFC4AE');

    const forest = resolveThemePalette({ ...DEFAULT_READER_STYLE, theme: 'forest' });
    expect(forest.bg).toBe('#1A2B23');
    expect(forest.stageBg).toBe('#14211B');

    const paper = resolveThemePalette({ ...DEFAULT_READER_STYLE, theme: 'paper' });
    expect(paper.bg).toBe('#F7F6F1');
    expect(paper.stageBg).toBe('#D8D6D0');

    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatDuration(3660)).toBe('1 小时 1 分钟');
  });
});
