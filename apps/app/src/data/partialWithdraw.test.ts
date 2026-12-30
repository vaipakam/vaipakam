import { readFileSync } from 'node:fs';
/**
 * UX3-009 — the take-back-extra-collateral rules. What the page may say
 * about the live ceiling, and when a typed amount may be sent, are pure
 * functions pinned here; the reads behind the ceiling are driven with a
 * fake client so each failure shape lands where it should.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  encodeErrorResult,
  type PublicClient,
} from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import {
  classifyMaxWithdrawable,
  ORDER_STEP,
  swapToRepayOrderState,
  withdrawPreflightBlock,
  withdrawCaveats,
  readMaxWithdrawable,
  withdrawAmountProblem,
} from './partialWithdraw';

const DIAMOND = '0x00000000000000000000000000000000000000dd' as const;
const WETH = '0x00000000000000000000000000000000000000e1';
const VPFI = '0x00000000000000000000000000000000000000f1';

const revert = () =>
  new ContractFunctionExecutionError(
    new ContractFunctionRevertedError({ abi: [], functionName: 'x' }),
    { abi: [], functionName: 'x' },
  );

type Reads = Record<string, unknown | (() => unknown)>;
function client(reads: Reads): PublicClient {
  return {
    readContract: async ({ functionName }: { functionName: string }) => {
      if (!(functionName in reads)) throw new Error(`unexpected read ${functionName}`);
      const r = reads[functionName];
      return typeof r === 'function' ? (r as () => unknown)() : r;
    },
  } as unknown as PublicClient;
}

describe('classifyMaxWithdrawable', () => {
  it('never reports a failed read as zero', () => {
    expect(classifyMaxWithdrawable({ data: undefined, isError: true, liveActive: true })).toEqual({
      kind: 'unconfirmed',
    });
    // Even when stale data from an earlier poll is still in hand.
    expect(
      classifyMaxWithdrawable({
        data: { max: 0n, illiquid: false, isVpfi: false, paused: false },
        isError: true, liveActive: true,
      }),
    ).toEqual({ kind: 'unconfirmed' });
  });

  it('is loading until the first answer', () => {
    expect(classifyMaxWithdrawable({ data: undefined, isError: false, liveActive: true })).toEqual({
      kind: 'loading',
    });
  });

  it('states a positive ceiling as an amount', () => {
    expect(
      classifyMaxWithdrawable({
        data: { max: 5n, illiquid: false, isVpfi: false, paused: false },
        isError: false, liveActive: true,
      }),
    ).toEqual({ kind: 'some', max: 5n });
  });

  it('names the reason for a zero ceiling only when it was determined', () => {
    const zero = (illiquid: boolean | undefined) =>
      classifyMaxWithdrawable({ data: { max: 0n, illiquid, isVpfi: false, paused: false }, isError: false, liveActive: true });
    expect(zero(true)).toEqual({ kind: 'none-unpriced' });
    expect(zero(false)).toEqual({ kind: 'none-needed' });
    expect(zero(undefined)).toEqual({ kind: 'none-unknown' });
  });
});

describe('withdrawAmountProblem', () => {
  const some = { kind: 'some', max: 100n } as const;
  it('accepts an amount up to and including the ceiling', () => {
    expect(withdrawAmountProblem({ parsed: 1n, state: some })).toBeNull();
    expect(withdrawAmountProblem({ parsed: 100n, state: some })).toBeNull();
  });
  it('refuses an amount over the ceiling', () => {
    expect(withdrawAmountProblem({ parsed: 101n, state: some })).toBe('over-max');
  });
  it('refuses an empty or zero amount', () => {
    expect(withdrawAmountProblem({ parsed: 'invalid', state: some })).toBe('invalid');
    expect(withdrawAmountProblem({ parsed: 0n, state: some })).toBe('invalid');
  });
  it('refuses any amount while there is no confirmed positive ceiling', () => {
    for (const state of [
      { kind: 'loading' },
      { kind: 'unconfirmed' },
      { kind: 'none-needed' },
      { kind: 'none-unpriced' },
      { kind: 'none-unknown' },
    ] as const) {
      expect(withdrawAmountProblem({ parsed: 1n, state })).toBe('no-ceiling');
    }
  });
  it('names an amount with more decimals than the token has (#2389 r3)', () => {
    expect(withdrawAmountProblem({ parsed: 'too-precise', state: some })).toBe('too-precise');
  });
});

describe('classifyMaxWithdrawable — pause (#2389 r3)', () => {
  it('says the deployment is paused even when the ceiling reads positive', () => {
    expect(
      classifyMaxWithdrawable({
        data: { max: 5n, illiquid: false, isVpfi: false, paused: true },
        isError: false, liveActive: true,
      }),
    ).toEqual({ kind: 'paused' });
  });
});

describe('readMaxWithdrawable', () => {
  const base = { diamondAddress: DIAMOND, loanId: 9n, collateralAsset: WETH };

  it('returns the ceiling with both explanatory facts', async () => {
    const r = await readMaxWithdrawable({
      ...base,
      publicClient: client({
        calculateMaxWithdrawable: 42n,
        liquidityAnswer: [0, '0x0000000000000000000000000000000000000000'],
        getVPFIToken: VPFI,
        paused: false,
      }),
    });
    expect(r).toEqual({ refusal: undefined, max: 42n, illiquid: false, isVpfi: false, paused: false });
  });

  it('recognises VPFI collateral', async () => {
    const r = await readMaxWithdrawable({
      ...base,
      collateralAsset: VPFI.toUpperCase().replace('0X', '0x'),
      publicClient: client({
        calculateMaxWithdrawable: 1n,
        liquidityAnswer: [0, '0x0000000000000000000000000000000000000000'],
        getVPFIToken: VPFI,
      }),
    });
    expect(r.isVpfi).toBe(true);
  });

  it('marks unpriceable collateral', async () => {
    const r = await readMaxWithdrawable({
      ...base,
      publicClient: client({
        calculateMaxWithdrawable: 0n,
        liquidityAnswer: [1, '0x0000000000000000000000000000000000000000'],
        getVPFIToken: VPFI,
      }),
    });
    expect(r.illiquid).toBe(true);
  });

  it('degrades the explanatory reads to unknown rather than guessing', async () => {
    const r = await readMaxWithdrawable({
      ...base,
      publicClient: client({
        calculateMaxWithdrawable: 0n,
        liquidityAnswer: () => {
          throw new Error('rpc down');
        },
        getVPFIToken: () => {
          throw new Error('rpc down');
        },
      }),
    });
    expect(r).toEqual({ max: 0n, illiquid: undefined, isVpfi: undefined });
  });

  // The smallest withdrawal is asked of the contract only for a zero
  // ceiling, so the reason it names is the one shown.
  const refusedWith = (errorName: 'ProtectedVaultLocked' | 'HealthFactorTooLow', args: readonly unknown[]) => {
    const simulateContract = vi.fn(async () => {
      throw new ContractFunctionExecutionError(
        new ContractFunctionRevertedError({
          abi: DIAMOND_ABI_VIEM,
          functionName: 'partialWithdrawCollateral',
          data: encodeErrorResult({ abi: DIAMOND_ABI_VIEM, errorName, args } as never),
        }),
        { abi: DIAMOND_ABI_VIEM, functionName: 'partialWithdrawCollateral', args: [9n, 1n] },
      );
    });
    return simulateContract;
  };
  const HOLDER = '0x00000000000000000000000000000000000000aa' as const;
  const readAs = (max: bigint, simulateContract: unknown) =>
    readMaxWithdrawable({
      ...base,
      holder: HOLDER,
      publicClient: {
        ...client({
          calculateMaxWithdrawable: max,
          liquidityAnswer: [0, '0x0000000000000000000000000000000000000000'],
          getVPFIToken: VPFI,
        }),
        simulateContract,
      } as never,
    });

  it('names a locked account as the reason for a zero ceiling, never the loan\u2019s health', async () => {
    const r = await readAs(0n, refusedWith('ProtectedVaultLocked', [HOLDER]));
    const state = classifyMaxWithdrawable({ data: r, isError: false, liveActive: true });
    expect(state).toEqual({ kind: 'none-refused', why: expect.stringMatching(/locked/i) });
  });

  it('keeps the health reason where health is what the contract names', async () => {
    const r = await readAs(0n, refusedWith('HealthFactorTooLow', []));
    expect(classifyMaxWithdrawable({ data: r, isError: false, liveActive: true })).toEqual({ kind: 'none-needed' });
  });

  it('asks for no reason while something can be taken back', async () => {
    const simulate = refusedWith('ProtectedVaultLocked', [HOLDER]);
    await readAs(5n, simulate);
    expect(simulate).not.toHaveBeenCalled();
  });

  it('fails the whole answer when the ceiling itself cannot be read', async () => {
    await expect(
      readMaxWithdrawable({
        ...base,
        publicClient: client({
          calculateMaxWithdrawable: () => {
            throw new Error('rpc down');
          },
          liquidityAnswer: [0, '0x0000000000000000000000000000000000000000'],
          getVPFIToken: VPFI,
        }),
      }),
    ).rejects.toThrow('rpc down');
  });
});

describe('swapToRepayOrderState', () => {
  const read = (orderStopsStep: unknown) =>
    swapToRepayOrderState({
      publicClient: client({ orderStopsStep }),
      diamondAddress: DIAMOND,
      loanId: 1n,
      step: ORDER_STEP.collateralWithdrawn,
      by: DIAMOND,
    });
  it('is the contract’s own answer for the step', async () => {
    expect(await read(true)).toBe('live');
    expect(await read(false)).toBe('none');
  });
  it('is unknown on any failure, never read as "no order" (#2389 r1)', async () => {
    for (const err of [revert(), new Error('rpc down')]) {
      expect(
        await read(() => {
          throw err;
        }),
      ).toBe('unknown');
    }
  });
  it('names the steps by their place in the contract’s list', () => {
    const src = readFileSync(
      new URL('../../../../contracts/src/libraries/LibLiveOrder.sol', import.meta.url),
      'utf8',
    );
    const steps = /enum OrderEnd \{([^}]*)\}/.exec(src)![1]!.split(',').map((x) => x.trim());
    expect(steps[ORDER_STEP.collateralWithdrawn]).toBe('CollateralWithdrawn');
    expect(steps[ORDER_STEP.offsetUsed]).toBe('OffsetUsed');
  });
});

describe('withdrawPreflightBlock (#2389 r2)', () => {
  const ok = {
    refinancePending: false,
    refinanceDiscovery: 'clear' as const,
    paused: false as const,
    saleState: 'none' as const,
    swapOrder: 'none' as const,
    liveMax: 100n,
    wei: 50n,
  };
  it('blocks while an acceptable refinance request is open (#2389 r5)', () => {
    expect(withdrawPreflightBlock({ ...ok, refinancePending: true })).toBe('refinance-pending');
  });
  it('blocks on a request the live on-chain discovery found, and when it could not answer (#2391)', () => {
    expect(withdrawPreflightBlock({ ...ok, refinanceDiscovery: 'open' })).toBe('refinance-pending');
    expect(withdrawPreflightBlock({ ...ok, refinanceDiscovery: 'unchecked' })).toBe('refinance-unchecked');
    // #2406 r3 — a scan cut short by the page cap has its own reason.
    expect(withdrawPreflightBlock({ ...ok, refinanceDiscovery: 'capped' })).toBe('refinance-capped');
  });
  it('blocks while the deployment is paused, and when the pause read failed (#2389 r3)', () => {
    expect(withdrawPreflightBlock({ ...ok, paused: true })).toBe('paused');
    expect(withdrawPreflightBlock({ ...ok, paused: 'unknown' })).toBe('pause-unchecked');
  });
  it('sends when every check answered clear and the amount fits', () => {
    expect(withdrawPreflightBlock(ok)).toBeNull();
  });
  it('blocks on a linked sale listing in any of its states', () => {
    for (const saleState of ['live', 'clearable', 'accepted'] as const) {
      expect(withdrawPreflightBlock({ ...ok, saleState }), saleState).toBe('sale-listed');
    }
  });
  it('blocks when the sale-listing check could not answer', () => {
    expect(withdrawPreflightBlock({ ...ok, saleState: 'unknown' })).toBe('sale-unchecked');
  });
  it('blocks on a stored swap order, and when that check could not answer', () => {
    expect(withdrawPreflightBlock({ ...ok, swapOrder: 'live' })).toBe('swap-order');
    expect(withdrawPreflightBlock({ ...ok, swapOrder: 'unknown' })).toBe('swap-unchecked');
  });
  it('blocks an amount over the live limit, naming whether any is left', () => {
    expect(withdrawPreflightBlock({ ...ok, wei: 101n })).toBe('over-max');
    expect(withdrawPreflightBlock({ ...ok, liveMax: 0n, wei: 1n })).toBe('none-left');
    expect(withdrawPreflightBlock({ ...ok, wei: 100n })).toBeNull();
  });
});

describe('withdrawCaveats (#2389 r4)', () => {
  it('states nothing when both facts are known and clear', () => {
    expect(withdrawCaveats({ paused: false, saleHold: 'none' })).toEqual([]);
  });
  it('states an unread pause', () => {
    expect(withdrawCaveats({ paused: undefined, saleHold: 'none' })).toEqual(['pause-unknown']);
  });
  it('states a missing sale-listing answer — failed probe or pre-refresh deployment', () => {
    expect(withdrawCaveats({ paused: false, saleHold: undefined })).toEqual(['sale-unknown']);
    expect(withdrawCaveats({ paused: false, saleHold: 'unknown' })).toEqual(['sale-unknown']);
  });
});

describe('classifyMaxWithdrawable — live status (#2389 r7)', () => {
  const zero = { max: 0n, illiquid: false, isVpfi: false, paused: false };
  it('gives no reason for a zero until the live status confirms Active', () => {
    expect(classifyMaxWithdrawable({ data: zero, isError: false, liveActive: false })).toEqual({
      kind: 'none-status-unconfirmed',
    });
    expect(classifyMaxWithdrawable({ data: zero, isError: false, liveActive: true })).toEqual({
      kind: 'none-needed',
    });
  });
  it('trusts a positive ceiling without the live status — the contract answers zero for a closed loan', () => {
    expect(
      classifyMaxWithdrawable({ data: { ...zero, max: 5n }, isError: false, liveActive: false }),
    ).toEqual({ kind: 'some', max: 5n });
  });
});
