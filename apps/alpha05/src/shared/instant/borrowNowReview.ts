/**
 * #3761 — the "Borrow now" review's read: the standing sources on the pair,
 * the collateral the wallet supplies, and what `borrowInstant` gives in this
 * block, asked of the protocol itself from the borrower's wallet.
 */
import { erc20Abi, type PublicClient, type StateOverride } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import { refusalFromError } from '../eligibility/refusal';
import { readLenderIntents } from '../offers/intents';
import { readOffer, readPairOfferIds, tokenAcceptsApproval } from '../offers/reads';
import { readInstantSlot } from '../autolend/preset';
import { readRiskNeed } from '../risk/riskNeed';
import { readLifTerms } from '../offers/initiationFee';
import { allowanceSteps } from '../tx/approval';
import { readVaultSpendable } from '../vault/spendable';
import { findAllowanceOverride } from '../tx/allowanceOverride';
import { chainValidUntil } from '../tx/deadline';
import { askThrough } from '../tx/simulate';
import {
  borrowNowCall,
  instantRequest,
  offerCandidate,
  learnFrom,
  DEFAULT_SPREAD_BPS,
  withOrder,
  planFrom,
  previewBorrowCall,
  previewFrom,
  type BorrowPreview,
  readInstantConfig,
  allocateSlots,
  eligibleSlots,
  sourceKey,
  walletDrawCeiling,
  type BorrowNowReview,
  type BorrowNowState,
  type BorrowNowTerms,
  type Candidate,
  type InstantSource,
  type PlannedFill,
  NO_INSTANT_PLAN,
} from './borrowNow';
import { groupedBorrowOn, readSignedSources, type SignedState } from './signedSources';
import { alreadyAnswered, planBorrow, planChoice, planInstantAlone, walletNeed, withinRoom, type BorrowMake } from './borrowPlan';
import type { IndexerClient } from '../reads/world/indexerClient';

import { boundFromStamp, readStampBasis, stampBasisKey, type StampBasis } from '../risk/openingStamp';
import type { StampBound } from '../risk/stampBound';

type Hex = `0x${string}`;

/** How many of the pair's offers are looked at as sources. */
const OFFER_PAGE = 20;

/** The standing sources for this borrow, cheapest first, and whether the
 *  search saw every one. A source the read cannot place is left out while
 *  others remain; the protocol judges every source it is given. When none
 *  remains and a source could not be read, the answer is unknown, not "no
 *  source", so the read throws and the review offers a retry instead of
 *  saying nothing is available. The search is bounded (the network's
 *  Auto-lend list up to its view cap, the pair's first offers), so
 *  `complete` is false when either list is longer than what was read: the
 *  review then never says no lender can take the borrow. */
export async function readSources(c: PublicClient, diamond: Hex, t: BorrowNowTerms, borrower: Hex): Promise<{ complete: boolean; found: Candidate[] }> {
  const [intents, offers] = await Promise.all([readLenderIntents(c, diamond), readPairOfferIds(c, diamond, t.lending, t.collateral, OFFER_PAGE)]);
  const eligible = eligibleSlots(intents.intents, t.lending, t.collateral, intents.at, borrower, t.termDays, t.maxRateBps);
  let unread = 0;
  const failed = () => {
    unread += 1;
    return null;
  };
  // Consent first, then the owner's shared balance among the consenting
  // slots only, so a slot the market cannot fill takes none of it.
  const consenting = await Promise.all(
    eligible.map((i) => readInstantSlot(c, diamond, i.owner, t.lending, t.collateral, i.slot).then((r) => (r.fills ? i : null), failed)),
  );
  const consented = allocateSlots(
    consenting.filter((x): x is (typeof eligible)[number] => x !== null),
    intents.balances,
    t.amount,
  );
  const fromOffers = await Promise.all(
    offers.ids.map((id) => readOffer(c, diamond, id).then((o) => offerCandidate(id, o, t.lending, t.collateral, borrower, t.maxRateBps, t, intents.at), failed)),
  );
  const found = [...consented, ...fromOffers].filter((x): x is Candidate => x !== null);
  if (found.length === 0 && unread > 0) throw new Error(`${unread} borrow source(s) could not be read`);
  const complete = BigInt(intents.scanned) >= intents.total && BigInt(offers.ids.length) >= offers.total;
  return { complete, found };
}

