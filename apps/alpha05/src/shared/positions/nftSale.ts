/**
 * #3334 — the sale of an overdue loan's NFT collateral during its grace period.
 *
 * Where the borrower allowed it, anyone may start the sale and any wallet may
 * buy the NFT at the price of the second, which falls until it is what a
 * repayment owes plus a small margin. The protocol values no NFT, and neither
 * does this page.
 *
 * Where the sale stands is the protocol's one answer (`nftSale`), read at one
 * block. The lowest price is not fixed: it grows with the loan's interest and
 * late fee, so a purchase near it states a little more as the most it takes.
 */
import { erc20Abi, parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { GraceNftSaleFacetABI, NFTPrepayAutoListFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromData, refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import { tokenAcceptsApproval } from '../offers/reads';
import { isContractAnswer } from '../reads/answer';
import { readSenderBar, senderBarText, type SenderBar } from '../runYourself/sender';
import { allowanceSteps } from '../tx/approval';
import { missing, type LegOutcome } from '../tx/outcome';
import type { StepReview } from '../tx/ReviewedStepFlow';
import { askThrough } from '../tx/simulate';
import { ASSET_ERC20 } from './model';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

export const NFT_SALE = GraceNftSaleFacetABI as Abi;
export const NFT_SALE_START = NFTPrepayAutoListFacetABI as Abi;
const NO_ORDER = /^0x0{64}$/;

/** What the loan puts up, and what a buyer pays in: fixed for the loan's life. */
export interface NftLot {
  collection: Hex;
  assetType: number;
  tokenId: bigint;
  quantity: bigint;
  payAsset: Hex;
}

/** `startable`: it may be started now. `onSale`: it can be bought now.
 *  `stopped`: it was started, and cannot be bought at the moment. */
export type NftSalePhase = 'none' | 'startable' | 'onSale' | 'stopped';

export interface NftSale {
  phase: NftSalePhase;
  startedAt: number | null;
  /** null unless it was started. */
  price: bigint | null;
  endPrice: bigint | null;
  /** When the price reaches its lowest if nothing pauses; null once there. */
  reachesAt: number | null;
  market: 'own' | 'borrower' | 'none';
  /** Why it cannot be started or bought now; null when it can be bought. */
  refusal: Refusal | null;
  chainNow: number;
}

interface RawSale {
  started: boolean;
  startedAt: bigint;
  saleFor: number;
  ran: bigint;
  price: bigint;
  endPrice: bigint;
  pieceEndsAt: bigint;
  orderHash: Hex;
  ownOrder: boolean;
  refusal: Hex;
}

export function nftSaleOf(v: RawSale, chainNow: number): NftSale {
  const refusal = v.refusal === '0x' ? null : refusalFromData(v.refusal, 0n);
  const left = Number(v.saleFor) - Number(v.ran);
  return {
    phase: v.started ? (refusal === null ? 'onSale' : 'stopped') : refusal?.code === 'NftSaleNotStarted' ? 'startable' : 'none',
    startedAt: v.started ? Number(v.startedAt) : null,
    price: v.started ? v.price : null,
    endPrice: v.started ? v.endPrice : null,
    reachesAt: v.started && left > 0 ? chainNow + left : null,
    market: NO_ORDER.test(v.orderHash) ? 'none' : v.ownOrder ? 'own' : 'borrower',
    refusal,
    chainNow,
  };
}

/** The sale, or null where this network's contracts have none. Any other
 *  refusal is thrown, so it is said to be unread. */
export async function readNftSale(c: PublicClient, diamond: Hex, loanId: bigint, blockNumber?: bigint): Promise<NftSale | null> {
  const at = blockNumber ?? (await c.getBlockNumber({ cacheTime: 0 }));
  const [view, block] = await Promise.all([
    c.readContract({ address: diamond, abi: NFT_SALE, functionName: 'nftSale', args: [loanId], blockNumber: at }).catch((e: unknown) => {
      if (isContractAnswer(e) && refusalFromError(e).code === 'FunctionDoesNotExist') return null;
      throw e;
    }) as Promise<RawSale | null>,
    c.getBlock({ blockNumber: at }),
  ]);
  return view === null ? null : nftSaleOf(view, Number(block.timestamp));
}

/** Room above the lowest price, for the interest and the late fee that add
 *  to it between the review and the block it confirms in: one percent. */
const END_ROOM_BPS = 100n;

/** The most a purchase states: the price now, which only falls, or with the
 *  room above the lowest price where that is more. */
export function mostToPay(price: bigint, endPrice: bigint): bigint {
  const end = endPrice + (endPrice * END_ROOM_BPS + 9_999n) / 10_000n;
  return price > end ? price : end;
}

/** The figure a refreshed review states: the one the reader has seen while it
 *  still covers the price and asks for no more than a fresh one would, so the
 *  lowest price creeping up does not change the review every block. */
export function keptMost(seen: bigint | null, price: bigint, endPrice: bigint): bigint {
  const fresh = mostToPay(price, endPrice);
  return seen !== null && seen >= price && seen <= fresh ? seen : fresh;
}

export type NftSaleStep = 'start' | 'buy';
export const nftSaleSubject = (loanId: bigint, step: NftSaleStep) => `${loanId}:${step}`;

export interface NftSaleReview extends StepReview {
  loanId: bigint;
  step: NftSaleStep;
  lot: NftLot;
  sale: NftSale;
  /** 0 for a start. */
  most: bigint;
  balance: bigint;
  allowance: bigint;
  approvalSteps: number;
  senderBar: SenderBar;
  /** The protocol's dry run of a start; null when it passes, and for a
   *  purchase, which can be run only once the approval stands. */
  dryRun: Refusal | null | 'unread';
}

export function nftSaleCall(r: Pick<NftSaleReview, 'step' | 'loanId' | 'most'>, diamond: Hex) {
  return r.step === 'start'
    ? { address: diamond, abi: NFT_SALE_START, functionName: 'autoListAtFloorOnGrace', args: [r.loanId] as const }
    : { address: diamond, abi: NFT_SALE, functionName: 'buyAtNftSale', args: [r.loanId, r.most] as const };
}

export async function readNftSaleReview(own: OwnStateClient, diamond: Hex, loanId: bigint, step: NftSaleStep, lot: NftLot, identity: string, before: NftSaleReview | null): Promise<NftSaleReview> {
  const account = own.account;
  const token = lot.payAsset;
  const base = await own
    .read(async (c: PublicClient) => {
      const at = await c.getBlockNumber({ cacheTime: 0 });
      const [sale, senderBar] = await Promise.all([readNftSale(c, diamond, loanId, at), readSenderBar(c, diamond, account, at)]);
      if (sale === null) throw new Error('this network has no sale of an overdue NFT');
      const head = { identity, subject: nftSaleSubject(loanId, step), loanId, step, lot, sale, senderBar, dryRun: null, readAt: Date.now() };
      if (step === 'start' || sale.phase !== 'onSale') return { ...head, most: 0n, balance: 0n, allowance: 0n, approvalSteps: 0 };
      const [balance, allowance] = await Promise.all([
        c.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [account], blockNumber: at }),
        c.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [account, diamond], blockNumber: at }),
      ]);
      const most = keptMost(before?.step === 'buy' && before.most > 0n ? before.most : null, sale.price!, sale.endPrice!);
      const steps = (await allowanceSteps({ accepts: (amount) => tokenAcceptsApproval(c, token, account, diamond, amount) }, allowance, most)).length;
      return { ...head, most, balance, allowance, approvalSteps: steps };
    })
    .then((x) => x.value);
  if (step === 'buy' || base.sale.phase !== 'startable') return base;
  const dry = await askThrough(own, (c) => c.simulateContract({ ...nftSaleCall(base, diamond), account }));
  return { ...base, dryRun: dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null };
}

