/**
 * OFF-41 / OFF-44 / OFF-50 — the chain reads an accept stands on. Every
 * figure here is the protocol's own answer through the connected wallet's
 * connection (the own rail), never the index: the offers open for a pair come
 * from the protocol's pair index, each offer's terms from `getOffer`, its
 * state from `getOfferState`, and what an acceptance would do for THIS
 * wallet from `previewAccept`, which is the source of truth for the amount
 * received, the rate, the collateral, the fee and the first refusal.
 */
import { erc20Abi, type Abi, type PublicClient } from 'viem';
import {
  MetricsFacetABI,
  ReadyBalanceFacetABI,
  OfferCancelFacetABI,
  OfferBookFacetABI,
  OfferPreviewFacetABI,
  CadenceAdmissionFacetABI,
  OracleFacetABI,
  RiskAccessFacetABI,
  RiskPreviewFacetABI,
  IntentPreviewFacetABI,
  ConfigFacetABI,
  VaultFactoryFacetABI,
} from '@vaipakam/contracts/abis';
import type { AtBlock } from '../tx/anchored';
import { answerOrNull, isContractAnswer } from '../reads/answer';
import type { StoredOffer } from './acceptTerms';
import { readOpeningState } from '../sanctions/posture';
import { readOfferSide, type OfferOwnership } from './parties';
import { ACCEPT_ERRORS, acceptErrorName, SCREEN_UNAVAILABLE, type AcceptErrorName } from './acceptErrors';

type Hex = `0x${string}`;

export const METRICS = MetricsFacetABI as Abi;
export const READY_BALANCE = ReadyBalanceFacetABI as Abi;
export const OFFER_CANCEL = OfferCancelFacetABI as Abi;
export const OFFER_BOOK = OfferBookFacetABI as Abi;
export const OFFER_PREVIEW = OfferPreviewFacetABI as Abi;
/** #4475 — the cadence rule's host: its refusals (`CadenceNotAllowed`,
 *  `PeriodicInterestDisabled`, ...) are declared here, not on the preview
 *  facet, so the preview's collected revert data decodes against this ABI. */
export const CADENCE_ADMISSION = CadenceAdmissionFacetABI as Abi;
export const ORACLE = OracleFacetABI as Abi;
export const RISK_ACCESS = RiskAccessFacetABI as Abi;
export const RISK_PREVIEW = RiskPreviewFacetABI as Abi;
/** `previewIntent` — on IntentPreviewFacet since #3843. */
export const INTENT_PREVIEW = IntentPreviewFacetABI as Abi;
export const CONFIG = ConfigFacetABI as Abi;
export const VAULT_FACTORY = VaultFactoryFacetABI as Abi;

/** `LibMetricsTypes.OfferState`, by enum position. */
export const OFFER_STATES = ['open', 'accepted', 'cancelled', 'sale-consumed', 'expired'] as const;
export type OfferState = (typeof OFFER_STATES)[number];

/** `LibVaipakam.LiquidityStatus`, by enum position. */
export const LIQUIDITY = ['liquid', 'illiquid'] as const;
export type Liquidity = (typeof LIQUIDITY)[number];

// The acceptance refusal codes live in their own module, free of any ABI
// import, so a test that runs outside the bundler can read them too.
export { ACCEPT_ERRORS, acceptErrorName, type AcceptErrorName };

/** The signed-order codes (#3552): reported only by
 *  `previewSignedOfferAccept`, the preview of a signed order's fill. */
const SIGNED_ONLY: ReadonlySet<AcceptErrorName> = new Set<AcceptErrorName>([
  'SignedOfferMalformed',
  'SignedOfferDeadlinePassed',
  'SignedOfferNonceUsed',
  'SignedOfferConsumed',
  'SignedOfferBadSignature',
  'SignedOfferUnsupportedShape',
  'SignedOfferMakerShort',
  'SignedOfferBelowMinimumValue',
  'SignedOfferBelowCancelFloor',
  'SignedOfferFeeAboveCap',
  'SignedOfferTakerNotAllowed',
  'SignedOfferCoSignatureInvalid',
  'SignedOfferTakerNotListed',
  'SignedOfferTakerListAndTaker',
  'SignedOfferOpenTimeWithoutTaker',
  'SignedOfferListTimeWithoutBoth',
  'SignedOfferOpenTimeNotAfterListTime',
  'SignedOfferListNotYetOpen',
]);

