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
      nonceSpent: boolean;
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
    ];
    return { kind: 'read', payoffNow: v[1], signer: v[5], maxAmount: v[6], deadline: v[8], nonceSpent: v[9] };
  } catch {
    return { kind: 'unread' };
  }
}

/** The most the borrower's wallet pays toward the old loan if this fill
 *  lands now: the payoff less the least net principal the fill delivers;
 *  null when either figure is unknown. */
export function walletPart(cover: RefinanceCover, netAtLeast: bigint | null): bigint | null {
  if (cover.kind !== 'read' || netAtLeast === null) return null;
  return cover.payoffNow > netAtLeast ? cover.payoffNow - netAtLeast : 0n;
}

export type CoverStatus = 'unknown' | 'not-needed' | 'missing' | 'spent' | 'expired' | 'short' | 'covers';

/** Whether the permission, as read, can pay the wallet part. */
export function coverStatus(cover: RefinanceCover, part: bigint | null, nowSeconds: number): CoverStatus {
  if (cover.kind !== 'read' || part === null) return 'unknown';
  if (part === 0n) return 'not-needed';
  if (cover.signer.toLowerCase() === ZERO) return 'missing';
  if (cover.nonceSpent) return 'spent';
  if (cover.deadline < BigInt(Math.floor(nowSeconds))) return 'expired';
  if (cover.maxAmount < part) return 'short';
  return 'covers';
}

/** The review rows for a refinance request: the wallet part and the
 *  permission's state, each stated or marked unread. */
export function refinanceCoverRows(cover: RefinanceCover, loanId: bigint, lending: Hex, netAtLeast: bigint | null, nowSeconds: number, copy: Copy): ReceiptRow[] {
  const { text, format } = copy;
  const part = walletPart(cover, netAtLeast);
  const status = coverStatus(cover, part, nowSeconds);
  const rows: ReceiptRow[] = [
    {
      label: format('refinanceCover.rowWalletPart', { id: loanId.toString() }),
      value: part === null ? { kind: 'unknown', why: text('refinanceCover.unread') } : { kind: 'amount', asset: lending, amount: part },
      binding: false,
    },
  ];
  const when = cover.kind === 'read' ? formatUtc(cover.deadline) : '';
  const words: Record<CoverStatus, string> = {
    unknown: text('refinanceCover.unread'),
    'not-needed': text('refinanceCover.notNeeded'),
    missing: text('refinanceCover.missing'),
    spent: text('refinanceCover.spent'),
    expired: format('refinanceCover.expired', { when }),
    short: text('refinanceCover.short'),
    covers: format('refinanceCover.covers', { when }),
  };
  rows.push({ label: text('refinanceCover.rowPermit'), value: { kind: 'text', text: words[status] }, binding: false });
  if (cover.kind === 'read' && cover.signer.toLowerCase() !== ZERO) {
    rows.push({ label: text('refinanceCover.rowPermitMax'), value: { kind: 'amount', asset: lending, amount: cover.maxAmount }, binding: false });
  }
  return rows;
}
