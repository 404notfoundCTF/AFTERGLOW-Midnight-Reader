@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo [..] Running TypeScript typecheck...
call npm run typecheck
if errorlevel 1 (
  echo [FAIL] TypeScript 类型检查未通过。
  exit /b 1
)

echo [..] Building server and client...
call npm run build
if errorlevel 1 (
  echo [FAIL] 构建失败。
  exit /b 1
)

echo [OK] 全量类型检查与生产构建完成。
exit /b 0
