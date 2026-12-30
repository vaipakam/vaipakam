/**
 * #4145 part 2b — a lender's own share of money lent, per lending asset,
 * from stored events. Pure: `lenderShareRoute.ts` reads the inputs, this
 * module samples them once a day at 00:00 UTC and sums. The answer's shape
 * and the share's rounding are `@vaipakam/lib/lenderOwnShareAnswer`.
 *
 * A sample at moment `t` is the state after every block whose time is at or
 * before `t`.
 *
 * LENT. For each loan the wallet held the lender side of at `t` (the
 * position history, `loan_participants`), while the loan was open (Active or
 * in the fallback, from `LoanStatusChanged`), its principal at `t`:
 * `LoanInitiated` states it, `PartialRepaid` restates it, a part liquidation
 * and a part swap-to-repay state what they took off it. An internal match
 * states no principal part, so the principal after one is the read the index
 * made pinned to the match's block (`loan_principal_at_match`); with no read
 * the loan's principal is unknown until an event restates it, and the day is
 * left out for its asset. That read is the principal at the END of the match's
 * block, so a part liquidation or part swap-to-repay later in the same block
 * is already in it and is not taken off again.
 *
 * WHO HELD THE LENDER SIDE. The position history keeps one row per wallet and
 * second, so a side that left a wallet and came back to it within one second
 * keeps only the first arrival. When more than one wallet took the side in the
 * same second, the holder is the last recipient of the lender token's
 * transfers in that second; with no such transfer the holder is not placed
 * and the day is left out for the asset.
 *
 * WAITING. The unfilled amounts of the open lender offers the wallet held at
 * the moment, in the lending asset. An on-chain offer's position token
 * carries its money (the token's holder takes the refund on cancellation), so
 * an offer counts for whoever held its token then, from the token's
 * transfers, and for its creator while no transfer of it is recorded. An
 * offer whose token id is not recorded cannot be placed: its days are left
 * out for its asset. On-chain offers from their creation details, edits, fills,
 * matches, cancellation, closing and expiry (an offset offer, a borrower's
 * own close-out vehicle, is not money waiting to lend); collection offers by
 * the loans left; signed offers from the signed book and their fill events.
 * Plus the wallet's lending balance in the asset while it had an active
 * Auto-lend slot on it (set, not cancelled, with exposure, at least a day
 * left before its lend-until time, as a slot stops filling then, and Auto-lend
 * switched on: it starts off, as the network
 * does, until a recorded setting turns it on). A lending balance is liened
 * for slots only, so it never backs an offer: nothing is counted twice.
 */
import { BASKET_SLOT_COLLATERAL } from '../autoLendBook';
import { principalStepField } from '../principalSteps';
import { signedOfferUnexpired } from '@vaipakam/lib/signedOfferEnd';
import {
  LENDER_OWN_SHARE_NOTICE,
  LENDER_OWN_SHARE_RULE,
  dayMarks,
  ownShareBps,
  type LeftOutCount,
  type LenderOwnShareAnswer,
  type LenderOwnShareAsset,
  type LenderOwnShareLeftOutReason,
} from '@vaipakam/lib/lenderOwnShareAnswer';

export interface ShareEvent {
  block: number;
  logIndex: number;
  blockAt: number;
  kind: string;
  args: Record<string, unknown>;
}

/** One acquisition of a loan's lender side (`loan_participants`). */
export interface ShareAcquisition {
  loanId: number;
  wallet: string;
  fromAt: number;
  block: number | null;
  logIndex: number | null;
}

/** A signed lender offer of the wallet (`signed_offers`). */
export interface ShareSignedOffer {
  orderHash: string;
  lendingAsset: string;
  amount: string;
  amountMax: string;
  createdAt: number;
  /**
   * When it was cancelled or its nonce burned (the chain time of that event);
   * null while it was not. With `endKnown` false the time is not known
   * exactly: `endedAt` is then the latest it can have ended by (when the book
   * saw it), or null when even that is not known (a reorg rebuild of the
   * signed book is pending), and a day before it is left out for the asset.
   */
  endedAt: number | null;
  endKnown: boolean;
  expiresAt: number;
  deadline: number;
}

