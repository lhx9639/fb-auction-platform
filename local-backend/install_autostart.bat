@echo off
chcp 65001 >nul
cd /d %~dp0
REM FB Auction Platform Watchdog autostart on Windows logon.
REM Install: double-click this file (creates scheduled task FB-Auction-Watchdog).
REM Uninstall: schtasks /Delete /TN "FB-Auction-Watchdog" /F
REM Status:    schtasks /Query /TN "FB-Auction-Watchdog"
where node >nul 2>nul
if errorlevel 1 goto nonode
schtasks /Create /TN "FB-Auction-Watchdog" /TR "\"%~dp0start-watchdog.bat\"" /SC ONLOGON /RL LIMITED /F
if errorlevel 1 goto fail
echo Autostart installed: watchdog starts automatically at every Windows logon.
echo To start now: double-click start-watchdog.bat
echo To uninstall: schtasks /Delete /TN "FB-Auction-Watchdog" /F
pause
exit /b 0
:nonode
echo [ERROR] Node.js not found. Install Node.js LTS from https://nodejs.org then run this file again.
pause
exit /b 1
:fail
echo [ERROR] Failed to create scheduled task. Check permissions and try again.
pause
exit /b 1
