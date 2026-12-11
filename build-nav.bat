@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [错误] 没有找到 Node.js，请先安装 https://nodejs.org/
    pause
    exit /b 1
)

call node scripts/build-nav.mjs
if errorlevel 1 (
    echo.
    echo [错误] 索引生成失败。若只是网络问题，可以稍后重试。
) else (
    echo.
    echo 索引已更新。双击 deploy.bat 重新部署即可上线。
)
pause
