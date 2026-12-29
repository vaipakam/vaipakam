import { useSyncExternalStore } from 'react';
import { looksAlike } from '../address/lookalike';
import { contactFor, CONTACTS_MAX, type Contact } from './contacts';
import { deviceStore, storedRows, type DeviceRecord, type ParsedRecord } from '../device/deviceStore';
import { readSignedList, WIRE_VERSION, type SharedList, type SignedList, type ListWallet } from '@vaipakam/wallet-lists';
export * from '@vaipakam/wallet-lists';

type Hex = `0x${string}`;
/** Stored under the app's prefix, so Settings lists it with the app's
 *  records and its download carries it (`dataRights.ts`). */
export const SHARED_LISTS_KEY = 'alpha05.sharedLists.v1';

/** What importing does with one wallet of the list. */
export type WalletPlan = { kind: 'add' } | { kind: 'kept'; as: Contact } | { kind: 'lookalike'; of: Contact } | { kind: 'self' } | { kind: 'full' };

/** Each wallet's plan against the reader's contacts: a saved one keeps the
 *  reader's name, a look-alike of a contact and the reader's own wallet are
 *  left out, and the rest are added while there is room. */
export function walletPlans(wallets: readonly ListWallet[], contacts: readonly Contact[], own: Hex | null): WalletPlan[] {
  let room = CONTACTS_MAX - contacts.length;
  return wallets.map((w) => {
    if (own !== null && own.toLowerCase() === w.wallet.toLowerCase()) return { kind: 'self' };
    const as = contactFor(contacts, w.wallet);
    if (as) return { kind: 'kept', as };
    const of = contacts.find((c) => looksAlike(c.address, w.wallet));
    if (of) return { kind: 'lookalike', of };
    if (room <= 0) return { kind: 'full' };
    room -= 1;
    return { kind: 'add' };
  });
}

// ── Lists kept on this device ──────────────────────────────────────────

/**
 * The wallets the list editor offers: the reader's contacts (never the
 * reader's own wallet), and, when changing a list, every wallet already on
 * it that is no longer a contact, under the nickname the list carries. So a
 * wallet leaves a list only when the reader unticks it, never because its
 * contact was removed meanwhile. A contact's current nickname wins over the
 * one the list carries.
 */
export function listEditChoices(contacts: readonly Contact[], base: SharedList | null, own: Hex | null): ListWallet[] {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const notOwn = (a: string) => own === null || !same(a, own);
  const fromContacts = contacts.filter((c) => notOwn(c.address)).map((c) => ({ wallet: c.address, nickname: c.nickname }));
  const kept = (base?.wallets ?? []).filter((w) => notOwn(w.wallet) && !fromContacts.some((c) => same(c.wallet, w.wallet)));
  return [...fromContacts, ...kept.map((w) => ({ wallet: w.wallet, nickname: w.nickname }))];
}

export interface KeptList extends SignedList {
  /** When it was saved here, in milliseconds. */
  savedAt: number;
}

const sameList = (a: SharedList, b: SharedList) => a.owner.toLowerCase() === b.owner.toLowerCase() && a.listId.toLowerCase() === b.listId.toLowerCase();

/** How an incoming list stands against the lists kept here. Another owner's
 *  list with the same id is a different list, so it is `new`. */
export type ListStanding =
  | { kind: 'new' }
  | { kind: 'newer'; kept: KeptList; added: ListWallet[]; removed: ListWallet[] }
  | { kind: 'same'; kept: KeptList }
  | { kind: 'stale'; kept: KeptList };

export function listStanding(incoming: SharedList, kept: readonly KeptList[]): ListStanding {
  const k = kept.find((x) => sameList(x.list, incoming));
  if (!k) return { kind: 'new' };
  if (incoming.version < k.list.version) return { kind: 'stale', kept: k };
  if (incoming.version === k.list.version) return { kind: 'same', kept: k };
  const before = new Set(k.list.wallets.map((w) => w.wallet.toLowerCase()));
  const after = new Set(incoming.wallets.map((w) => w.wallet.toLowerCase()));
  return {
    kind: 'newer',
    kept: k,
    added: incoming.wallets.filter((w) => !before.has(w.wallet.toLowerCase())),
    removed: k.list.wallets.filter((w) => !after.has(w.wallet.toLowerCase())),
  };
}

