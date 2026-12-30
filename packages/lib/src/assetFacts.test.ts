import { describe, expect, it } from 'vitest';
import { BaseError, ContractFunctionRevertedError } from 'viem';
import { openByPauses, readNetworkFacts, readTokenFacts, tierReason, type FactRow, type TokenFacts } from './assetFacts';

const D = '0x00000000000000000000000000000000000000d1' as const;
const A = '0x00000000000000000000000000000000000000a1' as const;
const W = '0x00000000000000000000000000000000000000b1' as const;

const GOOD: Record<string, unknown> = {
  paused: false,
  getDepthTieredLtvEnabled: true,
  getRiskAccessGateEnabled: true,
  getAssetPriceStatus: [0, 1n, 8],
  checkLiquidity: 0,
  getLiquidityTier: 3,
  confidenceCap: 2,
  getEffectiveLiquidityTier: 2,
  getConcentration: { capBps: 6500n, regimeCapBps: 7000n, loweredCapBinds: true, priced: true, ratioX100: 250n },
  pairRequiredRiskLevel: 1,
  isAssetPaused: false,
};

function client(over: Record<string, unknown> = {}) {
  const calls: { functionName: string; blockNumber: bigint; args: readonly unknown[] }[] = [];
  const c = {
    readContract: async (q: { functionName: string; blockNumber: bigint; args: readonly unknown[] }) => {
      calls.push(q);
      const v = q.functionName in over ? over[q.functionName] : GOOD[q.functionName];
      if (v instanceof Error) throw v;
      return v;
    },
  };
  return { c: c as never, calls };
}
const read = async (over: Record<string, unknown> = {}) => {
  const { c, calls } = client(over);
  const facts = await readTokenFacts(c, D, A, W, await readNetworkFacts(c, D, 77n));
  return { facts, calls };
};
const val = <T>(value: T): FactRow<T> => ({ read: true, value });

describe('the platform’s reading of a token (#3881)', () => {
  it('reads every row at the one block named', async () => {
    const { facts, calls } = await read();
    expect(new Set(calls.map((q) => q.blockNumber))).toEqual(new Set([77n]));
    expect(facts.price).toEqual(val('priced'));
    expect(facts.liquid).toEqual(val(true));
    expect(facts.tiers).toEqual(val({ measured: 3, proven: 2, used: 2 }));
    expect(facts.limit).toEqual(val({ capBps: 6500, usualBps: 7000, lowered: true, pledgedRatioX100: 250n }));
    expect(facts.access).toEqual(val('broad'));
    // The category is asked against the wrapped native token, open to all.
    expect(calls.find((q) => q.functionName === 'pairRequiredRiskLevel')!.args[0]).toMatchObject({ lendAsset: A, collAsset: W });
  });
  it('says a row was not read, and why, without losing the others', async () => {
    const refused = new BaseError('no', { cause: new ContractFunctionRevertedError({ abi: [], functionName: 'checkLiquidity' }) });
    const { facts } = await read({ checkLiquidity: refused, isAssetPaused: new Error('timeout'), confidenceCap: 9 });
    expect(facts.liquid).toMatchObject({ read: false, why: 'refused' });
    expect(facts.assetPaused).toMatchObject({ read: false, why: 'failed' });
    expect(facts.tiers).toMatchObject({ read: false, why: 'unexpected' });
    expect(facts.price.read).toBe(true);
  });
  it('states no pledged share when the price was not read', async () => {
    const { facts } = await read({ getConcentration: { ...(GOOD.getConcentration as object), priced: false, ratioX100: 0n } });
    expect(facts.limit).toMatchObject({ value: { pledgedRatioX100: null } });
  });
  it('names what holds the tier, the first case that applies', () => {
    const t = (measured: number, proven: number) => val({ measured, proven, used: Math.min(measured, proven) });
    const f = (over: Partial<TokenFacts>) => tierReason({ price: val('priced'), liquid: val(true), tiers: t(3, 3), ...over } as TokenFacts);
    const no: FactRow<never> = { read: false, why: 'failed', name: null };
    expect(f({ price: val('none'), liquid: val(false) })).toBe('no-price');
    expect(f({ price: val('disputed') })).toBe('no-price');
    expect(f({ liquid: val(false), tiers: t(0, 0) })).toBe('not-liquid');
    expect(f({ tiers: t(0, 0) })).toBe('below-first-tier');
    expect(f({ tiers: t(3, 1) })).toBe('not-proven-yet');
    expect(f({ tiers: t(2, 2) })).toBe('no-higher-tier');
    expect(f({ tiers: t(2, 3) })).toBe('no-higher-tier');
    expect(f({})).toBe('top-tier');
    expect(f({ price: no })).toBe('unknown');
    expect(f({ liquid: no })).toBe('unknown');
    expect(f({ tiers: no })).toBe('unknown');
  });
  it('answers on both pauses together, and never reads an unread one as open', () => {
    const no: FactRow<never> = { read: false, why: 'failed', name: null };
    const f = (paused: FactRow<boolean>, assetPaused: FactRow<boolean>) => openByPauses({ network: { paused } as never, assetPaused });
    expect(f(val(false), val(false))).toBe(true);
    expect(f(val(true), no)).toBe(false);
    expect(f(no, val(true))).toBe(false);
    expect(f(no, val(false))).toBeNull();
  });
});
