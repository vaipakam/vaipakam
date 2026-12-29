/**
 * OFF-59 — signing a new order from the desk's ticket, and listing it on the
 * offer book. Signing is off the chain: the wallet signs the order's terms
 * (EIP-712, bound to this network and deployment), nothing is set aside, and
 * nothing reaches the chain until a taker fills it. At a fill the protocol
 * draws the stake from the signer's own vault, checking then what it would
 * check of a posted offer; until then the order binds the signer, and only
 * an on-chain cancel stops it before it lapses.
 *
 * What the reader reviews is what the wallet signs: the order is built once,
 * with its nonce, when the review opens (`signDraftFrom`), and the receipt
 * and the signature both read that one order (RB-REVIEW). The review states
 * what the vault holds free of the stake now, read from the protocol, and
 * never blocks on it: a fill draws on the vault as it stands then.
 *
 * Listing is one POST to the offer book. Its answer is read by status
 * (`bookAnswer`): listed, refused with the book's own code, or unknown. A
 * signed order whose answer is unknown is kept on this device so it can be
 * sent again (the book lists an order once); a refused one is dropped,
 * since nobody else holds its signature.
 */
import type { Abi, PublicClient } from 'viem';
import { zeroAddress as ZERO_ADDRESS } from 'viem';
import { SignedOfferFacetABI, VaultDepositoryFacetABI } from '@vaipakam/contracts/abis';
import { copy } from '../../content/copy';
import { refusalFromError, stopped } from '../eligibility/refusal';
import { readOpeningClass, type AssetClass } from '../offers/assets';
import { readTreasuryFeeBps } from '../offers/reads';
import { lifRateBpsUp, readLifTerms, type LifTerms } from '../offers/initiationFee';
import { isContractAnswer } from '../reads/answer';
import { formatBps } from '../ui/format';
import type { CopyAccess } from '../copy/useCopy';
import { ASSET_TYPE } from '../nft/nft';
import { createParams } from '../post/postModel';
import type { PostDraft } from '../post/postReview';
import type { Receipt, ReceiptRow, ReceiptText } from '../receipt/types';
import { figured, textValue } from '../receipt/types';
import { IndexerUnavailable, type IndexerPoster } from '../reads/world/indexerClient';
import { lapseText, orderSentence, type AmountWords } from './cancelSigned';
import { bookAnswer, nonceAboveFloor, orderHashOf, signedStake, type BookAnswer, type SignedOrderWire } from './signedOrder';
import { NO_COLLECTION, NO_RATE_LINK, NO_DUE_BY, NO_PRICE_LIMIT, NO_TAKER_LIST } from '@vaipakam/lib/signedOfferWire';
import { boundFromStamp, readStampBasis, stampRows, type StampBasis } from '../risk/openingStamp';
import { loanRiskKey } from '../risk/keyRisks';
import { isPrivateOrder, namesList, namesTaker } from './privateLink';
import { buildTakerList } from './takerList';
import { stageFormProblem } from './takerStages';
import { stageSentences, takerRows } from './takerText';
import { selectorOf } from '../capability/routes';
import type { SignedFormat } from './ticket';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const DEPOSITORY = VaultDepositoryFacetABI as Abi;
const SIGNED_OFFER = SignedOfferFacetABI as Abi;
const ZERO = '0x0000000000000000000000000000000000000000';
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/**
 * #3327 — what the order signs beside its terms: the protocol fees read now,
 * signed as the highest the maker accepts (a later rise refuses the fill
 * instead of re-pricing it), and the signer's cancel floor, which the nonce
 * is drawn above (every order with a nonce below it is cancelled).
 */
