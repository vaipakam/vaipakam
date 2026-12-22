/**
 * #4427 item 6 — disagreement, never silence. The offer book prints the
 * figures the index filed for each offer; this reads the same offer from the
 * chain and says where the two differ. A row the chain reads differently is
 * kept and shown with the chain's answer and a notice that the index
 * disagrees, never dropped and never shown with the index's figures alone.
 *
 * Compared: the offer's state and every field the book shows from it (its
 * creator, what is lent and its amounts, a rental fee's payment asset, the
 * filled amount, its rates, its collateral, its term and its expiry). An expired
 * state on chain is not a disagreement by itself: expiry is lazy on chain
 * and the book already marks a lapsed offer from its expiry, which is
 * compared. A row whose chain records could not be read, or are still being
 * read, keeps the index's figures and says so: an unchecked row is never
 * shown as if it agreed, even where an earlier read disagreed.
 */
import type { PublicClient } from 'viem';
import { useChainRead } from '../reads/chainRead';
import type { SupportedChain } from '../../chain/chains';
import type { BookRow } from './book';
import { chainBookRow } from './chainBook';
import type { StoredOffer } from './acceptTerms';
import { readOffer, readOfferState, type OfferState } from './reads';

type Hex = `0x${string}`;

/** What one offer reads as on chain. */
export interface ChainOffer {
  stored: StoredOffer;
  state: OfferState;
}

/** The parts of an offer the index and the chain can disagree on. */
export const BOOK_FIELDS = ['state', 'creator', 'amount', 'filled', 'rate', 'collateral', 'term', 'expiry'] as const;
export type BookField = (typeof BOOK_FIELDS)[number];

/** One offer's chain reading: its records, or null when they could not be
 *  read. */
export type ChainReading = ChainOffer | null;

/** Whether a row was checked against the chain: `checked` (the chain was
 *  read and `disagrees` says how it compares), `unread` (the read failed,
 *  so the row is the index's record, unconfirmed) or `pending` (not read
 *  yet). */
export type CheckStatus = 'checked' | 'unread' | 'pending';

/** A book row as the reader sees it, with what the chain says about it. */
export interface CheckedRow {
  /** The chain's answer where it disagrees, else the index's row. */
  row: BookRow;
  /** Whether the chain was read for this row. */
  status: CheckStatus;
  /** The parts the index files differently from the chain; empty when they
   *  agree or the chain was not read (see `status`). */
  disagrees: BookField[];
  /** The chain's state when it is not open (a cancelled, filled or sold
   *  offer the index still files as open); null otherwise. */
  chainState: Exclude<OfferState, 'open'> | null;
}

/** Which part of the offer each chain-read field of a book row belongs to.
 *  Every field `chainBookRow` fills from the chain is listed, and the type
 *  makes the list complete: a field added to a book row fails to compile
 *  until it is placed here, so nothing the book shows goes uncompared. The
 *  three left out are not the chain's to say: the offer's id (the key both
 *  readings share), what it is for (`kind`), and the two figures only the
 *  index keeps (`moved`, `makerTerms`). */
const FIELD_OF: Record<Exclude<keyof BookRow, 'id' | 'kind' | 'moved' | 'makerTerms'>, Exclude<BookField, 'state'>> = {
  creator: 'creator',
  // What is lent, not only how much: the side, the asset, its kind, the NFT
  // and its unit count, and the asset a rental's daily fee is paid in.
  offerType: 'amount',
  assetType: 'amount',
  lendingAsset: 'amount',
  tokenId: 'amount',
  quantity: 'amount',
  amount: 'amount',
  amountMax: 'amount',
  fillMode: 'amount',
  prepayAsset: 'amount',
  amountFilled: 'filled',
  interestRateBps: 'rate',
  interestRateBpsMax: 'rate',
  collateralAssetType: 'collateral',
  collateralAsset: 'collateral',
  collateralTokenId: 'collateral',
  collateralQuantity: 'collateral',
  collateralAmount: 'collateral',
  collateralAmountMax: 'collateral',
  durationDays: 'term',
  // #4734 — a dated request's date is part of its term.
  dueBy: 'term',
  useFullTermInterest: 'term',
  expiresAt: 'expiry',
};
const COMPARED = Object.keys(FIELD_OF) as (keyof typeof FIELD_OF)[];

/** One field as compared: an address in lower case, anything else as text. */
function norm(v: unknown): string {
  return typeof v === 'string' ? v.toLowerCase() : String(v);
}

