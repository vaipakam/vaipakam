import type { Market } from '../desk/markets';
import { standingReady, type IntentSummary, type IntentsRead, type StandingReady } from '../offers/intents';

type Assets = Pick<Market, 'lending' | 'collateral'>;
export interface PairMarket extends Assets {
  key: string;
  offers: number;
  requests: number;
  ask: bigint | null;
  bid: bigint | null;
  days: number[];
  standing: StandingReady | null;
}

/** One network per read. Never add capacity across slots, or add indexed
 * orders to an owner's funded balance. Rates describe independent quotes. */
export function pairMarkets(markets: readonly Market[], funded: Pick<IntentsRead, 'intents' | 'at' | 'pausedOwners'> | null, viewer?: `0x${string}`): PairMarket[] {
  const pairs = new Map<string, PairMarket>();
  const slots = new Map<string, IntentSummary[]>();
  function pair({ lending, collateral }: Assets) {
    const key = lending.toLowerCase() + ':' + collateral.toLowerCase();
    let row = pairs.get(key);
    if (!row) {
      row = { key, lending, collateral, offers: 0, requests: 0, ask: null, bid: null, days: [], standing: null };
      pairs.set(key, row);
    }
    return row;
  }
  for (const m of markets) {
    const row = pair(m);
    row.offers += m.lenderOffers;
    row.requests += m.borrowerOffers;
    if (m.lenderOffers && m.bestAskBps !== null && (row.ask === null || m.bestAskBps < row.ask)) row.ask = m.bestAskBps;
    if (m.borrowerOffers && m.bestBidBps !== null && (row.bid === null || m.bestBidBps > row.bid)) row.bid = m.bestBidBps;
    row.days.push(m.durationDays);
  }
  if (funded) {
    for (const i of funded.intents) {
      const key = pair({ lending: i.lendingAsset, collateral: i.collateralAsset }).key;
      if (!slots.has(key)) slots.set(key, []);
      slots.get(key)!.push(i);
    }
    for (const [key, group] of slots) {
      const row = pairs.get(key)!;
      row.standing = standingReady(group, row.lending, row.collateral, funded.at, {
        limited: false, unavailable: funded.pausedOwners, exclude: viewer,
      });
    }
  }
  return [...pairs.values()].filter((m) => m.offers || m.requests || m.standing);
}

export function headline(m: PairMarket, borrow: boolean): bigint | null {
  // Slot summaries omit market links. A stored minimum cannot price a loan
  // or establish that its reference is available for the requested term.
  return borrow ? m.ask : m.bid;
}

export function byRate(a: PairMarket, b: PairMarket, borrow: boolean): number {
  const x = headline(a, borrow);
  const y = headline(b, borrow);
  if (x === y) return a.key.localeCompare(b.key);
  if (x === null || y === null) return x === null ? 1 : -1;
  return (x < y ? -1 : 1) * (borrow ? 1 : -1);
}
