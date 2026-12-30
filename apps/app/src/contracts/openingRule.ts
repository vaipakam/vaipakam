/**
 * #4431 — the opening rule at the write path (Security rule C).
 *
 * The chain-only copy runs no token check (`tokenCheckRunsHere()` is false):
 * it cannot clear a token it has not curated. So in the copy, no step that
 * OPENS a position may reach the wallet while any ERC-20 leg it opens is
 * outside the network's curated list. This module is the one place that
 * decides it, for every route to a wallet prompt:
 *
 *   - `useDiamondWrite` asks {@link openingRefusal} before the wallet prompt,
 *     for the call itself and for every call inside a `multicall`;
 *   - the signed-offer signer asks {@link orderOpeningRefusal} before it asks
 *     the wallet for a signature;
 *   - the desk's match band shows {@link openingHoldText}, the same text, so
 *     the band and the write cannot disagree.
 *
 * The legs come from the call's own arguments or from the chain by offer
 * id, never from what a screen showed. A function this table does not
 * resolve is refused in the copy (fail closed), and the test
 * `openingRule.test.ts` derives every opening function from the compiled ABI
 * and the error raisers (each entry that can raise `TermsNotAccepted` or
 * `NetworkClosing`, the opening rule's two refusals) and checks that the
 * table names exactly that set.
 *
 * In a build that runs the token check every answer here is "no refusal", so
 * the hosted app is unchanged: its accept surfaces screen through
 * `acceptTokenScreen`.
 */
import { decodeFunctionData, type Abi } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { copy } from '../content/copy';
import { gateUnknownText, needsSecurityCheck, tokenCheckRunsHere } from '../data/tokenSecurity';
import { basketScreenTargets, screenLegLabel, screenTargets, type ScreenTarget } from './acceptTokenScreen';
import { readPositionHolderOn } from './positionNft';

/** The asset fields of an offer, accept terms, or a signed order. */
export type AssetFields = Parameters<typeof screenTargets>[0];

/** Where an opening function's ERC-20 legs are read from. */
export type LegSource =
  /** A struct argument carrying the asset fields (terms, params, order). */
  | { from: 'struct'; arg: number }
  /** A basket acceptance ({terms, legs}): the loan asset and every leg. */
  | { from: 'basket'; arg: number }
  /** Offer ids in the arguments, each read from the chain (`getOffer`). */
  | { from: 'offer'; args: readonly number[] };

export type OpeningEntry =
  | { legs: readonly LegSource[] }
  /** Refused in the copy, with the reason. */
  | { refused: 'diamond-only' | 'not-sent-by-this-app' }
  /** Never held back by the copy's token rule: the step ends or protects
   *  the caller's own position (Security, rule C review). The chain's own
   *  Terms and closing checks still apply to it. */
  | { exempt: 'ends-or-protects'; reason: string };

const DIAMOND_ONLY = { refused: 'diamond-only' } as const;
const NOT_SENT = { refused: 'not-sent-by-this-app' } as const;
const ends = (reason: string) => ({ exempt: 'ends-or-protects', reason }) as const;

/**
 * Every Diamond function that opens a position. Keyed by function name; the
 * names are unique in the Diamond ABI for this set (the test checks it).
 *
 * `diamond-only`: an `address(this)`-gated self-call; a wallet call reverts.
 * `not-sent-by-this-app`: no screen of this app sends it, so the copy has no
 * reviewed resolver for its legs and refuses it rather than guess.
 * `ends-or-protects`: the step ends or protects the caller's own position,
 * so the copy never blocks it, whatever its tokens.
 */
