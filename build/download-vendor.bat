@echo off
setlocal
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0download-vendor.ps1"
exit /b %ERRORLEVEL%
