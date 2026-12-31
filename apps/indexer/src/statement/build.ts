/**
 * #4103 — the activity statement's rows, from stored events (LenderKitDesign
 * §6, §10). Pure: the route (`route.ts`) reads the events, the loan openings,
 * the position history and the stored prices, and this module turns them into
 * rows by the ONE mapping table (`rowTable.ts`).
 *
 * WHAT IT STATES AND WHAT IT DOES NOT. Every row carries the amount the
 * event states, in base units always and in whole units where the asset's
 * decimals were read. A value in the unit of account is shown only from the
 * price stored for that block; with no price the cell is empty and the
 * reason says why ("not recorded", "price not read yet", the refusal's name,
 * "unreadable at that block"). A party the event does not name (the holder of
 * a loan side) is taken from the position history, and a row whose holder
 * cannot be placed exactly says so. A transaction with an event the index
 * could not read marks its rows, and the totals they feed.
 */
import { LOAN_ARGS_BY_EVENT, diffOf, itemsOf, matchInterestOf, OUTFLOW_CLAIM_CUSTODY, ownInterestOf, parkedReleaseAtSale, paymentEndOf, rulesFor, SALE_RELEASE_CONTEXT_KINDS, sellerPaymentsOf, toBigInt, type AmountRef, type Args, type AssetRef, type FeeRef, type LoanSide, type RowLeg, type RowRule, type TxScope } from './rowTable';

const ZERO = '0x0000000000000000000000000000000000000000';
const isAddress = (v: unknown): v is string => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v);

/** One stored event. */
export interface StatementEvent {
  block: number;
  logIndex: number;
  txIndex: number | null;
  txHash: string;
  blockAt: number;
  kind: string;
  /** The loan the event concerns: its stored loan id, else the loan its payload names. */
  loanId: number | null;
  args: Args;
}

/** One acquisition of a loan side (`loan_participants`). */
export interface Acquisition {
  loanId: number;
  wallet: string;
  role: LoanSide;
  fromAt: number;
  /** The event that made the holder, where recorded (#3921 B2). */
  block: number | null;
  logIndex: number | null;
}

/** What a loan's opening stated (`LoanInitiatedDetails`). */
export interface LoanOpening {
  principalAsset: string | null;
  collateralAsset: string | null;
  prepayAsset: string | null;
  collateralAmount: string | null;
  /** The collateral's kind: 0 = ERC-20, 1 = ERC-721, 2 = ERC-1155. */
  collateralAssetType: number | null;
  /** An ERC-1155 collateral's token count. */
  collateralQuantity: string | null;
  /** 0 = an ERC-20 principal. */
  assetType: number | null;
  interestRateBps: number | null;
  durationDays: number | null;
  dueTimestamp: number | null;
  openedAt: number | null;
  lender: string | null;
  borrower: string | null;
}

/** A stored price row (`statement_prices`). */
export interface StoredPrice {
  status: 'pending' | 'priced' | 'refused' | 'unreadable';
  price: string | null;
  priceDecimals: number | null;
  assetDecimals: number | null;
  unit: string | null;
  reason: string | null;
}

export interface StatementInput {
  wallet: string;
  chainId: number;
  /** Unix seconds, inclusive. */
  from: number;
  /** Unix seconds, exclusive. */
  to: number;
  asset?: string;
  loanId?: number;
  /** Every candidate event, with every event of the same loan in the same transaction. */
  events: readonly StatementEvent[];
  acquisitions: readonly Acquisition[];
  openings: ReadonlyMap<number, LoanOpening>;
  /** Keyed `${block}|${asset}`. */
  prices: ReadonlyMap<string, StoredPrice>;
  /** The account each vault the events name belongs to, both lower-case. */
  vaultAccounts?: ReadonlyMap<string, string>;
  /** Transactions holding an event the index could not read. */
  undecodedTx: ReadonlySet<string>;
  /**
   * What the index did not read of this statement (its reach, the wallet
   * index, unread events). Listed after the rows' own marks, and any one of
   * them marks every total: a movement the index did not read has no row
   * that could mark it.
   */
  coverageMarks: readonly StatementMark[];
}

export type ValueReason =
  | 'not recorded'
  | 'price not read yet'
  | 'no price for this asset'
  | 'price not trusted at that block'
  | 'unreadable at that block'
  | 'amount unknown'
  | 'amount not stated'
  | 'asset unknown';

/** The price guard's refusals that mean it has no price for the asset; every other refusal is a price it did not trust. */
const NO_PRICE_REFUSALS = new Set(['NoPriceFeed', 'ZeroPrice', 'PadNumeraireRateUnavailable']);

/** The reason a refused price gives, from the refusal's name. */
export function refusalReason(name: string | null): ValueReason {
  return name !== null && NO_PRICE_REFUSALS.has(name) ? 'no price for this asset' : 'price not trusted at that block';
}

/** One statement row. */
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
  direction: 'in' | 'out';
  side: LoanSide | null;
  loanId: number | null;
  asset: string | null;
  /** Base units, or null when it cannot be stated. */
  amount: string | null;
  /** Whole units, where the asset's decimals were read. */
  amountDecimal: string | null;
  assetDecimals: number | null;
  counterAsset: string | null;
  counterAmount: string | null;
  fee: string | null;
  feeAsset: string | null;
  /** Why a receipt carries no fee figure. */
  feeReason: string | null;
  value: string | null;
  unit: string | null;
  valueReason: string | null;
  /** The refusal's name, or the read failure, behind an empty value. */
  priceDetail: string | null;
  note: string | null;
  /** Statements about how sure the row is (holder not placed exactly, an unread event in its transaction). */
  marks: string[];
  /** The same statements as codes, for a reader that words them itself. */
  markCodes: MarkCode[];
}

/** What a mark says, as a code: the app words it in the reader's language. */
export type MarkCode =
  | 'holder-derived'
  | 'holder-uncertain'
  | 'unread-event'
  | 'seller-share-open'
  | 'index-reach'
  | 'participants-incomplete'
  | 'unread-coverage'
  | 'account-replaced';

/** A statement-level mark: its code, the block it names where it names one, and its text. */
export interface StatementMark {
  code: MarkCode;
  block: number | null;
  text: string;
}

export interface StatementTotal {
  asset: string | null;
  direction: 'in' | 'out';
  rows: number;
  /** Base units, over the rows with a stated amount. */
  amount: string;
  /** Some row of this group has no stated amount, or is marked. */
  incomplete: boolean;
  /** The sum of the stated values, per unit, and whether any row had none. */
  value: string | null;
  unit: string | null;
  valueIncomplete: boolean;
}

export interface Statement {
  rows: StatementRow[];
  totals: StatementTotal[];
  /** Statements about the whole statement (an unread event, a holder not placed exactly). */
  marks: StatementMark[];
}

export const MARK_HOLDER_DERIVED =
  'The event names only the loan: this wallet is placed as the payer or recipient because it held that side of the loan at the event.';
