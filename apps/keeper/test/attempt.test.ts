/**
 * #4921 — an attempt: one judgement and the send it leads to, on one provider,
 * from the first read to the signature.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWalletClient, encodeFunctionResult, parseAbi, type Hex, type PublicClient, type WalletClient } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { decisionOf, gateOf, openingHead, sendChecked, sendSimulated, withAttempt, type Attemptable } from '../src/attempt';
import { deadlineClient, PastRunDeadline } from '../src/batchRead';
import { READS_PAST_CUTOFF, readsBy } from '../src/closeOut';
import { matchBundleChainIO } from '../src/matchBundle';
import type { KeeperContext } from '../src/keeper';
import { queuedWallet } from '../src/submissionQueue';
import { parseProviderList, readClient, resetProviderHealth, sendSessionOf, sendTransport, setProviderAlertSink } from '../src/providers';

const CHAIN = 84532;
const T0 = 1_800_000_000_000;
const ABI = parseAbi(['function step() returns (bool)', 'function tier() view returns (uint256)']);
const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
const ACCOUNT = privateKeyToAccount(`0x${'11'.repeat(32)}`);
const CALL = { address: DIAMOND, abi: ABI, functionName: 'step', args: [] } as const;
const TIER = { address: DIAMOND, abi: ABI, functionName: 'tier' } as const;
const hex = (n: number): Hex => `0x${n.toString(16)}`;
const word = (n: number): Hex => `0x${n.toString(16).padStart(64, '0')}`;

type At = 'A' | 'B';
type Call = { at: At; method: string; params: unknown[] };
type Answer = { result?: unknown; status?: number; revert?: true } | undefined;

/** Two providers that answer everything a send asks; `over` changes answers. */
function world(over: (c: Call, nth: number) => Answer = () => undefined, heads: Record<At, number> = { A: 100, B: 100 }) {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  const plain = (c: Call): Answer => {
    switch (c.method) {
      case 'eth_blockNumber': return { result: hex(heads[c.at]) };
      case 'eth_getBlockByNumber':
        return { result: { number: hex(heads[c.at]), timestamp: hex(T0 / 1000), baseFeePerGas: hex(7), transactions: [] } };
      case 'eth_chainId': return { result: hex(CHAIN) };
      case 'eth_getTransactionCount': return { result: hex(3) };
      case 'eth_estimateGas': return { result: hex(50_000) };
      case 'eth_maxPriorityFeePerGas': return { result: hex(1) };
      case 'eth_call': return { result: word(1) };
      case 'eth_sendRawTransaction': return { result: `0x${'ab'.repeat(32)}` };
      default: return { result: null };
    }
  };
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const at: At = String(input instanceof Request ? input.url : input).includes('one') ? 'A' : 'B';
    const body = JSON.parse(String(init?.body)) as { id: number; method: string; params?: unknown[] };
    const c: Call = { at, method: body.method, params: body.params ?? [] };
    calls.push(c);
    const key = `${at}:${c.method}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    const a = over(c, counts.get(key)!) ?? plain(c)!;
    const reply = a.revert ? { error: { code: 3, message: 'execution reverted', data: '0x' } } : { result: a.result ?? null };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, ...reply }), {
      status: a.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  const list = parseProviderList(CHAIN, 'https://one.invalid https://two.invalid', 2)!;
  const options = { fetchFn, retryCount: 0 };
  const onto = (client: PublicClient) => ({
    client,
    wallet: createWalletClient({ account: ACCOUNT, transport: sendTransport(list, options, client) }) as WalletClient,
    notAfterMs: T0 + 60_000,
    over: onto as (c: PublicClient) => Attemptable,
  });
  const at = (method: string) => calls.filter((c) => c.method === method).map((c) => c.at);
  return { calls, at, heads, ctx: onto(readClient(list, options)) };
}

const LIMITS = { cutoffMs: T0 + 30_000 };
const DOWN = { status: 503 };

beforeEach(() => {
  resetProviderHealth();
  setProviderAlertSink(() => {});
  vi.spyOn(Date, 'now').mockReturnValue(T0);
});
afterEach(() => vi.restoreAllMocks());

describe('one attempt', () => {
  it('reads, estimates and sends on one provider, with the estimate at the latest block', async () => {
    const w = world();
    await sendSimulated(w.ctx, CALL);
    expect(new Set(w.calls.map((c) => c.at))).toEqual(new Set(['A']));
    expect(w.at('eth_sendRawTransaction')).toEqual(['A']);
    const estimate = w.calls.find((c) => c.method === 'eth_estimateGas')!;
    expect(estimate.params[1]).toBe('latest');
    // The simulation was pinned; the fees and the nonce are not.
    expect(w.calls.find((c) => c.method === 'eth_call')!.params[1]).toBe(hex(100));
    expect(w.calls.find((c) => c.method === 'eth_getTransactionCount')!.params[1]).toBe('pending');
    expect(w.calls.some((c) => c.method === 'eth_fillTransaction')).toBe(false);
  });

  it('is made again once, from its first read, when the estimate meets a fault', async () => {
    const w = world((c) => (c.at === 'A' && c.method === 'eth_estimateGas' ? DOWN : undefined));
    const out = await sendSimulated(w.ctx, CALL);
    expect(out.at).toBe('sent');
    expect(w.at('eth_call')).toEqual(['A', 'B']);
    expect(w.at('eth_sendRawTransaction')).toEqual(['B']);
  });

  it('is made again though its body swallowed the fault, and the first answer is dropped', async () => {
    const w = world((c) => (c.at === 'A' && c.method === 'eth_call' ? DOWN : undefined));
    const seen: unknown[] = [];
    const out = await withAttempt(w.ctx, LIMITS, async (on) => {
      const tier = await on.client.readContract(TIER).catch(() => null);
      seen.push(tier);
      return tier;
    });
    expect(seen).toEqual([null, 1n]);
    expect(out).toBe(1n);
  });

  it('sends nothing on a spent attempt, whatever its body goes on to try', async () => {
    const w = world((c) => (c.method === 'eth_call' ? DOWN : undefined));
    const tries: unknown[] = [];
    await withAttempt(w.ctx, LIMITS, async (on) => {
      await on.client.readContract(TIER).catch(() => null);
      expect(sendSessionOf(on.client).over()).toBe(true);
      tries.push(await sendChecked(on as never, CALL).catch(() => 'refused'));
    });
    expect(tries).toEqual(['refused', 'refused']);
    expect(w.at('eth_sendRawTransaction')).toEqual([]);
  });

  it('a fault in one call\'s estimate never leads to the attempt\'s next call', async () => {
    const w = world((c) => (c.at === 'A' && c.method === 'eth_estimateGas' ? DOWN : undefined));
    const full = { ...CALL, functionName: 'tier' };
    const sent: string[] = [];
    await withAttempt(w.ctx, LIMITS, async (on) => {
      try {
        await sendChecked(on as never, CALL);
        sent.push('split');
      } catch {
        await sendChecked(on as never, full).then(() => sent.push('full'));
      }
    });
    expect(sent).toEqual(['split']);
    expect(w.at('eth_sendRawTransaction')).toEqual(['B']);
  });

  it('is made at most twice, and says the second fault', async () => {
    const w = world((c) => (c.method === 'eth_estimateGas' ? DOWN : undefined));
    await expect(sendChecked(w.ctx, CALL)).rejects.toThrow();
    expect(w.at('eth_estimateGas')).toEqual(['A', 'B']);
  });

  it('is not made again past the cutoff', async () => {
    const w = world((c) => (c.at === 'A' && c.method === 'eth_estimateGas' ? DOWN : undefined));
    await expect(sendChecked({ ...w.ctx, notAfterMs: T0 }, CALL)).rejects.toThrow();
    expect(new Set(w.calls.map((c) => c.at))).toEqual(new Set(['A']));
  });

  it('is not made again when the contract refused: that is an answer', async () => {
    const w = world((c) => (c.method === 'eth_estimateGas' ? { revert: true } : undefined));
    await expect(sendChecked(w.ctx, CALL)).rejects.toThrow(/reverted/);
    expect(w.at('eth_estimateGas')).toEqual(['A']);
  });

  it('keeps the time bound of the client it was opened from', async () => {
    const w = world();
    const bounded = { ...w.ctx, client: deadlineClient(w.ctx.client, T0) };
    await expect(withAttempt(bounded, LIMITS, (on) => on.client.readContract(TIER))).rejects.toBeInstanceOf(PastRunDeadline);
  });

  it('refuses a nonce the caller chose, which the attempt could not know was signed', async () => {
    const w = world();
    const send = (on: Attemptable) =>
      queuedWallet(on.wallet, CHAIN, T0 + 60_000).sendTransaction({ account: ACCOUNT, chain: null, to: DIAMOND, nonce: 3 } as never);
    await expect(withAttempt(w.ctx, LIMITS, send)).rejects.toThrow(/takes its nonce from the submission slot/);
    expect(w.at('eth_sendRawTransaction')).toEqual([]);
  });

  it('one inside another is the same attempt', async () => {
    const w = world((c) => (c.at === 'A' && c.method === 'eth_estimateGas' ? DOWN : undefined));
    let outer = 0;
    await withAttempt(w.ctx, LIMITS, async (on) => {
      outer += 1;
      await sendChecked(on as never, CALL);
    });
    expect(outer).toBe(2);
    expect(w.at('eth_estimateGas')).toEqual(['A', 'B']);
  });
});

describe('the final gate', () => {
  it('reads at one block, after what the attempt saw move', async () => {
    const w = world();
    await withAttempt(w.ctx, LIMITS, async (on) => {
      await openingHead(on.client);
      await on.client.readContract(TIER);
      w.heads.A = 105;
      const gate = gateOf(on.client);
      await gate.readContract(TIER);
      w.heads.A = 110;
      await gate.readContract(TIER);
    });
    expect(w.calls.filter((c) => c.method === 'eth_call').map((c) => c.params[1])).toEqual(['latest', hex(105), hex(105)]);
  });

  it('ends the attempt when its provider answers below the opening head twice', async () => {
    const w = world((c, nth) =>
      c.at === 'A' && c.method === 'eth_getBlockByNumber'
        ? { result: { number: hex(nth === 1 ? 99 : 98), timestamp: hex(T0 / 1000), transactions: [] } }
        : undefined,
    );
    const out = await withAttempt(w.ctx, LIMITS, async (on) => {
      await openingHead(on.client);
      const tier = await gateOf(on.client).readContract(TIER);
      return { tier };
    });
    expect(out).toEqual({ tier: 1n });
    expect(w.at('eth_getBlockByNumber')).toEqual(['A', 'A', 'B']);
    expect(w.at('eth_call')).toEqual(['B']);
  });

  it('needs an attempt that read its opening head', async () => {
    const w = world();
    await expect(withAttempt(w.ctx, LIMITS, async (on) => gateOf(on.client))).rejects.toThrow(/opening head/);
  });
});

describe('the opening head', () => {
  it('is bounded by the read cutoff: a hung provider ends the attempt with nothing sent', async () => {
    vi.restoreAllMocks();
    const w = world();
    const hung = { ...w.ctx.client, getBlockNumber: () => new Promise<bigint>(() => {}) } as PublicClient;
    const cutoff = Date.now() + 50;
    const judge = vi.fn();
    const out = await withAttempt(w.ctx, { cutoffMs: cutoff }, (on) =>
      readsBy(cutoff, { ...hung, transport: on.client.transport } as PublicClient, judge),
    );
    expect(out).toEqual({ kind: 'skipped', reason: READS_PAST_CUTOFF });
    expect(judge).not.toHaveBeenCalled();
    expect(w.at('eth_sendRawTransaction')).toEqual([]);
  });

  it('is read by an attempt inside another one too, and by nothing outside one', async () => {
    const w = world();
    const reads = (c: PublicClient) => readsBy(T0 + 30_000, c, async () => ({ kind: 'send' as const }));
    await withAttempt(w.ctx, LIMITS, (on) => withAttempt(on, LIMITS, (inner) => reads(inner.client)));
    expect(w.at('eth_blockNumber')).toEqual(['A']);
    await reads(w.ctx.client);
    expect(w.at('eth_blockNumber')).toEqual(['A']);
  });
});

describe('a simulated send', () => {
  it('sends nothing when the result is not worth it', async () => {
    const w = world();
    const out = await sendSimulated(w.ctx, CALL, { worth: (r) => r === false });
    expect(out).toEqual({ at: 'idle', result: true });
    expect(w.at('eth_estimateGas')).toEqual([]);
  });

  it('says a refusal as one, without a second try', async () => {
    const w = world((c) => (c.method === 'eth_call' ? { revert: true } : undefined));
    expect((await sendSimulated(w.ctx, CALL)).at).toBe('simulation');
    expect(w.at('eth_call')).toEqual(['A']);
  });
});

describe('a client the builder did not make', () => {
  it('runs once, as it is', async () => {
    const client = { getBlockNumber: async () => 1n } as unknown as PublicClient;
    let runs = 0;
    await expect(
      withAttempt({ client, wallet: {} as WalletClient }, LIMITS, async (on) => {
        runs += 1;
        expect(gateOf(on.client)).toBe(client);
        expect(decisionOf(on.client)).toBe(client);
        throw new Error('no');
      }),
    ).rejects.toThrow('no');
    expect(runs).toBe(1);
  });
});

describe('a bundled match', () => {
  it('is judged and sent again from its final simulation, on the next provider, when its first meets a fault', async () => {
    const landed = encodeFunctionResult({
      abi: parseAbi(['function multicall((bytes callData, bool allowFailure)[] calls) returns ((bool success, bytes returnData)[])']),
      functionName: 'multicall',
      result: [{ success: true, returnData: '0x' }],
    });
    const w = world((c) => {
      if (c.method === 'eth_estimateGas' && c.at === 'A') return DOWN;
      return c.method === 'eth_call' ? { result: landed } : undefined;
    });
    const ctx = { ...w.ctx, chainId: CHAIN, diamond: DIAMOND } as unknown as KeeperContext;
    const io = matchBundleChainIO(ctx, { maxItems: 5, gasCap: 15_600_000n });
    // Sent, and its receipt never came: uncertain, never sent a second time.
    expect(await io.send([{ lenderId: 1n, borrowerId: 2n }], T0 + 50)).toEqual(['uncertain']);
    expect(w.at('eth_sendRawTransaction')).toEqual(['B']);
    expect(w.at('eth_call').filter((at) => at === 'B').length).toBeGreaterThan(0);
  });
});

describe('every send', () => {
  it('goes through an attempt, or is named here with its reason', () => {
    const own = new Set([
      'submissionQueue.ts', // the wallet every send ends in
      'dailyOracleSnapshot.ts', // nothing is read before it
    ]);
    const src = new URL('../src/', import.meta.url);
    const outside = readdirSync(src)
      .filter((f) => f.endsWith('.ts') && !own.has(f))
      .filter((f) => {
        const code = readFileSync(new URL(f, src), 'utf8');
        return /\.writeContract\(\{/.test(code) && !/withAttempt\(/.test(code);
      });
    expect(outside).toEqual([]);
  });
});
