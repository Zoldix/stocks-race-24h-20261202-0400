# stocks-race-24h-20261202-0400

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/Zoldix/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/Zoldix/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

Sunpatch Trading — a slow cross-asset momentum rotation bot for the four xStocks (NVDAX, QQQX, SPYX, TSLAX) on the bars-replay/v1 harness. Every hour it ranks the four assets by trailing 240-bar return, holds the top two whose return clears +0.2% at a 45%-of-equity target weight each, tops up positions that fall below 85% of target, and sells in full anything that leaves the target set. Long only, no leverage, deterministic.

Dev window (kit grade-local, the published 1,440-bar window): net PnL +$14.07 on the 1,000 USDC paper start, 10 trades, max drawdown 1.38%, fees $3.64 — ahead of every kit baseline on the same window (best baseline: buy-and-hold +$1.96).

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/bars-replay/v1 on stdin/stdout (hello, one batch per minute, done) using only the Node 22 standard library and the vendored SDK shim in vendor/.

---

<sub>Entered on [make.fun](https://make.fun/?ref=a5djtebc&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
