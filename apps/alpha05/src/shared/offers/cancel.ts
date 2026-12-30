/**
 * OFF-48 / OFF-49 — cancelling an offer, or cleaning up an expired one:
 * `OfferCancelFacet.cancelOffer(offerId)`.
 *
 * The protocol's rule, which the review states before anything is signed:
 * - whoever holds the offer's position token may cancel it while it is open
 *   (the creator for a refinance request, or where no token is live); anyone
 *   may cancel an offer whose expiry has passed (the clean-up). The refund is
 *   the token holder's, never the caller's;
 * - an offer with nothing filled cannot be cancelled in its first few
 *   seconds unless it has expired (the cool-down that keeps a cancel from
 *   racing a counterparty's accept);
 * - an offer already taken whole, already cancelled or consumed by a sale is
 *   refused; cancelling is refused during a pause;
 * - what it releases is what the offer still locks in the vault it is held in:
 *   a lending offer's unlent principal (or a rental's NFT), a request's
 *   unused collateral (or a rental request's prepay and buffer). It is
 *   freed in the vault of whoever holds the offer's position token, as free
 *   balance (the payout rule: only the owner's own withdrawal reaches a
 *   wallet). The offer's position token is retired.
 * - an offer tied to a running loan (a position sale, an offset or a
 *   refinance request that carries its collateral) releases what that loan
 *   allows; the review says it cannot size that, and the finish card states
 *   what moved.
 * Past the cool-down a cancel and an accept are an ordinary race: whichever
 * lands first wins, and the other is refused.
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { AdminFacetABI, MetricsDashboardFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import { answerOrNull } from '../reads/answer';
import { freedInVault, OFFER_REFUND_CLASSES, readProtection, type PayoutRoute, type Protection } from '../protection/payout';
import { freedLeg, routeChanged, routedDestination, routeNotes } from '../protection/payoutCopy';
import type { Receipt, ReceiptRow } from '../receipt/types';
import { missing, type LegOutcome } from '../tx/outcome';
import { askThrough } from '../tx/simulate';
import { formatUtc, shortAddress } from '../ui/format';
import { offerState } from './myOffers';
import { readOfferCollateral, type OfferCollateral } from './offerCollateral';
import { readOfferHolder } from './parties';
import { OFFER_CANCEL, readOfferRouteDead, type OfferState } from './reads';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const ADMIN = AdminFacetABI as Abi;
const DASHBOARD = MetricsDashboardFacetABI as Abi;

const MEASURED_WHY = {
  linked: 'offerCancel.measuredLinked',
  linkUnread: 'offerCancel.measuredLinkUnread',
  carryOver: 'offerCancel.measuredCarryOver',
  buffer: 'offerCancel.measuredBuffer',
  collateralUnread: 'offerCancel.measuredCollateralUnread',
} as const;

/** `LibVaipakam.MIN_OFFER_CANCEL_DELAY`. */
export const CANCEL_COOLDOWN_SECONDS = 5;
const OFFER_LENDER = 0;
const ERC20 = 0;
const ERC721 = 1;

export type CancelOffer = CancelOfferBase & OfferCollateral;

/** The fields of `getOffer` the cancel rule and its refund read, beside the
 *  collateral.
 *  stored-term: the stored term sizes only a rental's prepay refund, and a
 *  rental is never dated (#4734). */
export interface CancelOfferBase {
  id: bigint;
  creator: Hex;
  /** The offer's position token; 0 while none is live. */
  positionTokenId: bigint;
  /** The loan a refinance request would replace; 0 for any other offer. */
  refinanceTargetLoanId: bigint;
  offerType: number;
  accepted: boolean;
  assetType: number;
  lendingAsset: Hex;
  amount: bigint;
  amountMax: bigint;
  amountFilled: bigint;
  tokenId: bigint;
  quantity: bigint;
  durationDays: bigint;
  prepayAsset: Hex;
  createdAt: bigint;
  expiresAt: bigint;
  refinanceCarryOver: boolean;
  rentalBufferBpsAtCreate: number;
}

