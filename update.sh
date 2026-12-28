#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

STAMP="$(date +%Y%m%d_%H%M%S)"
DB_FILE="$ROOT_DIR/library_data/database/afterglow.db"
if [ -f "$DB_FILE" ]; then
  mkdir -p "$ROOT_DIR/library_data/backups"
  node -e "import('better-sqlite3').then(async m => { const db = new m.default(process.argv[1]); await db.backup(process.argv[2]); db.close(); })" "$DB_FILE" "$ROOT_DIR/library_data/backups/pre-update-${STAMP}.db"
  echo "[OK] 数据库备份完成"
fi

if [ -d "$ROOT_DIR/.git" ] && command -v git >/dev/null 2>&1; then
  git status --short || true
  git pull --ff-only || echo "[WARN] git pull --ff-only 未完成，保留当前工作区文件"
fi

npm install
npm run migrate
npm run build
echo "[OK] 更新完成，个人书籍与本地配置均完整保留。"