/** The spread the other order is estimated at: the borrower's own when
 *  fewest lenders is chosen (best rate needs none), else the default. */
function spreadForOther(t: BorrowNowTerms): bigint {
  return t.order.kind === 'fewest-lenders' ? t.order.spreadBps : DEFAULT_SPREAD_BPS;
}

/** The collateral the vault can supply now, as the instant fill draws it:
 *  the free balance, capped by what the account may spend at once (all of
 *  it, or a protected account's Ready balance, #3344). */
export async function readFreeCollateral(c: PublicClient, diamond: Hex, account: Hex, asset: Hex): Promise<bigint> {
  return readVaultSpendable(c, diamond, account, asset);
}

/** What `borrowInstant` gives in this block, asked with `minTotal` 0 so the
 *  answer is the fills themselves. `override` puts the wallet's approval in
 *  place for the question only. */
export async function askPlan(
  own: Pick<OwnStateClient, 'sources' | 'account'>,
  diamond: Hex,
  t: BorrowNowTerms,
  sources: readonly InstantSource[],
  override: StateOverride | undefined,
  blockNumber?: bigint,
  bound?: StampBound,
): Promise<BorrowNowState> {
  const asked = await askThrough(own, async (c) => {
    const req = instantRequest(t, 0n, await chainValidUntil(c, 'borrowInstant'), bound);
    return c.simulateContract({ address: diamond, ...borrowNowCall(req, sources), account: own.account, stateOverride: override, blockNumber });
  });
  if (asked.kind === 'answered') {
    const plan = planFrom(asked.value.result, sources);
    return plan.total === 0n ? { kind: 'no-source' } : { kind: 'plan', plan };
  }
  if (asked.kind === 'reverted') {
    const r = refusalFromError(asked.error);
    if (r.code === 'InstantMarketDisabled') return { kind: 'market-off' };
    // The protocol refuses a borrow that fills nothing, also with nothing
    // asked for as the least: every source was passed over.
    if (r.code === 'InstantBelowLeast') return { kind: 'no-source' };
    return { kind: 'refused', code: r.code, reason: r.reason };
  }
  throw new Error(asked.reason);
}

/** Where the review reads the signed order book from (#4786): the index
 *  client and the chain. Absent, no signed order is read. */
export interface SignedBookSource {
  indexer: IndexerClient;
  chainId: number;
}

/** How many times one review plans and asks. Each round takes out or corrects
 *  at least one source the protocol answered differently from the read. */
const PLAN_ROUNDS = 4;

/** One plan, as the protocol answered it. */
interface Attempt {
  make: BorrowMake;
  state: BorrowNowState;
  /** Whether the transaction carries the instant borrow. */
  instantSent: boolean;
  named: InstantSource[];
  /** What the whole borrow gives; null where it is not known yet. */
  total: bigint | null;
  /** The first answer's fills for the plan's own list; null when the
   *  protocol gave no answer about the sources. */
  seen: PlannedFill[] | null;
  /** The fills of the answer the state carries. */
  got: PlannedFill[];
}

