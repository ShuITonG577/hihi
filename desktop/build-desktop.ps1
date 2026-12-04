#requires -Version 5.1
[CmdletBinding()]
param(
    [switch]$SkipDownload,
    [switch]$NoRootCopy
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$DesktopDir = $PSScriptRoot
$RootDir = Split-Path $DesktopDir -Parent
. (Join-Path $RootDir 'tools\build-common.ps1')
$Version = Get-DayflowVersion $RootDir
$BuildDir = Join-Path $DesktopDir '.build'
$CacheDir = Join-Path $BuildDir 'cache'
$StageDir = Join-Path $BuildDir 'app'
$ExtractDir = Join-Path $BuildDir 'verified-runtime'
$DistDir = Join-Path $DesktopDir 'dist'
$Csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$WebView2Version = '1.0.3351.48'
$PythonVersion = '3.12.10'
$WebView2Sha256 = 'ad98e9d951361e62b6edc137273ec1787242c5c28539c1a101f98a1e07d060f9'
$PythonSha256 = '4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3'

if (-not (Test-Path -LiteralPath $Csc -PathType Leaf)) { throw ".NET Framework C# compiler missing: $Csc" }
New-Item -ItemType Directory -Force -Path $CacheDir, $DistDir | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Get-VerifiedArchive([string]$Url, [string]$Path, [string]$Expected) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        if ($SkipDownload) { throw "Archive is absent from the download cache: $Path" }
        $partial = "$Path.download"
        Write-Host "Downloading $Url"
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $partial -TimeoutSec 180
            if ((Get-FileHash -LiteralPath $partial -Algorithm SHA256).Hash -ne $Expected) {
                throw "SHA-256 mismatch for $Url"
            }
            Move-Item -LiteralPath $partial -Destination $Path
        } finally {
            if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial -Force }
        }
    }
    if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Expected) {
        throw "SHA-256 mismatch for cache file: $Path"
    }
    Write-Host "SHA-256 verified: $([IO.Path]::GetFileName($Path))"
}

$Nupkg = Join-Path $CacheDir "webview2-$WebView2Version.nupkg"
$PythonZip = Join-Path $CacheDir "python-$PythonVersion-embed.zip"
Get-VerifiedArchive "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$WebView2Version/microsoft.web.webview2.$WebView2Version.nupkg" $Nupkg $WebView2Sha256
Get-VerifiedArchive "https://www.python.org/ftp/python/$PythonVersion/python-$PythonVersion-embed-amd64.zip" $PythonZip $PythonSha256

Remove-DayflowBuildDirectory $DesktopDir $ExtractDir
Remove-DayflowBuildDirectory $DesktopDir $StageDir
New-Item -ItemType Directory -Force -Path $ExtractDir, $StageDir, (Join-Path $StageDir 'app\sync-server'),
    (Join-Path $StageDir 'app\docs'), (Join-Path $StageDir 'runtime') | Out-Null

$WebViewDir = Join-Path $ExtractDir 'webview2'
$PythonDir = Join-Path $StageDir 'runtime\python'
[IO.Compression.ZipFile]::ExtractToDirectory($Nupkg, $WebViewDir)
[IO.Compression.ZipFile]::ExtractToDirectory($PythonZip, $PythonDir)
& (Join-Path $PythonDir 'python.exe') -c "import sqlite3, sys; print('Python', sys.version.split()[0], 'SQLite', sqlite3.sqlite_version)"
if ($LASTEXITCODE -ne 0) { throw 'Bundled Python or SQLite is unavailable.' }

$App = Join-Path $StageDir 'app'
foreach ($name in 'index.html', 'manifest.webmanifest', 'sw.js', 'LICENSE', 'version.json') {
    Copy-Item -LiteralPath (Join-Path $RootDir $name) -Destination $App
}
Copy-Item -LiteralPath (Join-Path $RootDir 'assets') -Destination $App -Recurse
Write-DayflowVersionScript (Join-Path $App 'assets\js') $Version
$manifest = Get-Content -LiteralPath (Join-Path $RootDir 'manifest.webmanifest') -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($screenshot in $manifest.screenshots) {
    Copy-Item -LiteralPath (Join-Path $RootDir $screenshot.src) -Destination (Join-Path $App $screenshot.src)
}
Copy-Item -LiteralPath (Join-Path $RootDir 'sync-server\server.py') -Destination (Join-Path $App 'sync-server')
Copy-Item -LiteralPath (Join-Path $DesktopDir 'portable-readme.txt') -Destination (Join-Path $StageDir 'README.txt')

foreach ($name in 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll') {
    Copy-Item -LiteralPath (Join-Path $WebViewDir "lib\net462\$name") -Destination $StageDir
}
Copy-Item -LiteralPath (Join-Path $WebViewDir 'runtimes\win-x64\native\WebView2Loader.dll') -Destination $StageDir

