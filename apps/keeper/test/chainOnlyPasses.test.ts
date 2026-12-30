/**
 * Chain-only mode (#4850): the passes the mode runs, against databases that
 * throw on any use (Security condition 3), and the case-B sale pause.
 *
 * Each allowed pass is run with both databases replaced by a stub that
 * records and throws, against a network that answers like a live one with
 * nothing to do (`helpers/fakeRpc.ts`). It must reach the chain, finish
 * without throwing, and use no database on the way.
 *
 * What this does NOT show: that a pass FINDS work with no database. The fake
 * network has none to find, so a pass that would look its candidates up in a
 * database later passes too (`standingInstructions` does, here). Which passes
 * find their work on chain is settled by reading each one's code, recorded
 * in `allowedPasses.ts`; the excluded ones are named there with the database
 * read that excludes them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { CHAIN_ONLY_PASSES, pausedSales, salePausedReason } from '../src/chainOnly/allowedPasses';
import { chainOnlyRun, chainOnlyWorkerEnv, privateSendHolds, type MinedCount } from '../src/chainOnly/chainOnlyTick';
import { buildRecord } from '../src/chainOnly/record';
import { KEEPER_PASSES } from '../src/passSchedule';
import { fakeRpcFetch } from './helpers/fakeRpc';
import type { WorkerEnv } from '../src/env';

const CHAIN = 84532;
const RPC = 'http://rpc.chain-only.test';

/** A database stub that records every use and throws, like the mode's own. */
function throwingDb(uses: string[]) {
  const fail = (what: string) => {
    uses.push(what);
    throw new Error('chain-only test: database used');
  };
  return {
    prepare: (sql: string) => fail(`prepare ${sql.slice(0, 40)}`),
    batch: () => fail('batch'),
    exec: () => fail('exec'),
    dump: () => fail('dump'),
  };
}

/** Every pass flag and step flag armed, so each pass gets as far as it can. */
function armedEnv(uses: string[]): WorkerEnv {
  const db = throwingDb(uses) as never;
  const flags: Record<string, string> = {};
  for (const k of [
    'KEEPER_ENABLED',
    'GRACE_DEFAULT_ENABLED',
    'GRACE_SETTLE_IN_KIND_ENABLED',
    'PERIODIC_SETTLE_ENABLED',
    'EXIT_RUNNER_ENABLED',
    'AUTO_EXTEND_ENABLED',
    'FALLBACK_END_ENABLED',
    'FALLBACK_FINISH_ENABLED',
    'SEQUENCER_RECORD_ENABLED',
    'RATE_REFERENCE_UPDATE_ENABLED',
    'HELD_RECOMMIT_ENABLED',
  ]) {
    flags[k] = 'true';
  }
  return {
    ...flags,
    KEEPER_RUNNER_ID: 'host:test',
    KEEPER_PRIVATE_KEY: `0x${'a'.repeat(64)}`,
    RPC_BASE_SEPOLIA: RPC,
    DB: db,
    KEEPER_DB: db,
  } as unknown as WorkerEnv;
}

describe('the chain-only pass table', () => {
  it('names only passes the keeper schedules, each with its repeat refusal', () => {
    for (const p of CHAIN_ONLY_PASSES) {
      expect(chainOnlyRun(p.pass), p.pass).not.toBeNull();
      expect(p.repeatRefusal.length, p.pass).toBeGreaterThan(20);
    }
    // The run in the mode is the pass's own body, never a slot it shares.
    expect(chainOnlyRun('fallbackEnd')!.run).not.toBe(KEEPER_PASSES.find((p) => p.name === 'positionUpkeep')!.run);
  });

  it('leaves out the passes whose work starts from a database', () => {
    const names = new Set(CHAIN_ONLY_PASSES.map((p) => p.pass));
    for (const out of ['standingInstructions', 'priceCheckpoint', 'positionUpkeep', 'protocolUpkeep', 'rewardDayClose', 'watcher', 'preGraceWatcher']) {
      expect(names.has(out), out).toBe(false);
      expect(chainOnlyRun(out)).toBeNull();
    }
  });
});

