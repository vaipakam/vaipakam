/**
 * OFF-50 / OFF-17 — the terms an acceptor signs before a direct accept. The
 * protocol binds EVERY loan-affecting field of the stored offer to the
 * acceptor's signature, so a page that shows one figure and asks the wallet
 * to sign another cannot get past the contract. The terms are built only from
 * the offer as read from the chain, never from anything the reader typed, and
 * they record the combined Risk and Terms consent the review asked for.
 *
 * #3379 B3 part 2c-2: the accept is proven to the acceptor's OWN vault. The
 * wallet signs an EIP-712 `Accept` in the vault's domain ("Vaipakam Vault",
 * "1", the chain, the vault's address): what the accept sets aside in the
 * vault, the terms' nonce and deadline, then every other `AcceptTerms` field
 * but the acceptor (the vault's owner). The one builder of that message is
 * `@vaipakam/lib/acceptCommitment` ({@link acceptSigningRequest}); the
 * `acceptOffer` call still carries the whole `AcceptTerms` struct below.
 *
 * The struct's field list below is the call's argument, field for field; the
 * unit test reads the compiled `acceptOffer` ABI and refuses any drift.
 */
import { termAtFill as libTermAtFill } from '@vaipakam/lib/dueBy';
import type { AcceptTerms } from '../abi/contractStructs';
import { encodeAbiParameters, hashStruct, keccak256, type TypedDataDefinition, type TypedDataParameter } from 'viem';
import { ACCEPT_COMMITMENT_TYPES, acceptTypedData, type AcceptTermsLike } from '@vaipakam/lib/acceptCommitment';
import { TX_DEADLINE_SECONDS } from '@vaipakam/lib/txDeadline';
import type { OfferCollateral, SingleCollateral } from './offerCollateral';
import { NO_STAMP_BOUND, type StampBound } from '../risk/stampBound';

type Hex = `0x${string}`;

export const ZERO_ADDRESS: Hex = '0x0000000000000000000000000000000000000000';

/** The protocol's offer types and asset types, by their enum position. */
export const OFFER_LENDER = 0;
export const OFFER_BORROWER = 1;
export const ASSET_ERC20 = 0;

/** The `AcceptTerms` struct `acceptOffer` takes, as EIP-712-style fields
 *  (enums as uint8). It is the call's argument, not the signed type: the
 *  signature is over the vault `Accept` commitment ({@link acceptSigningRequest}). */
