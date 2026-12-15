@echo off
chcp 65001 >nul
echo Waiting for active tasks before restarting Starport (or starting it if stopped)...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\restart-hub.ps1"
if "%ERRORLEVEL%"=="2" (
  pause
  exit /b 2
)
if errorlevel 1 (
  echo Restart failed. See .data\restart.log.
  pause
  exit /b 1
)
echo.
echo Starport is ready. Refresh Starport in your browser.
pause
