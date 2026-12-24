/**
 * The exit instruction runner (#3752).
 *
 * The pass is a sequence of refusals with one send at the end, like the
 * periodic settler. Each refusal test asserts that NOTHING was written, not
 * just the outcome tag; the send tests assert the executor the instruction's
 * form names, the size the preview gave, and the block every gate read used.
 */
import { ItemTurns } from '../src/itemTurns';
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
  preview?: ExitPreview;
  form?: number;
  loan?: GraceLoan;
  unmined?: number;
  calls?: number;
  simulateRevert?: string;
  /** What the chain shows once the quote was asked for. */
  late?: Pick<Scene, 'preview' | 'form' | 'loan'>;
}

function harness(first: Scene) {
  let scene = first;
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
          return scene.preview ?? DUE;
        case 'borrowingOf':
          return BORROWING_ID;
        case 'getLoanDetails':
          return scene.loan ?? LIQUID;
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
      scene = { ...first, ...first.late };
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

  it('gives the others their turn while the lowest one stays due and unsold, then comes back to it', () => {
    const health = new Map([[1n, hf(1.01)], [2n, hf(1.1)], [3n, hf(1.2)]]);
    const turns = new ItemTurns();
    const order: bigint[] = [];
    for (let run = 0; run < 5; run += 1) {
      const [id] = pickDueByHealth([1n, 2n, 3n], (x) => health.get(x), run, 1, turns).picked;
      order.push(id);
      turns.tried(String(id), Date.now() + run);
    }
    expect(order[0]).toBe(1n);
    for (const id of [1n, 2n, 3n]) expect(order).toContain(id);
    // One newly due gets its attempt within two runs, whatever is retried.
    health.set(4n, hf(1.3));
    const next: bigint[] = [];
    for (let run = 5; run < 7; run += 1) {
      const [id] = pickDueByHealth([1n, 2n, 3n, 4n], (x) => health.get(x), run, 1, turns).picked;
      next.push(id);
      turns.tried(String(id), Date.now() + run);
    }
    expect(next).toContain(4n);
  });

  it('tries a due exit however many others stay due below it, one attempt a minute', () => {
    const clock = vi.spyOn(Date, 'now');
    try {
      for (const others of [59, 60, 61, 80, 200]) {
        // Every other exit is closer to liquidation, and none is ever filled.
        const last = BigInt(others + 1);
        const due = Array.from({ length: others + 1 }, (_, i) => BigInt(i + 1));
        const turns = new ItemTurns();
        const triedAt: number[] = [];
        for (let run = 0; run < 4 * (others + 1); run += 1) {
          clock.mockReturnValue(run * 60_000);
          const [id] = pickDueByHealth(due, (x) => hf(1.01) + x, run, 1, turns).picked;
          if (id === last) triedAt.push(run);
          turns.tried(String(id));
        }
        // Once a round, whatever the number: never kept out for good.
        const waits = triedAt.map((run, i) => run - (triedAt[i - 1] ?? 0));
        expect(triedAt.length).toBeGreaterThanOrEqual(3);
        expect(Math.max(...waits)).toBeLessThanOrEqual(others + 2);
      }
    } finally {
      clock.mockRestore();
    }
  });

  it('tries a due exit however many others leave the list after a try and come back as new', () => {
    const clock = vi.spyOn(Date, 'now');
    try {
      for (const others of [61, 62, 80, 200]) {
        const last = BigInt(others + 1);
        const backAt = new Map<bigint, number>();
        const turns = new ItemTurns();
        const triedAt: number[] = [];
        for (let run = 0; run < 2000; run += 1) {
          clock.mockReturnValue(run * 60_000);
          const due = Array.from({ length: others + 1 }, (_, i) => BigInt(i + 1)).filter((x) => (backAt.get(x) ?? 0) <= run);
          const [id] = pickDueByHealth(due, (x) => hf(1.01) + x, run, 1, turns).picked;
          turns.tried(String(id));
          if (id === last) triedAt.push(run);
          else backAt.set(id, run + 61); // off the list for an hour: new again
        }
        const waits = triedAt.map((run, i) => run - (triedAt[i - 1] ?? 0));
        expect(triedAt.length).toBeGreaterThan(5);
        expect(Math.max(...waits)).toBeLessThanOrEqual(2 * (others + 1));
      }
    } finally {
      clock.mockRestore();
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

describe('attemptExit', () => {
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

  it('asks for no quote when the contract would skip the run already', async () => {
    const h = harness({ preview: preview({ due: false, skip: 7 }) });
    await expect(attemptExit(h.deps, LOAN_ID)).resolves.toEqual({
      kind: 'skipped',
      reason: 'not-due (account-locked)',
    });
    expect(h.quoted).toEqual([]);
    expect(h.simulations).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it.each([
    ['the loan recovered', { preview: preview({ due: false }) }, 'gate:not-due'],
    ['the account was locked', { preview: preview({ due: false, skip: 7 }) }, 'gate:not-due (account-locked)'],
    ['the instruction ended', { form: EXIT_FORM.None }, 'gate:no-instruction-in-force'],
    ['the instruction changed form', { form: EXIT_FORM.Reduce }, 'gate:form-changed (runExit->runReduce)'],
    ['the tolerance changed', { preview: preview({ toleranceBps: 90 }) }, 'gate:tolerance-changed (150->90)'],
  ])('sends nothing when %s during the quote', async (_what, late, reason) => {
    const h = harness({ late });
    await expect(attemptExit(h.deps, LOAN_ID)).resolves.toEqual({ kind: 'skipped', reason });
    expect(h.quoted).toHaveLength(1);
    expect(h.simulations).toEqual([]);
    expect(h.writes).toEqual([]);
  });

  it('sends the size the gate reads when the price moved during the quote', async () => {
    const moved = 31n * 10n ** 16n;
    const h = harness({ late: { preview: preview({ collateralToSell: moved }) } });
    await expect(attemptExit(h.deps, LOAN_ID)).resolves.toMatchObject({ kind: 'submitted', sell: moved });
    expect(h.quoted[0]!.sell).toBe(DUE.collateralToSell);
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
      reason: 'no-instruction-in-force',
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
