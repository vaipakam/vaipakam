/**
 * The secondary market, buyer side: what a standing sale listing sells. A
 * loan-sale offer is the lender position of a running loan; taking it pays
 * the listed principal and makes the taker that loan's lender, inside the
 * same transaction (`OfferAcceptFacet` completes the sale through
 * `EarlyWithdrawalSettleFacet.completeLoanSaleInternal`).
 *
 * Every figure here is the protocol's own read of the position
 * (`PositionWorthFacet.positionWorth`) or of the listing
 * (`SaleAdmissionFacet.getSaleListingBounds`); a figure the protocol could
 * not read is carried as unknown, never as zero. The one figure the protocol
 * does not publish before the fill, the seller's top-up when the listing's
 * rate is above the loan's own, is given as the bound the listing enforces.
 */
import type { Abi, Log, PublicClient } from 'viem';
import { parseEventLogs } from 'viem';
import { DAYS_PER_YEAR } from '../offers/model';
import { EarlyWithdrawalSettleFacetABI, LoanClockFacetABI, LoanFacetABI, PositionWorthFacetABI, SaleAdmissionFacetABI, SellerClaimFacetABI } from '@vaipakam/contracts/abis';
import { readPositionOwnerFor } from '../positions/positionNft';

type Hex = `0x${string}`;

const LOAN = LoanFacetABI as Abi;
const LOAN_CLOCK = LoanClockFacetABI as Abi;
const WORTH = PositionWorthFacetABI as Abi;
const ADMISSION = SaleAdmissionFacetABI as Abi;
const SETTLE = EarlyWithdrawalSettleFacetABI as Abi;
const SELLER = SellerClaimFacetABI as Abi;

/** `LibVaipakam.LoanStatus.Active`. */
const LOAN_ACTIVE = 0;
/** `LibVaipakam.CollateralKind`. */
const COLLATERAL_SINGLE = 0;
const COLLATERAL_BASKET = 1;

/** One asset of a basket loan's collateral, as the protocol reads it now. */
export interface SaleLeg {
  asset: Hex;
  amount: bigint;
  /** Its value now (1e18 numeraire), or null when its price was not read. */
  value: bigint | null;
}

/** What the loan holds: one asset, or a basket stated asset by asset. A
 *  basket has no single asset or amount (the protocol reports those as
 *  zero), so the two shapes are never read as each other. */
export type SaleCollateral = { kind: 'single'; asset: Hex; amount: bigint } | { kind: 'basket'; legs: readonly SaleLeg[] };

