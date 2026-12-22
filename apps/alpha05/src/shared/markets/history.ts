import { fillFrom, type Fill } from '../desk/tape';
import type { Market } from '../desk/markets';
import { IndexerUnavailable, type IndexerClient } from '../reads/world/indexerClient';
import { wireWhole } from '../reads/world/wire';

export const DAY = 86400;
export const HISTORY_DAYS = 90;
const PAGE_SIZE = 200;
const MAX_PAGES = 10;
type Pair = Pick<Market, 'lending' | 'collateral'>;
type Loan = Fill & { durationDays: number; principal: bigint };
type Page = { chainId: number; loans: Record<string, unknown>[]; nextBefore: number | null;
  scope: { lendingAsset: string; collateralAsset: string; durationDays: null; excludeSaleVehicles: boolean } };

// Fetch the pair directly. Closed terms need not appear in today's order book.
export async function readHistory(indexer: IndexerClient, chainId: number, pair: Pair, today: number, signal?: AbortSignal) {
  const lendingAsset = pair.lending.toLowerCase();
  const collateralAsset = pair.collateral.toLowerCase();
  const query = new URLSearchParams({ chainId: String(chainId), lendingAsset, collateralAsset,
    limit: String(PAGE_SIZE), excludeSaleVehicles: '1' });
  const loans: Loan[] = [];
  const seen = new Set<bigint>();
  const first = today - (HISTORY_DAYS - 1) * DAY;
  let excluded = 0;
  let truncated = true;
  for (let page = 0; page < MAX_PAGES; page++) {
    const body = await indexer.getJson<Page>('/loans/recent?' + query, { signal });
    const scope = body.scope;
    if (body.chainId !== chainId || scope?.lendingAsset !== lendingAsset || scope.collateralAsset !== collateralAsset ||
        scope.durationDays !== null || scope.excludeSaleVehicles !== true || !Array.isArray(body.loans)) {
      throw new IndexerUnavailable('shape', 'Expected pair history.');
    }
    let older = false;
    for (const row of body.loans) {
      try {
        const start = wireWhole(row.startAt);
        if (!start || start >= today + DAY) throw new Error('Invalid date');
        if (start < first) { older = true; continue; }
        const durationDays = wireWhole(row.marketDurationDays);
        const fill = fillFrom(row, { ...pair, durationDays });
        if (!durationDays || fill.rateBps > BigInt(Number.MAX_SAFE_INTEGER) || !fill.principal || seen.has(fill.loanId)) throw new Error('Incomplete or duplicate loan');
        seen.add(fill.loanId);
        loans.push({ ...fill, durationDays, principal: fill.principal });
      } catch {
        excluded++;
      }
    }
    // Loan IDs increase at origination. Pages are newest first.
    if (older || body.nextBefore === null) { truncated = false; break; }
    const before = wireWhole(body.nextBefore);
    if (!before || before >= Number(query.get('before') ?? Infinity)) break;
    query.set('before', String(before));
  }
  return { loans, excluded, truncated };
}

export function comparisonRange(days: number) {
  const tolerance = Math.floor(days / 10);
  return { min: days - tolerance, max: days + tolerance };
}

function weighted(loans: Loan[]) {
  const volume = loans.reduce((sum, l) => sum + l.principal, 0n);
  const total = loans.reduce((sum, l) => sum + l.principal * l.rateBps, 0n);
  return { volume, apr: (total + volume / 2n) / volume, count: loans.length };
}

export function dailyRates(loans: Loan[], days: number | null) {
  const range = days && comparisonRange(days);
  const groups = new Map<number, Loan[]>();
  for (const loan of loans) {
    const t = Math.floor(loan.startAt / DAY) * DAY;
    const group = groups.get(t) ?? [];
    group.push(loan);
    groups.set(t, group);
  }
  return [...groups].sort(([a], [b]) => a - b).map(([t, group]) => {
    group.sort((a, b) => a.startAt - b.startAt || (a.loanId < b.loanId ? -1 : a.loanId > b.loanId ? 1 : 0));
    const open = group[0]!.rateBps;
    const close = group[group.length - 1]!.rateBps;
    const high = group.reduce((v, l) => l.rateBps > v ? l.rateBps : v, open);
    const low = group.reduce((v, l) => l.rateBps < v ? l.rateBps : v, open);
    const matches = range ? group.filter(l => l.durationDays >= range.min && l.durationDays <= range.max) : [];
    return { t, open, close, high, low, loans: group, ...weighted(group), similar: matches.length ? weighted(matches) : null };
  });
}
export type RateDay = ReturnType<typeof dailyRates>[number];

// Each distinct agreed term gets one observation across the same history.
// Averages of daily APRs would give quiet days too much weight.
export function ratesByDuration(loans: Loan[], days: number | null) {
  const range = days && comparisonRange(days);
  const groups = new Map<number, Loan[]>();
  for (const loan of loans) {
    const group = groups.get(loan.durationDays) ?? [];
    group.push(loan);
    groups.set(loan.durationDays, group);
  }
  return [...groups].sort(([a], [b]) => a - b).map(([term, group]) => ({
    term, ...weighted(group), highlighted: !!range && term >= range.min && term <= range.max,
  }));
}
