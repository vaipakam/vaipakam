/**
 * #4102 — what a lender's money of one lending asset is doing, collateral by
 * collateral: what each pair has lent, what it could lend now, and the first
 * reason it cannot. Pure: every input is read at one block by
 * `pairFacts.ts`.
 *
 * All settings of the asset lend from ONE balance (#3811), so what one pair
 * could lend is shared with the others and the pairs' figures are never
 * added together.
 */
import type { CalmStatus } from './calmCheck';
import type { MyAutoLend } from './myAutoLend';

type Hex = `0x${string}`;

const DAY = 86_400n;
const BASKET = '0x0000000000000000000000000000000000000000';

/** Whether an asset can be priced now, as the protocol answers. */
export type PriceState = 'priced' | 'none' | 'differ';
/** What the market link answers for one term; null when it was unread. */
export type LinkState = 'priced' | 'unavailable' | 'unusual';

/** One running setting's own facts; null when unread. */
export interface SlotFacts {
  /** From when its terms may lend (`getSlotReadyAt`): a few seconds after
   *  they were set, and an hour after a pause for terms set before it. */
  readyAt: bigint | null;
  /** `none` when the setting has no market link. */
  link: { shortest: LinkState | null; longest: LinkState | null } | 'none' | null;
  calm: CalmStatus | null;
}

/** What every fill of the wallet's money passes, whatever the pair. */
export interface AccountFacts {
  /** Auto-lend or matching is switched off on the network. */
  switchedOff: boolean | null;
  protocolPaused: boolean | null;
  closing: boolean | null;
  termsNeeded: boolean | null;
  /** The account is locked, or was replaced: it opens nothing new. */
  locked: boolean | null;
}

export interface PairFacts {
  account: AccountFacts;
  /** By lower-case address. */
  assetPaused: ReadonlyMap<string, boolean | null>;
  price: ReadonlyMap<string, PriceState | null>;
  /** By {@link slotKey}. */
  slots: ReadonlyMap<string, SlotFacts>;
}

export const slotKey = (lending: Hex, collateral: Hex, slot: number): string => `${lending}.${collateral}.${slot}`.toLowerCase();

/** Why a setting, or a whole pair, lends nothing now, in the order a fill is
 *  judged: the network, the wallet, the tokens, the setting's own limits,
 *  prices, the market link, the price-move check. */
export type WhyNot =
  | { kind: 'stopped' }
  | { kind: 'off' }
  | { kind: 'paused' }
  | { kind: 'closing' }
  | { kind: 'terms' }
  | { kind: 'locked' }
  | { kind: 'assetPaused'; asset: Hex }
  | { kind: 'waiting'; until: bigint }
  | { kind: 'ended' }
  | { kind: 'room' }
  | { kind: 'balance' }
  | { kind: 'noPrice'; asset: Hex }
  | { kind: 'priceDiffers'; asset: Hex }
  | { kind: 'linkUnavailable' }
  | { kind: 'linkUnusual' }
  | { kind: 'calmMoving' }
  | { kind: 'calmNoCheckpoint' }
  | { kind: 'calmUnpriced' }
  | { kind: 'unnamed' };

const ORDER: readonly WhyNot['kind'][] = [
  'stopped',
  'off',
  'paused',
  'closing',
  'terms',
  'locked',
  'assetPaused',
  'waiting',
  'ended',
  'room',
  'balance',
  'noPrice',
  'priceDiffers',
  'linkUnavailable',
  'linkUnusual',
  'calmMoving',
  'calmNoCheckpoint',
  'calmUnpriced',
  'unnamed',
];

/** One running setting now: open to a fill, held back by a named reason, or
 *  not known because something that decides it was not read. */
export type SlotState = { kind: 'open' } | { kind: 'held'; why: WhyNot } | { kind: 'unknown' };

export function slotState(r: MyAutoLend, f: PairFacts, balance: bigint, at: bigint): SlotState {
  const i = r.intent;
  const a = f.account;
  const s = f.slots.get(slotKey(i.lendingAsset, i.collateralAsset, i.slot)) ?? null;
  let unread = false;
  const held = (why: WhyNot): SlotState => ({ kind: 'held', why });
  // A reason that is known holds, whatever else was not read; without one,
  // one unread check leaves the answer not known.
  const known = (v: boolean | null): boolean => {
    if (v === null) unread = true;
    return v === true;
  };
  if (known(a.switchedOff)) return held({ kind: 'off' });
  if (known(a.protocolPaused)) return held({ kind: 'paused' });
  if (known(a.closing)) return held({ kind: 'closing' });
  if (known(a.termsNeeded)) return held({ kind: 'terms' });
  if (known(a.locked)) return held({ kind: 'locked' });
  const pair = [i.lendingAsset, i.collateralAsset];
  for (const asset of pair) if (known(f.assetPaused.get(asset.toLowerCase()) ?? null)) return held({ kind: 'assetPaused', asset });
  const until = s === null ? null : s.readyAt;
  if (until === null) unread = true;
  else if (until > at) return held({ kind: 'waiting', until });
  if (i.lendUntil !== 0n && i.lendUntil < at + DAY) return held({ kind: 'ended' });
  const room = i.maxExposure > i.livePrincipal ? i.maxExposure - i.livePrincipal : 0n;
  if (room === 0n || room < i.minFillAmount) return held({ kind: 'room' });
  if (balance === 0n || balance < i.minFillAmount) return held({ kind: 'balance' });
  const prices = pair.map((asset) => ({ asset, price: f.price.get(asset.toLowerCase()) ?? null }));
  for (const { asset, price } of prices) {
    if (price === null) unread = true;
    else if (price !== 'priced') return held({ kind: price === 'none' ? 'noPrice' : 'priceDiffers', asset });
  }
  if (s === null || s.link === null) unread = true;
  else if (s.link !== 'none') {
    // A refusal at the longest term only is a note: a shorter request fits.
    if (s.link.shortest === null) unread = true;
    else if (s.link.shortest !== 'priced') return held({ kind: s.link.shortest === 'unavailable' ? 'linkUnavailable' : 'linkUnusual' });
  }
  const calm = s?.calm ?? null;
  if (calm === null) unread = true;
  else if (calm === 'moving') return held({ kind: 'calmMoving' });
  else if (calm === 'no-checkpoint') return held({ kind: 'calmNoCheckpoint' });
  else if (calm === 'unpriced') return held({ kind: 'calmUnpriced' });
  if (unread) return { kind: 'unknown' };
  // The protocol's own figure for the setting, which no check above explains.
  return i.couldFill === 0n ? held({ kind: 'unnamed' }) : { kind: 'open' };
}

