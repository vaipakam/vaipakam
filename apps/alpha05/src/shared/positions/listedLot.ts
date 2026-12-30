/**
 * #3205 — a listed NFT that its token kept in the ended listing's locker.
 *
 * When a listing ends, the NFT goes back into the vault it came from. A token
 * can refuse that move, and the listing ends all the same: the NFT then waits
 * in the locker, which belongs to that vault. Anyone may bring it home; it can
 * go nowhere else. Until then it is not in the owner's free balance.
 *
 * Where the locker is, is asked each time: every listing has its own.
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { VaultDepositoryFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import { isContractAnswer } from '../reads/answer';
import type { Receipt } from '../receipt/types';
import { missing, type LegOutcome } from '../tx/outcome';
import type { StepReview } from '../tx/ReviewedStepFlow';
import { askThrough } from '../tx/simulate';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const VAULT = VaultDepositoryFacetABI as Abi;
const ZERO = /^0x0{40}$/;

/** Which listing: one posted on a loan, or on the offer it came from. */
export interface LotRef {
  owner: Hex;
  offerKeyed: boolean;
  ref: bigint;
}

export interface LotAway extends LotRef {
  locker: Hex;
  asset: Hex;
  tokenId: bigint;
  units: bigint;
  /** Of those, the units nothing holds any more: they become the owner's free
   *  balance when they come home. */
  released: bigint;
}

/** The lot waiting in an ended listing's locker; null when there is none, a
 *  listing is still open, or this network's contracts have no such read. */
export async function readLotAway(c: PublicClient, diamond: Hex, r: LotRef, blockNumber?: bigint): Promise<LotAway | null> {
  const v = (await c
    .readContract({ address: diamond, abi: VAULT, functionName: 'listedLotAway', args: [r.owner, r.offerKeyed, r.ref], ...(blockNumber === undefined ? {} : { blockNumber }) })
    .catch((e: unknown) => {
      if (isContractAnswer(e) && refusalFromError(e).code === 'FunctionDoesNotExist') return null;
      throw e;
    })) as readonly [Hex, boolean, Hex, bigint, bigint, bigint] | null;
  if (v === null || ZERO.test(v[0]) || v[1] || v[4] === 0n) return null;
  return { ...r, locker: v[0], asset: v[2], tokenId: v[3], units: v[4], released: v[5] };
}

export interface LotReview extends StepReview {
  ref: LotRef;
  lot: LotAway | null;
  dryRun: Refusal | null | 'unread';
}

export const lotSubject = (r: LotRef) => `${r.owner.toLowerCase()}:${r.offerKeyed ? 'offer' : 'loan'}:${r.ref}`;
export const lotCall = (r: LotRef, diamond: Hex) => ({ address: diamond, abi: VAULT, functionName: 'bringBackListedLot', args: [r.owner, r.offerKeyed, r.ref] as const });

export async function readLotReview(own: OwnStateClient, diamond: Hex, ref: LotRef, identity: string): Promise<LotReview> {
  const lot = await own.read((c: PublicClient) => readLotAway(c, diamond, ref)).then((x) => x.value);
  const base: LotReview = { identity, subject: lotSubject(ref), ref, lot, dryRun: null, readAt: Date.now() };
  if (lot === null) return base;
  const dry = await askThrough(own, (c) => c.simulateContract({ ...lotCall(ref, diamond), account: own.account }));
  return { ...base, dryRun: dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null };
}

export function lotBlockers(r: LotReview, copy: Copy): string[] {
  if (r.lot === null) return [copy.text('listedLot.home')];
  if (r.dryRun === 'unread') return [copy.text('reviewedStep.dryRunUnread')];
  if (r.dryRun !== null) return [copy.format('listedLot.refusesStill', { reason: r.dryRun.reason })];
  return [];
}

export function lotChanged(a: LotReview, b: LotReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const key = (l: LotAway | null) => (l === null ? '' : [l.locker, l.asset, l.tokenId, l.units, l.released].join(':').toLowerCase());
  return key(a.lot) === key(b.lot) ? null : copy.text('reviewedStep.changedState');
}

export function lotReceipt(r: LotReview, nft: string | null, copy: Copy): Receipt {
  const { text } = copy;
  const lot = r.lot;
  return {
    title: text('listedLot.reviewTitle'),
    rows: [
      { label: text('listedLot.rowNft'), value: nft === null ? { kind: 'unknown', why: text('receipt.unknown') } : { kind: 'text', text: nft }, binding: true },
      { label: text('listedLot.rowTo'), value: { kind: 'text', text: r.ref.owner }, binding: true },
    ],
    consequences: [text(lot !== null && lot.released >= lot.units ? 'listedLot.becomesFree' : 'listedLot.staysHeld'), text('listedLot.nothingElse')],
    prompts: 1,
    readAt: r.readAt,
  };
}

/** The owner's freed units are the event's; a lot that comes home still held
 *  for its loan has none, so the lot is read again (`after`). */
export function measureLot(r: LotReview, logs: readonly Log[], diamond: Hex, after: LotAway | null | 'unread', copy: Pick<CopyAccess, 'text'>): LegOutcome[] {
  const label = copy.text('listedLot.legHome');
  const freed = (
    parseEventLogs({ abi: VAULT, logs: logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase()), eventName: 'ReleasedLotReturned' }) as unknown as { args: { owner: Hex } }[]
  ).some((e) => e.args.owner.toLowerCase() === r.ref.owner.toLowerCase());
  if (after === null || (after === 'unread' && freed)) return [{ status: 'done', label }];
  if (after === 'unread') return [{ status: 'unknown', label, reason: copy.text('listedLot.afterUnread') }];
  return [missing(label, copy.text('listedLot.stillAway'))];
}
