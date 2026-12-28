# AFTERGLOW API 文档

所有 JSON 接口遵循统一响应格式：

```ts
interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    message: string;
  };
}
```

当启用 PIN 码锁后，除 `/api/health`、`/api/security/pin/status`、`/api/security/pin/verify` 外，其余接口需携带请求头 `x-archive-pin-token`（或查询参数 `pinToken`）。

## 1. 系统健康与安全
- `GET /api/health`：数据库连接状态、存储可写状态、Chokidar 监听状态与 PIN 开关
- `GET /api/security/pin/status`：PIN 锁状态
- `POST /api/security/pin/verify`：`{ pin }` 验证并返回会话 token（连续 5 次错误锁定 5 分钟）
- `POST /api/security/pin/set`：`{ pin, currentPin? }` 启用或修改 PIN
- `POST /api/security/pin/disable`：`{ pin }` 关闭 PIN
- `POST /api/security/pin/lock`：立即锁定当前会话

## 2. 书籍、书架、分类与标签
- `GET /api/books`：支持 `q`、`shelfId`、`categoryId`、`tag`、`format`、`favorite`、`progress` (`unread|reading|finished`)、`sort` (`recent|title|author|imported|progress|archive_no`)、`order` (`asc|desc`)、`trash=true`
- `GET /api/books/:id`：单本详情
- `PATCH /api/books/:id/metadata`：修改书名、作者、简介、语言、分类、星标、标签数组
- `GET /api/books/:id/cover` / `POST /api/books/:id/cover`：读取或上传自定义封面
- `GET /api/books/:id/file`：下载或流式传输原文件（支持 Range）
- `PUT /api/books/:id/progress`：持久化阅读百分比、locator、章节号、页码
- `POST /api/books/:id/trash` / `POST /api/books/:id/restore` / `DELETE /api/books/:id`：回收站与彻底删除
- `GET/POST /api/shelves`、`PATCH/DELETE /api/shelves/:id`、`POST /api/shelves/:id/books`、`DELETE /api/shelves/:id/books/:bookId`、`PUT /api/shelves/:id/reorder`
- `GET /api/categories`、`GET /api/tags`

## 3. 导入、存储与监听
- `POST /api/import`：`multipart/form-data` 字段名 `files`（单本/批量/文件夹）
- `GET /api/import/jobs`、`GET /api/import/jobs/:id`：实时导入任务队列
- `GET /api/storage` / `GET /api/storage/usage`：目录大小、磁盘剩余空间、书数
- `POST /api/storage/migrate`：`{ targetPath, mode: 'migrate' | 'switch' }`
- `GET /api/watchers/status`、`POST /api/watchers/toggle`

## 4. 阅读器、字体与排版设置
- `GET /api/reader/:id`：阅读清单与章节索引
- `GET /api/reader/:id/contents?chapter=N`：按章懒加载 TXT / MD / HTML 或漫画页列表
- `GET /api/reader/:id/page/:index`：CBZ / CBR 单页图像流
- `POST /api/reader/:id/encoding`：手动切换 TXT 字符编码并重建章节索引
- `GET /api/reader/:id/search?q=...`：服务端 TXT/MD/HTML 全文搜索
- `GET/POST /api/fonts`、`GET /api/fonts/:name`
- `GET /api/settings`、`GET/DELETE /api/settings/reader/:bookId`、`PUT /api/settings/reader`

## 5. 书签、批注、笔记与涂鸦
- `GET/POST /api/bookmarks`、`PATCH/DELETE /api/bookmarks/:id`
- `GET/POST /api/annotations`、`PATCH/DELETE /api/annotations/:id`
- `GET/POST /api/notes`、`PATCH/DELETE /api/notes/:id`
- `GET /api/notes/export?format=md|html|csv|txt&bookId=...`：下载真实导出文件
- `GET/PUT/DELETE /api/drawings`：Canvas 涂鸦按 `bookId` + `locationKey` 存取

## 6. DeepSeek / OpenAI 兼容 AI 伴读
- `GET/POST /api/ai/configs`、`PATCH/DELETE /api/ai/configs/:id`（API Key 服务端 AES-256-GCM 加密保存，前端只返回 `key_hint`）
- `POST /api/ai/test`：测试模型连通性
- `POST /api/ai/chat`：SSE 流式代理，独立分发 `event: reasoning` 与 `event: content`

## 7. 统计、备份、WebDAV 与 OPDS 1.2
- `GET /api/statistics?days=90`、`POST /api/statistics/sessions`
- `GET /api/backup/json`、`POST /api/backup/zip`、`POST /api/backup/preview`、`POST /api/backup/restore`
- `GET/PUT /api/webdav/config`、`POST /api/webdav/test`、`POST /api/webdav/sync`
- `GET /api/opds`、`GET /api/opds/all`、`GET /api/opds/recent`、`GET /api/opds/shelf/:id`、`GET /api/opds/search?q=...`
