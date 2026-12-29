/**
 * The parts of a loan side's claim that are still unpaid, and what one claim
 * left behind.
 *
 * A claim pays each part on its own. A part whose token refuses the move stays
 * recorded, the position token is kept, and the same claim runs again later
 * for what is left. `getClaimParts(loanId, lenderSide)` is the chain's own
 * list of what is unpaid now, so the app never works that list out again.
 *
 * A payment made while the loan was open, or its last one, can also still wait
 * in the PAYER's vault because the lending token refused it. A claim does not
 * bring the first kind: `releaseParkedHeldLeg` does (`WaitingPaymentsCard`).
 */
import { decodeEventLog, type Log, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { isFunctionDoesNotExistRevert } from '../contracts/preflights';

/** `ClaimPart`, by its on-chain ordinal. */
export const CLAIM_PART = {
  LenderRow: 0,
  LenderHeld: 1,
  RentalAsset: 2,
  LenderSlice: 3,
  BorrowerRow: 4,
  BorrowerSurplus: 5,
  BorrowerShare: 6,
  BorrowerRest: 7,
} as const;

export interface ClaimPartLeft {
  part: number;
  /** The part's asset type (ERC-20, ERC-721, ERC-1155). */
  kind: number;
  asset: `0x${string}`;
  tokenId: bigint;
  amount: bigint;
}

type Reader = Pick<PublicClient, 'readContract'>;

/** One read of a view. A Diamond without the view answers
 *  `none` (it keeps nothing of the kind). These views never refuse a loan, so
 *  any other failure, an empty answer included, is `unconfirmed`. */
async function readOr<T>(read: () => Promise<unknown>, none: T): Promise<T | 'unconfirmed'> {
  try {
    return (await read()) as T;
  } catch (e) {
    return isFunctionDoesNotExistRevert(e) ? none : 'unconfirmed';
  }
}

export async function readClaimParts(
  client: Reader,
  diamond: `0x${string}`,
  loanId: number | string,
  lenderSide: boolean,
): Promise<ClaimPartLeft[] | 'unconfirmed'> {
  const parts = await readOr<readonly ClaimPartLeft[]>(
    () =>
      client.readContract({
        address: diamond,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getClaimParts',
        args: [BigInt(loanId), lenderSide],
      }),
    [],
  );
  if (parts === 'unconfirmed') return parts;
  return parts.map(({ part, kind, asset, tokenId, amount }) => ({
    part: Number(part),
    kind: Number(kind),
    asset,
    tokenId,
    amount,
  }));
}

/** One payer's payment to the lender side that still waits in their vault. */
export interface WaitingLeg {
  payer: `0x${string}`;
  asset: `0x${string}`;
  amount: bigint;
}

const ZERO = '0x0000000000000000000000000000000000000000' as const;

/** `payer`'s waiting open-loan payment on the loan (null when they have none)
 *  and how many such payments the loan has in all. */
export async function readWaitingLeg(
  client: Reader,
  diamond: `0x${string}`,
  loanId: number | string,
  payer: `0x${string}` = ZERO,
): Promise<{ leg: WaitingLeg | null; count: number } | 'unconfirmed'> {
  const res = await readOr<readonly [WaitingLeg, bigint] | null>(
    () =>
      client.readContract({
        address: diamond,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getParkedHeldLeg',
        args: [BigInt(loanId), payer],
      }),
    null,
  );
  if (res === 'unconfirmed') return res;
  if (!res) return { leg: null, count: 0 };
  const [leg, count] = res;
  return {
    leg: leg.payer === ZERO ? null : { payer: leg.payer, asset: leg.asset, amount: leg.amount },
    count: Number(count),
  };
}

/** Whether the loan's LAST payment to the lender side still waits in its
 *  payer's vault. The claim brings it; how much of it is the holder's is
 *  settled only then. */
export async function readFinalLegWaits(
  client: Reader,
  diamond: `0x${string}`,
  loanId: number | string,
): Promise<boolean | 'unconfirmed'> {
  const leg = await readOr<{ payer: string } | null>(
    () =>
      client.readContract({
        address: diamond,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getParkedLenderLeg',
        args: [BigInt(loanId)],
      }),
    null,
  );
  return leg === 'unconfirmed' ? leg : leg !== null && leg.payer !== ZERO;
}

/** Whether a claim's receipt says a part of that side was refused by its token
 *  and stays recorded (`ClaimPartKept`; a basket's lender slice says so with
 *  its own event, read by `sliceOutcome`). Only the Diamond's own logs count. */
export function claimLeftParts(
  logs: readonly Log[],
  diamond: `0x${string}`,
  loanId: bigint,
  lenderSide: boolean,
): boolean {
  return logs.some((log) => {
    if (log.address.toLowerCase() !== diamond.toLowerCase()) return false;
    try {
      const ev = decodeEventLog({ abi: DIAMOND_ABI_VIEM, data: log.data, topics: log.topics }) as unknown as {
        eventName: string;
        args: { loanId?: bigint; lenderSide?: boolean };
      };
      return ev.eventName === 'ClaimPartKept' && ev.args.loanId === loanId && ev.args.lenderSide === lenderSide;
    } catch {
      return false;
    }
  });
}
