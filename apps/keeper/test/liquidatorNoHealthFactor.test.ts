/**
 * #2579 — the liquidator's health-factor scan and illiquid loans.
 *
 * Two things are pinned here, both on the SHAPE OF THE TRAFFIC:
 *
 *   - a loan's own refusal is that loan's result: not read again, not logged as
 *     a failed read, while a page the node could not run is read in smaller
 *     ones;
 *   - a loan the FINALIZED block also says is illiquid is not read again by
 *     the same process, and the completion line still accounts for it; one
 *     only the latest block says so of (a reorg could replace it) is read
 *     again every tick (#2579 r1).
 *
 * The liquidator's memory lives for the module, and every test here shares one
 * import of it (a fresh import per test is slow enough on a cold runner to
 * time out, #2579 r1). They stay independent because each test uses its own
 * loan ids, and the first tick of each, reading a complete book, forgets every
 * id not in it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeFunctionResult, toFunctionSelector } from 'viem';
import { isAggregateRejection } from '../src/batchRead';
import { runLiquidator } from '../src/liquidator';
import { AnsweredBy, answerAsks, asksIn, encodeAnswers, PREVIEW_AS_CLOSE_OUT_SELECTOR } from './helpers/closeOutAnswers';

/** What happened, in order: a liquidation submit, or a finality read. */
const events = vi.hoisted(() => [] as string[]);
vi.mock('../src/keeper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/keeper')>()),
  // A submit is recorded, never sent: these tests are about the reads.
  maybeAutonomousLiquidate: vi.fn(async (_env: unknown, _chain: unknown, id: bigint) => {
    events.push(`submit ${id}`);
    return true;
  }),
}));

const fn = (sig: string) => toFunctionSelector(sig).toLowerCase();
const COUNT_SELECTOR = fn('function getActiveLoansCount() view returns (uint256)');
const PAGE_SELECTOR = fn('function getActiveLoansPaginated(uint256,uint256) view returns (uint256[])');
/** `IlliquidLoanNoRiskMath()` */
const ILLIQUID_REVERT = '0x1fb202b3';
/** `InvalidLoan()`: what the finalized block answers for a loan opened after it. */
const INVALID_LOAN_REVERT = '0x045f33d1';
/** A refusal that does not say the loan has no health factor. */
const UNREAD_REVERT = '0xdeadbeef';
/** A basket's health below the line: under an ordinary loan's here. */
const BASKET_UNDERWATER = 8n * 10n ** 17n;
const LATEST_BLOCK = '0x1312d00';
const FINALIZED_BLOCK = '0x1312c00';

const uint = (name: string, value: bigint) =>
  encodeFunctionResult({
    abi: [{ type: 'function', name, stateMutability: 'view', inputs: [], outputs: [{ name: '', type: 'uint256' }] }],
    functionName: name,
    result: value,
  });
const HF_HEALTHY = 2n * 10n ** 18n;
const HF_UNDERWATER = 9n * 10n ** 17n;

type Book = {
  loans: bigint[];
  /** Illiquid at the latest block. */
  illiquid: Set<bigint>;
  /** Of `illiquid`, the ones the finalized block holds too; the rest do not
   *  exist there yet (`InvalidLoan`). Defaults to all of `illiquid`. */
  final?: Set<bigint>;
  /** The node cannot run a health-factor call that asks for more than this many. */
  pageLimit?: number;
  /** Liquid loans below the liquidation line. */
  underwater?: Set<bigint>;
  /** The RPC cannot serve the finalized block. */
  noFinalizedBlock?: boolean;
  /** Basket loans: answered with the basket's own health view (#4537). */
  basket?: Set<bigint>;
  /** Of `basket`, the ones with a leg the contract cannot price. */
  basketUnpriced?: Set<bigint>;
};
type Traffic = {
  /** Health-factor calls answered at the scan's (latest) block. */
  pages: bigint[][];
  /** Health-factor calls answered at the finalized block. */
  finalityChecks: bigint[][];
  /** Asks of each health-factor call the node could not run. */
  refusedPages: number[];
};

