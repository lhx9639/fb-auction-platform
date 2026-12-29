@echo off
chcp 65001 >nul
cd /d %~dp0
where node >nul 2>nul
if errorlevel 1 goto nonode
if exist node_modules\playwright-core goto run
echo First run: installing playwright-core...
call npm install --omit=dev
if errorlevel 1 echo [WARN] npm install failed. Backend can still start, but FB sync is unavailable.
:run
echo FB Auction Platform starting...
echo Phone APK connects to http://100.80.141.119:8787
echo Local test: http://localhost:8787/health
echo Keep this window open. Closing it stops the platform. Press Ctrl+C to stop.
node server.js
pause
exit /b 0
:nonode
echo [ERROR] Node.js not found. Install Node.js LTS from https://nodejs.org then run this file again.
pause
exit /b 1