/** Codes this build reads with `previewAccept` and that call never reports:
 *  the retired vault-version code (#3204) and the signed-offer codes (#3552).
 *  Should one arrive from that call it reads as a refusal this build cannot
 *  name; the signed codes are stated only for a signed order's preview. */
const NOT_FROM_PREVIEW_ACCEPT: ReadonlySet<AcceptErrorName> = new Set<AcceptErrorName>([
  'RetiredVaultUpgradeRequired',
  'SignedOfferMalformed',
  'SignedOfferDeadlinePassed',
  'SignedOfferNonceUsed',
  'SignedOfferConsumed',
  'SignedOfferBadSignature',
  'SignedOfferUnsupportedShape',
  'SignedOfferMakerShort',
  'SignedOfferBelowMinimumValue',
  'SignedOfferBelowCancelFloor',
  'SignedOfferFeeAboveCap',
  'SignedOfferTakerNotAllowed',
  'SignedOfferCoSignatureInvalid',
  'SignedOfferTakerNotListed',
  'SignedOfferTakerListAndTaker',
  'SignedOfferOpenTimeWithoutTaker',
  'SignedOfferListTimeWithoutBoth',
  'SignedOfferOpenTimeNotAfterListTime',
  'SignedOfferListNotYetOpen',
]);

/** The refusal as the page states it: a code the preview that was read
 *  never reports reads as `Unrecognised`, every other code as itself.
 *  `signed` is true when the code came from a signed order's preview. */
export function statedAcceptError(code: AcceptErrorName, signed = false): AcceptErrorName {
  if (signed && SIGNED_ONLY.has(code)) return code;
  return NOT_FROM_PREVIEW_ACCEPT.has(code) ? 'Unrecognised' : code;
}

export interface AcceptPreview {
  /** The principal the loan records, before the initiation fee. */
  effectivePrincipal: bigint;
  interestRateBps: bigint;
  collateralAmount: bigint;
  /** The loan initiation fee, in the lending asset, taken from the principal. */
  lifEstimate: bigint;
  collateralResidualRefund: bigint;
  error: AcceptErrorName;
  /** #3722 — the part of the fee not charged because the acceptor is inside
   *  an inviter's referral period (already off `lifEstimate`). */
  referralCut: bigint;
}

type Raw = Record<string, unknown>;

export function storedOfferFrom(raw: Raw): StoredOffer {
  return {
    id: raw.id as bigint,
    creator: raw.creator as Hex,
    offerType: Number(raw.offerType),
    assetType: Number(raw.assetType),
    collateralAssetType: Number(raw.collateralAssetType),
    lendingAsset: raw.lendingAsset as Hex,
    collateralAsset: raw.collateralAsset as Hex,
    amount: raw.amount as bigint,
    amountMax: raw.amountMax as bigint,
    amountFilled: raw.amountFilled as bigint,
    interestRateBps: raw.interestRateBps as bigint,
    interestRateBpsMax: raw.interestRateBpsMax as bigint,
    collateralAmount: raw.collateralAmount as bigint,
    // A zero ceiling is the protocol's single-amount form (it collapses to
    // the floor), so it is stored as the floor.
    collateralAmountMax: (raw.collateralAmountMax as bigint) === 0n ? (raw.collateralAmount as bigint) : (raw.collateralAmountMax as bigint),
    collateralAmountFilled: raw.collateralAmountFilled as bigint,
    durationDays: raw.durationDays as bigint,
    dueBy: BigInt((raw.dueBy as bigint | number | undefined) ?? 0n),
    tokenId: raw.tokenId as bigint,
    collateralTokenId: raw.collateralTokenId as bigint,
    quantity: raw.quantity as bigint,
    collateralQuantity: raw.collateralQuantity as bigint,
    prepayAsset: raw.prepayAsset as Hex,
    useFullTermInterest: Boolean(raw.useFullTermInterest),
    allowsPartialRepay: Boolean(raw.allowsPartialRepay),
    allowsPrepayListing: Boolean(raw.allowsPrepayListing),
    allowsParallelSale: Boolean(raw.allowsParallelSale),
    refinanceTargetLoanId: raw.refinanceTargetLoanId as bigint,
    parallelSaleOrderHash: raw.parallelSaleOrderHash as Hex,
    periodicInterestCadence: Number(raw.periodicInterestCadence),
    fillMode: Number(raw.fillMode),
    lifecycleFlex: Number(raw.lifecycleFlex ?? 0),
    expiresAt: BigInt(raw.expiresAt as bigint | number),
    accepted: Boolean(raw.accepted),
    creatorFull: Boolean(raw.creatorFull),
  };
}

