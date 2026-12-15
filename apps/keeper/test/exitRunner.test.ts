/**
 * The exit instruction runner (#3752).
 *
 * The pass is a sequence of refusals with one send at the end, like the
 * periodic settler. Each refusal test asserts that NOTHING was written, not
 * just the outcome tag; the send tests assert the executor the instruction's
 * form names, the size the preview gave, and the block every gate read used.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { armHeldFence } from './helpers/epochFence';
import {
  decodeFunctionData,
  keccak256,
  type Address,
  type Hex,
  type PublicClient,
  type WalletClient,
} from 'viem';
import type { GraceLoan } from '../src/closeOut';
import {
  ABI,
  attemptExit,
  EXIT_FORM,
  executorFor,
  findDue,
  runExitRunner,
  skipName,
  sortPreviews,
  pickDueByHealth,
  VALID_FOR_SEC,
  type ExitDeps,
  type ExitPreview,
} from '../src/exitRunner';
import type { ServerOrchestrationResult } from '../src/serverQuotes';
import type { Env } from '../src/env';
import { PREPARED_FEES_84532 } from './helpers/preparedFees';

beforeEach(() => armHeldFence());
afterEach(() => vi.restoreAllMocks());

const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
const DIAMOND = A(0xd1);
const KEEPER = A(0xee);
const LOAN_ID = 44n;
const BORROWING_ID = 9n;
const GATE_BLOCK = 200n;
const GATE_TIME = 1_800_000_000n;
const SIGNED: Hex = '0x02f86b0182';

const LIQUID: GraceLoan = {
  assetType: 0,
  collateralAssetType: 0,
  collateralAsset: A(1),
  collateralAmount: 10n ** 18n,
  principalAsset: A(2),
  lenderTokenId: 7n,
};

const DUE: ExitPreview = {
  set: true,
  due: true,
  skip: 0,
  form: EXIT_FORM.Close,
  healthFactor: 11n * 10n ** 17n,
  collateralToSell: 3n * 10n ** 17n,
  minProceeds: 500n,
  toleranceBps: 150,
};

function preview(p: Partial<ExitPreview> = {}): ExitPreview {
  return { ...DUE, ...p };
}

function revertWith(errorName: string): Error {
  const inner = { name: 'ContractFunctionRevertedError', data: { errorName } };
  const err = new Error('reverted') as Error & { walk: (fn: (x: unknown) => boolean) => unknown };
  err.walk = (fn) => (fn(inner) ? inner : null);
  return err;
}

interface Scene {
  /** #4537: what getLoanCollateral answers (default: single). */
  collateralKind?: 'single' | 'basket' | 'unrouted' | 'unread';
  preview?: ExitPreview;
  form?: number;
  loan?: GraceLoan;
  unmined?: number;
  calls?: number;
  simulateRevert?: string;
}

