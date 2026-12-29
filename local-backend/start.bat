@echo off
chcp 65001 >nul
cd /d %~dp0
where node >nul 2>nul || (echo [錯誤] 請先安裝 Node.js LTS: https://nodejs.org & pause & exit /b 1)
if not exist node_modules\playwright-core (
  echo 首次使用：安裝 FB 連接器依賴 playwright-core...
  call npm install --omit=dev || (echo npm install 失敗，後端仍可啟動但 FB 同步不可用 & pause)
)
echo FB競標智慧平台啟動中... 手機 APK 連 http://100.80.141.119:8787
echo 本機測試: http://localhost:8787/health
echo 關閉後端: Ctrl+C 或關掉視窗。視窗不要關，關掉=平台停。
node server.js
pause
