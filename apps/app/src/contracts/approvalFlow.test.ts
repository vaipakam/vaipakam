/**
 * One rule for what a step does with the approvals it asked for: they stand
 * when its transaction ran, go back to what they were when it did not, and are
 * left (and said) when nobody can tell. Driven through the real approve
 * helpers against a small chain, so the record each helper keeps is what the
 * end acts on.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import type { PublicClient, WalletClient } from 'viem';

vi.mock('../chain/receiptSync', () => ({
  publishReceiptInvalidation: () => {},
  publishReceiptInvalidationGlobal: () => {},
}));

import { copy } from '../content/copy';
import { permit2RouteOpen } from '../lib/submitProgress';
import {
  approvalsUnused,
  approvalsUsed,
  endApprovals,
  flowNotRun,
  flowSubmitted,
  lastApprovalBlock,
  withApprovals,
  type ApprovalFlow,
} from './approvalFlow';
import { ensureAllowance } from './erc20';
import { ensureNftApproval, ensureNftTokenApproval } from './nft';

const addr = (n: string) => `0x${n.repeat(20)}` as `0x${string}`;
const OWNER = addr('01');
const SPENDER = addr('02');
const TOKEN_A = addr('0a');
const TOKEN_B = addr('0b');
const NFT = addr('0c');
const OTHER = addr('0d');
const STEP_TX = `0x${'ee'.repeat(32)}` as const;

/** ERC-20 allowances per token, one collection, and one step transaction. */
function chain(start: { allowance?: Record<string, bigint>; tokenApproved?: `0x${string}` } = {}) {
  const s = {
    allowance: { [TOKEN_A]: 0n, [TOKEN_B]: 0n, ...start.allowance } as Record<string, bigint>,
    operator: false,
    tokenApproved: start.tokenApproved ?? addr('00'),
    block: 100n,
    prompts: [] as string[],
    /** Prompts at these positions (from 0) are declined. */
    decline: new Set<number>(),
    stepReceipt: undefined as undefined | 'success' | 'reverted',
    n: 0,
    /** The first send is sped up: its replacement is known only to the wait
     *  that was running, and asking for the first one again finds nothing. */
    speedUpFirst: false,
    waited: [] as string[],
  };
  const publicClient = {
    readContract: async (c: { functionName: string; address: string }) => {
      if (c.functionName === 'allowance') return s.allowance[c.address];
      if (c.functionName === 'isApprovedForAll') return s.operator;
      if (c.functionName === 'getApproved') return s.tokenApproved;
      throw new Error(`unexpected read ${c.functionName}`);
    },
    getBlockNumber: async () => s.block,
    getTransactionCount: async () => 7,
    waitForTransactionReceipt: async ({ hash, onReplaced }: { hash: string; onReplaced?: (r: { reason: string }) => void }) => {
      const first = s.speedUpFirst && BigInt(hash) === 1n;
      if (first && s.waited.includes(hash)) throw new Error('not found');
      s.waited.push(hash);
      if (first) onReplaced?.({ reason: 'repriced' });
      return {
        status: 'success' as const,
        transactionHash: first ? `0x${'f1'.repeat(32)}` : hash,
        blockNumber: s.block,
      };
    },
    getTransactionReceipt: async () => {
      if (!s.stepReceipt) throw new Error('not found');
      return { status: s.stepReceipt };
    },
  } as unknown as PublicClient;
  const walletClient = {
    chain: { id: 1 },
    writeContract: async (c: { functionName: string; address: string; args: readonly unknown[] }) => {
      const at = s.prompts.length;
      s.prompts.push(`${c.functionName}:${String(c.args[c.functionName === 'approve' && c.address === NFT ? 0 : 1])}`);
      if (s.decline.has(at)) throw new Error('declined');
      s.block += 1n;
      s.n += 1;
      if (c.functionName === 'setApprovalForAll') s.operator = c.args[1] as boolean;
      else if (c.address === NFT) s.tokenApproved = c.args[0] as `0x${string}`;
      else s.allowance[c.address] = c.args[1] as bigint;
      return `0x${s.n.toString(16).padStart(64, '0')}` as const;
    },
  } as unknown as WalletClient;
  const approve = (flow: ApprovalFlow, token: `0x${string}`, amount: bigint) =>
    ensureAllowance({ flow, publicClient, walletClient, token, owner: OWNER, spender: SPENDER, amount });
  const nft = (flow: ApprovalFlow) =>
    ensureNftApproval({ flow, publicClient, walletClient, contract: NFT, owner: OWNER, operator: SPENDER });
  const nftToken = (flow: ApprovalFlow) =>
    ensureNftTokenApproval({ flow, publicClient, walletClient, contract: NFT, owner: OWNER, spender: SPENDER, tokenId: 5n });
  return { s, publicClient, walletClient, approve, nft, nftToken };
}

