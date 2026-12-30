/**
 * OFF-63 — the desk's match band: when a market's two sides overlap (the
 * highest borrower rate is at or above the lowest lender rate), anyone may
 * match a lender's offer against a borrower's request with
 * `OfferMatchFacet.matchOffers`, which opens the loan between the two who
 * posted them at the middle of the two rates. The one who sends the match
 * takes no side of the loan, moves none of its own funds and pays the gas;
 * the protocol pays it a share of the loan initiation fee the borrower pays
 * (`getLifMatcherFeeBps`, out of `getLoanInitiationFeeBps` of the matched
 * amount), and only if the match lands.
 *
 * The band never offers a pair the protocol has not confirmed: each
 * candidate pair is asked of `previewMatch`, which runs `matchOffers`'s own
 * checks in its order (the pause, the sender's sanctions screen, the
 * matching switch, the two offers' terms, the sender's matching capacity,
 * the loan's cadence and both makers' price-move guards) and answers with
 * the amount, the rate and the collateral a match would lock. The matching
 * switch (`getPartialFillEnabled`) is read and stated on its own, so a
 * network where it is off says so rather than showing no band.
 *
 * The share is stated as an upper bound: the borrower's fee discount, which
 * the protocol resolves only at the match, lowers the fee and the share
 * with it. The outcome is measured from the transaction's own logs: the
 * `OfferMatched` event for this pair and this sender, and the lending-token
 * transfers that reached the sender's wallet or its vault.
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { ConfigFacetABI, FeeLevelsFacetABI, MatchPreviewFacetABI, OfferMatchFacetABI, ServiceCapacityFacetABI, VaultFactoryFacetABI, VaultOutflowFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import type { BookRow, PairRow } from '../offers/book';
import { lifFeeOf, lifTermsOf, sameLifTerms, type LifTerms } from '../offers/initiationFee';
import { answerOrNull } from '../reads/answer';
import { screenOutage } from '../sanctions/posture';
import type { Receipt, ReceiptRow } from '../receipt/types';
import { missing, type LegOutcome } from '../tx/outcome';
import { askThrough } from '../tx/simulate';
import { formatBps, shortAddress } from '../ui/format';
import type { DeskLadder } from './markets';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

export const MATCH = OfferMatchFacetABI as Abi;
/** #4734 — `previewMatch` is on MatchPreviewFacet (split off OfferMatchFacet for EIP-170 room). */
export const MATCH_PREVIEW = MatchPreviewFacetABI as Abi;
const OUTFLOW = VaultOutflowFacetABI as Abi;
/** The `VaultOutflow` class of a payment to the actor of an action (a
 *  matcher's share of the initiation fee): `OutflowClass.Incentive`. */
export const INCENTIVE_CLASS = 8;
const FEE_LEVELS = FeeLevelsFacetABI as Abi;
const CONFIG = ConfigFacetABI as Abi;
const CAPACITY = ServiceCapacityFacetABI as Abi;
const VAULTS = VaultFactoryFacetABI as Abi;
const ZERO = '0x0000000000000000000000000000000000000000';

/** How many overlapping pairs the band asks the protocol about, best
 *  priced first. */
export const MATCH_PAIRS = 12;

/** `ServiceCapacityRole.Solver`: the role a match is counted against. */
const SOLVER_ROLE = 0;

/** `LibOfferMatch.MatchError`, in the contract's order (the ordinal the
 *  previews return indexes this list). `matchBand.test.ts` pins it to the
 *  Solidity enum, so a member added there fails the test until it is named
 *  here; the words are keyed by name below, never by position. */
