/**
 * #4145 part 2b — a lender's own share of money lent, per lending asset: the
 * shared answer parser, the pure daily sampler, and the route against the
 * migrated schema (every answer it returns is run through the parser).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { createSqliteD1 } from './helpers/sqliteD1';
import type { Env } from '../src/env';
import { buildLenderShare, lenderAt, type ShareEvent, type ShareInput } from '../src/statement/lenderShare';
import { handleLenderShare, parseLenderShareParams, signedOfferOf } from '../src/statement/lenderShareRoute';
import {
  LenderOwnShareAnswerError,
  dayMarks,
  ownShareBps,
  parseLenderOwnShareAnswer,
} from '@vaipakam/lib/lenderOwnShareAnswer';

/** An open caller budget (#4157); the refusal cases replace it. */
const OPEN = { limit: async () => ({ success: true }) };

const DAY = 86_400;
const CHAIN = 84532;
const ME = '0x' + 'a1'.repeat(20);
const OTHER = '0x' + 'a2'.repeat(20);
const USDC = '0x' + 'ee'.repeat(20);
const DAI = '0x' + 'dd'.repeat(20);
const WETH = '0x' + 'cc'.repeat(20);
/** A UTC midnight. */
const T0 = Date.parse('2026-03-01T00:00:00Z') / 1000;

let li = 0;
const ev = (blockAt: number, kind: string, args: Record<string, unknown>, block = blockAt): ShareEvent => ({
  block,
  logIndex: li++,
  blockAt,
  kind,
  args,
});

function input(over: Partial<ShareInput>): ShareInput {
  return {
    chainId: CHAIN,
    wallet: ME,
    from: T0,
    to: T0 + 4 * DAY,
    readTo: T0 + 10 * DAY,
    loanAssets: new Map(),
    acquisitions: [],
    events: [],
    pinned: new Map(),
    loanLenderTokens: new Map(),
    // Offers 3, 4 and 5 carry recorded tokens no transfer moves.
    offerTokens: new Map([[3, '1003'], [4, '1004'], [5, '1005']]),
    signedOffers: [],
    ...over,
  };
}

/** Run an answer through the parser, as the app does. */
const checked = (i: ShareInput) => parseLenderOwnShareAnswer(JSON.parse(JSON.stringify(buildLenderShare(i))), i);

describe('lender own share: the rule', () => {
  it('floors the share and has none when nothing was counted', () => {
    expect(ownShareBps(1n, 2n)).toBe(3333);
    expect(ownShareBps(0n, 0n)).toBeNull();
    expect(ownShareBps(5n, 0n)).toBe(10_000);
  });

  it('samples the 00:00 UTC moments inside the period', () => {
    expect(dayMarks(T0, T0 + 2 * DAY)).toEqual([T0, T0 + DAY]);
    expect(dayMarks(T0 + 1, T0 + DAY + 1)).toEqual([T0 + DAY]);
  });
});

describe('lender own share: the parser', () => {
  const good = () => ({
    chainId: CHAIN,
    wallet: ME,
    from: T0,
    to: T0 + 2 * DAY,
    notice: 'past-facts-not-a-forecast',
    rule: 'daily-0000-utc-lent-over-lent-plus-waiting',
    daysInPeriod: 2,
    daysLeftOut: [],
    assets: [{ lendingAsset: USDC, daysCounted: 2, lentSum: '1', waitingSum: '3', shareBps: 2500, daysLeftOut: [] }],
  });
  const part = (b: unknown) => {
    try {
      parseLenderOwnShareAnswer(b, { chainId: CHAIN, wallet: ME, from: T0, to: T0 + 2 * DAY });
      return null;
    } catch (e) {
      if (e instanceof LenderOwnShareAnswerError) return e.part;
      throw e;
    }
  };

  it('accepts a consistent answer', () => expect(part(good())).toBeNull());
  it('refuses a stated share its sums do not give', () => {
    const b = good();
    b.assets[0]!.shareBps = 2600;
    expect(part(b)).toBe('assets[0].shareBps');
  });
  it('refuses more days than the period holds', () => {
    const b = good();
    b.assets[0]!.daysCounted = 3;
    expect(part(b)).toBe('assets[0].days');
  });
  it('refuses an answer for another wallet or period', () => {
    expect(part({ ...good(), wallet: OTHER })).toBe('wallet');
    expect(part({ ...good(), to: T0 + 3 * DAY, daysInPeriod: 3 })).toBe('to');
  });
  it('refuses a day count that does not match the period', () => expect(part({ ...good(), daysInPeriod: 3 })).toBe('daysInPeriod'));
  it('refuses a whole-day reason on an asset row', () => {
    const b = good() as Record<string, unknown> & { assets: Array<Record<string, unknown>> };
    b.assets[0]!.daysLeftOut = [{ reason: 'index-not-past', days: 1 }];
    b.assets[0]!.daysCounted = 1;
    b.assets[0]!.lentSum = '1';
    b.assets[0]!.waitingSum = '3';
    expect(part(b)).toBe('assets[0].daysLeftOut[0].reason');
  });
  it('refuses assets out of order and a forecast notice', () => {
    const b = good();
    b.assets.push({ ...b.assets[0]!, lendingAsset: DAI });
    expect(part(b)).toBe('assets[1].lendingAsset');
    expect(part({ ...good(), notice: 'forecast' })).toBe('notice');
  });
});

