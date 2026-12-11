@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo 本地预览模式（不会上传任何东西）
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo [错误] 没有找到 Node.js，请先安装 https://nodejs.org/
    pause
    exit /b 1
)

if not exist node_modules (
    echo 首次运行，正在安装依赖...
    call npm install
    if errorlevel 1 (
        echo.
        echo [错误] 安装失败。
        pause
        exit /b 1
    )
)

if not exist "public\data\nav.json" (
    echo 正在生成课程索引...
    call node scripts/build-nav.mjs
    if errorlevel 1 (
        echo.
        echo [错误] 索引生成失败。
        pause
        exit /b 1
    )
)

echo.
echo 启动本地预览，稍后浏览器会打开 http://localhost:8787
echo 按 Ctrl+C 可停止。
echo.
call npx --no-install wrangler dev --port 8787 --local
pause
