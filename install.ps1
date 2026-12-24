<#
.SYNOPSIS
    One-step setup for mobile-viewer on Windows.

.DESCRIPTION
    1. Checks that Node.js 20+ is installed.
    2. Creates the media folders: <Root>\picture, video, document.
    3. Persists MOBILE_ROOT (user environment variable) to point at <Root>.
    4. Optionally registers background launch at logon (Startup shortcut to
       start-hidden.vbs).

    It does NOT copy or delete any media. Your existing files stay where they are.
    If you later move the media folder, rerun:  .\install.ps1 -Root "D:\some\where"

.PARAMETER Root
    Media root directory. Default: <USERPROFILE>\mobile

.PARAMETER AutoStart
    Also start the service silently at logon (current user only, via a Startup
    folder shortcut). Can be undone by deleting "Mobile Gallery Service.lnk"
    from the Startup folder.

.EXAMPLE
    .\install.ps1
    .\install.ps1 -Root "D:\Media\Gallery" -AutoStart
#>
[CmdletBinding()]
param(
    [string]$Root = '',
    [switch]$AutoStart
)

$ErrorActionPreference = 'Stop'
$projectDir = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Test-Path (Join-Path $projectDir 'server.js'))) {
    Write-Host 'server.js not found next to install.ps1. Run the script from a complete repository checkout.' -ForegroundColor Red
    exit 1
}

# --- 1. Node.js -----------------------------------------------------------
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    Write-Host ''
    Write-Host '  Node.js was not found on PATH.' -ForegroundColor Red
    Write-Host '  Install Node.js 20 LTS or newer from https://nodejs.org/ and run install.ps1 again.'
    Write-Host ''
    exit 1
}
$nodeVersion = (& node -v).Trim()
$majorText = $nodeVersion.TrimStart('v').Split('.')[0]
$major = 0
[void][int]::TryParse($majorText, [ref]$major)
if ($major -lt 20) {
    Write-Host "  Node.js $nodeVersion is too old; need 20 or newer." -ForegroundColor Red
    exit 1
}
Write-Host "[ok] Node.js $nodeVersion"

# --- 2. Media folders -----------------------------------------------------
if ([string]::IsNullOrWhiteSpace($Root)) {
    $Root = Join-Path $HOME 'mobile'
}
$Root = [System.IO.Path]::GetFullPath($Root)
foreach ($sub in @('picture', 'video', 'document')) {
    New-Item -ItemType Directory -Force -Path (Join-Path $Root $sub) | Out-Null
}
New-Item -ItemType Directory -Force -Path (Join-Path $projectDir 'data') | Out-Null

# --- 3. Persist media root (user-level env var) ---------------------------
[Environment]::SetEnvironmentVariable('MOBILE_ROOT', $Root, 'User')
$env:MOBILE_ROOT = $Root
Write-Host "[ok] media root: $Root"
Write-Host "     (MOBILE_ROOT saved for the current user; reopen your terminal for new windows)"

# --- 4. Optional auto start ------------------------------------------------
if ($AutoStart) {
    $startup = [Environment]::GetFolderPath('Startup')
    $shortcutPath = Join-Path $startup 'Mobile Gallery Service.lnk'
    $wsh = New-Object -ComObject WScript.Shell
    $sc = $wsh.CreateShortcut($shortcutPath)
    $sc.TargetPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
    $sc.Arguments = '"' + (Join-Path $projectDir 'start-hidden.vbs') + '"'
    $sc.WorkingDirectory = $projectDir
    $sc.Description = 'Start mobile-viewer in the background at logon'
    $sc.WindowStyle = 1
    $sc.Save()
    Write-Host "[ok] auto-start shortcut: $shortcutPath"
} else {
    Write-Host '[i] auto-start not enabled. Re-run with -AutoStart to add it.'
}

# --- Done ------------------------------------------------------------------
Write-Host ''
Write-Host 'Setup complete.' -ForegroundColor Green
Write-Host "  1. Put photos / videos / documents into the folders under: $Root"
Write-Host '  2. Start the service:  .\start.bat   (foreground)   or   wscript start-hidden.vbs   (background)'
Write-Host '  3. Open http://<computer-ip>:8787/ on your phone, or install android\mobile-gallery.apk.'
Write-Host '     On first launch the app cannot connect; enter your server URL on the error page.'
Write-Host '  NOTE: there is no login. Use it only on a trusted LAN or a private overlay network (e.g. Tailscale).'
