/**
 * #4103 — the activity statement's ONE mapping from contract events to
 * statement rows (LenderKitDesign §6, §10).
 *
 * WHAT A ROW IS. One money event of one wallet: an amount of an asset that
 * left the wallet's holdings (`out`) or reached them (`in`), on one network,
 * at one event. The wallet's holdings are its wallet AND its own vault: a
 * move between the two is not a row (nothing changed hands), and neither is
 * a claim that moves an amount already shown at its settlement, nor a roll
 * that puts repaid money back behind the owner's own instruction.
 *
 * HOW THIS TABLE IS READ. Each event name maps to a list of rules. A rule
 * reads ONE amount from the event (or a sum of its fields, or the loan's own
 * record) and states who pays it and who receives it as LEGS. A leg names
 * its party in one of three ways:
 *
 *  - `{ arg }`: the event names the party. This is the rule wherever the
 *    event carries one (design §6: rows are selected by the payer or
 *    recipient the event names, never by who held a position token).
 *  - `{ holder }`: the event names no party, and the amount is the loan's
 *    debt or the loan's lender side by construction: a settlement statement
 *    like `LoanSettlementBreakdown` or `LoanInterestPaid` carries only the
 *    loan id. The party is then the holder of that side's position at the
 *    event, from the index's participation record. Every such rule is listed
 *    by `holderNamedRules()` so the statement can say which rows rest on it.
 *  - `{ namedBy, holder }`: the amount's own event names no party, but a
 *    companion event of the same transaction names who paid (a full
 *    repayment may be made by anyone; LoanRepaid names the payer). That
 *    named wallet is the party; the holder only when no companion is there.
 *  - `{ recordBorrower }`: the amount leaves the vault of the wallet the
 *    loan record names as borrower (a rental's prepaid amount), which an
 *    NFT transfer alone does not change. Its history is in the events: the
 *    opening, then each obligation handover and borrower-side consolidation.
 *
 * Amounts are GROSS: an interest row is the interest the payment was for,
 * and the treasury's share is the row's fee (taken out of it before it
 * reached the lender). Where a route's events state no share, the fee cell
 * is empty with its reason.
 *
 * WHAT IS LEFT OUT. `LEFT_OUT` names every event the coverage test requires
 * a decision on (every event filed under a loan, and every event tagged as a
 * loan mutation, a claim mutation or a reward claim) that feeds no row, each
 * with its reason. `test/statementRowTable.test.ts` fails on an event in
 * neither table, on a table entry for an event the ABI no longer has, and on
 * an event in both.
 *
 * WORDS. A row's kind is a plain description of what moved. No kind calls an
 * amount income, gain or loss, and none classifies a row for a filing.
 */

import { basketSettlementForm } from '@vaipakam/lib/basketSettlementKind';

/** The wallet's side of the loan for a leg, or null where no loan side applies (a reward). */
export type LoanSide = 'lender' | 'borrower';
export type Direction = 'in' | 'out';

/** An event's decoded arguments, as `activity_events.args_json` stores them (bigints as strings). */
export type Args = Record<string, unknown>;

/** Who a leg's party is. */
export type PartyRef =
  | { arg: string }
  /**
   * The holder of the loan's `holder` side at the event. With `beforeTx`, the
   * holder when the event's transaction began: for a step that pays from the
   * side's vault and hands the side on in the same transaction.
   */
  | { holder: LoanSide; beforeTx?: true }
  /**
   * The wallet a companion event of the same transaction names as the one
   * that paid (a repayment may be made by anyone, and its LoanRepaid names
   * who). Only where no such event is in the transaction is the party the
   * holder of `holder`'s side, derived as for `{ holder }`.
   */
  | {
      namedBy: ReadonlyArray<{ event: string; arg: string }>;
      /**
       * Absent where no loan side stands behind the move (an offer's
       * set-aside amount): with no companion naming the party, no row.
       */
      holder?: LoanSide;
      /**
       * Read the name only from the event that ends this event's own payment
       * (a transaction may carry several payments, each paid by its own
       * caller), never from another payment's companion.
       */
      ownPayment?: true;
      /**
       * Read the name only from an event after this one and before the next
       * event of this one's kind: a payment that names its payer after it
       * states its split (each payment its own pair, never another's).
       */
      following?: true;
    }
  /**
   * The payout account registered for the integrator the event names in
   * `integratorPayout`, by the last IntegratorSet for it before the event: a
   * share is paid to that account's vault, never to the integrator's id.
   */
  | { integratorPayout: string }
  /**
   * The wallet the loan record names as its borrower just before the event:
   * the one whose vault a rental's prepaid amount sits in, and so the one a
   * rental fee leaves from, whoever holds the borrower position token. The
   * opening names it; an obligation handover (its new borrower) and a
   * borrower-side consolidation (the token's holder it moved to) are the only
   * steps that change it. Where the opening's borrower is not known, the row
   * is placed with the borrower position's holder and says so.
   */
  | { recordBorrower: true };

/** Where a rule's amount comes from. */
/** A field (or the sum of several) less one or more others. */
export interface Diff {
  from: string | readonly string[];
  less: string | readonly string[];
}

export type AmountRef =
  | { arg: string }
  /** The sum of several fields. */
  | { sum: readonly string[] }
  /**
   * The loan's whole collateral as its opening stated it, in its own units
   * (one token for an ERC-721, the token count for an ERC-1155).
   */
  | { loan: 'collateralAmount' }
  /** A field less one or more others (`from` - each of `less`). */
  | { diff: Diff }
  /**
   * Money moved but no event states how much: a NAMED GAP. The row is shown
   * with an empty amount and this reason, and the totals it feeds are marked
   * incomplete. Never filled by computing a figure the chain did not state.
   */
  | { unstated: string };

/** Which asset a rule's amount is in. */
export type AssetRef =
  | { arg: string }
  /** The loan's principal asset (lending asset). */
  | { loan: 'principal' }
  | { loan: 'collateral' }
  /** A rental's prepaid asset. */
  | { loan: 'prepay' }
  /** The platform token on this network. */
  | 'vpfi'
  /** No event the statement reads names the asset; the reason is shown. */
  | { unstated: string };

/** The fee cell of a row: the treasury's share taken out of the amount. */
export type FeeRef =
  /** A field of the same event. */
  | { arg: string }
  /** The sum of several fields of the same event. */
  | { sum: readonly string[] }
  /** The difference of two fields of the same event (`from` - `less`). */
  | { diff: Diff };

export interface RowLeg {
  party: PartyRef;
  direction: Direction;
  /** The plain description of what moved, from this party's point of view. */
  kind: string;
  /** The party's side of the loan, or null where no loan side applies. */
  side: LoanSide | null;
  /** The fee applies to this leg (the lender side's receipt, normally). */
  fee?: FeeRef;
  /**
   * The lender holder's receipt on a sold loan: the parts the same
   * transaction paid to earlier holders' seller claims are theirs, stated by
   * their own rows, and are taken off this leg's amount and fee.
   */
  lessSellers?: boolean;
  /** A short statement attached to the row, for an amount the chain states only in part. */
  note?: string;
  /**
   * An incoming leg paid out of another wallet's vault, whose event states
   * what LEFT that vault: the row's figure is what ARRIVED, read from the
   * companion VaultOutflow of `outflowClass` that names the loan (`ref`),
   * the receiver (`to`: the row's party, the event field named, or `class`
   * when the event names no receiver: a loan's claim-custody outflow goes
   * only to its stored lender's vault) and the event's figure, on the side of the event its move is stated (before it,
   * or after it with `moveAfter`). A token that charges on transfer makes the
   * two differ, and the row then says so; with no such outflow indexed, the
   * row states no figure.
   */
  deliveredBy?: { outflowClass: number; to: 'party' | 'class' | { arg: string }; moveAfter?: boolean };
}

/** What the builder knows about the transaction an event is in, on the same loan. */
export interface TxScope {
  /** Every decoded event in the same transaction on the same loan, in log order. */
  events: ReadonlyArray<{ name: string; args: Args }>;
  /** The place of the event being read in `events`, where known. */
  self?: number;
}

export interface RowRule {
  /** Stable id: `<Event>.<field or label>`. The per-row tests and the CSV's `rule` column name it. */
  id: string;
  event: string;
  amount: AmountRef;
  asset: AssetRef;
  /** The counter-asset: what came in the amount's place, or what the amount bought. */
  counter?: { asset: AssetRef; amount?: AmountRef };
  legs: readonly RowLeg[];
  /**
   * The event's list fields this rule reads one item at a time: a rule on an
   * event that states several assets at once (a lot of up to three) makes its
   * rows once per item, and every other field reads the same for each. The
   * lists are parallel, one entry per asset, in the event's own order. See
   * {@link itemsOf}.
   */
  each?: readonly string[];
  /**
   * The loan the rule's rows concern, named by a field of the event, for an
   * event that settles several loans at once (an internal match). Without
   * it the rows concern the loan the event is filed under. A zero names no
   * loan, and the rule makes no row.
   */
  loanArg?: string;
  /**
   * The event's figure also holds the interest its own payment states in a
   * LoanInterestPaid (a handover's payment holds the accrued interest): that
   * part is taken off this rule's amount, so the money is counted once. Only
   * the payment's OWN statement is taken (see `ownInterestOf`), never an
   * earlier payment's in the same transaction.
   */
  lessOwnInterest?: true;
  /**
   * The event's figure also holds the interest and late fee an internal
   * match's leg cleared on this rule's loan, which the leg books, with its
   * treasury share, in an InterestPaymentBooked of the match's source before
   * the match states itself. That part is taken off this rule's amount, so
   * the match's row and the interest row describe one payment, each its own
   * part of it (see `matchInterestOf`).
   */
  lessMatchInterest?: true;
  /**
   * The event states what was due after the fee (`net`, a field or a
   * difference of fields) and what the recipient's vault received
   * (`received`): a shortfall between them (a token that charges on
   * transfer) is said on the receiving row. Where the rule's amount IS that
   * net field (a plain move, no fee in it), the receiving row's amount is what
   * arrived, and the paying row's stays at what left. On a leg that takes off seller
   * payments, what was due is less those payments too.
   */
  shortDelivery?: { net: string | { diff: Diff }; received: string };
  /**
   * The event states only the treasury share that reached the treasury: a
   * share the treasury refused waits, parked, in the payer's own vault and is
   * stated apart (TreasuryShareParked, emitted before this event). The parked
   * share, on the same loan and from the payer named by `owner` in `asset`, is added to the row's
   * amount and fee, so the charge is stated when it is made. Its later
   * release is not a row (the charge was stated here).
   */
  parkedTreasuryShare?: { owner: string; asset: string };
  /** Only for a loan whose principal is an ERC-20 (a rental's principal is a token, not an amount). */
  erc20Only?: boolean;
  /** Only for a rental (a loan whose principal is a token, not an ERC-20). */
  rentalOnly?: boolean;
  /** The rule applies only when this holds for the event and its transaction. */
  when?: (args: Args, tx: TxScope) => boolean;
  /**
   * A release from the loan record's borrower to the wallet the event names
   * in `to`: it moves between two vaults only when they are different
   * wallets. When the record borrower IS that wallet, the amount stayed in
   * its own vault and only came out from under the lien, which is no money
   * row (no row is placed). When the index cannot establish the record
   * borrower, the rows are placed as for `{ recordBorrower }`.
   */
  betweenVaults?: { to: string };
}

/** `from` less each of `less`, from an event's fields. */
export function diffOf(d: Diff, args: Args): bigint {
  const less = typeof d.less === 'string' ? [d.less] : d.less;
  const from = typeof d.from === 'string' ? [d.from] : d.from;
  return less.reduce((v, f) => v - num(args[f]), from.reduce((v, f) => v + num(args[f]), 0n));
}

/**
 * The views of an event's fields a rule reads: the fields as they are, or,
 * for a rule with `each`, one view per item with each list field replaced by
 * its item. Lists that are missing or of different lengths name no items, so
 * no amount is ever paired with another asset. The one place a list field is
 * opened: the row builder and the price reader both read through it.
 */
export function itemsOf(rule: Pick<RowRule, 'each'>, args: Args): Args[] {
  if (rule.each === undefined) return [args];
  const lists = rule.each.map((f) => args[f]);
  const first = lists[0];
  if (!Array.isArray(first) || !lists.every((l) => Array.isArray(l) && l.length === first.length)) return [];
  return first.map((_, i) => ({
    ...args,
    ...Object.fromEntries(rule.each!.map((f, k) => [f, (lists[k] as unknown[])[i]])),
  }));
}


// ─── Helpers the rules share ───────────────────────────────────────────────

const sameTx = (tx: TxScope, ...names: string[]) => tx.events.some((e) => names.includes(e.name));
const num = (v: unknown): bigint => {
  try {
    return BigInt(String(v ?? '0'));
  } catch {
    return 0n;
  }
};

/**
 * Who paid a full close: the payer LoanRepaid names (a repayment may be made
 * by anyone), the caller LoanPreclosedDirect names, or the borrower
 * OffsetCompleted names. The borrower holder only when none is in the
 * transaction.
 */
const CLOSE_PAYER: PartyRef = {
  namedBy: [
    { event: 'LoanRepaid', arg: 'repayer' },
    { event: 'LoanPreclosedDirect', arg: 'borrower' },
    { event: 'OffsetCompleted', arg: 'borrower' },
  ],
  holder: 'borrower',
};

/**
 * Who paid the interest a LoanInterestPaid states: the caller its own
 * payment's closing event names (an ERC-20 obligation handover is paid by its
 * caller, a keeper possibly, and LoanObligationTransferred names it; so are a
 * repayment, whole or in part, and a direct preclose). The borrower holder for a payment whose
 * event names no payer (it is drawn from the borrower's vault).
 */
const INTEREST_PAYER: PartyRef = {
  namedBy: [
    { event: 'LoanObligationTransferred', arg: 'originalBorrower' },
    { event: 'LoanRepaid', arg: 'repayer' },
    { event: 'LoanPreclosedDirect', arg: 'borrower' },
    { event: 'PartialRepaid', arg: 'payer' },
  ],
  holder: 'borrower',
  ownPayment: true,
};

/** ForcedSaleFacet.ForcedSaleKind.PeriodicSettlement — the one kind that keeps the loan open. */
const FORCED_SALE_PERIODIC = 0;
/** LibFallbackCustody.Move. */
export const FALLBACK_MOVE = {
  Entered: 0,
  ToTreasury: 1,
  ToLender: 2,
  RetainedForBorrower: 3,
  RetryPulled: 4,
  MatchToLender: 5,
  MatchToMatcher: 6,
  ReturnedToPledge: 7,
} as const;
/** LibVaipakam.RewardDelivery.SanctionsHeld: set apart, not delivered. */
const REWARD_SANCTIONS_HELD = 3;
/** LibReferral.Outcome.Paid. */
const REFERRAL_PAID = 0;
/** VaultOutflowTypes.OutflowClass members the statement reads from VaultOutflow. */
const OUTFLOW_OWNER = 0;
const OUTFLOW_OWNER_ALLOWLISTED = 1;
const OUTFLOW_LIQUIDATION_BUYER = 9;
export const OUTFLOW_CLAIM_CUSTODY = 13;
const OUTFLOW_RECOVERY = 16;
const OUTFLOW_OFFER_HOLDER = 20;

const lower = (v: unknown): string => (typeof v === 'string' ? v.toLowerCase() : '');

/**
 * Whether a VaultOutflow moved the owner's money to ANOTHER wallet: a
 * protected account's recovery move, or an owner payout to an address that is
 * not the owner's own (an allowlisted address, or a different payee). Every
 * other class pays a loan or fee leg its own settlement event states.
 */
const outflowToAnotherWallet = (a: Args): boolean => {
  const c = Number(a.class_);
  const to = lower(a.to);
  if (c === OUTFLOW_RECOVERY) return true;
  return (c === OUTFLOW_OWNER || c === OUTFLOW_OWNER_ALLOWLISTED) && to !== '' && to !== lower(a.owner);
};

/** The offer events that state a set-aside amount reaching its token's holder's vault. */
const OFFER_REFUND_PAID = ['OfferEscrowReturned', 'OfferRefundCollected'] as const;

/**
 * The offer refund event a VaultOutflow of the offer-holder class belongs to:
 * the first OfferEscrowReturned or OfferRefundCollected after it and before
 * the next VaultOutflow, when the two agree on asset and amount (the contract
 * emits the move and then its event, one pair per refund). Null otherwise.
 */
function offerRefundOf(tx: TxScope, at: number): Args | null {
  const outflow = tx.events[at]!.args;
  for (let j = at + 1; j < tx.events.length; j++) {
    const e = tx.events[j]!;
    if (e.name === 'VaultOutflow') return null;
    if (!(OFFER_REFUND_PAID as readonly string[]).includes(e.name)) continue;
    return lower(e.args.asset) === lower(outflow.asset) && num(e.args.amount) === num(outflow.amount) ? e.args : null;
  }
  return null;
}

/**
 * Whether a VaultOutflow moved an offer's set-aside amount from its creator's
 * vault into the vault of a DIFFERENT wallet, the holder of the offer's
 * position token. A return inside the creator's own vault (the creator still
 * holds the token) moves nothing between wallets.
 */
