import type { FactRow, TokenFacts } from '@vaipakam/lib/assetFacts';
import { describe, expect, it } from 'vitest';
import type { AutoLendDraft, IntentRecord } from '../autolend/autoLend';
import { curveTerm, relendOpensOn, rowDrafts, rowState, type FormFacts } from './formModel';
import { EMPTY_SETUP, type RowTyped, type SetupInput, type SetupRow } from './plan';
import { pairRoute, rowBase, rowSlot, type RowRead, type RowStart } from './rowStart';
import { draftChange, setupBlockers, splitCommon, type SetupReview } from './setupReview';

type Hex = `0x${string}`;
const USDC = '0x1111111111111111111111111111111111111111' as Hex;
const A = '0x2222222222222222222222222222222222222222' as Hex;
const B = '0x3333333333333333333333333333333333333333' as Hex;
const E6 = 10n ** 6n;
const val = <T>(value: T): FactRow<T> => ({ read: true, value });
const lost = { read: false, why: 'failed', name: null } as unknown as FactRow<never>;

const token = (over: Partial<TokenFacts> = {}): TokenFacts =>
  ({
    asset: A,
    network: { blockNumber: 1n, paused: val(false), limitsByTier: val(true), accessEnforced: val(true) },
    price: val('priced'),
    liquid: val(true),
    tiers: val({ measured: 3, proven: 2, used: 2 }),
    limit: val({ capBps: 6500, usualBps: 7000, lowered: false, pledgedRatioX100: 0n }),
    access: val('broad'),
    assetPaused: val(false),
    ...over,
  }) as TokenFacts;

const RECORD: IntentRecord = {
  active: true, maxExposure: 2000n * E6, minRateBps: 550n, maxInitLtvBps: 6000, maxDurationDays: 60, minFillAmount: 200n * E6,
  requiresKeeperAuth: false, termsSetAt: 1n, lendUntil: 0n, acceptsProRata: true, linkKind: 0, linkMarginBps: 0,
};
const start = (over: Partial<RowStart> = {}): RowStart => ({
  standard: 'erc20', slot: { kind: 'one', slot: 0, change: false }, record: null, lent: 0n, consents: null, consentsUnread: false,
  relend: { kind: 'ready', on: false, chosen: false }, instant: 'open' as never, token: token(), ...over,
});
const ready = (over: Partial<RowStart> = {}): RowRead => ({ state: 'ready', start: start(over), readAt: 1 });
const FACTS: FormFacts = { decimals: 6, maxDays: 365, today: '2027-01-10', lending: token({ asset: USDC }) };
const FIGURES: RowTyped = { exposure: '1000', ltv: '60', days: '30', rate: '8' };
const row = (collateral: Hex | null, typed: RowTyped = FIGURES, id = 1): SetupRow => ({ id, collateral, typed });
const input = (...rows: SetupRow[]): SetupInput => ({ ...EMPTY_SETUP, lending: USDC, rows });
const problem = (r: SetupRow, read: RowRead, f: FormFacts = FACTS) => rowState(input(r), r, read, f).problem;

describe('which Auto-lend a collateral acts on', () => {
  const s = (collateralAsset: Hex, slot: bigint) => ({ collateralAsset, slot }) as never;
  it('changes the one running, starts at the first place, and asks nothing when several run', () => {
    expect(rowSlot([], A)).toEqual({ kind: 'one', slot: 0, change: false });
    expect(rowSlot([s(B, 0n), s(A.toUpperCase().replace('0X', '0x') as Hex, 3n)], A)).toEqual({ kind: 'one', slot: 3, change: true });
    expect(rowSlot([s(A, 0n), s(A, 2n)], A)).toEqual({ kind: 'several', count: 2 });
  });
  it('opens on the figures recorded, and on none for a new pair', () => {
    expect(rowBase(start(), 6)).toEqual({ input: null, consents: null });
    expect(rowBase(start({ record: RECORD }), 6).input).toMatchObject({ exposure: '2000', rate: '5.5', days: '60', ltv: '60' });
  });
});

describe('whether new loans can open on a pair', () => {
  it('says so for a paused token, and for liquid collateral with no room', () => {
    expect(pairRoute(token(), token())).toBe('open');
    expect(pairRoute(token({ assetPaused: val(true) }), token())).toBe('asset-paused');
    expect(pairRoute(token(), token({ limit: val({ capBps: 0 } as never) }))).toBe('no-new-loans');
  });
  it('does not hold an unpriced token to a limit it is not asked for', () => {
    expect(pairRoute(token(), token({ liquid: val(false), limit: val({ capBps: 0 } as never) }))).toBe('open');
  });
  it('says it does not know when a needed row was not read', () => {
    expect(pairRoute(token(), token({ liquid: lost }))).toBe('unknown');
    expect(pairRoute(token(), token({ limit: lost }))).toBe('unknown');
  });
});

