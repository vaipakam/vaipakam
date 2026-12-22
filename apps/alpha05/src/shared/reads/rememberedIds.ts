/**
 * #4427 A2 — the loan and borrowing numbers this browser has shown a wallet,
 * kept so they can be read from the chain when the index cannot name them.
 *
 * Kept in local storage per kind, network, Diamond and wallet, under the
 * app's own prefix (so Settings lists them with the app's records and
 * erasing removes them). A remembered number only widens what is read: the
 * chain decides what each one shows. A browser that refuses storage keeps
 * nothing, and the page still works.
 */
type Hex = `0x${string}`;

/** What a remembered number names. */
export type RememberedKind = 'sold' | 'borrowing';

const PREFIX = 'alpha05.seen.v1';
/** The most numbers kept per list; the oldest drop out first. */
export const REMEMBER_MAX = 300;

export interface RememberScope {
  kind: RememberedKind;
  chainId: number;
  diamond: Hex;
  wallet: Hex;
}

export function rememberKey(s: RememberScope): string {
  return `${PREFIX}:${s.kind}:${s.chainId}:${s.diamond.toLowerCase()}:${s.wallet.toLowerCase()}`;
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** A stored list read back: decimal numbers above zero, in stored order
 *  (oldest first); anything else is dropped. */
export function parseRemembered(raw: string | null): bigint[] {
  if (raw === null) return [];
  let rows: unknown;
  try {
    rows = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const out: bigint[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (typeof r !== 'string' || !/^[1-9]\d{0,77}$/.test(r) || seen.has(r)) continue;
    seen.add(r);
    out.push(BigInt(r));
  }
  return out;
}

/** `kept` with `ids` added (a number already kept moves to the newest end),
 *  trimmed to `REMEMBER_MAX`. */
export function withRemembered(kept: readonly bigint[], ids: readonly bigint[]): bigint[] {
  const fresh = new Set(ids.map(String));
  const merged = [...kept.filter((k) => !fresh.has(k.toString())), ...[...fresh].map(BigInt)];
  return merged.slice(Math.max(0, merged.length - REMEMBER_MAX));
}

/** The numbers this browser remembers for the scope. */
export function recallIds(s: RememberScope, store: Storage | null = storage()): bigint[] {
  try {
    return parseRemembered(store?.getItem(rememberKey(s)) ?? null);
  } catch {
    return [];
  }
}

const listeners = new Set<() => void>();

/** Calls `onChange` whenever a remembered list changes, in this tab (a
 *  `rememberIds` write) or in another (the browser's storage event), so a
 *  reader during an outage picks up numbers remembered after it first read.
 *  Returns the unsubscribe. */
export function subscribeRemembered(onChange: () => void): () => void {
  listeners.add(onChange);
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key.startsWith(PREFIX)) onChange();
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(onChange);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

/** The scope's stored list as raw text (null when none or unreadable): a
 *  stable snapshot for `useSyncExternalStore`, parsed by the caller. */
export function rememberedRaw(s: RememberScope, store: Storage | null = storage()): string | null {
  try {
    return store?.getItem(rememberKey(s)) ?? null;
  } catch {
    return null;
  }
}

/** Adds `ids` to the scope's list; writes nothing when none is new. */
export function rememberIds(s: RememberScope, ids: readonly bigint[], store: Storage | null = storage()): void {
  if (store === null || ids.length === 0) return;
  try {
    const kept = parseRemembered(store.getItem(rememberKey(s)));
    const known = new Set(kept.map(String));
    if (ids.every((i) => known.has(i.toString()))) return;
    store.setItem(rememberKey(s), JSON.stringify(withRemembered(kept, ids).map(String)));
    for (const l of [...listeners]) l();
  } catch {
    // A browser that refuses storage remembers nothing; the page still works.
  }
}
