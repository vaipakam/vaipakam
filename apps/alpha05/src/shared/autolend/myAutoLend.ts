/**
 * #3624 — the wallet's Auto-lend instructions on this network, as the
 * protocol lists them (`LenderIntentFacet.getLenderIntentsByOwner`): every
 * pair the wallet ever set one on, stopped ones included, with what each
 * could lend now, the money lent now and the limits, and the wallet's one
 * lending balance per lending asset (#3811), which every instruction on that
 * asset lends from. Read at one block, with that block's time, so an end
 * date is judged as of the read.
 */
import { getAddress, type PublicClient } from 'viem';
import { readIntentGates, type IntentSummary } from '../offers/intents';
import { BALANCE, fillPosture, INTENT_VIEW, type FillPosture } from './autoLend';

type Hex = `0x${string}`;

/** How many instructions one read lists. */
export const MY_AUTOLEND_LIMIT = 50;

export interface MyAutoLend {
  intent: IntentSummary;
  active: boolean;
}

export interface MyAutoLendRead {
  rows: MyAutoLend[];
  total: bigint;
  /** The block all of it was read at, and that block's time. */
  block: bigint;
  at: bigint;
  /** Whether the network fills Auto-lend now, from the same gates a fill
   *  passes, read at the same block: a switch turned off after setup stops
   *  every new loan without changing any instruction. */
  posture: FillPosture;
  /** #3811 — the wallet's lending balance per lending asset (lower-case
   *  address), the money set aside and not lent. */
  balances: ReadonlyMap<string, bigint>;
  /** How many running settings lend each asset's balance (lower-case
   *  address), as the protocol counts them with the balance. */
  activeSlots: ReadonlyMap<string, bigint>;
}

export async function readMyAutoLend(c: PublicClient, diamond: Hex, owner: Hex): Promise<MyAutoLendRead> {
  const block = await c.getBlock({ blockTag: 'latest' });
  const [[rows, total], gates, { balances, activeSlots }] = await Promise.all([
    c.readContract({
      address: diamond,
      abi: INTENT_VIEW,
      functionName: 'getLenderIntentsByOwner',
      args: [owner, 0n, BigInt(MY_AUTOLEND_LIMIT)],
      blockNumber: block.number,
    }) as Promise<readonly [readonly MyAutoLend[], bigint]>,
    readIntentGates(c, diamond, block.number),
    readOwnerLendingBalances(c, diamond, owner, block.number),
  ]);
  return { rows: rows.map((r) => ({ intent: r.intent, active: r.active })), total, block: block.number, at: block.timestamp, posture: fillPosture(gates), balances, activeSlots };
}

/** Pages one call reads of the wallet's lending assets. */
export const MY_BALANCE_PAGES = 20;

/**
 * Every lending balance of the wallet, all pages, at one block (#3811). An
 * asset missing from the map must mean no balance, never an unread one, so
 * the list is read to its end or not at all: past the page bound the read
 * throws and the section offers a retry instead of showing 0.
 */
export async function readOwnerLendingBalances(
  c: PublicClient,
  diamond: Hex,
  owner: Hex,
  blockNumber: bigint,
): Promise<{ balances: ReadonlyMap<string, bigint>; activeSlots: ReadonlyMap<string, bigint> }> {
  const out = new Map<string, bigint>();
  const slots = new Map<string, bigint>();
  for (let page = 0; page < MY_BALANCE_PAGES; page++) {
    const [assets, amounts, active, total] = (await c.readContract({
      address: diamond,
      abi: BALANCE,
      functionName: 'getOwnerLendingAssets',
      args: [owner, BigInt(page * MY_AUTOLEND_LIMIT), BigInt(MY_AUTOLEND_LIMIT)],
      blockNumber,
    })) as readonly [readonly Hex[], readonly bigint[], readonly bigint[], bigint];
    assets.forEach((a, k) => {
      out.set(a.toLowerCase(), amounts[k]!);
      slots.set(a.toLowerCase(), active[k]!);
    });
    if (BigInt((page + 1) * MY_AUTOLEND_LIMIT) >= total) return { balances: out, activeSlots: slots };
  }
  throw new Error('the lending balance list is longer than one read covers');
}

/** #4096 — money set aside in an asset none of the listed settings lends:
 *  the last setting on it was stopped with the money kept set aside (the
 *  protocol then drops the setting from the wallet's list), or its settings
 *  are past the ones one read lists. */
export interface BalanceOnly {
  lendingAsset: Hex;
  balance: bigint;
  /** Running settings the protocol counts on the asset: 0 means nothing
   *  lends it; above 0, they are not among those listed. */
  activeSlots: bigint;
}

