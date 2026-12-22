/**
 * #4783 — the keeper's sender pool: one decider, several gas-only wallets
 * that send its HF liquidations, each loan always on the same wallet.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Address } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { ChainConfig, Env } from '../src/env';
import {
  describeSenderPool,
  MAX_SENDERS,
  resolveSenderPool,
  senderForLoan,
  signingAccounts,
} from '../src/senderPool';
import { buildKeeperContext, liquidationSender } from '../src/keeper';
import { MAX_TAKEOVER_FILLS, reconcileAccounts, type ReconcileResult } from '../src/nonceTakeover';
import { liquidationSubmitCap, PER_WALLET_LIQUIDATIONS_PER_TICK } from '../src/liquidator';
import { SENDER_POOL_ALERT_KEY, senderPoolHealth, type SigningKeyAlertDeps } from '../src/signingKeyAlert';
import { checkChain, criticalKey, lowKey, type FeeBalanceDeps } from '../src/keeperFeeBalance';
import { parseProviderList } from '../src/providers';

// The well-known Anvil test keys: test data only, never a real wallet.
const K0 = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const K1 = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
const K2 = '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a';
const K3 = '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6';
const A0 = privateKeyToAccount(K0).address;
const A1 = privateKeyToAccount(K1).address;
const A2 = privateKeyToAccount(K2).address;
const A3 = privateKeyToAccount(K3).address;

const env = (over: Partial<Env> = {}): Env =>
  ({ KEEPER_ENABLED: 'true', KEEPER_PRIVATE_KEY: K0, ...over }) as unknown as Env;

afterEach(() => vi.restoreAllMocks());

describe('resolveSenderPool', () => {
  it('is off unless the flag is armed, whatever the keys say', () => {
    for (const flag of [undefined, '', 'false', 'True', ' true']) {
      const pool = resolveSenderPool(env({ SENDER_POOL_ENABLED: flag, KEEPER_SENDER_KEYS: `${K1},${K2}` }));
      expect(pool.kind, String(flag)).toBe('off');
    }
  });

  it('is on with the listed wallets, in order', () => {
    const pool = resolveSenderPool(env({ SENDER_POOL_ENABLED: 'true', KEEPER_SENDER_KEYS: ` ${K1} , ${K2},${K3}` }));
    expect(pool.kind).toBe('on');
    expect(pool.kind === 'on' && pool.senders.map((s) => s.address)).toEqual([A1, A2, A3]);
  });

  it('names each problem by position and never by value', () => {
    const cases: [string | undefined, RegExp][] = [
      [undefined, /KEEPER_SENDER_KEYS is unset/],
      ['  ', /KEEPER_SENDER_KEYS is unset/],
      [`${K1},,${K2}`, /entry 2 of 3 is empty/],
      [`${K1},0x1234`, /entry 2 of 2 is malformed/],
      [`${K1},${K0}`, /entry 2 of 2 is the primary keeper key/],
      [`${K1},${K2},${K1}`, /entry 3 of 3 repeats an earlier entry/],
      [Array(MAX_SENDERS + 1).fill(K1).join(','), new RegExp(`lists ${MAX_SENDERS + 1} keys, more than ${MAX_SENDERS}`)],
    ];
    for (const [keys, expected] of cases) {
      const pool = resolveSenderPool(env({ SENDER_POOL_ENABLED: 'true', KEEPER_SENDER_KEYS: keys }));
      expect(pool.kind, String(keys)).toBe('problem');
      const problem = pool.kind === 'problem' ? pool.problem : '';
      expect(problem).toMatch(expected);
      for (const k of [K0, K1, K2, K0.slice(2), K1.slice(2)]) expect(problem).not.toContain(k);
    }
  });

  it('describes the pool by addresses, never by keys', () => {
    const on = describeSenderPool(resolveSenderPool(env({ SENDER_POOL_ENABLED: 'true', KEEPER_SENDER_KEYS: `${K1},${K2}` })));
    expect(on).toContain(A1);
    expect(on).toContain(A2);
    expect(on).not.toContain(K1.slice(2));
    expect(describeSenderPool(resolveSenderPool(env()))).toMatch(/off \(SENDER_POOL_ENABLED unset\)/);
  });
});

describe('senderForLoan', () => {
  const pool = resolveSenderPool(env({ SENDER_POOL_ENABLED: 'true', KEEPER_SENDER_KEYS: `${K1},${K2},${K3}` }));

  it('always gives a loan the same wallet: loan id mod the pool size', () => {
    expect(senderForLoan(pool, 0n)?.address).toBe(A1);
    expect(senderForLoan(pool, 1n)?.address).toBe(A2);
    expect(senderForLoan(pool, 5)?.address).toBe(A3);
    expect(senderForLoan(pool, 300n)?.address).toBe(A1);
    for (let i = 0; i < 20; i += 1) expect(senderForLoan(pool, 1234n)?.address).toBe(senderForLoan(pool, 1234)?.address);
  });

  it('gives none when the pool is off or unusable, so the primary key sends', () => {
    expect(senderForLoan(resolveSenderPool(env()), 7n)).toBeNull();
    expect(senderForLoan(resolveSenderPool(env({ SENDER_POOL_ENABLED: 'true' })), 7n)).toBeNull();
  });

  it('lists every signing account, the primary first', () => {
    const primary = privateKeyToAccount(K0);
    expect(signingAccounts(primary, pool).map((a) => a.address)).toEqual([A0, A1, A2, A3]);
    expect(signingAccounts(primary, resolveSenderPool(env())).map((a) => a.address)).toEqual([A0]);
  });
});

describe('buildKeeperContext with the pool', () => {
  const chain: ChainConfig = { id: 84532, name: 'Base Sepolia', providers: parseProviderList(84532, 'http://127.0.0.1:1')!, diamond: '0x1' };
  const build = (e: Env, loanId?: bigint) =>
    buildKeeperContext(e, chain, {} as never, {
      notAfterMs: Date.now() + 1000,
      sender: loanId === undefined ? undefined : liquidationSender(e, chain.id, loanId),
    })?.wallet.account?.address;
  const armed = env({ SENDER_POOL_ENABLED: 'true', KEEPER_SENDER_KEYS: `${K1},${K2}` });

  it("signs a loan's liquidation with that loan's sender", () => {
    expect(build(armed, 4n)).toBe(A1);
    expect(build(armed, 5n)).toBe(A2);
  });

  it('keeps every other pass, and an off or unusable pool, on the primary key', () => {
    expect(build(armed)).toBe(A0);
    expect(build(env(), 5n)).toBe(A0);
    expect(build(env({ SENDER_POOL_ENABLED: 'true', KEEPER_SENDER_KEYS: '0xbad' }), 5n)).toBe(A0);
  });

  it('sends nothing when the primary key is unusable, pool or not', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(build({ ...armed, KEEPER_PRIVATE_KEY: '0x12' } as Env, 4n)).toBeUndefined();
  });
});

describe('per-wallet run cap', () => {
  it('keeps the per-wallet run cap within what a lease takeover fills', () => {
    expect(PER_WALLET_LIQUIDATIONS_PER_TICK).toBeLessThanOrEqual(MAX_TAKEOVER_FILLS);
  });
});

describe('reconcileAccounts (lease takeover over every signing account)', () => {
  const done = (mined: number): ReconcileResult => ({ ok: true, mined, pending: mined, filled: [] });

  it('reconciles the primary, then each sender; the network is done only when all are', async () => {
    const asked: Address[] = [];
    const r = await reconcileAccounts([A0, A1, A2], async (a) => {
      asked.push(a);
      return done(a === A0 ? 10 : 3);
    });
    expect(asked).toEqual([A0, A1, A2]);
    expect(r).toEqual({ ok: true, mined: 10, pending: 10, filled: [], senders: [
      { address: A1, mined: 3, pending: 3, filled: [] },
      { address: A2, mined: 3, pending: 3, filled: [] },
    ] });
  });

  it("stops at the first account that is not done and names it by address", async () => {
    const asked: Address[] = [];
    const r = await reconcileAccounts([A0, A1, A2], async (a) => {
      asked.push(a);
      return a === A1 ? { ok: false, reason: 'one count reader answered' } : done(1);
    });
    expect(asked).toEqual([A0, A1]);
    expect(r).toEqual({ ok: false, reason: `sender ${A1}: one count reader answered` });
  });

  it("does not reconcile the senders when the primary key's is not done", async () => {
    const asked: Address[] = [];
    const r = await reconcileAccounts([A0, A1], async (a) => {
      asked.push(a);
      return { ok: false, reason: 'x' };
    });
    expect(asked).toEqual([A0]);
    expect(r).toEqual({ ok: false, reason: 'x' });
  });

  it('with no pool it is the primary key alone, unchanged', async () => {
    expect(await reconcileAccounts([A0], async () => done(2))).toEqual(done(2));
  });
});

describe('liquidationSubmitCap', () => {
  it('defaults to 12 and reads a positive whole number', () => {
    expect(liquidationSubmitCap(undefined)).toEqual({ cap: 12 });
    expect(liquidationSubmitCap(' ')).toEqual({ cap: 12 });
    expect(liquidationSubmitCap('40')).toEqual({ cap: 40 });
  });

  it('uses the default for a malformed value and the ceiling above it, saying so', () => {
    for (const bad of ['0', '-3', '2.5', 'ten']) {
      const r = liquidationSubmitCap(bad);
      expect(r.cap, bad).toBe(12);
      expect(r.note).toMatch(/not a positive whole number/);
    }
    const high = liquidationSubmitCap('5000');
    expect(high.cap).toBe(100);
    expect(high.note).toMatch(/above 100/);
  });
});

describe('senderPoolHealth', () => {
  let sent: string[];
  let record: unknown;
  const deps: SigningKeyAlertDeps = {
    send: async (_e, key) => {
      sent.push(key);
      record = {};
      return 'sent';
    },
    prior: async () => record,
    clear: async () => {
      record = null;
    },
  };

  it('alerts when the pool is armed but unusable, and clears once it is fixed', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    sent = [];
    record = null;
    expect(await senderPoolHealth(env({ SENDER_POOL_ENABLED: 'true' }), deps)).toEqual({ kind: 'alerted', outcome: 'sent' });
    expect(sent).toEqual([SENDER_POOL_ALERT_KEY]);
    expect(await senderPoolHealth(env({ SENDER_POOL_ENABLED: 'true', KEEPER_SENDER_KEYS: K1 }), deps)).toEqual({ kind: 'cleared' });
    expect(await senderPoolHealth(env(), deps)).toEqual({ kind: 'ok' });
  });

  it('says nothing while the keeper itself is off', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    sent = [];
    record = null;
    expect(await senderPoolHealth(env({ KEEPER_ENABLED: 'false', SENDER_POOL_ENABLED: 'true' }), deps)).toEqual({ kind: 'ok' });
    expect(sent).toEqual([]);
  });
});

describe('fee balance alert per sender wallet', () => {
  const chain: ChainConfig = { id: 84532, name: 'Base Sepolia', providers: parseProviderList(84532, 'http://base')!, diamond: '0x1' };

  it("keys a sender's alert by its address and names it a sender wallet; the primary's keys are unchanged", async () => {
    const sent: { key: string; text: string }[] = [];
    const deps: FeeBalanceDeps = {
      readBalance: async () => 0n,
      readFeePerGas: async () => 10n ** 9n,
      send: async (_e, key, text) => {
        sent.push({ key, text });
        return 'sent';
      },
      prior: async () => null,
      clear: async () => {},
    };
    await checkChain(env(), chain, A1, deps, 'sender');
    await checkChain(env(), chain, A0, deps);
    expect(sent[0].key).toBe(criticalKey(84532, A1));
    expect(sent[0].key).toBe(`keeper-fee-critical:84532:${A1.toLowerCase()}`);
    expect(sent[0].text).toMatch(/keeper sender wallet/);
    expect(sent[0].text).toContain(A1);
    expect(sent[1].key).toBe('keeper-fee-critical:84532');
    expect(lowKey(84532)).toBe('keeper-fee-low:84532');
  });
});
