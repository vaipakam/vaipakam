/**
 * #4204 — a private loan by link: a signed order that names the one wallet
 * allowed to take it (`allowedTaker`, which the protocol checks at the fill),
 * carried to that person in a link instead of being posted to the shared
 * offer book.
 *
 * The link carries the whole signed order and its signature in the URL's
 * fragment (after `#`), so no server sees it on the way: the browser keeps a
 * fragment to itself. It carries nothing that is not already signed, and
 * nothing the taker could change without the fill refusing it: the order's
 * hash is recomputed from the order, and the protocol checks the signature
 * against that hash and the named taker against the wallet that fills.
 *
 * To keep the link short enough for a scannable code, the order travels as
 * its field values alone, in the signed type's own field order, compressed
 * (raw deflate) and written in base64url. Reading it back rebuilds the
 * order's canonical text and refuses anything that does not round-trip to
 * exactly that text, so a link reads as one order or not at all.
 */
import { canonicalOrderJson, parseStoredOrderJson, SIGNED_OFFER_FIELD_NAMES } from '@vaipakam/lib/signedOfferWire';
import { recoverTypedDataAddress, type PublicClient } from 'viem';
import { orderHashOf, SIGNED_OFFER_TYPES, signedOfferDomain, typedMessage, type SignedOrderWire } from './signedOrder';
import type { BookSignedOrder } from './signedBook';

type Hex = `0x${string}`;

/** The path the taker's landing lives at. */
export const PRIVATE_LINK_PATH = '/private';

/** The version of the fragment's format, so a later change can be told apart.
 *  `2` (#4810): the order carries the taker-list fields (`takerRoot`,
 *  `listOpenAt`, `openToAllAt`). A `1` link holds an order signed for the
 *  earlier format, which the chain no longer takes, so it reads as `version`
 *  and the page says to ask the sender for a new one. */
const VERSION = '2';

/** The most an order's values may inflate to: far above a real order
 *  (under a kilobyte), so a crafted link cannot make the page inflate
 *  without bound. */
const MAX_INFLATED = 8192;

const ZERO = /^0x0{40}$/i;
const SIGNATURE = /^0x(?:[0-9a-f]{2})+$/i;
const ADDRESS = /^0x[0-9a-f]{40}$/i;

/** What a private link carries. */
export interface PrivateLinkOffer {
  chainId: number;
  order: SignedOrderWire;
  orderHash: Hex;
  signature: Hex;
}

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

