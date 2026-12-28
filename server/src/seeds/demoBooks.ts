import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import yazl from 'yazl';
import iconv from 'iconv-lite';
import type { StorageManager } from '../storage/storageManager.js';
import type { BookRepository } from '../repositories/bookRepository.js';
import type { ImportService } from '../services/importService.js';
import { ensureDir } from '../utils/fs.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('seed');

function writeZipBuffer(build: (zip: yazl.ZipFile) => void): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const zip = new yazl.ZipFile();
    const chunks: Buffer[] = [];
    zip.outputStream.on('data', (c: Buffer) => chunks.push(c));
    zip.outputStream.on('error', reject);
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)));
    build(zip);
    zip.end();
  });
}

async function buildStandardEpub(opts: {
  title: string;
  author: string;
  description: string;
  chapters: Array<{ id: string; title: string; paragraphs: string[] }>;
}): Promise<Buffer> {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const coverSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="680" viewBox="0 0 480 680">
    <rect width="480" height="680" fill="#101012"/>
    <rect x="24" y="24" width="432" height="632" fill="none" stroke="#C69A63" stroke-width="2"/>
    <circle cx="240" cy="270" r="96" fill="none" stroke="#E0BC88" stroke-width="1.5"/>
    <circle cx="240" cy="270" r="64" fill="none" stroke="#C69A63" stroke-opacity="0.55" stroke-width="1"/>
    <path d="M 110 315 Q 240 230 370 315" fill="none" stroke="#C69A63" stroke-width="1.4"/>
    <text x="240" y="455" text-anchor="middle" font-size="34" font-family="serif" fill="#E6E0D6">${esc(opts.title)}</text>
    <text x="240" y="505" text-anchor="middle" font-size="18" font-family="sans-serif" fill="#C69A63">${esc(opts.author)}</text>
    <text x="240" y="610" text-anchor="middle" font-size="12" letter-spacing="4" fill="#8E8880">AFTERGLOW EDITION</text>
  </svg>`;

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;

  const manifestItems = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `<item id="style" href="style.css" media-type="text/css"/>`,
    `<item id="cover-img" href="cover.svg" media-type="image/svg+xml" properties="cover-image"/>`,
    ...opts.chapters.map((c) => `<item id="${c.id}" href="${c.id}.xhtml" media-type="application/xhtml+xml"/>`),
  ].join('\n    ');

  const spineItems = opts.chapters.map((c) => `<itemref idref="${c.id}"/>`).join('\n    ');

  const contentOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">urn:afterglow:demo:glass-sea</dc:identifier>
    <dc:title>${esc(opts.title)}</dc:title>
    <dc:creator>${esc(opts.author)}</dc:creator>
    <dc:language>zh-CN</dc:language>
    <dc:description>${esc(opts.description)}</dc:description>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    ${manifestItems}
  </manifest>
  <spine>
    ${spineItems}
  </spine>
</package>`;

  const navXhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="zh-CN">
<head><title>目录</title><link rel="stylesheet" href="style.css"/></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>目录</h1>
    <ol>
      ${opts.chapters.map((c) => `<li><a href="${c.id}.xhtml">${esc(c.title)}</a></li>`).join('\n      ')}
    </ol>
  </nav>
</body>
</html>`;

  const css = `body { font-family: serif; line-height: 1.85; padding: 1.5rem; } h1, h2 { font-weight: 600; margin-bottom: 1rem; } p { text-indent: 2em; margin: 0.75em 0; }`;

  return writeZipBuffer((zip) => {
    zip.addBuffer(Buffer.from('application/epub+zip', 'ascii'), 'mimetype', { compress: false });
    zip.addBuffer(Buffer.from(containerXml, 'utf8'), 'META-INF/container.xml');
    zip.addBuffer(Buffer.from(contentOpf, 'utf8'), 'OEBPS/content.opf');
    zip.addBuffer(Buffer.from(navXhtml, 'utf8'), 'OEBPS/nav.xhtml');
    zip.addBuffer(Buffer.from(css, 'utf8'), 'OEBPS/style.css');
    zip.addBuffer(Buffer.from(coverSvg, 'utf8'), 'OEBPS/cover.svg');
    for (const ch of opts.chapters) {
      const xhtml = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="zh-CN">
<head><title>${esc(ch.title)}</title><link rel="stylesheet" href="style.css"/></head>
<body>
  <section>
    <h2>${esc(ch.title)}</h2>
    ${ch.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('\n    ')}
  </section>
</body>
</html>`;
      zip.addBuffer(Buffer.from(xhtml, 'utf8'), `OEBPS/${ch.id}.xhtml`);
    }
  });
}

