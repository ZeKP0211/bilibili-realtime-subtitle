@echo off
chcp 65001 >nul
setlocal EnableDelayedExpansion
title 安装 BiliSub Pro 本地 Whisper 自动拉起宿主

set "SERVER_DIR=%~dp0"
if "%SERVER_DIR:~-1%"=="\" set "SERVER_DIR=%SERVER_DIR:~0,-1%"

echo ============================================================
echo   B站实时悬浮字幕 Pro — 本地 Whisper 自动拉起安装程序
echo ============================================================
echo.
echo [1/3] 正在检测安装了 faster-whisper 的 Python 解释器...

set "DETECTED_PY="
for /f "delims=" %%P in ('where python 2^>nul') do (
    if not defined DETECTED_PY (
        "%%P" -c "import faster_whisper" >nul 2>&1
        if !errorlevel! equ 0 set "DETECTED_PY=%%P"
    )
)

if defined DETECTED_PY (
    echo   ✔ 自动检测到可用 Python: !DETECTED_PY!
) else (
    echo   ! 默认 PATH 中的 python 未检测到 faster_whisper（可能安装在 Conda/venv 中）。
    for /f "delims=" %%P in ('where python 2^>nul') do (
        if not defined DETECTED_PY set "DETECTED_PY=%%P"
    )
)

echo.
set /p "USER_PY=请输入装有 faster-whisper 的 python.exe 路径（直接回车使用 [!DETECTED_PY!]）: "
if not "%USER_PY%"=="" set "DETECTED_PY=%USER_PY%"
set "DETECTED_PY=%DETECTED_PY:"=%"

if not exist "%DETECTED_PY%" (
    echo [错误] 找不到 Python 文件: "%DETECTED_PY%"
    pause
    exit /b 1
)

echo.
set "DEFAULT_EXT_ID=bdbkmadahcbhbbngnbhkempjnlmeabbg"
set /p "EXT_ID=请输入浏览器扩展 ID（edge://extensions 可查看，直接回车使用 [%DEFAULT_EXT_ID%]）: "
if "%EXT_ID%"=="" set "EXT_ID=%DEFAULT_EXT_ID%"

echo.
echo [2/3] 正在生成原生宿主脚本与清单文件...

set "HOST_BAT=%SERVER_DIR%\native_host.bat"
(
    echo @echo off
    echo "%DETECTED_PY%" "%%~dp0native_host.py" %%*
) > "%HOST_BAT%"

set "HIDDEN_VBS=%SERVER_DIR%\start_whisper_hidden.vbs"
(
    echo Set WshShell = CreateObject("WScript.Shell"^)
    echo WshShell.Run """%DETECTED_PY%"" ""%SERVER_DIR%\whisper_server.py"" --model small --host 127.0.0.1 --port 8000 --device auto", 0, False
) > "%HIDDEN_VBS%"

set "MANIFEST_JSON=%SERVER_DIR%\com.bilisub.whisper_host.json"
set "ESCAPED_HOST_BAT=%HOST_BAT:\=\\%"
(
    echo {
    echo   "name": "com.bilisub.whisper_host",
    echo   "description": "BiliSub Pro Local Whisper Server Auto-Launcher",
    echo   "path": "%ESCAPED_HOST_BAT%",
    echo   "type": "stdio",
    echo   "allowed_origins": [
    echo     "chrome-extension://%EXT_ID%/"
    echo   ]
    echo }
) > "%MANIFEST_JSON%"

echo [3/3] 正在注册 Edge 与 Chrome Native Messaging（仅当前用户 HKCU，免管理员权限）...
reg add "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.bilisub.whisper_host" /ve /t REG_SZ /d "%MANIFEST_JSON%" /f >nul
reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.bilisub.whisper_host" /ve /t REG_SZ /d "%MANIFEST_JSON%" /f >nul

echo.
echo ============================================================
echo   ✔ 安装完成！
echo   - 清单路径: %MANIFEST_JSON%
echo   - Python:   %DETECTED_PY%
echo   - 扩展 ID:  %EXT_ID%
echo.
echo   现在在 B 站直播间直接点「开启直播字幕」，插件会自动在后台
echo   无黑框拉起本地 Whisper Server，无需手动运行终端！
echo   （如果刚才更新了扩展，请在 edge://extensions 重新加载一次扩展）
echo ============================================================
echo.
pause