describe('lender own share: who held the lender side', () => {
  const acq = (wallet: string, fromAt: number, block: number | null = null, logIndex: number | null = null) => ({
    loanId: 1,
    wallet,
    fromAt,
    block,
    logIndex,
  });
  it('is the latest acquisition at or before the moment', () => {
    const a = [acq(ME, T0), acq(OTHER, T0 + DAY)];
    expect(lenderAt(a, T0 - 1, ME)).toBe('none');
    expect(lenderAt(a, T0, ME)).toBe('me');
    expect(lenderAt(a, T0 + DAY, ME)).toBe('other');
  });
  it('never orders a same-second group by its rows: a return within the second keeps only the first arrival', () => {
    // ME, OTHER, then ME again in one second: the record keeps ME's first
    // arrival (log 1) and OTHER's (log 2), which would name OTHER.
    expect(lenderAt([acq(ME, T0, 5, 1), acq(OTHER, T0, 5, 2)], T0, ME)).toBe('unknown');
    expect(lenderAt([acq(ME, T0), acq(OTHER, T0, 5, 2)], T0, ME)).toBe('unknown');
  });
  it('places a same-second group by the token\'s last transfer in that second', () => {
    const g = [acq(ME, T0, 5, 1), acq(OTHER, T0, 5, 2)];
    expect(lenderAt(g, T0, ME, { to: ME, at: T0 })).toBe('me');
    expect(lenderAt(g, T0, ME, { to: OTHER, at: T0 })).toBe('other');
    // A transfer from another second, or to a wallet outside the group, places nothing.
    expect(lenderAt(g, T0, ME, { to: ME, at: T0 - 1 })).toBe('unknown');
    expect(lenderAt(g, T0, ME, { to: '0x' + 'a3'.repeat(20), at: T0 })).toBe('unknown');
  });
});

