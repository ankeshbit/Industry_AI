<#
.SYNOPSIS
    Starts INDUSTRIA AI locally on Windows 11 (Backend API, Background Worker, and Frontend SPA).
.DESCRIPTION
    1. Validates prerequisites (.venv, Node/npm, frontend dependencies, .env and PostgreSQL DATABASE_URL).
    2. Checks PostgreSQL connectivity, verifies production ML artifacts, runs Alembic migrations, and seeds reference data.
    3. Verifies required local ports are free before launch.
    4. Starts FastAPI, the independent background worker, and Vite dev server with health/readiness verification.
    5. Cleans up only child process trees started by this script on partial failure, unexpected exit, or Ctrl+C.
#>
[CmdletBinding()]
param(
    [int]$ApiPort = 8000,
    [int]$FrontendPort = 3000,
    [switch]$PreflightOnly,
    [switch]$SkipMain
)

$ErrorActionPreference = "Stop"

function Format-RedactedDatabaseUrl {
    param([string]$RawUrl)
    if ([string]::IsNullOrWhiteSpace($RawUrl)) {
        return "<unset>"
    }
    if ($RawUrl -match '^([^:]+://)([^:@/]+):([^@/]*)@(.+)$') {
        return "$($Matches[1])$($Matches[2]):***@$($Matches[4])"
    }
    if ($RawUrl -match '^([^:]+://)([^@/]+)@(.+)$') {
        return "$($Matches[1])***@$($Matches[3])"
    }
    return $RawUrl
}

function Get-DotEnvValue {
    param(
        [string]$EnvFilePath,
        [string]$Key
    )
    if (-not (Test-Path -LiteralPath $EnvFilePath)) {
        return $null
    }
    foreach ($rawLine in (Get-Content -LiteralPath $EnvFilePath -Encoding UTF8)) {
        $line = $rawLine.Trim()
        if ([string]::IsNullOrWhiteSpace($line) -or $line.StartsWith("#")) {
            continue
        }
        if ($line -match "^(?:export\s+)?$([regex]::Escape($Key))\s*=\s*(.*)$") {
            $val = $Matches[1].Trim()
            if (($val.StartsWith('"') -and $val.EndsWith('"') -and $val.Length -ge 2) -or
                ($val.StartsWith("'") -and $val.EndsWith("'") -and $val.Length -ge 2)) {
                $val = $val.Substring(1, $val.Length - 2)
            }
            return $val
        }
    }
    return $null
}

function Resolve-EffectiveDatabaseUrl {
    param(
        [string]$RepoRoot,
        [string]$ProcessDbUrl = $env:DATABASE_URL
    )
    $envFile = Join-Path $RepoRoot ".env"
    if (-not [string]::IsNullOrWhiteSpace($ProcessDbUrl)) {
        return $ProcessDbUrl.Trim()
    }
    if (-not (Test-Path -LiteralPath $envFile)) {
        throw "Configuration error: '.env' was not found at '$envFile' and DATABASE_URL is not set. Copy '.env.example' to '.env' and configure DATABASE_URL for your PostgreSQL server."
    }
    $fromFile = Get-DotEnvValue -EnvFilePath $envFile -Key "DATABASE_URL"
    if ([string]::IsNullOrWhiteSpace($fromFile)) {
        throw "Configuration error: DATABASE_URL is missing or blank in '$envFile'. Configure a PostgreSQL connection string in '.env'."
    }
    return $fromFile.Trim()
}

function Assert-PostgresDatabaseUrl {
    param([string]$DatabaseUrl)
    $lower = $DatabaseUrl.ToLowerInvariant()
    if ($lower.StartsWith("sqlite") -or $lower.Contains(":memory:")) {
        throw "Configuration error: SQLite and in-memory databases are not permitted for local server startup (configured: $(Format-RedactedDatabaseUrl $DatabaseUrl)). Set DATABASE_URL to a PostgreSQL instance."
    }
    if (-not ($lower.StartsWith("postgres://") -or $lower.StartsWith("postgresql://") -or $lower.StartsWith("postgresql+"))) {
        throw "Configuration error: DATABASE_URL must use a PostgreSQL scheme (configured: $(Format-RedactedDatabaseUrl $DatabaseUrl))."
    }
}