const offerEscrowToAnotherWallet = (a: Args, tx: TxScope): boolean => {
  if (Number(a.class_) !== OUTFLOW_OFFER_HOLDER || tx.self === undefined || tx.self < 0) return false;
  const refund = offerRefundOf(tx, tx.self);
  return refund !== null && lower(refund.holder) !== '' && lower(refund.holder) !== lower(a.owner);
};

/**
 * A payment to a protected account's wallet is credited to that account's
 * vault instead: the vault move books the credit (PaymentCreditedToVault,
 * naming the account and what its vault received) and then states itself
 * (VaultOutflow, naming the vault as `to`). So a credit belongs to the FIRST
 * VaultOutflow after it in the transaction, one to one, and only when the
 * two agree on asset and amount; two equal payments in one transaction are
 * never confused, because each credit has exactly one outflow after it.
 */
const creditedFor = (outflow: Args, credit: Args): boolean =>
  lower(credit.asset) === lower(outflow.asset) && num(credit.amount) === num(outflow.amount);

/** The place of the VaultOutflow the credit at `at` belongs to, or -1. */
function outflowOfCredit(tx: TxScope, at: number): number {
  for (let j = at + 1; j < tx.events.length; j++) {
    const e = tx.events[j]!;
    if (e.name !== 'VaultOutflow') continue;
    return creditedFor(e.args, tx.events[at]!.args) ? j : -1;
  }
  return -1;
}

/** The place of the PaymentCreditedToVault that belongs to the VaultOutflow at `at`, or -1. */
function creditOfOutflow(tx: TxScope, at: number): number {
  for (let i = at - 1; i >= 0; i--) {
    const e = tx.events[i]!;
    if (e.name === 'VaultOutflow') return -1;
    if (e.name === 'PaymentCreditedToVault') return outflowOfCredit(tx, i) === at ? i : -1;
  }
  return -1;
}

/**
 * The events that state a terminal settlement's lender proceeds as ONE
 * figure (principal and interest together). In their transaction the
 * fallback interest statement (`LoanInterestPaid`) is not a row on the
 * side the proceeds row covers, so the payment is not shown twice.
 */
const ONE_FIGURE_SETTLEMENTS = [
  'LiquidationDiscounted',
  // #3640 — the last sale of a loan whose price source has ended: booked like
  // a terminal forced sale, its division in its own event.
  'LastSaleBought',
  'CollateralSaleProceedsSplit',
  'InternalMatchExecuted',
  'RefinancePayoffSettled',
] as const;


const isTrue = (v: unknown) => v === true || v === 'true';

/**
 * Whether the event states a terminal forced sale: a single-asset or basket
 * (#4537) sale of a kind that ends the loan. A periodic sale of either shape
 * leaves the loan open and its receipt is stated once, by the interest
 * booking's InterestPaymentBooked.
 */
const isTerminalSale = (e: { name: string; args: Args }) =>
  (e.name === 'ForcedSaleSettled' || e.name === 'BasketSaleSettled') && Number(e.args.kind) !== FORCED_SALE_PERIODIC;

const terminalForcedSale = (tx: TxScope) => tx.events.some(isTerminalSale);

/** The richer statements of one interest payment, which take precedence over `LoanInterestPaid`. */
const RICHER_INTEREST = [
  'LoanSettlementBreakdown',
  'InterestPaymentBooked',
  'BasketRepaySettled',
  'SwapToRepaySettled',
  'PartSaleSettled',
] as const;

/**
 * Which of a transaction's LoanInterestPaid events a richer statement of the
 * same payment already covers. One transaction may carry several payments on
 * one loan (a contract can repay part, then the rest), so the pairing is per
 * payment, never "any richer event in the transaction":
 *
 *  - a LoanSettlementBreakdown covers the one whose gross is its interest
 *    plus its late fee, and an InterestPaymentBooked the one whose gross is
 *    what it recovered (the figure each passes on);
 *  - a one-figure settlement or a terminal forced sale covers its OWN
 *    payment's one: each payment states its LoanInterestPaid first and then
 *    its own event, so that is a LoanInterestPaid after the previous
 *    payment's end and before the settlement. A settlement that paid no
 *    interest emits none and so covers none: an earlier payment's event in
 *    the transaction stays that payment's own.
 *    A richer statement whose figure matches none covers the last uncovered
 *    one before it in its own payment, so one payment is never counted twice;
 *  - every match, by figure or not, stays inside the statement's own payment
 *    (after the previous payment's end, before the statement), so two
 *    payments of the same gross in one transaction keep their own events.
 *
 * Returns the places (in `tx.events`) of the covered ones.
 */
export function coveredInterest(tx: TxScope): Set<number> {
  return new Set(interestPairs(tx).keys());
}

/**
 * Where the payment a LoanSettlementBreakdown at `at` states ends, when an
 * offset completes with it: the place of the OffsetCompleted that is the next
 * payment end after it. An offset's payoff states its breakdown first and its
 * LoanInterestPaid after, so its own interest event may sit between the two.
 * `at` itself for every other statement, whose interest event comes before.
 */
function offsetEndOf(tx: TxScope, at: number): number {
  if (tx.events[at]?.name !== 'LoanSettlementBreakdown') return at;
  const end = paymentEndOf({ events: tx.events, self: at + 1 });
  return end >= 0 && tx.events[end]!.name === 'OffsetCompleted' ? end : at;
}

/**
 * The pairing behind `coveredInterest`: each covered LoanInterestPaid's
 * place, mapped to the place of the richer statement that covers it.
 */
export function interestPairs(tx: TxScope): Map<number, number> {
  const covered = new Map<number, number>();
  const lip = tx.events.flatMap((e, i) => (e.name === 'LoanInterestPaid' ? [i] : []));
  // Each unpaired statement, with the first place its own LoanInterestPaid
  // may sit at.
  const unpaired: { by: number; from: number }[] = [];
  const claimBy = (by: number, gross: bigint) => {
    // A payment of no interest emits no LoanInterestPaid, so it claims none:
    // an earlier payment's event in the same transaction stays its own.
    if (gross === 0n) return;
    // Only inside its own payment: after the previous payment's end and
    // before the statement (each payment states its LoanInterestPaid first,
    // an offset's payoff excepted: see `offsetEndOf`).
    // Two payments in one transaction can carry the same gross, so a match
    // by amount alone could take the other payment's event.
    const from = statementPaymentStart(tx, by);
    const own = (j: number) => !covered.has(j) && num(tx.events[j]!.args.gross) === gross;
    const until = offsetEndOf(tx, by);
    const i = lip.find((j) => j >= from && j < by && own(j)) ?? lip.find((j) => j > by && j < until && own(j));
    if (i !== undefined) covered.set(i, by);
    else unpaired.push({ by, from });
  };
  tx.events.forEach((e, by) => {
    if (e.name === 'LoanSettlementBreakdown') claimBy(by, num(e.args.interest) + num(e.args.lateFee));
    else if (e.name === 'InterestPaymentBooked') claimBy(by, num(e.args.recovered));
    // #4537 C3b — the holder's basket swap-to-repay states its interest
    // (late fee included) and the treasury share of it.
    else if (e.name === 'BasketRepaySettled') claimBy(by, num(e.args.interestPaid));
    // The same division for a loan with one collateral asset.
    else if (e.name === 'SwapToRepaySettled') claimBy(by, num(e.args.interest));
    // A sale of part of the collateral states the interest and the late fee
    // it paid apart.
    else if (e.name === 'PartSaleSettled') claimBy(by, num(e.args.interestPaid) + num(e.args.lateFee));
    else if (
      (ONE_FIGURE_SETTLEMENTS as readonly string[]).includes(e.name) ||
      isTerminalSale(e)
    )
      // Its own payment's LoanInterestPaid, if it paid interest: one after
      // the previous payment's end. None there means it paid none.
      unpaired.push({ by, from: paymentStart(tx, by) });
  });
  // Each unpaired statement covers the last uncovered LoanInterestPaid in its
  // reach (before it, and from where its payment can start), so a payment is
  // never counted twice and never takes another payment's event.
  for (const { by, from } of unpaired) {
    const i = [...lip].reverse().find((j) => j >= from && j < by && !covered.has(j));
    if (i !== undefined) covered.set(i, by);
  }
  return covered;
}

/**
 * The seller-claim payments that belong to the payment the event at `self`
 * states. Every interest payout on a sold loan states its LoanInterestPaid
 * first and then pays the open seller claims, so a seller payment belongs to
 * the LoanInterestPaid before it. The event's own payment is that
 * LoanInterestPaid (the event itself, or the one it covers); an event with
 * none (an in-kind hand-over) takes the payments no LoanInterestPaid
 * precedes. Returns their places in `tx.events`. Without `self`, every one.
 */
export function sellerPaymentsOf(tx: TxScope): number[] {
  const isSeller = (n: string) => n === 'SellerInterestPaid' || n === 'SellerInterestClaimClosed';
  const all = tx.events.flatMap((e, i) => (isSeller(e.name) ? [i] : []));
  if (tx.self === undefined || tx.self < 0) return all;
  const self = tx.self;
  let anchor: number | null = null;
  if (tx.events[self]?.name === 'LoanInterestPaid') anchor = self;
  else for (const [lipAt, by] of interestPairs(tx)) if (by === self) anchor = lipAt;
  // An event with no interest payment of its own takes only the seller
  // payments of its own operation: from where its payment starts, and after
  // any lender sale before it (a sale closes an operation of its own).
  let from = 0;
  if (anchor === null) {
    from = paymentStart(tx, self);
    for (let j = self - 1; j >= from; j--) {
      if (LENDER_SALES.has(tx.events[j]!.name)) {
        from = j + 1;
        break;
      }
    }
  }
  return all.filter((i) => {
    // A release at a sale of interest held for the lender pays no claim,
    // so it is never taken off any payment.
    if (parkedReleaseAtSale({ events: tx.events, self: i })) return false;
    const own = ownInterestEventOf(tx, i);
    if (own !== null) return own === anchor;
    // A terminal close after a settlement that paid interest splits that
    // settlement's recovery: it is that payment's, and no other event's.
    const settled = closedSettlementOf(tx, i);
    if (settled !== undefined) {
      // It is the terminal settlement's: by its interest payment, or, when it
      // paid none, by being stated in that settlement's own operation.
      return settled.lip !== null ? settled.lip === anchor : anchor === null && self >= paymentStart(tx, settled.by);
    }
    return anchor === null && i >= from;
  });
}

/**
 * Whether the event is the statement of a loan's TERMINAL settlement: the
 * one that writes the lender claim row a terminal seller-claim split runs on.
 * A full repayment's or preclose's LoanSettlementBreakdown (a partial
 * repayment states none), a terminal forced sale, and the settlements stated
 * as one figure.
 */
function isTerminalStatement(e: { name: string; args: Args }): boolean {
  if (e.name === 'LoanSettlementBreakdown') return true;
  if (e.name === 'ForcedSaleSettled' || e.name === 'BasketSaleSettled') return isTerminalSale(e);
  // #4537 C3b/C3c — the basket swap-to-repay's full form and the exit
  // instruction's close end the loan (`basketSettlementForm`).
  if (e.name === 'BasketRepaySettled') return basketSettlementForm(e.args.kind) === 'close';
  if (e.name === 'SwapToRepaySettled') return isTrue(e.args.closed);
  return (ONE_FIGURE_SETTLEMENTS as readonly string[]).includes(e.name);
}

/**
 * The settlement whose recovery the terminal seller-claim close at `at`
 * splits, when that settlement is earlier in the same transaction: the split
 * runs on the lender claim row the loan's terminal settlement wrote, so a
 * close batched after a repayment reduces that repayment's receipt. The
 * settlement is found by its own statement (the last terminal one before the
 * close), never by which events happen to sit beside it: a repayment states
 * its breakdown, then the loan's status change, then LoanRepaid. Returned as
 * that statement's place and the LoanInterestPaid it covers (null when it
 * paid no interest); undefined when `at` is no close, or no terminal
 * settlement precedes it.
 */
function closedSettlementOf(tx: TxScope, at: number): { by: number; lip: number | null } | undefined {
  if (tx.events[at]?.name !== 'SellerInterestClaimClosed') return undefined;
  let by = -1;
  for (let j = at - 1; j >= 0; j--) {
    if (isTerminalStatement(tx.events[j]!)) {
      by = j;
      break;
    }
  }
  if (by < 0) return undefined;
  for (const [lipAt, statement] of interestPairs(tx)) if (statement === by) return { by, lip: lipAt };
  return { by, lip: null };
}

/**
 * The events that end a payment of a loan's interest: each payment states its
 * LoanInterestPaid first and then its own event. A LoanInterestPaid after the
 * last of these before `self` is therefore the payment `self` states.
 */
const INTEREST_PAYMENT_ENDS = new Set<string>([
  'PartialRepaid',
  'LoanRepaid',
  'LoanSettlementBreakdown',
  'InterestPaymentBooked',
  'LoanPreclosedDirect',
  'LoanObligationTransferred',
  'SwapToRepaySettled',
  'SwapToRepayPartialExecuted',
  'SwapToRepayIntentFilled',
  'ForcedSaleSettled',
  // #4537 — a basket close-out sale books like a terminal forced sale; a
  // sale of part of the collateral pays its interest through the
  // seller-first payout.
  'BasketSaleSettled',
  'PartSaleSettled',
  // #4537 C3b — the holder's basket swap-to-repay, either form.
  'BasketRepaySettled',
  // A partial liquidation, a change of terms and an offset completion each
  // pay interest through the same seller-first payout, then state themselves.
  'LoanPartiallyLiquidated',
  'LoanTermsChanged',
  'OffsetCompleted',
  ...ONE_FIGURE_SETTLEMENTS,
]);

/**
 * The place of the event that ends the payment the event at `tx.self`
 * belongs to: the event itself when it ends one, else the first payment end
 * after it. -1 when none follows, or without a place.
 */
export function paymentEndOf(tx: TxScope): number {
  if (tx.self === undefined || tx.self < 0) return -1;
  for (let i = tx.self; i < tx.events.length; i++) if (INTEREST_PAYMENT_ENDS.has(tx.events[i]!.name)) return i;
  return -1;
}

/**
 * The place of the LoanInterestPaid of the payment the event at `at` belongs
 * to: the last one before it, inside its own payment (after the previous
 * payment's end). Null when its payment stated none: a payment pays its
 * seller claims right after its LoanInterestPaid, so a seller payment with
 * none belongs to no interest payment (a release, or an in-kind hand-over).
 */
function ownInterestEventOf(tx: TxScope, at: number): number | null {
  const from = paymentStart(tx, at);
  for (let j = at - 1; j >= from; j--) if (tx.events[j]!.name === 'LoanInterestPaid') return j;
  return null;
}

/**
 * Where the payment stated by the event at `at` starts: just after the last
 * payment end before it in the transaction (0 when none).
 */
function paymentStart(tx: TxScope, at: number): number {
  for (let i = at - 1; i >= 0; i--) if (INTEREST_PAYMENT_ENDS.has(tx.events[i]!.name)) return i + 1;
  return 0;
}

/**
 * Where the payment a richer statement at `at` closes starts. A payment
 * states itself in more than one closing event (a repayment's
 * LoanSettlementBreakdown and LoanRepaid), so the closing events right
 * before the statement, with nothing between them, are that same payment's
 * and are stepped over; the payment starts after the previous payment's end
 * beyond them.
 */
function statementPaymentStart(tx: TxScope, at: number): number {
  let i = at - 1;
  while (i >= 0 && INTEREST_PAYMENT_ENDS.has(tx.events[i]!.name)) i--;
  return paymentStart(tx, i + 1);
}

/**
 * The interest the payment stated by the event at `self` paid, from its own
 * LoanInterestPaid: those after the previous payment's end in the
 * transaction. 0 when it paid none (a payment of no interest emits none);
 * null when more than one is there, so no figure is guessed.
 */
export function ownInterestOf(tx: TxScope): bigint | null {
  if (tx.self === undefined || tx.self < 0) return null;
  const from = paymentStart(tx, tx.self);
  const own = tx.events.slice(from, tx.self).filter((e) => e.name === 'LoanInterestPaid');
  if (own.length > 1) return null;
  return own.length === 1 ? num(own[0]!.args.gross) : 0n;
}

/** The source an internal match books its legs' interest under (`LibInterestPayment.SOURCE_INTERNAL_MATCH`). */
export const INTEREST_SOURCE_INTERNAL_MATCH = 3n;

/**
 * The interest (with its late fee) the internal match at `self` booked on the
 * scope's loan: the `recovered` of the InterestPaymentBooked of the match's
 * source that its leg emitted, after any earlier match in the transaction and
 * before this one. 0 when the leg cleared none (a booking of nothing emits
 * none); null when more than one is there, so no figure is guessed.
 */
export function matchInterestOf(tx: TxScope): bigint | null {
  if (tx.self === undefined || tx.self < 0) return null;
  let from = 0;
  for (let j = tx.self - 1; j >= 0; j--) {
    if (tx.events[j]!.name === 'InternalMatchExecuted') {
      from = j + 1;
      break;
    }
  }
  const own = tx.events
    .slice(from, tx.self)
    .filter((e) => e.name === 'InterestPaymentBooked' && num(e.args.source) === INTEREST_SOURCE_INTERNAL_MATCH);
  if (own.length > 1) return null;
  return own.length === 1 ? num(own[0]!.args.recovered) : 0n;
}

