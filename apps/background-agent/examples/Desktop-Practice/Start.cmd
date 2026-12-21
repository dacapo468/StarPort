@echo off
setlocal DisableDelayedExpansion
set "LAB_SOURCE=%~dp0DesktopPractice.cs"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -STA -Command "$ErrorActionPreference='Stop'; Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition ([IO.File]::ReadAllText($env:LAB_SOURCE)); [DesktopPractice]::Main()"
if errorlevel 1 pause
