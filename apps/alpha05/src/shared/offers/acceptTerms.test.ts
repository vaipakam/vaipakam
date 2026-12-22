import { describe, expect, it } from 'vitest';
import { decodeAbiParameters, keccak256, encodeAbiParameters, hashTypedData, type Abi, type AbiFunction } from 'viem';
import { OfferAcceptFacetABI } from '@vaipakam/contracts/abis';
import { ACCEPT_TERMS_TYPES, OFFER_BORROWER, ZERO_ADDRESS, acceptSigningRequest, buildAcceptTerms, directOfferKey, freshNonce, roleTerms } from './acceptTerms';

import { BORROWER, LENDER, TLIQ, offer } from './testOffer';

type Hex = `0x${string}`;

describe('the signed accept terms', () => {
  it('are signed as the Accept commitment in the acceptor vault\'s domain', () => {
    const vault: Hex = '0x00000000000000000000000000000000000000aa';
    const terms = buildAcceptTerms(offer(), { acceptor: BORROWER, linkedLoanId: 0n, riskTermsHash: `0x${'00'.repeat(32)}`, nonce: 7n, deadline: 99n, illiquidLending: false, illiquidCollateral: false });
    const req = acceptSigningRequest(terms, 84532, vault);
    expect(req.domain).toEqual({ name: 'Vaipakam Vault', version: '1', chainId: 84532, verifyingContract: vault });
    expect(req.primaryType).toBe('Accept');
    const m = req.message as Record<string, unknown>;
    // The vault header carries the nonce and deadline; the acceptor is the vault's owner, not a field.
    expect(m.nonce).toBe(7n);
    expect(m.deadline).toBe(99n);
    expect('acceptor' in m).toBe(false);
    expect(m.offerKey).toBe(terms.offerKey);
    expect(m.amount).toBe(terms.amount);
    // The old Diamond domain is gone: another vault is another digest.
    const other = acceptSigningRequest(terms, 84532, '0x00000000000000000000000000000000000000bb');
    expect(hashTypedData(req as never)).not.toBe(hashTypedData(other as never));
  });

  it('carry the same fields, in order, as the acceptOffer argument', () => {
    const fn = (OfferAcceptFacetABI as Abi).find((x): x is AbiFunction => x.type === 'function' && x.name === 'acceptOffer');
    const tuple = fn?.inputs[1] as { components?: readonly { name?: string; type: string }[] } | undefined;
    expect(tuple?.components?.map((c) => `${c.type} ${c.name}`)).toEqual(ACCEPT_TERMS_TYPES.AcceptTerms.map((f) => `${f.type} ${f.name}`));
  });

  it('key a direct offer by its id, hashed', () => {
    const k = directOfferKey(7n);
    expect(k).toBe(keccak256(encodeAbiParameters([{ type: 'uint256' }], [7n])));
    expect(decodeAbiParameters([{ type: 'uint256' }], encodeAbiParameters([{ type: 'uint256' }], [7n]))[0]).toBe(7n);
  });

  it('bind the lender offer at its upper amount and its floor rate', () => {
    expect(roleTerms(offer())).toEqual({ amount: 2n * 10n ** 18n, rateBps: 500n });
    expect(roleTerms(offer({ offerType: OFFER_BORROWER }))).toEqual({ amount: 1n * 10n ** 18n, rateBps: 900n });
  });

  it('copy every stored field and name an illiquid leg only when the review showed it', () => {
    const ctx = {
      acceptor: BORROWER,
      linkedLoanId: 0n,
      riskTermsHash: `0x${'ab'.repeat(32)}` as Hex,
      nonce: 9n,
      deadline: 100n,
      illiquidLending: false,
      illiquidCollateral: false,
    };
    const m = buildAcceptTerms(offer(), ctx);
    expect(m).toMatchObject({
      acceptor: BORROWER,
      offerCreator: LENDER,
      offerKey: directOfferKey(7n),
      amount: 2n * 10n ** 18n,
      interestRateBps: 500n,
      collateralAmount: 5000n * 10n ** 18n,
      durationDays: 30n,
      allowsPartialRepay: true,
      riskAndTermsConsent: true,
      acknowledgedIlliquidLendingAsset: ZERO_ADDRESS,
      acknowledgedIlliquidCollateralAsset: ZERO_ADDRESS,
      acceptorFull: false,
      acceptorMaxCStar: 0n,
    });
    expect(Object.keys(m).sort()).toEqual(ACCEPT_TERMS_TYPES.AcceptTerms.map((f) => f.name).sort());
    // #4475 — a borrower acceptor's bound rides in the signed terms; none
    // given signs none.
    expect(m).toMatchObject({ minLiquidationLtvBps: 0, maxLiqDiscountBps: 10_000 });
    expect(buildAcceptTerms(offer(), { ...ctx, stampBound: { minLiquidationLtvBps: 8_000, maxLiqDiscountBps: 350 } })).toMatchObject({
      minLiquidationLtvBps: 8_000,
      maxLiqDiscountBps: 350,
    });
    const shown = buildAcceptTerms(offer(), { ...ctx, illiquidCollateral: true });
    expect(shown.acknowledgedIlliquidCollateralAsset).toBe(TLIQ);
    expect(shown.acknowledgedIlliquidLendingAsset).toBe(ZERO_ADDRESS);
  });

  it('sign a sale take against the running loan, not the listing', () => {
    const ctx = {
      acceptor: BORROWER,
      linkedLoanId: 4n,
      riskTermsHash: `0x${'ab'.repeat(32)}` as Hex,
      nonce: 9n,
      deadline: 100n,
      illiquidLending: false,
      illiquidCollateral: false,
      sale: { principal: 7n, collateralAmount: 11n, durationDays: 90n },
    };
    const m = buildAcceptTerms(offer(), ctx);
    expect(m).toMatchObject({ amount: 7n, collateralAmount: 11n, durationDays: 90n, linkedLoanId: 4n, interestRateBps: 500n });
  });

  it('draw a 128-bit nonce from the random source', () => {
    expect(freshNonce((b) => b.fill(0xff))).toBe(2n ** 128n - 1n);
    expect(freshNonce((b) => b.fill(0))).toBe(0n);
  });
});

describe('a rate-linked offer', () => {
  const ctx = { acceptor: BORROWER, linkedLoanId: 0n, riskTermsHash: `0x${'00'.repeat(32)}` as Hex, nonce: 1n, deadline: 9n, illiquidLending: false, illiquidCollateral: false };
  it('is signed at the reviewed rate on either side', () => {
    expect(buildAcceptTerms(offer({ rateLinked: true }), { ...ctx, reviewedRateBps: 640n }).interestRateBps).toBe(640n);
    expect(buildAcceptTerms(offer({ rateLinked: true, offerType: OFFER_BORROWER }), { ...ctx, reviewedRateBps: 640n }).interestRateBps).toBe(640n);
  });
  it('is never signed without one', () => {
    expect(() => buildAcceptTerms(offer({ rateLinked: true }), ctx)).toThrow();
  });
  it('changes nothing for an offer with no link', () => {
    expect(buildAcceptTerms(offer(), { ...ctx, reviewedRateBps: 640n }).interestRateBps).toBe(500n);
  });
});
