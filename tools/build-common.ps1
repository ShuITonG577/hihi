function Get-DayflowVersion([string]$Root) {
    $version = Get-Content -LiteralPath (Join-Path $Root 'version.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($version.appVersion -notmatch '^\d+\.\d+\.\d+$' -or
        $version.desktopVersion -ne "$($version.appVersion).0" -or
        $version.androidVersionCode -isnot [ValueType] -or
        $version.androidVersionCode -lt 1 -or $version.androidVersionCode -gt 2100000000 -or
        $version.androidVersionCode -ne [int]$version.androidVersionCode) {
        throw 'version.json has invalid or inconsistent versions.'
    }
    return $version
}

function Write-DayflowVersionScript([string]$AssetsJs, $Version) {
    $source = "'use strict';" + [Environment]::NewLine +
        "(globalThis.Dayflow = globalThis.Dayflow || {}).version = '$($Version.appVersion)';" + [Environment]::NewLine
    [IO.File]::WriteAllText((Join-Path $AssetsJs 'version.js'), $source, [Text.UTF8Encoding]::new($false))
}

function Remove-DayflowBuildDirectory([string]$Root, [string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $rootPath = (Resolve-Path -LiteralPath $Root).ProviderPath.TrimEnd('\') + '\'
    $target = (Resolve-Path -LiteralPath $Path).ProviderPath
    if (-not $target.StartsWith($rootPath, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Build path is outside $rootPath"
    }
    $directory = Get-Item -LiteralPath $target -Force
    while ($null -ne $directory) {
        if ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Build path contains a reparse point: $($directory.FullName)"
        }
        $directory = $directory.Parent
    }
    if (Get-ChildItem -LiteralPath $target -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1) {
        throw "Build directory contains a reparse point: $target"
    }
    Remove-Item -LiteralPath $target -Recurse -Force
}

function New-DayflowBuildDrive([string]$Root) {
    $used = [IO.DriveInfo]::GetDrives() | ForEach-Object { $_.Name.Substring(0, 1) }
    foreach ($letter in 'Z','Y','X','W','V','U','T','S','R','Q','P','O','N','M','L','K','J') {
        if ($letter -in $used) { continue }
        $drive = "${letter}:"
        & subst.exe $drive $Root
        if ($LASTEXITCODE -eq 0) { return $drive }
    }
    throw 'No free drive letter is available for the Android tools.'
}
