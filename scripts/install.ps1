$ErrorActionPreference = 'Stop'
$Root = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $Root
cmd /c install.bat
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
