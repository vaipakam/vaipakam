/**
 * routeDepth.ts: the cheap order of price questions gives the step that every
 * question together would give, and a failure inside one large request is never
 * read as "no pool".
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { Address, PublicClient } from 'viem';
import { UNIV3_VENUES } from '@vaipakam/lib/swapRoutes';
import { betterOf, NO_QUOTE, quotePools, resetQuoterFactories, settleStep, type SizeAnswer } from '../src/routeDepth';
import { measuredStep } from '../src/tierEvidence';

const SLIP = 100n;
const q = (best: bigint): SizeAnswer => ({ quoted: true, best });
/** Silence, a quote that cannot be compared, one that clears, one at the
 *  limit, one that does not clear. */
const KINDS = [NO_QUOTE, q(-1n), q(5n), q(100n), q(101n)];

function world(pools: readonly SizeAnswer[], outside: readonly SizeAnswer[]) {
  const asked: string[] = [];
  return {
    asked,
    routes: {
      pools: async (sizes: readonly number[]) => (asked.push(`pools ${sizes.join()}`), sizes.map((s) => pools[s])),
      outside: async (size: number) => (asked.push(`outside ${size}`), outside[size]),
    },
  };
}

describe('settleStep', () => {
  it('gives the step all eight questions together would give, on every combination of answers', async () => {
    const n = KINDS.length;
    let seen = 0;
    for (let code = 0; code < n ** 8; code += 1) {
      const pick = (i: number) => KINDS[Math.floor(code / n ** i) % n];
      const pools = [pick(0), pick(1), pick(2), pick(3)];
      const outside = [pick(4), pick(5), pick(6), pick(7)];
      const all = pools.map((p, i) => betterOf(p, outside[i]));
      const full = all.some((a) => a.quoted) ? measuredStep(all.map((a) => a.best), SLIP) : null;
      // eslint-disable-next-line no-await-in-loop
      const got = await settleStep(world(pools, outside).routes, SLIP);
      if (got !== full) throw new Error(`${got} instead of ${full} for ${JSON.stringify({ pools, outside }, (_, v) => (typeof v === 'bigint' ? `${v}` : v))}`);
      seen += 1;
    }
    expect(seen).toBe(n ** 8);
  }, 60_000);

  it('asks one question of a deep market, and none of the outside services', async () => {
    const w = world([q(1n), q(1n), q(1n), q(1n)], [q(1n), q(1n), q(1n), q(1n)]);
    expect(await settleStep(w.routes, SLIP)).toBe(3);
    expect(w.asked).toEqual(['pools 3,0']);
  });

  it('asks everybody before it says that nobody answered', async () => {
    const none = [NO_QUOTE, NO_QUOTE, NO_QUOTE, NO_QUOTE];
    const w = world(none, none);
    expect(await settleStep(w.routes, SLIP)).toBeNull();
    expect(w.asked).toEqual(['pools 3,0', 'outside 0', 'pools 1,2', 'outside 3', 'outside 2', 'outside 1']);
  });
});

const CHAIN = 1;
const FEES = UNIV3_VENUES[CHAIN].feeTiers;
const SELL = '0x00000000000000000000000000000000000000a1' as Address;
const BUY = '0x00000000000000000000000000000000000000b1' as Address;
const POOL = '0x00000000000000000000000000000000000000d1';
const NOWHERE = `0x${'0'.repeat(40)}`;

interface Call {
  functionName: string;
  args?: readonly unknown[];
}

describe('quotePools', () => {
  beforeEach(resetQuoterFactories);

  /** `inside` answers in the large request, `alone` a question on its own. */
  function client(o: { pool: (fee: number) => string | null; inside: (fee: number) => bigint | null; alone?: (fee: number) => bigint | null; batch?: 'refused'; factory?: null }) {
    const singles: number[] = [];
    let batches = 0;
    const feeOf = (c: Call) => (c.functionName === 'getPool' ? Number(c.args![2]) : (c.args![0] as { fee: number }).fee);
    const c = {
      multicall: async ({ contracts }: { contracts: Call[] }) => {
        batches += 1;
        if (o.batch === 'refused') throw new Error('out of gas');
        return contracts.map((x) => {
          if (x.functionName === 'price') return { status: 'success', result: 7n };
          const r = x.functionName === 'getPool' ? o.pool(feeOf(x)) : o.inside(feeOf(x));
          if (r === null) return { status: 'failure', error: new Error('execution reverted') };
          return { status: 'success', result: x.functionName === 'getPool' ? r : [r, 0n, 0, 0n] };
        });
      },
      readContract: async (x: Call) => {
        if (x.functionName === 'factory') {
          if (o.factory === null) throw new Error('no answer');
          return POOL;
        }
        throw new Error(`unexpected read ${x.functionName}`);
      },
      // One tier asked on its own; the fee is the call's fourth argument.
      call: async ({ data }: { data: string }) => {
        const fee = Number(BigInt(`0x${data.slice(10 + 3 * 64, 10 + 4 * 64)}`));
        singles.push(fee);
        const out = o.alone?.(fee) ?? null;
        if (out === null) throw Object.assign(new Error('execution reverted'), { name: 'ContractFunctionRevertedError' });
        return { data: `0x${[out, 0n, 0n, 0n].map((v) => v.toString(16).padStart(64, '0')).join('')}` };
      },
    };
    return { on: c as unknown as PublicClient, singles, batches: () => batches };
  }
  const ask = (on: PublicClient) => quotePools(on, CHAIN, SELL, [{ buy: BUY, amount: 1_000n }], [{ functionName: 'price' }]);

  it('takes the best tier, and believes "no pool" without asking again', async () => {
    const w = client({ pool: (fee) => (fee === FEES[1] || fee === FEES[2] ? POOL : NOWHERE), inside: (fee) => (fee === FEES[1] ? 90n : fee === FEES[2] ? 95n : null) });
    const got = await ask(w.on);
    expect(got.outputs).toEqual([95n]);
    expect(got.beside).toEqual([{ status: 'success', result: 7n }]);
    expect(w.singles).toEqual([]);
    expect(w.batches()).toBe(1);
  });

  it('asks again on its own where the pool exists and the large request failed on it', async () => {
    const w = client({ pool: (fee) => (fee === FEES[0] ? POOL : NOWHERE), inside: () => null, alone: () => 88n });
    expect((await ask(w.on)).outputs).toEqual([88n]);
    expect(w.singles).toEqual([FEES[0]]);
  });

  it('asks every tier on its own when the request was refused or the factory did not answer', async () => {
    for (const o of [{ batch: 'refused' as const }, { factory: null }]) {
      const w = client({ pool: () => NOWHERE, inside: () => null, alone: (fee) => (fee === FEES[3] ? 50n : null), ...o });
      // eslint-disable-next-line no-await-in-loop
      expect((await ask(w.on)).outputs).toEqual([50n]);
      expect(w.singles).toEqual([...FEES]);
      resetQuoterFactories();
    }
  });
});
