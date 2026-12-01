// Dip-bot for the make.fun BTC 24h race (CBBTC, paper money only).
//
// Strategy: buy the dip, full size. Enter when price is >= 110 bps below the
// rolling 120-bar high, within 5 bps of the rolling 10-bar low, and ticking
// up. Exit on a -250 bps disaster stop, a +400 bps take-profit, or a stale
// exit after 900 bars with < +100 bps. 240-bar cooldown after a stop-out.
//
// Revision: explicit pending-order accounting keyed by client_id (kind plus
// the bar each order was decided on); fills applied from the fill record
// itself (fill price from fill.price, bar from fill.fill_bar); a per-batch
// reconciliation guard that treats state.positions as the source of truth
// for qty; a cost-basis fallback price when no fill record was seen; and a
// minimum-notional guard on buys. Pure BigInt math only: no clock,
// randomness, env, network, or file access, so two runs on the same data
// produce byte-identical orders.

import { runBars } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 500;

const HISTORY_BARS = 120;
const LOW_BARS = 10;
const DIP_BPS = 110n; // min dip below the 120-bar high, in bps
const LOW_TOL_BPS = 5n; // max distance above the 10-bar low, in bps
const STOP_BPS = -250n; // disaster stop, in bps
const TP_BPS = 400n; // take-profit, in bps
const STALE_BARS = 900;
const STALE_MAX_BPS = 100n; // stale exit only if return is below this, in bps
const COOLDOWN_BARS = 240; // bars to wait after a disaster stop-out
const MIN_NOTIONAL_QUOTE_UNITS = 1000000n; // $1 in quote units (USDC, 6 dp)

// Prices at price_scale 5 (p / 10^5 USDC), quantities at qty_scale 8
// (q / 10^8 BTC), quote USDC at 6 decimals: a quantity's value in quote
// units is qty * price / 10^7.
const QUOTE_PER_QTY_PRICE = 10000000n;

type PendingOrder = {
  kind: 'buy' | 'sell';
  disaster: boolean; // sell only: was this order a disaster stop?
  decidedBar: number; // state.seq of the batch the order was decided on
};

const closes: bigint[] = [];
const highs: bigint[] = [];
const lows: bigint[] = [];

// Orders decided but not yet confirmed by a fill/rejection, keyed by client_id.
const pending = new Map<string, PendingOrder>();

let fillPrice: bigint | null = null; // fill price of the current position
let buyBar = -1; // seq at which the current position's buy filled
let lastStopBar = -1000000; // seq of the most recent disaster-stop sell fill

function maxOf(xs: bigint[]): bigint {
  let m = xs[0];
  for (const x of xs) if (x > m) m = x;
  return m;
}

function minOf(xs: bigint[]): bigint {
  let m = xs[0];
  for (const x of xs) if (x < m) m = x;
  return m;
}

function clearTrackedPosition(): void {
  fillPrice = null;
  buyBar = -1;
}

function hasPending(kind: 'buy' | 'sell'): boolean {
  for (const v of pending.values()) if (v.kind === kind) return true;
  return false;
}

// Best-effort read of the fill price from a fill record; null when absent.
// The canonical field is `price`; the rest are defensive fallbacks.
function fillPriceFromRecord(fill: any): bigint | null {
  const cand =
    fill?.price ??
    fill?.fill_price ??
    fill?.fillPrice ??
    fill?.px ??
    fill?.execution_price ??
    fill?.exec_price;
  if (cand === undefined || cand === null) return null;
  try {
    return BigInt(cand);
  } catch {
    return null;
  }
}

// Best-effort read of the fill bar from a fill record; null when absent.
function fillBarFromRecord(fill: any): number | null {
  const fb = fill?.fill_bar ?? fill?.fillBar ?? fill?.bar;
  if (typeof fb === 'number' && Number.isSafeInteger(fb)) return fb;
  if (typeof fb === 'string' && /^-?\d+$/.test(fb)) {
    const n = Number(fb);
    if (Number.isSafeInteger(n)) return n;
  }
  return null;
}

// Cost-derived price: value in quote units = qty * price / 10^7,
// so price = cost * 10^7 / qty.
function costDerivedPrice(pos: { qty: bigint; cost: bigint }): bigint | null {
  if (pos.qty <= 0n || pos.cost <= 0n) return null;
  return (pos.cost * QUOTE_PER_QTY_PRICE) / pos.qty;
}