export const OPENING_FUNCTIONS: Readonly<Record<string, OpeningEntry>> = {
  // The accepts: the terms the acceptor signs carry every leg, and the
  // contract binds them against the stored offer.
  acceptOffer: { legs: [{ from: 'struct', arg: 1 }] },
  acceptOfferWithPermit: { legs: [{ from: 'struct', arg: 1 }] },
  // A basket's single-collateral fields are empty: its collateral is its legs.
  acceptBasketOffer: { legs: [{ from: 'basket', arg: 1 }] },
  acceptSignedOffer: { legs: [{ from: 'struct', arg: 0 }, { from: 'struct', arg: 3 }] },
  // Posting an offer opens the maker's side.
  createOffer: { legs: [{ from: 'struct', arg: 0 }] },
  // The match joins two offers on the book.
  matchOffers: { legs: [{ from: 'offer', args: [0, 1] }] },
  matchOffersAsShown: { legs: [{ from: 'offer', args: [0, 1] }] },
  // Editing a posted offer posts it again, on the tokens it already names.
  modifyOffer: { legs: [{ from: 'offer', args: [0] }] },
  setOfferAmount: { legs: [{ from: 'offer', args: [0] }] },
  setOfferCollateral: { legs: [{ from: 'offer', args: [0] }] },
  setOfferRate: { legs: [{ from: 'offer', args: [0] }] },
  // Steps that end or protect the caller's own position: never held back.
  createLoanSaleOffer: ends('the lender lists their own loan to leave it'),
  sellLoanViaBuyOffer: ends('the lender sells their own loan to leave it'),
  transferObligationViaOffer: ends('the borrower hands their obligation over to leave it'),
  offsetWithNewOffer: ends('the borrower closes their own loan early by offset'),
  setStandingInstructions: ends('the borrower protects their own loan (top-up, payments)'),
  setSharedTopUp: ends('the borrower protects their own loans (shared top-up)'),
  setExitInstruction: ends('the borrower protects their own loan (sell and repay before liquidation)'),
  extendLoanInPlace: ends('an open loan is extended on its own terms'),
  // A change by agreement keeps the loan's own tokens, like the extension.
  agreeLoanChange: ends('an open loan gets new terms its two sides agree on'),
  setAutoExtendBorrowerCaps: ends('an open loan is extended on its own terms'),
  setAutoExtendLenderCaps: ends('an open loan is extended on its own terms'),
  // A refinance keeps the loan's own tokens, like the request itself.
  setAutoRefinanceCaps: ends('the borrower moves their own loan to a new lender'),
  setRefillRule: ends('the borrower protects their own loan (reserve refill)'),
  runLoanChange: ends('an open loan gets new terms its two sides agreed on'),

  acceptSignedBasketOffer: NOT_SENT,
  acceptSignedOfferWithPermit: NOT_SENT,
  addLendingBalance: NOT_SENT,
  // Backs only loans not yet opened, so it is a new commitment (PLT-067).
  addRateAuctionCollateral: NOT_SENT,
  bidRateAuction: NOT_SENT,
  borrowInstant: NOT_SENT,
  createAggregatorAdapter: NOT_SENT,
  createBasketOffer: NOT_SENT,
  createCollectionOffer: NOT_SENT,
  createTakeoverOffer: NOT_SENT,
  fillCollectionOffer: NOT_SENT,
  fillSignedCollectionOffer: NOT_SENT,
  flashLoan: NOT_SENT,
  improveRateAuctionBid: NOT_SENT,
  matchBasketOffers: NOT_SENT,
  matchBasketSlot: NOT_SENT,
  matchCollectionOffer: NOT_SENT,
  matchIntent: NOT_SENT,
  matchSignedOffer: NOT_SENT,
  openRateAuction: NOT_SENT,
  recommitHeldToIntent: NOT_SENT,
  rollIntentLoan: NOT_SENT,
  sellLoanViaBuyOfferFor: NOT_SENT,
  sellToSlot: NOT_SENT,
  sellToSlotFor: NOT_SENT,
  setAdvanceSlot: NOT_SENT,
  setAutoOptInOnNewLoan: NOT_SENT,
  setBasketSlot: NOT_SENT,
  setBuyingSlot: NOT_SENT,
  setDefaultAutoRefinanceCaps: NOT_SENT,
  setFlashConsent: NOT_SENT,
  setInstantSlot: NOT_SENT,
  setLenderIntent: NOT_SENT,
  setRelendReturns: NOT_SENT,
  setSaleInstruction: NOT_SENT,
  setSwapInSlot: NOT_SENT,
  setTermAfterContinuing: NOT_SENT,
  settleRateAuction: NOT_SENT,
  simulateSellNowFill: NOT_SENT,
  takeAdvance: NOT_SENT,
  takeoverInstant: NOT_SENT,
  takeoverInstantFor: NOT_SENT,

  acceptOfferInternal: DIAMOND_ONLY,
  acceptStoredInternal: DIAMOND_ONLY,
  completeLoanSaleInternal: DIAMOND_ONLY,
  createCollectionParent: DIAMOND_ONLY,
  createBasketSaleOffer: DIAMOND_ONLY,
  createCollectionSlice: DIAMOND_ONLY,
  createOfferInternal: DIAMOND_ONLY,
  createSignedBasketOfferVault: DIAMOND_ONLY,
  createSignedCollectionSlice: DIAMOND_ONLY,
  createSignedOfferVault: DIAMOND_ONLY,
  createSignedOfferWallet: DIAMOND_ONLY,
  fillBasketSlot: DIAMOND_ONLY,
  fillInstant: DIAMOND_ONLY,
  initiateLoan: DIAMOND_ONLY,
  matchCoreInternal: DIAMOND_ONLY,
  matchCoreValues: DIAMOND_ONLY,
  openOfferOnBook: DIAMOND_ONLY,
  sellNowFill: DIAMOND_ONLY,
  settleAuctionBid: DIAMOND_ONLY,
  takeSignedMatchSlice: DIAMOND_ONLY,
};

