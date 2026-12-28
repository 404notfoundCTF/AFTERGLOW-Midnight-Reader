# 第三方依赖与参考说明 (THIRD PARTY LICENSES)

## 1. 运行时核心依赖清单（固定版本）

| 包名 | 版本 | 用途 | 许可证 |
|---|---|---|---|
| `react` / `react-dom` | `18.3.1` | 前端 UI 框架 | MIT |
| `framer-motion` | `11.18.2` | 3D 书架弹簧动效 | MIT |
| `zustand` | `5.0.8` | 客户端状态管理 | MIT |
| `lucide-react` | `0.544.0` | 线性图标库 | ISC |
| `foliate-js` | `1.0.1` | EPUB/MOBI/AZW3/FB2 客户端渲染适配器 | MIT |
| `pdfjs-dist` | `4.10.38` | PDF 元数据与页面渲染 | Apache-2.0 |
| `recharts` | `2.15.4` | 阅读统计图表 | MIT |
| `dompurify` | `3.2.7` | HTML/Markdown XSS 消毒 | Apache-2.0 / MPL-2.0 |
| `express` | `5.1.0` | HTTP / API / SSE / 静态托管服务 | MIT |
| `better-sqlite3` | `12.11.1` | 本地 SQLite 数据库（WAL + Backup API） | MIT |
| `multer` | `2.0.2` | 文件上传处理 | MIT |
| `chokidar` | `4.0.3` | `inbox/` 目录文件监听 | MIT |
| `chardet` | `2.1.1` | TXT 字符编码探测 | MIT |
| `iconv-lite` | `0.6.3` | GBK/GB18030/Big5/UTF-16 解码 | MIT |
| `yauzl` / `yazl` | `3.2.0` / `3.3.1` | 流式 ZIP 读写（EPUB/CBZ/备份） | MIT |
| `fast-xml-parser` | `5.3.3` | OPF / container.xml / FB2 XML 解析 | MIT |
| `node-unrar-js` | `2.0.2` | CBR (RAR) WASM 独立解码适配器 | MIT |

## 2. 参考项目与边界说明

- **3D 书架参考**：仅定向查阅了 `mikufoxxx/Wenku8_Flutter`（GPL-2.0）的 3 个书架几何与滚动模拟 Dart 文件（`archive_shelf_geometry.dart`、`archive_scroll_simulation.dart`、`archive_wave.dart`）以提取透视、平滑抬升公式与阻尼吸附规律。**未复制任何 Dart 源代码或美术图片资源**；Web 端全部 CSS 3D + Framer Motion 组件均为从零独立实现的 TypeScript 代码。
- **阅读器交互参考**：参考了 `koodo-reader/koodo-reader` 的功能矩阵与阅读辅助交互，未复用其 Electron 架构或旧版解析代码。
- **项目自身开源许可**：当前仓库尚未指定最终对外开源许可证。公开仓库前请项目所有者确定并添加正式 `LICENSE` 文件。
