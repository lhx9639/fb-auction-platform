@echo off
chcp 65001 >nul
cd /d %~dp0
where node >nul 2>nul || (echo 請先安裝 Node.js LTS: https://nodejs.org & pause & exit /b 1)
if not exist node_modules\playwright-core (
  echo 首次使用：安裝 FB 連接器選配依賴 playwright-core...
  call npm install --omit=dev || (echo npm install 失敗，請檢查網路後重試 & pause & exit /b 1)
)
echo 即將開啟瀏覽器，請 Shin 本人登入 FB（程式不經手密碼），登入後關閉瀏覽器視窗即可。
node fb-connector.js login
pause