export interface CancelFacts {
  /** Null when the protocol no longer holds the offer's record. */
  offer: CancelOffer | null;
  state: OfferState | 'unknown';
  /** The running loan a sale or offset listing is tied to; null unread. */
  linkedLoanId: bigint | null;
  paused: boolean | null;
  /** #3744 — whose vault the return reaches: whoever holds the offer's
   *  position token, or the creator while no token is live and always for a
   *  refinance request (its token carries nothing to a holder); null unread
   *  (or a token that no longer answers). */
  payee: Hex | null;
  /** The payee's mode. */
  protection: Protection | null;
  chainNow: number | null;
  /** #4245 — whether the offer's route is dead (`isOfferRouteDead`): the
   *  protocol then lets anyone cancel it at once, cool-down or not. Null
   *  when unread; an unread answer keeps the cool-down. */
  routeDead: boolean | null;
}

/** What the cancel returns to the creator. */
export type Refund =
  | { kind: 'erc20'; asset: Hex; amount: bigint }
  | { kind: 'nft'; asset: Hex; assetType: number; tokenId: bigint; quantity: bigint }
  /** A basket request's assets, each returned on its own. */
  | { kind: 'legs'; legs: readonly { asset: Hex; amount: bigint }[] }
  | { kind: 'none' }
  /** Not sized before signing: `why` says why; the finish card measures. */
  | { kind: 'measured'; why: 'linked' | 'linkUnread' | 'carryOver' | 'buffer' | 'collateralUnread' };

export interface CancelReview {
  identity: string;
  offerId: bigint;
  facts: CancelFacts;
  refund: Refund | null;
  route: PayoutRoute;
  dryRun: Refusal | null | 'unread';
  readAt: number;
}

const BPS = 10_000n;

/** What the cancel releases, per `cancelOffer`'s own branches. */
export function cancelRefund(o: CancelOffer, linkedLoanId: bigint | null): Refund {
  // An unread link is not taken as no link: a sale listing's request returns
  // nothing the offer's terms say, so the figure waits for the finish card.
  if (linkedLoanId === null) return { kind: 'measured', why: 'linkUnread' };
  if (linkedLoanId !== 0n) return { kind: 'measured', why: 'linked' };
  if (o.offerType === OFFER_LENDER) {
    if (o.assetType === ERC20) {
      const left = (o.amountMax === 0n ? o.amount : o.amountMax) - o.amountFilled;
      return left > 0n ? { kind: 'erc20', asset: o.lendingAsset, amount: left } : { kind: 'none' };
    }
    return { kind: 'nft', asset: o.lendingAsset, assetType: o.assetType, tokenId: o.tokenId, quantity: o.assetType === ERC721 ? 1n : o.quantity };
  }
  if (o.refinanceCarryOver) return { kind: 'measured', why: 'carryOver' };
  if (o.assetType === ERC20) {
    if (o.collateralKind === 'basket') {
      const legs = o.legs.filter((l) => l.amount > 0n).map((l) => ({ asset: l.asset, amount: l.amount }));
      return legs.length === 0 ? { kind: 'none' } : { kind: 'legs', legs };
    }
    if (o.collateralKind !== 'single') return { kind: 'measured', why: 'collateralUnread' };
    if (o.collateralAssetType === ERC20) {
      const left = o.collateralAmountMax - o.collateralAmountFilled;
      return left > 0n ? { kind: 'erc20', asset: o.collateralAsset, amount: left } : { kind: 'none' };
    }
    return {
      kind: 'nft',
      asset: o.collateralAsset,
      assetType: o.collateralAssetType,
      tokenId: o.collateralTokenId,
      quantity: o.collateralAssetType === ERC721 ? 1n : o.collateralQuantity,
    };
  }
  // A rental request: the prepay and its buffer, at the rate stamped when it
  // was posted. An offer posted before the stamp falls back to the
  // protocol's current rate, which this page does not read.
  if (o.rentalBufferBpsAtCreate === 0) return { kind: 'measured', why: 'buffer' };
  // A fee total (daily fee times days), not a deadline: the clock rule does
  // not apply.
  // eslint-disable-next-line no-restricted-syntax
  const prepay = o.amount * o.durationDays;
  return { kind: 'erc20', asset: o.prepayAsset, amount: prepay + (prepay * BigInt(o.rentalBufferBpsAtCreate)) / BPS };
}

