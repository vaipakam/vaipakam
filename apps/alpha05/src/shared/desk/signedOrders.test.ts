import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, keccak256, type Log } from 'viem';
import { NO_COLLECTION, NO_RATE_LINK, NO_STAMP_BOUND, NO_DUE_BY, NO_TAKER_LIST, canonicalOrderJson } from '@vaipakam/lib/signedOfferWire';
import { cancelCall, FLOOR_STEP, measureSignedCancel, nextCancelFloor, orderSentence, signedCancelBlockers, signedCancelReceipt, targetKey, type SignedCancelReview } from './cancelSigned';
import { fillable, mySignedOrderFrom, readMySignedOrders, sharedNonces, SIGNED_OFFER, signedOrderRowFrom, standingOf, type MySignedOrder } from './mySignedOrders';
import { lapsesAt, orderHashOf, signedStake, signedStakeLeft, SIGNED_OFFER_TYPES, typedMessage, type SignedOrderWire } from './signedOrder';
import { createIndexerClient } from '../reads/world/indexerClient';

type Hex = `0x${string}`;

const WETH = '0x00000000000000000000000000000000000000a1';
const LIQ = '0x00000000000000000000000000000000000000b2';
const ME = '0x00000000000000000000000000000000000000c3';
const OTHER = '0x00000000000000000000000000000000000000d4';
const DIAMOND = '0x00000000000000000000000000000000000000e5' as Hex;
const ZERO = '0x0000000000000000000000000000000000000000';
const market = { lending: WETH as Hex, collateral: LIQ as Hex, durationDays: 30 };

function order(patch: Partial<SignedOrderWire> = {}): SignedOrderWire {
  return {
    offerType: '0',
    settingsVersion: '0',
    maxPriceMoveBps: '0',
    refCollateralPrice1e18: '0',
    refPrincipalPrice1e18: '0',
    lendingAssetIlliquid: false,
    collateralAssetIlliquid: false,
    lendingAsset: WETH,
    amount: '100000000000000000',
    amountMax: '100000000000000000',
    interestRateBps: '625',
    interestRateBpsMax: '625',
    collateralAsset: LIQ,
    collateralAmount: '500000000',
    collateralAmountMax: '500000000',
    durationDays: '30',
    assetType: '0',
    collateralAssetType: '0',
    tokenId: '0',
    quantity: '0',
    collateralTokenId: '0',
    collateralQuantity: '0',
    prepayAsset: ZERO,
    allowsPartialRepay: false,
    allowsPrepayListing: false,
    allowsParallelSale: false,
    expiresAt: '2000',
    fillMode: '1',
    periodicInterestCadence: '0',
    refinanceTargetLoanId: '0',
    useFullTermInterest: true,
    lifecycleFlex: '0',
    integrator: '0x0000000000000000000000000000000000000000',
    creatorFull: false,
    creatorMaxCStar: '0',
    creatorAllowFullDowngrade: false,
    maxTreasuryFeeBps: '200',
    maxLoanInitiationFeeBps: '20',
    allowedTaker: ZERO,
    coSigner: ZERO,
    signer: ME,
    nonce: '7',
    deadline: '2000',
    ...NO_COLLECTION,
    ...NO_RATE_LINK,
    ...NO_STAMP_BOUND,
    ...NO_DUE_BY,
    ...NO_TAKER_LIST,
    ...patch,
  };
}

/** A book row as the offer book serves it: the canonical text, parsed. */
function row(o: SignedOrderWire, hash: string = orderHashOf(o)) {
  return { orderHash: hash, signer: o.signer, order: JSON.parse(canonicalOrderJson(o)), signature: '0x', status: 'active', filledAmount: '0' };
}

const mine = (o: SignedOrderWire, replayPending = false): MySignedOrder => ({ orderHash: orderHashOf(o), order: o, replayPending });

const copy = {
  text: (k: string) => k,
  format: (k: string, v: Record<string, string>) => `${k}(${Object.values(v).join(',')})`,
};

