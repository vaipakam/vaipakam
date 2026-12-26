/**
 * #4810 — whether the offer book keeps a private order and lists it once it
 * opens to any wallet, as the maker chose.
 *
 * A private order that opens to any wallet (`openToAllAt`) can be found on
 * the book from that time only if its maker consents, with a signature over
 * the order's hash (`PublishSignedOffer`): anyone holding the link holds the
 * whole order, so an upload alone never publishes it. The maker can take it
 * off the book later (`WithdrawSignedOfferPublication`). That is final for
 * the order, and it removes the listing only: whoever already has the order
 * can still take it until it lapses or is cancelled on the chain.
 *
 * Both messages are signed under the deployment's signing domain; their one
 * statement is `@vaipakam/lib/signedOfferPublication`, which the indexer's
 * checks read too. The status is read by the order's hash, never as a list
 * of the maker's orders.
 */
import { signedOfferPublicationTypedData, type SignedOfferPublicationKind } from '@vaipakam/lib/signedOfferPublication';
import { IndexerUnavailable, type IndexerClient, type IndexerPoster } from '../reads/world/indexerClient';
import { identityOf, listSignedOrder, type ListAnswer, type SignedRecord } from './signNew';
import type { SignedOrderWire } from './signedOrder';

type Hex = `0x${string}`;

/** What a wallet signs for `kind` over one order on one deployment. */
export function publicationTypedData(kind: SignedOfferPublicationKind, chainId: number, diamond: Hex, orderHash: Hex) {
  return signedOfferPublicationTypedData(kind, chainId, diamond, orderHash);
}

/** Where the book stands on one order: not kept, kept until it opens,
 *  listed, taken off for good, or being re-checked: the chain replaced some
 *  blocks, so the book leaves the order out until it has read again whether
 *  it was filled or cancelled. `not-listed`: kept, and the book will not list
 *  it, for the stated reason. */
export type Publication =
  | { kind: 'not-held' }
  | { kind: 'scheduled'; from: number | null }
  | { kind: 'listed'; since: number }
  | { kind: 'withdrawn'; at: number }
  | { kind: 'rechecking' }
  | { kind: 'not-listed'; reason: UnlistedReason };

/** Closed on the chain, past its end, signed in an earlier version's format,
 *  or due sooner than its interest schedule allows. No one can take it. */
export type UnlistedReason = 'closed' | 'expired' | 'earlier-format' | 'term-too-short';
const UNLISTED_REASONS: readonly unknown[] = ['closed', 'expired', 'earlier-format', 'term-too-short'] satisfies UnlistedReason[];

/** The one step the maker can take on the book for an order it holds as `p`:
 *  list it, take it off, or none. No status, no step. */
export type BookStep = 'schedule' | 'withdraw' | null;
export function bookStep(p: Publication | undefined): BookStep {
  switch (p?.kind) {
    case 'not-held':
      return 'schedule';
    case 'scheduled':
    case 'listed':
    case 'rechecking':
      return 'withdraw';
    default:
      return null;
  }
}

/** The status answer read as a publication; null for a shape this app
 *  cannot read. */
export function publicationFrom(body: unknown): Publication | null {
  if (body === null || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null);
  switch (b.publication) {
    case 'not-held':
      return { kind: 'not-held' };
    case 'scheduled':
      return b.from === null ? { kind: 'scheduled', from: null } : n(b.from) === null ? null : { kind: 'scheduled', from: n(b.from) };
    case 'listed':
      return n(b.since) === null ? null : { kind: 'listed', since: n(b.since)! };
    case 'withdrawn':
      return n(b.at) === null ? null : { kind: 'withdrawn', at: n(b.at)! };
    case 'rechecking':
      return { kind: 'rechecking' };
    case 'not-listed':
      return UNLISTED_REASONS.includes(b.reason) ? { kind: 'not-listed', reason: b.reason as UnlistedReason } : null;
    default:
      return null;
  }
}

/** Read the book's publication of one order. Throws when the book gave no
 *  answer this app can read. */
export async function readPublication(indexer: IndexerClient, chainId: number, orderHash: Hex): Promise<Publication> {
  const body = await indexer.getJson<unknown>(`/signed-offers/status?chainId=${chainId}&orderHash=${orderHash}`);
  const p = publicationFrom(body);
  if (p === null) throw new IndexerUnavailable('shape', 'The offer book’s answer about this order could not be read.');
  return p;
}

/** The book's answer to a withdrawal: done (with its time), refused with
 *  its code, or unknown. */
export type WithdrawAnswer =
  | { kind: 'withdrawn'; at: number }
  | { kind: 'refused'; code: string }
  | { kind: 'unknown'; reason: string; reference: string | null };

/** Send the maker's signed withdrawal for one order. */
export async function withdrawPublication(indexer: IndexerPoster, chainId: number, orderHash: Hex, signature: Hex): Promise<WithdrawAnswer> {
  try {
    const res = await indexer.postJson('/signed-offers/withdrawal', { chainId, orderHash, signature });
    const body = res.body as Record<string, unknown> | null;
    if ((res.status === 200 || res.status === 201) && body !== null && typeof body.withdrawnAt === 'number') {
      return { kind: 'withdrawn', at: body.withdrawnAt };
    }
    if (res.status >= 400 && res.status < 500 && body !== null && typeof body.error === 'string') return { kind: 'refused', code: body.error };
    return { kind: 'unknown', reason: `status ${res.status}`, reference: res.reference };
  } catch (e) {
    return e instanceof IndexerUnavailable
      ? { kind: 'unknown', reason: e.message, reference: e.reference }
      : { kind: 'unknown', reason: (e as Error).message, reference: null };
  }
}

/** How a schedule ended: the wallet did not sign the consent, or the book's
 *  answer to the order with it. */
export type ScheduleAnswer = { kind: 'not-signed'; reason: string } | ListAnswer;

/**
 * Ask the maker's wallet for the consent and send the order with it. The
 * order is the one already signed and kept; the consent names its hash on
 * this deployment. `signConsent` is the wallet step (it throws when the
 * wallet refuses); its refusal is an answer, never lost.
 */
export async function scheduleOnBook(
  indexer: IndexerPoster,
  offer: { chainId: number; order: SignedOrderWire; orderHash: Hex; signature: Hex },
  diamond: Hex,
  signConsent: (typed: ReturnType<typeof publicationTypedData>) => Promise<Hex>,
  reasonOf: (e: unknown) => string,
): Promise<ScheduleAnswer> {
  let consent: Hex;
  try {
    consent = await signConsent(publicationTypedData('PublishSignedOffer', offer.chainId, diamond, offer.orderHash));
  } catch (e) {
    return { kind: 'not-signed', reason: reasonOf(e) };
  }
  const rec: SignedRecord = { identity: identityOf(offer.chainId, offer.order.signer as Hex), chainId: offer.chainId, order: offer.order, orderHash: offer.orderHash, signature: offer.signature };
  return listSignedOrder(indexer, rec, consent);
}
