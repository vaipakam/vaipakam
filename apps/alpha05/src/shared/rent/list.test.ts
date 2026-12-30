import { describe, expect, it } from 'vitest';
import type { NftStake } from '../nft/nftStake';
import type { Protection } from '../protection/payout';
import { listParams, parseUnits, type ListDraft } from './listModel';
import { listReceipt } from './listReceipt';
import { listBlockers, listChangedBetween, listCost, listPromptCount, rentalListPair, type ListReview } from './listReview';

type Hex = `0x${string}`;

const NFT: Hex = '0x5555555555555555555555555555555555555555';
const USDC: Hex = '0x6666666666666666666666666666666666666666';
const ME: Hex = '0x1111111111111111111111111111111111111111';
const DIAMOND: Hex = '0x3333333333333333333333333333333333333333';
const ZERO: Hex = '0x0000000000000000000000000000000000000000';
const VAULT: Hex = '0x7777777777777777777777777777777777777777';
const OFF: Protection = { enabled: false, locked: false, delaySeconds: 0, requireCosign: false, retired: false, controller: '0x0000000000000000000000000000000000000000' };

/** Where the NFT stands: in the wallet, which has a vault, unless a test says otherwise. */
function stake(over: Partial<NftStake> = {}): NftStake {
  return {
    asset: NFT,
    standard: 'erc721',
    tokenId: 42n,
    quantity: 1n,
    account: ME,
    exists: true,
    inWallet: 1n,
    vault: VAULT,
    inVault: 0n,
    protection: OFF,
    blockNumber: 1n,
    ...over,
  };
}

/** A copy stand-in that returns the key, so a test reads which line was chosen. */
const copy = {
  text: (k: string) => k,
  format: (k: string) => k,
} as unknown as Parameters<typeof listBlockers>[2];

/** An ERC-721 token listed at 2 USDC a day for 10 days, pro-rata, open until cancelled. */
function draft(over: Partial<ListDraft> = {}): ListDraft {
  return { nft: NFT, standard: 'erc721', tokenId: 42n, quantity: 1n, payment: USDC, dailyFee: 2_000_000n, days: 10n, fullTerm: false, expiresAt: 0n, ...over };
}

function review(over: Partial<ListReview> = {}): ListReview {
  const d = over.draft ?? draft();
  return {
    identity: 'w',
    account: ME,
    diamond: DIAMOND,
    draft: d,
    params: listParams(d),
    stake: stake(),
    transfer: { kind: 'moves', blockNumber: 1n },
    paymentClass: 'liquid',
    bufferBps: 500n,
    graceSeconds: 86_400n,
    maxDurationDays: 365n,
    protocolShareBps: 200n,
    vault: ZERO,
    renterRecord: 'kept',
    verdict: { kind: 'ok' },
    readAt: 1,
    ...over,
  };
}

describe('listParams', () => {
  it('lends the NFT with one daily fee, no collateral and no rate', () => {
    const p = listParams(draft({ fullTerm: true }));
    expect(p).toMatchObject({ offerType: 0, lendingAsset: NFT, assetType: 1, tokenId: 42n, quantity: 1n, amount: 2_000_000n, amountMax: 2_000_000n, prepayAsset: USDC, useFullTermInterest: true });
    expect(p).toMatchObject({ collateralAsset: ZERO, collateralAmount: 0n, collateralAmountMax: 0n, interestRateBps: 0n, interestRateBpsMax: 0n, creatorRiskAndTermsConsent: true });
  });
  it('carries the quantity of an ERC-1155 token', () => {
    expect(listParams(draft({ standard: 'erc1155', quantity: 5n }))).toMatchObject({ assetType: 2, quantity: 5n });
    expect(parseUnits('0')).toBeNull();
    expect(parseUnits(' 3 ')).toBe(3n);
  });
  it('names the payment token as the pair the risk check judges', () => {
    expect(rentalListPair(draft())).toMatchObject({ lendAsset: NFT, lendType: 1, lendTokenId: 42n, collAsset: ZERO, collType: 0, prepayAsset: USDC });
  });
});

