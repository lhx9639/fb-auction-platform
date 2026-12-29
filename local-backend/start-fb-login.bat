@echo off
chcp 65001 >nul
cd /d %~dp0
where node >nul 2>nul
if errorlevel 1 goto nonode
if exist node_modules\playwright-core goto run
echo First run: installing playwright-core...
call npm install --omit=dev
if errorlevel 1 goto npmfail
:run
echo A browser will open. Log in to Facebook yourself.
echo The program never sees your password.
echo After login, close the browser window to save the session.
echo Session is stored only in the local fb-profile folder. Do not share it.
node fb-connector.js login
pause
exit /b 0
:nonode
echo [ERROR] Node.js not found. Install Node.js LTS from https://nodejs.org then run this file again.
pause
exit /b 1
:npmfail
echo [ERROR] npm install failed. Check your network and try again.
pause
exit /b 1