describe('what keeps a row from the review', () => {
  it('names each reason, and none for a row that can go on', () => {
    expect(problem(row(null), { state: 'reading' })).toBe('none');
    expect(problem(row(USDC), { state: 'reading' })).toBe('same-as-lending');
    expect(problem(row(A), { state: 'reading' })).toBe('reading');
    expect(problem(row(A), { state: 'failed', error: 'x', retry: () => {} })).toBe('failed');
    expect(problem(row(A), ready({ standard: 'erc721' }))).toBe('not-token');
    expect(problem(row(A), ready({ slot: { kind: 'several', count: 2 } }))).toBe('several');
    expect(problem(row(A), ready({ token: token({ assetPaused: val(true) }) }))).toBe('asset-paused');
    expect(problem(row(A), ready({ token: token({ price: val('none') }) }))).toBe('no-price');
    expect(problem(row(A), ready({ token: token({ price: lost }) }))).toBeNull();
    expect(problem(row(A), ready())).toBeNull();
  });
  it('refuses the second of two equal collaterals, not the first', () => {
    const [one, two] = [row(A), row(A, FIGURES, 2)];
    expect(rowState(input(one, two), one, ready(), FACTS).problem).toBeNull();
    expect(rowState(input(one, two), two, ready(), FACTS).problem).toBe('twice');
  });
  it('lets an unread limit through: the review and the chain judge it', () => {
    expect(problem(row(A), ready({ token: token({ limit: lost }) }))).toBeNull();
  });
  it('judges no figure before the decimals and the longest term are read', () => {
    expect(rowState(input(row(A)), row(A), ready(), { ...FACTS, decimals: null }).parsed).toBeNull();
    expect(rowState(input(row(A)), row(A), ready(), { ...FACTS, maxDays: null }).parsed).toBeNull();
  });
});

describe('the confirmed rows', () => {
  const state = (r: SetupRow, over: Partial<RowStart> = {}) => rowState(input(r), r, ready(over), FACTS);
  it('carries each row with the one lending-again choice, or nothing while one is open', () => {
    const rows = rowDrafts(USDC, [state(row(A)), state(row(B, FIGURES, 2), { slot: { kind: 'one', slot: 2, change: true }, record: RECORD })], true);
    expect(rows).toHaveLength(2);
    expect(rows![1]!.draft).toMatchObject({ lending: USDC, collateral: B, slot: 2, change: true, preset: { relend: true, renewal: false } });
    expect(rowDrafts(USDC, [state(row(A)), state(row(B, {}, 2))], true)).toBeNull();
  });
  it('opens lending again on only when no running Auto-lend has it off', () => {
    const on = { kind: 'ready', on: true, chosen: true } as const;
    const off = { kind: 'ready', on: false, chosen: true } as const;
    const changing = { kind: 'one', slot: 0, change: true } as const;
    expect(relendOpensOn([start({ relend: on, slot: changing })], 'running' as never)).toBe(true);
    expect(relendOpensOn([start({ relend: on }), start({ relend: off, slot: changing })], 'running' as never)).toBe(false);
    expect(relendOpensOn([start({ relend: on }), null], 'running' as never)).toBe(false);
    expect(relendOpensOn([], 'running' as never)).toBe(false);
  });
});

describe('the rates others lent at', () => {
  it('reads the shortest published term that covers the one typed', () => {
    const terms = [90, 7, 30].map((days) => ({ days }) as never);
    expect(curveTerm(terms, 8)).toMatchObject({ days: 30 });
    expect(curveTerm(terms, 30)).toMatchObject({ days: 30 });
    expect(curveTerm(terms, 200)).toMatchObject({ days: 90 });
    expect(curveTerm([], 30)).toBeNull();
  });
});

describe('the review', () => {
  const copy = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k}|${Object.values(v).join('|')}` } as never;
  const d = (collateral: Hex) => ({ draft: { lending: USDC, collateral, slot: 0, change: false } as AutoLendDraft, calm: true });
  const review = (over: Partial<SetupReview> = {}): SetupReview =>
    ({
      draft: { lending: USDC, basis: 'add', money: 5n, renewal: null, rows: [d(A), d(B)] },
      asset: { balance: 10n, vaultSpendable: 0n, gates: { protocolPaused: false, matching: false, intents: false, keepers: false } },
      change: { now: 0n, added: 5n, after: 5n },
      limits: { maxSlots: 4, maxClosingDays: 8 }, renewalMissing: false, pastLimit: null, tooManySteps: null, rows: [], verdict: { kind: 'ok' }, ...over,
    }) as unknown as SetupReview;
  const names = (r: SetupReview) => setupBlockers(r, null, copy).map((x) => x.split('|')[0]);

  it('works the addition out from the balance it reads', () => {
    expect(draftChange({ basis: 'add', money: 5n }, 3n)).toEqual({ now: 3n, added: 5n, after: 8n });
    expect(draftChange({ basis: 'reach', money: 5n }, 3n)).toEqual({ now: 3n, added: 2n, after: 5n });
    expect(draftChange({ basis: 'reach', money: 5n }, 9n)).toEqual({ now: 9n, added: 0n, after: 9n });
    expect(draftChange({ basis: 'add', money: null }, 3n)).toEqual({ now: 3n, added: 0n, after: 3n });
  });
  it('names what stops the whole setup', () => {
    expect(names(review())).toEqual([]);
    expect(names(review({ renewalMissing: true }))).toEqual(['setupLend.renewalNeeded']);
    expect(names(review({ asset: { balance: 1n, vaultSpendable: 0n, gates: { protocolPaused: false, matching: false, intents: false, keepers: false } } as never }))).toEqual(['autoLend.blockBalance']);
    expect(names(review({ pastLimit: { row: 1, limit: 'slots' } }))).toEqual(['setupLend.pastSlots']);
    expect(names(review({ tooManySteps: 1 }))).toEqual(['setupLend.tooManySteps']);
    expect(names(review({ verdict: { kind: 'refused', code: 'X', reason: 'why' } as never }))).toEqual(['autoLend.blockRefused']);
    expect(names(review({ verdict: { kind: 'unreadable', reason: 'why' } }))).toEqual(['flow.unreadable']);
  });
  it('states a line every row shares once, and keeps the rest with its row', () => {
    expect(splitCommon([['a', 'b'], ['b', 'c']])).toEqual({ common: ['b'], own: [['a'], ['c']] });
    expect(splitCommon([['a']])).toEqual({ common: ['a'], own: [[]] });
    expect(splitCommon([])).toEqual({ common: [], own: [] });
  });
});
