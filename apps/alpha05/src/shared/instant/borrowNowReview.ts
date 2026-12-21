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
  orderSources,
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
  NO_INSTANT_PLAN,
} from './borrowNow';
import { groupedBorrowOn, readSignedSources, splitSigned, type SignedState } from './signedSources';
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
    offers.ids.map((id) => readOffer(c, diamond, id).then((o) => offerCandidate(id, o, t.lending, t.collateral, borrower, t.maxRateBps, t), failed)),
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
  // The signed orders the borrow fills whole, walked with the standing
  // sources in rate order; what they leave is the instant borrow's.
  const split = signed.kind === 'read' && signed.sources.length > 0 ? splitSigned(signed.sources, found.found, t.amount, t.collateralOffered, Number.POSITIVE_INFINITY) : null;
  const signedFills = split?.signed ?? [];
  const grouping = signed.kind === 'read' && signedFills.length > 0 ? signed.grouping : null;
  const it: BorrowNowTerms = split === null || signedFills.length === 0 ? t : { ...t, amount: split.restAmount, collateralOffered: split.restCollateral };
  const signedCollateral = split === null ? 0n : split.signedCollateral;
  // The list names no more sources than this network lets one borrow name
  // (#3985), and the estimate stops where the fill bound stops (#4067), so
  // it never shows more covered than one transaction can fill.
  const sources = orderSources(found.found, it.order, config.maxSources).map((x) => x.source);
  const choice = sourceChoice(found.found, it.amount, it.order, spreadForOther(it), config);
  // The instant borrow draws the vault's free collateral first, then the
  // wallet; a signed fill takes its collateral from the wallet.
  const fromVault = free < it.collateralOffered ? free : it.collateralOffered;
  const instantWalletPart = it.collateralOffered - fromVault;
  const walletPart = instantWalletPart + signedCollateral;
  const approvalNeeded = walletPart > 0n && allowance < walletPart;
  // The prompts the approval takes: one, or two where the token must be set
  // to zero first.
  const approvalSteps = approvalNeeded
    ? (await allowanceSteps({ accepts: (amount) => own.read((c) => tokenAcceptsApproval(c, t.collateral, account, diamond, amount)).then((x) => x.value) }, allowance, walletPart))
        .length
    : 0;
  const base = {
    terms: t,
    sources,
    searchComplete,
    choice,
    maxFills: config.maxFills,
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
    signedFills,
    grouping,
    instantTerms: it,
    readAt: Date.now(),
  };
  // A wallet short of the whole collateral may still cover a part fill: each
  // fill draws only its own share, so the simulation decides, and the
  // shortfall is the answer only where it refuses. A signed fill is whole,
  // so with signed fills the wallet must hold all of its part.
  const short = walletHas < walletPart ? ({ kind: 'short-collateral', have: walletHas, need: walletPart } as const) : null;
  if (signedFills.length > 0) {
    if (short !== null) return { ...base, state: short };
    // Nothing left for the instant market, or it cannot add to the signed
    // fills: the batch sends no instant borrow.
    if (it.amount === 0n || !config.enabled || sources.length === 0) return { ...base, state: { kind: 'plan', plan: NO_INSTANT_PLAN } };
  } else {
    if (!config.enabled) return { ...base, state: { kind: 'market-off' } };
    if (sources.length === 0) return { ...base, state: { kind: searchComplete ? 'no-source' : 'none-found' } };
  }
  // The instant borrow is asked alone, with the allowance it will find once
  // the signed fills have drawn theirs.
  const instantAllowance = allowance > signedCollateral ? allowance - signedCollateral : 0n;
  let override: StateOverride | undefined;
  if (instantWalletPart > 0n && instantAllowance < instantWalletPart) {
    const found = await own.read((c) => findAllowanceOverride(c, t.collateral, account, diamond, instantWalletPart)).then((x) => x.value);
    // Without a way to ask before the approval exists, the approval comes
    // first, unless the wallet holds none of the collateral at all.
    if (found === null) {
      if (short !== null && walletHas === 0n) return { ...base, state: short };
      return { ...base, state: { kind: 'needs-approval', preview: await readBorrowPreview(own, diamond, it, sources, bound) } };
    }
    override = found;
  }
  const asked = await askPlan(own, diamond, it, sources, override, undefined, bound);
  if (signedFills.length > 0) {
    // The signed fills stand on their own: an instant market that fills
    // nothing leaves the batch without its step, and a refusal is the
    // instant borrow's, stated as it is.
    if (asked.kind === 'no-source' || asked.kind === 'market-off') return { ...base, state: { kind: 'plan', plan: NO_INSTANT_PLAN } };
    return { ...base, state: asked };
  }
  // Nothing filled from what was read is "none known" only when the search
  // saw every source.
  const state: BorrowNowState = asked.kind === 'no-source' && !searchComplete ? { kind: 'none-found' } : asked;
  return { ...base, state: short !== null && state.kind !== 'plan' ? short : state };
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
  const fills = (p: { total: bigint; collateralLocked: bigint; fills: readonly { amount: bigint; rateBps: bigint }[] }) =>
    `${p.total}:${p.collateralLocked}:${p.fills.map((f) => `${f.amount}@${f.rateBps}`).join(',')}`;
  const state = s.kind === 'plan' ? `plan:${fills(s.plan)}` : s.kind === 'needs-approval' && s.preview !== null ? `needs-approval:${fills(s.preview.plan)}` : s.kind;
  const lif = r.lif === null ? 'lif?' : `lif:${r.lif.firstPeriodBps}:${r.lif.firstPeriodDays}:${r.lif.yearlyBps}`;
  const signed = (r.signedFills ?? []).map((f) => `${f.order.orderHash}:${f.amount}:${f.collateral}:${f.rateBps}:${f.fee ?? '?'}`).join(',');
  const signedState = r.signed === undefined ? 'off' : r.signed.kind === 'unread' ? `unread:${r.signed.why}` : r.signed.kind;
  return [state, r.walletPart, walletDrawCeiling(r), r.approvalSteps, r.sources.length, r.searchComplete ? 'all' : 'some', r.risk ?? '', lif, stampBasisKey(r), signedState, signed, r.grouping ?? ''].join('|');
}