$AssemblyVersion = Join-Path $BuildDir 'ProductVersion.cs'
@"
using System.Reflection;
[assembly: AssemblyVersion("$($Version.desktopVersion)")]
[assembly: AssemblyFileVersion("$($Version.desktopVersion)")]
[assembly: AssemblyInformationalVersion("$($Version.appVersion)")]
internal static class ProductVersion
{
    internal const string App = "$($Version.appVersion)";
    internal const string Desktop = "$($Version.desktopVersion)";
}
"@ | Set-Content -LiteralPath $AssemblyVersion -Encoding ASCII
$AppManifest = Join-Path $BuildDir 'app.manifest'
$manifestText = [IO.File]::ReadAllText((Join-Path $DesktopDir 'src\app.manifest'))
if (-not $manifestText.Contains('@desktopVersion@')) { throw 'Manifest version slot is missing.' }
[IO.File]::WriteAllText($AppManifest, $manifestText.Replace('@desktopVersion@', $Version.desktopVersion), [Text.UTF8Encoding]::new($false))

$Shared = @(
    '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001',
    "/win32icon:$DesktopDir\src\Dayflow.ico", "/win32manifest:$AppManifest",
    '/reference:System.dll', '/reference:System.Core.dll', '/reference:System.Drawing.dll',
    '/reference:System.Windows.Forms.dll'
)
$SharedSources = @("$DesktopDir\src\AssemblyInfo.cs", "$DesktopDir\src\DayflowForm.cs", $AssemblyVersion)
$Maintenance = @('/reference:Microsoft.CSharp.dll', '/reference:System.Web.Extensions.dll')
$MaintenanceSources = @("$DesktopDir\src\Installer.cs", "$DesktopDir\src\InstallFiles.cs")

$AppExe = Join-Path $StageDir 'Dayflow.exe'
& $Csc @Shared "/out:$AppExe" "/reference:$StageDir\Microsoft.Web.WebView2.Core.dll" `
    "/reference:$StageDir\Microsoft.Web.WebView2.WinForms.dll" @SharedSources "$DesktopDir\src\DayflowDesktop.cs"
if ($LASTEXITCODE -ne 0) { throw 'Dayflow.exe compilation failed.' }

$UninstallExe = Join-Path $StageDir 'Uninstall.exe'
& $Csc @Shared @Maintenance '/define:UNINSTALLER' "/out:$UninstallExe" @SharedSources @MaintenanceSources
if ($LASTEXITCODE -ne 0) { throw 'Uninstall.exe compilation failed.' }

$members = @(Get-ChildItem -LiteralPath $StageDir -Recurse -File | ForEach-Object {
    $_.FullName.Substring($StageDir.Length + 1).Replace('\', '/')
} | Sort-Object)
$installManifest = [ordered]@{ product = 'Dayflow'; schema = 1; instance = [Guid]::NewGuid().ToString('N'); files = $members }
[IO.File]::WriteAllText((Join-Path $StageDir '.dayflow-install.json'), ($installManifest | ConvertTo-Json -Compress),
    [Text.UTF8Encoding]::new($false))

$PortableZip = Join-Path $DistDir "Dayflow-$($Version.appVersion)-win-x64.zip"
if (Test-Path -LiteralPath $PortableZip) { Remove-Item -LiteralPath $PortableZip -Force }
[IO.Compression.ZipFile]::CreateFromDirectory($StageDir, $PortableZip, [IO.Compression.CompressionLevel]::Optimal, $false)

$SetupExe = Join-Path $DistDir "Dayflow-Setup-$($Version.appVersion).exe"
& $Csc @Shared @Maintenance "/out:$SetupExe" "/resource:$PortableZip,DayflowPayload.zip" `
    '/reference:System.IO.Compression.dll' '/reference:System.IO.Compression.FileSystem.dll' @SharedSources @MaintenanceSources "$DesktopDir\src\InstallForm.cs"
if ($LASTEXITCODE -ne 0) { throw 'Setup compilation failed.' }

foreach ($binary in $AppExe, $UninstallExe, $SetupExe) {
    if ((Get-Item -LiteralPath $binary).VersionInfo.FileVersion -ne $Version.desktopVersion) {
        throw "Version mismatch in $binary"
    }
}
$zip = [IO.Compression.ZipFile]::OpenRead($PortableZip)
try {
    $names = @($zip.Entries | ForEach-Object { $_.FullName.Replace('\', '/') } | Where-Object { -not $_.EndsWith('/') })
    $expected = @($members) + '.dayflow-install.json'
    if (Compare-Object $expected $names) { throw 'Portable ZIP and installation manifest differ.' }
    foreach ($required in 'Dayflow.exe', 'Uninstall.exe', 'app/index.html', 'app/sync-server/server.py', 'runtime/python/python.exe') {
        if ($names -notcontains $required) { throw "Portable ZIP is missing $required" }
    }
    if ($names | Where-Object { $_ -match '\.db(?:-|$)|\.jks$|schedule-seed\.js$' }) {
        throw 'The package contains local data or signing material.'
    }
} finally { $zip.Dispose() }

$checksums = Join-Path $DistDir 'SHA256SUMS.txt'
$checksumLines = @($PortableZip, $SetupExe) | ForEach-Object {
    $hash = (Get-FileHash -LiteralPath $_ -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $([IO.Path]::GetFileName($_))"
}
[IO.File]::WriteAllText($checksums, ($checksumLines -join "`n") + "`n", [Text.Encoding]::ASCII)

if (-not $NoRootCopy) {
    Copy-Item -LiteralPath $PortableZip, $SetupExe -Destination $RootDir -Force
    Copy-Item -LiteralPath $checksums -Destination (Join-Path $RootDir 'Dayflow-SHA256SUMS.txt') -Force
}

Get-Item -LiteralPath $PortableZip, $SetupExe, $UninstallExe | Select-Object Name, Length
