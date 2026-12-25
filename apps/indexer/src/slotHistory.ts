/**
 * Auto-lend per-slot history — the figures one slot's card shows, computed
 * once here and served as they are; the app renders them and never
 * recomputes. Every figure is about PAST loans and is labelled so: it is not
 * a forecast, and nothing here suggests a rate to the slot's owner.
 *
 * Two parts:
 *
 * - **The slot's terms**, read from the ledger of decoded events
 *   (`activity_events`): its latest `LenderIntentSet`, the market link stated
 *   with it (`LenderIntentRateTermsSet`) and whether a `LenderIntentCancelled`
 *   came after it. `termsSince` is when the terms in
 *   force were first set: a re-set with the same terms does not move it, a
 *   change to any term does, and a set after a cancel starts again. When the
 *   events read do not reach back to that moment it is null, never the
 *   oldest one read.
 *
 * - **The rate comparison**: loans opened on the same pair over the last 30
 *   days that the slot could have made, stated as a range — the lowest rate,
 *   the highest, and the rate below which half the amount opened — with the
 *   loan count and the slot's own minimum beside them. A loan is comparable
 *   when its agreed terms are confirmed (`marketPlacement.ts`'s rule), its
 *   principal is confirmed, both legs are ERC-20, it is not a sale vehicle's
 *   bookkeeping loan, its term is one the slot accepts (at most the slot's
 *   longest), its amount is at least the slot's smallest fill, and its lender
 *   and borrower at opening were different wallets (`figureRules.ts`'s rule 2,
 *   from the opening parties on the loans row; a loan whose row does not hold
 *   them is counted and left out). A loan whose terms or amount are not
 *   confirmed is counted and left out too, so a range never hides that its
 *   record is incomplete. Fewer than `MIN_COMPARABLE_LOANS` loans, or fewer
 *   than `MIN_COMPARABLE_BORROWERS` borrowers, states "not enough" and no
 *   figure at all.
 *
 * - **The share of time lent**: the slot's principal out on loan divided by
 *   the money behind it, by money × time. The ledger host states both after
 *   every move: `SlotLedgerSet` the slot's live principal, and
 *   `LendingBalanceSet` its owner's lending balance in the asset, which all
 *   the owner's slots on that asset share. The money behind the slot at any
 *   moment is its live principal plus what it could still lend by the
 *   contract's own rule (`LibMarketLedger.slotCouldFill`): the lesser of its
 *   unused exposure and that balance, zero below its smallest fill. Time
 *   with nothing behind it counts for nothing (it is left out of both sides,
 *   never read as zero). The period ends at the time the index has read
 *   to (`asOf`, never the server's clock: what happened since is not known),
 *   or when the slot stopped lending (its cancel, or the close of its lend-until window) when that is
 *   earlier: past that only running loans would be left, and the share would
 *   read as full. It covers up to 30 days before that end, never from before
 *   the terms in force. The share needs both figures at the start of the
 *   period; without them it is `available: false` with its reason, never an
 *   estimate.
 *
 * A basket slot (collateral asset zero) is not covered: its loans are backed
 * by several assets, so no pair's loans compare with them.
 */
import { openingPartiesOf } from './figureRules';

/** The look-back of both figures, in days. */
export const SLOT_HISTORY_WINDOW_DAYS = 30;
/** Below this many comparable loans, no figure is shown. */
export const MIN_COMPARABLE_LOANS = 5;
/** Below this many distinct borrowers among them, no figure is shown. */
export const MIN_COMPARABLE_BORROWERS = 3;
/** The most comparable loans one response reads; past it the newest are
 *  kept and `truncated` says so. */
export const COMPARABLE_SCAN_CAP = 5_000;
/** The most of one slot's ledger moves one response reads for the period. */
export const SLOT_LEDGER_SCAN_CAP = 5_000;
/** The most of one slot's terms events one response reads (a set states two). */
export const SLOT_EVENT_SCAN_CAP = 1_000;
/** The shortest loan a slot agrees, so its window closes this long before its
 *  lend-until time (`LibIntentTerms.MIN_LEND_WINDOW`). */
const MIN_LEND_WINDOW_SEC = 86_400;

/** One slot, as the route names it. Addresses lower-cased. */
export interface SlotKey {
  owner: string;
  lendingAsset: string;
  collateralAsset: string;
  slot: number;
}

/** One `LenderIntentSet` / `LenderIntentRateTermsSet` / `LenderIntentCancelled`
 *  row from the ledger. */
export interface SlotEventRow {
  kind: string;
  block_number: number;
  log_index: number;
  block_at: number;
  args_json: string;
}

