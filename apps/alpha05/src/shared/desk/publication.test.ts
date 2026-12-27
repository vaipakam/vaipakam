import { describe, expect, it } from 'vitest';
import { IndexerUnavailable, type IndexerClient, type IndexerPoster } from '../reads/world/indexerClient';
import { bookStep, publicationFrom, publicationTypedData, readPublication, scheduleOnBook, withdrawPublication } from './publication';
import type { SignedOrderWire } from './signedOrder';

type Hex = `0x${string}`;

const DIAMOND = '0x00000000000000000000000000000000000000e5' as Hex;
const HASH = `0x${'ab'.repeat(32)}` as Hex;
const ME = '0x00000000000000000000000000000000000000c3' as Hex;

const poster = (answer: { status: number; body: unknown; reference?: string | null } | Error, seen: unknown[] = []): IndexerPoster => ({
  origin: 'https://index.test',
  postJson: async (path, body) => {
    seen.push({ path, body });
    if (answer instanceof Error) throw answer;
    return { ...answer, reference: answer.reference ?? null };
  },
});

describe('the book’s publication of a private order (#4810)', () => {
  it('signs over the order hash under the deployment’s signing domain', () => {
    const t = publicationTypedData('PublishSignedOffer', 84532, DIAMOND, HASH);
    expect(t.primaryType).toBe('PublishSignedOffer');
    expect(t.message).toEqual({ orderHash: HASH });
    expect(t.domain).toMatchObject({ chainId: 84532, verifyingContract: DIAMOND });
    expect(publicationTypedData('WithdrawSignedOfferPublication', 84532, DIAMOND, HASH).primaryType).toBe('WithdrawSignedOfferPublication');
  });

  it('reads each status, and refuses a shape it cannot read', () => {
    expect(publicationFrom({ publication: 'not-held' })).toEqual({ kind: 'not-held' });
    expect(publicationFrom({ publication: 'scheduled', from: 100 })).toEqual({ kind: 'scheduled', from: 100 });
    expect(publicationFrom({ publication: 'scheduled', from: null })).toEqual({ kind: 'scheduled', from: null });
    expect(publicationFrom({ publication: 'listed', since: 5 })).toEqual({ kind: 'listed', since: 5 });
    expect(publicationFrom({ publication: 'withdrawn', at: 7 })).toEqual({ kind: 'withdrawn', at: 7 });
    expect(publicationFrom({ publication: 'rechecking', state: 'unknown' })).toEqual({ kind: 'rechecking' });
    for (const reason of ['closed', 'expired', 'earlier-format', 'term-too-short']) {
      expect(publicationFrom({ publication: 'not-listed', reason })).toEqual({ kind: 'not-listed', reason });
    }
    expect(publicationFrom({ publication: 'not-listed' })).toBeNull();
    expect(publicationFrom({ publication: 'listed' })).toBeNull();
    expect(publicationFrom({ publication: 'withdrawn', at: -1 })).toBeNull();
    expect(publicationFrom({ publication: 'other' })).toBeNull();
    expect(publicationFrom(null)).toBeNull();
  });

  it('asks by the order’s hash, and throws for an unreadable answer', async () => {
    const paths: string[] = [];
    const client = (body: unknown): IndexerClient => ({
      origin: 'https://index.test',
      getJson: async <T,>(path: string) => {
        paths.push(path);
        return body as T;
      },
    });
    expect(await readPublication(client({ publication: 'not-held' }), 84532, HASH)).toEqual({ kind: 'not-held' });
    expect(paths).toEqual([`/signed-offers/status?chainId=84532&orderHash=${HASH}`]);
    await expect(readPublication(client({ nope: 1 }), 84532, HASH)).rejects.toBeInstanceOf(IndexerUnavailable);
  });

  it('reads a withdrawal answer: done, refused with the code, or unknown', async () => {
    const seen: unknown[] = [];
    expect(await withdrawPublication(poster({ status: 201, body: { withdrawnAt: 9 } }, seen), 84532, HASH, '0x12')).toEqual({ kind: 'withdrawn', at: 9 });
    expect(seen).toEqual([{ path: '/signed-offers/withdrawal', body: { chainId: 84532, orderHash: HASH, signature: '0x12' } }]);
    expect(await withdrawPublication(poster({ status: 200, body: { withdrawnAt: 3 } }), 84532, HASH, '0x12')).toEqual({ kind: 'withdrawn', at: 3 });
    expect(await withdrawPublication(poster({ status: 404, body: { error: 'not-held' } }), 84532, HASH, '0x12')).toEqual({ kind: 'refused', code: 'not-held' });
    expect(await withdrawPublication(poster({ status: 502, body: null, reference: 'REF1' }), 84532, HASH, '0x12')).toEqual({ kind: 'unknown', reason: 'status 502', reference: 'REF1' });
    expect(await withdrawPublication(poster(new IndexerUnavailable('network', 'down', null, null, 'REF2')), 84532, HASH, '0x12')).toMatchObject({ kind: 'unknown', reference: 'REF2' });
  });

  it('signs the consent, then sends the kept order with it; a refused signature sends nothing', async () => {
    const order = { signer: ME } as unknown as SignedOrderWire;
    const offer = { chainId: 84532, order, orderHash: HASH, signature: '0xabcd' as Hex };
    const seen: unknown[] = [];
    const typed: unknown[] = [];
    const answer = await scheduleOnBook(
      poster({ status: 201, body: { orderHash: HASH } }, seen),
      offer,
      DIAMOND,
      async (t) => {
        typed.push(t);
        return '0x99';
      },
      (e) => (e as Error).message,
    );
    expect(answer).toMatchObject({ kind: 'listed', orderHash: HASH });
    expect(typed).toEqual([publicationTypedData('PublishSignedOffer', 84532, DIAMOND, HASH)]);
    expect(seen).toEqual([{ path: '/signed-offers', body: { chainId: 84532, order, signature: '0xabcd', publication: '0x99' } }]);

    const none: unknown[] = [];
    const refused = await scheduleOnBook(
      poster({ status: 201, body: {} }, none),
      offer,
      DIAMOND,
      async () => {
        throw new Error('declined');
      },
      (e) => (e as Error).message,
    );
    expect(refused).toEqual({ kind: 'not-signed', reason: 'declined' });
    expect(none).toEqual([]);
  });
});

describe('the book step a status allows', () => {
  it('lists what the book does not hold, takes off what it does, and rests on an answer', () => {
    expect(bookStep({ kind: 'not-held' })).toBe('schedule');
    expect(bookStep({ kind: 'scheduled', from: 1 })).toBe('withdraw');
    expect(bookStep({ kind: 'listed', since: 1 })).toBe('withdraw');
    expect(bookStep({ kind: 'rechecking' })).toBe('withdraw');
    expect(bookStep({ kind: 'withdrawn', at: 1 })).toBeNull();
    expect(bookStep({ kind: 'not-listed', reason: 'expired' })).toBeNull();
    expect(bookStep(undefined)).toBeNull();
  });
});