function Test-LocalPortOccupied {
    param([int]$Port)
    $tcpListeners = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
    foreach ($ep in $tcpListeners) {
        if ($ep.Port -eq $Port) {
            return $true
        }
    }
    return $false
}

function Get-PortOwnerSummary {
    param([int]$Port)
    try {
        $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
        if ($conns) {
            $ownerPids = $conns | Select-Object -ExpandProperty OwningProcess -Unique
            $parts = @()
            foreach ($ownerPid in $ownerPids) {
                $proc = Get-Process -Id $ownerPid -ErrorAction SilentlyContinue
                if ($proc) {
                    $parts += "PID $ownerPid ($($proc.ProcessName))"
                }
                else {
                    $parts += "PID $ownerPid"
                }
            }
            return ($parts -join ", ")
        }
    }
    catch {
        # Fallback if Get-NetTCPConnection is unavailable
    }
    return "unknown process"
}

function Assert-PortFree {
    param(
        [int]$Port,
        [string]$ServiceName
    )
    if (Test-LocalPortOccupied -Port $Port) {
        $owner = Get-PortOwnerSummary -Port $Port
        throw "Port $Port required by $ServiceName is already in use ($owner). Stop the existing process occupying port $Port and retry."
    }
}

function Stop-OwnedProcessTree {
    param(
        [System.Diagnostics.Process]$Process,
        [string]$Label
    )
    if ($null -eq $Process) {
        return
    }
    try {
        if ($Process.HasExited) {
            return
        }
        $targetPid = $Process.Id
        Write-Host "Stopping $Label (PID $targetPid)..." -ForegroundColor Yellow
        $taskkill = Get-Command "taskkill.exe" -ErrorAction SilentlyContinue
        if ($taskkill) {
            & $taskkill.Source /T /F /PID $targetPid *> $null
        }
        if (-not $Process.HasExited) {
            Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue
        }
        $Process.WaitForExit(3000) | Out-Null
    }
    catch {
        Write-Warning "Failed to cleanly stop $Label : $($_.Exception.Message)"
    }
}

function Invoke-CheckedCommand {
    param(
        [string]$FilePath,
        [string[]]$Arguments,
        [string]$StepLabel
    )
    # Prevent PowerShell 5.1 from treating native command stderr INFO logs as terminating errors when callers redirect streams
    $prevEap = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        & $FilePath @Arguments 2>&1 | ForEach-Object {
            if ($_ -is [System.Management.Automation.ErrorRecord]) {
                $_.Exception.Message
            }
            else {
                $_
            }
        }
        $code = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $prevEap
    }
    if ($code -ne 0) {
        throw "$StepLabel failed with exit code $code."
    }
}

function Wait-HttpEndpointReady {
    param(
        [string]$Url,
        [System.Diagnostics.Process]$Process,
        [string]$ServiceName,
        [int]$TimeoutSeconds = 30
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        if ($Process.HasExited) {
            throw "$ServiceName exited prematurely (exit code $($Process.ExitCode)) before becoming ready."
        }
        try {
            $resp = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
            if ($resp.StatusCode -ge 200 -and $resp.StatusCode -lt 400) {
                return
            }
        }
        catch {
            Start-Sleep -Milliseconds 400
        }
    }
    throw "$ServiceName did not become ready at $Url within ${TimeoutSeconds}s."
}

