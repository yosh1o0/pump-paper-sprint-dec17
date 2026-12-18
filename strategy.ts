// Broad-flow momentum sniper for the 6-hour Pump.fun paper replay.
//
// Most fresh curves die; the ones that pay show broad participation
// before they run. So this bot only buys a coin once many distinct
// wallets are buying, buy lamports dominate sell lamports by a wide
// margin, real SOL (not dust) is flowing in, and the curve price has
// climbed steadily off its first print without going vertical or
// rolling over from its peak. Stakes are small slices of the 10 SOL
// paper bankroll and always inside the per-order size cap. Every
// position carries hard exits: take-profit, stop-loss, a trailing
// give-back rule, a sell-pressure flip, and a slot time stop. If the
// clean setup has not produced 20 distinct traded coins deep into the
// window, the entry bar relaxes a notch so the distinct-mints
// guardrail is met. One entry attempt per coin, ever. The strategy is
// a pure function of the event stream, so two runs agree byte for byte.

import {
  LAMPORTS_PER_SOL,
  runBot,
  type BuyInput,
  type OrderInput,
  type SellInput,
} from './vendor/makefun-bot.ts';

const MAX_STAKE = (LAMPORTS_PER_SOL * 3n) / 20n; // 0.15 SOL per coin at most
const MIN_STAKE = LAMPORTS_PER_SOL / 100n; // 0.01 SOL: below this fees eat the edge
const TAKE_PROFIT = 0.35;
const STOP_LOSS = 0.14;
const TRAIL_ARM = 1.18; // trailing rule arms once up 18% from entry
const TRAIL_GIVEBACK = 0.8; // exit if price falls to 80% of the peak
const TIME_STOP_SLOTS = 2400; // roughly sixteen minutes of slots
const MAX_SLIPPAGE_BPS = 1200;
const DISTINCT_TARGET = 20;
const RESERVE = (LAMPORTS_PER_SOL * 7n) / 2n; // keep 3.5 SOL back for later setups

interface Flow {
  buys: number;
  sells: number;
  buyLamports: bigint;
  sellLamports: bigint;
  buyers: Set<string>;
  firstPrice: number;
  lastPrice: number;
  peakPrice: number;
  lastSlot: number;
  traded: boolean;
}

const flows = new Map<string, Flow>();
const attempted = new Set<string>();
const entrySlot = new Map<string, number>();
const entryPrice = new Map<string, number>();
let distinctTraded = 0;
let batchesSeen = 0;

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  // Scale both sides down before the float division to stay precise.
  return Number(virtualQuote / 1000n) / Number(virtualToken / 1000n + 1n);
}

function flow(mint: string): Flow {
  let f = flows.get(mint);
  if (f === undefined) {
    f = {
      buys: 0,
      sells: 0,
      buyLamports: 0n,
      sellLamports: 0n,
      buyers: new Set(),
      firstPrice: 0,
      lastPrice: 0,
      peakPrice: 0,
      lastSlot: 0,
      traded: false,
    };
    flows.set(mint, f);
  }
  return f;
}

