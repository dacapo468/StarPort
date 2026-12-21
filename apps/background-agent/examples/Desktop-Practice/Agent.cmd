@echo off
setlocal DisableDelayedExpansion
set "BGNODE=%~dp0..\BackgroundAgent\runtime\node.exe"
if not exist "%BGNODE%" (
  echo Extract BackgroundAgent and Desktop-Practice next to one another first.
  pause
  exit /b 1
)
"%BGNODE%" "%~dp0LocalAgent.mjs"
set "ERR=%ERRORLEVEL%"
if not defined PRACTICE_NO_WAIT pause
exit /b %ERR%
