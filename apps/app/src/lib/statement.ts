/**
 * #4103 — the activity statement, app side: the wire shape the indexer's
 * `GET /statements/{address}` answers, the period rules the app checks before
 * asking, and the codes it words in the reader's language.
 *
 * Pure (no fetch, no DOM), so the node test environment covers all of it.
 * The figures are the indexer's: this module never computes an amount or a
 * value, it only reads and checks what came back. A row whose amount or value
 * the indexer could not state stays empty here, with its reason.
 */

/** The longest period the indexer serves, in seconds (a leap year's 366 days). */
export const MAX_PERIOD_SEC = 366 * 86_400;

export type StatementDirection = 'in' | 'out';

/** What a mark says, as a code (the indexer also sends English text). */
export type StatementMarkCode =
  | 'holder-derived'
  | 'holder-uncertain'
  | 'unread-event'
  | 'seller-share-open'
  | 'index-reach'
  | 'participants-incomplete'
  | 'unread-coverage'
  | 'account-replaced';

export const MARK_CODES: readonly StatementMarkCode[] = [
  'holder-derived',
  'holder-uncertain',
  'unread-event',
  'seller-share-open',
  'index-reach',
  'participants-incomplete',
  'unread-coverage',
  'account-replaced',
];

/** Why a value (or an amount) is empty. */
export type StatementValueReason =
  | 'not recorded'
  | 'price not read yet'
  | 'no price for this asset'
  | 'price not trusted at that block'
  | 'unreadable at that block'
  | 'amount unknown'
  | 'amount not stated'
  | 'asset unknown';

export const VALUE_REASONS: readonly StatementValueReason[] = [
  'not recorded',
  'price not read yet',
  'no price for this asset',
  'price not trusted at that block',
  'unreadable at that block',
  'amount unknown',
  'amount not stated',
  'asset unknown',
];

export interface StatementRow {
  at: number;
  chainId: number;
  block: number;
  logIndex: number;
  txIndex: number | null;
  txHash: string;
  rule: string;
  event: string;
  kind: string;
  direction: StatementDirection;
  side: string | null;
  loanId: number | null;
  asset: string | null;
  /** Base units, or null when no event states it. */
  amount: string | null;
  amountDecimal: string | null;
  assetDecimals: number | null;
  counterAsset: string | null;
  counterAmount: string | null;
  fee: string | null;
  feeAsset: string | null;
  feeReason: string | null;
  value: string | null;
  unit: string | null;
  valueReason: StatementValueReason | null;
  priceDetail: string | null;
  note: string | null;
  marks: string[];
  markCodes: StatementMarkCode[];
}

export interface StatementTotal {
  asset: string | null;
  direction: StatementDirection;
  rows: number;
  amount: string;
  incomplete: boolean;
  value: string | null;
  unit: string | null;
  valueIncomplete: boolean;
}

export interface StatementMark {
  code: StatementMarkCode;
  block: number | null;
  text: string;
}

/** One terminal close of a seller claim, as the close stated it. */
export interface StatementSellerClaimClose {
  /** The asset paid in ('unknown' where the index could not read it). */
  asset: string;
  paid: string;
  grossOwed: string;
  netOwed: string;
  fullyPaid: boolean;
}

export interface StatementLoanView {
  loanId: number;
  terms: {
    principalAsset: string | null;
    collateralAsset: string | null;
    collateralAmount: string | null;
    interestRateBps: number | null;
    durationDays: number | null;
    dueTimestamp: number | null;
    openedAt: number | null;
  } | null;
  sides: string[];
  closed: { status: number; at: number } | null;
  /**
   * The wallet's seller claim on the loan. `grossPaid` is what was paid while
   * the loan was open (gross, in the lending asset); each terminal close is
   * stated apart, as it paid (on the claim's net figure, in its own asset,
   * the collateral for an in-kind close), beside what the claim still owed
   * then before and after the fee. The two are never added together.
   */
  sellerClaim: {
    grossOwed: string;
    grossPaid: string;
    paidAtClose: StatementSellerClaimClose[];
    open: boolean;
    /** The period was not read in full, so these sums may be missing
     *  something. Absent from an index that does not state it. */
    incomplete?: boolean;
  } | null;
}

