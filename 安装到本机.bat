@echo off
chcp 936 >nul
setlocal
cd /d "%~dp0"

set "SRC=%~dp0offline\CQU-openlib离线版.html"
set "DEST=%LOCALAPPDATA%\CQU-openlib"

echo ============================================
echo  把速查工具装到本机固定位置
echo  以后从桌面图标打开，不用再找文件
echo ============================================
echo.

if not exist "%SRC%" (
    echo [错误] 没找到单文件版：
    echo        %SRC%
    echo.
    echo 请先双击 make-offline.bat 生成。
    pause
    exit /b 1
)

if not exist "%DEST%" mkdir "%DEST%" >nul 2>nul
copy /y "%SRC%" "%DEST%\index.html" >nul
if errorlevel 1 (
    echo [错误] 复制失败，可能是文件被占用。关掉浏览器重试。
    pause
    exit /b 1
)
echo [1/2] 已复制到：%DEST%\index.html

set "LINK=%USERPROFILE%\Desktop\CQU课程资料.url"
> "%LINK%" echo [InternetShortcut]
>> "%LINK%" echo URL=file:///%DEST://=/%/index.html
>> "%LINK%" echo IconIndex=0
>> "%LINK%" echo HotKey=0
if exist "%LINK%" (
    echo [2/2] 桌面快捷方式：CQU课程资料
) else (
    echo [2/2] 桌面快捷方式创建失败，可以手动把 %DEST%\index.html 拖到桌面。
)

echo.
echo ============================================
echo  装好了。
echo  以后双击桌面「CQU课程资料」即可，
echo  数据会自己更新，不用重新下载文件。
echo.
echo  更新程序本身（改了界面或规则）时，
echo  重新跑一次本脚本就会覆盖安装。
echo ============================================
echo.

set /p OPENIT=现在打开看看？直接回车打开，输 n 跳过： 
if /i "%OPENIT%"=="n" goto :done
start "" "%DEST%\index.html"

:done
endlocal
