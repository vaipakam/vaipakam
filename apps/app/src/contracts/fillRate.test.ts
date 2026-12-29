import { describe, expect, it, vi } from 'vitest';
import type { Address } from 'viem';
import { copy } from '../content/copy';
import { rateFieldsOf, rateMovedAgainst, rateToSign, readFillRate, type RateSource } from './fillRate';

const ASSET = '0x1111111111111111111111111111111111111111' as Address;
const DIAMOND = '0x2222222222222222222222222222222222222222' as Address;

const offer = (over: Partial<RateSource> = {}): RateSource => ({
  offerType: 0,
  assetType: 0,
  lendingAsset: ASSET,
  interestRateBps: 500,
  interestRateBpsMax: 1000,
  linkKind: 1,
  linkMarginBps: -25,
  ...over,
});
const client = (answer: readonly [bigint, bigint, number]) => {
  const readContract = vi.fn(async (_args: unknown) => answer);
  return { client: { readContract } as never, readContract };
};

describe('rateFieldsOf', () => {
  it('reads the typed role rate: a lender’s floor, a borrower’s ceiling, a rental’s one rate', () => {
    expect(rateFieldsOf(offer()).typedRoleRateBps).toBe(500n);
    expect(rateFieldsOf(offer({ offerType: 1 })).typedRoleRateBps).toBe(1000n);
    expect(rateFieldsOf(offer({ offerType: 1, assetType: 1 })).typedRoleRateBps).toBe(500n);
  });
  it('reads a signed order’s text fields, and no link where none is carried', () => {
    const f = rateFieldsOf(offer({ interestRateBps: '625', linkKind: '2', linkMarginBps: '-25' }));
    expect(f).toMatchObject({ typedLoBps: 625n, linkKind: 2, linkMarginBps: -25 });
    expect(rateFieldsOf(offer({ linkKind: undefined })).linkKind).toBe(0);
    expect(rateFieldsOf(offer({ assetType: 1 })).linkKind).toBe(0);
  });
});

describe('readFillRate', () => {
  it('reads nothing for an offer with no link', async () => {
    const c = client([0n, 0n, 0]);
    expect(await readFillRate(c.client, DIAMOND, rateFieldsOf(offer({ linkKind: 0 })), 30n)).toEqual({ rateBps: 500n });
    expect(c.readContract).not.toHaveBeenCalled();
  });
  it('takes a lender’s effective floor and a borrower’s effective ceiling, asked with the offer’s values', async () => {
    const c = client([710n, 900n, 0]);
    expect(await readFillRate(c.client, DIAMOND, rateFieldsOf(offer()), 30n)).toEqual({ rateBps: 710n });
    expect(await readFillRate(c.client, DIAMOND, rateFieldsOf(offer({ offerType: 1 })), 30n)).toEqual({ rateBps: 900n });
    expect(c.readContract.mock.calls[0]![0]).toMatchObject({
      functionName: 'effectiveRateBounds',
      args: [ASSET, 30n, 1, -25, true, 500n, 1000n],
    });
  });
  it('names a link that gives no rate', async () => {
    expect(await readFillRate(client([500n, 1000n, 1]).client, DIAMOND, rateFieldsOf(offer()), 30n)).toEqual({
      refusal: 'rateReferenceUnavailable',
    });
  });
});

describe('rateToSign', () => {
  const linked = rateFieldsOf(offer());
  const borrowerOffer = rateFieldsOf(offer({ offerType: 1 }));
  const sign = (fields: typeof linked, reviewedBps: bigint, rateBps: bigint) =>
    rateToSign({ fields, reviewedBps, readLive: async () => ({ rateBps }) });

  it('signs a linked offer at the reviewed rate, never its typed limit', async () => {
    expect(await sign(linked, 710n, 710n)).toBe(710n);
    expect(await sign(borrowerOffer, 900n, 900n)).toBe(900n);
  });
  it('keeps the reviewed rate as the limit when the live rate is better for the acceptor', async () => {
    expect(await sign(linked, 710n, 690n)).toBe(710n);
    expect(await sign(borrowerOffer, 900n, 950n)).toBe(900n);
  });
  it('refuses when the rate has moved against the acceptor', async () => {
    await expect(sign(linked, 710n, 711n)).rejects.toThrow(copy.match.termsChanged);
    await expect(sign(borrowerOffer, 900n, 899n)).rejects.toThrow(copy.match.termsChanged);
    expect(rateMovedAgainst(true, 710n, 710n)).toBe(false);
  });
  it('refuses by name when the link gives no rate, and signs nothing on a failed read', async () => {
    await expect(
      rateToSign({ fields: linked, reviewedBps: 710n, readLive: async () => ({ refusal: 'rateRangeEmpty' }) }),
    ).rejects.toThrow(copy.errors.acceptBlocked.rateRangeEmpty);
    await expect(
      rateToSign({ fields: linked, reviewedBps: 710n, readLive: async () => { throw new Error('rpc'); } }),
    ).rejects.toThrow('rpc');
  });
  it('signs an unlinked offer’s typed rate and reads nothing', async () => {
    const readLive = vi.fn();
    expect(await rateToSign({ fields: rateFieldsOf(offer({ linkKind: 0 })), reviewedBps: 710n, readLive })).toBe(500n);
    expect(readLive).not.toHaveBeenCalled();
  });
});
