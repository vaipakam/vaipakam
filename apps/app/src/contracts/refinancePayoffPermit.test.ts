/**
 * #1558 — the refinance payoff permit. The typed data the wallet signs is
 * held to the witness type string the contract hands Permit2, read from
 * the contract source itself: a wallet encodes the witness from these
 * types, so a field the two spell differently would make every signature
 * fail inside Permit2. The permit checks and the request's last fillable
 * moment are pinned too.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  concat,
  encodeAbiParameters,
  hashTypedData,
  keccak256,
  toBytes,
  zeroAddress,
  type Hex,
} from 'viem';
// The Permit2 approval step is the ERC-20 module's; the attach test drives
// the steps after it.
const erc20 = vi.hoisted(() => ({
  ensureAllowance: vi.fn(async (_o: unknown) => undefined as unknown),
}));
vi.mock('./erc20', () => erc20);
// The quote reads the loan's end through the loan mirror; pin it so the
// quote test states only its own arithmetic.
vi.mock('./loanLive', async (orig) => ({
  ...(await orig<typeof import('./loanLive')>()),
  loanEndTimeOf: () => 10_000n,
  // #3525 — no outage window in these fixtures: the grace end is unmoved.
  graceEndOf: (_live: unknown, grace: bigint) => 10_000n + grace,
}));

import { copy } from '../content/copy';
import {
  attachRefinancePayoffPermit,
  ensurePermit2Approval,
  lastFillableMoment,
  payoffPermitTypedData,
  permitNeeded,
  permitProblem,
  readPayoffQuote,
  readPostedShare,
  type RefinancePayoff,
} from './refinancePayoffPermit';
import { lifFeeOf } from '../lib/initiationFee';
import { PERMIT2_ADDRESS } from './usePermit2Signing';
import { beginFlow } from '../chainOnly/walletReads';
import type { ApprovalFlow } from './approvalFlow';

/** The generation these steps start in (#4431); the hosted build passes it. */
// These tests judge the helpers, not the step's end.
const flow = beginFlow() as ApprovalFlow;

const DIAMOND = '0x000000000000000000000000000000000000d1a0' as const;
const TOKEN = '0x00000000000000000000000000000000000000a1' as const;
const HOLDER = '0x00000000000000000000000000000000000000b0' as const;

