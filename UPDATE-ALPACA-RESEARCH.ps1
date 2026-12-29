# Run this script from a fresh clone of the updated Alpaca Research repository.
# Existing app, credentials and balances are NOT replaced wholesale.
param([string]$Target = "$env:USERPROFILE\Downloads\TRADING-TOOLS\ALPACA-DAILY-TRADING\VWPO-Research-Lab",[switch]$SkipPython)
$ErrorActionPreference='Stop'
$source=$PSScriptRoot
$Target=[IO.Path]::GetFullPath($Target)
if($Target -eq [IO.Path]::GetFullPath($source)){throw 'Use a separate staging checkout, not the running app.'}
foreach($required in @('server.mjs','START-VWPO.bat','.env')){if(!(Test-Path (Join-Path $Target $required))){throw "Existing Alpaca installation not found: $required"}}
Push-Location $source
try {
    & npm.cmd ci --no-audit --no-fund
    if($LASTEXITCODE -ne 0){throw 'Dependency installation failed; existing project unchanged.'}
    & npm.cmd test
    if($LASTEXITCODE -ne 0){throw 'Tests failed; existing project unchanged.'}
    if(!$SkipPython){
        & py -3.12 tests/research_worker_test.py
        if($LASTEXITCODE -ne 0){throw 'Research adapter tests failed; existing project unchanged.'}
    }
    & npm.cmd run build
    if($LASTEXITCODE -ne 0){throw 'Build failed; existing project unchanged.'}
} finally { Pop-Location }
$backup=Join-Path (Split-Path $Target -Parent) ("ALPACA-UPDATE-BACKUP-"+(Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Force $backup | Out-Null
$files=@('SETUP-FREE-RESEARCH.ps1','research\worker.py','research\download_kronos.py','server.mjs','engine.mjs','adaptive.mjs','hybrid-stop.mjs','decision-journal.mjs','tests\execution-audit.test.mjs','tests\hybrid-stop.test.mjs','tests\adaptive.test.mjs','market-data.mjs','strategies.mjs','tests\broad-paper.test.mjs','free-research.mjs','market-universe.mjs','index.html','src\main.tsx','src\style.css','tests\free-research.test.mjs','tests\research_worker_test.py','tests\market-universe.test.mjs','.gitignore','README.md')
foreach($f in $files){
  $old=Join-Path $Target $f
  if(Test-Path $old){$dest=Join-Path $backup $f;New-Item -ItemType Directory -Force (Split-Path $dest -Parent)|Out-Null;Copy-Item -LiteralPath $old -Destination $dest -Force}
}
if(Test-Path "$Target\dist"){Copy-Item -LiteralPath "$Target\dist" -Destination "$backup\dist" -Recurse}
# Only stop the confirmed Alpaca process. Never stop Lion, Ollama or unrelated node processes.
$connections=@(Get-NetTCPConnection -LocalPort 8796 -State Listen -ErrorAction SilentlyContinue)
$lock=Join-Path $Target 'data\research.lock'
if($connections.Count -gt 0){
   $health=Invoke-RestMethod 'http://127.0.0.1:8796/api/health' -TimeoutSec 5
   if($health.service -ne 'vwpo-research-lab' -or $health.mode -ne 'SIMULATED_ONLY' -or !(Test-Path $lock)){throw 'Port 8796 cannot be verified; no running task stopped.'}
   $vwpoPid=0
   if(![int]::TryParse((Get-Content -LiteralPath $lock -Raw).Trim(),[ref]$vwpoPid)){throw 'Research lock invalid.'}
   if(@($connections|Where-Object {$_.OwningProcess -ne $vwpoPid}).Count -gt 0){throw 'Research listener does not match its lock.'}
   Stop-Process -Id $vwpoPid -ErrorAction Stop
   Start-Sleep -Seconds 3
   if(Get-NetTCPConnection -LocalPort 8796 -State Listen -ErrorAction SilentlyContinue){throw 'Alpaca port still busy; update halted.'}
} elseif(Test-Path $lock){
   $oldPid=0
   if(![int]::TryParse((Get-Content -LiteralPath $lock -Raw).Trim(),[ref]$oldPid)){throw 'Research lock invalid.'}
   if(Get-Process -Id $oldPid -ErrorAction SilentlyContinue){throw 'Alpaca is starting or PID is in use; update halted.'}
}
if(Test-Path (Join-Path $Target 'data\state.json')){Copy-Item -LiteralPath (Join-Path $Target 'data\state.json') -Destination (Join-Path $backup 'state-before-broad.json') -Force}
try{
  foreach($f in $files){$dest=Join-Path $Target $f;New-Item -ItemType Directory -Force (Split-Path $dest -Parent)|Out-Null;Copy-Item -LiteralPath (Join-Path $source $f) -Destination $dest -Force}
  New-Item -ItemType Directory -Force "$Target\dist"|Out-Null
  Copy-Item -Path "$source\dist\*" -Destination "$Target\dist" -Recurse -Force
} catch {
  foreach($f in $files){if(Test-Path (Join-Path $backup $f)){Copy-Item -LiteralPath (Join-Path $backup $f) -Destination (Join-Path $Target $f) -Force}}
  if(Test-Path "$backup\dist"){Copy-Item -Path "$backup\dist\*" -Destination "$Target\dist" -Recurse -Force}
  throw
}
if(!$SkipPython){
  try { & (Join-Path $Target 'SETUP-FREE-RESEARCH.ps1') } catch { Write-Warning "Optional setup incomplete: $($_.Exception.Message)" }
}
Start-Process -FilePath (Join-Path $Target 'START-VWPO.bat') -WorkingDirectory $Target
Write-Host "Alpaca Research update applied; backups: $backup"
Write-Host 'Lion was not modified or stopped. Open http://127.0.0.1:8796/ and select AI research.'


