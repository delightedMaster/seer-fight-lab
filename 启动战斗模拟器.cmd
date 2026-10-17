@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 启动后请打开 http://127.0.0.1:4173
echo 保持这个窗口开启，关闭窗口即可停止模拟器。
node simulator/server.mjs
pause