await runBars({
  onBatch(state, batch) {
    const orders: any[] = [];

    // 1. Apply fills/rejections of previously decided orders to tracked state.
    const fills = batch?.fills ?? [];
    for (const fill of fills) {
      const id = String(fill?.client_id ?? '');
      const p = pending.get(id);
      if (!p) continue; // unknown id: the reconciliation guard below covers it
      pending.delete(id);
      if (fill.status !== 'filled') continue; // rejected: position unchanged
      // Fills land one bar after the decision (latency_bars 1); the fill's
      // own fill_bar is authoritative, the decided bar + 1 is the fallback.
      const fBar = fillBarFromRecord(fill) ?? p.decidedBar + 1;
      if (p.kind === 'buy') {
        let fp = fillPriceFromRecord(fill);
        if (fp === null) {
          const posNow = state.positions.get(SYMBOL);
          if (posNow) fp = costDerivedPrice(posNow);
        }
        fillPrice = fp;
        buyBar = fBar;
      } else {
        // Sell filled: position is closed.
        if (p.disaster) lastStopBar = fBar;
        clearTrackedPosition();
      }
    }

    // 2. Record this bar.
    const bar = batch?.bars?.[0];
    if (!bar) return orders;
    const c = BigInt(bar.c);
    const h = BigInt(bar.h);
    const l = BigInt(bar.l);
    closes.push(c);
    highs.push(h);
    lows.push(l);

    if (state.warmingUp) return orders;

    // 3. Reconciliation guard: the harness account is the source of truth
    // for qty. It is already folded in for this batch, so a fill reported
    // above is reflected here too.
    const pos = state.positions.get(SYMBOL);
    const qty = pos ? pos.qty : 0n;
    if (qty <= 0n) {
      // Flat per the harness: any tracked position is stale — clear it.
      clearTrackedPosition();
    } else if (fillPrice === null || buyBar < 0) {
      // Holding per the harness but tracking nothing (e.g. a fill arrived
      // while the pending map was inconsistent): adopt the harness position.
      if (fillPrice === null && pos) fillPrice = costDerivedPrice(pos);
      if (buyBar < 0) buyBar = state.seq;
    }

    if (qty > 0n) {
      // Holding: evaluate exits. A sell is emitted only when the harness
      // holds qty AND we track the position (fill price known, or the
      // cost-derived fallback); if they disagree, the guard above has
      // already reconciled toward the harness, and a still-unknown entry
      // price means no exit math is possible — skip, never crash.
      const effFill: bigint | null =
        fillPrice ?? (pos ? costDerivedPrice(pos) : null);
      if (effFill !== null && effFill > 0n) {
        const retBps = ((c - effFill) * 10000n) / effFill;
        if (!hasPending('sell')) {
          let sell = false;
          let disaster = false;
          if (retBps <= STOP_BPS) {
            sell = true;
            disaster = true;
          } else if (retBps >= TP_BPS) {
            sell = true;
          } else if (state.seq - buyBar >= STALE_BARS && retBps < STALE_MAX_BPS) {
            sell = true;
          }
          if (sell) {
            const id = state.clientId();
            pending.set(id, { kind: 'sell', disaster, decidedBar: state.seq });
            orders.push({
              side: 'sell',
              symbol: SYMBOL,
              qty,
              max_slippage_bps: MAX_SLIPPAGE_BPS,
              client_id: id,
            });
          }
        }
      }
      return orders;
    }

    // Flat: evaluate entry. Never buy while a buy is still pending, and
    // never buy dust: cash must cover the $1 minimum notional.
    if (hasPending('buy')) return orders;
    if (state.cash < MIN_NOTIONAL_QUOTE_UNITS) return orders;
    if (closes.length < HISTORY_BARS) return orders;

    const high120 = maxOf(highs.slice(-HISTORY_BARS));
    const low10 = minOf(lows.slice(-LOW_BARS));
    const prevC = closes[closes.length - 2];

    const dipBps = ((high120 - c) * 10000n) / high120;
    const nearLow = c >= (low10 * (10000n + LOW_TOL_BPS)) / 10000n;
    const uptick = c > prevC;
    const cooled = state.seq - lastStopBar >= COOLDOWN_BARS;

    if (dipBps >= DIP_BPS && nearLow && uptick && cooled) {
      const id = state.clientId();
      pending.set(id, { kind: 'buy', disaster: false, decidedBar: state.seq });
      orders.push({
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: state.cash,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
        client_id: id,
      });
    }

    return orders;
  },
});
