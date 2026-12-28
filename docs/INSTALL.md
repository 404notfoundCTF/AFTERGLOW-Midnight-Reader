# 本地安装指南 (INSTALL)

## 1. 环境准备

- **Node.js `>= 20.19.0`**（推荐 Node.js 20 LTS 或 22 LTS；已在 Windows + Node v24.21.0 验证通过）
- 下载地址：<https://nodejs.org/>

## 2. Windows 一键安装与启动

1. 双击或命令行运行根目录 `install.bat`。脚本将自动完成：
   - 检测 Node.js / npm 版本
   - 从 `.env.example` 与 `server/config.example.json` 生成本地配置
   - 创建 `library_data/` 全部子目录
   - 安装依赖并验证 `better-sqlite3`
   - 执行前后端构建与 SQLite 迁移
2. 运行 `start.bat`，在浏览器打开终端输出的地址（默认 `http://127.0.0.1:3000`）。

## 3. Linux / macOS 一键安装与启动

```bash
chmod +x install.sh start.sh build.sh update.sh
./install.sh
./start.sh
```

> 说明：如您的路径中包含空格，所有 `.sh` 与 `.bat` 脚本均已使用引号包裹路径变量。

## 4. 开发者模式

```bash
npm install
npm run dev
```

- 前端 Vite 开发服务：`http://127.0.0.1:5173`
- 后端 Express API 服务：`http://127.0.0.1:3000`