export function isExpired(o: Pick<CancelOffer, 'expiresAt'>, now: number): boolean {
  return o.expiresAt !== 0n && BigInt(now) >= o.expiresAt;
}

/** When the cool-down ends, or null when it does not bind. */
export function cooldownEnds(o: CancelOffer, now: number): number | null {
  if (o.amountFilled !== 0n || o.createdAt === 0n || isExpired(o, now)) return null;
  const ends = Number(o.createdAt) + CANCEL_COOLDOWN_SECONDS;
  return now < ends ? ends : null;
}

/** The offer's record with what its collateral is. */
export function cancelOfferFrom(raw: Record<string, unknown>, collateral: OfferCollateral): CancelOffer {
  const o = raw as unknown as CancelOfferBase;
  return {
    id: o.id,
    creator: o.creator,
    positionTokenId: o.positionTokenId,
    refinanceTargetLoanId: o.refinanceTargetLoanId,
    offerType: o.offerType,
    accepted: o.accepted,
    assetType: o.assetType,
    lendingAsset: o.lendingAsset,
    amount: o.amount,
    amountMax: o.amountMax,
    amountFilled: o.amountFilled,
    tokenId: o.tokenId,
    quantity: o.quantity,
    durationDays: o.durationDays,
    prepayAsset: o.prepayAsset,
    createdAt: o.createdAt,
    expiresAt: o.expiresAt,
    refinanceCarryOver: o.refinanceCarryOver,
    rentalBufferBpsAtCreate: Number(o.rentalBufferBpsAtCreate),
    ...collateral,
  };
}

/** Everything the review states, read at one block: the offer, the
 *  protocol's state for it, the loan it is tied to, the pause, and who
 *  holds the offer's token (whose vault the refund reaches) with its mode. */
export async function readCancelFacts(c: PublicClient, diamond: Hex, offerId: bigint): Promise<CancelFacts> {
  const block = await c.getBlock({ blockTag: 'latest' });
  const at = { blockNumber: block.number };
  const [offer, views, linked, paused, routeDead] = await Promise.all([
    answerOrNull(c.readContract({ address: diamond, abi: OFFER_CANCEL, functionName: 'getOffer', args: [offerId], ...at }) as Promise<Record<string, unknown>>),
    answerOrNull(c.readContract({ address: diamond, abi: DASHBOARD, functionName: 'getOffersWithState', args: [[offerId]], ...at }) as Promise<readonly { state: number }[]>),
    answerOrNull(c.readContract({ address: diamond, abi: OFFER_CANCEL, functionName: 'getOfferLinkedLoanId', args: [offerId], ...at }) as Promise<bigint>),
    answerOrNull(c.readContract({ address: diamond, abi: ADMIN, functionName: 'paused', args: [], ...at }) as Promise<boolean>),
    readOfferRouteDead(c, diamond, offerId, at),
  ]);
  const state = views === null || views.length !== 1 ? 'unknown' : offerState(Number(views[0]!.state));
  // A cleared record reports id 0: the protocol no longer holds the offer.
  const live = offer !== null && offer.id === offerId ? cancelOfferFrom(offer, await readOfferCollateral(c, diamond, offer, at)) : null;
  const payee = live === null ? null : await readOfferHolder(c, diamond, live, block.number);
  const protection = payee === null ? null : await readProtection(c, diamond, payee, block.number);
  return { offer: live, state, linkedLoanId: linked, paused, payee, protection, chainNow: Number(block.timestamp), routeDead };
}

/** The step this review sends: while the protocol is paused nothing can be
 *  cancelled, but the offer's holder can close it (`closeOfferInPause`), so
 *  no one fills it when the pause ends. It moves nothing; the cancel that
 *  frees what the offer holds comes after the pause. */
export function cancelStep(f: Pick<CancelFacts, 'paused'>): 'cancelOffer' | 'closeOfferInPause' {
  return f.paused === true ? 'closeOfferInPause' : 'cancelOffer';
}

/** What stops the review, in words (empty when nothing does), most
 *  fundamental first. `viewer` is the connected wallet. */