export async function readBorrowNowReview(own: OwnStateClient, diamond: Hex, given: BorrowNowTerms, identity: string, book?: SignedBookSource): Promise<BorrowNowReview> {
  const t = withOrder(given);
  const account = own.account;
  const [config, found, free, allowance, walletHas, risk, lif, basis, signed] = await Promise.all([
    own.read((c) => readInstantConfig(c, diamond)).then((x) => x.value),
    own.read((c) => readSources(c, diamond, t, account)).then((x) => x.value),
    own.read((c) => readFreeCollateral(c, diamond, account, t.collateral)).then((x) => x.value),
    own.read((c) => c.readContract({ address: t.collateral, abi: erc20Abi, functionName: 'allowance', args: [account, diamond] }) as Promise<bigint>).then((x) => x.value),
    own.read((c) => c.readContract({ address: t.collateral, abi: erc20Abi, functionName: 'balanceOf', args: [account] }) as Promise<bigint>).then((x) => x.value),
    readRiskNeed(own, diamond, t.lending, t.collateral),
    own.read((c) => readLifTerms(c, diamond)).then(
      (x) => x.value,
      () => null,
    ),
    // #4475 — both classes and the stamp, by the one read rule every route
    // shares (the admission probe the loan records; the instant market's
    // blue-chip rule admits collateral with no market price, which records
    // no stamp). A failed read fails the review.
    own.read((c) => readStampBasis(c, diamond, t.lending, t.collateral)).then((x) => x.value as StampBasis),
    // #4786 — the signed lender orders, where the switch is on. A read that
    // fails uses none of them and says so; the instant borrow goes on.
    readSignedPart(own, diamond, t, book),
  ]);
  const { lendingClass, collateralClass, stamp } = basis;
  const bound = boundFromStamp(stamp);
  const { complete: searchComplete } = found;
  // What the transaction is made of, every limit taken in before a source is
  // chosen (planBorrow): the signed orders filled whole, and the instant
  // borrow for what they leave.
  const planIn = (terms: BorrowNowTerms, cands: readonly Candidate[]) => planBorrow(terms, signed, cands, config, walletHas);

  // Asked for the most any plan could need, so one lookup serves every round.
  // The question alone sees it: a fill draws only its share, and the approval
  // the wallet is asked for is the plan's own.
  let override: StateOverride | null | undefined;
  const allowanceInPlace = async () => {
    if (override === undefined) override = await own.read((c) => findAllowanceOverride(c, t.collateral, account, diamond, t.collateralOffered)).then((x) => x.value);
    return override;
  };

  const attempt = async (make: BorrowMake): Promise<Attempt> => {
    const { signedFills, instantTerms: it } = make;
    const withSigned = signedFills.length > 0;
    const signedAmount = signedFills.reduce((x, s) => x + s.amount, 0n);
    const sources = make.sources.map((x) => x.source);
    const nothing = { make, named: sources, seen: null, got: [] };
    // The signed fills on their own: the plan took only what the wallet holds.
    const signedOnly = (seen: PlannedFill[] | null): Attempt => ({ ...nothing, state: { kind: 'plan', plan: NO_INSTANT_PLAN }, instantSent: false, total: signedAmount, seen });
    const none: BorrowNowState = { kind: searchComplete ? 'no-source' : 'none-found' };
    if (!withSigned) {
      if (!config.enabled) return { ...nothing, state: { kind: 'market-off' }, instantSent: true, total: 0n };
      if (sources.length === 0) return { ...nothing, state: none, instantSent: true, total: 0n };
    } else if (!make.instantWanted) {
      return signedOnly(null);
    }
    // A wallet short of the whole collateral may still cover a part fill: each
    // fill draws only its own share, so the simulation decides, and the
    // shortfall is the answer only where it refuses. Beside signed fills the
    // simulation cannot see what they take from the wallet, so there the
    // wallet must hold all of its part.
    const need = walletNeed(make, free, true);
    const short = walletHas < need.all ? ({ kind: 'short-collateral', have: walletHas, need: need.all } as const) : null;
    if (short !== null && withSigned) return { ...nothing, state: short, instantSent: true, total: 0n };
    const cutTo = (fills: readonly PlannedFill[]) => (withSigned ? withinRoom(fills.map((f) => f.source), make.instantLimit.maxFills) : null);
    // The instant borrow is asked alone, with the allowance it will find once
    // the signed fills have drawn theirs.
    const instantAllowance = allowance > make.signedCollateral ? allowance - make.signedCollateral : 0n;
    let inPlace: StateOverride | undefined;
    if (need.instant > 0n && instantAllowance < need.instant) {
      const found = await allowanceInPlace();
      // Without a way to ask before the approval exists, the approval comes
      // first, unless the wallet holds none of the collateral at all.
      if (found === null) {
        if (short !== null && walletHas === 0n) return { ...nothing, state: short, instantSent: true, total: 0n };
        const first = await readBorrowPreview(own, diamond, it, sources, bound);
        const cut = first === null ? null : cutTo(first.plan.fills);
        const preview = cut === null ? first : await readBorrowPreview(own, diamond, it, cut, bound);
        const seen = first?.plan.fills ?? null;
        if (withSigned && preview !== null && preview.plan.total === 0n) return signedOnly(seen);
        return {
          make,
          state: { kind: 'needs-approval', preview },
          instantSent: true,
          named: cut ?? sources,
          total: preview === null ? null : signedAmount + preview.plan.total,
          seen,
          got: preview?.plan.fills ?? [],
        };
      }
      inPlace = found;
    }
    let named = sources;
    let asked = await askPlan(own, diamond, it, named, inPlace, undefined, bound);
    const seen = asked.kind === 'plan' ? asked.plan.fills : asked.kind === 'no-source' ? [] : null;
    const cut = asked.kind === 'plan' ? cutTo(asked.plan.fills) : null;
    if (cut !== null) {
      named = cut;
      asked = await askPlan(own, diamond, it, named, inPlace, undefined, bound);
    }
    // The signed fills stand on their own: an instant market that fills
    // nothing leaves the batch without its step, and a refusal is the
    // instant borrow's, stated as it is.
    if (withSigned && (asked.kind === 'no-source' || asked.kind === 'market-off')) return signedOnly(seen);
    // Nothing filled from what was read is "none known" only when the search
    // saw every source.
    const state = short !== null && asked.kind !== 'plan' ? short : asked.kind === 'no-source' ? none : asked;
    return { make, state, instantSent: true, named, total: state.kind === 'plan' ? signedAmount + state.plan.total : 0n, seen, got: state.kind === 'plan' ? state.plan.fills : [] };
  };

  // Plan, ask, and plan again from the answer: a source the protocol passes
  // over is no source, so it must displace none that can fill. The answer
  // that gives the most is kept, the later of two alike, since it was planned
  // knowing more.
  let cands: readonly Candidate[] = found.found;
  const tried = new Set<string>();
  const ask = (make: BorrowMake) => {
    make.sources.forEach((c) => tried.add(sourceKey(c.source)));
    return attempt(make);
  };
  let best = await ask(planIn(t, cands));
  for (let last = best, round = 1; round < PLAN_ROUNDS && last.seen !== null; round++) {
    const next = learnFrom(cands, last.make.sources, last.seen, last.make.instantTerms.amount, last.make.maxLoans);
    if (next === cands) break;
    cands = next;
    const make = planIn(t, cands);
    if (alreadyAnswered(make, last.make, last.got) || (make.signedFills.length === 0 && make.sources.length === 0)) break;
    last = await ask(make);
    if (last.total !== null && last.total > 0n && last.total >= (best.total ?? 0n)) best = last;
  }
  // Rounds ran out with sources left that no answer covered: not known to be
  // none.
  if (best.state.kind === 'no-source' && best.seen !== null && cands.some((c) => !tried.has(sourceKey(c.source)))) best = { ...best, state: { kind: 'none-found' } };
  // Signed orders fix their own collateral, so what they leave may be too
  // little for a standing source that fills without them. Where the borrow
  // falls short beside them, the instant borrow alone is asked too, and used
  // only when it gives more.
  if (best.make.signedFills.length > 0 && best.total !== null && best.total < t.amount) {
    const alone = planInstantAlone(t, found.found, config);
    const expected = alone.fills.reduce((x, f) => x + f.amount, 0n);
    if (expected > best.total) {
      const a = await attempt(alone);
      if (a.total !== null && a.total > best.total) best = a;
    }
  }
  // Nothing fills, but a signed order would if the wallet held its collateral:
  // that is the answer, not that there is no source.
  if (best.total === 0n && (best.state.kind === 'no-source' || best.state.kind === 'none-found' || best.state.kind === 'market-off')) {
    const make = planBorrow(t, signed, [], config);
    if (make.signedFills.length > 0) best = { ...best, make, state: { kind: 'short-collateral', have: walletHas, need: make.signedCollateral }, instantSent: false, named: [] };
  }

  // The review around the answer: the wallet's part and its approval are what
  // that transaction uses, so a borrow that sends no instant step asks for the
  // signed orders' collateral alone.
  const { make } = best;
  const walletPart = walletNeed(make, free, best.instantSent).all;
  const approvalNeeded = walletPart > 0n && allowance < walletPart;
  // The prompts the approval takes: one, or two where the token must be set
  // to zero first.
  const approvalSteps = approvalNeeded
    ? (await allowanceSteps({ accepts: (amount) => own.read((c) => tokenAcceptsApproval(c, t.collateral, account, diamond, amount)).then((x) => x.value) }, allowance, walletPart)).length
    : 0;
  return {
    terms: t,
    sources: best.named,
    searchComplete,
    state: best.state,
    choice: planChoice(make, t, spreadForOther(t), (other) => planIn(other, cands)),
    maxFills: make.maxLoans,
    walletPart,
    allowance,
    approvalNeeded,
    approvalSteps,
    identity,
    risk,
    lif,
    stamp,
    lendingClass,
    collateralClass,
    signed,
    signedFills: make.signedFills,
    grouping: make.grouping,
    instantTerms: make.instantTerms,
    readAt: Date.now(),
  };
}

