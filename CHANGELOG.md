# Changelog

All notable changes to **AFTERGLOW｜午夜书屋** are documented in this file.

## [1.0.0-afterglow] - 独立阅读器版本（空库 · 无第三方书籍）

### Changed
- 项目更名为 **AFTERGLOW｜午夜书屋**（环境变量前缀 `AFTERGLOW_*`、数据库文件名 `library_data/database/afterglow.db`、包名 `afterglow`、部署服务名）。
- 默认 **空书库** 启动：`seedDemoBooks` 默认 `false`，不自动生成任何演示书籍；书库数据为 0。
- 随源码附带一份已执行迁移的**空 SQLite 数据库** `library_data/database/afterglow.db`；其余 `library_data/` 运行时内容（书籍、封面、备份、密钥等）继续由 `.gitignore` 排除。
- 单元测试中的跨段选区测试改用原创合成文本，移除任何真实书籍原文。
- 新增 `说明.md`（项目架构、技术栈、功能、数据库、接口、部署与测试说明）。

## [Unreleased] - 阅读器翻页与续读修复

### Added
- **自动翻页面板可最小化**：面板新增「最小化」按钮，收起后仍按原间隔自动翻页，右下角保留轻量状态条（`自动翻页 · 8s/页`＋「设置 / 停止」）；再次点击工具栏按钮只调出配置，不会打断翻页。
- **双栏对开书缝**：版心中线新增装订沟槽（金色细线＋两侧渐隐阴影），随主题配色，窄屏自动降级为单栏时不显示。

### Removed
- **移除翻页动画与「翻页效果」开关**：纸张卷曲引擎（`client/src/reader/pageCurlEngine.ts`、`pageCurlGeometry.ts`）、正文裁剪层、右下角拖拽热区及排版面板里的「翻页效果」选项全部删除，`ReaderStyleConfig` 不再有 `pageTurnEffect`。翻页回到无动画的朴素行为：TXT / MD / HTML 仍按原有的平滑横向滑动换页，EPUB / PDF / 漫画为瞬间切换；按钮、方向键、PageUp/PageDown、滚轮、自动翻页全部照常工作。