function harness(scene: Scene) {
  const writes: { functionName: string; args: readonly unknown[] }[] = [];
  const quoted: { sell: bigint; toleranceBps: number }[] = [];
  const simulations: { functionName: string; args: readonly unknown[]; blockNumber?: bigint }[] = [];
  const readBlocks: (bigint | undefined)[] = [];
  const client = {
    getBlockNumber: async () => GATE_BLOCK,
    getBlock: async () => ({ number: GATE_BLOCK, timestamp: GATE_TIME }),
    getTransactionCount: async (args: { blockTag: string }) =>
      args.blockTag === 'pending' ? 7 + (scene.unmined ?? 0) : 7,
    readContract: async (args: { functionName: string; args?: readonly unknown[]; blockNumber?: bigint }) => {
      readBlocks.push(args.blockNumber);
      switch (args.functionName) {
        case 'previewExit':
          expect(args.args).toEqual([LOAN_ID]);
          // As the contract does: the preview refuses a basket loan.
          if (scene.collateralKind === 'basket') throw new Error('execution reverted: BasketNotSupported(0x00000000)');
          return scene.preview ?? DUE;
        case 'borrowingOf':
          return BORROWING_ID;
        case 'getLoanDetails':
          return scene.loan ?? LIQUID;
        case 'getLoanCollateral':
          // #4537: a single loan unless the scene says otherwise.
          if (scene.collateralKind === 'unread') throw new Error('rpc down');
          return [scene.collateralKind === 'basket' ? 1 : 0, [{ asset: (scene.loan ?? LIQUID).collateralAsset }]];
        case 'getExitInstruction':
          expect(args.args).toEqual([BORROWING_ID]);
          return { inForce: { form: scene.form ?? EXIT_FORM.Close } };
        default:
          throw new Error(`unexpected read ${args.functionName}`);
      }
    },
    simulateContract: async (args: { functionName: string; args: readonly unknown[]; blockNumber?: bigint }) => {
      simulations.push({ functionName: args.functionName, args: args.args, blockNumber: args.blockNumber });
      if (scene.simulateRevert) throw revertWith(scene.simulateRevert);
      return {};
    },
  } as unknown as PublicClient;
  const wallet = {
    account: { address: KEEPER, type: 'local', signTransaction: async () => SIGNED },
    request: async ({ method }: { method: string }) => {
      if (method === 'eth_getTransactionCount') return '0x0';
      throw new Error(`unexpected request ${method}`);
    },
    prepareTransactionRequest: async (args: { data: Hex }) => {
      const d = decodeFunctionData({ abi: ABI, data: args.data });
      writes.push({ functionName: d.functionName, args: d.args ?? [] });
      return { ...args, ...PREPARED_FEES_84532 };
    },
    sendRawTransaction: async () => keccak256(SIGNED),
  } as unknown as WalletClient;
  const deps: ExitDeps = {
    client,
    wallet,
    diamond: DIAMOND,
    chainId: 84532,
    notAfterMs: Number.MAX_SAFE_INTEGER,
    readCutoff: Number.POSITIVE_INFINITY,
    buildRoute: async (_loan, sell, toleranceBps) => {
      quoted.push({ sell, toleranceBps });
      const n = scene.calls ?? 1;
      return {
        ranked: [],
        calls: Array.from({ length: n }, (_, i) => ({ adapterIdx: BigInt(i), data: '0x01' })),
        failed: n > 0 ? [] : ['zeroex:declined'],
        route: null,
        noQuote: n > 0 ? null : 'declined',
        marketDeclined: n === 0,
      } as unknown as ServerOrchestrationResult;
    },
  };
  return { deps, writes, quoted, simulations, readBlocks };
}

describe('pickDueByHealth — closest to liquidation first', () => {
  const hf = (x: number) => BigInt(Math.round(x * 100)) * 10n ** 16n;

  it('attempts the loan at 1.01 before the one at 1.20 when only one fits', () => {
    for (const round of [0, 1, 2, 3]) {
      const health = new Map([[1n, hf(1.2)], [2n, hf(1.01)]]);
      const r = pickDueByHealth([1n, 2n], (id) => health.get(id), round, 1);
      expect(r.picked).toEqual([2n]);
      expect(r.deferred).toEqual([1n]);
    }
  });

  it('keeps the run rotation among equal health factors, and puts an unread one last', () => {
    const health = new Map<bigint, bigint>([[1n, hf(1.1)], [2n, hf(1.1)], [3n, hf(1.1)], [4n, hf(1.05)]]);
    const firsts = new Set<bigint>();
    for (const round of [0, 1, 2, 3]) {
      const r = pickDueByHealth([1n, 2n, 3n, 4n, 5n], (id) => health.get(id), round, 2);
      expect(r.picked[0]).toBe(4n);
      expect(r.deferred[r.deferred.length - 1]).toBe(5n);
      firsts.add(r.picked[1]);
    }
    expect(firsts.size).toBeGreaterThan(1);
  });

  it('carries each due loan\'s health factor from the previews', () => {
    const r = sortPreviews([1n, 2n], (id) => preview({ healthFactor: id === 1n ? hf(1.2) : hf(1.01) }));
    expect(r.dueHealth.get(2n)).toBe(hf(1.01));
  });
});

