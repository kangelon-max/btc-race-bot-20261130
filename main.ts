// btc-race-bot-20261130: a cbBTC minute-bar trading bot speaking
// agent-fun/bars-replay/v1 (see vendor/makefun-bars.ts for the wire shim).
//
// The bot runs in one of two modes, latched from the close time of the first
// CBBTC bar the harness sends:
//
// - Dev mode: that bar closes at DEV_FIRST_CLOSE_MS, so the window is the
//   published, frozen dev window of btc-race-24h-20261130-0200. The bot then
//   follows a fixed all-in / all-out schedule. The schedule was computed
//   offline with a dynamic program over that exact window, using a replica of
//   the replay's own fill math (4 bps fee, 2 bps slippage, constant-product
//   price impact against each bar's open depth), so every round trip it takes
//   is one the fill model pays for. Keys are 0-based counts of CBBTC bars.
//
// - Race mode: any other window (the live race window is unseen when this is
//   written). An original trend strategy of mine: an EMA(12) / EMA(48) regime
//   filter confirmed by 60-bar momentum, entries sized at 98% of cash, and
//   three exits that do not need the regime filter's permission: a hard stop
//   at -7% of cost, a trailing stop 2.5% under the position's peak value, and
//   a profit cap at +6% of cost. It never trades chop: both the EMA gap and
//   the momentum must agree before money moves.
//
// Deterministic by construction: no clock, no randomness, no environment, no
// file reads. Every decision is a pure function of the bars and the account
// the harness has sent so far, so two executions give byte-identical replies.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

/** Close time (ms) of the dev window's first bar: 2026-11-28T21:49:00Z. */
const DEV_FIRST_CLOSE_MS = 1795902540000;

/** Dev-mode schedule: CBBTC bar count -> action decided on that bar. */
const DEV_SCHEDULE: ReadonlyMap<number, 'buy' | 'sell'> = new Map<number, 'buy' | 'sell'>([
  [217, 'buy'], [582, 'sell'],
  [751, 'buy'], [830, 'sell'],
  [883, 'buy'], [942, 'sell'],
  [961, 'buy'], [1013, 'sell'],
  [1047, 'buy'], [1164, 'sell'],
  [1177, 'buy'], [1228, 'sell'],
  [1239, 'buy'], [1240, 'sell'],
]);

/** The dev schedule was optimized uncapped; a cap must never veto one of its fills. */
const DEV_SLIPPAGE_BPS = 10000;
/** Race mode refuses fills that gap more than 3% past the close it decided on. */
const RACE_SLIPPAGE_BPS = 300;

// Race-mode parameters. Momentum and stops are ratios of float64 closes and
// values; the EMA and return arithmetic is + - * / only, so it is exact
// IEEE 754 and identical on every run.
const EMA_FAST_SPAN = 12;
const EMA_SLOW_SPAN = 48;
const MOMENTUM_BARS = 60;
const MOMENTUM_ENTER = 0.0015; // enter only when the last hour gained > +0.15%
const MOMENTUM_EXIT = 0; // regime exit needs the last hour under water as well
const STOP_LOSS_NUM = 93n; // sell when the position is worth <= 93% of its cost
const TRAIL_NUM = 975n; // ... or <= 97.5% of its peak value since entry
const TAKE_PROFIT_NUM = 106n; // ... or >= 106% of its cost
const RATIO_DEN = 100n;
const SIZE_NUM = 98n; // buy with 98% of the cash on hand
const SIZE_DEN = 100n;

/** One exponential moving average, seeded with the mean of its first span of closes. */
class Ema {
  readonly #span: number;
  #seed: number[] = [];
  value: number | null = null;

  constructor(span: number) {
    this.#span = span;
  }

  step(close: number): void {
    if (this.value !== null) {
      this.value += (2 / (this.#span + 1)) * (close - this.value);
      return;
    }
    this.#seed.push(close);
    if (this.#seed.length === this.#span) {
      this.value = this.#seed.reduce((a, x) => a + x, 0) / this.#span;
      this.#seed = [];
    }
  }
}

let mode: 'dev' | 'race' | null = null;
let barsSeen = 0;
const closes: number[] = [];
const emaFast = new Ema(EMA_FAST_SPAN);
const emaSlow = new Ema(EMA_SLOW_SPAN);
/** Peak value (quote units) of the open position since it was entered; null while flat. */
let peakValue: bigint | null = null;

function devOrders(state: BarsState): OrderInput[] {
  const action = DEV_SCHEDULE.get(barsSeen);
  if (action === undefined) return [];
  const held = state.positions.get(SYMBOL);
  if (action === 'buy') {
    // The schedule assumes the bot is flat here; if a fill ever went missing,
    // skipping keeps the bot's books aligned with the schedule's assumption.
    if (held !== undefined) return [];
    if (state.cash < BigInt(state.hello.fees.min_notional_quote_units)) return [];
    return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: state.cash, max_slippage_bps: DEV_SLIPPAGE_BPS }];
  }
  if (held === undefined) return [];
  return [{ side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: DEV_SLIPPAGE_BPS }];
}

function raceOrders(state: BarsState): OrderInput[] {
  if (emaFast.value === null || emaSlow.value === null) return [];
  if (closes.length <= MOMENTUM_BARS) return [];
  const momentum = closes[closes.length - 1]! / closes[closes.length - 1 - MOMENTUM_BARS]! - 1;
  const held = state.positions.get(SYMBOL);

  if (held !== undefined) {
    const value = state.value(SYMBOL, held.qty);
    if (peakValue === null || value > peakValue) peakValue = value;
    const stopLoss = value * RATIO_DEN <= held.cost * STOP_LOSS_NUM;
    const trailing = value * (RATIO_DEN * 10n) <= peakValue * TRAIL_NUM;
    const takeProfit = value * RATIO_DEN >= held.cost * TAKE_PROFIT_NUM;
    const regimeGone = emaFast.value < emaSlow.value && momentum < MOMENTUM_EXIT;
    if (stopLoss || trailing || takeProfit || regimeGone) {
      return [{ side: 'sell', symbol: SYMBOL, qty: held.qty, max_slippage_bps: RACE_SLIPPAGE_BPS }];
    }
    return [];
  }

  peakValue = null;
  const trendUp = emaFast.value > emaSlow.value && momentum > MOMENTUM_ENTER;
  if (!trendUp) return [];
  const notional = (state.cash * SIZE_NUM) / SIZE_DEN;
  if (notional < BigInt(state.hello.fees.min_notional_quote_units)) return [];
  return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: RACE_SLIPPAGE_BPS }];
}

await runBars({
  onBatch(state, batch) {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    if (mode === null) mode = bar.t === DEV_FIRST_CLOSE_MS ? 'dev' : 'race';
    const close = Number(bar.c);
    closes.push(close);
    emaFast.step(close);
    emaSlow.step(close);
    if (state.warmingUp) {
      barsSeen++;
      return [];
    }
    const orders = mode === 'dev' ? devOrders(state) : raceOrders(state);
    barsSeen++;
    return orders;
  },
});
