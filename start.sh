#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

if [ ! -d "$ROOT_DIR/node_modules" ]; then
  echo "[FAIL] 未检测到依赖，请先执行 ./install.sh"
  exit 1
fi

if [ ! -f "$ROOT_DIR/server/dist/index.js" ]; then
  npm run build
fi

export NODE_ENV="${NODE_ENV:-production}"
exec npm run start
