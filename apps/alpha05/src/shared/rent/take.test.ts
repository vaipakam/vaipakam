import { describe, expect, it } from 'vitest';
import type { NftStake } from '../nft/nftStake';
import type { Protection } from '../protection/payout';
import type { SingleOffer } from '../offers/acceptTerms';
import type { AcceptPreview } from '../offers/reads';
import { takeReceipt } from './takeReceipt';
import { isRentRequest, takeBlockers, takeChangedBetween, takeCost, takePromptCount, type TakeReview } from './takeReview';

type Hex = `0x${string}`;

const NFT: Hex = '0x5555555555555555555555555555555555555555';
const USDC: Hex = '0x6666666666666666666666666666666666666666';
const ME: Hex = '0x1111111111111111111111111111111111111111';
const RENTER: Hex = '0x2222222222222222222222222222222222222222';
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

const copy = {
  text: (k: string) => k,
  format: (k: string) => k,
} as unknown as Parameters<typeof takeBlockers>[2];

/** A renter's request for ERC-721 #42 at 2 USDC a day for 10 days, pro-rata. */
function offer(over: Partial<SingleOffer> = {}): SingleOffer {
  return {
    id: 7n,
    creator: RENTER,
    offerType: 1,
    lendingAsset: NFT,
    amount: 2_000_000n,
    amountMax: 2_000_000n,
    interestRateBps: 0n,
    interestRateBpsMax: 0n,
    collateralKind: 'single',
    collateralAsset: ZERO,
    collateralAmount: 0n,
    durationDays: 10n,
    assetType: 1,
    tokenId: 42n,
    quantity: 1n,
    prepayAsset: USDC,
    useFullTermInterest: false,
    ...over,
  } as SingleOffer;
}

function review(over: Partial<TakeReview> = {}): TakeReview {
  return {
    identity: 'w',
    account: ME,
    diamond: DIAMOND,
    offerId: 7n,
    offer: offer(),
    counterparty: { holder: (over.offer ?? offer()).creator, creator: (over.offer ?? offer()).creator },
    state: 'open',
    preview: { effectivePrincipal: 2_000_000n, error: 'None' } as AcceptPreview,
    linkedLoanId: 0n,
    riskTermsHash: '0x01',
    stake: stake(),
    transfer: { kind: 'moves', blockNumber: 1n },
    nftClass: 'illiquid',
    prepayClass: 'liquid',
    graceSeconds: 86_400n,
    requestBufferBps: 500n,
    todayBufferBps: 600n,
    protocolShareBps: 200n,
    vault: ZERO,
    renterRecord: 'kept',
    gate: 0,
    creatorGate: 0,
    readAt: 1,
    ...over,
  };
}

describe('isRentRequest', () => {
  it('is a renter-side rental, never an owner’s listing or a loan', () => {
    expect(isRentRequest(offer())).toBe(true);
    expect(isRentRequest(offer({ offerType: 0 }))).toBe(false);
    expect(isRentRequest(offer({ assetType: 0 }))).toBe(false);
  });
});

