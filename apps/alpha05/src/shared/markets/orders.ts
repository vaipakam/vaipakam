import { getAddress, isAddress, zeroAddress } from 'viem';
import { quoteRate, openAmount } from '../desk/markets';
import { intentTermDays, type IntentSummary } from '../offers/intents';
import { lapsed, type BookRow } from '../offers/book';
import { ASSET_ERC20 } from '../positions/model';
import { fitsWindow } from './window';
import { FILL_PARTIAL } from '../offers/acceptTerms';

type Hex = `0x${string}`;
type Pair = { lending: Hex; collateral: Hex };
export function pairQuery(pair: Pair, chainId: number, borrow: boolean, date = '') {
  return new URLSearchParams({ chain: String(chainId), lending: pair.lending, collateral: pair.collateral,
    side: borrow ? 'borrow' : 'lend', ...(date && { date }) });
}
export function urlPair(q: URLSearchParams, chainId: number): Pair | undefined {
  const a = q.get('lending'), b = q.get('collateral');
  if (q.get('chain') !== String(chainId) || !a || !b || !isAddress(a) || !isAddress(b) ||
    getAddress(a) === getAddress(b) || a === zeroAddress || b === zeroAddress) return;
  return { lending: getAddress(a), collateral: getAddress(b) };
}

export type Order = Pair & {
  kind: 'offer' | 'request' | 'auto'; owner: Hex; rate: bigint; amount: bigint; days: number;
  prorata?: boolean; partial?: boolean; offer?: BookRow; intent?: IntentSummary;
};

export function postedOrder(o: BookRow, now: number): Order | null {
  if (o.kind !== 'plain' || o.makerTerms === 'not-current' || o.moved || lapsed(o, now) ||
      o.assetType !== ASSET_ERC20 || o.collateralKind !== 'single' || o.collateralAssetType !== ASSET_ERC20 || !openAmount(o) ||
      o.durationDays < 1n || (o.offerType !== 0 && o.offerType !== 1)) return null;
  return { lending: o.lendingAsset, collateral: o.collateralAsset, kind: o.offerType === 0 ? 'offer' : 'request',
    owner: o.creator, rate: quoteRate(o), amount: openAmount(o), days: Number(o.durationDays), offer: o,
    prorata: o.useFullTermInterest === undefined ? undefined : !o.useFullTermInterest,
    partial: o.fillMode === undefined ? undefined : o.fillMode === FILL_PARTIAL };
}

export function autoOrder(i: IntentSummary, at: bigint): Order | null {
  const room = i.maxExposure - i.livePrincipal;
  const amount = room < i.couldFill ? room : i.couldFill;
  const days = intentTermDays(i, at);
  if (days < 1 || amount <= 0n || amount < i.minFillAmount) return null;
  return { lending: i.lendingAsset, collateral: i.collateralAsset, kind: 'auto', owner: i.owner,
    rate: i.minRateBps, amount, days, prorata: i.acceptsProRata, intent: i };
}

export function fitsOrder(o: Order, days: number | null, pro: boolean, partial: boolean) {
  if ((pro && !o.prorata) || (partial && !o.partial)) return false;
  if (days === null) return true;
  if (o.offer) return fitsWindow(o.offer, days, o.kind === 'offer');
  // An instruction caps duration. Shorter full-term requests also fit.
  return o.days >= days;
}

/** The creator remains the funding address after an offer token moves.
 * Only a current inventory read can establish that this wallet holds it. */
export function personalRole(order: Order, account: string | undefined, held: ReadonlySet<bigint>) {
  if (!account) return null;
  if (order.offer && held.has(order.offer.id)) return 'held';
  if (account.toLowerCase() !== order.owner.toLowerCase()) return null;
  return order.offer ? 'created' : 'yours';
}