export const MARK_HOLDER_UNCERTAIN =
  'The position changed hands in the same block as this event; this wallet may not have held it at the event.';
export const MARK_ACCOUNT_REPLACED =
  'This account had been replaced by then: its replacement wallet acts for it, and pays from its own wallet where a step takes the payment from the caller. The index does not record which wallet that is, so this row may be that wallet’s. The replacement may also have been made some time before the platform recorded it.';
export const MARK_UNDECODED = 'An event in this transaction could not be read by the index; this row may be incomplete.';
export const MARK_SELLER_SHARE_OPEN =
  'An earlier holder’s seller claim on this loan was still open after this payment: part of this amount goes to that holder when the claim is paid later, stated in their own rows.';
export const FEE_UNSTATED = "The events of this route do not state the treasury's share.";

/** The receipts whose route states no treasury share. */
const FEE_UNSTATED_RULES = new Set([
  'LoanInterestPaid.gross',
  'LoanPartiallyLiquidated.interestRepaid',
  'ForcedSaleSettled.lenderPaid',
  'LiquidationDiscounted.totalDebt',
  'LoanRepaid.rent',
  'LoanRepaid.lateFee',
  'LoanPreclosedDirect.rent',
  'LoanPreclosedDirect.lateFee',
  'LoanObligationTransferred.rent',
  'PartialRepaid.rent',
  'LoanDefaulted.rental',
  'AutoDailyDeducted.dayFeeDeducted',
]);

const lc = (s: string) => s.toLowerCase();

/** `amount × price / 10^(priceDecimals + assetDecimals)` as an exact decimal string. */
export function valueOf(amount: bigint, price: bigint, priceDecimals: number, assetDecimals: number): string {
  return toDecimal(amount * price, priceDecimals + assetDecimals);
}

/** An integer scaled by 10^decimals, as an exact decimal string with no trailing zeros. */
export function toDecimal(v: bigint, decimals: number): string {
  const neg = v < 0n;
  const s = (neg ? -v : v).toString().padStart(decimals + 1, '0');
  const whole = s.slice(0, s.length - decimals);
  const frac = decimals > 0 ? s.slice(s.length - decimals).replace(/0+$/, '') : '';
  return `${neg ? '-' : ''}${whole}${frac ? '.' + frac : ''}`;
}

/** Sum of exact decimal strings. */
function addDecimal(a: string, b: string): string {
  const scale = (x: string) => (x.includes('.') ? x.split('.')[1]!.length : 0);
  const d = Math.max(scale(a), scale(b));
  const big = (x: string) => {
    const [w, f = ''] = x.replace('-', '').split('.');
    const v = BigInt(w! + f.padEnd(d, '0'));
    return x.startsWith('-') ? -v : v;
  };
  return toDecimal(big(a) + big(b), d);
}

type Holder = { wallet: string; exact: boolean } | { tied: string[] } | null;

/**
 * The holder of a loan side at an event. Where an acquisition records the
 * event that made it, the order is exact (block, then place in the block).
 * Otherwise acquisitions are placed by block time, and a move in the event's
 * own second may have come before or after it: every candidate is named.
 * Two wallets taking the side in the same second are a tie either way (see
 * below).
 */
const acquisitionIndexes = new WeakMap<readonly Acquisition[], Map<string, Acquisition[]>>();
/** `acqs` grouped by loan and side, built once per list, so each holder read stays bounded by its own side's history. */
function acquisitionsOf(acqs: readonly Acquisition[], loanId: number, role: LoanSide): readonly Acquisition[] {
  let m = acquisitionIndexes.get(acqs);
  if (!m) {
    m = new Map<string, Acquisition[]>();
    for (const a of acqs) {
      const k = `${a.loanId}|${a.role}`;
      const l = m.get(k);
      if (l) l.push(a);
      else m.set(k, [a]);
    }
    acquisitionIndexes.set(acqs, m);
  }
  return m.get(`${loanId}|${role}`) ?? [];
}

export function holderAt(acqs: readonly Acquisition[], loanId: number, role: LoanSide, ev: StatementEvent): Holder {
  const mine = acquisitionsOf(acqs, loanId, role);
  if (mine.length === 0) return null;
  const before = (a: Acquisition): 'yes' | 'no' | 'maybe' => {
    if (a.block !== null && a.logIndex !== null) {
      if (a.block !== ev.block) return a.block < ev.block ? 'yes' : 'no';
      return a.logIndex <= ev.logIndex ? 'yes' : 'no';
    }
    if (a.fromAt !== ev.blockAt) return a.fromAt < ev.blockAt ? 'yes' : 'no';
    return 'maybe';
  };
  // The latest acquisition surely at or before the event, then any that may be.
  const sure = mine.filter((a) => before(a) === 'yes');
  const maybe = mine.filter((a) => before(a) === 'maybe');
  const latest = sure.reduce<Acquisition | null>((best, a) => {
    if (!best) return a;
    const k = (x: Acquisition) => [x.block ?? -1, x.logIndex ?? -1, x.fromAt];
    const [ab, al, af] = k(a);
    const [bb, bl, bf] = k(best);
    // Exact positions order by position; otherwise by time.
    if (a.block !== null && best.block !== null) return ab! > bb! || (ab === bb && al! > bl!) ? a : best;
    return af! > bf! ? a : best;
  }, null);
  const candidates = new Set<string>();
  if (latest) {
    candidates.add(latest.wallet);
    // The participation record keeps one row per wallet, side and second:
    // a wallet that handed the side on and took it back in the same second
    // (A to B to A) keeps only its first row there. So where another wallet
    // also took the side in the latest acquisition's second, which of them
    // held it after that second is not known from the record, even when the
    // rows carry their positions: stated as a tie, never guessed.
    for (const a of sure) if (a.fromAt === latest.fromAt) candidates.add(a.wallet);
  }
  for (const a of maybe) candidates.add(a.wallet);
  if (candidates.size === 0) return null;
  if (candidates.size === 1) return { wallet: [...candidates][0]!, exact: maybe.length === 0 };
  return { tied: [...candidates].sort() };
}

/**
 * When the platform first recorded `wallet` as a replaced (retired)
 * protected account: the earliest ProtectionApplied naming it with `retired`
 * set, or null. The replacement itself happens in the account's vault, which
 * the index does not read, so it may precede this record. Found once per
 * statement, so each row asks only whether it comes at or after that point.
 */
function firstRetirement(events: readonly StatementEvent[], wallet: string): { block: number; logIndex: number } | null {
  let first: { block: number; logIndex: number } | null = null;
  for (const e of events) {
    if (e.kind !== 'ProtectionApplied') continue;
    if (!(e.args.retired === true || e.args.retired === 'true')) continue;
    if (lc(String(e.args.account ?? '')) !== wallet) continue;
    if (!first || e.block < first.block || (e.block === first.block && e.logIndex < first.logIndex)) {
      first = { block: e.block, logIndex: e.logIndex };
    }
  }
  return first;
}

