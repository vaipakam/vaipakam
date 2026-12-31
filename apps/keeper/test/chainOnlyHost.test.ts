/**
 * Chain-only mode (#4850) on the machine: the store, the journal upload, the
 * spend cap's charge before signing, and the host step in front of the tick.
 */
import { STAY_ALERT_INTERVAL_MS } from '../src/chainOnly/controller';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import type { Hex } from 'viem';
import { ChainOnlyStore, JOURNAL_FILE, RECORD_FILE, STAY_FILE } from '../host/chainOnlyStore';
import { createChainOnlyHost, probeDb, PROBE_TIMEOUT_MS, SPEND_FILE } from '../host/chainOnlyHost';
import { createD1HttpDatabase, D1HttpError } from '../host/d1Http';
import { modeEntry, runEntry, sendEntry, uploadJournal } from '../src/chainOnly/journal';
import { buildRecord } from '../src/chainOnly/record';
import { ChainOnlySpend } from '../src/chainOnly/spendCap';
import { setKeeperBuild, type JournaledRun } from '../src/decisionRecord';
import { armSigningGuard, runUnderLeaseFence, signGuarded, SigningRefused } from '../src/signingGuard';
import { getChainConfigs, type WorkerEnv } from '../src/env';
import { configuredDiamonds } from '../src/epochFence';
import { LEASE_TTL_MS } from '../src/runnerLease';
import { createKeeperD1 } from './helpers/schemas';
import { PREPARED_FEES_84532 } from './helpers/preparedFees';

const tempDir = () => mkdtempSync(join(tmpdir(), 'chain-only-'));

