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
/** Longest nickname kept. */
export const NICKNAME_MAX = 40;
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

/** A stored list read back, keeping only well-formed rows, one per
 *  address (the first kept). */
export function parseContacts(raw: string | null): Contact[] {
  if (raw === null) return [];
  let rows: unknown;
  try {
    rows = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const out: Contact[] = [];
  const seen = new Set<string>();
  for (const r of rows as Record<string, unknown>[]) {
    if (r === null || typeof r !== 'object') continue;
    const address = cleanAddress(r.address);
    const nickname = cleanNickname(r.nickname);
    if (!address || !nickname || typeof r.savedAt !== 'number' || !Number.isFinite(r.savedAt)) continue;
    if (seen.has(address.toLowerCase())) continue;
    seen.add(address.toLowerCase());
    out.push({ address, nickname, savedAt: r.savedAt });
    if (out.length >= CONTACTS_MAX) break;
  }
  return out;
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

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();
let snapshot: Contact[] | null = null;
/** The list as this visit holds it when the browser refused the last write:
 *  then it is the only copy, and every later change tries to store it again. */
let visitOnly: Contact[] | null = null;

function load(): Contact[] {
  try {
    return parseContacts(storage()?.getItem(CONTACTS_KEY) ?? null);
  } catch {
    return [];
  }
}

function emit(): void {
  listeners.forEach((l) => l());
}

/** The list this tab shows. */
export function readContacts(): Contact[] {
  if (snapshot === null) snapshot = visitOnly ?? load();
  return snapshot;
}

/** The list as it stands now, read again from storage: every change starts
 *  from this, never from the shown copy, so a copy that went stale while no
 *  page was listening (another tab changed the list) cannot overwrite that
 *  tab's change. A list this visit holds alone is the only copy. */
function current(): Contact[] {
  return visitOnly ?? load();
}

/** Whether the browser is keeping the list (false: this visit only). */
export function contactsStored(): boolean {
  return visitOnly === null;
}

function write(next: Contact[]): void {
  try {
    const s = storage();
    if (s === null) throw new Error('no storage');
    s.setItem(CONTACTS_KEY, JSON.stringify(next));
    visitOnly = null;
  } catch {
    visitOnly = next;
  }
  snapshot = next;
  emit();
}

/** Save the checked contacts (from the form or an import). */
export function addContacts(rows: readonly Omit<Contact, 'savedAt'>[], now = Date.now()): void {
  if (rows.length === 0) return;
  const list = current();
  const known = new Set(list.map((c) => c.address.toLowerCase()));
  const fresh = rows.filter((r) => !known.has(r.address.toLowerCase())).map((r) => ({ ...r, savedAt: now }));
  write([...list, ...fresh].slice(0, CONTACTS_MAX));
}

/** Rename a contact. Returns false for a nickname that is not allowed. */
export function renameContact(address: Hex, nicknameText: string): boolean {
  const nickname = cleanNickname(nicknameText);
  if (nickname === null) return false;
  write(current().map((c) => (c.address.toLowerCase() === address.toLowerCase() ? { ...c, nickname } : c)));
  return true;
}

/** Remove a contact. */
export function removeContact(address: Hex): void {
  write(current().filter((c) => c.address.toLowerCase() !== address.toLowerCase()));
}

/** Another tab changed the list: read it again. A list this visit holds
 *  alone is kept. */
function onStorage(e: StorageEvent): void {
  if (e.key !== null && e.key !== CONTACTS_KEY) return;
  if (visitOnly !== null) return;
  snapshot = null;
  emit();
}

/** Listen for changes. The first listener after none read the list again:
 *  while nothing listened, another tab's change went unheard. */
export function subscribeContacts(l: () => void): () => void {
  if (listeners.size === 0) {
    if (visitOnly === null) snapshot = null;
    if (typeof window?.addEventListener === 'function') window.addEventListener('storage', onStorage);
  }
  listeners.add(l);
  return () => {
    listeners.delete(l);
    if (listeners.size === 0 && typeof window?.removeEventListener === 'function') window.removeEventListener('storage', onStorage);
  };
}

const EMPTY: Contact[] = [];

/** The reader's contacts, kept current with this tab's and other tabs'
 *  changes. */
export function useContacts(): Contact[] {
  return useSyncExternalStore(subscribeContacts, readContacts, () => EMPTY);
}

/** Test hook: forget this module's cached state. */
export function resetContactsForTest(): void {
  snapshot = null;
  visitOnly = null;
}
