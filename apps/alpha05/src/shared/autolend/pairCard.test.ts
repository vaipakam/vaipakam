import { describe, expect, it } from 'vitest';
import { copyEntry } from '../copy/useCopy';
import { whyText } from './LendingCards';
import type { MyAutoLend } from './myAutoLend';
import { lendingCards, mostTogether, slotKey, slotState, type AccountFacts, type PairFacts, type SlotFacts, type WhyNot } from './pairCard';

type Hex = `0x${string}`;
const USDC = '0x1111111111111111111111111111111111111111' as Hex;
const WETH = '0x2222222222222222222222222222222222222222' as Hex;
const WBTC = '0x5555555555555555555555555555555555555555' as Hex;
const NONE = '0x0000000000000000000000000000000000000000' as Hex;
const ME = '0x3333333333333333333333333333333333333333' as Hex;
const NOW = 1_800_000_000n;
const DAY = 86_400n;

const row = (over: Partial<MyAutoLend['intent']> = {}, active = true): MyAutoLend => ({
  active,
  intent: {
    owner: ME,
    lendingAsset: USDC,
    collateralAsset: WETH,
    slot: 0,
    maxExposure: 1000n,
    minRateBps: 500n,
    maxInitLtvBps: 6000,
    maxDurationDays: 30,
    minFillAmount: 100n,
    requiresKeeperAuth: false,
    livePrincipal: 0n,
    couldFill: 400n,
    lendUntil: 0n,
    acceptsProRata: false,
    ...over,
  },
});
const OPEN: AccountFacts = { switchedOff: false, protocolPaused: false, closing: false, termsNeeded: false, locked: false };
const SLOT: SlotFacts = { readyAt: NOW - DAY, link: 'none', calm: 'clear' };
interface Over {
  account?: Partial<AccountFacts>;
  paused?: Partial<Record<Hex, boolean | null>>;
  price?: Record<Hex, 'priced' | 'none' | 'differ' | null>;
  slots?: Record<string, Partial<SlotFacts>>;
}
const facts = (rows: readonly MyAutoLend[], over: Over = {}): PairFacts => ({
  account: { ...OPEN, ...over.account },
  assetPaused: new Map([USDC, WETH, WBTC].map((a) => [a, over.paused?.[a] ?? (over.paused !== undefined && a in over.paused ? null : false)])),
  price: new Map([USDC, WETH, WBTC].map((a) => [a, over.price !== undefined && a in over.price ? over.price[a]! : 'priced'])),
  slots: new Map(rows.map(({ intent: i }) => [slotKey(i.lendingAsset, i.collateralAsset, i.slot), { ...SLOT, ...over.slots?.[`${i.collateralAsset}.${i.slot}`] }])),
});
const state = (r: MyAutoLend, over: Over = {}, balance = 400n) => slotState(r, facts([r], over), balance, NOW);
const why = (r: MyAutoLend, over: Over = {}, balance = 400n): WhyNot['kind'] | string => {
  const s = state(r, over, balance);
  return s.kind === 'held' ? s.why.kind : s.kind;
};
const KEY = `${WETH}.0`;

describe('slotState', () => {
  it('names each reason from its own read', () => {
    const r = row();
    expect(why(r)).toBe('open');
    expect(why(r, { account: { switchedOff: true } })).toBe('off');
    expect(why(r, { account: { protocolPaused: true } })).toBe('paused');
    expect(why(r, { account: { closing: true } })).toBe('closing');
    expect(why(r, { account: { termsNeeded: true } })).toBe('terms');
    expect(why(r, { account: { locked: true } })).toBe('locked');
    expect(state(r, { paused: { [WETH]: true } })).toEqual({ kind: 'held', why: { kind: 'assetPaused', asset: WETH } });
    expect(state(r, { slots: { [KEY]: { readyAt: NOW + 600n } } })).toEqual({ kind: 'held', why: { kind: 'waiting', until: NOW + 600n } });
    expect(why(r, { slots: { [KEY]: { readyAt: NOW } } })).toBe('open');
    expect(why(row({ lendUntil: NOW + DAY - 1n }))).toBe('ended');
    expect(why(row({ lendUntil: NOW + DAY }))).toBe('open');
    expect(why(row({ livePrincipal: 950n }))).toBe('room');
    expect(why(row({ livePrincipal: 1200n }))).toBe('room');
    expect(why(r, {}, 99n)).toBe('balance');
    expect(why(row({ minFillAmount: 0n }), {}, 0n)).toBe('balance');
    expect(why(r, { slots: { [KEY]: { calm: 'moving' } } })).toBe('calmMoving');
    expect(why(r, { slots: { [KEY]: { calm: 'no-checkpoint' } } })).toBe('calmNoCheckpoint');
    expect(why(r, { slots: { [KEY]: { calm: 'unpriced' } } })).toBe('calmUnpriced');
    expect(why(row({ couldFill: 0n }))).toBe('unnamed');
  });

  it('names a token without a usable price, with the price-move check on or off', () => {
    expect(state(row(), { price: { [WETH]: 'none' }, slots: { [KEY]: { calm: 'off' } } })).toEqual({ kind: 'held', why: { kind: 'noPrice', asset: WETH } });
    expect(state(row(), { price: { [USDC]: 'differ' } })).toEqual({ kind: 'held', why: { kind: 'priceDiffers', asset: USDC } });
  });

  it('holds back a market link that refuses at one day, not one that refuses at the longest term', () => {
    const link = (shortest: 'priced' | 'unavailable' | 'unusual', longest: 'priced' | 'unusual') => ({ slots: { [KEY]: { link: { shortest, longest } } } });
    expect(why(row(), link('unavailable', 'unusual'))).toBe('linkUnavailable');
    expect(why(row(), link('unusual', 'unusual'))).toBe('linkUnusual');
    expect(why(row(), link('priced', 'unusual'))).toBe('open');
    const rows = [row()];
    expect(lendingCards(rows, new Map([[USDC, 400n]]), facts(rows, link('priced', 'unusual')), NOW)[0]!.pairs[0]!.longTermNote).toBe(true);
  });

  it('leaves an unread check not known, unless another reason is known', () => {
    for (const over of [
      { account: { locked: null } },
      { slots: { [KEY]: { readyAt: null } } },
      { paused: { [WETH]: null } },
      { price: { [WETH]: null } } as Over,
      { slots: { [KEY]: { calm: null } } },
      { slots: { [KEY]: { link: null } } },
      { slots: { [KEY]: { link: { shortest: null, longest: 'priced' as const } } } },
    ])
      expect(why(row(), over)).toBe('unknown');
    expect(why(row(), { account: { locked: null, termsNeeded: true } })).toBe('terms');
    expect(why(row(), { account: { locked: null } }, 0n)).toBe('balance');
  });
});

