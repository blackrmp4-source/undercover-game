@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在準備誰是臥底...
where node >nul 2>nul
if errorlevel 1 (
  echo 找不到 Node.js，請先到 https://nodejs.org/ 下載安裝。
  pause
  exit /b 1
)
if not exist node_modules (
  echo 第一次啟動，正在安裝套件...
  call npm install
)
echo 啟動後請用瀏覽器打開 http://localhost:3000
start "" http://localhost:3000
node server/index.js
pause
