/**
 * #3881 — what the platform reads about a token now, as one library for
 * every surface that shows it (`docs/DesignsAndPlans/ProjectKitDesign.md`
 * §4 and §9). Facts only: nothing here rates an asset, and nothing is stored.
 *
 * Every read is made at the block the caller names, and each row is a value
 * or "not read" with the reason, so one read that fails never empties the
 * rest and never shows as a zero. Three reads decide three different things
 * and are kept apart: liquidity decides how an asset is valued, the
 * platform's own limit read decides the opening limit, and the access
 * category decides which wallets may use the asset. The network's settings
 * say whether the last two are in force, so they are read first and travel
 * with the asset's rows.
 */
import type { Abi, PublicClient } from 'viem';
import {
  AdminFacetABI,
  CollateralConcentrationFacetABI,
  ConfidenceTierFacetABI,
  ConfigFacetABI,
  OracleFacetABI,
  RiskAccessFacetABI,
} from '@vaipakam/contracts/abis';
import { isRevert, revertErrorName } from './contractRevert';

type Hex = `0x${string}`;
type ReadClient = Pick<PublicClient, 'readContract'>;

/** A row: its value, or why there is none. `refused` is the contract's own
 *  answer (its error's name where it has one); `failed` is a source that
 *  could not answer. */
export type FactRow<T> = { read: true; value: T } | { read: false; why: 'refused' | 'failed' | 'unexpected'; name: string | null };

export interface NetworkFacts {
  blockNumber: bigint;
  /** The platform as a whole is paused: no new position opens in any asset. */
  paused: FactRow<boolean>;
  /** Whether a loan's opening limit follows the asset's tier here. */
  limitsByTier: FactRow<boolean>;
  /** Whether access settings are enforced here. */
  accessEnforced: FactRow<boolean>;
}

export type PriceState = 'priced' | 'none' | 'disputed';
const PRICE_STATES: readonly PriceState[] = ['priced', 'none', 'disputed'];
export type AccessCategory = 'every' | 'broad' | 'custom';
const ACCESS: readonly AccessCategory[] = ['every', 'broad', 'custom'];
/** The highest tier the platform measures. */
export const TOP_TIER = 3;

export interface TierFacts {
  /** The tier measured on chain now. */
  measured: number;
  /** The tier the chain has proven from its own hourly readings. */
  proven: number;
  /** The tier a new loan uses, as the platform returns it. */
  used: number;
}

export interface LimitFacts {
  /** The most a new loan may borrow against the asset now, in basis points. */
  capBps: number;
  /** The same limit before a high pledged share lowers it. */
  usualBps: number;
  /** Whether the pledged share lowers the limit now. */
  lowered: boolean;
  /** Pledged value over the sale size its tier is measured at, in
   *  hundredths; null when the price could not be read. */
  pledgedRatioX100: bigint | null;
}

export interface TokenFacts {
  network: NetworkFacts;
  asset: Hex;
  price: FactRow<PriceState>;
  liquid: FactRow<boolean>;
  tiers: FactRow<TierFacts>;
  limit: FactRow<LimitFacts>;
  access: FactRow<AccessCategory>;
  /** The asset's own pause, apart from the platform's. */
  assetPaused: FactRow<boolean>;
}

const has = <T>(value: T): FactRow<T> => ({ read: true, value });
class Unexpected extends Error {}

async function row<T>(read: () => Promise<T>): Promise<FactRow<T>> {
  try {
    return has(await read());
  } catch (e) {
    if (e instanceof Unexpected) return { read: false, why: 'unexpected', name: null };
    return isRevert(e) ? { read: false, why: 'refused', name: revertErrorName(e) } : { read: false, why: 'failed', name: null };
  }
}

function flag(v: unknown): boolean {
  if (typeof v !== 'boolean') throw new Unexpected();
  return v;
}
function within(v: unknown, max: number): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > max) throw new Unexpected();
  return n;
}

function reader(client: ReadClient, address: Hex, blockNumber: bigint) {
  return (abi: unknown, functionName: string, args: readonly unknown[] = []): Promise<unknown> =>
    client.readContract({ address, abi: abi as Abi, functionName, args, blockNumber } as never);
}

