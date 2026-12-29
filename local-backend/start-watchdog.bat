@echo off
chcp 65001 >nul
cd /d %~dp0
where node >nul 2>nul || (echo [錯誤] 請先安裝 Node.js LTS: https://nodejs.org & pause & exit /b 1)
echo FB競標智慧平台 Watchdog 啟動中（自動升級 + 壞版回滾 + 崩潰重啟）
echo 後端: http://localhost:8787/health   紀錄: watchdog.log
echo 視窗不要關，關掉 = watchdog 與後端一起停。停止請按 Ctrl+C。
node watchdog.js
echo watchdog 已停止。
pause
