# AFTERGLOW｜午夜书屋

**书藏静处，世界于此展开。**  
*WHERE BOOKS REST, WORLDS UNFOLD.*

本地优先（Local-First）全栈电子书库与沉浸式数字阅读平台 —— 一间属于你自己的私人数字图书馆。

> **这是一个纯阅读器程序**：仓库不包含任何受版权保护的书籍、论文、漫画或字体；书库默认以**空数据**启动（`books` = 0），只自带一份已建表的空 SQLite 数据库。你导入的书籍完全留在本机。

> **开源发布前许可提示**：本仓库尚未指定最终对外开源许可证。公开仓库或接受外部贡献前，请项目所有者先确认并添加正式的 `LICENSE` 文件（切勿冒用第三方许可证声明）。

---

## 项目展示

> 以下截图为项目实际运行界面（演示数据由内置的原创合成生成器生成）。**截图中的全部书籍均为虚构作品**，详见本节的声明。

### 01 · 3D 循环书架
![3D 循环书架](docs/screenshots/01-shelf-3d.png)

**功能点**：DOM + CSS 3D 实体书脊与档案封面、焦点抬升 / 抽出、拖拽惯性吸附、滚轮与键盘 `← → Enter Esc` 无限循环浏览；底部胶囊导航，以及「封面网格 / 详情列表」视图切换。

### 02 · 阅读统计
![阅读统计](docs/screenshots/02-statistics.png)

**功能点**：近 90 日阅读热力图 + 阅读时长趋势图（每日 / 每周 / 每月）；数据来自 SQLite `reading_sessions`，自动排除后台切出与长期无交互时间；悬浮可看单日阅读分钟数。

### 03 · 听书 · 音色选择
![听书音色选择](docs/screenshots/03-tts-voices.png)

**功能点**：阅读器内「从此听书」悬浮条：音色下拉优先展示自定义外部 TTS 音色（如 DeepSeek · stella），其后是内置的 Web Speech API 系统音色；可调语速与音高，支持「自动跟随」当前段落朗读。

### 04 · 外部 TTS 引擎配置
![外部 TTS 引擎配置](docs/screenshots/04-tts-config.png)

**功能点**：外部高仿真 TTS 配置：服务商预设（DeepSeek / 硅基流动 / OpenAI-中转 / Fish Audio / ElevenLabs / 本地 TTS / 自定义 HTTP）、一键复用已配置的 DeepSeek API Key（Key 仅在本机服务端加密保存，此处已打码）、自定义接口地址 / 音色 ID / 返回格式，并支持「试听测试」。

### 05 · AI 伴读
![AI 伴读](docs/screenshots/05-ai-companion.png)

**功能点**：划词工具条 + AI 伴读侧栏：DeepSeek（或任意 OpenAI 兼容接口）流式对话，提供释义 / 翻译 / 章节总结 / 人物梳理 / 伏笔分析快捷动作，可选「±500 字」邻近上下文或整章上下文，回答可一键保存为读书笔记。

### 06 · 封面网格
![封面网格](docs/screenshots/06-library-cover-grid.png)

**功能点**：书库「封面网格」视图：封面、书名、作者、阅读进度与「继续阅读 / 进入阅读」按钮，支持收藏、编辑元数据、移入回收站、搜索与排序。

### 07 · 详情列表
![详情列表](docs/screenshots/07-library-list.png)

**功能点**：书库「详情列表」视图：格式、分类、字数、编码、章节数与进度条整行展示，顶部可按「最近阅读 / 书名 / 作者 / 导入时间 / 阅读进度」排序。

### 08 · 排版与阅读样式 · 翻页设置
![排版与阅读样式 - 翻页设置](docs/screenshots/08-reader-style-pageturn.png)

**功能点**：4 种阅读模式（单栏分页 / 双栏对开 / 连续滚动 / 竖排阅读）；翻页动画开关、6 种翻页效果（段落接续 / 无动画 / 经典平滑切换 / 覆盖 / 纸页翻动 / 渐隐）、3 档翻页速度，以及内置的实时翻页引擎预览（上页 / 下页）。

### 09 · 排版与阅读样式 · 主题与自定义配色
![排版与阅读样式 - 主题与自定义配色](docs/screenshots/09-reader-style-theme.png)

**功能点**：4 套阅读主题（午夜黑金 / 暖羊皮纸 / 墨绿护眼 / 纸质纯白）+ 自定义配色与文字对比度提示；支持本地字体上传与字号 / 字重 / 行距等细腻排版；可「保存为本书设置」或「应用为全局默认」。

### 10 · 空书库状态
![空书库状态](docs/screenshots/10-empty-shelf.png)

