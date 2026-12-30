/**
 * LN-48 / LN-49 — a loan's claim, side by side: what the protocol still holds
 * for the holder of each position once the loan has ended, as the protocol
 * itself lists it (`ClaimPartsFacet.getClaimParts`): one entry per payout,
 * each with its token and amount.
 *
 * The lender's claim (`claimAsLender`) pays its claim row (an amount of a
 * token, already net of what past sellers of the position are owed, or an
 * NFT), funds held for the lender from before the end, a rental's NFT back,
 * and each lender share of a basket closed in kind. The borrower's claim
 * (`claimAsBorrower`) pays its collateral row, lending asset held for the
 * holder, and the rest of a basket leg held for that side.
 *
 * Each payout moves on its own. One whose token refuses the move stays
 * recorded, its side stays open, and the same claim run again collects only
 * what is still recorded. So a claimed row alone never says a side is
 * finished: nothing left in the list does.
 *
 * A payment the token refused may also still wait in the vault of the wallet
 * that made it (`ClaimWait`). The lender's claim tries the final payment
 * again by itself. A payment made while the loan was open has to be released
 * first, by anyone, and is then collected with the rest.
 */
type Hex = `0x${string}`;

export type ClaimSide = 'lender' | 'borrower';

/** `LibVaipakam.AssetType`. */
export const ASSET_ERC20 = 0;
export const ASSET_ERC721 = 1;
export const ASSET_ERC1155 = 2;

/** `LibVaipakam.LoanStatus`. */
const REPAID = 1;
const DEFAULTED = 2;
const FALLBACK_PENDING = 4;
const INTERNAL_MATCHED = 5;

const ZERO = '0x0000000000000000000000000000000000000000';

/** What a payout is, in the reader's terms. */
export type LaneKind = 'row' | 'held' | 'rentalReturn' | 'basketSlice' | 'surplus' | 'basketRest';

/** One payout still recorded for a side. */
export interface ClaimLane {
  kind: LaneKind;
  asset: Hex;
  assetType: number;
  tokenId: bigint;
  /** The amount, or how many of the NFT. */
  amount: bigint;
}

/** What a side's money still waits for in a payer's vault. */
export interface ClaimWait {
  /** The loan's final payment waits there; the claim tries it again. */
  finalPayment: boolean;
  /** Past sellers or an advance take their part of that payment when it
   *  arrives, so what the holder gets from it is not known yet. */
  toBeShared: boolean;
  /** How many payments made while the loan was open wait there. */
  openPayments: bigint;
}

/** One side's claim, as the protocol records it. */
export interface SideClaim {
  asset: Hex;
  /** The lender row is net of past sellers' share, as the protocol states it. */
  amount: bigint;
  /** The claim row was paid. The side may still hold other payouts. */
  claimed: boolean;
  assetType: number;
  tokenId: bigint;
  quantity: bigint;
  /** Lender side: funds held for the lender (payments before the end). */
  heldForLender: bigint;
  /** Lender side: the loan lent an NFT, which comes back with the claim. */
  hasRentalNftReturn: boolean;
  /** Every payout still recorded for the side, in the order the claim makes
   *  them. */
  parts: ClaimLane[];
  /** Null when nothing waits in a payer's vault (always on the borrower side). */
  waits: ClaimWait | null;
}

/** `IClaimPartsHost.ClaimPart`, in its order. The borrower side's lending
 *  asset can wait in either party's vault; both are the same payout to the
 *  reader. */
const PART_KIND: readonly LaneKind[] = ['row', 'held', 'rentalReturn', 'basketSlice', 'row', 'surplus', 'surplus', 'basketRest'];

/** `part` as the reader's payout kind, or null for one this app does not
 *  know (the claim is then unread, never shown short). */
export const partKind = (part: number): LaneKind | null => PART_KIND[part] ?? null;

/** Whether `side` may claim on a loan in `status` at all. A borrower waits
 *  while the loan is in fallback: the lender's claim, or a cure, resolves it
 *  first. */
export function sideClaimableStatus(side: ClaimSide, status: number): boolean {
  if (status === REPAID || status === DEFAULTED || status === INTERNAL_MATCHED) return true;
  return side === 'lender' && status === FALLBACK_PENDING;
}

/** The call that collects `side`'s payouts, the first time and every later
 *  time. */
export type ClaimCall = 'claimAsLender' | 'claimAsBorrower';
export const claimCall = (side: ClaimSide): ClaimCall => (side === 'borrower' ? 'claimAsBorrower' : 'claimAsLender');

/** Whether the loan is in fallback (the lender's claim then settles it). */
export const isFallback = (status: number): boolean => status === FALLBACK_PENDING;

/** Whether a page shows `side`'s payout on a loan in `status`: when it can
 *  be collected, and also while it waits on a loan in fallback, so the
 *  borrower is told the payout exists and what it waits for instead of
 *  seeing nothing. */
export function sideShown(side: ClaimSide, status: number): boolean {
  return sideClaimableStatus(side, status) || isFallback(status);
}

/** Whether an earlier claim already ran on this side and left something: the
 *  claim then collects only what is still recorded. */
export function collectsRest(c: SideClaim): boolean {
  return c.claimed && (c.parts.length > 0 || c.waits !== null);
}

/** Whether the only thing left for the side is a payment that has to be
 *  released from its payer's vault first: the claim would pay nothing now. */
export function waitsForRelease(c: SideClaim): boolean {
  return c.waits !== null && c.waits.openPayments > 0n && c.parts.length === 0;
}

/**
 * Whether the side is still open. A payout still recorded or waiting keeps it
 * open. On the lender side a claim a close-out recorded at a zero amount
 * counts too: a forced close-out that received nothing still leaves one, and
 * running it closes the position.
 */
export function sideOpen(side: ClaimSide, c: SideClaim): boolean {
  if (c.parts.length > 0 || c.waits !== null) return true;
  return side === 'lender' && !c.claimed && c.asset.toLowerCase() !== ZERO;
}
