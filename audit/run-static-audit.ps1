$ErrorActionPreference = 'Continue'
$backend = Split-Path $PSScriptRoot -Parent
$frontend = Join-Path (Split-Path $backend -Parent) 'Campus_Management_Frontend'

Push-Location $backend
npx.cmd tsc --noEmit
npm.cmd run lint
npm.cmd run build
npm.cmd test
if (Test-Path 'tests/admission-e2e.py') { python tests/admission-e2e.py } else { Write-Output 'admission-e2e.py not present' }
Pop-Location

Push-Location $frontend
npm.cmd run type-check
npm.cmd run lint
npm.cmd run build
Pop-Location