async function deflate(text: string): Promise<Uint8Array> {
  const stream = new Blob([new TextEncoder().encode(text)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Inflate at most `MAX_INFLATED` bytes; null for a stream that is not raw
 *  deflate, is not UTF-8, or inflates past the bound. */
async function inflate(bytes: Uint8Array): Promise<string | null> {
  try {
    const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_INFLATED) {
        await reader.cancel();
        return null;
      }
      parts.push(value);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(all);
  } catch {
    return null;
  }
}

/** An order's values in the signed type's field order. */
function valuesText(o: SignedOrderWire): string {
  const row = o as unknown as Record<string, unknown>;
  return JSON.stringify(SIGNED_OFFER_FIELD_NAMES.map((name) => row[name]));
}

/** Whether an order names one taker, the condition a private link needs. */
export function namesTaker(o: SignedOrderWire): boolean {
  return ADDRESS.test(o.allowedTaker) && !ZERO.test(o.allowedTaker);
}

/** The fragment (without `#`) a private link carries for a signed order. */
export async function privateLinkFragment(p: PrivateLinkOffer): Promise<string> {
  if (!namesTaker(p.order)) throw new Error('a private link needs an order that names its taker');
  const o = toBase64Url(await deflate(valuesText(p.order)));
  return new URLSearchParams({ v: VERSION, c: String(p.chainId), o, s: p.signature }).toString();
}

/** The full link, on this app's own origin. */
export async function privateLink(p: PrivateLinkOffer, origin: string = typeof window === 'undefined' ? '' : window.location.origin): Promise<string> {
  return `${origin}${PRIVATE_LINK_PATH}#${await privateLinkFragment(p)}`;
}

/**
 * A link's fragment read back, or why it cannot be: a link from another
 * version, an order that does not parse in its canonical form, a signature
 * that is not hex, or an order that names no taker (an ordinary order is
 * shared through the book, never by this link). The signature itself is
 * checked by the protocol's own preview of the fill, which also checks the
 * named taker against the connected wallet.
 */
export type PrivateLinkProblem = 'version' | 'malformed' | 'no-taker';

export async function parsePrivateLink(fragment: string): Promise<PrivateLinkOffer | { problem: PrivateLinkProblem }> {
  const q = new URLSearchParams(fragment.startsWith('#') ? fragment.slice(1) : fragment);
  if (q.get('v') !== VERSION) return { problem: 'version' };
  const c = q.get('c') ?? '';
  const chainId = /^[1-9][0-9]{0,15}$/.test(c) ? Number(c) : NaN;
  const packed = fromBase64Url(q.get('o') ?? '');
  const signature = q.get('s') ?? '';
  if (!Number.isSafeInteger(chainId) || packed === null || !SIGNATURE.test(signature)) return { problem: 'malformed' };
  const text = await inflate(packed);
  if (text === null) return { problem: 'malformed' };
  let values: unknown;
  try {
    values = JSON.parse(text);
  } catch {
    return { problem: 'malformed' };
  }
  if (!Array.isArray(values) || values.length !== SIGNED_OFFER_FIELD_NAMES.length) return { problem: 'malformed' };
  const row: Record<string, unknown> = {};
  SIGNED_OFFER_FIELD_NAMES.forEach((name, i) => {
    row[name] = values[i];
  });
  const parsed = parseStoredOrderJson(JSON.stringify(row));
  if ('error' in parsed) return { problem: 'malformed' };
  // The canonical form only: a link whose order reads differently once
  // written back is not the order that was signed.
  if (valuesText(parsed.order) !== text || canonicalOrderJson(parsed.order) !== JSON.stringify(row)) return { problem: 'malformed' };
  if (!namesTaker(parsed.order)) return { problem: 'no-taker' };
  return { chainId, order: parsed.order, orderHash: orderHashOf(parsed.order), signature: signature.toLowerCase() as Hex };
}

/** The order in the shape the accept flow fills: signed alone, never held
 *  back by the book (it was never on it). */
export function bookOrderFromLink(p: PrivateLinkOffer): BookSignedOrder {
  return { orderHash: p.orderHash, order: p.order, replayPending: false, signature: p.signature, set: null };
}

/** Whether `wallet` is the one the order names. */
export function isNamedTaker(o: SignedOrderWire, wallet: string | null | undefined): boolean {
  return wallet != null && o.allowedTaker.toLowerCase() === wallet.toLowerCase();
}

/** Whether the link's signature is the named maker's, as the network reads
 *  it: `valid`, or `invalid` when it does not match. */
export type MakerSignature = 'valid' | 'invalid';

/**
 * Check the link's signature against the maker it names, before the page
 * presents that wallet as the one offering the loan: a link is just text,
 * and anyone can write an order naming any wallet as its signer.
 *
 * A wallet's own (65-byte) signature is checked here first, with no network
 * call. Otherwise the network is asked (`verifyTypedData`), which also reads
 * a smart account's signature the way the protocol does. A failed network
 * read throws, so the caller can say the check could not be made rather
 * than read it as a refusal.
 */
export async function checkMakerSignature(client: Pick<PublicClient, 'verifyTypedData'>, diamond: Hex, p: PrivateLinkOffer): Promise<MakerSignature> {
  const typed = { domain: signedOfferDomain(p.chainId, diamond), types: SIGNED_OFFER_TYPES, primaryType: 'SignedOffer' as const, message: typedMessage(p.order) };
  if (p.signature.length === 132) {
    try {
      const by = await recoverTypedDataAddress({ ...typed, signature: p.signature });
      if (by.toLowerCase() === p.order.signer.toLowerCase()) return 'valid';
    } catch {
      // Not a recoverable wallet signature: the network decides below.
    }
  }
  const ok = await client.verifyTypedData({ ...typed, address: p.order.signer as Hex, signature: p.signature });
  return ok ? 'valid' : 'invalid';
}
