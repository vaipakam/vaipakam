import { describe, it, expect, vi } from 'vitest';
import { BaseError, ContractFunctionRevertedError, type Address, type PublicClient } from 'viem';
import { AutoLifecycleFacetABI } from '@vaipakam/contracts/abis';
import {
  closingFirst,
  contractWindowVerdict,
  findOpenLoans,
  fundingVerdict,
  readContractWindow,
  readFundingVerdict,
  sortLoans,
} from '../src/autoLifecycle';

const DAY = 86_400n;
const DIAMOND = '0x00000000000000000000000000000000000d1a30' as Address;

/** A read that reverts with `errorName`, the way viem surfaces one. */
function revert(errorName: string): Error {
  const inner = new ContractFunctionRevertedError({
    abi: AutoLifecycleFacetABI as never,
    functionName: 'getAutoExtendWindow',
    data: '0x',
  });
  (inner as { data?: unknown }).data = { errorName, args: [] };
  return new BaseError('reverted', { cause: inner });
}

describe('contract window (#2738)', () => {
  const OPENS = 1_800_000_000n;
  const CLOSES = OPENS + 6n * DAY;

  it('is open between the published bounds, both inclusive', () => {
    expect(contractWindowVerdict(OPENS, CLOSES, OPENS - 1n)).toBe(`window opens at ${OPENS}`);
    expect(contractWindowVerdict(OPENS, CLOSES, OPENS)).toBeNull();
    expect(contractWindowVerdict(OPENS, CLOSES, CLOSES)).toBeNull();
    expect(contractWindowVerdict(OPENS, CLOSES, CLOSES + 1n)).toBe(`past grace (ended ${CLOSES})`);
  });

  it('reads the loan\'s window from the view', async () => {
    const client = {
      readContract: async (req: { functionName: string; args?: readonly unknown[] }) => {
        expect(req.functionName).toBe('getAutoExtendWindow');
        expect(req.args).toEqual([7n]);
        return [OPENS, CLOSES] as const;
      },
    };
    expect(await readContractWindow(client as never, DIAMOND, 7n, OPENS + DAY)).toBeNull();
    expect(await readContractWindow(client as never, DIAMOND, 7n, OPENS - DAY)).toMatch(/^window opens at /);
  });

  it('skips a loan that left Active since its page was read', async () => {
    const client = { readContract: async () => { throw revert('LoanNotActive'); } };
    expect(await readContractWindow(client as never, DIAMOND, 7n, OPENS)).toBe('no longer active');
  });

  it('leaves the loan for the next run when the view does not read', async () => {
    const client = { readContract: async () => { throw new Error('rpc down'); } };
    expect(await readContractWindow(client as never, DIAMOND, 7n, OPENS)).toEqual({ unread: expect.stringMatching(/^window unread — /) });
  });
});

describe('extension funding (#2814)', () => {
  const ASSET = '0x00000000000000000000000000000000000000a5' as Address;
  const HOLDER = '0x00000000000000000000000000000000000000b0' as Address;

  it('passes an extension the reserve and the other free balance cover together', () => {
    expect(fundingVerdict({ asset: ASSET, reserved: 60n, otherFree: 40n, chargeNow: 100n })).toBeNull();
    expect(fundingVerdict({ asset: ASSET, reserved: 100n, otherFree: 0n, chargeNow: 100n })).toBeNull();
    expect(fundingVerdict({ asset: ASSET, reserved: 0n, otherFree: 100n, chargeNow: 100n })).toBeNull();
  });

  it('names the three figures when the two fall short', () => {
    expect(fundingVerdict({ asset: ASSET, reserved: 60n, otherFree: 39n, chargeNow: 100n })).toBe(
      `unfunded: reserve 60 + other free 39 < charge 100 (asset ${ASSET})`,
    );
  });

  it('reads the holder\'s funding for the loan from the view', async () => {
    const client = {
      readContract: async (req: { functionName: string; args?: readonly unknown[] }) => {
        expect(req.functionName).toBe('getExtendFunding');
        expect(req.args).toEqual([7n, HOLDER]);
        return [ASSET, 10n, 5n, 20n, 30n] as const;
      },
    };
    expect(await readFundingVerdict(client as never, DIAMOND, 7n, HOLDER)).toBe(
      `unfunded: reserve 10 + other free 5 < charge 20 (asset ${ASSET})`,
    );
  });

  it('leaves the loan for the next run when the view does not read', async () => {
    const client = { readContract: async () => { throw new Error('rpc down'); } };
    expect(await readFundingVerdict(client as never, DIAMOND, 7n, HOLDER)).toEqual({ unread: expect.stringMatching(/^funding unread — /) });
  });
});