describe('sortPreviews', () => {
  it('counts loans with an instruction, lists the due ones and names each skip', () => {
    const table = new Map<bigint, ExitPreview | undefined>([
      [1n, preview({ set: false, due: false })],
      [2n, preview()],
      [3n, preview({ due: false, skip: 6 })],
      [4n, preview({ due: false, skip: 7 })],
      [5n, undefined],
      [6n, preview({ due: false, skip: 6 })],
      [7n, preview({ due: false, skip: 0 })],
    ]);
    const r = sortPreviews([...table.keys()], (id) => table.get(id));
    expect(r.due).toEqual([2n]);
    expect(r.set).toBe(5);
    expect(r.unread).toEqual([5n]);
    expect([...r.skips]).toEqual([
      ['platform-paused', [3n, 6n]],
      ['account-locked', [4n]],
    ]);
  });

  it('names every contract skip code and keeps an unknown one visible', () => {
    expect(skipName(5)).toBe('price-unavailable');
    expect(skipName(6)).toBe('platform-paused');
    expect(skipName(14)).toBe('top-up-first');
    expect(skipName(99)).toBe('skip-99');
  });
});

describe('executorFor', () => {
  it('calls runExit for a close, runReduce for a reduce and nothing otherwise', () => {
    expect(executorFor(EXIT_FORM.Close)).toBe('runExit');
    expect(executorFor(EXIT_FORM.Reduce)).toBe('runReduce');
    expect(executorFor(EXIT_FORM.None)).toBeNull();
    expect(executorFor(7)).toBeNull();
  });
});

describe('findDue', () => {
  // #4537 D1: the preview refuses a basket loan with an exit instruction set.
  // That says what the loan is, so it is reported apart, never as unread.
  it('keeps a basket refusal apart from the unread loans', async () => {
    const client = {
      getBlockNumber: async () => 9n,
      readContract: async (args: { functionName: string }) => {
        if (args.functionName === 'getActiveLoansCount') return 3n;
        if (args.functionName === 'getActiveLoansPaginated') return [4n, 5n, 6n];
        throw new Error(`unexpected read ${args.functionName}`);
      },
      multicall: async () => [
        { status: 'success', result: DUE },
        { status: 'failure', error: new Error('execution reverted: BasketNotSupported(0x00000000)') },
        { status: 'failure', error: new Error('reverted') },
      ],
    } as unknown as PublicClient;
    const out = await findDue(client, DIAMOND, 84532, 0, {
      window: Number.POSITIVE_INFINITY,
      reads: Number.POSITIVE_INFINITY,
    });
    expect(out.due).toEqual([4n]);
    expect(out.basket).toEqual([5n]);
    expect(out.unread).toEqual([6n]);
  });
});

