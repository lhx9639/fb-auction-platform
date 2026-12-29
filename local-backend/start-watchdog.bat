@echo off
chcp 65001 >nul
cd /d %~dp0
where node >nul 2>nul
if errorlevel 1 goto nonode
echo FB Auction Platform Watchdog starting (auto update + rollback + crash restart)
echo Backend: http://localhost:8787/health   Log: watchdog.log
echo Keep this window open. Closing it stops watchdog and backend. Press Ctrl+C to stop.
node watchdog.js
echo Watchdog stopped.
pause
exit /b 0
:nonode
echo [ERROR] Node.js not found. Install Node.js LTS from https://nodejs.org then run this file again.
pause
exit /b 1
