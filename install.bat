@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
cd /d "%~dp0"

echo ========================================================
echo   AFTERGLOW ^| 午夜书屋 — Windows 安装向导
echo   书藏静处，世界于此展开。
echo ========================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [FAIL] 未检测到 Node.js。
  echo        请前往官网下载安装 Node.js 20.19+ 或 22 LTS：
  echo        https://nodejs.org/
  pause
  exit /b 1
)

where npm >nul 2>nul
if errorlevel 1 (
  echo [FAIL] 未检测到 npm，请重新安装包含 npm 的 Node.js。
  pause
  exit /b 1
)

for /f "tokens=1 delims=." %%a in ('node -p "process.versions.node"') do set NODE_MAJOR=%%a
if %NODE_MAJOR% LSS 20 (
  echo [FAIL] 当前 Node.js 版本过低，需要 Node.js ^>= 20.19.0。
  node -v
  pause
  exit /b 1
)
echo [OK] Node.js 版本检查通过: & node -v

if not exist ".env" (
  if exist ".env.example" (
    copy /Y ".env.example" ".env" >nul
    echo [OK] 已从 .env.example 创建 .env
  )
) else (
  echo [OK] 保留已有 .env 配置
)

if not exist "server\config.json" (
  if exist "server\config.example.json" (
    copy /Y "server\config.example.json" "server\config.json" >nul
    echo [OK] 已从 server\config.example.json 创建 server\config.json
  )
) else (
  echo [OK] 保留已有 server\config.json
)

if not exist "library_data" mkdir "library_data"
for %%d in (books covers fonts inbox database backups trash temp) do (
  if not exist "library_data\%%d" mkdir "library_data\%%d"
)
echo [OK] 本地书库目录结构已就绪 (library_data\)

echo.
echo [..] 正在安装依赖 (npm install)...
call npm install
if errorlevel 1 (
  echo [FAIL] npm install 失败，请检查网络连接或 Node 构建工具。
  pause
  exit /b 1
)

echo [..] 检查 better-sqlite3 原生模块...
node -e "import('better-sqlite3').then(m => new m.default(':memory:').close())" >nul 2>nul
if errorlevel 1 (
  echo [WARN] 正在尝试重建 better-sqlite3...
  call npm rebuild better-sqlite3
  if errorlevel 1 (
    echo [FAIL] better-sqlite3 加载失败，请查阅 docs\TROUBLESHOOTING.md。
    pause
    exit /b 1
  )
)
echo [OK] better-sqlite3 就绪

echo [..] 执行生产构建与数据库迁移...
call npm run build
if errorlevel 1 (
  echo [FAIL] 构建失败。
  pause
  exit /b 1
)

call npm run migrate
if errorlevel 1 (
  echo [FAIL] 数据库迁移失败。
  pause
  exit /b 1
)

echo.
echo [OK] AFTERGLOW 安装完成！
echo      双击 start.bat 或运行 npm run start 即可启动午夜书屋。
echo.
exit /b 0
