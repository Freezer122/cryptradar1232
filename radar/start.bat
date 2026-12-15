@echo off
chcp 65001 >nul
title Радар — скринер криптовалют
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Не найден Node.js. Установите версию LTS с https://nodejs.org и запустите этот файл снова.
  pause
  exit /b 1
)
if not exist "node_modules\lightweight-charts" (
  echo Первый запуск: устанавливаю библиотеку графиков...
  call npm install --no-fund --no-audit
)
node server/index.js --open
pause