**功能点**：首次启动即为空书库（数据为 0），引导拖拽或点击「导入第一本书」；仓库不内置任何第三方书籍，默认也不生成演示书——书由你自己导入（仅支持无 DRM 文件）。

> **虚构声明**：以上截图中的书籍（《玻璃海纪事》《月光航线》《星尘邮局》《午夜档案室导览手册》《静夜画册》等）均为项目附带演示生成器创作的**原创虚构作品**，用于演示界面与功能，**并非真实出版物**；它们不包含在仓库中，仓库默认以空书库启动。

---

## 核心特性

- **午夜黑金 3D 循环书架**：基于 DOM + CSS 3D Transform + Framer Motion Spring，支持实体书脊竖排中文、档案卡片封面、焦点抬升与抽出、鼠标横向拖拽惯性吸附、滚轮横向滚动、键盘 `← / → / Enter / Esc` 与无限循环队列；同时支持「封面网格」与「详情列表」视图实时联动。
- **本地优先书库引擎**：书籍原文件、封面、自定义字体、笔记、批注、SQLite 数据库全部默认存储在本地 `library_data/`，支持自定义绝对路径（如 `D:\AfterglowBooks`）、只切换目录或 **SQLite Backup API + SHA-256 逐文件校验 + 失败回滚** 的安全迁移。
- **多格式真实解析**：
  - `EPUB / MOBI / AZW3 / FB2`：`foliate-js` 独立适配器渲染
  - `PDF`：`pdfjs-dist` + 同版本本地 Worker
  - `CBZ`：`yauzl` 图像档案阅读器（单页 / 双页对开 / 长图）
  - `CBR`：`node-unrar-js` (WASM) 独立解码适配器（加密或不支持的 RAR 算法返回明确错误）
  - `TXT`：BOM + 严格 UTF-8 + `chardet` + `iconv-lite`（UTF-8 / UTF-16 / GBK / GB18030 / Big5），支持手动切换编码、智能正则分章与字节偏移按章懒加载
  - `Markdown / HTML`：结构化目录与 `DOMPurify` 安全隔离渲染
- **全功能沉浸式阅读器**：单栏 / 双栏（窄屏自动降级，带装订书缝）/ 连续滚动 / 竖排阅读 / 漫画模式；4 套内置主题（午夜黑金、暖羊皮纸、墨绿护眼、纸质纯白）+ 自定义配色；本地字体上传（`.ttf/.otf/.woff/.woff2`）；阅读尺、鼠标行高亮、**可选翻页过渡（段落接续 / 经典平滑切换 / 覆盖 / 纸页翻动 / 渐隐 / 无动画）**、**自动翻页（可按「秒/页」设置间隔，配置面板可最小化）**、鼠标滚轮翻页（单栏 / 双栏 / 竖排 / 漫画）、**精确续读（EPUB 按 CFI、TXT 按章节 + 章内页码 / 滚动位置）**、历史回退、书内全文搜索、专注模式、F11 全屏顶部安全区。
- **批注、涂鸦与笔记中心**：多色高亮 / 下划线 / 波浪线 / 删除线、书签、Canvas 分页涂鸦持久保存；「笔记」只保存笔记、不会在正文添加标记；笔记中心支持统一检索与 **Markdown / HTML / CSV / TXT** 真实文件导出。
- **DeepSeek AI 伴读（SSE 流式代理）**：API Key 仅保存在本地服务端并加密存储，前端脱敏显示；支持 DeepSeek 官方预设（`deepseek-chat` / `deepseek-reasoner`）及任意 OpenAI 兼容接口（含本地 Ollama）；支持 `reasoning_content` 深度思考折叠展示、省 Token 邻近上下文（±500 字）与可选整章上下文、一键保存为读书笔记。
- **TTS 听书 & 真实阅读统计**：基于 Web Speech API 朗读与当前段落高亮；基于 SQLite `reading_sessions`（排除后台/闲置）绘制 Recharts 近 90 日热力图、趋势图与书籍时长排行。
- **PIN 锁、完整备份、WebDAV 与 OPDS 1.2**：加盐 `scrypt` PIN 锁（防暴力尝试锁定）；JSON 元数据与 ZIP 完整备份（默认排除敏感 Key 与密码，恢复前预览校验并自动安全快照）；WebDAV 双向增量冲突检测同步；标准 `/api/opds` 书库订阅与下载。

---

## 技术架构

```text
浏览器 (React 18 + TypeScript + Tailwind v4 + Framer Motion + Zustand)
   │
   ├── 开发模式: Vite (:5173) ──proxy /api──▶ Express (:3000)
   └── 生产模式: 浏览器 ───────────────────▶ Express (:3000)
                                               ├── /api/*        (REST + SSE + OPDS 1.2)
                                               ├── Static SPA    (client/dist + pdf.worker.min.mjs)
                                               ├── SQLite (WAL)  (better-sqlite3 + 版本迁移)
                                               ├── File Engine   (Multer + SHA-256 + Chokidar)
                                               └── Local Vault   (library_data/)
```

