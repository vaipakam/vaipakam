/**
 * What a loan with no usable price waits for (#3640), for every pass that
 * would otherwise read a missing price as a fault.
 *
 * A loan whose assets had a price when it opened closes out only at a price
 * the guard vouches for. While there is none, its default is refused and it
 * waits: the price may come back, or the asset's source is recorded as ended
 * and the loan's last sale starts. While that sale runs, nothing may close
 * the loan. Once it is over and nobody bought, the time-based default hands
 * the collateral to the lender's side, with no price read at all; that is the
 * one close-out a loan without a health factor of this kind still has.
 *
 * `LastSaleViewFacet.lastSaleStart` answers all of it in one read: why a
 * start of the last sale would be refused now, as the exact error. The
 * default acts on the same rules, so a wait named here is the chain's own.
 */
import { decodeErrorResult, type Abi, type Address, type Hex, type PublicClient } from 'viem';
import { LastSaleViewFacetABI } from '@vaipakam/contracts/abis';
import { errorOf } from './closeOutRead';

export const LAST_SALE_ABI = LastSaleViewFacetABI as Abi;

/** The guard's record of a silence, as the loan's views report it. */
export interface SilenceRecord {
  recordedAt: bigint;
  confirmedAt: bigint;
  countedFor: bigint;
  waitFor: number;
  saleFor: number;
  source: Address;
  ended: boolean;
  halvings: number;
}

/** `ILastSale.LastSaleStart`. */
export interface LastSaleStart {
  refusal: Hex;
  asset: Address;
  rec: SilenceRecord;
  owed: bigint;
  slowFrom: bigint;
  halvings: number;
}

/** A refusal the chain hands back as bytes, by name. Null when it is empty. */
export function namedRefusal(refusal: Hex): { name: string; args: readonly unknown[] } | null {
  if (refusal === '0x') return null;
  const known = errorOf(refusal);
  if (known === undefined) return { name: refusal.slice(0, 10), args: [] };
  const { errorName, args } = decodeErrorResult({ abi: [known] as Abi, data: refusal });
  return { name: errorName, args: args ?? [] };
}

/** Where a loan whose price does not read stands. */
export type PriceWait =
  /** No price is needed: the default closes the loan as it is. */
  | { closes: true }
  /** Nothing may close it now; `why` says what it waits for. */
  | { closes: false; why: string };

/** The wait a `lastSaleStart` answer names, or null when it names none (the
 *  loan is not past its grace period, or the rule does not cover it). */
export function waitOf(start: Pick<LastSaleStart, 'refusal' | 'rec'>): PriceWait | null {
  const refusal = namedRefusal(start.refusal);
  if (refusal === null) return { closes: false, why: 'its price source has ended and its last sale has not started' };
  switch (refusal.name) {
    // Over and unsold, or a basket whose priced assets cover the debt.
    case 'LastSaleOver':
    case 'LastSaleNotNeeded':
      return { closes: true };
    case 'LastSaleRunning':
      return { closes: false, why: `its last sale runs until ${dateOf(refusal.args[1] as bigint)}` };
    case 'SequencerUnhealthy':
      return { closes: false, why: 'the network is down or in its recovery window' };
    case 'LastResortNotOpen': {
      const { recordedAt, countedFor, waitFor } = start.rec;
      return {
        closes: false,
        why:
          recordedAt === 0n
            ? 'an asset of it has no price a close-out may use'
            : `an asset of it has no price a close-out may use; its source is on record as silent for ${daysOf(countedFor)} of the ${daysOf(BigInt(waitFor))} days after which its last sale may start`,
      };
    }
    default:
      return null;
  }
}

/** Ask the chain what a loan with no usable price waits for. Null when that
 *  could not be read or names no wait: the caller keeps its own reason. */
export async function readPriceWait(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  loanId: bigint,
  blockNumber?: bigint,
): Promise<PriceWait | null> {
  try {
    const start = (await client.readContract({
      address: diamond,
      abi: LAST_SALE_ABI,
      functionName: 'lastSaleStart',
      args: [loanId],
      ...(blockNumber !== undefined ? { blockNumber } : {}),
    })) as LastSaleStart;
    return waitOf(start);
  } catch {
    return null;
  }
}

export function dateOf(sec: bigint): string {
  return new Date(Number(sec) * 1000).toISOString();
}

/** Whole days. */
export function daysOf(sec: bigint): string {
  return String(sec / 86_400n);
}
