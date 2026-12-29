/**
 * LN-48 / LN-49 — the receipt collecting a loan's claim is confirmed against
 * (RB-CONFIDENCE): every payout the claim makes, each named the same way
 * everywhere (the claim row, funds held for the lender, a rented NFT coming
 * back, a held surplus, each part of a basket), what still waits in a
 * payer's vault, what past
 * sellers of a lender position take first, where the payment lands, and
 * every consequence: the position closes, a loan in fallback ends with the
 * lender's claim, and a pause before it confirms refuses it.
 *
 * A lender claim the close-out recorded at nothing still runs: it pays
 * nothing and closes the position, and the receipt says exactly that.
 *
 * Each payout moves on its own: one whose token refuses stays recorded, and
 * the same claim run again names only what is still recorded.
 *
 * Collected for an account the reader manages, the receipt names that account
 * first, says the payout is its own and goes into its vault, and never calls
 * any of it the reader's (`managedCopy.ts`).
 */
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { assetAmount } from '../positions/assetAmount';
import type { Receipt, ReceiptRow } from '../receipt/types';
import type { TokenMetaMap } from '../reads/tokens';
import { routedDestination, routeNotes } from '../protection/payoutCopy';
import { forReader } from '../protection/managedCopy';
import { shortAddress } from '../ui/format';
import { ASSET_ERC20, collectsRest, isFallback, sideClaimableStatus, type ClaimLane, type LaneKind, type SideClaim } from './loanClaim';
import type { LoanClaimReview } from './loanClaimReview';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

/** `LibVaipakam.LoanStatus.Defaulted`. */
const DEFAULTED = 2;

/** The label every surface gives a payout of this kind. */
export function laneLabel(kind: LaneKind, side: LoanClaimReview['side'], copy: Copy, managed: Hex | null = null): string {
  const text = (k: CopyKey) => copy.text(forReader(k, managed));
  switch (kind) {
    case 'row':
      return text(side === 'lender' ? 'loanClaim.laneLender' : 'loanClaim.laneCollateral');
    case 'held':
      return text('loanClaim.laneHeld');
    case 'rentalReturn':
      return text('loanClaim.laneRental');
    case 'surplus':
      return text('loanClaim.laneSurplus');
    case 'basketSlice':
      return text('loanClaim.laneBasketSlice');
    case 'basketRest':
      return text('loanClaim.laneBasketRest');
  }
}

/** One payout as a receipt value: a token amount, or an NFT in words. */
function laneValue(l: ClaimLane, meta: TokenMetaMap | null, copy: Copy): ReceiptRow['value'] {
  if (l.assetType === ASSET_ERC20) return { kind: 'amount', asset: l.asset, amount: l.amount };
  return { kind: 'text', text: assetAmount({ asset: l.asset, assetType: l.assetType, amount: 0n, tokenId: l.tokenId, quantity: l.amount }, meta, copy.format) };
}

/** Where the payment lands: the claimant's own vault, credited as its
 *  funds (RB-PAYOUT-ROUTE). */
export function claimDestination(r: Pick<LoanClaimReview, 'route' | 'protection' | 'managed'>, copy: Copy): string | null {
  return r.route === 'wallet' ? copy.text('loanClaim.toWallet') : routedDestination(r.route, r.protection, copy, { managed: r.managed });
}

/** What of the lender side's money still waits in a payer's vault, in words. */
export function waitNotes({ waits }: Pick<SideClaim, 'waits'>, copy: Copy): string[] {
  if (waits === null) return [];
  return [
    ...(waits.finalPayment ? [copy.text('loanClaim.waitsFinal')] : []),
    ...(waits.toBeShared ? [copy.text('loanClaim.waitsShared')] : []),
    ...(waits.openPayments === 1n ? [copy.text('loanClaim.waitsOpenOne')] : []),
    ...(waits.openPayments > 1n ? [copy.format('loanClaim.waitsOpen', { n: waits.openPayments.toString() })] : []),
  ];
}

