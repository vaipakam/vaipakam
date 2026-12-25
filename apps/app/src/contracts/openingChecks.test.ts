/**
 * An opening step's checks run before its first prompt and before every later
 * one, so a fact that changes while a prompt is open or an approval mines
 * stops the next prompt.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PublicClient, WalletClient } from 'viem';

vi.mock('../chain/receiptSync', () => ({
  publishReceiptInvalidation: () => {},
  publishReceiptInvalidationGlobal: () => {},
}));
const nft = vi.hoisted(() => ({ holder: '' as string }));
vi.mock('./positionNft', () => ({
  readPositionHolderOn: async () => {
    if (nft.holder === 'down') throw new Error('rpc down');
    return nft.holder;
  },
  readPositionOwnerOn: async () => nft.holder,
}));

import { copy } from '../content/copy';
import { endStepCheck, isStepRefusal, runStepCheck, withApprovals, type ApprovalFlow } from './approvalFlow';
import { ensureAllowance } from './erc20';
import { ensureNftApproval, ensureNftTokenApproval } from './nft';
import { checkOpeningStep, type OpeningStep } from './openingChecks';
import { OPENING_FUNCTIONS } from './openingRule';

const addr = (n: string) => `0x${n.repeat(20)}` as `0x${string}`;
const WALLET = addr('01');
const DIAMOND = addr('02');
const CREATOR = addr('03');
const HOLDER = addr('04');
const LEND = addr('0a');
const COLL = addr('0b');
const NFT = addr('0c');

function world() {
  const w = {
    screen: {} as Record<string, number>,
    screenDown: false,
    paused: new Set<string>(),
    balance: 100n,
    allowance: 3n,
    operator: false,
    refinance: 0n,
    creators: {} as Record<string, string>,
    offerCollateral: COLL as string,
    prompts: [] as string[],
    /** Runs once the given prompt (from 1) was answered. */
    after: {} as Record<number, () => void>,
    screened: [] as string[],
  };
  const publicClient = {
    readContract: async (c: { functionName: string; args: readonly unknown[] }) => {
      switch (c.functionName) {
        case 'openingSanctionsStatus':
          if (w.screenDown) throw new Error('rpc down');
          w.screened.push(c.args[0] as string);
          return w.screen[c.args[0] as string] ?? 0;
        case 'getOffer':
          return {
            creator: w.creators[String(c.args[0])] ?? CREATOR,
            positionTokenId: 9n,
            refinanceTargetLoanId: w.refinance,
            lendingAsset: LEND,
            collateralAsset: w.offerCollateral,
          };
        case 'isAssetPaused':
          return w.paused.has(c.args[0] as string);
        case 'balanceOf':
          return w.balance;
        case 'decimals':
          return 0;
        case 'allowance':
          return w.allowance;
        case 'isApprovedForAll':
          return w.operator;
        case 'getApproved':
          return addr('00');
      }
      throw new Error(`unexpected read ${c.functionName}`);
    },
    getBlockNumber: async () => 100n,
    getTransactionCount: async () => 7,
    waitForTransactionReceipt: async ({ hash }: { hash: string }) => ({
      status: 'success' as const,
      transactionHash: hash,
      blockNumber: 100n,
    }),
  } as unknown as PublicClient;
  const walletClient = {
    chain: { id: 1 },
    writeContract: async (c: { functionName: string; args: readonly unknown[] }) => {
      w.prompts.push(`${c.functionName}:${String(c.args[1])}`);
      if (c.functionName === 'approve') w.allowance = c.args[1] as bigint;
      else w.operator = c.args[1] as boolean;
      w.after[w.prompts.length]?.();
      return `0x${w.prompts.length.toString(16).padStart(64, '0')}` as const;
    },
  } as unknown as WalletClient;
  const step = (over: Partial<OpeningStep> = {}): OpeningStep => ({
    publicClient,
    diamondAddress: DIAMOND,
    wallet: WALLET,
    others: [{ offerId: 5n }],
    assets: [LEND, COLL],
    pulls: [{ token: COLL, amount: 10n, symbol: 'COL' }],
    ...over,
  });
  const approve = (flow: ApprovalFlow) =>
    ensureAllowance({ flow, publicClient, walletClient, token: COLL, owner: WALLET, spender: DIAMOND, amount: 10n });
  return { w, step, approve, publicClient, walletClient };
}

