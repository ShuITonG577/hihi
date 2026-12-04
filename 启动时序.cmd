@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "PORT=8787"
set "PY="

rem 优先启动已安装 / 便携的 Windows 桌面版（自带同步服务）。
set "DESKTOP_APP=%LOCALAPPDATA%\Programs\Dayflow\Dayflow.exe"
if exist "%DESKTOP_APP%" (
  start "" "%DESKTOP_APP%"
  exit /b 0
)
if exist "%~dp0Dayflow.exe" (
  start "" "%~dp0Dayflow.exe"
  exit /b 0
)

where py >nul 2>nul
if not errorlevel 1 set "PY=py -3"
if not defined PY (
  where python >nul 2>nul
  if not errorlevel 1 set "PY=python"
)

if not defined PY (
  echo 未找到 Python，直接用浏览器打开本地文件。
  echo 提示：账户同步、PWA 安装与离线缓存需要通过本地服务器访问。
  start "" "index.html"
  exit /b 0
)

start "Dayflow Sync Server" /min %PY% "sync-server\server.py" --host 127.0.0.1 --port %PORT%
timeout /t 2 /nobreak >nul

set "BROWSER="
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "BROWSER=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "BROWSER=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"

if defined BROWSER (
  start "" "%BROWSER%" --app="http://127.0.0.1:%PORT%/" --window-size=1360,900
) else (
  start "" "http://127.0.0.1:%PORT%/"
)
exit /b 0
