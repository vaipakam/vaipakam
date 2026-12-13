/**
 * #4427 item 6 — disagreement, never silence. The offer book prints the
 * figures the index filed for each offer; this reads the same offer from the
 * chain and says where the two differ. A row the chain reads differently is
 * kept and shown with the chain's answer and a notice that the index
 * disagrees, never dropped and never shown with the index's figures alone.
 *
 * Compared: the offer's state, its creator, its amounts (asked, ceiling,
 * filled), its rates, its collateral, its term and its expiry. An expired
 * state on chain is not a disagreement by itself: expiry is lazy on chain
 * and the book already marks a lapsed offer from its expiry, which is
 * compared. A row whose chain records could not be read stays as the index
 * filed it, with no claim either way.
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

/** A book row as the reader sees it, with what the chain says about it. */
export interface CheckedRow {
  /** The chain's answer where it disagrees, else the index's row. */
  row: BookRow;
  /** The parts the index files differently from the chain; empty when they
   *  agree or the chain could not be read. */
  disagrees: BookField[];
  /** The chain's state when it is not open (a cancelled, filled or sold
   *  offer the index still files as open); null otherwise. */
  chainState: Exclude<OfferState, 'open'> | null;
}

/** The parts of `row` the chain reads differently, in `BOOK_FIELDS` order. */
export function indexDisagreement(row: BookRow, chain: ChainOffer): BookField[] {
  const o = chain.stored;
  const out: BookField[] = [];
  if (chain.state !== 'open' && chain.state !== 'expired') out.push('state');
  if (o.creator.toLowerCase() !== row.creator.toLowerCase()) out.push('creator');
  // What is lent, not only how much: the asset, its kind, the NFT and its
  // unit count, and which side the offer is on.
  if (
    o.offerType !== row.offerType ||
    o.assetType !== row.assetType ||
    o.lendingAsset.toLowerCase() !== row.lendingAsset.toLowerCase() ||
    o.tokenId !== row.tokenId ||
    o.quantity !== row.quantity ||
    o.amount !== row.amount ||
    o.amountMax !== row.amountMax
  )
    out.push('amount');
  if (o.amountFilled !== row.amountFilled) out.push('filled');
  if (o.interestRateBps !== row.interestRateBps || o.interestRateBpsMax !== row.interestRateBpsMax) out.push('rate');
  const chainCollateralMax = chainBookRow(o).collateralAmountMax;
  if (
    o.collateralAssetType !== row.collateralAssetType ||
    o.collateralAsset.toLowerCase() !== row.collateralAsset.toLowerCase() ||
    o.collateralTokenId !== row.collateralTokenId ||
    o.collateralQuantity !== row.collateralQuantity ||
    o.collateralAmount !== row.collateralAmount ||
    (row.collateralAmountMax !== null && chainCollateralMax !== row.collateralAmountMax)
  )
    out.push('collateral');
  if (o.durationDays !== row.durationDays) out.push('term');
  if (o.expiresAt !== row.expiresAt) out.push('expiry');
  return out;
}

/** The row to show for `row` given what the chain says (undefined: not read). */
export function checkRow(row: BookRow, chain: ChainOffer | undefined): CheckedRow {
  if (chain === undefined) return { row, disagrees: [], chainState: null };
  // A deleted offer reads back as a zeroed record (id 0): the chain has no
  // figures to show, so keep the index's row and mark only its state.
  if (chain.stored.id === 0n) return { row, disagrees: ['state'], chainState: chain.state === 'open' ? null : chain.state };
  const disagrees = indexDisagreement(row, chain);
  const chainState = chain.state === 'open' ? null : chain.state;
  if (disagrees.length === 0) return { row, disagrees, chainState };
  // The chain's figures, keeping what only the index knows (what the offer
  // is for, whether its position moved, the maker's Terms standing). The
  // Terms standing belongs to the index's creator, so it is unknown when the
  // chain names someone else.
  const makerTerms = disagrees.includes('creator') ? 'unknown' : row.makerTerms;
  return { row: { ...chainBookRow(chain.stored), kind: row.kind, moved: row.moved, makerTerms }, disagrees, chainState };
}

/** Each offer as the chain reads it, keyed by its id as a decimal string. An
 *  offer whose records could not be read is left out of the map. */
export async function readBookChecks(c: PublicClient, diamond: Hex, ids: readonly bigint[]): Promise<Map<string, ChainOffer>> {
  const out = new Map<string, ChainOffer>();
  await Promise.all(
    ids.map(async (id) => {
      try {
        const [stored, state] = await Promise.all([readOffer(c, diamond, id), readOfferState(c, diamond, id)]);
        out.set(id.toString(), { stored, state });
      } catch {
        // Unread: the row stays as the index filed it, with no claim.
      }
    }),
  );
  return out;
}

/** Every offer in `rows` as the chain reads it, on `chain`. */
export function useBookChecks(chain: SupportedChain, rows: readonly BookRow[]) {
  const ids = [...new Set(rows.map((r) => r.id.toString()))].sort();
  return useChainRead(['bookChecks', chain.diamondAddress, ...ids], (c) => readBookChecks(c, chain.diamondAddress as Hex, ids.map((i) => BigInt(i))), {
    chain,
    enabled: ids.length > 0,
  });
}