describe('the signed order', () => {
  it('hashes as the EIP-712 struct of all 36 fields, in the contract’s order', () => {
    const names = SIGNED_OFFER_TYPES.SignedOffer.map((f) => `${f.type} ${f.name}`).join(',');
    const typeHash = keccak256(new TextEncoder().encode(`SignedOffer(${names})`));
    const o = order();
    const m = typedMessage(o);
    const manual = keccak256(
      encodeAbiParameters([{ type: 'bytes32' }, ...SIGNED_OFFER_TYPES.SignedOffer], [
        typeHash,
        ...SIGNED_OFFER_TYPES.SignedOffer.map((f) => m[f.name]),
      ] as never),
    );
    expect(orderHashOf(o)).toBe(manual);
    expect(orderHashOf(order({ nonce: '8' }))).not.toBe(manual);
  });

  it('a fill draws the whole amount for a lender and the whole collateral for a borrower', () => {
    expect(signedStake(order())).toEqual({ asset: WETH, amount: 10n ** 17n });
    expect(signedStake(order({ amountMax: '0' }))).toEqual({ asset: WETH, amount: 10n ** 17n });
    expect(signedStake(order({ offerType: '1', collateralAmountMax: '600000000' }))).toEqual({ asset: LIQ, amount: 600_000_000n });
    expect(signedStake(order({ offerType: '1', collateralAmountMax: '0' }))).toEqual({ asset: LIQ, amount: 500_000_000n });
  });

  it('ends at its expiry, or just after its deadline’s own second, whichever is first, or never', () => {
    expect(lapsesAt(order({ expiresAt: '3000', deadline: '2500' }))).toBe(2501);
    expect(lapsesAt(order({ expiresAt: '0', deadline: '2500' }))).toBe(2501);
    expect(lapsesAt(order({ expiresAt: '2500', deadline: '2500' }))).toBe(2500);
    expect(lapsesAt(order({ expiresAt: '0', deadline: '0' }))).toBeNull();
  });
});

describe('your signed orders, from the offer book', () => {
  it('keeps a row only when it is your own order on this market and its hash is the order’s own', () => {
    expect(mySignedOrderFrom(row(order()), ME, market)).toEqual(mine(order()));
    expect(mySignedOrderFrom(row(order(), `0x${'1'.repeat(64)}`), ME, market)).toBeNull();
    expect(mySignedOrderFrom(row(order({ signer: OTHER })), ME, market)).toBeNull();
    expect(mySignedOrderFrom(row(order({ durationDays: '7' })), ME, market)).toBeNull();
    expect(mySignedOrderFrom(row(order({ collateralAsset: OTHER })), ME, market)).toBeNull();
    // Not the book's wire form: an extra field, an address not lowercased.
    expect(mySignedOrderFrom({ ...row(order()), order: { ...row(order()).order, extra: 1 } }, ME, market)).toBeNull();
    expect(
      mySignedOrderFrom({ ...row(order()), order: { ...row(order()).order, lendingAsset: WETH.toUpperCase().replace('0X', '0x') } }, ME, market),
    ).toBeNull();
    expect(mySignedOrderFrom(null, ME, market)).toBeNull();
  });

  it('places a dated order on the market its term binds at now (#4734)', () => {
    const now = 1_800_000_000n;
    const dated = order({ durationDays: '0', dueBy: String(now + 30n * 86_400n + 5n) });
    expect(signedOrderRowFrom(row(dated), market, ME as Hex, now)).not.toBeNull();
    // A day later the same order binds 29 days: it leaves the 30-day market.
    expect(signedOrderRowFrom(row(dated), market, ME as Hex, now + 86_400n)).toBeNull();
  });

  it('asks the book scoped to the signer and counts what it could not read', async () => {
    const asked: string[] = [];
    const fetchImpl = (async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify({ offers: [row(order()), row(order()), row(order({ signer: OTHER })), { junk: true }], truncated: true }), {
        status: 200,
      });
    }) as unknown as typeof fetch;
    const got = await readMySignedOrders(createIndexerClient('https://book.test', fetchImpl), 84532, market, ME as Hex);
    expect(asked[0]).toContain('/signed-offers?chainId=84532&lendingAsset=0x');
    expect(asked[0]).toContain(`signer=${ME}`);
    expect(got).toEqual({ orders: [mine(order())], unread: 2, truncated: true });
  });

  it('carries the book’s re-check flag to the row, and only a true one', () => {
    expect(mySignedOrderFrom({ ...row(order()), replayPending: true }, ME as Hex, market)).toEqual(mine(order(), true));
    expect(mySignedOrderFrom({ ...row(order()), replayPending: 'yes' }, ME as Hex, market)).toEqual(mine(order()));
  });

  it('refuses an answer without an order list', async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ rows: [] }), { status: 200 })) as unknown as typeof fetch;
    await expect(readMySignedOrders(createIndexerClient('https://book.test', fetchImpl), 84532, market, ME as Hex)).rejects.toThrow('without an order list');
  });
});