const ui = { setError: () => {}, setBusy: () => {} };
const refusal = async (run: (flow: ApprovalFlow) => Promise<unknown>) => {
  let out: Error | null = null;
  await withApprovals(ui, async (flow) => {
    try {
      await run(flow);
    } catch (e) {
      out = e as Error;
    }
  });
  return out as Error | null;
};

beforeEach(() => {
  nft.holder = CREATOR;
});

describe('checkOpeningStep', () => {
  it('passes a clean opening, and one where no list is configured', async () => {
    const { step } = world();
    expect(await refusal((f) => checkOpeningStep(f, step()))).toBeNull();
  });

  it('screens the wallet, the creator and the current holder of the offer', async () => {
    nft.holder = HOLDER;
    const { w, step } = world();
    await refusal((f) => checkOpeningStep(f, step()));
    expect(new Set(w.screened)).toEqual(new Set([WALLET, CREATOR, HOLDER]));
    w.screen[HOLDER] = 1;
    expect((await refusal((f) => checkOpeningStep(f, step())))?.message).toBe(copy.match.counterpartyBlocked);
  });

  it('a refinance request stays its creator’s, whoever holds its token', async () => {
    nft.holder = HOLDER;
    const { w, step } = world();
    w.refinance = 7n;
    w.screen[HOLDER] = 1;
    expect(await refusal((f) => checkOpeningStep(f, step()))).toBeNull();
  });

  it('a match asks for both offers: each creator and each offer’s assets', async () => {
    const { w, step } = world();
    w.refinance = 7n; // each side stays its creator's
    w.creators = { 5: CREATOR, 6: HOLDER };
    const match = step({ others: [{ offerId: 5n }, { offerId: 6n }], assets: [], pulls: [] });
    expect(await refusal((f) => checkOpeningStep(f, match))).toBeNull();
    expect(w.screened.slice().sort()).toEqual([WALLET, CREATOR, HOLDER].sort());
    w.screen[HOLDER] = 1;
    expect((await refusal((f) => checkOpeningStep(f, match)))?.message).toBe(copy.match.counterpartyBlocked);
    w.screen = {};
    for (const asset of [LEND, COLL]) {
      w.paused = new Set([asset]);
      expect((await refusal((f) => checkOpeningStep(f, match)))?.message).toBe(copy.errors.assetPaused);
    }
    // A basket offer has no single collateral: its empty field is not asked.
    w.offerCollateral = addr('00');
    w.paused = new Set([addr('00')]);
    expect(await refusal((f) => checkOpeningStep(f, match))).toBeNull();
  });

  it('refuses when a screen or the holder cannot be read', async () => {
    const { w, step } = world();
    nft.holder = 'down';
    expect((await refusal((f) => checkOpeningStep(f, step())))?.message).toBe(copy.errors.checkRetry);
    nft.holder = 'gone';
    expect((await refusal((f) => checkOpeningStep(f, step())))?.message).toBe(copy.match.offerGone);
    nft.holder = CREATOR;
    w.screen[CREATOR] = 2;
    expect((await refusal((f) => checkOpeningStep(f, step())))?.message).toBe(copy.errors.openingScreenUnavailable);
    w.screenDown = true;
    expect((await refusal((f) => checkOpeningStep(f, step())))?.message).toBe(copy.errors.sanctionsCheckRetry);
  });

  it('refuses a paused asset, a short balance and the step’s own check', async () => {
    const { w, step } = world();
    w.paused.add(LEND);
    expect((await refusal((f) => checkOpeningStep(f, step())))?.message).toBe(copy.errors.assetPaused);
    w.paused.clear();
    w.balance = 9n;
    expect((await refusal((f) => checkOpeningStep(f, step())))?.message).toBe(copy.errors.needMoreBy('1', 'COL'));
    w.balance = 10n;
    const also = async () => {
      throw new Error('own check');
    };
    expect((await refusal((f) => checkOpeningStep(f, step({ also }))))?.message).toBe('own check');
  });
});