---

## 系统要求

- **Node.js**：`>= 20.19.0`（已在 Windows 11 + Node.js `v24.21.0` / `npm 11.19.0` 实机验证）
- **操作系统**：Windows 10 / 11、Linux、macOS（无需 Docker、MySQL 或 Redis）

---

## 快速启动

### 开发环境

```bash
npm install
npm run dev
```

打开浏览器访问 **Vite 前端入口 `http://127.0.0.1:5173`**（自动代理 `/api` 到后端 `:3000`）。开发模式下 `:3000` 只跑 API，直接打开会自动跳转到 `:5173`；`:3000` 提供页面是生产模式（`npm run build` + `npm run start`）的行为。

### 生产环境

```bash
npm install
npm run build
npm run start
```

统一访问入口：`http://127.0.0.1:3000`（默认以**空书库**启动，不内置任何第三方书籍；如需示例数据，可在 `.env` 设置 `AFTERGLOW_SEED_DEMO=true` 或运行 `npm run seed`，生成的均为原创合成示例文本）。

### Windows 一键脚本

- `install.bat`：检测 Node.js、生成 `.env` 与 `server/config.json`、初始化 `library_data/`、安装依赖、检查 `better-sqlite3`、构建并迁移数据库。
- `start.bat`：一键启动生产服务。
- `build.bat`：运行全量 TypeScript 检查与前后端构建校验。
- `update.bat`：先自动备份 SQLite 数据库，再安全拉取代码（不执行破坏性 reset）、安装依赖、迁移并重建。

### Linux / macOS 一键脚本

```bash
chmod +x install.sh start.sh build.sh update.sh
./install.sh
./start.sh
```

详细安装与服务器部署说明见 [docs/INSTALL.md](docs/INSTALL.md) 与 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

---

## 支持的文件格式

| 格式 | 引擎 / 方案 | 能力说明 |
|---|---|---|
| EPUB | `foliate-js@1.0.1` | 封面/元数据提取、目录、分页/滚动、批注与搜索 |
| MOBI / AZW3 / FB2 | `foliate-js@1.0.1` | 标准无 DRM 文件阅读与排版控制 |
| PDF | `pdfjs-dist@4.10.38` | 单双页 Canvas 渲染、缩放、页数/目录与全文搜索 |
| CBZ | `yauzl` | ZIP 漫画单页/双页/长图渲染 |
| CBR | `node-unrar-js` (WASM) | 非加密 RAR 漫画逐页解码；遇到加密或不支持算法明确报错 |
| TXT | 自研流式解析 + `chardet` / `iconv-lite` | UTF-8 / UTF-16 / GBK / GB18030 / Big5，手动切编码、自动分章与按章懒加载 |
| Markdown / HTML | 自研解析 + `DOMPurify` | 标题目录、安全 HTML 隔离渲染 |

---

## 目录结构

```text
afterglow/
├── client/                  # React 18 + Vite + Tailwind 前端工程
├── server/                  # Express + TypeScript + SQLite 后端服务
│   ├── config.example.json  # 运行配置模板（真实 server/config.json 已忽略）
│   └── tests/               # Vitest 集成测试套件
├── scripts/                 # build / start-production / release / deploy 模板
├── docs/                    # 安装、部署、API、数据库、存储与排障文档
├── .github/workflows/       # GitHub Actions CI & Release 自动化
├── install.bat / start.bat / build.bat / update.bat
├── install.sh  / start.sh  / build.sh  / update.sh
├── .env.example             # 环境变量模板（真实 .env 已忽略）
└── library_data/            # 本地书库：books / covers / fonts / backups 等运行时数据默认被 .gitignore
    └── database/afterglow.db # 唯一被跟踪的文件：已执行迁移的空数据库（0 本书）
```

---

## 常用文档

- [项目说明（架构 / 技术栈 / 功能 / 数据库 / 接口）](说明.md)
- [本地安装指南](docs/INSTALL.md)
- [生产环境部署指南](docs/DEPLOYMENT.md)
- [GitHub 开源与维护指南](docs/GITHUB.md)
- [API 接口说明](docs/API.md)
- [SQLite 数据库设计](docs/DATABASE.md)
- [本地存储与安全迁移](docs/STORAGE.md)
- [常见问题排查](docs/TROUBLESHOOTING.md)
- [第三方依赖与许可清单](docs/THIRD_PARTY_LICENSES.md)
