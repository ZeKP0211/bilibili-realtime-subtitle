@echo off
chcp 65001 >nul
title 卸载 BiliSub Pro 本地 Whisper 自动拉起宿主

reg delete "HKCU\Software\Microsoft\Edge\NativeMessagingHosts\com.bilisub.whisper_host" /f >nul 2>&1
reg delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.bilisub.whisper_host" /f >nul 2>&1

echo ✔ 已卸载 Native Messaging 注册表项。
pause
