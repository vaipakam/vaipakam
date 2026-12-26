/**
 * #3415 — the reader's saved addresses on one network, for one wallet
 * (RB-ADDRESS-GUARD). An address that may receive payouts is chosen from
 * here, never typed into the payout form itself. Two kinds join the book:
 *
 *  - a wallet the reader proved they control, by a signature from it
 *    (`proof.ts`);
 *  - an exchange deposit address, which cannot sign: saved unverified, under
 *    the exchange's name, which every later confirmation shows.
 *
 * Kept in this browser's local storage, so another browser or device has
 * its own book; the page says so. A read or write the browser refuses (a
 * private window, storage switched off) leaves the page working for this
 * visit, with nothing remembered after it.
 *
 * A stored book that cannot be read is never taken for an empty one: no
 * writer changes it, and only `startNewBook`, at the reader's own request,
 * replaces it. An entry that cannot be read is kept as it was stored.
 */
import { getAddress, isAddress } from 'viem';
import { parseChallenge, type ControlChallenge, type ProofPurpose } from './proof';

type Hex = `0x${string}`;

export interface SavedAddress {
  address: Hex;
  /** The reader's own name for it. */
  label: string;
  kind: 'wallet' | 'exchange';
  /** For a wallet: when its signature was checked, and for what. */
  proof: { at: number; purpose: ProofPurpose } | null;
  /** For an exchange deposit address: the exchange, as the reader named it. */
  exchange: string | null;
  savedAt: number;
}

/** A proof request this browser made and is waiting on. */
export interface PendingProof {
  challenge: ControlChallenge;
  label: string;
}

export interface AddressBook {
  entries: SavedAddress[];
  pending: PendingProof[];
  /** `off`: no storage, this visit only. `unreadable`: something is stored
   *  that cannot be read, so nothing is known and nothing is written. */
  state: 'ok' | 'off' | 'unreadable';
  /** Stored items this build cannot read, written back unchanged. */
  keptAside: { entries: unknown[]; pending: unknown[] };
  /** The stored text this book was read from, so that an action on what the
   *  page shows can tell that another tab changed it since. */
  raw?: string;
}

const bare = (state: AddressBook['state']): AddressBook => ({ entries: [], pending: [], state, keptAside: { entries: [], pending: [] } });
const PREFIX = 'alpha05.addressBook.v1';
/** Longest name kept for an address or an exchange. */
export const LABEL_MAX = 40;

function key(chainId: number, account: Hex): string {
  return `${PREFIX}:${chainId}:${account.toLowerCase()}`;
}

function isNum(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x);
}

function cleanLabel(x: unknown): string | null {
  if (typeof x !== 'string') return null;
  const t = x.trim().slice(0, LABEL_MAX);
  return t === '' ? null : t;
}