/** The slot's terms in force, as its last set stated them. Amounts are
 *  decimal strings in the lending asset's smallest unit. */
export interface SlotTerms {
  state: 'open' | 'cancelled';
  minRateBps: number;
  maxDurationDays: number;
  minFillAmount: string;
  maxExposure: string;
  maxInitLtvBps: number;
  lendUntil: number;
  /** The market link on the lowest rate (0 = none): the slot asks at least
   *  `minRateBps`, and more when the linked rate is higher. */
  linkKind: number;
  linkMarginBps: number;
  /** When the terms in force were first set (unix seconds), or null when the
   *  events read do not reach back that far. */
  termsSince: number | null;
  /** When the slot's last set or cancel landed (unix seconds). */
  lastChangedAt: number;
  /** When the slot was cancelled (unix seconds), or null while it stands. */
  cancelledAt: number | null;
}

const TERM_FIELDS = [
  'maxExposure',
  'minRateBps',
  'maxInitLtvBps',
  'maxDurationDays',
  'minFillAmount',
  'requiresKeeperAuth',
  'lendUntil',
  'acceptsProRata',
] as const;

function termsKey(args: Record<string, unknown>): string {
  return JSON.stringify(TERM_FIELDS.map((f) => String(args[f])));
}

function safeInt(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) ? n : null;
}

function signedInt(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) ? n : null;
}

function amount(v: unknown): string | null {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return String(v);
  return typeof v === 'string' && /^\d+$/.test(v) ? v : null;
}

/**
 * Fold one slot's terms events (any order) into its terms in force.
 * `complete` is false when older events of the slot exist that `rows` leaves
 * out: the start of the terms is then known only if `rows` holds the change
 * or the cancel they followed.
 * Null when the ledger holds no set for the slot, or the last set cannot be
 * read: the terms are then unknown, never guessed.
 */
export function slotTermsFrom(rows: readonly SlotEventRow[], complete = true): SlotTerms | null {
  const ordered = [...rows].sort((a, b) => a.block_number - b.block_number || a.log_index - b.log_index);
  let last: Record<string, unknown> | null = null;
  let lastKey: string | null = null;
  let termsSince = 0;
  let startKnown = complete;
  let lastChangedAt = 0;
  let cancelledAt: number | null = null;
  let link = { kind: 0, margin: 0 };
  let linkKey: string | null = null;
  for (const row of ordered) {
    lastChangedAt = row.block_at;
    if (row.kind === 'LenderIntentCancelled') {
      cancelledAt ??= row.block_at;
      lastKey = null; // a set after a cancel starts the record again
      linkKey = null;
      continue;
    }
    if (row.kind !== 'LenderIntentSet' && row.kind !== 'LenderIntentRateTermsSet') continue;
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(row.args_json) as Record<string, unknown>;
    } catch {
      return null;
    }
    if (row.kind === 'LenderIntentRateTermsSet') {
      // Stated by the same step as the set it follows: a changed link is a
      // changed term, even when nothing else moved.
      const kind = safeInt(args.linkKind);
      const margin = signedInt(args.linkMarginBps);
      if (kind === null || margin === null) return null;
      const next = `${kind}:${margin}`;
      if (next !== linkKey) {
        termsSince = row.block_at;
        if (linkKey !== null) startKnown = true;
      }
      link = { kind, margin };
      linkKey = next;
      continue;
    }
    const key = termsKey(args);
    if (key !== lastKey) {
      termsSince = row.block_at;
      // Different terms before this set, or a cancel: they began here.
      if (lastKey !== null || cancelledAt !== null) startKnown = true;
    }
    last = args;
    lastKey = key;
    cancelledAt = null;
  }
  if (!last) return null;
  const minRateBps = safeInt(last.minRateBps);
  const maxDurationDays = safeInt(last.maxDurationDays);
  const maxInitLtvBps = safeInt(last.maxInitLtvBps);
  const lendUntil = safeInt(last.lendUntil);
  const minFillAmount = amount(last.minFillAmount);
  const maxExposure = amount(last.maxExposure);
  if (
    minRateBps === null ||
    maxDurationDays === null ||
    maxInitLtvBps === null ||
    lendUntil === null ||
    minFillAmount === null ||
    maxExposure === null
  ) {
    return null;
  }
  return {
    state: cancelledAt !== null ? 'cancelled' : 'open',
    minRateBps,
    maxDurationDays,
    minFillAmount,
    maxExposure,
    maxInitLtvBps,
    lendUntil,
    linkKind: link.kind,
    linkMarginBps: link.margin,
    termsSince: startKnown ? termsSince : null,
    lastChangedAt,
    cancelledAt,
  };
}

