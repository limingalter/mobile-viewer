# Optional watchdog for mobile-viewer.
#
# Polls the gallery port every 30 seconds. If nothing is listening and no
# supervisor.js process exists, starts supervisor.js again in the background.
#
# It is independent from the interactive terminal and is meant to be launched
# from Windows Startup (shortcut to watchdog.vbs) or Task Scheduler.
# Logs go to <project>\data\watchdog.log.
#
# Stop it from Task Manager (powershell.exe) or by closing its scheduled task.

$ErrorActionPreference = 'SilentlyContinue'

$galleryDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$dataDir = if ($env:MOBILE_DATA_DIR) { $env:MOBILE_DATA_DIR } else { Join-Path $galleryDir 'data' }
$logFile = Join-Path $dataDir 'watchdog.log'
$port = if ($env:PORT) { [int]$env:PORT } else { 8787 }

if (-not (Test-Path $dataDir)) { New-Item -ItemType Directory -Force -Path $dataDir | Out-Null }

function Write-Log($msg) {
    try { Add-Content -Path $logFile -Value ("[" + (Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + "] " + $msg) -Encoding UTF8 } catch {}
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Write-Log 'node.exe not found on PATH; watchdog exits'
    exit 1
}
$node = $nodeCmd.Source

function Test-Port([int]$p) {
    return [bool](Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue)
}

function Test-Supervisor {
    return [bool](Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -like '*supervisor.js*' })
}

# Single-instance guard: ignore a duplicate launch (Startup + manual start).
$others = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
    $_.ProcessId -ne $PID -and $_.Name -match '^(powershell|pwsh)\.exe$' -and $_.CommandLine -match 'watchdog\.ps1'
}
if ($others) {
    Write-Log ("watchdog duplicate start ignored (pid $PID, existing: " + (($others | ForEach-Object { $_.ProcessId }) -join ',') + ")")
    exit 0
}

Write-Log "watchdog started (pid $PID, port $port)"
while ($true) {
    if (-not (Test-Port $port) -and -not (Test-Supervisor)) {
        Write-Log "gallery service down -> starting supervisor.js"
        Start-Process -FilePath $node -ArgumentList 'supervisor.js' -WorkingDirectory $galleryDir -WindowStyle Hidden
        for ($i = 0; $i -lt 12; $i++) {
            Start-Sleep -Milliseconds 500
            if (Test-Port $port) { break }
        }
        if (Test-Port $port) { Write-Log 'gallery service up' } else { Write-Log 'gallery service STILL DOWN after 6s' }
    }
    Start-Sleep -Seconds 30
}
