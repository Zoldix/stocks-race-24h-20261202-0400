// Sunpatch Trading — a slow cross-sectional momentum rotation for the xStocks race.
//
// Design (measured on the kit's dev window against every kit baseline):
//   - The tape is quiet: a full round trip costs ~42 bps in fees, slippage and impact, and
//     most one-hour moves are smaller than that. Fast strategies (the kit's ema-cross,
//     adx-momentum, momentum and rsi-bollinger baselines) all bleed fees and finish deep
//     negative on the dev window; only multi-hour drift capture survives the costs.
//   - So this bot trades rarely and deliberately. Once an hour it ranks the four assets by
//     their trailing 240-bar (4 h) return and holds the top two whose return clears
//     +0.2%, each at a 45%-of-equity target weight. A held asset that leaves the target
//     set is sold in full; a target asset held below 85% of its target weight is topped
//     back up to target (weight maintenance inside the trend, never averaging into an
//     asset the ranking has dropped).
//   - Nothing else trades: no intraday exits, no stop orders, no dip buying. On the dev
//     window that discipline is worth more than any reaction speed — it finishes ahead of
//     every kit baseline while the four active ones lose $32-$65 each.
//   - Orders cap slippage at 200 bps past the deciding close: far above the modelled
//     5 bps slippage plus single-digit impact at these sizes, so a rebalance is never
//     refused over a one-minute gap, and never filled through a genuine dislocation.
//   - Deterministic: closes only, float64 + - * / and comparisons, no clock, no
//     randomness, no environment. The same bars give the same orders, run after run.

import { runBars, type Bar, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

/** Trailing-return lookback in bars (4 hours of one-minute bars). */
const LOOKBACK = 240;
/** Rebalance cadence in bars (once an hour). */
const REBALANCE_EVERY = 60;
/** How many of the strongest assets to hold at once. */
const TOP_K = 2;
/** A target asset's trailing return must clear this (in price-ratio units) to be held. */
const MIN_RETURN = 0.002;
/** Target weight per held asset, as a share of equity (the cap is 50%). */
const TARGET_WEIGHT = 0.45;
/** Top a held target back up when it sits below this share of its target weight. */
const TOP_UP_BELOW = 0.85;
/** Slippage cap on every order, in bps past the close it was decided on. */
const MAX_SLIPPAGE_BPS = 200;

/** Every close each symbol has shown, oldest first; a gap adds nothing. */
const closes = new Map<string, number[]>();

function push(bar: Bar): void {
  let list = closes.get(bar.symbol);
  if (list === undefined) closes.set(bar.symbol, (list = []));
  list.push(Number(bar.c));
}

/** The symbol's trailing return over the lookback, or null before it has the history. */
function trailingReturn(symbol: string): number | null {
  const list = closes.get(symbol);
  if (list === undefined || list.length <= LOOKBACK) return null;
  return list[list.length - 1]! / list[list.length - 1 - LOOKBACK]! - 1;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) push(bar);
    if (state.warmingUp) return [];
    if (state.seq < LOOKBACK || state.seq % REBALANCE_EVERY !== 0) return [];

    const { caps, fees } = state.hello;
    const returns = new Map<string, number>();
    for (const { symbol } of state.hello.symbols) {
      const r = trailingReturn(symbol);
      if (r !== null) returns.set(symbol, r);
    }
    if (returns.size === 0) return [];

    const ranked = [...returns.entries()].sort((a, b) => b[1] - a[1]);
    const target = new Set(
      ranked
        .slice(0, TOP_K)
        .filter(([, r]) => r > MIN_RETURN)
        .map(([symbol]) => symbol),
    );

    const orders: (SellInput | BuyInput)[] = [];
    // Sells first: everything held that the ranking no longer wants.
    for (const { symbol } of state.hello.symbols) {
      const held = state.positions.get(symbol);
      if (held !== undefined && !target.has(symbol)) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }

    // Buys: build or top up each target asset toward its target weight, strongest first.
    const want = (state.equity * BigInt(Math.round(TARGET_WEIGHT * 10_000))) / 10_000n;
    let cash = state.cash;
    for (const [symbol] of ranked) {
      if (!target.has(symbol) || orders.length >= caps.max_orders_per_bar) continue;
      const held = state.positions.get(symbol);
      const current = held !== undefined ? state.value(symbol, held.qty) : 0n;
      if (held !== undefined && current * 100n >= want * BigInt(Math.round(TOP_UP_BELOW * 100))) continue;
      let amount = want - current;
      const room = state.weightRoom(symbol);
      if (room < amount) amount = room;
      if (cash < amount) amount = cash;
      if (amount < BigInt(fees.min_notional_quote_units)) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= amount;
    }
    return orders.slice(0, caps.max_orders_per_bar);
  },
});
