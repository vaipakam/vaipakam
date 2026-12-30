/**
 * NFT-01 — what an owner's review of a new listing stands on, read through
 * the wallet's own connection: where the NFT is (the wallet, or its own vault)
 * and so how it is set aside, the payment token's class, the buffer share the listing will fix
 * (the protocol's setting at the moment it is posted), the grace period and
 * the protocol's share of the rent as they stand today, and the protocol's
 * own verdict on the listing as a dry run from this wallet.
 *
 * A rental carries no collateral and no health factor, so none is read. The
 * risk-access check is the protocol's own: it judges a rental on its payment
 * token alone, and a refusal names the step that clears it.
 */
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { refusalFromError, UNRECOGNISED } from '../eligibility/refusal';
import { SWITCH_EFFECTS } from '../eligibility/switchClasses';
import { checkSend, type TransferProbe } from '../nft/nftSendCall';
import { nftBlockText, nftPrompts, nftRoute, nftStakeKey, readNftStake, transferBlock, type NftStake } from '../nft/nftStake';
import { readOpeningClass, type AssetClass } from '../offers/assets';
import { readGraceSeconds, readTreasuryFeeBps, readVault } from '../offers/reads';
import { assumedProof, assumeSignedOverride, offerPostHash, offerSetAside, readCommitVault, sendProof } from '../post/vaultCommit';
import { CREATE_ABI, judgeDryRun, UNSENT_ERRORS, readMaxDurationDays, type CreateVerdict } from '../post/postReview';
import { needFromRefusal, type RiskNeed, type RiskPair } from '../risk/riskAccess';
import { askThrough, type Asked } from '../tx/simulate';
import { chainValidUntil } from '../tx/deadline';
import { shortAddress } from '../ui/format';
import type { TokenMetaMap } from '../reads/tokens';
import { listParams, type ListDraft, type ListParams } from './listModel';
import { rentalCost, type RentalCost } from './rental';
import { readTodayBufferBps } from './rentReads';
import { ownRenterRecord, type RenterRecord } from './renterRecord';

type Hex = `0x${string}`;

const ZERO: Hex = '0x0000000000000000000000000000000000000000';

export interface ListReview {
  /** The wallet and network the review was read under (RB-REVIEW). */
  identity: string;
  account: Hex;
  diamond: Hex;
  draft: ListDraft;
  params: ListParams;
  /** The NFT the listing sets aside, as it stands (nftStake). */
  stake: NftStake;
  /** A test send of it to the vault, at the stake's block. */
  transfer: TransferProbe;
  paymentClass: AssetClass;
  /** The protocol's buffer share now: the listing records it when posted. */
  bufferBps: bigint;
  graceSeconds: bigint;
  maxDurationDays: bigint;
  /** The protocol's share of the rent today (bps), fixed when a renter
   *  takes the listing; null when it could not be read. */
  protocolShareBps: bigint | null;
  /** This wallet's vault; the zero address when posting opens it. */
  vault: Hex;
  verdict: CreateVerdict;
  /** Whether the collection itself records who may use the NFT (#5062). */
  renterRecord: RenterRecord;
  readAt: number;
}

/** The risk-access pair of a listing: the NFT lent, no collateral, and the
 *  payment token the protocol judges a rental on. */
export function rentalListPair(d: Pick<ListDraft, 'nft' | 'standard' | 'tokenId' | 'payment'>): RiskPair {
  return {
    lendAsset: d.nft,
    lendType: d.standard === 'erc721' ? 1 : 2,
    lendTokenId: d.tokenId,
    collAsset: ZERO,
    collType: 0,
    collTokenId: 0n,
    prepayAsset: d.payment,
  };
}

/** What a renter would pay up front for this listing as it would be posted
 *  now: the rent for the whole term plus the buffer the listing fixes. */
export function listCost(r: Pick<ListReview, 'draft' | 'bufferBps'>): RentalCost {
  return rentalCost(r.draft.dailyFee, r.draft.days, r.bufferBps, r.bufferBps);
}