/** What the legs of a step came to: the uncheckable legs (empty = clear),
 *  or a step whose legs could not be established. */
export type OpeningLegs = ScreenTarget[] | 'unknown';

/** The one refusal text, or null when the step may go ahead. */
export function openingHoldTextFor(legs: OpeningLegs): string | null {
  if (legs === 'unknown') return copy.tokenSecurity.copyNotRun;
  if (legs.length === 0) return null;
  return gateUnknownText(screenLegLabel(legs[0].key));
}

/** The uncheckable legs among a set of asset-field records; a record the
 *  caller could not find (`null`) makes the whole step unknown. Empty in a
 *  build that runs the token check. */
export function uncheckableLegs(
  chainId: number | undefined,
  records: ReadonlyArray<AssetFields | null>,
): OpeningLegs {
  return uncheckableTargets(chainId, records.map((r) => (r === null ? null : screenTargets(r))));
}

/** The uncheckable legs among the targets each source came to; a source
 *  that could not be read (`null`) makes the whole step unknown. */
function uncheckableTargets(
  chainId: number | undefined,
  sources: ReadonlyArray<ScreenTarget[] | null>,
): OpeningLegs {
  if (tokenCheckRunsHere()) return [];
  if (sources.some((s) => s === null)) return 'unknown';
  return sources.flatMap((s) => s!).filter((t) => needsSecurityCheck(chainId, t.address));
}

/** The match band's text for two offers it already holds (sync). The write
 *  path re-reads both offers from the chain and reaches the same text. */
export function openingHoldText(
  chainId: number | undefined,
  offers: ReadonlyArray<AssetFields | null>,
): string | null {
  return openingHoldTextFor(uncheckableLegs(chainId, offers));
}

/** The signer's question for a signed offer it is about to sign: its legs
 *  are the order's own fields (an order whose asset fields do not read is
 *  refused in the copy). */
export function orderOpeningRefusal(chainId: number, order: unknown): string | null {
  return openingHoldText(chainId, [asAssetFields(order)]);
}

/** The chain reads the rule needs. */
export interface OpeningReader {
  readContract(args: {
    address: `0x${string}`;
    abi: Abi;
    functionName: string;
    args: readonly unknown[];
  }): Promise<unknown>;
}

function asAssetFields(v: unknown): AssetFields | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const str = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : null);
  const lendingAsset = str('lendingAsset');
  const collateralAsset = str('collateralAsset');
  const prepayAsset = str('prepayAsset');
  if (
    lendingAsset === null ||
    collateralAsset === null ||
    prepayAsset === null ||
    o.assetType === undefined ||
    o.collateralAssetType === undefined
  ) {
    return null;
  }
  // A token loan against a token with no collateral named is a basket (its
  // legs are elsewhere) or malformed: its legs are not in these fields, so
  // they are unknown here, never "no collateral to check".
  if (Number(o.assetType) === 0 && Number(o.collateralAssetType) === 0 && /^0x0{40}$/i.test(collateralAsset)) return null;
  return {
    assetType: Number(o.assetType),
    collateralAssetType: Number(o.collateralAssetType),
    lendingAsset,
    collateralAsset,
    prepayAsset,
  };
}

async function readStruct(
  reader: OpeningReader,
  diamond: `0x${string}`,
  id: unknown,
): Promise<AssetFields | null> {
  try {
    if (typeof id !== 'bigint' && typeof id !== 'number') return null;
    const out = await reader.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM as Abi,
      functionName: 'getOffer',
      args: [BigInt(id)],
    });
    return asAssetFields(out);
  } catch {
    return null;
  }
}

/** The targets of a basket acceptance `{ terms: { lendingAsset, … }, legs:
 *  [{ asset, … }] }`, or null when it does not read as one. */
function basketTargets(v: unknown): ScreenTarget[] | null {
  const b = v as { terms?: { lendingAsset?: unknown }; legs?: unknown } | null | undefined;
  const lending = b?.terms?.lendingAsset;
  if (typeof lending !== 'string' || !Array.isArray(b?.legs) || b.legs.length === 0) return null;
  const assets = b.legs.map((l) => (l as { asset?: unknown } | null)?.asset);
  if (!assets.every((a): a is string => typeof a === 'string')) return null;
  const targets = basketScreenTargets(lending, assets);
  // Every leg must be among the targets: one the screen has no name for is
  // unknown, never dropped.
  return targets.length === assets.length + 1 ? targets : null;
}

