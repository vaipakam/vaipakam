/**
 * RB-ELIG for adding collateral to a loan (LN-31): the one rule that decides
 * whether this wallet may top up a loan's collateral now, used by the loan
 * page's action and by the review alike. It reads the inputs the protocol
 * checks in `addCollateral`, in the order it checks them, and the dry run
 * before signing stays the protocol's own last word.
 *
 * What it holds, and why:
 * - a pending order the holder placed on the borrower position: the
 *   protocol refuses a top-up while one is committed. An order anyone posted
 *   in the grace period does not hold: the top-up takes it down;
 * - any wallet but the borrower position's holder: the protocol takes a
 *   top-up from that holder only;
 * - a loan that is neither running nor in fallback: there is nothing to
 *   secure (a loan in fallback takes a top-up, which can cure it);
 * - a rental: it has no collateral leg;
 * - a loan backed by an NFT: only ERC-20 collateral can be added to;
 * - a loan backed by a basket: this step adds to one collateral token, and a
 *   basket has its own top-up.
 * Deliberately NOT held: the protocol pause and a pause of the collateral
 * token (a borrower can always lower their risk), collateral with no price
 * now or none when the loan opened (PLT-041: adding the loan's own
 * collateral needs no price; the health factor is then unknown), a lender's
 * sale listing, a refinance request and an offset.
 *
 * The amount itself (more than nothing, within the wallet's balance) is
 * checked where it is entered.
 */
import type { CopyAccess } from '../copy/useCopy';
import { orderHold, STATUS_ACTIVE, STATUS_FALLBACK_PENDING, swapOrderKey } from './repay';
import { isBasketCollateral } from './singleCollateral';
import { closed, OPEN, unknownVerdict, type Refusal, type Verdict } from './types';

type Hex = `0x${string}`;

/** `LibVaipakam.AssetType.ERC20`. */
const ASSET_ERC20 = 0;

export interface AddCollateralInputs {
  status: number;
  assetType: number;
  /** Who holds the borrower position now; null when unread. */
  borrowerHolder: Hex | null;
  /** The borrower position's lock (`positionRoute`); null when unread. */
  borrowerLock: number | null;
  /** #4245 — whether the pending swap-to-repay order can no longer fill
   *  (the position moved after it was placed); absent or null when no
   *  order is pending or it was not read. */
  swapOrderDead?: boolean | null;
  /** Whether the pending order was posted by anyone in the grace period;
   *  null when none is pending or it was not read. */
  orderByAnyone?: boolean | null;
  /** The collateral's `LibVaipakam.AssetType`. */
  collateralAssetType: number;
  /** The loan's one collateral token; zero on a basket loan. */
  collateralAsset: string;
}

export function addCollateralVerdict(i: AddCollateralInputs, payer: Hex, copy: Pick<CopyAccess, 'text'>, readAt: number): Verdict {
  const { text } = copy;
  const refuse = (code: string, reason: string): Verdict => closed([{ code, reason, reopensAt: null, remedy: null } satisfies Refusal], null, readAt, 'own');
  if (i.borrowerLock === null || i.borrowerHolder === null) return unknownVerdict(text('addColl.unread'));
  const hold = orderHold(i);
  if (hold === 'unread') return unknownVerdict(text('addColl.unread'));
  if (hold === 'holder') return refuse('IntentPending', text(swapOrderKey('addColl', i.swapOrderDead)));
  if (i.borrowerHolder.toLowerCase() !== payer.toLowerCase()) return refuse('NotNFTOwner', text('addColl.notBorrower'));
  if (i.status !== STATUS_ACTIVE && i.status !== STATUS_FALLBACK_PENDING) return refuse('LoanNotActive', text('repay.notRunning'));
  if (i.assetType !== ASSET_ERC20) return refuse('RentalCollateralNotAllowed', text('addColl.rental'));
  if (i.collateralAssetType !== ASSET_ERC20) return refuse('IlliquidAsset', text('addColl.nftCollateral'));
  if (isBasketCollateral(i.collateralAsset)) return refuse('BasketNotSupported', text('addColl.basket'));
  return { ...OPEN, readAt, rail: 'own' };
}

/** Whether `amount` is a top-up the wallet can make: more than nothing and
 *  within its balance of the collateral asset. */
export type TopUpCheck = { ok: true } | { ok: false; why: 'zero' | 'over-balance' };

export function checkTopUp(amount: bigint, balance: bigint | null): TopUpCheck {
  if (amount <= 0n) return { ok: false, why: 'zero' };
  if (balance !== null && amount > balance) return { ok: false, why: 'over-balance' };
  return { ok: true };
}