export interface StatementPage {
  address: string;
  chainId: number;
  from: number;
  to: number;
  asset: string | null;
  loan: number | null;
  readThroughBlock: number | null;
  rows: StatementRow[];
  nextAfter: string | null;
  totals: StatementTotal[];
  marks: StatementMark[];
  loanView: StatementLoanView | null;
}

/** The refusals the indexer names; the app words each one. */
export type StatementRefusal =
  | 'bad-address'
  | 'chain-required'
  | 'period-required'
  | 'period-empty'
  | 'period-over-one-year'
  | 'bad-asset'
  | 'bad-loan'
  | 'bad-format'
  | 'bad-after'
  | 'period-too-busy';

export const STATEMENT_REFUSALS: readonly StatementRefusal[] = [
  'bad-address',
  'chain-required',
  'period-required',
  'period-empty',
  'period-over-one-year',
  'bad-asset',
  'bad-loan',
  'bad-format',
  'bad-after',
  'period-too-busy',
];

export function isStatementRefusal(v: unknown): v is StatementRefusal {
  return typeof v === 'string' && (STATEMENT_REFUSALS as readonly string[]).includes(v);
}

// ─── The period ──────────────────────────────────────────────────────────

/** A period as the reader picks it: two calendar days, both included (UTC). */
export interface StatementPeriod {
  from: string;
  to: string;
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function dayStart(day: string): number | null {
  if (!DAY_RE.test(day)) return null;
  const t = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  // Date.parse accepts 2026-02-31; a day that does not round-trip is not a day.
  if (new Date(t).toISOString().slice(0, 10) !== day) return null;
  return t / 1000;
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The period check the indexer applies, run first so the reader sees the
 * reason before any request: both days given, the end on or after the start,
 * and at most one year (the end day counts in full).
 */
export function checkPeriod(p: StatementPeriod): 'period-required' | 'period-empty' | 'period-over-one-year' | null {
  const from = dayStart(p.from);
  const toStart = dayStart(p.to);
  if (from === null || toStart === null) return 'period-required';
  const to = toStart + 86_400;
  if (to <= from) return 'period-empty';
  if (to - from > MAX_PERIOD_SEC) return 'period-over-one-year';
  return null;
}

/**
 * The period in unix seconds as the indexer reads the two days: the start
 * day's 00:00 UTC, and the end of the end day. Null when the period fails
 * {@link checkPeriod}.
 */
export function periodSeconds(p: StatementPeriod): { from: number; to: number } | null {
  if (checkPeriod(p) !== null) return null;
  return { from: dayStart(p.from)!, to: dayStart(p.to)! + 86_400 };
}

export type PeriodPreset = 'last30' | 'thisYear' | 'lastYear' | 'lastQuarter';
export const PERIOD_PRESETS: readonly PeriodPreset[] = ['last30', 'lastQuarter', 'thisYear', 'lastYear'];

/** A preset's two days, in UTC, as of `today`. "This year" runs to today. */
export function presetPeriod(preset: PeriodPreset, today: Date): StatementPeriod {
  const y = today.getUTCFullYear();
  const m = today.getUTCMonth();
  switch (preset) {
    case 'last30': {
      const from = new Date(Date.UTC(y, m, today.getUTCDate() - 29));
      return { from: isoDay(from), to: isoDay(today) };
    }
    case 'thisYear':
      return { from: `${y}-01-01`, to: isoDay(today) };
    case 'lastYear':
      return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
    case 'lastQuarter': {
      const q = Math.floor(m / 3);
      const start = new Date(Date.UTC(y, (q - 1) * 3, 1));
      const end = new Date(Date.UTC(y, q * 3, 0));
      return { from: isoDay(start), to: isoDay(end) };
    }
  }
}

// ─── Reading the answer ─────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStrOrNull = (v: unknown) => v === null || typeof v === 'string';
const isNumOrNull = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v));