### Fixed
- **生产入口 index.html 缓存**：Express 托管 SPA 回退时给 `index.html` 加 `Cache-Control: no-cache`，重新构建后普通刷新（F5）即可拿到新的带 hash 资源，不再出现“代码已改但页面还是旧行为”的情况。
- **选字后添加「笔记」会自动加荧光高亮**：选区工具条的「笔记」弹窗此前复用了 `handleAddAnnotation('highlight', …)`，保存时会同时创建一条高亮批注。现改为独立的 `handleAddSelectionNote`：只创建一条笔记（摘录选中原文、带章节与定位，出现在「本书笔记」/笔记中心），不再生成任何高亮/下划线批注；弹窗标题与按钮改为「添加笔记 / 保存笔记」，并加入空内容校验与说明。如需带标记的批注，请用荧光笔 / 下划线 / 波浪线 / 删除线按钮（可在笔记抽屉里给批注补写备注）。
- **跨段选区添加荧光笔/批注后「定位异常」、正文不显示高亮**：选区提取用 `Range.toString()` 取文本（只拼接文本节点，**不会**在段落之间补换行），而偏移量/前后文/正文索引都是在「块边界插入 `\n`」的坐标空间里算的，两者在跨段落选区时不一致 → 存下的 `selected_text` 缺换行，恢复时 `indexOf` 找不到，批注被判为「定位异常」且不渲染。现改为 `selectedText` 直接取同一坐标区间的切片（含段间换行），并在 `locateAnnotationInText` 里增加「忽略空白的 offset 校验」和「忽略空白差异的宽松匹配」，让历史已存下的跨段批注也能恢复定位。对 TXT/MD/HTML、EPUB 与连续滚动模式统一生效。
- **F11 全屏（Edge / Chromium 隐藏浏览器栏）时顶部工具栏点不了**：Chromium 系浏览器在 F11 全屏时隐藏地址栏/标签栏，顶部约 30–40px 的"隐藏栏"区域在部分配置（如 Edge 开启垂直标签页）下会吞掉页面按钮的点击（悬停正常、点击不生效，属浏览器侧行为，页面收不到事件）。现检测到浏览器全屏（视口尺寸 == 屏幕尺寸）时，给阅读器顶部栏与所有顶部锚定面板（目录 / 搜索 / 书签 / 排版 / 笔记 / 划词工具条 / 专注退出）整体让出 40px 安全区，应用顶部导航同样让出；窗口模式完全不变。同时阅读器打开时锁定背景页面滚动，去掉原来露在右侧的 10px 页面滚动条空隙。
- **PDF 无法选中文字 / 无法用 AI 解析**：PDF 适配器此前只渲染 canvas，没有任何文本 DOM，所以无法划词，选区工具条（复制 / 查词 / AI 解释 / 翻译）与 AI 伴读的页面上下文都为空。现为每页叠加 pdf.js `TextLayer`（透明、可选中、随缩放/双栏/连续滚动重建并清理），选区工具条与 AI 上下文一并修复（`PdfAdapter.ts`、`ReaderView.tsx`、`index.css`）。
- **分页步进与版心对齐**：此前用 `clientWidth`（含左右页边距）作为翻页步进，而多栏内容只铺在内容盒里，每翻一页漂移一个页边距，翻几页后正文被裁切、双栏书缝与文字不对中；改为「内容宽 + 列间距」步进并按此计算总页数。
- **「自动滚屏」改为「自动翻页」并支持间隔速度**：右上角按钮现在按设定的「秒/页」自动前进，工具栏浮层与排版面板都可调节（2–90 秒/页），到全书末尾自动停止并提示；不再依赖只对连续滚动生效的像素级滚屏。
- **精确续读**：EPUB / MOBI / AZW3 / FB2 的定位串不再因为包含合法的 `,,`（区间 CFI 起始为空）被丢弃，恢复失败时还会用全书比例兜底；TXT / MD / HTML 由「章节级」升级为「章节 + 章内页码 / 滚动比例」（`ch:3|page:5|ratio:0.4100`）；退出阅读器、切换标签页与关闭窗口时立即落盘，打开瞬间的「第 0 页」relocate 不再覆盖上次位置。
- **分页 / 竖排模式的鼠标滚轮翻页**：单栏、双栏、竖排与漫画模式支持滚轮翻页（一次手势只翻一页，带节流），EPUB 章节 iframe 内的滚轮同样生效；竖排模式把 `vertical-rl` 提到滚动容器并加上 `direction: rtl`，滚动原点回到右侧，「下一页」方向与阅读方向一致。
- **EPUB 竖排阅读真正生效**：样式改为在首个章节排版前套用（`foliate` 依据章节 `body` 的 `writing-mode` 判定竖排），并在竖排 ↔ 横排切换时重开视图重新排版；此前竖排书会被当成横排分页、整章挤成一页。
- **EPUB 进度条跳转**：百分比跳转改用 `goToFraction`，此前 `goTo(number)` 会被 foliate 当成章节序号，导致拖动进度条无效。
- **排版设置竞态**：用户手动改过排版后，晚到的「已保存样式」不再覆盖用户的选择。

## [1.0.0] - 2026-12-08

### Added
- **Monorepo & Unified Production Architecture**: Root workspaces (`server` + `client`), `concurrently` dev startup, Express unified production hosting with SPA fallback and `pdf.worker.min.mjs`.
- **SQLite Storage Engine**: `better-sqlite3` with WAL mode, foreign keys, versioned migrations with pre-migration backup, and `integrity_check`.
- **Ingestion & Parsers**: Global drag-and-drop (single/multi/folder), SHA-256 deduplication, `MA-00001` archive numbering, Chokidar `inbox/` watcher, UTF-8/UTF-16/GBK/GB18030/Big5 TXT chapter indexing & lazy loading, EPUB/MOBI/AZW3/FB2 (`foliate-js`), PDF (`pdfjs-dist`), CBZ (`yauzl`), CBR (`node-unrar-js`), MD/HTML, and 6 idempotent generated demo books.
- **Black-Gold UI & 3D Infinite Loop Shelf**: CSS 3D book solids (`perspective: 1400px`), Framer Motion Spring focus lift/pull, pointer drag + velocity inertia + detent snap, modulo infinite loop, Grid/List views, shelf/category/tag/trash management.
- **Immersive Reader & Companion**: Multi-mode layouts, 4 themes + custom colors, local font upload, reading ruler, auto-scroll, bookmarks, highlights, Canvas doodles, Notes Center with MD/HTML/CSV/TXT export, DeepSeek SSE companion with collapsible `reasoning_content`, Web Speech TTS, Recharts SQLite reading statistics, scrypt PIN lock, JSON/ZIP backup & restore, WebDAV conflict-aware sync, and OPDS 1.2 feeds.
- **Cross-Platform Deployment & GitHub CI**: Windows `.bat`/`.ps1` and Linux/macOS `.sh` scripts, systemd/PM2 templates, CI & Release workflows, and full documentation.