export const MATCH_ERRORS = [
  'Ok',
  'AssetMismatch',
  'AssetTypeMismatch',
  'DurationMismatch',
  'AmountNoOverlap',
  'RateNoOverlap',
  'CollateralBelowRequired',
  'OfferAccepted',
  'WrongOfferType',
  'HFTooLow',
  'LtvAboveTier',
  'SelfTrade',
  'OfferExpired',
  'AonRequiresFullFill',
  'RefinanceTagged',
  'RefinanceCarryOverCollateralShortfall',
  'SaleVehicleTagged',
  'OffsetVehicleTagged',
  'CapacityExhausted',
  'Paused',
  'Sanctioned',
  'MatcherDisabled',
  'LifecycleTermsMismatch',
  'CadenceNotAdmitted',
  'PriceGuardRefused',
  'TermsTooFresh',
  'CollectionParent',
  'TermsNotAccepted',
  'ReferenceUnavailable',
  'ReferenceUnusual',
  'NetworkClosing',
  'OfferHolderFlagged',
  'TakeoverOffer',
  'ExposureLimitReached',
  'PledgeRecordShort',
  'OpeningStampOutsideBound', // #4475
  'RentalNotMatchable',
  'LendingLimitReached',
  'LoanAssetPaused',
  'AssetsNotAsAgreed',
  'PayeeHasNoVault',
] as const;
export type MatchErrorName = (typeof MATCH_ERRORS)[number];

export const MATCH_OK = MATCH_ERRORS.indexOf('Ok');

/** The app's own code beside the protocol's: `Sanctioned` where the opening
 *  screen can't be read and the sender is not flagged. */
export const MATCH_SCREEN_UNAVAILABLE = -1;

/** The preview's code, with `Sanctioned` told apart: it answers both for a
 *  flagged sender and for a screen that can't be read. */
export async function matchCodeOf(c: PublicClient, diamond: Hex, sender: Hex, code: number, blockNumber: bigint): Promise<number> {
  if (MATCH_ERRORS[code] !== 'Sanctioned') return code;
  return (await screenOutage(c, diamond, [sender], blockNumber)) ? MATCH_SCREEN_UNAVAILABLE : code;
}

/** The words for each refusal, by name. */
const REFUSAL: Readonly<Record<MatchErrorName, CopyKey>> = {
  Ok: 'matchBand.codeOk',
  AssetMismatch: 'matchBand.codeAsset',
  AssetTypeMismatch: 'matchBand.codeAssetType',
  DurationMismatch: 'matchBand.codeDuration',
  AmountNoOverlap: 'matchBand.codeAmount',
  RateNoOverlap: 'matchBand.codeRate',
  CollateralBelowRequired: 'matchBand.codeCollateral',
  OfferAccepted: 'matchBand.codeTaken',
  WrongOfferType: 'matchBand.codeSide',
  HFTooLow: 'matchBand.codeHealth',
  LtvAboveTier: 'matchBand.codeLtv',
  SelfTrade: 'matchBand.codeSelf',
  OfferExpired: 'matchBand.codeExpired',
  AonRequiresFullFill: 'matchBand.codeAon',
  RefinanceTagged: 'matchBand.codeRefinance',
  RefinanceCarryOverCollateralShortfall: 'matchBand.codeCarryOver',
  SaleVehicleTagged: 'matchBand.codeSale',
  OffsetVehicleTagged: 'matchBand.codeOffset',
  CapacityExhausted: 'matchBand.codeCapacity',
  Paused: 'matchBand.codePaused',
  Sanctioned: 'matchBand.codeSanctioned',
  MatcherDisabled: 'matchBand.codeSwitch',
  LifecycleTermsMismatch: 'matchBand.codeTerms',
  CadenceNotAdmitted: 'matchBand.codeCadence',
  PriceGuardRefused: 'matchBand.codeGuard',
  TermsTooFresh: 'matchBand.codeFresh',
  CollectionParent: 'matchBand.codeCollectionParent',
  TermsNotAccepted: 'matchBand.codeTermsNotAccepted',
  ReferenceUnavailable: 'matchBand.codeReferenceUnavailable',
  ReferenceUnusual: 'matchBand.codeReferenceUnusual',
  NetworkClosing: 'matchBand.codeNetworkClosing',
  OfferHolderFlagged: 'matchBand.codeOfferHolderFlagged',
  TakeoverOffer: 'matchBand.codeTakeover',
  ExposureLimitReached: 'matchBand.codeExposure',
  PledgeRecordShort: 'matchBand.codePledgeShort',
  OpeningStampOutsideBound: 'matchBand.codeOpeningStamp',
  RentalNotMatchable: 'matchBand.codeRental',
  LendingLimitReached: 'matchBand.codeLendingLimit',
  LoanAssetPaused: 'matchBand.codeAssetPaused',
  AssetsNotAsAgreed: 'matchBand.codeAssetsMoved',
  PayeeHasNoVault: 'matchBand.codePayeeNoVault',
};

