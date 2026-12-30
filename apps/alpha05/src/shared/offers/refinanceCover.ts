/**
 * #4436 (LenderKitDesign §18.2 item 6) — what a refinance request still
 * needs from the borrower's own wallet when a lender fills it, and whether
 * the borrower's payoff permission covers it.
 *
 * A refinance request's fill pays the old loan's lender from the new
 * lender's net principal (the amount less the opening fee); the rest of the
 * old loan's payoff is pulled from the borrower-position holder's wallet,
 * once, through the Permit2 permission attached to the request
 * (`LibRefinancePayoff.pull`). Where that part is above zero and the
 * permission is missing, spent, expired or smaller, the fill is refused.
 * The lender is told this before signing, from the protocol's own read
 * (`RefinancePayoffFacet.getRefinancePayoff`), or told it could not be read.
 *
 * Shown, never compared in a re-check: the borrower may attach or replace
 * the permission at any time, and the payoff grows as interest runs; the
 * dry run just before sending refuses a fill the permission cannot cover.
 */
import type { Abi, PublicClient } from 'viem';
import { RefinancePayoffFacetABI } from '@vaipakam/contracts/abis';
import type { CopyAccess } from '../copy/useCopy';
import type { ReceiptRow } from '../receipt/types';
import { formatUtc } from '../ui/format';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const PAYOFF = RefinancePayoffFacetABI as Abi;

/** The protocol's read of the old loan's payoff and the attached permission,
 *  at one block; `unread` when the read failed. */
export type RefinanceCover =
  | { kind: 'unread' }
  | {
      kind: 'read';
      /** The old loan's payoff if the refinance completed at the read. */
      payoffNow: bigint;
      /** Who signed the attached permission; the zero address when none. */
      signer: Hex;
      maxAmount: bigint;
      /** Unix seconds. */
      deadline: bigint;
      /** Whether the permission was already used; null when that could not
       *  be read. */
      nonceSpent: boolean | null;
    };

const ZERO: Hex = '0x0000000000000000000000000000000000000000';

export async function readRefinanceCover(c: PublicClient, diamond: Hex, loanId: bigint, offerId: bigint, blockNumber?: bigint): Promise<RefinanceCover> {
  try {
    const at = blockNumber === undefined ? {} : { blockNumber };
    const v = (await c.readContract({ address: diamond, abi: PAYOFF, functionName: 'getRefinancePayoff', args: [loanId, offerId, 0n], ...at })) as readonly [
      Hex,
      bigint,
      bigint,
      bigint,
      bigint,
      Hex,
      bigint,
      bigint,
      bigint,
      boolean,
      boolean,
    ];
    return { kind: 'read', payoffNow: v[1], signer: v[5], maxAmount: v[6], deadline: v[8], nonceSpent: v[10] ? v[9] : null };
  } catch {
    return { kind: 'unread' };
  }
}

/** The net principal a fill delivers, known only within a range: the
 *  opening fee shown is at most what is charged, since a discount or the
 *  Full tariff the borrower holds lowers it as the loan opens. */
export interface NetRange {
  least: bigint;
  most: bigint;
}

/** What the borrower's wallet pays toward the old loan if this fill lands
 *  now, as a range: the payoff less the most and the least net principal,
 *  each floored at zero; null when any figure is unknown. */
export function walletPart(cover: RefinanceCover, net: NetRange | null): NetRange | null {
  if (cover.kind !== 'read' || net === null) return null;
  const less = (v: bigint) => (cover.payoffNow > v ? cover.payoffNow - v : 0n);
  return { least: less(net.most), most: less(net.least) };
}

export type CoverStatus = 'unknown' | 'use-unread' | 'not-needed' | 'missing' | 'spent' | 'expired' | 'short' | 'unsure' | 'covers';

/** Whether the permission, as read, can pay the wallet part. A refusal is
 *  stated only when it holds across the whole range; where the answer turns
 *  on the fee charged at the opening, it is stated as unsure. */
export function coverStatus(cover: RefinanceCover, part: NetRange | null, nowSeconds: number): CoverStatus {
  if (cover.kind !== 'read' || part === null) return 'unknown';
  if (part.most === 0n) return 'not-needed';
  const unusable: CoverStatus | null =
    cover.signer.toLowerCase() === ZERO ? 'missing' : cover.nonceSpent ? 'spent' : cover.deadline < BigInt(Math.floor(nowSeconds)) ? 'expired' : null;
  if (unusable !== null) return part.least > 0n ? unusable : 'unsure';
  if (cover.maxAmount < part.least) return 'short';
  if (cover.nonceSpent === null) return 'use-unread';
  if (cover.maxAmount >= part.most) return 'covers';
  return 'unsure';
}

/** The review rows for a refinance request: the wallet part and the
 *  permission's state, each stated or marked unread. */
export function refinanceCoverRows(cover: RefinanceCover, loanId: bigint, lending: Hex, net: NetRange | null, nowSeconds: number, copy: Copy): ReceiptRow[] {
  const { text, format } = copy;
  const part = walletPart(cover, net);
  const status = coverStatus(cover, part, nowSeconds);
  const rows: ReceiptRow[] = [
    {
      label: format('refinanceCover.rowWalletPart', { id: loanId.toString() }),
      value: part === null ? { kind: 'unknown', why: text('refinanceCover.unread') } : { kind: 'amount', asset: lending, amount: part.most },
      binding: false,
    },
  ];
  if (part !== null && part.least !== part.most) {
    rows.push({ label: format('refinanceCover.rowWalletLeast', { id: loanId.toString() }), value: { kind: 'amount', asset: lending, amount: part.least }, binding: false });
  }
  const when = cover.kind === 'read' ? formatUtc(cover.deadline) : '';
  const words: Record<CoverStatus, string> = {
    unknown: text('refinanceCover.unread'),
    'use-unread': text('refinanceCover.useUnread'),
    'not-needed': text('refinanceCover.notNeeded'),
    missing: text('refinanceCover.missing'),
    spent: text('refinanceCover.spent'),
    expired: format('refinanceCover.expired', { when }),
    short: text('refinanceCover.short'),
    unsure: text('refinanceCover.unsure'),
    covers: format('refinanceCover.covers', { when }),
  };
  rows.push({ label: text('refinanceCover.rowPermit'), value: { kind: 'text', text: words[status] }, binding: false });
  if (cover.kind === 'read' && cover.signer.toLowerCase() !== ZERO) {
    rows.push({ label: text('refinanceCover.rowPermitMax'), value: { kind: 'amount', asset: lending, amount: cover.maxAmount }, binding: false });
  }
  return rows;
}