/** The first wallet a companion event of the transaction names, in the order the rule lists them. */
function namedPayer(
  refs: ReadonlyArray<{ event: string; arg: string }>,
  tx: TxScope,
  ownPayment = false,
  following = false,
): string | null {
  // Only the event closing this event's own payment, when the rule says so.
  const end = ownPayment ? paymentEndOf(tx) : -1;
  if (ownPayment && end < 0) return null;
  let scope: readonly TxScope['events'][number][] = ownPayment ? [tx.events[end]!] : tx.events;
  if (following) {
    // Only the events after this one, up to the next event of its own kind.
    if (tx.self === undefined || tx.self < 0) return null;
    const self = tx.events[tx.self]!;
    let stop = tx.events.length;
    for (let i = tx.self + 1; i < tx.events.length; i++) if (tx.events[i]!.name === self.name) { stop = i; break; }
    scope = tx.events.slice(tx.self + 1, stop);
  }
  for (const r of refs) {
    for (const e of scope) {
      if (e.name !== r.event) continue;
      const v = e.args[r.arg];
      if (isAddress(v) && lc(v) !== ZERO) return lc(v);
    }
  }
  return null;
}

function readAmount(ref: AmountRef, args: Args, opening: LoanOpening | undefined, replaced = false): bigint | null {
  if ('arg' in ref) return args[ref.arg] === undefined ? null : toBigInt(args[ref.arg]);
  if ('sum' in ref) return ref.sum.reduce((s, f) => s + toBigInt(args[f]), 0n);
  if ('unstated' in ref) return null;
  if ('diff' in ref) return diffOf(ref.diff, args);
  return collateralUnits(opening, replaced);
}

/**
 * The loan's whole collateral token at the event, in its own units, where the
 * index can state it: one token for an ERC-721; for an ERC-1155 the count the
 * opening stated, while no obligation handover has replaced the collateral
 * (a handover takes the incoming borrower's token and count, and its event
 * does not state the count). None otherwise, so the amount reads as unknown:
 * an ERC-20 loan's collateral is resized by several routes that no event
 * states as a total at the time of a later sale.
 */
function collateralUnits(opening: LoanOpening | undefined, replaced: boolean): bigint | null {
  if (!opening) return null;
  if (opening.collateralAssetType === 1) return 1n;
  if (opening.collateralAssetType === 2 && !replaced) {
    return opening.collateralQuantity ? toBigInt(opening.collateralQuantity) : null;
  }
  return null;
}

/** The events that replace a loan's collateral after its opening. */
const COLLATERAL_REPLACED_BY = new Set(['LoanObligationTransferred']);

/** Each loan's collateral replacements, in log order. */
function replacementsByLoan(events: readonly StatementEvent[]): Map<number, StatementEvent[]> {
  const out = new Map<number, StatementEvent[]>();
  for (const e of events) {
    if (e.loanId === null || !COLLATERAL_REPLACED_BY.has(e.kind)) continue;
    const list = out.get(e.loanId);
    if (list) list.push(e);
    else out.set(e.loanId, [e]);
  }
  return out;
}

/**
 * #4191 — each loan's collateral swaps (the whole collateral sold for another
 * asset on the same loan record), in log order.
 */
function swapsByLoan(events: readonly StatementEvent[]): Map<number, StatementEvent[]> {
  const out = new Map<number, StatementEvent[]>();
  for (const e of events) {
    if (e.loanId === null || e.kind !== 'CollateralSwapped') continue;
    const list = out.get(e.loanId);
    if (list) list.push(e);
    else out.set(e.loanId, [e]);
  }
  return out;
}

/**
 * The loan's opening as it stands at `ev`: the collateral asset is the one
 * the last collateral swap before `ev` bought, so a later sale or close-out
 * names the asset the loan held then, not the one it opened with.
 */
function openingAt(
  opening: LoanOpening | undefined,
  swaps: readonly StatementEvent[] | undefined,
  ev: StatementEvent,
): LoanOpening | undefined {
  if (!opening || !swaps) return opening;
  let asset: unknown;
  for (const e of swaps) {
    if (e.block < ev.block || (e.block === ev.block && e.logIndex < ev.logIndex)) asset = e.args.newAsset;
  }
  return asset === undefined ? opening : { ...opening, collateralAsset: asset as string };
}

/** Whether a replacement of the loan's collateral came before `ev`. */
function replacedBefore(list: readonly StatementEvent[] | undefined, ev: StatementEvent): boolean {
  return (list ?? []).some((e) => e.block < ev.block || (e.block === ev.block && e.logIndex < ev.logIndex));
}

function readAsset(ref: AssetRef, args: Args, opening: LoanOpening | undefined, vpfi: string | undefined): string | null {
  let v: unknown;
  if (ref === 'vpfi') v = vpfi;
  else if ('unstated' in ref) return null;
  else if ('arg' in ref) v = args[ref.arg];
  else v = ref.loan === 'principal' ? opening?.principalAsset : ref.loan === 'collateral' ? opening?.collateralAsset : opening?.prepayAsset;
  return isAddress(v) && lc(v) !== ZERO ? lc(v) : null;
}

function readFee(ref: FeeRef, args: Args): bigint {
  if ('arg' in ref) return toBigInt(args[ref.arg]);
  if ('sum' in ref) return ref.sum.reduce((s, f) => s + toBigInt(args[f]), 0n);
  return diffOf(ref.diff, args);
}

/**
 * What a transaction paid to earlier holders' seller claims on the loan in
 * `asset`: the gross and its fee. A payment in another asset (an in-kind
 * claim paid in collateral beside a cash receipt) is not this receipt's.
 */
function sellerPayments(tx: TxScope, asset: string | null): { gross: bigint; fee: bigint } {
  let gross = 0n;
  let fee = 0n;
  // Only the seller payments of the payment this row states (see sellerPaymentsOf).
  for (const i of sellerPaymentsOf(tx)) {
    const e = tx.events[i]!;
    if (asset === null || !isAddress(e.args.asset) || lc(e.args.asset) !== asset) continue;
    if (e.name === 'SellerInterestPaid') {
      gross += toBigInt(e.args.gross);
      fee += toBigInt(e.args.gross) - toBigInt(e.args.net);
    } else if (e.name === 'SellerInterestClaimClosed') {
      gross += toBigInt(e.args.paid);
    }
  }
  return { gross, fee };
}

/** A loan id field: a positive whole number, else none (a match's third loan is 0 in a two-way match). */
function loanIdArg(v: unknown): number | null {
  const n = toBigInt(v);
  return n > 0n && n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : null;
}

/** One open seller claim on a loan, as the events state it: its seller and what is still owed. */
interface OpenSellerClaim {
  seller: string;
  owed: bigint;
}

