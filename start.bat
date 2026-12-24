@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Mobile Gallery Service

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [ERROR] Node.js not found. Install Node.js 20 or newer from https://nodejs.org/
  echo.
  pause
  exit /b 1
)

echo.
echo   Starting mobile-viewer ...
echo   Phone URL example: http://YOUR-COMPUTER-IP:8787/
echo   Close this window to stop the service.
echo.
node supervisor.js
pause
