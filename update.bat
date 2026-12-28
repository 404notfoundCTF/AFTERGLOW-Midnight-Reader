@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ========================================================
echo   AFTERGLOW ^| 午夜书屋 — 安全更新脚本
echo ========================================================

set BACKUP_STAMP=%DATE:~0,4%%DATE:~5,2%%DATE:~8,2%_%TIME:~0,2%%TIME:~3,2%
set BACKUP_STAMP=%BACKUP_STAMP: =0%

if exist "library_data\database\afterglow.db" (
  if not exist "library_data\backups" mkdir "library_data\backups"
  echo [..] 正在备份更新前 SQLite 数据库...
  node -e "import('better-sqlite3').then(async m => { const db = new m.default('library_data/database/afterglow.db'); await db.backup('library_data/backups/pre-update-%BACKUP_STAMP%.db'); db.close(); console.log('[OK] 数据库备份成功'); })"
  if errorlevel 1 (
    echo [FAIL] 数据库备份失败，已中止更新以保护个人数据！
    exit /b 1
  )
)

if exist ".git" (
  where git >nul 2>nul
  if not errorlevel 1 (
    echo [..] 检查仓库工作区状态...
    git status --short
    echo [..] 尝试快进拉取更新 (git pull --ff-only)...
    git pull --ff-only
    if errorlevel 1 (
      echo [WARN] git pull --ff-only 未完成（可能存在本地修改或未配置远端），已跳过拉取，绝不执行破坏性重置。
    )
  )
)

echo [..] 更新依赖并执行迁移与重建...
call npm install
if errorlevel 1 exit /b 1
call npm run migrate
if errorlevel 1 exit /b 1
call npm run build
if errorlevel 1 exit /b 1

echo [OK] 安全更新完成！您的电子书、.env、server\config.json 与 API 配置均已完整保留。
exit /b 0