const SELLER_CLAIM_KINDS = new Set(['SellerInterestClaimRecorded', 'SellerInterestPaid', 'SellerInterestClaimClosed']);
/**
 * The events read beside the claim events to tell a seller payment from a
 * release at a sale of interest held for the lender (`parkedReleaseFlags`).
 */
const RELEASE_CONTEXT_KINDS = SALE_RELEASE_CONTEXT_KINDS;

/**
 * The open seller claims on `loanId` after the events `upTo` accepts, replayed
 * the way the contract keeps them: a sale adds to the last claim when it is
 * the same seller's (the event's grossOwed is then that claim's new total),
 * else opens a new one; a payout pays the oldest claims first, and a claim
 * paid in full is dropped with no event of its own (only its
 * SellerInterestPaid); a terminal close ends a claim with
 * SellerInterestClaimClosed. The route loads these events for the wallet's
 * loans over all time, so a claim opened before the period is seen.
 */
/** Each loan's seller-claim events, in log order: one pass, read by every leg. */
function sellerClaimEventsByLoan(events: readonly StatementEvent[]): Map<number, StatementEvent[]> {
  const out = new Map<number, StatementEvent[]>();
  // Only a loan with a seller-claim event gets a list, so a loan with none
  // still answers at once.
  const withClaims = new Set<number>();
  for (const e of events) if (e.loanId !== null && SELLER_CLAIM_KINDS.has(e.kind)) withClaims.add(e.loanId);
  for (const e of events) {
    if (e.loanId === null || !withClaims.has(e.loanId)) continue;
    if (!(SELLER_CLAIM_KINDS.has(e.kind) || RELEASE_CONTEXT_KINDS.has(e.kind))) continue;
    const list = out.get(e.loanId);
    if (list) list.push(e);
    else out.set(e.loanId, [e]);
  }
  for (const list of out.values()) list.sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
  return out;
}

/**
 * The events that change who a loan record names as its borrower, per loan,
 * in log order: an obligation handover (its new borrower) and a borrower-side
 * consolidation (the holder the backing moved to). Built once per list.
 */
const borrowerChangeIndexes = new WeakMap<readonly StatementEvent[], Map<number, Array<{ e: StatementEvent; to: string }>>>();
function borrowerChangesOf(events: readonly StatementEvent[], loanId: number): ReadonlyArray<{ e: StatementEvent; to: string }> {
  let m = borrowerChangeIndexes.get(events);
  if (!m) {
    m = new Map();
    for (const e of events) {
      if (e.loanId === null) continue;
      let to: unknown = null;
      if (e.kind === 'LoanObligationTransferred') to = e.args.newBorrower;
      else if (e.kind === 'CollateralConsolidated' && !(e.args.isLenderSide === true || e.args.isLenderSide === 'true')) to = e.args.to;
      if (!isAddress(to)) continue;
      const l = m.get(e.loanId);
      if (l) l.push({ e, to: lc(to) });
      else m.set(e.loanId, [{ e, to: lc(to) }]);
    }
    for (const l of m.values()) l.sort((a, b) => a.e.block - b.e.block || a.e.logIndex - b.e.logIndex);
    borrowerChangeIndexes.set(events, m);
  }
  return m.get(loanId) ?? [];
}

/**
 * The wallet the loan record names as borrower just before `ev`: the
 * opening's borrower, then the last change before the event. Null when the
 * opening's borrower is not known (the route reads every change for the
 * loans in the period, over all time, so a known opening is enough).
 */
function recordBorrowerAt(events: readonly StatementEvent[], opening: LoanOpening | undefined, loanId: number, ev: StatementEvent): string | null {
  if (!opening || !isAddress(opening.borrower)) return null;
  let who = lc(opening.borrower);
  for (const c of borrowerChangesOf(events, loanId)) {
    if (c.e.block > ev.block || (c.e.block === ev.block && c.e.logIndex >= ev.logIndex)) break;
    who = c.to;
  }
  return who;
}

/**
 * A point just before `ev`'s transaction: its block, before the first log of
 * the transaction the statement has, so a side handed on in the transaction
 * is still with its holder from before it.
 */
function txStartOf(events: readonly StatementEvent[], ev: StatementEvent): StatementEvent {
  const first = events.reduce((m, e) => (e.txHash === ev.txHash && e.block === ev.block && e.logIndex < m ? e.logIndex : m), ev.logIndex);
  return { ...ev, logIndex: first - 1 };
}

const txIndexes = new WeakMap<readonly { txHash: string }[], Map<string, { txHash: string }[]>>();
/** `list` grouped by transaction, built once per list. */
function byTx<T extends { txHash: string }>(list: readonly T[]): Map<string, T[]> {
  let m = txIndexes.get(list) as Map<string, T[]> | undefined;
  if (!m) {
    m = new Map<string, T[]>();
    for (const x of list) {
      const l = m.get(x.txHash);
      if (l) l.push(x);
      else m.set(x.txHash, [x]);
    }
    txIndexes.set(list, m);
  }
  return m;
}

/**
 * The treasury share parked for the settlement `ev`: the TreasuryShareParked
 * events of its transaction on its own loan, from the payer its `ref.owner`
 * field names, in its `ref.asset` field's asset, before `ev` (each settlement
 * parks before it states itself) and after the previous event of the same
 * kind on that loan, if any.
 */
function parkedShareBefore(
  events: readonly StatementEvent[],
  ev: StatementEvent,
  ref: { owner: string; asset: string },
): bigint {
  const owner = ev.args[ref.owner];
  const asset = ev.args[ref.asset];
  if (!isAddress(owner) || !isAddress(asset) || ev.loanId === null) return 0n;
  // Only this transaction's events are read (indexed once per statement), so
  // a statement of many sales stays linear.
  const inTx = (byTx(events).get(ev.txHash) ?? []).filter((e) => e.block === ev.block && e.logIndex < ev.logIndex);
  const from = Math.max(-1, ...inTx.filter((e) => e.kind === ev.kind && e.loanId === ev.loanId).map((e) => e.logIndex));
  let sum = 0n;
  const counted = new Set<number>();
  for (const e of inTx) {
    if (e.kind !== 'TreasuryShareParked' || e.logIndex <= from || counted.has(e.logIndex)) continue;
    if (toBigInt(e.args.loanId) !== BigInt(ev.loanId)) continue;
    if (!isAddress(e.args.owner) || lc(e.args.owner) !== lc(owner)) continue;
    if (!isAddress(e.args.asset) || lc(e.args.asset) !== lc(asset)) continue;
    counted.add(e.logIndex);
    sum += toBigInt(e.args.amount);
  }
  return sum;
}

const NO_VAULTS: ReadonlyMap<string, string> = new Map();

