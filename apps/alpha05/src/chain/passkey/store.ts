/**
 * #4203 — what this device remembers about its passkey account: which
 * passkey, and what the account was built from. A convenience only. Nothing
 * here is trusted: every connection and every network re-checks the account
 * on the chain (`checkAccount`, C3), and a device that forgot it finds the
 * account again from the passkey (C8). Nothing is kept on Vaipakam's
 * servers.
 */
import type { Hex } from 'viem';
import type { AccountPlan, AddedOwner } from './safeSetup';

type Address = `0x${string}`;

export interface PasskeyAccountRecord {
  account: Address;
  credentialId: string;
  x: string;
  y: string;
  salt: string;
  second: Address | null;
  /** The network the account was created or found on, so a reconnect checks
   *  it there first instead of on the app's default network. */
  chainId?: number;
  /** #4217: an ordinary wallet added as an owner, per network (keyed by the
   *  chain id), as read back from that chain after the change. */
  added?: Record<string, { owner: Address; threshold: '1' | '2' }>;
}

/** The owner this device recorded adding on `chainId`, or null. */
export function addedOn(r: PasskeyAccountRecord, chainId: number): AddedOwner | null {
  const a = r.added?.[String(chainId)];
  return a === undefined ? null : { owner: a.owner, threshold: a.threshold === '2' ? 2n : 1n };
}

/** `r` with `added` recorded for `chainId`. */
export function withAdded(r: PasskeyAccountRecord, chainId: number, added: AddedOwner): PasskeyAccountRecord {
  return { ...r, added: { ...(r.added ?? {}), [String(chainId)]: { owner: added.owner, threshold: added.threshold === 2n ? '2' : '1' } } };
}

const KEY = 'vaipakam.passkey.v1';

export function planOf(r: PasskeyAccountRecord): AccountPlan {
  return { key: { x: BigInt(r.x), y: BigInt(r.y) }, salt: BigInt(r.salt), second: r.second };
}

export function recordOf(account: Address, credentialId: string, plan: AccountPlan, chainId?: number): PasskeyAccountRecord {
  const r: PasskeyAccountRecord = { account, credentialId, x: plan.key.x.toString(), y: plan.key.y.toString(), salt: plan.salt.toString(), second: plan.second };
  if (chainId !== undefined) r.chainId = chainId;
  return r;
}

function isAdded(v: unknown): boolean {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  return Object.entries(v as Record<string, unknown>).every(([k, a]) => {
    const e = a as { owner?: unknown; threshold?: unknown } | null;
    return /^[0-9]+$/.test(k) && !!e && typeof e.owner === 'string' && /^0x[0-9a-fA-F]{40}$/.test(e.owner) && (e.threshold === '1' || e.threshold === '2');
  });
}

function isRecord(v: unknown): v is PasskeyAccountRecord {
  const r = v as Partial<PasskeyAccountRecord> | null;
  const hex = (s: unknown): s is Hex => typeof s === 'string' && /^0x[0-9a-fA-F]{40}$/.test(s);
  const num = (s: unknown) => typeof s === 'string' && /^[0-9]+$/.test(s);
  return !!r && hex(r.account) && typeof r.credentialId === 'string' && num(r.x) && num(r.y) && num(r.salt) && (r.second === null || hex(r.second)) && (r.chainId === undefined || Number.isSafeInteger(r.chainId)) && (r.added === undefined || isAdded(r.added));
}

/**
 * The record this tab last wrote. The connector reads the record straight
 * after setup writes it, so a browser that refuses the write (storage
 * disabled, quota full) must not leave it reading nothing, or an older record
 * for another account: this copy is what the tab hands over, and storage only
 * carries it to the next visit.
 */
let held: { value: PasskeyAccountRecord | null } | null = null;

export function readRecord(storage?: Pick<Storage, 'getItem'> | null): PasskeyAccountRecord | null {
  if (storage === undefined && held !== null) return held.value;
  try {
    const raw = (storage === undefined ? safeStorage() : storage)?.getItem(KEY);
    if (!raw) return null;
    const v: unknown = JSON.parse(raw);
    return isRecord(v) ? v : null;
  } catch {
    return null;
  }
}

/** Writes the record; returns whether storage kept it for the next visit. */
export function writeRecord(r: PasskeyAccountRecord | null, storage?: Pick<Storage, 'setItem' | 'removeItem'> | null): boolean {
  if (storage === undefined) held = { value: r };
  const target = storage === undefined ? safeStorage() : storage;
  try {
    if (target === null) return false;
    if (r === null) target.removeItem(KEY);
    else target.setItem(KEY, JSON.stringify(r));
    return true;
  } catch {
    // Refused: this tab still uses the record above; the next visit finds
    // the account again from the passkey.
    return false;
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

const PENDING_KEY = 'vaipakam.passkey.pending.v1';

/**
 * An account set up on this device but not created yet: its passkey exists
 * and its address has been shown for funding. Kept apart from the account
 * record, so it is never taken for a verified account; it lets setup resume
 * the same address after a reload, and is cleared once the account is
 * created and checked.
 */
export function readPending(storage: Pick<Storage, 'getItem'> | null = safeStorage()): PasskeyAccountRecord | null {
  try {
    const v: unknown = JSON.parse(storage?.getItem(PENDING_KEY) ?? 'null');
    return isRecord(v) ? v : null;
  } catch {
    return null;
  }
}

export function writePending(r: PasskeyAccountRecord | null, storage: Pick<Storage, 'setItem' | 'removeItem'> | null = safeStorage()): void {
  try {
    if (r === null) storage?.removeItem(PENDING_KEY);
    else storage?.setItem(PENDING_KEY, JSON.stringify(r));
  } catch {
    // Storage refused: setup still works in this tab, and says nothing is kept.
  }
}
