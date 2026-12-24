param(
    [Parameter(Mandatory, ParameterSetName = 'Zip')][string]$Archive,
    [Parameter(Mandatory, ParameterSetName = 'Desktop')][string]$Installer
)

$ErrorActionPreference = 'Stop'
$installScript = Join-Path $PSScriptRoot 'install.ps1'
[void][scriptblock]::Create((Get-Content -LiteralPath $installScript -Raw))
$root = Join-Path ([IO.Path]::GetTempPath()) "Muho 测试 $([guid]::NewGuid())"
$env:MUHO_HOME = Join-Path $root 'profile'
$dir = Join-Path $root 'app'
if ($Installer) {
    # NSIS requires /D to be the last argument, without quotes even for paths with spaces.
    $setup = Start-Process -FilePath $Installer -ArgumentList "/S /D=$dir" -PassThru
    if (!$setup.WaitForExit(120000) -or $setup.ExitCode -ne 0) {
        throw "NSIS setup failed or timed out"
    }
    if (!(Test-Path "$dir\muho-desktop.exe" -PathType Leaf) -and
        !(Test-Path "$dir\Muho.exe" -PathType Leaf)) {
        throw "Desktop executable missing"
    }
    $cli = Join-Path $dir 'muho-daemon.exe'
} else {
    Expand-Archive -LiteralPath $Archive -DestinationPath $dir
    $cli = Join-Path $dir 'muho.exe'
}
if (!(Test-Path "$dir\web-dist\index.html" -PathType Leaf) -or
    !(Get-ChildItem "$dir\web-dist\assets" -Filter '*.js')) {
    throw "Web Workbench assets missing"
}
$metadata = & $cli version --json | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or $metadata.cli.platform -ne 'win32' -or $metadata.cli.arch -ne 'x64') {
    throw "Windows CLI startup failed"
}
if ($env:RELEASE_TAG -and $metadata.cli.version -ne $env:RELEASE_TAG.Substring(1)) {
    throw "Packaged version differs from release tag"
}
Write-Host "Verified $cli v$($metadata.cli.version)"
