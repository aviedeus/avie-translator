# LiveSub Local - One-click launcher (Windows PowerShell 5.1)
# Launches packaged LiveSub Local.exe (or dev electron.exe fallback) directly
# without keeping a console window open. Electron manages the hidden offline
# Python backend and cleans up backend + llama-server.exe on quit.
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Backend = Join-Path $Root 'backend'
$VenvPython = Join-Path $Backend '.venv\Scripts\python.exe'
$DesktopDir = Join-Path $Root 'desktop'
$PackagedExe = Join-Path $DesktopDir 'release\LiveSub Local-win32-x64\LiveSub Local.exe'
$ElectronExe = Join-Path $DesktopDir 'node_modules\electron\dist\electron.exe'

if (-not (Test-Path $VenvPython)) {
    Write-Host '[start] Backend venv missing. Running setup.ps1 first...'
    & (Join-Path $PSScriptRoot 'setup.ps1')
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

# Enforce offline privacy guarantee by default
$env:HF_HUB_OFFLINE = '1'
$env:TRANSFORMERS_OFFLINE = '1'
$env:HF_HUB_DISABLE_TELEMETRY = '1'

if (Test-Path $PackagedExe) {
    Write-Host '[start] Launching LiveSub Local.exe...'
    Start-Process -FilePath $PackagedExe -WorkingDirectory (Split-Path -Parent $PackagedExe)
} elseif (Test-Path $ElectronExe) {
    Write-Host '[start] Launching LiveSub Local (electron.exe fallback)...'
    Start-Process -FilePath $ElectronExe -ArgumentList "`"$DesktopDir`"" -WorkingDirectory $DesktopDir
} else {
    Write-Host '[start] Electron missing; starting backend on http://127.0.0.1:18765 ...'
    $BackendProc = Start-Process -FilePath $VenvPython `
        -ArgumentList '-m','uvicorn','app.main:app','--host','127.0.0.1','--port','18765' `
        -WorkingDirectory $Backend `
        -PassThru
    Write-Host "[start] Backend running (PID $($BackendProc.Id)). Press Ctrl+C to stop."
    Wait-Process -Id $BackendProc.Id
}