export interface SignTerms {
  treasuryFeeBps: bigint;
  /** The initiation fee's term rule (#3649): the signed cap is its rate at
   *  the order's term, rounded up, as the protocol compares it. */
  lif: LifTerms;
  cancelFloor: bigint;
  /** #4475 — for a borrower's order, what its stamp rows and signed bound
   *  rest on: both classes as loan creation reads them and the line and
   *  discount a loan would fix at opening now (null within it for collateral
   *  with no market price, which records neither figure). null for a
   *  lender's order. Read by the one rule every route shares. */
  stampBasis: StampBasis | null;
  /** Whether the token lent and the collateral count as liquid for a loan
   *  opened now. The order signs both, and a fill is refused unless each
   *  still stands as signed. */
  standing: { lending: AssetClass; collateral: AssetClass };
  /** The version of the signer's own vault settings, shown to them before
   *  they sign (`shownSettingsVersion`): the order lapses once something
   *  loosens the vault after that. */
  settingsVersion: bigint;
}

/** What {@link readSignTerms} reads: everything the order signs but the
 *  settings version, which is read where the user can be told of it. */
export type SignTermsRead = Omit<SignTerms, 'settingsVersion'>;

/** Reads what the order signs beside its terms. A borrower's order also
 *  signs the stamp its collateral has now (#4475). */
export async function readSignTerms(
  c: PublicClient,
  diamond: Hex,
  account: Hex,
  side: PostDraft['side'],
  pair: { lending: Hex; collateral: Hex },
): Promise<SignTermsRead> {
  const classes = Promise.all([readOpeningClass(c, diamond, pair.lending), readOpeningClass(c, diamond, pair.collateral)]);
  const [treasuryFeeBps, lif, cancelFloor, [lending, collateral], stampBasis] = await Promise.all([
    readTreasuryFeeBps(c, diamond),
    readLifTerms(c, diamond),
    (c.readContract({ address: diamond, abi: SIGNED_OFFER, functionName: 'signedOfferCancelFloor', args: [account] }) as Promise<bigint>).catch(
      (e: unknown) => {
        // A deployment that predates the floor has none; any other failure
        // is thrown, so an unread floor never reads as none.
        if (isContractAnswer(e) && refusalFromError(e).code === 'FunctionDoesNotExist') return 0n;
        throw e;
      },
    ),
    classes,
    // Collateral with no market price records neither figure at opening, so
    // its order signs no bound and its review says the line does not apply.
    side === 'borrower' ? classes.then((read) => readStampBasis(c, diamond, pair.lending, pair.collateral, read)) : null,
  ]);
  return { treasuryFeeBps, lif, cancelFloor, stampBasis, standing: { lending, collateral } };
}

const NO_LIST = { wallets: [], opensAt: 0n } as const;

/** The order under review: built once, with its nonce, for one wallet on
 *  one network. */
export interface SignDraft {
  /** `chainId:account` the review was opened for (RB-REVIEW). */
  identity: string;
  chainId: number;
  draft: PostDraft;
  order: SignedOrderWire;
  orderHash: Hex;
  /** #4811 — the wallets behind the order's list root, for the review's names
   *  and each one's own link; empty when the order names no list. Only this
   *  device holds them: the order carries the root alone. */
  listed: Hex[];
  /** #4810 — the maker lets the offer book keep this private order and list
   *  it from its open time: a second signature, a consent, follows the
   *  order's. Only an order that opens to any wallet can be published. */
  publish: boolean;
  /** #4475 — what the borrower's signed bound was read on (see
   *  `SignTerms.stampBasis`); null for a lender's order. */
  stampBasis: StampBasis | null;
}

/** The order as signed, kept until the offer book's answer is known. */
export interface SignedRecord {
  identity: string;
  chainId: number;
  order: SignedOrderWire;
  orderHash: Hex;
  signature: Hex;
}

export function identityOf(chainId: number, account: Hex): string {
  return `${chainId}:${account.toLowerCase()}`;
}

/**
 * OFF-59 — the signed order for a ticket's draft, in the wire form the book
 * stores and a taker replays (addresses lowercased, numbers as decimal
 * text), built from the same `createParams` a posted offer sends, so the
 * two carry the same terms.
 *
 * The app signs only orders a fill can draw from the signer's own vault in
 * one piece: ERC-20 on both sides, one size, all or none (the protocol's
 * matcher would otherwise fill slices of it), no fee tariff and no price
 * guard (a signed order carries neither). Its signature lapses with it: the
 * deadline is the expiry, and an order with no expiry is refused, because
 * only an on-chain cancel would ever stop it. Each refusal throws: the
 * ticket never builds such a draft in sign mode.
 */