describe('mostTogether', () => {
  it('counts a set only when the balance covers its smallest loans', () => {
    expect(mostTogether(1000n, [])).toBe(0n);
    expect(mostTogether(1000n, [{ room: 300n, least: 100n }, { room: 400n, least: 100n }])).toBe(700n);
    expect(mostTogether(500n, [{ room: 300n, least: 100n }, { room: 400n, least: 100n }])).toBe(500n);
    // 600 after the first's smallest loan does not reach the second's.
    expect(mostTogether(600n, [{ room: 300n, least: 200n }, { room: 500n, least: 500n }])).toBe(500n);
  });
});

describe('lendingCards', () => {
  it('keeps the pairs apart and never adds up what they could lend', () => {
    const rows = [row({ livePrincipal: 200n }), row({ collateralAsset: WBTC }), row({ collateralAsset: WBTC, slot: 1, minFillAmount: 100n, couldFill: 300n, maxExposure: 300n })];
    const [card] = lendingCards(rows, new Map([[USDC, 400n]]), facts(rows), NOW);
    expect(card).toMatchObject({ balance: 400n, lent: 200n, baskets: null });
    expect(card!.pairs.map((p) => [p.collateral, p.lent, p.running, p.now, p.why])).toEqual([
      [WETH, 200n, 1, { most: 400n, largest: 400n }, null],
      [WBTC, 0n, 2, { most: 400n, largest: 400n }, null],
    ]);
  });

  it('keeps a stopped pair while its loans are open, and drops it after', () => {
    const rows = [row({ livePrincipal: 200n, couldFill: 0n }, false), row({ collateralAsset: WBTC, couldFill: 0n }, false)];
    const [card] = lendingCards(rows, new Map(), facts(rows), NOW);
    expect(card!.pairs).toHaveLength(1);
    expect(card!.pairs[0]).toMatchObject({ lent: 200n, running: 0, now: { most: 0n }, why: { kind: 'stopped' } });
    expect(lendingCards([rows[1]!], new Map(), facts(rows), NOW)).toEqual([]);
  });

  it('states the first reason and how many settings it holds back', () => {
    const rows = [row({ couldFill: 0n, livePrincipal: 950n }), row({ slot: 1 }), row({ slot: 2 })];
    const p = lendingCards(rows, new Map([[USDC, 400n]]), facts(rows, { slots: { [`${WETH}.1`]: { calm: 'moving' } } }), NOW)[0]!.pairs[0]!;
    expect(p).toMatchObject({ held: 2, running: 3, why: { kind: 'room' }, now: { most: 400n, largest: 400n } });
  });

  it('gives no figure when a setting of the pair could not be judged', () => {
    const rows = [row(), row({ slot: 1 })];
    const p = lendingCards(rows, new Map([[USDC, 400n]]), facts(rows, { slots: { [`${WETH}.1`]: { calm: null } } }), NOW)[0]!.pairs[0]!;
    expect(p).toMatchObject({ now: null, why: null });
  });

  it('puts settings that accept several collaterals on their own line', () => {
    const rows = [row(), row({ collateralAsset: NONE, livePrincipal: 70n })];
    const [card] = lendingCards(rows, new Map([[USDC, 400n]]), facts(rows), NOW);
    expect(card!.pairs).toHaveLength(1);
    expect(card).toMatchObject({ lent: 70n, baskets: { running: 1, lent: 70n } });
  });
});

describe('whyText', () => {
  it('names the token or the time', () => {
    const copy = {
      text: (k: Parameters<typeof copyEntry>[0]) => copyEntry(k).text,
      format: (k: Parameters<typeof copyEntry>[0], v: Record<string, string>) => copyEntry(k).text.replace(/\{\{(\w+)\}\}/g, (_, n: string) => v[n] ?? ''),
    };
    const meta = { [WETH]: { symbol: 'WETH', decimals: 18 } } as never;
    expect(whyText({ kind: 'noPrice', asset: WETH }, meta, copy)).toContain('no price for WETH');
    expect(whyText({ kind: 'waiting', until: NOW }, meta, copy)).toContain(new Date(Number(NOW) * 1000).toLocaleString());
    expect(whyText({ kind: 'unnamed' }, meta, copy)).toContain('could not be named');
  });
});
