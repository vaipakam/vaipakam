/**
 * #3761 — the "Borrow now" review's read: the standing sources on the pair,
 * the collateral the wallet supplies, and what `borrowInstant` gives in this
 * block, asked of the protocol itself from the borrower's wallet.
 */
import { erc20Abi, type PublicClient, type StateOverride } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import { refusalFromError } from '../eligibility/refusal';
import { readLenderIntents } from '../offers/intents';
import { readGraceSeconds, readOffer, readPairRankings, tokenAcceptsApproval } from '../offers/reads';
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
  orderSources,
  shortlist,
  forAmount,
  sourceChoice,
  DEFAULT_SPREAD_BPS,
  withOrder,
  planFrom,
  previewBorrowCall,
  previewFrom,
  type BorrowPreview,
  readInstantConfig,
  allocateSlots,
  eligibleSlots,
  walletDrawCeiling,
  type BorrowNowReview,
  type BorrowNowState,
  type BorrowNowTerms,
  type Candidate,
  type InstantSource,
} from './borrowNow';

import { boundFromStamp, readStampBasis, stampBasisKey, type StampBasis } from '../risk/openingStamp';
import { openingRisk, readOpenLimit, type OpeningRisk } from '../risk/riskChange';
import { readLtv } from '../post/postReview';
import { isShortTerm } from '../shortTerm/shortTerm';
import { readLateFeeSchedule } from '../whatIf/whatIf';
import type { StampBound } from '../risk/stampBound';

type Hex = `0x${string}`;

/** How many of the pair's offers are looked at as sources. */
const OFFER_PAGE = 200;
const OFFER_DETAILS = 40;

/** The standing sources for this borrow, cheapest first, and whether the
 *  search saw every one. A source the read cannot place is left out while
 *  others remain; the protocol judges every source it is given. When none
 *  remains and a source could not be read, the answer is unknown, not "no
 *  source", so the read throws and the review offers a retry instead of
 *  saying nothing is available. The search is bounded (the network's
 *  Auto-lend list up to its view cap, the pair's first offers), so
 *  `complete` is false when either list is longer than what was read: the
 *  review then never says no lender can take the borrow. */
export async function readSources(c: PublicClient, diamond: Hex, t: BorrowNowTerms, borrower: Hex, maxFills: number): Promise<{ complete: boolean; found: Candidate[] }> {
  const [intents, offers] = await Promise.all([readLenderIntents(c, diamond), readPairRankings(c, diamond, t.lending, t.collateral, OFFER_PAGE)]);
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
  const selection = shortlist(offers.rankings, t, maxFills, OFFER_DETAILS);
  const fromOffers = await Promise.all(
    selection.ids.map((id) => readOffer(c, diamond, id).then((o) =>
      o.expiresAt !== 0n && o.expiresAt <= intents.at ? null : offerCandidate(id, o, t.lending, t.collateral, borrower, t.maxRateBps, t), failed)),
  );
  const found = [...consented, ...fromOffers].filter((x): x is Candidate => x !== null);
  if (found.length === 0 && unread > 0) throw new Error(`${unread} borrow source(s) could not be read`);
  const complete = unread === 0 && !selection.truncated && BigInt(intents.scanned) >= intents.total && BigInt(offers.rankings.length) >= offers.total;
  return { complete, found: forAmount(found, t, maxFills) };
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
    return { kind: 'refused', code: r.code, reason: r.reason };
  }
  throw new Error(asked.reason);
}

export async function readBorrowNowReview(own: OwnStateClient, diamond: Hex, given: BorrowNowTerms, identity: string): Promise<BorrowNowReview> {
  const r = await readReview(own, diamond, given, identity);
  return { ...r, opening: await readOpening(own, diamond, r) };
}

/** #4531 — the plan's loan with the most borrowed per unit of collateral,
 *  valued by the protocol. A stated figure only: one that cannot be read is
 *  unknown and never holds a borrow. Null without a plan or a price. */
async function readOpening(own: OwnStateClient, diamond: Hex, r: Omit<BorrowNowReview, 'opening'>): Promise<OpeningRisk | null> {
  const fills = r.state.kind === 'plan' ? r.state.plan.fills : [];
  const stamp = r.stamp;
  if (fills.length === 0 || stamp === null || r.lendingClass !== 'liquid') return null;
  const top = fills.reduce((a, b) => (b.amount * a.collateral > a.amount * b.collateral ? b : a));
  const t = r.terms;
  const read = <T,>(fn: (c: PublicClient) => Promise<T>) =>
    own.read(fn).then(
      (x) => x.value,
      () => null,
    );
  const [ltv, limit] = await Promise.all([
    read((c) => readLtv(c, diamond, t.lending, top.amount, t.collateral, top.collateral)),
    read((c) => readOpenLimit(c, diamond, t.lending, t.collateral)),
  ]);
  if (ltv !== null && ltv.kind !== 'value') return null;
  return openingRisk(ltv === null ? null : ltv.bps, BigInt(stamp.lineBps), limit);
}

