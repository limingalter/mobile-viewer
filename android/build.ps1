<#
.SYNOPSIS
    Build the Mobile Gallery Android shell APK without Gradle.

.DESCRIPTION
    Pipeline:  aapt2 compile -> aapt2 link -> javac -> d8 -> dex into APK ->
               zipalign -> apksigner

    Requirements:
      * JDK 17 (javac, keytool)              -> -JdkDir or $env:JAVA_HOME
      * Android SDK Platform 35 (android.jar) -> -SdkDir or $env:ANDROID_HOME / $env:ANDROID_SDK_ROOT
      * Android SDK Build-Tools (aapt2, d8, zipalign, apksigner) in $SdkDir\build-tools
      * No Gradle, no Android Studio project needed.

    Signing:
      On first run a fresh local keystore is generated at
        android\build\mobile-gallery.keystore
      with a random password saved next to it in
        android\build\keystore.properties
      Both are git-ignored. KEEP THEM if you plan to ship updates to the same
      installed app (same package + same signing key). Losing them means users
      must uninstall the old app before installing a newly signed build.
      To sign with your own release key instead, pass -KeystorePath and -StorePassword
      (optionally -KeyAlias).

.PARAMETER ServerUrl
    Optional default server URL baked into this build, e.g. http://100.x.y.z:8787/
    When omitted, the app starts with the placeholder http://127.0.0.1:8787/, fails
    to connect, and shows an inline error page where the user can enter any URL.

.EXAMPLE
    $env:JAVA_HOME = 'C:\Program Files\Eclipse Adoptium\jdk-17'
    $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
    .\build.ps1

.EXAMPLE
    .\build.ps1 -SdkDir 'D:\android\sdk' -JdkDir 'D:\android\jdk' -ServerUrl 'http://100.64.0.10:8787/'
