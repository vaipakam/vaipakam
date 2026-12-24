/**
 * #4531 — where a pair's prices come from, read from the protocol's price
 * guard: the feed behind each asset's price, the sources that check it, the
 * latest price with its time, and whether the pair counts as calm. Every
 * answer is the guard's own; one that cannot be read is null.
 */
import { zeroAddress, type Abi, type PublicClient } from 'viem';
import { OracleAdminFacetABI, PriceGuardABI } from '@vaipakam/contracts/abis';
import { readCalmStatus, type CalmStatus } from '../autolend/calmCheck';
import { answerOrNull } from '../reads/answer';
import { readNumeraireSymbol } from '../reads/numeraire';

type Hex = `0x${string}`;

const GUARD = PriceGuardABI as Abi;
const ZERO_ID = /^0x0*$/;

/** A checking source's word on the price (`IPriceGuard.SecondaryReading`):
 *  one switched off for the network or the asset is not listed. */
export type Check = 'agrees' | 'differs' | 'none';
const SECONDARY = ['Tellor', 'API3', 'DIA'] as const;

export interface AssetSources {
  /** The price in use, in the protocol's unit; null when there is none. */
  price: { value: bigint; decimals: number } | null;
  /** Why there is no price: no source is set for the asset, or the guard
   *  does not trust what it read. That can be sources that contradict, one
   *  that is stale or silent, or the network's sequencer being down; the
   *  status does not say which, so neither do we. */
  state: 'priced' | 'unavailable' | 'distrusted' | 'unread';
  /** Worked out from another asset's price and an exchange rate. */
  fromRate: boolean | null;
  /** When the main feed last updated, in Unix seconds. */
  updatedAt: bigint | null;
  checks: { name: string; says: Check }[];
  /** Some of the checks could not be read, so the list may be short. */
  checksUnread: boolean;
}

export interface PairSources {
  unit: string | null;
  lending: AssetSources;
  collateral: AssetSources;
  calm: CalmStatus | null;
}

/** `SecondaryReading`: 0 not set, 1 removed, 2 the read failed, 3 no
 *  reading, 4 agrees, 5 disagrees. */
export function secondaryCheck(n: number): Check | null {
  if (n === 4) return 'agrees';
  if (n === 5) return 'differs';
  return n === 2 || n === 3 ? 'none' : null;
}

interface CrossCheck {
  feedId: Hex;
  readingCounts: boolean;
  diverging: boolean;
  muted: boolean;
  primaryUpdatedAt: bigint;
}

async function readAsset(c: PublicClient, guard: Hex, asset: Hex): Promise<AssetSources> {
  const read = <T>(functionName: string) => answerOrNull(c.readContract({ address: guard, abi: GUARD, functionName, args: [asset] }) as Promise<T>);
  const [status, cross, secondary, fromRate] = await Promise.all([
    read<readonly [number, bigint, number]>('getAssetPriceStatus'),
    read<CrossCheck>('crossCheckState'),
    read<readonly number[]>('secondaryReadings'),
    read<boolean>('isRatePriced'),
  ]);
  const checks: AssetSources['checks'] = [];
  if (cross !== null && !ZERO_ID.test(cross.feedId) && !cross.muted) checks.push({ name: 'Pyth', says: !cross.readingCounts ? 'none' : cross.diverging ? 'differs' : 'agrees' });
  secondary?.forEach((n, i) => {
    const says = secondaryCheck(Number(n));
    if (says !== null) checks.push({ name: SECONDARY[i]!, says });
  });
  const kind = status === null ? null : Number(status[0]);
  return {
    price: kind === 0 ? { value: status![1], decimals: Number(status![2]) } : null,
    state: kind === 0 ? 'priced' : kind === 1 ? 'unavailable' : kind === 2 ? 'distrusted' : 'unread',
    fromRate,
    updatedAt: cross === null || cross.primaryUpdatedAt === 0n ? null : cross.primaryUpdatedAt,
    checks,
    checksUnread: cross === null || secondary === null,
  };
}

export async function readPairSources(c: PublicClient, diamond: Hex, lending: Hex, collateral: Hex): Promise<PairSources> {
  const guard = (await c.readContract({ address: diamond, abi: OracleAdminFacetABI as Abi, functionName: 'getPriceGuard' })) as Hex;
  const [unit, l, k, calm] = await Promise.all([
    readNumeraireSymbol(c, diamond).catch(() => null),
    readAsset(c, guard, lending),
    readAsset(c, guard, collateral),
    // No owner has a setting of their own at the zero address, so this is
    // the protocol's answer for the pair itself.
    answerOrNull(readCalmStatus(c, diamond, zeroAddress, lending, collateral, 0)),
  ]);
  return { unit, lending: l, collateral: k, calm };
}
