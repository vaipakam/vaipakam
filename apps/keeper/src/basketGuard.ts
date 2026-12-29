/**
 * apps/keeper: which loans hold a basket of collateral, and what a pass says
 * when it does not act on one (#4537 parts D1 and D2).
 *
 * A basket loan holds two or three ERC-20 legs in its own record
 * (`BasketFacet.getLoanCollateral`), and its single collateral fields stay
 * empty: `collateralAsset` is the zero address. A pass that sells a loan's
 * collateral (the health-factor liquidation, the past-grace default, the
 * periodic interest sale, the exit instruction) would quote a sale of the
 * zero address, so each asks this module for the loan's class at the point
 * where it has decided the step is due. A basket goes to the basket form of
 * the step (`basketSale.ts`) when `BASKET_SERVICING_ENABLED` is set, and is
 * passed over with a stated reason when it is not.
 *
 * The rule fails closed (design thread, 2026-12-15):
 *  - The loan's kind is read from the contract (`getLoanCollateral`), not
 *    inferred from an empty field. An ERC-20 loan whose kind cannot be read,
 *    or whose signals disagree (an empty collateral field on a loan the
 *    contract calls Single, or a named one on a loan it calls Basket), is
 *    skipped as `unread` and never treated as single collateral.
 *  - One exception, and it is the Diamond's own answer: a Diamond that does
 *    not route `getLoanCollateral` (`FunctionDoesNotExist`) predates baskets
 *    and holds none, so a loan there that names its collateral is single.
 *  - An NFT collateral is never a basket (a basket's legs are ERC-20s), so it
 *    needs no read; an NFT-typed loan with no collateral named is `unread`.
 *
 * Every basket or unread skip is an ACTIONABLE skip (the pass only asks once
 * the loan's step is due), so it is counted and alerted to the operators once
 * per loan, step and state, with the reason (`loanSkips.ts`). A routine skip
 * (a loan not due) never reaches this module and alerts nothing.
 *
 * The health-factor scan and the exit scan learn that a loan is a basket from
 * the close-out read itself (`answeredAsBasket`, `closeOutRead.ts`), which
 * answers the loan's own form of the question, so a basket loan's health is
 * watched and its exit seen whether or not the keeper may act on it.
 */
import { type Abi, type Address, type PublicClient, zeroAddress } from 'viem';
import { BasketFacetABI } from '@vaipakam/contracts/abis';
import { summarizeFailure } from '@vaipakam/lib/errorDescription';
import { isUnroutedRead } from './remitDayStatus';

const BASKET_ABI = BasketFacetABI as Abi;

/** `LibVaipakam.AssetType.ERC20`. */
const ASSET_TYPE_ERC20 = 0;
/** `LibVaipakam.CollateralKind`, in declaration order. */
const KIND_SINGLE = 0;
const KIND_BASKET = 1;

/** The single collateral fields every pass already reads from `getLoanDetails`. */
export interface SingleCollateralFields {
  collateralAsset: string;
  collateralAssetType: number | bigint;
}

/** What the contract said about the loan's collateral kind. */
export type CollateralKindRead =
  | { kind: 'read'; collateralKind: number; legs: readonly Address[] }
  /** The Diamond routes no `getLoanCollateral`: it predates baskets. */
  | { kind: 'unrouted' }
  | { kind: 'failed'; error: string };

/** How a pass may treat the loan's collateral. */
export type CollateralClass =
  | { kind: 'single' }
  | { kind: 'basket'; legs: readonly Address[] }
  | { kind: 'unread'; why: string };

function isZero(a: string): boolean {
  return a.toLowerCase() === zeroAddress;
}

/** Whether classifying this loan needs the contract's kind read. Only an
 *  ERC-20 collateral can be a basket. */
export function needsKindRead(fields: SingleCollateralFields): boolean {
  return Number(fields.collateralAssetType) === ASSET_TYPE_ERC20;
}

/** The loan's class from its single fields and, for an ERC-20 collateral, the
 *  contract's kind read. Pure; the rule is in the module header. */
