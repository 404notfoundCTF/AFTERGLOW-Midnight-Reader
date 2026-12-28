# GitHub 开源、同步与 Release 指南

## 1. 数据与代码隔离原则

以下文件与目录已在 `.gitignore` 中严格排除，**绝对不能提交至 Git 仓库**：
- `library_data/`（电子书、封面、字体、自动加密密钥 `.archive-secret.key`、备份、`-wal/-shm` 等运行时文件）——唯一例外是被跟踪的空库 `library_data/database/afterglow.db`（已建表、0 本书）
- `.env` 与 `server/config.json`（由模板 `.env.example` 与 `server/config.example.json` 在安装时自动生成）
- `node_modules/`、`dist/`、`release/`、`*.log`

提交前务必执行 `git status` 检查确认无任何个人书籍或密钥文件。

## 2. 首次推送到自己的 GitHub 仓库

```bash
git init
git add .
git status   # 确认没有 library_data/、.env、server/config.json
git commit -m "feat: initial AFTERGLOW v1.0.0"
git branch -M main
git remote add origin https://github.com/<your-username>/afterglow.git
git push -u origin main
```

## 3. 日常更新方式

- Windows 用户运行 `update.bat`
- Linux / macOS 用户运行 `./update.sh`

更新脚本会先通过 SQLite Backup API 备份数据库，再使用 `git pull --ff-only` 安全拉取更新（绝不执行 `git reset --hard` 或删除电子书）。

## 4. GitHub Actions CI & Release

- `.github/workflows/ci.yml`：在 `ubuntu-latest`、`windows-latest`、`macos-latest` × Node `20 / 22` 上自动执行 `npm ci`、`better-sqlite3` 检查、`npm run typecheck`、`npm test`、`npm run build`。
- `.github/workflows/release.yml`：推送 `v*.*.*` SemVer 标签后自动构建并调用 `npm run release:pack` 生成纯净发行包（仅含构建产物与运行配置模板，不含个人数据与 `devDependencies`）。

## 5. 开源许可证说明

当前仓库默认未擅自附带具体开源许可证。若准备公开仓库，请在根目录添加您选定的 `LICENSE` 文件（如 MIT 或 Apache-2.0），并核对 [docs/THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)。
