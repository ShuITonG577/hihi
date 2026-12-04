#requires -Version 5.1
$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$dist = Join-Path $root 'desktop\dist'
$version = Get-Content -LiteralPath (Join-Path $root 'version.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$setup = Join-Path $dist "Dayflow-Setup-$($version.appVersion).exe"
$portable = Join-Path $dist "Dayflow-$($version.appVersion)-win-x64.zip"
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$runRoot = Join-Path ([IO.Path]::GetTempPath()) ('Dayflow-NativeTest-' + [Guid]::NewGuid().ToString('N'))
$unpacked = Join-Path $runRoot 'portable'
$originalDataDir = $env:DAYFLOW_DATA_DIR
$process = $null
try {
    New-Item -ItemType Directory -Path $runRoot | Out-Null
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($portable, $unpacked)
    $env:DAYFLOW_DATA_DIR = Join-Path $runRoot 'test-data'
    $harness = Join-Path $unpacked 'WindowsChecks.exe'
    & $compiler /nologo /target:exe /platform:x64 /codepage:65001 "/out:$harness" (Join-Path $PSScriptRoot 'WindowsChecks.cs')
    if ($LASTEXITCODE -ne 0) { throw 'Windows acceptance harness failed to compile.' }
    & $harness $runRoot $setup
    if ($LASTEXITCODE -ne 0) { throw 'Windows acceptance harness failed.' }

    $start = New-Object Diagnostics.ProcessStartInfo
    $start.FileName = Join-Path $unpacked 'Dayflow.exe'
    $start.WorkingDirectory = $unpacked
    $start.UseShellExecute = $false
    $start.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
    $process = [Diagnostics.Process]::Start($start)
    $log = Join-Path $env:DAYFLOW_DATA_DIR 'logs\desktop.log'
    $deadline = [DateTime]::UtcNow.AddSeconds(18)
    $loaded = $false
    while ([DateTime]::UtcNow -lt $deadline -and -not $process.HasExited) {
        if ((Test-Path -LiteralPath $log) -and (Select-String -LiteralPath $log -SimpleMatch 'UI loaded: http://127.0.0.1:8787/' -Quiet)) {
            $loaded = $true
            break
        }
        Start-Sleep -Milliseconds 150
    }
    if (-not $loaded) {
        if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 12 }
        throw 'The packaged Windows app did not load WebView2.'
    }
    Write-Output 'PASS packaged WinForms executable loaded the local page in WebView2'
    [void]$process.CloseMainWindow()
    if (-not $process.WaitForExit(6000)) { throw 'Packaged app did not shut down normally.' }
} finally {
    if ($process) {
        if (-not $process.HasExited) { $process.Kill(); [void]$process.WaitForExit(3000) }
        $process.Dispose()
    }
    $env:DAYFLOW_DATA_DIR = $originalDataDir
    if (Test-Path -LiteralPath $runRoot) {
        $temp = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).ProviderPath.TrimEnd('\')
        $resolved = (Resolve-Path -LiteralPath $runRoot).ProviderPath
        if ((Split-Path $resolved -Parent) -eq $temp -and (Split-Path $resolved -Leaf) -like 'Dayflow-NativeTest-*' -and
            -not ((Get-Item -LiteralPath $resolved -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -and
            -not (Get-ChildItem -LiteralPath $resolved -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1)) {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}
