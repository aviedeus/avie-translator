# LiveSub Local - One-click setup script (Windows PowerShell 5.1)
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Backend = Join-Path $Root 'backend'
$VenvPython = Join-Path $Backend '.venv\Scripts\python.exe'
$Uv = 'V:\Antigravity\runtime\bin\uv.exe'

if (-not (Test-Path $Uv)) {
    Write-Host '[setup] uv.exe not found at V:\Antigravity\runtime\bin\uv.exe; falling back to system uv...'
    $Uv = 'uv'
}

if (-not (Test-Path $VenvPython)) {
    Write-Host '[setup] Creating Python 3.12 virtual environment...'
    & $Uv venv --python 3.12 (Join-Path $Backend '.venv')
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Write-Host '[setup] Installing Python dependencies...'
& $Uv pip install --python $VenvPython `
    fastapi 'uvicorn[standard]' websockets pydantic httpx mss numpy `
    opencv-python-headless pillow rapidfuzz rapidocr onnxruntime sherpa-onnx `
    faster-whisper ctranslate2 transformers sentencepiece huggingface-hub `
    PyAudioWPatch scipy psutil nvidia-ml-py nvidia-cublas-cu12 nvidia-cudnn-cu12 `
    pytest pytest-asyncio
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host '[setup] Checking/downloading All-in-One Pro model bundle...'
Push-Location $Backend
try {
    & $VenvPython -m app.models_manager download
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} finally {
    Pop-Location
}

Write-Host '[setup] Complete! Run scripts\start.ps1 to launch LiveSub Local.'