/**
 * What arrived from the vault move that paid the leg `ev` states (see
 * `RowLeg.deliveredBy`): the VaultOutflow of the declared class that names the
 * loan (`ref`), the declared receiver (`to`), the asset and the figure the
 * event states as sent. The settlement states itself on the declared side of
 * its move, so the move searched for is the nearest one on that side, never
 * past another event of the same kind (another settlement's own move): two
 * equal moves in one transaction are paired one to one.
 *
 * The settlement names an ACCOUNT and the move names where the tokens went,
 * which is that account's vault. So the move's receiver is turned into its
 * account first, and accounts are compared; a leg that names no receiver
 * (`to` null, `by.to` 'class') is found by its class alone. `waiting` when the
 * token refused the move and the leg was left in the payer's vault. Null when
 * no such move is indexed; 'receiver-unknown' when the only one that fits went
 * to an address the index knows no account for.
 */
function deliveredTo(
  events: readonly StatementEvent[],
  ev: StatementEvent,
  loanId: number | null,
  to: string | null,
  asset: string | null,
  sent: bigint,
  by: NonNullable<RowLeg['deliveredBy']>,
  vaultAccounts: ReadonlyMap<string, string>,
): bigint | 'waiting' | 'receiver-unknown' | null {
  if (loanId === null || asset === null || (to === null && by.to !== 'class')) return null;
  const inTx = (byTx(events).get(ev.txHash) ?? [])
    .filter((e) => e.block === ev.block)
    .sort((a, b) => a.logIndex - b.logIndex);
  const at = inTx.findIndex((e) => e.logIndex === ev.logIndex);
  if (at < 0) return null;
  const step = by.moveAfter ? 1 : -1;
  let none: 'receiver-unknown' | null = null;
  for (let i = at + step; i >= 0 && i < inTx.length; i += step) {
    const e = inTx[i]!;
    if (e.kind === ev.kind) return none;
    // The token refused the move, so the leg waits where it was.
    if (e.kind === 'SettlementLegParked' && e.loanId === loanId && by.outflowClass === OUTFLOW_CLAIM_CUSTODY) {
      if (isAddress(e.args.asset) && lc(e.args.asset) === asset && toBigInt(e.args.amount) === sent) return 'waiting';
    }
    if (e.kind !== 'VaultOutflow') continue;
    const a = e.args;
    if (Number(a.class_) !== by.outflowClass || toBigInt(a.ref) !== BigInt(loanId)) continue;
    if (!isAddress(a.to) || !isAddress(a.asset) || lc(a.asset) !== asset) continue;
    if (toBigInt(a.amount) !== sent) continue;
    if (to === null) return toBigInt(a.delivered);
    const account = vaultAccounts.get(lc(a.to));
    if (account === undefined && lc(a.to) !== to) {
      none = 'receiver-unknown';
      continue;
    }
    if (account !== undefined && account !== to) continue;
    return toBigInt(a.delivered);
  }
  return none;
}

/**
 * For each event of one loan's seller-claim list (`ordered`, in log order),
 * whether it is a SellerInterestPaid that releases, at a sale, interest the
 * platform held for the lender: no payment against a seller claim, so it is
 * left out of every claim figure. Read once per list (each transaction's
 * events grouped once), never per receipt.
 */
function parkedReleaseFlags(ordered: readonly StatementEvent[]): boolean[] {
  const groups = new Map<string, number[]>();
  ordered.forEach((e, i) => {
    const k = `${e.txHash}|${e.loanId}`;
    const g = groups.get(k);
    if (g) g.push(i);
    else groups.set(k, [i]);
  });
  const flags = ordered.map(() => false);
  for (const g of groups.values()) {
    if (!g.some((i) => ordered[i]!.kind === 'SellerInterestPaid')) continue;
    const scoped = g.map((i) => ({ name: ordered[i]!.kind, args: ordered[i]!.args }));
    g.forEach((i, self) => {
      if (ordered[i]!.kind === 'SellerInterestPaid') flags[i] = parkedReleaseAtSale({ events: scoped, self });
    });
  }
  return flags;
}

/** Applies one seller-claim event to the open claims, the way the contract keeps them (see openSellerClaims). */
function applySellerClaimEvent(claims: OpenSellerClaim[], e: StatementEvent, parkedRelease: boolean): void {
  if (!SELLER_CLAIM_KINDS.has(e.kind)) return;
  const seller = isAddress(e.args.seller) ? lc(e.args.seller) : '';
  const at = claims.findIndex((c) => c.seller === seller);
  if (e.kind === 'SellerInterestClaimRecorded') {
    const last = claims[claims.length - 1];
    if (last && last.seller === seller) last.owed = toBigInt(e.args.grossOwed);
    else claims.push({ seller, owed: toBigInt(e.args.grossOwed) });
  } else if (at >= 0 && e.kind === 'SellerInterestPaid') {
    if (parkedRelease) return;
    claims[at]!.owed -= toBigInt(e.args.gross);
    if (claims[at]!.owed <= 0n) claims.splice(at, 1);
  } else if (at >= 0) {
    claims.splice(at, 1);
  }
}

/** Replays a loan's seller-claim events (in log order): the claims still open after all of them. */
function openSellerClaims(ordered: readonly StatementEvent[]): OpenSellerClaim[] {
  const parked = parkedReleaseFlags(ordered);
  const claims: OpenSellerClaim[] = [];
  ordered.forEach((e, i) => applySellerClaimEvent(claims, e, parked[i]!));
  return claims;
}

/**
 * Whether a claim is open after each prefix of a loan's seller-claim list:
 * entry k answers for the first k events. Built once per list by one replay,
 * so each receipt is a lookup, not a replay of the loan's history.
 */
const claimTimelines = new WeakMap<readonly StatementEvent[], boolean[]>();
function claimTimeline(ordered: readonly StatementEvent[]): boolean[] {
  let t = claimTimelines.get(ordered);
  if (t) return t;
  const parked = parkedReleaseFlags(ordered);
  const claims: OpenSellerClaim[] = [];
  t = [false];
  ordered.forEach((e, i) => {
    applySellerClaimEvent(claims, e, parked[i]!);
    t!.push(claims.length > 0);
  });
  claimTimelines.set(ordered, t);
  return t;
}

/**
 * Whether a seller claim on the loan is still open once `ev`'s transaction is
 * done, from that loan's own seller-claim events (`ordered`). The events up
 * to the end of `ev`'s transaction are a prefix of the list (a transaction's
 * logs are contiguous in its block), found by a binary search and read from
 * the loan's timeline. A loan with none answers at once.
 */
function sellerClaimOpenAfter(ordered: readonly StatementEvent[] | undefined, ev: StatementEvent): boolean {
  if (!ordered || ordered.length === 0) return false;
  const admitted = (e: StatementEvent) => e.block < ev.block || (e.block === ev.block && (e.txHash === ev.txHash || e.logIndex <= ev.logIndex));
  let lo = 0;
  let hi = ordered.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (admitted(ordered[mid]!)) lo = mid + 1;
    else hi = mid;
  }
  return claimTimeline(ordered)[lo]!;
}