export function cancelBlockers(r: Pick<CancelReview, 'facts' | 'dryRun'>, _viewer: Hex, copy: Copy): string[] {
  const { text, format } = copy;
  const f = r.facts;
  if (f.state === 'unknown' || f.chainNow === null) return [text('offerCancel.unread')];
  if (f.state === 'accepted') return [text('offerCancel.filled')];
  if (f.state === 'sale-consumed') return [text('offerCancel.sold')];
  if (f.state === 'cancelled') return [text('offerCancel.cancelled')];
  if (f.offer === null) return [text('offerCancel.unread')];
  if (f.paused === null) return [text('offerCancel.pauseUnread')];
  // An offer past its end time cannot be filled, so there is nothing to close.
  if (f.paused && isExpired(f.offer, f.chainNow)) return [text('offerCancel.pausedEnded')];
  // #3744 — who may cancel follows the offer's position token (its holder's
  // manager; anyone once expired or once its route is dead). That rule is
  // the protocol's alone, so the dry run below decides it and names a
  // refusal; nothing here guesses it from the creator.
  // The cool-down does not bind an offer whose route is dead (#3336).
  const ends = f.routeDead === true || f.paused ? null : cooldownEnds(f.offer, f.chainNow);
  if (ends !== null) return [format('offerCancel.cooldown', { at: formatUtc(ends) })];
  if (r.dryRun === 'unread') return [text('offerCancel.dryRunUnread')];
  if (r.dryRun !== null) return [format(f.paused ? 'offerCancel.closeRefused' : 'offerCancel.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}

export async function readCancelReview(own: OwnStateClient, diamond: Hex, offerId: bigint, identity: string, copy: Copy): Promise<CancelReview> {
  const viewer = own.account;
  const facts = await own.read((c: PublicClient) => readCancelFacts(c, diamond, offerId)).then((x) => x.value);
  const base: CancelReview = {
    identity,
    offerId,
    facts,
    refund: facts.offer === null ? null : cancelRefund(facts.offer, facts.linkedLoanId),
    // Freed in the holder's vault as free balance, whatever the account's
    // protected mode (the payout rule, owner decision 2026-11-19).
    route: facts.offer === null ? 'unknown' : 'credit',
    dryRun: null,
    readAt: Date.now(),
  };
  if (cancelBlockers(base, viewer, copy).length > 0) return base;
  const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, abi: OFFER_CANCEL, functionName: cancelStep(facts), args: [offerId], account: viewer }));
  return { ...base, dryRun: dry.kind === 'answered' ? null : dry.kind === 'reverted' ? refusalFromError(dry.error) : 'unread', readAt: Date.now() };
}

const refundKey = (r: Refund | null) =>
  r === null
    ? 'unread'
    : r.kind === 'erc20'
      ? `e:${r.asset.toLowerCase()}:${r.amount}`
      : r.kind === 'nft'
        ? `n:${r.asset.toLowerCase()}:${r.tokenId}:${r.quantity}`
        : r.kind === 'legs'
          ? `l:${r.legs.map((l) => `${l.asset.toLowerCase()}/${l.amount}`).join(',')}`
        : r.kind === 'measured'
          ? `m:${r.why}`
          : 'none';

/** What a re-read found changed, in words, or null. */
export function cancelChanged(a: CancelReview, b: CancelReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if (a.facts.state !== b.facts.state || refundKey(a.refund) !== refundKey(b.refund) || (a.facts.payee ?? '').toLowerCase() !== (b.facts.payee ?? '').toLowerCase())
    return text('offerCancel.changedOffer');
  if (routeChanged({ route: a.route, protection: a.facts.protection }, { route: b.route, protection: b.facts.protection })) return text('queue.changedAccount');
  if (a.facts.paused !== b.facts.paused) return text('offerCancel.changedPause');
  if ((a.dryRun === null) !== (b.dryRun === null) || (a.dryRun === 'unread') !== (b.dryRun === 'unread')) return text('offerCancel.changedVerdict');
  return null;
}

/** Words for amounts and NFTs, short or exact. */
export interface CancelWords {
  amount: (asset: Hex, v: bigint, exact: boolean) => string;
  nft: (asset: Hex, assetType: number, tokenId: bigint, quantity: bigint) => string;
}