/** Why the protocol refuses a pair, in words. */
export function refusalText(code: number, copy: Copy): string {
  if (code === MATCH_SCREEN_UNAVAILABLE) return copy.text('matchBand.codeScreenUnavailable');
  const name = MATCH_ERRORS[code];
  return name ? copy.text(REFUSAL[name]) : copy.format('matchBand.codeOther', { code: String(code) });
}

/** A lender's offer and a borrower's request whose rates overlap. */
export interface MatchPair {
  ask: PairRow;
  bid: PairRow;
}

export function pairKey(p: Pick<MatchPair, 'ask' | 'bid'>): string {
  return `${p.ask.id}-${p.bid.id}`;
}

/**
 * Whether two offers' rate ranges meet, by the protocol's own match rule: the
 * higher of the two floors must not be above the lower of the two ceilings.
 * The ladder's overlap is weaker (a lender's floor at or below a borrower's
 * ceiling), so a crossed ladder can hold no pair a match accepts.
 */
export function ratesMeet(ask: Pick<BookRow, 'interestRateBps' | 'interestRateBpsMax'>, bid: Pick<BookRow, 'interestRateBps' | 'interestRateBpsMax'>): boolean {
  const lo = ask.interestRateBps > bid.interestRateBps ? ask.interestRateBps : bid.interestRateBps;
  const hi = ask.interestRateBpsMax < bid.interestRateBpsMax ? ask.interestRateBpsMax : bid.interestRateBpsMax;
  return lo <= hi;
}

/** The pairs a crossed ladder offers to match. `crossed` repeats the
 *  ladder's own overlap, so an empty list can say why it is empty;
 *  `ownLeftOut` says a pair was left out because the viewer posted one of
 *  its offers. */
export interface OverlapPairs {
  pairs: MatchPair[];
  more: boolean;
  crossed: boolean;
  ownLeftOut: boolean;
}

/** Whether `viewer` posted either offer of the pair. Matching such a pair
 *  would make the viewer the lender or the borrower, with its own funds in
 *  the loan, so the band never offers it as a gas-only match. */
export function makesPair(pair: Pick<MatchPair, 'ask' | 'bid'>, viewer: string | null): boolean {
  if (viewer === null) return false;
  const v = viewer.toLowerCase();
  return pair.ask.creator.toLowerCase() === v || pair.bid.creator.toLowerCase() === v;
}

/**
 * The overlapping pairs on a ladder, best priced first: every lender offer
 * whose rate is at or below the highest borrower rate, against every
 * borrower request whose rate is at or above the lowest lender rate, ordered
 * by how far each side sits from its best (the best ask against the best bid
 * first). A pair is kept only where the two rate ranges meet (`ratesMeet`),
 * and a pair from one wallet is left out: the protocol never matches a
 * wallet with itself. A pair holding an offer `viewer` posted is left out
 * too (`makesPair`), and `ownLeftOut` says so. At most `limit` pairs; `more`
 * says others stand behind.
 */
export function overlapPairs(ladder: Pick<DeskLadder, 'asks' | 'bids' | 'crossed'>, viewer: string | null, limit = MATCH_PAIRS): OverlapPairs {
  if (!ladder.crossed) return { pairs: [], more: false, crossed: false, ownLeftOut: false };
  const bestBid = ladder.bids[0]?.rateBps;
  const bestAsk = ladder.asks[0]?.rateBps;
  if (bestBid === undefined || bestAsk === undefined) return { pairs: [], more: false, crossed: false, ownLeftOut: false };
  const asks = ladder.asks.filter((s) => s.rateBps <= bestBid).flatMap((s) => s.offers);
  const bids = ladder.bids.filter((s) => s.rateBps >= bestAsk).flatMap((s) => s.offers);
  const all: { pair: MatchPair; rank: number; i: number }[] = [];
  let ownLeftOut = false;
  asks.forEach((ask, i) =>
    bids.forEach((bid, j) => {
      if (ask.creator.toLowerCase() === bid.creator.toLowerCase()) return;
      if (!ratesMeet(ask, bid)) return;
      if (makesPair({ ask, bid }, viewer)) {
        ownLeftOut = true;
        return;
      }
      all.push({ pair: { ask, bid }, rank: i + j, i });
    }),
  );
  all.sort((a, b) => a.rank - b.rank || a.i - b.i);
  return { pairs: all.slice(0, limit).map((x) => x.pair), more: all.length > limit, crossed: true, ownLeftOut };
}

