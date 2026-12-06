/**
 * #3345 — the reads a preset is judged on, beside the safety and signer
 * facts the Protection and Vault pages already read: the Ready balance's
 * idle period, its bounds, and every asset the vault holds a Ready balance
 * in (#3344, `ReadyBalanceFacet`), each read at one block.
 *
 * Which assets to look at is the vault page's own list (the deposit record,
 * every loan, offer and standing offer the wallet ever made): a Ready balance
 * is part of the free balance the protocol counts, so an asset outside that
 * list holds none. When the list could not be read to its end, the answer
 * says it is incomplete instead of implying there is no Ready elsewhere.
 */
import type { Abi, PublicClient } from 'viem';
import { ReadyBalanceFacetABI } from '@vaipakam/contracts/abis';
import { answerOrNull } from '../reads/answer';
import { readyAssetView, releasableReady, type RawReadyView, type ReadyStatus } from './ready';
import { readVaultHoldings } from '../vault/holdings';
import { pendingChanges, type PendingChange, type SafetyFacts } from './safety';
import type { SignerFacts } from './signers';
import type { DestinationFacts } from './destinations';
import type { PostureFacts } from './preset';

type Hex = `0x${string}`;

const READY = ReadyBalanceFacetABI as Abi;

export interface ReadyPosture {
  /** The idle period in force, seconds (0 = no expiry); null when unread. */
  idle: number | null;
  /** A waiting change of the idle period and when it applies. */
  pendingIdle: { seconds: number; at: number } | null;
  bounds: { min: number; max: number } | null;
  /** Assets holding a Ready balance (counting or not) or a top-up waiting;
   *  null when unread. `amount` is what counts now. `movable` is what moving
   *  it back would move at the read's block (`releasableReady`; an expired
   *  part moves nothing), `movableExact` false when that is only the most.
   *  `pending` is a top-up still waiting at the read's block: once its time
   *  has passed, `getReadyBalance` still reports it as pending until a write
   *  folds it, while `effective` already counts it (or not, if the balance
   *  expired), so it is never added a second time. `readyUntil` (0 = no
   *  expiry) and `status` say why a balance counts nothing (VLT-332). */
  held: ReadyHeld[] | null;
  /** Whether every asset in the vault was looked at. */
  complete: boolean;
  /** The read's block time (unix seconds) and when the read was made
   *  (ms), so a surface can carry the chain's clock forward. */
  chainNow: number;
  readAt: number;
}

export interface ReadyHeld {
  asset: Hex;
  amount: bigint;
  movable: bigint;
  movableExact: boolean;
  pending: bigint;
  pendingAt: number;
  readyUntil: number;
  /** True when a stored amount and a matured top-up share `readyUntil`,
   *  which is the later of their two dates: the earlier part may stop
   *  counting before it, on a date the read cannot give. */
  untilIsLatest: boolean;
  status: ReadyStatus | null;
}

/** The held rows that count toward a preset: a balance counting now or a
 *  top-up waiting. */
export function countingReady(held: ReadyPosture['held']): NonNullable<ReadyPosture['held']> | null {
  return held === null ? null : held.filter((h) => h.amount > 0n || h.pending > 0n);
}

export async function readReadyPosture(c: PublicClient, diamond: Hex, account: Hex): Promise<ReadyPosture> {
  const holdings = await readVaultHoldings(c, diamond, account, { erc20: [], nfts: [], loanIds: [], complete: true });
  const at = { blockNumber: holdings.block };
  const read = <T>(functionName: string, args: readonly unknown[]) =>
    answerOrNull(c.readContract({ address: diamond, abi: READY, functionName, args, ...at }) as Promise<T>);
  const [block, settings, bounds] = await Promise.all([
    c.getBlock({ blockNumber: holdings.block }),
    read<readonly [number | bigint, number | bigint, number | bigint, boolean]>('getReadySettings', [account]),
    read<readonly [number | bigint, number | bigint]>('getReadyIdleBounds', []),
  ]);
  const assets = holdings.rows.filter((r) => r.standard === 'erc20').map((r) => r.asset);
  const views = await Promise.all(assets.map((asset) => read<RawReadyView>('getReadyBalance', [account, asset])));
  const now = Number(block.timestamp);
  const held = views.some((v) => v === null)
    ? null
    : assets
        .map((asset, i): ReadyHeld & { stored: bigint } => {
          const v = readyAssetView(views[i] as RawReadyView);
          const waiting = v.pendingAt > now;
          const moves = releasableReady(v, now);
          return {
            asset,
            amount: v.effective,
            movable: moves.amount,
            movableExact: moves.exact,
            pending: waiting ? v.pending : 0n,
            pendingAt: waiting ? v.pendingAt : 0,
            readyUntil: v.readyUntil,
            untilIsLatest: v.stored > 0n && v.pending > 0n && !waiting,
            status: v.status,
            stored: v.stored + (waiting ? 0n : v.pending),
          };
        })
        // A recorded balance that counts nothing stays listed, with why.
        .filter((r) => r.stored > 0n || r.amount > 0n || r.pending > 0n)
        .map(({ stored: _stored, ...r }) => r);
  return {
    idle: settings === null ? null : Number(settings[0]),
    pendingIdle: settings === null || !settings[3] ? null : { seconds: Number(settings[1]), at: Number(settings[2]) },
    bounds: bounds === null ? null : { min: Number(bounds[0]), max: Number(bounds[1]) },
    held,
    complete: holdings.listComplete && holdings.positionsComplete,
    chainNow: now,
    readAt: Date.now(),
  };
}