/** An RPC answering the scan's reads for `book`, recording the HF reads it is asked for. */
function rpc(book: Book): { traffic: Traffic; restore: () => void } {
  const traffic: Traffic = { pages: [], finalityChecks: [], refusedPages: [] };
  const real = globalThis.fetch;

  globalThis.fetch = (async (_input: unknown, init?: { body?: string }) => {
    const body = JSON.parse(init?.body ?? '{}');
    const reqs = Array.isArray(body) ? body : [body];
    const out = await Promise.all(reqs.map(async (req: { method: string; params?: unknown[]; id?: unknown }) => {
      const ok = (result: unknown) => ({ jsonrpc: '2.0', id: req.id ?? 1, result });
      if (req.method === 'eth_chainId') return ok('0x14a34');
      if (req.method === 'eth_blockNumber') return ok(LATEST_BLOCK);
      if (req.method === 'eth_getBlockByNumber' && req.params?.[0] === 'finalized') {
        events.push('finalized block');
        if (book.noFinalizedBlock) {
          return { jsonrpc: '2.0', id: req.id ?? 1, error: { code: -32000, message: 'finalized not supported' } };
        }
        return ok({ number: FINALIZED_BLOCK, hash: '0x' + '11'.repeat(32), timestamp: '0x1', transactions: [] });
      }
      if (req.method !== 'eth_call') return ok(null);
      const data = (((req.params?.[0] ?? {}) as { data?: string }).data ?? '0x').toLowerCase();
      const selector = data.slice(0, 10);
      const atFinalized = req.params?.[1] === FINALIZED_BLOCK;
      const final = book.final ?? book.illiquid;
      const revertOf = (id: bigint) =>
        !book.illiquid.has(id) ? undefined : !atFinalized || final.has(id) ? ILLIQUID_REVERT : INVALID_LOAN_REVERT;

      if (selector === COUNT_SELECTOR) return ok(uint('getActiveLoansCount', BigInt(book.loans.length)));
      if (selector === PAGE_SELECTOR) {
        const offset = Number(BigInt('0x' + data.slice(10, 74)));
        const limit = Number(BigInt('0x' + data.slice(74, 138)));
        return ok(
          encodeFunctionResult({
            abi: [
              {
                type: 'function',
                name: 'getActiveLoansPaginated',
                stateMutability: 'view',
                inputs: [
                  { name: 'offset', type: 'uint256' },
                  { name: 'limit', type: 'uint256' },
                ],
                outputs: [{ name: 'loanIds', type: 'uint256[]' }],
              },
            ],
            functionName: 'getActiveLoansPaginated',
            result: book.loans.slice(offset, offset + limit),
          }),
        );
      }
      if (selector === PREVIEW_AS_CLOSE_OUT_SELECTOR) {
        const asks = asksIn(data as `0x${string}`);
        const ids = asks.map((x) => x.id);
        if (ids.length > (book.pageLimit ?? Infinity)) {
          traffic.refusedPages.push(ids.length);
          return { jsonrpc: '2.0', id: req.id ?? 1, error: { code: -32000, message: 'out of gas' } };
        }
        (atFinalized ? traffic.finalityChecks : traffic.pages).push(ids);
        if (atFinalized) events.push('finality check');
        const answers = await answerAsks(asks, ({ args }) => {
          const id = args[0] as bigint;
          const revert = revertOf(id);
          if (revert) throw Object.assign(new Error('execution reverted'), { data: revert });
          if (book.basket?.has(id)) {
            if (book.basketUnpriced?.has(id)) {
              return new AnsweredBy('basketHealthFactor', Object.assign(new Error('execution reverted'), { data: UNREAD_REVERT }));
            }
            return new AnsweredBy('basketHealthFactor', [book.underwater?.has(id) ? BASKET_UNDERWATER : HF_HEALTHY, 1n, 1n]);
          }
          return book.underwater?.has(id) ? HF_UNDERWATER : HF_HEALTHY;
        });
        return ok(encodeAnswers(answers));
      }
      return ok('0x');
    }));
    return new Response(JSON.stringify(Array.isArray(body) ? out : out[0]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;

  return { traffic, restore: () => { globalThis.fetch = real; } };
}

const ENV = {
  DB: undefined as never,
  KEEPER_ENABLED: 'true',
  KEEPER_PRIVATE_KEY: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  RPC_BASE_SEPOLIA: 'https://mock-rpc.invalid/base-sepolia',
} as never;

/** One liquidator tick against `book`. */
async function tick(book: Book): Promise<Traffic & { logs: string[]; errors: string[] }> {
  const { traffic, restore } = rpc(book);
  const logs: string[] = [];
  const errors: string[] = [];
  const log = vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(' ')));
  const err = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void errors.push(a.map(String).join(' ')));
  try {
    await runLiquidator(ENV, { scheduledTimeMs: undefined, deadlineMs: Date.now() + 60_000 } as never);
  } finally {
    restore();
    log.mockRestore();
    err.mockRestore();
  }
  return { ...traffic, logs, errors };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('liquidator and loans with no health factor (#2579)', () => {
  it("a loan's own refusal is that loan's result, not a failed read", async () => {
    const t = await tick({ loans: [11n], illiquid: new Set([11n]) });

    expect(t.pages).toEqual([[11n]]);
    expect(t.errors.join('\n')).not.toMatch(/close-out read|unevaluated/);
    expect(t.logs.join('\n')).toMatch(/scan complete: scanned=0 atRisk=0 submitted=0 noHealthFactor=1/);
  });

  it('a page the node cannot run is read in smaller ones, and the scan is still complete', async () => {
    const loans = Array.from({ length: 70 }, (_, i) => BigInt(1000 + i));
    const t = await tick({ loans, illiquid: new Set(), pageLimit: 20 });

    // 50, then 25, then 13: the pages after it keep the size that worked.
    expect(t.refusedPages).toEqual([50, 25]);
    expect(t.pages.map((p) => p.length)).toEqual([13, 13, 13, 13, 13, 5]);
    expect(t.pages.flat().sort()).toEqual(loans);
    expect(t.logs.join('\n')).toMatch(/scan complete: scanned=70 atRisk=0 submitted=0 noHealthFactor=0/);
  });

  it('a loan the node cannot read even alone is unevaluated, and the scan is not called complete', async () => {
    const t = await tick({ loans: [21n], illiquid: new Set(), pageLimit: 0 });

    expect(t.pages).toEqual([]);
    expect(t.errors.join('\n')).toMatch(/1\/1 loan\(s\) unevaluated/);
    expect(t.logs.join('\n')).not.toMatch(/scan complete/);
  });

  it('a loan the finalized block also says is illiquid is not read again', async () => {
    const book: Book = { loans: [31n, 32n, 33n], illiquid: new Set([32n]) };

    const first = await tick(book);
    expect(first.pages.flat().sort()).toEqual([31n, 32n, 33n]);
    // Only the loan that reverted illiquid is checked at finality.
    expect(first.finalityChecks).toEqual([[32n]]);
    expect(first.logs.join('\n')).toMatch(/scanned=2 atRisk=0 submitted=0 noHealthFactor=1/);

    const second = await tick(book);
    // Loan 32 is left out of the batch; 31 and 33 are still read every tick.
    expect(second.pages.flat().sort()).toEqual([31n, 33n]);
    expect(second.finalityChecks).toEqual([]);
    // And still accounted for on the completion line.
    expect(second.logs.join('\n')).toMatch(/scanned=2 atRisk=0 submitted=0 noHealthFactor=1/);
  });

  it('a book holding only remembered illiquid loans issues no health-factor read', async () => {
    const book: Book = { loans: [41n], illiquid: new Set([41n]) };
    await tick(book);
    const second = await tick(book);

    expect(second.pages).toEqual([]);
    expect(second.finalityChecks).toEqual([]);
    expect(second.logs.join('\n')).toMatch(/scan complete: scanned=0 atRisk=0 submitted=0 noHealthFactor=1/);
  });

  it('a loan only the latest block says is illiquid is read again every tick (a reorg could replace it)', async () => {
    // Loan 51 is illiquid at the latest block but does not exist at the
    // finalized one, which is what a recent loan, or one a reorg may yet
    // remove, looks like.
    const book: Book = { loans: [51n], illiquid: new Set([51n]), final: new Set() };

    const first = await tick(book);
    expect(first.finalityChecks).toEqual([[51n]]);

    const second = await tick(book);
    expect(second.pages).toEqual([[51n]]);
    expect(second.finalityChecks).toEqual([[51n]]);

    // Once the finalized block holds it too, it is remembered.
    const third = await tick({ ...book, final: new Set([51n]) });
    expect(third.finalityChecks).toEqual([[51n]]);
    const fourth = await tick(book);
    expect(fourth.pages).toEqual([]);
  });

  it('without a finalized block nothing is remembered, and the loan stays in the scan', async () => {
    const book: Book = { loans: [61n], illiquid: new Set([61n]), noFinalizedBlock: true };

    const first = await tick(book);
    expect(first.finalityChecks).toEqual([]);
    expect(first.logs.join('\n')).toMatch(/finalized block unavailable; 1 illiquid loan\(s\) stay in the scan/);

    const second = await tick(book);
    expect(second.pages).toEqual([[61n]]);
  });

  it('the finality check runs after the liquidations, never before them', async () => {
    // Loan 81 is underwater; loan 82 is newly seen illiquid. The finality read
    // is bookkeeping and must not spend the time reserved for the submit.
    events.length = 0;
    await tick({ loans: [81n, 82n], illiquid: new Set([82n]), underwater: new Set([81n]) });
    expect(events).toEqual(['submit 81', 'finalized block', 'finality check']);
  });

  it('a loan tried and still at risk goes after those not tried, so it never keeps the front', async () => {
    const book: Book = { loans: [91n, 92n], illiquid: new Set(), underwater: new Set([91n]) };
    await tick(book);
    events.length = 0;
    await tick({ ...book, underwater: new Set([91n, 92n]) });
    expect(events).toEqual(['submit 92', 'submit 91']);
  });

  it('an empty book forgets every remembered loan', async () => {
    await tick({ loans: [71n], illiquid: new Set([71n]) });
    expect((await tick({ loans: [71n], illiquid: new Set([71n]) })).pages).toEqual([]);

    await tick({ loans: [], illiquid: new Set() });
    // The same id again, now a liquid loan: it is read.
    const after = await tick({ loans: [71n], illiquid: new Set() });
    expect(after.pages).toEqual([[71n]]);
    expect(after.logs.join('\n')).toMatch(/scanned=1 atRisk=0 submitted=0 noHealthFactor=0/);
  });
});

describe('isAggregateRejection (#2579)', () => {
  const failure = (error: unknown) => ({ status: 'failure' as const, error });

  it("one entry: its own revert is not a rejection; the aggregate3 call's error is", () => {
    expect(isAggregateRejection([failure({ functionName: 'calculateHealthFactor' })])).toBe(false);
    expect(isAggregateRejection([failure(new Error('reverted'))])).toBe(false);
    expect(isAggregateRejection([failure({ functionName: 'aggregate3' })])).toBe(true);
  });

  it('several entries: one shared error object is a rejection, separate errors are not', () => {
    const shared = new Error('aggregate rejected');
    expect(isAggregateRejection([failure(shared), failure(shared)])).toBe(true);
    expect(isAggregateRejection([failure(new Error('a')), failure(new Error('b'))])).toBe(false);
    expect(isAggregateRejection([failure(shared), { status: 'success', result: 1n }])).toBe(false);
  });

  it('no entries, or no error, is never a rejection', () => {
    expect(isAggregateRejection([])).toBe(false);
    expect(isAggregateRejection([{ status: 'failure' }])).toBe(false);
  });

  // #4537 D2: a basket loan is watched in the same page as the others, whatever
  // is in the book, and with no regard to whether new ones may be opened.
  it('a book of ordinary and basket loans is one scan: one page of asks, the lowest health first', async () => {
    events.length = 0;
    const t = await tick({ loans: [63n, 64n, 65n], illiquid: new Set(), basket: new Set([64n, 65n]), underwater: new Set([63n, 65n]) });
    // The walk's start moves each run, so the order inside the page does too.
    expect(t.pages.map((b) => [...b].sort())).toEqual([[63n, 64n, 65n]]);
    expect(t.logs.join('\n')).toMatch(/scan complete: scanned=3 atRisk=2 submitted=2/);
    // The basket at 0.8 before the ordinary loan at 0.9.
    expect(events.filter((e) => e.startsWith('submit'))).toEqual(['submit 65', 'submit 63']);
  });

  // A leg the contract cannot price leaves no figure: a gap, named and alerted.
  it('a basket loan with no health figure is a named gap in the scan, never a completed scan', async () => {
    const t = await tick({ loans: [61n, 62n], illiquid: new Set(), basket: new Set([62n]), basketUnpriced: new Set([62n]) });

    expect(t.errors.join('\n')).toMatch(/1\/2 loan\(s\) unevaluated \(HF read failed; 1 of them basket loans whose health could not be read/);
    expect(t.logs.join('\n')).not.toMatch(/scan complete/);
    expect(t.logs.join('\n')).toMatch(/loan-skips=1 alert=unconfigured/);
  });
});