/** The contract's `WITNESS_TYPE_STRING`, joined from its source. */
function contractWitnessTypeString(): string {
  const src = readFileSync(
    fileURLToPath(
      new URL('../../../../contracts/src/libraries/LibRefinancePayoff.sol', import.meta.url),
    ),
    'utf8',
  );
  const decl = src.match(/WITNESS_TYPE_STRING\s*=\s*((?:\s*"[^"]*")+)\s*;/);
  if (!decl) throw new Error('WITNESS_TYPE_STRING not found');
  return [...decl[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]).join('');
}

const u = (t: string) => keccak256(toBytes(t));

describe('payoffPermitTypedData', () => {
  it('signs the digest Permit2 builds from the contract’s witness type string', () => {
    const a = {
      chainId: 84532,
      diamond: DIAMOND,
      token: TOKEN,
      maxAmount: 1_234_567n,
      nonce: 0x1558n,
      deadline: 1_900_000_000n,
      loanId: 7n,
      offerId: 42n,
    };
    // Permit2's permitWitnessTransferFrom: its own stub, then the
    // integrator's witness type string, hashed as one type.
    const fullType =
      'PermitWitnessTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline,' +
      contractWitnessTypeString();
    const tokenPermissions = keccak256(
      encodeAbiParameters(
        [{ type: 'bytes32' }, { type: 'address' }, { type: 'uint256' }],
        [u('TokenPermissions(address token,uint256 amount)'), a.token, a.maxAmount],
      ),
    );
    const witness = keccak256(
      encodeAbiParameters(
        [{ type: 'bytes32' }, { type: 'uint256' }, { type: 'uint256' }],
        [u('RefinancePayoff(uint256 loanId,uint256 offerId)'), a.loanId, a.offerId],
      ),
    );
    const structHash = keccak256(
      encodeAbiParameters(
        [
          { type: 'bytes32' },
          { type: 'bytes32' },
          { type: 'address' },
          { type: 'uint256' },
          { type: 'uint256' },
          { type: 'bytes32' },
        ],
        [u(fullType), tokenPermissions, a.diamond, a.nonce, a.deadline, witness],
      ),
    );
    const domain = keccak256(
      encodeAbiParameters(
        [{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint256' }, { type: 'address' }],
        [
          u('EIP712Domain(string name,uint256 chainId,address verifyingContract)'),
          u('Permit2'),
          BigInt(a.chainId),
          PERMIT2_ADDRESS,
        ],
      ),
    );
    const expected = keccak256(concat(['0x1901' as Hex, domain, structHash]));
    expect(hashTypedData(payoffPermitTypedData(a))).toBe(expected);
  });
});

describe('lastFillableMoment', () => {
  it('is one second before the request’s expiry, never after the grace end', () => {
    expect(lastFillableMoment(1_000n, 5_000n)).toBe(999n);
    expect(lastFillableMoment(9_000n, 5_000n)).toBe(5_000n);
    // No expiry of its own: the grace end alone bounds it.
    expect(lastFillableMoment(0n, 5_000n)).toBe(5_000n);
  });
});

/** The posted request 42 of loan 7, as `getOfferDetails` gives it. */
const POSTED = {
  creator: HOLDER,
  refinanceTargetLoanId: 7n,
  amount: 1_000n,
  expiresAt: 5_000n,
  durationDays: 365n,
};

describe('readPayoffQuote — permit route (#1558, #3042)', () => {
  const VIEW = [TOKEN, 1_000n, 1_100n, 30n, 130n, HOLDER, 130n, 1n, 2_000n, false, true] as const;
  const quote = (offerId: bigint, extra: Record<string, unknown> = {}) => {
    const readContract = vi.fn(async (r: { functionName: string; args: readonly unknown[]; blockNumber?: bigint }) =>
      r.functionName === 'getOfferDetails' ? POSTED : VIEW,
    );
    const q = readPayoffQuote({
      publicClient: { readContract, getBlockNumber: async () => 90n } as never,
      diamond: DIAMOND,
      live: {} as never,
      loanId: 7n,
      offerId,
      requestAmount: 1_000n,
      lifTerms: { firstPeriodBps: 20, firstPeriodDays: 30, yearlyBps: 10_000, yearlyLimitBps: 10_000 },
      termDays: 365,
      chainNow: 1_000n,
      expiresAt: 5_000n,
      graceSeconds: 3_000n,
      route: 'permit',
      ...extra,
    });
    return { q, readContract };
  };

  it('takes every figure from the contract once the request is posted', async () => {
    const { q, readContract } = quote(42n);
    await expect(q).resolves.toMatchObject({
      route: 'permit',
      payoff: 1_000n,
      // Today's share is what the wallet must hold spare; the share at the
      // last fillable moment is what the permit is signed for.
      topUp: 30n,
      bound: 130n,
      // The payoff's own growth to that moment, as the review states it.
      growth: 100n,
      lastFillable: 4_999n,
    });
    expect(readContract.mock.calls.map(([c]) => [c.functionName, c.args, c.blockNumber])).toEqual([
      ['getOfferDetails', [42n], 90n],
      ['getRefinancePayoff', [7n, 42n, 4_999n], 90n],
    ]);
  });

  it('before posting, sizes the share with the fee at the REQUEST’s term', async () => {
    // The contract sizes an unknown request at the old loan's term (30 and
    // 130 in VIEW). The request asks for 1,000 for a year.
    const opts = {
      requestAmount: 1_000n,
      lifTerms: { firstPeriodBps: 20, firstPeriodDays: 30, yearlyBps: 10_000, yearlyLimitBps: 10_000 },
      termDays: 365,
    };
    const fee = lifFeeOf(opts.requestAmount, opts.lifTerms, opts.termDays);
    expect(fee).toBeGreaterThan(130n);
    await expect(quote(0n).q).resolves.toEqual({
      route: 'permit',
      payoff: 1_000n,
      topUp: fee,
      bound: 100n + fee,
      growth: 100n,
      lastFillable: 4_999n,
      permit: null,
    });
    // A shorter term costs less, so less is signed for.
    const short = await quote(0n, { termDays: 1 }).q;
    expect(short.bound).toBeLessThan(130n);
  });

  it('reports the attached permit only for a posted request', async () => {
    await expect(quote(42n).q).resolves.toMatchObject({
      permit: { signer: HOLDER, maxAmount: 130n, walletShareBy: 130n, deadline: 2_000n },
    });
  });
});

describe('readPostedShare: a permit is signed only for a figure the borrower has seen', () => {
  const read = (walletShareBy: bigint, reviewed: bigint, head = 90n) => {
    const readContract = vi.fn(async (r: Record<string, unknown>) =>
      r.functionName === 'getOfferDetails'
        ? POSTED
        : [TOKEN, 1_000n, 1_100n, 30n, walletShareBy, HOLDER, 0n, 0n, 0n, false, true],
    );
    const r = readPostedShare({
      publicClient: { readContract, getBlockNumber: async () => head } as never,
      diamond: DIAMOND,
      loanId: 7n,
      offerId: 42n,
      deadline: 4_999n,
      postedIn: 90n,
      reviewed,
    });
    return { r, readContract };
  };

  it('signs the figure of the posted request, also when it is lower', async () => {
    const { r, readContract } = read(130n, 130n);
    await expect(r).resolves.toEqual({ kind: 'sign', maxAmount: 130n });
    expect(readContract.mock.calls[1][0]).toMatchObject({ args: [7n, 42n, 4_999n], blockNumber: 90n });
    await expect(read(120n, 130n).r).resolves.toEqual({ kind: 'sign', maxAmount: 120n });
  });

  it('does not sign a figure above the reviewed one', async () => {
    await expect(read(131n, 130n).r).resolves.toEqual({ kind: 'raised', maxAmount: 131n });
  });

  it('does not answer from a node that has not reached the request', async () => {
    const { r, readContract } = read(130n, 130n, 89n);
    await expect(r).rejects.toThrow();
    expect(readContract).not.toHaveBeenCalled();
  });
});

describe('a posted request’s figures come from a block that has the request', () => {
  // A provider of several nodes: each answers its own head. The request was
  // posted in block 90; of a request it doesn't know the contract answers with
  // the old loan's own term, a smaller figure (60).
  const provider = (heads: bigint[], request: (block: bigint) => unknown = () => POSTED) => {
    let i = 0;
    const next = () => heads[Math.min(i++, heads.length - 1)];
    return {
      getBlockNumber: async () => next(),
      readContract: async (r: { functionName: string; blockNumber?: bigint }) => {
        const block = r.blockNumber ?? 80n;
        if (r.functionName === 'getOfferDetails') {
          return block >= 90n ? request(block) : { ...POSTED, creator: zeroAddress, refinanceTargetLoanId: 0n };
        }
        const share = block >= 90n ? 130n : 60n;
        return [TOKEN, 1_000n, 1_100n, 30n, share, HOLDER, share, 1n, 4_999n, false, true];
      },
    } as never;
  };
  const quote = (publicClient: never) =>
    readPayoffQuote({
      publicClient, diamond: DIAMOND, live: {} as never, loanId: 7n, offerId: 42n, chainNow: 1_000n,
      expiresAt: 5_000n, graceSeconds: 3_000n, route: 'permit', requestAmount: 1_000n, termDays: 365,
      lifTerms: { firstPeriodBps: 20, firstPeriodDays: 30, yearlyBps: 10_000, yearlyLimitBps: 10_000 },
    });

  it('for the pending card and its “sign again”, asks on past a node that is behind', async () => {
    await expect(quote(provider([80n, 91n]))).resolves.toMatchObject({ bound: 130n });
  });

  it('gives no figure when no node has the request', async () => {
    await expect(quote(provider([80n]))).rejects.toThrow(copy.refinance.permit.quoteUnread);
  });

  it('gives no figure for a request that is another loan’s, or has other terms than those shown', async () => {
    await expect(quote(provider([91n], () => ({ ...POSTED, refinanceTargetLoanId: 8n })))).rejects.toThrow();
    for (const other of [{ amount: 900n }, { expiresAt: 5_001n }, { durationDays: 30n }]) {
      await expect(quote(provider([91n], () => ({ ...POSTED, ...other })))).rejects.toThrow();
    }
  }, 20_000);

  it('for the form and the batch, holds to the same rule from the posting on', async () => {
    const share = (publicClient: never) =>
      readPostedShare({ publicClient, diamond: DIAMOND, loanId: 7n, offerId: 42n, deadline: 4_999n, postedIn: 90n, reviewed: 130n });
    await expect(share(provider([80n, 90n]))).resolves.toEqual({ kind: 'sign', maxAmount: 130n });
    await expect(share(provider([91n], () => ({ ...POSTED, creator: zeroAddress })))).rejects.toThrow();
  });
});

describe('permitProblem', () => {
  const good: RefinancePayoff = {
    asset: TOKEN,
    payoffNow: 100n,
    payoffBy: 120n,
    walletShareNow: 100n,
    walletShareBy: 120n,
    signer: HOLDER,
    maxAmount: 120n,
    nonce: 1n,
    deadline: 2_000n,
    nonceSpent: false,
  };
  const check = (p: Partial<RefinancePayoff>, now = 1_000n) =>
    permitProblem({ ...good, ...p }, HOLDER, now, 2_000n, 120n);

  it('passes a permit that pays every acceptance the request allows', () => {
    expect(check({})).toBeNull();
  });

  it('asks for no permit when the wallet share is zero (#3042): the settlement consults none', () => {
    expect(permitNeeded(0n)).toBe(false);
    expect(permitNeeded(1n)).toBe(true);
    expect(
      permitProblem(
        { ...good, signer: '0x0000000000000000000000000000000000000000', maxAmount: 0n },
        HOLDER,
        1_000n,
        2_000n,
        0n,
      ),
    ).toBeNull();
  });

  it('names each way a permit cannot pay', () => {
    expect(check({ signer: '0x0000000000000000000000000000000000000000' })).toBe('missing');
    expect(check({ signer: '0x00000000000000000000000000000000000000c0' })).toBe('missing');
    expect(check({ nonceSpent: true })).toBe('spent');
    expect(check({ nonceSpent: null })).toBe('unread');
    expect(check({}, 2_001n)).toBe('expired');
    expect(check({ deadline: 1_999n })).toBe('lapsesEarly');
    expect(check({ maxAmount: 119n })).toBe('short');
  });
});

describe('attachRefinancePayoffPermit (#1558)', () => {
  const base = (write: Parameters<typeof attachRefinancePayoffPermit>[0]['write'], receipt: () => unknown) =>
    attachRefinancePayoffPermit({
      flow,
      publicClient: { getTransactionReceipt: vi.fn(async () => receipt()) } as never,
      walletClient: { signTypedData: vi.fn(async () => '0x01') } as never,
      write,
      chainId: 84532,
      diamond: DIAMOND,
      owner: HOLDER,
      token: TOKEN,
      maxAmount: 120n,
      deadline: 2_000n,
      loanId: 7n,
      offerId: 42n,
    });
  const HASH = `0x${'ab'.repeat(32)}` as const;

  it('needs no permit, and touches nothing, for a zero wallet share (#3042)', async () => {
    erc20.ensureAllowance.mockClear();
    const signTypedData = vi.fn(async () => '0x01');
    const write = vi.fn(async () => ({}) as never);
    await expect(
      attachRefinancePayoffPermit({
      flow,
        publicClient: {} as never,
        walletClient: { signTypedData } as never,
        write,
        chainId: 84532,
        diamond: DIAMOND,
        owner: HOLDER,
        token: TOKEN,
        maxAmount: 0n,
        deadline: 2_000n,
        loanId: 7n,
        offerId: 42n,
      }),
    ).resolves.toBe('notNeeded');
    expect(erc20.ensureAllowance).not.toHaveBeenCalled();
    expect(signTypedData).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('is attached when the write returns', async () => {
    await expect(base(async () => ({}) as never, () => null)).resolves.toBe('attached');
  });

  it('is unknown, never "missing", when the attach was sent and cannot be settled', async () => {
    const write = async (_g: unknown, _f: string, _a: readonly unknown[], o?: { onSubmitted?: (h: `0x${string}`) => void }) => {
      o?.onSubmitted?.(HASH);
      throw new Error('receipt wait timed out');
    };
    await expect(
      base(write, () => {
        throw new Error('not found');
      }),
    ).resolves.toBe('unknown');
  });

  it('is attached when the sent attach turns out to have mined', async () => {
    const write = async (_g: unknown, _f: string, _a: readonly unknown[], o?: { onSubmitted?: (h: `0x${string}`) => void }) => {
      o?.onSubmitted?.(HASH);
      throw new Error('receipt wait timed out');
    };
    await expect(
      base(write, () => ({ status: 'success', blockNumber: 9n, logs: [] })),
    ).resolves.toBe('attached');
  });

  it('throws when the attach was never sent, or reverted', async () => {
    await expect(
      base(async () => {
        throw new Error('rejected');
      }, () => null),
    ).rejects.toThrow('rejected');
    const write = async (_g: unknown, _f: string, _a: readonly unknown[], o?: { onSubmitted?: (h: `0x${string}`) => void }) => {
      o?.onSubmitted?.(HASH);
      throw new Error('reverted');
    };
    await expect(base(write, () => ({ status: 'reverted', blockNumber: 9n, logs: [] }))).rejects.toThrow(
      'reverted',
    );
  });
});

describe('ensurePermit2Approval (#1558)', () => {
  const run = (maxAmount: bigint) =>
    ensurePermit2Approval({
      flow,
      publicClient: {} as never,
      walletClient: {} as never,
      owner: HOLDER,
      token: TOKEN,
      maxAmount,
    });

  it('approves Permit2 for exactly the figure, on the step that asked', async () => {
    erc20.ensureAllowance.mockClear();
    await run(1_000n);
    expect(erc20.ensureAllowance).toHaveBeenCalledTimes(1);
    expect(erc20.ensureAllowance.mock.calls[0][0]).toMatchObject({
      flow,
      token: TOKEN,
      owner: HOLDER,
      spender: PERMIT2_ADDRESS,
      amount: 1_000n,
    });
  });

  it('asks for nothing when there is nothing to cover', async () => {
    erc20.ensureAllowance.mockClear();
    await run(0n);
    expect(erc20.ensureAllowance).not.toHaveBeenCalled();
  });
});
