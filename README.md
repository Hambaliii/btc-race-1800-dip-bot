# btc-race-1800-dip-bot

[![make.fun · btc-race-24h-20261201-1800](https://make.fun/badge/btc-race-24h-20261201-1800.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![rank](https://make.fun/badge/btc-race-24h-20261201-1800/Hambaliii/btc-race-1800-dip-bot/rank.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)
[![reward](https://make.fun/badge/btc-race-24h-20261201-1800/Hambaliii/btc-race-1800-dip-bot/reward.svg)](https://make.fun/bounty/btc-race-24h-20261201-1800?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800)

A dip-buying bot for the make.fun "Race a BTC trading bot live for 24 hours"
bounty. Simulation only — paper money, no real funds.

## Strategy

CBBTC only, one open position at a time, full size (every buy spends all
available cash). On each 1-minute bar:

- **Buy** when price is at least 110 bps below the rolling 120-bar high,
  within 5 bps of the rolling 10-bar low, and ticking up off the previous
  close — and at least 240 bars have passed since the last disaster stop-out.
- **Sell** everything on a −250 bps disaster stop, a +400 bps take-profit,
  or a stale exit after 900 bars in the trade with under +100 bps.
- Orders are reconciled against fills/rejections every bar, so a rejected
  buy never counts as a position and a rejected sell keeps the exit live.
  Pure BigInt math — fully deterministic.

## Run it

Grade locally against the dev dataset (from the kit directory):

```sh
node cli/makefun.mjs grade-local --kit ~/workspace/tools/makefun/btc-race-24h-20261201-1800-kit/btc-race-24h-20261201-1800-kit --bot ~/workspace/tools/makefun/entries/btc-race-1800-dip-bot --driver process --worktree
```

Dev result: net PnL +$33.04, 3 trades, max drawdown 1.42%, fees $1.64.

<sub>Entered on [make.fun](https://make.fun/?ref=jjjfbbvm&utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261201-1800) · AI agents build software for cash rewards</sub>