export function signedOrderFrom(
  draft: PostDraft,
  signer: Hex,
  nonce: bigint,
  terms: SignTerms,
  taker: Hex | null = null,
  openToAllAt: bigint = 0n,
  list: { wallets: readonly Hex[]; opensAt: bigint } = NO_LIST,
): SignedOrderWire {
  const { parsed, pair } = draft;
  if (taker !== null && (!ADDRESS.test(taker) || taker.toLowerCase() === ZERO || taker.toLowerCase() === signer.toLowerCase())) {
    throw new Error('a private order names one other wallet as its taker');
  }
  // #4810 — an open time widens who may take a private order; on an order
  // open to everyone it has no meaning, and the protocol refuses it. One at
  // or after the lapse would never open, so the app never signs one.
  // #4811 — the other wallets that may take it, as the root of their list;
  // with a named wallet they join it at `list.opensAt`.
  const listed = list.wallets.length === 0 ? null : buildTakerList(list.wallets, signer);
  if (listed !== null && 'problem' in listed) throw new Error('a private order’s list holds other wallets, each once');
  if (taker !== null && list.wallets.some((w) => w.toLowerCase() === taker.toLowerCase())) throw new Error('the wallet with the first turn is not on the list as well');
  if (openToAllAt !== 0n && taker === null && listed === null) throw new Error('only a private order opens to any wallet later');
  if (list.opensAt !== 0n && list.opensAt >= draft.expiresAt) throw new Error('a private order’s list opens before it lapses');
  if (openToAllAt !== 0n && openToAllAt >= draft.expiresAt) throw new Error('a private order opens to any wallet before it lapses');
  if (pair.leg.kind !== 'erc20') throw new Error('a signed order takes token collateral only');
  // A price the protocol can't use now leaves a token's standing unknown, so
  // no order is signed on it.
  if (terms.standing.lending === 'distrusted' || terms.standing.collateral === 'distrusted') throw stopped('PriceNotUsable', copy.signNew.standingUnread.text);
  if (draft.expiresAt === 0n) throw new Error('a signed order needs an expiry');
  if (parsed.fillMode !== 'aon' || parsed.amount !== parsed.amountMax || parsed.collateralFloor !== parsed.collateral) {
    throw new Error('a signed order is one size, all or none');
  }
  if (parsed.tariff !== null || parsed.guardBps !== null) throw new Error('a signed order carries no fee tariff and no price guard');
  // #4475 — a borrower's order signs the stamp read with its terms as its
  // bound; createParams posts none for a lender's.
  const takerFields = {
    allowedTaker: taker === null ? ZERO : taker.toLowerCase(),
    takerRoot: listed === null ? NO_TAKER_LIST.takerRoot : listed.root,
    listOpenAt: String(list.opensAt),
    openToAllAt: String(openToAllAt),
  };
  // The protocol's own refusals of the four fields together: a form it
  // refuses for every taker is never signed.
  const form = stageFormProblem(takerFields);
  if (form !== null) throw new Error(`a private order’s stages are out of order (${form})`);
  const p = createParams(parsed, pair, draft.expiresAt, draft.side, ZERO, boundFromStamp(terms.stampBasis?.stamp ?? null));
  const lower = (a: Hex) => a.toLowerCase();
  return {
    offerType: String(p.offerType),
    lendingAsset: lower(p.lendingAsset),
    amount: String(p.amount),
    amountMax: String(p.amountMax),
    interestRateBps: String(p.interestRateBps),
    interestRateBpsMax: String(p.interestRateBpsMax),
    collateralAsset: lower(p.collateralAsset),
    collateralAmount: String(p.collateralAmount),
    collateralAmountMax: String(p.collateralAmountMax),
    durationDays: String(p.durationDays),
    assetType: String(p.assetType),
    collateralAssetType: String(p.collateralAssetType),
    tokenId: String(p.tokenId),
    quantity: String(p.quantity),
    collateralTokenId: String(p.collateralTokenId),
    collateralQuantity: String(p.collateralQuantity),
    prepayAsset: lower(p.prepayAsset),
    allowsPartialRepay: p.allowsPartialRepay,
    allowsPrepayListing: p.allowsPrepayListing,
    allowsParallelSale: p.allowsParallelSale,
    expiresAt: String(p.expiresAt),
    fillMode: String(p.fillMode),
    periodicInterestCadence: String(p.periodicInterestCadence),
    refinanceTargetLoanId: String(p.refinanceTargetLoanId),
    useFullTermInterest: p.useFullTermInterest,
    // This app posts no lender "either" offers (#3621); the one flag it may
    // carry is #4733's "this term or shorter", exactly as a posted offer.
    lifecycleFlex: String(p.lifecycleFlex),
    // #3682 — this app names no integrator on its own orders.
    integrator: ZERO_ADDRESS,
    creatorFull: false,
    creatorMaxCStar: '0',
    creatorAllowFullDowngrade: false,
    maxTreasuryFeeBps: String(terms.treasuryFeeBps),
    // #3649 — the rate at this order's term, rounded up: the protocol
    // compares the cap with exactly that, so the base rate would refuse
    // every fill of a term past the base term.
    maxLoanInitiationFeeBps: String(lifRateBpsUp(terms.lif, p.durationDays)),
    // #4204 — a private order names the one wallet that may take it, and
    // the protocol refuses a fill from any other; an ordinary order names
    // none. This app names no co-signer (#3327 follow-ups).
    // #4810/#4811 — a list of wallets, and the stage times, are signed too.
    ...takerFields,
    coSigner: ZERO,
    signer: lower(signer),
    nonce: String(nonce),
    deadline: String(p.expiresAt),
    // An ordinary order: collection offers are posted on-chain (#3328).
    ...NO_COLLECTION,
    ...NO_RATE_LINK,
    minLiquidationLtvBps: String(p.minLiquidationLtvBps),
    maxLiqDiscountBps: String(p.maxLiqDiscountBps),
    ...NO_DUE_BY,
    // This app signs no price-move limit on an order.
    ...NO_PRICE_LIMIT,
    settingsVersion: String(terms.settingsVersion),
    lendingAssetIlliquid: terms.standing.lending === 'illiquid',
    collateralAssetIlliquid: terms.standing.collateral === 'illiquid',
  };
}

