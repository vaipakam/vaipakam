/**
 * OFF-46 — the wallet's own offers, in every state the protocol reports:
 * every offer it ever created (the protocol's per-creator index, which keeps
 * a cancelled id) together with every offer whose position token it holds
 * now, read in one bulk call with the protocol's own state for each.
 *
 * A cancelled offer that never filled has its record cleared at the cancel,
 * so the protocol still calls it cancelled but no longer holds its terms;
 * the list says so instead of inventing them. An offer cancelled after a
 * partial fill keeps its record (and reads as filled). Rebuilding a cleared
 * offer's terms from its cancel event is not done here.
 */
import { type Abi, type PublicClient } from 'viem';
import { MetricsDashboardFacetABI, MetricsFacetABI } from '@vaipakam/contracts/abis';
import { inBatches, walkInventory } from '../positions/reads';
import { readPagedList } from '../vault/holdings';
import { readOfferDueBys } from '@vaipakam/lib/offerDueByRead';
import { readOfferHolder } from './parties';
import { OFFER_STATES, readOffer, readOfferRouteDead, type OfferState } from './reads';

type Hex = `0x${string}`;

const DASHBOARD = MetricsDashboardFacetABI as Abi;
const METRICS = MetricsFacetABI as Abi;

/** One offer's terms as the dashboard view returns them. */
export interface OfferTerms {
  id: bigint;
  offerType: number;
  accepted: boolean;
  createdAt: bigint;
  expiresAt: bigint;
  lendingAsset: Hex;
  assetType: number;
  amount: bigint;
  amountMax: bigint;
  interestRateBps: bigint;
  interestRateBpsMax: bigint;
  durationDays: bigint;
  /** #4734 — a dated request's due date; 0 when undated. Read per request
   *  by {@link readMyOffers}: the dashboard view does not carry it. */
  dueBy: bigint;
  tokenId: bigint;
  amountFilled: bigint;
  collateralAsset: Hex;
  collateralAssetType: number;
  collateralAmount: bigint;
  collateralTokenId: bigint;
  collateralQuantity: bigint;
  creator: Hex;
  quantity: bigint;
  positionTokenId: bigint;
  prepayAsset: Hex;
  fillMode: number;
  state: number;
}

export interface MyOffer {
  id: bigint;
  state: OfferState | 'unknown';
  /** Null when the protocol no longer holds the terms (cleared at cancel). */
  terms: OfferTerms | null;
  /** The wallet created it. */
  created: boolean;
  /** The wallet holds its position token now. */
  held: boolean;
  /** #3744 — whether the offer is the wallet's to cancel: it holds the
   *  token, or created it where the token carries nothing (`readOfferHolder`).
   *  Null for an offer not open, or when that was not read. */
  owns: boolean | null;
  /** #4245 — for an open offer, whether the route it is bound to is dead
   *  (it can never complete, and anyone may cancel it); null for an offer
   *  not open, or when the chain gave no answer. */
  routeDead: boolean | null;
}

export interface MyOffers {
  rows: MyOffer[];
  /** Both indexes were read to their end. */
  complete: boolean;
}

export function offerState(code: number): OfferState | 'unknown' {
  return OFFER_STATES[code] ?? 'unknown';
}

/** The wallet's offers, newest first. */
export async function readMyOffers(client: PublicClient, diamond: Hex, account: Hex): Promise<MyOffers> {
  const [created, held] = await Promise.all([
    readPagedList<bigint>(
      (offset, limit) =>
        client.readContract({ address: diamond, abi: METRICS, functionName: 'getUserOffersPaginated', args: [account, offset, limit] }) as Promise<
          readonly [readonly bigint[], bigint]
        >,
    ),
    walkInventory(client, diamond, account, 'getUserPositionOffersPaginated'),
  ]);
  const createdSet = new Set(created.assets.map((id) => id.toString()));
  const heldSet = new Set(held.rows.map((r) => r.id.toString()));
  const ids = [...new Set([...createdSet, ...heldSet])].map((id) => BigInt(id)).sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
  // The view answers position for position, so each row is matched to the
  // id it was asked for, not to the id it reports (a cleared record reports 0).
  const views = await inBatches(ids, async (chunk) => {
    const out = (await client.readContract({ address: diamond, abi: DASHBOARD, functionName: 'getOffersWithState', args: [chunk] })) as readonly Omit<OfferTerms, 'dueBy'>[];
    if (out.length !== chunk.length) throw new Error('offer view answered a different number of offers');
    return out;
  });
  // #4245 — the chain's dead-route verdict for each open offer (a wallet's
  // open offers are few: the protocol caps them). A failed read is unknown,
  // never a verdict, and never fails the list.
  const dead = await Promise.all(
    ids.map((id, i) => (offerState(Number(views[i]!.state)) === 'open' ? readOfferRouteDead(client, diamond, id).catch(() => null) : Promise.resolve(null))),
  );
  // An offer the wallet both posted and holds is its own. For the few it only
  // did one of, the offer itself says whose it is.
  const owns = await Promise.all(
    ids.map(async (id, i): Promise<boolean | null> => {
      const key = id.toString();
      if (offerState(Number(views[i]!.state)) !== 'open') return null;
      if (createdSet.has(key) && heldSet.has(key)) return true;
      try {
        const owner = await readOfferHolder(client, diamond, await readOffer(client, diamond, id));
        return owner.toLowerCase() === account.toLowerCase();
      } catch {
        return null;
      }
    }),
  );
  // #4734 — each request's due date; one that could not be read leaves the
  // row's terms unread (shown by number only), never its stored term.
  const dueBys = await readOfferDueBys(client, diamond, views);
  const rows = ids.map((id, i): MyOffer => {
    const v = views[i]!;
    const dueBy = dueBys[i];
    return {
      id,
      state: offerState(Number(v.state)),
      terms: v.id === id && dueBy !== null && dueBy !== undefined ? { ...v, dueBy } : null,
      created: createdSet.has(id.toString()),
      held: heldSet.has(id.toString()),
      owns: owns[i] ?? null,
      routeDead: dead[i] ?? null,
    };
  });
  return { rows, complete: created.complete && held.complete };
}

/** #4245 — what Your offers states about an open offer's route: `dead`
 *  (it can never complete), `unread` (the chain gave no verdict, shown as
 *  unknown, never as live), or nothing. The chain answers a plain offer with
 *  a plain `false`, so a missing verdict is always a failed read. */
export function rowRouteVerdict(o: Pick<MyOffer, 'state' | 'routeDead'>): 'dead' | 'unread' | null {
  if (o.state !== 'open') return null;
  return o.routeDead === true ? 'dead' : o.routeDead === null ? 'unread' : null;
}

/** The filter chips the list offers, in order. */
export const OFFER_FILTERS = ['open', 'accepted', 'sale-consumed', 'expired', 'cancelled', 'all'] as const;
export type OfferFilter = (typeof OFFER_FILTERS)[number];

/** Whether a row shows under a chip: each state under its own. A request
 *  consumed by its parallel sale opened no loan, so it is never counted as
 *  filled. */
export function inFilter(o: MyOffer, f: OfferFilter): boolean {
  return f === 'all' || o.state === f;
}

export function filterCounts(rows: readonly MyOffer[]): Record<OfferFilter, number> {
  return Object.fromEntries(OFFER_FILTERS.map((f) => [f, rows.filter((r) => inFilter(r, f)).length])) as Record<OfferFilter, number>;
}
