@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "PY="

where py >nul 2>nul
if not errorlevel 1 set "PY=py -3"
if not defined PY (
  where python >nul 2>nul
  if not errorlevel 1 set "PY=python"
)
if not defined PY (
  echo 未找到 Python，请先安装 Python 3.10 或更新版本。
  pause
  exit /b 1
)

echo 启动 Dayflow 账户与同步服务器...
echo 默认仅供本机访问。局域网配置请参见本目录 README.md。
echo 按 Ctrl+C 停止。
echo.
%PY% server.py --host 127.0.0.1 --port 8787
pause
