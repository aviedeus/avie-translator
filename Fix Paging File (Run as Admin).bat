@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\fix-pagefile-v.ps1" %*
endlocal