async function readReview(own: OwnStateClient, diamond: Hex, given: BorrowNowTerms, identity: string): Promise<Omit<BorrowNowReview, 'opening'>> {
  const t = withOrder(given);
  const account = own.account;
  const shortTerm = isShortTerm(t.termDays);
  const configRead = own.read((c) => readInstantConfig(c, diamond)).then((x) => x.value);
  const [config, found, free, allowance, walletHas, risk, lif, graceSeconds, lateFee, basis] = await Promise.all([
    configRead,
    configRead.then(({ maxFills }) => own.read((c) => readSources(c, diamond, t, account, maxFills)).then((x) => x.value)),
    own.read((c) => readFreeCollateral(c, diamond, account, t.collateral)).then((x) => x.value),
    own.read((c) => c.readContract({ address: t.collateral, abi: erc20Abi, functionName: 'allowance', args: [account, diamond] }) as Promise<bigint>).then((x) => x.value),
    own.read((c) => c.readContract({ address: t.collateral, abi: erc20Abi, functionName: 'balanceOf', args: [account] }) as Promise<bigint>).then((x) => x.value),
    readRiskNeed(own, diamond, t.lending, t.collateral),
    own.read((c) => readLifTerms(c, diamond)).then(
      (x) => x.value,
      () => null,
    ),
    // #4531 — every review states when the grace period ends; an unread one
    // is said to be. Only a short term states the late fee (#4546).
    own.read((c) => readGraceSeconds(c, diamond, BigInt(t.termDays))).then(
      (x) => x.value,
      () => null,
    ),
    shortTerm
      ? own.read((c) => readLateFeeSchedule(c, diamond)).then(
          (x) => x.value,
          () => null,
        )
      : null,
    // #4475 — both classes and the stamp, by the one read rule every route
    // shares (the admission probe the loan records; the instant market's
    // blue-chip rule admits collateral with no market price, which records
    // no stamp). A failed read fails the review.
    own.read((c) => readStampBasis(c, diamond, t.lending, t.collateral)).then((x) => x.value as StampBasis),
  ]);
  const { lendingClass, collateralClass, stamp } = basis;
  const bound = boundFromStamp(stamp);
  const searchComplete = found.complete && found.found.length <= config.maxSources;
  // The list names no more sources than this network lets one borrow name
  // (#3985), and the estimate stops where the fill bound stops (#4067), so
  // it never shows more covered than one transaction can fill.
  const sources = orderSources(found.found, t.order, config.maxSources).map((x) => x.source);
  const choice = sourceChoice(found.found, t.amount, t.order, spreadForOther(t), config);
  const fromVault = free < t.collateralOffered ? free : t.collateralOffered;
  const walletPart = t.collateralOffered - fromVault;
  const approvalNeeded = walletPart > 0n && allowance < walletPart;
  // The prompts the approval takes: one, or two where the token must be set
  // to zero first.
  const approvalSteps = approvalNeeded
    ? (await allowanceSteps({ accepts: (amount) => own.read((c) => tokenAcceptsApproval(c, t.collateral, account, diamond, amount)).then((x) => x.value) }, allowance, walletPart))
        .length
    : 0;
  const base = { terms: t, sources, searchComplete, choice, maxFills: config.maxFills, walletPart, allowance, approvalNeeded, approvalSteps, identity, risk, lif, graceSeconds, lateFee, stamp, lendingClass, collateralClass, readAt: Date.now() };
  if (!config.enabled) return { ...base, state: { kind: 'market-off' } };
  if (sources.length === 0) return { ...base, state: { kind: searchComplete ? 'no-source' : 'none-found' } };
  // A wallet short of the whole collateral may still cover a part fill: each
  // fill draws only its own share, so the simulation decides, and the
  // shortfall is the answer only where it refuses.
  const short = walletHas < walletPart ? ({ kind: 'short-collateral', have: walletHas, need: walletPart } as const) : null;
  let override: StateOverride | undefined;
  if (approvalNeeded) {
    const found = await own.read((c) => findAllowanceOverride(c, t.collateral, account, diamond, walletPart)).then((x) => x.value);
    // Without a way to ask before the approval exists, the approval comes
    // first, unless the wallet holds none of the collateral at all.
    if (found === null) {
      if (short !== null && walletHas === 0n) return { ...base, state: short };
      return { ...base, state: { kind: 'needs-approval', preview: await readBorrowPreview(own, diamond, t, sources, bound) } };
    }
    override = found;
  }
  const asked = await askPlan(own, diamond, t, sources, override, undefined, bound);
  // Nothing filled from what was read is "none known" only when the search
  // saw every source.
  const state: BorrowNowState = asked.kind === 'no-source' && !searchComplete ? { kind: 'none-found' } : asked;
  return { ...base, state: short !== null && state.kind !== 'plan' ? short : state };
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

/** What the reader agrees to, as one key: a re-read that differs is a change.
 *  The collateral the fills would lock is restated, not compared: it moves
 *  with prices, and the request sends its most (`collateralOffered`). */
export function borrowNowKey(r: BorrowNowReview): string {
  const s = r.state;
  const fills = (p: { total: bigint; fills: readonly { amount: bigint; rateBps: bigint }[] }) =>
    `${p.total}:${p.fills.map((f) => `${f.amount}@${f.rateBps}`).join(',')}`;
  const state = s.kind === 'plan' ? `plan:${fills(s.plan)}` : s.kind === 'needs-approval' && s.preview !== null ? `needs-approval:${fills(s.preview.plan)}` : s.kind;
  const lif = r.lif === null ? 'lif?' : `lif:${r.lif.firstPeriodBps}:${r.lif.firstPeriodDays}:${r.lif.yearlyBps}:${r.lif.yearlyLimitBps}`;
  const late = r.lateFee === null ? '' : `${r.lateFee.firstDayBps}:${r.lateFee.perDayBps}:${r.lateFee.capBps}`;
  return [state, r.terms.dueBy ?? '', r.terms.fullOnly ? 'full' : 'partial', r.walletPart, walletDrawCeiling(r), r.approvalSteps, r.sources.length, r.searchComplete ? 'all' : 'some', r.risk ?? '', lif, r.graceSeconds ?? '', late, stampBasisKey(r)].join('|');
}
