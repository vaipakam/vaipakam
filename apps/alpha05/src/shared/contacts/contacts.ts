/**
 * #4811 — the reader's contacts: wallets they deal with, each with a
 * nickname, kept on this device only.
 *
 * The list lives in this browser's local storage and nowhere else: no
 * server copy, no sync, no upload, and no network call ever carries a
 * contact. That is the point of it: the platform holds no record of who
 * deals with whom. Moving the list to another device is the reader's own
 * step, by exporting it to a file and importing that file there. A read or
 * write the browser refuses (a private window, storage switched off) leaves
 * the list working for this visit only, and the page says so.
 *
 * A contact is a counterparty a private offer can name. The address guard's
 * rules apply (RB-ADDRESS-GUARD, `../address/lookalike.ts`): a broken
 * checksum is refused, and so is an address that shares the start and end of
 * a saved contact without being it, with no way past (address poisoning
 * works on exactly that likeness). A reused nickname is allowed but warned
 * about, since two contacts under one name invite a wrong pick.
 *
 * One list per device, not per wallet: the people a reader deals with do
 * not change with the wallet they connect.
 */
import { getAddress, isAddress } from 'viem';
import { useSyncExternalStore } from 'react';
import { looksAlike } from '../address/lookalike';
import { deviceStore, storedRows, type DeviceRecord, type ParsedRecord } from '../device/deviceStore';
import { NICKNAME_MAX } from '@vaipakam/wallet-lists';

type Hex = `0x${string}`;

export interface Contact {
  /** Checksummed. */
  address: Hex;
  /** The reader's own name for the wallet. */
  nickname: string;
  /** When it was saved here, in milliseconds. */
  savedAt: number;
}

/** Under the app's own prefix, so Settings lists it with the app's records
 *  and "Download the app's records" carries it (`dataRights.ts`). */
export const CONTACTS_KEY = 'alpha05.contacts.v1';
/** Longest nickname kept: the shared wallet-list rule's own limit, so a
 *  nickname a list may carry is always one a contact may keep. */
export { NICKNAME_MAX };
/** Most contacts kept: well above a working list, so a crafted import
 *  cannot fill the browser's storage. */
export const CONTACTS_MAX = 1000;
/** The export file's format name and version. */
export const EXPORT_FORMAT = 'vaipakam-contacts';
export const EXPORT_VERSION = 1;

function cleanNickname(x: unknown): string | null {
  if (typeof x !== 'string') return null;
  const t = x.replace(/\s+/g, ' ').trim();
  return t === '' || t.length > NICKNAME_MAX ? null : t;
}

function cleanAddress(x: unknown): Hex | null {
  if (typeof x !== 'string' || !isAddress(x, { strict: false })) return null;
  const hex = x.slice(2);
  const mixed = hex !== hex.toLowerCase() && hex !== hex.toUpperCase();
  const a = getAddress(x);
  if (mixed && a !== x) return null;
  return /^0x0{40}$/i.test(a) ? null : a;
}

/** A stored list read back: the well-formed rows, one per address (the
 *  first kept), with a malformed row, or one past the most kept, set aside
 *  as stored. Null when the text is not a list. */
export function parseContacts(raw: string): ParsedRecord<Contact[]> | null {
  const rows = storedRows(raw);
  if (rows === null) return null;
  const out: Contact[] = [];
  const aside: unknown[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const r = (row !== null && typeof row === 'object' ? row : {}) as Record<string, unknown>;
    const address = cleanAddress(r.address);
    const nickname = cleanNickname(r.nickname);
    if (!address || !nickname || typeof r.savedAt !== 'number' || !Number.isFinite(r.savedAt)) {
      aside.push(row);
      continue;
    }
    if (seen.has(address.toLowerCase())) continue;
    seen.add(address.toLowerCase());
    if (out.length >= CONTACTS_MAX) aside.push(row);
    else out.push({ address, nickname, savedAt: r.savedAt });
  }
  return { value: out, aside };
}

/** Why a new contact cannot be saved. */
export type ContactRefusal =
  | { code: 'empty' }
  | { code: 'invalid' }
  | { code: 'badChecksum' }
  | { code: 'zero' }
  | { code: 'self' }
  | { code: 'nickname' }
  | { code: 'saved'; as: Contact }
  | { code: 'lookalike'; of: Contact }
  | { code: 'full' };

/** What a new contact's form holds, checked: the contact to save and any
 *  warning, or why it cannot be saved. */
export type ContactCheck = { ok: true; contact: Omit<Contact, 'savedAt'>; sameNickname: Contact | null } | { ok: false; refusal: ContactRefusal };

/** Check a contact before it is saved: the address's shape and checksum,
 *  that it is not the reader's own wallet, not already saved and not a
 *  look-alike of a saved one, and the nickname. */
export function checkContact(addressText: string, nicknameText: string, list: readonly Contact[], own: Hex | null = null): ContactCheck {
  const t = addressText.trim();
  if (t === '') return { ok: false, refusal: { code: 'empty' } };
  if (!isAddress(t, { strict: false })) return { ok: false, refusal: { code: 'invalid' } };
  const address = cleanAddress(t);
  if (address === null) return { ok: false, refusal: { code: /^0x0{40}$/i.test(t) ? 'zero' : 'badChecksum' } };
  if (own !== null && own.toLowerCase() === address.toLowerCase()) return { ok: false, refusal: { code: 'self' } };
  const saved = list.find((c) => c.address.toLowerCase() === address.toLowerCase());
  if (saved) return { ok: false, refusal: { code: 'saved', as: saved } };
  const of = list.find((c) => looksAlike(c.address, address));
  if (of) return { ok: false, refusal: { code: 'lookalike', of } };
  const nickname = cleanNickname(nicknameText);
  if (nickname === null) return { ok: false, refusal: { code: 'nickname' } };
  if (list.length >= CONTACTS_MAX) return { ok: false, refusal: { code: 'full' } };
  const sameNickname = list.find((c) => c.nickname.toLowerCase() === nickname.toLowerCase()) ?? null;
  return { ok: true, contact: { address, nickname }, sameNickname };
}

