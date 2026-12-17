/**
 * RB-ELIG for adding collateral to a loan (LN-31): the one rule that decides
 * whether this wallet may top up a loan's collateral now, used by the loan
 * page's action and by the review alike. It reads the inputs the protocol
 * checks in `addCollateral`, in the order it checks them, and the dry run
 * before signing stays the protocol's own last word.
 *
 * What it holds, and why:
 * - a pending swap-to-repay order on the borrower position: the protocol
 *   refuses a top-up while one is committed;
 * - any wallet but the borrower position's holder: the protocol takes a
 *   top-up from that holder only;
 * - a loan that is neither running nor in fallback: there is nothing to
 *   secure (a loan in fallback takes a top-up, which can cure it);
 * - a rental: it has no collateral leg;
 * - a collateral asset governance has paused;
 * - a price the protocol will not use now (#4474, DE-8): a loan whose
 *   collateral was liquid at opening takes a top-up on its price alone, so
 *   only a missing or distrusted price holds it; a loan illiquid at opening
 *   keeps the live liquidity check, and takes a top-up only while the
 *   protocol prices the collateral now.
 * Deliberately NOT held: the protocol pause (a borrower can always lower
 * their risk), a lender's sale listing, a refinance request and an offset.
 *
 * The amount itself (more than nothing, within the wallet's balance) is
 * checked where it is entered.
 */
import type { CopyAccess } from '../copy/useCopy';
import { LOCK_SWAP_INTENT, STATUS_ACTIVE, STATUS_FALLBACK_PENDING, swapOrderKey } from './repay';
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
  /** Whether governance has paused the collateral asset; null when unread. */
  assetPaused: boolean | null;
  /** Whether the loan's collateral was liquid at opening
   *  (`loan.collateralLiquidity`, recorded then and never changed). */
  openedLiquid: boolean;
  /** For a loan liquid at opening, the protocol's price read for the
   *  collateral now (`getAssetPriceStatus`: PRICE_PRICED, PRICE_UNAVAILABLE
   *  or PRICE_DIVERGENT); null when unread or not asked. */
  priceStatus: number | null;
  /** For a loan illiquid at opening, whether the protocol prices the
   *  collateral now (`checkLiquidity` reads Liquid); null when unread or not
   *  asked. */
  collateralLiquidNow: boolean | null;
}

/** `OracleFacet.PriceStatus`. */
export const PRICE_PRICED = 0;
export const PRICE_UNAVAILABLE = 1;
export const PRICE_DIVERGENT = 2;

/** `LibVaipakam.LiquidityStatus.Liquid`. */
const LIQUIDITY_LIQUID = 0;

/** Whether a loan's recorded liquidity class (`loan.collateralLiquidity`,
 *  set at opening) is Liquid. */
export const openedLiquid = (collateralLiquidity: number | bigint): boolean => Number(collateralLiquidity) === LIQUIDITY_LIQUID;

/** The one rule for what a top-up's price check reads (#4474): the price for
 *  a loan liquid at opening, the live liquidity for one illiquid then. */
export const topUpReadsPrice = (openedLiquid: boolean): boolean => openedLiquid;

export function addCollateralVerdict(i: AddCollateralInputs, payer: Hex, copy: Pick<CopyAccess, 'text'>, readAt: number): Verdict {
  const { text } = copy;
  const refuse = (code: string, reason: string): Verdict => closed([{ code, reason, reopensAt: null, remedy: null } satisfies Refusal], null, readAt, 'own');
  if (i.borrowerLock === null || i.borrowerHolder === null) return unknownVerdict(text('addColl.unread'));
  if (i.borrowerLock === LOCK_SWAP_INTENT) return refuse('IntentPending', text(swapOrderKey('addColl', i.swapOrderDead)));
  if (i.borrowerHolder.toLowerCase() !== payer.toLowerCase()) return refuse('NotNFTOwner', text('addColl.notBorrower'));
  if (i.status !== STATUS_ACTIVE && i.status !== STATUS_FALLBACK_PENDING) return refuse('LoanNotActive', text('repay.notRunning'));
  if (i.assetType !== ASSET_ERC20) return refuse('RentalCollateralNotAllowed', text('addColl.rental'));
  if (i.assetPaused === null) return unknownVerdict(text('addColl.unread'));
  if (i.assetPaused) return refuse('AssetPaused', text('addColl.assetPaused'));
  if (topUpReadsPrice(i.openedLiquid)) {
    if (i.priceStatus === null) return unknownVerdict(text('addColl.unread'));
    if (i.priceStatus === PRICE_DIVERGENT) return refuse('PriceDistrusted', text('addColl.priceDistrusted'));
    if (i.priceStatus !== PRICE_PRICED) return refuse('PriceUnavailable', text('addColl.priceUnavailable'));
  } else {
    if (i.collateralLiquidNow === null) return unknownVerdict(text('addColl.unread'));
    if (!i.collateralLiquidNow) return refuse('IlliquidAsset', text('addColl.illiquid'));
  }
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
