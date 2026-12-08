@echo off
chcp 65001 >nul
cd /d "%~dp0rl"
.venv\Scripts\python.exe overlay_advisor.py %*
if errorlevel 1 (
    echo.
    echo [Seer AI 悬浮窗异常退出，错误码 %errorlevel%]
    pause
)