/** The parts of `row` the chain reads differently, in `BOOK_FIELDS` order. */
export function indexDisagreement(row: BookRow, chain: ChainOffer): BookField[] {
  const c = chainBookRow(chain.stored);
  const found = new Set<BookField>();
  if (chain.state !== 'open' && chain.state !== 'expired') found.add('state');
  for (const key of COMPARED) {
    // A borrower request's collateral ceiling the index has not read is not
    // a claim either way (#2382).
    if (key === 'collateralAmountMax' && row.collateralAmountMax === null) continue;
    if (key === 'useFullTermInterest' && row.useFullTermInterest === undefined) continue;
    if (key === 'fillMode' && row.fillMode === undefined) continue;
    if (norm(c[key]) !== norm(row[key])) found.add(FIELD_OF[key]);
  }
  return BOOK_FIELDS.filter((f) => found.has(f));
}

/** The compared fields of each row, for the check's key: when the index
 *  files new terms for an offer (a rate change, a fill), the chain is read
 *  again for them rather than an older reading being held against them. */
export function bookFingerprint(rows: readonly BookRow[]): string[] {
  return rows.map((r) => [r.id.toString(), ...COMPARED.map((k) => norm(r[k]))].join(':')).sort();
}

/** The row to show for `row` given what the chain says (undefined: not read
 *  yet; null: the read failed). */
export function checkRow(row: BookRow, chain: ChainReading | undefined): CheckedRow {
  if (chain === undefined) return { row, status: 'pending', disagrees: [], chainState: null };
  if (chain === null) return { row, status: 'unread', disagrees: [], chainState: null };
  // A deleted offer reads back as a zeroed record (id 0): the chain has no
  // figures to show, so keep the index's row and mark only its state.
  if (chain.stored.id === 0n) return { row, status: 'checked', disagrees: ['state'], chainState: chain.state === 'open' ? null : chain.state };
  const disagrees = indexDisagreement(row, chain);
  const chainState = chain.state === 'open' ? null : chain.state;
  if (disagrees.length === 0) return { row, status: 'checked', disagrees, chainState };
  // The chain's figures, keeping what only the index knows (what the offer
  // is for, whether its position moved, the maker's Terms standing). The
  // Terms standing belongs to the index's creator, so it is unknown when the
  // chain names someone else.
  const makerTerms = disagrees.includes('creator') ? 'unknown' : row.makerTerms;
  return { row: { ...chainBookRow(chain.stored), kind: row.kind, moved: row.moved, makerTerms }, status: 'checked', disagrees, chainState };
}

/** Each offer as the chain reads it, keyed by its id as a decimal string. An
 *  offer whose records could not be read is entered as null, so the book
 *  says it is unchecked rather than taking its absence for agreement. */
export async function readBookChecks(c: PublicClient, diamond: Hex, ids: readonly bigint[]): Promise<Map<string, ChainReading>> {
  const out = new Map<string, ChainReading>();
  // One block for every read, so an offer's terms and its state never come
  // from opposite sides of a fill or a cancellation.
  const at = { blockNumber: await c.getBlockNumber({ cacheTime: 0 }) };
  await Promise.all(
    ids.map(async (id) => {
      try {
        const [stored, state] = await Promise.all([readOffer(c, diamond, id, at), readOfferState(c, diamond, id, at)]);
        out.set(id.toString(), { stored, state });
      } catch {
        // Unread: the row keeps the index's figures and says they are unchecked.
        out.set(id.toString(), null);
      }
    }),
  );
  return out;
}

/** One row's reading from the check's result: undefined while it is first
 *  read, null when the read (or its latest refresh) failed, so a failed
 *  refresh never leaves an older answer standing as if it were current. */
export function readingFor(checks: { data: Map<string, ChainReading> | null; state: 'reading' | 'ready' | 'failed'; error: string | null }, id: bigint): ChainReading | undefined {
  if (checks.error !== null || checks.state === 'failed') return null;
  if (checks.data === null) return undefined;
  return checks.data.get(id.toString()) ?? null;
}

/** Every offer in `rows` as the chain reads it, on `chain`. */
export function useBookChecks(chain: SupportedChain, rows: readonly BookRow[]) {
  const ids = [...new Set(rows.map((r) => r.id.toString()))].sort();
  return useChainRead(['bookChecks', chain.diamondAddress, ...bookFingerprint(rows)], (c) => readBookChecks(c, chain.diamondAddress as Hex, ids.map((i) => BigInt(i))), {
    chain,
    enabled: ids.length > 0,
  });
}
