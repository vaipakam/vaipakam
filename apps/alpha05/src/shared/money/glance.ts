/**
 * #4521 — "Your money at a glance": the four totals Home leads with after
 * what needs the reader now (free in your vault, lent out, borrowed, ready
 * to claim). This module is the pure half: it groups each figure's lines by
 * asset and adds up the protocol's own valuation of each asset, saying what
 * it could not value instead of leaving it out silently.
 *
 * The rules (RB-GLANCE in Alpha05AppDesign.md §4):
 * - a figure is a total in the unit of account, each asset valued by the
 *   protocol's own rule (a debt rounded up, an asset rounded down);
 * - an asset the protocol gives no price (or whose price it does not trust)
 *   is not counted, and the figure says how many such assets there are;
 * - a figure with nothing it could value says "no price", never zero;
 * - a figure any of whose reads failed, or whose list was not read to its
 *   end, says "not read", never a partial sum.
 */

type Hex = `0x${string}`;

/** The four figures, in the order Home shows them. */
export const GLANCE_FIGURES = ['free', 'lent', 'borrowed', 'claim'] as const;
export type GlanceFigure = (typeof GLANCE_FIGURES)[number];

/** Which way the protocol rounds a figure's assets: what the reader owes
 *  is a debt (rounded up), everything else an asset (rounded down). */
export const GLANCE_LEG: Readonly<Record<GlanceFigure, 'debt' | 'collateral'>> = {
  free: 'collateral',
  lent: 'collateral',
  borrowed: 'debt',
  claim: 'collateral',
};

/** One amount a figure counts. `amount` null = its read failed. An NFT (or
 *  any leg the protocol cannot value) is `priceable: false`. */
export interface GlanceLine {
  asset: Hex;
  amount: bigint | null;
  priceable: boolean;
  /** An NFT collection whose tokens the app cannot list (the deposit record
   *  keeps no token ids): the figure names it as held with no price, and
   *  says its tokens are not counted, instead of leaving it out. */
  uncounted?: boolean;
}

/** What one figure is made of before valuation. `complete` false = a list
 *  behind it was not read to its end, or a read it needs failed. */
export interface GlanceInput {
  lines: GlanceLine[];
  complete: boolean;
}

/** One asset's summed amount within a figure. `amount` null = unread. */
export interface GlanceAsset {
  asset: Hex;
  amount: bigint | null;
  priceable: boolean;
  uncounted?: boolean;
}

/** Each figure's lines summed per asset, in first-seen order. An asset with
 *  any unread line is unread as a whole; an asset counted at zero is left
 *  out (nothing of it is in the figure). */
export function groupByAsset(lines: readonly GlanceLine[]): GlanceAsset[] {
  const out: GlanceAsset[] = [];
  for (const l of lines) {
    const hit = out.find((a) => a.asset.toLowerCase() === l.asset.toLowerCase() && a.priceable === l.priceable);
    if (hit) {
      hit.amount = hit.amount === null || l.amount === null ? null : hit.amount + l.amount;
      if (l.uncounted) hit.uncounted = true;
    } else out.push({ asset: l.asset, amount: l.amount, priceable: l.priceable, ...(l.uncounted ? { uncounted: true } : {}) });
  }
  return out.filter((a) => a.amount !== 0n || a.uncounted === true);
}

/** The protocol's valuation of one asset's amount. `unread` = the read
 *  failed. */
export type AssetValue = { kind: 'value'; value: bigint } | { kind: 'unpriced' } | { kind: 'distrusted' } | { kind: 'unread' };

/** One asset as the figure states it: its amount and what it is worth. */
export interface ValuedAsset {
  asset: Hex;
  amount: bigint;
  /** An ERC-20 amount (false: an NFT count, or a leg with no amount). */
  priceable: boolean;
  /** An NFT collection whose tokens are not counted (see GlanceLine). */
  uncounted?: boolean;
  value: AssetValue;
}

export type GlanceResult =
  /** A read behind the figure failed or a list was cut short. */
  | { kind: 'notRead' }
  /** Nothing in the figure has a price. `assets` lists what it holds. */
  | { kind: 'noPrice'; assets: ValuedAsset[]; notCounted?: number }
  /** The total of every priced asset (1e18 in the unit of account), and the
   *  assets left out because they have no price now. */
  | { kind: 'value'; value: bigint; unpriced: ValuedAsset[]; assets: ValuedAsset[]; notCounted?: number };

/**
 * One figure from its assets and their valuations. `values` is keyed by the
 * asset's lower-cased address; an asset missing from it is unread.
 */
export function sumFigure(input: { assets: readonly GlanceAsset[]; complete: boolean }, values: ReadonlyMap<string, AssetValue>): GlanceResult {
  if (!input.complete) return { kind: 'notRead' };
  const valued: ValuedAsset[] = [];
  for (const a of input.assets) {
    if (a.amount === null) return { kind: 'notRead' };
    const value: AssetValue = a.priceable ? (values.get(a.asset.toLowerCase()) ?? { kind: 'unread' }) : { kind: 'unpriced' };
    if (value.kind === 'unread') return { kind: 'notRead' };
    valued.push({ asset: a.asset, amount: a.amount, priceable: a.priceable, ...(a.uncounted ? { uncounted: true } : {}), value });
  }
  const priced = valued.filter((v) => v.value.kind === 'value');
  const unpriced = valued.filter((v) => v.value.kind !== 'value');
  if (valued.length > 0 && priced.length === 0) return { kind: 'noPrice', assets: valued };
  const value = priced.reduce((s, v) => s + (v.value.kind === 'value' ? v.value.value : 0n), 0n);
  return { kind: 'value', value, unpriced, assets: valued };
}