export function refundText(r: Refund, w: CancelWords, copy: Copy, exact = false): string {
  if (r.kind === 'erc20') return w.amount(r.asset, r.amount, exact);
  if (r.kind === 'legs') return r.legs.map((l) => w.amount(l.asset, l.amount, exact)).join(', ');
  if (r.kind === 'nft') return w.nft(r.asset, r.assetType, r.tokenId, r.quantity);
  if (r.kind === 'none') return copy.text('offerCancel.refundNone');
  return copy.text('receipt.unknown');
}

export function cancelReceipt(r: CancelReview, viewer: Hex, w: CancelWords, copy: Copy): Receipt {
  const { text, format } = copy;
  const unknown = (why: string) => ({ kind: 'unknown' as const, why });
  const o = r.facts.offer;
  const rows: ReceiptRow[] = [];
  const consequences: string[] = [];
  // #3744 — the return reaches the payee's vault (the offer token's holder,
  // or the creator where the protocol keeps it there), so "yours" is the
  // payee's, never read from the creator alone; an unread payee is said,
  // never guessed.
  const holder = r.facts.payee;
  const mine = o !== null && holder !== null && holder.toLowerCase() === viewer.toLowerCase();
  const notYours = o !== null && holder !== null && !mine;
  const expired = o !== null && r.facts.chainNow !== null && isExpired(o, r.facts.chainNow);
  rows.push({
    label: text('offerCancel.rowOffer'),
    value: {
      kind: 'text',
      text: format(o === null ? 'offerCancel.offerId' : o.offerType === OFFER_LENDER ? 'offerCancel.offerLend' : 'offerCancel.offerBorrow', { id: r.offerId.toString() }),
    },
    binding: true,
  });
  if (r.facts.paused === true) {
    rows.push({ label: text('offerCancel.rowReturns'), value: { kind: 'text', text: text('offerCancel.closeReturns') }, binding: true });
    if (o !== null && o.amountFilled > 0n) consequences.push(text('offerCancel.partFilled'));
    consequences.push(text('offerCancel.closeEnds'), text('offerCancel.closeStays'), text('offerCancel.closeLater'));
    if (r.dryRun === 'unread') consequences.push(text('offerCancel.dryRunUnread'));
    consequences.push(text('offerCancel.noApproval'));
    return { title: text('offerCancel.closeTitle'), rows, consequences, prompts: 1, readAt: r.readAt };
  }
  const refund = r.refund;
  if (refund?.kind === 'legs')
    refund.legs.forEach((l, i, all) =>
      rows.push({
        label: format('offerCancel.rowReturnsOf', { n: String(i + 1), total: String(all.length) }),
        value: { kind: 'amount', asset: l.asset, amount: l.amount },
        binding: true,
      }),
    );
  else rows.push({
    label: text('offerCancel.rowReturns'),
    value:
      refund === null
        ? unknown(text('receipt.unknown'))
        : refund.kind === 'measured'
          ? unknown(text(MEASURED_WHY[refund.why]))
          : { kind: 'text', text: refundText(refund, w, copy) },
    binding: true,
  });
  if (refund !== null && refund.kind !== 'none' && o !== null) {
    rows.push({
      label: text('offerCancel.rowTo'),
      value: r.route === 'unknown' ? unknown(text('payout.protectionUnread')) : { kind: 'text', text: destinationText(r, mine, copy) },
      binding: true,
    });
  }
  if (notYours && holder !== null) consequences.push(format('offerCancel.cleanupNotYours', { address: shortAddress(holder) }));
  else if (o !== null && holder === null) consequences.push(text('offerCancel.holderUnread'));
  else if (expired) consequences.push(text('offerCancel.cleanupExpired'));
  if (o !== null && o.amountFilled > 0n) consequences.push(text('offerCancel.partFilled'));
  consequences.push(text('offerCancel.fromVault'), text('offerCancel.positionRetired'), text('offerCancel.race'));
  // The payee's own route notes speak to the payee; a clean-up of someone
  // else's offer states only where it goes (the row above).
  if (refund !== null && refund.kind !== 'none')
    consequences.push(...(o === null || mine || r.route === 'unknown' ? routeNotes(r.route, r.facts.protection, copy) : []));
  if (r.dryRun === 'unread') consequences.push(text('offerCancel.dryRunUnread'));
  consequences.push(text('offerCancel.noApproval'));
  return { title: text(notYours ? 'offerCancel.titleCleanup' : 'offerCancel.title'), rows, consequences, prompts: 1, readAt: r.readAt };
}