/** Every positive balance whose asset no listed setting names, largest
 *  first, so money set aside is never left off the screen. */
export function balanceOnly(rows: readonly MyAutoLend[], balances: ReadonlyMap<string, bigint>, activeSlots: ReadonlyMap<string, bigint>): BalanceOnly[] {
  const listed = new Set(rows.map((r) => r.intent.lendingAsset.toLowerCase()));
  const out: BalanceOnly[] = [];
  for (const [k, balance] of balances) {
    if (balance > 0n && !listed.has(k)) out.push({ lendingAsset: getAddress(k), balance, activeSlots: activeSlots.get(k) ?? 0n });
  }
  return out.sort((a, b) => (a.balance === b.balance ? (a.lendingAsset < b.lendingAsset ? -1 : 1) : a.balance > b.balance ? -1 : 1));
}

/** Where one instruction stands: lending; ended (active, but its end date
 *  leaves no day-long loan, the same rule the protocol's feed applies); or
 *  stopped (cancelled). */
export type AutoLendState = 'active' | 'ended' | 'stopped';

const DAY = 86_400n;

export function autoLendState(r: MyAutoLend, at: bigint): AutoLendState {
  if (!r.active) return 'stopped';
  if (r.intent.lendUntil !== 0n && r.intent.lendUntil < at + DAY) return 'ended';
  return 'active';
}

/** Lending first, then ended, then stopped; within each, the one that could
 *  lend the most now first. */
export function sortMyAutoLend(rows: readonly MyAutoLend[], at: bigint): MyAutoLend[] {
  const rank: Record<AutoLendState, number> = { active: 0, ended: 1, stopped: 2 };
  return [...rows].sort((a, b) => {
    const d = rank[autoLendState(a, at)] - rank[autoLendState(b, at)];
    if (d !== 0) return d;
    return a.intent.couldFill === b.intent.couldFill ? 0 : a.intent.couldFill > b.intent.couldFill ? -1 : 1;
  });
}

/**
 * #3664 — how much of the money behind the wallet's Auto-lend is lent, per
 * lending asset. Amounts in different assets are never added together: no
 * total is formed across assets without a price, so each asset stands alone.
 *
 * `lent` is the principal out on loans now; `waiting` is the wallet's lending
 * balance in the asset (#3811): the money set aside in its own vault and not
 * lent, counted once however many settings lend it. When no setting on the
 * asset can lend it (every one stopped, or past its end date), all of it is
 * `idle`, counted in `waiting` and named on its own, so the share never reads
 * as if it were on offer.
 */
export interface ShareLent {
  lendingAsset: Hex;
  lent: bigint;
  waiting: bigint;
  /** `waiting` again when no setting on the asset can lend it; else 0. */
  idle: bigint;
  /** Lent as basis points of lent plus waiting; null when both are zero. */
  shareBps: number | null;
  /** How many of the listed settings lend this asset. */
  settings: number;
}

export function shareLentByAsset(rows: readonly MyAutoLend[], at: bigint, balances: ReadonlyMap<string, bigint>): ShareLent[] {
  const by = new Map<string, ShareLent>();
  const lending = new Set<string>();
  // Every balance, with a setting or not: money set aside in an asset no
  // listed setting lends is still waiting, and is named idle below.
  for (const [k, waiting] of balances) {
    if (waiting > 0n) by.set(k, { lendingAsset: k as Hex, lent: 0n, waiting, idle: 0n, shareBps: null, settings: 0 });
  }
  for (const r of rows) {
    const i = r.intent;
    const k = i.lendingAsset.toLowerCase();
    const s = by.get(k) ?? { lendingAsset: i.lendingAsset, lent: 0n, waiting: balances.get(k) ?? 0n, idle: 0n, shareBps: null, settings: 0 };
    // The asset as the setting names it (checksummed), over the balance key.
    s.lendingAsset = i.lendingAsset;
    s.lent += i.livePrincipal;
    if (autoLendState(r, at) === 'active') lending.add(k);
    s.settings += 1;
    by.set(k, s);
  }
  for (const [k, s] of by) if (!lending.has(k)) s.idle = s.waiting;
  const out = [...by.values()].map((s) => {
    const all = s.lent + s.waiting;
    // Rounded down, so a share is never shown higher than it is.
    return { ...s, shareBps: all === 0n ? null : Number((s.lent * 10_000n) / all) };
  });
  // Amounts in different assets do not compare, so the order is the list's own.
  return out.filter((s) => s.lent + s.waiting > 0n);
}
