@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

if not exist "node_modules" (
  echo [WARN] 尚未安装依赖，请先运行 install.bat。
  pause
  exit /b 1
)

if not exist "server\dist\index.js" (
  echo [..] 首次启动前正在构建生产产物...
  call npm run build
  if errorlevel 1 (
    echo [FAIL] 构建失败，无法启动。
    pause
    exit /b 1
  )
)

set NODE_ENV=production
call npm run start
if errorlevel 1 (
  echo.
  echo [FAIL] 服务异常退出。若提示端口被占用，请修改 .env 中的 PORT 后重试。
  pause
  exit /b 1
)
