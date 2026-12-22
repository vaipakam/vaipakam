/**
 * #4547 — the facts beside each lending balance on the Auto-lend section:
 * what the money waiting to be lent is doing now, and nothing else.
 *
 *  1. Waiting now: the balance, and the average time it has waited since (the
 *     protocol's weighted average of the arrival times of the money in it,
 *     never the arrival of its oldest part).
 *  2. Single-transaction lending (flash loans): whether the owner's consent is
 *     on and actually takes draws here, the fee it asks, and the fees it has
 *     received to date and over the last 30 days, from the index.
 *  3. An outside venue: not available on this network (the holding of
 *     waiting money at an outside venue is not built yet).
 *  4. When nothing above applies, that the balance receives nothing while it
 *     waits for a borrower.
 *
 * Facts only: no projection, ranking or recommendation, and nothing is
 * pre-selected. Every figure the app cannot read is stated as unknown, and a
 * line that cannot be backed (whether the balance receives anything) is left
 * out rather than guessed. Everything here is a read or pure.
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { AdminFacetABI, FlashLoanFacetABI, LenderIntentFacetABI, LendingBalanceFacetABI } from '@vaipakam/contracts/abis';
import { parseFlashFeesAnswer, type FlashFeesAnswer } from '@vaipakam/lib/flashFeesAnswer';
import { routeState, selectorOf } from '../capability/routes';
import type { IndexerClient } from '../reads/world/indexerClient';

type Hex = `0x${string}`;

export const FLASH = FlashLoanFacetABI as Abi;
const BALANCE = LendingBalanceFacetABI as Abi;
const INTENT = LenderIntentFacetABI as Abi;
const ADMIN = AdminFacetABI as Abi;

/** A figure read, or why it was not. `absent`: the protocol here has no such
 *  read (the step is not deployed on this network). */
export type Known<T> = { known: true; value: T } | { known: false; why: 'absent' | 'unreadable' };

/** The network's single-transaction lending settings. */
export interface FlashNetwork {
  enabled: boolean;
  /** The network's Auto-lend switch: while it is off, the protocol skips
   *  every lender, so no consent takes draws (FlashLoanFacet's source rule). */
  autoLendOn: boolean;
  /** The platform-wide pause: `flashLoan` refuses every loan while it holds. */
  platformPaused: boolean;
  minFeeBps: number;
  maxFeeBps: number;
  /** The part of each fee the platform keeps now, in bps of the fee. */
  platformShareBps: number;
}

/** The owner's consent for one lending asset. */
export interface FlashConsent {
  on: boolean;
  feeBps: number;
  /** Whether governance lets this asset be lent this way now. */
  eligible: boolean;
  /** The asset's own pause: `flashLoan` refuses every loan in it. */
  assetPaused: boolean;
  /**
   * What the protocol's own source rule (`maxFlashLoan` over this owner
   * alone) would draw from the balance now: it applies every lender check
   * (consent age, fee, the Auto-lend switch, the opening rule, the screen).
   * Null when it could not be read, or when no consent is on.
   */
  drawableNow: bigint | null;
}

export interface WaitingAssetFacts {
  asset: Hex;
  balance: bigint;
  /** Unix seconds; null when the balance was never funded. */
  waitingSince: Known<number | null>;
  consent: Known<FlashConsent>;
}

export interface WaitingFacts {
  /** The block every figure was read at. */
  block: bigint;
  network: Known<FlashNetwork>;
  assets: WaitingAssetFacts[];
}

async function guarded<T>(c: PublicClient, diamond: Hex, abi: Abi, fn: string, read: () => Promise<T>): Promise<Known<T>> {
  try {
    return { known: true, value: await read() };
  } catch {
    // A read that fails because the step is not on this Diamond is stated as
    // not available here; any other failure is unknown.
    return { known: false, why: (await routeState(c, diamond, selectorOf(abi, fn))) === 'absent' ? 'absent' : 'unreadable' };
  }
}