/** The protocol's answer for one pair. */
export interface PairVerdict {
  code: number;
  amount: bigint;
  rateBps: bigint;
  collateral: bigint;
}

/** The settings a match turns on, read at one block. Null where a read was
 *  refused. */
export interface MatchSettings {
  /** The matching switch (`getPartialFillEnabled`). */
  switchOn: boolean | null;
  /** The initiation fee's term rule (#3649). */
  lif: LifTerms | null;
  /** The matcher's slice of the opening fee charged (`getLifMatcherFeeBps`,
   *  #4226), paid only to a sender who is neither party to the loan. */
  matcherBps: bigint | null;
  /** Whether a matching-capacity limit is in force (the solver curve has a
   *  free tier); null when unread. */
  capacityLimited: boolean | null;
}

export interface MatchBandRead {
  settings: MatchSettings;
  /** One per pair asked, in order; null where the preview was refused. */
  verdicts: (PairVerdict | null)[];
}

function verdictFrom(v: unknown): PairVerdict | null {
  if (v === null || typeof v !== 'object') return null;
  const r = v as { errorCode?: number | bigint; matchAmount?: bigint; matchRateBps?: bigint; reqCollateral?: bigint };
  if (r.errorCode === undefined || r.matchAmount === undefined || r.matchRateBps === undefined || r.reqCollateral === undefined) return null;
  return { code: Number(r.errorCode), amount: r.matchAmount, rateBps: r.matchRateBps, collateral: r.reqCollateral };
}

export async function readMatchSettings(c: PublicClient, diamond: Hex, blockNumber: bigint): Promise<MatchSettings> {
  const at = { blockNumber };
  const read = <T>(abi: Abi, functionName: string, args: readonly unknown[] = []) =>
    answerOrNull(c.readContract({ address: diamond, abi, functionName, args, ...at }) as Promise<T>);
  const [switchOn, lifRaw, matcherBps, curve] = await Promise.all([
    read<boolean>(CONFIG, 'getPartialFillEnabled'),
    read<readonly bigint[]>(FEE_LEVELS, 'getLoanInitiationFee'),
    read<bigint>(CONFIG, 'getLifMatcherFeeBps'),
    read<{ freeTier: bigint }>(CAPACITY, 'getCapacityCurve', [SOLVER_ROLE]),
  ]);
  const lif = lifRaw === null ? null : lifTermsOf(lifRaw);
  return { switchOn, lif, matcherBps, capacityLimited: curve === null ? null : curve.freeTier > 0n };
}

export async function readPairVerdict(c: PublicClient, diamond: Hex, pair: MatchPair, sender: Hex, blockNumber: bigint): Promise<PairVerdict | null> {
  const v = await answerOrNull(
    c.readContract({ address: diamond, abi: MATCH_PREVIEW, functionName: 'previewMatch', args: [pair.ask.id, pair.bid.id, sender, sender], blockNumber }),
  );
  const verdict = verdictFrom(v);
  return verdict && { ...verdict, code: await matchCodeOf(c, diamond, sender, verdict.code, blockNumber) };
}

/** The settings and every pair's verdict, at one block, as `sender` would
 *  send the match. The pairs are asked only while the switch is on. */
export async function readMatchBand(c: PublicClient, diamond: Hex, pairs: readonly MatchPair[], sender: Hex): Promise<MatchBandRead> {
  const blockNumber = await c.getBlockNumber();
  const settings = await readMatchSettings(c, diamond, blockNumber);
  if (settings.switchOn !== true) return { settings, verdicts: pairs.map(() => null) };
  const verdicts = await Promise.all(pairs.map((p) => readPairVerdict(c, diamond, p, sender, blockNumber)));
  return { settings, verdicts };
}

