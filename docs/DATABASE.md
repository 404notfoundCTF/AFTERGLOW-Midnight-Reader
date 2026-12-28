# SQLite 数据库架构说明

- **驱动**：`better-sqlite3`（同步 C++ 原生绑定，开启 `journal_mode = WAL`、`foreign_keys = ON`、`busy_timeout = 5000`）
- **文件位置**：`<storageRoot>/database/afterglow.db`（默认 `./library_data/database/afterglow.db`）
- **版本化迁移**：通过 `schema_migrations` 追踪版本号；运行新迁移前自动通过 SQLite Backup API 在 `backups/` 生成 `pre-migration-*.db`，并在事务后执行 `PRAGMA integrity_check`。

## 数据表清单

| 表名 | 用途 |
|---|---|
| `schema_migrations` | 数据库迁移版本记录 |
| `books` | 书籍基本信息、SHA-256 去重键、`archive_no` (`MA-00001`)、格式、编码、章节/字数/页数统计 |
| `shelves` | 系统内置书架与用户自定义书架 |
| `shelf_books` | 书架与书籍多对多关联与排序位置 |
| `categories` | 书籍分类 |
| `tags` / `book_tags` | 标签与书籍关联 |
| `reading_progress` | 每册阅读百分比、`locator`、章节索引与页码 |
| `bookmarks` | 书签（含定位、百分比与摘要） |
| `annotations` | 原文高亮、下划线、波浪线、删除线与批注 |
| `notes` | 用户 Markdown 笔记与保存的 AI 伴读笔记 |
| `drawings` | Canvas 分页涂鸦矢量笔画 JSON |
| `reading_sessions` | 真实有效阅读时长会话（用于热力图、趋势图与排行） |
| `ai_configs` | AI 服务配置与服务端加密后的 API Key |
| `import_jobs` | 文件导入任务队列与错误/去重记录 |
| `app_settings` | 全局与单书排版样式、监听开关、PIN scrypt 哈希、WebDAV 配置 |
| `deleted_books` | 彻底删除记录审计 |
| `webdav_sync_state` | WebDAV 最近一次同步状态与摘要 |