/** Build a valid minimal PDF 1.4 with clean xref offsets (readable by pdfjs-dist). */
function buildMinimalPdf(title: string, author: string, lines: string[]): Buffer {
  const escPdf = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const pageTextOps = [
    'BT',
    '/F1 18 Tf',
    '56 760 Td',
    `(AFTERGLOW // ${escPdf(title)}) Tj`,
    '0 -28 Td',
    '/F1 11 Tf',
    ...lines.map((l) => `0 -18 Td (${escPdf(l)}) Tj`),
    'ET',
  ].join('\n');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(pageTextOps, 'latin1')} >>\nstream\n${pageTextOps}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `6 0 obj\n<< /Title (${escPdf(title)}) /Author (${escPdf(author)}) /Producer (Afterglow Seed) >>\nendobj\n`,
  ];

  const header = '%PDF-1.4\n';
  const offsets: number[] = [0];
  let body = '';
  let cursor = Buffer.byteLength(header, 'latin1');
  for (const obj of objects) {
    offsets.push(cursor);
    body += obj;
    cursor += Buffer.byteLength(obj, 'latin1');
  }
  const xrefOffset = cursor;
  const xrefLines = [
    `xref\n0 ${objects.length + 1}`,
    '0000000000 65535 f ',
    ...offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n `),
  ].join('\n');
  const trailer = `\ntrailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(header + body + xrefLines + trailer, 'latin1');
}

