/**
 * A new lease holder's nonce takeover (#4320): it reads the counts from at
 * least two RPCs, clears finished rows, fills every nonce from the pending
 * count to the highest recorded one with a cancel, and until a network is
 * done the fence refuses every signature there. Also: a receipt for a
 * replacement is never read as the sent transaction's.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Address, Hash, Hex, TransactionReceipt } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
  classifyFillRefusal,
  countReadersFor,
  d1TakeoverRecord,
  fillWithCancel,
  MAX_TAKEOVER_FILLS,
  planNonceFills,
  readNonceCheckRpcs,
  reconcileNetwork,
  runNonceTakeoverStep,
  type ReconcileResult,
  type TakeoverNetwork,
} from '../src/nonceTakeover';
import { memoryNonceReservations } from '../src/privateNonce';
import { ownReceipt, TransactionReplaced } from '../src/ownReceipt';
import { runUnderLeaseFence, signGuarded, SigningRefused } from '../src/signingGuard';
import { createSqliteD1 } from './helpers/sqliteD1';
import { gasLimitFromEstimate } from '@vaipakam/lib/gasLimit';
import { PREPARED_FEES_84532 } from './helpers/preparedFees';
import { parseProviderList, resetProviderHealth } from '../src/providers';

const DDL = readFileSync(new URL('../migrations/0018_keeper_nonce_takeover.sql', import.meta.url), 'utf8');
const KEEPER = '0x00000000000000000000000000000000000000aa' as Address;
const NET: TakeoverNetwork = { id: 84532, name: 'Base Sepolia', providers: parseProviderList(84532, 'https://rpc.invalid')! };

describe('readNonceCheckRpcs', () => {
  it('reads <chainId>=<https URL> entries, several per network', () => {
    const r = readNonceCheckRpcs('84532=https://a.example/k, 84532=https://b.example ,1=https://c.example');
    expect('rpcs' in r && [...r.rpcs.get(84532)!]).toEqual(['https://a.example/k', 'https://b.example/']);
    expect('rpcs' in r && r.rpcs.get(1)).toEqual(['https://c.example/']);
  });

  it('is empty when unset, and refuses a malformed entry without echoing it', () => {
    expect(readNonceCheckRpcs(undefined)).toEqual({ rpcs: new Map() });
    const bad = readNonceCheckRpcs('84532=http://secret-key.example');
    expect('unread' in bad && bad.unread).toContain('entry 1 of 1');
    expect(JSON.stringify(bad)).not.toContain('secret-key');
  });
});

describe('planNonceFills', () => {
  it('needs two answers', () => {
    const p = planNonceFills([{ company: 'a', latest: 5, pending: 5 }], [5]);
    expect(p.ok === false && p.reason).toContain('only 1 provider');
  });

  it('counts two answers of one company as one', () => {
    const one = { company: 'a', latest: 5, pending: 5 };
    expect(planNonceFills([one, one], [5]).ok).toBe(false);
    expect(planNonceFills([one, { ...one, company: 'b' }], [5]).ok).toBe(true);
  });

  it('takes the most advanced answers, clears finished rows and fills from pending to the top recorded nonce', () => {
    const p = planNonceFills(
      [
        { company: 'a', latest: 10, pending: 11 },
        { company: 'b', latest: 9, pending: 9 }, // a lagging RPC never frees a nonce
      ],
      [7, 8, 11, 13],
    );
    expect(p).toEqual({ ok: true, mined: 10, pending: 11, done: [7, 8], fill: [11, 12, 13] });
  });

  it('fills nothing when every recorded nonce is mined or visibly pending', () => {
    expect(planNonceFills([{ company: 'a', latest: 4, pending: 6 }, { company: 'b', latest: 4, pending: 5 }], [3, 4, 5])).toEqual({
      ok: true,
      mined: 4,
      pending: 6,
      done: [3],
      fill: [],
    });
  });

  it('refuses a gap larger than a takeover fills', () => {
    const p = planNonceFills([{ company: 'a', latest: 0, pending: 0 }, { company: 'b', latest: 0, pending: 0 }], [MAX_TAKEOVER_FILLS]);
    expect(p.ok).toBe(false);
  });
});

describe('reconcileNetwork', () => {
  it('fills each gap nonce in order and reports what came of it', async () => {
    const reservations = memoryNonceReservations();
    await reservations.write(NET.id, KEEPER, 3, 1);
    await reservations.write(NET.id, KEEPER, 6, 1);
    const filled: number[] = [];
    const r = await reconcileNetwork({
      chainId: NET.id,
      address: KEEPER,
      countReaders: [async () => ({ company: 'a', latest: 4, pending: 5 }), async () => ({ company: 'b', latest: 4, pending: 4 })],
      reservations,
      fillNonce: async (n) => {
        filled.push(n);
        return n === 5 ? 'taken' : 'sent';
      },
    });
    expect(filled).toEqual([5, 6]);
    expect(r).toEqual({ ok: true, mined: 4, pending: 5, filled: [{ nonce: 5, outcome: 'taken' }, { nonce: 6, outcome: 'sent' }] });
    // The finished row is gone; the gap rows stay until they age out.
    expect((await reservations.read(NET.id, KEEPER)).map((x) => x.nonce).sort()).toEqual([6]);
  });

  it('refuses when only one RPC answers', async () => {
    const r = await reconcileNetwork({
      chainId: NET.id,
      address: KEEPER,
      countReaders: [async () => ({ company: 'a', latest: 1, pending: 1 }), async () => Promise.reject(new Error('down'))],
      reservations: memoryNonceReservations(),
      fillNonce: async () => 'sent',
    });
    expect(r.ok === false && r.reason).toContain('only 1 provider');
  });

  it('stops at a fill whose outcome is unknown', async () => {
    const reservations = memoryNonceReservations();
    await reservations.write(NET.id, KEEPER, 2, 1);
    const r = await reconcileNetwork({
      chainId: NET.id,
      address: KEEPER,
      countReaders: [async () => ({ company: 'a', latest: 1, pending: 1 }), async () => ({ company: 'b', latest: 1, pending: 1 })],
      reservations,
      fillNonce: async () => {
        throw new Error('timeout');
      },
    });
    expect(r.ok === false && r.reason).toContain('nonce 1 could not be filled');
  });
});

describe('countReadersFor', () => {
  const answering = (down: (host: string) => boolean) =>
    (async (url: RequestInfo | URL, init?: RequestInit) => {
      const host = new URL(String(url instanceof Request ? url.url : url)).hostname;
      const { id, method } = JSON.parse(String(init?.body)) as { id: number; method: string };
      return down(host) ? new Response('', { status: 503 }) : new Response(JSON.stringify({ jsonrpc: '2.0', id, result: method === 'eth_chainId' ? (host.includes('other') ? '0x1' : '0x14a34') : '0x1' }));
    }) as unknown as typeof fetch;
  const read = async (list: string, checks: string[], down: (host: string) => boolean) => {
    resetProviderHealth();
    const readers = countReadersFor(parseProviderList(NET.id, list)!, checks, { fetchFn: answering(down), retryCount: 0 });
    return (await Promise.allSettled(readers.map((r) => r(KEEPER)))).flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []));
  };

  it('asks each provider for itself, so a check RPC that is also a fallback is one voice', async () => {
    const list = 'https://rpc.one.invalid https://rpc.two.invalid';
    // The first is down: the second answers for itself only, twice.
    const answers = await read(list, ['https://rpc.two.invalid/'], (h) => h.includes('one'));
    expect(answers.map((a) => a.company)).toEqual(['two.invalid', 'two.invalid']);
    expect(planNonceFills(answers, []).ok).toBe(false);
    expect(planNonceFills(await read(list, [], () => false), []).ok).toBe(true);
  });

  it('takes no answer from a provider of another network', async () => {
    const own = 'https://rpc.one.invalid';
    expect((await read(own, ['https://rpc.other.invalid/'], () => false)).map((a) => a.company)).toEqual(['one.invalid']);
    expect((await read(`${own} https://rpc.other.invalid`, [], () => false)).map((a) => a.company)).toEqual(['one.invalid']);
  });
});

describe('classifyFillRefusal', () => {
  it('reads a taken or mined nonce as a finished fill, and anything else as unknown', () => {
    expect(classifyFillRefusal(new Error('replacement transaction underpriced'))).toBe('taken');
    expect(classifyFillRefusal(new Error('outer', { cause: new Error('nonce too low') }))).toBe('mined');
    expect(classifyFillRefusal(new Error('request timed out'))).toBeNull();
    expect(classifyFillRefusal(new Error('already known'))).toBe('taken');
  });

  it('does not read a plain underpriced refusal as a taken nonce (Codex #4331 r1)', () => {
    expect(classifyFillRefusal(new Error('transaction underpriced'))).toBeNull();
    expect(classifyFillRefusal(new Error('outer', { cause: new Error('transaction underpriced: tip too low') }))).toBeNull();
  });
});

describe('fillWithCancel', () => {
  const account = privateKeyToAccount(`0x${'22'.repeat(32)}` as Hex);
  function wallet(estimate: bigint | undefined) {
    const asked: Record<string, unknown>[] = [];
    return {
      asked,
      client: {
        account,
        prepareTransactionRequest: async (req: Record<string, unknown>) => {
          asked.push(req);
          return { ...req, gas: estimate, maxFeePerGas: 100n, maxPriorityFeePerGas: 8n };
        },
      } as never,
    };
  }

  it("asks the node for the gas and adds the keeper's margin, never a fixed 21,000 (Codex #4331 r1)", async () => {
    // An Arbitrum-like estimate: a plain transfer plus the L1 data cost.
    const w = wallet(48_000n);
    let signed: Record<string, unknown> | undefined;
    const out = await fillWithCancel(
      w.client,
      42161,
      7,
      async (req) => {
        signed = req as Record<string, unknown>;
        return '0x01' as Hex;
      },
      async () => `0x${'cc'.repeat(32)}` as Hex,
    );
    expect(out).toBe('sent');
    expect(w.asked[0].gas).toBeUndefined();
    expect(signed?.gas).toBe(gasLimitFromEstimate(48_000n));
    expect(signed?.nonce).toBe(7);
    expect(signed?.maxFeePerGas).toBe(126n);
  });

  it('refuses to sign without an estimate', async () => {
    await expect(fillWithCancel(wallet(undefined).client, 1, 0, async () => '0x01' as Hex, async () => '0x01' as Hex)).rejects.toThrow(
      'no gas estimate',
    );
  });
});

describe('runNonceTakeoverStep', () => {
  function step(over: Partial<Parameters<typeof runNonceTakeoverStep>[0]> = {}) {
    const { d1 } = createSqliteD1([DDL]);
    const record = d1TakeoverRecord(d1 as never);
    const calls: number[] = [];
    const alerts: string[] = [];
    const deps = {
      record,
      reservations: memoryNonceReservations(),
      lease: 'keeper',
      acquiredAt: 1000,
      networks: [NET, { id: 1, name: 'Ethereum', providers: parseProviderList(1, 'https://rpc.invalid')! }],
      checkRpcsText: '84532=https://a.example,1=https://b.example',
      keeperBlocked: () => null,
      reconcile: async (n: TakeoverNetwork): Promise<ReconcileResult> => {
        calls.push(n.id);
        return n.id === 1 ? { ok: false, reason: 'only 1 RPC(s) answered' } : { ok: true, mined: 0, pending: 0, filled: [] };
      },
      alert: async (_n: TakeoverNetwork, reason: string) => {
        alerts.push(reason);
      },
      ...over,
    };
    return { deps, record, calls, alerts };
  }

  it('reconciles each network on a new acquisition, and holds the ones not done', async () => {
    const { deps, record, alerts } = step();
    const blocked = await runNonceTakeoverStep(deps);
    expect([...blocked.keys()]).toEqual([1]);
    expect(alerts).toEqual(['only 1 RPC(s) answered']);
    expect([...(await record.pending('keeper', 1000))]).toEqual([1]);
  });

  it('keeps a takeover pending across ticks (and restarts) until it is done', async () => {
    const { deps, calls } = step();
    await runNonceTakeoverStep(deps);
    // The next tick is not an acquisition, but Ethereum is still pending.
    const blocked = await runNonceTakeoverStep(deps);
    expect([...blocked.keys()]).toEqual([1]);
    expect(calls).toEqual([84532, 1, 1]);
  });

  it('opens the acquisition on a later tick when the first open was lost (Codex #4331 r1)', async () => {
    let opens = 0;
    const { deps, record, calls } = step();
    const flaky = {
      ...record,
      open: async (...a: Parameters<typeof record.open>) => {
        opens += 1;
        if (opens === 1) throw new Error('D1 unavailable');
        return record.open(...a);
      },
    };
    // The claim's tick: the open fails, so every network is refused.
    expect((await runNonceTakeoverStep({ ...deps, record: flaky })).size).toBe(2);
    expect(calls).toEqual([]);
    // The next tick (or a restart) opens the rows and reconciles.
    const blocked = await runNonceTakeoverStep({ ...deps, record: flaky });
    expect([...blocked.keys()]).toEqual([1]);
    expect(calls).toEqual([84532, 1]);
  });

  it('never reopens a network already reconciled under the acquisition', async () => {
    const { deps, calls } = step({
      reconcile: async (n: TakeoverNetwork): Promise<ReconcileResult> => {
        calls.push(n.id);
        return { ok: true, mined: 0, pending: 0, filled: [] };
      },
    });
    expect((await runNonceTakeoverStep(deps)).size).toBe(0);
    expect((await runNonceTakeoverStep(deps)).size).toBe(0);
    expect(calls).toEqual([84532, 1]);
  });

  it('holds every pending network while the keeper is not armed, and sends nothing', async () => {
    const { deps, calls } = step({ keeperBlocked: () => 'the keeper is not armed' });
    const blocked = await runNonceTakeoverStep(deps);
    expect(blocked.size).toBe(2);
    expect(calls).toEqual([]);
  });

  it('holds every network when the record cannot be read', async () => {
    const { d1 } = createSqliteD1([]);
    const { deps } = step({ record: d1TakeoverRecord(d1 as never) });
    expect((await runNonceTakeoverStep(deps)).size).toBe(2);
  });
});

describe('the fence refuses a network with a pending takeover', () => {
  it('signs nothing there, before touching the lease', async () => {
    const account = privateKeyToAccount(`0x${'11'.repeat(32)}` as Hex);
    let renewed = 0;
    const fence = {
      renew: async () => {
        renewed += 1;
        return { held: true as const };
      },
      beforeBroadcast: async () => ({ held: true as const }),
      refusal: (id: number) => (id === 84532 ? 'the nonce takeover is not done' : null),
    };
    const request = { ...PREPARED_FEES_84532, to: KEEPER, data: '0x' as Hex, nonce: 0 };
    await expect(runUnderLeaseFence(fence, () => signGuarded(84532, account, request))).rejects.toThrow(SigningRefused);
    expect(renewed).toBe(0);
  });
});

describe('ownReceipt', () => {
  const hash = `0x${'aa'.repeat(32)}` as Hash;
  const receipt = (h: Hash) => ({ transactionHash: h, status: 'success' }) as unknown as TransactionReceipt;

  it("returns the sent transaction's own receipt", async () => {
    const r = await ownReceipt({ waitForTransactionReceipt: async () => receipt(hash) } as never, { hash });
    expect(r.transactionHash).toBe(hash);
  });

  it("refuses a replacement's receipt, however successful", async () => {
    const other = `0x${'bb'.repeat(32)}` as Hash;
    await expect(ownReceipt({ waitForTransactionReceipt: async () => receipt(other) } as never, { hash })).rejects.toThrow(TransactionReplaced);
  });

  it('is the only receipt wait in src/', () => {
    const files: string[] = [];
    const walk = (dir: URL) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) walk(new URL(`${e.name}/`, dir));
        else if (e.name.endsWith('.ts')) files.push(new URL(e.name, dir).pathname);
      }
    };
    walk(new URL('../src/', import.meta.url));
    const offenders = files.filter(
      (f) => !f.endsWith('/ownReceipt.ts') && /\.waitForTransactionReceipt\(/.test(readFileSync(f, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});