function Start-IndustriaLocal {
    param(
        [string]$RepoRoot,
        [int]$ApiPort = 8000,
        [int]$FrontendPort = 3000,
        [switch]$PreflightOnly
    )

    Set-Location -LiteralPath $RepoRoot

    $VenvPython = Join-Path $RepoRoot ".venv\Scripts\python.exe"
    $AlembicExe = Join-Path $RepoRoot ".venv\Scripts\alembic.exe"
    $FrontendDir = Join-Path $RepoRoot "frontend"
    $FrontendViteCmd = Join-Path $FrontendDir "node_modules\.bin\vite.cmd"
    $FrontendLockFile = Join-Path $FrontendDir "package-lock.json"

    Write-Host "[1/6] Checking local prerequisites and configuration..." -ForegroundColor Cyan

    if (-not (Test-Path -LiteralPath $VenvPython)) {
        throw "Python virtual environment not found at '$VenvPython'. Create it with 'python -m venv .venv' and install dependencies via '.venv\Scripts\python.exe -m pip install -r backend/requirements.txt'."
    }
    if (-not (Test-Path -LiteralPath $AlembicExe)) {
        throw "Alembic CLI not found at '$AlembicExe'. Install backend dependencies via '.venv\Scripts\python.exe -m pip install -r backend/requirements.txt'."
    }

    $nodeCmd = Get-Command "node.exe" -ErrorAction SilentlyContinue
    if (-not $nodeCmd) {
        throw "Node.js ('node.exe') was not found on PATH. Install Node.js 20+ before starting the frontend."
    }
    $npmCmd = Get-Command "npm.cmd" -ErrorAction SilentlyContinue
    if (-not $npmCmd) {
        throw "npm ('npm.cmd') was not found on PATH. Install Node.js 20+ before starting the frontend."
    }

    $effectiveDbUrl = Resolve-EffectiveDatabaseUrl -RepoRoot $RepoRoot -ProcessDbUrl $env:DATABASE_URL
    Assert-PostgresDatabaseUrl -DatabaseUrl $effectiveDbUrl
    Write-Host ("      PostgreSQL target: " + (Format-RedactedDatabaseUrl $effectiveDbUrl)) -ForegroundColor DarkGray

    if (-not (Test-Path -LiteralPath $FrontendViteCmd)) {
        Write-Host "[2/6] Installing missing frontend dependencies..." -ForegroundColor Cyan
        if (Test-Path -LiteralPath $FrontendLockFile) {
            Invoke-CheckedCommand -FilePath $npmCmd.Source -Arguments @("--prefix", $FrontendDir, "ci") -StepLabel "Frontend dependency install (npm ci)"
        }
        else {
            Invoke-CheckedCommand -FilePath $npmCmd.Source -Arguments @("--prefix", $FrontendDir, "install") -StepLabel "Frontend dependency install (npm install)"
        }
    }
    else {
        Write-Host "[2/6] Frontend dependencies verified." -ForegroundColor Cyan
    }

    Assert-PortFree -Port $ApiPort -ServiceName "FastAPI Backend"
    Assert-PortFree -Port $FrontendPort -ServiceName "Vite Frontend"

    $env:PYTHONPATH = $RepoRoot
    if ([string]::IsNullOrWhiteSpace($env:JOB_EXECUTION_MODE)) {
        $env:JOB_EXECUTION_MODE = "async"
    }

    Write-Host "[3/6] Verifying PostgreSQL connectivity..." -ForegroundColor Cyan
    try {
        Invoke-CheckedCommand -FilePath $VenvPython -Arguments @("-c", "from backend.app.database import check_database_connection; check_database_connection()") -StepLabel "PostgreSQL connectivity check"
    }
    catch {
        throw "PostgreSQL is unavailable or rejected the connection ($(Format-RedactedDatabaseUrl $effectiveDbUrl)). Ensure your PostgreSQL service is running and credentials in '.env' are valid. Details: $($_.Exception.Message)"
    }

    Write-Host "[4/6] Verifying production ML model artifacts..." -ForegroundColor Cyan
    Invoke-CheckedCommand -FilePath $VenvPython -Arguments @("-m", "ml.src.models.provision_artifacts") -StepLabel "ML model artifact provisioning"

    Write-Host "[5/6] Applying Alembic database migrations & seeding reference data..." -ForegroundColor Cyan
    Invoke-CheckedCommand -FilePath $AlembicExe -Arguments @("upgrade", "head") -StepLabel "Alembic upgrade head"
    Invoke-CheckedCommand -FilePath $AlembicExe -Arguments @("check") -StepLabel "Alembic schema verification"
    Invoke-CheckedCommand -FilePath $VenvPython -Arguments @("-m", "backend.app.seed") -StepLabel "Reference database seed"

    if ($PreflightOnly) {
        Write-Host "Preflight checks passed cleanly (PreflightOnly enabled; services not launched)." -ForegroundColor Green
        return
    }

    $env:RUN_MIGRATIONS_ON_STARTUP = "false"

    $apiProc = $null
    $workerProc = $null
    $viteProc = $null

    Write-Host "[6/6] Starting FastAPI Backend (port $ApiPort), Background Worker, and Vite Frontend (port $FrontendPort)..." -ForegroundColor Cyan

    try {
        $apiProc = Start-Process -FilePath $VenvPython `
            -ArgumentList @("-m", "uvicorn", "backend.app.main:app", "--host", "127.0.0.1", "--port", "$ApiPort") `
            -WorkingDirectory $RepoRoot `
            -PassThru -NoNewWindow

        Wait-HttpEndpointReady -Url "http://127.0.0.1:$ApiPort/health/ready" -Process $apiProc -ServiceName "FastAPI Backend" -TimeoutSeconds 30

        $workerProc = Start-Process -FilePath $VenvPython `
            -ArgumentList @("-m", "backend.app.worker") `
            -WorkingDirectory $RepoRoot `
            -PassThru -NoNewWindow

        Start-Sleep -Seconds 2
        if ($workerProc.HasExited) {
            throw "Background worker exited prematurely during startup (exit code $($workerProc.ExitCode))."
        }

        $viteEntry = Join-Path $FrontendDir "node_modules\vite\bin\vite.js"
        if (Test-Path -LiteralPath $viteEntry) {
            $viteProc = Start-Process -FilePath $nodeCmd.Source `
                -ArgumentList @("`"$viteEntry`"", "--port", "$FrontendPort") `
                -WorkingDirectory $FrontendDir `
                -PassThru -NoNewWindow
        }
        else {
            $viteProc = Start-Process -FilePath $npmCmd.Source `
                -ArgumentList @("--prefix", "`"$FrontendDir`"", "run", "dev", "--", "--port", "$FrontendPort") `
                -WorkingDirectory $RepoRoot `
                -PassThru -NoNewWindow
        }

        Wait-HttpEndpointReady -Url "http://localhost:$FrontendPort/" -Process $viteProc -ServiceName "Vite Frontend" -TimeoutSeconds 30

        Write-Host ""
        Write-Host "=====================================================" -ForegroundColor Green
        Write-Host "  INDUSTRIA AI is running locally!" -ForegroundColor Green
        Write-Host "  Frontend UI:  http://localhost:$FrontendPort" -ForegroundColor White
        Write-Host "  Backend API:  http://127.0.0.1:$ApiPort/docs" -ForegroundColor White
        Write-Host "  Health Probe: http://127.0.0.1:$ApiPort/health/ready" -ForegroundColor White
        Write-Host "  Worker PID:   $($workerProc.Id) (async queue mode)" -ForegroundColor White
        Write-Host "  Press Ctrl+C to stop all services cleanly." -ForegroundColor Yellow
        Write-Host "=====================================================" -ForegroundColor Green
        Write-Host ""

        while ($true) {
            if ($apiProc.HasExited) {
                throw "FastAPI Backend exited unexpectedly (exit code $($apiProc.ExitCode))."
            }
            if ($workerProc.HasExited) {
                throw "Background Worker exited unexpectedly (exit code $($workerProc.ExitCode))."
            }
            if ($viteProc.HasExited) {
                throw "Vite Frontend exited unexpectedly (exit code $($viteProc.ExitCode))."
            }
            Start-Sleep -Milliseconds 500
        }
    }
    finally {
        Write-Host "`nShutting down services started by start_local.ps1..." -ForegroundColor Yellow
        Stop-OwnedProcessTree -Process $viteProc -Label "Vite Frontend"
        Stop-OwnedProcessTree -Process $workerProc -Label "Background Worker"
        Stop-OwnedProcessTree -Process $apiProc -Label "FastAPI Backend"
        Write-Host "All script-managed services stopped." -ForegroundColor Green
    }
}

if (-not $SkipMain) {
    $ScriptRepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
    try {
        Start-IndustriaLocal -RepoRoot $ScriptRepoRoot -ApiPort $ApiPort -FrontendPort $FrontendPort -PreflightOnly:$PreflightOnly
    }
    catch {
        Write-Host ""
        Write-Host "[ERROR] $($_.Exception.Message)" -ForegroundColor Red
        exit 1
    }
}
