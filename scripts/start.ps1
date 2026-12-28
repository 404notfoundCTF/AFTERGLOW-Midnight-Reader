$ErrorActionPreference = 'Stop'
$Root = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $Root
$env:NODE_ENV = 'production'
npm run start
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
