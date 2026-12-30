import { BaseError, ContractFunctionRevertedError, type PublicClient } from 'viem';
import { describe, expect, it } from 'vitest';
import { changeRows, collateralChange, openingRisk, openingRows, readOpenLimit, readRepaidChange, riskBar } from './riskChange';
import { barMarks } from '../ui/RiskBar';

const E18 = 10n ** 18n;
const copy = { text: (k: string) => k, format: (k: string, v: Record<string, unknown>) => `${k} ${Object.values(v).join(' ')}` } as never;
const ASSET = '0x00000000000000000000000000000000000000aa' as const;
const loan = { liquidationLtvBpsAtInit: 8_000, initLtvCapBpsAtInit: 6_000, minHealthFactorAtInit: (12n * E18) / 10n, collateralAmount: 100n, principalAsset: ASSET, collateralAsset: ASSET };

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
    const rows = changeRows(null, { healthFactor: null, ltvBps: null }, loan, copy);
    expect(rows.map((r) => r.value.kind)).toEqual(['unknown', 'unknown', 'unknown', 'unknown', 'text', 'text']);
    expect(changeRows(null, { healthFactor: null, ltvBps: null }, { liquidationLtvBpsAtInit: 0 }, copy)).toHaveLength(4);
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
    expect(await readOpenLimit(by(new Error('offline')), ASSET, ASSET, ASSET)).toBeNull();
  });
  it('the opening limit is the lower of the cap and what the health-factor floor allows', async () => {
    const at = (l: object) => collateralChange({ ...loan, ...l }, 2n * E18, 4_000n, 200n)!.openLimitBps;
    expect(at({ initLtvCapBpsAtInit: 8_000, minHealthFactorAtInit: (15n * E18) / 10n })).toBe(5_333n);
    expect(at({ initLtvCapBpsAtInit: 8_000, minHealthFactorAtInit: 0n })).toBe(5_333n);
    expect(at({ minHealthFactorAtInit: E18 })).toBe(6_000n);
    expect(at({ minHealthFactorAtInit: undefined })).toBeNull();
    const by = (r: object) => ({ readContract: async () => r }) as unknown as PublicClient;
    const floor = (15n * E18) / 10n;
    expect(await readOpenLimit(by({ capBps: 8_000, lineBps: 8_000, healthFloor: floor }), ASSET, ASSET, ASSET)).toBe(5_333n);
    expect(await readOpenLimit(by({ capBps: 5_000, lineBps: 8_000, healthFloor: floor }), ASSET, ASSET, ASSET)).toBe(5_000n);
    expect(await readOpenLimit(by({ capBps: 0, lineBps: 8_000, healthFloor: floor }), ASSET, ASSET, ASSET)).toBe(0n);
  });
  it('an opening has no figure for now, and an unread limit is said to be unknown', () => {
    const open = openingRisk(5_000n, 8_000n, null);
    expect(open.change).toMatchObject({ now: null, after: { ltvBps: 5_000n, healthFactor: (16n * E18) / 10n } });
    expect(openingRows(open, copy).map((r) => r.label)).toEqual(['riskBar.rowHfOpen', 'riskBar.rowLtvOpen', 'riskBar.limit']);
    expect(openingRows(open, copy).at(-1)!.value.kind).toBe('unknown');
    expect(openingRows(open, copy, 'highest')[0]!.note).toBe('riskBar.highest');
    expect(openingRisk(0n, 8_000n, null).change).toBeNull();
  });
  it('an opening with an unread figure keeps every row, and the ones that were read', () => {
    const kinds = (o: ReturnType<typeof openingRisk> | null) => openingRows(o, copy).map((r) => r.value.kind);
    expect(kinds(openingRisk(null, 8_000n, 6_000n))).toEqual(['unknown', 'unknown', 'text']);
    expect(kinds(openingRisk(5_000n, 0n, 6_000n))).toEqual(['unknown', 'text', 'text']);
    expect(kinds(null)).toEqual([]);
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
