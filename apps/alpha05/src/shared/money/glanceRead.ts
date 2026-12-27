/**
 * #4521 — the chain half of Home's money glance: at ONE block, what each
 * borrowing the wallet holds owes now (the protocol's own settlement figure,
 * `calculateRepaymentAmount`), and the protocol's valuation of every asset
 * each figure counts (its price class, then `getNumeraireValue` with the
 * figure's rounding). A read that fails is kept as unread, so the figure says
 * "not read" instead of adding up what it has.
 */
import type { Abi, PublicClient } from 'viem';
import { RepayFacetABI } from '@vaipakam/contracts/abis';
import { readOpeningClass } from '../offers/assets';
import { readEquivalentFor } from '../reads/numeraireValue';
import { GLANCE_FIGURES, GLANCE_LEG, type AssetValue, type GlanceAsset, type GlanceFigure } from './glance';

type Hex = `0x${string}`;

const REPAY = RepayFacetABI as Abi;

export interface GlanceValuation {
  /** The block the figures are as of, and its time (unix seconds). */
  block: bigint;
  at: number;
  /** What each borrowing owes now, by loan id; null = the read failed. */
  owed: ReadonlyMap<string, bigint | null>;
  /** Each figure's valuation per asset (lower-cased address). */
  values: Readonly<Record<GlanceFigure, ReadonlyMap<string, AssetValue>>>;
}

/** What each figure needs valued; `borrowed` is filled in from `owed` by the
 *  read itself, so the caller passes only the loan ids and their assets. */
export interface GlanceValuationInput {
  free: readonly GlanceAsset[];
  lent: readonly GlanceAsset[];
  claim: readonly GlanceAsset[];
  borrowings: readonly { loanId: bigint; asset: Hex }[];
}

async function settled<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

/** The borrowed figure's assets from what each borrowing owes. */
export function borrowedAssets(borrowings: GlanceValuationInput['borrowings'], owed: ReadonlyMap<string, bigint | null>): GlanceAsset[] {
  const out: GlanceAsset[] = [];
  for (const b of borrowings) {
    const amount = owed.has(b.loanId.toString()) ? owed.get(b.loanId.toString())! : null;
    const hit = out.find((a) => a.asset.toLowerCase() === b.asset.toLowerCase());
    if (hit) hit.amount = hit.amount === null || amount === null ? null : hit.amount + amount;
    else out.push({ asset: b.asset, amount, priceable: true });
  }
  return out.filter((a) => a.amount !== 0n);
}

export async function readGlanceValuation(c: PublicClient, diamond: Hex, input: GlanceValuationInput): Promise<GlanceValuation> {
  const head = await c.getBlock({ blockTag: 'latest' });
  const at = { blockNumber: head.number };
  const owedList = await Promise.all(
    input.borrowings.map((b) =>
      settled(c.readContract({ address: diamond, abi: REPAY, functionName: 'calculateRepaymentAmount', args: [b.loanId], ...at }) as Promise<bigint>),
    ),
  );
  const owed = new Map(input.borrowings.map((b, i) => [b.loanId.toString(), owedList[i] ?? null]));
  const assets: Record<GlanceFigure, readonly GlanceAsset[]> = {
    free: input.free,
    lent: input.lent,
    borrowed: borrowedAssets(input.borrowings, owed),
    claim: input.claim,
  };
  // One class read per asset, shared by every figure.
  const classes = new Map<string, Promise<Awaited<ReturnType<typeof readOpeningClass>> | null>>();
  const classOf = (asset: Hex) => {
    const key = asset.toLowerCase();
    if (!classes.has(key)) classes.set(key, settled(readOpeningClass(c, diamond, asset, at)));
    return classes.get(key)!;
  };
  const values = {} as Record<GlanceFigure, Map<string, AssetValue>>;
  await Promise.all(
    GLANCE_FIGURES.map(async (figure) => {
      const map = new Map<string, AssetValue>();
      await Promise.all(
        assets[figure]
          .filter((a) => a.priceable && a.amount !== null)
          .map(async (a) => {
            const cls = await classOf(a.asset);
            const eq = cls === null ? null : await settled(readEquivalentFor(c, diamond, a.asset, a.amount!, GLANCE_LEG[figure], cls, at));
            map.set(a.asset.toLowerCase(), eq === null ? { kind: 'unread' } : eq);
          }),
      );
      values[figure] = map;
    }),
  );
  return { block: head.number, at: Number(head.timestamp), owed, values };
}
