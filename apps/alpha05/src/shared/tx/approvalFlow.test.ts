import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import { refusalFromError } from '../eligibility/refusal';
import type { AllowanceIo } from './approval';
import { submissionUnknown } from './submission';

type Hex = `0x${string}`;
const TOKEN: Hex = '0x1111111111111111111111111111111111111111';
const WALLET: Hex = '0x2222222222222222222222222222222222222222';
const DIAMOND: Hex = '0x3333333333333333333333333333333333333333';

const sent: bigint[] = [];
vi.mock('wagmi/actions', () => ({
  // #3434: the delegation read before a send; no client here, so no delegation is read.
  getPublicClient: () => undefined,
  getAccount: () => ({ status: 'connected', address: WALLET, chainId: 1 }),
  writeContract: vi.fn(async (_c: unknown, req: { args: [Hex, bigint] }) => {
    sent.push(req.args[1]);
    allowance = req.args[1];
    return '0xabc';
  }),
  waitForTransactionReceipt: vi.fn(async () => ({ blockNumber: 21n })),
}));

const { approvalFlow } = await import('./approvalFlow');

/** The allowance the chain holds now; a read below block 20 sees the one
 *  before the approval (a node that has not caught up). */
let allowance = 0n;
const reads: (bigint | undefined)[] = [];
const client = {
  getBlockNumber: vi.fn(async () => 15n),
  readContract: vi.fn(async (req: { blockNumber?: bigint }) => {
    reads.push(req.blockNumber);
    return req.blockNumber !== undefined && req.blockNumber < 20n ? 0n : allowance;
  }),
};
const own = { account: WALLET, read: async <T>(fn: (c: never) => Promise<T>) => ({ value: await fn(client as never), via: 'wallet' }) } as unknown as OwnStateClient;
const copy = { text: (k: string) => k, format: (k: string) => k } as never;
const flow = () => approvalFlow({ own, config: {} as Config, chainId: 1, diamond: DIAMOND, copy, exactAmount: (_t, v) => String(v), setStep: () => {} });

beforeEach(() => {
  sent.length = 0;
  reads.length = 0;
});

describe('putting an allowance back', () => {
  it('reads it no earlier than the block the approval mined in, so a lagging node cannot pass the reset as done', async () => {
    allowance = 500n;
    const back = await flow().putBack(TOKEN, 0n, 500n, 20n);
    // The head reads 15, the approval mined at 20: the allowance is read at 20.
    expect(reads[0]).toBe(20n);
    expect(client.getBlockNumber).toHaveBeenCalledWith({ cacheTime: 0 });
    expect(sent).toEqual([0n]);
    expect(back.status).toBe('done');
  });
  it('keeps the residual amount without exposing raw wallet request details', async () => {
    allowance = 500n;
    const { writeContract } = await import('wagmi/actions');
    vi.mocked(writeContract).mockRejectedValueOnce(Object.assign(new Error('RPC request data'), { code: -32602 }));
    const clean = approvalFlow({
      own, config: {} as Config, chainId: 1, diamond: DIAMOND,
      copy: { text: (k: string) => k, format: (_k: string, vars: unknown) => JSON.stringify(vars) } as never,
      exactAmount: (_t, v) => String(v), setStep: () => {},
    });
    const result = await clean.putBack(TOKEN, 0n, 500n, 20n);
    expect(result.status).toBe('not-done');
    expect(result.sentence).toContain('500');
    expect(result.sentence).toContain('approval.restoreRefused');
    expect(result.sentence).not.toContain('RPC request data');
  });
  it('is unknown when the wallet does not say whether it sent the reset', async () => {
    allowance = 500n;
    const { writeContract } = await import('wagmi/actions');
    vi.mocked(writeContract).mockRejectedValueOnce(new Error('connection lost'));
    expect((await flow().putBack(TOKEN, 0n, 500n, 20n)).status).toBe('unknown');
  });
  it('without a known block reads the latest state', async () => {
    allowance = 0n;
    await flow().putBack(TOKEN, 0n, 500n, null);
    expect(reads[0]).toBeUndefined();
  });
});

describe('approving exactly', () => {
  /** A token that takes a new amount only from zero, so the approval is two
   *  wallet steps. */
  const twoSteps = (io: AllowanceIo): AllowanceIo => ({ ...io, accepts: async (amount) => allowance === 0n || amount === 0n });
  const rejected = () => Object.assign(new Error('User rejected the request.'), { code: 4001 });

  it('puts back what the first step changed when the second is declined', async () => {
    allowance = 30n;
    const { writeContract } = await import('wagmi/actions');
    const f = flow();
    const io = twoSteps(f.allowanceIo(TOKEN));
    // The first step (to zero) lands; the second is declined; then the reset.
    vi.mocked(writeContract)
      .mockImplementationOnce((async () => {
        sent.push(0n);
        allowance = 0n;
        return '0x1';
      }) as never)
      .mockRejectedValueOnce(rejected());
    await expect(f.approveExactly(io, TOKEN, 50n, 30n)).rejects.toMatchObject({ refusal: { code: 'ApprovalNotSet' } });
    expect(sent).toEqual([0n, 30n]);
    expect(allowance).toBe(30n);
  });
  it('puts nothing back, and says so, when the wallet may have sent a step', async () => {
    allowance = 0n;
    const { writeContract } = await import('wagmi/actions');
    vi.mocked(writeContract).mockRejectedValueOnce(new Error('connection lost'));
    const f = flow();
    const err = await f.approveExactly(f.allowanceIo(TOKEN), TOKEN, 50n, 0n).catch((e: unknown) => e);
    expect(submissionUnknown(err)?.message).toBe('approval.maybeSent');
    expect(sent).toEqual([]);
  });
  it('a first prompt the wallet declined is a decline, with nothing to put back', async () => {
    allowance = 0n;
    const { writeContract } = await import('wagmi/actions');
    vi.mocked(writeContract).mockRejectedValueOnce(rejected());
    const f = flow();
    const err = await f.approveExactly(f.allowanceIo(TOKEN), TOKEN, 50n, 0n).catch((e: unknown) => e);
    expect(submissionUnknown(err)).toBeNull();
    expect(refusalFromError(err).code).toBe('UserRejected');
    expect(sent).toEqual([]);
  });
});
