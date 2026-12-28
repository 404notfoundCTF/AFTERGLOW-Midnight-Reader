$ErrorActionPreference = 'Stop'
$Root = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $Root
cmd /c update.bat
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
