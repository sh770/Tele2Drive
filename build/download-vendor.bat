@echo off
setlocal
where pwsh.exe >nul 2>nul
if errorlevel 1 (
  echo PowerShell 7 is required to download and verify support binaries.
  exit /b 1
)
pwsh.exe -NoProfile -NonInteractive -File "%~dp0download-vendor.ps1"
exit /b %ERRORLEVEL%
