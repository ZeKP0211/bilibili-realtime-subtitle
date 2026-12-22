Set WshShell = CreateObject("WScript.Shell")
WshShell.Run """C:\Users\23691\AppData\Local\Microsoft\WindowsApps\python3.EXE"" ""d:\geminiWorkplace\subtitle\server\whisper_server.py"" --model small --host 127.0.0.1 --port 8000 --device auto", 0, False