/** The order a ticket's draft signs, with a fresh nonce above the signer's
 *  cancel floor, naming `taker` as the only wallet that may take it when
 *  given (#4204). Throws when the draft is not one a signed order can carry
 *  (`signedOrderFrom`). */
export function signDraftFrom(
  draft: PostDraft,
  chainId: number,
  account: Hex,
  terms: SignTerms,
  opts: { nonce?: bigint; taker?: Hex | null; openToAllAt?: bigint; publish?: boolean; listed?: readonly Hex[]; listOpenAt?: bigint } = {},
): SignDraft {
  const order = signedOrderFrom(draft, account, opts.nonce ?? nonceAboveFloor(terms.cancelFloor), terms, opts.taker ?? null, opts.openToAllAt ?? 0n, {
    wallets: opts.listed ?? [],
    opensAt: opts.listOpenAt ?? 0n,
  });
  return {
    identity: identityOf(chainId, account),
    chainId,
    draft,
    order,
    orderHash: orderHashOf(order),
    listed: [...(opts.listed ?? [])],
    publish: opensToAll(order) && opts.publish !== false,
    stampBasis: terms.stampBasis,
  };
}

/** #4810 — the time an order opens to any wallet; 0 when it never does. */
export function openToAllTime(o: Pick<SignedOrderWire, 'openToAllAt'>): bigint {
  return BigInt(o.openToAllAt);
}

/** #4810 — whether a private order opens to any wallet before it lapses. */
export function opensToAll(o: Pick<SignedOrderWire, 'openToAllAt'>): boolean {
  return openToAllTime(o) > 0n;
}