export function previewFrom(raw: Raw): AcceptPreview {
  return {
    effectivePrincipal: raw.effectivePrincipal as bigint,
    interestRateBps: raw.interestRateBps as bigint,
    collateralAmount: raw.collateralAmount as bigint,
    lifEstimate: raw.lifEstimate as bigint,
    collateralResidualRefund: raw.collateralResidualRefund as bigint,
    error: acceptErrorName(Number(raw.errorCode)),
    referralCut: raw.referralCut as bigint,
  };
}

const at = (b?: AtBlock) => (b ? { blockNumber: b.blockNumber } : {});

export async function readOffer(client: PublicClient, diamond: Hex, offerId: bigint, b?: AtBlock): Promise<StoredOffer> {
  const raw = (await client.readContract({
    address: diamond,
    abi: OFFER_CANCEL,
    functionName: 'getOffer',
    args: [offerId],
    ...at(b),
  })) as Raw;
  return storedOfferFrom(raw);
}

/** #4734 — the due date of each listed offer, for the lists built on the
 *  dashboard view, which does not carry it. Only a borrower's ERC-20 request
 *  can be dated, so every other offer is 0 without a read. A request's date
 *  is read from its stored record; a failed read is `null` (unknown), never
 *  0, so a caller never shows the stored term of a dated request as its term. */
export async function readOfferDueBys(
  client: PublicClient,
  diamond: Hex,
  offers: readonly { id: bigint; offerType: number; assetType: number }[],
): Promise<(bigint | null)[]> {
  return Promise.all(
    offers.map((o) =>
      o.offerType === OFFER_BORROWER && o.assetType === ASSET_ERC20 && o.id !== 0n
        ? readOffer(client, diamond, o.id).then(
            (s) => s.dueBy,
            () => null,
          )
        : Promise.resolve(0n),
    ),
  );
}
const OFFER_BORROWER = 1;
const ASSET_ERC20 = 0;

export async function readOfferState(client: PublicClient, diamond: Hex, offerId: bigint, b?: AtBlock): Promise<OfferState> {
  const s = Number(
    await client.readContract({
      address: diamond,
      abi: METRICS,
      functionName: 'getOfferState',
      args: [offerId],
      ...at(b),
    }),
  );
  return OFFER_STATES[s] ?? 'open';
}

/** `preview` as an acceptance meets it: the protocol's opening screen covers
 *  every party of the new loan, and a screen that can't be read for one of
 *  them refuses the acceptance, while the protocol's preview reports only a
 *  real flag. So each party's opening answer is read beside the preview. One
 *  that was not read stops the review too: an approval comes before the
 *  final dry run. */
export async function withOpeningScreen(client: PublicClient, diamond: Hex, parties: Promise<readonly Hex[]>, preview: Promise<AcceptPreview>, b?: AtBlock): Promise<AcceptPreview> {
  const answers = parties.then((ws) => Promise.all(ws.map((w) => readOpeningState(client, diamond, w, b?.blockNumber))));
  const [p, opening] = await Promise.all([preview, answers]);
  return p.error === 'None' && opening.some((o) => o === 'unavailable' || o === 'unknown') ? { ...p, error: SCREEN_UNAVAILABLE } : p;
}

export async function readPreview(client: PublicClient, diamond: Hex, offerId: bigint, acceptor: Hex, b?: AtBlock): Promise<AcceptPreview> {
  const preview = client
    .readContract({
      address: diamond,
      abi: OFFER_PREVIEW,
      functionName: 'previewAccept',
      args: [offerId, acceptor],
      ...at(b),
    })
    .then((raw) => previewFrom(raw as Raw));
  const parties = client
    .readContract({ address: diamond, abi: OFFER_CANCEL, functionName: 'getOffer', args: [offerId], ...at(b) })
    .then(async (raw) => [acceptor, ...(await readOfferSide(client, diamond, raw as OfferOwnership, b?.blockNumber))]);
  return withOpeningScreen(client, diamond, parties, preview, b);
}

/** #3443 — when an offer's terms become fillable: they must stand the
 *  protocol's minimum age (`getMinTermsAgeSec`) after `termsSetAt`, and a
 *  fill is judged against the block's time. All three are read at one block,
 *  so the wait left is the protocol's own figure at that block. */
export interface TermsAge {
  setAt: bigint;
  minAgeSec: bigint;
  /** The time of the block these were read at. */
  chainNow: bigint;
}

