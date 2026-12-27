# Run in PowerShell. The standalone CLI and web-dist are installed together per version.
[CmdletBinding()]
param(
    [ValidatePattern('^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$')]
    [string]$Tag,
    [switch]$Desktop,
    [switch]$Open,
    [string]$LinkCli
)

$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'Programs\Muho-CLI'

function Install-MuhoCliEntry([string]$Executable) {
    if (!(Test-Path -LiteralPath $Executable -PathType Leaf)) { throw 'Missing Muho CLI' }
    $bin = Join-Path $root 'bin'
    $shim = Join-Path $bin 'muho.cmd'
    [IO.Directory]::CreateDirectory($bin) | Out-Null
    # One stable user PATH entry across upgrades. Prefer an installed standalone CLI.
    $target = [IO.Path]::GetFullPath($Executable).Replace('%', '%%')
    $lines = @('@echo off', 'rem Muho CLI', 'setlocal DisableDelayedExpansion')
    if ($target -match '[^\x00-\x7F]') { $lines += 'chcp 65001 >nul' }
    $lines += '"' + $target + '" %*'
    $content = ($lines -join "`r`n") + "`r`n"
    $existing = ''
    if (Test-Path -LiteralPath $shim) {
        if ([IO.File]::GetAttributes($shim) -band [IO.FileAttributes]::ReparsePoint) { return }
        $existing = [IO.File]::ReadAllText($shim)
        if (!$existing.StartsWith("@echo off`r`nrem Muho CLI`r`n")) { return }
        if ($LinkCli -and $existing.Contains('\muho.exe" %*')) { $content = $existing }
    }
    if ($existing -cne $content) {
        $tmp = Join-Path $bin ([guid]::NewGuid().ToString())
        try {
            [IO.File]::WriteAllText($tmp, $content, [Text.UTF8Encoding]::new($false))
            if ($existing) { [IO.File]::Replace($tmp, $shim, $null) }
            else { [IO.File]::Move($tmp, $shim) }
        } finally {
            [IO.File]::Delete($tmp)
        }
    }
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (($userPath -split ';') -notcontains $bin) {
        $updated = (@($userPath, $bin) | Where-Object { $_ }) -join ';'
        [Environment]::SetEnvironmentVariable('Path', $updated, 'User')
    }
    if (($env:Path -split ';') -notcontains $bin) { $env:Path += ";$bin" }
}

# Desktop uses only this offline branch on first launch.
if ($LinkCli) {
    Install-MuhoCliEntry $LinkCli
    return
}

if ($Open -and !$Desktop) { throw '-Open requires -Desktop' }
$project = 'AjaxZhan/muho'
if (!$Tag) {
    $Tag = (Invoke-RestMethod "https://api.github.com/repos/$project/releases/latest").tag_name
}
if ($Tag -cnotmatch '^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$') {
    throw 'Invalid release tag'
}
$version = $Tag.Substring(1)
$baseUrl = "https://github.com/$project/releases/download/$Tag"
$name = if ($Desktop) { "muho-desktop-$version-windows-x64-setup.exe" }
        else { "muho-$version-windows-x64.zip" }
$work = Join-Path $root ([guid]::NewGuid().ToString())
$asset = Join-Path $work $name
New-Item -ItemType Directory -Path $work -Force | Out-Null
try {
    $sums = (Invoke-WebRequest "$baseUrl/SHA256SUMS.txt" -UseBasicParsing).Content
    if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
    $pattern = '(?m)^([0-9a-fA-F]{64})\s+\*?' + [regex]::Escape($name) + '\r?$'
    $entry = [regex]::Match($sums, $pattern)
    if (!$entry.Success) { throw "Missing checksum for $name" }
    Invoke-WebRequest "$baseUrl/$name" -UseBasicParsing -OutFile $asset
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $asset).Hash -ne $entry.Groups[1].Value) {
        throw "SHA-256 mismatch for $name"
    }
    if ($Desktop) {
        if ($Open) {
            # Tauri NSIS installs silently and starts the app as the current user.
            $setup = Start-Process -FilePath $asset -ArgumentList '/S', '/R' -PassThru
        } else {
            $setup = Start-Process -FilePath $asset -PassThru
        }
        # Start-Process -Wait would wait for the launched Desktop app to exit too.
        $setup.WaitForExit()
        if ($setup.ExitCode -ne 0) { throw "Installer exited with $($setup.ExitCode)" }
        return
    }

    $stage = Join-Path $work 'package'
    Expand-Archive -LiteralPath $asset -DestinationPath $stage
    if (!(Test-Path "$stage\muho.exe" -PathType Leaf) -or
        !(Test-Path "$stage\web-dist\index.html" -PathType Leaf)) {
        throw "Incomplete package: $name"
    }
    $destination = Join-Path $root $Tag
    if (Test-Path -LiteralPath $destination) {
        if (!(Test-Path -LiteralPath "$destination\web-dist\index.html" -PathType Leaf)) {
            throw "Incomplete installation at $destination"
        }
    } else {
        [IO.Directory]::Move($stage, $destination)
    }
    Install-MuhoCliEntry "$destination\muho.exe"
    Write-Host "Installed Muho $Tag. Start the Server with muho serve"
} finally {
    Remove-Item -LiteralPath $work -Force -Recurse
}