describe('the checks stay with the step', () => {
  it('a pause between the reset to zero and the approve stops the second prompt', async () => {
    const { w, step, approve } = world();
    w.after[1] = () => w.paused.add(COLL);
    const err = await refusal(async (f) => {
      await checkOpeningStep(f, step());
      await approve(f);
    });
    expect(err?.message).toBe(copy.errors.assetPaused);
    // The reset, then its put-back to the earlier figure; never the approve.
    expect(w.prompts).toEqual(['approve:0', 'approve:3']);
  });

  it('collection and single-NFT approvals ask them too', async () => {
    const { w, step, publicClient, walletClient } = world();
    const nftStep = { publicClient, walletClient, contract: NFT, owner: WALLET };
    for (const ask of [
      (flow: ApprovalFlow) => ensureNftApproval({ flow, ...nftStep, operator: DIAMOND }),
      (flow: ApprovalFlow) => ensureNftTokenApproval({ flow, ...nftStep, spender: DIAMOND, tokenId: 5n }),
    ]) {
      w.paused.clear();
      const err = await refusal(async (f) => {
        await checkOpeningStep(f, step());
        w.paused.add(LEND);
        await ask(f);
      });
      expect(err?.message).toBe(copy.errors.assetPaused);
    }
    expect(w.prompts).toEqual([]);
  });

  it('a balance spent after the approval stops the transaction, as a refusal that sent nothing', async () => {
    const { w, step, approve } = world();
    let known = false;
    const err = await refusal(async (f) => {
      await checkOpeningStep(f, step());
      await approve(f);
      w.balance = 0n;
      await runStepCheck(f).catch((e) => {
        known = isStepRefusal(f, e) && !isStepRefusal(f, new Error('other'));
        throw e;
      });
    });
    expect(err?.message).toBe(copy.errors.needMoreBy('10', 'COL'));
    expect(known).toBe(true);
    expect(w.allowance).toBe(3n);
  });

  it('are no longer asked once the opening is sent', async () => {
    const { w, step } = world();
    const err = await refusal(async (f) => {
      await checkOpeningStep(f, step());
      endStepCheck(f);
      w.paused.add(LEND);
      await runStepCheck(f);
    });
    expect(err).toBeNull();
  });

  it('a step that set no checks is not stopped', async () => {
    expect(await refusal((f) => runStepCheck(f))).toBeNull();
  });
});

describe('every prompt helper asks the step', () => {
  const dir = fileURLToPath(new URL('.', import.meta.url));

  it('each file that sends or signs for a step asks its check first', () => {
    // Prompts that end an approval or leave a step by itself, not a step's own.
    const outside: Record<string, string> = {
      'refinancePayoffPermit.ts': 'the payoff permit signs for a request already posted, not an opening',
      'useSignedOfferSigning.ts': 'a gasless order takes no approval; its screen checks right before it',
      'vaultFundingProof.ts': 'funding a reserve opens nothing',
    };
    const prompts = readdirSync(dir)
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
      .filter((f) => /assertFiguresReadThroughWallet\(/.test(readFileSync(join(dir, f), 'utf8')));
    const missing = prompts.filter((f) => !/runStepCheck\(/.test(readFileSync(join(dir, f), 'utf8')));
    expect(missing.sort()).toEqual(Object.keys(outside).sort());
  });
});

describe('every screen that opens a position keeps the checks on its step', () => {
  const src = fileURLToPath(new URL('..', import.meta.url));
  /** The functions a screen sends to open a position. */
  const opening = Object.entries(OPENING_FUNCTIONS)
    .filter(([, e]) => 'legs' in e)
    .map(([name]) => name);
  /** One opening may have several sends: with a permit, or without. */
  const kindOf = (fn: string) => fn.replace(/WithPermit$/, '');

  const screens = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
    .map((file) => {
      const code = readFileSync(join(src, file), 'utf8');
      const kinds = new Set(
        [...code.matchAll(/\bwrite\(\s*flow,\s*'(\w+)'/g)].map((m) => m[1]).filter((fn) => opening.includes(fn)).map(kindOf),
      );
      // A batch sends its openings inside a multicall; it names them where it
      // asks the token rule.
      for (const m of code.matchAll(/\bcheckOpening\('(\w+)'/g)) kinds.add(kindOf(m[1]));
      const checks = [...code.matchAll(/\bawait checkOpeningStep\(flow,/g)].length;
      return { file, kinds: [...kinds], checks };
    })
    .filter((s) => s.kinds.length > 0);

  it('finds the screens', () => {
    const sent = new Set(screens.flatMap((s) => s.kinds));
    expect(sent).toEqual(new Set(opening.map(kindOf)));
  });

  it('has one step check for each kind of opening a screen sends', () => {
    expect(screens.filter((s) => s.checks < s.kinds.length)).toEqual([]);
  });
});
