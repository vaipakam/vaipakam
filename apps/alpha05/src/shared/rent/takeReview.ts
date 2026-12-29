/**
 * NFT-01 / NFT-02 — what an owner's review of taking a renter's request
 * stands on, read in one go through the wallet's connection: the request as
 * stored and its state, the protocol's preview for this wallet, who holds
 * the named NFT now, or whether it rests in the owner's vault, the payment and
 * NFT classes, the buffer share the request recorded, the grace period and
 * the protocol's share as they stand today, and the risk-access gates for
 * this offer. Taking the request moves the owner's NFT into the owner's own
 * vault and starts the rental at once: the renter's rent and buffer are
 * already in the renter's vault.
 *
 * A rental carries no collateral and no health factor, so none is read; the
 * risk-access check is the protocol's own for this offer, which judges a
 * rental on its payment token alone.
 */
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { SWITCH_EFFECTS } from '../eligibility/switchClasses';
import { nftBlockText, nftPrompts, nftStakeKey, readNftStake, transferBlock, nftRoute, type NftStake } from '../nft/nftStake';
import { checkSend, type TransferProbe } from '../nft/nftSendCall';
import { readCommitVault } from '../post/vaultCommit';
import { readOpeningClass, type AssetClass } from '../offers/assets';
import { OFFER_BORROWER, type SingleOffer } from '../offers/acceptTerms';
import { requireSingle } from '../offers/offerCollateral';
import { ASSET_ERC1155 } from '../post/postModel';
import { readCounterparty, readOfferHolder, sameCounterparty, type Counterparty } from '../offers/parties';
import { gateBlock } from '../offers/model';
import {
  readAcceptGate,
  readCreatorGate,
  readGraceSeconds,
  readLinkedLoanId,
  readOffer,
  readOfferState,
  readPreview,
  readRiskTermsHash,
  readTreasuryFeeBps,
  readVault,
  type AcceptPreview,
  type OfferState,
  statedAcceptError,
} from '../offers/reads';
import type { TokenMetaMap } from '../reads/tokens';
import { shortAddress } from '../ui/format';
import { isRental, rentalCost, type RentalCost } from './rental';
import { ownRenterRecord, type RenterRecord } from './renterRecord';
import { readListingBufferBps, readTodayBufferBps } from './rentReads';
import { offerTermNow } from '@vaipakam/lib/dueBy';

type Hex = `0x${string}`;

/** A renter's request: a rental posted by the renter, with the rent and
 *  buffer already in the renter's vault, which an owner takes here. */
export function isRentRequest(o: Pick<SingleOffer, 'assetType' | 'offerType'>): boolean {
  return isRental(o) && o.offerType === OFFER_BORROWER;
}

export interface TakeReview {
  /** The wallet and network the review was read under (RB-REVIEW). */
  identity: string;
  account: Hex;
  diamond: Hex;
  offerId: bigint;
  offer: SingleOffer;
  /** Who the reader deals with: the offer's holder now, and the wallet that
   *  posted and funds it. */
  counterparty: Counterparty;
  state: OfferState;
  preview: AcceptPreview;
  linkedLoanId: bigint;
  riskTermsHash: Hex;
  /** The NFT the request names, as this owner stands on it (nftStake). */
  stake: NftStake;
  /** A test send of it to the owner's vault, at the stake's block. */
  transfer: TransferProbe;
  nftClass: AssetClass;
  prepayClass: AssetClass;
  graceSeconds: bigint;
  /** The buffer share the request recorded (0: none recorded). */
  requestBufferBps: bigint;
  /** The protocol's buffer setting now. */
  todayBufferBps: bigint;
  /** The protocol's share of the rent now (bps), which the rental fixes
   *  when it starts; null when it could not be read. */
  protocolShareBps: bigint | null;
  /** This wallet's vault; the zero address when taking the request opens it. */
  vault: Hex;
  gate: number;
  creatorGate: number;
  /** Whether the collection itself records who may use the NFT (#5062). */
  renterRecord: RenterRecord;
  readAt: number;
}

export class NotARequest extends Error {
  readonly offerId: bigint;
  constructor(offerId: bigint) {
    super(`offer #${offerId.toString()} is not a request to rent an NFT`);
    this.offerId = offerId;
  }
}

/** What the rental draws from the renter's vault over its term, from the
 *  review's figures: the request's daily fee (the preview reports it as the
 *  amount) for its term, and the buffer the request recorded. */
export function takeCost(r: Pick<TakeReview, 'preview' | 'offer' | 'requestBufferBps' | 'todayBufferBps'>): RentalCost {
  return rentalCost(r.preview.effectivePrincipal, BigInt(offerTermNow(r.offer)), r.requestBufferBps, r.todayBufferBps);
}