/** The signed part of the read: none where the switch is off or no book is
 *  given, and a failed read stated as unread, never as "no signed orders". */
async function readSignedPart(own: OwnStateClient, diamond: Hex, t: BorrowNowTerms, book: SignedBookSource | undefined): Promise<SignedState> {
  if (!groupedBorrowOn()) return { kind: 'off' };
  if (book === undefined) return { kind: 'unread', why: 'no-index' };
  try {
    return await readSignedSources(own, diamond, book.indexer, book.chainId, t);
  } catch {
    return { kind: 'unread', why: 'book' };
  }
}

/** The protocol's preview of this borrow, which needs no approval; null
 *  when it cannot be read (the review then says the figure waits for the
 *  approval, as before). A request-level refusal is the borrow's own and is
 *  read again by the simulation after the approval. */
export async function readBorrowPreview(
  own: OwnStateClient,
  diamond: Hex,
  t: BorrowNowTerms,
  sources: readonly InstantSource[],
  bound?: StampBound,
): Promise<BorrowPreview | null> {
  try {
    return (
      await own.read(async (c) => {
        const req = instantRequest(t, 0n, await chainValidUntil(c, 'borrowInstant'), bound);
        const r = await c.readContract({ address: diamond, ...previewBorrowCall(req, sources, own.account) });
        return previewFrom(r, sources);
      })
    ).value;
  } catch {
    return null;
  }
}

