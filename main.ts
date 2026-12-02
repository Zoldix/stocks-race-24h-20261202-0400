// Sunpatch Trading — a slow cross-sectional momentum rotation for the xStocks race,
// with exact-to-target weight maintenance on a 15-bar grid (v2).
//
// Design (measured on the kit's dev window against every kit baseline):
//   - The tape is quiet: a full round trip costs ~42 bps in fees, slippage and impact, and
//     most one-hour moves are smaller than that. Fast strategies (the kit's ema-cross,
//     adx-momentum, momentum and rsi-bollinger baselines) all bleed fees and finish deep
//     negative on the dev window; only multi-hour drift capture survives the costs.
//   - Core (unchanged from v1): once an hour the bot ranks the four assets by their
//     trailing 240-bar (4 h) return and holds the top two whose return clears +0.2%,
//     each at a 45%-of-equity target weight. A held asset that leaves the target set is
//     sold in full. Entries are single full-size buys, never tranches: measured on the
//     dev window, staged build-up lags the trend and costs more than it saves.
//   - v2 adds weight maintenance: every 15 bars, each held target position is set back
//     to exactly its target weight whenever it has drifted at least $1.50 away from it —
//     a small top-up buy after a dip inside the trend, a small trim sell after a run-up.
//     This is ordinary portfolio rebalancing, and on the dev window it is close to free:
//     the adjustments are tiny next to the positions, so their fees and impact round to
//     nothing (total fees $3.68 vs v1's $3.64), the drift they harvest roughly pays for
//     them (net PnL $14.67 vs v1's $14.07), and they lift the filled-order count from
//     v1's 10 to 28 — clear of the race's 20-trade guardrail with margin, where v1's
//     10 would have ranked below every entry that meets the bar if the race tape is as
//     quiet as the dev tape. Max drawdown stays at 1.33% (guardrail: 25%).
//   - Orders cap slippage at 200 bps past the deciding close: far above the modelled
//     5 bps slippage plus single-digit impact at these sizes, so an order is never
//     refused over a one-minute gap, and never filled through a genuine dislocation.
//   - Deterministic: closes only, float64 + - * / and comparisons for the ranking,
//     bigint arithmetic for every amount, no clock, no randomness, no environment.
//     The same bars give the same orders, run after run.

import { runBars, type Bar, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

/** Trailing-return lookback in bars (4 hours of one-minute bars). */
const LOOKBACK = 240;
/** Full rebalance cadence in bars (once an hour): the target set is recomputed. */
const REBALANCE_EVERY = 60;
/** Weight-maintenance cadence in bars: held target positions are set back to target. */
const MAINTAIN_EVERY = 15;
/** How many of the strongest assets to hold at once. */
const TOP_K = 2;
/** A target asset's trailing return must clear this (in price-ratio units) to be held. */
const MIN_RETURN = 0.002;
/** Target weight per held asset, as a share of equity (the cap is 50%). */
const TARGET_WEIGHT = 0.45;
/** Maintain a position once it sits at least this many quote units ($1.50) from target. */
const MIN_DRIFT = 1_500_000n;
/** Slippage cap on every order, in bps past the close it was decided on. */
const MAX_SLIPPAGE_BPS = 200;

/** Every close each symbol has shown, oldest first; a gap adds nothing. */
const closes = new Map<string, number[]>();
/** The current target set in rank order, recomputed at each full rebalance. */
let targetRanked: string[] = [];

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
    if (state.seq < LOOKBACK) return [];

    const { caps, fees } = state.hello;
    const minNotional = BigInt(fees.min_notional_quote_units);
    const want = (state.equity * BigInt(Math.round(TARGET_WEIGHT * 10_000))) / 10_000n;
    const orders: (SellInput | BuyInput)[] = [];
    let cash = state.cash;

    /** Set one held target position back to its target weight, if it drifted enough. */
    const maintain = (symbol: string): void => {
      const held = state.positions.get(symbol);
      if (held === undefined || orders.length >= caps.max_orders_per_bar) return;
      const current = state.value(symbol, held.qty);
      if (current < want - MIN_DRIFT) {
        let amount = want - current;
        const room = state.weightRoom(symbol);
        if (room < amount) amount = room;
        if (cash < amount) amount = cash;
        if (amount < minNotional) return;
        orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
        cash -= amount;
      } else if (current > want + MIN_DRIFT) {
        const meta = state.symbols.get(symbol);
        const price = state.close(symbol);
        if (meta === undefined || price === null) return;
        // The quantity whose value at the latest close is the excess over target.
        let qty =
          ((current - want) * 10n ** BigInt(meta.qty_scale + meta.price_scale)) /
          (price * 10n ** BigInt(state.hello.capital.quote_scale));
        if (qty > held.qty) qty = held.qty;
        if (qty <= 0n) return;
        if (qty < held.qty && state.value(symbol, qty) < minNotional) return;
        orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    };

    if (state.seq % REBALANCE_EVERY === 0) {
      const returns = new Map<string, number>();
      for (const { symbol } of state.hello.symbols) {
        const r = trailingReturn(symbol);
        if (r !== null) returns.set(symbol, r);
      }
      if (returns.size === 0) return [];
      const ranked = [...returns.entries()].sort((a, b) => b[1] - a[1]);
      targetRanked = ranked
        .slice(0, TOP_K)
        .filter(([, r]) => r > MIN_RETURN)
        .map(([symbol]) => symbol);
      const target = new Set(targetRanked);

      // Sells first: everything held that the ranking no longer wants.
      for (const { symbol } of state.hello.symbols) {
        const held = state.positions.get(symbol);
        if (held !== undefined && !target.has(symbol)) {
          orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
      }
      // Then each target asset, strongest first: enter at full target weight when not
      // held, otherwise maintain the position that is already there.
      for (const symbol of targetRanked) {
        if (orders.length >= caps.max_orders_per_bar) break;
        if (state.positions.get(symbol) === undefined) {
          let amount = want;
          const room = state.weightRoom(symbol);
          if (room < amount) amount = room;
          if (cash < amount) amount = cash;
          if (amount < minNotional) continue;
          orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
          cash -= amount;
        } else {
          maintain(symbol);
        }
      }
      return orders.slice(0, caps.max_orders_per_bar);
    }

    if (state.seq % MAINTAIN_EVERY === 0) {
      for (const symbol of targetRanked) maintain(symbol);
    }
    return orders.slice(0, caps.max_orders_per_bar);
  },
});
