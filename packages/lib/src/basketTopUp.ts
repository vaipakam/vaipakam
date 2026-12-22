/**
 * @file basketTopUp.ts
 * @notice #4537 A4 — the one rule the app and alpha05 share for the standing
 *         collateral top-up on a basket loan: which of its steps the wallet
 *         can take now, and why a closed one is closed.
 *
 *         The top-up on a basket loan moves the borrowing's collateral
 *         reserve into ONE leg of the loan, inside the borrower's own vault
 *         (`StandingInstructionFacet._topUpBasketLeg`). It takes four steps,
 *         each a separate signature the owner decides on its own:
 *
 *         1. name the leg the reserve holds (`setReserveLeg`, which opens
 *            the loan's borrowing in the same call when it has none), only
 *            while the reserve is empty and the borrowing holds this one loan;
 *         2. add to the reserve from the wallet (`fundBorrowingReserve`,
 *            kind 1), only once a priced leg is named;
 *         3. arm the top-up: the health factor that starts it and the one it
 *            tops up to (`setStandingInstructions`, inside the governed
 *            bounds);
 *         4. clear it, or take the reserve back into the vault's free
 *            balance (`clearStandingInstructions`,
 *            `withdrawBorrowingReserve`).
 *
 *         Nothing here reads a chain. The caller supplies what it read at one
 *         block; a fact it could not read is `null` and the step it decides is
 *         stated as unknown, never as open. The contract stays the authority:
 *         every send is dry-run first, and its own refusal is what the reader
 *         sees.
 */

/** 1e18, the health factor's scale. */
export const HF_ONE = 10n ** 18n;

/** `StandingInstructionFacet`'s collateral reserve kind. */
export const COLLATERAL_RESERVE_KIND = 1;

/** The governed bounds the top-up is checked against
 *  (`getStandingInstructionConfig`, defaults filled in), 1e18-scaled. */
export interface TopUpBounds {
  triggerMinHf: bigint;
  triggerMaxHf: bigint;
  targetMaxHf: bigint;
  minMarginHf: bigint;
}

/** One leg of the basket loan as read. */
export interface TopUpLeg {
  asset: string;
  amount: bigint;
  /** Whether the protocol prices this asset (`checkLiquidity` = Liquid);
   *  null when the read failed. Only a priced leg can hold a reserve. */
  priced: boolean | null;
}

/** What the caller read, at one block. */
export interface BasketTopUpFacts {
  loanId: bigint;
  /** The connected wallet holds the loan's borrower position. */
  holdsBorrowerPosition: boolean;
  /** The loan is open. */
  active: boolean;
  /** The loan's legs; empty for a single-collateral loan. */
  legs: TopUpLeg[];
  /** The borrowing the loan counts in; 0n when none (the first step opens
   *  one for it). */
  borrowingId: bigint;
  /** The borrowing's owner; null when there is no borrowing. */
  owner: string | null;
  /** The loans that count in the borrowing; empty when there is none. */
  countedLoans: bigint[];
  /** The leg the collateral reserve holds; null when none is named. */
  reserveLeg: string | null;
  /** The wallet's collateral reserve for the borrowing. */
  reserved: bigint;
  /** The top-up as set: zero trigger = not set. */
  triggerHf: bigint;
  targetHf: bigint;
  /** The loan's lending asset is priced: the top-up needs a health factor. */
  principalPriced: boolean | null;
}

/** Why a step is closed. */
export type TopUpClosed =
  | 'notBasket'
  | 'notActive'
  | 'notHolder'
  | 'notOwner'
  | 'sharedBorrowing'
  | 'reserveHeld'
  /** Every leg answered, and none is priced. */
  | 'noPricedLeg'
  /** No leg is known to be priced, and at least one could not be read. */
  | 'legPricesUnread'
  | 'noLeg'
  | 'legUnpriced'
  | 'legPriceUnread'
  | 'principalUnpriced'
  | 'principalPriceUnread'
  | 'nothingSet'
  | 'nothingReserved';

export type TopUpStep = { open: true } | { open: false; why: TopUpClosed };

export interface TopUpSteps {
  /** Name (or change) the reserve leg. */
  leg: TopUpStep;
  /** The legs that may be named: priced ones only. */
  legChoices: TopUpLeg[];
  /** Add to the collateral reserve. */
  fund: TopUpStep;
  /** Set the top-up levels. */
  arm: TopUpStep;
  /** Clear the top-up. */
  clear: TopUpStep;
  /** Take the reserve back into the vault's free balance. */
  withdraw: TopUpStep;
}

const same = (a: string | null, b: string | null) => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();
const OPEN: TopUpStep = { open: true };
const closed = (why: TopUpClosed): TopUpStep => ({ open: false, why });