/** Every fact for `assets`, read at one block. */
export async function readWaitingFacts(c: PublicClient, diamond: Hex, owner: Hex, assets: readonly Hex[]): Promise<WaitingFacts> {
  const block = await c.getBlockNumber();
  const at = { blockNumber: block } as const;
  const network = await guarded(c, diamond, FLASH, 'getFlashLendingConfig', async (): Promise<FlashNetwork> => {
    const [cfg, share, autoLendOn, platformPaused] = await Promise.all([
      c.readContract({ address: diamond, abi: FLASH, functionName: 'getFlashLendingConfig', ...at }) as Promise<readonly [boolean, number, number, number]>,
      c.readContract({ address: diamond, abi: FLASH, functionName: 'getFlashPlatformShare', ...at }) as Promise<readonly [number, bigint]>,
      c.readContract({ address: diamond, abi: INTENT, functionName: 'isLenderIntentEnabled', ...at }) as Promise<boolean>,
      c.readContract({ address: diamond, abi: ADMIN, functionName: 'paused', ...at }) as Promise<boolean>,
    ]);
    return { enabled: cfg[0], autoLendOn, platformPaused, minFeeBps: Number(cfg[1]), maxFeeBps: Number(cfg[2]), platformShareBps: Number(share[1]) };
  });
  const rows = await Promise.all(
    assets.map(async (asset): Promise<WaitingAssetFacts> => {
      // A balance that cannot be read fails the whole read (stated, and
      // retried through another source), never a row quietly left out.
      const balance = (await c.readContract({ address: diamond, abi: BALANCE, functionName: 'getLendingBalance', args: [owner, asset], ...at })) as bigint;
      const waitingSince = await guarded(c, diamond, BALANCE, 'getLendingWaitingSince', async () => {
        const t = Number((await c.readContract({ address: diamond, abi: BALANCE, functionName: 'getLendingWaitingSince', args: [owner, asset], ...at })) as bigint);
        return t === 0 ? null : t;
      });
      const consent: Known<FlashConsent> =
        network.known || network.why === 'unreadable'
          ? await guarded(c, diamond, FLASH, 'getFlashConsent', async () => {
              const [r, eligible, assetPaused] = await Promise.all([
                c.readContract({ address: diamond, abi: FLASH, functionName: 'getFlashConsent', args: [owner, asset], ...at }) as Promise<readonly [boolean, number, bigint, bigint]>,
                c.readContract({ address: diamond, abi: FLASH, functionName: 'isFlashEligible', args: [asset], ...at }) as Promise<boolean>,
                c.readContract({ address: diamond, abi: ADMIN, functionName: 'isAssetPaused', args: [asset], ...at }) as Promise<boolean>,
              ]);
              let drawableNow: bigint | null = null;
              if (r[0]) {
                try {
                  drawableNow = (await c.readContract({ address: diamond, abi: FLASH, functionName: 'maxFlashLoan', args: [asset, [owner]], ...at })) as bigint;
                } catch {
                  // The walk refuses outright (network off, asset not
                  // eligible) or could not be read: the standing states the
                  // first two from their own reads; anything else is unknown.
                  drawableNow = null;
                }
              }
              return { on: r[0], feeBps: Number(r[1]), eligible, assetPaused, drawableNow };
            })
          : { known: false, why: 'absent' };
      return { asset, balance, waitingSince, consent };
    }),
  );
  // Every asset asked for is answered, an empty balance included: the panel
  // decides which to show (an open consent flow keeps its row).
  return { block, network, assets: rows };
}

/** Where single-transaction lending stands for one balance. */
export type FlashStanding =
  /** Not deployed on this network. */
  | { kind: 'not-here' }
  | { kind: 'unknown' }
  /** The network has it switched off; a consent set earlier takes no draws. */
  | { kind: 'network-off'; consentOn: boolean }
  /** The network's Auto-lend switch is off: the protocol skips every lender,
   *  so a consent set takes no draws. */
  | { kind: 'auto-lend-off'; consentOn: boolean }
  /** A pause (the platform's, or this asset's) refuses every loan now; a
   *  consent set stays set. */
  | { kind: 'paused'; which: 'platform' | 'asset'; consentOn: boolean }
  /** Governance does not let this asset be lent this way now. */
  | { kind: 'asset-not-eligible'; consentOn: boolean }
  | { kind: 'off'; minFeeBps: number; maxFeeBps: number }
  /** `drawsNow`: whether the protocol's own source rule would draw from the
   *  balance now; null when that could not be read. */
  | { kind: 'on'; feeBps: number; minFeeBps: number; maxFeeBps: number; drawsNow: boolean | null };

export function flashStanding(network: Known<FlashNetwork>, consent: Known<FlashConsent>): FlashStanding {
  if (!network.known && network.why === 'absent') return { kind: 'not-here' };
  if (!network.known || !consent.known) return { kind: 'unknown' };
  const n = network.value;
  const k = consent.value;
  if (!n.enabled) return { kind: 'network-off', consentOn: k.on };
  if (!n.autoLendOn) return { kind: 'auto-lend-off', consentOn: k.on };
  if (!k.eligible) return { kind: 'asset-not-eligible', consentOn: k.on };
  if (n.platformPaused) return { kind: 'paused', which: 'platform', consentOn: k.on };
  if (k.assetPaused) return { kind: 'paused', which: 'asset', consentOn: k.on };
  return k.on
    ? { kind: 'on', feeBps: k.feeBps, minFeeBps: n.minFeeBps, maxFeeBps: n.maxFeeBps, drawsNow: k.drawableNow === null ? null : k.drawableNow > 0n }
    : { kind: 'off', minFeeBps: n.minFeeBps, maxFeeBps: n.maxFeeBps };
}