export interface ShareInput {
  chainId: number;
  wallet: string;
  from: number;
  to: number;
  /**
   * The index holds every block timestamped strictly before this time (the
   * `ingested-before-time` cursor); null when not known. A sample at or after
   * it is left out: a later block can share that second.
   */
  readTo: number | null;
  /** The lending asset (and kind) of each loan, from its opening. */
  loanAssets: ReadonlyMap<number, { asset: string | null; assetType: number | null }>;
  acquisitions: readonly ShareAcquisition[];
  /** Every event of the wallet's lender loans, its offers and its lending balance and slots, before `to`. */
  events: readonly ShareEvent[];
  /** The principal read pinned to an internal match, keyed `${loanId}|${block}|${logIndex}`. */
  pinned: ReadonlyMap<string, bigint>;
  /** Each held loan's lender token id (decimal), when known; its transfers are among `events`. */
  loanLenderTokens: ReadonlyMap<number, string>;
  /** Each lender offer's position token id (decimal), when known; its transfers are among `events`. */
  offerTokens: ReadonlyMap<number, string>;
  signedOffers: readonly ShareSignedOffer[];
}

const OPEN_STATUSES = new Set([0, 4]);
/** A slot stops filling this long before its lend-until time (LibIntentTerms.MIN_LEND_WINDOW). */
const MIN_LEND_WINDOW = 86_400;
const lc = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : null);

function big(v: unknown): bigint | null {
  if (typeof v === 'bigint') return v >= 0n ? v : null;
  if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : null;
  if (typeof v === 'string' && /^(0|[1-9][0-9]*)$/.test(v)) return BigInt(v);
  return null;
}

function int(v: unknown): number | null {
  const b = big(v);
  return b !== null && b <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(b) : null;
}

const max = (a: bigint, b: bigint) => (a > b ? a : b);

interface LoanState {
  /** Null while unknown. */
  principal: bigint | null;
  open: boolean;
  /** Why the principal is unknown, when it is. */
  unknown: 'principal-after-match-not-read' | 'loan-principal-unknown' | null;
  /**
   * The block of a pinned match read that set the principal: the read is the
   * principal at that block's end, so a reduction later in the block is in it.
   */
  readAtBlockEnd: number | null;
}

interface OfferState {
  asset: string;
  creator: string;
  cap: bigint;
  filled: bigint;
  open: boolean;
  expiresAt: number;
  /** Set for a collection offer: the amount per loan; its remaining is perLoan × loans left. */
  perLoan: bigint | null;
  loansLeft: bigint;
  /** An argument of one of its events did not read; its remaining is unknown. */
  unreadable: boolean;
}

/** The last transfer of a token: its recipient (null when burned) and its chain time. */
export interface TokenLastTransfer {
  to: string | null;
  at: number;
}

/**
 * Who held a loan's lender side at moment `t`, from its acquisitions: `me`,
 * `other`, `none` before the first, or `unknown` when more than one wallet
 * took it in the same second and the token's transfers do not place them.
 *
 * The record keeps one row per wallet and second, so a side that went A, B,
 * then back to A within one second keeps only A's first arrival, and the
 * rows' own event places would name B. The rows alone therefore never order
 * a same-second group: only the lender token's last transfer (as of `t`)
 * does, when it fell in that second and went to a wallet of the group.
 */
export function lenderAt(
  acqs: readonly ShareAcquisition[],
  t: number,
  me: string,
  lastTransfer: TokenLastTransfer | null = null,
): 'me' | 'other' | 'unknown' | 'none' {
  const before = acqs.filter((a) => a.fromAt <= t);
  if (before.length === 0) return 'none';
  const last = Math.max(...before.map((a) => a.fromAt));
  const same = before.filter((a) => a.fromAt === last);
  let winner: string | null = null;
  if (same.length === 1) winner = same[0]!.wallet;
  else if (lastTransfer && lastTransfer.at === last && lastTransfer.to !== null && same.some((a) => a.wallet === lastTransfer.to)) {
    winner = lastTransfer.to;
  }
  if (winner === null) return 'unknown';
  return winner === me ? 'me' : 'other';
}