#>
[CmdletBinding()]
param(
    [string]$SdkDir = '',
    [string]$JdkDir = '',
    [string]$ServerUrl = '',
    [string]$KeystorePath = '',
    [string]$StorePassword = '',
    [string]$KeyAlias = 'mobile-gallery'
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$PROJ = $PSScriptRoot
$REPO = Split-Path -Parent $PROJ
$APK  = Join-Path $PROJ 'mobile-gallery.apk'
$BUILD = Join-Path $PROJ 'build'
$OUT   = Join-Path $BUILD 'out'
$LOG   = Join-Path $OUT 'build.log'

function Step([string]$title) { Write-Host "== $title ==" -ForegroundColor Cyan }
function Fail([string]$title) {
    Write-Host "!! $title (exit $LASTEXITCODE)" -ForegroundColor Red
    if (Test-Path $LOG) { Get-Content $LOG -Tail 30 | ForEach-Object { Write-Host "   $_" } }
    exit 1
}

if (-not (Test-Path (Join-Path $REPO 'server.js'))) {
    Write-Host "Run build.ps1 from a complete repository checkout (expected $REPO\server.js)." -ForegroundColor Red
    exit 1
}

# --- Resolve Android SDK ---------------------------------------------------
if (-not $SdkDir) {
    if ($env:ANDROID_HOME) { $SdkDir = $env:ANDROID_HOME }
    elseif ($env:ANDROID_SDK_ROOT) { $SdkDir = $env:ANDROID_SDK_ROOT }
    elseif ($env:LOCALAPPDATA -and (Test-Path (Join-Path $env:LOCALAPPDATA 'Android\Sdk'))) { $SdkDir = Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
}
if (-not $SdkDir -or -not (Test-Path $SdkDir)) {
    Write-Host ''
    Write-Host '  Android SDK not found.' -ForegroundColor Red
    Write-Host '  Install Android SDK (Platform 35 + Build-Tools) then either:'
    Write-Host '    - set ANDROID_HOME, or'
    Write-Host '    - pass -SdkDir "C:\path\to\Android\Sdk"'
    Write-Host '  Without the SDK you can still use the prebuilt android\mobile-gallery.apk.'
    Write-Host ''
    exit 1
}
$SdkDir = [System.IO.Path]::GetFullPath($SdkDir)

$bt = Get-ChildItem -LiteralPath (Join-Path $SdkDir 'build-tools') -Directory -ErrorAction SilentlyContinue |
    Where-Object { Test-Path (Join-Path $_.FullName 'aapt2.exe') } |
    Sort-Object Name -Descending | Select-Object -First 1
if (-not $bt) {
    Write-Host "  No usable build-tools found under $SdkDir\build-tools (need aapt2, d8, zipalign, apksigner)." -ForegroundColor Red
    exit 1
}
$BT = $bt.FullName

$platformDir = Join-Path $SdkDir 'platforms\android-35'
if (-not (Test-Path (Join-Path $platformDir 'android.jar'))) {
    $alt = Get-ChildItem -LiteralPath (Join-Path $SdkDir 'platforms') -Directory -ErrorAction SilentlyContinue |
        Where-Object { Test-Path (Join-Path $_.FullName 'android.jar') } | Sort-Object Name -Descending | Select-Object -First 1
    if (-not $alt) { Write-Host "  android.jar not found under $SdkDir\platforms. Install Android SDK Platform 35." -ForegroundColor Red; exit 1 }
    $platformDir = $alt.FullName
}
$JAR = Join-Path $platformDir 'android.jar'

# --- Resolve JDK -----------------------------------------------------------
if (-not $JdkDir -and $env:JAVA_HOME) { $JdkDir = $env:JAVA_HOME }
if (-not $JdkDir) {
    $javacCmd = Get-Command javac.exe -ErrorAction SilentlyContinue
    if ($javacCmd) { $JdkDir = Split-Path -Parent (Split-Path -Parent $javacCmd.Source) }
}
if (-not $JdkDir -or -not (Test-Path (Join-Path $JdkDir 'bin\javac.exe'))) {
    Write-Host ''
    Write-Host '  JDK not found (need JDK 17 with bin\javac.exe and bin\keytool.exe).' -ForegroundColor Red
    Write-Host '  Set JAVA_HOME or pass -JdkDir "C:\path\to\jdk-17".'
    Write-Host '  Without the JDK you can still use the prebuilt android\mobile-gallery.apk.'
    Write-Host ''
    exit 1
}
$JdkDir = [System.IO.Path]::GetFullPath($JdkDir)
$JAVAC = Join-Path $JdkDir 'bin\javac.exe'
$env:JAVA_HOME = $JdkDir
$env:PATH = "$JdkDir\bin;$env:PATH"

if (-not (Test-Path (Join-Path $BT 'd8.bat')) -or -not (Test-Path (Join-Path $BT 'apksigner.bat')) -or -not (Test-Path (Join-Path $BT 'zipalign.exe'))) {
    Write-Host "  Build-tools at $BT are incomplete (need aapt2, d8, zipalign, apksigner)." -ForegroundColor Red
    exit 1
}

# --- Prepare output dirs (keystore lives in $BUILD, outside $OUT) ----------
New-Item -ItemType Directory -Force -Path $BUILD | Out-Null
Remove-Item -LiteralPath $OUT -Recurse -Force -ErrorAction SilentlyContinue
foreach ($d in @('compiled', 'classes', 'dex')) { New-Item -ItemType Directory -Force -Path (Join-Path $OUT $d) | Out-Null }

Write-Host "SDK  : $SdkDir"
Write-Host "BT   : $BT"
Write-Host "JDK  : $JdkDir"
Write-Host "JAR  : $JAR"
Write-Host ''

# --- 1/6 aapt2 compile -----------------------------------------------------
Step '1/6 aapt2 compile'
& (Join-Path $BT 'aapt2.exe') compile --dir (Join-Path $PROJ 'res') -o (Join-Path $OUT 'compiled\res.zip') *> $LOG
if ($LASTEXITCODE -ne 0) { Fail 'aapt2 compile' }

# --- 2/6 aapt2 link --------------------------------------------------------
Step '2/6 aapt2 link'
& (Join-Path $BT 'aapt2.exe') link -o (Join-Path $OUT 'base.apk') -I $JAR --manifest (Join-Path $PROJ 'AndroidManifest.xml') -R (Join-Path $OUT 'compiled\res.zip') --auto-add-overlay *> $LOG
if ($LASTEXITCODE -ne 0) { Fail 'aapt2 link' }

# --- 3/6 javac -------------------------------------------------------------
Step '3/6 javac'
$SRC = Join-Path $PROJ 'src'
if ($ServerUrl) {
    if ($ServerUrl -notmatch '^https?://[^\s"<>]+$') {
        Write-Host "  -ServerUrl must be an http(s) URL without spaces or quotes: $ServerUrl" -ForegroundColor Red
        exit 1
    }
    $genSrc = Join-Path $OUT 'src'
    New-Item -ItemType Directory -Force -Path $genSrc | Out-Null
    Copy-Item -Path (Join-Path $SRC '*') -Destination $genSrc -Recurse -Force
    $SRC = $genSrc
    $mainJava = Join-Path $genSrc 'com\fishpool\mobilegallery\MainActivity.java'
    $text = [System.IO.File]::ReadAllText($mainJava, [System.Text.Encoding]::UTF8)
    $pattern = 'private static final String DEFAULT_URL = "[^"]*";'
    if (-not [System.Text.RegularExpressions.Regex]::IsMatch($text, $pattern)) {
        Write-Host '  Could not find DEFAULT_URL in MainActivity.java; cannot bake -ServerUrl.' -ForegroundColor Red
        exit 1
    }
    $escaped = $ServerUrl.Replace('$', '$$')
    $replacement = 'private static final String DEFAULT_URL = "' + $escaped + '";'
    $text = [System.Text.RegularExpressions.Regex]::Replace($text, $pattern, $replacement)
    [System.IO.File]::WriteAllText($mainJava, $text, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "   baked default server URL: $ServerUrl"
}
$sources = (Get-ChildItem -LiteralPath $SRC -Recurse -Filter '*.java' | ForEach-Object { $_.FullName }) -join ' '
cmd.exe /c "`"$JAVAC`" -source 8 -target 8 -encoding UTF-8 -nowarn -classpath `"$JAR`" -d `"$OUT\classes`" $sources > `"$LOG`" 2>&1"
if ($LASTEXITCODE -ne 0) { Fail 'javac' }

# --- 4/6 d8 ----------------------------------------------------------------
Step '4/6 d8'
$classes = (Get-ChildItem -LiteralPath (Join-Path $OUT 'classes') -Recurse -Filter '*.class' | ForEach-Object { $_.FullName }) -join ' '
cmd.exe /c "`"$BT\d8.bat`" --lib `"$JAR`" --min-api 26 --output `"$OUT\dex`" $classes > `"$LOG`" 2>&1"
if (-not (Test-Path (Join-Path $OUT 'dex\classes.dex'))) { Fail 'd8' }

# --- 5/6 dex + zipalign ----------------------------------------------------
Step '5/6 dex + zipalign'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipPath = Join-Path $OUT 'base.apk'
$zip = [System.IO.Compression.ZipFile]::Open($zipPath, 'Update')
try {
    if ($zip.GetEntry('classes.dex')) { $zip.GetEntry('classes.dex').Delete() }
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $OUT 'dex\classes.dex'), 'classes.dex') | Out-Null
} finally {
    $zip.Dispose()
}
& (Join-Path $BT 'zipalign.exe') -f 4 $zipPath (Join-Path $OUT 'aligned.apk') *> $LOG
if ($LASTEXITCODE -ne 0) { Fail 'zipalign' }

# --- 6/6 sign --------------------------------------------------------------
Step '6/6 sign'
$KEYTOOL = Join-Path $JdkDir 'bin\keytool.exe'
if ($KeystorePath) {
    # User supplied release key.
    if (-not (Test-Path $KeystorePath)) { Write-Host "  Keystore not found: $KeystorePath" -ForegroundColor Red; exit 1 }
    if (-not $StorePassword) { Write-Host '  -StorePassword is required with -KeystorePath.' -ForegroundColor Red; exit 1 }
    $KS = [System.IO.Path]::GetFullPath($KeystorePath)
    $storePass = $StorePassword
    $keyPass = $StorePassword
    $alias = if ($KeyAlias) { $KeyAlias } else { 'mobile-gallery' }
    Write-Host "   signing with supplied keystore: $KS"
} else {
    $KS = Join-Path $BUILD 'mobile-gallery.keystore'
    $propsFile = Join-Path $BUILD 'keystore.properties'
    $hasKey = Test-Path $KS
    $hasProps = Test-Path $propsFile
    if ($hasKey -and $hasProps) {
        $props = @{}
        foreach ($line in Get-Content -LiteralPath $propsFile -Encoding UTF8) {
            if (-not $line) { continue }
            $i = $line.IndexOf('=')
            if ($i -gt 0) { $props[$line.Substring(0, $i)] = $line.Substring($i + 1) }
        }
        $alias = $props['alias']
        $storePass = $props['storePassword']
        $keyPass = $props['keyPassword']
        if (-not $alias -or -not $storePass) { Write-Host "  Cannot read $propsFile (alias/storePassword missing)." -ForegroundColor Red; exit 1 }
        if (-not $keyPass) { $keyPass = $storePass }
        Write-Host "   reusing local signing key: $KS"
    } elseif (-not $hasKey -and -not $hasProps) {
        $alias = 'mobile-gallery'
        $bytes = New-Object byte[] 24
        $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
        $rng.GetBytes($bytes)
        $storePass = [Convert]::ToBase64String($bytes).Replace('/', '_').Replace('+', '-').TrimEnd('=')
        $keyPass = $storePass
        cmd.exe /c "`"$KEYTOOL`" -genkeypair -keystore `"$KS`" -alias `"$alias`" -keyalg RSA -keysize 2048 -validity 10000 -storetype PKCS12 -storepass `"$storePass`" -keypass `"$keyPass`" -dname `"CN=Mobile Gallery, OU=Mobile, O=Mobile Gallery, C=CN`" > `"$LOG`" 2>&1"
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path $KS)) { Fail 'keytool generate keystore' }
        $lines = @("alias=$alias", "storePassword=$storePass", "keyPassword=$keyPass")
        [System.IO.File]::WriteAllLines($propsFile, $lines, (New-Object System.Text.UTF8Encoding($false)))
        Write-Host "   generated new local signing key: $KS"
        Write-Host "   password saved to: $propsFile"
        Write-Host '   KEEP BOTH FILES (they are git-ignored) to sign future updates for this package.'
    } else {
        Write-Host "  Inconsistent signing state: only one of $KS / $propsFile exists." -ForegroundColor Red
        Write-Host '  Restore both from backup, or delete both to let the script generate a new key.' -ForegroundColor Yellow
        exit 1
    }
}

$signed = Join-Path $OUT 'signed.apk'
cmd.exe /c "`"$BT\apksigner.bat`" sign --ks `"$KS`" --ks-key-alias `"$alias`" --ks-pass `"pass:$storePass`" --key-pass `"pass:$keyPass`" --out `"$signed`" `"$OUT\aligned.apk`" > `"$LOG`" 2>&1"
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $signed)) { Fail 'apksigner sign' }

$verifyOut = cmd.exe /c "`"$BT\apksigner.bat`" verify --print-certs `"$signed`" 2>&1"
$verifyCode = $LASTEXITCODE
$verifyOut | Select-Object -First 5 | ForEach-Object { Write-Host "   $_" }
if ($verifyCode -ne 0) { Write-Host '!! apksigner verify failed' -ForegroundColor Red; exit 1 }

Copy-Item -LiteralPath $signed -Destination $APK -Force

Write-Host ''
Write-Host '== BUILD OK ==' -ForegroundColor Green
$apkInfo = Get-Item -LiteralPath $APK
Write-Host ("   APK: " + $apkInfo.FullName)
Write-Host ("   size: " + [math]::Round($apkInfo.Length / 1KB, 1) + " KB")
$badgeOut = cmd.exe /c "`"$BT\aapt2.exe`" dump badging `"$APK`" 2>&1"
$badgeOut | Select-Object -First 3 | ForEach-Object { Write-Host "   $_" }
Write-Host ''
Write-Host '   Install:  adb install -r android\mobile-gallery.apk'
Write-Host '   Or copy the APK to the phone and open it (allow install from unknown sources).'
