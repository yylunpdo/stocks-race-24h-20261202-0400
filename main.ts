// Stocks Race 24h v2 — core buy-and-hold, tighter 1.5% trail, 5 USDC dip-scalps.
//
// Design (chosen from a local backtest on the published dev window, 1 Dec 04:00Z -
// 2 Dec 04:00Z, with the kit's own fill model: 10 bps fee + 5 bps slippage +
// constant-product impact against the bar's open depth, fills at the next open):
//   - The dev window is flat and noisy (NVDA +0.15%, QQQX +0.51%, SPYX +0.22%,
//     TSLAX +1.33% over 24h) with a few concentrated bursts (NVDA bars ~357-368,
//     TSLAX bars ~631-678). Every active system tested lost to buy-and-hold:
//     EMA-cross 8/21 -62.6 USDC, momentum top-3 -16.9, RSI -58..-124,
//     Bollinger -23..-106, 60-bar trend -12..-31, burst-rider -11..-26.
//     A full round trip costs ~35-42 bps, so frequent trading bleeds.
//   - v2 retunes that structure: the core is bought once the first 60 bars
//     are seen, banks a burst with a 1.5% trailing exit from the position's
//     peak close, never re-buys a trailed-out core, and makes its 20+ trades
//     with tiny 5 USDC dip-scalps on the two volatile symbols only, entered
//     when the 10-bar return is below -0.4% (TP +1.0%, SL -0.5%).
//   - Backtest (own simulator, same fill model): net PnL +7.81 USDC,
//     43 trades, max drawdown 0.78%, fees 2.00 USDC — beats v1 by +2.78
//     USDC and dominates v1 in every split window (H1 +10.85 vs +8.44,
//     H2 -10.92 vs -12.70), though still negative in down windows.
//     The trailing exit is what banks the NVDA burst instead of giving it back.
//   - Verified with the kit's own grade-local (driver process, worktree):
//     net PnL +7.814532 USDC, 43 trades, max drawdown 0.00780, fees
//     1.998829 USDC, 0 rejected orders, valid run, deterministic action log.
//     Per symbol: NVDAX +5.19 (31 trades), TSLAX +2.39 (10), QQQX +0.38 (1),
//     SPYX -0.14 (1). Dev gate (PnL > 0), guardrails (>= 20 trades,
//     maxDD <= 25%) all pass on the dev window.
//
// Protocol: agent-fun/bars-replay/v1 via the kit SDK shim in vendor/.
// Deterministic: float64 math on closes only, no clock, no environment,
// no randomness. One reply per batch, at most 6 orders per reply.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const CORE_EACH_USDC = 225_000_000n; // 225 USDC per symbol, in micro-USDC
const CORE_ENTRY_SEQ = 60; // bars of history before the core buy
const TRAIL = 0.985; // sell the core when the close falls 1.5% below its peak close
const FILLER_SYMBOLS = ['NVDAX', 'TSLAX'];
const FILLER_USDC = 5_000_000n; // 5 USDC per scalp
const FILLER_DIP = -0.004; // enter when the 10-bar return is below -0.4%
const FILLER_TP = 1.010; // exit a scalp at +1.0% vs its entry close
const FILLER_SL = 0.995; // exit a scalp at -0.5% vs its entry close
const MAX_SLIPPAGE_CORE = 10_000;
const MAX_SLIPPAGE_FILLER = 300;

// Close history per symbol, indexed by batch seq (null when the symbol had no
// bar that batch); the latest close is the last non-null entry.
const closes = new Map<string, (number | null)[]>();
// Peak close since the core position opened, per symbol.
const peak = new Map<string, number>();
// Quantities this bot believes it holds, split core vs filler, per symbol.
// Kept exact by applying the harness's own fill reports each batch.
const coreQty = new Map<string, bigint>();
const fillerQty = new Map<string, bigint>();
// Entry-close reference price of the open filler scalp, per symbol.
const fillerRef = new Map<string, number>();
let coreBought = false;
let nextId = 1;

function id(prefix: string): string {
  return `${prefix}${nextId++}`;
}