/** Whether the consent review may be opened: turning on needs the network on
 *  and the asset eligible; turning off is always open while a consent is on. */
export function consentReviewOpen(s: FlashStanding): { turnOn: boolean; change: boolean; turnOff: boolean } {
  const consentOn = s.kind === 'on' || ((s.kind === 'network-off' || s.kind === 'auto-lend-off' || s.kind === 'asset-not-eligible' || s.kind === 'paused') && s.consentOn);
  return { turnOn: s.kind === 'off', change: s.kind === 'on', turnOff: consentOn };
}

/**
 * Whether the balance can be said to receive nothing while it waits: only
 * when it is known that no single-transaction lending takes draws from it
 * (and the outside venue is not available here). Unknown states say nothing.
 */
export function receivesNothing(s: FlashStanding): boolean {
  return s.kind === 'not-here' || s.kind === 'network-off' || s.kind === 'auto-lend-off' || s.kind === 'asset-not-eligible' || s.kind === 'paused' || s.kind === 'off' || (s.kind === 'on' && s.drawsNow === false);
}

/** The fees received for one asset, from the index's answer. */
export type FeesForAsset =
  | { kind: 'unknown'; reason: string }
  | { kind: 'known'; toDate: bigint; last30Days: bigint | null; asOf: number | null };

export function feesFor(answer: FlashFeesAnswer | null, failure: string | null, asset: Hex): FeesForAsset {
  if (answer === null) return { kind: 'unknown', reason: failure ?? '' };
  const row = answer.assets.find((r) => r.asset === asset.toLowerCase());
  // No row: nothing received up to the index's reach.
  if (!row) return { kind: 'known', toDate: 0n, last30Days: answer.asOf === null ? null : 0n, asOf: answer.asOf };
  return { kind: 'known', toDate: row.toDate, last30Days: row.last30Days, asOf: answer.asOf };
}

/** The wallet's single-transaction fees received, from the index. */
export async function readFlashFees(indexer: IndexerClient, chainId: number, owner: Hex): Promise<FlashFeesAnswer> {
  const body = await indexer.getJson<unknown>(`/statements/${owner.toLowerCase()}/flash-fees?chainId=${chainId}`);
  return parseFlashFeesAnswer(body, chainId, owner);
}

/** The one call the consent review sends. Turning off sends fee 0 and no
 *  consent: the protocol asks neither to turn a consent off. */
export function flashConsentCall(asset: Hex, on: boolean, feeBps: number, riskAndTermsConsent: boolean, validUntil: bigint) {
  return {
    abi: FLASH,
    functionName: 'setFlashConsent' as const,
    args: [asset, on, on ? feeBps : 0, on ? riskAndTermsConsent : false, validUntil] as const,
  };
}

/** The consent the transaction recorded for `owner` and `asset`, from its own
 *  log; null when it recorded none. */
export function consentLogged(logs: readonly Log[], diamond: Hex, owner: Hex, asset: Hex): { on: boolean; feeBps: number } | null {
  const parsed = parseEventLogs({ abi: FLASH, eventName: 'FlashConsentSet', logs: logs as Log[], strict: false });
  let found: { on: boolean; feeBps: number } | null = null;
  for (const l of parsed) {
    if (l.address.toLowerCase() !== diamond.toLowerCase()) continue;
    const a = l.args as { lender?: Hex; lendingAsset?: Hex; on?: boolean; feeBps?: number };
    if (a.lender?.toLowerCase() !== owner.toLowerCase() || a.lendingAsset?.toLowerCase() !== asset.toLowerCase()) continue;
    if (typeof a.on !== 'boolean' || a.feeBps === undefined) continue;
    found = { on: a.on, feeBps: Number(a.feeBps) };
  }
  return found;
}

/** A typed fee, in bps, inside the network's bounds; null otherwise. */
export function feeWithin(bps: number | null, minFeeBps: number, maxFeeBps: number): number | null {
  if (bps === null || !Number.isInteger(bps)) return null;
  return bps >= minFeeBps && bps <= maxFeeBps ? bps : null;
}
