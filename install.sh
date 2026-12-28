#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

echo "========================================================"
echo "  AFTERGLOW | 午夜书屋 — Linux / macOS 安装向导"
echo "  书藏静处，世界于此展开。"
echo "========================================================"

if ! command -v node >/dev/null 2>&1; then
  echo "[FAIL] 未检测到 Node.js，请从 https://nodejs.org/ 安装 Node.js >= 20.19.0。"
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "[FAIL] 未检测到 npm。"
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "[FAIL] Node.js 版本过低 ($(node -v))，需要 >= 20.19.0。"
  exit 1
fi
echo "[OK] Node.js $(node -v)"

if [ ! -f "$ROOT_DIR/.env" ] && [ -f "$ROOT_DIR/.env.example" ]; then
  cp "$ROOT_DIR/.env.example" "$ROOT_DIR/.env"
  echo "[OK] 已从 .env.example 生成 .env"
fi

if [ ! -f "$ROOT_DIR/server/config.json" ] && [ -f "$ROOT_DIR/server/config.example.json" ]; then
  cp "$ROOT_DIR/server/config.example.json" "$ROOT_DIR/server/config.json"
  echo "[OK] 已从 server/config.example.json 生成 server/config.json"
fi

mkdir -p "$ROOT_DIR/library_data"/{books,covers,fonts,inbox,database,backups,trash,temp}
echo "[OK] 本地数据目录已就绪"

npm install
npm run build
npm run migrate

echo "[OK] AFTERGLOW 安装完成！运行 ./start.sh 启动服务。"
