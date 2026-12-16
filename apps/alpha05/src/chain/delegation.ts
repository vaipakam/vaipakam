/**
 * #3434 — what a key wallet's code says about an EIP-7702 delegation, and
 * which delegate its owner confirmed in this browser. A delegation
 * designator is `0xef0100` and the delegate's 20-byte address; the wallet
 * then runs the delegate's code for every call made to it. The refusal the
 * app raises, and its read through the app's clients, are in
 * `shared/tx/delegation.ts`; the passkey account's co-signer is checked
 * with the same rule in `chain/passkey/provider.ts`.
 */
import { getAddress } from 'viem';
import { walletProviderDelegator } from './knownDelegators';

type Hex = `0x${string}`;

/** The delegate an account's code names, or null when the code is not a
 *  delegation designator (no code, or a contract's code). */
export function delegateFromCode(code: Hex | undefined): Hex | null {
  if (code === undefined) return null;
  const c = code.toLowerCase();
  if (c.length !== 2 + 2 * 23 || !c.startsWith('0xef0100')) return null;
  return getAddress(`0x${c.slice(8)}`);
}

/** Where a confirmed delegate is kept (the `alpha05.` prefix puts it under
 *  the data-rights erasure). */
export const DELEGATION_KEY_PREFIX = 'alpha05.delegation.known';

export function delegationKey(chainId: number, account: Hex): string {
  return `${DELEGATION_KEY_PREFIX}:${chainId}:${account.toLowerCase()}`;
}

export interface DelegationStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function browserStore(): DelegationStore | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** The delegate the owner confirmed for this wallet on this network, or null. */
export function confirmedDelegate(chainId: number, account: Hex, store: DelegationStore | null = browserStore()): Hex | null {
  try {
    const v = store?.getItem(delegationKey(chainId, account)) ?? null;
    return v !== null && /^0x[0-9a-fA-F]{40}$/.test(v) ? getAddress(v) : null;
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();

/** Calls `fn` whenever a delegate is confirmed; returns the unsubscribe. */
export function onDelegationConfirmed(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Records that the owner set this delegation themselves. Throws when the
 *  browser keeps nothing, so the confirmation is never shown as taken. */
export function confirmDelegate(chainId: number, account: Hex, delegate: Hex, store: DelegationStore | null = browserStore()): void {
  if (!store) throw new Error('This browser keeps no settings for this site, so the confirmation could not be kept.');
  store.setItem(delegationKey(chainId, account), delegate.toLowerCase());
  for (const fn of listeners) fn();
}

/** What the wallet's code says about a delegation now. `unread`: the code
 *  could not be read, so nothing is known either way. `wallet`: the
 *  delegate is the wallet provider's own smart account on this network
 *  (`knownDelegators.ts`): it is named calmly, but it is still a delegation,
 *  so it is confirmed once per wallet, network and delegate like any other
 *  before the app signs (`confirmed`). */
export type DelegationState =
  | { kind: 'none' }
  | { kind: 'wallet'; delegate: Hex; provider: string; confirmed: boolean }
  | { kind: 'confirmed'; delegate: Hex }
  | { kind: 'unknown'; delegate: Hex; confirmed: Hex | null }
  | { kind: 'unread' };

export function delegationState(code: Hex | undefined, confirmed: Hex | null, chainId: number): DelegationState {
  const delegate = delegateFromCode(code);
  if (delegate === null) return { kind: 'none' };
  const same = confirmed !== null && confirmed.toLowerCase() === delegate.toLowerCase();
  const provider = walletProviderDelegator(chainId, delegate);
  if (provider !== null) return { kind: 'wallet', delegate, provider, confirmed: same };
  if (same) return { kind: 'confirmed', delegate };
  return { kind: 'unknown', delegate, confirmed };
}

/** Whether this state stops every signature and send: a delegate not
 *  confirmed here, a wallet provider's own included. One rule for the
 *  wallet guard and the passkey co-signer. */
export function blocksSigning(s: DelegationState): s is Extract<DelegationState, { kind: 'unknown' | 'wallet' }> {
  return s.kind === 'unknown' || (s.kind === 'wallet' && !s.confirmed);
}

type ReadListener = (chainId: number, account: Hex, state: DelegationState) => void;
const readListeners = new Set<ReadListener>();

/** Calls `fn` with every delegation read, wherever it was made (the wallet
 *  notice's own refresh, or the check before a signature); returns the
 *  unsubscribe. So the notice shows the latest read, and a check that could
 *  not read the code is stated as it happens, not at the next refresh. */
export function onDelegationRead(fn: ReadListener): () => void {
  readListeners.add(fn);
  return () => readListeners.delete(fn);
}

/** The one read of a wallet's delegation. Every result is published to
 *  `onDelegationRead`; a code that could not be read is `unread`. */
export async function readDelegation(
  getCode: (a: { address: Hex }) => Promise<Hex | undefined>,
  chainId: number,
  account: Hex,
  store: DelegationStore | null = browserStore(),
): Promise<DelegationState> {
  let state: DelegationState;
  try {
    const code = await getCode({ address: account });
    state = delegationState(code, confirmedDelegate(chainId, account, store), chainId);
  } catch {
    state = { kind: 'unread' };
  }
  for (const fn of readListeners) fn(chainId, account, state);
  return state;
}