export interface SaleFacts {
  loanId: bigint;
  /** The loan's lender position token: what the buyer receives. */
  lenderTokenId: bigint;
  /** Whether the loan is running (a sale of any other loan is refused). */
  active: boolean;
  /** The address the loan records as its borrower: the custody address
   *  its collateral and claims are held for, which a transfer of the
   *  borrower position does not change until it is consolidated. */
  borrower: Hex;
  /** Who holds the borrower position token now: the counterparty the sale
   *  admits the buyer against (`LoanFacet.initiateLoan` resolves the
   *  continuing borrower by `ownerOf(borrowerTokenId)`). */
  borrowerHolder: Hex;
  principal: bigint;
  /** The loan's own yearly rate, in bps. */
  loanRateBps: bigint;
  /** The loan's own term, in days, from its start. The buyer's signature
   *  binds this, not the listing's remaining days. */
  durationDays: bigint;
  /** The collateral the loan holds now. A single asset's amount
   *  (`getLoanDetails`) is the floor the buyer's signature binds. */
  collateral: SaleCollateral;
  /** The treasury's share of the interest this loan pays its lender side,
   *  in bps: the loan's own snapshot from when it opened
   *  (`treasuryFeeBpsAtInit`, a zero stamp reading the frozen legacy 1%,
   *  as `LibVaipakam.effectiveTreasuryFeeBps` does), never today's setting.
   *  A sale keeps it. */
  treasuryFeeBps: bigint;
  /** The loan-to-value at which the loan can be liquidated, fixed when it
   *  opened (`liquidationLtvBpsAtInit`); null when the stamp is zero. */
  liquidationLtvBps: bigint | null;
  /** What the borrower owes now, or null when the protocol could not read it. */
  owedNow: bigint | null;
  /** Loan-to-value (bps) and health factor (1e18), or null when unread. */
  risk: { ltvBps: bigint; healthFactor: bigint } | null;
  /** When the loan falls due and when its grace ends (unix seconds), from
   *  the loan clock (`LoanClockFacet.getLoanDeadlines`). The read refuses
   *  when the clock cannot be read: a due date of zero would price the
   *  sale as owing no interest. */
  dueAt: number;
  graceEnd: number;
  pastDue: boolean;
  /** Paused time the loan's due date has been moved by since it started.
   *  A full-term loan's least interest is fixed when its interest clock
   *  starts, so a pause after that moves the due date without raising what
   *  an early repayment owes (`LibLoanClock.minimumInterestSeconds`). */
  pauseCredit: bigint;
  /** Interest earlier holders earned and were not yet paid: it is paid
   *  first from the borrower's later interest, before the buyer's share. */
  sellerClaimsAhead: bigint;
  /** Interest the seller (the current holder) has earned and not been paid,
   *  as of this read (`SellerClaimFacet.getInterestLedger`). The sale turns
   *  it into one more claim ahead of the buyer, and it keeps growing with
   *  the loan's interest until the fill, so the claim the fill records is at
   *  least this. */
  sellerEarnedNow: bigint;
  /** Funds held for the lender on this loan now, which move to the buyer. */
  heldNow: bigint;
  /** An advance against the position is open (what it is owed is paid
   *  first from what reaches the position). */
  advance: { owed: bigint } | null;
  /** The listing's recorded bounds: the least the seller agreed to come out
   *  with and the most held funds that may move, enforced until `expiry`. */
  bounds: { minSellerNet: bigint; maxHeld: bigint; expiry: number } | null;
}

interface LoanRow {
  status: number;
  /** The address the loan records as its borrower: the custody address
   *  its collateral and claims are held for, which a transfer of the
   *  borrower position does not change until it is consolidated. */
  borrower: Hex;
  /** Who holds the borrower position token now: the counterparty the sale
   *  admits the buyer against (`LoanFacet.initiateLoan` resolves the
   *  continuing borrower by `ownerOf(borrowerTokenId)`). */
  borrowerHolder: Hex;
  principal: bigint;
  interestRateBps: bigint;
  durationDays: bigint;
  collateralAmount: bigint;
  lenderTokenId: bigint;
  borrowerTokenId: bigint;
  treasuryFeeBpsAtInit: number;
  liquidationLtvBpsAtInit: number;
}

/** `LibVaipakam.LEGACY_TREASURY_FEE_BPS`: what a zero fee stamp reads as. */
const LEGACY_TREASURY_FEE_BPS = 100n;

interface WorthRow {
  status: number;
  collateralAsset: Hex;
  collateralAmount: bigint;
  collateralKind: number;
  collateralLegs: readonly { asset: Hex; amount: bigint; value: bigint; valueKnown: boolean; tier: number }[];
  owedNow: bigint;
  owedKnown: boolean;
  ltvBps: bigint;
  healthFactor: bigint;
  riskKnown: boolean;
  dueAt: bigint;
  graceEnd: bigint;
  pastDue: boolean;
  sellerClaimsAhead: bigint;
  advanceOpen: boolean;
  advanceOwed: bigint;
}

/** The loan's collateral from the position read. A kind this app does not
 *  know, or a basket with no asset stated, is an unread loan: it is never
 *  shown as holding nothing. */