/**
 * The payout account registered for `integrator` when `ev` was paid: the
 * last IntegratorSet for it before the event. None when no registration is
 * known.
 */
function integratorPayoutAt(events: readonly StatementEvent[], integrator: unknown, ev: StatementEvent): string | null {
  if (!isAddress(integrator)) return null;
  const id = lc(integrator);
  let last: StatementEvent | null = null;
  for (const e of events) {
    if (e.kind !== 'IntegratorSet' || !isAddress(e.args.integrator) || lc(e.args.integrator) !== id) continue;
    if (e.block > ev.block || (e.block === ev.block && e.logIndex >= ev.logIndex)) continue;
    if (!last || e.block > last.block || (e.block === last.block && e.logIndex > last.logIndex)) last = e;
  }
  return last && isAddress(last.args.payout) ? lc(last.args.payout) : null;
}

/** Builds the statement. `vpfi` is the platform token on the network. */
export function buildStatement(input: StatementInput, vpfi?: string): Statement {
  const me = lc(input.wallet);
  const retiredAt = firstRetirement(input.events, me);
  const accountReplaced = (ev: StatementEvent) =>
    retiredAt !== null && (retiredAt.block < ev.block || (retiredAt.block === ev.block && retiredAt.logIndex <= ev.logIndex));
  const rows: StatementRow[] = [];
  const marks = new Map<MarkCode, StatementMark>();
  // The transaction scope: events of the same transaction on the same loan, in log order.
  const scopes = new Map<string, StatementEvent[]>();
  const scopeKey = (txHash: string, loanId: number | null) => `${txHash}|${loanId ?? ''}`;
  for (const e of [...input.events].sort((a, b) => a.block - b.block || a.logIndex - b.logIndex)) {
    // An event that settles several loans belongs to each one's scope.
    const loans = new Set<number | null>([e.loanId]);
    for (const f of LOAN_ARGS_BY_EVENT.get(e.kind) ?? []) {
      const id = loanIdArg(e.args[f]);
      if (id !== null) loans.add(id);
    }
    for (const id of loans) {
      const k = scopeKey(e.txHash, id);
      const list = scopes.get(k);
      if (list) list.push(e);
      else scopes.set(k, [e]);
    }
  }
  const claimEvents = sellerClaimEventsByLoan(input.events);
  const replacements = replacementsByLoan(input.events);
  const swaps = swapsByLoan(input.events);
  const seen = new Set<string>();
  for (const ev of [...input.events].sort((a, b) => a.block - b.block || a.logIndex - b.logIndex)) {
    const evKey = `${ev.block}|${ev.logIndex}`;
    if (seen.has(evKey)) continue;
    seen.add(evKey);
    if (ev.blockAt < input.from || ev.blockAt >= input.to) continue;
    const rules = rulesFor(ev.kind);
    if (rules.length === 0) continue;
    for (const rule of rules) {
      // The loan the rule's rows concern: the one the event is filed under,
      // or, for an event settling several, the one the rule names.
      const loanId = rule.loanArg ? loanIdArg(ev.args[rule.loanArg]) : ev.loanId;
      if (rule.loanArg && loanId === null) continue;
      if (input.loanId !== undefined && loanId !== input.loanId) continue;
      const scoped = scopes.get(scopeKey(ev.txHash, loanId)) ?? [ev];
      const tx: TxScope = {
        events: scoped.map((e) => ({ name: e.kind, args: e.args })),
        self: scoped.findIndex((e) => e.block === ev.block && e.logIndex === ev.logIndex),
      };
      const opening = loanId === null ? undefined : openingAt(input.openings.get(loanId), swaps.get(loanId), ev);
      if (rule.when && !rule.when(ev.args, tx)) continue;
      if (rule.erc20Only && opening && opening.assetType !== null && opening.assetType !== 0) continue;
      if (rule.rentalOnly && opening && opening.assetType === 0) continue;
      const replaced = loanId !== null && replacedBefore(replacements.get(loanId), ev);
      for (const args of itemsOf(rule, ev.args)) {
        const item = args === ev.args ? ev : { ...ev, args };
        for (const row of rowsOf(rule, item, loanId, tx, opening, input, me, vpfi, claimEvents, replaced, accountReplaced(ev))) {
          row.markCodes.forEach((code, i) => marks.set(code, { code, block: null, text: row.marks[i]! }));
          rows.push(row);
        }
      }
    }
  }
  const filtered = input.asset ? rows.filter((r) => r.asset === lc(input.asset!)) : rows;
  return { rows: filtered, totals: totalsOf(filtered, input.coverageMarks.length > 0), marks: [...marks.values(), ...input.coverageMarks] };
}