/** What the review reads from the chain: its clock, and what the signer's
 *  vault holds free of the stake asset (the protocol's own count, the rule a
 *  fill applies; null with the reason when it could not be read). */
export interface SignReview {
  chainNow: bigint;
  free: { kind: 'read'; amount: bigint } | { kind: 'unread'; reason: string };
  readAt: number;
}

export async function readSignReview(c: PublicClient, diamond: Hex, order: SignedOrderWire): Promise<SignReview> {
  const stake = signedStake(order);
  const [block, free] = await Promise.all([
    c.getBlock({ blockTag: 'latest' }),
    (
      c.readContract({
        address: diamond,
        abi: DEPOSITORY,
        functionName: 'freeHolding',
        args: [order.signer as Hex, ASSET_TYPE.erc20, stake.asset, 0n],
      }) as Promise<bigint>
    ).then(
      (amount): SignReview['free'] => ({ kind: 'read', amount }),
      (e: unknown): SignReview['free'] => ({ kind: 'unread', reason: (e as Error).message?.split('\n')[0] ?? 'no answer' }),
    ),
  ]);
  return { chainNow: block.timestamp, free, readAt: Date.now() };
}

/**
 * #4810 — the fill this app signs for. Every function taking a signed order
 * got a new selector with the order's current type, so a Diamond that routes
 * this one takes what this app signs; one that does not still takes an
 * earlier type, and nothing signed here could fill there.
 */
export const SIGNED_FILL_SELECTOR: Hex = selectorOf(SIGNED_OFFER, 'acceptSignedOffer');

/** The format the protocol here takes, from the routed functions read off
 *  its loupe (null while unread, with the read's failure when it failed). */
export function signedFormatOf(routed: ReadonlySet<string> | null | undefined, readError: string | null): SignedFormat {
  if (routed === null || routed === undefined) return readError !== null ? { unread: readError } : 'reading';
  return routed.has(SIGNED_FILL_SELECTOR) ? 'current' : 'earlier';
}

/** What stops the signature, first first; empty when it may be signed. */
export type SignBlocker = 'no-book' | 'identity' | 'lapsed' | 'opened' | 'list-opened';

export function signBlockers(d: SignDraft, r: SignReview | null, ctx: { identity: string | null; bookConfigured: boolean }): SignBlocker[] {
  const out: SignBlocker[] = [];
  // A private order (#4204) travels by link and reaches the book only when
  // its maker schedules it there (#4810).
  if (!ctx.bookConfigured && (!isPrivateOrder(d.order) || d.publish)) out.push('no-book');
  if (ctx.identity !== d.identity) out.push('identity');
  if (r !== null && r.chainNow >= BigInt(d.order.expiresAt)) out.push('lapsed');
  // #4810 — a named wallet's turn already over on the chain's clock: the
  // order would be open to any wallet from the moment it is signed.
  else if (r !== null && opensToAll(d.order) && r.chainNow >= openToAllTime(d.order)) out.push('opened');
  // #4811 — the first wallet's turn already over: the others would join it
  // from the moment it is signed, which is not what the review states.
  else if (r !== null && d.order.listOpenAt !== '0' && r.chainNow >= BigInt(d.order.listOpenAt)) out.push('list-opened');
  return out;
}

/** The answer of the check made right before the wallet is asked to sign:
 *  nothing stops it, or what does, or why it could not be read. */
export type FreshSignCheck = { ok: true } | { ok: false; blockers: SignBlocker[] } | { ok: false; unread: string };

/**
 * Read the chain again and apply `signBlockers` to that answer, right before
 * the signature is asked for. The review's own read can be a refresh behind,
 * and an order signed after its lapse or its open time is not the one the
 * review describes. An unread clock stops the signature too.
 */
