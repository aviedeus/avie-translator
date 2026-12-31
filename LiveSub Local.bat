@echo off
set "HF_HUB_OFFLINE=1"
set "TRANSFORMERS_OFFLINE=1"
set "HF_HUB_DISABLE_TELEMETRY=1"
set "PACKAGED_EXE=%~dp0desktop\release\LiveSub Local-win32-x64\LiveSub Local.exe"
if exist "%PACKAGED_EXE%" (
    start "" "%PACKAGED_EXE%"
    exit /b 0
)
set "ELECTRON_EXE=%~dp0desktop\node_modules\electron\dist\electron.exe"
if exist "%ELECTRON_EXE%" (
    start "" "%ELECTRON_EXE%" "%~dp0desktop"
    exit /b 0
)
echo [LiveSub Local] Khong tim thay LiveSub Local.exe. Dang chay scripts\start.ps1 ...
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start.ps1"
if %ERRORLEVEL% NEQ 0 (
    echo.
    echo [LiveSub Local] Co loi khi khoi dong (ma loi: %ERRORLEVEL%).
    pause
)