describe('lender own share: the daily samples', () => {
  const held = { loanId: 7, wallet: ME, fromAt: T0 + 1, block: null, logIndex: null };
  const opened = (at: number, principal = '1000') => ev(at, 'LoanInitiated', { loanId: '7', principal });
  const usdcLoan = new Map([[7, { asset: USDC, assetType: 0 }]]);

  it('sums lent over lent plus waiting across the days that held either', () => {
    // Day 0 (T0): an offer of 300 waits. Day 1: the loan of 1000 is open and
    // the offer is half filled (150 waits). Day 2: repaid in part to 400. Day
    // 3: closed; the offer is cancelled — nothing, so not counted.
    const events = [
      ev(T0 - 10, 'OfferCreatedDetails', { offerId: '3', creator: ME, lendingAsset: USDC, fields: { offerType: 0, assetType: 0, amount: '300', amountMax: '0', expiresAt: 0 } }),
      opened(T0 + 1),
      ev(T0 + 2, 'OfferAccepted', { offerId: '3', newAmountFilled: '150', newAccepted: false }),
      ev(T0 + DAY + 5, 'PartialRepaid', { loanId: '7', newPrincipal: '400' }),
      ev(T0 + 2 * DAY + 5, 'LoanStatusChanged', { loanId: '7', from: 0, to: 1 }),
      ev(T0 + 2 * DAY + 6, 'OfferCanceled', { offerId: '3' }),
    ];
    const a = checked(input({ events, acquisitions: [held], loanAssets: usdcLoan }));
    expect(a.daysInPeriod).toBe(4);
    expect(a.daysLeftOut).toEqual([]);
    expect(a.assets).toEqual([
      { lendingAsset: USDC, daysCounted: 3, lentSum: '1400', waitingSum: '600', shareBps: 7000, daysLeftOut: [] },
    ]);
  });

  it('counts a range offer up to its larger amount', () => {
    const events = [
      ev(T0 - 10, 'OfferCreatedDetails', { offerId: '3', creator: ME, lendingAsset: USDC, fields: { offerType: 0, assetType: 0, amount: '100', amountMax: '500', expiresAt: T0 + DAY } }),
    ];
    const a = checked(input({ events }));
    // Expired at the second mark.
    expect(a.assets[0]).toMatchObject({ daysCounted: 1, waitingSum: '500', shareBps: 0 });
  });

  it('leaves out an offset offer, a borrower offer and another wallet\'s offer', () => {
    const fields = { offerType: 0, assetType: 0, amount: '100', amountMax: '0', expiresAt: 0 };
    const events = [
      ev(T0 - 10, 'OfferCreatedDetails', { offerId: '3', creator: ME, lendingAsset: USDC, fields }),
      ev(T0 - 10, 'OffsetOfferCreated', { originalLoanId: '1', newOfferId: '3' }),
      ev(T0 - 10, 'OfferCreatedDetails', { offerId: '4', creator: ME, lendingAsset: USDC, fields: { ...fields, offerType: 1 } }),
      ev(T0 - 10, 'OfferCreatedDetails', { offerId: '5', creator: OTHER, lendingAsset: USDC, fields }),
    ];
    expect(checked(input({ events })).assets).toEqual([]);
  });

  it('counts the lending balance only while an Auto-lend slot is active and Auto-lend is on', () => {
    const events = [
      ev(T0 - 10, 'LendingBalanceSet', { owner: ME, lendingAsset: USDC, balance: '800', openRoom: '0' }),
      ev(T0 - 5, 'LenderIntentSet', { owner: ME, lendingAsset: USDC, collateralAsset: WETH, slot: 0, maxExposure: '1000', lendUntil: T0 + 3 * DAY }),
      ev(T0 - 4, 'LenderIntentEnabledSet', { enabled: true }),
      ev(T0 + DAY + 1, 'LenderIntentEnabledSet', { enabled: false }),
      ev(T0 + 2 * DAY + 1, 'LenderIntentEnabledSet', { enabled: true }),
    ];
    // Day 0 counts, day 1 off, day 2 counts (a whole day left), day 3 within a day of lend-until.
    expect(checked(input({ events })).assets[0]).toMatchObject({ daysCounted: 2, waitingSum: '1600' });
  });

  it('stops counting a slot\'s balance once less than a day is left before its lend-until time', () => {
    const events = [
      ev(T0 - 10, 'LendingBalanceSet', { owner: ME, lendingAsset: USDC, balance: '800', openRoom: '0' }),
      ev(T0 - 5, 'LenderIntentSet', { owner: ME, lendingAsset: USDC, collateralAsset: WETH, slot: 0, maxExposure: '1000', lendUntil: T0 + DAY + 3600 }),
      ev(T0 - 4, 'LenderIntentEnabledSet', { enabled: true }),
    ];
    // Day 0 has more than a day left; day 1 has an hour.
    expect(checked(input({ events })).assets[0]).toMatchObject({ daysCounted: 1, waitingSum: '800' });
  });

  it('treats Auto-lend as off until a recorded setting turns it on, as the network starts', () => {
    const events = [
      ev(T0 - 10, 'LendingBalanceSet', { owner: ME, lendingAsset: USDC, balance: '800', openRoom: '0' }),
      ev(T0 - 5, 'LenderIntentSet', { owner: ME, lendingAsset: USDC, collateralAsset: WETH, slot: 0, maxExposure: '1000', lendUntil: 0 }),
      ev(T0 + 2 * DAY + 1, 'LenderIntentEnabledSet', { enabled: true }),
    ];
    // Days 0..2 off; day 3 on.
    expect(checked(input({ events })).assets[0]).toMatchObject({ daysCounted: 1, waitingSum: '800' });
  });

  it('lowers a basket loan by each step that repaid principal, and not by a settlement that closed it', () => {
    const steps = [
      ev(T0 + 10, 'BasketReduced', { loanId: '7', principalRepaid: '300' }),
      ev(T0 + DAY + 10, 'BasketRepaySettled', { loanId: '7', kind: 5, principalPaid: '100' }),
      ev(T0 + 2 * DAY + 10, 'BasketRepaySettled', { loanId: '7', kind: 7, principalPaid: '50' }),
      // A close: the loan's status ends it, never this figure.
      ev(T0 + 3 * DAY + 10, 'BasketRepaySettled', { loanId: '7', kind: 4, principalPaid: '550' }),
    ];
    const a = checked(input({ events: [opened(T0 - 5), ...steps], acquisitions: [held], loanAssets: usdcLoan, to: T0 + 5 * DAY }));
    // Held from after day 0: 700, 600, 550, 550.
    expect(a.assets[0]).toMatchObject({ daysCounted: 4, lentSum: '2400' });
  });

  it('does not take a basket reduce off twice when a match read at the block\'s end already holds it', () => {
    const m = ev(T0 + 10, 'InternalMatchExecuted', { loanIdA: '7', loanIdB: '9', loanIdC: '0' });
    const reduce = ev(T0 + 10, 'BasketReduced', { loanId: '7', principalRepaid: '100' });
    const pinned = new Map([[`7|${m.block}|${m.logIndex}`, 500n]]);
    const a = checked(input({ events: [opened(T0 - 5), m, reduce], acquisitions: [held], loanAssets: usdcLoan, pinned, to: T0 + 2 * DAY }));
    expect(a.assets[0]).toMatchObject({ daysCounted: 1, lentSum: '500' });
  });

  it('counts the one lending balance while a basket slot can fill, once however many slots share it', () => {
    const on = [
      ev(T0 - 10, 'LendingBalanceSet', { owner: ME, lendingAsset: USDC, balance: '800', openRoom: '0' }),
      ev(T0 - 4, 'LenderIntentEnabledSet', { enabled: true }),
      ev(T0 - 3, 'BasketSlotSet', { owner: ME, lendingAsset: USDC, slot: 0, terms: { maxExposure: '1000', lendUntil: '0' }, assets: [WETH, DAI] }),
    ];
    const pair = ev(T0 - 2, 'LenderIntentSet', { owner: ME, lendingAsset: USDC, collateralAsset: WETH, slot: 0, maxExposure: '1000', lendUntil: 0 });
    const cancelled = ev(T0 + DAY + 1, 'BasketSlotCancelled', { owner: ME, lendingAsset: USDC, slot: 0 });
    // Days 0 and 1 with the basket slot alone; none after its cancel.
    expect(checked(input({ events: [...on, cancelled] })).assets[0]).toMatchObject({ daysCounted: 2, waitingSum: '1600' });
    // With a pair slot of the same number beside it, the balance counts once, and the pair slot outlives the cancel.
    expect(checked(input({ events: [...on, pair, cancelled] })).assets[0]).toMatchObject({ daysCounted: 4, waitingSum: '3200' });
  });

  it('does not take a reduction off twice when a match read at the block\'s end already holds it', () => {
    const m = ev(T0 + 10, 'InternalMatchExecuted', { loanIdA: '7', loanIdB: '9', loanIdC: '0' });
    const liq = ev(T0 + 10, 'LoanPartiallyLiquidated', { loanId: '7', principalRepaid: '100' });
    // A later block's reduction is taken off as usual.
    const liq2 = ev(T0 + DAY + 10, 'LoanPartiallyLiquidated', { loanId: '7', principalRepaid: '50' });
    const pinned = new Map([[`7|${m.block}|${m.logIndex}`, 500n]]);
    const a = checked(input({ events: [opened(T0 + 1), m, liq, liq2], acquisitions: [held], loanAssets: usdcLoan, pinned, to: T0 + 3 * DAY }));
    // Day 1: 500 (not 400). Day 2: 450.
    expect(a.assets[0]).toMatchObject({ daysCounted: 2, lentSum: '950' });
  });

  it('leaves out a sample at the index cursor\'s own second', () => {
    const events = [ev(T0 - 10, 'OfferCreatedDetails', { offerId: '3', creator: ME, lendingAsset: USDC, fields: { offerType: 0, assetType: 0, amount: '100', amountMax: '0', expiresAt: 0 } })];
    const a = checked(input({ events, readTo: T0 + DAY, to: T0 + 2 * DAY }));
    expect(a.daysLeftOut).toEqual([{ reason: 'index-not-past', days: 1 }]);
    expect(a.assets[0]).toMatchObject({ daysCounted: 1 });
  });

  it('leaves an offer\'s days out when its token id is not recorded', () => {
    const fields = { offerType: 0, assetType: 0, amount: '100', amountMax: '0', expiresAt: T0 + DAY };
    const events = [ev(T0 - 10, 'OfferCreatedDetails', { offerId: '3', creator: ME, lendingAsset: USDC, fields })];
    expect(checked(input({ events, offerTokens: new Map() })).assets[0]).toMatchObject({
      daysCounted: 0,
      daysLeftOut: [{ reason: 'holder-not-placed', days: 1 }],
    });
  });

  it('counts a signed offer during its signature deadline\'s own second', () => {
    const so = { orderHash: '0x' + '11'.repeat(32), lendingAsset: USDC, amount: '100', amountMax: '0', createdAt: T0 - 10, endedAt: null, endKnown: true, expiresAt: 0, deadline: T0 + DAY };
    // Day 0 and day 1 (the deadline second itself) count; day 2 is past it.
    expect(checked(input({ signedOffers: [so], to: T0 + 3 * DAY })).assets[0]).toMatchObject({ daysCounted: 2, waitingSum: '200' });
  });

  it('counts an offer for whoever held its position token, from its transfers', () => {
    const fields = { offerType: 0, assetType: 0, amount: '100', amountMax: '0', expiresAt: 0 };
    const offerTokens = new Map([[3, '33'], [4, '44']]);
    const events = [
      // ME's offer 3, sent to OTHER after day 1's moment.
      ev(T0 - 10, 'OfferCreatedDetails', { offerId: '3', creator: ME, lendingAsset: USDC, fields }),
      ev(T0 - 10, 'Transfer', { from: '0x' + '0'.repeat(40), to: ME, tokenId: '33' }),
      ev(T0 + DAY + 1, 'Transfer', { from: ME, to: OTHER, tokenId: '33' }),
      // OTHER's offer 4 of 200, received by ME after day 2's moment.
      ev(T0 - 10, 'OfferCreatedDetails', { offerId: '4', creator: OTHER, lendingAsset: USDC, fields: { ...fields, amount: '200' } }),
      ev(T0 + 2 * DAY + 1, 'Transfer', { from: OTHER, to: ME, tokenId: '44' }),
    ];
    // Days 0, 1: 100 (offer 3). Day 2: nothing. Day 3: 200 (offer 4).
    expect(checked(input({ events, offerTokens })).assets[0]).toMatchObject({ daysCounted: 3, waitingSum: '400' });
  });

  it('places a same-second lender side by the lender token\'s transfers', () => {
    const acqs = [
      { loanId: 7, wallet: ME, fromAt: T0 + 1, block: 2, logIndex: 1 },
      { loanId: 7, wallet: OTHER, fromAt: T0 + 1, block: 2, logIndex: 2 },
    ];
    const events = [
      opened(T0 + 1),
      ev(T0 + 1, 'Transfer', { from: ME, to: OTHER, tokenId: '70' }, 2),
      ev(T0 + 1, 'Transfer', { from: OTHER, to: ME, tokenId: '70' }, 2),
    ];
    const base = { events, acquisitions: acqs, loanAssets: usdcLoan, to: T0 + 2 * DAY };
    expect(checked(input({ ...base, loanLenderTokens: new Map([[7, '70']]) })).assets[0]).toMatchObject({ daysCounted: 1, lentSum: '1000' });
    // Without the token's transfers the holder is not placed.
    expect(checked(input(base)).assets[0]).toMatchObject({ daysCounted: 0, daysLeftOut: [{ reason: 'holder-not-placed', days: 1 }] });
  });

  it('takes the principal after an internal match from the pinned read, and leaves the day out without one', () => {
    const m1 = ev(T0 + 10, 'InternalMatchExecuted', { loanIdA: '9', loanIdB: '7', loanIdC: '0' });
    const m2 = ev(T0 + DAY + 10, 'InternalMatchExecuted', { loanIdA: '7', loanIdB: '9', loanIdC: '0' });
    const events = [opened(T0 + 1), m1, m2];
    const pinned = new Map([[`7|${m1.block}|${m1.logIndex}`, 600n]]);
    const a = checked(input({ events, acquisitions: [held], loanAssets: usdcLoan, pinned, to: T0 + 3 * DAY }));
    // Day 0: not yet held. Day 1: 600 after the first match. Day 2: the
    // principal after the second match was not read.
    expect(a.assets).toEqual([
      {
        lendingAsset: USDC,
        daysCounted: 1,
        lentSum: '600',
        waitingSum: '0',
        shareBps: 10_000,
        daysLeftOut: [{ reason: 'principal-after-match-not-read', days: 1 }],
      },
    ]);
  });

  it('leaves out a loan sold away, and stops at the moment the lender side moved', () => {
    const acqs = [held, { loanId: 7, wallet: OTHER, fromAt: T0 + DAY + 3, block: null, logIndex: null }];
    const a = checked(input({ events: [opened(T0 + 1)], acquisitions: acqs, loanAssets: usdcLoan }));
    expect(a.assets[0]).toMatchObject({ daysCounted: 1, lentSum: '1000' });
  });

  it('leaves out a held loan whose opening it never read', () => {
    const a = checked(input({ acquisitions: [held], loanAssets: usdcLoan, to: T0 + 2 * DAY }));
    expect(a.assets[0]).toMatchObject({ daysCounted: 0, daysLeftOut: [{ reason: 'loan-principal-unknown', days: 1 }] });
  });

  it('leaves the whole day out when a held loan\'s asset is unknown, and every day past the index', () => {
    const a = checked(input({ events: [opened(T0 + 1)], acquisitions: [held], readTo: T0 + 2 * DAY + 1 }));
    expect(a.daysLeftOut).toEqual([
      { reason: 'loan-asset-unknown', days: 2 },
      { reason: 'index-not-past', days: 1 },
    ]);
    expect(a.assets).toEqual([]);
  });

  it('counts a signed offer until it ends, less its fills', () => {
    const so = {
      orderHash: '0x' + '11'.repeat(32),
      lendingAsset: USDC,
      amount: '500',
      amountMax: '0',
      createdAt: T0 - 5,
      endedAt: T0 + 2 * DAY + 1,
      endKnown: true,
      expiresAt: 0,
      deadline: 0,
    };
    const events = [ev(T0 + DAY - 3, 'SignedOfferMatched', { orderHash: so.orderHash, fillAmount: '200' })];
    // Days 0, 1, 2: 500, 300, 300 — ended before day 3.
    expect(checked(input({ events, signedOffers: [so] })).assets[0]).toMatchObject({ daysCounted: 3, waitingSum: '1100' });
    // An end only bounded: the days before the bound are not known.
    const bounded = checked(input({ events, signedOffers: [{ ...so, endKnown: false }] })).assets[0];
    expect(bounded).toMatchObject({ daysCounted: 0, daysLeftOut: [{ reason: 'offer-amount-unknown', days: 3 }] });
  });

  it('reads a signed fill that names only its loan by the loan\'s principal', () => {
    const so = {
      orderHash: '0x' + '22'.repeat(32),
      lendingAsset: USDC,
      amount: '500',
      amountMax: '0',
      createdAt: T0 - 5,
      endedAt: null,
      endKnown: true,
      expiresAt: 0,
      deadline: 0,
    };
    const events = [opened(T0 + 1, '200'), ev(T0 + 1, 'SignedOfferFilled', { orderHash: so.orderHash, loanId: '7' })];
    const a = checked(input({ events, acquisitions: [held], loanAssets: usdcLoan, signedOffers: [so], to: T0 + 2 * DAY }));
    // Day 0: 500 waiting. Day 1: 200 lent, 300 waiting.
    expect(a.assets[0]).toMatchObject({ daysCounted: 2, lentSum: '200', waitingSum: '800' });
  });
});