/** The facts a preset is judged on, from the three reads. Settings in force
 *  only: a waiting change is never counted until it applies. */
export function postureFacts(safety: SafetyFacts | null, signers: SignerFacts | null, ready: ReadyPosture | null): PostureFacts {
  const mode = safety?.mode && safety.mode !== 'absent' ? safety.mode : null;
  const recovery = safety?.recovery ?? null;
  return {
    // Retirement is not "off": the account stays protected for good, and
    // only this wallet's say over it ended.
    enabled: mode === null ? null : mode.enabled,
    retired: mode === null ? null : mode.retired,
    recoveryInForce: recovery === null ? null : recovery.inForce !== null,
    recoveryPendingAt: recovery?.pending ? recovery.pendingAt : 0,
    recovered: recovery === null ? null : recovery.recovered,
    locked: mode === null ? null : mode.locked,
    requireCosign: mode === null ? null : mode.requireCosign,
    signers: signers?.signers == null ? null : signers.signers.length,
    pendingSigners: signers?.pending == null ? null : signers.pending.length,
    readyIdleSeconds: ready?.idle ?? null,
    readyIdleBounds: ready?.bounds ?? null,
    // Settled Ready (moved back by a release) apart from a top-up still
    // waiting (only a cancel removes it; a release refuses it).
    readyHeld: ready?.held == null ? null : ready.held.filter((h) => h.amount > 0n).map((h) => ({ asset: h.asset, amount: h.amount })),
    readyPending: ready?.held == null ? null : ready.held.filter((h) => h.pending > 0n).map((h) => ({ asset: h.asset, amount: h.pending })),
    readyComplete: ready?.complete ?? false,
  };
}

/** Every change waiting on the account, with its date, soonest first:
 *  the mode's own changes, the recovery address, the Ready idle period, a
 *  Ready top-up, a signer addition (its date is when it can apply), a
 *  signer removal, a payout destination being added, an unlock of the
 *  position tokens, and the vault's own waiting operations (a wallet
 *  replacement, a recovery-claim setting, an open recovery claim, a move of
 *  the position tokens to the new wallet). */
export type WaitingChange = { kind: PendingChange | 'recovery' | 'readyIdle' | 'readyTopUp' | 'signerAdd' | 'signerRemove' | 'destinationAdd' | 'nftUnlock' | 'replacement' | 'claimSetting' | 'claim' | 'positionMove'; at: number };

export function waitingChanges(
  safety: SafetyFacts | null,
  ready: ReadyPosture | null,
  signers: SignerFacts | null,
  destinations: DestinationFacts | null,
): WaitingChange[] {
  const mode = safety?.mode && safety.mode !== 'absent' ? safety.mode : null;
  const out: WaitingChange[] = mode ? pendingChanges(mode).map((p) => ({ kind: p.change, at: p.at })) : [];
  if (mode && mode.nftLock === true && mode.nftUnlockAt !== 0) out.push({ kind: 'nftUnlock', at: mode.nftUnlockAt });
  if (safety?.recovery?.pending) out.push({ kind: 'recovery', at: safety.recovery.pendingAt });
  const v = safety?.vaultPending;
  if (v) {
    if (v.replacementAt !== 0) out.push({ kind: 'replacement', at: v.replacementAt });
    if (v.claimSettingAt !== 0) out.push({ kind: 'claimSetting', at: v.claimSettingAt });
    if (v.claimRunnableAt !== 0) out.push({ kind: 'claim', at: v.claimRunnableAt });
    if (v.positionMoveAt !== 0) out.push({ kind: 'positionMove', at: v.positionMoveAt });
  }
  if (ready?.pendingIdle) out.push({ kind: 'readyIdle', at: ready.pendingIdle.at });
  for (const h of ready?.held ?? []) if (h.pending > 0n) out.push({ kind: 'readyTopUp', at: h.pendingAt });
  for (const p of signers?.pending ?? []) out.push({ kind: 'signerAdd', at: p.maturesAt });
  for (const a of signers?.signers ?? []) if (a.removeAt !== 0) out.push({ kind: 'signerRemove', at: a.removeAt });
  for (const d of destinations?.pending ?? []) out.push({ kind: 'destinationAdd', at: d.maturesAt });
  return out.sort((a, b) => a.at - b.at);
}

/** Whether every source of a waiting change was read, so an empty list
 *  means none waits rather than none seen. */
export function waitingComplete(
  safety: SafetyFacts | null,
  ready: ReadyPosture | null,
  signers: SignerFacts | null,
  destinations: DestinationFacts | null,
): boolean {
  return (
    safety !== null &&
    safety.mode !== null &&
    // The position-token lock is read apart from the mode; unread, an
    // unlock may be waiting unseen.
    (safety.mode === 'absent' || safety.mode.nftLock !== null) &&
    safety.recovery !== null &&
    safety.vaultPending !== null &&
    ready !== null &&
    ready.idle !== null &&
    ready.held !== null &&
    ready.complete &&
    signers !== null &&
    signers.signers !== null &&
    signers.pending !== null &&
    destinations !== null &&
    (destinations.mode === 'absent' || destinations.pending !== null)
  );
}
