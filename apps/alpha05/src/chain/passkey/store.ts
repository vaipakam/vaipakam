/**
 * #4203 — what this device remembers about its passkey account: which
 * passkey, and what the account was built from. A convenience only. Nothing
 * here is trusted: every connection and every network re-checks the account
 * on the chain (`checkAccount`, C3), and a device that forgot it finds the
 * account again from the passkey (C8). Nothing is kept on Vaipakam's
 * servers.
 */
import type { Hex } from 'viem';
import type { AccountPlan } from './safeSetup';

type Address = `0x${string}`;

export interface PasskeyAccountRecord {
  account: Address;
  credentialId: string;
  x: string;
  y: string;
  salt: string;
  second: Address | null;
}

const KEY = 'vaipakam.passkey.v1';

export function planOf(r: PasskeyAccountRecord): AccountPlan {
  return { key: { x: BigInt(r.x), y: BigInt(r.y) }, salt: BigInt(r.salt), second: r.second };
}

export function recordOf(account: Address, credentialId: string, plan: AccountPlan): PasskeyAccountRecord {
  return { account, credentialId, x: plan.key.x.toString(), y: plan.key.y.toString(), salt: plan.salt.toString(), second: plan.second };
}

function isRecord(v: unknown): v is PasskeyAccountRecord {
  const r = v as Partial<PasskeyAccountRecord> | null;
  const hex = (s: unknown): s is Hex => typeof s === 'string' && /^0x[0-9a-fA-F]{40}$/.test(s);
  const num = (s: unknown) => typeof s === 'string' && /^[0-9]+$/.test(s);
  return !!r && hex(r.account) && typeof r.credentialId === 'string' && num(r.x) && num(r.y) && num(r.salt) && (r.second === null || hex(r.second));
}

export function readRecord(storage: Pick<Storage, 'getItem'> | null = safeStorage()): PasskeyAccountRecord | null {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return null;
    const v: unknown = JSON.parse(raw);
    return isRecord(v) ? v : null;
  } catch {
    return null;
  }
}

export function writeRecord(r: PasskeyAccountRecord | null, storage: Pick<Storage, 'setItem' | 'removeItem'> | null = safeStorage()): void {
  try {
    if (r === null) storage?.removeItem(KEY);
    else storage?.setItem(KEY, JSON.stringify(r));
  } catch {
    // A browser that refuses storage still works; the account is found again
    // from the passkey next time.
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}
