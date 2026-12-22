/**
 * #4855 — the per-network gas readiness command's fee-model check against a
 * real receipt.
 */
import { describe, expect, it } from 'vitest';
import { checkFeeModelAgainstReceipt } from '../host/gasReadinessHost';

const reader = (blocks: string[][], receipts: Record<string, Record<string, unknown>>) => ({
  getBlock: async (args: { blockTag?: string; blockNumber?: bigint }) => {
    const n = args.blockNumber ?? BigInt(blocks.length - 1);
    return { number: n, transactions: blocks[Number(n)] ?? [] };
  },
  getTransactionReceipt: async ({ hash }: { hash: string }) => receipts[hash]!,
});

describe('checkFeeModelAgainstReceipt', () => {
  it('agrees when a gas-only network charges no L1 data fee', async () => {
    const r = await checkFeeModelAgainstReceipt(reader([['0x1']], { '0x1': { type: 'legacy' } }) as never, 97);
    expect(r.refusal).toBeNull();
    expect(r.note).toMatch(/agrees with gasOnly/);
  });
  it('refuses a gas-only record on a network whose receipts carry an L1 data fee', async () => {
    const r = await checkFeeModelAgainstReceipt(reader([['0x1']], { '0x1': { type: 'eip1559', l1Fee: 5n } }) as never, 97);
    expect(r.refusal?.code).toBe('FEE_MODEL_UNSUPPORTED');
  });
  it('skips an OP-stack system deposit and reads an earlier block', async () => {
    const r = await checkFeeModelAgainstReceipt(
      reader([['0xa'], ['0xd']], { '0xd': { type: 'deposit' }, '0xa': { type: 'eip1559', l1Fee: 1n } }) as never,
      84532,
    );
    expect(r.refusal).toBeNull();
    expect(r.note).toMatch(/agrees with opStack/);
  });
  it('says so, and refuses nothing, when it finds no transaction or cannot read', async () => {
    expect((await checkFeeModelAgainstReceipt(reader([[], []], {}) as never, 97)).note).toMatch(/not compared/);
    const down = { getBlock: async () => { throw new Error('down'); }, getTransactionReceipt: async () => ({}) };
    const r = await checkFeeModelAgainstReceipt(down as never, 97);
    expect(r.refusal).toBeNull();
    expect(r.note).toMatch(/not compared/);
  });
});