export async function run(): Promise<void> {
  await runBot({
    onBatch(state, batch) {
      batchesSeen++;
      const touched = new Set<string>();
      for (const e of batch.events) {
        const f = flow(e.mint);
        f.lastSlot = e.slot;
        touched.add(e.mint);
        if (e.event === 'TradeEvent') {
          const amount = BigInt(e.quote_amount || e.sol_amount || '0');
          if (e.is_buy) {
            f.buys++;
            f.buyLamports += amount;
            f.buyers.add(e.user);
          } else {
            f.sells++;
            f.sellLamports += amount;
          }
          const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
          if (p > 0) {
            if (f.firstPrice === 0) f.firstPrice = p;
            f.lastPrice = p;
            if (p > f.peakPrice) f.peakPrice = p;
          }
        }
      }

      const orders: OrderInput[] = [];
      const tx = state.txFeeLamports();

      // Exits first: mark every holding against its curve reserves.
      for (const [mint, holding] of state.positions) {
        const curve = state.curves.get(mint);
        const f = flows.get(mint);
        if (curve === undefined || curve.complete) continue;
        const p = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        const entry = entryPrice.get(mint);
        const since = entrySlot.get(mint) ?? batch.slot;
        let exit = false;
        if (entry !== undefined && entry > 0 && p > 0) {
          const gain = p / entry - 1;
          if (gain >= TAKE_PROFIT || gain <= -STOP_LOSS) exit = true;
          if (
            f !== undefined &&
            f.peakPrice > entry * TRAIL_ARM &&
            p < f.peakPrice * TRAIL_GIVEBACK
          ) {
            exit = true;
          }
        }
        if (batch.slot - since >= TIME_STOP_SLOTS) exit = true;
        if (f !== undefined && f.sells > f.buys + 2 && f.sellLamports > f.buyLamports) {
          exit = true;
        }
        if (exit && holding.token_amount > 0n) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: holding.token_amount,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          } satisfies SellInput);
          entrySlot.delete(mint);
          entryPrice.delete(mint);
        }
      }
      if (orders.length > 0) return orders.slice(0, state.hello.caps.max_orders_per_batch);

      // Entries: rank freshly touched curves by buy-pressure quality.
      const slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();
      if (slotsFree <= 0) return [];
      const relaxed = distinctTraded < DISTINCT_TARGET && batchesSeen > 3000;
      const minBuyers = relaxed ? 4 : 6;
      const minRatio = relaxed ? 1.8 : 2.5;
      const minFlow = relaxed ? LAMPORTS_PER_SOL / 3n : LAMPORTS_PER_SOL / 2n;

      const candidates: { mint: string; quality: number }[] = [];
      for (const mint of touched) {
        if (state.positions.has(mint) || attempted.has(mint)) continue;
        const f = flows.get(mint);
        const curve = state.curves.get(mint);
        if (f === undefined || curve === undefined || curve.complete) continue;
        if (f.buyers.size < minBuyers) continue;
        // Broad participation also means sellers are not churning the
        // curve: a coin with more sells than buys is distribution, not
        // accumulation, however large the buy lamports look.
        if (f.sells > f.buys) continue;
        if (f.buyLamports < minFlow) continue;
        const ratio =
          f.sellLamports === 0n ? 99 : Number(f.buyLamports) / Number(f.sellLamports);
        if (ratio < minRatio) continue;
        if (f.firstPrice <= 0 || f.lastPrice <= 0) continue;
        const climb = f.lastPrice / f.firstPrice;
        if (climb < 1.2 || climb > 3.5) continue; // steady climb, not a vertical spike
        if (f.lastPrice < f.peakPrice * 0.88) continue; // already rolling over
        if (state.maxBuyLamports(mint) < MIN_STAKE) continue;
        const quality =
          Math.log1p(Number(f.buyLamports) / 1e9) * Math.min(ratio, 6) * f.buyers.size;
        candidates.push({ mint, quality });
      }
      candidates.sort((a, b) => b.quality - a.quality);

      let free = state.freeCashLamports();
      const buys: BuyInput[] = [];
      for (const c of candidates) {
        if (buys.length >= Math.min(slotsFree, state.hello.caps.max_orders_per_batch)) break;
        const cap = state.maxBuyLamports(c.mint);
        const stake = cap < MAX_STAKE ? cap : MAX_STAKE;
        if (free - stake - tx < RESERVE && distinctTraded >= DISTINCT_TARGET) continue;
        if (stake < MIN_STAKE || free < stake + tx) continue;
        attempted.add(c.mint);
        buys.push({
          side: 'buy',
          mint: c.mint,
          quote_lamports: stake,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
        free -= stake + tx;
        const f = flows.get(c.mint);
        if (f !== undefined && !f.traded) {
          f.traded = true;
          distinctTraded++;
        }
        entrySlot.set(c.mint, batch.slot);
        if (f !== undefined) entryPrice.set(c.mint, f.lastPrice);
      }
      return buys;
    },
  });
}
