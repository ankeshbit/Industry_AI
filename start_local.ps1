<#
.SYNOPSIS
    Starts INDUSTRIA AI locally on Windows 11 (Backend API, Background Worker, and Frontend SPA).
.DESCRIPTION
    1. Validates Python virtual environment (.venv), Node dependencies, and ML artifacts.
    2. Applies pending Alembic database migrations and seeds reference tables idempotently.
    3. Launches the FastAPI backend (http://127.0.0.1:8000), background job worker, and Vite SPA (http://localhost:3000).
#>

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RepoRoot

$VenvPython = Join-Path $RepoRoot ".venv\Scripts\python.exe"
$AlembicExe = Join-Path $RepoRoot ".venv\Scripts\alembic.exe"

if (-not (Test-Path $VenvPython)) {
    Write-Error "Python virtual environment not found at $VenvPython. Run 'python -m venv .venv' and 'pip install -r backend/requirements.txt' first."
}

if (-not (Test-Path (Join-Path $RepoRoot "frontend\node_modules"))) {
    Write-Host "[1/5] Installing frontend dependencies..." -ForegroundColor Cyan
    npm --prefix frontend install
}

Write-Host "[2/5] Verifying production ML model artifacts..." -ForegroundColor Cyan
& $VenvPython -m ml.src.models.provision_artifacts

Write-Host "[3/5] Applying database migrations & seeding reference data..." -ForegroundColor Cyan
& $AlembicExe upgrade head
& $VenvPython -m backend.app.seed

Write-Host "[4/5] Starting FastAPI Backend (port 8000) and Background Worker..." -ForegroundColor Cyan
$env:PYTHONPATH = $RepoRoot
$env:RUN_MIGRATIONS_ON_STARTUP = "false"

$apiProc = Start-Process -FilePath $VenvPython `
    -ArgumentList "-m", "uvicorn", "backend.app.main:app", "--host", "127.0.0.1", "--port", "8000" `
    -WorkingDirectory $RepoRoot `
    -PassThru -NoNewWindow

$workerProc = Start-Process -FilePath $VenvPython `
    -ArgumentList "-m", "backend.app.worker" `
    -WorkingDirectory $RepoRoot `
    -PassThru -NoNewWindow

Write-Host "[5/5] Starting Frontend Vite Server (http://localhost:3000)..." -ForegroundColor Cyan
Write-Host ""
Write-Host "=====================================================" -ForegroundColor Green
Write-Host "  INDUSTRIA AI is running locally!" -ForegroundColor Green
Write-Host "  Frontend UI:  http://localhost:3000" -ForegroundColor White
Write-Host "  Backend API:  http://127.0.0.1:8000/docs" -ForegroundColor White
Write-Host "  Health Probe: http://127.0.0.1:8000/health/ready" -ForegroundColor White
Write-Host "  Press Ctrl+C to stop all services cleanly." -ForegroundColor Yellow
Write-Host "=====================================================" -ForegroundColor Green
Write-Host ""

try {
    npm --prefix frontend run dev
}
finally {
    Write-Host "`nStopping backend and worker processes..." -ForegroundColor Yellow
    if ($apiProc -and -not $apiProc.HasExited) { Stop-Process -Id $apiProc.Id -Force -ErrorAction SilentlyContinue }
    if ($workerProc -and -not $workerProc.HasExited) { Stop-Process -Id $workerProc.Id -Force -ErrorAction SilentlyContinue }
    Write-Host "All local services stopped." -ForegroundColor Green
}