/** One candidate loan: the loans row's confirmed opening terms and the
 *  parties at opening (null when the row does not hold them). */
export interface ComparableCandidate {
  loan_id: number;
  init_rate_bps: number;
  init_principal: string | null;
  /** 0 only when the opening amount is confirmed (migration 0056). */
  init_principal_unbacked: number;
  init_lender: string | null;
  init_borrower: string | null;
}

/** The rate comparison as served. `enough: false` carries no figure. */
export type RateComparison =
  | {
      enough: true;
      loanCount: number;
      borrowerCount: number;
      lowestBps: number;
      highestBps: number;
      /** The rate below which half the amount opened: the lowest rate at
       *  which the amount opened at or below it reaches half the total. */
      halfAmountBps: number;
    }
  | { enough: false };

/** What was left out of the comparison and why. */
export interface ComparisonExclusions {
  /** Lender and borrower were the same wallet at opening. */
  selfLoans: number;
  /** Below the slot's smallest fill. */
  belowMinimumFill: number;
  /** The index does not hold who the parties were at opening. */
  partiesUnknown: number;
  /** The amount at opening is not confirmed. */
  amountUnknown: number;
}

/**
 * Apply the per-loan rules (self loans, the smallest fill, unknown parties)
 * the SQL cannot, and compute the range. Pure, so the route and the tests
 * share one rule.
 */
export function compareRates(
  candidates: readonly ComparableCandidate[],
  minFillAmount: string,
): { comparison: RateComparison; excluded: ComparisonExclusions } {
  const minFill = BigInt(minFillAmount);
  const excluded: ComparisonExclusions = { selfLoans: 0, belowMinimumFill: 0, partiesUnknown: 0, amountUnknown: 0 };
  const kept: Array<{ rate: number; principal: bigint; borrower: string }> = [];
  for (const c of candidates) {
    const lender = c.init_lender?.toLowerCase() ?? null;
    const borrower = c.init_borrower?.toLowerCase() ?? null;
    // Who counts as two parties is the public figures' one rule.
    const parties = openingPartiesOf(lender, borrower);
    if (borrower === null || parties === 'unknown') {
      excluded.partiesUnknown += 1;
      continue;
    }
    if (parties === 'one') {
      excluded.selfLoans += 1;
      continue;
    }
    if (c.init_principal_unbacked !== 0 || c.init_principal === null || !/^\d+$/.test(c.init_principal)) {
      excluded.amountUnknown += 1;
      continue;
    }
    const principal = BigInt(c.init_principal);
    if (principal < minFill) {
      excluded.belowMinimumFill += 1;
      continue;
    }
    kept.push({ rate: c.init_rate_bps, principal, borrower });
  }
  const borrowers = new Set(kept.map((k) => k.borrower));
  if (kept.length < MIN_COMPARABLE_LOANS || borrowers.size < MIN_COMPARABLE_BORROWERS) {
    return { comparison: { enough: false }, excluded };
  }
  kept.sort((a, b) => a.rate - b.rate);
  const total = kept.reduce((sum, k) => sum + k.principal, 0n);
  let running = 0n;
  let halfAmountBps = kept[kept.length - 1]!.rate;
  for (const k of kept) {
    running += k.principal;
    // `running * 2 >= total` — half the amount opened at or below this rate.
    if (running * 2n >= total) {
      halfAmountBps = k.rate;
      break;
    }
  }
  return {
    comparison: {
      enough: true,
      loanCount: kept.length,
      borrowerCount: borrowers.size,
      lowestBps: kept[0]!.rate,
      highestBps: kept[kept.length - 1]!.rate,
      halfAmountBps,
    },
    excluded,
  };
}

/** The period the share of time lent covers: up to 30 days before the slot
 *  stopped lending (or `asOf`, the time the index has read to, while it
 *  lends), never from before the terms in force were set. */
export function lentSharePeriod(terms: SlotTerms, asOf: number): { periodStart: number; periodEnd: number; daysOfRecord: number } {
  let end = asOf;
  if (terms.cancelledAt !== null) end = Math.min(end, terms.cancelledAt);
  if (terms.lendUntil !== 0) end = Math.min(end, terms.lendUntil - MIN_LEND_WINDOW_SEC);
  const since = terms.termsSince ?? 0;
  const periodEnd = Math.max(end, since);
  const periodStart = Math.max(periodEnd - SLOT_HISTORY_WINDOW_DAYS * 86_400, since);
  return { periodStart, periodEnd, daysOfRecord: Math.floor((periodEnd - periodStart) / 86_400) };
}

