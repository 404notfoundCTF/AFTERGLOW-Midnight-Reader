# 常见问题排查 (TROUBLESHOOTING)

1. **Node.js 版本不匹配**：请确保 `node -v` >= `20.19.0`。推荐安装官方 LTS (<https://nodejs.org/>)。
2. **Windows 下 `better-sqlite3` 安装或加载失败**：
   - 先执行 `npm rebuild better-sqlite3`。
   - 若仍无法使用预编译二进制，需安装 Visual Studio Build Tools（Desktop development with C++）与 Python 3。
3. **端口被占用 (`EADDRINUSE`)**：修改 `.env` 中的 `PORT=3001`（或 `server/config.json`）后重新启动。
4. **数据库打开失败**：检查 `library_data/database/` 目录读写权限；切勿在服务运行期间手动用外部程序锁定或直接拷贝正在写入的 `.db` 文件（请使用内置备份功能）。
5. **存储目录迁移报错**：确认目标盘符存在且有足够剩余空间；若 `.env` 设置了 `AFTERGLOW_DATA_DIR`，界面内路径修改会被锁定，请修改 `.env` 后重启。
6. **PDF Worker 加载失败**：请确认执行过 `npm run build` 且 `client/dist/pdf.worker.min.mjs` 存在（开发环境由 Vite 插件自动提供 `/pdf.worker.min.mjs`）。
7. **CBR 文件提示无法解码**：CBR 使用 `node-unrar-js` (WASM) 解码；若漫画包加密或使用了非标准 RAR 算法，系统会明确报错而不会伪装成功。
8. **AI 伴读报错或未配置**：请在「我的 → AI 伴读配置」填写真实有效的 Base URL、Model 与 API Key，可先点击「测试连通性」验证。
9. **TXT 中文乱码**：在阅读器顶栏右侧编码下拉菜单中手动切换 `GB18030`、`GBK`、`Big5`、`UTF-16LE` 或 `UTF-8` 并重新解码索引。
