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
  findDue,
  runExitRunner,
  skipName,
  sortPreviews,
  ATTEMPT_REQUESTS,
  attemptInTurn,
  BUDGET_SPENT,
  pickDueByHealth,
  SUBREQUEST_BUDGET,
  VALID_FOR_SEC,
  type ExitDeps,
  type ExitPreview,
} from '../src/exitRunner';
import type { ServerOrchestrationResult } from '../src/serverQuotes';
import type { Env } from '../src/env';
import { PREPARED_FEES_84532 } from './helpers/preparedFees';
import { AnsweredBy, withCloseOutReads, type ViewRead } from './helpers/closeOutAnswers';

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
  /** What the chain shows once the quote was asked for. */
  late?: Pick<Scene, 'preview' | 'form' | 'loan'>;
}

function harness(first: Scene) {
  let scene = first;
  const writes: { functionName: string; args: readonly unknown[] }[] = [];
  const quoted: { sell: bigint; toleranceBps: number }[] = [];
  const simulations: { functionName: string; args: readonly unknown[]; blockNumber?: bigint }[] = [];
  const readBlocks: (bigint | undefined)[] = [];
  const read = async (args: { functionName: string; args?: readonly unknown[]; blockNumber?: bigint }) => {
    readBlocks.push(args.blockNumber);
    switch (args.functionName) {
      case 'previewExit':
        expect(args.args).toEqual([LOAN_ID]);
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
  };
  const client = {
    getBlockNumber: async () => GATE_BLOCK,
    getBlock: async () => ({ number: GATE_BLOCK, timestamp: GATE_TIME }),
    getTransactionCount: async (args: { blockTag: string }) =>
      args.blockTag === 'pending' ? 7 + (scene.unmined ?? 0) : 7,
    readContract: read,
    simulateContract: withCloseOutReads(read as ViewRead, async (args: { functionName: string; args: readonly unknown[]; blockNumber?: bigint }) => {
      simulations.push({ functionName: args.functionName, args: args.args, blockNumber: args.blockNumber });
      if (scene.simulateRevert) throw revertWith(scene.simulateRevert);
      return {};
    }),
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
    basket: null,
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

describe('attemptInTurn', () => {
  const skipped = { kind: 'skipped', reason: 'no-route' } as const;
  const sentOut = { kind: 'submitted', tx: '0x1', fn: 'runExit', sell: 1n, calls: 1 } as const;
  const later = () => Date.now() + 60_000;
  const budget = (spent = 0, exhausted = false) => ({ limit: SUBREQUEST_BUDGET, spent: () => spent, exhausted: () => exhausted });
  /** Whether each loan had its turn: a loan that did goes behind the untried 99. */
  const hadTurn = (turns: ItemTurns, id: bigint) => turns.order([id, 99n], String)[0] === 99n;

  it('tries the next due loan when an attempt sends nothing, and stops at the first send', async () => {
    const turns = new ItemTurns();
    const r = await attemptInTurn([1n, 2n, 3n], turns, budget(), later(), async (id) => (id === 2n ? sentOut : skipped));
    expect(r.tried.map((t) => [t.loanId, t.outcome.kind])).toEqual([[1n, 'skipped'], [2n, 'submitted']]);
    expect(r.left).toEqual([3n]);
    expect([1n, 2n, 3n].map((id) => hadTurn(turns, id))).toEqual([true, true, false]);
  });

  it('stops at a send that may have gone out', async () => {
    const r = await attemptInTurn([1n, 2n], new ItemTurns(), budget(), later(), async () => ({ ...sentOut, kind: 'unconfirmed', reason: 'timeout' }));
    expect(r.left).toEqual([2n]);
  });

  it('stops at an unmined send of the keeper, and the loan keeps its turn', async () => {
    const turns = new ItemTurns();
    const r = await attemptInTurn([1n, 2n], turns, budget(), later(), async () => ({ ...skipped, keeperBusy: true }));
    expect(r.left).toEqual([2n]);
    expect(hadTurn(turns, 1n)).toBe(false);
  });

  it('goes on after an attempt that throws', async () => {
    const r = await attemptInTurn([1n, 2n], new ItemTurns(), budget(), later(), async (id) => {
      if (id === 1n) throw new Error('read failed');
      return sentOut;
    });
    expect(r.tried.map((t) => t.outcome.kind)).toEqual(['skipped', 'submitted']);
  });

  it('starts no second attempt without the requests or the time for one', async () => {
    let spent = 0;
    const b = { ...budget(), spent: () => spent };
    const few = await attemptInTurn([1n, 2n], new ItemTurns(), b, later(), async () => {
      spent = SUBREQUEST_BUDGET - ATTEMPT_REQUESTS + 1;
      return skipped;
    });
    expect(few.left).toEqual([2n]);
    const late = await attemptInTurn([1n, 2n], new ItemTurns(), budget(), Date.now() - 1, async () => skipped);
    expect(late).toEqual({ tried: [], left: [1n, 2n] });
  });

  it('a later attempt the budget cut short keeps its turn; the first one has had a whole run', async () => {
    for (const [cut, turn2] of [[2n, false], [1n, false]] as const) {
      const turns = new ItemTurns();
      let out = false;
      const b = { ...budget(), exhausted: () => out, spent: () => (out ? SUBREQUEST_BUDGET : 0) };
      const r = await attemptInTurn([1n, 2n], turns, b, later(), async (id) => {
        if (id === cut) out = true;
        return skipped;
      });
      expect(r.tried.at(-1)).toEqual({ loanId: cut, outcome: { kind: 'skipped', reason: BUDGET_SPENT } });
      expect(hadTurn(turns, 1n)).toBe(true);
      expect(hadTurn(turns, 2n)).toBe(turn2);
    }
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
  // That says what the loan is; its own preview says whether its exit is due.
  it("reads a basket loan's exit from its own preview, and tells an unread one apart", async () => {
    const client = {
      getBlockNumber: async () => 9n,
      readContract: async (args: { functionName: string }) => {
        if (args.functionName === 'getActiveLoansCount') return 4n;
        if (args.functionName === 'getActiveLoansPaginated') return [4n, 5n, 6n, 7n];
        throw new Error(`unexpected read ${args.functionName}`);
      },
      simulateContract: withCloseOutReads((({ args: [id] }) => {
        const refused = Object.assign(new Error('reverted'), { data: '0xdeadbeef' });
        if (id === 4n) return DUE;
        if (id === 6n) throw refused;
        return new AnsweredBy('previewBasketExit', id === 5n ? { ...DUE, refusal: '0x' } : refused);
      }) as ViewRead),
    } as unknown as PublicClient;
    const out = await findDue(client, DIAMOND, 84532, 0, {
      window: Number.POSITIVE_INFINITY,
      reads: Number.POSITIVE_INFINITY,
    });
    expect(out.due).toEqual([4n, 5n]);
    expect([...out.baskets]).toEqual([5n, 7n]);
    expect([...out.basketUnread.keys()]).toEqual([7n]);
    expect(out.unread).toEqual([6n, 7n]);
  });
});

describe('attemptExit', () => {
  // #4537 D1: a basket loan has no single collateral to sell.
  it('skips a basket loan before any quote or send while basket servicing is off', async () => {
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

  it('leaves a basket alone: its plan has another shape', async () => {
    const h = harness({ preview: new AnsweredBy('previewBasketExit', undefined) as never });
    await expect(attemptExit(h.deps, LOAN_ID)).rejects.toThrow(/is a basket/);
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