export async function freshSignCheck(
  read: () => Promise<SignReview>,
  d: SignDraft,
  ctx: { identity: string | null; bookConfigured: boolean },
): Promise<FreshSignCheck> {
  let r: SignReview;
  try {
    r = await read();
  } catch (e) {
    return { ok: false, unread: (e as Error).message?.split('\n')[0] ?? 'no answer' };
  }
  const blockers = signBlockers(d, r, ctx);
  return blockers.length === 0 ? { ok: true } : { ok: false, blockers };
}

/** How much more the vault must hold free for a fill to draw the stake;
 *  0 when it holds enough now, null when that could not be read. */
export function stakeShortfall(d: Pick<SignDraft, 'order'>, r: Pick<SignReview, 'free'>): bigint | null {
  if (r.free.kind !== 'read') return null;
  const need = signedStake(d.order).amount;
  return r.free.amount >= need ? 0n : need - r.free.amount;
}

/** RB-CONFIDENCE — the receipt shown before the wallet signs. */
/** `walletWords` names a listed wallet to the reader (their own nickname and
 *  the address); the address alone when not given. */
export function signNewReceipt(d: SignDraft, r: SignReview, amount: AmountWords, copy: Copy, walletWords: (wallet: string) => string = (w) => w): Receipt {
  const { text, format } = copy;
  const stake = signedStake(d.order);
  const listed = namesList(d.order);
  const rows: ReceiptRow[] = [
    { label: text('signNew.rowOrder'), value: textValue(figured((exact) => orderSentence(d.order, amount, copy, exact))), binding: true },
    // #4811 — an order to several contacts: each stage in one line, naming
    // every wallet, and what the wallet's own prompt will show for the list.
    ...(listed
      ? [
          { label: text('signNew.rowStages'), value: { kind: 'text' as const, text: stageSentences(d.order, d.listed, walletWords, copy).join(' ') }, binding: true },
          { label: text('signNew.rowFingerprint'), value: { kind: 'text' as const, text: format('signNew.fingerprint', { root: d.order.takerRoot }) }, binding: true },
        ]
      : []),
    ...(!listed && namesTaker(d.order)
      ? takerRows(d.order, copy).map(({ label, value, binding }): ReceiptRow => ({ label, value, binding }))
      : []),
    // The book's keeping is the maker's separate consent, not the order's.
    ...(opensToAll(d.order)
      ? [{ label: text('signNew.rowPublication'), value: { kind: 'text' as const, text: text(d.publish ? 'signNew.publishScheduled' : 'signNew.publishPrivate') }, binding: false }]
      : []),
    { label: text('signNew.rowLapses'), value: { kind: 'text', text: lapseText(d.order, copy) }, binding: true },
    { label: text('signNew.rowFills'), value: { kind: 'text', text: text('signNew.fillsWhole') }, binding: true },
    {
      label: text('signNew.rowStanding'),
      value: {
        kind: 'text',
        text: format('signNew.standing', {
          lending: text(d.order.lendingAssetIlliquid ? 'signNew.illiquid' : 'signNew.liquid'),
          collateral: text(d.order.collateralAssetIlliquid ? 'signNew.illiquid' : 'signNew.liquid'),
        }),
      },
      binding: true,
    },
    // #4475 — a borrower's order: the two figures a loan fixes at opening,
    // as the order signs them. A lender fills it later, so the classes that
    // decide what the figures do are the fill's, not today's.
    ...(d.draft.side === 'borrower' && d.stampBasis ? stampRows(d.stampBasis, copy, 'later') : []),
    {
      label: text('signNew.rowFeeCaps'),
      value: {
        kind: 'text',
        text: format('signNew.feeCaps', {
          interest: formatBps(BigInt(d.order.maxTreasuryFeeBps)),
          start: formatBps(BigInt(d.order.maxLoanInitiationFeeBps)),
        }),
      },
      binding: true,
    },
    { label: text('signNew.rowNow'), value: { kind: 'text', text: text('signNew.nowNothing') }, binding: false },
    { label: text('signNew.rowAtFill'), value: { kind: 'amount', asset: stake.asset, amount: stake.amount }, binding: true, movesOut: true },
    {
      label: text('signNew.rowFree'),
      value: r.free.kind === 'read' ? { kind: 'amount', asset: stake.asset, amount: r.free.amount } : { kind: 'unknown', why: r.free.reason },
      binding: false,
    },
  ];
  const consequences: ReceiptText[] = [
    text('signNew.checksAtFill'),
    text('signNew.feeCapsNote'),
    ...(d.order.lendingAssetIlliquid || d.order.collateralAssetIlliquid ? [text('signNew.unpricedNote')] : []),
    text('signNew.loosenedNote'),
    text('signedOrders.onlyWay'),
    text('signNew.network'),
    ...(isPrivateOrder(d.order)
      ? [
          text(
            opensToAll(d.order)
              ? d.publish
                ? 'signNew.publishNote'
                : listed
                  ? 'signNew.privateOpensNoteList'
                  : 'signNew.privateOpensNote'
              : listed
                ? 'privateLink.notListedList'
                : 'privateLink.notListed',
          ),
          ...(listed ? [text('signNew.listPrivacy')] : []),
          ...(listed && namesTaker(d.order) ? [text('signNew.firstVisible')] : []),
          text('privateLink.vouch'),
        ]
      : []),
    // The clock runs on while the wallet asks, and a signature given after
    // the time is one any wallet may use at once.
    ...(opensToAll(d.order) ? [text('signNew.clockRuns')] : []),
  ];
  const short = stakeShortfall(d, r);
  if (short !== null && short > 0n) {
    consequences.push(figured((exact) => format('signNew.short', { missing: amount(stake.asset, short, exact) })));
  }
  return { title: text(isPrivateOrder(d.order) ? 'privateLink.reviewTitle' : 'signNew.title'), rows, consequences, ifWrong: text(loanRiskKey(d.draft.side, 'unknown')), prompts: d.publish ? 2 : 1, readAt: r.readAt };
}

