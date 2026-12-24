/**
 * #4531 — where a pair's prices come from, read from the protocol's price
 * guard: the feed behind each asset's price, the sources that check it, the
 * latest price with its time, and whether the pair counts as calm. Every
 * answer is the guard's own; one that cannot be read is null.
 */
import { pad, zeroAddress, type Abi, type PublicClient } from 'viem';
import { OracleAdminFacetABI, PriceGuardABI } from '@vaipakam/contracts/abis';
import { readCalmStatus, type CalmStatus } from '../autolend/calmCheck';
import { answerOrNull } from '../reads/answer';
import { readNumeraireSymbol } from '../reads/numeraire';

type Hex = `0x${string}`;

const GUARD = PriceGuardABI as Abi;
const ZERO_ID = /^0x0*$/;

/** The guard's `Kind.RateBinding`: what a token priced from another asset's
 *  price and a rate is bound to. */
const RATE_BINDING = 20;

/** A checking source's word on the price (`IPriceGuard.SecondaryReading`):
 *  one that is not set or was removed is not listed. */
export type Check = 'agrees' | 'differs' | 'none';
const SECONDARY = ['Tellor', 'API3', 'DIA'] as const;

/** One checking source. A source on hold (the guard's mute) is still read,
 *  and its difference still refuses the price, so it stays listed: the asset's
 *  own cross-check keeps confirming, a second source's agreement stops
 *  counting. */
export interface CheckRow {
  name: string;
  says: Check;
  onHold: 'cross' | 'second' | null;
}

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
  checks: CheckRow[];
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

type Ask = <T>(functionName: string, args: readonly unknown[]) => Promise<T | null>;

/** The asset whose price is cross-checked: a token priced from a rate is
 *  checked on the asset under it. Null when that cannot be read. */
async function checkedAsset(ask: Ask, asset: Hex): Promise<Hex | null> {
  const bound = await ask<Hex>('config', [RATE_BINDING, pad(asset)]);
  if (bound === null) return null;
  return ZERO_ID.test(bound) ? asset : ((await ask<{ underlying: Hex }>('rateBindingOf', [bound]))?.underlying ?? null);
}

async function readAsset(ask: Ask, asset: Hex, holds: readonly (boolean | null)[]): Promise<AssetSources> {
  const read = <T>(functionName: string) => ask<T>(functionName, [asset]);
  const [status, cross, secondary, fromRate] = await Promise.all([
    read<readonly [number, bigint, number]>('getAssetPriceStatus'),
    checkedAsset(ask, asset).then((a) => (a === null ? null : ask<CrossCheck>('crossCheckState', [a]))),
    read<readonly number[]>('secondaryReadings'),
    read<boolean>('isRatePriced'),
  ]);
  const checks: AssetSources['checks'] = [];
  if (cross !== null && !ZERO_ID.test(cross.feedId)) checks.push({ name: 'Pyth', says: !cross.readingCounts ? 'none' : cross.diverging ? 'differs' : 'agrees', onHold: cross.muted ? 'cross' : null });
  let holdUnread = false;
  secondary?.forEach((n, i) => {
    const says = secondaryCheck(Number(n));
    if (says === null) return;
    // Whether an agreement counts is not known without the source's standing.
    if (holds[i] === null) holdUnread = true;
    else checks.push({ name: SECONDARY[i]!, says, onHold: holds[i] ? 'second' : null });
  });
  const kind = status === null ? null : Number(status[0]);
  return {
    price: kind === 0 ? { value: status![1], decimals: Number(status![2]) } : null,
    state: kind === 0 ? 'priced' : kind === 1 ? 'unavailable' : kind === 2 ? 'distrusted' : 'unread',
    fromRate,
    updatedAt: cross === null || cross.primaryUpdatedAt === 0n ? null : cross.primaryUpdatedAt,
    checks,
    checksUnread: cross === null || secondary === null || holdUnread,
  };
}

export async function readPairSources(c: PublicClient, diamond: Hex, lending: Hex, collateral: Hex): Promise<PairSources> {
  const guard = (await c.readContract({ address: diamond, abi: OracleAdminFacetABI as Abi, functionName: 'getPriceGuard' })) as Hex;
  const ask: Ask = <T>(functionName: string, args: readonly unknown[]) => answerOrNull(c.readContract({ address: guard, abi: GUARD, functionName, args }) as Promise<T>);
  // `SecondaryState`: 0 counted, 1 muted, 2 removed.
  const holds = await Promise.all(SECONDARY.map((_, i) => ask<number>('secondaryState', [i]).then((n) => (n === null ? null : Number(n) === 1))));
  const [unit, l, k, calm] = await Promise.all([
    readNumeraireSymbol(c, diamond).catch(() => null),
    readAsset(ask, lending, holds),
    readAsset(ask, collateral, holds),
    // No owner has a setting of their own at the zero address, so this is
    // the protocol's answer for the pair itself.
    answerOrNull(readCalmStatus(c, diamond, zeroAddress, lending, collateral, 0)),
  ]);
  return { unit, lending: l, collateral: k, calm };
}