export async function readListReview(own: OwnStateClient, diamond: Hex, draft: ListDraft, identity: string): Promise<ListReview> {
  const account = own.account;
  const r = <T>(fn: Parameters<OwnStateClient['read']>[0]) => own.read(fn).then((x) => x.value as T);
  const params = listParams(draft);
  const [stake, paymentClass, bufferBps, graceSeconds, maxDurationDays, protocolShareBps, vault, renterRecord] = await Promise.all([
    r<NftStake>((c) => readNftStake(c, diamond, account, { asset: draft.nft, standard: draft.standard, tokenId: draft.tokenId, quantity: draft.standard === 'erc1155' ? draft.quantity : 1n })),
    r<AssetClass>((c) => readOpeningClass(c, diamond, draft.payment)),
    r<bigint>((c) => readTodayBufferBps(c, diamond)),
    r<bigint>((c) => readGraceSeconds(c, diamond, draft.days)),
    r<bigint>((c) => readMaxDurationDays(c, diamond)),
    // Today's share: stated as such, so a failed read is said, not guessed.
    r<bigint>((c) => readTreasuryFeeBps(c, diamond)).catch(() => null),
    r<Hex>((c) => readVault(c, diamond, account)),
    ownRenterRecord(own, draft.nft, draft.standard),
  ]);
  const route = nftRoute(stake).kind;
  let covers = route === 'in-vault';
  let transfer: TransferProbe = { kind: 'not-asked' };
  // The review signs nothing (#3379): the vault commitment is dry-run with
  // the signature assumed, and the send-time dry run carries the real one.
  const signedRun = () =>
    askThrough(own, async (c) => {
      const validUntil = await chainValidUntil(c, 'postRentalListing');
      return c.simulateContract({ address: diamond, abi: CREATE_ABI, functionName: 'createOffer', args: [params, validUntil, assumedProof(validUntil)], account, stateOverride: assumeSignedOverride(account) });
    });
  // #4988: an NFT the wallet sends is judged with its send, which names this
  // listing. Where the node cannot run the two in a row, the listing alone
  // is asked, which stops at the token still to arrive.
  const sentRun = async (): Promise<Asked<unknown>> => {
    const [validUntil, to] = await Promise.all([r<bigint>((c) => chainValidUntil(c, 'postRentalListing')), r<Hex>((c) => readCommitVault(c, diamond, account))]);
    const check = await checkSend(own, diamond, stake, to, offerPostHash(params, offerSetAside(params, 0n), 0n, validUntil), {
      to: diamond,
      abi: CREATE_ABI,
      functionName: 'createOffer',
      args: [params, validUntil, sendProof(0n, validUntil)],
    });
    transfer = check.transfer;
    covers = check.action !== null;
    return check.action ?? signedRun();
  };
  const dry = await (route === 'send' ? sentRun() : signedRun());
  return {
    identity,
    account,
    diamond,
    draft,
    params,
    stake,
    transfer,
    paymentClass,
    bufferBps,
    graceSeconds,
    maxDurationDays,
    protocolShareBps: protocolShareBps as bigint | null,
    vault,
    verdict: judgeDryRun(dry, covers, UNSENT_ERRORS),
    renterRecord,
    readAt: Date.now(),
  };
}

/** The wallet prompts posting asks for: what sets the NFT aside (its send,
 *  with the vault's creation when there is none, or the commitment's
 *  signature, #3379), and the listing. */
export function listPromptCount(r: Pick<ListReview, 'stake'>): number {
  return nftPrompts(r.stake) + 1;
}

/** The risk-access step a refusal names, if any. */
export function listRiskNeed(r: Pick<ListReview, 'verdict'>): RiskNeed | null {
  return r.verdict.kind === 'refused' ? needFromRefusal(r.verdict.code) : null;
}