describe('the machine store', () => {
  it('writes a file atomically with mode 0600 in a 0700 directory, and reads it back', () => {
    const dir = join(tempDir(), 'state');
    const store = new ChainOnlyStore(dir);
    store.writeJson(RECORD_FILE, { a: 1 });
    expect(store.readJson(RECORD_FILE)).toEqual({ state: 'read', value: { a: 1 } });
    expect(statSync(join(dir, RECORD_FILE)).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    // No temporary file is left beside it.
    expect(readdirSync(dir)).toEqual([RECORD_FILE]);
  });

  it('tells a missing file from an unreadable one', () => {
    const store = new ChainOnlyStore(tempDir());
    expect(store.readJson(STAY_FILE)).toEqual({ state: 'absent' });
    writeFileSync(join(store.dir, STAY_FILE), '{not json');
    expect(store.readJson(STAY_FILE).state).toBe('unreadable');
  });

  it('appends journal lines, reports a torn one, and archives the journal', () => {
    const store = new ChainOnlyStore(tempDir());
    store.appendJournal({ x: 1 });
    writeFileSync(join(store.dir, JOURNAL_FILE), `${readFileSync(join(store.dir, JOURNAL_FILE), 'utf8')}{"torn`);
    expect(store.readJournal()).toEqual([{ ok: true, entry: { x: 1 } }, { ok: false, line: 2 }]);
    store.archiveJournal(123);
    expect(store.readJournal()).toEqual([]);
    expect(readdirSync(store.dir)).toContain('journal.123.ndjson');
  });
});

const run = (over: Partial<JournaledRun> = {}): JournaledRun => ({
  pass: 'graceDefault',
  chains: [84532],
  build: 'b1',
  startedAt: 1_000,
  endedAt: 2_000,
  ended: 'done',
  failure: null,
  sends: [
    {
      chainId: 84532,
      diamond: `0x${'11'.repeat(20)}`,
      step: 'triggerDefault',
      subject: 'loan 7',
      attributed: true,
      selector: '0x12345678',
      tx: `0x${'ab'.repeat(32)}`,
      answered: true,
      at: 1_500,
    },
  ],
  decisions: [],
  ...over,
});

describe('the journal upload', () => {
  it('inserts each entry and send once, however many times it is uploaded', async () => {
    const keeper = createKeeperD1();
    const entries = [modeEntry('B', 'host:a', 'b1', 'Keeper chain-only mode (case B) started.', 900), runEntry('B', 'host:a', run(), 2_100)];
    await uploadJournal(keeper.d1 as never, entries, 3_000);
    await uploadJournal(keeper.d1 as never, entries, 4_000);
    const journal = keeper.db.prepare('SELECT entry_id, kind, mode_case, uploaded_at FROM keeper_chain_only_journal ORDER BY entry_id').all();
    expect(journal.map((r) => (r as { kind: string }).kind).sort()).toEqual(['mode', 'run', 'send']);
    expect(journal.every((r) => (r as { uploaded_at: number }).uploaded_at === 3_000)).toBe(true);
    const sends = keeper.db.prepare('SELECT pass, tx FROM keeper_send').all() as { pass: string; tx: string }[];
    expect(sends).toEqual([{ pass: 'graceDefault (chain-only)', tx: `0x${'ab'.repeat(32)}` }]);
  });
});

describe('a send journaled before its run', () => {
  it('uploads a send whose pass never finished, and stores it once when its run follows', async () => {
    const keeper = createKeeperD1();
    const r = run();
    const early = sendEntry('B', 'host:a', 'b1', r.pass, r.sends[0]!);
    await uploadJournal(keeper.d1 as never, [early], 3_000);
    expect((keeper.db.prepare('SELECT pass, tx FROM keeper_send').all() as unknown[]).length).toBe(1);
    await uploadJournal(keeper.d1 as never, [early, runEntry('B', 'host:a', r, 2_100)], 4_000);
    const kinds = keeper.db.prepare('SELECT kind FROM keeper_chain_only_journal').all() as { kind: string }[];
    expect(kinds.map((k) => k.kind).sort()).toEqual(['run', 'send']);
    expect(keeper.db.prepare('SELECT pass, tx FROM keeper_send').all()).toEqual([{ pass: 'graceDefault (chain-only)', tx: `0x${'ab'.repeat(32)}` }]);
  });
});

describe('the spend cap before signing', () => {
  const account = privateKeyToAccount(`0x${'11'.repeat(32)}` as Hex);
  const REQUEST = { ...PREPARED_FEES_84532, to: `0x${'22'.repeat(20)}` as Hex, data: '0x' as Hex, nonce: 0 };
  const fence = (charge: () => string | null) => ({
    renew: async () => ({ held: true as const }),
    beforeBroadcast: async () => ({ held: true as const }),
    charge,
  });
  beforeEach(() => armSigningGuard({}, null));

  it('signs nothing when the charge is refused, and signs when it is not', async () => {
    await expect(runUnderLeaseFence(fence(() => 'the chain-only hourly spend cap is reached'), () => signGuarded(84532, account, REQUEST))).rejects.toThrow(SigningRefused);
    const signed = await runUnderLeaseFence(fence(() => null), () => signGuarded(84532, account, REQUEST));
    expect(signed.startsWith('0x')).toBe(true);
  });

  it('keeps the spend on disk after each charge, and restores it', () => {
    const snaps: unknown[] = [];
    const spend = new ChainOnlySpend(2, 3, (s) => snaps.push(s));
    expect(spend.charge(84532, 10n, 10n, 1)).toBeNull();
    const restored = ChainOnlySpend.restore(snaps.at(-1), 2, 3)!;
    expect(restored.spent(84532)).toBe(10n);
    expect(restored.charge(84532, 10n, 10n, 2)).toBeNull();
    expect(restored.charge(84532, 10n, 10n, 3)).toMatch(/hourly spend cap/);
    expect(ChainOnlySpend.restore([{ chainId: 1, total: 'x', charges: [] }], 2, 3)).toBeNull();
  });
});

describe('probing a database', () => {
  it('reads no answer and a 5xx as an outage, anything else as a refusal', async () => {
    const throwing = (err: unknown) => ({ prepare: () => ({ first: async () => Promise.reject(err) }) }) as unknown as D1Database;
    expect(await probeDb({ prepare: () => ({ first: async () => ({ 1: 1 }) }) } as unknown as D1Database, 'shared')).toEqual({ kind: 'answered' });
    expect(await probeDb(throwing(new D1HttpError('down', undefined, true)), 'shared')).toEqual({ kind: 'transport' });
    expect(await probeDb(throwing(new D1HttpError('5xx', 503)), 'shared')).toEqual({ kind: 'transport' });
    expect(await probeDb(throwing(new D1HttpError('auth', 403)), 'shared')).toEqual({ kind: 'refused' });
    expect(await probeDb(throwing(new Error('?')), 'shared')).toEqual({ kind: 'refused' });
  });
  it('gives a database that has not answered within the probe window up as no answer, leaving the passes their minute', async () => {
    const silent = { prepare: () => ({ first: () => new Promise(() => undefined) }) } as unknown as D1Database;
    const started = Date.now();
    expect(await probeDb(silent, 'shared', 20)).toEqual({ kind: 'transport' });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(PROBE_TIMEOUT_MS).toBeLessThanOrEqual(5_000);
  });
  it('sees a 403 whose body never arrives as a refusal inside the probe window', async () => {
    const stalled = new ReadableStream({ start() {} });
    const db = createD1HttpDatabase({
      accountId: 'a'.repeat(32),
      databaseId: 'b'.repeat(32),
      apiToken: 't',
      fetchFn: (async () => new Response(stalled, { status: 403 })) as unknown as typeof fetch,
    });
    expect(await probeDb(db, 'shared')).toEqual({ kind: 'refused' });
  });
});

describe('the host step', () => {
  const answering = { prepare: () => ({ first: async () => ({}) }) } as unknown as D1Database;
  const down = { prepare: () => ({ first: async () => Promise.reject(new D1HttpError('down', undefined, true)) }) } as unknown as D1Database;
  const baseEnv = (over: Partial<Record<string, unknown>>): WorkerEnv =>
    ({ KEEPER_RUNNER_ID: 'host:a', RPC_BASE_SEPOLIA: { get: async () => 'http://rpc.test' }, DB: answering, KEEPER_DB: answering, ...over }) as unknown as WorkerEnv;
  let wall: number;
  let mono: number;
  let lines: string[];
  let posts: string[];
  let store: ChainOnlyStore;
  const host = (runChainOnly = vi.fn(async () => ({ ran: ['liquidator'], skipped: [] })) as never) =>
    createChainOnlyHost({
      log: (l) => lines.push(l),
      store,
      post: async (_env, l) => void posts.push(l),
      runChainOnly,
      nowWall: () => wall,
      nowMono: () => mono,
    });
  const writeGoodRecord = (_env: WorkerEnv) => {
    store.writeJson(
      RECORD_FILE,
      buildRecord({
        runnerId: 'host:a',
        build: 'b1',
        nowMs: wall,
        leaseRenewedAt: wall,
        leaseAcquiredAt: 5,
        schemaOkAt: wall,
        diamonds: configuredDiamonds(getChainConfigs({ RPC_BASE_SEPOLIA: 'http://rpc.test' } as never)),
        privateSends: [],
        takeoverPending: [],
      }),
    );
  };

  beforeEach(() => {
    wall = 1_800_000_000_000;
    mono = 1_000;
    lines = [];
    posts = [];
    store = new ChainOnlyStore(tempDir());
    setKeeperBuild('b1');
  });
  afterEach(() => vi.restoreAllMocks());

  it('runs the normal tick untouched while off, with no hook and no probe', async () => {
    const tick = host();
    const normal = vi.fn(async () => undefined);
    const probe = vi.fn();
    await tick(baseEnv({ DB: { prepare: probe }, KEEPER_DB: { prepare: probe } }), 0, () => undefined, normal);
    expect(normal).toHaveBeenCalledWith(undefined, expect.any(Function), expect.any(Function));
    expect(probe).not.toHaveBeenCalled();
  });

  it('armed with both databases answering, runs the normal tick with the record hook', async () => {
    const tick = host();
    const normal = vi.fn(async () => undefined);
    await tick(baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true' }), 0, () => undefined, normal);
    expect(normal.mock.calls[0]?.[0]).toEqual(expect.any(Function));
  });

  it('enters case A at once when only the shared database is down, and alerts', async () => {
    const env = baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true', DB: down });
    writeGoodRecord(env);
    const chainOnly = vi.fn(async () => ({ ran: ['liquidator'], skipped: [] }));
    const tick = host(chainOnly as never);
    const normal = vi.fn(async () => undefined);
    await tick(env, 0, () => undefined, normal);
    expect(normal).not.toHaveBeenCalled();
    expect(chainOnly).toHaveBeenCalledTimes(1);
    expect((chainOnly.mock.calls[0] as unknown[])[3]).toMatchObject({ case: 'A' });
    expect(posts.join('\n')).toMatch(/case A\) started/);
    expect(store.readJson(STAY_FILE).state).toBe('read');
  });

  it('starts the chain-only passes without waiting for an alert Telegram never answers', async () => {
    const env = baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true', DB: down });
    writeGoodRecord(env);
    const chainOnly = vi.fn(async () => ({ ran: ['liquidator'], skipped: [] }));
    const tick = createChainOnlyHost({
      log: (l) => lines.push(l),
      store,
      // A post that never settles: the tick must not wait on it.
      post: (_env, l) => {
        posts.push(l);
        return new Promise<void>(() => undefined);
      },
      runChainOnly: chainOnly as never,
      nowWall: () => wall,
      nowMono: () => mono,
    });
    await tick(env, 0, () => undefined, vi.fn(async () => undefined));
    expect(chainOnly).toHaveBeenCalledTimes(1);
    expect(posts.join('\n')).toMatch(/case A\) started/);
  });

  it('holds with no record, and says why', async () => {
    const chainOnly = vi.fn();
    const tick = host(chainOnly as never);
    await tick(baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true', DB: down }), 0, () => undefined, vi.fn());
    expect(chainOnly).not.toHaveBeenCalled();
    expect(lines.join('\n')).toMatch(/no local record of a good tick/);
  });

  it('enters case B only after a lease term of unbroken keeper-database outages', async () => {
    const env = baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true', KEEPER_DB: down });
    writeGoodRecord(env);
    const chainOnly = vi.fn(async () => ({ ran: [], skipped: [] }));
    const tick = host(chainOnly as never);
    for (let t = 0; t <= LEASE_TTL_MS; t += 60_000) {
      wall += 60_000;
      mono += 60_000;
      await tick(env, 0, () => undefined, vi.fn());
      if (t < LEASE_TTL_MS - 60_000) expect(chainOnly).not.toHaveBeenCalled();
    }
    // The outage was first seen 60 s after the recorded renewal, inside a
    // lease term of it, so once the outage has lasted a full term it enters.
    expect(chainOnly).toHaveBeenCalled();
    expect((chainOnly.mock.calls.at(-1) as unknown[])[3]).toMatchObject({ case: 'B' });
  });

  it('names paused sales with the stay alerts only: at entry and every six hours, not every tick', async () => {
    const env = baseEnv({
      CHAIN_ONLY_MODE_ENABLED: 'true',
      KEEPER_DB: down,
      PRIVATE_TX_RPCS: { get: async () => '84532=https://private.example' },
    });
    writeGoodRecord(env);
    const tick = host(vi.fn(async () => ({ ran: [], skipped: [] })) as never);
    const step = async (ms: number) => {
      wall += ms;
      mono += ms;
      await tick(env, 0, () => undefined, vi.fn());
    };
    for (let t = 0; t <= LEASE_TTL_MS; t += 60_000) await step(60_000);
    const pauseLines = () => posts.filter((l) => /sale steps are paused/.test(l)).length;
    expect(pauseLines()).toBe(1);
    // Well past the ten-minute repeat guard, still inside the six-hour alert.
    for (let i = 0; i < 30; i++) await step(60_000);
    expect(pauseLines()).toBe(1);
    await step(STAY_ALERT_INTERVAL_MS);
    expect(pauseLines()).toBe(2);
  });

  it('uploads the journal before the first normal tick after a stay, and holds while it cannot', async () => {
    const env = baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true', DB: down });
    writeGoodRecord(env);
    const tick = host();
    await tick(env, 0, () => undefined, vi.fn()); // enters case A
    store.appendJournal(runEntry('A', 'host:a', run(), wall));

    // Both answer again, but the upload fails: the normal tick waits.
    const failing = { prepare: () => ({ first: async () => ({}), bind: () => ({ run: async () => Promise.reject(new Error('x')) }) }) } as unknown as D1Database;
    const normal = vi.fn(async () => undefined);
    wall += 60_000;
    await tick(baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true', KEEPER_DB: failing }), 0, () => undefined, normal);
    expect(normal).not.toHaveBeenCalled();
    expect(lines.join('\n')).toMatch(/could not be uploaded yet/);
    expect(posts.join('\n')).toMatch(/ended: both databases answer again/);

    // It uploads: the journal is archived and the normal tick runs.
    const keeper = createKeeperD1();
    const ok = Object.assign(Object.create(null), { prepare: (sql: string) => (sql === 'SELECT 1' ? { first: async () => ({}) } : keeper.d1.prepare(sql)) });
    wall += 60_000;
    await tick(baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true', KEEPER_DB: ok }), 0, () => undefined, normal);
    expect(normal).toHaveBeenCalledTimes(1);
    expect(store.readJournal()).toEqual([]);
    expect(keeper.db.prepare('SELECT COUNT(*) AS n FROM keeper_send').get()).toEqual({ n: 1 });
  });

  it('leaves a stay only once its chain-only passes finish: no upload, no normal tick before', async () => {
    const env = baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true', DB: down });
    writeGoodRecord(env);
    let finish!: () => void;
    const pending = new Promise<void>((r) => (finish = r));
    const chainOnly = vi.fn(async (_e: unknown, _t: unknown, launch: (n: string, r: () => Promise<void>) => void) => {
      launch('periodicSettle', () => pending);
      return { ran: ['periodicSettle'], skipped: [] };
    });
    const tick = host(chainOnly as never);
    const launch = (_n: string, r: () => Promise<void>) => void r();
    await tick(env, 0, launch, vi.fn()); // case A, one pass left running
    store.appendJournal(runEntry('A', 'host:a', run(), wall));

    const keeper = createKeeperD1();
    const ok = Object.assign(Object.create(null), { prepare: (sql: string) => (sql === 'SELECT 1' ? { first: async () => ({}) } : keeper.d1.prepare(sql)) });
    const normal = vi.fn(async () => undefined);
    wall += 60_000;
    await tick(baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true', KEEPER_DB: ok }), 0, launch, normal);
    expect(normal).not.toHaveBeenCalled();
    expect(store.readJournal()).not.toEqual([]);
    expect(lines.join('\n')).toMatch(/still running/);

    finish();
    await pending;
    await new Promise((r) => setTimeout(r, 0));
    wall += 60_000;
    await tick(baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true', KEEPER_DB: ok }), 0, launch, normal);
    expect(normal).toHaveBeenCalledTimes(1);
    expect(store.readJournal()).toEqual([]);
  });

  it('enters chain-only mode only once the normal passes already running finish', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((r) => (finish = r));
    const launch = (_n: string, r: () => Promise<void>) => void r();
    const normal = vi.fn(async (_hook: unknown, _ok: unknown, l: (n: string, r: () => Promise<void>) => void) => {
      l('positionUpkeep', () => pending);
    });
    const chainOnly = vi.fn(async () => ({ ran: [], skipped: [] }));
    const tick = host(chainOnly as never);
    const healthy = baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true' });
    writeGoodRecord(healthy);
    await tick(healthy, 0, launch, normal as never); // a normal tick leaves positionUpkeep running
    expect(normal).toHaveBeenCalledTimes(1);

    wall += 60_000;
    await tick(baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true', DB: down }), 0, launch, normal as never);
    expect(chainOnly).not.toHaveBeenCalled();
    expect(lines.join('\n')).toMatch(/1 normal pass\(es\) are still running; the keeper moves to chain-only case A/);

    finish();
    await pending;
    await new Promise((r) => setTimeout(r, 0));
    wall += 60_000;
    await tick(baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true', DB: down }), 0, launch, normal as never);
    expect(chainOnly).toHaveBeenCalledTimes(1);
  });

  it('fences a pass off for good once its stay ends, even when a later stay of the same case begins', async () => {
    const env = baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true', DB: down });
    writeGoodRecord(env);
    const seen: { stayActive: () => boolean }[] = [];
    const chainOnly = vi.fn(async (_e: unknown, _t: unknown, _l: unknown, deps: { stayActive: () => boolean }) => {
      seen.push(deps);
      return { ran: [], skipped: [] };
    });
    const tick = host(chainOnly as never);
    const launch = () => undefined;
    await tick(env, 0, launch, vi.fn()); // stay 1, case A
    expect(seen[0]!.stayActive()).toBe(true);
    wall += 60_000;
    mono += 60_000;
    await tick(baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true' }), 0, launch, vi.fn()); // the databases answer: stay 1 ends
    expect(seen[0]!.stayActive()).toBe(false);
    wall += 60_000;
    mono += 60_000;
    await tick(env, 0, launch, vi.fn()); // stay 2, case A again
    expect(seen).toHaveLength(2);
    expect(seen[1]!.stayActive()).toBe(true);
    expect(seen[0]!.stayActive()).toBe(false);
  });

  it('holds when the stay spend on disk is malformed, never taking it as zero', async () => {
    const env = baseEnv({ CHAIN_ONLY_MODE_ENABLED: 'true', DB: down });
    writeGoodRecord(env);
    store.writeJson(SPEND_FILE, { not: 'a spend' });
    const chainOnly = vi.fn();
    await host(chainOnly as never)(env, 0, () => undefined, vi.fn());
    expect(chainOnly).not.toHaveBeenCalled();
    expect(lines.join('\n')).toMatch(/never taken as zero/);
  });
});