describe('where the chain stands', () => {
  it('a spent ceiling, then a cancelled nonce, then the lapse, in that order', () => {
    // The ceiling here is 0.1 (amountMax); a fill or a cancel writes it whole.
    expect(standingOf(order(), 100000000000000000n, false, true, 9999)).toBe('used');
    expect(standingOf(order(), 200000000000000000n, false, false, 1)).toBe('used');
    expect(standingOf(order(), 0n, false, true, 9999)).toBe('nonce-cancelled');
    expect(standingOf(order(), 0n, false, false, 2000)).toBe('lapsed');
    expect(standingOf(order(), 0n, false, false, 1999)).toBe('open');
    // A deadline still counts during its own second.
    expect(standingOf(order({ expiresAt: '0' }), 0n, false, false, 2000)).toBe('open');
    expect(standingOf(order({ expiresAt: '0' }), 0n, false, false, 2001)).toBe('lapsed');
    expect(standingOf(order(), null, false, false, 1)).toBe('unread');
    // Cancelled, or taken whole: marked ended, whatever was lent under it.
    expect(standingOf(order(), 0n, true, false, 1)).toBe('used');
    expect(standingOf(order(), 1n, true, false, 1)).toBe('used');
    expect(standingOf(order(), 0n, null, false, 1)).toBe('unread');
    // #3327 — nonce 7 sits below a floor of 8, at the floor it does not.
    expect(standingOf(order(), 0n, false, false, 1999, 8n)).toBe('floor-cancelled');
    expect(standingOf(order(), 0n, false, false, 1999, 7n)).toBe('open');
    expect(standingOf(order(), 200000000000000000n, false, false, 1, 8n)).toBe('used');
  });

  it('a fill below the ceiling leaves the rest fillable, as the matcher allows', () => {
    expect(standingOf(order(), 1n, false, false, 1)).toBe('partly-filled');
    // amountMax of zero: the ceiling falls back to amount.
    expect(standingOf(order({ amountMax: '0' }), 99999999999999999n, false, false, 1)).toBe('partly-filled');
    expect(standingOf(order({ amountMax: '0' }), 100000000000000000n, false, false, 1)).toBe('used');
    // A burned nonce or a lapse still stops the rest.
    expect(standingOf(order(), 1n, false, true, 1)).toBe('nonce-cancelled');
    expect(standingOf(order(), 1n, false, false, 2001)).toBe('lapsed');
    expect(fillable('partly-filled')).toBe(true);
    expect(fillable('used')).toBe(false);
  });

  it('states what the rest of a partly filled order could still draw', () => {
    const lend = order({ amount: '40', amountMax: '100' });
    expect(signedStakeLeft(lend, 30n)).toEqual({ asset: WETH, amount: 70n });
    expect(signedStakeLeft(lend, 100n).amount).toBe(0n);
    // A borrower's collateral for the rest, at its own ratio, rounded up.
    const bid = order({ offerType: '1', amount: '40', amountMax: '100', collateralAmount: '20', collateralAmountMax: '50' });
    expect(signedStakeLeft(bid, 33n)).toEqual({ asset: LIQ, amount: 34n });
  });

  it('groups only open orders that share a nonce', () => {
    const a = mine(order());
    const b = mine(order({ interestRateBps: '700', interestRateBpsMax: '700' }));
    const c = mine(order({ nonce: '9' }));
    const open = new Map([a, b, c].map((o) => [o.orderHash, 'open' as const]));
    expect([...sharedNonces([a, b, c], open)]).toEqual([['7', [a, b]]]);
    expect(sharedNonces([a, b, c], new Map([...open, [b.orderHash, 'used' as const]])).size).toBe(0);
    expect(sharedNonces([a, b, c], new Map([...open, [b.orderHash, 'partly-filled' as const]])).size).toBe(1);
  });
});

