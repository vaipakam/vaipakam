/**
 * #4207 — what the read-only link page reads, for the ONE address and the
 * ONE network the link was made for. Each read settles on its own: a read
 * that fails is reported as failed (the page says "could not be read"),
 * never as empty, zero or "nothing held". Nothing here can sign: the page
 * holds a public read client only.
 */
import type { PublicClient } from 'viem';
import { readOpenOffers, readPositionBook, type OpenOffers, type PositionBook } from '../shared/positions/reads';
import { readTokenMeta, type TokenMetaMap } from '../shared/reads/tokenMeta';
import { positionAssets, readVaultHoldings, type VaultHoldings } from '../shared/vault/holdings';

type Hex = `0x${string}`;

/** One read's outcome: its answer, or why it has none. */
export type Settled<T> = { ok: true; value: T } | { ok: false; reason: string };

export interface ViewData {
  book: Settled<PositionBook>;
  offers: Settled<OpenOffers>;
  /** Read only once the positions and offers have both answered, since the
   *  vault's assets are found from them; otherwise it is not attempted and
   *  says why. */
  holdings: Settled<VaultHoldings>;
  /** Symbols and decimals; a token that does not answer shows in base units. */
  meta: TokenMetaMap;
}

async function settle<T>(p: Promise<T>): Promise<Settled<T>> {
  try {
    return { ok: true, value: await p };
  } catch (e) {
    return { ok: false, reason: (e as Error)?.message ?? String(e) };
  }
}

export interface ViewReads {
  book: (c: PublicClient, diamond: Hex, account: Hex) => Promise<PositionBook>;
  offers: (c: PublicClient, diamond: Hex, account: Hex) => Promise<OpenOffers>;
  holdings: typeof readVaultHoldings;
  meta: typeof readTokenMeta;
}

const LIVE_READS: ViewReads = { book: readPositionBook, offers: readOpenOffers, holdings: readVaultHoldings, meta: readTokenMeta };

export const POSITIONS_UNREAD = 'positions-unread';

export async function readViewData(client: PublicClient, diamond: Hex, account: Hex, reads: ViewReads = LIVE_READS): Promise<ViewData> {
  const [book, offers] = await Promise.all([settle(reads.book(client, diamond, account)), settle(reads.offers(client, diamond, account))]);
  let holdings: Settled<VaultHoldings>;
  if (book.ok && offers.ok) {
    const loans = [...book.value.loans.rows.map((r) => r.loan), ...book.value.ended.rows.map((r) => r.loan)];
    const complete = book.value.loans.complete && book.value.ended.complete && offers.value.complete;
    holdings = await settle(reads.holdings(client, diamond, account, positionAssets(loans, offers.value.rows, complete)));
  } else {
    holdings = { ok: false, reason: POSITIONS_UNREAD };
  }
  const meta = await reads.meta(client, viewTokens(book, offers, holdings)).catch(() => ({}) as TokenMetaMap);
  return { book, offers, holdings, meta };
}

/** Every ERC-20 address an answered read names, once, lower-cased. */
export function viewTokens(book: Settled<PositionBook>, offers: Settled<OpenOffers>, holdings: Settled<VaultHoldings>): Hex[] {
  const out = new Set<string>();
  if (book.ok) {
    for (const r of [...book.value.loans.rows, ...book.value.ended.rows]) {
      out.add(r.loan.principalAsset.toLowerCase());
      out.add(r.loan.collateralAsset.toLowerCase());
    }
  }
  if (offers.ok) for (const o of offers.value.rows) for (const a of [o.lendingAsset, o.collateralAsset, o.prepayAsset]) out.add(a.toLowerCase());
  if (holdings.ok) for (const r of holdings.value.rows) if (r.standard === 'erc20') out.add(r.asset.toLowerCase());
  out.delete('0x0000000000000000000000000000000000000000');
  return [...out].sort() as Hex[];
}
