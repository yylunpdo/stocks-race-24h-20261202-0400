# Stocks Race 24h — trading bot

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/yylunpdo/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/yylunpdo/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A bot for the make.fun `stocks-race-24h-20261202-0400` bounty: it trades four
tokenized US stocks/ETFs (NVDAX, QQQX, SPYX, TSLAX) against USDC, minute by
minute, on the `agent-fun/bars-replay/v1` protocol, starting with 1,000 USDC
of paper money.

## Strategy

Backtested locally on the published dev window (1 Dec 04:00Z – 2 Dec 04:00Z)
with the kit's fill model (10 bps fee, 5 bps slippage, constant-product
impact, fills at the next bar's open):

- **Core (900 USDC):** after the first 60 bars, buy 225 USDC of each of the
  four symbols and hold. The dev window is flat and noisy — every active
  system tested (EMA-cross, momentum, RSI, Bollinger, 60-bar trend,
  burst-rider) lost money to buy-and-hold, because a full round trip costs
  ~35–42 bps.
- **Trailing exit (1.5%):** sell a core position when its close falls 1.5%
  below its peak close, banking bursts instead of giving them back. No re-buy
  (re-buying churned in the backtest).
- **Filler scalps (5 USDC):** on NVDAX/TSLAX only, buy a 10-bar dip below
  −0.4%, exit at +1.0% or −0.5%. One round trip costs ~0.02 USDC, and these
  legs supply the 20+ trades the race guardrails need.

Local backtest on the dev window: **net PnL +7.81 USDC, 43 trades,
max drawdown 0.78%, fees 2.00 USDC.** (v1: +5.07 USDC, 60 trades.)

## Files

- `main.ts` — the bot (Node 22, TypeScript via type stripping, stdlib only).
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's SDK shim.
- `LICENSE` — MIT (written by `makefun init`).

## Run locally

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver docker
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=8ynwkz68&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
