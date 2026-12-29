@echo off
chcp 65001 >nul
cd /d %~dp0
REM ============================================================
REM FB競標智慧平台 Watchdog 開機自啟（登入時自動跑 watchdog）
REM 安裝：雙擊本檔（建立排程工作 FB-Auction-Watchdog）
REM 解除安裝（uninstall）：在 cmd 執行下面這行，或到「工作排程器」刪除同名工作
REM     schtasks /Delete /TN "FB-Auction-Watchdog" /F
REM 查詢狀態：
REM     schtasks /Query /TN "FB-Auction-Watchdog"
REM ============================================================
where node >nul 2>nul || (echo [錯誤] 請先安裝 Node.js LTS: https://nodejs.org & pause & exit /b 1)
schtasks /Create /TN "FB-Auction-Watchdog" /TR "\"%~dp0start-watchdog.bat\"" /SC ONLOGON /RL LIMITED /F
if %ERRORLEVEL% neq 0 (
  echo [錯誤] 建立排程失敗，請確認權限後再試一次。
  pause
  exit /b 1
)
echo 已建立開機自啟：每次登入 Windows 會自動啟動 watchdog（視窗可見，方便看 log）。
echo 現在立刻啟動一次：雙擊 start-watchdog.bat
echo 解除安裝：schtasks /Delete /TN "FB-Auction-Watchdog" /F
pause
