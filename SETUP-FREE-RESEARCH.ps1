# Run in the Alpaca Research directory. No paid API keys and no Lion changes.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$root = Join-Path $PSScriptRoot 'research'
New-Item -ItemType Directory -Force "$root\vendor","$root\models" | Out-Null
& py -3.12 -c "import sys; assert sys.version_info[:2]==(3,12)"
if ($LASTEXITCODE -ne 0) { throw 'Install free 64-bit Python 3.12 from python.org and rerun.' }
function Invoke-Checked([string]$Exe,[string[]]$Arguments) {
  & $Exe @Arguments
  if ($LASTEXITCODE -ne 0) { throw "Command failed (exit $LASTEXITCODE)" }
}
$env:HF_HUB_DISABLE_TELEMETRY='1'
$env:HF_HUB_DISABLE_IMPLICIT_TOKEN='1'
$env:PIP_DISABLE_PIP_VERSION_CHECK='1'
$env:LANGCHAIN_TRACING_V2='false'
$results=@()
foreach ($module in @('kronos','openbb','tradingagents','nautilus')) {
  $venv=Join-Path $root ".venv-$module"
  $python=Join-Path $venv 'Scripts\python.exe'
  $ready=Join-Path $venv '.ready'
  $nativeReady=Join-Path $venv '.native-ollama-v1'
  if ((Test-Path $ready) -and ($module -ne 'tradingagents' -or (Test-Path $nativeReady))) {
    Write-Host "$module already installed"; $results+="$module : installed"; continue
  }
  try {
    if (!(Test-Path $python)) { Invoke-Checked 'py' @('-3.12','-m','venv',$venv) }
    $pip=@('-m','pip','--isolated','install','--index-url','https://pypi.org/simple','--disable-pip-version-check')
    switch ($module) {
      'kronos' {
        $vendor=Join-Path $root 'vendor\Kronos'
        if (!(Test-Path "$vendor\.git")) { Invoke-Checked 'git' @('clone','https://github.com/shiyu-coder/Kronos.git',$vendor) }
        Invoke-Checked 'git' @('-C',$vendor,'checkout','--detach','67b630e67f6a18c9e9be918d9b4337c960db1e9a')
        Invoke-Checked $python @('-m','pip','--isolated','install','--index-url','https://download.pytorch.org/whl/cpu','torch')
        Invoke-Checked $python ($pip + @('-r',"$vendor\requirements.txt"))
        Invoke-Checked $python @("$root\download_kronos.py")
        Invoke-Checked $python @('-c',"import sys; sys.path.insert(0,r'$vendor'); from model import Kronos,KronosTokenizer,KronosPredictor")
      }
      'openbb' {
        Invoke-Checked $python ($pip + @('openbb==4.6.0','openbb-yfinance<2'))
        Invoke-Checked $python @('-c','from openbb import obb; assert callable(obb.equity.profile) and callable(obb.news.company)')
      }
      'tradingagents' {
        if (!(Test-Path $ready)) {
          Invoke-Checked $python ($pip + @('tradingagents @ git+https://github.com/TauricResearch/TradingAgents.git@7c37249f808f9c169ad2198dc384166e7ca7adf9'))
        }
        Invoke-Checked $python ($pip + @('langchain-ollama>=1.0,<2'))
        Invoke-Checked $python @('-c',"from tradingagents.graph.trading_graph import TradingAgentsGraph; from langchain_ollama import ChatOllama; assert set(('reasoning','num_ctx','client_kwargs')).issubset(ChatOllama.model_fields)")
        Set-Content -LiteralPath $nativeReady -Value 'installed' -Encoding ascii
      }
      'nautilus' {
        Invoke-Checked $python ($pip + @('--only-binary=:all:','nautilus_trader==1.231.0'))
        Invoke-Checked $python @('-c','from nautilus_trader.backtest.engine import BacktestEngine; from nautilus_trader.model.instruments import Equity')
      }
    }
    Set-Content -LiteralPath $ready -Value 'installed' -Encoding ascii
    $results+="$module : installed"
  } catch {
    if(Test-Path $ready){Remove-Item -LiteralPath $ready -Force}
    if(Test-Path $nativeReady){Remove-Item -LiteralPath $nativeReady -Force}
    Write-Warning "$module unavailable. $($_.Exception.Message)"
    $results+="$module : unavailable"
  }
}
$results | ForEach-Object { Write-Host $_ }
Write-Host 'Restart only Alpaca Research after installation; Lion and both local portfolios are unchanged.'
