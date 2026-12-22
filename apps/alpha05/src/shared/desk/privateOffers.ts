/**
 * #4204 — the private offers a wallet signed here, kept on this device.
 *
 * A private offer is never sent to the offer book, so nothing else records
 * it: this list is where its maker finds the link again and the order to
 * cancel. It lives in this browser's storage only, keyed by network and
 * signer, and says so where it is shown. Losing it (another device, cleared
 * storage) loses the link, not the order: the order still binds until it
 * lapses or is cancelled on the chain from a device that still holds it.
 */
import { useSyncExternalStore } from 'react';
import { canonicalOrderJson, parseStoredOrderJson } from '@vaipakam/lib/signedOfferWire';
import { fillable, type SignedStanding } from './mySignedOrders';
import { lapsesAt, orderHashOf } from './signedOrder';
import { isPrivateOrder, linksFor, namesList, type PrivateLinkOffer } from './privateLink';

type Hex = `0x${string}`;

/** Under the app's own prefix, so Settings lists these with the app's
 *  records and "Download the app's records" carries the orders and their
 *  signatures (`dataRights.ts`). */
const PREFIX = 'alpha05.privateOffers.v2:';
/** Where orders signed for the earlier format were kept (#4810: the order
 *  gained the taker-list fields). They are left untouched there, so the
 *  device never drops a record on its own; the chain no longer takes them,
 *  and the list says how many there are. */
const EARLIER_PREFIX = 'alpha05.privateOffers.v1:';
const HASH = /^0x[0-9a-f]{64}$/;
const SIGNATURE = /^0x(?:[0-9a-f]{2})+$/;