/** A screen: its message, everything it said, and whether it is held. */
function screen() {
  const v = { error: null as string | null, said: [] as (string | null)[], busy: [] as boolean[] };
  return {
    v,
    ui: {
      setError: (next: string | null | ((m: string | null) => string | null)) => {
        v.error = typeof next === 'function' ? next(v.error) : next;
        v.said.push(v.error);
      },
      setBusy: (b: boolean) => void v.busy.push(b),
    },
  };
}

describe('withApprovals', () => {
  it('puts the first approval back when the second is declined, and keeps the step message', async () => {
    const c = chain();
    c.s.decline.add(1);
    const { v, ui } = screen();
    await withApprovals(ui, async (flow) => {
      try {
        await c.approve(flow, TOKEN_A, 10n);
        await c.approve(flow, TOKEN_B, 20n);
      } catch {
        ui.setError('You declined.');
      }
    });
    expect(c.s.allowance).toEqual({ [TOKEN_A]: 0n, [TOKEN_B]: 0n });
    expect(v.said).toContain(`You declined. ${copy.errors.approvalPuttingBack}`);
    expect(v.error).toBe('You declined.');
    expect(v.busy).toEqual([true, false]);
  });

  it('puts several back latest first, one after the other', async () => {
    const c = chain({ allowance: { [TOKEN_A]: 3n } });
    await withApprovals(screen().ui, async (flow) => {
      await c.approve(flow, TOKEN_A, 10n);
      await c.approve(flow, TOKEN_B, 20n);
      await c.nft(flow);
    });
    expect(c.s.prompts).toEqual([
      'approve:0', 'approve:10', 'approve:20', 'setApprovalForAll:true',
      'setApprovalForAll:false', 'approve:0', 'approve:0', 'approve:3',
    ]);
    expect(c.s.allowance).toEqual({ [TOKEN_A]: 3n, [TOKEN_B]: 0n });
    expect(c.s.operator).toBe(false);
  });

  it('puts the prior figure back when the raise stops after its reset to zero', async () => {
    const c = chain({ allowance: { [TOKEN_A]: 3n } });
    c.s.decline.add(1);
    await withApprovals(screen().ui, async (flow) => {
      await c.approve(flow, TOKEN_A, 10n).catch(() => {});
    });
    expect(c.s.allowance[TOKEN_A]).toBe(3n);
  });

  it('gives a token approval back to the address it named before', async () => {
    const c = chain({ tokenApproved: OTHER });
    await withApprovals(screen().ui, (flow) => c.nftToken(flow));
    expect(c.s.tokenApproved).toBe(OTHER);
  });

  it.each(['nft', 'nftToken'] as const)('puts a sped-up %s approval back without asking for its outcome again', async (kind) => {
    const c = chain({ tokenApproved: OTHER });
    c.s.speedUpFirst = true;
    const { v, ui } = screen();
    await withApprovals(ui, (flow) => c[kind](flow));
    expect(c.s.operator).toBe(false);
    expect(c.s.tokenApproved).toBe(OTHER);
    expect(c.s.prompts).toHaveLength(2);
    expect(v.error).toBeNull();
  });

  it('puts approvals back when the step throws, and lets the error through', async () => {
    const c = chain();
    await expect(
      withApprovals(screen().ui, async (flow) => {
        await c.approve(flow, TOKEN_A, 10n);
        throw new Error('stopped');
      }),
    ).rejects.toThrow('stopped');
    expect(c.s.allowance[TOKEN_A]).toBe(0n);
  });

  it('asks and says nothing when an approval already covered the step', async () => {
    const c = chain({ allowance: { [TOKEN_A]: 10n } });
    const { v, ui } = screen();
    await withApprovals(ui, (flow) => c.approve(flow, TOKEN_A, 10n));
    expect(c.s.prompts).toEqual([]);
    expect(v.said).toEqual([]);
    expect(v.busy).toEqual([]);
  });

  it('leaves approvals its transaction used, and those given for their own sake', async () => {
    const c = chain();
    const { v, ui } = screen();
    await withApprovals(ui, async (flow) => {
      await c.approve(flow, TOKEN_A, 10n);
      flowSubmitted(flow, c.publicClient, STEP_TX);
      approvalsUsed(flow);
    });
    expect(c.s.allowance[TOKEN_A]).toBe(10n);
    expect(v.said).toEqual([]);
  });

  it('puts back when the transaction reverted, said by the write or by its receipt', async () => {
    for (const told of [true, false]) {
      const c = chain();
      c.s.stepReceipt = 'reverted';
      await withApprovals(screen().ui, async (flow) => {
        await c.approve(flow, TOKEN_A, 10n);
        flowSubmitted(flow, c.publicClient, STEP_TX);
        if (told) flowNotRun(flow);
      });
      expect(c.s.allowance[TOKEN_A]).toBe(0n);
    }
  });

  it('leaves the approval and says so while the transaction is unsettled', async () => {
    const c = chain();
    const { v, ui } = screen();
    await withApprovals(ui, async (flow) => {
      await c.approve(flow, TOKEN_A, 10n);
      flowSubmitted(flow, c.publicClient, STEP_TX);
    });
    expect(c.s.allowance[TOKEN_A]).toBe(10n);
    expect(v.error).toBe(copy.errors.approvalKeptUnconfirmed);
    expect(v.busy).toEqual([true, false]);
  });

  it('leaves it without a note when the receipt turns out to say it ran', async () => {
    const c = chain();
    c.s.stepReceipt = 'success';
    const { v, ui } = screen();
    await withApprovals(ui, async (flow) => {
      await c.approve(flow, TOKEN_A, 10n);
      flowSubmitted(flow, c.publicClient, STEP_TX);
    });
    expect(c.s.allowance[TOKEN_A]).toBe(10n);
    expect(v.error).toBeNull();
  });

  it('says which approval still stands when putting it back is declined, and still puts back the rest', async () => {
    const c = chain();
    c.s.decline.add(2);
    const { v, ui } = screen();
    await withApprovals(ui, async (flow) => {
      await c.approve(flow, TOKEN_A, 10n);
      await c.approve(flow, TOKEN_B, 20n);
    });
    expect(c.s.allowance).toEqual({ [TOKEN_A]: 0n, [TOKEN_B]: 20n });
    expect(v.error).toBe(copy.errors.approvalCleanupFailed);
  });

  it('puts only the later approval back when an earlier transaction used the first', async () => {
    const c = chain();
    await withApprovals(screen().ui, async (flow) => {
      await c.approve(flow, TOKEN_A, 10n);
      approvalsUsed(flow);
      await c.approve(flow, TOKEN_B, 20n);
    });
    expect(c.s.allowance).toEqual({ [TOKEN_A]: 10n, [TOKEN_B]: 0n });
  });

  it('puts approvals back when a batch ran and did nothing', async () => {
    const c = chain();
    await withApprovals(screen().ui, async (flow) => {
      await c.approve(flow, TOKEN_A, 10n);
      approvalsUsed(flow);
      approvalsUnused(flow);
    });
    expect(c.s.allowance[TOKEN_A]).toBe(0n);
  });

  it('puts them back too when the batch\u2019s receipt was only found later', async () => {
    const c = chain();
    c.s.stepReceipt = 'success';
    const { v, ui } = screen();
    await withApprovals(ui, async (flow) => {
      await c.approve(flow, TOKEN_A, 10n);
      flowSubmitted(flow, c.publicClient, STEP_TX);
      approvalsUnused(flow);
    });
    expect(c.s.allowance[TOKEN_A]).toBe(0n);
    expect(v.error).toBeNull();
  });

  it('a step that ends its approvals itself is not asked twice', async () => {
    const c = chain();
    const { v, ui } = screen();
    await withApprovals(ui, async (flow) => {
      await c.approve(flow, TOKEN_A, 10n);
      expect(lastApprovalBlock(flow)).toBe(101n);
      expect(await endApprovals(flow)).toBe('putBack');
      expect(lastApprovalBlock(flow)).toBe(102n);
    });
    expect(c.s.prompts).toHaveLength(2);
    expect(v.busy).toEqual([]);
  });
});