function isRow(v: unknown): v is StatementRow {
  if (!isObj(v)) return false;
  return (
    // Every field the row view renders is checked, so a malformed value reads
    // as an unavailable statement rather than breaking the page.
    typeof v.at === 'number' &&
    typeof v.chainId === 'number' &&
    typeof v.block === 'number' &&
    isNumOrNull(v.txIndex) &&
    typeof v.event === 'string' &&
    isStrOrNull(v.side) &&
    typeof v.logIndex === 'number' &&
    typeof v.txHash === 'string' &&
    typeof v.kind === 'string' &&
    typeof v.rule === 'string' &&
    (v.direction === 'in' || v.direction === 'out') &&
    isNumOrNull(v.loanId) &&
    isStrOrNull(v.asset) &&
    isStrOrNull(v.amount) &&
    isStrOrNull(v.amountDecimal) &&
    isNumOrNull(v.assetDecimals) &&
    isStrOrNull(v.counterAsset) &&
    isStrOrNull(v.counterAmount) &&
    isStrOrNull(v.fee) &&
    isStrOrNull(v.feeAsset) &&
    isStrOrNull(v.feeReason) &&
    isStrOrNull(v.priceDetail) &&
    isStrOrNull(v.note) &&
    isStrOrNull(v.value) &&
    isStrOrNull(v.unit) &&
    (v.valueReason === null || (VALUE_REASONS as readonly unknown[]).includes(v.valueReason)) &&
    Array.isArray(v.markCodes) &&
    v.markCodes.every((c) => typeof c === 'string') &&
    Array.isArray(v.marks) &&
    v.marks.every((t) => typeof t === 'string')
  );
}

function isTotal(v: unknown): v is StatementTotal {
  return (
    isObj(v) &&
    isStrOrNull(v.asset) &&
    (v.direction === 'in' || v.direction === 'out') &&
    typeof v.amount === 'string' &&
    typeof v.incomplete === 'boolean' &&
    isStrOrNull(v.value) &&
    typeof v.valueIncomplete === 'boolean'
  );
}


function isSellerClaimClose(c: unknown): c is StatementSellerClaimClose {
  return (
    isObj(c) &&
    typeof c.asset === 'string' &&
    typeof c.paid === 'string' &&
    typeof c.grossOwed === 'string' &&
    typeof c.netOwed === 'string' &&
    typeof c.fullyPaid === 'boolean'
  );
}

/** The per-loan view, every nested field checked, so a malformed one never reaches the page. */
export function isLoanView(v: unknown): v is StatementLoanView {
  if (!isObj(v) || typeof v.loanId !== 'number') return false;
  if (!Array.isArray(v.sides) || !v.sides.every((x) => typeof x === 'string')) return false;
  if (v.closed !== null && !(isObj(v.closed) && typeof v.closed.status === 'number' && typeof v.closed.at === 'number')) return false;
  if (
    v.sellerClaim !== null &&
    !(
      isObj(v.sellerClaim) &&
      typeof v.sellerClaim.grossOwed === 'string' &&
      typeof v.sellerClaim.grossPaid === 'string' &&
      typeof v.sellerClaim.open === 'boolean' &&
      (v.sellerClaim.incomplete === undefined || typeof v.sellerClaim.incomplete === 'boolean') &&
      Array.isArray(v.sellerClaim.paidAtClose) &&
      v.sellerClaim.paidAtClose.every(isSellerClaimClose)
    )
  ) {
    return false;
  }
  if (v.terms !== null) {
    const t = v.terms;
    if (!isObj(t)) return false;
    if (!isStrOrNull(t.principalAsset) || !isStrOrNull(t.collateralAsset) || !isStrOrNull(t.collateralAmount)) return false;
    // stored-term: a loan's terms, and only their shape is checked.
    if (!isNumOrNull(t.interestRateBps) || !isNumOrNull(t.durationDays) || !isNumOrNull(t.dueTimestamp) || !isNumOrNull(t.openedAt)) return false;
  }
  return true;
}

/**
 * The answer, checked: a body of any other shape reads as unavailable rather
 * than as a statement with missing rows. An unknown mark code or row kind is
 * kept (the indexer may be newer than the app); the page shows its text.
 */