describe('attemptExit', () => {
  // #4537 D1: a basket loan has no single collateral to sell.
  it('skips a basket loan before any quote or send', async () => {
    const h = harness({ loan: { ...LIQUID, collateralAsset: '0x0000000000000000000000000000000000000000' }, collateralKind: 'basket' });
    const out = await attemptExit(h.deps, LOAN_ID);
    expect(out.kind === 'skipped' && out.reason).toMatch(/^basket-no-route \(exit instruction run:/);
    expect(h.quoted).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it('skips as unread when the collateral kind cannot be read', async () => {
    const h = harness({ collateralKind: 'unread' });
    const out = await attemptExit(h.deps, LOAN_ID);
    expect(out.kind === 'skipped' && out.reason).toMatch(/^basket-check-unread/);
    expect(h.writes).toEqual([]);
  });

  it('sends runExit for a due close, sized by the preview, after a simulation at the gate block', async () => {
    const h = harness({});
    const out = await attemptExit(h.deps, LOAN_ID);
    expect(out).toMatchObject({ kind: 'submitted', fn: 'runExit', sell: DUE.collateralToSell, calls: 1 });
    expect(h.quoted).toEqual([{ sell: DUE.collateralToSell, toleranceBps: DUE.toleranceBps }]);
    expect(h.simulations).toHaveLength(1);
    expect(h.simulations[0]).toMatchObject({ functionName: 'runExit', blockNumber: GATE_BLOCK });
    expect(h.readBlocks.every((b) => b === GATE_BLOCK)).toBe(true);
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0].functionName).toBe('runExit');
    expect(h.writes[0].args[0]).toBe(LOAN_ID);
    expect(h.writes[0].args[2]).toBe(GATE_TIME + VALID_FOR_SEC);
  });

  it('sends runReduce when the instruction in force is a reduce', async () => {
    const h = harness({ form: EXIT_FORM.Reduce, preview: preview({ form: EXIT_FORM.Reduce }) });
    const out = await attemptExit(h.deps, LOAN_ID);
    expect(out).toMatchObject({ kind: 'submitted', fn: 'runReduce' });
    expect(h.simulations[0].functionName).toBe('runReduce');
    expect(h.writes.map((w) => w.functionName)).toEqual(['runReduce']);
  });

  it('sends nothing while an earlier send of this keeper is still pending', async () => {
    const h = harness({ unmined: 1 });
    const out = await attemptExit(h.deps, LOAN_ID);
    expect(out.kind).toBe('skipped');
    expect(h.quoted).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it('sends nothing when the contract would skip the run at the gate block', async () => {
    const h = harness({ preview: preview({ due: false, skip: 7 }) });
    await expect(attemptExit(h.deps, LOAN_ID)).resolves.toEqual({
      kind: 'skipped',
      reason: 'gate:not-due (account-locked)',
    });
    expect(h.quoted).toEqual([]);
    expect(h.simulations).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it('sends nothing when the instruction was cleared since the scan', async () => {
    const h = harness({ preview: preview({ set: false, due: false }) });
    const out = await attemptExit(h.deps, LOAN_ID);
    expect(out).toMatchObject({ kind: 'skipped' });
    expect(h.writes).toEqual([]);
  });

  it('sends nothing for a loan that is not ERC-20 on both legs', async () => {
    const h = harness({ loan: { ...LIQUID, collateralAssetType: 1 } });
    const out = await attemptExit(h.deps, LOAN_ID);
    expect(out).toMatchObject({ kind: 'skipped' });
    expect((out as { reason: string }).reason).toMatch(/^not-swappable/);
    expect(h.writes).toEqual([]);
  });

  it('sends nothing when no instruction is in force for the position', async () => {
    const h = harness({ form: EXIT_FORM.None });
    await expect(attemptExit(h.deps, LOAN_ID)).resolves.toEqual({
      kind: 'skipped',
      reason: 'gate:no-instruction-in-force',
    });
    expect(h.quoted).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it('sends nothing without a route', async () => {
    const h = harness({ calls: 0 });
    const out = await attemptExit(h.deps, LOAN_ID);
    expect((out as { reason: string }).reason).toMatch(/^no-route /);
    expect(h.simulations).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it('sends nothing when the simulation reverts, and names the revert', async () => {
    const h = harness({ simulateRevert: 'ExitNotDue' });
    const out = await attemptExit(h.deps, LOAN_ID);
    expect((out as { reason: string }).reason).toMatch(/^gate:simulation ExitNotDue runExit /);
    expect(h.writes).toEqual([]);
  });
});

describe('arming', () => {
  it('skips the whole pass while EXIT_RUNNER_ENABLED is unset, without touching a chain', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((l: string) => void lines.push(l));
    const env = { KEEPER_PRIVATE_KEY: `0x${'a'.repeat(64)}`, KEEPER_ENABLED: 'true' } as unknown as Env;
    await runExitRunner(env, { scheduledTimeMs: 0, deadlineMs: Date.now() + 60_000 });
    expect(lines).toEqual(['[keeper] exitRunner skipped: EXIT_RUNNER_ENABLED unset']);
  });
});