/** Where the return lands, in the reader's terms: the reader's own vault
 *  when the reader is the payee, the payee's vault otherwise. */
function destinationText(r: CancelReview, mine: boolean, copy: Copy): string {
  if (mine) return routedDestination(r.route, r.facts.protection, copy) ?? copy.text('payout.toCredit');
  const payee = r.facts.payee;
  return payee === null ? copy.text('offerCancel.toHolderVault') : copy.format('offerCancel.toPayeeVault', { address: shortAddress(payee) });
}

type Args = Record<string, unknown>;

/** The cancel's outcome, from the Diamond's own logs and the token's.
 *  `stateAfter` is the offer's state read at the transaction's block, null
 *  when unread: an offer still in the reviewed state was not cancelled. */
export function measureCancel(r: CancelReview, logs: readonly Log[], diamond: Hex, viewer: Hex, w: CancelWords, copy: Copy, stateAfter: OfferState | null = null): LegOutcome[] {
  const { text, format } = copy;
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: OFFER_CANCEL, logs: [...own], strict: false }) as unknown as { eventName: string; args: Args }[];
  if (r.facts.paused === true) {
    const closed = events.some((e) => e.eventName === 'OfferClosedInPause' && BigInt(e.args.offerId as bigint) === r.offerId);
    const what = format('offerCancel.legClosed', { id: r.offerId.toString() });
    return [closed ? { status: 'done', label: what } : missing(what, text('offerCancel.notClosed'))];
  }
  const done = events.some((e) => e.eventName === 'OfferCanceled' && BigInt(e.args.offerId as bigint) === r.offerId);
  const label = format('offerCancel.legCancelled', { id: r.offerId.toString() });
  if (!done) return [missing(label, text('offerCancel.notCancelled'), stateAfter !== null && stateAfter === r.facts.state)];
  const legs: LegOutcome[] = [{ status: 'done', label }];
  const o = r.facts.offer;
  const refund = r.refund;
  if (o === null || refund === null || refund.kind === 'none') return legs;
  const creator = o.creator;
  const mine = r.facts.payee !== null && r.facts.payee.toLowerCase() === viewer.toLowerCase();
  // Yours when you hold the token and the release landed where your vault
  // is: the creator's own vault when you created it, another vault when not.
  const isCreator = creator.toLowerCase() === viewer.toLowerCase();
  const freedLabel = (what: string, ownVault: boolean) => format(mine && ownVault === isCreator ? 'offerCancel.legFreed' : 'offerCancel.legFreedHolder', { what });
  // Each asset the offer can return is checked on its own, so an asset that
  // did not come back is named beside the ones that did.
  const wanted = refundLegs(o, refund);
  if (wanted.length === 0) return [...legs, { status: 'unknown', label: text('offerCancel.legReturnUnread'), reason: text('offerCancel.measuredCollateralUnread') }];
  const out: LegOutcome[] = [];
  for (const { leg, expected: sized } of wanted) {
    const freed = freedInVault(logs, diamond, creator, leg.asset, OFFER_REFUND_CLASSES, { ref: r.offerId, ...(leg.kind === 'nft' ? { tokenId: leg.tokenId } : {}) });
    // A return measured after the fact names what the record shows.
    const held = heldForHolder(events, r.offerId, leg);
    if (sized === null && (freed === null || freed.amount === 0n) && held === null) continue;
    const expected = sized ?? (freed?.amount ?? 0n) + (held?.amount ?? 0n);
    const what = (v: bigint) => (leg.kind === 'nft' ? w.nft(leg.asset, leg.assetType, leg.tokenId, v) : w.amount(leg.asset, v, false));
    const exact = (v: bigint) => (leg.kind === 'nft' ? w.nft(leg.asset, leg.assetType, leg.tokenId, v) : w.amount(leg.asset, v, true));
    if (held === null) {
      out.push(freedLeg({ freed, expected, what, exact, label: freedLabel }, copy));
      continue;
    }
    // #3744 — a clean-up that could not pay the offer token's holder keeps
    // the asset in the creator's vault, held for that token, and records no
    // outflow; only the holder's own collect step moves it. Said as held,
    // with who collects it, never as nothing returned.
    if (freed !== null && freed.amount > 0n) out.push({ status: 'done', label: freedLabel(what(freed.amount), freed.ownVault) });
    const youHold = held.holder.toLowerCase() === viewer.toLowerCase();
    const heldLabel = youHold
      ? format('offerCancel.legHeldMine', { what: what(held.amount) })
      : format('offerCancel.legHeld', { what: what(held.amount), holder: shortAddress(held.holder) });
    const total = held.amount + (freed?.amount ?? 0n);
    out.push(
      total === expected
        ? { status: 'done', label: heldLabel }
        : { status: 'unknown', label: heldLabel, reason: format('offerCancel.heldOther', { amount: exact(total), expected: exact(expected) }) },
    );
  }
  // Nothing measured in any asset the offer could return.
  return [...legs, ...(out.length === 0 ? [nothingLeg(mine, copy)] : out)];
}

