# 本地存储与安全迁移机制

## 目录结构

```text
library_data/
├── books/             # 原始电子书与 TXT UTF-8 缓存/章节字节索引
├── covers/            # 提取的真实封面与虚拟黑金 SVG 封面
├── fonts/             # 用户上传的 .ttf / .otf / .woff / .woff2 字体
├── inbox/             # Chokidar 唯一自动监听的导入投递目录
├── database/          # afterglow.db (+ -wal / -shm)
├── backups/           # 自动快照与用户导出 ZIP 备份
├── trash/             # 预留回收缓冲区
├── temp/              # 上传临时目录（处理完成后自动清理）
└── .archive-secret.key# 本机生成的 32 字节加密密钥（严禁提交 Git）
```

## 仅切换目录 vs 自动安全迁移

- **仅切换目录 (`mode: "switch"`)**：适合目标目录已有完整现成书库时直接挂载。
- **自动安全迁移 (`mode: "migrate"`)**：
  1. 校验目标目录可创建、可读写，且不与当前目录互相包含；
  2. 暂停导入队列与 Chokidar 监听；
  3. 使用 `better-sqlite3` 的 **`db.backup()`**（WAL 安全一致性快照）复制数据库；
  4. 复制 `books/`、`covers/`、`fonts/`、`backups/`、`trash/`、`inbox/`，并对**每一个文件进行源/目标 SHA-256 逐一比对**；
  5. 连接新数据库执行 `PRAGMA integrity_check`；
  6. 原子写入 `server/config.json`；
  7. **若任一步骤失败**：自动切回原配置与原数据库连接，清理失败目标副本，**绝不提前删除原目录数据**。
