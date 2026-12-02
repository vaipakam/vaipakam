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
import { orderHashOf } from './signedOrder';
import { namesTaker, type PrivateLinkOffer } from './privateLink';

type Hex = `0x${string}`;

/** Under the app's own prefix, so Settings lists these with the app's
 *  records and "Download the app's records" carries the orders and their
 *  signatures (`dataRights.ts`). */
const PREFIX = 'alpha05.privateOffers.v1:';
const HASH = /^0x[0-9a-f]{64}$/;
const SIGNATURE = /^0x(?:[0-9a-f]{2})+$/;

function storeKey(chainId: number, signer: Hex): string {
  return `${PREFIX}${chainId}:${signer.toLowerCase()}`;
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
}

export interface KeptPrivateOffer extends PrivateLinkOffer {
  /** When it was made here, in milliseconds. */
  madeAt: number;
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
    if (!namesTaker(parsed.order) || parsed.order.signer !== signer.toLowerCase()) continue;
    const orderHash = orderHashOf(parsed.order);
    if (!HASH.test(orderHash)) continue;
    out.push({ chainId, order: parsed.order, orderHash, signature: r.signature as Hex, madeAt: r.madeAt });
  }
  return out;
}

const listeners = new Set<() => void>();
const snapshots = new Map<string, KeptPrivateOffer[]>();
/** Lists this visit holds that the browser refused to store: the only copy. */
const unsaved = new Set<string>();

function load(chainId: number, signer: Hex): KeptPrivateOffer[] {
  let raw: string | null = null;
  try {
    raw = storage()?.getItem(storeKey(chainId, signer)) ?? null;
  } catch {
    raw = null;
  }
  return keptFrom(raw, chainId, signer);
}

function read(chainId: number, signer: Hex): KeptPrivateOffer[] {
  const k = storeKey(chainId, signer);
  let v = snapshots.get(k);
  if (v === undefined) {
    v = load(chainId, signer);
    snapshots.set(k, v);
  }
  return v;
}

/** The list as it stands now, for a change: another tab may have written
 *  since this one read, so a change starts from storage, never from this
 *  tab's copy (unless storage refused this visit's list). */
function current(chainId: number, signer: Hex): KeptPrivateOffer[] {
  const k = storeKey(chainId, signer);
  return unsaved.has(k) ? read(chainId, signer) : load(chainId, signer);
}

/** Another tab changed a list: read it again. */
function onStorage(e: StorageEvent): void {
  if (e.key !== null && !e.key.startsWith(PREFIX)) return;
  if (e.key === null) snapshots.clear();
  else snapshots.delete(e.key);
  listeners.forEach((l) => l());
}

function subscribe(l: () => void): () => void {
  if (listeners.size === 0 && typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  listeners.add(l);
  return () => {
    listeners.delete(l);
    if (listeners.size === 0 && typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

function write(chainId: number, signer: Hex, list: KeptPrivateOffer[]): boolean {
  const k = storeKey(chainId, signer);
  snapshots.set(k, list);
  listeners.forEach((l) => l());
  const rows: Kept[] = list.map((o) => ({ chainId, order: canonicalOrderJson(o.order), signature: o.signature, madeAt: o.madeAt }));
  try {
    const s = storage();
    if (s === null) throw new Error('no storage');
    s.setItem(k, JSON.stringify(rows));
    unsaved.delete(k);
    return true;
  } catch {
    unsaved.add(k);
    return false;
  }
}

/** Keep a signed private offer on this device. Answers whether the device
 *  stored it (a browser that refuses storage keeps it for this visit only). */
export function keepPrivateOffer(p: PrivateLinkOffer, madeAt: number = Date.now()): boolean {
  const signer = p.order.signer as Hex;
  const list = current(p.chainId, signer).filter((o) => o.orderHash !== p.orderHash);
  // No count limit: an order stays executable until it expires, is filled or
  // is cancelled, so the device never drops one on its own. Only the maker's
  // Forget removes a record. A full browser store refuses the write, which
  // the caller states as "kept for this visit only".
  return write(p.chainId, signer, [{ ...p, madeAt }, ...list]);
}

/** Drop a kept offer from this device. It changes nothing on the chain. */
export function forgetPrivateOffer(chainId: number, signer: Hex, orderHash: Hex): void {
  write(
    chainId,
    signer,
    current(chainId, signer).filter((o) => o.orderHash !== orderHash),
  );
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
    subscribe,
    () => (chainId === null || signer === null ? NONE : read(chainId, signer)),
  );
}

/** Test seam: forget what this module read. */
export function resetPrivateOffersCache(): void {
  snapshots.clear();
  unsaved.clear();
}