export function loanClaimReceipt(r: LoanClaimReview, meta: TokenMetaMap | null, copy: Copy): Receipt {
  const { format } = copy;
  const text = (k: CopyKey) => copy.text(forReader(k, r.managed));
  const unknown = { kind: 'unknown' as const, why: text('receipt.unknown') };
  // The final payment's figure is not known while others take a part of it as
  // it arrives.
  const shared = r.claim?.waits?.toBeShared === true;
  const rows: ReceiptRow[] = r.lanes.map((l): ReceiptRow => ({
    label: laneLabel(l.kind, r.side, copy, r.managed),
    value: shared && l.kind === 'row' ? { kind: 'unknown', why: text('loanClaim.waitsShared') } : laneValue(l, meta, copy),
    binding: true,
  }));
  if (r.managed !== null) rows.unshift({ label: text('loanClaim.rowFor'), value: { kind: 'text', text: format('loanClaim.forManaged', { address: shortAddress(r.managed) }) }, binding: true });
  // Zero is said only of a claim read open with nothing in it; a claim that
  // could not be read is unknown, never zero.
  const rest = r.claim !== null && collectsRest(r.claim);
  if (r.claim === null) rows.push({ label: text('loanClaim.rowReceive'), value: unknown, binding: true });
  else if (r.lanes.length === 0 && !r.claim.claimed && r.claim.waits === null) rows.push({ label: text('loanClaim.rowReceive'), value: { kind: 'text', text: text('loanClaim.zeroClaim') }, binding: true });
  // What past sellers take first is stated when it is owed, and stated as
  // unknown when it could not be read: never left out as if nothing were owed.
  const sellersUnread = r.side === 'lender' && r.sellersShare === null && sideClaimableStatus(r.side, Number(r.loan.status));
  if (r.side === 'lender' && r.sellersShare !== null && r.sellersShare > 0n && r.claim)
    rows.push({ label: text('loanClaim.rowSellers'), value: { kind: 'amount', asset: r.claim.asset, amount: r.sellersShare }, binding: false });
  if (sellersUnread) rows.push({ label: text('loanClaim.rowSellers'), value: unknown, binding: false });
  if (!rest && r.side === 'lender' && Number(r.loan.status) === DEFAULTED && Number(r.loan.assetType) === ASSET_ERC20)
    rows.push({ label: text('loanClaim.rowPrincipal'), value: { kind: 'amount', asset: r.loan.principalAsset, amount: r.loan.principal }, binding: false });
  const to = claimDestination(r, copy);
  rows.push({ label: text('takeBack.rowTo'), value: to === null ? unknown : { kind: 'text', text: to }, binding: true });

  const fallback = r.side === 'lender' && isFallback(Number(r.loan.status));
  const consequences = [
    text('loanClaim.closes'),
    ...(r.lanes.length > 0 ? [text('loanClaim.partsNote')] : []),
    ...(r.claim !== null ? waitNotes(r.claim, copy) : []),
    ...(fallback ? [text('loanClaim.fallbackEnds')] : []),
    ...(r.side === 'lender' && r.sellersShare !== null && r.sellersShare > 0n ? [text('loanClaim.sellersNote')] : []),
    ...(sellersUnread ? [text('loanClaim.sellersUnreadNote')] : []),
    ...routeNotes(r.route, r.protection, copy, { managed: r.managed }),
    ...(r.route === 'queued' ? [text('loanClaim.queueFullNote')] : []),
    text('loanClaim.pauseHolds'),
  ];
  return {
    title: format(rest ? 'loanClaim.titleRest' : r.side === 'lender' ? 'loanClaim.titleLender' : 'loanClaim.titleBorrower', { id: r.loanId.toString() }),
    rows,
    consequences,
    prompts: 1,
    readAt: r.readAt,
  };
}