/** What the band shows, from a read. */
export type BandState =
  | { kind: 'switch-unread' }
  | { kind: 'switch-off' }
  | { kind: 'no-overlap' }
  /** The ladder's sides cross, but no lender's rate range meets a
   *  borrower's, so the protocol would refuse every pair. */
  | { kind: 'no-rate' }
  /** Every pair whose ranges meet holds an offer the viewer posted. */
  | { kind: 'own-only' }
  /** A pair the protocol confirms; `top` is the best-priced pair's refusal
   *  when that pair is not the one offered. */
  | { kind: 'ready'; pair: MatchPair; verdict: PairVerdict; top: { pair: MatchPair; code: number | null } | null }
  /** No pair checked can be matched now; the best-priced pair's reason. */
  | { kind: 'none'; pair: MatchPair; code: number | null };

export function bandState(found: Pick<OverlapPairs, 'pairs' | 'crossed' | 'ownLeftOut'>, read: MatchBandRead): BandState {
  const { pairs } = found;
  if (read.settings.switchOn === null) return { kind: 'switch-unread' };
  if (!read.settings.switchOn) return { kind: 'switch-off' };
  if (pairs.length === 0) return { kind: found.ownLeftOut ? 'own-only' : found.crossed ? 'no-rate' : 'no-overlap' };
  const first = pairs.findIndex((_, i) => read.verdicts[i]?.code === MATCH_OK);
  const topCode = read.verdicts[0]?.code ?? null;
  if (first < 0) return { kind: 'none', pair: pairs[0]!, code: topCode };
  return {
    kind: 'ready',
    pair: pairs[first]!,
    verdict: read.verdicts[first]!,
    top: first === 0 ? null : { pair: pairs[0]!, code: topCode },
  };
}

/** The most the sender's share can be for a match of `amount` over a term
 *  of `termDays` (#4226): the matcher's slice of the list initiation fee at
 *  that term (#3649: the fee is term-scaled), rounded down as the protocol
 *  rounds it. The protocol sizes the slice on the fee the borrower is
 *  charged, so a borrower's fee discount or invitation reduction can only
 *  lower it. It is paid only to a sender who is neither party to the loan. */
export function shareAtMost(amount: bigint, lif: LifTerms, termDays: bigint, matcherBps: bigint): bigint {
  return (lifFeeOf(amount, lif, termDays) * matcherBps) / 10_000n;
}

/** The review of one match, read at one block. */
export interface MatchReview {
  identity: string;
  pair: MatchPair;
  /** The wallet the match would be sent from. */
  sender: Hex;
  verdict: PairVerdict | null;
  settings: MatchSettings;
  /** The sender's vault, where a share lands when the sender has protected
   *  mode on; null when it has none or the read was refused. */
  vault: Hex | null;
  dryRun: Refusal | null | 'unread';
  readAt: number;
}

