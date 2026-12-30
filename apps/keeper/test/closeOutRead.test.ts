/**
 * The reads of what a close-out would do: each answer decoded by the view that
 * gave it, a refusal raised under its own name, a basket's plan never read as a
 * single asset's, and a page the node cannot run read in smaller ones. The last
 * suite holds the rule that no other file reads those views on its own.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CloseOutAsk } from '@vaipakam/lib/closeOutPreview';
import { CLOSE_OUT_VIEWS } from '@vaipakam/lib/closeOutPreview';
import { ContractFunctionRevertedError, encodeErrorResult, type Address } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { revertName } from '../src/callErrors';
import { UnreadThisRun } from '../src/batchRead';
import {
  BasketLoan,
  CLOSE_OUT_PAGE,
  isBasketPlan,
  pageAsCloseOut,
  readAsCloseOut,
  readCloseOutSale,
  readOneAsCloseOut,
  singleAsset,
} from '../src/closeOutRead';
import { AnsweredBy, withCloseOutReads, type ViewRead } from './helpers/closeOutAnswers';

const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const refused = (name: string) => new Error(`execution reverted: ${name}`);
const clientOf = (read: ViewRead) => ({ simulateContract: withCloseOutReads(read) }) as never;
const hf = (id: bigint): CloseOutAsk => ({ id, kind: 'HealthFactor' });

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

describe('one call of several asks', () => {
  it('keeps the order, and one refusal leaves the others answered', async () => {
    const c = clientOf(({ args }) => {
      if (args[0] === 2n) throw refused('IlliquidLoanNoRiskMath');
      return (args[0] as bigint) * 10n;
    });
    const r = await readAsCloseOut(c, DIAMOND, [hf(1n), hf(2n), hf(3n)]);
    expect([r[0]!.result, r[2]!.result]).toEqual([10n, 30n]);
    expect(r[1]!.status).toBe('failure');
    expect(revertName(r[1]!.error)).toBe('IlliquidLoanNoRiskMath');
  });

  it('reads and names the loan form of the loan-to-value, not the form for a pair', async () => {
    const c = clientOf(({ args }) => {
      if (args[0] === 2n) throw refused('IlliquidLoanNoRiskMath');
      return 8_100n;
    });
    const [ok, no] = await readAsCloseOut(c, DIAMOND, [{ id: 1n, kind: 'Ltv' }, { id: 2n, kind: 'Ltv' }]);
    expect(ok).toMatchObject({ status: 'success', result: 8_100n, view: 'calculateLTV' });
    expect(String((no!.error as Error).message)).toContain('calculateLTV(uint256 loanId)');
  });

  it('asks at the block it was given', async () => {
    const blocks: (bigint | undefined)[] = [];
    await readOneAsCloseOut(clientOf(({ blockNumber }) => (blocks.push(blockNumber), 1n)), DIAMOND, hf(1n), 77n);
    expect(blocks).toEqual([77n]);
  });

  it('an answer it cannot decode is that ask alone', async () => {
    const good = withCloseOutReads(() => 5n);
    const c = {
      simulateContract: async (req: never) => {
        const { result } = (await good(req)) as { result: { ok: boolean; view_: string; data: string }[] };
        return { result: result.map((a, i) => (i === 0 ? { ...a, view_: '0xdeadbeef' } : i === 1 ? { ...a, data: '0x' } : a)) };
      },
    } as never;
    const r = await readAsCloseOut(c, DIAMOND, [hf(1n), hf(2n), hf(3n)]);
    expect(r.map((x) => x.status)).toEqual(['failure', 'failure', 'success']);
  });

  it('throws when the call itself fails: no answer is made up', async () => {
    await expect(readOneAsCloseOut(clientOf(() => { throw new Error('fetch failed'); }), DIAMOND, hf(1n))).rejects.toThrow('fetch failed');
  });
});

describe('a basket', () => {
  const basket = clientOf(({ functionName }) =>
    functionName === 'calculateHealthFactor' ? new AnsweredBy('basketHealthFactor', [7n, 1n, 2n]) : new AnsweredBy('previewBasketSale', undefined),
  );

  it("is known by the view that answered, and its health factor is the bare figure", async () => {
    const [plan, health] = await readAsCloseOut(basket, DIAMOND, [{ id: 4n, kind: 'DefaultSale' }, hf(4n)]);
    expect(isBasketPlan(plan!)).toBe(true);
    expect(isBasketPlan(health!)).toBe(false);
    expect(health!.result).toBe(7n);
    expect(singleAsset(4n, plan!).error).toBeInstanceOf(BasketLoan);
    expect(singleAsset(4n, health!)).toBe(health);
  });

  it('is never read as a single-asset sale', async () => {
    await expect(readCloseOutSale(basket, DIAMOND, 4n, 'DefaultSale')).rejects.toBeInstanceOf(BasketLoan);
  });
});

describe('a long list', () => {
  const asks = Array.from({ length: CLOSE_OUT_PAGE + 10 }, (_, i) => hf(BigInt(i + 1)));
  const sized = (limit: number, error: () => unknown, sizes: number[]) => {
    const answer = withCloseOutReads(({ args }) => args[0]);
    return {
      simulateContract: async (req: { args: readonly [readonly unknown[]] }) => {
        sizes.push(req.args[0].length);
        if (req.args[0].length > limit) throw error();
        return answer(req as never);
      },
    } as never;
  };

  it('is read a page at a time', async () => {
    const sizes: number[] = [];
    const r = await pageAsCloseOut(sized(Infinity, () => null, sizes), DIAMOND, asks, 't');
    expect(sizes).toEqual([CLOSE_OUT_PAGE, 10]);
    expect(r.map((x) => x.result)).toEqual(asks.map((a) => a.id));
  });

  it('keeps the smaller page once a full one was too much', async () => {
    const sizes: number[] = [];
    const r = await pageAsCloseOut(sized(25, () => new Error('out of gas'), sizes), DIAMOND, asks, 't');
    expect(sizes).toEqual([50, 25, 25, 10]);
    expect(r.map((x) => x.result)).toEqual(asks.map((a) => a.id));
  });

  it('one ask the node cannot run is unread, and the rest are still asked', async () => {
    const sizes: number[] = [];
    const r = await pageAsCloseOut(sized(0, () => new Error('out of gas'), sizes), DIAMOND, asks.slice(0, 2), 't');
    expect(sizes).toEqual([2, 1, 1]);
    expect(r.map((x) => x.status)).toEqual(['failure', 'failure']);
  });

  // The call's own error is known by its selector alone: no ABI names it here.
  it.each([
    ['PriceReadOutOfGas', [50, 25, 25, 10]],
    ['FunctionDoesNotExist', [50]],
  ])('a whole call refused with %s, undecoded', async (name, expected) => {
    const sizes: number[] = [];
    const data = encodeErrorResult({ abi: DIAMOND_ABI_VIEM, errorName: name } as never);
    const error = () => new ContractFunctionRevertedError({ abi: [], data, functionName: 'previewAsCloseOut' });
    await pageAsCloseOut(sized(25, error, sizes), DIAMOND, asks, 't');
    expect(sizes).toEqual(expected);
  });

  it('stops asking a provider that does not serve, and leaves the rest unread', async () => {
    const sizes: number[] = [];
    const down = Object.assign(new Error('Too Many Requests'), { name: 'HttpRequestError', status: 429 });
    const r = await pageAsCloseOut(sized(0, () => down, sizes), DIAMOND, asks, 't');
    expect(sizes).toEqual([CLOSE_OUT_PAGE]);
    expect(r).toHaveLength(asks.length);
    expect(r.every((x) => x.status === 'failure')).toBe(true);
  });

  it('asks nothing past the cutoff', async () => {
    const sizes: number[] = [];
    const r = await pageAsCloseOut(sized(Infinity, () => null, sizes), DIAMOND, asks, 't', undefined, Date.now() - 1);
    expect(sizes).toEqual([]);
    expect(r.every((x) => x.error instanceof UnreadThisRun)).toBe(true);
  });
});

describe('the rule', () => {
  // A view called on its own refuses while a close-out may go ahead on one
  // source, so a pass deciding on it would pass the loan over all that time.
  it('no keeper file reads a close-out view on its own', () => {
    const views = [...new Set(Object.values(CLOSE_OUT_VIEWS).flat())];
    const read = new RegExp(`functionName: *'(${views.join('|')})'`);
    const dir = new URL('../src/', import.meta.url);
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    const direct = files.filter((f) => {
      const text = readFileSync(new URL(f, dir), 'utf8');
      return read.test(text) || /\breadForcedSalePlan\(/.test(text);
    });
    // The periodic interest sale keeps the ordinary rule: both sources.
    expect(direct).toEqual(['periodicSettle.ts']);
  });
});