describe('each chain-only pass against throwing databases (Security condition 3)', () => {
  let seen: { rpc: number; other: number };
  beforeEach(() => {
    seen = { rpc: 0, other: 0 };
    vi.spyOn(globalThis, 'fetch').mockImplementation(fakeRpcFetch(RPC, CHAIN, seen));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  it('has a deployment for the test network', () => {
    expect(getDeployment(CHAIN)).toBeTruthy();
  });

  for (const p of CHAIN_ONLY_PASSES) {
    it(`${p.pass} reaches the chain with both databases throwing, uses neither, and does not throw`, { timeout: 60_000 }, async () => {
      const uses: string[] = [];
      const env = chainOnlyWorkerEnv(armedEnv(uses), 'B');
      const { run } = chainOnlyRun(p.pass)!;
      // The minute is chosen so a pass's own minute gate (if any) is open.
      await expect(run(env as never, { scheduledTimeMs: Date.UTC(2026, 11, 21, 0, 0), deadlineMs: Date.now() + 30_000 })).resolves.toBeUndefined();
      expect(seen.rpc, `${p.pass} made no RPC request`).toBeGreaterThan(0);
      expect(uses, `${p.pass} used a database`).toEqual([]);
    });
  }
});

describe('case B: sales and the private nonce window', () => {
  const sale = CHAIN_ONLY_PASSES.find((p) => p.sale)!;
  const nonSale = CHAIN_ONLY_PASSES.find((p) => !p.sale)!;

  it('pauses a sale step on a private-route network with no public fallback, and only there', () => {
    expect(salePausedReason(sale, 1, new Set([1]), new Set())).toMatch(/paused/);
    expect(salePausedReason(sale, 1, new Set([1]), new Set([1]))).toBeNull();
    expect(salePausedReason(sale, 2, new Set([1]), new Set())).toBeNull();
    expect(salePausedReason(nonSale, 1, new Set([1]), new Set())).toBeNull();
    expect(pausedSales([1, 2], new Set([1]), new Set())).toEqual(
      new Map([[1, CHAIN_ONLY_PASSES.filter((p) => p.sale).map((p) => p.pass)]]),
    );
  });

  it('holds a network until the chain mines past a recorded private send, of any age', async () => {
    const account = `0x${'2'.repeat(40)}`;
    const record = buildRecord({
      runnerId: 'host:test',
      build: 'b',
      nowMs: 10_000_000,
      leaseRenewedAt: 9_000_000,
      leaseAcquiredAt: 1,
      schemaOkAt: 9_000_000,
      diamonds: new Map([[CHAIN, `0x${'1'.repeat(40)}`]]),
      privateSends: [{ chainId: CHAIN, account, nonce: 7, sentAtMs: 1 }],
      takeoverPending: [],
    });
    const settled = async (count: MinedCount) => {
      const h = privateSendHolds(record, count);
      await h.settled;
      return h;
    };
    expect((await settled(async () => 7)).reason(CHAIN)).toMatch(/nonce 7\) made before the outage is not mined yet/);
    expect((await settled(async () => 8)).reason(CHAIN)).toBeNull();
    expect((await settled(async () => Promise.reject(new Error('rpc')))).reason(CHAIN)).toMatch(/cannot be read/);
  });

  it('catches every read it starts, even one the verdict never reaches', async () => {
    const first = `0x${'2'.repeat(40)}`;
    const second = `0x${'3'.repeat(40)}`;
    const record = buildRecord({
      runnerId: 'host:test',
      build: 'b',
      nowMs: 10_000_000,
      leaseRenewedAt: 9_000_000,
      leaseAcquiredAt: 1,
      schemaOkAt: 9_000_000,
      diamonds: new Map([[CHAIN, `0x${'1'.repeat(40)}`]]),
      privateSends: [
        { chainId: CHAIN, account: first, nonce: 7, sentAtMs: 1 },
        { chainId: CHAIN, account: second, nonce: 2, sentAtMs: 1 },
      ],
      takeoverPending: [],
    });
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      // The first account is pending (holds the network); the second's read rejects.
      const h = privateSendHolds(record, async (_c, account) => (account === first ? 7 : Promise.reject(new Error('rpc'))));
      await h.settled;
      await new Promise((r) => setTimeout(r, 0));
      expect(h.reason(CHAIN)).toMatch(/nonce 7\) made before the outage is not mined yet/);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('holds only the network whose read has not answered, and never makes the tick wait for it', async () => {
    const account = `0x${'2'.repeat(40)}`;
    const OTHER = CHAIN + 1;
    const FREE = CHAIN + 2;
    const record = buildRecord({
      runnerId: 'host:test',
      build: 'b',
      nowMs: 10_000_000,
      leaseRenewedAt: 9_000_000,
      leaseAcquiredAt: 1,
      schemaOkAt: 9_000_000,
      diamonds: new Map([[CHAIN, `0x${'1'.repeat(40)}`]]),
      privateSends: [
        { chainId: CHAIN, account, nonce: 7, sentAtMs: 1 },
        { chainId: OTHER, account, nonce: 3, sentAtMs: 1 },
      ],
      takeoverPending: [],
    });
    // CHAIN's read never answers; OTHER's answers mined past.
    const h = privateSendHolds(record, (chainId) => (chainId === CHAIN ? new Promise<number>(() => undefined) : Promise.resolve(4)));
    // Returned at once: before any read answers, only the recorded networks are held.
    expect(h.reason(CHAIN)).toMatch(/not read yet/);
    expect(h.reason(OTHER)).toMatch(/not read yet/);
    expect(h.reason(FREE)).toBeNull();
    await Promise.resolve();
    await Promise.resolve();
    expect(h.reason(OTHER)).toBeNull();
    expect(h.reason(CHAIN)).toMatch(/not read yet/);
  });
});
