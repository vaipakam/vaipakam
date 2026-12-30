/**
 * #3978 / #4498 — a per-asset pause as the chain states it. Two holds stand
 * side by side: governance's standing pause, with the ground it named from
 * the fixed list, when, and the keccak-256 of its public notice (none while
 * the notice is to follow); and the watcher's timed window, with its signal
 * and the time it ends by itself. The asset is paused while either is on.
 *
 * The read is `AdminFacet.getAssetPause`. A network whose contracts predate
 * the grounds answers only `isAssetPaused`; the pause is then stated with
 * its ground unstated, never with a guessed one.
 */
import type { Abi, PublicClient } from 'viem';
import { AdminFacetABI } from '@vaipakam/contracts/abis';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { answerOrNull } from '../reads/answer';
import { formatUtc } from '../ui/format';

type Hex = `0x${string}`;

const ADMIN = AdminFacetABI as Abi;
const ZERO_HASH = `0x${'00'.repeat(32)}`;

/** `LibVaipakam.AssetPauseGround`, by value. */
export const PAUSE_GROUND_HOSTILE_CODE = 1;
export const PAUSE_GROUND_WRONG_READING = 2;
export const PAUSE_GROUND_POSING = 3;

/** `LibVaipakam.AssetPauseSignal`, by value. */
export const PAUSE_SIGNAL_PRICES_DISAGREE = 1;
export const PAUSE_SIGNAL_WITHDRAWALS_TOO_FAST = 2;

export interface AssetPause {
  /** Whether the asset is paused by either hold. */
  paused: boolean;
  /** Whether governance's standing pause is in force. */
  standing: boolean;
  /** The standing pause's ground; null when none stands or it is not stated. */
  ground: number | null;
  /** Chain time of the standing pause, in seconds; null likewise. */
  pausedAt: bigint | null;
  /** The notice hash; null while it is to follow (or not stated). */
  notice: Hex | null;
  /** The watcher's window while it is open: its signal and its end, in
   *  chain seconds; null when none is open. */
  window: { signal: number; until: bigint } | null;
  /** Whether this network's contracts state the ground and notice. */
  stated: boolean;
}

const NOT_PAUSED: AssetPause = { paused: false, standing: false, ground: null, pausedAt: null, notice: null, window: null, stated: true };

/** `LibVaipakam.AssetPauseView`. The window's fields are zero once it has
 *  ended: the contract answers for its own block time. */
interface AssetPauseView {
  standing: boolean;
  ground: number;
  pausedAt: bigint;
  notice: Hex;
  signal: number;
  windowUntil: bigint;
  count: bigint;
}

/** The pause of `asset`; null when neither read answered. A source failure
 *  is thrown (RB-RAILS), as `answerOrNull` does. */
export async function readAssetPause(c: PublicClient, diamond: Hex, asset: Hex, blockNumber?: bigint): Promise<AssetPause | null> {
  const at = blockNumber === undefined ? {} : { blockNumber };
  const full = await answerOrNull(c.readContract({ address: diamond, abi: ADMIN, functionName: 'getAssetPause', args: [asset], ...at }) as Promise<AssetPauseView>);
  if (full !== null) {
    const window = BigInt(full.windowUntil) === 0n ? null : { signal: Number(full.signal), until: BigInt(full.windowUntil) };
    if (!full.standing) return window === null ? NOT_PAUSED : { ...NOT_PAUSED, paused: true, window };
    return {
      paused: true,
      standing: true,
      ground: Number(full.ground),
      pausedAt: BigInt(full.pausedAt),
      notice: full.notice.toLowerCase() === ZERO_HASH ? null : full.notice,
      window,
      stated: true,
    };
  }
  const paused = await answerOrNull(c.readContract({ address: diamond, abi: ADMIN, functionName: 'isAssetPaused', args: [asset], ...at }) as Promise<boolean>);
  if (paused === null) return null;
  return paused ? { ...NOT_PAUSED, paused, standing: true, stated: false } : NOT_PAUSED;
}

const GROUND_KEY: Readonly<Record<number, CopyKey>> = {
  [PAUSE_GROUND_HOSTILE_CODE]: 'assetPause.ground1',
  [PAUSE_GROUND_WRONG_READING]: 'assetPause.ground2',
  [PAUSE_GROUND_POSING]: 'assetPause.ground3',
};
const SIGNAL_KEY: Readonly<Record<number, CopyKey>> = {
  [PAUSE_SIGNAL_PRICES_DISAGREE]: 'assetPause.signal1',
  [PAUSE_SIGNAL_WITHDRAWALS_TOO_FAST]: 'assetPause.signal2',
};

/** Why the asset is paused: the standing pause's ground and its notice's
 *  state, then the open window's signal and end; empty for an asset that is
 *  not paused. */
export function assetPauseReason(p: AssetPause, copy: Pick<CopyAccess, 'text' | 'format'>): string {
  if (!p.paused) return '';
  const { text, format } = copy;
  const out: string[] = [];
  if (p.standing) {
    const groundKey = p.ground === null ? undefined : GROUND_KEY[p.ground];
    if (!p.stated || groundKey === undefined) out.push(text('assetPause.groundUnstated'));
    else out.push(text(groundKey), text(p.notice === null ? 'assetPause.noticeToFollow' : 'assetPause.noticePublished'));
  }
  if (p.window !== null) {
    const signalKey = SIGNAL_KEY[p.window.signal];
    out.push(text(signalKey ?? 'assetPause.signalUnstated'), format(p.standing ? 'assetPause.windowEndsStanding' : 'assetPause.windowEnds', { time: formatUtc(p.window.until) }));
  }
  return out.join(' ');
}