/** What a re-read found changed, in words, or null. A falling price is
 *  restated and asks nothing. */
export function nftSaleChanged(a: NftSaleReview, b: NftSaleReview, copy: Pick<CopyAccess, 'text'>): string | null {
  const { text } = copy;
  if (a.sale.phase !== b.sale.phase || a.sale.startedAt !== b.sale.startedAt) return text('reviewedStep.changedState');
  if (b.most > a.most) return text('nftSale.changedPrice');
  if (a.allowance !== b.allowance || a.approvalSteps !== b.approvalSteps) return text('reviewedStep.changedApproval');
  return null;
}

export function nftSaleBlockers(r: NftSaleReview, amount: (asset: Hex, v: bigint) => string, copy: Copy): string[] {
  const { text, format } = copy;
  const wanted: NftSalePhase = r.step === 'start' ? 'startable' : 'onSale';
  if (r.sale.phase !== wanted) {
    if (r.sale.refusal !== null && r.sale.refusal.code !== 'NftSaleNotStarted') return [r.sale.refusal.reason];
    return [text(r.step === 'start' ? 'nftSale.startNotNow' : 'nftSale.buyNotNow')];
  }
  if (r.senderBar !== null) return [senderBarText(r.senderBar, copy)];
  if (r.dryRun === 'unread') return [text('reviewedStep.dryRunUnread')];
  if (r.dryRun !== null) return [format('reviewedStep.dryRunRefused', { reason: r.dryRun.reason })];
  if (r.step === 'buy' && r.balance < r.sale.price!) return [format('lastSale.short', { amount: amount(r.lot.payAsset, r.sale.price! - r.balance) })];
  return [];
}