/** What stops the match, in words (empty when nothing does). */
export function matchBlockers(r: Pick<MatchReview, 'pair' | 'sender' | 'verdict' | 'settings' | 'dryRun'>, copy: Copy): string[] {
  const { text, format } = copy;
  // The receipt describes a third party's gas-only match; a sender who
  // posted either offer would put its own funds into the loan instead.
  if (makesPair(r.pair, r.sender)) return [text('matchBand.ownPair')];
  if (r.settings.switchOn === null) return [text('matchBand.switchUnread')];
  if (!r.settings.switchOn) return [text('matchBand.switchOff')];
  if (r.verdict === null) return [text('matchBand.previewUnread')];
  if (r.verdict.code !== MATCH_OK) return [format('matchBand.refused', { reason: refusalText(r.verdict.code, copy) })];
  if (r.dryRun === 'unread') return [text('matchBand.dryRunUnread')];
  if (r.dryRun !== null) return [format('matchBand.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}

export async function readMatchReview(own: OwnStateClient, diamond: Hex, pair: MatchPair, identity: string, copy: Copy): Promise<MatchReview> {
  const sender = own.account;
  const { verdict, settings, vault } = await own
    .read(async (c: PublicClient) => {
      const blockNumber = await c.getBlockNumber();
      const [s, v, vaultAt] = await Promise.all([
        readMatchSettings(c, diamond, blockNumber),
        readPairVerdict(c, diamond, pair, sender, blockNumber),
        answerOrNull(c.readContract({ address: diamond, abi: VAULTS, functionName: 'getUserVaultAddress', args: [sender], blockNumber }) as Promise<Hex>),
      ]);
      return { verdict: v, settings: s, vault: vaultAt === null || vaultAt.toLowerCase() === ZERO ? null : vaultAt };
    })
    .then((x) => x.value);
  const base: MatchReview = { identity, pair, sender, verdict, settings, vault, dryRun: null, readAt: Date.now() };
  if (matchBlockers(base, copy).length > 0) return base;
  const dry = await askThrough(own, (c) =>
    c.simulateContract({ address: diamond, abi: MATCH, functionName: 'matchOffers', args: [pair.ask.id, pair.bid.id], account: sender }),
  );
  return { ...base, dryRun: dry.kind === 'answered' ? null : dry.kind === 'reverted' ? refusalFromError(dry.error) : 'unread', readAt: Date.now() };
}

/** What a re-read found changed, in words, or null. The amount and collateral
 *  the protocol would match move with prices; the open review restates them
 *  (`figures` false) and only the check at Confirm compares them. */
export function matchChanged(a: MatchReview, b: MatchReview, copy: Pick<CopyAccess, 'text'>, figures = true): string | null {
  const { text } = copy;
  const va = a.verdict;
  const vb = b.verdict;
  if (
    (va === null) !== (vb === null) ||
    (va && vb && (va.code !== vb.code || va.rateBps !== vb.rateBps || (figures && (va.amount !== vb.amount || va.collateral !== vb.collateral))))
  )
    return text('matchBand.changedTerms');
  const sa = a.settings;
  const sb = b.settings;
  if (sa.switchOn !== sb.switchOn) return text('matchBand.changedSwitch');
  const lifMoved = sa.lif === null || sb.lif === null ? sa.lif !== sb.lif : !sameLifTerms(sa.lif, sb.lif);
  if (lifMoved || sa.matcherBps !== sb.matcherBps) return text('matchBand.changedShare');
  if (sa.capacityLimited !== sb.capacityLimited) return text('matchBand.changedCapacity');
  if ((a.dryRun === null) !== (b.dryRun === null) || (a.dryRun === 'unread') !== (b.dryRun === 'unread')) return text('matchBand.changedVerdict');
  return null;
}

/** Amount words, short or exact. */
export type AmountWords = (asset: Hex, v: bigint, exact?: boolean) => string;

/** The share line: what it is at most, or why it cannot be stated. */
export function shareText(amount: bigint, termDays: bigint, lending: Hex, s: MatchSettings, words: AmountWords, copy: Copy, exact = false): string {
  if (s.lif === null || s.matcherBps === null) return copy.text('matchBand.shareUnread');
  return copy.format('matchBand.shareAtMost', {
    amount: words(lending, shareAtMost(amount, s.lif, termDays, s.matcherBps), exact),
    pct: formatBps(s.matcherBps),
  });
}

/** The capacity line: whose capacity a match counts against, or that no
 *  limit is in force. */
export function capacityText(s: MatchSettings, copy: Copy): string {
  if (s.capacityLimited === null) return copy.text('matchBand.capacityUnread');
  return copy.text(s.capacityLimited ? 'matchBand.capacityYours' : 'matchBand.capacityNone');
}

export function matchReceipt(r: MatchReview, words: AmountWords, copy: Copy): Receipt {
  const { text, format } = copy;
  const { ask, bid } = r.pair;
  const lending = ask.lendingAsset;
  const rows: ReceiptRow[] = [
    {
      label: text('matchBand.rowPair'),
      value: {
        kind: 'text',
        text: format('matchBand.pair', {
          ask: ask.id.toString(),
          bid: bid.id.toString(),
          lender: shortAddress(ask.creator),
          borrower: shortAddress(bid.creator),
        }),
      },
      binding: true,
    },
  ];
  const v = r.verdict;
  if (v !== null && v.code === MATCH_OK) {
    rows.push(
      { label: text('matchBand.rowAmount'), value: { kind: 'text', text: words(lending, v.amount), exact: words(lending, v.amount, true) }, binding: true },
      { label: text('matchBand.rowRate'), value: { kind: 'text', text: format('matchBand.rate', { rate: formatBps(v.rateBps) }) }, binding: true },
      {
        label: text('matchBand.rowCollateral'),
        value: { kind: 'text', text: words(bid.collateralAsset, v.collateral), exact: words(bid.collateralAsset, v.collateral, true) },
        binding: true,
      },
      { label: text('matchBand.rowTerm'), value: { kind: 'text', text: format('matchBand.term', { days: ask.durationDays.toString() }) }, binding: true },
      {
        label: text('matchBand.rowShare'),
        value: {
          kind: 'text',
          text: shareText(v.amount, ask.durationDays, lending, r.settings, words, copy),
          exact: shareText(v.amount, ask.durationDays, lending, r.settings, words, copy, true),
        },
        binding: false,
      },
    );
  } else {
    rows.push({ label: text('matchBand.rowAmount'), value: { kind: 'unknown', why: text('matchBand.previewUnread') }, binding: true });
  }
  rows.push(
    { label: text('matchBand.rowYouPay'), value: { kind: 'text', text: text('matchBand.youPay') }, binding: false },
    { label: text('matchBand.rowCapacity'), value: { kind: 'text', text: capacityText(r.settings, copy) }, binding: false },
  );
  return {
    title: text('matchBand.reviewTitle'),
    rows,
    consequences: [text('matchBand.loanIsTheirs'), text('matchBand.shareConditional'), text('matchBand.race')],
    prompts: 1,
    readAt: r.readAt,
  };
}

/** The outcome, from the transaction's own logs: the match for this pair
 *  and this sender, and the share the lender's vault records paying to the
 *  sender's wallet or its vault. */
export function measureMatch(r: MatchReview, logs: readonly Log[], diamond: Hex, sender: Hex, words: AmountWords, copy: Copy): LegOutcome[] {
  const { text, format } = copy;
  const me = sender.toLowerCase();
  const events = parseEventLogs({ abi: MATCH, logs: logs as Log[], strict: false }).filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const matched = events.find((e) => {
    const a = e.args as { lenderOfferId?: bigint; borrowerOfferId?: bigint; matcher?: string };
    return e.eventName === 'OfferMatched' && a.lenderOfferId === r.pair.ask.id && a.borrowerOfferId === r.pair.bid.id && a.matcher?.toLowerCase() === me;
  });
  if (!matched) return [missing(text('matchBand.legMatch'), text('matchBand.legMissing'))];
  const a = matched.args as { loanId?: bigint; matchAmount?: bigint; matchRateBps?: bigint };
  const lending = r.pair.ask.lendingAsset;
  const legs: LegOutcome[] = [
    {
      status: 'done',
      label: format('matchBand.legOpened', {
        loan: (a.loanId ?? 0n).toString(),
        amount: words(lending, a.matchAmount ?? 0n),
        rate: formatBps(a.matchRateBps ?? 0n),
      }),
    },
  ];
  // The share is the lender vault's own record of an incentive payment in
  // the lending token, to the sender's wallet or (protected mode) its vault.
  // Reading that record, not token transfers, keeps an offer refund to a
  // sender who is also the lender, and the loan amount reaching a sender who
  // is also the borrower, out of the share.
  const lender = r.pair.ask.creator.toLowerCase();
  const to = new Set([me, ...(r.vault ? [r.vault.toLowerCase()] : [])]);
  const got = parseEventLogs({ abi: OUTFLOW, logs: logs as Log[], eventName: 'VaultOutflow', strict: false })
    .filter((l) => l.address.toLowerCase() === diamond.toLowerCase())
    .map((l) => l.args as { owner?: string; asset?: string; delivered?: bigint; to?: string; class_?: number })
    .filter(
      (x) =>
        Number(x.class_) === INCENTIVE_CLASS &&
        String(x.owner ?? '').toLowerCase() === lender &&
        String(x.asset ?? '').toLowerCase() === lending.toLowerCase() &&
        to.has(String(x.to ?? '').toLowerCase()),
    )
    .reduce((n, x) => n + (x.delivered ?? 0n), 0n);
  legs.push(
    got > 0n
      ? { status: 'done', label: format('matchBand.legShare', { amount: words(lending, got) }) }
      : missing(text('matchBand.legShareLabel'), text('matchBand.legNoShare')),
  );
  return legs;
}