/** What a review shows, as one key: a re-read that differs is a change. */
export function borrowNowKey(r: BorrowNowReview): string {
  const s = r.state;
  const fills = (p: { total: bigint; collateralLocked: bigint; fills: readonly PlannedFill[] }) =>
    `${p.total}:${p.collateralLocked}:${p.fills.map((f) => `${sourceKey(f.source)}=${f.amount}@${f.rateBps}`).join(',')}`;
  const state = s.kind === 'plan' ? `plan:${fills(s.plan)}` : s.kind === 'needs-approval' && s.preview !== null ? `needs-approval:${fills(s.preview.plan)}` : s.kind;
  const lif = r.lif === null ? 'lif?' : `lif:${r.lif.firstPeriodBps}:${r.lif.firstPeriodDays}:${r.lif.yearlyBps}`;
  const signed = (r.signedFills ?? []).map((f) => `${f.order.orderHash}:${f.amount}:${f.collateral}:${f.rateBps}:${f.fee ?? '?'}`).join(',');
  const signedState = r.signed === undefined ? 'off' : r.signed.kind === 'unread' ? `unread:${r.signed.why}` : r.signed.kind;
  return [state, r.walletPart, walletDrawCeiling(r), r.approvalSteps, r.sources.length, r.searchComplete ? 'all' : 'some', r.risk ?? '', lif, stampBasisKey(r), signedState, signed, r.grouping ?? ''].join('|');
}
