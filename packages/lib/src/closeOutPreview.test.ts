import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { encodeFunctionResult, toFunctionSelector, type AbiFunction, type Hex } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { CLOSE_OUT_ASK, askAsCloseOut, askAsCloseOutRaw, CLOSE_OUT_VIEWS, decodeCloseOutAnswer, loanHasNoRatio, readCloseOutSalePlan } from './closeOutPreview';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
const enc = (functionName: string, result: unknown): Hex =>
  encodeFunctionResult({ abi: DIAMOND_ABI_VIEM, functionName, result } as never);

const sel = (name: string): Hex =>
  toFunctionSelector((DIAMOND_ABI_VIEM as readonly { type: string; name?: string }[]).find((e) => e.type === 'function' && e.name === name) as AbiFunction);
const answer = (name: string, result: unknown) => ({ ok: true, view_: sel(name), data: enc(name, result) });

describe('closeOutPreview', () => {
  it('names the kinds in the contract’s own order', () => {
    const src = readFileSync(new URL('../../../contracts/src/interfaces/ICloseOutPreview.sol', import.meta.url), 'utf8');
    const body = src.match(/enum CloseOutAskKind \{([\s\S]*?)\}/)![1]!.replace(/\/\/.*$/gm, '');
    const names = body.split(',').map((s) => s.trim()).filter(Boolean);
    expect(Object.keys(CLOSE_OUT_ASK)).toEqual(names);
    expect(Object.values(CLOSE_OUT_ASK)).toEqual(names.map((_, i) => i));
  });

  it('knows the views the contract asks for each kind, and no other', () => {
    const src = readFileSync(new URL('../../../contracts/src/interfaces/ICloseOutPreview.sol', import.meta.url), 'utf8');
    const body = src.match(/enum CloseOutAskKind \{([\s\S]*?)\}/)![1]!;
    const named = Object.fromEntries(
      [...body.matchAll(/^\s*(\w+),?\s*\/\/(.*)$/gm)].map((m) => [m[1]!, [...m[2]!.matchAll(/(\w+)\(id/g)].map((v) => v[1]!)]),
    );
    expect(named).toEqual(CLOSE_OUT_VIEWS);
    // Each is known by the selector the Diamond's own interface gives it.
    for (const [kind, views] of Object.entries(CLOSE_OUT_VIEWS)) {
      for (const view of views) {
        const raw = { ok: false, view_: sel(view), data: '0x' as Hex };
        expect(decodeCloseOutAnswer(kind as keyof typeof CLOSE_OUT_VIEWS, raw)).toEqual({ ok: false, view, reason: '0x' });
      }
    }
  });

  it('answers a health factor for both kinds of loan, by the view the chain named', () => {
    expect(decodeCloseOutAnswer('HealthFactor', answer('calculateHealthFactor', 12n))).toEqual({ ok: true, view: 'calculateHealthFactor', value: 12n });
    expect(decodeCloseOutAnswer('HealthFactor', answer('basketHealthFactor', [7n, 1n, 2n]))).toEqual({ ok: true, view: 'basketHealthFactor', value: 7n });
  });

  it('reads the form of liquidation the chain decided', () => {
    const verdict = { form: 1, why: 1, healthFactor: 9n, closingLine: 5n, target: 12n, debt: 100n, slice: 40n };
    expect(decodeCloseOutAnswer('LiquidationForm', answer('liquidationForm', verdict))).toEqual({ ok: true, view: 'liquidationForm', value: verdict });
  });

  it('keeps a refusal as a refusal, and a shape or a view it cannot read as an error', () => {
    expect(decodeCloseOutAnswer('Ltv', { ok: false, view_: sel('calculateLTV'), data: '0x12345678' })).toEqual({ ok: false, view: 'calculateLTV', reason: '0x12345678' });
    expect(() => decodeCloseOutAnswer('LiquidationSale', { ok: true, view_: sel('previewForcedSale'), data: '0x01' })).toThrow();
    expect(() => decodeCloseOutAnswer('LiquidationSale', { ok: true, view_: '0xdeadbeef', data: '0x01' })).toThrow(/unknown view 0xdeadbeef/);
    expect(() => decodeCloseOutAnswer('Ltv', answer('calculateHealthFactor', 12n))).toThrow(/Ltv answered by an unknown view/);
  });

  it('asks in one simulated call and keeps the order', async () => {
    const simulateContract = vi.fn().mockResolvedValue({
      result: [
        answer('calculateHealthFactor', 5n),
        { ok: false, view_: sel('previewBasketSale'), data: '0xdeadbeef' },
        answer('closeOutPriceBasis', [true, 99n]),
      ],
    });
    const got = await askAsCloseOut({ client: { simulateContract } as never, diamond: DIAMOND, blockNumber: 3n }, [
      { id: 1n, kind: 'HealthFactor' },
      { id: 2n, kind: 'LiquidationSale' },
      { id: 1n, kind: 'PriceBasis' },
    ]);
    expect(got).toEqual([
      { ok: true, view: 'calculateHealthFactor', value: 5n },
      { ok: false, view: 'previewBasketSale', reason: '0xdeadbeef' },
      { ok: true, view: 'closeOutPriceBasis', value: [true, 99n] },
    ]);
    expect(simulateContract).toHaveBeenCalledTimes(1);
    expect(simulateContract.mock.calls[0]![0]).toMatchObject({ functionName: 'previewAsCloseOut', args: [[{ id: 1n, kind: 0 }, { id: 2n, kind: 2 }, { id: 1n, kind: 6 }]], blockNumber: 3n });
  });

  it('gives the answers as the chain gave them, and asks nothing for no asks', async () => {
    const result = [{ ok: true, view_: '0xdeadbeef' as Hex, data: '0x01' as Hex }];
    const simulateContract = vi.fn().mockResolvedValue({ result });
    const deps = { client: { simulateContract } as never, diamond: DIAMOND };
    expect(await askAsCloseOutRaw(deps, [])).toEqual([]);
    expect(simulateContract).not.toHaveBeenCalled();
    expect(await askAsCloseOutRaw(deps, [{ id: 1n, kind: 'Ltv' }])).toEqual(result);
  });

  it('refuses an answer list of another length, and lets a failed call through', async () => {
    const short = { simulateContract: vi.fn().mockResolvedValue({ result: [] }) } as never;
    await expect(askAsCloseOut({ client: short, diamond: DIAMOND }, [{ id: 1n, kind: 'Ltv' }])).rejects.toThrow(/0 answers for 1 asks/);
    const failed = { simulateContract: vi.fn().mockRejectedValue(new Error('PriceReadOutOfGas')) } as never;
    await expect(askAsCloseOut({ client: failed, diamond: DIAMOND }, [{ id: 1n, kind: 'Ltv' }])).rejects.toThrow('PriceReadOutOfGas');
  });

  it('sizes one asset’s sale as the close-out would, and quotes nothing it can’t read', async () => {
    const view = DIAMOND_ABI_VIEM.find((e) => e.type === 'function' && e.name === 'previewForcedSale') as AbiFunction;
    const plan = { debt: 9n, need: 9n, sell: 5n, floor: 1n, covered: true, maxSell: 6n, floorBps: 0n };
    const answer = { ok: true, view_: toFunctionSelector(view), data: encodeFunctionResult({ abi: [view], functionName: 'previewForcedSale', result: plan } as never) };
    const read = (raw: unknown) =>
      readCloseOutSalePlan({ client: { simulateContract: vi.fn().mockResolvedValue({ result: [raw] }) } as never, diamond: DIAMOND, loanId: 1n, kind: 'DefaultSale' });
    expect(await read(answer)).toMatchObject({ sell: 5n, maxSell: 6n });
    await expect(read({ ...answer, ok: false, data: '0xdeadbeef' })).rejects.toThrow(/refused \(0xdeadbeef\)/);
  });

  it('tells a loan with no ratio from a figure that can’t be read now', () => {
    expect(loanHasNoRatio('0x1fb202b3')).toBe(true);
    expect(loanHasNoRatio('0xdeadbeef')).toBe(false);
  });
});