/** The saved contact for an address, if any. */
export function contactFor(list: readonly Contact[], address: string | null | undefined): Contact | null {
  if (!address) return null;
  const a = address.toLowerCase();
  return list.find((c) => c.address.toLowerCase() === a) ?? null;
}

/** The export file's text: the format, its version and each contact's
 *  address and nickname. */
export function exportText(list: readonly Contact[]): string {
  return JSON.stringify(
    { format: EXPORT_FORMAT, version: EXPORT_VERSION, contacts: list.map((c) => ({ address: c.address, nickname: c.nickname })) },
    null,
    2,
  );
}

/** What an import file holds, checked against the list it would join:
 *  the contacts it adds, and each row it leaves out and why. A row for an
 *  address already saved is left out (the saved nickname stays), and so is a
 *  look-alike of a saved contact or of an earlier row. */
export interface ImportPreview {
  add: Omit<Contact, 'savedAt'>[];
  skipped: { row: number; reason: 'malformed' | 'saved' | 'lookalike' | 'self' | 'full'; address: Hex | null; as?: Contact | Omit<Contact, 'savedAt'> }[];
}

/** Read an import file. `null` when it is not a contacts file at all. */
export function previewImport(text: string, list: readonly Contact[], own: Hex | null = null): ImportPreview | null {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (body === null || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (b.format !== EXPORT_FORMAT || b.version !== EXPORT_VERSION || !Array.isArray(b.contacts)) return null;
  const add: ImportPreview['add'] = [];
  const skipped: ImportPreview['skipped'] = [];
  (b.contacts as unknown[]).forEach((raw, i) => {
    const row = i + 1;
    const r = (raw ?? {}) as Record<string, unknown>;
    const address = cleanAddress(r.address);
    const nickname = cleanNickname(r.nickname);
    if (address === null || nickname === null) return skipped.push({ row, reason: 'malformed', address });
    if (own !== null && own.toLowerCase() === address.toLowerCase()) return skipped.push({ row, reason: 'self', address });
    const known = [...list, ...add];
    const saved = known.find((c) => c.address.toLowerCase() === address.toLowerCase());
    if (saved) return skipped.push({ row, reason: 'saved', address, as: saved });
    const of = known.find((c) => looksAlike(c.address, address));
    if (of) return skipped.push({ row, reason: 'lookalike', address, as: of });
    if (list.length + add.length >= CONTACTS_MAX) return skipped.push({ row, reason: 'full', address });
    add.push({ address, nickname });
  });
  return { add, skipped };
}

// ── The store ──────────────────────────────────────────────────────────

/** The one device-store rule (`deviceStore.ts`): every change starts from
 *  the stored list, the first listener after none reads it again, a
 *  refused write is kept for this visit and stated, and a list that cannot
 *  be read is never written over. */
const store = deviceStore<Contact[]>({ key: CONTACTS_KEY, parse: parseContacts, serialize: (l, aside) => JSON.stringify([...l, ...aside]), empty: [] });

/** The list this tab shows. */
export function readContacts(): Contact[] {
  return store.read();
}

/** Whether the browser is keeping the list (false: this visit only). */
export function contactsStored(): boolean {
  return store.stored();
}

/** Whether the stored list can be read, and so changed, now. */
export function contactsReadable(): boolean {
  return store.readable();
}

/** Replace a list that cannot be read with an empty one. */
export function startNewContacts(): void {
  store.startNew();
}

/** Save the checked contacts (from the form or an import). False when
 *  nothing was saved because the stored list cannot be read. */
export function addContacts(rows: readonly Omit<Contact, 'savedAt'>[], now = Date.now()): boolean {
  if (rows.length === 0) return true;
  return store.change((list) => {
    const known = new Set(list.map((c) => c.address.toLowerCase()));
    const fresh = rows.filter((r) => !known.has(r.address.toLowerCase())).map((r) => ({ ...r, savedAt: now }));
    return [...list, ...fresh].slice(0, CONTACTS_MAX);
  });
}

/** Rename a contact. Returns false for a nickname that is not allowed. */
export function renameContact(address: Hex, nicknameText: string): boolean {
  const nickname = cleanNickname(nicknameText);
  if (nickname === null) return false;
  store.change((list) => list.map((c) => (c.address.toLowerCase() === address.toLowerCase() ? { ...c, nickname } : c)));
  return true;
}

/** Remove a contact. */
export function removeContact(address: Hex): void {
  store.change((list) => list.filter((c) => c.address.toLowerCase() !== address.toLowerCase()));
}

/** The list with whether it could be read and the rows set aside. */
export function useContactsRecord(): DeviceRecord<Contact[]> {
  return useSyncExternalStore(store.subscribe, store.record, () => EMPTY_RECORD);
}

/** Listen for changes (this tab's and other tabs'). */
export function subscribeContacts(l: () => void): () => void {
  return store.subscribe(l);
}

const EMPTY: Contact[] = [];
const EMPTY_RECORD: DeviceRecord<Contact[]> = { state: 'ok', value: EMPTY, aside: [] };

/** The reader's contacts, kept current with this tab's and other tabs'
 *  changes. */
export function useContacts(): Contact[] {
  return useSyncExternalStore(store.subscribe, store.read, () => EMPTY);
}

/** Test hook: forget this module's cached state. */
export function resetContactsForTest(): void {
  store.reset();
}
