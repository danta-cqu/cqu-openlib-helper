@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ============================================
echo  CQU-openlib 下载助手 - 一键部署
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo [错误] 没有找到 Node.js。
    echo 请先安装 Node.js 20 或更高版本：https://nodejs.org/
    echo.
    pause
    exit /b 1
)

if not exist node_modules (
    echo [0/3] 首次运行，正在安装部署工具，大约需要 1-2 分钟...
    echo.
    call npm install
    if errorlevel 1 (
        echo.
        echo [错误] 依赖安装失败。请检查网络后重试。
        pause
        exit /b 1
    )
    echo.
)

echo [1/3] 抓取最新的课程索引...
echo.
call node scripts/build-nav.mjs
if errorlevel 1 (
    echo.
    echo [错误] 索引抓取失败，未执行部署。
    pause
    exit /b 1
)
echo.

echo [2/3] 检查 Cloudflare 登录状态...
call npx --no-install wrangler whoami >nul 2>nul
if errorlevel 1 (
    echo.
    echo 还没有登录 Cloudflare，浏览器会自动打开授权页面。
    echo 登录或注册后点 "Allow"，然后回到这个窗口。
    echo.
    call npx --no-install wrangler login
    if errorlevel 1 (
        echo.
        echo [错误] 登录失败，已中止。
        pause
        exit /b 1
    )
)
echo.

echo [3/3] 部署到 Cloudflare...
echo.
call npx --no-install wrangler deploy
if errorlevel 1 (
    echo.
    echo [错误] 部署失败，请把上面的报错发给我。
    pause
    exit /b 1
)

echo.
echo ============================================
echo  部署完成。上面 printed 的 https://xxx.workers.dev
echo  就是你的网址，手机电脑都能直接打开。
echo ============================================
echo.
pause