export async function readTermsAge(client: PublicClient, diamond: Hex, offerId: bigint): Promise<TermsAge> {
  const block = await client.getBlock();
  const b = { blockNumber: block.number };
  const [offer, minAgeSec] = await Promise.all([
    client.readContract({ address: diamond, abi: OFFER_CANCEL, functionName: 'getOffer', args: [offerId], ...b }) as Promise<Raw>,
    client.readContract({ address: diamond, abi: CONFIG, functionName: 'getMinTermsAgeSec', ...b }) as Promise<bigint>,
  ]);
  return { setAt: BigInt((offer.termsSetAt as bigint | undefined) ?? 0n), minAgeSec, chainNow: block.timestamp };
}

/** Seconds left at the read block before the terms may be filled; 0 when
 *  they already may (or carry no age). */
export function termsWaitSec(t: TermsAge): bigint {
  if (t.setAt === 0n) return 0n;
  const ready = t.setAt + t.minAgeSec;
  return ready > t.chainNow ? ready - t.chainNow : 0n;
}

export async function readLinkedLoanId(client: PublicClient, diamond: Hex, offerId: bigint, b?: AtBlock): Promise<bigint> {
  return (await client.readContract({
    address: diamond,
    abi: OFFER_CANCEL,
    functionName: 'getOfferLinkedLoanId',
    args: [offerId],
    ...at(b),
  })) as bigint;
}

/** #3336 / #4245 — whether the route `offerId` is bound to is dead, so the
 *  offer can never complete and anyone may cancel it
 *  (`OfferCancelFacet.isOfferRouteDead`): a loan-sale or offset offer whose
 *  position moved or whose route closed, a refinance request that moved or
 *  was replaced, or an offset or refinance request whose loan closed. False
 *  for every other offer; null when the contract gave no answer (a Diamond
 *  without the read). A failed source throws. */
export async function readOfferRouteDead(client: PublicClient, diamond: Hex, offerId: bigint, b?: AtBlock): Promise<boolean | null> {
  return answerOrNull(client.readContract({ address: diamond, abi: OFFER_CANCEL, functionName: 'isOfferRouteDead', args: [offerId], ...at(b) }) as Promise<boolean>);
}

/** The risk-access gate's answer for this acceptor (0 = open or the gate is
 *  off; 1 = risk tier too low; 2 = this pair needs a recorded consent; 3 =
 *  a strict-mode acknowledgement is missing; 4 = an illiquid pair the signed
 *  acceptance's acknowledgement once covered, which this app treats as 2:
 *  only a pair consent clears it, owner decision 2026-11-06). */
export async function readAcceptGate(client: PublicClient, diamond: Hex, offerId: bigint, acceptor: Hex, b?: AtBlock): Promise<number> {
  return Number(
    await client.readContract({
      address: diamond,
      abi: RISK_PREVIEW,
      functionName: 'previewOfferAcceptBlock',
      args: [offerId, acceptor],
      ...at(b),
    }),
  );
}

/** The risk-access block the offer's CREATOR faces on this offer now (the
 *  accept gate re-checks the creator first, and the combined preview returns
 *  the creator's code before the acceptor's), so a page can tell a lender-side
 *  block from one the connected wallet could act on. 0 = none. */
export async function readCreatorGate(client: PublicClient, diamond: Hex, offerId: bigint, b?: AtBlock): Promise<number> {
  return Number(
    await client.readContract({
      address: diamond,
      abi: RISK_PREVIEW,
      functionName: 'previewCreatorBlock',
      args: [offerId],
      ...at(b),
    }),
  );
}

export async function readRiskTermsHash(client: PublicClient, diamond: Hex): Promise<Hex> {
  return (await client.readContract({
    address: diamond,
    abi: RISK_ACCESS,
    functionName: 'getCurrentRiskTermsHash',
  })) as Hex;
}

/** A leg's liquidity on this network, as the protocol classifies it now. A
 *  price the protocol distrusts reverts; the caller reports that, never a
 *  guessed class. */
export async function readLiquidity(client: PublicClient, diamond: Hex, asset: Hex): Promise<Liquidity> {
  const s = Number(
    await client.readContract({
      address: diamond,
      abi: ORACLE,
      functionName: 'checkLiquidityOnActiveNetwork',
      args: [asset],
    }),
  );
  return LIQUIDITY[s] ?? 'illiquid';
}

/** The ratio of the borrowed value to the collateral value, in basis
 *  points, by the protocol's own valuation rule. */