describe('permit2RouteOpen', () => {
  const ask = (own: bigint | Error, viaPermit2: bigint | Error) =>
    permit2RouteOpen({
      publicClient: {
        readContract: async ({ args }: { args: readonly string[] }) => {
          const v = args[1] === SPENDER ? own : viaPermit2;
          if (v instanceof Error) throw v;
          return v;
        },
      } as unknown as PublicClient,
      token: TOKEN_A,
      owner: OWNER,
      spender: SPENDER,
      permit2: OTHER,
      amount: 10n,
    });
  const down = new Error('rpc down');

  it('opens only on a read zero and a Permit2 approval read as covering', async () => {
    expect(await ask(0n, 10n)).toBe(true);
    expect(await ask(0n, 9n)).toBe(false);
    expect(await ask(4n, 10n)).toBe(false);
    expect(await ask(10n, 10n)).toBe(false);
  });

  it('never takes an unread allowance for a zero or a covering one', async () => {
    expect(await ask(down, 10n)).toBe(false);
    expect(await ask(0n, down)).toBe(false);
  });
});

describe('screens leave approvals to the step', () => {
  const src = fileURLToPath(new URL('..', import.meta.url));
  const files = ['components', 'pages', 'data', 'lib'].flatMap((d) =>
    readdirSync(join(src, d), { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
      .map((f) => join(src, d, f)),
  );

  it('no screen approves without the record, puts back itself, or makes a flow by cast', () => {
    expect(files.length).toBeGreaterThan(100);
    const own = /\b(raiseAllowance|restoreAllowance|trackApproval|holdApproval)\b|as (unknown as )?ApprovalFlow\b/;
    expect(files.filter((f) => own.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
});