export const ACCEPT_TERMS_TYPES = {
  AcceptTerms: [
    { name: 'acceptor', type: 'address' },
    { name: 'offerCreator', type: 'address' },
    { name: 'offerKey', type: 'bytes32' },
    { name: 'offerType', type: 'uint8' },
    { name: 'lendingAsset', type: 'address' },
    { name: 'collateralAsset', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'collateralAmount', type: 'uint256' },
    { name: 'interestRateBps', type: 'uint256' },
    { name: 'durationDays', type: 'uint256' },
    { name: 'tokenId', type: 'uint256' },
    { name: 'collateralTokenId', type: 'uint256' },
    { name: 'quantity', type: 'uint256' },
    { name: 'collateralQuantity', type: 'uint256' },
    { name: 'assetType', type: 'uint8' },
    { name: 'collateralAssetType', type: 'uint8' },
    { name: 'prepayAsset', type: 'address' },
    { name: 'useFullTermInterest', type: 'bool' },
    { name: 'allowsPartialRepay', type: 'bool' },
    { name: 'allowsPrepayListing', type: 'bool' },
    { name: 'allowsParallelSale', type: 'bool' },
    { name: 'refinanceTargetLoanId', type: 'uint256' },
    { name: 'linkedLoanId', type: 'uint256' },
    { name: 'parallelSaleOrderHash', type: 'bytes32' },
    { name: 'periodicInterestCadence', type: 'uint8' },
    { name: 'riskAndTermsConsent', type: 'bool' },
    { name: 'acknowledgedIlliquidLendingAsset', type: 'address' },
    { name: 'acknowledgedIlliquidCollateralAsset', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
    { name: 'riskTermsHash', type: 'bytes32' },
    { name: 'acceptorFull', type: 'bool' },
    { name: 'acceptorMaxCStar', type: 'uint256' },
    { name: 'acceptorAllowFullDowngrade', type: 'bool' },
    { name: 'integrator', type: 'address' },
    { name: 'rateFarFromAverageAcknowledged', type: 'bool' },
    // #4475 — a borrower acceptor's bound on the opening stamp, last in the typehash.
    { name: 'minLiquidationLtvBps', type: 'uint16' },
    { name: 'maxLiqDiscountBps', type: 'uint16' },
    // #4734 — the offer's due-by date (unix seconds, 0 = none).
    { name: 'dueBy', type: 'uint64' },
    // The version of the acceptor's own vault settings, last in the typehash.
    { name: 'settingsVersion', type: 'uint64' },
  ],
} as const;

/** The protocol's offer fill modes (`LibVaipakam.FillMode`). */
export const FILL_PARTIAL = 0;
export const FILL_AON = 1;
export const FILL_IOC = 2;

/** The stored offer's fields the signature binds, as `getOffer` returns
 *  them, plus the creator's Full tariff opt-in, which it does not bind. */
export interface OfferBase {
  id: bigint;
  creator: Hex;
  offerType: number;
  assetType: number;
  lendingAsset: Hex;
  amount: bigint;
  amountMax: bigint;
  amountFilled: bigint;
  interestRateBps: bigint;
  interestRateBpsMax: bigint;
  /** The term in days. On a due-by request (#4734) the protocol keeps here
   *  the term as of creation or the latest fill; the term a fill binds is
   *  the whole days left to {@link OfferBase.dueBy} at that fill. */
  durationDays: bigint;
  /** #4734 — a borrower request's due date (unix seconds), or 0 for an
   *  offer that names a term. */
  dueBy: bigint;
  tokenId: bigint;
  quantity: bigint;
  prepayAsset: Hex;
  useFullTermInterest: boolean;
  allowsPartialRepay: boolean;
  allowsPrepayListing: boolean;
  allowsParallelSale: boolean;
  refinanceTargetLoanId: bigint;
  /** The offer's position token; 0 where none was minted. */
  positionTokenId: bigint;
  parallelSaleOrderHash: Hex;
  periodicInterestCadence: number;
  /** How the offer may be filled: {@link FILL_PARTIAL}, {@link FILL_AON}
   *  (its whole amount in one fill, or nothing) or {@link FILL_IOC}. Not in
   *  the acceptance signature. */
  fillMode: number;
  /** A lender offer's "either" marks (#3621): bit 1 = partial repay either
   *  way, bit 2 = the prepay listing either way. Not in the acceptance
   *  signature: a direct accept takes the stored options as they are. */
  lifecycleFlex: number;
  /** When it was posted (unix seconds); 0 on a signed order not yet stored. */
  createdAt: bigint;
  expiresAt: bigint;
  accepted: boolean;
  /** Whether the creator opted into the Full fee tariff (OFF-22). Not in
   *  the signature: the protocol confirms it as the loan opens. */
  creatorFull: boolean;
}

/** A stored offer with what its collateral is. The fields of one collateral
 *  exist only once it is known to be `single` (`isSingle`). */
export type StoredOffer = OfferBase & OfferCollateral;

/** An offer with one collateral: the only kind the ordinary acceptance
 *  signs. */
export type SingleOffer = OfferBase & SingleCollateral;

/** `LibAcceptTerms.AcceptTerms`, typed from the compiled ABI (#4096): the
 *  message the acceptor signs and `acceptOffer` takes. */
export type AcceptTermsMessage = Omit<AcceptTerms, 'durationDays'> & {
  /** term-at-fill: the term the acceptance binds, the offer's term at the
   *  fill (`LibDueBy.term`), never a dated request's stored figure. */
  durationDays: bigint;
};

/** A direct offer's key: the offer id, ABI-encoded and hashed. */
export function directOfferKey(offerId: bigint): Hex {
  return keccak256(encodeAbiParameters([{ type: 'uint256' }], [offerId]));
}

/** The amount and rate the protocol binds for the acceptor's role on an
 *  ERC-20 offer: a borrower accepting a lender offer takes the lender's
 *  upper amount at the lender's floor rate; a lender accepting a borrow
 *  request funds the borrower's lower amount at the borrower's ceiling. */
export function roleTerms(o: Pick<StoredOffer, 'offerType' | 'assetType' | 'amount' | 'amountMax' | 'interestRateBps' | 'interestRateBpsMax'>): {
  amount: bigint;
  rateBps: bigint;
} {
  if (o.assetType !== ASSET_ERC20) return { amount: o.amount, rateBps: o.interestRateBps };
  return o.offerType === OFFER_LENDER ? { amount: o.amountMax, rateBps: o.interestRateBps } : { amount: o.amount, rateBps: o.interestRateBpsMax };
}

export interface AcceptContext {
  acceptor: Hex;
  linkedLoanId: bigint;
  riskTermsHash: Hex;
  nonce: bigint;
  deadline: bigint;
  /** The version of the acceptor's own settings, as it was shown
   *  (`shownSettingsVersion`): the protocol refuses the acceptance once the
   *  acceptor's vault was loosened since. */
  settingsVersion: bigint;
  /** Which legs the review showed as illiquid. The acknowledgement names an
   *  asset only when the reader was shown that leg as illiquid; a leg the
   *  protocol finds illiquid at accept that the review did not show is
   *  refused by the contract, never consented to silently. */
  illiquidLending: boolean;
  illiquidCollateral: boolean;
  /** OFF-60 — the key a signed order's fill binds the terms to: the order's
   *  hash (`SignedOfferFacet` passes it to `verifyAndBindAccept`, as no offer
   *  id exists when the taker signs). Absent for a stored offer, whose key
   *  is `directOfferKey(id)`. */
  offerKey?: Hex;
  /** #3773 — the integrator a kit link named and the reader kept. Absent
   *  names none. The protocol reads it only from a borrower's acceptance. */
  integrator?: Hex;
  /** #4475 — a borrower acceptor's bound on the opening stamp, from the
   *  stamp the review showed (`boundFromStamp`). Absent signs no bound: a
   *  lender acceptor binds nobody's stamp. */
  stampBound?: StampBound;
  /** A loan-sale listing's take (`linkedLoanId` names the loan it sells):
   *  the protocol binds four fields to the running LOAN, not the listing
   *  (`OfferAcceptTermsFacet._bindTermsToOffer`): the amount to the loan's
   *  live principal, the duration to the loan's own term, the due date to the
   *  loan's own (a pause moves it), and the collateral as a floor the loan
   *  must still hold. Each comes from the loan as the
   *  review read it. Absent for every other accept. */
  sale?: { principal: bigint; collateralAmount: bigint; durationDays: bigint; dueAt: bigint };
  /** #4734 — the time (unix seconds) the term of a due-by request is read
   *  at. Absent reads the clock now. The protocol binds the term to the
   *  whole days left at the fill, so a fill landing after the next whole
   *  day passes refuses (`OfferTermsMismatch(9)`) and the reader signs
   *  again. */
  now?: bigint;
}

/** #4734 — whole days from `now` to `dueBy`, rounded down, as
 *  `LibDueBy.daysLeft` counts them; 0 once the date has passed. The one
 *  rule lives in `@vaipakam/lib/dueBy`. */
export { dueByDaysLeft } from '@vaipakam/lib/dueBy';

/** The term a fill binds: the stored term, or on a due-by request the whole
 *  days left to the due date at `now` (`LibDueBy.term`). */
export function termAtFill(o: Pick<StoredOffer, 'durationDays' | 'dueBy'>, now: bigint): bigint {
  // stored-term: this is the rule's entry, handed the stored figure with its date.
  return libTermAtFill(o.durationDays, o.dueBy, now);
}

/** #4734 (Codex #4884 r5) — an offer whose term a review has resolved at
 *  the fill's clock: the same fields as {@link SingleOffer}, with
 *  `durationDays` holding the term the fill binds. A review that shows a
 *  term and signs it carries THIS type, so what was shown is what is
 *  signed. */
export type TermResolvedOffer = Omit<SingleOffer, 'durationDays'> & {
  /** term-at-fill: the whole days a fill at the review's clock binds
   *  (`termAtFill`); on an undated offer its stored term. */
  durationDays: bigint;
};

/** #4734 — the offer with its term as a fill at `now` binds it: a due-by
 *  request's whole days left to its date (`LibDueBy.term`); any other offer
 *  unchanged. Every review that shows or signs a term resolves it here, at
 *  its own read's chain clock (the latest block's time), so two reviews of
 *  one offer compare the terms each stated, never a term read again at
 *  the device's clock (Codex #4884 r6). */
export function resolveTermAt(o: SingleOffer, now: bigint): TermResolvedOffer {
  return { ...o, durationDays: termAtFill(o, now) };
}

/** The message, from the offer as stored and the review's context. The Full
 *  fee tariff is never opted into here (an Advanced option, RW-20). */
export function buildAcceptTerms(o: SingleOffer, ctx: AcceptContext): AcceptTermsMessage {
  const { amount, rateBps } = roleTerms(o);
  return {
    acceptor: ctx.acceptor,
    offerCreator: o.creator,
    offerKey: ctx.offerKey ?? directOfferKey(o.id),
    offerType: o.offerType,
    lendingAsset: o.lendingAsset,
    collateralAsset: o.collateralAsset,
    amount: ctx.sale?.principal ?? amount,
    collateralAmount: ctx.sale?.collateralAmount ?? o.collateralAmount,
    interestRateBps: rateBps,
    durationDays: ctx.sale?.durationDays ?? termAtFill(o, ctx.now ?? BigInt(Math.floor(Date.now() / 1000))),
    tokenId: o.tokenId,
    collateralTokenId: o.collateralTokenId,
    quantity: o.quantity,
    collateralQuantity: o.collateralQuantity,
    assetType: o.assetType,
    collateralAssetType: o.collateralAssetType,
    prepayAsset: o.prepayAsset,
    useFullTermInterest: o.useFullTermInterest,
    allowsPartialRepay: o.allowsPartialRepay,
    allowsPrepayListing: o.allowsPrepayListing,
    allowsParallelSale: o.allowsParallelSale,
    refinanceTargetLoanId: o.refinanceTargetLoanId,
    linkedLoanId: ctx.linkedLoanId,
    parallelSaleOrderHash: o.parallelSaleOrderHash,
    periodicInterestCadence: o.periodicInterestCadence,
    riskAndTermsConsent: true,
    acknowledgedIlliquidLendingAsset: ctx.illiquidLending ? o.lendingAsset : ZERO_ADDRESS,
    acknowledgedIlliquidCollateralAsset: ctx.illiquidCollateral ? o.collateralAsset : ZERO_ADDRESS,
    nonce: ctx.nonce,
    deadline: ctx.deadline,
    riskTermsHash: ctx.riskTermsHash,
    acceptorFull: false,
    acceptorMaxCStar: 0n,
    acceptorAllowFullDowngrade: false,
    integrator: ctx.integrator ?? ZERO_ADDRESS,
    rateFarFromAverageAcknowledged: false,
    minLiquidationLtvBps: (ctx.stampBound ?? NO_STAMP_BOUND).minLiquidationLtvBps,
    maxLiqDiscountBps: (ctx.stampBound ?? NO_STAMP_BOUND).maxLiqDiscountBps,
    // #4734 — bound by equality against the offer (`OfferTermsMismatch(25)`),
    // or, for a loan bought, against its due date (`SaleLoanDueDateDiffers`).
    dueBy: ctx.sale?.dueAt ?? o.dueBy,
    settingsVersion: ctx.settingsVersion,
  };
}

/** The EIP-712 type string the list above encodes, as the contract writes it. */
/**
 * What the wallet signs to accept on `terms` (#3379 B3 part 2c-2): the
 * `Accept` commitment in the domain of the acceptor's vault `vault`, the
 * vault the factory records or the one the accept will create (the
 * address is fixed, so a signature over it holds once the vault exists).
 * The signature goes as `acceptOffer`'s last argument with `terms` itself.
 */
export function acceptSigningRequest(
  terms: AcceptTerms,
  chainId: number,
  vault: Hex,
): TypedDataDefinition<typeof ACCEPT_COMMITMENT_TYPES, 'Accept'> & { domain: { verifyingContract: Hex } } {
  // The builder types its message loosely; it carries exactly the `Accept`
  // fields (the lib's test pins them to the contract's type string).
  return acceptTypedData(terms as unknown as AcceptTermsLike, chainId, vault) as never;
}

/** The acceptance's EIP-712 struct hash: what the acceptor's own send of an
 *  NFT to its vault names in place of a signature (#4988). */
export function acceptHash(terms: AcceptTerms): Hex {
  const typed = acceptTypedData(terms as unknown as AcceptTermsLike, 0, '0x0000000000000000000000000000000000000000');
  return hashStruct({ data: typed.message as Record<string, unknown>, primaryType: 'Accept', types: typed.types as unknown as Record<string, TypedDataParameter[]> });
}

/** A fresh replay nonce: 128 random bits, so two reviews never collide. */
export function freshNonce(random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array = (b) => crypto.getRandomValues(b)): bigint {
  const bytes = random(new Uint8Array(16));
  return bytes.reduce((acc, b) => (acc << 8n) | BigInt(b), 0n);
}

/** How long a signed acceptance stays valid, counted from the chain's clock:
 *  the one transaction-deadline window (`@vaipakam/lib/txDeadline`, #3412), so
 *  an acceptance never carries a window of its own. */
export const ACCEPT_DEADLINE_SECONDS = TX_DEADLINE_SECONDS;