/** What the cancel kept for the offer token's holder (`OfferRefundHeld`) in
 *  the leg's asset, summed, and that holder; null when it kept nothing. */
function heldForHolder(events: readonly { eventName: string; args: Args }[], offerId: bigint, leg: RefundLeg): { amount: bigint; holder: Hex } | null {
  const hits = events.filter(
    (e) =>
      e.eventName === 'OfferRefundHeld' &&
      BigInt(e.args.offerId as bigint) === offerId &&
      String(e.args.asset).toLowerCase() === leg.asset.toLowerCase() &&
      (leg.kind !== 'nft' || BigInt(e.args.tokenId as bigint) === leg.tokenId),
  );
  if (hits.length === 0) return null;
  return { amount: hits.reduce((t, e) => t + BigInt(e.args.amount as bigint), 0n), holder: hits[0]!.args.holder as Hex };
}

/** A measured return that moved nothing to the creator: said as measured. */
function nothingLeg(mine: boolean, copy: Copy): LegOutcome {
  return { status: 'done', label: copy.text(mine ? 'offerCancel.legNothingMine' : 'offerCancel.legNothingCreator') };
}

type RefundLeg = { kind: 'erc20'; asset: Hex } | { kind: 'nft'; asset: Hex; assetType: number; tokenId: bigint };

/** What the finish card measures: each asset of the sized refund with its
 *  amount, or, for one measured after the fact (`expected` null), what the
 *  offer itself can return: a lender's lending asset (an ERC-20 or its NFT),
 *  a rental request's prepay, or a borrowing request's collateral (an ERC-20,
 *  its NFT or every asset of its basket). Empty when the collateral could not
 *  be read. */
export function refundLegs(o: CancelOffer, refund: Exclude<Refund, { kind: 'none' }>): { leg: RefundLeg; expected: bigint | null }[] {
  if (refund.kind === 'erc20') return [{ leg: { kind: 'erc20', asset: refund.asset }, expected: refund.amount }];
  if (refund.kind === 'legs') return refund.legs.map((l) => ({ leg: { kind: 'erc20', asset: l.asset }, expected: l.amount }));
  if (refund.kind === 'nft') return [{ leg: { kind: 'nft', asset: refund.asset, assetType: refund.assetType, tokenId: refund.tokenId }, expected: refund.quantity }];
  const measured = (leg: RefundLeg) => ({ leg, expected: null });
  if (o.offerType === OFFER_LENDER)
    return [measured(o.assetType === ERC20 ? { kind: 'erc20', asset: o.lendingAsset } : { kind: 'nft', asset: o.lendingAsset, assetType: o.assetType, tokenId: o.tokenId })];
  if (o.assetType !== ERC20) return [measured({ kind: 'erc20', asset: o.prepayAsset })];
  if (o.collateralKind === 'basket') return o.legs.map((l) => measured({ kind: 'erc20', asset: l.asset }));
  if (o.collateralKind !== 'single') return [];
  return [
    measured(
      o.collateralAssetType === ERC20
        ? { kind: 'erc20', asset: o.collateralAsset }
        : { kind: 'nft', asset: o.collateralAsset, assetType: o.collateralAssetType, tokenId: o.collateralTokenId },
    ),
  ];
}