function rowsOf(
  rule: RowRule,
  ev: StatementEvent,
  loanId: number | null,
  tx: TxScope,
  opening: LoanOpening | undefined,
  input: StatementInput,
  me: string,
  vpfi: string | undefined,
  claimEvents: ReadonlyMap<number, StatementEvent[]>,
  replaced: boolean,
  /** The wallet was a retired protected account at this event (see firstRetirement). */
  accountReplaced: boolean,
): StatementRow[] {
  const out: StatementRow[] = [];
  if (rule.betweenVaults && loanId !== null) {
    // A release that stayed in the record borrower's own vault moved no money.
    const from = recordBorrowerAt(input.events, opening, loanId, ev);
    const to = ev.args[rule.betweenVaults.to];
    if (from !== null && isAddress(to) && lc(to) === from) return out;
  }
  let baseAmount = readAmount(rule.amount, ev.args, opening, replaced);
  if (baseAmount !== null && rule.lessOwnInterest) {
    const own = ownInterestOf(tx);
    baseAmount = own === null ? null : baseAmount - own;
    if (baseAmount !== null && baseAmount < 0n) baseAmount = null;
  }
  if (baseAmount !== null && rule.lessMatchInterest) {
    const booked = matchInterestOf(tx);
    baseAmount = booked === null ? null : baseAmount - booked;
    if (baseAmount !== null && baseAmount < 0n) baseAmount = null;
  }
  const parked = rule.parkedTreasuryShare ? parkedShareBefore(input.events, ev, rule.parkedTreasuryShare) : 0n;
  if (baseAmount !== null) baseAmount += parked;
  if (baseAmount === 0n) return out;
  const asset = readAsset(rule.asset, ev.args, opening, vpfi);
  const counterAsset = rule.counter ? readAsset(rule.counter.asset, ev.args, opening, vpfi) : null;
  const counterAmount = rule.counter?.amount ? readAmount(rule.counter.amount, ev.args, opening, replaced) : null;
  for (const leg of rule.legs) {
    const rowMarks: string[] = [];
    const rowCodes: MarkCode[] = [];
    const named = 'namedBy' in leg.party ? namedPayer(leg.party.namedBy, tx, leg.party.ownPayment === true, leg.party.following === true) : null;
    if ('arg' in leg.party) {
      const p = ev.args[leg.party.arg];
      if (!isAddress(p) || lc(p) !== me) continue;
    } else if ('integratorPayout' in leg.party) {
      if (integratorPayoutAt(input.events, ev.args[leg.party.integratorPayout], ev) !== me) continue;
    } else if (named !== null) {
      // A companion event of the transaction names who paid: that wallet,
      // never the position holder.
      if (named !== me) continue;
    } else if ('recordBorrower' in leg.party && loanId !== null && recordBorrowerAt(input.events, opening, loanId, ev) !== null) {
      // The loan record's borrower, from the events that set it: the wallet
      // whose vault paid, whoever held the borrower token.
      if (recordBorrowerAt(input.events, opening, loanId, ev) !== me) continue;
    } else if ('namedBy' in leg.party && leg.party.holder === undefined) {
      // Only a companion names this party; with none, no row is placed.
      continue;
    } else {
      if (loanId === null) continue;
      // A record borrower the index cannot establish (no opening names it) is
      // placed with the borrower position's holder, marked as such.
      const role: LoanSide = 'recordBorrower' in leg.party ? 'borrower' : (leg.party.holder ?? 'borrower');
      const at = 'beforeTx' in leg.party && leg.party.beforeTx ? txStartOf(input.events, ev) : ev;
      const h = holderAt(input.acquisitions, loanId, role, at);
      if (!h) continue;
      if ('tied' in h) {
        // A tie is stated as a tie, never resolved by a guess.
        if (!h.tied.includes(me)) continue;
        rowMarks.push(MARK_HOLDER_UNCERTAIN);
        rowCodes.push('holder-uncertain');
      } else {
        if (h.wallet !== me) continue;
        rowMarks.push(MARK_HOLDER_DERIVED);
        rowCodes.push('holder-derived');
      }
      // Placed by holding alone on an account a replacement had retired: its
      // replacement wallet acts for it and the index cannot name that wallet.
      if (accountReplaced) {
        rowMarks.push(MARK_ACCOUNT_REPLACED);
        rowCodes.push('account-replaced');
      }
    }
    if (input.undecodedTx.has(ev.txHash)) {
      rowMarks.push(MARK_UNDECODED);
      rowCodes.push('unread-event');
    }

    let amount = baseAmount;
    let fee: bigint | null = leg.fee ? readFee(leg.fee, ev.args) : null;
    if (fee !== null) fee += parked;
    let note = leg.note ?? null;
    if (leg.lessSellers && loanId !== null && sellerClaimOpenAfter(claimEvents.get(loanId), ev)) {
      // What the same payment did not settle stays owed to the seller and is
      // paid later out of this receipt; no figure is computed for it.
      rowMarks.push(MARK_SELLER_SHARE_OPEN);
      rowCodes.push('seller-share-open');
    }
    let sellersNet = 0n;
    if (leg.lessSellers && amount !== null) {
      const s = sellerPayments(tx, asset);
      if (s.gross > 0n) {
        sellersNet = s.gross - s.fee;
        amount -= s.gross;
        if (fee !== null) fee -= s.fee;
        note = [note, 'Less what the same payment paid to earlier holders’ seller claims, stated in their own rows.']
          .filter(Boolean)
          .join(' ');
      }
    }
    if (rule.shortDelivery && leg.direction === 'in') {
      const ref = rule.shortDelivery.net;
      // The event's measured figure includes what reached the seller claims
      // (net of their fee), so that is taken off both sides: what remains is
      // this holder's due and receipt.
      const net = (typeof ref === 'string' ? toBigInt(ev.args[ref]) : diffOf(ref.diff, ev.args)) - sellersNet;
      const received = toBigInt(ev.args[rule.shortDelivery.received]) - sellersNet;
      if (received < net) {
        // A plain move (what was sent is the whole figure, with no fee in it):
        // the receiving row is what arrived, and the sender's stays at what
        // left. A gross figure with a fee keeps its own meaning and only says
        // the shortfall.
        const plainMove = 'arg' in rule.amount && rule.amount.arg === ref;
        if (plainMove && amount !== null) amount -= net - received;
        note = [
          note,
          plainMove
            ? `The vault sent ${net}; ${received} arrived, the rest was lost in the transfer.`
            : `The vault received ${received} of the ${net} due after the fee; the rest was lost in the transfer.`,
        ]
          .filter(Boolean)
          .join(' ');
      }
    }
    if (leg.deliveredBy && amount !== null && baseAmount !== null) {
      // The move sent the event's figure; whatever was lost on the way is
      // taken off this receipt (after the parts other rows state).
      const { to } = leg.deliveredBy;
      const receiver = to === 'party' ? me : to === 'class' ? null : ev.args[to.arg];
      const arrived = deliveredTo(input.events, ev, loanId, isAddress(receiver) ? lc(receiver) : null, asset, baseAmount, leg.deliveredBy, input.vaultAccounts ?? NO_VAULTS);
      if (arrived === 'waiting') {
        note = [note, 'Not received yet: the token refused the move, so it waits in the borrower’s vault for the lender’s claim.'].filter(Boolean).join(' ');
        amount = null;
      } else if (arrived === 'receiver-unknown') {
        note = [note, 'What arrived is not stated: the receiver of the vault move is not established.'].filter(Boolean).join(' ');
        amount = null;
      } else if (arrived === null) {
        note = [note, 'What arrived is not stated: no vault move delivering it is in the index.'].filter(Boolean).join(' ');
        amount = null;
      } else if (arrived < baseAmount) {
        note = [note, `The vault sent ${baseAmount}; ${arrived} arrived, the rest was lost in the transfer.`].filter(Boolean).join(' ');
        amount -= baseAmount - arrived;
      }
    }
    if (amount !== null && amount < 0n) amount = null;
    if (fee !== null && fee < 0n) fee = null;
    if (amount === 0n) continue;

    const price = asset ? input.prices.get(`${ev.block}|${asset}`) : undefined;
    const assetDecimals = price?.assetDecimals ?? null;
    let value: string | null = null;
    let valueReason: ValueReason | null = null;
    let priceDetail: string | null = null;
    if ('unstated' in rule.amount) {
      valueReason = 'amount not stated';
      priceDetail = rule.amount.unstated;
    } else if (asset === null) {
      valueReason = 'asset unknown';
      if (rule.asset !== 'vpfi' && 'unstated' in rule.asset) priceDetail = rule.asset.unstated;
    } else if (amount === null) valueReason = 'amount unknown';
    else if (!price) valueReason = 'not recorded';
    else if (price.status === 'pending') valueReason = 'price not read yet';
    else if (price.status === 'refused') {
      valueReason = refusalReason(price.reason);
      priceDetail = price.reason;
    } else if (price.status === 'unreadable') {
      valueReason = 'unreadable at that block';
      priceDetail = price.reason;
    } else if (price.assetDecimals === null || price.price === null || price.priceDecimals === null) {
      valueReason = 'not recorded';
      priceDetail = 'the asset did not state its decimals';
    } else value = valueOf(amount, BigInt(price.price), price.priceDecimals, price.assetDecimals);

    const feeUnstated =
      fee === null && leg.direction === 'in' && leg.side === 'lender' && FEE_UNSTATED_RULES.has(rule.id) ? FEE_UNSTATED : null;
    out.push({
      at: ev.blockAt,
      chainId: input.chainId,
      block: ev.block,
      logIndex: ev.logIndex,
      txIndex: ev.txIndex,
      txHash: ev.txHash,
      rule: rule.id,
      event: ev.kind,
      kind: leg.kind,
      direction: leg.direction,
      side: leg.side,
      loanId,
      asset,
      amount: amount === null ? null : amount.toString(),
      amountDecimal: amount !== null && assetDecimals !== null ? toDecimal(amount, assetDecimals) : null,
      assetDecimals,
      counterAsset,
      counterAmount: counterAmount === null ? null : counterAmount.toString(),
      fee: fee === null || fee === 0n ? null : fee.toString(),
      feeAsset: fee === null || fee === 0n ? null : asset,
      feeReason: feeUnstated,
      value,
      unit: value !== null ? price?.unit ?? null : null,
      valueReason,
      priceDetail,
      note,
      marks: rowMarks,
      markCodes: rowCodes,
    });
  }
  return out;
}

