import { describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { recoverTypedDataAddress } from 'viem';
import {
  needsPublicationConsent,
  signedOfferPublicationDigest,
  signedOfferPublicationTypedData,
} from './signedOfferPublication';

const maker = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const DIAMOND = '0x00000000000000000000000000000000000000d1';
const HASH = `0x${'ab'.repeat(32)}` as const;
const ZERO = '0x0000000000000000000000000000000000000000';

describe('the maker\'s publication messages (#4810)', () => {
  it('signs under the deployment\'s signed-offer domain, so a consent for one deployment does nothing on another', async () => {
    const typed = signedOfferPublicationTypedData('PublishSignedOffer', 84532, DIAMOND, HASH);
    expect(typed.domain).toEqual({ name: 'Vaipakam SignedOffer', version: '1', chainId: 84532, verifyingContract: DIAMOND });
    const signature = await maker.signTypedData(typed as never);
    expect(await recoverTypedDataAddress({ ...(typed as never), signature })).toBe(maker.address);
    expect(signedOfferPublicationDigest('PublishSignedOffer', 84532, DIAMOND, HASH)).not.toBe(
      signedOfferPublicationDigest('PublishSignedOffer', 421614, DIAMOND, HASH),
    );
  });

  it('keeps the consent and the withdrawal apart: each carries only its own type', () => {
    const consent = signedOfferPublicationDigest('PublishSignedOffer', 84532, DIAMOND, HASH);
    const withdrawal = signedOfferPublicationDigest('WithdrawSignedOfferPublication', 84532, DIAMOND, HASH);
    expect(consent).not.toBe(withdrawal);
    expect(Object.keys(signedOfferPublicationTypedData('WithdrawSignedOfferPublication', 1, DIAMOND, HASH).types)).toEqual([
      'WithdrawSignedOfferPublication',
    ]);
  });

  it('asks for consent only for an order that names who may take it first', () => {
    expect(needsPublicationConsent({ allowedTaker: ZERO })).toBe(false);
    expect(needsPublicationConsent({ allowedTaker: ZERO, takerRoot: `0x${'0'.repeat(64)}` })).toBe(false);
    expect(needsPublicationConsent({ allowedTaker: '0x1111111111111111111111111111111111111111' })).toBe(true);
    expect(needsPublicationConsent({ allowedTaker: ZERO, takerRoot: HASH })).toBe(true);
  });
});
