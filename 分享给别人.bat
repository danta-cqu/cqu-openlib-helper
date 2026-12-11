@echo off
chcp 936 >nul
setlocal
cd /d "%~dp0"

echo ============================================
echo  打包成可直接发给别人的压缩包
echo ============================================
echo.

if not exist "offline\CQU-openlib离线版.html" (
    echo [错误] 还没有单文件版。
    echo        请先双击 make-offline.bat 生成。
    pause
    exit /b 1
)

if exist "CQU-openlib速查版.zip" del /q "CQU-openlib速查版.zip"

rem 用系统自带 tar.exe（bsdtar），它写出的 zip 中文文件名不会乱码。
rem 不要用 Git 自带的 GNU tar，那个不支持 zip 格式。
"%SystemRoot%\System32\tar.exe" -a -c -f "CQU-openlib速查版.zip" -C offline "CQU-openlib离线版.html" "使用说明.txt"

if errorlevel 1 (
    echo [错误] 打包失败。可以改为直接发送 offline\CQU-openlib离线版.html 这一个文件。
    pause
    exit /b 1
)

echo.
echo ============================================
echo  完成：CQU-openlib速查版.zip
echo.
echo  用法：直接把这个 zip 拖进微信 / QQ 发出去。
echo  对方解压后双击里面的 .html 就能用。
echo.
echo  其实只发那个 .html 也可以，zip 只是多带一份说明。
echo  它俩体积：html 约 1.3 MB，zip 约 175 KB。
echo ============================================
echo.
pause
