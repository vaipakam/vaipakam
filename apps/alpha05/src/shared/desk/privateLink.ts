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
import { bytesToHex, concat, hexToBytes, recoverTypedDataAddress, type PublicClient } from 'viem';
import { orderHashOf, SIGNED_OFFER_TYPES, signedOfferDomain, typedMessage, type SignedOrderWire } from './signedOrder';
import type { BookSignedOrder } from './signedBook';
import { buildTakerList, MAX_TAKER_PROOF_DEPTH, takerProofHolds } from './takerList';
import { stageFormProblem } from './takerStages';
import { deflate, fromBase64Url, inflate as inflateUpTo, toBase64Url } from '../link/fragmentCodec';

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
const inflate = (bytes: Uint8Array) => inflateUpTo(bytes, MAX_INFLATED);

const ZERO = /^0x0{40}$/i;
const SIGNATURE = /^0x(?:[0-9a-f]{2})+$/i;
const ADDRESS = /^0x[0-9a-f]{40}$/i;

/** What a private link carries. */
export interface PrivateLinkOffer {
  chainId: number;
  order: SignedOrderWire;
  orderHash: Hex;
  signature: Hex;
  /** #4811 — for an order that names a list of wallets: the one listed wallet
   *  this link is for and its own proof, which it brings to the fill. Absent
   *  in the named wallet's link, which needs none. It never says who else is
   *  on the list. */
  proof?: { wallet: Hex; path: Hex[] };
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

/** #4811 — whether an order names a list of wallets that may take it. */
export function namesList(o: Pick<SignedOrderWire, 'takerRoot'>): boolean {
  return !/^0x0{64}$/i.test(o.takerRoot);
}

/** Whether an order is reserved: for one wallet, for a list, or for both in
 *  turn. */
export function isPrivateOrder(o: SignedOrderWire): boolean {
  return namesTaker(o) || namesList(o);
}

/** Whether a link's proof is the one its order needs: none for a wallet the
 *  order names, and one that checks against the root for a listed wallet. */
function proofFits(p: Pick<PrivateLinkOffer, 'order' | 'proof'>): boolean {
  if (p.proof === undefined) return namesTaker(p.order);
  return namesList(p.order) && takerProofHolds(p.order.takerRoot as Hex, p.proof.wallet, p.proof.path);
}

/** The wallet a link is for: the listed one it carries a proof for, else the
 *  one its order names. */
export function linkWallet(p: PrivateLinkOffer): Hex {
  return p.proof?.wallet ?? (p.order.allowedTaker as Hex);
}

/**
 * #4811 — one link per wallet an order is reserved for: the named wallet's,
 * then each listed wallet's with only its own proof. Null when `listed` is
 * not the list the order was signed for, so a wrong list never yields a link
 * the protocol would refuse.
 */
export function linksFor(p: Omit<PrivateLinkOffer, 'proof'>, listed: readonly Hex[]): PrivateLinkOffer[] | null {
  const base: PrivateLinkOffer = { chainId: p.chainId, order: p.order, orderHash: p.orderHash, signature: p.signature };
  const own = namesTaker(p.order) ? [base] : [];
  if (!namesList(p.order)) return own;
  const list = buildTakerList(listed, p.order.signer);
  if ('problem' in list || list.root !== p.order.takerRoot) return null;
  return [...own, ...list.wallets.map((w) => ({ ...base, proof: { wallet: w.toLowerCase() as Hex, path: list.proofs.get(w.toLowerCase())! } }))];
}

/** The fragment (without `#`) a private link carries for a signed order. */
export async function privateLinkFragment(p: PrivateLinkOffer): Promise<string> {
  if (!isPrivateOrder(p.order)) throw new Error('a private link needs an order that names its taker');
  if (!proofFits(p)) throw new Error('a listed wallet’s link needs that wallet’s own proof');
  const o = toBase64Url(await deflate(valuesText(p.order)));
  const q = new URLSearchParams({ v: VERSION, c: String(p.chainId), o, s: p.signature });
  if (p.proof !== undefined) {
    q.set('w', p.proof.wallet.toLowerCase());
    // The proof's 32-byte nodes, one after another; empty for a list of one.
    q.set('p', toBase64Url(hexToBytes(concat(p.proof.path))));
  }
  return q.toString();
}

/** The full link, on this app's own origin. */
export async function privateLink(p: PrivateLinkOffer, origin: string = typeof window === 'undefined' ? '' : window.location.origin): Promise<string> {
  return `${origin}${PRIVATE_LINK_PATH}#${await privateLinkFragment(p)}`;
}

/**
 * A link's fragment read back, or why it cannot be: a link from another
 * version, an order that does not parse in its canonical form, a signature
 * that is not hex, a listed wallet's proof that does not check against the
 * order, or an order that names no taker (an ordinary order is shared
 * through the book, never by this link). The signature itself is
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
  if (!isPrivateOrder(parsed.order)) return { problem: 'no-taker' };
  const proof = readProof(q.get('w'), q.get('p'));
  if (proof === null || stageFormProblem(parsed.order) !== null) return { problem: 'malformed' };
  const offer: PrivateLinkOffer = {
    chainId,
    order: parsed.order,
    orderHash: orderHashOf(parsed.order),
    signature: signature.toLowerCase() as Hex,
    ...(proof === 'none' ? {} : { proof }),
  };
  // A proof that does not check against the signed root would be refused at
  // the fill, so a link carrying one is damaged.
  return proofFits(offer) ? offer : { problem: 'malformed' };
}

/** The listed wallet and proof a fragment carries: `none` when it carries
 *  neither part, null when they do not read. */
function readProof(w: string | null, packed: string | null): PrivateLinkOffer['proof'] | 'none' | null {
  if (w === null && packed === null) return 'none';
  if (w === null || packed === null || !/^0x[0-9a-f]{40}$/.test(w)) return null;
  const bytes = packed === '' ? new Uint8Array() : fromBase64Url(packed);
  if (bytes === null || bytes.length % 32 !== 0 || bytes.length > 32 * MAX_TAKER_PROOF_DEPTH) return null;
  const path: Hex[] = [];
  for (let i = 0; i < bytes.length; i += 32) path.push(bytesToHex(bytes.slice(i, i + 32)));
  return { wallet: w as Hex, path };
}

/** The order in the shape the accept flow fills: signed alone, never held
 *  back by the book (it was never on it). */
export function bookOrderFromLink(p: PrivateLinkOffer): BookSignedOrder {
  return { orderHash: p.orderHash, order: p.order, replayPending: false, signature: p.signature, set: null, ...(p.proof === undefined ? {} : { takerProof: p.proof.path }) };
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