export function readStatementPage(raw: unknown): StatementPage | null {
  if (!isObj(raw)) return null;
  if (!Array.isArray(raw.rows) || !raw.rows.every(isRow)) return null;
  if (!Array.isArray(raw.totals) || !raw.totals.every(isTotal)) return null;
  if (!Array.isArray(raw.marks) || !raw.marks.every((m) => isObj(m) && typeof m.code === 'string' && typeof m.text === 'string')) return null;
  if (!isStrOrNull(raw.nextAfter) || typeof raw.chainId !== 'number' || typeof raw.from !== 'number' || typeof raw.to !== 'number') return null;
  if (raw.loanView !== null && raw.loanView !== undefined && !isLoanView(raw.loanView)) return null;
  return {
    ...(raw as unknown as StatementPage),
    loanView: (raw.loanView as StatementLoanView | null | undefined) ?? null,
  };
}

/** The query string for one request. Days are sent as the reader picked them. */
export interface StatementQuery {
  chainId: number;
  address: string;
  period: StatementPeriod;
  asset?: string;
  loan?: number;
}

export function statementPath(q: StatementQuery, opts: { format?: 'json' | 'csv'; after?: string } = {}): string {
  const sp = new URLSearchParams({ chainId: String(q.chainId), from: q.period.from, to: q.period.to });
  if (q.asset) sp.set('asset', q.asset.toLowerCase());
  if (q.loan !== undefined) sp.set('loan', String(q.loan));
  if (opts.format === 'csv') sp.set('format', 'csv');
  if (opts.after) sp.set('after', opts.after);
  return `/statements/${q.address.toLowerCase()}?${sp.toString()}`;
}

/**
 * Pages joined into one statement. The totals and marks are the whole
 * period's on every page, so the first page's stand; the rows are appended.
 */
export function joinPages(pages: readonly StatementPage[]): StatementPage | null {
  if (pages.length === 0) return null;
  const first = pages[0]!;
  return { ...first, rows: pages.flatMap((p) => p.rows), nextAfter: pages[pages.length - 1]!.nextAfter };
}

// ─── Words ────────────────────────────────────────────────────────────────

/**
 * Each row kind the indexer names, to its copy key. A kind missing here is
 * shown as the indexer gave it, so a newer indexer never blanks a row.
 */