export function saleCollateral(worth: Pick<WorthRow, 'collateralKind' | 'collateralAsset' | 'collateralLegs'>, loanAmount: bigint): SaleCollateral {
  const kind = Number(worth.collateralKind);
  if (kind === COLLATERAL_SINGLE) return { kind: 'single', asset: worth.collateralAsset, amount: loanAmount };
  if (kind !== COLLATERAL_BASKET || worth.collateralLegs.length === 0) throw new Error('the loan’s collateral could not be read');
  return { kind: 'basket', legs: worth.collateralLegs.map((l) => ({ asset: l.asset, amount: l.amount, value: l.valueKnown ? l.value : null })) };
}

/** The collateral amount a buyer's signature binds. A basket has no single
 *  amount to bind, so signing for one is refused rather than bound to zero. */
export function signedSaleCollateral(f: Pick<SaleFacts, 'collateral' | 'loanId'>): bigint {
  if (f.collateral.kind !== 'single') throw new Error(`loan ${f.loanId} holds a basket of collateral`);
  return f.collateral.amount;
}

/** Every asset the loan holds, for naming them. */
export const saleCollateralAssets = (c: SaleCollateral): Hex[] => (c.kind === 'single' ? [c.asset] : c.legs.map((l) => l.asset));

/** The position a sale listing sells, read at one block. */
export async function readSaleFacts(c: PublicClient, diamond: Hex, loanId: bigint, blockNumber?: bigint): Promise<SaleFacts> {
  const at = blockNumber === undefined ? {} : { blockNumber };
  const loan = (await c.readContract({ address: diamond, abi: LOAN, functionName: 'getLoanDetails', args: [loanId], ...at })) as LoanRow;
  const [worth, bounds, ledger, deadlines, borrowerHolder] = await Promise.all([
    c.readContract({ address: diamond, abi: WORTH, functionName: 'positionWorth', args: [loan.lenderTokenId], ...at }) as Promise<WorthRow>,
    c.readContract({ address: diamond, abi: ADMISSION, functionName: 'getSaleListingBounds', args: [loanId], ...at }) as Promise<
      readonly [boolean, bigint, bigint, bigint, bigint]
    >,
    c.readContract({ address: diamond, abi: SELLER, functionName: 'getInterestLedger', args: [loanId], ...at }) as Promise<readonly [bigint, bigint, number, readonly unknown[]]>,
    c.readContract({ address: diamond, abi: LOAN_CLOCK, functionName: 'getLoanDeadlines', args: [loanId], ...at }) as Promise<readonly [bigint, bigint, bigint, bigint]>,
    // Owners live at the PositionNFT, not the Diamond (#3205): the one door
    // reads it there, refusing a retired token.
    readPositionOwnerFor(c, diamond, loan.borrowerTokenId, blockNumber) as Promise<Hex>,
  ]);
  const [recorded, minSellerNet, maxHeld, expiry, heldNow] = bounds;
  const [, pauseCredit, maturity, graceEnd] = deadlines;
  // The position read takes its dates from the same clock and reports zero
  // when it could not read it: a zero or a disagreement is an unread clock,
  // never a due date.
  if (maturity === 0n || worth.dueAt !== maturity || worth.graceEnd !== graceEnd) throw new Error('the loan clock could not be read');
  return {
    loanId,
    lenderTokenId: loan.lenderTokenId,
    active: Number(loan.status) === LOAN_ACTIVE,
    borrower: loan.borrower,
    borrowerHolder,
    principal: loan.principal,
    loanRateBps: BigInt(loan.interestRateBps),
    durationDays: BigInt(loan.durationDays),
    collateral: saleCollateral(worth, loan.collateralAmount),
    treasuryFeeBps: Number(loan.treasuryFeeBpsAtInit) === 0 ? LEGACY_TREASURY_FEE_BPS : BigInt(loan.treasuryFeeBpsAtInit),
    liquidationLtvBps: Number(loan.liquidationLtvBpsAtInit) === 0 ? null : BigInt(loan.liquidationLtvBpsAtInit),
    owedNow: worth.owedKnown ? worth.owedNow : null,
    risk: worth.riskKnown ? { ltvBps: BigInt(worth.ltvBps), healthFactor: worth.healthFactor } : null,
    dueAt: Number(maturity),
    graceEnd: Number(graceEnd),
    pastDue: worth.pastDue,
    pauseCredit,
    sellerClaimsAhead: worth.sellerClaimsAhead,
    sellerEarnedNow: ledger[0],
    heldNow,
    advance: worth.advanceOpen ? { owed: worth.advanceOwed } : null,
    bounds: recorded ? { minSellerNet, maxHeld, expiry: Number(expiry) } : null,
  };
}

