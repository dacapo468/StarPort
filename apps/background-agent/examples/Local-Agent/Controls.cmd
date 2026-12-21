@echo off
setlocal DisableDelayedExpansion
set "BGNODE=%~dp0..\BackgroundAgent\runtime\node.exe"
if not exist "%BGNODE%" (
  echo Extract BackgroundAgent and Local-Agent next to one another first.
  pause
  exit /b 1
)
set "NODE_OPTIONS="
set "NODE_PATH="
"%BGNODE%" "%~dp0Task.mjs" --controls-only
set "ERR=%ERRORLEVEL%"
if not defined LOCAL_TASK_NO_WAIT pause
exit /b %ERR%
