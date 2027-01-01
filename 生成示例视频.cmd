@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "NODE_EXE=node"
where node >nul 2>nul
if errorlevel 1 (
  if exist "C:\Program Files\nodejs\node.exe" (
    set "NODE_EXE=C:\Program Files\nodejs\node.exe"
  ) else (
    echo [RHYTHM SCOPE] Node.js not found. Please install Node.js 20+ first.
    pause
    exit /b 1
  )
)
title RHYTHM SCOPE - Demo
"%NODE_EXE%" scripts\make-demo.mjs
if errorlevel 1 (
  echo Demo generation failed.
  pause
  exit /b 1
)
"%NODE_EXE%" bin\rhythm-scope.js once -i input -o output --force %*
echo.
pause