function totalsOf(rows: readonly StatementRow[], notReadInFull: boolean): StatementTotal[] {
  const groups = new Map<string, StatementTotal>();
  for (const r of rows) {
    const k = `${r.asset ?? ''}|${r.direction}`;
    const t =
      groups.get(k) ??
      ({ asset: r.asset, direction: r.direction, rows: 0, amount: '0', incomplete: notReadInFull, value: null, unit: null, valueIncomplete: notReadInFull } as StatementTotal);
    t.rows++;
    if (r.amount === null) t.incomplete = true;
    else t.amount = (BigInt(t.amount) + BigInt(r.amount)).toString();
    if (r.markCodes.some((c) => c !== 'holder-derived')) t.incomplete = true;
    if (r.value === null) t.valueIncomplete = true;
    else if (t.unit !== null && r.unit !== t.unit) t.valueIncomplete = true;
    else {
      t.value = t.value === null ? r.value : addDecimal(t.value, r.value);
      t.unit = r.unit;
    }
    groups.set(k, t);
  }
  return [...groups.values()].sort((a, b) => (a.asset ?? '').localeCompare(b.asset ?? '') || a.direction.localeCompare(b.direction));
}

// ─── The per-loan view ────────────────────────────────────────────────────

export interface LoanView {
  loanId: number;
  terms: LoanOpening | null;
  /** The wallet's sides of the loan during the period, from the position history. */
  sides: LoanSide[];
  /** The loan's closing status edge (its LoanStatus value) at or before the period end, if any. */
  closed: { status: number; at: number } | null;
  /**
   * The wallet's seller claim on the loan at the period end, from events:
   * everything its sales added to it (grossOwed: gross, in the principal
   * asset), what was paid against it while the loan was open (grossPaid:
   * gross, in the principal asset, as each payment states it), and each
   * terminal close apart (paidAtClose). A close pays from the claim's NET
   * figure (after the treasury fee) and may pay in the collateral, so its
   * payment is never added to grossPaid: it is stated as paid, with the gross
   * and net the claim still owed when it closed, so both bases are visible
   * and nothing is converted. `open` says whether any of it is still owed.
   */
  sellerClaim: {
    grossOwed: string;
    grossPaid: string;
    paidAtClose: { asset: string; paid: string; grossOwed: string; netOwed: string; fullyPaid: boolean }[];
    open: boolean;
    /** The statement was not read in full (a coverage mark), so these sums may be missing something. */
    incomplete: boolean;
  } | null;
  // No held-for-lender balance: it moves on paths that emit no event of their
  // own (a sale's funding, a seller-claim payout, a consolidation), so it
  // cannot be stated from events. The loan page reads it from the chain.
}

/** LoanStatus values a loan stays open in (Active, FallbackPending); any other status edge closes it. */
const OPEN_STATUSES = new Set([0, 4]);

/** The per-loan view, from events at or before `input.to`. */
export function buildLoanView(input: StatementInput, loanId: number): LoanView {
  const me = lc(input.wallet);
  const events = input.events
    .filter((e) => e.loanId === loanId && e.blockAt < input.to)
    .sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);
  const sides = [...new Set(input.acquisitions.filter((a) => a.loanId === loanId && a.wallet === me && a.fromAt < input.to).map((a) => a.role))].sort() as LoanSide[];
  let closed: LoanView['closed'] = null;
  // The wallet's seller claim: everything its sales added, everything paid
  // against it, and whether any of it is still open at the period end.
  let owed: bigint | null = null;
  let paid = 0n;
  const closes: NonNullable<LoanView['sellerClaim']>['paidAtClose'] = [];
  const parked = parkedReleaseFlags(events);
  for (const [i, e] of events.entries()) {
    if (e.kind === 'LoanStatusChanged' && closed === null && !OPEN_STATUSES.has(Number(e.args.to))) {
      closed = { status: Number(e.args.to), at: e.blockAt };
    }
    const seller = isAddress(e.args.seller) ? lc(e.args.seller) : null;
    if (seller !== me) continue;
    if (e.kind === 'SellerInterestClaimRecorded') owed = (owed ?? 0n) + toBigInt(e.args.grossAdded);
    else if (e.kind === 'SellerInterestPaid') {
      // A release at a sale of interest held for the lender pays no claim.
      if (!parked[i]) paid += toBigInt(e.args.gross);
    }
    else if (e.kind === 'SellerInterestClaimClosed') {
      // Stated as the close states it: in the recovery's asset (the
      // collateral, for an in-kind close), on the net basis.
      closes.push({
        asset: isAddress(e.args.asset) ? lc(e.args.asset) : 'unknown',
        paid: toBigInt(e.args.paid).toString(),
        grossOwed: toBigInt(e.args.grossOwed).toString(),
        netOwed: toBigInt(e.args.netOwed).toString(),
        fullyPaid: e.args.fullyPaid === true || e.args.fullyPaid === 'true',
      });
    }
  }
  // A claim paid in full mid-loan is dropped with no close event, and a
  // terminal close ends it whatever it did not pay: open means still owed.
  const claimOpen = openSellerClaims(sellerClaimEventsByLoan(events).get(loanId) ?? []).some((c) => c.seller === me);
  return {
    loanId,
    terms: input.openings.get(loanId) ?? null,
    sides,
    closed,
    sellerClaim:
      owed === null
        ? null
        : {
            grossOwed: owed.toString(),
            grossPaid: paid.toString(),
            paidAtClose: closes,
            open: claimOpen,
            incomplete: input.coverageMarks.length > 0,
          },
  };
}