/**
 * The seller's top-up into the funds held for the buyer: the listing's rate
 * over the loan's own, for the rest of the term, computed at the fill. None
 * when the listing's rate is not above the loan's. Otherwise the listing's
 * floor bounds it (the fill is refused if the seller would net less than
 * the floor), so it is at most the principal less that floor while the
 * floor is enforced; past the listing's expiry, or with no floor recorded,
 * no bound is known.
 */
export type SaleTopUp = { kind: 'none' } | { kind: 'atMost'; amount: bigint } | { kind: 'unbounded' };

export function saleTopUp(f: Pick<SaleFacts, 'principal' | 'loanRateBps' | 'bounds'>, saleRateBps: bigint, now: number): SaleTopUp {
  if (saleRateBps <= f.loanRateBps) return { kind: 'none' };
  if (f.bounds === null || now > f.bounds.expiry) return { kind: 'unbounded' };
  return { kind: 'atMost', amount: f.principal > f.bounds.minSellerNet ? f.principal - f.bounds.minSellerNet : 0n };
}

/** Interest the running loan accrues from `now` to its due date on the
 *  principal outstanding, at its own rate, by the protocol's rule
 *  (principal × rate × seconds ÷ (365 days × 10,000)): what reaches the
 *  lender side by the due date beyond what was earned before. Zero past the
 *  due date. */
export function saleInterestToDue(f: Pick<SaleFacts, 'principal' | 'loanRateBps' | 'dueAt'>, nowSec: number): bigint {
  const left = BigInt(Math.max(0, f.dueAt - nowSec));
  return (f.principal * f.loanRateBps * left) / (DAYS_PER_YEAR * 86_400n * 10_000n);
}

/** A key over the facts the buyer's review states: a re-read that differs
 *  is a change to review again. Risk, what is owed and the seller's earned
 *  interest move every block, so they are shown and not compared. */
export function saleFactsKey(f: SaleFacts | null): string {
  if (f === null) return 'unread';
  const b = f.bounds === null ? 'none' : `${f.bounds.minSellerNet}:${f.bounds.maxHeld}:${f.bounds.expiry}`;
  // A basket's values move with prices, so its assets and amounts are the key.
  const held = f.collateral.kind === 'single' ? f.collateral.amount : f.collateral.legs.map((l) => `${l.asset.toLowerCase()}:${l.amount}`).join(',');
  return [f.loanId, f.lenderTokenId, f.active, f.borrower, f.borrowerHolder, f.principal, f.loanRateBps, f.durationDays, held, f.treasuryFeeBps, f.liquidationLtvBps ?? 'none', f.dueAt, f.sellerClaimsAhead, f.heldNow, f.advance?.owed ?? 'none', b].join('|');
}

/** Whether this transaction completed the sale of `loanId` to `buyer`, from
 *  its own log (`LoanSaleCompleted`). */
export function saleCompleted(logs: readonly Log[], diamond: Hex, loanId: bigint, buyer: Hex): boolean {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: SETTLE, logs: [...own], eventName: 'LoanSaleCompleted', strict: false }) as unknown as {
    args: { loanId?: bigint; newLender?: Hex };
  }[];
  return events.some((e) => e.args.loanId === loanId && e.args.newLender?.toLowerCase() === buyer.toLowerCase());
}