/**
 * @notice Which steps the wallet can take now. The order of the checks is
 *         the order a reader meets them: the loan, then the wallet, then the
 *         borrowing, then the reserve.
 */
export function topUpSteps(f: BasketTopUpFacts, wallet: string): TopUpSteps {
  const legChoices = f.legs.filter((l) => l.priced === true);
  const leg = f.legs.find((l) => same(l.asset, f.reserveLeg)) ?? null;
  const base = baseRefusal(f, wallet);
  if (base !== null) {
    const c = closed(base);
    // The reserve stays the depositor's own: taking it back is open to them
    // whatever the loan's state.
    const withdraw = f.borrowingId !== 0n && f.reserved > 0n ? OPEN : closed('nothingReserved');
    return { leg: c, legChoices, fund: c, arm: c, clear: c, withdraw };
  }
  const shared = f.countedLoans.length > 1 || (f.countedLoans.length === 1 && f.countedLoans[0] !== f.loanId);
  return {
    leg: shared ? closed('sharedBorrowing') : f.reserved > 0n ? closed('reserveHeld') : legChoices.length === 0 ? closed(noChoice(f)) : OPEN,
    legChoices,
    fund: shared ? closed('sharedBorrowing') : legStep(f, leg),
    arm: shared ? closed('sharedBorrowing') : armStep(f, leg),
    clear: f.triggerHf === 0n ? closed('nothingSet') : OPEN,
    withdraw: f.borrowingId !== 0n && f.reserved > 0n ? OPEN : closed('nothingReserved'),
  };
}

function baseRefusal(f: BasketTopUpFacts, wallet: string): TopUpClosed | null {
  if (f.legs.length === 0) return 'notBasket';
  if (!f.active) return 'notActive';
  if (!f.holdsBorrowerPosition) return 'notHolder';
  if (f.borrowingId !== 0n && !same(f.owner, wallet)) return 'notOwner';
  return null;
}

/** Why no leg may be named: "none is priced" is said only when every leg
 *  answered; a leg that could not be read leaves it unknown. */
function noChoice(f: BasketTopUpFacts): TopUpClosed {
  return f.legs.some((l) => l.priced === null) ? 'legPricesUnread' : 'noPricedLeg';
}

function legStep(f: BasketTopUpFacts, leg: TopUpLeg | null): TopUpStep {
  if (f.reserveLeg === null) return closed('noLeg');
  if (leg === null || leg.priced === false) return closed('legUnpriced');
  if (leg.priced === null) return closed('legPriceUnread');
  return OPEN;
}

function armStep(f: BasketTopUpFacts, leg: TopUpLeg | null): TopUpStep {
  const l = legStep(f, leg);
  if (!l.open) return l;
  if (f.principalPriced === false) return closed('principalUnpriced');
  if (f.principalPriced === null) return closed('principalPriceUnread');
  return OPEN;
}

/** Why a pair of levels is outside the bounds, or null when inside. The
 *  same test as `StandingInstructionFacet._checkTopUpBounds`. */
export type BoundsRefusal = 'triggerLow' | 'triggerHigh' | 'marginShort' | 'targetHigh';

export function topUpBoundsRefusal(trigger: bigint, target: bigint, b: TopUpBounds): BoundsRefusal | null {
  if (trigger < b.triggerMinHf) return 'triggerLow';
  if (trigger > b.triggerMaxHf) return 'triggerHigh';
  if (target < trigger + b.minMarginHf) return 'marginShort';
  if (target > b.targetMaxHf) return 'targetHigh';
  return null;
}

/**
 * @notice A health factor typed as a decimal ("1.2", "1.25") in 1e18 units,
 *         or null when the text is not one: at most 18 decimals, no sign, no
 *         exponent. A value is never rounded; extra digits refuse.
 */
export function parseHealthFactor(text: string): bigint | null {
  const t = text.trim();
  const m = /^(\d{1,3})(?:\.(\d{1,18}))?$/.exec(t);
  if (!m) return null;
  const whole = BigInt(m[1]!);
  const frac = (m[2] ?? '').padEnd(18, '0');
  return whole * HF_ONE + BigInt(frac);
}

/** A 1e18 health factor as a decimal, trailing zeros trimmed ("1.25"). */
export function formatHealthFactor(v: bigint): string {
  const whole = v / HF_ONE;
  const frac = (v % HF_ONE).toString().padStart(18, '0').replace(/0+$/, '');
  return frac.length === 0 ? whole.toString() : `${whole}.${frac}`;
}

/** The arguments of `setStandingInstructions` for the top-up alone: a basket
 *  loan carries no interest payment or due-date repayment, so both are off. */
export function topUpInstructionInput(trigger: bigint, target: bigint) {
  return { topUpTriggerHf: trigger, topUpTargetHf: target, payInterest: false, repayAtDue: false, repayLeadSeconds: 0 } as const;
}
