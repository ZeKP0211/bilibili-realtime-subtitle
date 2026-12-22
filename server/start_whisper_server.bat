@echo off
chcp 65001 >nul
title BiliSub Pro - Local SenseVoiceSmall ASR Server
echo 正在启动本地极速 SenseVoiceSmall 服务 (sherpa-onnx INT8, CPU ~100ms)...
echo.
if exist "D:\anaconda\python.exe" (
  "D:\anaconda\python.exe" "%~dp0whisper_server.py" --model sensevoice --host 127.0.0.1 --port 8000 --lang zh
) else if exist "C:\Users\23691\AppData\Local\Microsoft\WindowsApps\python3.EXE" (
  "C:\Users\23691\AppData\Local\Microsoft\WindowsApps\python3.EXE" "%~dp0whisper_server.py" --model sensevoice --host 127.0.0.1 --port 8000 --lang zh
) else (
  python "%~dp0whisper_server.py" --model sensevoice --host 127.0.0.1 --port 8000 --lang zh
)
pause