describe('lender own share: the signed book row', () => {
  const row = {
    order_hash: '0xAB',
    lending_asset: USDC,
    amount: '1',
    amount_max: '0',
    created_at: 10,
    updated_at: 50,
    status: 'cancelled',
    expires_at: 0,
    deadline: 0,
    replay_pending_through: null,
    ended_block_at: 40,
  };
  it('ends at the chain time of the event that ended it', () =>
    expect(signedOfferOf(row)).toMatchObject({ orderHash: '0xab', endedAt: 40, endKnown: true }));
  it('bounds the end by when the book saw it when that event is not found', () =>
    expect(signedOfferOf({ ...row, ended_block_at: null })).toMatchObject({ endedAt: 50, endKnown: false }));
  it('knows no end while a rebuild is pending', () =>
    expect(signedOfferOf({ ...row, status: 'active', replay_pending_through: 9 })).toMatchObject({ endedAt: null, endKnown: false }));
});

describe('lender own share: the route', () => {
  const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
  const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

  function setup(done = 1) {
    const h = createSqliteD1(MIGRATIONS);
    const insert = (table: string, row: Record<string, unknown>) => {
      const cols = Object.keys(row);
      h.db
        .prepare(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
        .run(...(Object.values(row) as (string | number | null)[]));
    };
    let log = 0;
    const event = (o: { block: number; at: number; kind: string; loanId?: number; offerId?: number; args: Record<string, unknown>; wallets?: string[] }) => {
      const logIndex = log++;
      insert('activity_events', {
        chain_id: CHAIN,
        block_number: o.block,
        log_index: logIndex,
        tx_hash: `0x${o.block.toString(16)}`,
        kind: o.kind,
        loan_id: o.loanId ?? null,
        offer_id: o.offerId ?? null,
        args_json: JSON.stringify(o.args),
        block_at: o.at,
      });
      for (const w of o.wallets ?? []) insert('activity_participants', { chain_id: CHAIN, block_number: o.block, log_index: logIndex, wallet: w });
      return logIndex;
    };
    insert('indexer_cursor', { chain_id: CHAIN, kind: 'ingested-before-time', last_block: T0 + 2 * DAY + 100, updated_at: T0 });
    insert('activity_participants_state', { chain_id: CHAIN, through_block: 10_000, through_log: 0, done });
    const env = { DB: h.d1, STATEMENT_RATELIMIT: OPEN, RPC_BASE_SEPOLIA: 'http://127.0.0.1:9' } as unknown as Env;
    return { env, event, insert };
  }

  const get = (env: Env, qs: string, address = ME) =>
    handleLenderShare(new Request(`https://x/statements/${address}/lender-share?${qs}`), env, address);

  it('refuses bad parameters by name', () => {
    const u = (qs: string) => new URL(`https://x/?${qs}`);
    expect(parseLenderShareParams(u('chainId=84532&from=2026-03-01&to=2026-03-02'), 'nope')).toEqual({ error: 'bad-address' });
    expect(parseLenderShareParams(u('from=2026-03-01&to=2026-03-02'), ME)).toEqual({ error: 'chain-required' });
    expect(parseLenderShareParams(u('chainId=84532&from=2026-03-01&to=2027-03-03'), ME)).toEqual({ error: 'period-over-one-year' });
  });

  it('takes the caller budget first: a spent budget is 429, a missing limiter 503 (#4157)', async () => {
    const { env } = setup();
    const qs = `chainId=${CHAIN}&from=${T0}&to=${T0 + 4 * DAY}`;
    const spent = { ...env, STATEMENT_RATELIMIT: { limit: async () => ({ success: false }) } } as unknown as Env;
    expect((await get(spent, qs)).status).toBe(429);
    const missing = { ...env, STATEMENT_RATELIMIT: undefined } as unknown as Env;
    expect((await get(missing, qs)).status).toBe(503);
  });

  it('states no figure while the participant index is incomplete', async () => {
    const { env } = setup(0);
    const r = await get(env, `chainId=${CHAIN}&from=${T0}&to=${T0 + 4 * DAY}`);
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: 'index-incomplete' });
  });

  it('reads the loans, offers, balance and pinned principal, and answers what the parser accepts', async () => {
    const { env, event, insert } = setup();
    // Loan 7: ME lends 1000 USDC, opened before the period.
    insert('loan_participants', { chain_id: CHAIN, loan_id: 7, wallet: ME, role: 'lender', from_at: T0 - DAY, last_event_block: 1, last_event_log_index: 0 });
    event({ block: 1, at: T0 - DAY, kind: 'LoanInitiated', loanId: 7, args: { loanId: '7', principal: '1000' } });
    event({ block: 1, at: T0 - DAY, kind: 'LoanInitiatedDetails', args: { loanId: '7', details: { principalAsset: USDC, assetType: 0 } } });
    // A match names loan 7 second; the pinned read says 600 after it.
    const mi = event({ block: 2, at: T0 + 10, kind: 'InternalMatchExecuted', loanId: 9, args: { loanIdA: '9', loanIdB: '7', loanIdC: '0' } });
    insert('loan_principal_at_match', { chain_id: CHAIN, loan_id: 7, block_number: 2, log_index: mi, principal: '600' });
    // ME's lender offer of 400 DAI, filed under its offer.
    event({ block: 0, at: T0 - DAY, kind: 'OfferCreatedDetails', offerId: 3, args: { offerId: '3', creator: ME, lendingAsset: DAI, fields: { offerType: 0, assetType: 0, amount: '400', amountMax: '0', expiresAt: 0 } }, wallets: [ME] });
    insert('offer_position_token', { chain_id: CHAIN, offer_id: 3, token_id: '33' });
    event({ block: 3, at: T0 + DAY + 1, kind: 'OfferCanceled', offerId: 3, args: { offerId: '3' } });
    // The answer: days 0..3 of a four-day period; the index has read to day 2.
    const r = await get(env, `chainId=${CHAIN}&from=${T0}&to=${T0 + 4 * DAY}`);
    expect(r.status).toBe(200);
    const a = parseLenderOwnShareAnswer(await r.json(), { chainId: CHAIN, wallet: ME, from: T0, to: T0 + 4 * DAY });
    expect(a.daysLeftOut).toEqual([{ reason: 'index-not-past', days: 1 }]);
    expect(a.assets).toEqual([
      // Open at days 0 and 1, cancelled after day 1's moment.
      { lendingAsset: DAI, daysCounted: 2, lentSum: '0', waitingSum: '800', shareBps: 0, daysLeftOut: [] },
      // Day 0 at 00:00 is before the match (1000), days 1 and 2 after it (600).
      { lendingAsset: USDC, daysCounted: 3, lentSum: '2200', waitingSum: '0', shareBps: 10_000, daysLeftOut: [] },
    ]);
  });

  it('reads a basket loan\'s principal steps and the wallet\'s basket slot from the index', async () => {
    const { env, event, insert } = setup();
    insert('loan_participants', { chain_id: CHAIN, loan_id: 7, wallet: ME, role: 'lender', from_at: T0 - DAY, last_event_block: 1, last_event_log_index: 0 });
    event({ block: 1, at: T0 - DAY, kind: 'LoanInitiated', loanId: 7, args: { loanId: '7', principal: '1000' } });
    event({ block: 1, at: T0 - DAY, kind: 'LoanInitiatedDetails', args: { loanId: '7', details: { principalAsset: USDC, assetType: 0 } } });
    event({ block: 2, at: T0 + 10, kind: 'BasketReduced', loanId: 7, args: { loanId: '7', principalRepaid: '300' } });
    event({ block: 3, at: T0 + 20, kind: 'BasketRepaySettled', loanId: 7, args: { loanId: '7', kind: 5, principalPaid: '100' } });
    event({ block: 1, at: T0 - DAY, kind: 'LendingBalanceSet', args: { owner: ME, lendingAsset: USDC, balance: '800', openRoom: '0' }, wallets: [ME] });
    event({ block: 1, at: T0 - DAY, kind: 'LenderIntentEnabledSet', args: { enabled: true } });
    event({ block: 1, at: T0 - DAY, kind: 'BasketSlotSet', args: { owner: ME, lendingAsset: USDC, slot: 0, terms: { maxExposure: '1000', lendUntil: '0' } }, wallets: [ME] });
    event({ block: 4, at: T0 + 30, kind: 'BasketSlotCancelled', args: { owner: ME, lendingAsset: USDC, slot: 0 }, wallets: [ME] });
    const r = await get(env, `chainId=${CHAIN}&from=${T0}&to=${T0 + 2 * DAY}`);
    const a = parseLenderOwnShareAnswer(await r.json(), { chainId: CHAIN, wallet: ME, from: T0, to: T0 + 2 * DAY });
    // Day 0: 1000 lent, 800 waiting. Day 1: 600 lent, the slot cancelled.
    expect(a.assets).toMatchObject([{ lendingAsset: USDC, daysCounted: 2, lentSum: '1600', waitingSum: '800' }]);
  });

  it('leaves out a signed order still held for named takers, and counts it once anyone may take it (Codex #4884 r5)', async () => {
    const { env, insert } = setup();
    // The index has read to T0 + 2 days + 100 s. Order A is open to anyone;
    // order B opens to anyone only after that, so its amount stays private.
    const order = (hash: string, amount: string, publicFrom: number) =>
      insert('signed_offers', {
        chain_id: CHAIN, order_hash: hash, signer: ME, order_json: '{"collateralAssetIlliquid":false}', signature: '0xsig',
        offer_type: 0, lending_asset: USDC, collateral_asset: WETH, duration_days: 30,
        asset_type: 0, collateral_asset_type: 0, interest_rate_bps: 500, interest_rate_bps_max: 500,
        amount, amount_max: '0', collateral_amount: '1', collateral_amount_max: '1',
        fill_mode: 0, expires_at: 0, deadline: 0, nonce: '1', status: 'active', filled_amount: '0',
        created_at: T0 - DAY, updated_at: T0 - DAY, public_from: publicFrom, min_term_days: 1,
      });
    order('0x' + '31'.repeat(32), '500', 0);
    order('0x' + '32'.repeat(32), '700', T0 + 3 * DAY);
    const q = `chainId=${CHAIN}&from=${T0}&to=${T0 + 2 * DAY}`;
    const held = parseLenderOwnShareAnswer(await (await get(env, q)).json(), { chainId: CHAIN, wallet: ME, from: T0, to: T0 + 2 * DAY });
    expect(held.assets).toEqual([{ lendingAsset: USDC, daysCounted: 2, lentSum: '0', waitingSum: '1000', shareBps: 0, daysLeftOut: [] }]);
  });

  it('finds an offer the wallet received by its token, and counts it only from the transfer', async () => {
    const { env, event, insert } = setup();
    // OTHER's offer 5 of 300 DAI (token 55), sent to ME after day 1's moment.
    insert('offer_position_token', { chain_id: CHAIN, offer_id: 5, token_id: '55' });
    event({ block: 0, at: T0 - DAY, kind: 'OfferCreatedDetails', args: { offerId: '5', creator: OTHER, lendingAsset: DAI, fields: { offerType: 0, assetType: 0, amount: '300', amountMax: '0', expiresAt: 0 } }, wallets: [OTHER] });
    event({ block: 0, at: T0 - DAY, kind: 'Transfer', args: { from: '0x' + '0'.repeat(40), to: OTHER, tokenId: '55' }, wallets: [OTHER] });
    event({ block: 4, at: T0 + DAY + 1, kind: 'Transfer', args: { from: OTHER, to: ME, tokenId: '55' }, wallets: [OTHER, ME] });
    const q = `chainId=${CHAIN}&from=${T0}&to=${T0 + 2 * DAY + 1}`;
    const mine = parseLenderOwnShareAnswer(await (await get(env, q)).json(), { chainId: CHAIN, wallet: ME, from: T0, to: T0 + 2 * DAY + 1 });
    expect(mine.assets).toEqual([{ lendingAsset: DAI, daysCounted: 1, lentSum: '0', waitingSum: '300', shareBps: 0, daysLeftOut: [] }]);
    const theirs = parseLenderOwnShareAnswer(await (await get(env, q, OTHER)).json(), { chainId: CHAIN, wallet: OTHER, from: T0, to: T0 + 2 * DAY + 1 });
    expect(theirs.assets).toEqual([{ lendingAsset: DAI, daysCounted: 2, lentSum: '0', waitingSum: '600', shareBps: 0, daysLeftOut: [] }]);
  });
});