/**
 * The most the settings could lend together from one balance: over every
 * set of them whose smallest loans the balance covers, the lesser of the
 * balance and the room the set has left. A wallet runs at most eight
 * settings of an asset, so every set is tried.
 */
export function mostTogether(balance: bigint, slots: readonly { room: bigint; least: bigint }[]): bigint {
  let best = 0n;
  for (let set = 1; set < 1 << slots.length; set++) {
    let least = 0n;
    let room = 0n;
    slots.forEach((s, k) => {
      if ((set >> k) & 1) {
        least += s.least;
        room += s.room;
      }
    });
    if (least > balance) continue;
    const lends = room < balance ? room : balance;
    if (lends > best) best = lends;
  }
  return best;
}

export interface PairRow {
  collateral: Hex;
  /** Principal counted in loans from the pair's settings. */
  lent: bigint;
  /** Running settings, as the protocol lists them. */
  running: number;
  /** The most the pair could lend now, and its largest single loan; null
   *  when a check that decides it was not read. */
  now: { most: bigint; largest: bigint } | null;
  /** Settings of the pair held back now, of those running. */
  held: number;
  /** The first reason, for a pair that lends nothing or in part. */
  why: WhyNot | null;
  /** The market link answers for short terms but not for the longest. */
  longTermNote: boolean;
}

export interface LendingCard {
  lendingAsset: Hex;
  balance: bigint;
  lent: bigint;
  pairs: PairRow[];
  /** Settings accepting several collaterals together; null when none. */
  baskets: { running: number; lent: bigint } | null;
}

function pairRow(collateral: Hex, rows: readonly MyAutoLend[], f: PairFacts, balance: bigint, at: bigint): PairRow {
  const lent = rows.reduce((t, r) => t + r.intent.livePrincipal, 0n);
  const active = rows.filter((r) => r.active);
  const base = { collateral, lent, running: active.length, longTermNote: false };
  if (active.length === 0) return { ...base, now: { most: 0n, largest: 0n }, held: 0, why: { kind: 'stopped' } };
  const states = active.map((r) => ({ r, state: slotState(r, f, balance, at) }));
  const whys = states.flatMap(({ state }) => (state.kind === 'held' ? [state.why] : []));
  whys.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  // Several settings may wait for different times; the first to open counts.
  const first = whys[0] ?? null;
  const why = first?.kind === 'waiting' ? whys.reduce((m, w) => (w.kind === 'waiting' && m.kind === 'waiting' && w.until < m.until ? w : m), first) : first;
  const open = states.filter(({ state }) => state.kind === 'open').map(({ r }) => r.intent);
  const unknown = states.some(({ state }) => state.kind === 'unknown');
  const largest = open.reduce((m, i) => (i.couldFill > m ? i.couldFill : m), 0n);
  return {
    ...base,
    now: unknown ? null : { most: mostTogether(balance, open.map((i) => ({ room: i.maxExposure - i.livePrincipal, least: i.minFillAmount }))), largest },
    held: whys.length,
    why,
    longTermNote: open.some((i) => {
      const link = f.slots.get(slotKey(i.lendingAsset, i.collateralAsset, i.slot))?.link;
      return link !== undefined && link !== null && link !== 'none' && link.longest !== 'priced';
    }),
  };
}

/** One card per lending asset with a listed setting, its pairs in the order
 *  they are listed; a stopped pair stays while its loans are open. */
export function lendingCards(rows: readonly MyAutoLend[], balances: ReadonlyMap<string, bigint>, f: PairFacts, at: bigint): LendingCard[] {
  const byAsset = new Map<string, MyAutoLend[]>();
  for (const r of rows) {
    if (!r.active && r.intent.livePrincipal === 0n) continue;
    const k = r.intent.lendingAsset.toLowerCase();
    byAsset.set(k, [...(byAsset.get(k) ?? []), r]);
  }
  return [...byAsset].map(([asset, of]) => {
    const balance = balances.get(asset) ?? 0n;
    const byPair = new Map<string, MyAutoLend[]>();
    for (const r of of) {
      const k = r.intent.collateralAsset.toLowerCase();
      byPair.set(k, [...(byPair.get(k) ?? []), r]);
    }
    const baskets = byPair.get(BASKET) ?? null;
    byPair.delete(BASKET);
    return {
      lendingAsset: of[0]!.intent.lendingAsset,
      balance,
      lent: of.reduce((t, r) => t + r.intent.livePrincipal, 0n),
      pairs: [...byPair.values()].map((p) => pairRow(p[0]!.intent.collateralAsset, p, f, balance, at)),
      baskets: baskets === null ? null : { running: baskets.filter((r) => r.active).length, lent: baskets.reduce((t, r) => t + r.intent.livePrincipal, 0n) },
    };
  });
}
