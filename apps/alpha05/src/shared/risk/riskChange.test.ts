import { BaseError, ContractFunctionRevertedError, type PublicClient } from 'viem';
import { describe, expect, it } from 'vitest';
import { changeRows, collateralChange, openingRisk, openingRows, readOpenLimit, readRepaidChange, riskBar } from './riskChange';
import { barMarks } from '../ui/RiskBar';

const E18 = 10n ** 18n;
const copy = { text: (k: string) => k, format: (k: string, v: Record<string, unknown>) => `${k} ${Object.values(v).join(' ')}` } as never;
const ASSET = '0x00000000000000000000000000000000000000aa' as const;
const loan = { liquidationLtvBpsAtInit: 8_000, initLtvCapBpsAtInit: 6_000, collateralAmount: 100n, principalAsset: ASSET, collateralAsset: ASSET };

describe('loan-to-value and health factor before and after a step (#4531)', () => {
  it('scales the health factor with the collateral, both ways', () => {
    const more = collateralChange(loan, 2n * E18, 4_000n, 200n)!;
    expect(more.now).toEqual({ ltvBps: 4_000n, healthFactor: 2n * E18 });
    expect(more.after).toEqual({ ltvBps: 2_000n, healthFactor: 4n * E18 });
    expect(collateralChange(loan, 2n * E18, 4_000n, 80n)!.after).toEqual({ ltvBps: 5_000n, healthFactor: (16n * E18) / 10n });
    expect(more).toMatchObject({ openLimitBps: 6_000n, lineBps: 8_000n });
  });
  it('gives no figure after when one it needs is unread', () => {
    expect(collateralChange(loan, null, 4_000n, 200n)).toBeNull();
    expect(collateralChange(loan, 2n * E18, null, 200n)).toBeNull();
    expect(collateralChange(loan, 2n * E18, 4_000n, 0n)).toBeNull();
    const rows = changeRows(null, { healthFactor: null, ltvBps: null }, copy);
    expect(rows).toHaveLength(4);
    expect(rows.every((r) => r.value.kind === 'unknown')).toBe(true);
    expect(riskBar(null)).toBeUndefined();
  });
  it('asks the protocol for the debt a part repayment leaves', async () => {
    const asked: unknown[] = [];
    const c = { readContract: async (a: { args: unknown[] }) => (asked.push(a.args), 2_500_000_000n) } as unknown as PublicClient;
    const r = await readRepaidChange(c, ASSET, loan, { healthFactor: 2n * E18, ltvBps: 4_000n }, 7n);
    expect(asked).toEqual([[ASSET, 7_000_000n, ASSET, 100n]]);
    expect(r!.after).toEqual({ ltvBps: 2_500n, healthFactor: (32n * E18) / 10n });
  });
  it('a refused figure is no figure; a failed connection is an error', async () => {
    const refused = new BaseError('x', { cause: new ContractFunctionRevertedError({ abi: [], functionName: 'calculateLTV' }) });
    const by = (e: Error) => ({ readContract: async () => Promise.reject(e) }) as unknown as PublicClient;
    const now = { healthFactor: 2n * E18, ltvBps: 4_000n };
    expect(await readRepaidChange(by(refused), ASSET, loan, now, 7n)).toBeNull();
    await expect(readRepaidChange(by(new Error('offline')), ASSET, loan, now, 7n)).rejects.toThrow('offline');
    expect(await readOpenLimit(by(new Error('offline')), ASSET, ASSET)).toBeNull();
  });
  it('an opening has no figure for now, and an unread limit is said to be unknown', () => {
    const open = openingRisk(5_000n, 8_000n, null)!;
    expect(open).toMatchObject({ now: null, after: { ltvBps: 5_000n, healthFactor: (16n * E18) / 10n } });
    expect(openingRows(open, copy).map((r) => r.label)).toEqual(['riskBar.rowHfOpen', 'riskBar.rowLtvOpen', 'riskBar.limit']);
    expect(openingRows(open, copy).at(-1)!.value.kind).toBe('unknown');
    expect(openingRows(open, copy, 'highest')[0]!.note).toBe('riskBar.highest');
    expect(openingRisk(0n, 8_000n, null)).toBeNull();
  });
  it('places the marks on one scale, longer when a figure lies past 100%', () => {
    expect(barMarks({ nowBps: 4_000n, afterBps: 2_000n, limitBps: null, lineBps: 8_000n })).toEqual([
      { mark: 'now', bps: 4_000n, at: 40 },
      { mark: 'after', bps: 2_000n, at: 20 },
      { mark: 'line', bps: 8_000n, at: 80 },
    ]);
    expect(barMarks({ nowBps: 20_000n, afterBps: 10_000n, limitBps: null, lineBps: 8_000n }).map((m) => m.at)).toEqual([100, 50, 40]);
  });
});
