@echo off
chcp 65001 >nul
cd /d %~dp0
where node >nul 2>nul
if errorlevel 1 goto nonode
echo FB Auction Platform local backend starting...
echo Phone APK connects to http://100.80.141.119:8787 (Tailscale private network)
echo Local test: http://localhost:8787/health
echo Keep this window open. Press Ctrl+C to stop.
echo ------------------------------------------------------------
node server.js
pause
exit /b 0
:nonode
echo [ERROR] Node.js not found. Install Node.js LTS from https://nodejs.org then run this file again.
pause
exit /b 1