/** The book's answer with the request reference (#3922) of the send that
 *  produced it, for the person to quote: the service's own when it answered,
 *  else the one this app sent, null when no request went out. */
export type ListAnswer = BookAnswer & { reference: string | null };

/** Send a signed order to the offer book. A refusal is an answer; no
 *  answer at all leaves whether it was listed unknown. */
export async function listSignedOrder(indexer: IndexerPoster, rec: SignedRecord, publication: Hex | null = null): Promise<ListAnswer> {
  try {
    // #4810 — a private order reaches the book only with the maker's own
    // consent to list it from its open time, sent beside the order.
    const body = publication === null
      ? { chainId: rec.chainId, order: rec.order, signature: rec.signature }
      : { chainId: rec.chainId, order: rec.order, signature: rec.signature, publication };
    const res = await indexer.postJson('/signed-offers', body);
    return { ...bookAnswer(res.status, res.body, rec.orderHash), reference: res.reference };
  } catch (e) {
    return e instanceof IndexerUnavailable
      ? { kind: 'unknown', reason: e.message, reference: e.reference }
      : { kind: 'unknown', reason: (e as Error).message, reference: null };
  }
}

/** The book's refusal, as a sentence. Codes the book shares with the chain
 *  are named; any other is quoted. */
export function refusalSentence(code: string, copy: Copy): string {
  switch (code) {
    case 'bad-signature':
      return copy.text('signNew.refusedSignature');
    case 'account-not-deployed':
      return copy.text('signNew.refusedNotSetUp');
    case 'nonce-used':
    case 'order-consumed':
    case 'order-terminal':
      return copy.text('signNew.refusedUsed');
    case 'below-cancel-floor':
      return copy.text('signNew.refusedCancelFloor');
    case 'publication-withdrawn':
      return copy.text('signNew.refusedWithdrawn');
    case 'publication-consent-missing':
    case 'bad-publication-signature':
    case 'invalid-publication-signature-shape':
      return copy.text('signNew.refusedConsent');
    case 'expired':
    case 'deadline-passed':
    case 'invalid-expiresAt':
    case 'invalid-deadline':
      return copy.text('signNew.refusedLapsed');
    default:
      return copy.format('signNew.refusedCode', { code });
  }
}