/** The settings that say what the asset rows mean on this network. */
export async function readNetworkFacts(client: ReadClient, diamond: Hex, blockNumber: bigint): Promise<NetworkFacts> {
  const at = reader(client, diamond, blockNumber);
  const [paused, limitsByTier, accessEnforced] = await Promise.all([
    row(async () => flag(await at(AdminFacetABI, 'paused'))),
    row(async () => flag(await at(ConfigFacetABI, 'getDepthTieredLtvEnabled'))),
    row(async () => flag(await at(ConfigFacetABI, 'getRiskAccessGateEnabled'))),
  ]);
  return { blockNumber, paused, limitsByTier, accessEnforced };
}

/** A token's rows, at the block its network facts were read at. `weth` is
 *  the network's wrapped native token, which every wallet may use, so the
 *  pair's category is the asset's own; where the network records none, the
 *  category is not read. */
export async function readTokenFacts(client: ReadClient, diamond: Hex, asset: Hex, weth: Hex | null, network: NetworkFacts): Promise<TokenFacts> {
  const at = reader(client, diamond, network.blockNumber);
  const none: Hex = '0x0000000000000000000000000000000000000000';
  const [price, liquid, tiers, limit, access, assetPaused] = await Promise.all([
    row(async () => {
      const [status] = (await at(OracleFacetABI, 'getAssetPriceStatus', [asset])) as readonly unknown[];
      return PRICE_STATES[within(status, PRICE_STATES.length - 1)]!;
    }),
    row(async () => within(await at(OracleFacetABI, 'checkLiquidity', [asset]), 1) === 0),
    row(async () => {
      const [measured, proven, used] = await Promise.all([
        at(OracleFacetABI, 'getLiquidityTier', [asset]),
        at(ConfidenceTierFacetABI, 'confidenceCap', [asset]),
        at(OracleFacetABI, 'getEffectiveLiquidityTier', [asset]),
      ]);
      return { measured: within(measured, TOP_TIER), proven: within(proven, TOP_TIER), used: within(used, TOP_TIER) };
    }),
    row(async () => {
      const c = (await at(CollateralConcentrationFacetABI, 'getConcentration', [asset])) as {
        capBps: bigint;
        regimeCapBps: bigint;
        loweredCapBinds: boolean;
        priced: boolean;
        ratioX100: bigint;
      };
      return { capBps: within(c.capBps, 10_000), usualBps: within(c.regimeCapBps, 10_000), lowered: flag(c.loweredCapBinds), pledgedRatioX100: flag(c.priced) ? c.ratioX100 : null };
    }),
    row(async () => {
      if (weth === null) throw new Error('no wrapped native token on record');
      const pair = { lendAsset: asset, lendType: 0, lendTokenId: 0n, collAsset: weth, collType: 0, collTokenId: 0n, prepayAsset: none };
      return ACCESS[within(await at(RiskAccessFacetABI, 'pairRequiredRiskLevel', [pair]), ACCESS.length - 1)]!;
    }),
    row(async () => flag(await at(AdminFacetABI, 'isAssetPaused', [asset]))),
  ]);
  return { network, asset, price, liquid, tiers, limit, access, assetPaused };
}

/** Why the asset is at the tier it is, as far as the reads can say. */
export type TierReason =
  /** The platform reads no usable price for it. */
  | 'no-price'
  /** Priced, and no sale route passed the liquidity floor. */
  | 'not-liquid'
  /** Liquid, and no route passed the first tier's depth test. */
  | 'below-first-tier'
  /** The chain has proven a lower tier than the one measured now. */
  | 'not-proven-yet'
  /** The tests did not establish a higher tier. */
  | 'no-higher-tier'
  | 'top-tier'
  /** A row it rests on was not read. */
  | 'unknown';

export function tierReason(f: Pick<TokenFacts, 'price' | 'liquid' | 'tiers'>): TierReason {
  if (f.price.read && f.price.value !== 'priced') return 'no-price';
  if (!f.price.read) return 'unknown';
  if (!f.liquid.read) return 'unknown';
  if (!f.liquid.value) return 'not-liquid';
  if (!f.tiers.read) return 'unknown';
  const { measured, proven } = f.tiers.value;
  if (measured === 0) return 'below-first-tier';
  if (proven < measured) return 'not-proven-yet';
  return measured < TOP_TIER ? 'no-higher-tier' : 'top-tier';
}

/** Whether a new position in the asset can open, on the two pauses alone.
 *  Either pause that is read as on settles it; null when that is not known. */
export function openByPauses(f: Pick<TokenFacts, 'network' | 'assetPaused'>): boolean | null {
  const both = [f.network.paused, f.assetPaused];
  if (both.some((r) => r.read && r.value)) return false;
  return both.every((r) => r.read) ? true : null;
}