const events = (abi: Abi, eventName: string, logs: readonly Log[], diamond: Hex) =>
  parseEventLogs({ abi, logs: logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase()), eventName }) as unknown as { args: Record<string, unknown> }[];

export function measureNftSale(
  r: NftSaleReview,
  logs: readonly Log[],
  diamond: Hex,
  buyer: Hex,
  say: { amount: (asset: Hex, v: bigint) => string; nft: (n: { collection: Hex; assetType: number; tokenId: bigint; quantity: bigint }) => string },
  copy: Copy,
): LegOutcome[] {
  const { text, format } = copy;
  const id = r.loanId.toString();
  const mine = (e: { args: Record<string, unknown> }) => e.args.loanId === r.loanId;
  if (r.step === 'start') {
    const label = format('nftSale.legStarted', { id });
    if (!events(NFT_SALE_START, 'NftSaleStarted', logs, diamond).some(mine)) return [missing(label, text('nftSale.notStarted'))];
    const noOrder = events(NFT_SALE_START, 'NftSaleOrderNotPosted', logs, diamond).some(mine);
    return [{ status: 'done', label }, ...(noOrder ? [{ status: 'done', label: text('nftSale.legNoOrder') } as LegOutcome] : [])];
  }
  const label = format('nftSale.legBought', { id });
  const e = events(NFT_SALE, 'NftSaleBought', logs, diamond).find((x) => mine(x) && String(x.args.buyer).toLowerCase() === buyer.toLowerCase());
  if (!e) return [missing(label, text('nftSale.notBought'))];
  const a = e.args as { payAsset: Hex; paid: bigint; collection: Hex; tokenId: bigint; quantity: bigint };
  return [
    { status: 'done', label },
    { status: 'done', label: format('lastSale.legPaid', { amount: say.amount(a.payAsset, a.paid) }) },
    { status: 'done', label: format('lastSale.legReceived', { amount: say.nft({ collection: a.collection, assetType: r.lot.assetType, tokenId: a.tokenId, quantity: a.quantity }) }) },
  ];
}

/** Whether a loan can have such a sale at all: an NFT behind an ERC-20 loan. */
export const maySellNft = (l: { assetType: number; collateralAssetType: number }) => l.assetType === ASSET_ERC20 && l.collateralAssetType !== ASSET_ERC20;
