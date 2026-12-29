@echo off
chcp 65001 >nul
cd /d %~dp0
where node >nul 2>nul
if errorlevel 1 (
  echo [錯誤] 找不到 Node.js，請先到 https://nodejs.org 下載 LTS 版安裝，再重新雙擊本檔。
  pause
  exit /b 1
)
echo FB競標智慧平台 本機後端啟動中...
echo 手機 APK 會連 http://100.80.141.119:8787 （Tailscale 私網）
echo 本機測試: http://localhost:8787/health
echo 關閉後端: 在此視窗按 Ctrl+C，或直接關掉視窗。
echo ------------------------------------------------------------
node server.js
pause
