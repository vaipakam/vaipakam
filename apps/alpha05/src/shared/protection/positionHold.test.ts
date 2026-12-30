import { BaseError, ContractFunctionRevertedError, toEventSignature, toFunctionSignature, type Abi, type AbiEvent, type AbiFunction } from 'viem';
import { describe, expect, it } from 'vitest';
import { PositionNFTABI } from '@vaipakam/contracts/abis';
import { POSITION_HOLD_ABI, readPositionHold } from './positionHold';

const NFT = `0x${'aa'.repeat(20)}` as const;
const ME = `0x${'0e'.repeat(20)}` as const;
type Reader = Parameters<typeof readPositionHold>[0];
const reader = (hold: readonly boolean[] | Error, lock: readonly unknown[] | Error = [false, 0n, 0n, 0n, 0n, 0n, 0n]) =>
  ({
    readContract: async ({ functionName }: { functionName: string }) => {
      const v = functionName === 'holdOf' ? hold : lock;
      if (v instanceof Error) throw v;
      return v;
    },
  }) as unknown as Reader;
const at = (c: Reader) => readPositionHold(c, NFT, ME, 1n);

describe('POSITION_HOLD_ABI', () => {
  it('is the token contract’s own: every entry exists there, with the same inputs and outputs', () => {
    const shape = (e: Abi[number]) => {
      const types = (v: unknown) => (v as { type: string; indexed?: boolean }[] | undefined)?.map((i) => `${i.type}${i.indexed ? ' indexed' : ''}`).join(',') ?? '';
      const io = e as { type: string; name?: string; inputs?: unknown; outputs?: unknown; stateMutability?: string };
      const name = e.type === 'function' ? toFunctionSignature(e as AbiFunction) : e.type === 'event' ? toEventSignature(e as AbiEvent) : io.name;
      return [io.type, name, types(io.inputs), types(io.outputs), io.stateMutability ?? ''].join('|');
    };
    const own = new Set((PositionNFTABI as Abi).map(shape));
    expect(POSITION_HOLD_ABI.map((e) => shape(e as Abi[number])).filter((s) => !own.has(s))).toEqual([]);
  });
});

describe('what holds a wallet’s position tokens', () => {
  it('states the tokens’ own lock and the vault’s hold apart', async () => {
    expect(await at(reader([false, false, false, false]))).toEqual({ ownLock: false, delay: 0, unlockAt: 0, unlockLapsesAt: 0, vault: 'free' });
    expect(await at(reader([true, false, true, false]))).toMatchObject({ ownLock: false, vault: 'holds' });
    expect(await at(reader([true, false, false, true]))).toMatchObject({ ownLock: false, vault: 'unread' });
    expect(await at(reader([true, true, false, false], [true, 60n, 100n, 0n, 0n, 200n, 0n]))).toEqual({ ownLock: true, delay: 60, unlockAt: 100, unlockLapsesAt: 200, vault: 'free' });
  });

  it('is unread when the token contract gives no answer, and passes a failed source on', async () => {
    const refused = new BaseError('refused', { cause: new ContractFunctionRevertedError({ abi: POSITION_HOLD_ABI, functionName: 'holdOf' }) });
    expect(await at(reader(refused))).toBeNull();
    expect(await at(reader([false, false, false, false], refused))).toBeNull();
    await expect(at(reader(new Error('timeout')))).rejects.toThrow('timeout');
  });
});