export async function readPairLtvBps(client: PublicClient, diamond: Hex, borrowed: Hex, amount: bigint, collateral: Hex, collateralAmount: bigint): Promise<bigint> {
  return (await client.readContract({
    address: diamond,
    abi: ORACLE,
    functionName: 'calculateLTV',
    args: [borrowed, amount, collateral, collateralAmount],
  })) as bigint;
}

export async function readGraceSeconds(client: PublicClient, diamond: Hex, durationDays: bigint): Promise<bigint> {
  return (await client.readContract({
    address: diamond,
    abi: CONFIG,
    functionName: 'getEffectiveGraceSeconds',
    args: [durationDays],
  })) as bigint;
}

/** The protocol's share of the interest a lender earns, in basis points,
 *  under today's setting: each loan fixes the figure in force when it opens. */
export async function readTreasuryFeeBps(client: PublicClient, diamond: Hex): Promise<bigint> {
  return (await client.readContract({
    address: diamond,
    abi: CONFIG,
    functionName: 'getTreasuryFeeBps',
  })) as bigint;
}

export async function readVault(client: PublicClient, diamond: Hex, account: Hex, b?: AtBlock): Promise<Hex> {
  return (await client.readContract({
    address: diamond,
    abi: VAULT_FACTORY,
    functionName: 'getUserVaultAddress',
    args: [account],
    ...at(b),
  })) as Hex;
}

export interface WalletFunds {
  balance: bigint;
  allowance: bigint;
}

/** The wallet's balance of `token` and what it lets the protocol pull. */
/** Whether the token would accept `approve(spender, amount)` from `owner`
 *  now: a dry run, so a token that refuses a non-zero to non-zero change is
 *  found out before the wallet is asked. A dry run that cannot be answered
 *  counts as a refusal, which costs one extra prompt and never a failure. */
export async function tokenAcceptsApproval(client: PublicClient, token: Hex, owner: Hex, spender: Hex, amount: bigint): Promise<boolean> {
  return client.simulateContract({ address: token, abi: erc20Abi, functionName: 'approve', args: [spender, amount], account: owner }).then(
    () => true,
    () => false,
  );
}

export async function readWalletFunds(client: PublicClient, token: Hex, owner: Hex, spender: Hex): Promise<WalletFunds> {
  const [balance, allowance] = await Promise.all([
    client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [owner],
    }),
    client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [owner, spender],
    }),
  ]);
  return { balance, allowance };
}

/** One page of the protocol's pair index: the open offer ids for
 *  (lendingAsset, collateralAsset), with how many the index holds. */
export async function readPairOfferIds(client: PublicClient, diamond: Hex, lendingAsset: Hex, collateralAsset: Hex, limit: number): Promise<{ ids: bigint[]; total: bigint }> {
  const { rankings, total } = await readPairRankings(client, diamond, lendingAsset, collateralAsset, limit);
  return { ids: rankings.map((r) => r.id), total };
}

// stored-term: the protocol's ranking carries no date. Its readers keep only
// lender offers, which are never dated, before they read the term.
export interface PairRanking {
  id: bigint;
  offerType: number;
  amount: bigint;
  amountMax: bigint;
  interestRateBps: bigint;
  durationDays: bigint;
}

export async function readPairRankings(client: PublicClient, diamond: Hex, lendingAsset: Hex, collateralAsset: Hex, limit: number) {
  const [rankings, total] = (await client.readContract({
    address: diamond,
    abi: METRICS,
    functionName: 'getActiveOffersByAssetPairRanked',
    args: [lendingAsset, collateralAsset, 0n, BigInt(limit)],
  })) as readonly [readonly PairRanking[], bigint];
  return { rankings, total };
}

/**
 * #3744 — whether `account` may change open offer `offerId` (its terms, its
 * set-aside amount, its guard), asked of the protocol's one rule
 * (`requireOfferHolder`): the holder of the offer's position token, while it
 * and the creator still manage themselves. `null` when the read did not
 * answer; `false` when the rule refused. Never decided from `offer.creator`:
 * the right follows the token.
 */
export async function mayChangeOffer(c: PublicClient, diamond: Hex, offerId: bigint, account: Hex, blockNumber: bigint): Promise<boolean | null> {
  try {
    await c.readContract({ address: diamond, abi: OFFER_BOOK, functionName: 'requireOfferHolder', args: [offerId, account], blockNumber });
    return true;
  } catch (e) {
    if (isContractAnswer(e)) return false;
    return null;
  }
}