async function targetsFor(
  entry: { legs: readonly LegSource[] },
  args: readonly unknown[],
  reader: OpeningReader,
  diamond: `0x${string}`,
): Promise<Array<ScreenTarget[] | null>> {
  const of = (r: AssetFields | null) => (r === null ? null : screenTargets(r));
  const out: Array<ScreenTarget[] | null> = [];
  for (const src of entry.legs) {
    if (src.from === 'struct') {
      out.push(of(asAssetFields(args[src.arg])));
    } else if (src.from === 'basket') {
      out.push(basketTargets(args[src.arg]));
    } else {
      for (const i of src.args) out.push(of(await readStruct(reader, diamond, args[i])));
    }
  }
  return out;
}

/**
 * The write path's question: may this Diamond call go to the wallet in this
 * build? Returns the refusal text, or null. A `multicall` is answered for
 * every call inside it; a call the copy cannot decode is refused.
 */
export async function openingRefusal(opts: {
  chainId: number;
  diamond: `0x${string}`;
  functionName: string;
  args: readonly unknown[];
  reader: OpeningReader;
  /** The connected account the step is sent from. */
  account: `0x${string}`;
}): Promise<string | null> {
  if (tokenCheckRunsHere()) return null;
  return refusalFor(opts, 0);
}

async function refusalFor(
  opts: {
    chainId: number;
    diamond: `0x${string}`;
    functionName: string;
    args: readonly unknown[];
    reader: OpeningReader;
    account: `0x${string}`;
  },
  depth: number,
): Promise<string | null> {
  if (opts.functionName === 'multicall') {
    if (depth > 0) return copy.tokenSecurity.copyNotRun;
    const calls = opts.args[0];
    if (!Array.isArray(calls)) return copy.tokenSecurity.copyNotRun;
    for (const call of calls) {
      const data = (call as { callData?: unknown } | null)?.callData;
      if (typeof data !== 'string' || !data.startsWith('0x')) return copy.tokenSecurity.copyNotRun;
      let decoded: { functionName: string; args?: readonly unknown[] };
      try {
        decoded = decodeFunctionData({ abi: DIAMOND_ABI_VIEM as Abi, data: data as `0x${string}` });
      } catch {
        return copy.tokenSecurity.copyNotRun;
      }
      const inner = await refusalFor(
        { ...opts, functionName: decoded.functionName, args: decoded.args ?? [] },
        depth + 1,
      );
      if (inner !== null) return inner;
    }
    return null;
  }
  const entry = OPENING_FUNCTIONS[opts.functionName];
  if (entry === undefined) return null; // not an opening step
  if ('exempt' in entry) return null;
  if ('refused' in entry) return copy.tokenSecurity.copyNotRun;
  if (opts.functionName === 'createOffer' && (await isOwnRefinanceRequest(opts.args[0], opts))) {
    return null;
  }
  const targets = await targetsFor(entry, opts.args, opts.reader, opts.diamond);
  return openingHoldTextFor(uncheckableTargets(opts.chainId, targets));
}

/**
 * A borrower's request to refinance their OWN loan on the loan's own tokens
 * moves that loan to a new lender: it protects the position, so it is never
 * held back (Security's ruling on rule C). Both halves are read from the
 * chain through the step's read client, never from a screen: the target
 * loan's principal, collateral and prepayment assets (and their kinds) must
 * each equal the request's, and the account sending it must hold the loan's
 * borrower position. Any other request, or any read that fails, is held
 * like an ordinary offer.
 */
async function isOwnRefinanceRequest(
  params: unknown,
  opts: { diamond: `0x${string}`; reader: OpeningReader; account: `0x${string}` },
): Promise<boolean> {
  try {
    if (!params || typeof params !== 'object') return false;
    const target = (params as { refinanceTargetLoanId?: unknown }).refinanceTargetLoanId;
    if (typeof target !== 'bigint' && typeof target !== 'number') return false;
    if (BigInt(target) === 0n) return false;
    const offered = asAssetFields(params);
    if (offered === null) return false;
    const loan = (await opts.reader.readContract({
      address: opts.diamond,
      abi: DIAMOND_ABI_VIEM as Abi,
      functionName: 'getLoanDetails',
      args: [BigInt(target)],
    })) as Record<string, unknown> | null;
    if (!loan || typeof loan !== 'object') return false;
    const same = (a: unknown, b: unknown) =>
      typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
    if (
      Number(loan.assetType) !== offered.assetType ||
      Number(loan.collateralAssetType) !== offered.collateralAssetType ||
      !same(loan.principalAsset, offered.lendingAsset) ||
      !same(loan.collateralAsset, offered.collateralAsset) ||
      !same(loan.prepayAsset, offered.prepayAsset)
    ) {
      return false;
    }
    const tokenId = loan.borrowerTokenId;
    if (typeof tokenId !== 'bigint' && typeof tokenId !== 'number') return false;
    const holder = await readPositionHolderOn(opts.reader, opts.diamond, tokenId);
    return holder !== 'gone' && holder.toLowerCase() === opts.account.toLowerCase();
  } catch {
    return false;
  }
}