/** A stand-in commitment for the test send: the real one is built from the
 *  terms at signing. The vault records any hash the send names. */
const TEST_HASH: Hex = `0x${'11'.repeat(32)}`;

export async function readTakeReview(own: OwnStateClient, diamond: Hex, offerId: bigint, identity: string): Promise<TakeReview> {
  const account = own.account;
  const r = <T>(fn: Parameters<OwnStateClient['read']>[0]) => own.read(fn).then((x) => x.value as T);
  const offer = await r<SingleOffer>((c) => readOffer(c, diamond, offerId).then(requireSingle));
  if (!isRentRequest(offer)) throw new NotARequest(offerId);
  const multi = offer.assetType === ASSET_ERC1155;
  const [state, preview, linkedLoanId, riskTermsHash, stake, nftClass, prepayClass, graceSeconds, requestBufferBps, todayBufferBps, protocolShareBps, vault, gate, creatorGate, renterRecord, counterparty] =
    await Promise.all([
      r<OfferState>((c) => readOfferState(c, diamond, offerId)),
      r<AcceptPreview>((c) => readPreview(c, diamond, offerId, account)),
      r<bigint>((c) => readLinkedLoanId(c, diamond, offerId)),
      r<Hex>((c) => readRiskTermsHash(c, diamond)),
      r<NftStake>((c) => readNftStake(c, diamond, account, { asset: offer.lendingAsset, standard: multi ? 'erc1155' : 'erc721', tokenId: offer.tokenId, quantity: multi ? offer.quantity : 1n })),
      r<AssetClass>((c) => readOpeningClass(c, diamond, offer.lendingAsset)),
      r<AssetClass>((c) => readOpeningClass(c, diamond, offer.prepayAsset)),
      r<bigint>((c) => readGraceSeconds(c, diamond, BigInt(offerTermNow(offer)))),
      r<bigint>((c) => readListingBufferBps(c, diamond, offerId)),
      r<bigint>((c) => readTodayBufferBps(c, diamond)),
      // Today's share: stated as such, so a failed read is said, not guessed.
      r<bigint>((c) => readTreasuryFeeBps(c, diamond)).catch(() => null),
      r<Hex>((c) => readVault(c, diamond, account)),
      r<number>((c) => readAcceptGate(c, diamond, offerId, account)),
      r<number>((c) => readCreatorGate(c, diamond, offerId)),
      ownRenterRecord(own, offer.lendingAsset, multi ? 'erc1155' : 'erc721'),
      readCounterparty(r<Hex>((c) => readOfferHolder(c, diamond, offer)), offer.creator),
    ]);
  // #3433: the send alone is tested here (the preview above is the protocol's
  // verdict on the acceptance); the acceptance is dry-run after the send.
  const transfer: TransferProbe =
    nftRoute(stake).kind === 'send' ? (await checkSend(own, diamond, stake, await r<Hex>((c) => readCommitVault(c, diamond, account)), TEST_HASH, null)).transfer : { kind: 'not-asked' };
  return {
    identity,
    account,
    diamond,
    offerId,
    offer,
    counterparty,
    state,
    preview,
    linkedLoanId,
    riskTermsHash,
    stake,
    transfer,
    nftClass,
    prepayClass,
    graceSeconds,
    requestBufferBps,
    todayBufferBps,
    protocolShareBps: protocolShareBps as bigint | null,
    vault,
    gate,
    creatorGate,
    renterRecord,
    readAt: Date.now(),
  };
}

/** What sets the NFT aside (its send, with the vault's creation when there
 *  is none, or the signed terms), and the acceptance. */
export function takePromptCount(r: Pick<TakeReview, 'stake'>): number {
  return nftPrompts(r.stake) + 1;
}

const STATE_KEYS: Readonly<Record<Exclude<OfferState, 'open'>, CopyKey>> = {
  accepted: 'rentTake.stateAccepted',
  cancelled: 'rentTake.stateCancelled',
  expired: 'rentTake.stateExpired',
  'sale-consumed': 'borrow.stateSaleConsumed',
};

/** The refusals whose wording names the other side, as an owner reads them;
 *  every other refusal reads the same as a loan's. */