function buildComicCbz(): Promise<Buffer> {
  const plates = [
    { name: '001_plate.svg', title: 'PLATE I · 静夜书廊', sub: 'ARCHIVE WING 01', motif: '<circle cx="400" cy="520" r="180" fill="none" stroke="#C69A63" stroke-width="2"/><circle cx="400" cy="520" r="110" fill="none" stroke="#E0BC88" stroke-width="1.5"/>' },
    { name: '002_plate.svg', title: 'PLATE II · 铜灯与阶梯', sub: 'ARCHIVE WING 02', motif: '<rect x="230" y="340" width="340" height="360" fill="none" stroke="#C69A63" stroke-width="2"/><line x1="230" y1="520" x2="570" y2="520" stroke="#E0BC88" stroke-width="1"/>' },
    { name: '003_plate.svg', title: 'PLATE III · 潮汐星图', sub: 'ARCHIVE WING 03', motif: '<path d="M 140 580 Q 400 320 660 580" fill="none" stroke="#E0BC88" stroke-width="2"/><path d="M 140 620 Q 400 380 660 620" fill="none" stroke="#C69A63" stroke-width="1.2"/>' },
    { name: '004_plate.svg', title: 'PLATE IV · 黎明前归档', sub: 'ARCHIVE WING 04', motif: '<polygon points="400,320 560,520 400,720 240,520" fill="none" stroke="#E0BC88" stroke-width="2"/><circle cx="400" cy="520" r="42" fill="#C69A63" fill-opacity="0.3"/>' },
  ];
  return writeZipBuffer((zip) => {
    for (const p of plates) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1100" viewBox="0 0 800 1100">
  <rect width="800" height="1100" fill="#0B0B0C"/>
  <rect x="40" y="40" width="720" height="1020" fill="none" stroke="#C69A63" stroke-opacity="0.45" stroke-width="1.5"/>
  <text x="72" y="96" font-family="monospace" font-size="16" letter-spacing="4" fill="#C69A63">${p.sub}</text>
  ${p.motif}
  <text x="400" y="940" text-anchor="middle" font-family="sans-serif" font-size="30" fill="#E6E0D6">${p.title}</text>
  <text x="400" y="990" text-anchor="middle" font-family="monospace" font-size="14" letter-spacing="3" fill="#8E8880">AFTERGLOW · VOL. I</text>
</svg>`;
      zip.addBuffer(Buffer.from(svg, 'utf8'), p.name);
    }
  });
}

export async function ensureDemoBooksSeeded(opts: {
  storage: StorageManager;
  bookRepo: BookRepository;
  importService: ImportService;
  enabled: boolean;
}): Promise<number> {
  if (!opts.enabled) return 0;

  const existingAny = opts.bookRepo.list({ trash: false });
  const existingTrash = opts.bookRepo.list({ trash: true });
  const totalEver = existingAny.length + existingTrash.length;
  // Seed only when library has no books yet or individual demo keys are missing on first initialization
  const alreadySeeded = Boolean(opts.bookRepo.findByDemoKey('demo-moonlight-txt'));
  if (totalEver > 0 && alreadySeeded) {
    return 0;
  }

  const tempDir = opts.storage.dir('temp');
  ensureDir(tempDir);
  let created = 0;

  const demos: Array<{
    demoKey: string;
    fileName: string;
    buildBuffer: () => Promise<Buffer> | Buffer;
    meta: { title: string; author: string; description: string; categoryId: string; tags: string[]; isFavorite?: boolean };
  }> = [
    {
      demoKey: 'demo-moonlight-txt',
      fileName: '月光航线.txt',
      buildBuffer: () =>
        Buffer.from(
          [
            '月光航线',
            '作者：林见舟',
            '',
            '第一章 潮汐站台的钟声',
            '午夜一点零七分，港务局三号码头的铜钟隔着海雾敲了两下。林见舟把旧皮箱放在铸铁长椅旁，从大衣内袋摸出一张边缘泛黄的航线图。',
            '“九号灯塔今晚不亮，”值班的老船员把煤油灯调低了一寸，“只有潮汐读表还在走。”',
            '港湾里的海水像一块被擦拭过的黑曜石，远处的浮标一明一灭，替所有尚未靠岸的船只保留着最后的坐标。',
            '',
            '第二章 银色航标与旧信笺',
            '汽笛响过之后，甲板上的露水很快凝成一层薄霜。林见舟推开二层船舱的木门，桌面上摆着一台黄铜气压计和三封未拆封的信。',
            '信封背面的火漆印已经有些剥落，但仍能辨认出“archive-01”的字样。他取过裁纸刀，沿着折痕轻轻划开。',
            '信纸里夹着一页从航海日志撕下来的便条，上面写着：凡是记在纸上的坐标，即使海雾再浓，也不会真正迷失。',
            '',
            '第三章 黎明前的航线修正',
            '凌晨四点半，东方的海平面出现一道极淡的琥珀色细线。舵手对照星图修正了两点五度的偏航角，船身轻轻晃了一下，随后稳稳切入主航道。',
            '林见舟合上笔记本，听见海鸥沿着桅杆掠过的风声，知道这一趟夜航终于接近尾声。',
          ].join('\n'),
          'utf8',
        ),
      meta: {
        title: '月光航线',
        author: '林见舟',
        description: '一趟沿着旧港灯塔与航海日志展开的午夜长航。',
        categoryId: 'cat-literature',
        tags: ['中文小说', '夜航', '演示藏书'],
        isFavorite: true,
      },
    },
    {
      demoKey: 'demo-glass-sea-epub',
      fileName: '玻璃海纪事.epub',
      buildBuffer: () =>
        buildStandardEpub({
          title: '玻璃海纪事',
          author: '闻溪',
          description: '关于透明海域、潮汐测绘师与沉没图书馆的短篇集。',
          chapters: [
            {
              id: 'ch1',
              title: '第一章 玻璃海的剖面',
              paragraphs: [
                '退潮的时候，北湾的海水会清澈到让人产生一种错觉：仿佛整片大海是一块刚刚打磨完毕的光学玻璃，连海底沉睡的石碑刻痕都清晰可见。',
                '闻溪每天清晨带着测绘仪走到防波堤尽头，把水下折射率的变化一格一格填进方格纸里。',
              ],
            },
            {
              id: 'ch2',
              title: '第二章 沉没档案室',
              paragraphs: [
                '老城区的书库在五十年前的涨潮后沉入浅滩，防水玻璃穹顶却奇迹般地保存了三千余册地方志。',
                '当阳光以四十五度角斜射下来，穹顶下方的书架就像一座倒悬的金色钟楼。',
              ],
            },
            {
              id: 'ch3',
              title: '第三章 最后一次测绘',
              paragraphs: [
                '秋季大潮来临前夕，他们完成了最后一卷胶片与索引卡片的核对，将全部目录封存进防水铜匣。',
              ],
            },
          ],
        }),
      meta: {
        title: '玻璃海纪事',
        author: '闻溪',
        description: '关于透明海域、潮汐测绘师与沉没图书馆的短篇集（标准 EPUB 3）。',
        categoryId: 'cat-literature',
        tags: ['EPUB', '文学', '演示藏书'],
        isFavorite: true,
      },
    },
    {
      demoKey: 'demo-stardust-gbk-txt',
      fileName: '星尘邮局_GBK.txt',
      buildBuffer: () =>
        iconv.encode(
          [
            '星尘邮局',
            '作者：沈微光',
            '',
            '第一回 深夜投递窗口',
            '天文台山脚下的旧邮局只在晚上九点以后亮起暖黄色的台灯。门楣上挂着一块褪色的铜牌，写着“星尘投递处”。',
            '来寄信的人并不多，偶尔有加班回家的工程师、刚下晚课的学生，或是想把多年未寄出的明信片整理归档的老人。',
            '',
            '第二回 编码与旧邮戳',
            '柜台抽屉里收着二十四个年代的钢制邮戳，每一个日期轮都还能发出清脆的卡嗒声。',
            '沈微光把每一封信按月份编号，用毛笔蘸着金漆在小签条上写下归档日期：只要信封还在，记忆就总能找到收件人。',
          ].join('\r\n'),
          'gbk',
        ),
      meta: {
        title: '星尘邮局',
        author: '沈微光',
        description: '以 GBK 编码保存的中文故事集，用于验证中文防乱码识别与自动分章。',
        categoryId: 'cat-literature',
        tags: ['GBK编码', '中文TXT', '演示藏书'],
      },
    },
    {
      demoKey: 'demo-wind-valley-md',
      fileName: '风经过山谷.md',
      buildBuffer: () =>
        Buffer.from(
          [
            '# 风经过山谷',
            '',
            '> 记在秋分前后的二十四则观察笔记。',
            '',
            '## 一、清晨的等高线',
            '',
            '太阳还未越过东侧山脊时，谷底的薄雾总是沿着溪流缓缓铺开，像一张半透明的描图纸。',
            '',
            '- 海拔 640 米：松针上挂着细小露珠',
            '- 海拔 820 米：风向由东南转为正东',
            '',
            '## 二、林间驿站的火炉',
            '',
            '木屋窗台摆着几本翻旧的植物图鉴，页边留着前任护林员用铅笔写下的花期批注。',
            '',
            '## 三、归档与回响',
            '',
            '风穿过松林的声音无法被装订进书页，但被记录下来的日期、温度与心情，却能让数年后的读者再次听见同一个秋天。',
          ].join('\n'),
          'utf8',
        ),
      meta: {
        title: '风经过山谷',
        author: '迟野',
        description: 'Markdown 格式山野观察随笔，演示 Markdown 解析与结构化目录。',
        categoryId: 'cat-history',
        tags: ['Markdown', '随笔', '演示藏书'],
      },
    },
    {
      demoKey: 'demo-archive-guide-pdf',
      fileName: 'Afterglow_Manual.pdf',
      buildBuffer: () =>
        buildMinimalPdf('AFTERGLOW FIELD GUIDE', 'Archive Curator', [
          'Where Books Rest, Worlds Unfold.',
          '01. Local-First Storage: Books, covers, fonts and SQLite live on your disk.',
          '02. SHA-256 Deduplication: Identical content is never duplicated.',
          '03. Multi-Format Engine: EPUB, TXT (UTF-8/GBK/Big5), PDF, MD, HTML, CBZ, CBR.',
          '04. DeepSeek AI Companion: SSE streaming with collapsible reasoning.',
          '05. Backup & WebDAV: Portable archive snapshots and conflict-aware sync.',
        ]),
      meta: {
        title: '午夜档案室导览手册',
        author: 'Archive Curator',
        description: 'PDF 格式本地档案室结构与功能导览（演示 PDF 渲染）。',
        categoryId: 'cat-tech',
        tags: ['PDF', '手册', '演示藏书'],
      },
    },
    {
      demoKey: 'demo-silent-gallery-cbz',
      fileName: '静夜画册.cbz',
      buildBuffer: () => buildComicCbz(),
      meta: {
        title: '静夜画册',
        author: '墨金制图室',
        description: '四幅黑金制图风格的建筑与星象插画集（CBZ 图像归档）。',
        categoryId: 'cat-art',
        tags: ['CBZ', '画册', '演示藏书'],
      },
    },
  ];

  for (const d of demos) {
    if (opts.bookRepo.findByDemoKey(d.demoKey)) continue;
    const tempFile = path.join(tempDir, `seed_${Date.now()}_${d.fileName}`);
    const buf = await d.buildBuffer();
    await fsp.writeFile(tempFile, buf);
    const res = await opts.importService.importSingleFile({
      tempFilePath: tempFile,
      originalName: d.fileName,
      source: 'seed',
      deleteTempOnDone: true,
      demoKey: d.demoKey,
      overrideMeta: d.meta,
    });
    if (res.job.status === 'success') created++;
    if (fs.existsSync(tempFile)) await fsp.unlink(tempFile).catch(() => undefined);
  }

  if (created > 0) log.info('Seeded demo books', { created });
  return created;
}