/** One `SlotLedgerSet` or `LendingBalanceSet` row. Amounts are decimal
 *  strings. */
export interface SlotLedgerRow {
  kind: string;
  block_number: number;
  log_index: number;
  block_at: number;
  args_json: string;
}

/** The share of time lent as served. */
export type LentShare =
  | {
      available: true;
      periodStart: number;
      periodEnd: number;
      daysOfRecord: number;
      /** Live principal × time over money behind the slot × time, in basis
       *  points (0–10,000), over the part of the period with money behind
       *  it. Null when nothing was behind the slot for the whole period. */
      shareBps: number | null;
      /** Seconds of the period with money behind the slot. */
      fundedSeconds: number;
    }
  | {
      available: false;
      periodStart: number;
      periodEnd: number;
      daysOfRecord: number;
      /** `no-record-at-period-start`: the ledger does not hold both of the
       *  slot's figures at the period's start.
       *  `unreadable-record`: a record could not be read.
       *  `record-too-long`: the period holds more moves than one response
       *  reads (`SLOT_LEDGER_SCAN_CAP`), or the slot more terms events
       *  (`SLOT_EVENT_SCAN_CAP`) than reach the start of its terms. */
      reason: 'no-record-at-period-start' | 'unreadable-record' | 'record-too-long';
    };

/** What one ledger row states: the slot's live principal, or its owner's
 *  lending balance. Null when it cannot be read. */
function ledgerFigure(row: SlotLedgerRow): { live?: bigint; balance?: bigint } | null {
  let args: Record<string, unknown>;
  try {
    args = JSON.parse(row.args_json) as Record<string, unknown>;
  } catch {
    return null;
  }
  const v = amount(row.kind === 'LendingBalanceSet' ? args.balance : args.live);
  if (v === null) return null;
  return row.kind === 'LendingBalanceSet' ? { balance: BigInt(v) } : { live: BigInt(v) };
}

/** What the slot could still lend, as `LibMarketLedger.slotCouldFill` has it. */
export function slotCouldLend(maxExposure: bigint, minFill: bigint, live: bigint, balance: bigint): bigint {
  const room = maxExposure > live ? maxExposure - live : 0n;
  const could = room < balance ? room : balance;
  return could < minFill ? 0n : could;
}

/** The share of time lent over the slot's period ({@link lentSharePeriod}).
 *  `before` holds the slot's last live principal and its owner's last lending
 *  balance at or before the start; `within` every later one up to the end. */
export function lentShareFrom(
  terms: SlotTerms,
  before: { live: SlotLedgerRow | null; balance: SlotLedgerRow | null },
  within: readonly SlotLedgerRow[],
  asOf: number,
): LentShare {
  const period = lentSharePeriod(terms, asOf);
  const refused = (reason: Extract<LentShare, { available: false }>['reason']): LentShare => ({
    available: false,
    ...period,
    reason,
  });
  if (terms.termsSince === null) return refused('record-too-long');
  if (!before.live || !before.balance) return refused('no-record-at-period-start');
  let live = ledgerFigure(before.live)?.live;
  let balance = ledgerFigure(before.balance)?.balance;
  if (live === undefined || balance === undefined) return refused('unreadable-record');
  const maxExposure = BigInt(terms.maxExposure);
  const minFill = BigInt(terms.minFillAmount);
  let lentTime = 0n;
  let backedTime = 0n;
  let fundedSeconds = 0;
  let at = period.periodStart;
  const advanceTo = (until: number, l: bigint, b: bigint) => {
    const dt = until - at;
    if (dt <= 0) return;
    at = until;
    const behind = l + slotCouldLend(maxExposure, minFill, l, b);
    if (behind === 0n) return; // nothing behind the slot: counts for nothing
    lentTime += l * BigInt(dt);
    backedTime += behind * BigInt(dt);
    fundedSeconds += dt;
  };
  const ordered = [...within].sort((a, b) => a.block_number - b.block_number || a.log_index - b.log_index);
  for (const row of ordered) {
    const f = ledgerFigure(row);
    if (!f) return refused('unreadable-record');
    advanceTo(Math.min(row.block_at, period.periodEnd), live, balance);
    live = f.live ?? live;
    balance = f.balance ?? balance;
  }
  advanceTo(period.periodEnd, live, balance);
  return {
    available: true,
    ...period,
    shareBps: backedTime === 0n ? null : Number((lentTime * 10_000n) / backedTime),
    fundedSeconds,
  };
}
