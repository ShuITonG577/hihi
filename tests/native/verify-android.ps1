#requires -Version 5.1
param(
    [string]$AndroidSdk = $env:ANDROID_HOME,
    [string]$JdkPath = $env:JAVA_HOME
)
$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
. (Join-Path $root 'tools\build-common.ps1')
if (-not $AndroidSdk -or -not $JdkPath) { throw 'Supply -AndroidSdk and -JdkPath.' }
$version = Get-DayflowVersion $root
$drive = $null
if ($root -match '[^\x00-\x7f]') { $drive = New-DayflowBuildDrive $root; $root = "$drive\" }
$originalJavaHome = $env:JAVA_HOME
try {
    $env:JAVA_HOME = $JdkPath
    $build = Join-Path $root 'mobile\.build\checks'
    New-Item -ItemType Directory -Force -Path $build | Out-Null
    $classes = Join-Path $root 'mobile\android\src\com\dayflow\app\DayflowPolicy.java'
    $checks = Join-Path $root 'tests\native\AndroidPolicyCheck.java'
    & (Join-Path $JdkPath 'bin\javac.exe') -encoding UTF-8 -d $build $classes $checks
    if ($LASTEXITCODE -ne 0) { throw 'Java acceptance harness did not compile.' }
    & (Join-Path $JdkPath 'bin\java.exe') -cp $build com.dayflow.app.AndroidPolicyCheck
    if ($LASTEXITCODE -ne 0) { throw 'Java acceptance harness failed.' }

    $tools = Join-Path $AndroidSdk 'build-tools\34.0.0'
    $apk = Join-Path $root "mobile\apk\Dayflow-$($version.appVersion).apk"
    & (Join-Path $tools 'apksigner.bat') verify --verbose -Werr $apk
    if ($LASTEXITCODE -ne 0) { throw 'APK failed signature verification.' }
    & (Join-Path $tools 'zipalign.exe') -c -p 4 $apk
    if ($LASTEXITCODE -ne 0) { throw 'APK failed zipalign verification.' }
    $manifest = (& (Join-Path $tools 'aapt2.exe') dump badging $apk) -join [Environment]::NewLine
    if ($LASTEXITCODE -ne 0 -or $manifest -notmatch "versionCode='$($version.androidVersionCode)'" -or
        $manifest -notmatch "versionName='$([regex]::Escape($version.appVersion))'" -or
        $manifest -notmatch "sdkVersion:'29'" -or $manifest -notmatch "targetSdkVersion:'34'") {
        throw 'APK manifest versions differ from the source.'
    }
    $xml = (& (Join-Path $tools 'aapt2.exe') dump xmltree --file AndroidManifest.xml $apk) -join [Environment]::NewLine
    if ($LASTEXITCODE -ne 0 -or $xml -notmatch 'allowBackup\([^)]*\)=false' -or
        $xml -notmatch 'enableOnBackInvokedCallback\([^)]*\)=true') {
        throw 'The APK did not disable Android backups or enable modern back handling.'
    }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $bundle = [IO.Compression.ZipFile]::OpenRead($apk)
    try {
        foreach ($entry in 'classes.dex', 'assets/www/index.html', 'assets/www/assets/js/main.js') {
            if (-not $bundle.GetEntry($entry)) { throw "Missing APK content: $entry" }
        }
        if ($bundle.Entries | Where-Object { $_.FullName -match 'schedule-seed|schedule_cells|\.jks$' }) {
            throw 'The default APK contains private data or keys.'
        }
    } finally { $bundle.Dispose() }
    Write-Output 'PASS APK version, API levels, zip alignment and privacy inventory'
} finally {
    $env:JAVA_HOME = $originalJavaHome
    if ($drive) { & subst.exe $drive /D }
}
