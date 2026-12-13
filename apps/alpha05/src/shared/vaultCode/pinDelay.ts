/**
 * #3281 — the owner's change delay over their vault's code version (the
 * vault's pin delay on the vault code registry), and the three things the
 * owner can do with it:
 * - `set`: ask for a new delay, signed by the vault's owner. A raise (or the
 *   same delay) takes effect in the transaction; a lowering waits the delay
 *   it lowers and then anyone may apply it.
 * - `withdraw`: drop a lowering still waiting, by signing the delay the
 *   vault has now.
 * - `apply`: apply a lowering whose wait has passed (anyone may).
 *
 * Switching protected mode on, a lock or a controller change cancels a
 * waiting lowering; protected mode also raises the delay itself. This module
 * holds the pure rules, the typed data the owner signs and the read-back the
 * finish card states. Nothing here sends.
 */
import type { Abi } from 'viem';
import { BEACON, type PendingDelay, type VaultCodeFacts } from './vaultCode';

type Hex = `0x${string}`;

export type DelayAction =
  /** Ask for a new delay, in seconds. */
  | { kind: 'set'; delay: number }
  /** Withdraw a waiting lowering (signs the delay the vault has now). */
  | { kind: 'withdraw' }
  /** Apply a lowering whose wait has passed. */
  | { kind: 'apply' };

/** What a new delay does compared with the delay the vault has now. */
export type DelayChange = 'raise' | 'same' | 'lower';

export function delayChange(current: number, next: number): DelayChange {
  return next > current ? 'raise' : next === current ? 'same' : 'lower';
}

/** The delay an action signs: the asked delay for `set`, the vault's own
 *  delay for `withdraw` (the registry withdraws a lowering when it is asked
 *  for the delay it already has); null for `apply`, or when unread. */
export function delaySigned(a: DelayAction, f: Pick<VaultCodeFacts, 'pinDelay'>): number | null {
  if (a.kind === 'set') return a.delay;
  if (a.kind === 'withdraw') return f.pinDelay;
  return null;
}

/** Whether the section offers a change, a withdrawal or an apply now. */
export function delayChoices(f: VaultCodeFacts, now: number): ('change' | 'withdraw' | 'apply')[] {
  if (f.beacon === null || f.vault === null || f.pinDelay === null || f.maxPinDelay === null || f.pendingDelay === undefined) return [];
  const out: ('change' | 'withdraw' | 'apply')[] = ['change'];
  if (f.pendingDelay !== null) {
    if (now >= f.pendingDelay.executableAt) out.unshift('apply');
    out.push('withdraw');
  }
  return out;
}

export type DelayRefusal =
  | { key: 'vaultCode.noRegistry' }
  | { key: 'vaultCode.noVault' }
  | { key: 'vaultCode.unread' }
  | { key: 'vaultCode.delayInvalid' }
  | { key: 'vaultCode.delayTooLong'; max: number }
  | { key: 'vaultCode.delaySame' }
  | { key: 'vaultCode.delayNoPending' }
  | { key: 'vaultCode.notDue'; at: number };

/** Why an action cannot be asked now; empty when nothing the page read
 *  refuses it. The protocol's dry run still decides at send. */
export function delayRefusals(a: DelayAction, f: VaultCodeFacts, now: number): DelayRefusal[] {
  if (f.beacon === null) return [{ key: 'vaultCode.noRegistry' }];
  if (f.vault === null) return [{ key: 'vaultCode.noVault' }];
  if (f.pinDelay === null || f.maxPinDelay === null || f.pendingDelay === undefined) return [{ key: 'vaultCode.unread' }];
  if (a.kind === 'apply') {
    if (f.pendingDelay === null) return [{ key: 'vaultCode.delayNoPending' }];
    return now < f.pendingDelay.executableAt ? [{ key: 'vaultCode.notDue', at: f.pendingDelay.executableAt }] : [];
  }
  if (a.kind === 'withdraw') return f.pendingDelay === null ? [{ key: 'vaultCode.delayNoPending' }] : [];
  if (!Number.isSafeInteger(a.delay) || a.delay < 0) return [{ key: 'vaultCode.delayInvalid' }];
  if (a.delay > f.maxPinDelay) return [{ key: 'vaultCode.delayTooLong', max: f.maxPinDelay }];
  // The same delay with nothing waiting would change nothing; with a lowering
  // waiting it withdraws it, which the section offers as its own choice.
  if (a.delay === f.pinDelay) return [{ key: 'vaultCode.delaySame' }];
  if (f.pendingDelay !== null && a.delay === f.pendingDelay.delay) return [{ key: 'vaultCode.delaySame' }];
  return [];
}

export const PIN_DELAY_TYPES = {
  PinDelay: [
    { name: 'vault', type: 'address' },
    { name: 'delay', type: 'uint256' },
    { name: 'nonce', type: 'uint256' },
    { name: 'expiry', type: 'uint64' },
  ],
} as const;

export interface DelayCall {
  address: Hex;
  abi: Abi;
  functionName: string;
  args: readonly unknown[];
}

/** The registry call that carries an action: `setPinDelay` with the owner's
 *  signature and the expiry it signed, or `executePinDelay`. Both go to the
 *  registry itself. */
export function delayCall(a: DelayAction, beacon: Hex, vault: Hex, delay: number | null, signature: Hex | null, expiry: bigint | null): DelayCall {
  if (a.kind === 'apply') return { address: beacon, abi: BEACON, functionName: 'executePinDelay', args: [vault] };
  if (delay === null || signature === null || expiry === null) throw new Error('a delay change needs its delay, expiry and signature');
  return { address: beacon, abi: BEACON, functionName: 'setPinDelay', args: [vault, BigInt(delay), expiry, signature] };
}

/** The vault's delay and waiting lowering, read at the receipt's block. */
export interface DelayAfter {
  delay: number;
  pending: PendingDelay | null;
}

/** What the finish card says the action did, from the registry's state at
 *  the receipt's block (the registry records a withdrawn lowering without an
 *  event, so the state, not the log, is the record). `after` null = unread. */
export type DelayOutcome =
  | { kind: 'set'; delay: number }
  | { kind: 'requested'; delay: number; executableAt: number }
  | { kind: 'withdrawn'; delay: number }
  | { kind: 'notDone' }
  | { kind: 'unknown' };

export function delayOutcome(a: DelayAction, before: VaultCodeFacts, after: DelayAfter | null): DelayOutcome {
  if (after === null || before.pinDelay === null) return { kind: 'unknown' };
  if (a.kind === 'apply') {
    const want = before.pendingDelay?.delay;
    return want !== undefined && after.delay === want && after.pending === null ? { kind: 'set', delay: want } : { kind: 'notDone' };
  }
  if (a.kind === 'withdraw') return after.pending === null && after.delay === before.pinDelay ? { kind: 'withdrawn', delay: after.delay } : { kind: 'notDone' };
  if (delayChange(before.pinDelay, a.delay) === 'lower') {
    return after.pending !== null && after.pending.delay === a.delay ? { kind: 'requested', delay: a.delay, executableAt: after.pending.executableAt } : { kind: 'notDone' };
  }
  return after.delay === a.delay && after.pending === null ? { kind: 'set', delay: a.delay } : { kind: 'notDone' };
}

/** Whole hours from a typed value, or null when it is not a whole number of
 *  hours of zero or more. */
export function hoursToSeconds(input: string): number | null {
  const t = input.trim();
  if (!/^\d+$/.test(t)) return null;
  const h = Number(t);
  return Number.isSafeInteger(h * 3600) ? h * 3600 : null;
}
