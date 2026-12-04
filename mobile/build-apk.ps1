#requires -Version 5.1
[CmdletBinding()]
param(
    [string]$JdkPath = $env:JAVA_HOME,
    [string]$AndroidSdk = $(if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { $env:ANDROID_SDK_ROOT }),
    [string]$KeystorePath,
    [string]$KeyAlias = 'dayflow',
    [switch]$IncludeScheduleSeed
)

$ErrorActionPreference = 'Stop'
if (Get-Variable -Name PSNativeCommandUseErrorActionPreference -ErrorAction SilentlyContinue) {
    $PSNativeCommandUseErrorActionPreference = $false
}
if (-not $JdkPath -or -not $AndroidSdk) {
    throw 'Supply -JdkPath and -AndroidSdk or set JAVA_HOME and ANDROID_HOME.'
}

$WebRoot = Split-Path $PSScriptRoot -Parent
. (Join-Path $WebRoot 'tools\build-common.ps1')
$workspaceDrive = $null
# aapt2 and zipalign on Windows need an ASCII path to a Unicode checkout.
if ($WebRoot -match '[^\x00-\x7f]') {
    $workspaceDrive = New-DayflowBuildDrive $WebRoot
    $WebRoot = "$workspaceDrive\"
}
try {
    $Project = Join-Path $WebRoot 'mobile'
    $Version = Get-DayflowVersion $WebRoot
    $AndroidDir = Join-Path $Project 'android'
    $BuildDir = Join-Path $Project '.build'
    $Stage = Join-Path $BuildDir 'stage'
    $AssetsDir = Join-Path $Stage 'assets\www'
    $ApkDir = Join-Path $Project 'apk'
    $BuildTools = Join-Path $AndroidSdk 'build-tools\34.0.0'
    $AndroidJar = Join-Path $AndroidSdk 'platforms\android-34\android.jar'
    $Aapt2 = Join-Path $BuildTools 'aapt2.exe'
    $D8 = Join-Path $BuildTools 'd8.bat'
    $ZipAlign = Join-Path $BuildTools 'zipalign.exe'
    $ApkSigner = Join-Path $BuildTools 'apksigner.bat'
    $Javac = Join-Path $JdkPath 'bin\javac.exe'
    $Jar = Join-Path $JdkPath 'bin\jar.exe'
    $Keytool = Join-Path $JdkPath 'bin\keytool.exe'
    $OutputApk = Join-Path $ApkDir "Dayflow-$($Version.appVersion).apk"

    foreach ($required in @($Javac, $Jar, $Keytool, $Aapt2, $D8, $ZipAlign, $ApkSigner, $AndroidJar)) {
        if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
            throw "Missing build tool: $required. Use a JDK 17+ and Android SDK Platform/Build Tools 34."
        }
    }

    $BuildingWithDevKey = -not $KeystorePath
    if ($BuildingWithDevKey) {
        $KeystorePath = Join-Path $BuildDir 'signing\dayflow-dev.jks'
    } elseif (-not (Test-Path -LiteralPath $KeystorePath -PathType Leaf) -or -not $env:DAYFLOW_KEYSTORE_PASSWORD) {
        throw 'Supply an existing -KeystorePath and set DAYFLOW_KEYSTORE_PASSWORD.'
    }

    $originalJavaHome = $env:JAVA_HOME
    $originalStorePass = $env:DAYFLOW_KEYSTORE_PASSWORD
    $originalKeyPass = $env:DAYFLOW_KEY_PASSWORD
    try {
        $env:JAVA_HOME = $JdkPath
        if ($BuildingWithDevKey) {
            $env:DAYFLOW_KEYSTORE_PASSWORD = 'dayflow-local-dev'
            $env:DAYFLOW_KEY_PASSWORD = $env:DAYFLOW_KEYSTORE_PASSWORD
        } elseif (-not $env:DAYFLOW_KEY_PASSWORD) {
            $env:DAYFLOW_KEY_PASSWORD = $env:DAYFLOW_KEYSTORE_PASSWORD
        }

        Remove-DayflowBuildDirectory $Project $Stage
        New-Item -ItemType Directory -Force -Path $AssetsDir, $ApkDir, (Join-Path $Stage 'gen'),
            (Join-Path $Stage 'classes'), (Join-Path $Stage 'dex') | Out-Null
        Copy-Item -LiteralPath (Join-Path $WebRoot 'index.html'), (Join-Path $WebRoot 'manifest.webmanifest') -Destination $AssetsDir
        Copy-Item -LiteralPath (Join-Path $WebRoot 'assets') -Destination $AssetsDir -Recurse
        foreach ($screenshot in (Get-Content -LiteralPath (Join-Path $WebRoot 'manifest.webmanifest') -Raw -Encoding UTF8 | ConvertFrom-Json).screenshots) {
            $destination = Join-Path $AssetsDir $screenshot.src
            New-Item -ItemType Directory -Force -Path (Split-Path $destination -Parent) | Out-Null
            Copy-Item -LiteralPath (Join-Path $WebRoot $screenshot.src) -Destination $destination
        }
        Write-DayflowVersionScript (Join-Path $AssetsDir 'assets\js') $Version

        if ($IncludeScheduleSeed) {
            $seed = Join-Path $Project 'schedule-seed.js'
            if (-not (Test-Path -LiteralPath $seed -PathType Leaf)) { throw 'Generate mobile/schedule-seed.js before using -IncludeScheduleSeed.' }
            Copy-Item -LiteralPath $seed -Destination (Join-Path $AssetsDir 'assets\schedule-seed.js')
            $indexPath = Join-Path $AssetsDir 'index.html'
            $html = [IO.File]::ReadAllText($indexPath)
            $anchor = '<script defer src="assets/js/store.js"></script>'
            if (-not $html.Contains($anchor)) { throw 'App startup script was not found.' }
            $html = $html.Replace($anchor, '<script defer src="assets/schedule-seed.js"></script>' + [Environment]::NewLine + '  ' + $anchor)
            [IO.File]::WriteAllText($indexPath, $html, [Text.UTF8Encoding]::new($false))
        }

        & $Aapt2 compile --dir (Join-Path $AndroidDir 'res') -o (Join-Path $Stage 'compiled.zip')
        if ($LASTEXITCODE -ne 0) { throw 'aapt2 compile failed' }

        $unsigned = Join-Path $Stage 'app-unsigned.apk'
        $aligned = Join-Path $Stage 'app-aligned.apk'
        & $Aapt2 link -o $unsigned -I $AndroidJar --manifest (Join-Path $AndroidDir 'AndroidManifest.xml') `
            -R (Join-Path $Stage 'compiled.zip') --java (Join-Path $Stage 'gen') `
            --auto-add-overlay --version-code $Version.androidVersionCode --version-name $Version.appVersion
        if ($LASTEXITCODE -ne 0) { throw 'aapt2 link failed' }

        $sources = Get-ChildItem -LiteralPath (Join-Path $AndroidDir 'src'), (Join-Path $Stage 'gen') -Recurse -Filter '*.java' |
            ForEach-Object { $_.FullName }
        & $Javac -encoding UTF-8 -source 8 -target 8 -parameters -Xlint:-options -classpath $AndroidJar -d (Join-Path $Stage 'classes') @sources
        if ($LASTEXITCODE -ne 0) { throw 'javac failed' }

        $classes = Get-ChildItem -LiteralPath (Join-Path $Stage 'classes') -Recurse -Filter '*.class' | ForEach-Object { $_.FullName }
        & $D8 --release --min-api 29 --lib $AndroidJar --output (Join-Path $Stage 'dex') @classes
        if ($LASTEXITCODE -ne 0) { throw 'd8 failed' }
        & $Jar --update --file $unsigned -C $Stage assets -C (Join-Path $Stage 'dex') classes.dex
        if ($LASTEXITCODE -ne 0) { throw 'jar update failed' }
        & $ZipAlign -p -f 4 $unsigned $aligned
        if ($LASTEXITCODE -ne 0) { throw 'zipalign failed' }

        if ($BuildingWithDevKey -and -not (Test-Path -LiteralPath $KeystorePath)) {
            New-Item -ItemType Directory -Force -Path (Split-Path $KeystorePath -Parent) | Out-Null
            & $Keytool -genkeypair -keystore $KeystorePath -storetype JKS -alias $KeyAlias -keyalg RSA -keysize 2048 `
                -validity 3650 -storepass:env DAYFLOW_KEYSTORE_PASSWORD -keypass:env DAYFLOW_KEY_PASSWORD -dname 'CN=Dayflow Local Development'
            if ($LASTEXITCODE -ne 0) { throw 'keytool failed' }
        }

        $signed = Join-Path $Stage 'app-signed.apk'
        & $ApkSigner sign --ks $KeystorePath --ks-key-alias $KeyAlias --ks-pass env:DAYFLOW_KEYSTORE_PASSWORD `
            --key-pass env:DAYFLOW_KEY_PASSWORD --v4-signing-enabled false --out $signed $aligned
        if ($LASTEXITCODE -ne 0) { throw 'apksigner sign failed' }
        & $ApkSigner verify --verbose --print-certs $signed
        if ($LASTEXITCODE -ne 0) { throw 'APK signature verification failed' }
        Copy-Item -LiteralPath $signed -Destination $OutputApk -Force
        $hash = (Get-FileHash -LiteralPath $OutputApk -Algorithm SHA256).Hash.ToLowerInvariant()
        [IO.File]::WriteAllText((Join-Path $ApkDir 'SHA256SUMS.txt'),
            "$hash  $([IO.Path]::GetFileName($OutputApk))`n", [Text.Encoding]::ASCII)
        Get-Item -LiteralPath $OutputApk | Select-Object Name, Length
    } finally {
        $env:JAVA_HOME = $originalJavaHome
        $env:DAYFLOW_KEYSTORE_PASSWORD = $originalStorePass
        $env:DAYFLOW_KEY_PASSWORD = $originalKeyPass
    }
} finally {
    if ($workspaceDrive) { & subst.exe $workspaceDrive /D }
}