const TAKE_ERRORS: Partial<Record<AcceptPreview['error'], CopyKey>> = {
  OfferAlreadyAccepted: 'rentTake.err.OfferAlreadyAccepted',
  SanctionedAcceptor: 'rentTake.err.SanctionedAcceptor',
  SanctionedCreator: 'rentTake.err.SanctionedCreator',
  AssetPaused: 'rent.err.AssetPaused',
  RiskAndTermsConsentRequired: 'rentTake.err.RiskAndTermsConsentRequired',
  OfferExpired: 'rentTake.err.OfferExpired',
  OfferIsCancelled: 'rentTake.err.OfferIsCancelled',
  SelfTrade: 'rentTake.err.SelfTrade',
  Unrecognised: 'rentTake.err.Unrecognised',
};

const GATE_KEYS: Readonly<Record<number, CopyKey>> = { 1: 'risk.blockTier', 2: 'risk.blockConsent', 3: 'risk.blockAck', 4: 'risk.blockConsent' };

/** The protocol's first refusal of taking this request, as an owner reads it. */
export function takeErrorText(code: AcceptPreview['error'], copy: Pick<CopyAccess, 'text' | 'format'>): string {
  const error = statedAcceptError(code);
  if (error === 'None') return '';
  if (error === 'ProtocolPaused') return copy.format('rent.err.ProtocolPaused', { staysOpen: SWITCH_EFFECTS['2'].staysOpen });
  return copy.text(TAKE_ERRORS[error] ?? (`accept.err.${error}` as CopyKey));
}

/**
 * Every reason the wallet must not open for this request, in the order the
 * owner should meet them; empty when the protocol reports nothing and the
 * wallet holds the NFT.
 */
export function takeBlockers(r: TakeReview, meta: TokenMetaMap | null, copy: Pick<CopyAccess, 'text' | 'format'>): string[] {
  const out: string[] = [];
  if (r.state !== 'open') out.push(copy.format('rentTake.blockState', { state: copy.text(STATE_KEYS[r.state]) }));
  else if (r.preview.error !== 'None') out.push(takeErrorText(r.preview.error, copy));
  // A rental is never tied to a running loan; one that says it is is not a
  // request this review describes.
  if (r.linkedLoanId !== 0n) out.push(copy.format('rentTake.blockLinked', { id: r.linkedLoanId.toString() }));
  for (const [asset, cls] of [
    [r.offer.lendingAsset, r.nftClass],
    [r.offer.prepayAsset, r.prepayClass],
  ] as const) {
    if (cls === 'distrusted') out.push(copy.format('rent.blockDistrusted', { asset: meta?.[asset.toLowerCase()]?.symbol ?? shortAddress(asset) }));
  }
  const gate = gateBlock(r.gate, r.creatorGate);
  if (gate !== null) out.push(copy.text(gate.creator ? 'rentTake.blockCreatorGate' : (GATE_KEYS[gate.code] ?? 'accept.blockGateOther')));
  const lack = nftBlockText(r.stake, copy);
  if (lack !== null) out.push(lack);
  if (r.transfer.kind === 'refused') out.push(transferBlock(r.stake, r.transfer, copy));
  return out;
}

function offerKey(o: SingleOffer): string {
  return JSON.stringify(o, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v));
}

/** What moved between the review and a re-read of it, as the page names it,
 *  or null when nothing the receipt or the signature stands on moved. */
export function takeChangedBetween(a: TakeReview, b: TakeReview, copy: Pick<CopyAccess, 'text'>): string | null {
  if (offerKey(a.offer) !== offerKey(b.offer) || a.state !== b.state || a.linkedLoanId !== b.linkedLoanId || a.riskTermsHash !== b.riskTermsHash)
    return copy.text('rentTake.changedRequest');
  if (!sameCounterparty(a.counterparty, b.counterparty)) return copy.text('counterparty.changed');
  if (a.preview.effectivePrincipal !== b.preview.effectivePrincipal || a.preview.error !== b.preview.error) return copy.text('rentTake.changedPreview');
  if (takeCost(a).total !== takeCost(b).total || a.requestBufferBps !== b.requestBufferBps || a.todayBufferBps !== b.todayBufferBps) return copy.text('rent.changedBuffer');
  if (
    a.nftClass !== b.nftClass ||
    a.prepayClass !== b.prepayClass ||
    a.gate !== b.gate ||
    a.creatorGate !== b.creatorGate ||
    a.graceSeconds !== b.graceSeconds ||
    a.protocolShareBps !== b.protocolShareBps
  )
    return copy.text('accept.changedClass');
  if (a.renterRecord !== b.renterRecord) return copy.text('renterRecord.changed');
  if (nftStakeKey(a.stake) !== nftStakeKey(b.stake) || a.transfer.kind !== b.transfer.kind) return copy.text('request.changedToken');
  if (a.vault.toLowerCase() !== b.vault.toLowerCase()) return copy.text('accept.changedVault');
  return null;
}