export const KIND_KEYS: Readonly<Record<string, string>> = {
  'Advance lent': 'advanceLent',
  'Advance received': 'advanceReceived',
  'Advance repaid': 'advanceRepaid',
  'Advance repaid from a loan payment': 'advanceRepaidFromPayment',
  'Advance repaid in collateral': 'advanceRepaidInCollateral',
  'Advance repayment received': 'advanceRepaymentReceived',
  'Collateral bought': 'collateralBought',
  'Collateral handed over': 'collateralHandedOver',
  'Collateral handed over (match)': 'collateralHandedOverMatch',
  'Collateral lost in transfer': 'collateralLostInTransfer',
  'Collateral moved to the position’s new holder': 'collateralMovedToNewHolder',
  'Collateral received': 'collateralReceived',
  'Collateral received (liquidation)': 'collateralReceivedLiquidation',
  'Collateral received instead': 'collateralReceivedInstead',
  'Collateral received with the position': 'collateralReceivedWithBorrowing',
  'Collateral sale proceeds received': 'collateralSaleProceedsReceived',
  'Collateral sold': 'collateralSold',
  'Debt paid as liquidator': 'debtPaidAsLiquidator',
  'Debt settled by internal match': 'debtSettledByInternalMatch',
  'Debt settled by liquidation': 'debtSettledByLiquidation',
  'Debt settled from sale proceeds': 'debtSettledFromSaleProceeds',
  'Extension fee paid': 'extensionFeePaid',
  'Extra returned': 'extraReturned',
  'Fee tariff paid in VPFI': 'feeTariffPaidInVpfi',
  'Handover shortfall paid': 'handoverShortfallPaid',
  'Handover shortfall received': 'handoverShortfallReceived',
  'Held funds moved to the position’s new holder': 'heldFundsMovedToNewHolder',
  'Held funds received with the position': 'heldFundsReceivedWithPosition',
  'Integrator share received': 'integratorShareReceived',
  'Interest paid': 'interestPaid',
  'Interest received': 'interestReceived',
  'Interest reversed (arrived short)': 'interestReversed',
  'Internal match proceeds received': 'internalMatchProceedsReceived',
  'Keeper bonus received': 'keeperBonusReceived',
  'Keeper reward received': 'keeperRewardReceived',
  'Late fee paid': 'lateFeePaid',
  'Late fee received': 'lateFeeReceived',
  'Lender position bought': 'lenderPositionBought',
  'Lender position sold': 'lenderPositionSold',
  'Liquidation or default proceeds received': 'liquidationOrDefaultProceedsReceived',
  'Loan paid off by refinance': 'loanPaidOffByRefinance',
  'Loan repaid by collateral swap': 'loanRepaidByCollateralSwap',
  'Match incentive received': 'matchIncentiveReceived',
  'Matcher fee received': 'matcherFeeReceived',
  'Notification fee paid': 'notificationFeePaid',
  'Price paid for collateral': 'pricePaidForCollateral',
  'Offer’s set-aside amount received as its token’s holder': 'offerSetAsideReceived',
  'Offer’s set-aside amount sent to its token’s holder': 'offerSetAsideSent',
  'Opening fee paid': 'openingFeePaid',
  'Perk paid in VPFI': 'perkPaidInVpfi',
  'Principal lent': 'principalLent',
  'Principal received': 'principalReceived',
  'Principal repaid': 'principalRepaid',
  'Principal repaid by collateral swap': 'principalRepaidByCollateralSwap',
  'Principal returned': 'principalReturned',
  'Received from another wallet’s vault': 'receivedFromAnotherVault',
  'Referral share received': 'referralShareReceived',
  'Rental fee paid': 'rentalFeePaid',
  'Rental fee received': 'rentalFeeReceived',
  'Reward received': 'rewardReceived',
  'Sale handling fee and keeper bonus paid': 'saleHandlingFeePaid',
  'Sale shortfall paid': 'saleShortfallPaid',
  'Sale shortfall received': 'saleShortfallReceived',
  'Seller interest received': 'sellerInterestReceived',
  'Sent from the vault to another wallet': 'sentToAnotherWallet',
};

/** Each value reason to its copy key. */
export const REASON_KEYS: Readonly<Record<StatementValueReason, string>> = {
  'not recorded': 'notRecorded',
  'price not read yet': 'priceNotReadYet',
  'no price for this asset': 'noPrice',
  'price not trusted at that block': 'priceNotTrusted',
  'unreadable at that block': 'unreadable',
  'amount unknown': 'amountUnknown',
  'amount not stated': 'amountNotStated',
  'asset unknown': 'assetUnknown',
};

/** Each mark code to its copy key. */
export const MARK_KEYS: Readonly<Record<StatementMarkCode, string>> = {
  'holder-derived': 'holderDerived',
  'holder-uncertain': 'holderUncertain',
  'unread-event': 'unreadEvent',
  'seller-share-open': 'sellerShareOpen',
  'index-reach': 'indexReach',
  'participants-incomplete': 'participantsIncomplete',
  'unread-coverage': 'unreadCoverage',
  'account-replaced': 'accountReplaced',
};

/** Each refusal to its copy key. */
export const REFUSAL_KEYS: Readonly<Record<StatementRefusal, string>> = {
  'bad-address': 'badAddress',
  'chain-required': 'chainRequired',
  'period-required': 'periodRequired',
  'period-empty': 'periodEmpty',
  'period-over-one-year': 'periodOverOneYear',
  'bad-asset': 'badAsset',
  'bad-loan': 'badLoan',
  'bad-format': 'badFormat',
  'bad-after': 'badAfter',
  'period-too-busy': 'periodTooBusy',
};

/** The file name a JSON download is saved under. */
export function jsonFileName(q: StatementQuery): string {
  return `activity-statement-${q.chainId}-${q.address.toLowerCase().slice(2, 10)}-${q.period.from}.json`;
}