function parseEntry(raw: unknown): SavedAddress | null {
  if (raw === null || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const label = cleanLabel(r.label);
  if (typeof r.address !== 'string' || !isAddress(r.address, { strict: false }) || !label || !isNum(r.savedAt)) return null;
  const address = getAddress(r.address);
  if (r.kind === 'wallet') {
    const p = r.proof as Record<string, unknown> | null;
    if (!p || !isNum(p.at) || (p.purpose !== 'destination' && p.purpose !== 'keeper')) return null;
    return { address, label, kind: 'wallet', proof: { at: p.at, purpose: p.purpose }, exchange: null, savedAt: r.savedAt };
  }
  if (r.kind === 'exchange') {
    const exchange = cleanLabel(r.exchange);
    if (!exchange) return null;
    return { address, label, kind: 'exchange', proof: null, exchange, savedAt: r.savedAt };
  }
  return null;
}

function parsePending(p: unknown): PendingProof | null {
  const c = p && typeof p === 'object' ? parseChallenge((p as PendingProof).challenge) : null;
  const label = cleanLabel(p && typeof p === 'object' ? (p as PendingProof).label : null);
  return c && label ? { challenge: c, label } : null;
}

/** Read a stored book strictly: an entry of the wrong shape is set aside as
 *  it was, never guessed at. Anything that is not a book is `unreadable`. */
export function parseBook(raw: unknown): AddressBook {
  const r = raw as Record<string, unknown> | null;
  if (r === null || typeof r !== 'object' || !Array.isArray(r.entries) || !Array.isArray(r.pending)) return bare('unreadable');
  const book = bare('ok');
  for (const item of r.entries) {
    const e = parseEntry(item);
    if (e) book.entries.push(e);
    else book.keptAside.entries.push(item);
  }
  for (const item of r.pending) {
    const p = parsePending(item);
    if (p) book.pending.push(p);
    else book.keptAside.pending.push(item);
  }
  return book;
}

/** Books this visit could not store, by key (see alerts/known.ts). */
const unsaved = new Map<string, AddressBook>();
const snapshots = new Map<string, AddressBook>();
const listeners = new Set<() => void>();

function safeStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** What storage holds now for `k`. */
function storedBook(k: string, storage: Pick<Storage, 'getItem'> | null): AddressBook {
  if (!storage) return bare('off');
  try {
    const raw = storage.getItem(k);
    if (raw === null) return bare('ok');
    const book = parseBook(JSON.parse(raw));
    return book.state === 'unreadable' ? book : { ...book, raw };
  } catch {
    return bare('unreadable');
  }
}

export function readBook(chainId: number, account: Hex, storage: Pick<Storage, 'getItem'> | null = safeStorage()): AddressBook {
  const k = key(chainId, account);
  return unsaved.get(k) ?? storedBook(k, storage);
}

function writeBook(k: string, next: AddressBook, storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
  try {
    if (!storage) throw new Error('no storage');
    const raw = JSON.stringify({ entries: [...next.entries, ...next.keptAside.entries], pending: [...next.pending, ...next.keptAside.pending] });
    storage.setItem(k, raw);
    unsaved.delete(k);
    next = { ...next, raw };
  } catch {
    unsaved.set(k, next);
  }
  snapshots.set(k, next);
  for (const l of listeners) l();
}

/**
 * The one guard every writer goes through. The stored text is read again
 * just before the write; a book that cannot be read is never written over,
 * and the caller is told (false). A book already held for this visit (the
 * reader started a new one, or an earlier write was refused) stays editable,
 * in memory only while the stored text cannot be read.
 */
function change(
  chainId: number,
  account: Hex,
  edit: (b: AddressBook) => Pick<AddressBook, 'entries' | 'pending'> & Partial<Pick<AddressBook, 'keptAside'>>,
): boolean {
  const k = key(chainId, account);
  const storage = safeStorage();
  const unreadable = storedBook(k, storage).state === 'unreadable';
  if (unreadable && !unsaved.has(k)) {
    snapshots.delete(k);
    for (const l of listeners) l();
    return false;
  }
  const b = readBook(chainId, account, storage);
  writeBook(k, { ...b, ...edit(b) }, unreadable ? null : storage);
  return true;
}

/**
 * The reader's explicit choice to remove the items kept aside, and nothing
 * else. `seenRaw` is the stored text the page showed; if it changed since,
 * nothing is removed and the page reads again. An unreadable book is
 * refused, as by every writer.
 */
export function forgetKept(chainId: number, account: Hex, seenRaw: string): boolean {
  const k = key(chainId, account);
  let now: string | null;
  try {
    now = safeStorage()?.getItem(k) ?? null;
  } catch {
    now = null;
  }
  if (now !== seenRaw) {
    snapshots.delete(k);
    for (const l of listeners) l();
    return false;
  }
  return change(chainId, account, (b) => ({ entries: b.entries, pending: b.pending, keptAside: { entries: [], pending: [] } }));
}

/** The reader's explicit choice to replace a book that cannot be read. */
export function startNewBook(chainId: number, account: Hex): void {
  const k = key(chainId, account);
  unsaved.delete(k);
  writeBook(k, bare('ok'));
  // Written, but still not readable: hold the new book for this visit.
  if (storedBook(k, safeStorage()).state === 'unreadable') unsaved.set(k, bare('ok'));
}

/** Whether the last write reached the browser's storage (false: kept for
 *  this visit only). */
export function bookStored(chainId: number, account: Hex): boolean {
  return !unsaved.has(key(chainId, account));
}

const same = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase();

/** Save or replace the entry for an address; any request waiting on it is done. */
export function saveEntry(chainId: number, account: Hex, entry: SavedAddress): boolean {
  return change(chainId, account, (b) => ({
    entries: [...b.entries.filter((e) => !same(e.address, entry.address)), entry],
    pending: b.pending.filter((p) => !same(p.challenge.destination, entry.address)),
  }));
}

/**
 * Save a wallet whose proof answered `p`, only if `p` itself is still the
 * request waiting for that address (same nonce). A request dropped, or
 * replaced by a newer one, in this tab or another, while its answer was
 * being checked no longer counts: nothing is saved and false is returned.
 */
export function provePending(chainId: number, account: Hex, p: PendingProof, entry: SavedAddress): boolean {
  const waiting = readBook(chainId, account).pending.find((x) => same(x.challenge.destination, p.challenge.destination));
  if (!waiting || waiting.challenge.nonce !== p.challenge.nonce || !same(entry.address, p.challenge.destination)) return false;
  return saveEntry(chainId, account, entry);
}

export function removeEntry(chainId: number, account: Hex, address: Hex): boolean {
  return change(chainId, account, (b) => ({ entries: b.entries.filter((e) => !same(e.address, address)), pending: b.pending }));
}

/** Wait on a proof request; a newer request for the same address replaces
 *  the older one, whose answer then no longer counts. */
export function addPending(chainId: number, account: Hex, p: PendingProof): boolean {
  return change(chainId, account, (b) => ({
    entries: b.entries,
    pending: [...b.pending.filter((x) => !same(x.challenge.destination, p.challenge.destination)), p],
  }));
}

export function dropPending(chainId: number, account: Hex, destination: Hex): boolean {
  return change(chainId, account, (b) => ({ entries: b.entries, pending: b.pending.filter((x) => !same(x.challenge.destination, destination)) }));
}

export function subscribeBook(listener: () => void): () => void {
  if (listeners.size === 0) {
    snapshots.clear();
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

function onStorage(e: StorageEvent): void {
  if (e.key === null || e.key.startsWith(PREFIX)) {
    if (e.key === null) snapshots.clear();
    else snapshots.delete(e.key);
    for (const l of listeners) l();
  }
}

export function bookSnapshot(chainId: number, account: Hex): AddressBook {
  const k = key(chainId, account);
  let v = snapshots.get(k);
  if (!v) {
    v = readBook(chainId, account);
    snapshots.set(k, v);
  }
  return v;
}