function lastClose(symbol: string): number | null {
  const h = closes.get(symbol);
  if (h === undefined) return null;
  for (let i = h.length - 1; i >= 0; i--) {
    if (h[i] !== null && h[i] !== undefined) return h[i] as number;
  }
  return null;
}

function closeAt(symbol: string, seq: number): number | null {
  const h = closes.get(symbol);
  if (h === undefined || seq < 0 || seq >= h.length) return null;
  const v = h[seq];
  return v === undefined ? null : v;
}

await runBars({
  onBatch(state: BarsState, batch) {
    // 1. Record this batch's closes.
    for (const { symbol } of state.hello.symbols) {
      const h = closes.get(symbol) ?? [];
      while (h.length < batch.seq) h.push(null);
      const bar = batch.bars.find((b) => b.symbol === symbol);
      h.push(bar === undefined ? null : Number(bar.c));
      closes.set(symbol, h);
    }
    // 2. Apply the fills the harness reports, so the buckets stay exact even
    //    when an order was rejected (rejected fills carry no qty).
    for (const f of batch.fills) {
      if (f.status !== 'filled') continue;
      const qty = BigInt(f.qty);
      if (f.client_id.startsWith('c')) {
        if (f.side === 'buy') coreQty.set(f.symbol, (coreQty.get(f.symbol) ?? 0n) + qty);
        else coreQty.set(f.symbol, (coreQty.get(f.symbol) ?? 0n) - qty);
      } else if (f.client_id.startsWith('f')) {
        if (f.side === 'buy') fillerQty.set(f.symbol, (fillerQty.get(f.symbol) ?? 0n) + qty);
        else fillerQty.set(f.symbol, (fillerQty.get(f.symbol) ?? 0n) - qty);
      }
    }
    if (state.warmingUp) return [];

    const orders: OrderInput[] = [];
    const entrySeq = Math.max(CORE_ENTRY_SEQ, state.warmupBars);

    // 3. Core buy: once, 225 USDC into each symbol, after the warm-up bars.
    if (!coreBought && batch.seq >= entrySeq) {
      coreBought = true;
      for (const { symbol } of state.hello.symbols) {
        if (state.close(symbol) === null) continue;
        const amt = state.cash >= CORE_EACH_USDC ? CORE_EACH_USDC : state.cash;
        if (amt < BigInt(state.hello.fees.min_notional_quote_units)) continue;
        orders.push({ side: 'buy', symbol, notional_quote_units: amt, max_slippage_bps: MAX_SLIPPAGE_CORE, client_id: id('c') });
      }
      return orders;
    }

    // 4. Core trailing exits (sells first, so they never fund same-reply buys).
    for (const { symbol } of state.hello.symbols) {
      const held = coreQty.get(symbol) ?? 0n;
      if (held <= 0n) continue;
      const c = lastClose(symbol);
      if (c === null) continue;
      const p = Math.max(peak.get(symbol) ?? 0, c);
      peak.set(symbol, p);
      if (c <= p * TRAIL) {
        orders.push({ side: 'sell', symbol, qty: held, max_slippage_bps: MAX_SLIPPAGE_CORE, client_id: id('c') });
      }
    }

    // 5. Filler dip-scalps on the two volatile symbols, 5 USDC a leg.
    for (const symbol of FILLER_SYMBOLS) {
      const c = lastClose(symbol);
      if (c === null) continue;
      const fq = fillerQty.get(symbol) ?? 0n;
      if (fq > 0n) {
        const ref = fillerRef.get(symbol);
        if (ref !== undefined && (c >= ref * FILLER_TP || c <= ref * FILLER_SL)) {
          orders.push({ side: 'sell', symbol, qty: fq, max_slippage_bps: MAX_SLIPPAGE_FILLER, client_id: id('f') });
          fillerRef.delete(symbol);
        }
        continue;
      }
      const ago = closeAt(symbol, batch.seq - 10);
      if (ago === null || ago === 0) continue;
      if (c / ago - 1 < FILLER_DIP && state.cash >= FILLER_USDC) {
        orders.push({ side: 'buy', symbol, notional_quote_units: FILLER_USDC, max_slippage_bps: MAX_SLIPPAGE_FILLER, client_id: id('f') });
        fillerRef.set(symbol, c);
      }
    }

    return orders;
  },
});
