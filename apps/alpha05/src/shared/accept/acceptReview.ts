/**
 * OFF-50 / OFF-17 / OFF-19 / OFF-29 — what an acceptance review stands on,
 * for either side (a borrower taking a lender offer, a lender taking a
 * borrow request), read in one go through the wallet's connection, and the
 * rules that turn it into the blockers stated in place and the "what
 * changed" of a re-check. Each side's receipt is written in its own module
 * (borrowerReceipt, lenderReceipt). The protocol's preview is the source of
 * truth for every figure; the review never computes an amount the protocol
 * reports.
 */
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { readOpenLimit } from '../risk/riskChange';
import { readFeeDiscountConsent } from '../consent/feeDiscount';
import { readOpeningClass, type AssetClass } from '../offers/assets';
import type { PositionFlowReader, PositionFlowVerdict } from '../offers/positionFlow';
import { readCounterparty, readOfferHolder, sameCounterparty, type Counterparty } from '../offers/parties';
import { readOfferListing, type OfferListing } from '../offers/offerListing';
import { ASSET_ERC20, resolveTermAt, type StoredOffer, type TermResolvedOffer } from '../offers/acceptTerms';
import { refusalFromData, StatedRefusal } from '../eligibility/refusal';
import { readSignedPreview, readSignedRiskBlocks, storedOfferFromSigned, type SignedFillPreview, type SignedRiskBlocks } from '../desk/signedFill';
import type { RiskPair } from '../risk/riskAccess';
import { sourceKey, type AcceptSource } from './acceptSource';
import { isSingle, NO_SINGLE_COLLATERAL } from '../offers/offerCollateral';
import { readBasketTake, type BasketTake } from './basketTake';
import { PAYEE_NO_VAULT } from '../offers/acceptErrors';
import { readSaleFacts, saleFactsKey, type SaleFacts } from './saleFacts';
import { acceptorRole, gateBlock, payLeg, refinancePayoff, shortfall, type AcceptRole, type GateBlock } from '../offers/model';
import { readRefinanceCover, type RefinanceCover } from '../offers/refinanceCover';
import { readLifTerms, sameLifTerms, type LifTerms } from '../offers/initiationFee';
import {
  readAcceptGate,
  readCreatorGate,
  readGraceSeconds,
  readLinkedLoanId,
  readOffer,
  readOfferRouteDead,
  readOfferState,
  readPreview,
  readRiskTermsHash,
  readTermsAge,
  termsWaitSec,
  readTreasuryFeeBps,
  readVault,
  readWalletFunds,
  tokenAcceptsApproval,
  type AcceptPreview,
  type OfferState,
  type TermsAge,
  type WalletFunds,
  statedAcceptError,
} from '../offers/reads';
import { SWITCH_EFFECTS } from '../eligibility/switchClasses';
import { readNumeraireSymbol } from '../reads/numeraire';
import { equivalentText, readEquivalentFor, type NumeraireEquivalent, type ValueLeg } from '../reads/numeraireValue';
import type { ReceiptRow } from '../receipt/types';
import { assetName, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { allowanceSteps } from '../tx/approval';
import { formatAge, formatUtc, shortAddress } from '../ui/format';
import { readLateFeeSchedule, readPriceRisk, type LateFeeSchedule, type PriceRisk } from '../whatIf/whatIf';
import { boundFromStamp, NO_STAMP_BOUND, readStampBasis, sameStampBasis, type StampBasis, type StampBound } from '../risk/openingStamp';

type Hex = `0x${string}`;

export const ZERO: Hex = '0x0000000000000000000000000000000000000000';
export const ZERO_HASH: Hex = '0x0000000000000000000000000000000000000000000000000000000000000000';

export interface AcceptReview {
  /** The wallet and network the review was read under (RB-REVIEW). */
  identity: string;
  /** The side this wallet takes, from the offer's own side. */
  role: AcceptRole;
  /** What is taken: a stored offer, or a maker's signed order (OFF-60). */
  source: AcceptSource;
  /** For a stored offer, the offer as `getOffer` returns it; for a signed
   *  order, the offer its fill would write (`storedOfferFromSigned`), with
   *  its term resolved at the review's chain clock (#4734). */
  offer: TermResolvedOffer;
  /** Who the reader deals with: the offer's holder now, whose loan this will
   *  be, and the wallet that posted and funds it. A signed order has no token,
   *  so both are its maker. */
  counterparty: Counterparty;
  /** OFF-60 — a signed order's own figures from the protocol's preview:
   *  its hash and the stake a fill draws from the maker's vault against
   *  what that vault holds free now; null for a stored offer. */
  signed: Omit<SignedFillPreview, 'accept'> | null;
  /** Whether the risk-access gate was read before the fill: always for a
   *  stored offer; for a signed order, when the protocol's preview of its
   *  fill (#3577) could be read. Where it could not (a deployment without
   *  that view, or a failed read), the gate is judged by the dry run alone,
   *  and `gate` and `creatorGate` read 0. */
  riskPreviewed: boolean;
  /** For a signed order whose gate was read, the pair the protocol gates
   *  its fill against, and for a listed basket loan the first of its pairs
   *  this wallet may not enter; null otherwise (a stored offer's one pair is
   *  resolved by the protocol from its id). */
  riskPair: RiskPair | null;
  state: OfferState;
  preview: AcceptPreview;
  linkedLoanId: bigint;
  /** For a sale listing (a borrow-side offer linked to a loan), the running
   *  loan whose lender position the taker buys; null otherwise, and null
   *  when it could not be read (the review then refuses to go on). */
  sale: SaleFacts | null;
  /** #4537 — for a listed BASKET loan, what the protocol answers about
   *  buying it now beside the loan itself; null for every other take. */
  basket: Pick<BasketTake, 'classes' | 'refusal'> | null;
  riskTermsHash: Hex;
  lendingClass: AssetClass;
  collateralClass: AssetClass;
  graceSeconds: bigint;
  /** The initiation fee's term rule (#3649). */
  lif: LifTerms;
  /** The protocol's share of the lender's interest under today's setting
   *  (bps), read for a lender; null for a borrower. */
  protocolShareBps: bigint | null;
  /** This wallet's vault; the zero address when it is opened by this accept. */
  vault: Hex;
  /** The wallet's balance and allowance of what it pays (payLeg). */
  funds: WalletFunds;
  /** Wallet prompts the approval takes: 0 when the allowance covers what
   *  the wallet pays, 2 when the token must be set to zero first. */
  approvalSteps: number;
  /** Read only when the protocol reports a vault below the required
   *  version: whether it is this wallet's own (false: the other side's), or
   *  null when that could not be read. */
  /** The risk-access gate's code for this acceptance (0 = open); it is the
   *  creator's code when the creator is blocked. */
  gate: number;
  /** The creator's own block on this offer (0 = none): the other side's
   *  block, which the connected wallet cannot fix. */
  creatorGate: number;
  /** The fee-discount setting; null when it could not be read. */
  consent: boolean | null;
  /** #3205 — the indexer's word on whether the loan position this offer is
   *  bound to moved since it opened; used only where `routeDead` is null. */
  positionFlow: PositionFlowVerdict;
  /** #4245 — the chain's own word (`isOfferRouteDead`): whether the route
   *  this offer is bound to is dead, so it can never complete. False for an
   *  offer bound to nothing; null for a signed order or when unread. Where
   *  it answers, it outranks the indexer's `positionFlow`. */
  routeDead: boolean | null;
  /** RB-CLICKS — what the protocol values the principal and the collateral
   *  at now, by its loan-to-value rule; each null when it could not be read
   *  (`unit` null: the numeraire's symbol unset or unread). Shown, never
   *  compared in a re-check: a price moves every block. */
  values: { principal: NumeraireEquivalent | null; collateral: NumeraireEquivalent | null; unit: string | null };
  /** #3443 — read only when the preview refuses because the terms are too
   *  new: when they were set, the minimum age and the block's time, so the
   *  refusal can say how long is left. Null otherwise, or when unread (the
   *  refusal then says only that it lifts within seconds). */
  termsAge: TermsAge | null;
  /** #1208 — what a collateral price fall does to this loan, for its
   *  "what happens if" section. Shown, never compared in a re-check. */
  priceRisk: PriceRisk;
  /** #4531 — the highest loan-to-value a loan on this collateral may open at
   *  now; read for a borrower on priced collateral, null otherwise or when
   *  unread. */
  openLimitBps: bigint | null;
  /** The protocol's late-fee schedule, for the same section; null when
   *  unread. */
  lateFee: LateFeeSchedule | null;
  /** #4475 — for a borrower, what the stamp rows and the signed bound rest
   *  on: both assets' classes as loan creation reads them and the liquidation
   *  line and discount the loan would fix at opening (null within it for
   *  collateral with no market price, which carries neither). null for a
   *  lender. Read by the one rule every route shares (`readStampBasis`); a
   *  failed read fails the review, as every binding figure's does. */
  stampBasis: StampBasis | null;
  /** #4436 — for a lender taking a stored refinance request, the old loan's
   *  payoff and the borrower's payoff permission (`refinanceCover.ts`);
   *  null for any other offer. Shown, never compared in a re-check. */
  refinanceCover: RefinanceCover | null;
  /** Where a sale listing of the collateral posted on this offer stands, by
   *  the protocol's own word; `unread` when it could not be read. */
  offerListing: OfferListing;
  readAt: number;
}

/** #4475 — the bound this acceptance signs: the stamp the borrower
 *  reviewed, or none where no borrower's stamp is in question. */
export function acceptStampBound(r: Pick<AcceptReview, 'role' | 'stampBasis'> & { basket?: AcceptReview['basket'] }): StampBound {
  // A basket's terms name no single collateral, this bound included: the
  // protocol refuses any other figure here (`OfferTermsMismatch(5)`).
  if (r.basket) return { minLiquidationLtvBps: 0, maxLiqDiscountBps: 0 };
  return r.role === 'borrower' ? boundFromStamp(r.stampBasis?.stamp ?? null) : NO_STAMP_BOUND;
}

export async function readAcceptReview(
  own: OwnStateClient,
  diamond: Hex,
  source: AcceptSource,
  identity: string,
  flows?: PositionFlowReader,
): Promise<AcceptReview> {
  const account = own.account;
  const r = <T>(fn: Parameters<OwnStateClient['read']>[0]) => own.read(fn).then((x) => x.value as T);
  // A stored offer's id; a signed order has none until its fill writes one.
  const stored = source.kind === 'stored';
  const id = source.kind === 'stored' ? source.offerId : 0n;
  const order = source.kind === 'signed' ? source.order : null;
  // #4734 — a due-by request's term is the whole days left to its date at
  // the fill, so the review states it as of the chain's clock (the latest
  // block, the time a fill is checked against), never the stored figure.
  // Every figure below reads this resolved term, the signature signs it, and
  // a re-read after the next whole day passes compares unequal and asks for
  // a fresh review (`changedBetween`).
  const [read, chainNow] = await Promise.all([
    order !== null ? Promise.resolve(storedOfferFromSigned(order.order)) : r<StoredOffer>((c) => readOffer(c, diamond, id)),
    r<{ timestamp: bigint }>((c) => c.getBlock({ blockTag: 'latest' })).then((b) => b.timestamp),
  ]);
  const role = acceptorRole(read);
  // #4537 — a listed basket loan: the single-collateral previews refuse it,
  // so its own preview and the loan's own reads answer in their place.
  const basket = stored && role === 'lender' && read.collateralKind === 'basket' ? await r<BasketTake | null>((c) => readBasketTake(c, diamond, read, account)) : null;
  // Only a single collateral, or a listed basket loan, is reviewed and signed
  // here. Anything else stops before a figure is shown.
  if (!isSingle(read) && basket === null) throw new Error(read.collateralKind === 'unread' ? 'what this offer takes as collateral could not be read' : 'this offer’s collateral is not taken here');
  const offer = resolveTermAt(isSingle(read) ? read : { ...read, ...NO_SINGLE_COLLATERAL }, chainNow);
  // The protocol's preview: `previewAccept` for a stored offer, its signed
  // counterpart for an order (which also reports the order's own refusals).
  const readFillPreview = async (): Promise<{ preview: AcceptPreview; signed: Omit<SignedFillPreview, 'accept'> | null }> => {
    if (basket !== null) return { preview: basketPreview(offer, basket), signed: null };
    if (order === null) return { preview: await r<AcceptPreview>((c) => readPreview(c, diamond, id, account)), signed: null };
    const { accept, ...signed } = await r<SignedFillPreview>((c) => readSignedPreview(c, diamond, order, account));
    return { preview: accept, signed };
  };
  // The risk-access gate: a stored offer's from its two previews (a failed
  // read fails the review, as every other figure's does); a signed order's
  // from its own preview, or none.
  const readGates = async (): Promise<{ previewed: boolean; gate: number; creatorGate: number; pair: RiskPair | null }> => {
    // The seller of a position is not gated, so every block is this wallet's.
    if (basket !== null) return { previewed: true, gate: basket.gate?.code ?? 0, creatorGate: 0, pair: basket.gate?.pair ?? null };
    if (order === null) {
      const [gate, creatorGate] = await Promise.all([r<number>((c) => readAcceptGate(c, diamond, id, account)), r<number>((c) => readCreatorGate(c, diamond, id))]);
      return { previewed: true, gate, creatorGate, pair: null };
    }
    const blocks = await r<SignedRiskBlocks>((c) => readSignedRiskBlocks(c, diamond, order, account)).catch(() => null);
    if (blocks === null) return { previewed: false, gate: 0, creatorGate: 0, pair: null };
    // The fill re-gates the maker first, so the maker's block is the one it raises.
    return { previewed: true, gate: blocks.creator !== 0 ? blocks.creator : blocks.acceptor, creatorGate: blocks.creator, pair: blocks.pair };
  };
  // What this wallet pays: the collateral for a borrower, the principal for
  // a lender. Its token is known from the offer before the preview sizes it.
  const payAsset = role === 'borrower' ? offer.collateralAsset : offer.lendingAsset;
  // A signed order is not stored: it is open until the preview says
  // otherwise (used, lapsed, cancelled) and it is bound to no loan. Its
  // risk-access gate has its own preview (#3577); a read that fails leaves
  // the gate to the dry run, which the review then says.
  const [state, { preview, signed }, linkedLoanId, riskTermsHash, lendingClass, collateralClass, graceSeconds, lif, protocolShareBps, vault, funds, gates, consent, positionFlow, routeDead, offerListing, counterparty] =
    await Promise.all([
      stored ? r<OfferState>((c) => readOfferState(c, diamond, id)) : Promise.resolve<OfferState>('open'),
      readFillPreview(),
      stored ? r<bigint>((c) => readLinkedLoanId(c, diamond, id)) : Promise.resolve(0n),
      r<Hex>((c) => readRiskTermsHash(c, diamond)),
      r<AssetClass>((c) => readOpeningClass(c, diamond, offer.lendingAsset)),
      basket !== null ? Promise.resolve(basketClass(basket.classes)) : r<AssetClass>((c) => readOpeningClass(c, diamond, offer.collateralAsset)),
      r<bigint>((c) => readGraceSeconds(c, diamond, offer.durationDays)),
      r<LifTerms>((c) => readLifTerms(c, diamond)),
      role === 'lender' ? r<bigint>((c) => readTreasuryFeeBps(c, diamond)) : Promise.resolve(null),
      r<Hex>((c) => readVault(c, diamond, account)),
      r<WalletFunds>((c) => readWalletFunds(c, payAsset, account, diamond)),
      readGates(),
      r<boolean>((c) => readFeeDiscountConsent(c, diamond, account)).catch(() => null),
      !stored ? Promise.resolve<PositionFlowVerdict>('not-bound') : flows ? flows(id) : Promise.resolve<PositionFlowVerdict>('unknown'),
      stored ? r<boolean | null>((c) => readOfferRouteDead(c, diamond, id)).catch(() => null) : Promise.resolve(null),
      stored ? r<OfferListing>((c) => readOfferListing(c, diamond, offer)).catch((): OfferListing => 'unread') : Promise.resolve<OfferListing>('none'),
      readCounterparty(stored ? r<Hex>((c) => readOfferHolder(c, diamond, offer)) : Promise.resolve(offer.creator), offer.creator),
    ]);
  const value = (asset: Hex, amount: bigint, leg: ValueLeg, cls: AssetClass) =>
    r<NumeraireEquivalent>((c) => readEquivalentFor(c, diamond, asset, amount, leg, cls)).catch(() => null);
  const [principalValue, collateralValue, unit, priceRisk, lateFee, stampBasis, openLimitBps] = await Promise.all([
    value(offer.lendingAsset, preview.effectivePrincipal, 'debt', lendingClass),
    // A basket's value is stated asset by asset, from the loan's own read.
    basket !== null ? Promise.resolve(null) : value(offer.collateralAsset, preview.collateralAmount, 'collateral', collateralClass),
    r<string | null>((c) => readNumeraireSymbol(c, diamond)).catch(() => null),
    basket !== null ? Promise.resolve<PriceRisk>({ kind: 'unread' }) : r<PriceRisk>((c) =>
      readPriceRisk(c, diamond, offer.lendingAsset, preview.effectivePrincipal, offer.collateralAsset, preview.collateralAmount, [lendingClass, collateralClass]),
    ).catch((): PriceRisk => ({ kind: 'unread' })),
    r<LateFeeSchedule | null>((c) => readLateFeeSchedule(c, diamond)).catch(() => null),
    role === 'borrower' ? r<StampBasis>((c) => readStampBasis(c, diamond, offer.lendingAsset, offer.collateralAsset, [lendingClass, collateralClass])) : Promise.resolve(null),
    role === 'borrower' && lendingClass === 'liquid' && collateralClass === 'liquid'
      ? r<bigint | null>((c) => readOpenLimit(c, diamond, offer.lendingAsset, offer.collateralAsset)).catch(() => null)
      : Promise.resolve(null),
  ]);
  // A sale listing sells a running loan's lender position: the review
  // states that loan, read from the protocol, or refuses.
  const sale =
    basket !== null ? basket.sale : role === 'lender' && linkedLoanId !== 0n ? await r<SaleFacts>((c) => readSaleFacts(c, diamond, linkedLoanId)).catch((): SaleFacts | null => null) : null;
  const oldLoan = role === 'lender' && stored ? refinancePayoff(offer) : null;
  const refinanceCover = oldLoan === null ? null : await r<RefinanceCover>((c) => readRefinanceCover(c, diamond, oldLoan, id)).catch((): RefinanceCover => ({ kind: 'unread' }));
  const termsAge = preview.error === 'TermsTooFresh' && stored ? await r<TermsAge>((c) => readTermsAge(c, diamond, id)).catch(() => null) : null;
  const pay = payLeg(role, offer, preview).amount;
  const approvalSteps =
    funds.allowance >= pay ? 0 : (await allowanceSteps({ accepts: (amount) => r<boolean>((c) => tokenAcceptsApproval(c, payAsset, account, diamond, amount)) }, funds.allowance, pay)).length;
  return {
    identity,
    role,
    source,
    offer,
    counterparty,
    signed,
    riskPreviewed: gates.previewed,
    riskPair: gates.pair,
    state,
    preview,
    linkedLoanId,
    sale,
    basket: basket === null ? null : { classes: basket.classes, refusal: basket.refusal },
    riskTermsHash,
    lendingClass,
    collateralClass,
    graceSeconds,
    lif,
    protocolShareBps,
    vault,
    funds,
    approvalSteps,
    gate: gates.gate,
    creatorGate: gates.creatorGate,
    consent,
    positionFlow,
    routeDead,
    values: { principal: principalValue, collateral: collateralValue, unit },
    termsAge,
    priceRisk,
    openLimitBps,
    lateFee,
    stampBasis,
    refinanceCover,
    offerListing,
    readAt: Date.now(),
  };
}

/** What a basket purchase takes and gives, in the ordinary preview's shape:
 *  a sale pays the loan's principal, charges no initiation fee and has no
 *  single collateral. */
export function basketPreview(offer: Pick<StoredOffer, 'interestRateBpsMax'>, b: Pick<BasketTake, 'sale' | 'error'>): AcceptPreview {
  return { effectivePrincipal: b.sale.principal, interestRateBps: offer.interestRateBpsMax, collateralAmount: 0n, lifEstimate: 0n, collateralResidualRefund: 0n, error: b.error, referralCut: 0n };
}

/** A basket's class: the weakest of its assets'. */
export function basketClass(classes: BasketTake['classes']): AssetClass {
  const has = (c: AssetClass) => classes.some((x) => x.cls === c);
  return has('illiquid') ? 'illiquid' : has('distrusted') ? 'distrusted' : 'liquid';
}

/** RB-CLICKS — the principal's and the collateral's value now, as the
 *  protocol values them, for either side's receipt. Informational, never
 *  binding: the price moves after signing. */
export function valueRows(r: Pick<AcceptReview, 'offer' | 'values'>, meta: TokenMetaMap | null, copy: Pick<CopyAccess, 'text' | 'format'>): ReceiptRow[] {
  const row = (label: CopyKey, eq: NumeraireEquivalent | null, asset: Hex): ReceiptRow => ({
    label: copy.text(label),
    value: eq === null ? { kind: 'unknown', why: copy.text('numeraire.rowUnread') } : { kind: 'text', text: equivalentText(eq, r.values.unit, assetName(asset, meta), copy) },
    binding: false,
  });
  return [row('numeraire.rowPrincipal', r.values.principal, r.offer.lendingAsset), row('numeraire.rowCollateral', r.values.collateral, r.offer.collateralAsset)];
}

/** What this acceptance takes from the wallet (payLeg), for the review. */
export function paid(r: Pick<AcceptReview, 'role' | 'offer' | 'preview'>): { asset: Hex; amount: bigint } {
  return payLeg(r.role, r.offer, r.preview);
}

/** Whether what the wallet pays needs an approval step before the acceptance. */
export function needsApproval(r: Pick<AcceptReview, 'funds' | 'preview' | 'role' | 'offer'>): boolean {
  return r.funds.allowance < paid(r).amount;
}

/** The wallet prompts this acceptance asks for: the signed terms, the
 *  approval when one is needed, and the acceptance itself. */
export function promptCount(r: Pick<AcceptReview, 'approvalSteps'>): number {
  return 2 + r.approvalSteps;
}

const STATE_KEYS: Readonly<Record<AcceptRole, Readonly<Record<Exclude<OfferState, 'open'>, CopyKey>>>> = {
  borrower: {
    accepted: 'borrow.stateAccepted',
    cancelled: 'borrow.stateCancelled',
    expired: 'borrow.stateExpired',
    'sale-consumed': 'borrow.stateSaleConsumed',
  },
  lender: {
    accepted: 'lend.stateAccepted',
    cancelled: 'lend.stateCancelled',
    expired: 'borrow.stateExpired',
    'sale-consumed': 'borrow.stateSaleConsumed',
  },
};

/** An ended offer's state, naming the other side for the reader's role. */
export function stateText(state: Exclude<OfferState, 'open'>, copy: Pick<CopyAccess, 'text'>, role: AcceptRole = 'borrower'): string {
  return copy.text(STATE_KEYS[role][state]);
}

const GATE_KEYS: Readonly<Record<number, CopyKey>> = { 1: 'risk.blockTier', 2: 'risk.blockConsent', 3: 'risk.blockAck', 4: 'risk.blockConsent' };

/** A risk-access block as the page states it: the other side's block is
 *  named as theirs and never sent to this wallet's settings, and a code
 *  this build cannot name is still a block. */
export function gateBlockText(b: GateBlock, copy: Pick<CopyAccess, 'text'>, role: AcceptRole = 'borrower'): string {
  if (b.creator) return copy.text(role === 'borrower' ? 'accept.blockCreatorGate' : 'lendAccept.blockCreatorGate');
  return copy.text(GATE_KEYS[b.code] ?? 'accept.blockGateOther');
}

/** The refusals whose wording names the other side or the offer's kind,
 *  written for a lender taking a borrow request; every other refusal reads
 *  the same from either side. */
const LENDER_ERRORS: Partial<Record<AcceptPreview['error'], CopyKey>> = {
  OfferAlreadyAccepted: 'lendAccept.err.OfferAlreadyAccepted',
  SanctionedCreator: 'lendAccept.err.SanctionedCreator',
  RiskAndTermsConsentRequired: 'lendAccept.err.RiskAndTermsConsentRequired',
  OfferExpired: 'lendAccept.err.OfferExpired',
  OfferPartiallyFilled: 'lendAccept.err.OfferPartiallyFilled',
  OfferIsCancelled: 'lendAccept.err.OfferIsCancelled',
  SelfTrade: 'lendAccept.err.SelfTrade',
  RefinanceRequestUntakeable: 'lendAccept.err.RefinanceRequestUntakeable',
  CadenceNotAdmitted: 'lendAccept.err.CadenceNotAdmitted',
  PriceGuardRefused: 'lendAccept.err.PriceGuardRefused',
  TermsTooFresh: 'lendAccept.err.TermsTooFresh',
  TermsNotAccepted: 'lendAccept.err.TermsNotAccepted',
  Unrecognised: 'lendAccept.err.Unrecognised',
};

/** The protocol's first refusal, as the page states it for the reader's role. */
export function acceptErrorText(code: AcceptPreview['error'], copy: Pick<CopyAccess, 'text' | 'format'>, role: AcceptRole = 'borrower', signed = false): string {
  const error = statedAcceptError(code, signed);
  if (error === 'ProtocolPaused')
    return copy.format('accept.err.ProtocolPaused', {
      staysOpen: SWITCH_EFFECTS['2'].staysOpen,
    });
  if (error === 'None') return '';
  const lender = role === 'lender' ? LENDER_ERRORS[error] : undefined;
  return copy.text(lender ?? (`accept.err.${error}` as CopyKey));
}

/** What the terms say about a sale of the collateral that starts before the
 *  loan, and where a listing posted on this offer stands. */
export function parallelSaleText(r: Pick<AcceptReview, 'offer' | 'offerListing'>, copy: Pick<CopyAccess, 'text'>): string {
  if (!r.offer.allowsParallelSale) return copy.text('accept.parallelNo');
  if (r.offer.collateralAssetType === ASSET_ERC20) return copy.text('accept.parallelNotNft');
  return copy.text(PARALLEL_KEYS[r.offerListing]);
}

const PARALLEL_KEYS: Readonly<Record<OfferListing, CopyKey>> = {
  none: 'accept.parallelYes',
  live: 'accept.parallelLive',
  ended: 'accept.parallelEnded',
  unread: 'accept.parallelUnread',
};

const CADENCE_KEYS: readonly (CopyKey | null)[] = [null, 'borrow.cadenceMonthly', 'borrow.cadenceQuarterly', 'borrow.cadenceSemiAnnual', 'borrow.cadenceAnnual'];

/** The schedule's name ("every month"), or null for interest at repayment. */
export function cadenceText(cadence: number, copy: Pick<CopyAccess, 'text'>): string | null {
  const key = CADENCE_KEYS[cadence];
  return key ? copy.text(key) : null;
}

/**
 * Every reason the wallet must not open for this review, in the order the
 * reader should meet them; empty when the protocol reports nothing and the
 * wallet holds what it pays. Each is a tier-A sentence with its remedy
 * where this session can offer one.
 */
/** #3443 — the too-new refusal with the protocol's own figures: how long was
 *  left at the block the review read, a pause's hour included.
 *  The review reads again each block, so the refusal lifts by itself. */
export function termsAgeText(t: TermsAge, copy: Pick<CopyAccess, 'text' | 'format'>, role: AcceptRole): string {
  return copy.format(role === 'lender' ? 'lendAccept.termsWait' : 'accept.termsWait', {
    left: formatAge(Number(termsWaitSec(t))),
  });
}

/** Whether this review takes a sale listing: a lender buying the lender
 *  position of a running loan. */
export function isSaleTake(r: Pick<AcceptReview, 'role' | 'linkedLoanId'>): boolean {
  return r.role === 'lender' && r.linkedLoanId !== 0n;
}

/** The wallet whose vault this acceptance makes first, in the same
 *  transaction: the holder of a borrow request with no vault to receive the
 *  amount. Null when none is missing, or when the holder is not known. */
export function makesVaultFor(r: Pick<AcceptReview, 'preview' | 'counterparty' | 'role'>): Hex | null {
  return r.preview.error === PAYEE_NO_VAULT && r.role === 'lender' ? r.counterparty.holder : null;
}

export function reviewBlockers(r: AcceptReview, meta: TokenMetaMap | null, copy: Pick<CopyAccess, 'text' | 'format'>): string[] {
  const out: string[] = [];
  if (r.state !== 'open') out.push(copy.format('accept.blockState', { state: stateText(r.state, copy, r.role) }));
  else if (r.preview.error === 'TermsTooFresh' && r.termsAge !== null && termsWaitSec(r.termsAge) > 0n) out.push(termsAgeText(r.termsAge, copy, r.role));
  else if (r.preview.error !== 'None' && makesVaultFor(r) === null) out.push(acceptErrorText(r.preview.error, copy, r.role, r.source.kind === 'signed'));
  // #3205 — bound to a loan position that moved since it opened: it can
  // never complete, so the acceptance is never sent.
  // #4245 — the chain's dead-route read outranks the indexer's: dead blocks
  // whatever the indexer says, and a live answer clears its "moved".
  if (r.state === 'open' && r.routeDead === true) out.push(copy.text('accept.blockRouteDead'));
  else if (r.state === 'open' && r.routeDead === null && r.positionFlow === 'moved') out.push(copy.text('accept.blockPositionMoved'));
  // A borrow-side offer linked to a loan is a sale of that loan's lender
  // position: taken here only once the loan it sells is read, and only
  // while that loan runs.
  if (isSaleTake(r) && r.sale === null) out.push(copy.format('saleTake.blockUnread', { id: r.linkedLoanId.toString() }));
  else if (isSaleTake(r) && r.sale !== null && !r.sale.active) out.push(copy.format('saleTake.blockNotRunning', { id: r.linkedLoanId.toString() }));
  // #4537 — the protocol's own refusal of this basket purchase now.
  else if (r.state === 'open' && r.preview.error === 'None' && r.basket !== null && r.basket.refusal !== null) out.push(refusalFromData(r.basket.refusal, 0n).reason);
  for (const [asset, cls] of [
    [r.offer.lendingAsset, r.lendingClass],
    ...(r.basket !== null ? r.basket.classes.map((l) => [l.asset, l.cls] as const) : [[r.offer.collateralAsset, r.collateralClass] as const]),
  ] as const) {
    if (cls === 'distrusted')
      out.push(
        copy.format('accept.blockDistrusted', {
          asset: meta?.[asset.toLowerCase()]?.symbol ?? shortAddress(asset),
        }),
      );
  }
  const gate = gateBlock(r.gate, r.creatorGate);
  if (gate !== null) out.push(gateBlockText(gate, copy, r.role));
  const pay = paid(r);
  const missing = shortfall(r.funds.balance, pay.amount);
  if (missing > 0n) {
    const amt = (v: bigint) => tokenAmount(v, pay.asset, meta, copy.format);
    out.push(
      copy.format(r.role === 'borrower' ? 'accept.blockShortfall' : 'lendAccept.blockShortfall', {
        have: amt(r.funds.balance),
        missing: amt(missing),
        need: amt(pay.amount),
      }),
    );
  }
  return out;
}

/** #4734 — the refusal raised before any prompt when a due-by request's
 *  term moved (a whole day passed) between the review and the signature. */
export function termMoved(copy: Pick<CopyAccess, 'text'>): StatedRefusal {
  return new StatedRefusal({ code: 'AcceptTermMoved', reason: copy.text('accept.termMoved'), reopensAt: null, remedy: null });
}

/** Resolved in one place for every review (`offers/acceptTerms`). */
export { resolveTermAt };

function offerKey(o: TermResolvedOffer): string {
  return JSON.stringify(o, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
}

/** What moved between the review and a re-read of it, as the page names it,
 *  or null when nothing the receipt or the signature stands on moved. */
export function changedBetween(a: AcceptReview, b: AcceptReview, copy: Pick<CopyAccess, 'text' | 'format'>): string | null {
  if (
    sourceKey(a.source) !== sourceKey(b.source) ||
    offerKey(a.offer) !== offerKey(b.offer) ||
    a.state !== b.state ||
    a.linkedLoanId !== b.linkedLoanId ||
    a.offerListing !== b.offerListing ||
    a.riskTermsHash !== b.riskTermsHash
  )
    return copy.text('accept.changedOffer');
  if (!sameCounterparty(a.counterparty, b.counterparty)) return copy.text('counterparty.changed');
  // A signed order's stake and its maker's free balance are part of what
  // the review stated: a move in either is a new set of figures.
  if (a.signed?.stakeAsset !== b.signed?.stakeAsset || a.signed?.stakeRequired !== b.signed?.stakeRequired || a.signed?.makerFreeHolding !== b.signed?.makerFreeHolding)
    return copy.text('accept.changedPreview');
  const p = a.preview;
  const q = b.preview;
  if (
    p.effectivePrincipal !== q.effectivePrincipal ||
    p.interestRateBps !== q.interestRateBps ||
    p.collateralAmount !== q.collateralAmount ||
    p.lifEstimate !== q.lifEstimate ||
    p.collateralResidualRefund !== q.collateralResidualRefund ||
    p.error !== q.error
  )
    return copy.text('accept.changedPreview');
  if (
    a.lendingClass !== b.lendingClass ||
    a.collateralClass !== b.collateralClass ||
    a.riskPreviewed !== b.riskPreviewed ||
    a.gate !== b.gate ||
    a.creatorGate !== b.creatorGate ||
    a.graceSeconds !== b.graceSeconds ||
    !sameLifTerms(a.lif, b.lif) ||
    a.protocolShareBps !== b.protocolShareBps
  )
    return copy.text('accept.changedClass');
  if (
    shortfall(a.funds.balance, paid(a).amount) !== shortfall(b.funds.balance, paid(b).amount) ||
    needsApproval(a) !== needsApproval(b) ||
    a.approvalSteps !== b.approvalSteps
  )
    return copy.text('accept.changedFunds');
  if (a.vault.toLowerCase() !== b.vault.toLowerCase()) return copy.text('accept.changedVault');
  // #4475 — the bound the signature carries is the stamp the receipt shows,
  // and the rows' wording rests on both classes read with it.
  if (!sameStampBasis(a.stampBasis, b.stampBasis)) return copy.text('openingStamp.changed');
  // A basket purchase the protocol began or stopped refusing.
  if ((a.basket?.refusal ?? null) === null !== ((b.basket?.refusal ?? null) === null)) return copy.text('accept.changedPreview');
  if (a.sale !== null && b.sale !== null && a.sale.dueAt !== b.sale.dueAt) return copy.format('saleTake.changedDue', { was: formatUtc(a.sale.dueAt), now: formatUtc(b.sale.dueAt) });
  if (saleFactsKey(a.sale) !== saleFactsKey(b.sale)) return copy.text('saleTake.changed');
  return null;
}
