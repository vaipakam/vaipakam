/**
 * apps/keeper: which loans past grace wait for a price, asked for a whole
 * queue before one of them is picked (#5020).
 *
 * A loan priced at opening is closed out only at a price the guard vouches
 * for, or once its last sale is over (`lastSale.ts`). Until then its default
 * is refused, so an attempt on it can only fail. A pass with a few attempts a
 * run sets such loans aside first, and one that can close gets the attempt.
 *
 * The judge is the attempt's own ({@link standingOfHealth},
 * {@link standingAfterRefusal}), so a loan is set aside exactly where the
 * attempt itself would answer that it waits. A read that got no answer sets
 * nothing aside: the attempt says what is wrong.
 *
 * Operators are told once per ASSET, with the loans it holds, where the asset
 * has no price source or its token does not answer its decimal count: only a
 * person can put that right. A price that exists but is not trusted now is the
 * price watchers' to report, so it raises no alert here.
 */
import { erc20Abi, getAddress, isAddress, type Abi, type Address, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { settledRead, type BatchResult } from './batchRead';
import { revertArgs, revertName } from './callErrors';
import { standingAfterRefusal, standingOfHealth } from './closeOut';
import { pageAsCloseOut } from './closeOutRead';
import { listOpsAlertKeys } from './db';
import type { Env } from './env';
import { waitOf, type LastSaleStart } from './lastSale';
import { resolveOpsAlerts, sendOpsAlertDigest, type OpsAlertEntry } from './opsAlert';

/** The refusals that name the asset whose reading is missing. */
const MISSING = {
  /** The guard's settings name no source for the asset. */
  CloseOutPriceMissing: 'source',
  /** The token does not answer `decimals()`. */
  TokenDecimalsUnreadable: 'decimals',
} as const;
type MissingWhat = (typeof MISSING)[keyof typeof MISSING];

const VIEWS = ['lastSaleStart', 'requireCloseOutPrices', 'getAssetPriceStatus'];
/** The three views and the two refusals that name an asset. */
export const PRICE_WAIT_ABI = (DIAMOND_ABI_VIEM as Abi).filter(
  (e) => (e.type === 'function' && VIEWS.includes(e.name)) || (e.type === 'error' && e.name in MISSING),
) as Abi;

/** Requests {@link readPriceWaits} makes at most, for a pass with a budget:
 *  the health factors, and what the refused ones wait for. */
export const PRICE_WAIT_REQUESTS = 2;

/** An asset with no reading. */
export interface MissingAsset {
  what: MissingWhat;
  asset: Address;
}

export interface PriceWaits {
  /** The loans that wait, with why. A loan not in it may be attempted. */
  waiting: ReadonlyMap<bigint, string>;
  /** The asset each of them waits for, where it has no reading at all. */
  missing: ReadonlyMap<bigint, MissingAsset>;
  /** Alert keys whose asset reads again. */
  cleared: readonly string[];
}

/** The asset a refused price read names as having no reading, or null. Pure. */
export function missingAssetOf(r: BatchResult | undefined): MissingAsset | null {
  if (r?.status !== 'failure') return null;
  const what = (MISSING as Record<string, MissingWhat | undefined>)[revertName(r.error) ?? ''];
  const asset = revertArgs(r.error)[0];
  if (what === undefined || typeof asset !== 'string' || !isAddress(asset, { strict: false })) return null;
  return { what, asset: getAddress(asset) };
}

const KEY_PREFIX = 'closeout-price:';
const keyOf = (chainId: number, { what, asset }: MissingAsset): string => `${KEY_PREFIX}${chainId}:${what}:${asset.toLowerCase()}`;

/** The assets operators were told of on this chain, by alert key. None when
 *  the records can't be read: then none is cleared this run. */
export async function openPriceAlerts(env: Env, chainId: number): Promise<(MissingAsset & { key: string })[]> {
  try {
    return (await listOpsAlertKeys(env.KEEPER_DB, KEY_PREFIX, chainId)).flatMap((key) => {
      const [, , what, asset] = key.split(':');
      if ((what !== 'source' && what !== 'decimals') || !isAddress(asset ?? '', { strict: false })) return [];
      return [{ key, what, asset: getAddress(asset!) }];
    });
  } catch (err) {
    console.error(`[keeper] priceWaits chain=${chainId} open alerts unread, none cleared this run: ${redactedError(err, { stack: false })}`);
    return [];
  }
}

/** `IPriceGuard.PriceStatus.Priced`. */
const PRICED = 0;

/**
 * Which of `loanIds` wait for a price, and which of the `open` alerts have
 * ended, in at most {@link PRICE_WAIT_REQUESTS} requests for up to a page of
 * loans. An answer not read by `cutoff` leaves its loan in the queue and its
 * alert open.
 */
export async function readPriceWaits(
  client: PublicClient,
  diamond: Address,
  chainId: number,
  loanIds: readonly bigint[],
  open: readonly (MissingAsset & { key: string })[],
  cutoff: number,
): Promise<PriceWaits> {
  const label = `priceWaits chain=${chainId}`;
  const health = await pageAsCloseOut(client, diamond, loanIds.map((id) => ({ id, kind: 'HealthFactor' })), label, undefined, cutoff);
  const refused = loanIds.flatMap((id, i) => {
    const standing = standingOfHealth(health[i]!);
    return typeof standing === 'object' && 'refused' in standing ? [{ id, error: standing.refused }] : [];
  });
  const ask = (functionName: string, args: readonly unknown[]) => ({ address: diamond, abi: PRICE_WAIT_ABI, functionName, args });
  const results = await settledRead(
    client,
    [
      ...refused.flatMap(({ id }) => [ask('lastSaleStart', [id]), ask('requireCloseOutPrices', [id])]),
      ...open.map((o) => (o.what === 'source' ? ask('getAssetPriceStatus', [o.asset]) : { address: o.asset, abi: erc20Abi, functionName: 'decimals' })),
    ],
    label,
    cutoff,
  );
  const waiting = new Map<bigint, string>();
  const missing = new Map<bigint, MissingAsset>();
  refused.forEach(({ id, error }, i) => {
    const start = results[2 * i];
    const standing = standingAfterRefusal(error, start?.status === 'success' ? waitOf(start.result as LastSaleStart) : null);
    if (typeof standing !== 'object' || !('waits' in standing)) return;
    waiting.set(id, standing.waits);
    const asset = missingAssetOf(results[2 * i + 1]);
    if (asset !== null) missing.set(id, asset);
  });
  const cleared = open.filter((o, i) => {
    const r = results[2 * refused.length + i];
    return r?.status === 'success' && (o.what === 'decimals' || Number((r.result as readonly unknown[])[0]) === PRICED);
  });
  return { waiting, missing, cleared: cleared.map((o) => o.key) };
}

/** An asset still without a reading is reported again after this long. */
export const PRICE_WAIT_REPEAT_SEC = 24 * 3600;

/** One alert line per asset that holds a loan, with those loans. Pure. */
export function priceWaitEntries(chainId: number, missing: PriceWaits['missing']): OpsAlertEntry[] {
  const held = new Map<string, MissingAsset & { loans: bigint[] }>();
  for (const [loan, asset] of missing) {
    const key = keyOf(chainId, asset);
    const row = held.get(key) ?? { ...asset, loans: [] };
    row.loans.push(loan);
    held.set(key, row);
  }
  return [...held].map(([key, { what, asset, loans }]) => ({
    key,
    id: asset,
    detail: `${what === 'source' ? 'the price guard names no source for it' : 'the token does not answer decimals()'}; loans waiting: ${loans.join(', ')}`,
  }));
}

/** Tell operators about each asset that holds a loan, once, and forget the
 *  assets that read again, so the next time alerts at once. Never throws. */
export async function reportPriceWaits(env: Env, chainId: number, chainName: string, waits: PriceWaits, deadline: number): Promise<void> {
  // Cleared first: an asset that read and then went missing within this run
  // is a new occurrence.
  await resolveOpsAlerts(env, waits.cleared, deadline);
  await sendOpsAlertDigest(
    env,
    (n) => `${chainName}: ${n === 1 ? 'an asset has' : `${n} assets have`} no price reading, so loans past their grace period can't be closed out`,
    priceWaitEntries(chainId, waits.missing),
    'No default is sent for these loans until the asset has a price again, or until a last sale of the collateral has run and ended unsold. Other loans may wait for the same asset.',
    PRICE_WAIT_REPEAT_SEC,
    undefined,
    chainId,
    deadline,
  );
}
