# 生产环境部署指南 (DEPLOYMENT)

## 1. 架构特性与部署边界

AFTERGLOW 依赖持久本地磁盘、SQLite (`better-sqlite3`)、Chokidar 文件监听和电子书文件存储，**属于有状态的本地/自托管 Node.js 全栈服务**，不可部署到 Vercel / Netlify 等纯静态或无状态函数平台。

适用环境：
- Windows 10 / 11 个人电脑
- macOS 本地环境
- Linux 服务器 / HomeLab / NAS（需 Node.js >= 20.19.0 与可读写持久存储）

## 2. 标准生产启动

```bash
npm install
npm run build
npm run start
```

Express 会同时托管：
- `/api/*` 全部后端接口与 SSE 流
- `client/dist/` 前端静态资源与 `/pdf.worker.min.mjs`
- 其余路由回退至 `index.html`

## 3. 环境变量（`.env`）

参考 `.env.example`：

| 变量名 | 默认值 | 说明 |
|---|---|---|
| `NODE_ENV` | `production` | 运行模式 |
| `HOST` | `127.0.0.1` | 绑定网卡，默认仅限本机访问 |
| `PORT` | `3000` | 统一访问端口 |
| `AFTERGLOW_DATA_DIR` | 未设置（读取 `server/config.json`） | 若设置则覆盖并锁定界面内的路径切换功能 |
| `AFTERGLOW_CONFIG` | `./server/config.json` | 配置文件路径 |
| `AFTERGLOW_ALLOW_REMOTE` | `false` | 必须显式设为 `true` 才允许非 loopback 绑定 |
| `AFTERGLOW_SEED_DEMO` | `false` | 首次空库是否生成 6 本原创合成的演示书籍（默认关闭，空库启动） |

## 4. 远程 / 局域网 / NAS 部署安全要求

1. **禁止只把 `HOST` 改为 `0.0.0.0` 就暴露公网。**
2. 必须将 `AFTERGLOW_ALLOW_REMOTE=true` 并在应用内「我的 → PIN 码访问锁」设置强 PIN 码。
3. 公网访问必须置于 Nginx / Caddy HTTPS 反向代理之后，并在 `server/config.json` 将 `server.trustProxy` 设为 `true`。
4. 切勿在 `.env` 或 Git 中保存 DeepSeek API Key 或 WebDAV 密码（均通过应用界面加密保存在 `library_data/` 内）。

## 5. Linux 后台守护（可选）

- **systemd**：参考 `scripts/deploy/afterglow.service`
- **PM2（可选，非强制依赖）**：`pm2 start scripts/deploy/ecosystem.config.cjs`
