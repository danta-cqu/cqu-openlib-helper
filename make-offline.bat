@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

echo ============================================
echo  生成离线版（抓取全部课程数据并打包）
echo ============================================
echo.

where node >nul 2>nul
if errorlevel 1 (
    echo [错误] 没有找到 Node.js，请先安装 https://nodejs.org/
    pause
    exit /b 1
)

if not exist "public\data\nav.json" (
    echo 先生成课程索引...
    call node scripts/build-nav.mjs
    if errorlevel 1 (
        echo [错误] 索引生成失败。
        pause
        exit /b 1
    )
)

echo [1/3] 抓取课程页面
if /i "%~1"=="full" (
    echo       全量模式：约 15 分钟、约 4800 个请求。
    echo.
    call node scripts/fetch-all.mjs
) else (
    echo       增量模式：只抓今天这一片（约 700 个请求，一周覆盖全站）。
    echo       想一次全抓，用：make-offline.bat full
    echo.
    call node scripts/fetch-all.mjs --shard=auto
)
if errorlevel 1 (
    echo.
    echo [错误] 抓取失败。
    pause
    exit /b 1
)
echo.

echo [2/3] 打包数据文件...
call node scripts/build-bundle.mjs
if errorlevel 1 (
    echo [错误] 打包失败。
    pause
    exit /b 1
)
echo.

echo [3/3] 生成单文件版...
call node scripts/build-standalone.mjs
if errorlevel 1 (
    echo [错误] 生成失败。
    pause
    exit /b 1
)

echo.
echo ============================================
echo  完成。
echo  单文件版：offline\CQU-openlib离线版.html
echo  文件夹版：offline\index.html
echo.
echo  想装成桌面图标、以后不用再找文件：双击 安装到本机.bat
echo  想发给别人：双击 分享给别人.bat
echo ============================================
echo.
pause