/** The figure for one wallet over one period. */
export function buildLenderShare(input: ShareInput): LenderOwnShareAnswer {
  const me = input.wallet.toLowerCase();
  const marks = dayMarks(input.from, input.to);
  const events = [...input.events].sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);

  const acqByLoan = new Map<number, ShareAcquisition[]>();
  for (const a of input.acquisitions) {
    const l = acqByLoan.get(a.loanId) ?? [];
    l.push({ ...a, wallet: a.wallet.toLowerCase() });
    acqByLoan.set(a.loanId, l);
  }

  const loans = new Map<number, LoanState>();
  const loanOf = (id: number): LoanState => {
    let s = loans.get(id);
    if (!s) {
      // A loan met first by a later event: its opening principal was not read.
      s = { principal: null, open: true, unknown: 'loan-principal-unknown', readAtBlockEnd: null };
      loans.set(id, s);
    }
    return s;
  };
  const offers = new Map<number, OfferState>();
  const offsetOffers = new Set<number>();
  const balance = new Map<string, bigint>();
  /** asset → slot key → { lendUntil, exposure }. */
  const slots = new Map<string, Map<string, { lendUntil: number; exposure: bigint }>>();
  // The network's switch starts off (the contract's default) until a recorded setting turns it on.
  let autoLendOn = false;
  /** Each tracked token's last transfer as of the moment being sampled. */
  const tokenLast = new Map<string, TokenLastTransfer>();
  const trackedTokens = new Set<string>([...input.loanLenderTokens.values(), ...input.offerTokens.values()]);
  /** Fills of each signed order, by order hash: the loan or the amount. */
  const signedFills = new Map<string, Array<{ at: number; loanId: number | null; amount: bigint | null }>>();
  /** Every loan's opening principal, for a signed fill that names only its loan. */
  const loanPrincipal = new Map<number, bigint>();
  for (const e of events) {
    if (e.kind === 'LoanInitiated') {
      const id = int(e.args.loanId);
      const p = big(e.args.principal);
      if (id !== null && p !== null) loanPrincipal.set(id, p);
    }
  }

  function apply(e: ShareEvent): void {
    const a = e.args;
    switch (e.kind) {
      case 'LoanInitiated': {
        const id = int(a.loanId);
        if (id === null || !acqByLoan.has(id)) return;
        const p = big(a.principal);
        loans.set(id, { principal: p, open: true, unknown: p === null ? 'loan-principal-unknown' : null, readAtBlockEnd: null });
        return;
      }
      case 'LoanStatusChanged': {
        const id = int(a.loanId);
        const to = int(a.to);
        if (id === null || !acqByLoan.has(id) || to === null) return;
        loanOf(id).open = OPEN_STATUSES.has(to);
        return;
      }
      case 'PartialRepaid': {
        const id = int(a.loanId);
        if (id === null || !acqByLoan.has(id)) return;
        const s = loanOf(id);
        const p = big(a.newPrincipal);
        s.principal = p;
        s.unknown = p === null ? 'loan-principal-unknown' : null;
        // A restated principal is exact at its own place in the block.
        s.readAtBlockEnd = null;
        return;
      }
      case 'LoanPartiallyLiquidated':
      case 'SwapToRepayPartialExecuted':
      case 'BasketReduced':
      case 'BasketRepaySettled': {
        const id = int(a.loanId);
        const field = principalStepField(e.kind, a);
        if (id === null || field === null || !acqByLoan.has(id)) return;
        const s = loanOf(id);
        const off = big(a[field]);
        if (s.principal === null) return;
        // Already in a match read taken at this block's end.
        if (s.readAtBlockEnd === e.block) return;
        if (off === null) {
          s.principal = null;
          s.unknown = 'loan-principal-unknown';
        } else s.principal = s.principal > off ? s.principal - off : 0n;
        return;
      }
      case 'InternalMatchExecuted': {
        for (const f of ['loanIdA', 'loanIdB', 'loanIdC']) {
          const id = int(a[f]);
          if (id === null || id === 0 || !acqByLoan.has(id)) continue;
          const s = loanOf(id);
          const read = input.pinned.get(`${id}|${e.block}|${e.logIndex}`);
          if (read === undefined) {
            s.principal = null;
            s.unknown = 'principal-after-match-not-read';
            s.readAtBlockEnd = null;
          } else {
            s.principal = read;
            s.unknown = null;
            s.readAtBlockEnd = e.block;
          }
        }
        return;
      }
      case 'OfferCreatedDetails': {
        const id = int(a.offerId);
        const f = a.fields as Record<string, unknown> | undefined;
        const creator = lc(a.creator);
        if (id === null || !f || !creator || (!input.offerTokens.has(id) && creator !== me)) return;
        if (int(f.offerType) !== 0 || int(f.assetType) !== 0) return;
        const asset = lc(a.lendingAsset);
        const amount = big(f.amount);
        const amountMax = big(f.amountMax);
        if (!asset) return;
        offers.set(id, {
          asset,
          creator,
          cap: max(amount ?? 0n, amountMax ?? 0n),
          filled: 0n,
          open: true,
          expiresAt: int(f.expiresAt) ?? 0,
          perLoan: null,
          loansLeft: 0n,
          unreadable: amount === null || amountMax === null,
        });
        return;
      }
      case 'OffsetOfferCreated': {
        const id = int(a.newOfferId);
        if (id !== null) offsetOffers.add(id);
        return;
      }
      case 'CollectionOfferCreated': {
        const o = offers.get(int(a.offerId) ?? -1);
        if (!o) return;
        const per = big(a.perLoan);
        const n = big(a.loans);
        o.perLoan = per;
        o.loansLeft = n ?? 0n;
        if (per === null || n === null) o.unreadable = true;
        return;
      }
      case 'CollectionOfferFilled':
      case 'CollectionOfferReduced': {
        const o = offers.get(int(a.offerId) ?? -1);
        if (!o) return;
        const n = big(a.loansLeft);
        if (n === null) o.unreadable = true;
        else o.loansLeft = n;
        return;
      }
      case 'OfferModified': {
        const o = offers.get(int(a.offerId) ?? -1);
        if (!o) return;
        const amount = big(a.amount);
        const amountMax = big(a.amountMax);
        if (amount === null || amountMax === null) o.unreadable = true;
        else o.cap = max(amount, amountMax);
        return;
      }
      case 'OfferAccepted': {
        const o = offers.get(int(a.offerId) ?? -1);
        if (!o) return;
        const filled = big(a.newAmountFilled);
        if (filled === null) o.unreadable = true;
        else o.filled = filled;
        if (a.newAccepted === true) o.open = false;
        return;
      }
      case 'OfferMatched': {
        const o = offers.get(int(a.lenderOfferId) ?? -1);
        if (!o) return;
        const remaining = big(a.lenderRemainingPostMatch);
        if (remaining === null) o.unreadable = true;
        else o.filled = o.cap > remaining ? o.cap - remaining : 0n;
        return;
      }
      case 'OfferCanceled':
      case 'OfferClosed':
      case 'OfferConsumedBySale': {
        const o = offers.get(int(a.offerId) ?? -1);
        if (o) o.open = false;
        return;
      }
      case 'SignedOfferFilled':
      case 'SignedOfferMatched': {
        const hash = lc(a.orderHash);
        if (!hash) return;
        const l = signedFills.get(hash) ?? [];
        l.push({
          at: e.blockAt,
          loanId: int(a.loanId),
          amount: big(e.kind === 'SignedOfferMatched' ? a.fillAmount : a.amount),
        });
        signedFills.set(hash, l);
        return;
      }
      case 'LendingBalanceSet':
      case 'LendingBalanceAdded':
      case 'LendingBalanceWithdrawn': {
        if (lc(a.owner) !== me) return;
        const asset = lc(a.lendingAsset);
        const b = big(e.kind === 'LendingBalanceSet' ? a.balance : a.newBalance);
        if (asset && b !== null) balance.set(asset, b);
        return;
      }
      case 'LenderIntentSet':
      case 'LenderIntentCancelled':
      case 'BasketSlotSet':
      case 'BasketSlotCancelled': {
        if (lc(a.owner) !== me) return;
        const asset = lc(a.lendingAsset);
        if (!asset) return;
        // A basket slot names no single collateral: it is kept apart from the
        // pair slots, and its terms sit in `terms`. Whatever its kind, a slot
        // only says whether the one shared lending balance can fill.
        const basket = e.kind === 'BasketSlotSet' || e.kind === 'BasketSlotCancelled';
        const key = `${basket ? BASKET_SLOT_COLLATERAL : lc(a.collateralAsset)}|${int(a.slot)}`;
        const m = slots.get(asset) ?? new Map();
        const terms = (e.kind === 'BasketSlotSet' ? a.terms : a) as Record<string, unknown> | undefined;
        if (e.kind === 'LenderIntentCancelled' || e.kind === 'BasketSlotCancelled') m.delete(key);
        else m.set(key, { lendUntil: int(terms?.lendUntil) ?? 0, exposure: big(terms?.maxExposure) ?? 0n });
        slots.set(asset, m);
        return;
      }
      case 'LenderIntentEnabledSet':
        autoLendOn = a.enabled === true;
        return;
      case 'Transfer': {
        const token = big(a.tokenId)?.toString();
        if (!token || !trackedTokens.has(token)) return;
        const to = lc(a.to);
        tokenLast.set(token, { to: to && !/^0x0{40}$/.test(to) ? to : null, at: e.blockAt });
        return;
      }
    }
  }

  // The signed fills are needed whole before sampling: each fill counts from its own time.
  for (const e of events) if (e.kind === 'SignedOfferFilled' || e.kind === 'SignedOfferMatched') apply(e);
  const SIGNED_KINDS = new Set(['SignedOfferFilled', 'SignedOfferMatched']);

  const wholeLeftOut = new Map<LenderOwnShareLeftOutReason, number>();
  const perAsset = new Map<
    string,
    { lent: bigint; waiting: bigint; days: number; leftOut: Map<LenderOwnShareLeftOutReason, number> }
  >();
  const assetRow = (asset: string) => {
    let r = perAsset.get(asset);
    if (!r) {
      r = { lent: 0n, waiting: 0n, days: 0, leftOut: new Map() };
      perAsset.set(asset, r);
    }
    return r;
  };
  const bump = <K>(m: Map<K, number>, k: K) => m.set(k, (m.get(k) ?? 0) + 1);

  let next = 0;
  for (const t of marks) {
    while (next < events.length && events[next]!.blockAt <= t) {
      const e = events[next++]!;
      if (!SIGNED_KINDS.has(e.kind)) apply(e);
    }
    // The cursor's own second is not claimed: a later block can share it.
    if (input.readTo === null || t >= input.readTo) {
      bump(wholeLeftOut, 'index-not-past');
      continue;
    }
    const lent = new Map<string, bigint>();
    const waiting = new Map<string, bigint>();
    const assetOut = new Map<string, LenderOwnShareLeftOutReason>();
    let dayOut: LenderOwnShareLeftOutReason | null = null;
    const add = (m: Map<string, bigint>, asset: string, v: bigint) => m.set(asset, (m.get(asset) ?? 0n) + v);

    for (const [id, acqs] of acqByLoan) {
      const token = input.loanLenderTokens.get(id);
      const held = lenderAt(acqs, t, me, token ? (tokenLast.get(token) ?? null) : null);
      if (held === 'other' || held === 'none') continue;
      // A held loan whose opening the index holds no event for: whether it is
      // open and what it lends are both unknown, so it is left out, not dropped.
      const s = loans.get(id) ?? { principal: null, open: true, unknown: 'loan-principal-unknown' as const, readAtBlockEnd: null };
      if (!s.open) continue;
      const opening = input.loanAssets.get(id);
      if (opening && opening.assetType !== null && opening.assetType !== 0) continue; // not an ERC-20 loan
      const asset = opening?.asset ? opening.asset.toLowerCase() : null;
      if (!asset) {
        dayOut = 'loan-asset-unknown';
        break;
      }
      if (held === 'unknown') {
        assetOut.set(asset, 'holder-not-placed');
        continue;
      }
      if (s.principal === null) {
        assetOut.set(asset, s.unknown ?? 'loan-principal-unknown');
        continue;
      }
      add(lent, asset, s.principal);
    }
    if (dayOut) {
      bump(wholeLeftOut, dayOut);
      continue;
    }

    for (const [id, o] of offers) {
      if (offsetOffers.has(id) || !o.open) continue;
      // Whoever held its token then; its creator while no transfer is recorded.
      const token = input.offerTokens.get(id);
      if (token === undefined) {
        // With no token id its transfers cannot be read, so its holder is not known.
        if (!o.unreadable && (o.expiresAt === 0 || t < o.expiresAt)) assetOut.set(o.asset, 'holder-not-placed');
        continue;
      }
      const last = tokenLast.get(token);
      const holder = last ? last.to : o.creator;
      if (holder !== me) continue;
      if (o.expiresAt !== 0 && t >= o.expiresAt) continue;
      if (o.unreadable) {
        assetOut.set(o.asset, 'offer-amount-unknown');
        continue;
      }
      const rest = o.perLoan !== null ? o.perLoan * o.loansLeft : o.cap > o.filled ? o.cap - o.filled : 0n;
      if (rest > 0n) add(waiting, o.asset, rest);
    }
    for (const so of input.signedOffers) {
      if (so.createdAt > t) continue;
      if (so.endedAt !== null && t >= so.endedAt) continue;
      if (!signedOfferUnexpired(so.expiresAt, so.deadline, t)) continue;
      const asset = so.lendingAsset.toLowerCase();
      if (!so.endKnown) {
        assetOut.set(asset, 'offer-amount-unknown');
        continue;
      }
      const amount = big(so.amount);
      const amountMax = big(so.amountMax);
      if (amount === null || amountMax === null) {
        assetOut.set(asset, 'offer-amount-unknown');
        continue;
      }
      let filled = 0n;
      let unknown = false;
      for (const f of signedFills.get(so.orderHash.toLowerCase()) ?? []) {
        if (f.at > t) continue;
        const v = f.amount ?? (f.loanId !== null ? loanPrincipal.get(f.loanId) ?? null : null);
        if (v === null) unknown = true;
        else filled += v;
      }
      if (unknown) {
        assetOut.set(asset, 'offer-amount-unknown');
        continue;
      }
      const cap = max(amount, amountMax);
      if (cap > filled) add(waiting, asset, cap - filled);
    }
    if (autoLendOn) {
      for (const [asset, b] of balance) {
        if (b === 0n) continue;
        const active = [...(slots.get(asset)?.values() ?? [])].some(
          // The slot fills only while a whole day is left before its
          // lend-until time (LibIntentTerms.windowOpen: now + 1 day <= until).
          (s) => s.exposure > 0n && (s.lendUntil === 0 || t + MIN_LEND_WINDOW <= s.lendUntil),
        );
        if (active) add(waiting, asset, b);
      }
    }

    for (const asset of new Set([...lent.keys(), ...waiting.keys(), ...assetOut.keys()])) {
      const r = assetRow(asset);
      const out = assetOut.get(asset);
      if (out) {
        bump(r.leftOut, out);
        continue;
      }
      const l = lent.get(asset) ?? 0n;
      const w = waiting.get(asset) ?? 0n;
      if (l + w === 0n) continue;
      r.lent += l;
      r.waiting += w;
      r.days += 1;
    }
  }

  const counts = (m: Map<LenderOwnShareLeftOutReason, number>): LeftOutCount[] =>
    [...m.entries()].filter(([, d]) => d > 0).map(([reason, days]) => ({ reason, days }));
  const assets: LenderOwnShareAsset[] = [...perAsset.entries()]
    .filter(([, r]) => r.days > 0 || r.leftOut.size > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([lendingAsset, r]) => ({
      lendingAsset,
      daysCounted: r.days,
      lentSum: r.lent.toString(),
      waitingSum: r.waiting.toString(),
      shareBps: ownShareBps(r.lent, r.waiting),
      daysLeftOut: counts(r.leftOut),
    }));
  return {
    chainId: input.chainId,
    wallet: me,
    from: input.from,
    to: input.to,
    notice: LENDER_OWN_SHARE_NOTICE,
    rule: LENDER_OWN_SHARE_RULE,
    daysInPeriod: marks.length,
    daysLeftOut: counts(wholeLeftOut),
    assets,
  };
}
