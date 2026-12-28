# VWPO Research Lab — The Lion
An isolated Windows-first **paper research** application. It never submits orders to any brokerage. Two independent virtual $500 accounts compare Profit-Only Carryover against Strict Intraday using the same forward-market data and cost model. Carryover may hold a losing asset indefinitely; no guarantee of recovery or profit.

## Start
1. Install Node 22+ (npm included). Double-click `START-VWPO.bat`. On first launch it installs the locked dependencies, builds the React TypeScript dashboard and creates a local .env.
2. Open http://127.0.0.1:8796/ (the launcher opens it automatically after a verified health response).
3. For the existing Lion research experiment, keep Lion running and set `VWPO_DATA_SOURCE=lion` in the **lab's** .env. The only required market feed is its existing GET /api/monitor. Optional read-only GET /api/lab and /api/research-intelligence provide a separately labeled benchmark and dated source evidence. This service never starts, stops, restarts, authenticates to, or modifies Lion. No Alpaca credentials are needed in this mode.
4. To use independently of Lion, set `VWPO_DATA_SOURCE=alpaca` and add **paper** market-data/account credentials to the lab's .env (never live keys). The endpoint is fixed to paper-api.alpaca.markets and data.alpaca.markets. All broker requests are GET; paper account verification is live only when keys are supplied. IEX is default and is not consolidated SIP. In this release fills are local simulated, not Alpaca-confirmed. No brokerage order API exists.
5. START-RESEARCH-SIDECAR.bat only starts the already-built lab at below-normal priority, without opening the dashboard, installing dependencies, or affecting Lion. Its state is separate under the lab's data directory.

## Controls
Dashboard: overview, strategy scanner, chart range and VWAP overlays, positions, comparison, trade journal, report export, pause/resume. Pause halts simulated trading but continues marking from fresh data. It does not liquidate. Restart persists both portfolios. Never delete data/state.json or copy live trading data into this directory. If stale lock cannot be verified, stop and investigate instead of deleting a live lock.

Defaults: each portfolio uses $500 paper capital, maximum one position, two entries/day, $125 maximum per position, $1 modeled net target, 5 bps simulated slippage on each side, $0.01 modeled per fill. Change the lab-only .env using VWPO_MAX_POSITION (never above $500), VWPO_TARGET_NET, VWPO_TRAILING=1 (optional). Default strategy is long-only. No margin, short, options, crypto, OTC, deposits or transfers.

The calendar is bounded to 2026–2027 and fails closed outside that range. Positions are never auto-marked from stale quotes as if they were current. In Lion mode the last trade price and relative spread are used as a **modeled** bid/ask, not actual executable quotes. For Alpaca mode fresh quote bid/ask are observed; actual paper order confirmation is not implemented. Both modes label all fills local simulation.

## Development
```
npm ci
npm test
npm run build
npm start
```
Use `npm run replay -- path/to/snapshots.json` for ordered historical snapshots (time, rows, quotes, OHLCV); do not supply future bars. Results use the same simulated fill and cash ledger. There is no bundled real historical dataset. Read BACKTEST-REPORT.md for the scope.

## Research boundaries
Lion's existing live engine, Smart Profit, vault, data directory and order routes are not part of this project. Optional Ollama commentary is disabled by default (VWPO_OLLAMA=1 only if explicitly desired); it is descriptive, limited to twice per hour, never connected to brokerage decisions. Source evidence from Lion is passive and separately timestamped. The standalone project does not yet have direct SEC/news ingestion or broker-confirmed paper execution. It is a research release, not a production brokerage bot.

## Free research suite (optional, shadow only)
Alpaca Research now includes an isolated AI research tab and JSON report history. All four tools are optional; no result can alter the two pre-existing paper portfolios or route any broker order.
- Kronos: official pinned source + public small model/tokenizer downloaded once, CPU-only local inference; forecasts and later actual candle errors recorded. Uses only completed Alpaca candles.
- OpenBB 4.6: locked to credential-free Yahoo Finance provider for profiles/news; unavailable coverage is reported honestly, never switches to a paid provider.
- TradingAgents 0.2.4: pinned official graph, local qwen3.5:9b and Yahoo Finance exclusively; research runs outside regular hours and opinions are non-executable.
- NautilusTrader 1.231: offline independent historical whole-share MA(9/21) benchmark using real observed Alpaca bars (not equivalent to the VWPO fractional strategy). A lack of qualifying whole-share trades is valid.
Install free 64-bit Python 3.12, then use PowerShell -ExecutionPolicy Bypass -File SETUP-FREE-RESEARCH.ps1. This creates four separate virtual environments inside research/. No paid API key is requested or inherited. Dependency/model downloads need disk space, internet and ordinary compute; free data availability and usage terms still apply. Normal runtime requires no subscription purchase. No cloud model fallback. Run a single worker at a time; if a job fails or times out, it reports UNAVAILABLE and the existing paper engine continues.
Existing prebuilt installation: clone this repository into a separate staging directory and run UPDATE-ALPACA-RESEARCH.ps1 there. It validates tests/build and installs optional environments first, backs up modified files, then stops/restarts only the locally identified Alpaca process. The existing .env, data, Lion and combined launcher are preserved. Open AI research in the sidebar and use Export report for all logs. Re-run setup and restart only Alpaca if a dependency was unavailable.

## Broad market research scanner (free IEX)
The Market scanner discovers active tradable US equities/ETFs on supported non-OTC exchanges from the Alpaca paper /v2/assets directory. The curated big-company and index ETF focus list gets a priority snapshot refresh (every 5 minutes in session); the entire other eligible directory is rotated at 200 symbols per minute, with explicit fresh/dated/no-data counters. Prior IEX dollar volume is a liquidity proxy, **not market capitalization or consolidated volume**. Detailed 5-minute history uses at most four symbols per cycle, three priority and one non-priority, no paid SIP requests. Low-liquidity and sub-$5 names are scanned but excluded from the non-priority detailed queue. API failures back off. Outside regular hours only dated evidence/history is used. Each optional model rotates through available priority/broad candidates in a 3:1 research cadence, least recently attempted first, and tracks per-symbol attempts/completions separately. One local worker at a time: Kronos at most every 5m in-session; OpenBB every 15m; TradingAgents every 30m outside regular hours; Nautilus every 10m outside regular hours. Actual capacity depends on data, model speed and failures. No claim that every symbol gets every AI module daily; all eligible directory symbols get snapshot attempts over repeated rotations. The original 11-symbol simulation allowlist and both paper portfolios are unchanged. All research-only coverage, including full directory observations and per-symbol model results, is in Export report. No live order access, no paid data or API fallback, no changes to Lion.