describe('listBlockers', () => {
  it('opens nothing when the wallet holds the NFT, and counts its send, and a vault to create first', () => {
    expect(listBlockers(review(), null, copy)).toEqual([]);
    expect(listPromptCount(review())).toBe(2);
    expect(listPromptCount(review({ stake: stake({ vault: null }) }))).toBe(3);
    expect(listPromptCount(review({ stake: stake({ inWallet: 0n, inVault: 1n }) }))).toBe(2);
  });
  it('says when the token does not exist or another wallet holds it', () => {
    expect(listBlockers(review({ stake: stake({ exists: false, inWallet: 0n }) }), null, copy)).toEqual(['nftSend.blockNoToken']);
    expect(listBlockers(review({ stake: stake({ inWallet: 0n }) }), null, copy)).toEqual(['nftSend.blockNotHeld']);
  });
  it('counts what one place holds of an ERC-1155 token', () => {
    const r = review({ draft: draft({ standard: 'erc1155', quantity: 5n }), stake: stake({ standard: 'erc1155', quantity: 5n, inWallet: 3n }) });
    expect(listBlockers(r, null, copy)).toEqual(['nftSend.blockUnits']);
  });
  it('words a refusal for an owner, names a risk step, and refuses a distrusted payment token', () => {
    expect(listBlockers(review({ verdict: { kind: 'refused', code: 'VpfiNotAllowedAsRentalPrepay', reason: 'x' } }), null, copy)).toEqual(['rentList.blockRefused']);
    expect(listBlockers(review({ verdict: { kind: 'refused', code: 'RiskTierTooLow', reason: 'x' } }), null, copy)).toEqual(['risk.blockTier']);
    expect(listBlockers(review({ paymentClass: 'distrusted' }), null, copy)).toEqual(['rentList.blockDistrusted']);
  });
});

describe('listChangedBetween', () => {
  it('names the buffer, the verdict and the token when each moved, and nothing when nothing did', () => {
    expect(listChangedBetween(review(), review(), copy)).toBeNull();
    expect(listChangedBetween(review(), review({ bufferBps: 700n }), copy)).toBe('rent.changedBuffer');
    expect(listChangedBetween(review(), review({ verdict: { kind: 'refused', code: 'X', reason: 'x' } }), copy)).toBe('rentList.changedVerdict');
    expect(listChangedBetween(review(), review({ stake: stake({ inVault: 1n }) }), copy)).toBe('request.changedToken');
  });
});

describe('listReceipt', () => {
  it('moves the NFT out, binds the buffer the listing fixes now, and states what a renter pays', () => {
    const r = review();
    expect(listCost(r)).toMatchObject({ rent: 20_000_000n, buffer: 1_000_000n, total: 21_000_000n, bufferFrom: 'listing' });
    const receipt = listReceipt(r, null, copy);
    expect(receipt.rows[0]).toMatchObject({ label: 'rentList.rowLock', movesOut: true, binding: true });
    expect(receipt.rows.find((x) => x.label === 'rent.rowBuffer')).toMatchObject({ value: { text: 'rentList.buffer' }, binding: true });
    expect(receipt.rows.find((x) => x.label === 'rentList.rowEarn')?.value).toMatchObject({ text: 'rentList.earn' });
    expect(receipt.rows.find((x) => x.label === 'rent.rowRule')?.value).toMatchObject({ text: 'rentList.ruleProRata' });
    expect(receipt.consequences).toContain('rentList.loseOpen');
    expect(receipt.prompts).toBe(2);
  });
  it('says when the protocol share could not be read, and where the token rests if the step after its send stops', () => {
    const r = review({
      protocolShareBps: null,
      draft: draft({ standard: 'erc1155', quantity: 2n, expiresAt: 1_900_000_000n }),
      stake: stake({ standard: 'erc1155', quantity: 2n, inWallet: 2n }),
    });
    const receipt = listReceipt(r, null, copy);
    expect(receipt.rows.find((x) => x.label === 'rentList.rowEarn')?.value).toMatchObject({ text: 'rentList.earnUnread' });
    expect(receipt.consequences).toContain('rentList.loseLapse');
    expect(receipt.consequences).toContain('nftSend.afterStop');
    expect(receipt.prompts).toBe(2);
  });
});

describe('the collection’s record of the renter (#5062)', () => {
  it('is a line of the review, never a block, and a new answer reads as a change', () => {
    const seen = review({ renterRecord: 'kept' });
    const gone = review({ renterRecord: 'none' });
    expect(listReceipt(gone, null, copy).rows.find((x) => x.label === 'renterRecord.row')?.value).toMatchObject({ text: 'renterRecord.ownerNone' });
    expect(listBlockers(gone, null, copy)).toEqual(listBlockers(seen, null, copy));
    expect(listChangedBetween(seen, gone, copy)).toBe('renterRecord.changed');
  });
});