/** The protocol's refusals a listing words for an owner, by error name. */
const LIST_ERRORS: Readonly<Record<string, CopyKey>> = {
  VpfiNotAllowedAsRentalPrepay: 'rentList.err.VpfiNotAllowedAsRentalPrepay',
  RentalQuantityAboveVaultRange: 'rentList.err.RentalQuantityAboveVaultRange',
  TooManyOpenOffers: 'rentList.err.TooManyOpenOffers',
  SanctionedAddress: 'rentList.err.SanctionedAddress',
  AssetPaused: 'rentList.err.AssetPaused',
  [UNRECOGNISED]: 'rentList.err.Unrecognised',
};

/** The words for a refusal: the listing's own where it has them, the
 *  protocol's reason otherwise. */
export function listErrorText(code: string, reason: string, copy: Pick<CopyAccess, 'text' | 'format'>): string {
  if (code === 'ProtocolPaused') return copy.format('rentList.err.ProtocolPaused', { staysOpen: SWITCH_EFFECTS['2'].staysOpen });
  const key = LIST_ERRORS[code];
  return key ? copy.text(key) : reason;
}

const RISK_BLOCK_KEYS: Readonly<Record<RiskNeed, CopyKey>> = { tier: 'risk.blockTier', 'pair-consent': 'risk.blockConsent', 'mid-tier-ack': 'risk.blockAck' };

/**
 * Every reason the wallet must not open for this listing, in the order the
 * owner should meet them; empty when the protocol reports nothing and the
 * wallet holds the NFT.
 */
export function listBlockers(r: ListReview, meta: TokenMetaMap | null, copy: Pick<CopyAccess, 'text' | 'format'>): string[] {
  const out: string[] = [];
  const name = (a: Hex) => meta?.[a.toLowerCase()]?.symbol ?? shortAddress(a);
  if (r.paymentClass === 'distrusted') out.push(copy.format('rentList.blockDistrusted', { asset: name(r.draft.payment) }));
  const lack = nftBlockText(r.stake, copy);
  if (lack !== null) out.push(lack);
  if (r.transfer.kind === 'refused') out.push(transferBlock(r.stake, r.transfer, copy));
  // A risk-access refusal comes before the NFT moves, so the lack never
  // explains it; it is named with the step that clears it (ACC-RISK).
  const risk = listRiskNeed(r);
  if (risk !== null) out.push(copy.text(RISK_BLOCK_KEYS[risk]));
  else if (r.verdict.kind === 'refused' && lack === null && r.transfer.kind !== 'refused') out.push(copy.format('rentList.blockRefused', { reason: listErrorText(r.verdict.code, r.verdict.reason, copy) }));
  if (r.verdict.kind === 'unreadable') out.push(copy.format('rentList.blockUnread', { reason: r.verdict.reason }));
  return out;
}

/** The refusal a dry run or a send ended in, in the listing's words. */
export function listRefusal(e: unknown, copy: Pick<CopyAccess, 'text' | 'format'>): string {
  const f = refusalFromError(e);
  return listErrorText(f.code, f.reason, copy);
}

/** What moved between the review and a re-read of it, as the page names it,
 *  or null when nothing the receipt or the listing stands on moved. */
export function listChangedBetween(a: ListReview, b: ListReview, copy: Pick<CopyAccess, 'text'>): string | null {
  if (a.verdict.kind !== b.verdict.kind || (a.verdict.kind === 'refused' && b.verdict.kind === 'refused' && a.verdict.code !== b.verdict.code))
    return copy.text('rentList.changedVerdict');
  if (a.paymentClass !== b.paymentClass) return copy.text('accept.changedClass');
  if (a.bufferBps !== b.bufferBps) return copy.text('rent.changedBuffer');
  if (a.graceSeconds !== b.graceSeconds || a.maxDurationDays !== b.maxDurationDays || a.protocolShareBps !== b.protocolShareBps) return copy.text('request.changedConfig');
  if (a.renterRecord !== b.renterRecord) return copy.text('renterRecord.changed');
  if (nftStakeKey(a.stake) !== nftStakeKey(b.stake) || a.transfer.kind !== b.transfer.kind) return copy.text('request.changedToken');
  if (a.vault.toLowerCase() !== b.vault.toLowerCase()) return copy.text('accept.changedVault');
  return null;
}