/** The events that state a sale of a loan's lender position. */
const LENDER_SALES = new Set(['LoanSaleCompleted', 'LoanSold', 'InstantTakenOver', 'LoanSoldToSlot']);

/**
 * Every event kind `parkedReleaseAtSale` reads besides the seller-claim
 * events themselves: the interest payments, every event that ends a payment
 * (so an earlier payment in the transaction is kept apart from the sale) and
 * the sales. Whoever replays a seller claim reads these, the builder and the
 * route's history query alike, from this one list.
 */
export const SALE_RELEASE_CONTEXT_KINDS: ReadonlySet<string> = new Set([
  'LoanInterestPaid',
  ...INTEREST_PAYMENT_ENDS,
  ...LENDER_SALES,
]);

/**
 * Whether the SellerInterestPaid at `self` releases, at a sale, interest the
 * loan paid earlier and the platform held for the lender (a share parked for
 * a frozen holder, or a handover's credit). The sale pays it before it states
 * itself, and no LoanInterestPaid precedes it: it is no new payment by the
 * loan, so the interest was already stated when it was paid.
 */
export function parkedReleaseAtSale(tx: TxScope): boolean {
  if (tx.self === undefined || tx.self < 0) return false;
  // An earlier operation's payment in the transaction (a reserve payment
  // before the sale) has ended before this one starts, so it does not count.
  if (ownInterestEventOf(tx, tx.self) !== null) return false;
  for (let j = tx.self + 1; j < tx.events.length; j++) if (LENDER_SALES.has(tx.events[j]!.name)) return true;
  return false;
}

const CONSOLIDATION_NOTE =
  'The figure is what the new holder’s vault received; for a token that charges on transfer, more left the previous holder’s vault.';

const PROCEEDS_NOTE = 'The principal part of the match’s payment; the interest and late fee it cleared are stated in their own row, with the treasury share.';

// ─── The table ─────────────────────────────────────────────────────────────

/**
 * An internal match settles two or three loans in one event. Each loan's own
 * leg (its notional, less the matcher's incentive) clears that much of its
 * debt; each loan's collateral pays the NEXT loan's leg (two-way: A pays B's
 * leg and B pays A's; three-way: A pays C's, B pays A's, C pays B's), in that
 * loan's principal asset. The incentive goes to the matcher.
 *
 * A leg pays the loan's unpaid interest and late fee first, and books that
 * part through the one interest booking (an InterestPaymentBooked of the
 * match's source, with its treasury share and its seller claims), which
 * states it as interest paid and received. The match's own rows therefore
 * state only the rest, the principal part (`lessMatchInterest`): one payment,
 * each part in one row, never the interest twice.
 */
function internalMatchRules(): RowRule[] {
  const twoWay = (a: Args) => num(a.loanIdC) === 0n;
  const threeWay = (a: Args) => num(a.loanIdC) !== 0n;
  const rules: RowRule[] = [];
  for (const x of ['A', 'B', 'C'] as const) {
    const loanArg = `loanId${x}`;
    const when = x === 'C' ? threeWay : undefined;
    rules.push(
      {
        id: `InternalMatchExecuted.proceeds${x}`,
        event: 'InternalMatchExecuted',
        loanArg,
        amount: { diff: { from: `notional${x}`, less: `incentivePaid${x}` } },
        lessMatchInterest: true,
        asset: { loan: 'principal' },
        erc20Only: true,
        when,
        legs: [
          {
            party: { holder: 'lender' },
            direction: 'in',
            kind: 'Internal match proceeds received',
            side: 'lender',
            lessSellers: true,
            note: PROCEEDS_NOTE,
          },
          // The debt the leg cleared is what reached the lender's side: the
          // matcher's incentive is paid from the leg and clears no debt.
          {
            party: { holder: 'borrower' },
            direction: 'out',
            kind: 'Debt settled by internal match',
            side: 'borrower',
            note: 'Paid with this loan’s collateral, stated in its own row. The interest and late fee the match cleared are stated in their own row.',
          },
        ],
      },
      {
        id: `InternalMatchExecuted.incentive${x}`,
        event: 'InternalMatchExecuted',
        loanArg,
        amount: { arg: `incentivePaid${x}` },
        asset: { loan: 'principal' },
        erc20Only: true,
        when,
        legs: [{ party: { arg: 'matcher' }, direction: 'in', kind: 'Match incentive received', side: null }],
      },
    );
  }
  // The collateral each loan handed over: the next loan's leg.
  const consumed: Array<[string, string, (a: Args) => boolean]> = [
    ['A', 'notionalB', twoWay],
    ['B', 'notionalA', twoWay],
    ['A', 'notionalC', threeWay],
    ['B', 'notionalA', threeWay],
    ['C', 'notionalB', threeWay],
  ];
  for (const [x, field, when] of consumed) {
    rules.push({
      id: `InternalMatchExecuted.collateral${x}.${when === twoWay ? 'twoWay' : 'threeWay'}`,
      event: 'InternalMatchExecuted',
      loanArg: `loanId${x}`,
      amount: { arg: field },
      asset: { loan: 'collateral' },
      erc20Only: true,
      when,
      legs: [{ party: { holder: 'borrower' }, direction: 'out', kind: 'Collateral handed over (match)', side: 'borrower' }],
    });
  }
  return rules;
}