function storeKey(chainId: number, signer: Hex, prefix: string = PREFIX): string {
  return `${prefix}${chainId}:${signer.toLowerCase()}`;
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** One kept offer as stored: the canonical order text, so it reads back as
 *  the order that was signed. */
interface Kept {
  chainId: number;
  order: string;
  signature: string;
  madeAt: number;
  /** #4811 — the wallets behind the order's list root, so each one's link
   *  can be made again; absent when it names no list. */
  listed?: string[];
}

export interface KeptPrivateOffer extends Omit<PrivateLinkOffer, 'proof'> {
  /** #4811 — the wallets on the order's list; absent when it names none, or
   *  when what was stored is not the list it was signed for. */
  listed?: Hex[];
  /** When it was made here, in milliseconds. */
  madeAt: number;
}

/** A stored row's wallets, only when they are the list the order was signed
 *  for. */
function listedFrom(raw: unknown, offer: Omit<PrivateLinkOffer, 'proof'>): Hex[] | null {
  if (!Array.isArray(raw) || !raw.every((w) => typeof w === 'string')) return null;
  return linksFor(offer, raw as Hex[]) === null ? null : (raw as Hex[]);
}

/** #4811 — the kept orders signed for one of `wallets` that have not lapsed by
 *  this device's clock. Only the chain says whether each can still be taken
 *  (it may be filled or cancelled): `lettingNow` sorts them by that. */
export function ordersLetting(kept: readonly KeptPrivateOffer[], wallets: readonly string[], nowMs: number): KeptPrivateOffer[] {
  const of = new Set(wallets.map((w) => w.toLowerCase()));
  return kept.filter((k) => {
    const lapse = lapsesAt(k.order);
    if (lapse !== null && lapse * 1000 <= nowMs) return false;
    return of.has(k.order.allowedTaker) || (k.listed ?? []).some((w) => of.has(w.toLowerCase()));
  });
}

/** #4811 — of the orders signed for a wallet, how many the chain holds as
 *  still takeable and how many it could not be asked about. One filled,
 *  cancelled or lapsed is in neither. `standings` is null when the read gave
 *  no current answer. */
export function lettingNow(orders: readonly KeptPrivateOffer[], standings: ReadonlyMap<Hex, SignedStanding> | null): { open: number; unread: number } {
  let open = 0;
  let unread = 0;
  for (const o of orders) {
    const s = standings?.get(o.orderHash) ?? 'unread';
    if (fillable(s)) open++;
    else if (s === 'unread') unread++;
  }
  return { open, unread };
}

/** A stored list read back, keeping only rows that still read as a private
 *  offer by this signer on this network. */
export function keptFrom(raw: string | null, chainId: number, signer: Hex): KeptPrivateOffer[] {
  if (raw === null) return [];
  let rows: unknown;
  try {
    rows = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const out: KeptPrivateOffer[] = [];
  for (const r of rows as Partial<Kept>[]) {
    if (r === null || typeof r !== 'object' || r.chainId !== chainId || typeof r.order !== 'string' || typeof r.signature !== 'string') continue;
    if (!SIGNATURE.test(r.signature) || typeof r.madeAt !== 'number') continue;
    const parsed = parseStoredOrderJson(r.order);
    if ('error' in parsed || canonicalOrderJson(parsed.order) !== r.order) continue;
    if (!isPrivateOrder(parsed.order) || parsed.order.signer !== signer.toLowerCase()) continue;
    const orderHash = orderHashOf(parsed.order);
    if (!HASH.test(orderHash)) continue;
    // An order whose list does not read back is still kept: it binds, and its
    // maker may need to cancel it. Only its links cannot be made again.
    const listed = namesList(parsed.order) ? listedFrom(r.listed, { chainId, order: parsed.order, orderHash, signature: r.signature as Hex }) : null;
    out.push({ chainId, order: parsed.order, orderHash, signature: r.signature as Hex, madeAt: r.madeAt, ...(listed === null ? {} : { listed }) });
  }
  return out;
}

const listeners = new Set<() => void>();
/** What this tab shows, rebuilt after every change and every other tab's
 *  write: storage merged with this visit's own records. */
const snapshots = new Map<string, KeptPrivateOffer[]>();
/** Orders this visit kept that the browser refused to store: their only
 *  copy. They are held apart from storage, so another tab's write (which
 *  only drops the cached view) can never erase them; every later change
 *  tries to store them again. */
const visitOnly = new Map<string, KeptPrivateOffer[]>();
/** Orders the maker forgot during this visit while the browser refused the
 *  write, so the stored copy could not be removed: hidden for the visit. */
const forgotten = new Map<string, Set<string>>();

function load(chainId: number, signer: Hex): KeptPrivateOffer[] {
  let raw: string | null = null;
  try {
    raw = storage()?.getItem(storeKey(chainId, signer)) ?? null;
  } catch {
    raw = null;
  }
  return keptFrom(raw, chainId, signer);
}

/** One list, one row per order, newest first. */
function merged(...lists: KeptPrivateOffer[][]): KeptPrivateOffer[] {
  const seen = new Set<string>();
  const out: KeptPrivateOffer[] = [];
  for (const o of lists.flat()) {
    if (seen.has(o.orderHash)) continue;
    seen.add(o.orderHash);
    out.push(o);
  }
  return out.sort((x, y) => y.madeAt - x.madeAt);
}

function read(chainId: number, signer: Hex): KeptPrivateOffer[] {
  const k = storeKey(chainId, signer);
  let v = snapshots.get(k);
  if (v === undefined) {
    const hidden = forgotten.get(k);
    v = merged(visitOnly.get(k) ?? [], load(chainId, signer)).filter((o) => !hidden?.has(o.orderHash));
    snapshots.set(k, v);
  }
  return v;
}

/** Another tab changed a list: rebuild the view from storage and this
 *  visit's own records. Nothing this visit holds alone is dropped. */
function onStorage(e: StorageEvent): void {
  if (e.key !== null && !e.key.startsWith(PREFIX) && !e.key.startsWith(EARLIER_PREFIX)) return;
  if (e.key === null) snapshots.clear();
  else snapshots.delete(e.key);
  listeners.forEach((l) => l());
}

/** Listen for changes to the kept orders, this tab's and other tabs'. */
export function subscribePrivateOffers(l: () => void): () => void {
  if (listeners.size === 0 && typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  listeners.add(l);
  return () => {
    listeners.delete(l);
    if (listeners.size === 0 && typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

/** Apply one change. It starts from what storage holds NOW (another tab may
 *  have written since this one read) plus this visit's unstored records,
 *  and tries to store the whole result. Answers whether storage took it;
 *  when it did not, the records storage lacks stay with this visit. */
function change(chainId: number, signer: Hex, add: KeptPrivateOffer | null, drop: Hex | null): boolean {
  const k = storeKey(chainId, signer);
  const stored = load(chainId, signer);
  const next = merged(add ? [add] : [], visitOnly.get(k) ?? [], stored).filter((o) => o.orderHash !== drop);
  const rows: Kept[] = next.map((o) => ({ chainId, order: canonicalOrderJson(o.order), signature: o.signature, madeAt: o.madeAt, ...(o.listed === undefined ? {} : { listed: o.listed }) }));
  let ok = false;
  try {
    const s = storage();
    if (s === null) throw new Error('no storage');
    s.setItem(k, JSON.stringify(rows));
    ok = true;
  } catch {
    ok = false;
  }
  if (ok) {
    visitOnly.delete(k);
    forgotten.delete(k);
  } else {
    const inStore = new Set(stored.map((o) => o.orderHash));
    const alone = next.filter((o) => !inStore.has(o.orderHash));
    if (alone.length > 0) visitOnly.set(k, alone);
    else visitOnly.delete(k);
    if (drop !== null && inStore.has(drop)) {
      const hidden = forgotten.get(k) ?? new Set<string>();
      hidden.add(drop);
      forgotten.set(k, hidden);
    }
  }
  if (add) forgotten.get(k)?.delete(add.orderHash);
  snapshots.delete(k);
  listeners.forEach((l) => l());
  return ok;
}

/** Keep a signed private offer on this device. Answers whether the device
 *  stored it (a browser that refuses storage keeps it for this visit only).
 *  No count limit: an order stays executable until it expires, is filled or
 *  is cancelled, so the device never drops one on its own; only the maker's
 *  Forget removes a record. */
export function keepPrivateOffer(p: Omit<KeptPrivateOffer, 'madeAt'>, madeAt: number = Date.now()): boolean {
  return change(p.chainId, p.order.signer as Hex, { ...p, madeAt }, null);
}

/** Drop a kept offer from this device. It changes nothing on the chain. */
export function forgetPrivateOffer(chainId: number, signer: Hex, orderHash: Hex): void {
  change(chainId, signer, null, orderHash);
}

const NONE: KeptPrivateOffer[] = [];

/** The kept offers for one wallet on one network as this tab holds them,
 *  newest first. */
export function readPrivateOffers(chainId: number, signer: Hex): KeptPrivateOffer[] {
  return read(chainId, signer);
}

/** The kept offers for one wallet on one network, newest first. */
export function usePrivateOffers(chainId: number | null, signer: Hex | null): KeptPrivateOffer[] {
  return useSyncExternalStore(
    subscribePrivateOffers,
    () => (chainId === null || signer === null ? NONE : read(chainId, signer)),
  );
}

/** How many rows this device keeps for one wallet on one network in the
 *  earlier format: orders that can no longer be taken. Counted, not read
 *  as orders. */
export function earlierFormatCount(raw: string | null, chainId: number): number {
  if (raw === null) return 0;
  try {
    const rows: unknown = JSON.parse(raw);
    return Array.isArray(rows) ? rows.filter((r) => r !== null && typeof r === 'object' && (r as Partial<Kept>).chainId === chainId).length : 0;
  } catch {
    return 0;
  }
}

/** The earlier-format count for one wallet on one network, as stored now. */
export function useEarlierFormatCount(chainId: number | null, signer: Hex | null): number {
  return useSyncExternalStore(subscribePrivateOffers, () => {
    if (chainId === null || signer === null) return 0;
    try {
      return earlierFormatCount(storage()?.getItem(storeKey(chainId, signer, EARLIER_PREFIX)) ?? null, chainId);
    } catch {
      return 0;
    }
  });
}

/** Test seam: forget what this module read. */
export function resetPrivateOffersCache(): void {
  snapshots.clear();
  visitOnly.clear();
  forgotten.clear();
}