describe('the on-chain cancel', () => {
  const o = mine(order());
  const review = (patch: Partial<SignedCancelReview> = {}): SignedCancelReview => ({
    identity: 'id',
    target: { kind: 'order', order: o },
    standings: { [o.orderHash]: 'open' },
    filled: { [o.orderHash]: '0' },
    dryRun: null,
    floor: null,
    readAt: 1,
    ...patch,
  });

  it('sends the order itself, or the nonce', () => {
    expect(cancelCall({ kind: 'order', order: o })).toEqual({ functionName: 'cancelSignedOffer', args: [typedMessage(o.order)] });
    expect(cancelCall({ kind: 'nonce', nonce: '7', orders: [o] })).toEqual({ functionName: 'invalidateSignedOfferNonce', args: [7n] });
    expect(targetKey({ kind: 'nonce', nonce: '7', orders: [o] })).toBe('nonce:7');
  });

  it('states the first thing in the way', () => {
    expect(signedCancelBlockers(review(), OTHER as Hex, copy)).toEqual(['signedCancel.notSigner']);
    expect(signedCancelBlockers(review({ standings: {} }), ME as Hex, copy)).toEqual(['signedCancel.unread']);
    expect(signedCancelBlockers(review({ standings: { [o.orderHash]: 'used' } }), ME as Hex, copy)).toEqual(['signedCancel.used']);
    expect(signedCancelBlockers(review({ standings: { [o.orderHash]: 'lapsed' } }), ME as Hex, copy)).toEqual(['signedCancel.lapsed']);
    expect(signedCancelBlockers(review({ target: { kind: 'nonce', nonce: '7', orders: [o] }, standings: { [o.orderHash]: 'used' } }), ME as Hex, copy)).toEqual(
      ['signedCancel.nonceNothingOpen'],
    );
    expect(signedCancelBlockers(review({ dryRun: 'unread' }), ME as Hex, copy)).toEqual(['signedCancel.dryRunUnread']);
    expect(signedCancelBlockers(review(), ME as Hex, copy)).toEqual([]);
    // A partly filled order is still cancellable: matches can draw the rest.
    expect(signedCancelBlockers(review({ standings: { [o.orderHash]: 'partly-filled' } }), ME as Hex, copy)).toEqual([]);
  });

  it('says it moves nothing, that it is the only way, and the race', () => {
    const r = signedCancelReceipt(review(), (_a, v) => v.toString(), copy);
    expect(r.prompts).toBe(1);
    expect(r.rows.map((x) => x.label)).toEqual(['signedCancel.rowOrder', 'signedCancel.rowLapses', 'signedCancel.rowDoes', 'signedCancel.rowMoves']);
    expect(r.consequences).toEqual(['signedCancel.onlyWay', 'signedCancel.race', 'signedCancel.stake(100000000000000000)']);
    const partly = signedCancelReceipt(
      review({ standings: { [o.orderHash]: 'partly-filled' }, filled: { [o.orderHash]: '30000000000000000' } }),
      (_a, v) => v.toString(),
      copy,
    );
    expect(partly.consequences[2]).toBe('signedCancel.stakeLeft(30000000000000000,100000000000000000,70000000000000000)');
  });

  it('measures the cancel from the transaction’s own logs', () => {
    const log = (eventName: 'SignedOfferCancelled' | 'SignedOfferNonceBurned', args: Record<string, unknown>, data: Hex = '0x', address: Hex = DIAMOND) =>
      ({ address, topics: encodeEventTopics({ abi: SIGNED_OFFER, eventName, args } as never), data }) as unknown as Log;
    const cancelled = log('SignedOfferCancelled', { orderHash: o.orderHash, signer: ME });
    expect(measureSignedCancel(review(), [cancelled], DIAMOND, ME as Hex, copy)).toEqual([{ status: 'done', label: 'signedCancel.legOrder' }]);
    // Another contract's log, or another order's, is not this cancel.
    expect(
      measureSignedCancel(review(), [log('SignedOfferCancelled', { orderHash: o.orderHash, signer: ME }, '0x', OTHER as Hex)], DIAMOND, ME as Hex, copy)[0]!
        .status,
    ).toBe('unknown');
    const burned = log('SignedOfferNonceBurned', { signer: ME }, encodeAbiParameters([{ type: 'uint256' }], [7n]));
    expect(measureSignedCancel(review({ target: { kind: 'nonce', nonce: '7', orders: [o] } }), [burned], DIAMOND, ME as Hex, copy)).toEqual([
      { status: 'done', label: 'signedCancel.legNonce' },
    ]);
    expect(measureSignedCancel(review({ target: { kind: 'nonce', nonce: '8', orders: [o] } }), [burned], DIAMOND, ME as Hex, copy)[0]!.status).toBe('unknown');
  });
});