export const ROW_RULES: readonly RowRule[] = [
  // Opening.
  {
    id: 'LoanInitiated.principal',
    event: 'LoanInitiated',
    amount: { arg: 'principal' },
    asset: { loan: 'principal' },
    erc20Only: true,
    legs: [
      { party: { arg: 'lender' }, direction: 'out', kind: 'Principal lent', side: 'lender' },
      // The principal leaves the record lender's vault (the wallet that
      // funded it) and arrives in the borrower position holder's vault as the
      // loan opens, who differs from the record borrower when the offer's
      // token changed hands before the fill (#3744): the event names both.
      {
        party: { arg: 'borrowerHolder' },
        direction: 'in',
        kind: 'Principal received',
        side: 'borrower',
        note: 'Before the opening fee, which the events do not state per loan.',
      },
    ],
  },

  {
    id: 'LoanInitiated.openingFee',
    event: 'LoanInitiated',
    amount: { unstated: 'The events do not state the opening fee charged on this loan.' },
    asset: { loan: 'principal' },
    erc20Only: true,
    // The borrower position holder pays it, out of the principal it receives.
    legs: [{ party: { arg: 'borrowerHolder' }, direction: 'out', kind: 'Opening fee paid', side: 'borrower' }],
  },

  // A repayment or a direct close, stated in full by its breakdown.
  {
    id: 'LoanSettlementBreakdown.principal',
    event: 'LoanSettlementBreakdown',
    amount: { arg: 'principal' },
    asset: { loan: 'principal' },
    erc20Only: true,
    legs: [
      { party: CLOSE_PAYER, direction: 'out', kind: 'Principal repaid', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Principal returned', side: 'lender' },
    ],
  },
  {
    id: 'LoanSettlementBreakdown.interest',
    event: 'LoanSettlementBreakdown',
    amount: { arg: 'interest' },
    asset: { loan: 'principal' },
    erc20Only: true,
    legs: [
      { party: CLOSE_PAYER, direction: 'out', kind: 'Interest paid', side: 'borrower' },
      {
        party: { holder: 'lender' },
        direction: 'in',
        kind: 'Interest received',
        side: 'lender',
        fee: { arg: 'treasuryShare' },
        lessSellers: true,
        note: 'The fee is the treasury share of the interest and the late fee together.',
      },
    ],
  },
  {
    id: 'LoanSettlementBreakdown.lateFee',
    event: 'LoanSettlementBreakdown',
    amount: { arg: 'lateFee' },
    asset: { loan: 'principal' },
    erc20Only: true,
    // With interest, the treasury share sits on the interest row.
    when: (a) => num(a.interest) > 0n,
    legs: [
      { party: CLOSE_PAYER, direction: 'out', kind: 'Late fee paid', side: 'borrower' },
      {
        party: { holder: 'lender' },
        direction: 'in',
        kind: 'Late fee received',
        side: 'lender',
        note: 'Its treasury share is in the fee of the interest row of the same payment.',
      },
    ],
  },
  // With no interest (a partial repayment earlier in the transaction reset
  // it), the late fee is the only row, and it carries the treasury share.
  {
    id: 'LoanSettlementBreakdown.lateFeeOnly',
    event: 'LoanSettlementBreakdown',
    amount: { arg: 'lateFee' },
    asset: { loan: 'principal' },
    erc20Only: true,
    when: (a) => num(a.interest) === 0n,
    legs: [
      { party: CLOSE_PAYER, direction: 'out', kind: 'Late fee paid', side: 'borrower' },
      {
        party: { holder: 'lender' },
        direction: 'in',
        kind: 'Late fee received',
        side: 'lender',
        fee: { arg: 'treasuryShare' },
        lessSellers: true,
      },
    ],
  },


  // A partial repayment's principal; its interest is in LoanInterestPaid.
  {
    id: 'PartialRepaid.amountRepaid',
    event: 'PartialRepaid',
    amount: { arg: 'amountRepaid' },
    asset: { loan: 'principal' },
    erc20Only: true,
    legs: [
      // Anyone not on the lender's side may pay a loan down; the event names
      // the wallet that did.
      { party: { arg: 'payer' }, direction: 'out', kind: 'Principal repaid', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Principal returned', side: 'lender' },
    ],
  },

  // Interest on an open loan, booked with its split. A payment from a wallet
  // (anyone may pay a loan's interest) names its payer in the
  // InterestPaidFromWallet right after; the other routes (a forced sale, the
  // payment reserve) draw from the borrower holder's vault.
  {
    id: 'InterestPaymentBooked.recovered',
    event: 'InterestPaymentBooked',
    amount: { arg: 'recovered' },
    asset: { arg: 'asset' },
    legs: [
      {
        party: { namedBy: [{ event: 'InterestPaidFromWallet', arg: 'payer' }], holder: 'borrower', following: true },
        direction: 'out',
        kind: 'Interest paid',
        side: 'borrower',
      },
      {
        party: { holder: 'lender' },
        direction: 'in',
        kind: 'Interest received',
        side: 'lender',
        fee: { arg: 'treasuryPaid' },
        lessSellers: true,
      },
    ],
    // What reached the lender holder is measured (`lenderPaid`).
    shortDelivery: { net: { diff: { from: 'recovered', less: 'treasuryPaid' } }, received: 'lenderPaid' },
  },

  // The one per-payment interest statement, for the routes with no richer one.
  {
    id: 'LoanInterestPaid.gross',
    event: 'LoanInterestPaid',
    amount: { arg: 'gross' },
    asset: { arg: 'asset' },
    // Read per payment (see coveredInterest); without its place in the
    // transaction, any richer statement there covers it.
    when: (_a, tx) =>
      tx.self === undefined || tx.self < 0
        ? !sameTx(tx, ...RICHER_INTEREST, ...ONE_FIGURE_SETTLEMENTS) && !terminalForcedSale(tx)
        : !coveredInterest(tx).has(tx.self),
    legs: [
      {
        party: INTEREST_PAYER,
        direction: 'out',
        kind: 'Interest paid',
        side: 'borrower',
        note: 'May include a late fee: this route does not state it apart.',
      },
      {
        party: { holder: 'lender' },
        direction: 'in',
        kind: 'Interest received',
        side: 'lender',
        lessSellers: true,
        note: 'May include a late fee: this route does not state it apart.',
      },
    ],
  },
  {
    id: 'LoanInterestUndelivered.gross',
    event: 'LoanInterestUndelivered',
    amount: { arg: 'gross' },
    asset: { arg: 'asset' },
    legs: [
      {
        party: { holder: 'lender' },
        direction: 'out',
        kind: 'Interest reversed (arrived short)',
        side: 'lender',
        note: 'Part of an interest row above did not arrive and is still owed on the loan.',
      },
    ],
  },
  // A sale of part of the collateral that leaves the loan open, for a loan
  // with one collateral asset or several. PartSaleSettled states the whole
  // division: principal + interest + late fee + handling fee + keeper bonus =
  // proceeds, the treasury share being part of the interest. The collateral
  // sold is LoanPartiallyLiquidated's (one asset) or BasketLegSold's.
  {
    id: 'PartSaleSettled.principalRepaid',
    event: 'PartSaleSettled',
    amount: { arg: 'principalRepaid' },
    asset: { loan: 'principal' },
    legs: [
      { party: { holder: 'borrower' }, direction: 'out', kind: 'Principal repaid', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Principal returned', side: 'lender' },
    ],
  },
  {
    id: 'PartSaleSettled.interestPaid',
    event: 'PartSaleSettled',
    amount: { sum: ['interestPaid', 'lateFee'] },
    asset: { loan: 'principal' },
    legs: [
      { party: { holder: 'borrower' }, direction: 'out', kind: 'Interest paid', side: 'borrower', note: 'Includes any late fee.' },
      {
        party: { holder: 'lender' },
        direction: 'in',
        kind: 'Interest received',
        side: 'lender',
        fee: { arg: 'treasuryCut' },
        lessSellers: true,
        note: 'Includes any late fee; the fee is the treasury share of the interest and the late fee together.',
      },
    ],
  },
  {
    id: 'PartSaleSettled.saleCosts',
    event: 'PartSaleSettled',
    amount: { sum: ['handlingFee', 'keeperBonus'] },
    asset: { loan: 'principal' },
    legs: [
      {
        party: { holder: 'borrower' },
        direction: 'out',
        kind: 'Sale handling fee and keeper bonus paid',
        side: 'borrower',
      },
    ],
  },
  {
    id: 'PartSaleSettled.keeperBonus',
    event: 'PartSaleSettled',
    amount: { arg: 'keeperBonus' },
    asset: { loan: 'principal' },
    legs: [{ party: { arg: 'keeper' }, direction: 'in', kind: 'Keeper bonus received', side: null }],
  },
  {
    id: 'LoanPartiallyLiquidated.swappedCollateral',
    event: 'LoanPartiallyLiquidated',
    amount: { arg: 'swappedCollateral' },
    asset: { loan: 'collateral' },
    counter: { asset: { loan: 'principal' }, amount: { arg: 'proceeds' } },
    legs: [{ party: { holder: 'borrower' }, direction: 'out', kind: 'Collateral sold', side: 'borrower' }],
  },

  // Seller claims: interest a former lender earned, paid after the sale.
  {
    id: 'SellerInterestPaid.gross',
    event: 'SellerInterestPaid',
    amount: { arg: 'gross' },
    asset: { arg: 'asset' },
    // Not the release, at a sale, of interest the loan already paid and the
    // platform held for the lender: that interest was stated when it was paid.
    when: (_a, tx) => !parkedReleaseAtSale(tx),
    shortDelivery: { net: 'net', received: 'credited' },
    legs: [
      {
        party: { arg: 'seller' },
        direction: 'in',
        kind: 'Seller interest received',
        side: 'lender',
        fee: { diff: { from: 'gross', less: 'net' } },
      },
    ],
  },
  {
    id: 'SellerInterestClaimClosed.paid',
    event: 'SellerInterestClaimClosed',
    // What reached the seller's vault, measured: a token that charges on
    // transfer delivers less than left the recovery.
    amount: { arg: 'credited' },
    asset: { arg: 'asset' },
    legs: [
      {
        party: { arg: 'seller' },
        direction: 'in',
        kind: 'Seller interest received',
        side: 'lender',
        note: 'Paid at the loan’s close, net of the treasury share, in the asset the close recovered, as the seller’s vault received it.',
      },
    ],
  },
  // A close that recovered collateral of several assets pays a seller's part
  // of each asset out of the record borrower's vault.
  {
    id: 'SellerSlicePaid.paid',
    event: 'SellerSlicePaid',
    amount: { arg: 'paid' },
    asset: { arg: 'asset' },
    counter: { asset: { loan: 'principal' } },
    legs: [
      { party: { recordBorrower: true }, direction: 'out', kind: 'Collateral handed over', side: 'borrower' },
      { party: { arg: 'seller' }, direction: 'in', kind: 'Seller interest received', side: 'lender' },
    ],
    shortDelivery: { net: 'paid', received: 'credited' },
  },

  // Forced sales: every figure is stated (ForcedSaleFacet).
  {
    id: 'ForcedSaleSettled.collateralSold',
    event: 'ForcedSaleSettled',
    amount: { arg: 'collateralSold' },
    asset: { loan: 'collateral' },
    counter: { asset: { loan: 'principal' }, amount: { arg: 'proceeds' } },
    legs: [{ party: { holder: 'borrower' }, direction: 'out', kind: 'Collateral sold', side: 'borrower' }],
  },
  {
    id: 'ForcedSaleSettled.saleCosts',
    event: 'ForcedSaleSettled',
    amount: { sum: ['handlingFee', 'keeperBonus'] },
    asset: { loan: 'principal' },
    legs: [
      {
        party: { holder: 'borrower' },
        direction: 'out',
        kind: 'Sale handling fee and keeper bonus paid',
        side: 'borrower',
      },
    ],
  },
  {
    id: 'ForcedSaleSettled.keeperBonus',
    event: 'ForcedSaleSettled',
    amount: { arg: 'keeperBonus' },
    asset: { loan: 'principal' },
    legs: [{ party: { arg: 'keeper' }, direction: 'in', kind: 'Keeper bonus received', side: null }],
  },
  {
    id: 'ForcedSaleSettled.borrowerExtra',
    event: 'ForcedSaleSettled',
    amount: { arg: 'borrowerExtra' },
    asset: { loan: 'principal' },
    legs: [{ party: { holder: 'borrower' }, direction: 'in', kind: 'Extra returned', side: 'borrower' }],
  },
  {
    // The sale states the treasury’s share of the interest it recovered, so
    // the debt it settled is the lender side’s receipt plus that share.
    id: 'ForcedSaleSettled.debtPaid',
    event: 'ForcedSaleSettled',
    amount: { sum: ['lenderPaid', 'treasuryInterest'] },
    asset: { loan: 'principal' },
    when: (a) => Number(a.kind) !== FORCED_SALE_PERIODIC,
    legs: [
      {
        party: { holder: 'borrower' },
        direction: 'out',
        kind: 'Debt settled from sale proceeds',
        side: 'borrower',
      },
    ],
  },
  {
    // Gross, like every other lender receipt: the event states what was held
    // for the lender and the treasury's share of the interest beside it.
    id: 'ForcedSaleSettled.lenderPaid',
    event: 'ForcedSaleSettled',
    amount: { sum: ['lenderPaid', 'treasuryInterest'] },
    asset: { loan: 'principal' },
    when: (a) => Number(a.kind) !== FORCED_SALE_PERIODIC,
    legs: [
      {
        party: { holder: 'lender' },
        direction: 'in',
        kind: 'Liquidation or default proceeds received',
        side: 'lender',
        fee: { arg: 'treasuryInterest' },
        lessSellers: true,
        note: 'One figure for the lender’s share of the sale: principal first, then the interest and late fee it recovered; the fee is the treasury’s share of that interest.',
      },
    ],
  },

  // #3334 — an overdue loan's NFT bought at the Diamond: the buyer's two
  // rows. How the price was split is CollateralSaleProceedsSplit, from the
  // settlement in the same transaction.
  {
    id: 'NftSaleBought.nft',
    event: 'NftSaleBought',
    amount: { arg: 'quantity' },
    asset: { arg: 'collection' },
    counter: { asset: { arg: 'payAsset' }, amount: { arg: 'paid' } },
    legs: [{ party: { arg: 'buyer' }, direction: 'in', kind: 'Collateral bought', side: null }],
  },
  {
    id: 'NftSaleBought.paid',
    event: 'NftSaleBought',
    amount: { arg: 'paid' },
    asset: { arg: 'payAsset' },
    legs: [{ party: { arg: 'buyer' }, direction: 'out', kind: 'Price paid for collateral', side: null }],
  },

  // #3640 — the last sale: a buyer pays from the wallet and takes the whole
  // collateral, one asset or a basket's, each asset its own row.
  {
    id: 'LastSaleBought.lots',
    event: 'LastSaleBought',
    each: ['lotAssets', 'lots'],
    amount: { arg: 'lots' },
    asset: { arg: 'lotAssets' },
    legs: [{ party: { holder: 'borrower' }, direction: 'out', kind: 'Collateral sold', side: 'borrower' }],
  },
  {
    id: 'LastSaleBought.received',
    event: 'LastSaleBought',
    each: ['lotAssets', 'received'],
    amount: { arg: 'received' },
    asset: { arg: 'lotAssets' },
    legs: [{ party: { arg: 'buyer' }, direction: 'in', kind: 'Collateral bought', side: null }],
  },
  {
    id: 'LastSaleBought.paid',
    event: 'LastSaleBought',
    amount: { arg: 'paid' },
    asset: { arg: 'payAsset' },
    legs: [
      {
        party: { arg: 'buyer' },
        direction: 'out',
        kind: 'Price paid for collateral',
        side: null,
        note: 'One price for the loan’s whole collateral.',
      },
    ],
  },
  {
    // The lender side's receipt plus the treasury's share of the interest.
    id: 'LastSaleBought.debtPaid',
    event: 'LastSaleBought',
    amount: { sum: ['lenderPaid', 'treasuryPaid'] },
    asset: { arg: 'payAsset' },
    legs: [{ party: { holder: 'borrower' }, direction: 'out', kind: 'Debt settled from sale proceeds', side: 'borrower' }],
  },
  {
    id: 'LastSaleBought.borrowerHeld',
    event: 'LastSaleBought',
    amount: { arg: 'borrowerHeld' },
    asset: { arg: 'payAsset' },
    legs: [
      {
        party: { holder: 'borrower' },
        direction: 'in',
        kind: 'Extra returned',
        side: 'borrower',
        note: 'What the price left after the debt; it waits for the borrower’s claim.',
      },
    ],
  },
  {
    id: 'LastSaleBought.lenderPaid',
    event: 'LastSaleBought',
    amount: { arg: 'lenderPaid' },
    asset: { arg: 'payAsset' },
    legs: [
      {
        party: { holder: 'lender' },
        direction: 'in',
        kind: 'Liquidation or default proceeds received',
        side: 'lender',
        lessSellers: true,
        note: 'One figure for the lender’s share of the sale: principal first, then the interest and late fee it recovered, less the treasury’s share of that interest.',
      },
    ],
  },
  {
    // Nobody bought: the default of the same transaction hands the whole
    // collateral over, and this event states how much was sent.
    id: 'LastResortInKind.lot',
    event: 'LastResortInKind',
    amount: { arg: 'lot' },
    asset: { arg: 'lotAsset' },
    legs: [
      { party: { holder: 'borrower' }, direction: 'out', kind: 'Collateral handed over', side: 'borrower' },
      {
        party: { holder: 'lender' },
        direction: 'in',
        kind: 'Collateral received instead',
        side: 'lender',
        lessSellers: true,
        // The lot is recorded first, then moved into the stored lender's
        // vault (for the holder): its arrival is the receipt.
        deliveredBy: { outflowClass: OUTFLOW_CLAIM_CUSTODY, to: 'class', moveAfter: true },
      },
    ],
  },

  // #4537 — basket loans. Each leg sold is its own row, in the leg's own
  // asset; the close-out states its division like a forced sale, and a sale of
  // part of the collateral in PartSaleSettled above.
  {
    id: 'BasketLegSold.amountSold',
    event: 'BasketLegSold',
    amount: { arg: 'amountSold' },
    asset: { arg: 'asset' },
    counter: { asset: { loan: 'principal' }, amount: { arg: 'proceeds' } },
    legs: [{ party: { holder: 'borrower' }, direction: 'out', kind: 'Collateral sold', side: 'borrower' }],
  },
  {
    id: 'BasketSaleSettled.saleCosts',
    event: 'BasketSaleSettled',
    amount: { sum: ['handlingFee', 'keeperBonus'] },
    asset: { loan: 'principal' },
    legs: [
      {
        party: { holder: 'borrower' },
        direction: 'out',
        kind: 'Sale handling fee and keeper bonus paid',
        side: 'borrower',
      },
    ],
  },
  {
    id: 'BasketSaleSettled.keeperBonus',
    event: 'BasketSaleSettled',
    amount: { arg: 'keeperBonus' },
    asset: { loan: 'principal' },
    legs: [{ party: { arg: 'keeper' }, direction: 'in', kind: 'Keeper bonus received', side: null }],
  },
  {
    id: 'BasketSaleSettled.borrowerExtra',
    event: 'BasketSaleSettled',
    amount: { arg: 'borrowerExtra' },
    asset: { loan: 'principal' },
    legs: [{ party: { holder: 'borrower' }, direction: 'in', kind: 'Extra returned', side: 'borrower' }],
  },
  {
    // The basket sale states the treasury's cut on the interest it recovered
    // (#4537 C3a), so the debt it settled is the lender side's receipt plus
    // that cut.
    id: 'BasketSaleSettled.debtPaid',
    event: 'BasketSaleSettled',
    amount: { sum: ['lenderPaid', 'treasuryInterest'] },
    asset: { loan: 'principal' },
    when: (a) => Number(a.kind) !== FORCED_SALE_PERIODIC,
    legs: [
      {
        party: { holder: 'borrower' },
        direction: 'out',
        kind: 'Debt settled from sale proceeds',
        side: 'borrower',
      },
    ],
  },
  {
    // Gross, like every other lender receipt: the event states what was held
    // for the lender and the treasury's share of the interest beside it.
    id: 'BasketSaleSettled.lenderPaid',
    event: 'BasketSaleSettled',
    amount: { sum: ['lenderPaid', 'treasuryInterest'] },
    asset: { loan: 'principal' },
    when: (a) => Number(a.kind) !== FORCED_SALE_PERIODIC,
    legs: [
      {
        party: { holder: 'lender' },
        direction: 'in',
        kind: 'Liquidation or default proceeds received',
        side: 'lender',
        fee: { arg: 'treasuryInterest' },
        lessSellers: true,
        note: 'One figure for the lender’s share of the sale: principal first, then the interest and late fee it recovered; the fee is the treasury’s share of that interest.',
      },
    ],
  },
  // #4537 C3b — the holder's own swap-to-repay on a basket loan, full (kind
  // 4, the loan closes) or partial (kind 5, it stays open). The legs sold are
  // BasketLegSold rows; this event states the whole division of the proceeds:
  // principal + interest (late fee included) + extra = proceeds, and the
  // lender's part is principal + interest less the treasury share. Nothing is
  // paid to a wallet: the lender's part and the extra are held in vaults for
  // the two positions.
  {
    id: 'BasketRepaySettled.principalPaid',
    event: 'BasketRepaySettled',
    amount: { arg: 'principalPaid' },
    asset: { loan: 'principal' },
    legs: [
      { party: { holder: 'borrower' }, direction: 'out', kind: 'Principal repaid', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Principal returned', side: 'lender' },
    ],
  },
  {
    id: 'BasketRepaySettled.interestPaid',
    event: 'BasketRepaySettled',
    amount: { arg: 'interestPaid' },
    asset: { loan: 'principal' },
    legs: [
      { party: { holder: 'borrower' }, direction: 'out', kind: 'Interest paid', side: 'borrower', note: 'Includes any late fee.' },
      {
        party: { holder: 'lender' },
        direction: 'in',
        kind: 'Interest received',
        side: 'lender',
        fee: { arg: 'treasuryShare' },
        lessSellers: true,
        note: 'Includes any late fee; the fee is the treasury share of the interest and the late fee together.',
      },
    ],
  },
  {
    id: 'BasketRepaySettled.borrowerSurplus',
    event: 'BasketRepaySettled',
    amount: { arg: 'borrowerSurplus' },
    asset: { loan: 'principal' },
    legs: [
      {
        party: { holder: 'borrower' },
        direction: 'in',
        kind: 'Extra returned',
        side: 'borrower',
        note: 'What the sale brought beyond the principal and interest it paid, held in your vault for the borrower position.',
      },
    ],
  },

  // The discounted liquidation: the liquidator pays the debt for the collateral.
  {
    id: 'LiquidationDiscounted.collateralSeized',
    event: 'LiquidationDiscounted',
    amount: { arg: 'collateralSeized' },
    asset: { loan: 'collateral' },
    counter: { asset: { loan: 'principal' }, amount: { arg: 'totalDebt' } },
    legs: [
      { party: { holder: 'borrower' }, direction: 'out', kind: 'Collateral handed over', side: 'borrower' },
      {
        party: { arg: 'recipient' },
        direction: 'in',
        kind: 'Collateral received (liquidation)',
        side: null,
        // The event states what left the borrower's vault; the recipient's
        // receipt is what the vault move measured arriving.
        deliveredBy: { outflowClass: OUTFLOW_LIQUIDATION_BUYER, to: 'party' },
      },
    ],
  },
  {
    id: 'LiquidationDiscounted.totalDebt',
    event: 'LiquidationDiscounted',
    amount: { arg: 'totalDebt' },
    asset: { loan: 'principal' },
    legs: [
      { party: { arg: 'liquidator' }, direction: 'out', kind: 'Debt paid as liquidator', side: null },
      {
        party: { holder: 'borrower' },
        direction: 'out',
        kind: 'Debt settled by liquidation',
        side: 'borrower',
        note: PROCEEDS_NOTE,
      },
      {
        party: { holder: 'lender' },
        direction: 'in',
        kind: 'Liquidation or default proceeds received',
        side: 'lender',
        lessSellers: true,
        note: `${PROCEEDS_NOTE} The treasury's share of the interest comes out of it and is not stated.`,
      },
    ],
  },
  // The collateral a discounted liquidation leaves (`borrowerSurplus`) never
  // leaves the borrower's own vault, so it is no money row: only the seized
  // part moved.

  // #4537 C4 — a basket closed out in kind. The split is final when it is
  // recorded: each leg's treasury share leaves the borrower side then
  // (measured, or parked for the treasury in the same vault if the token
  // refused it: the share is the borrower side's charge either way), and the
  // borrower's rest is released in place (BasketLegReturned, no row). The
  // lender's side's slices wait under the lien in the borrower's vault and
  // move at the lender position holder's claim, measured.
  //
  // Both moves leave the LOAN RECORD's borrower's vault (`loan.borrower`),
  // which a transfer of the borrower position token does not change: the
  // paying party is that record borrower, never the token's holder at the
  // event (Codex #4824 r6, the BasketRestReleased rule below).
  {
    id: 'BasketTreasuryShareTaken.amount',
    event: 'BasketTreasuryShareTaken',
    amount: { arg: 'amount' },
    asset: { arg: 'asset' },
    legs: [{ party: { recordBorrower: true }, direction: 'out', kind: 'Collateral handed over', side: 'borrower' }],
  },
  {
    id: 'BasketSliceHandedOver.amount',
    event: 'BasketSliceHandedOver',
    amount: { arg: 'amount' },
    asset: { arg: 'asset' },
    counter: { asset: { loan: 'principal' } },
    legs: [
      { party: { recordBorrower: true }, direction: 'out', kind: 'Collateral handed over', side: 'borrower' },
      // The receiving party is the vault the slice went to, named by the
      // event: the lender position holder at the claim.
      { party: { arg: 'to' }, direction: 'in', kind: 'Collateral received instead', side: 'lender' },
    ],
    // What reached the holder's vault is measured (`arrived`).
    shortDelivery: { net: 'amount', received: 'arrived' },
  },

  // #4537 C4 round 2 — a borrower rest held at the close-out because the
  // borrower position's holder was flagged then (BasketRestHeld, no row: it
  // stays in the record borrower's own vault, under the lien) is released at
  // the holder's borrower claim, `claimAsBorrower`. It moves only when the claimer is not the
  // record borrower (the borrower token changed hands after the close-out);
  // otherwise it becomes free in the same vault, which is no money row.
  {
    id: 'BasketRestReleased.amount',
    event: 'BasketRestReleased',
    amount: { arg: 'amount' },
    asset: { arg: 'asset' },
    legs: [
      { party: { recordBorrower: true }, direction: 'out', kind: 'Collateral moved to the position’s new holder', side: 'borrower' },
      { party: { arg: 'to' }, direction: 'in', kind: 'Collateral released to the position’s holder', side: 'borrower' },
    ],
    // What reached the holder's vault is measured (`arrived`).
    shortDelivery: { net: 'amount', received: 'arrived' },
    betweenVaults: { to: 'to' },
  },

  // The fallback: collateral handed over in place of a sale.
  {
    id: 'FallbackCustodyMoved.toLender',
    event: 'FallbackCustodyMoved',
    amount: { arg: 'amount' },
    asset: { arg: 'asset' },
    counter: { asset: { loan: 'principal' } },
    // A plain hand-over: `counterparty` is the stored lender, which is the
    // custody record's owner and not always the token's current holder, so
    // the receiving party is the lender token's holder at this event.
    when: (a) => Number(a.move) === FALLBACK_MOVE.ToLender,
    legs: [
      { party: { holder: 'borrower' }, direction: 'out', kind: 'Collateral handed over', side: 'borrower' },
      {
        party: { holder: 'lender' },
        direction: 'in',
        kind: 'Collateral received instead',
        side: 'lender',
        // Earlier holders' seller claims are paid from this slice, in kind.
        lessSellers: true,
        // The custody record moves first, then the vault move delivers it to
        // the stored lender's vault (for the holder): its arrival is the receipt.
        deliveredBy: { outflowClass: OUTFLOW_CLAIM_CUSTODY, to: { arg: 'counterparty' }, moveAfter: true },
      },
    ],
  },
  // The match moves (MatchToLender, MatchToMatcher) make no row here: the
  // match's money, the fallback collateral it consumed included, is stated
  // once, by InternalMatchExecuted (see internalMatchRules).
  {
    id: 'FallbackCustodyMoved.toTreasury',
    event: 'FallbackCustodyMoved',
    amount: { arg: 'amount' },
    asset: { arg: 'asset' },
    when: (a) => Number(a.move) === FALLBACK_MOVE.ToTreasury,
    legs: [{ party: { holder: 'borrower' }, direction: 'out', kind: 'Collateral handed over', side: 'borrower' }],
  },
  ...internalMatchRules(),

  // A collateral sale through a listing (either listing type).
  {
    id: 'CollateralSaleProceedsSplit.lenderAmount',
    event: 'CollateralSaleProceedsSplit',
    amount: { arg: 'lenderAmount' },
    asset: { arg: 'asset' },
    legs: [
      {
        party: { arg: 'lender' },
        direction: 'in',
        kind: 'Collateral sale proceeds received',
        side: 'lender',
        lessSellers: true,
        note: PROCEEDS_NOTE,
      },
    ],
  },
  {
    id: 'CollateralSaleProceedsSplit.debt',
    event: 'CollateralSaleProceedsSplit',
    amount: { sum: ['lenderAmount', 'treasuryAmount'] },
    asset: { arg: 'asset' },
    legs: [
      {
        party: { arg: 'borrower' },
        direction: 'out',
        kind: 'Debt settled from sale proceeds',
        side: 'borrower',
        fee: { arg: 'treasuryAmount' },
        note: PROCEEDS_NOTE,
      },
    ],
    // A refused treasury share is parked in the borrower's vault and stated
    // as 0 here; the parked share is added back.
    parkedTreasuryShare: { owner: 'borrower', asset: 'asset' },
  },
  {
    id: 'CollateralSaleProceedsSplit.borrowerAmount',
    event: 'CollateralSaleProceedsSplit',
    amount: { arg: 'borrowerAmount' },
    asset: { arg: 'asset' },
    legs: [{ party: { arg: 'borrower' }, direction: 'in', kind: 'Extra returned', side: 'borrower' }],
  },
  {
    id: 'CollateralSaleProceedsSplit.collateral',
    event: 'CollateralSaleProceedsSplit',
    amount: { loan: 'collateralAmount' },
    asset: { loan: 'collateral' },
    counter: { asset: { arg: 'asset' }, amount: { arg: 'proceeds' } },
    legs: [{ party: { arg: 'borrower' }, direction: 'out', kind: 'Collateral sold', side: 'borrower' }],
  },

  // A refinance pays the old loan off (filed under the OLD loan).
  {
    id: 'RefinancePayoffSettled.payoffPaid',
    event: 'RefinancePayoffSettled',
    // The borrower's side is the whole payoff: what reached the old lender
    // and the treasury's cut, which is stated as the row's fee.
    amount: { sum: ['newLenderToOldLender', 'borrowerToOldLender', 'borrowerToTreasury'] },
    asset: { arg: 'asset' },
    legs: [
      {
        party: { holder: 'borrower' },
        direction: 'out',
        kind: 'Loan paid off by refinance',
        side: 'borrower',
        fee: { arg: 'borrowerToTreasury' },
        note: `${PROCEEDS_NOTE} The new loan's principal paid part of it.`,
      },
    ],
  },
  {
    id: 'RefinancePayoffSettled.payoffReceived',
    event: 'RefinancePayoffSettled',
    amount: { sum: ['newLenderToOldLender', 'borrowerToOldLender'] },
    asset: { arg: 'asset' },
    legs: [
      {
        party: { holder: 'lender' },
        direction: 'in',
        kind: 'Loan paid off by refinance',
        side: 'lender',
        lessSellers: true,
        note: PROCEEDS_NOTE,
      },
    ],
  },

  // Swap-to-repay: the collateral sold for the repayment.
  {
    id: 'SwapToRepayExecuted.collateralIn',
    event: 'SwapToRepayExecuted',
    amount: { arg: 'collateralIn' },
    asset: { loan: 'collateral' },
    counter: { asset: { loan: 'principal' }, amount: { arg: 'principalOut' } },
    legs: [{ party: { arg: 'borrower' }, direction: 'out', kind: 'Collateral sold', side: 'borrower' }],
  },
  // #4191 — the loan's whole collateral sold for another asset inside the
  // vault of the wallet the loan record names as borrower; the loan holds
  // what reached the vault from then on. Nothing goes to the lender side or
  // the platform.
  {
    id: 'CollateralSwapped.oldAsset',
    event: 'CollateralSwapped',
    amount: { arg: 'oldAmount' },
    asset: { arg: 'oldAsset' },
    counter: { asset: { arg: 'newAsset' }, amount: { arg: 'newAmount' } },
    legs: [{ party: { arg: 'vaultOwner' }, direction: 'out', kind: 'Collateral sold for new collateral', side: 'borrower' }],
  },
  {
    id: 'CollateralSwapped.newAsset',
    event: 'CollateralSwapped',
    amount: { arg: 'newAmount' },
    asset: { arg: 'newAsset' },
    counter: { asset: { arg: 'oldAsset' }, amount: { arg: 'oldAmount' } },
    legs: [{ party: { arg: 'vaultOwner' }, direction: 'in', kind: 'New collateral bought', side: 'borrower' }],
  },
  // #4210 — the borrower-side holder repaid by selling a token from their own
  // vault. The sale is the holder's: `sold` of the token left their vault,
  // and `received` of the lending asset is what the sale brought. The same
  // transaction's repayment events (naming the holder as payer) state what of
  // it paid the loan; what was left over reached the holder's own vault
  // (`leftover`), which is inside `received` and so is no row of its own.
  {
    id: 'RepaidWithVaultAsset.sold',
    event: 'RepaidWithVaultAsset',
    amount: { arg: 'sold' },
    asset: { arg: 'payAsset' },
    counter: { asset: { arg: 'principalAsset' }, amount: { arg: 'received' } },
    legs: [{ party: { arg: 'holder' }, direction: 'out', kind: 'Vault token sold to repay', side: 'borrower' }],
  },
  {
    id: 'RepaidWithVaultAsset.received',
    event: 'RepaidWithVaultAsset',
    amount: { arg: 'received' },
    asset: { arg: 'principalAsset' },
    counter: { asset: { arg: 'payAsset' }, amount: { arg: 'sold' } },
    legs: [
      {
        party: { arg: 'holder' },
        direction: 'in',
        kind: 'Sale proceeds for repayment',
        side: 'borrower',
        note: 'The repayment rows of the same transaction state what of this paid the loan; the rest was added to your vault.',
      },
    ],
  },
  {
    id: 'SwapToRepayPartialExecuted.collateralIn',
    event: 'SwapToRepayPartialExecuted',
    amount: { arg: 'collateralIn' },
    asset: { loan: 'collateral' },
    counter: { asset: { loan: 'principal' }, amount: { arg: 'principalOut' } },
    legs: [{ party: { arg: 'borrower' }, direction: 'out', kind: 'Collateral sold', side: 'borrower' }],
  },
  // A swap-to-repay's own division, full (the loan closes) or partial:
  // principal + interest (late fee included) + extra = proceeds, and the
  // lender's part is principal + interest less the treasury share. Nothing is
  // paid to a wallet. A basket loan's division is BasketRepaySettled.
  {
    id: 'SwapToRepaySettled.principal',
    event: 'SwapToRepaySettled',
    amount: { arg: 'principal' },
    asset: { loan: 'principal' },
    legs: [
      { party: { holder: 'borrower' }, direction: 'out', kind: 'Principal repaid', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Principal returned', side: 'lender' },
    ],
  },
  {
    id: 'SwapToRepaySettled.interest',
    event: 'SwapToRepaySettled',
    amount: { arg: 'interest' },
    asset: { loan: 'principal' },
    legs: [
      { party: { holder: 'borrower' }, direction: 'out', kind: 'Interest paid', side: 'borrower', note: 'Includes any late fee.' },
      {
        party: { holder: 'lender' },
        direction: 'in',
        kind: 'Interest received',
        side: 'lender',
        fee: { arg: 'treasuryDue' },
        lessSellers: true,
        note: 'Includes any late fee; the fee is the treasury share of the interest and the late fee together.',
      },
    ],
  },
  {
    id: 'SwapToRepaySettled.borrowerSurplus',
    event: 'SwapToRepaySettled',
    amount: { arg: 'borrowerSurplus' },
    asset: { loan: 'principal' },
    legs: [
      {
        party: { holder: 'borrower' },
        direction: 'in',
        kind: 'Extra returned',
        side: 'borrower',
        note: 'What the sale brought beyond the principal and interest it paid, held in a vault for the borrower position.',
      },
    ],
  },
  // A swap-to-repay filled as an order holds what it brought beyond the
  // payoff for the borrower position; its event does not state the payoff, so
  // the amount is a named gap.
  {
    id: 'SwapToRepayIntentFilled.surplus',
    event: 'SwapToRepayIntentFilled',
    amount: { unstated: 'A filled swap-to-repay order does not state what it brought beyond the payoff.' },
    asset: { loan: 'principal' },
    legs: [{ party: { holder: 'borrower' }, direction: 'in', kind: 'Extra returned', side: 'borrower', note: 'There may be none: the events state no figure either way.' }],
  },
  {
    id: 'SwapToRepayIntentFilled.consumed',
    event: 'SwapToRepayIntentFilled',
    amount: { arg: 'consumed' },
    asset: { loan: 'collateral' },
    counter: { asset: { loan: 'principal' }, amount: { arg: 'delivered' } },
    legs: [{ party: { holder: 'borrower' }, direction: 'out', kind: 'Collateral sold', side: 'borrower' }],
  },
  {
    id: 'SwapToRepayIntentFilled.lenderReceipt',
    event: 'SwapToRepayIntentFilled',
    amount: { unstated: 'A filled swap-to-repay order does not state the principal it repaid, or what the lender received beyond its interest.' },
    asset: { loan: 'principal' },
    legs: [
      { party: { holder: 'borrower' }, direction: 'out', kind: 'Principal repaid by collateral swap', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Loan repaid by collateral swap', side: 'lender' },
    ],
  },

  // A position changing hands.
  // The figure is what reached the outgoing lender, measured; the incoming
  // lender's slot paid the whole principal outstanding, which a token with a
  // transfer fee can make larger, and no event states it.
  {
    id: 'InstantTakenOver.principalPaid',
    event: 'InstantTakenOver',
    amount: { arg: 'principalPaid' },
    asset: { loan: 'principal' },
    legs: [{ party: { arg: 'outgoingLender' }, direction: 'in', kind: 'Lender position sold', side: 'lender' }],
  },
  {
    id: 'InstantTakenOver.buyerPaid',
    event: 'InstantTakenOver',
    amount: { unstated: 'A takeover states what the outgoing lender received, not what the incoming lender paid.' },
    asset: { loan: 'principal' },
    legs: [{ party: { arg: 'incomingLender' }, direction: 'out', kind: 'Lender position bought', side: 'lender' }],
  },
  // A lender position sold to a buying slot at its price (#3667 Part B). The
  // figure is what reached the seller's vault, measured; the buyer's slot paid
  // the price, which a token with a transfer fee can make larger, and the
  // event does not state it. The seller's earned interest is paid later, and
  // stated then, by SellerInterestPaid.
  {
    id: 'LoanSoldToSlot.pricePaid',
    event: 'LoanSoldToSlot',
    amount: { arg: 'pricePaid' },
    asset: { loan: 'principal' },
    legs: [{ party: { arg: 'seller' }, direction: 'in', kind: 'Lender position sold', side: 'lender' }],
  },
  {
    id: 'LoanSoldToSlot.buyerPaid',
    event: 'LoanSoldToSlot',
    amount: { unstated: 'A sale to a buying slot states what the seller received, not what the buyer paid.' },
    asset: { loan: 'principal' },
    legs: [{ party: { arg: 'buyer' }, direction: 'out', kind: 'Lender position bought', side: 'lender' }],
  },

  // An advance against a lender position (#3760). The slot owner's lending
  // balance pays the whole advance: the initiation fee to the treasury and
  // the rest to the position holder's vault, measured there. The holder's row
  // is gross, with the fee as its fee cell, like every other receipt.
  {
    id: 'AdvanceTaken.amount',
    event: 'AdvanceTaken',
    amount: { arg: 'amount' },
    asset: { arg: 'asset' },
    legs: [
      { party: { arg: 'slotOwner' }, direction: 'out', kind: 'Advance lent', side: null },
      { party: { arg: 'holder' }, direction: 'in', kind: 'Advance received', side: 'lender', fee: { arg: 'fee' } },
    ],
    shortDelivery: { net: { diff: { from: 'amount', less: 'fee' } }, received: 'received' },
  },
  // While an advance is open, a payment that reaches the lender position pays
  // the advance first. The payment's own row states all of it as the
  // holder's receipt; the advance's part is set aside for the slot owner, so
  // it leaves the holder's holdings here. It reaches the slot owner's vault
  // later, stated by AdvancePaidOut.
  {
    id: 'AdvancePaidFromPosition.part',
    event: 'AdvancePaidFromPosition',
    amount: { sum: ['interestPart', 'principalPart'] },
    asset: { arg: 'asset' },
    legs: [
      {
        party: { holder: 'lender' },
        direction: 'out',
        kind: 'Advance repaid from a loan payment',
        side: 'lender',
      },
    ],
  },
  // The in-kind end of a loan with an advance open: the collateral handed to
  // the lender side is stated in full as the holder's receipt; the part worth
  // what the advance is owed is set aside for the slot owner.
  {
    id: 'AdvanceInKindSplit.toAdvance',
    event: 'AdvanceInKindSplit',
    amount: { arg: 'toAdvance' },
    asset: { arg: 'collateralAsset' },
    legs: [{ party: { holder: 'lender' }, direction: 'out', kind: 'Advance repaid in collateral', side: 'lender' }],
  },
  // The holder repays from their own vault. Where the slot owner is flagged
  // the payment is set aside in the holder's vault instead, and that set-aside
  // is stated by the AdvancePaidFromPosition of the same transaction.
  {
    id: 'AdvanceRepaidByHolder.paid',
    event: 'AdvanceRepaidByHolder',
    amount: { arg: 'paid' },
    asset: { arg: 'asset' },
    when: (_a, tx) => !sameTx(tx, 'AdvancePaidFromPosition'),
    legs: [{ party: { arg: 'holder' }, direction: 'out', kind: 'Advance repaid', side: 'lender' }],
  },
  // What was set aside for the advance reaches the slot owner's vault, less
  // the treasury's share of the interest in it, measured on arrival. The
  // payer's side was stated when the money was set aside or repaid.
  {
    id: 'AdvancePaidOut.setAside',
    event: 'AdvancePaidOut',
    amount: { arg: 'setAside' },
    asset: { arg: 'asset' },
    legs: [
      {
        party: { arg: 'slotOwner' },
        direction: 'in',
        kind: 'Advance repayment received',
        side: null,
        fee: { arg: 'treasuryCut' },
      },
    ],
    shortDelivery: { net: { diff: { from: 'setAside', less: 'treasuryCut' } }, received: 'delivered' },
  },

  {
    id: 'LoanObligationTransferred.shortfallPaid',
    event: 'LoanObligationTransferred',
    amount: { arg: 'shortfallPaid' },
    asset: { loan: 'principal' },
    // The event's figure is the accrued interest plus the shortfall; the
    // interest is stated by the same transaction's LoanInterestPaid.
    lessOwnInterest: true,
    legs: [
      { party: { arg: 'originalBorrower' }, direction: 'out', kind: 'Handover shortfall paid', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Handover shortfall received', side: 'lender' },
    ],
  },

  {
    id: 'LoanObligationTransferred.rent',
    event: 'LoanObligationTransferred',
    // A rental handover pays the rent accrued so far, and any shortfall of a
    // shorter replacement term, from the exiting renter's prepay; no event
    // states it.
    amount: { unstated: 'A rental handover states no rent paid. There may be none.' },
    asset: { loan: 'prepay' },
    rentalOnly: true,
    legs: [
      // The rent comes from the exiting borrower's vault (its prepay): the
      // loan record's borrower before this handover. The handover may be run
      // by a keeper, so the event's caller is not the payer.
      { party: { recordBorrower: true }, direction: 'out', kind: 'Rental fee paid', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Rental fee received', side: 'lender' },
    ],
  },

  // A lender position sold for its price, listed or straight into an offer.
  // The buyer pays the whole price; the part the seller owes the buyer, for
  // the interest rate the buyer had asked, goes straight back to the buyer's
  // own vault, held on the loan.
  {
    id: 'LenderSalePaymentDivided.price',
    event: 'LenderSalePaymentDivided',
    amount: { arg: 'price' },
    asset: { arg: 'asset' },
    legs: [
      { party: { arg: 'buyer' }, direction: 'out', kind: 'Lender position bought', side: 'lender' },
      { party: { arg: 'seller' }, direction: 'in', kind: 'Lender position sold', side: 'lender' },
    ],
  },
  {
    id: 'LenderSalePaymentDivided.toBuyer',
    event: 'LenderSalePaymentDivided',
    amount: { arg: 'toBuyer' },
    asset: { arg: 'asset' },
    legs: [
      { party: { arg: 'seller' }, direction: 'out', kind: 'Sale shortfall paid', side: 'lender' },
      { party: { arg: 'buyer' }, direction: 'in', kind: 'Sale shortfall received', side: 'lender' },
    ],
  },
  {
    id: 'PrepayListingMatched.offerValue',
    event: 'PrepayListingMatched',
    amount: { arg: 'offerValue' },
    asset: { arg: 'paymentToken' },
    counter: { asset: { loan: 'collateral' }, amount: { loan: 'collateralAmount' } },
    legs: [
      {
        party: { arg: 'bidder' },
        direction: 'out',
        kind: 'Collateral bought',
        side: null,
        fee: { arg: 'bidderFeeTotal' },
        note: 'Includes the marketplace fees, stated in the fee cell.',
      },
    ],
  },

  {
    // The listing sells the whole collateral token to the bidder.
    id: 'PrepayListingMatched.collateral',
    event: 'PrepayListingMatched',
    amount: { loan: 'collateralAmount' },
    asset: { loan: 'collateral' },
    legs: [{ party: { arg: 'bidder' }, direction: 'in', kind: 'Collateral received', side: null }],
  },

  // A rental's daily fee, from the renter's prepaid amount, in the vault of
  // the loan record's borrower (a transfer of the borrower token alone does
  // not move it).
  {
    id: 'AutoDailyDeducted.dayFeeDeducted',
    event: 'AutoDailyDeducted',
    amount: { arg: 'dayFeeDeducted' },
    asset: { loan: 'prepay' },
    legs: [
      { party: { recordBorrower: true }, direction: 'out', kind: 'Rental fee paid', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Rental fee received', side: 'lender' },
    ],
  },

  // A rental's rent and late fee at repayment or a direct close. A rental's
  // close states no LoanSettlementBreakdown (that is the ERC-20 close's), so
  // these are the only statement of what left the renter's prepaid amount.
  // The treasury's share is not stated, so the lender's fee cell is empty
  // with its reason.
  {
    id: 'LoanRepaid.rent',
    event: 'LoanRepaid',
    amount: { arg: 'interestPaid' },
    asset: { loan: 'prepay' },
    rentalOnly: true,
    when: (_a, tx) => !sameTx(tx, 'LoanSettlementBreakdown'),
    legs: [
      { party: { recordBorrower: true }, direction: 'out', kind: 'Rental fee paid', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Rental fee received', side: 'lender' },
    ],
  },
  {
    id: 'LoanRepaid.lateFee',
    event: 'LoanRepaid',
    amount: { arg: 'lateFeePaid' },
    asset: { loan: 'prepay' },
    rentalOnly: true,
    when: (_a, tx) => !sameTx(tx, 'LoanSettlementBreakdown'),
    legs: [
      { party: { recordBorrower: true }, direction: 'out', kind: 'Late fee paid', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Late fee received', side: 'lender' },
    ],
  },
  {
    id: 'LoanPreclosedDirect.rent',
    event: 'LoanPreclosedDirect',
    amount: { arg: 'interestPaid' },
    asset: { loan: 'prepay' },
    rentalOnly: true,
    when: (_a, tx) => !sameTx(tx, 'LoanSettlementBreakdown'),
    legs: [
      { party: { recordBorrower: true }, direction: 'out', kind: 'Rental fee paid', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Rental fee received', side: 'lender' },
    ],
  },

  {
    id: 'LoanPreclosedDirect.lateFee',
    event: 'LoanPreclosedDirect',
    // A rental closed in its grace window also pays a late fee from the
    // buffer, which the event's figure leaves out.
    amount: { unstated: 'A rental close states the rent, not a late fee paid in the grace window. There may be none.' },
    asset: { loan: 'prepay' },
    rentalOnly: true,
    when: (_a, tx) => !sameTx(tx, 'LoanSettlementBreakdown'),
    legs: [
      { party: { recordBorrower: true }, direction: 'out', kind: 'Late fee paid', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Late fee received', side: 'lender' },
    ],
  },

  // A default that settles with no sale and no fallback: the collateral is
  // handed to the lender side in kind (an ERC-20 loan), or the renter's
  // prepaid rent is kept (a rental). No event of this route states the
  // amount, so both are named gaps.
  {
    id: 'LoanDefaulted.inKind',
    event: 'LoanDefaulted',
    amount: { unstated: 'A default that hands the collateral over does not state how much was handed over.' },
    asset: { loan: 'collateral' },
    erc20Only: true,
    when: (_a, tx) => !sameTx(tx, 'ForcedSaleSettled', 'LoanFallbackPending', 'FallbackCustodyMoved', 'InternalMatchExecuted', 'LastResortInKind'),
    legs: [
      { party: { holder: 'borrower' }, direction: 'out', kind: 'Collateral handed over', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Collateral received instead', side: 'lender' },
    ],
  },
  {
    id: 'LoanDefaulted.rental',
    event: 'LoanDefaulted',
    amount: { unstated: 'A rental’s default does not state the prepaid rent and buffer it kept.' },
    asset: { loan: 'prepay' },
    rentalOnly: true,
    legs: [
      { party: { recordBorrower: true }, direction: 'out', kind: 'Rental fee paid', side: 'borrower', note: 'The prepaid rent and its buffer are kept at a default.' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Rental fee received', side: 'lender' },
    ],
  },

  // A rental's partial repayment: the event states the days paid, not the rent.
  {
    id: 'PartialRepaid.rent',
    event: 'PartialRepaid',
    amount: { unstated: 'A rental’s partial repayment states the days paid, not the rent.' },
    asset: { loan: 'prepay' },
    rentalOnly: true,
    legs: [
      { party: { recordBorrower: true }, direction: 'out', kind: 'Rental fee paid', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Rental fee received', side: 'lender' },
    ],
  },

  // An offset's completion returns the old lender's principal, with any
  // shortfall; its interest is stated by LoanInterestPaid, and no event
  // states the rest.
  {
    id: 'OffsetCompleted.principal',
    event: 'OffsetCompleted',
    amount: { unstated: 'An offset’s completion does not state the principal it paid.' },
    asset: { loan: 'principal' },
    erc20Only: true,
    // The payoff's own breakdown states it, with the interest and late fee.
    when: (_a, tx) => !sameTx(tx, 'LoanSettlementBreakdown'),
    legs: [
      { party: { arg: 'borrower' }, direction: 'out', kind: 'Principal repaid', side: 'borrower' },
      { party: { holder: 'lender' }, direction: 'in', kind: 'Principal returned', side: 'lender' },
    ],
  },


  // A collateral listing made with an offer that sold before the offer was
  // taken: the proceeds reach the offer maker's vault, and no loan exists.
  {
    id: 'OfferSaleProceedsCredited.amount',
    event: 'OfferSaleProceedsCredited',
    amount: { arg: 'amount' },
    asset: { arg: 'principalAsset' },
    legs: [{ party: { arg: 'borrower' }, direction: 'in', kind: 'Collateral sale proceeds received', side: 'borrower' }],
  },
  {
    // The collateral that left the offer maker's vault for that sale. No
    // loan exists, so no loan opening names it, and the sale's events do not.
    id: 'OfferSaleProceedsCredited.collateral',
    event: 'OfferSaleProceedsCredited',
    amount: { unstated: 'A sale made before the offer was taken does not state the collateral it sold.' },
    asset: { unstated: 'A sale made before the offer was taken does not state the collateral it sold.' },
    counter: { asset: { arg: 'principalAsset' }, amount: { arg: 'amount' } },
    legs: [{ party: { arg: 'borrower' }, direction: 'out', kind: 'Collateral sold', side: 'borrower' }],
  },

  // Fees.
  {
    id: 'ExtensionFeeCharged.fee',
    event: 'ExtensionFeeCharged',
    amount: { arg: 'fee' },
    asset: { arg: 'asset' },
    legs: [{ party: { arg: 'payer' }, direction: 'out', kind: 'Extension fee paid', side: 'borrower' }],
  },
  // The Full tariff an accept charges each opted-in side in VPFI, paid by
  // that side's position holder as the loan opens. The stamp names no party,
  // so each leg takes the holder the same transaction's LoanInitiated names.
  {
    id: 'FeeEntitlementStamped.borrowerTariff',
    event: 'FeeEntitlementStamped',
    amount: { arg: 'borrowerTariffPaid' },
    asset: 'vpfi',
    legs: [
      {
        party: { namedBy: [{ event: 'LoanInitiated', arg: 'borrowerHolder' }], holder: 'borrower' },
        direction: 'out',
        kind: 'Fee tariff paid in VPFI',
        side: 'borrower',
      },
    ],
  },
  {
    id: 'FeeEntitlementStamped.lenderTariff',
    event: 'FeeEntitlementStamped',
    amount: { arg: 'lenderTariffPaid' },
    asset: 'vpfi',
    legs: [
      {
        party: { namedBy: [{ event: 'LoanInitiated', arg: 'lenderHolder' }], holder: 'lender' },
        direction: 'out',
        kind: 'Fee tariff paid in VPFI',
        side: 'lender',
      },
    ],
  },
  {
    id: 'NotificationFeeBilled.vpfiAmount',
    event: 'NotificationFeeBilled',
    amount: { arg: 'vpfiAmount' },
    asset: 'vpfi',
    legs: [{ party: { arg: 'payer' }, direction: 'out', kind: 'Notification fee paid', side: null }],
  },
  {
    id: 'MatcherSliceSettled.amount',
    event: 'MatcherSliceSettled',
    // #4226 — the matcher's slice of the opening fee charged, as paid; a
    // slice that could not be delivered stayed in the remainder.
    amount: { arg: 'amount' },
    asset: { arg: 'asset' },
    when: (a) => a.delivered === true || a.delivered === 'true',
    legs: [{ party: { arg: 'matcher' }, direction: 'in', kind: 'Matcher fee received', side: null }],
  },
  {
    id: 'IntegratorShareSettled.amount',
    event: 'IntegratorShareSettled',
    amount: { arg: 'amount' },
    asset: { arg: 'asset' },
    when: (a) => a.delivered === true || a.delivered === 'true',
    legs: [{ party: { integratorPayout: 'integrator' }, direction: 'in', kind: 'Integrator share received', side: null }],
  },
  {
    id: 'ReferralShareSettled.share',
    event: 'ReferralShareSettled',
    amount: { arg: 'share' },
    asset: { arg: 'asset' },
    when: (a) => Number(a.outcome) === REFERRAL_PAID,
    legs: [{ party: { arg: 'inviter' }, direction: 'in', kind: 'Referral share received', side: null }],
  },

  // Money a wallet's vault sent to a DIFFERENT wallet at the owner's or the
  // account's recovery instruction: one VaultOutflow per asset, stating what
  // left the vault and what arrived (a token charging on transfer makes them
  // differ). A move between a wallet and its own vault is not a row.
  {
    id: 'VaultOutflow.sent',
    event: 'VaultOutflow',
    amount: { arg: 'amount' },
    asset: { arg: 'asset' },
    when: (a) => outflowToAnotherWallet(a),
    legs: [{ party: { arg: 'owner' }, direction: 'out', kind: 'Sent from the vault to another wallet', side: null }],
  },
  {
    id: 'VaultOutflow.received',
    event: 'VaultOutflow',
    amount: { arg: 'delivered' },
    asset: { arg: 'asset' },
    // A redirected payment's receipt is the PaymentCreditedToVault row below.
    when: (a, tx) => outflowToAnotherWallet(a) && (tx.self === undefined || creditOfOutflow(tx, tx.self) < 0),
    legs: [{ party: { arg: 'to' }, direction: 'in', kind: 'Received from another wallet’s vault', side: null }],
  },
  {
    id: 'PaymentCreditedToVault.fromAnotherWallet',
    event: 'PaymentCreditedToVault',
    amount: { arg: 'received' },
    asset: { arg: 'asset' },
    // Only a credit of a move stated by VaultOutflow.sent: a loan payout
    // credited the same way is already stated by its settlement.
    when: (_a, tx) => {
      if (tx.self === undefined || tx.self < 0) return false;
      const j = outflowOfCredit(tx, tx.self);
      return j >= 0 && outflowToAnotherWallet(tx.events[j]!.args);
    },
    legs: [{ party: { arg: 'account' }, direction: 'in', kind: 'Received from another wallet’s vault', side: null }],
  },
  // An offer's set-aside amount follows the offer's position token: when the
  // token has a holder other than the offer's creator, a return (or the
  // holder collecting what was held for it) moves the amount from the
  // creator's vault into the holder's. The move states what left and what
  // arrived; the offer event after it names the holder.
  {
    id: 'VaultOutflow.offerEscrowSent',
    event: 'VaultOutflow',
    amount: { arg: 'amount' },
    asset: { arg: 'asset' },
    when: (a, tx) => offerEscrowToAnotherWallet(a, tx),
    legs: [{ party: { arg: 'owner' }, direction: 'out', kind: 'Offer’s set-aside amount sent to its token’s holder', side: null }],
  },
  {
    id: 'VaultOutflow.offerEscrowReceived',
    event: 'VaultOutflow',
    amount: { arg: 'delivered' },
    asset: { arg: 'asset' },
    when: (a, tx) => offerEscrowToAnotherWallet(a, tx),
    legs: [
      {
        party: { namedBy: OFFER_REFUND_PAID.map((event) => ({ event, arg: 'holder' })), following: true },
        direction: 'in',
        kind: 'Offer’s set-aside amount received as its token’s holder',
        side: null,
      },
    ],
  },
  // A position token that changed hands takes its backing with it: the
  // previous holder's vault sends it to the new holder's. The event states
  // what the new holder's vault received.
  {
    id: 'CollateralConsolidated.borrowerSide',
    event: 'CollateralConsolidated',
    amount: { arg: 'amount' },
    asset: { arg: 'asset' },
    when: (a) => !(a.isLenderSide === true || a.isLenderSide === 'true'),
    legs: [
      {
        party: { arg: 'from' },
        direction: 'out',
        kind: 'Collateral moved to the position’s new holder',
        side: 'borrower',
        note: CONSOLIDATION_NOTE + ' Any extra held for the borrower moved with it and is not stated by this event.',
      },
      {
        party: { arg: 'to' },
        direction: 'in',
        kind: 'Collateral received with the position',
        side: 'borrower',
        note: CONSOLIDATION_NOTE + ' Any extra held for the borrower moved with it and is not stated by this event.',
      },
    ],
  },
  {
    id: 'CollateralConsolidated.lenderSide',
    event: 'CollateralConsolidated',
    amount: { arg: 'amount' },
    asset: { arg: 'asset' },
    when: (a) => a.isLenderSide === true || a.isLenderSide === 'true',
    legs: [
      { party: { arg: 'from' }, direction: 'out', kind: 'Held funds moved to the position’s new holder', side: 'lender', note: CONSOLIDATION_NOTE },
      { party: { arg: 'to' }, direction: 'in', kind: 'Held funds received with the position', side: 'lender', note: CONSOLIDATION_NOTE },
    ],
  },
  // #4537 part B — a basket loan's legs move between vaults one leg at a
  // time, each measured (`asked` left, `arrived` reached the vault), always
  // from the stored borrower's vault to the borrower position's current
  // holder's, on an open loan (`OutflowReason.CONSOLIDATION`): the legs
  // follow the position, still under the loan's lien. (What is left after a
  // close goes through the in-kind close-out's own events.) A move into the
  // same vault emits nothing, so every event is a move between two wallets.
  // The vault it left is charged what was sent; the vault it reached is
  // credited what arrived, measured (Codex #4837 r2), with a short arrival
  // said beside it.
  {
    id: 'BasketLegMoved.asked',
    event: 'BasketLegMoved',
    amount: { arg: 'asked' },
    asset: { arg: 'asset' },
    legs: [
      { party: { arg: 'from' }, direction: 'out', kind: 'Collateral moved to the position’s new holder', side: 'borrower' },
    ],
  },
  {
    id: 'BasketLegMoved.arrived',
    event: 'BasketLegMoved',
    amount: { arg: 'arrived' },
    asset: { arg: 'asset' },
    legs: [
      { party: { arg: 'to' }, direction: 'in', kind: 'Collateral received with the position', side: 'borrower' },
    ],
    shortDelivery: { net: 'asked', received: 'arrived' },
  },
  {
    id: 'PerkPurchased.vpfiSpent',
    event: 'PerkPurchased',
    amount: { arg: 'vpfiSpent' },
    asset: 'vpfi',
    legs: [{ party: { arg: 'buyer' }, direction: 'out', kind: 'Perk paid in VPFI', side: null }],
  },

  // Rewards that reached the wallet or its vault.
  {
    id: 'InteractionRewardsClaimed.amount',
    event: 'InteractionRewardsClaimed',
    amount: { arg: 'amount' },
    asset: 'vpfi',
    legs: [{ party: { arg: 'user' }, direction: 'in', kind: 'Reward received', side: null }],
  },
  {
    id: 'StagingDelivered.amount',
    event: 'StagingDelivered',
    amount: { arg: 'amount' },
    asset: 'vpfi',
    when: (a) => Number(a.venue) !== REWARD_SANCTIONS_HELD,
    legs: [{ party: { arg: 'user' }, direction: 'in', kind: 'Reward received', side: null }],
  },
  {
    id: 'KeeperRewardPaid.vpfiPaid',
    event: 'KeeperRewardPaid',
    amount: { arg: 'vpfiPaid' },
    asset: 'vpfi',
    legs: [{ party: { arg: 'keeper' }, direction: 'in', kind: 'Keeper reward received', side: null }],
  },
  {
    // The lent amount leaves the lender's vault and comes back to it in the
    // same transaction, so only the fee the owner keeps is a row. The
    // platform's part (0 by default) arrives and leaves inside the same call
    // and is never the lender's.
    id: 'FlashLoanSource.lenderPart',
    event: 'FlashLoanSource',
    amount: { arg: 'lenderPart' },
    asset: { arg: 'asset' },
    legs: [{ party: { arg: 'lender' }, direction: 'in', kind: 'Flash loan fee received', side: null }],
  },
];

/**
 * Events that feed no row, each with its reason. The coverage test requires
 * every event filed under a loan, and every event tagged as a loan, claim or
 * reward-claim mutation, to be here or in ROW_RULES.
 */
export const LEFT_OUT: Readonly<Record<string, string>> = {
  // Flash loans.
  FlashLoan: 'The amount leaves and returns within one transaction; each lender’s fee is stated by its FlashLoanSource row.',
  FlashConsentSet: 'A lender’s consent setting; moves nothing.',
  // Opening and terms.
  LoanInitiatedDetails: 'The loan’s terms; the statement reads them for the per-loan view and the assets, and the amount is LoanInitiated’s.',
  BasketLegsOpened: 'A basket loan’s collateral legs, stated at opening; the legs stay in the borrower’s vault under the loan’s lien and move nothing, as a single loan’s collateral has no opening row. The indexer records them in collateral_legs.',
  OfferAccepted: 'Opens the loan whose LoanInitiated states the amounts.',
  SignedOfferFilled: 'Opens the loan whose LoanInitiated states the amounts.',
  SignedOfferMatched: 'Opens the loan whose LoanInitiated states the amounts.',
  OfferMatched: 'Opens the loan whose LoanInitiated states the amounts; its matcher figure is an estimate from the list fee, and the slice paid is MatcherSliceSettled’s.',
  SignedCollectionOfferFilled: 'Opens the loan whose LoanInitiated states the amounts.',
  CollectionOfferFilled: 'Opens the loan whose LoanInitiated states the amounts.',
  IntentMatched: 'Opens the loan whose LoanInitiated states the amounts.',
  IntentPriorityFill: 'Opens the loan whose LoanInitiated states the amounts.',
  InstantLoanOpened: 'Opens the loan whose LoanInitiated states the amounts.',
  LoanTermFromDueBy: 'Records the term worked out from the offer’s due-by date; the amounts are LoanInitiated’s.',
  FeeEntitlementRepriced: 'Records which fee tariff applies; moves nothing.',
  LenderEntryStamped: 'Records a discount tier; moves nothing.',
  TierExclusionUpdated: 'Records a discount tier input; moves nothing.',
  // Status and lifecycle.
  LoanStatusChanged: 'A status change; the amounts are stated by the settlement events of the same transaction.',
  LoanSettled: 'A status change; moves nothing.',
  LoanFallbackPending: 'A status change; the collateral moves are stated by FallbackCustodyMoved.',
  LiquidationFallback: 'A status change; the collateral moves are stated by FallbackCustodyMoved.',
  LiquidationFallbackSplit: 'A status change; the collateral moves are stated by FallbackCustodyMoved.',
  FallbackEndScheduled: 'A date recorded; moves nothing.',
  FallbackFinishedInKind: 'A summary of the split it applied; each part’s move is stated by FallbackCustodyMoved in the same transaction.',
  LoanCuredFromFallback: 'The collateral stays in the borrower’s own vault.',
  HFLiquidationTriggered: 'The sale’s figures are stated by ForcedSaleSettled in the same transaction.',
  // #4537 — basket loans.
  BasketLiquidated: 'The sale’s figures are stated by BasketLegSold and BasketSaleSettled in the same transaction.',
  LastSaleStarted: 'Opens the last sale of the loan’s collateral; nothing moves until a buyer pays, which LastSaleBought states.',
  NftSaleStarted: 'Opens the sale of the loan’s NFT collateral; nothing moves until a buyer pays, which NftSaleBought or the filled listing states.',
  NftSaleOrderNotPosted: 'No marketplace order was made for a started sale; moves nothing.',
  BuyerPaymentReceived: 'The buyer’s payment for a loan’s collateral, stated by the purchase in the same transaction (LiquidationDiscounted, LastSaleBought or NftSaleBought).',
  SafetyStepRun: 'A wallet’s own signed step was sent; the repayment, top-up or claim it ran states its amounts in its own events of the same transaction.',
  SafetyPayoutStepRun: 'A wallet’s own signed co-signature or cancel of a waiting payout was sent; what the payout moved is stated by its own events.',
  SafetyStepNonceCancelled: 'A signed step was withdrawn; moves nothing.',
  ReleasedLotReturned: 'An NFT lot of an ended listing came from its locker back to its owner’s own vault; nothing changed hands.',
  BasketDefaulted: 'The sale’s figures are stated by BasketLegSold and BasketSaleSettled in the same transaction.',
  BasketReduced: 'The reduce’s figures are stated by BasketLegSold and PartSaleSettled in the same transaction.',
  BasketInKindSplit: 'A summary of the in-kind split; each leg’s part is BasketLegSplit’s, and the moves are stated by BasketTreasuryShareTaken and BasketSliceHandedOver.',
  BasketLegSplit: 'One leg’s part of the in-kind split, recorded; the treasury share is stated by BasketTreasuryShareTaken, the lender’s slice by BasketSliceHandedOver when it moves, and the borrower’s rest stays in the borrower’s own vault (BasketLegReturned).',
  BasketSliceKept: 'A lender slice whose token refused the hand-over; it stays in the borrower’s vault under the lien, owed to the lender’s side, and is stated when it moves.',
  BasketRestHeld: 'A borrower rest held at the in-kind split because the borrower position’s holder was flagged; it stays in the borrower’s own vault under the lien, and is stated by BasketRestReleased when it is claimed.',
  BasketLegReturned: 'What was left of a leg is released from the lien in the borrower’s own vault: both sides are consolidated to their current holders before the sale, so it moves between no wallets.',
  BasketLegsStamped: 'Each leg’s tier and line at opening; moves nothing.',
  BasketPeriodicInterestSettled: 'A period checkpoint; the sale’s figures are stated by BasketLegSold and BasketSaleSettled, and the interest by InterestPaymentBooked, in the same transaction.',
  PeriodicInterestAutoLiquidated: 'The sale’s figures are stated by ForcedSaleSettled and InterestPaymentBooked in the same transaction.',
  PeriodicInterestSettled: 'A period checkpoint; the payments were stated when they were made.',
  RepayPartialPeriodAdvanced: 'A period checkpoint; moves nothing.',
  ForcedSaleFallbackDeferred: 'A sale that did not happen; moves nothing.',
  OwedAtDefaultRecorded: 'What the loan owed at default, not a payment; the per-loan view shows it.',
  InternalMatchLegSettled:
    'One leg of a match restated with its fee reason; the debt cleared and the matcher fee it names are stated by InternalMatchExecuted, which carries the same figures.',
  OwedAtInternalMatchRecorded: 'A closed loan’s running total of its match steps; each step is stated by InternalMatchExecuted.',
  FallbackShortfallAtInternalMatch: 'What a match left unpaid, not a payment; each step is stated by InternalMatchExecuted.',
  LoanTermsChanged: 'New terms; the interest, late fee and initiation fee paid for them are stated by their own events in the same transaction.',
  LoanChangeAgreed: 'One side’s agreement to new terms; moves nothing until the change is made.',
  LoanChangeWithdrawn: 'An agreement taken back; moves nothing.',
  ExtendChargeDrawn: 'Where an extension fee came from inside the holder’s own vault; the fee is ExtensionFeeCharged.',
  LoanRefinanced: 'The old loan’s close; the payoff is stated by RefinancePayoffSettled.',
  RefinancePayoffPulled: 'The wallet’s share of a payoff stated in full by RefinancePayoffSettled.',
  OffsetOfferCreated: 'An offer; moves nothing until accepted.',
  LoanSaleOfferLinked: 'A listing; moves nothing.',
  LoanSaleListingTornDown: 'A listing removed; moves nothing.',
  ParallelSaleReleaseConsolidationDeferred: 'A deferred step; moves nothing.',
  // Claims and held amounts: the amount was shown at its settlement.
  LenderFundsClaimed: 'A claim moves an amount already shown at the settlement that owed it.',
  BorrowerFundsClaimed: 'A claim moves the borrower’s own collateral or an amount already shown at its settlement.',
  BorrowerSurplusClaimed: 'A claim moves an amount already shown at the settlement that owed it.',
  HeldForLenderClaimed: 'A claim moves an amount already shown at the payment that owed it.',
  ClaimRunConsentSet: 'A holder’s consent to collections run by others; moves nothing.',
  ClaimRunFor: 'Names who ran a holder’s collection; the claim moves an amount already shown at the settlement that owed it, and its own claim event states it.',
  GraceSaleOrderPosted: 'A grace-period sale order posted; the collateral stays in the borrower’s vault until a fill, whose settlement events state the amounts.',
  GraceSaleOrderEnded: 'A grace-period sale order ended; moves nothing, and the step or fill that ended it states its own amounts.',
  LenderPaymentHeld: 'Where a payment already shown as received waits for the holder.',
  BorrowerHeldExtraPaid: 'Pays an extra already shown at the sale that produced it.',
  SellerInterestClaimRecorded: 'Interest earned and not yet paid; the per-loan view shows it, and it is a row when paid.',
  SellerInterestWithdrawn: 'A seller moving what already reached their own vault.',
  SettlementLegParked: 'A leg waiting in the payer’s own vault; the payment is stated by its settlement.',
  SettlementLegReleased: 'The parked leg of a settlement already stated.',
  // #3268 / #3396 — the lender-leg seam: one record per leg of a payment its
  // own settlement, repayment or interest event already states.
  LenderLegPaid: 'One record per lender leg of a payment its own event already states; counting it would state the payment twice.',
  HeldLegParked: 'An open-loan lender payment waiting in the payer’s own vault; the payment is stated by the event that made it.',
  HeldLegReleased: 'The parked lender payment of a payment already stated.',
  SanctionedProceedsLocked: 'Where a payout already stated waits; its loan id can also be an offer id.',
  // Standing instructions and reserves inside the holder's own vault.
  BorrowingReserveFunded: 'Money placed from the holder’s wallet into its own vault and set aside there.',
  BorrowingReserveWithdrawn: 'Money released from the holder’s own reserve; a move to another wallet is stated by its VaultOutflow.',
  InterestPaidFromReserve: 'Its split is stated by InterestPaymentBooked in the same transaction.',
  RepaymentLegsFromReserve: 'Its split is stated by LoanSettlementBreakdown in the same transaction.',
  DueRepaymentRun: 'Runs a repayment whose events state the amounts.',
  CollateralTopUpRun: 'Collateral pledged from the holder’s own vault.',
  BasketLegTopUpRun: 'Collateral moved inside the holder’s own vault, from its reserve into one leg of a basket loan.',
  ReserveLegSet: 'A setting; moves nothing.',
  StandingInstructionAttemptFailed: 'A step that did not run; nothing moved.',
  InterestPaidFromWallet: 'Names who paid the interest that InterestPaymentBooked in the same transaction states, and is read for that row’s payer.',
  PartialRepayLateFee: 'A part of the interest already shown: the late fee is inside the gross the payment’s LoanInterestPaid states.',
  // Borrowings: a grouping of the owner's loans; nothing moves when it changes.
  BorrowingOpened: 'A grouping of loans opened; moves nothing.',
  // Rate auctions (#4132): the loans a settle opens are rows through their own
  // loan events; the auction's own events move nothing out of the vault.
  RateAuctionOpened: 'An auction request; moves nothing until a loan opens.',
  AuctionBidPlaced: 'A bid; moves nothing until a loan opens.',
  RateAuctionLoanOpened: 'The auction’s side of a loan whose own LoanInitiated is the row.',
  AuctionFundsHeld: 'Money set aside under a hold in the owner’s own vault (any wallet part arrives there first); nothing leaves the vault.',
  AuctionFundsReleased: 'A hold lifted in the owner’s own vault; nothing moves.',
  BorrowingLoanAdded: 'A loan added to a grouping; moves nothing.',
  BorrowingLoanDropped: 'A loan taken off a grouping’s list; moves nothing.',
  BorrowingLoanSeparated: 'A loan taken out of a grouping; moves nothing.',
  BorrowingGatherQueued: 'A waiting change to a grouping; moves nothing.',
  BorrowingGatherCancelled: 'A waiting change cancelled; moves nothing.',
  AutoExtendBorrowerCapsChangeQueued: 'A waiting setting; moves nothing.',
  AutoExtendBorrowerCapsChangeApplied: 'A setting; moves nothing.',
  AutoExtendBorrowerCapsChangeCancelled: 'A waiting setting cancelled; moves nothing.',
  ExitInstructionSet: 'A setting; moves nothing.',
  ExitInstructionCleared: 'A setting; moves nothing.',
  ExitInstructionChangeQueued: 'A waiting setting; moves nothing.',
  ExitInstructionChangeApplied: 'A setting; moves nothing.',
  ExitInstructionChangeCancelled: 'A waiting setting cancelled; moves nothing.',
  ExitInstructionRun: 'Runs a full swap-to-repay whose SwapToRepayExecuted, LoanRepaid and claim events in the same transaction state the amounts.',
  ExitReductionRun: 'Runs a part swap-to-repay whose SwapToRepayPartialExecuted and interest events in the same transaction state the amounts.',
  BasketExitRun: 'Runs a basket sale whose BasketLegSold and BasketRepaySettled events in the same transaction state the amounts.',
  StandingInstructionSkipped: 'A step that did not run.',
  StandingInstructionsSet: 'A setting; moves nothing.',
  StandingInstructionsCleared: 'A setting; moves nothing.',
  // #4534 — the shared top-up over a borrowing.
  BorrowingReserveFundedFromVault: 'Part of the holder’s own free vault balance set aside as its reserve; nothing left the vault.',
  SharedTopUpSet: 'A setting; moves nothing.',
  SharedTopUpChangeQueued: 'A setting waiting its delay; moves nothing.',
  SharedTopUpCleared: 'A setting; moves nothing.',
  SharedTopUpMoved: 'Collateral moved between two of the owner’s loans inside its own vault; no token moved.',
  // #4534 step 3b — the refill of a borrowing's collateral reserve.
  ReserveRefillRuleSet: 'A setting; moves nothing.',
  ReserveRefillRun: 'Part of the owner’s own free vault balance set aside in their own reserve; nothing left the vault.',
  ReserveRefillSkipped: 'A refill that did not run.',
  RefillRuleEndedByPlatform: 'A setting; moves nothing.',
  // #4537 — the same two steps on one asset of a basket.
  BasketCollateralAdded: 'Collateral pledged from the borrower’s own holdings into one leg of its basket loan, in the vault that holds that loan’s collateral.',
  BasketCollateralWithdrawn: 'Collateral of one basket leg released to the borrower’s own vault; a move from another vault is stated by its VaultOutflow.',
  CollateralAdded: 'Collateral pledged from the borrower’s own holdings into its own vault.',
  // #4211 — beside-events naming the payer's own vault as the source.
  CollateralAddedFromVault: 'Collateral moved inside the borrower’s own vault, beside its CollateralAdded event.',
  RepaymentPaidFromVault: 'Names the payer’s own vault as the source of a repayment its own repayment event states.',
  PartialCollateralWithdrawn: 'Collateral released inside the borrower’s own vault.',
  // Rolls and re-commits: the money stays behind the owner's own instruction.
  IntentLoanRolled: 'A roll moves nothing in or out of the owner’s holdings; the repayment was shown when made.',
  HeldRecommittedToIntent: 'A re-commit moves nothing in or out of the owner’s holdings.',
  // Swaps whose amounts are stated by another event of the same fill.
  SwapToRepayIntentLotPulled: 'The lot of a fill whose SwapToRepayIntentFilled states what was sold.',
  SwapToRepayIntentCommitted: 'An order; moves nothing until filled.',
  SwapToRepayIntentCancelled: 'An order cancelled; moves nothing.',
  SwapToRepayIntentForceCancelled: 'An order cancelled; moves nothing.',
  SwapAdapterAttempted: 'A step of a sale whose settlement events state the amounts.',
  SwapAdapterSucceeded: 'A step of a sale whose settlement events state the amounts.',
  SwapAllAdaptersFailed: 'A sale that did not happen.',
  // Listings.
  AutoListOptOutCleared: 'A setting; moves nothing.',
  AutoListOptedOut: 'A setting; moves nothing.',
  PrepayListingPosted: 'A listing; moves nothing.',
  PrepayListingUpdated: 'A listing; moves nothing.',
  PrepayListingCanceled: 'A listing removed; moves nothing.',
  PrepaySaleListingSynced: 'A check; moves nothing.',
  PrepayCollateralSaleSettled: 'The sale’s split is stated by CollateralSaleProceedsSplit.',
  // Settings and keepers.
  AutoExtendBorrowerCapsChanged: 'A setting; moves nothing.',
  TermAfterContinuingSet: 'A setting; moves nothing.',
  AutoExtendLenderCapsChanged: 'A setting; moves nothing.',
  AutoRefinanceCapsChanged: 'A setting; moves nothing.',
  LoanKeeperEnabled: 'A setting; moves nothing.',
  VaultRentalUpdated: 'Who may use a rented token; moves no money.',
  // Rewards: the delivery is stated by InteractionRewardsClaimed / StagingDelivered.
  RewardDeliveredToVault: 'States the venue of a reward already shown by InteractionRewardsClaimed.',
  RewardEntryForfeitSettled: 'A reward entry closed without paying the user.',
  RewardEntryExpired: 'A reward entry that lapsed without paying the user.',
  RewardEntryExpiryArmed: 'A reward entry’s expiry schedule; moves nothing.',
  RewardEntryExpiryBegun: 'A reward entry’s expiry schedule; moves nothing.',
  RewardEntryHorizonStamped: 'A reward entry’s horizon; moves nothing.',
  RewardSanctionsEvidenceCleared: 'A screening record; moves nothing.',
  RewardSanctionsEvidenceRecorded: 'A screening record; moves nothing.',
  RewardSanctionsHeldApart: 'A reward set apart, not delivered; a later claim that delivers it is a row.',
  RewardSanctionsHeldReleased: 'A release whose delivery is stated by InteractionRewardsClaimed.',
  RewardSanctionsWindowRecorded: 'A screening record; moves nothing.',
  RewardEntryRepointRefused: 'Which wallet a reward entry stays with; moves nothing.',
  RewardEntrySplitAtTransfer: 'How a reward entry divides between two wallets; moves nothing.',
  StagingClaimantForfeited: 'A reward forfeited, not delivered to the user.',
  // The wallet's own vault and holdings: a move between a wallet and its own
  // vault, or inside the vault, is not a row. A move to another wallet is
  // stated by VaultOutflow.
  VaultDeposited: 'A deposit from the wallet into its own vault.',
  VaultWithdrawRequested: 'A withdrawal request; what left the vault is stated by VaultOutflow.',
  EscapeWithdrawal: 'A withdrawal from the wallet’s own vault to the wallet.',
  VPFIDepositedToVault: 'VPFI moved from the wallet into its own vault.',
  VaultVpfiDebited: 'The VPFI side of a vault movement stated by VaultOutflow or by its settlement.',
  VaultGrantSettled: 'What a sale or fill took through an allowance; its own events state the amounts.',
  AccountClawedBack: 'Its per-asset moves are stated by the VaultOutflow events of the same transaction.',
  RecoveredBalanceSwept: 'Its per-asset moves are stated by the VaultOutflow events of the same transaction.',
  PayoutQueued: 'A queued withdrawal; what left the vault is stated by VaultOutflow when it is released.',
  PayoutReleased: 'A released withdrawal; what left the vault is stated by VaultOutflow.',
  PayoutPartlyReleased: 'Part of a queued withdrawal released; what left the vault is stated by VaultOutflow.',
  OutflowMetered: 'A payment counted by the withdrawal limit; what left the vault is stated by VaultOutflow.',
  OutflowQueuedByLimit: 'A withdrawal the limit made wait; nothing has left the vault yet.',
  PayoutCancelled: 'A queued withdrawal cancelled; nothing left the vault.',
  PayoutCosigned: 'A co-signature; moves nothing.',
  PayoutHeldInVault: 'A payout kept in the account’s own vault; the payment is stated by its settlement.',
  BorrowerShareHeldElsewhere: 'Where a share of the proceeds already stated as the borrower’s waits, because a vault could not take it; not another payment.',
  BorrowerShareReleased: 'A share already stated as the borrower’s, moved from the vault it waited in to the position holder’s.',
  ClaimPartKept: 'Part of a claim that could not be handed over now; it stays owed, and is stated when it moves.',
  FailedSaleRecordEnded: 'A record that earlier sales had not filled is over; moves nothing.',
  FinalRecoveryDivided: 'A summary of how a close’s recovery is shared between former lenders and the holder; each payment is stated by its own event.',
  InKindRateRecorded: 'The price a close in kind was valued at, recorded; moves nothing.',
  LenderInterestFeeLowered: 'By how much a lender’s own discount lowered the treasury share; the share itself is stated as the fee of the payment.',
  LoanFeesLoweredAtSale: 'The loan’s fee figures, lowered when its lender position was sold; moves nothing.',
  LoanSaleCompleted: 'A listed sale’s close; its price and how it was divided are stated by LenderSalePaymentDivided in the same transaction.',
  LoanSold: 'A direct sale’s close; its price and how it was divided are stated by LenderSalePaymentDivided in the same transaction.',
  OfferClosedInPause: 'An offer ended while the platform was paused; its assets stay reserved until it is cleared.',
  OutflowEscapeUncounted: 'A withdrawal limit’s own record; moves nothing.',
  OutflowOwnAddition: 'A withdrawal limit’s own record; moves nothing.',
  OutflowPastUnitRoom: 'A withdrawal limit’s own record; moves nothing.',
  OutflowReleasedSourceEnded: 'A withdrawal limit’s own record; moves nothing.',
  OwnLimitNoted: 'A change to the wallet’s own withdrawal limit, counted from a stated time; moves nothing.',
  PositionSideStayed: 'Records that a position kept its recorded wallet; moves nothing.',
  RecoveryAssetUnread: 'An asset a recovery could not read; moves nothing.',
  SellerInterestParked: 'Where a former lender’s interest, already stated as paid, waits because the seller’s vault could not take it.',
  SellerInterestParkReleased: 'A former lender’s interest, already stated as paid, moved from where it waited to the seller’s vault.',
  SwapAdapterSkipped: 'A sale route that was passed over; moves nothing.',
  SwapToRepayIntentEndedByStep: 'A repayment order taken down for another step; moves nothing.',
  TreasuryFeeSplit: 'How the platform divided a fee already stated as one; no part of it is the wallet’s.',
  TreasuryShareParked: 'A treasury share stated as a fee by its settlement (added back where the settlement states only what arrived), waiting in the payer’s own vault.',
  TreasuryShareReleased: 'A treasury share already stated as a fee when it was charged, leaving the payer’s own vault.',
  ReadyMoved: 'A move inside the wallet’s own vault.',
  ReadyTopUpRequested: 'A move inside the wallet’s own vault.',
  ReadyTopUpCancelled: 'A move inside the wallet’s own vault cancelled.',
  ReadyIdlePeriodChangeCancelled: 'A setting; moves nothing.',
  ReadyIdlePeriodChangeRequested: 'A setting; moves nothing.',
  ReadyIdlePeriodSet: 'A setting; moves nothing.',
  ReadyUntilSet: 'A setting; moves nothing.',
  UntrackedAdopted: 'A balance already in the vault recorded; nothing moved.',
  UntrackedDisowned: 'A balance in the vault disowned; nothing moved.',
  UserVaultCreated: 'A vault created; moves nothing.',
  LendingBalanceAdded: 'Money placed from the lender’s wallet, or already free in its own vault, into its lending balance there.',
  LendingBalanceWithdrawn: 'Money released from the lender’s own lending balance; a move to another wallet is stated by its VaultOutflow.',
  LendingBalanceSet: 'A ledger figure after a step; moves nothing.',
  SlotLedgerSet: 'A ledger figure after a step; moves nothing.',
  LendingBalanceWaitingSince: 'A waiting time after money arrived; moves nothing.',
  SlotFillWaitingSince: 'The waiting time a fill counted; the fill moves value in its own events.',
  InstantBorrowed: 'Opens the loans whose LoanInitiated states the amounts; its collateral comes from the borrower’s own holdings.',
  PerkCreditConsumed: 'A perk unit used; the VPFI was stated when the perk was bought.',
  // Position tokens: holders are read from the acquisition history.
  Transfer: 'A position token moving; the statement reads holders from the position history, and the token is not money.',
  Approval: 'A token approval; moves nothing.',
  ApprovalForAll: 'A token approval; moves nothing.',
  NFTMinted: 'A position token minted for a loan or offer whose events state the amounts.',
  // Offers and listings: nothing moves until a fill, whose events state it.
  OfferCreated: 'An offer; moves nothing until accepted.',
  OfferCreatedDetails: 'An offer’s terms; moves nothing until accepted.',
  OfferModified: 'An offer changed; moves nothing until accepted.',
  OfferCanceled: 'An offer cancelled; its assets stay in the creator’s own vault.',
  OfferCanceledDetails: 'An offer cancelled; its assets stay in the creator’s own vault.',
  OfferConsumedBySale: 'An offer used by a sale whose events state the amounts.',
  OfferEscrowReturned:
    'An offer’s set-aside amount returned to its token’s holder; a move from the creator’s vault to another wallet’s is stated by its VaultOutflow, and a return inside the creator’s own vault moves nothing.',
  OfferRefundCollected:
    'A held set-aside amount collected by the offer token’s holder; the move from the creator’s vault to another wallet’s is stated by its VaultOutflow.',
  OfferRefundHeld: 'The amount stays in the creator’s vault, held for the offer token; it is stated when its holder collects it.',
  OfferFullTariffConsentBy: 'A consent setting; moves nothing.',
  OfferKeeperEnabled: 'A setting; moves nothing.',
  OfferPriceGuardSet: 'A setting; moves nothing.',
  CollectionOfferCreated: 'An offer; moves nothing until filled.',
  SignedOfferCancelled: 'A signed offer cancelled; moves nothing.',
  SignedOfferCancelFloorRaised: 'Signed offers cancelled; moves nothing.',
  SignedOfferNonceBurned: 'A signed offer cancelled; moves nothing.',
  AcceptNonceVoided: 'An accept-terms signature voided; moves nothing.',
  AdoptionNonceVoided: 'An adoption signature voided; moves nothing.',
  PostParallelSaleListing: 'A listing; moves nothing.',
  ParallelSaleLockReleased: 'A listing removed; moves nothing.',
  PrepaySaleOfferSynced: 'A check; moves nothing.',
  LenderIntentSet: 'A standing instruction; moves nothing.',
  LenderIntentCancelled: 'A standing instruction cancelled; moves nothing.',
  BasketSlotSet: 'A basket Auto-lend slot set (terms and accepted assets); moves nothing.',
  BasketSlotCancelled: 'A basket Auto-lend slot cancelled; moves nothing.',
  LenderIntentIntegratorNamed: 'A setting; moves nothing.',
  LenderIntentPrioritySet: 'A setting; moves nothing.',
  LenderIntentRateTermsSet: 'A setting; moves nothing.',
  RelendReturnsSet: 'A setting; moves nothing.',
  InstantSlotSet: 'A setting; moves nothing.',
  AdvanceSlotSet: 'A setting; moves nothing.',
  BuyingSlotSet: 'A setting; moves nothing.',
  SwapInSlotSet: 'A setting; moves nothing.',
  SaleInstructionSet: 'A consent setting; moves nothing.',
  SaleInstructionCleared: 'A setting; moves nothing.',
  TakeoverOfferPosted: 'An offer; moves nothing until accepted.',
  AdvanceClosed: 'Records what the advance was left unpaid, not a payment; each payment to it is stated by its own event.',
  AdvanceShortfallRaised: 'Records that a closed advance was left more unpaid after its final claim fell, not a payment; nothing moves to anyone.',
  AdvancePayoutDeferred: 'A payout that did not run; the set-aside stays where it is, and its payout is stated by AdvancePaidOut when it runs.',
  SellNowSourceSkipped: 'A buyer that did not fill; nothing moved.',
  SellNowFilled: 'Names which buyer filled a sale; the sale’s own event in the same transaction (LoanSold, LoanSoldToSlot or InstantTakenOver) states the amounts.',
  // Consents and settings.
  AutoOptInOnNewLoanChanged: 'A setting; moves nothing.',
  CosignRequirementSet: 'A setting; moves nothing.',
  DefaultAutoRefinanceCapsChanged: 'A setting; moves nothing.',
  IlliquidPairConsentSet: 'A consent; moves nothing.',
  IntentCalmCheckSet: 'A setting; moves nothing.',
  InviterBound: 'A referral link; moves nothing.',
  KeeperAccessUpdated: 'A setting; moves nothing.',
  KeeperActionsUpdated: 'A setting; moves nothing.',
  KeeperRevoked: 'A setting; moves nothing.',
  MidTierPairAckSet: 'A consent; moves nothing.',
  NotificationFeeConsentSet: 'A consent; the fee is stated by NotificationFeeBilled.',
  ProtectNftsSet: 'A setting; moves nothing.',
  ProtectionApplied: 'A setting; moves nothing.',
  RefinancePayoffPermitCleared: 'A permit removed; moves nothing.',
  RefinancePayoffPermitSet: 'A permit; the payoff is stated by RefinancePayoffSettled.',
  RiskStrictModeSet: 'A setting; moves nothing.',
  SettingChangeApplied: 'A setting; moves nothing.',
  SettingChangeCancelled: 'A setting; moves nothing.',
  SettingChangeRequested: 'A setting; moves nothing.',
  TermsAccepted: 'An acceptance of the Terms; moves nothing.',
  VPFIDiscountConsentChanged: 'A consent; moves nothing.',
  VaultRiskTierSet: 'A setting; moves nothing.',
  // The events a protected account's own vault emits (read by topic,
  // emitter-checked): settings, signers, recovery and ownership. None moves an amount.
  AccountRecovered: 'The account’s ownership moves to its recovery address; no amount moves.',
  AllowlistAddCancelled: 'A protected-account setting; moves nothing.',
  AllowlistAddRequested: 'A protected-account setting; moves nothing.',
  AllowlistAdded: 'A protected-account setting; moves nothing.',
  AllowlistRemoved: 'A protected-account setting; moves nothing.',
  DestinationVerified: 'A protected-account setting; moves nothing.',
  PositionMoveCancelled: 'A protected-account setting; moves nothing.',
  PositionMoveDropped: 'A protected-account setting; moves nothing.',
  PositionMoveRequested: 'A request to move positions to another account; no amount moves.',
  PrimaryReplaced: 'The account’s owning wallet is replaced; no amount moves.',
  ProtectionDisabled: 'A protected-account setting; moves nothing.',
  ProtectionEnabled: 'A protected-account setting; moves nothing.',
  ProtectionRoleChanged: 'A protected-account setting; moves nothing.',
  ProtectionSettingApplied: 'A protected-account setting; moves nothing.',
  ProtectionSettingCancelled: 'A protected-account setting; moves nothing.',
  ProtectionSettingRequested: 'A protected-account setting; moves nothing.',
  RecoveryAddressCancelled: 'A protected-account setting; moves nothing.',
  RecoveryAddressCleared: 'A protected-account setting; moves nothing.',
  RecoveryAddressDropped: 'A protected-account setting; moves nothing.',
  RecoveryAddressRequested: 'A protected-account setting; moves nothing.',
  RecoveryAddressSet: 'A protected-account setting; moves nothing.',
  RecoveryClaimEnded: 'A protected-account setting; moves nothing.',
  RecoveryClaimRequested: 'A recovery claim started; no amount moves.',
  RecoveryClaimSettingCancelled: 'A protected-account setting; moves nothing.',
  RecoveryClaimSettingChanged: 'A protected-account setting; moves nothing.',
  RecoveryClaimSettingRequested: 'A protected-account setting; moves nothing.',
  ReplacementApproved: 'A protected-account setting; moves nothing.',
  ReplacementCancelled: 'A protected-account setting; moves nothing.',
  ReplacementProposed: 'A protected-account setting; moves nothing.',
  ReplacementDelaySet: 'A protected-account setting; moves nothing.',
  ReplacementDelayRequested: 'A protected-account setting; moves nothing.',
  ReplacementDelayLoweringDropped: 'A protected-account setting; moves nothing.',
  ReplacementScheduled: 'A protected-account setting; moves nothing.',
  SignerAccepted: 'A protected-account setting; moves nothing.',
  SignerAddRequested: 'A protected-account setting; moves nothing.',
  SignerAdded: 'A protected-account setting; moves nothing.',
  SignerChangeCancelled: 'A protected-account setting; moves nothing.',
  SignerRemoveRequested: 'A protected-account setting; moves nothing.',
  SignerRemoved: 'A protected-account setting; moves nothing.',
  OwnLimitCancelled: 'A change to the wallet’s own withdrawal limit; moves nothing.',
  OwnLimitLoosening: 'A change to the wallet’s own withdrawal limit; moves nothing.',
  OwnLimitTightened: 'A change to the wallet’s own withdrawal limit; moves nothing.',
  TrustedAddressNamed: 'A change to the wallet’s trusted addresses; moves nothing.',
  TrustedAddressRemoved: 'A change to the wallet’s trusted addresses; moves nothing.',
  LockPlatformSideWaiting: 'Part of a lock: the platform still has to end the waiting payouts and changes it holds; no amount moves.',
  VaultLocked: 'The account’s vault is locked; no amount moves.',
};

/** The rules of one event. */
export function rulesFor(event: string): readonly RowRule[] {
  return RULES_BY_EVENT.get(event) ?? [];
}

const RULES_BY_EVENT: ReadonlyMap<string, readonly RowRule[]> = (() => {
  const m = new Map<string, RowRule[]>();
  for (const r of ROW_RULES) m.set(r.event, [...(m.get(r.event) ?? []), r]);
  return m;
})();

/** Every event that feeds at least one row. */
export const MAPPED_EVENTS: ReadonlySet<string> = new Set(ROW_RULES.map((r) => r.event));

/** The rules whose party, on some leg, is the position holder rather than a party the event names. */
/**
 * The loan fields of an event that settles several loans (from the rules'
 * `loanArg`): the event belongs to each named loan's transaction scope.
 */
export const LOAN_ARGS_BY_EVENT: ReadonlyMap<string, readonly string[]> = (() => {
  const m = new Map<string, string[]>();
  for (const r of ROW_RULES) {
    if (!r.loanArg) continue;
    const list = m.get(r.event) ?? [];
    if (!list.includes(r.loanArg)) list.push(r.loanArg);
    m.set(r.event, list);
  }
  return m;
})();

export function holderNamedRules(): string[] {
  return ROW_RULES.filter((r) => r.legs.some((l) => 'holder' in l.party && !('namedBy' in l.party))).map((r) => r.id);
}

export { num as toBigInt, sameTx };