describe('which loans are looked at closer', () => {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const yes = { status: 'success', result: { enabled: true } };
  const no = { status: 'success', result: { enabled: false } };
  const lost = { status: 'failure', error: new Error('no answer') };
  const opens = (at: bigint) => ({ status: 'success', result: [at, at + DAY] });

  it('leaves out only what the answers rule out, in one request', async () => {
    const answers: Record<string, unknown[]> = {
      1: [yes, yes, opens(now - 10n)],
      2: [yes, no, opens(now - 10n)],
      3: [lost, no, lost],
      4: [yes, lost, opens(now - 10n)],
      5: [yes, yes, opens(now + DAY)],
      6: [yes, yes, lost],
      // Past its close: the contract would refuse it, and by closing time it would go first.
      7: [yes, yes, { status: 'success', result: [now - DAY, now - 10n] }],
    };
    const multicall = vi.fn(async ({ contracts }: { contracts: { functionName: string; args: [bigint] }[] }) =>
      contracts.map((c) => answers[String(c.args[0])][['getAutoExtendBorrowerCaps', 'getAutoExtendLenderCaps', 'getAutoExtendWindow'].indexOf(c.functionName)]),
    );
    const sorted = await sortLoans({ multicall } as unknown as PublicClient, DIAMOND, [1n, 2n, 3n, 4n, 5n, 6n, 7n], Number.POSITIVE_INFINITY, 'test');
    expect([...sorted]).toEqual([
      [1n, { closesAt: now - 10n + DAY }],
      [2n, 'skip'],
      [3n, 'skip'],
      [4n, 'unread'],
      [5n, 'skip'],
      // The window did not answer: the attempt asks it again and says why.
      [6n, { closesAt: null }],
      [7n, 'skip'],
    ]);
    expect(multicall).toHaveBeenCalledTimes(1);
  });
});

describe('the order loans are extended in', () => {
  it('takes the window that closes first, and one whose close is unknown last', () => {
    const loans = [
      { id: 1n, closesAt: 300n },
      { id: 2n, closesAt: null },
      { id: 3n, closesAt: 100n },
      { id: 4n, closesAt: 200n },
      { id: 5n, closesAt: 100n },
    ];
    expect(closingFirst(loans).map((l) => l.id)).toEqual([3n, 5n, 4n, 1n, 2n]);
    expect(loans[0].id, 'the list it was given is left as it was').toBe(1n);
  });
});

describe('a look over the active loans that stops early', () => {
  const now = BigInt(Math.floor(Date.now() / 1000));
  const multicall = async ({ contracts }: { contracts: { functionName: string }[] }) =>
    contracts.map((c) => ({ status: 'success', result: c.functionName === 'getAutoExtendWindow' ? [now - 10n, now + DAY] : { enabled: true } }));
  /** A book of two pages: the first holds one loan, the second is `second`. */
  const look = (second: () => Promise<bigint[]>, cutoff: number) => {
    let page = 0;
    const readContract = async () => (page++ === 0 ? [7n] : second());
    return findOpenLoans({ readContract, multicall } as unknown as PublicClient, DIAMOND, { total: 400n, run: 0, cutoff, label: 'test' });
  };
  const kept = { open: [{ id: 7n, closesAt: now + DAY }], scanned: 1, unread: 0, pageUnread: true };

  it('keeps what it found when a later page fails', async () => {
    expect(await look(() => Promise.reject(new Error('down')), Date.now() + 60_000)).toEqual(kept);
  });

  it('ends at the cutoff while a later page is still unanswered, and keeps what it found', async () => {
    const cutoff = Date.now() + 200;
    expect(await look(() => new Promise(() => {}), cutoff)).toEqual(kept);
    expect(Date.now() - cutoff).toBeLessThan(2_000);
  });

  it('asks for no page past the cutoff', async () => {
    const readContract = vi.fn();
    const client = { readContract, multicall } as unknown as PublicClient;
    const found = await findOpenLoans(client, DIAMOND, { total: 400n, run: 0, cutoff: Date.now() - 1, label: 'test' });
    expect(found.open).toEqual([]);
    expect(readContract).not.toHaveBeenCalled();
  });
});