export function classifyCollateral(fields: SingleCollateralFields, read: CollateralKindRead | null): CollateralClass {
  const empty = isZero(fields.collateralAsset);
  if (!needsKindRead(fields)) {
    return empty ? { kind: 'unread', why: 'an NFT collateral with no asset named' } : { kind: 'single' };
  }
  if (read === null) return { kind: 'unread', why: 'collateral kind not read' };
  if (read.kind === 'unrouted') {
    // A Diamond with no basket views holds no baskets.
    return empty
      ? { kind: 'unread', why: 'no collateral named, and this Diamond has no collateral-kind view' }
      : { kind: 'single' };
  }
  if (read.kind === 'failed') return { kind: 'unread', why: `collateral kind unread (${read.error})` };
  if (read.collateralKind === KIND_BASKET) {
    return empty
      ? { kind: 'basket', legs: read.legs }
      : { kind: 'unread', why: 'the contract calls it a basket but its single collateral field names an asset' };
  }
  if (read.collateralKind === KIND_SINGLE) {
    return empty
      ? { kind: 'unread', why: 'the contract calls it single collateral but no collateral asset is named' }
      : { kind: 'single' };
  }
  return { kind: 'unread', why: `unknown collateral kind ${read.collateralKind}` };
}

/** `getLoanCollateral(loanId)`, as a {@link CollateralKindRead}. Never throws. */
export async function readCollateralKind(
  client: PublicClient,
  diamond: Address,
  loanId: bigint,
  blockNumber?: bigint,
): Promise<CollateralKindRead> {
  try {
    const res = (await client.readContract({
      address: diamond,
      abi: BASKET_ABI,
      functionName: 'getLoanCollateral',
      args: [loanId],
      ...(blockNumber !== undefined ? { blockNumber } : {}),
    })) as readonly [number | bigint, readonly { asset: Address }[]];
    return { kind: 'read', collateralKind: Number(res[0]), legs: res[1].map((l) => l.asset) };
  } catch (err) {
    return isUnroutedRead(err) ? { kind: 'unrouted' } : { kind: 'failed', error: summarizeFailure(err) };
  }
}

/** Prefixes of the skip reasons this module gives, so a pass's runner can
 *  pick them out of its ordinary skips (`LoanSkips.note`). */
export const BASKET_SKIP_PREFIX = 'basket-no-route';
export const BASKET_UNREAD_PREFIX = 'basket-check-unread';

/** Why a basket loan is passed over while `BASKET_SERVICING_ENABLED` is unset. */
export const BASKET_SERVICING_OFF = 'basket servicing is switched off on this keeper';

/** The skip reason for a loan whose class is not single, or null. `step` is
 *  what the pass was about to do, in a few words. */
export function basketSkipReason(cls: CollateralClass | { kind: 'basket'; legs: null }, step: string): string | null {
  if (cls.kind === 'single') return null;
  if (cls.kind === 'basket') {
    return `${BASKET_SKIP_PREFIX} (${step}: a basket loan${cls.legs === null ? '' : ` of ${cls.legs.length} legs`}; ${BASKET_SERVICING_OFF})`;
  }
  return `${BASKET_UNREAD_PREFIX} (${step}: ${cls.why}; not treated as single collateral)`;
}

/** The whole check one pass makes before it quotes or sends: read the kind
 *  where it is needed, classify, and give the skip reason (null when the loan
 *  is single collateral and the pass may go on). */
export async function basketVerdict(
  client: PublicClient,
  diamond: Address,
  loanId: bigint,
  fields: SingleCollateralFields,
  step: string,
  blockNumber?: bigint,
): Promise<string | null> {
  return basketSkipReason(await collateralClass(client, diamond, loanId, fields, blockNumber), step);
}

/** The loan's class: the kind read where one is needed, then the rule. */
export async function collateralClass(
  client: PublicClient,
  diamond: Address,
  loanId: bigint,
  fields: SingleCollateralFields,
  blockNumber?: bigint,
): Promise<CollateralClass> {
  const read = needsKindRead(fields) ? await readCollateralKind(client, diamond, loanId, blockNumber) : null;
  return classifyCollateral(fields, read);
}


/** The skip reason for a basket loan whose basket read gave no answer. */
export function basketUnreadReason(step: string, why: string): string {
  return `${BASKET_UNREAD_PREFIX} (${step}: ${why})`;
}
