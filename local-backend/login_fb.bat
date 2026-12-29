@echo off
chcp 65001 >nul
cd /d %~dp0
where node >nul 2>nul || (echo [錯誤] 請先安裝 Node.js LTS: https://nodejs.org & pause & exit /b 1)
if not exist node_modules\playwright-core (
  echo 首次使用：安裝 FB 連接器依賴 playwright-core...
  call npm install --omit=dev || (echo npm install 失敗，請檢查網路後重試 & pause & exit /b 1)
)
echo 即將開啟瀏覽器，請本人登入 FB（程式不經手密碼），登入後關閉瀏覽器視窗即可。
echo 登入態只存本機 fb-profile 資料夾，切勿上傳或分享。
node fb-connector.js login
pause
