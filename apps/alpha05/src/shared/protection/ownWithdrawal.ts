/**
 * Where the account's OWN withdrawal goes: the one rule behind every step
 * that takes money out of the account's vault to a wallet (the vault's
 * Withdraw, an Auto-lend take-back, free money in Claim everything). They all
 * run the protocol's one Withdraw (`LibVaultWithdraw.withdraw`), so they all
 * read this one answer:
 *
 * - a protected account's withdrawal is queued, for the later of its own
 *   delay and the platform's withdrawal limit's wait, also while the
 *   platform is paused (VLT-502: the wait moves nothing); a locked account's
 *   is kept in the vault or refused, as each step says, also while an escape
 *   route is open (VLT-422);
 * - without protected mode it is paid at once, unless the platform's
 *   withdrawal limit makes it wait: then the WHOLE amount waits in the same
 *   payout queue, and none of it is paid first;
 * - while a pause's escape route is open (VLT-091) the limit never makes a
 *   withdrawal wait, and a recovery address in force is paid at once in place
 *   of the wallet, whether protected mode is on or off. Without one, an
 *   account without protected mode is paid its own wallet at once, and a
 *   protected one's withdrawal waits its own delay in the queue.
 */
import type { Abi, PublicClient } from 'viem';
import { OutflowLimitViewFacetABI } from '@vaipakam/contracts/abis';
import { answerOrNull } from '../reads/answer';
import { payoutRoute, type PayoutRoute, type Protection } from './payout';
import { readRecovery, readVaultOf } from './recoveryState';

type Hex = `0x${string}`;

const LIMIT = OutflowLimitViewFacetABI as Abi;

/** The platform's withdrawal limit, asked about one withdrawal. */
export interface WithdrawLimit {
  /** Whether it makes this withdrawal wait; null when that is not known
   *  (several withdrawals in one transaction count together). */
  waits: boolean | null;
  /** How long a withdrawal it holds waits. */
  delaySeconds: number;
  /** The most of this asset, up to the amount asked, it would let out at
   *  once now; null when not read (an NFT, or no single amount). */
  payableNow: bigint | null;
}

/** What decides the route beyond protected mode. */
export interface WithdrawExit {
  /** Null when unread. */
  limit: WithdrawLimit | null;
  /** Whether a pause's escape route is open now; null when unread. */
  escaping: boolean | null;
  /** The recovery address in force; null for none, 'unread' when unread. */
  recovery: Hex | null | 'unread';
}

/** Whether a withdrawal now runs through the escape; null when not known. */
export function escapingNow(p: { paused: boolean | null; escapeOpen: boolean | null }): boolean | null {
  if (p.paused === null) return null;
  return p.paused ? p.escapeOpen : false;
}

/** The limit asked about a withdrawal to the account's own wallet, the only
 *  payee such a withdrawal names outside an escape. */
export async function readWithdrawLimit(c: PublicClient, diamond: Hex, account: Hex, kind: number, asset: Hex, amount: bigint, blockNumber: bigint): Promise<WithdrawLimit | null> {
  const read = <T>(functionName: string, args: readonly unknown[]) => answerOrNull(c.readContract({ address: diamond, abi: LIMIT, functionName, args, blockNumber }) as Promise<T>);
  const [verdict, delaySeconds, payableNow] = await Promise.all([
    read<readonly [number, bigint, bigint]>('wouldWait', [account, kind, asset, amount, account]),
    readLimitDelay(c, diamond, account, blockNumber),
    kind === 0 ? read<bigint>('payableNow', [account, asset, amount]) : null,
  ]);
  if (verdict === null || delaySeconds === null) return null;
  const waits = Number(verdict[0]) !== 0;
  return { waits, delaySeconds: waits ? Number(verdict[2]) : delaySeconds, payableNow };
}

/** How long a withdrawal the platform's limit holds waits; null unread. */
export async function readLimitDelay(c: PublicClient, diamond: Hex, account: Hex, blockNumber: bigint): Promise<number | null> {
  const w = await answerOrNull(c.readContract({ address: diamond, abi: LIMIT, functionName: 'withdrawWindow', args: [account], blockNumber }) as Promise<readonly [bigint, bigint, bigint, bigint]>);
  return w === null ? null : Number(w[3]);
}

/** Everything the route needs beyond protected mode, for one withdrawal. The
 *  recovery address matters only while the escape route is open, so it is
 *  read only then; the limit is not asked then, because it never makes an
 *  escape wait, nor without an `ask` (a notice about no one withdrawal). */
export async function readWithdrawExit(
  c: PublicClient,
  diamond: Hex,
  account: Hex,
  ask: { kind: number; asset: Hex; amount: bigint } | null,
  pause: { paused: boolean | null; escapeOpen: boolean | null },
  blockNumber: bigint,
): Promise<WithdrawExit> {
  const escaping = escapingNow(pause);
  if (escaping === true) {
    const recovery = await answerOrNull(
      readVaultOf(c, diamond, account, blockNumber).then(async (vault) => ({ inForce: /^0x0{40}$/i.test(vault) ? null : (await readRecovery(c, vault, blockNumber)).inForce })),
    );
    return { limit: ESCAPE_LIMIT, escaping, recovery: recovery === null ? 'unread' : recovery.inForce };
  }
  if (ask === null) return { limit: null, escaping, recovery: null };
  return { limit: await readWithdrawLimit(c, diamond, account, ask.kind, ask.asset, ask.amount, blockNumber), escaping, recovery: null };
}

/** The limit as an open escape route sees it: never a wait. */
const ESCAPE_LIMIT: WithdrawLimit = { waits: false, delaySeconds: 0, payableNow: null };

/** The recovery address the escape pays right now, or null. */
export function escapeRecovery(x: WithdrawExit): Hex | null {
  return x.escaping === true && x.recovery !== null && x.recovery !== 'unread' ? x.recovery : null;
}

/** Who the withdrawal must name as paid: the recovery address the escape
 *  pays, else the account's own wallet. The protocol refuses another
 *  (`RecoveryAddressDiffers`), so an address that came into force after the
 *  review is never paid unseen. */
export function withdrawPayee(x: WithdrawExit | null, account: Hex): Hex {
  return (x === null ? null : escapeRecovery(x)) ?? account;
}

export function ownWithdrawRoute(protection: Protection | null, account: Hex, x: WithdrawExit): PayoutRoute {
  if (protection?.locked === true) return 'held';
  if (x.escaping === true) {
    if (x.recovery === 'unread') return 'unknown';
    if (x.recovery !== null) return 'recovery';
    return payoutRoute(protection, account, account);
  }
  const route = payoutRoute(protection, account, account);
  if (route !== 'wallet') return route;
  if (x.limit === null || x.limit.waits === null) return 'unknown';
  return x.limit.waits ? 'limited' : 'wallet';
}

/** How much the limit would let out at once now, in words, for a withdrawal
 *  it holds; null when it was not read. */
export function limitAtOnce(x: WithdrawExit | null, words: (amount: bigint) => string): string | null {
  const v = x?.limit?.payableNow ?? null;
  return v === null ? null : words(v);
}

/** How long a queued withdrawal waits: the later of the account's own delay
 *  and the limit's, where the limit is known to hold it. */
export function queueWait(protection: Protection | null, limit: WithdrawLimit | null | undefined): number {
  const own = protection?.delaySeconds ?? 0;
  return limit?.waits === true ? Math.max(own, limit.delaySeconds) : own;
}
