@echo off
setlocal
chcp 65001 >nul
set PYTHONUTF8=1
set KMP_DUPLICATE_LIB_OK=TRUE
cd /d "%~dp0rl"

set "PY_EXE="
if defined SEER_PYTHON if exist "%SEER_PYTHON%" set "PY_EXE=%SEER_PYTHON%"
if not defined PY_EXE if exist ".venv\Scripts\python.exe" set "PY_EXE=.venv\Scripts\python.exe"
if not defined PY_EXE (
    for /f "delims=" %%P in ('where python 2^>nul') do (
        if not defined PY_EXE set "PY_EXE=%%P"
    )
)
if not defined PY_EXE (
    echo [错误] 未找到可用的 Python 解释器，请先安装或设置 SEER_PYTHON。
    pause
    exit /b 1
)

"%PY_EXE%" -u overlay_advisor.py %*
if errorlevel 1 (
    echo.
    echo [Seer AI 悬浮窗异常退出，错误码 %errorlevel%]
    pause
)
