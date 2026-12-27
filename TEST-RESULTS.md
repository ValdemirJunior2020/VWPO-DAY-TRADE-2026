# Verification
- Lion unchanged baseline: 422/422 Node tests passed in a separate text-source checkout.
- VWPO: 16/16 deterministic tests passed, including starting balances, holiday gating, stale quotes, future candles, settlement, loss carryover, strict intraday, positive modeled exits, pause, and no broker order access.
- TypeScript typecheck and Vite production build passed.
- No live Lion production process, account, passwords or keys were touched. Alpaca account/data integration tested with mock responses; genuine paper account connection and Windows runtime need local verification. No broker-confirmed execution or actual historical backtest was performed.