describe('cancelling every order signed in this app (#4427)', () => {
  const MAX = (1n << 256n) - 1n;
  const all = (floor: SignedCancelReview['floor'], patch: Partial<SignedCancelReview> = {}): SignedCancelReview => ({
    identity: 'id',
    target: { kind: 'all' },
    standings: {},
    filled: {},
    dryRun: null,
    floor,
    readAt: 1,
    ...patch,
  });

  it('raises the floor past every nonce the app draws above it, and stops at the top', () => {
    expect(nextCancelFloor(0n)).toBe(FLOOR_STEP);
    expect(nextCancelFloor(5n)).toBe(5n + FLOOR_STEP);
    // Every draw the app makes is the floor plus a number below 2^128.
    expect(5n + FLOOR_STEP - 1n < nextCancelFloor(5n)!).toBe(true);
    // Near the top an app nonce can be MAX itself, which no floor passes.
    expect(nextCancelFloor(MAX - 3n)).toBeNull();
    expect(nextCancelFloor(MAX - FLOOR_STEP)).toBe(MAX);
    expect(nextCancelFloor(MAX - FLOOR_STEP + 1n)).toBeNull();
    expect(nextCancelFloor(MAX)).toBeNull();
  });

  it('sends the floor its review read, and refuses to guess one', () => {
    expect(cancelCall({ kind: 'all' }, '42')).toEqual({ functionName: 'cancelSignedOffersBelow', args: [42n] });
    expect(() => cancelCall({ kind: 'all' })).toThrow();
    expect(targetKey({ kind: 'all' })).toBe('all');
  });

  it('needs no listed order, only a floor it can raise', () => {
    expect(signedCancelBlockers(all('unread'), ME as Hex, copy)).toEqual(['signedCancel.floorUnread']);
    expect(signedCancelBlockers(all({ now: MAX.toString(), next: null }), ME as Hex, copy)).toEqual(['signedCancel.floorTooHigh']);
    expect(signedCancelBlockers(all({ now: '0', next: FLOOR_STEP.toString() }, { dryRun: 'unread' }), ME as Hex, copy)).toEqual(['signedCancel.dryRunUnread']);
    expect(signedCancelBlockers(all({ now: '0', next: FLOOR_STEP.toString() }), ME as Hex, copy)).toEqual([]);
  });

  it('states both floors and what the cancel cannot reach', () => {
    const r = signedCancelReceipt(all({ now: '0', next: '9' }), (_a, v) => v.toString(), copy);
    expect(r.title).toBe('signedCancel.titleAll');
    expect(r.rows.map((x) => x.label)).toEqual(['signedCancel.rowFloorNow', 'signedCancel.rowFloorNext', 'signedCancel.rowDoes', 'signedCancel.rowMoves']);
    expect(r.rows[1]!.value).toEqual({ kind: 'text', text: '9' });
    expect(r.consequences).toEqual(['signedCancel.onlyWay', 'signedCancel.race', 'signedCancel.allReach']);
  });

  it('is done only when the transaction raised this signer’s floor to the floor reviewed', () => {
    const raised = (floor: bigint, signer = ME) =>
      ({
        address: DIAMOND,
        topics: encodeEventTopics({ abi: SIGNED_OFFER, eventName: 'SignedOfferCancelFloorRaised', args: { signer } } as never),
        data: encodeAbiParameters([{ type: 'uint256' }], [floor]),
      }) as unknown as Log;
    const r = all({ now: '0', next: '9' });
    expect(measureSignedCancel(r, [raised(9n)], DIAMOND, ME as Hex, copy)).toEqual([{ status: 'done', label: 'signedCancel.legAll' }]);
    expect(measureSignedCancel(r, [raised(8n)], DIAMOND, ME as Hex, copy)[0]!.status).toBe('unknown');
    expect(measureSignedCancel(r, [raised(9n, OTHER)], DIAMOND, ME as Hex, copy)[0]!.status).toBe('unknown');
  });
});

describe('the order sentence', () => {
  const words = (_a: Hex, v: bigint) => v.toString();
  it('states an exact order as single figures', () => {
    expect(orderSentence(order(), words, copy)).toBe('signedOrders.lend(100000000000000000,6.25,30,500000000)');
  });
  it('states both ends of every range a signed order allows, low to high', () => {
    const bid = order({
      offerType: '1',
      amount: '50',
      amountMax: '80',
      interestRateBps: '500',
      interestRateBpsMax: '700',
      collateralAmount: '9',
      collateralAmountMax: '12',
    });
    expect(orderSentence(bid, words, copy)).toBe('signedOrders.borrow(signedOrders.range(50,80),signedOrders.range(5,7),30,signedOrders.range(9,12))');
    // A zero upper bound means no range: the single figure stands.
    expect(orderSentence(order({ amountMax: '0' }), words, copy)).toContain('signedOrders.lend(100000000000000000,');
  });
});