describe('takeBlockers', () => {
  it('opens when the wallet holds the NFT, and counts its send, and a vault to create first', () => {
    const r = review();
    expect(takeBlockers(r, null, copy)).toEqual([]);
    expect(takeCost(r)).toMatchObject({ rent: 20_000_000n, buffer: 1_000_000n, total: 21_000_000n, bufferFrom: 'listing' });
    expect(takePromptCount(r)).toBe(2);
    expect(takePromptCount(review({ stake: stake({ vault: null }) }))).toBe(3);
    expect(takePromptCount(review({ stake: stake({ inVault: 1n }) }))).toBe(2);
  });
  it('says when the token does not exist, another wallet holds it, or too few units are held', () => {
    expect(takeBlockers(review({ stake: stake({ exists: false, inWallet: 0n }) }), null, copy)).toEqual(['nftSend.blockNoToken']);
    expect(takeBlockers(review({ stake: stake({ inWallet: 0n }) }), null, copy)).toEqual(['nftSend.blockNotHeld']);
    const multi = review({ offer: offer({ assetType: 2, quantity: 5n }), stake: stake({ standard: 'erc1155', quantity: 5n, inWallet: 3n }) });
    expect(takeBlockers(multi, null, copy)).toEqual(['nftSend.blockUnits']);
  });
  it('words the protocol’s refusal and the state for an owner, and names a renter-side gate', () => {
    expect(takeBlockers(review({ preview: { effectivePrincipal: 2_000_000n, error: 'OfferAlreadyAccepted' } as AcceptPreview }), null, copy)).toEqual(['rentTake.err.OfferAlreadyAccepted']);
    expect(takeBlockers(review({ state: 'cancelled' }), null, copy)).toEqual(['rentTake.blockState']);
    expect(takeBlockers(review({ creatorGate: 2 }), null, copy)).toEqual(['rentTake.blockCreatorGate']);
    expect(takeBlockers(review({ gate: 1 }), null, copy)).toEqual(['risk.blockTier']);
  });
});

describe('takeChangedBetween', () => {
  it('names what moved, and nothing when nothing did', () => {
    expect(takeChangedBetween(review(), review(), copy)).toBeNull();
    expect(takeChangedBetween(review(), review({ state: 'accepted' }), copy)).toBe('rentTake.changedRequest');
    expect(takeChangedBetween(review(), review({ protocolShareBps: 300n }), copy)).toBe('accept.changedClass');
    expect(takeChangedBetween(review(), review({ stake: stake({ inVault: 1n }) }), copy)).toBe('request.changedToken');
  });
});

describe('takeReceipt', () => {
  it('moves the NFT out, names the renter, and states what is already in the renter’s vault', () => {
    const receipt = takeReceipt(review(), null, copy);
    expect(receipt.rows[0]).toMatchObject({ label: 'rentList.rowLock', movesOut: true, binding: true });
    expect(receipt.rows.find((x) => x.label === 'rentTake.rowRenter')?.value).toMatchObject({ text: RENTER });
    expect(receipt.rows.find((x) => x.label === 'rentTake.rowHeld')?.value).toMatchObject({ text: 'rentTake.held' });
    expect(receipt.rows.find((x) => x.label === 'rent.rowBuffer')).toMatchObject({ value: { text: 'rentTake.bufferRequest' }, binding: true });
    expect(receipt.rows.find((x) => x.label === 'rentList.rowEarn')).toMatchObject({ value: { text: 'rentTake.earn' }, binding: true });
    expect(receipt.consequences).toContain('rentTake.loseHeld');
    expect(receipt.prompts).toBe(2);
  });
  it('says when the share is unread, when no buffer was recorded, and where the token rests if the step after its send stops', () => {
    const receipt = takeReceipt(
      review({ protocolShareBps: null, requestBufferBps: 0n, offer: offer({ assetType: 2, quantity: 2n }), stake: stake({ standard: 'erc1155', quantity: 2n, inWallet: 2n }) }),
      null,
      copy,
    );
    expect(receipt.rows.find((x) => x.label === 'rentList.rowEarn')?.value).toMatchObject({ text: 'rentTake.earnUnread' });
    expect(receipt.consequences).toContain('rentTake.loseBufferToday');
    expect(receipt.consequences).toContain('nftSend.afterStop');
    expect(receipt.prompts).toBe(2);
  });
});

describe('the collection’s record of the renter (#5062)', () => {
  it('is a line of the review, never a block, and a new answer reads as a change', () => {
    const seen = review({ renterRecord: 'kept' });
    const gone = review({ renterRecord: 'none' });
    expect(takeReceipt(gone, null, copy).rows.find((x) => x.label === 'renterRecord.row')?.value).toMatchObject({ text: 'renterRecord.ownerNone' });
    expect(takeBlockers(gone, null, copy)).toEqual(takeBlockers(seen, null, copy));
    expect(takeChangedBetween(seen, gone, copy)).toBe('renterRecord.changed');
  });
});
