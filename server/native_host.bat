@echo off
if exist "D:\anaconda\python.exe" (
  "D:\anaconda\python.exe" "%~dp0native_host.py" %*
) else if exist "C:\Users\23691\AppData\Local\Microsoft\WindowsApps\python3.EXE" (
  "C:\Users\23691\AppData\Local\Microsoft\WindowsApps\python3.EXE" "%~dp0native_host.py" %*
) else (
  python "%~dp0native_host.py" %*
)