/** Kept lists read back: each row re-read through the wire rules, one per
 *  owner and id (the first kept), with a row that does not pass set aside as
 *  stored. Signatures were checked when saved. Null when the text is not a
 *  list of rows. */
export function parseKeptLists(raw: string): ParsedRecord<KeptList[]> | null {
  const rows = storedRows(raw);
  if (rows === null) return null;
  const out: KeptList[] = [];
  const aside: unknown[] = [];
  for (const row of rows) {
    const r = (row !== null && typeof row === 'object' ? row : {}) as Record<string, unknown>;
    const s = readSignedList({ ...r, v: WIRE_VERSION });
    if (typeof r.savedAt !== 'number' || 'problem' in s) {
      aside.push(row);
      continue;
    }
    if (out.some((k) => sameList(k.list, s.list))) continue;
    out.push({ ...s, savedAt: r.savedAt });
  }
  return { value: out, aside };
}

/** The one device-store rule (`deviceStore.ts`): every change starts from
 *  the stored lists, so a stale or equal version is refused against what is
 *  stored now, not against a copy another tab has since moved past; the
 *  first listener after none reads them again; a refused write is kept for
 *  this visit and stated (`keptListsStored`); lists that cannot be read are
 *  never written over. */
const store = deviceStore<KeptList[]>({
  key: SHARED_LISTS_KEY,
  parse: parseKeptLists,
  serialize: (next, aside) => JSON.stringify([...next.map(({ list, signature, savedAt }) => ({ list, signature, savedAt })), ...aside]),
  empty: [],
});

export function readKeptLists(): KeptList[] {
  return store.read();
}

/** Whether the browser is keeping the lists (false: this visit only). */
export function keptListsStored(): boolean {
  return store.stored();
}

/** Whether the stored lists can be read, and so changed, now. */
export function keptListsReadable(): boolean {
  return store.readable();
}

/** Replace lists that cannot be read with none. */
export function startNewKeptLists(): void {
  store.startNew();
}

/**
 * Keep a list whose signature was checked: a new one is added, a newer
 * version of a kept one replaces it. Refuses (returns false) a stale or
 * equal version, so a replay of an old link cannot roll a list back, and any
 * list while the stored ones cannot be read.
 */
export function keepList(s: SignedList, now = Date.now()): boolean {
  return store.change((kept) => {
    const st = listStanding(s.list, kept);
    if (st.kind === 'stale' || st.kind === 'same') return null;
    const row: KeptList = { list: s.list, signature: s.signature, savedAt: now };
    return st.kind === 'new' ? [...kept, row] : kept.map((k) => (k === st.kept ? row : k));
  });
}

/** Forget a kept list on this device (its wallets stay in the contacts). */
export function forgetList(owner: Hex, listId: Hex): void {
  store.change((kept) => kept.filter((k) => !(k.list.owner.toLowerCase() === owner.toLowerCase() && k.list.listId.toLowerCase() === listId.toLowerCase())));
}

export function subscribeKeptLists(l: () => void): () => void {
  return store.subscribe(l);
}

const EMPTY: KeptList[] = [];
const EMPTY_RECORD: DeviceRecord<KeptList[]> = { state: 'ok', value: EMPTY, aside: [] };

/** The kept lists with whether they could be read and the rows set aside. */
export function useKeptListsRecord(): DeviceRecord<KeptList[]> {
  return useSyncExternalStore(store.subscribe, store.record, () => EMPTY_RECORD);
}

export function useKeptLists(): KeptList[] {
  return useSyncExternalStore(store.subscribe, store.read, () => EMPTY);
}

/** Test hook. */
export function resetKeptListsForTest(): void {
  store.reset();
}
