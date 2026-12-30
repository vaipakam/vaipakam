/**
 * The events a protected account's own vault emits (VLT-600, VLT-602,
 * VLT-641, VLT-420; keeper #3797 / #4028): read by topic with no address
 * filter, decoded against the vault protection ABI, and kept only when the
 * emitter is the vault the factory recorded for the account, before the log.
 */
import { describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, getAbiItem, type Abi } from 'viem';
import { VAULT_PROTECT_EVENTS_ABI } from '@vaipakam/lib/protectedAccountView';
import {
  VAULT_EVENTS,
  VAULT_EVENT_REFUSED_KIND,
  VAULT_EVENT_REJECTED_KIND,
  recordVaultScanState,
  scanVaultEventLogs,
} from '../src/vaultEventScan';
import {
  USER_VAULT_SEED_CURSOR_KIND,
  USER_VAULT_SEED_PAGE,
  USER_VAULT_SEED_PROGRESS_KIND,
  checkVaultEmitters,
  readUserVaults,
  recordUserVaults,
  seedUserVaults,
} from '../src/userVaults';
import { readVaultEventScanHealth } from '../src/healthRoutes';
import { readFileSync, readdirSync } from 'node:fs';
import { createSqliteD1 } from './helpers/sqliteD1';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const ROLE = getAbiItem({ abi: VAULT_PROTECT_EVENTS_ABI, name: 'ProtectionRoleChanged' })!;
const LOCKED = getAbiItem({ abi: VAULT_PROTECT_EVENTS_ABI, name: 'VaultLocked' })!;
const ALICE = '0x00000000000000000000000000000000000a11ce';
const BOB = '0x0000000000000000000000000000000000000b0b';
const ALICE_VAULT = '0x00000000000000000000000000000000000aa001';
const FAKE = '0x00000000000000000000000000000000000fa4e0';
const NEW = '0x0000000000000000000000000000000000000ee1';
const ZERO = '0x0000000000000000000000000000000000000000';

function roleLog(emitter: string, account: string, role: number, oldAddr: string, newAddr: string, logIndex: number, blockNumber = 10n) {
  const topics = encodeEventTopics({ abi: [ROLE] as Abi, eventName: 'ProtectionRoleChanged', args: { account, role } } as never);
  const data = encodeAbiParameters([{ type: 'address' }, { type: 'address' }], [oldAddr as `0x${string}`, newAddr as `0x${string}`]);
  return { address: emitter, topics, data, blockNumber, transactionHash: `0x${'ab'.repeat(32)}`, logIndex };
}

function lockedLog(emitter: string, account: string, by: string, logIndex: number, blockNumber = 10n) {
  const topics = encodeEventTopics({ abi: [LOCKED] as Abi, eventName: 'VaultLocked', args: { account, by } } as never);
  return { address: emitter, topics, data: '0x', blockNumber, transactionHash: `0x${'cd'.repeat(32)}`, logIndex };
}

function client(logs: unknown[] | Error) {
  return {
    getLogs: vi.fn(async (q: Record<string, unknown>) => {
      if (logs instanceof Error) throw logs;
      expect(q.address).toBeUndefined();
      expect(q.events).toBe(VAULT_EVENTS);
      return logs;
    }),
  };
}

describe('scanVaultEventLogs', () => {
  it('reads every vault event by topic, with no address, and decodes each with its emitter and account', async () => {
    expect(VAULT_EVENTS.length).toBe(47);
    const c = client([
      roleLog(ALICE_VAULT, ALICE, 1, ZERO, NEW, 0),
      lockedLog(FAKE, BOB, BOB, 1),
      { ...roleLog(ALICE_VAULT, ALICE, 1, ZERO, NEW, 2), data: '0x' }, // malformed: dropped
    ]);
    const out = await scanVaultEventLogs(c as never, 84532, 1n, 20n);
    expect(out.refused).toBe(false);
    expect(out.logs.map((l) => [l.eventName, l.account, l.emitter, l.logIndex])).toEqual([
      ['ProtectionRoleChanged', ALICE, ALICE_VAULT, 0],
      ['VaultLocked', BOB, FAKE, 1],
    ]);
    expect(out.logs[0].args.role).toBe(1);
  });

  it('a node that refuses the address-less read is reported, and nothing is returned', async () => {
    const out = await scanVaultEventLogs(client(new Error('address required')) as never, 84532, 1n, 20n);
    expect(out).toEqual({ logs: [], refused: true });
  });
});

describe('the emitter check against the factory record', () => {
  const at = (account: string, emitter: string, blockNumber: bigint, logIndex: number) => ({ account, emitter, blockNumber, logIndex });

  it("keeps a log only when its emitter is the account's recorded vault, created earlier in the chain", async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    await recordUserVaults(h.d1 as never, 84532, [
      { eventName: 'UserVaultCreated', args: { user: ALICE.toUpperCase().replace('0X', '0x'), proxy: ALICE_VAULT }, blockNumber: 10n, logIndex: 3 },
      { eventName: 'OfferCreated', args: { user: BOB, proxy: FAKE }, blockNumber: 10n, logIndex: 4 },
    ]);
    const record = await readUserVaults(h.d1 as never, 84532, [ALICE, BOB, ALICE]);
    expect([...record.keys()]).toEqual([ALICE]);
    const logs = [
      at(ALICE, ALICE_VAULT, 10n, 5), // after the creation, same block: kept
      at(ALICE, ALICE_VAULT, 10n, 2), // before the creation: rejected
      at(ALICE, FAKE, 11n, 0), // someone else's contract, same topics: rejected
      at(BOB, FAKE, 11n, 1), // an account with no recorded vault: rejected
      at(ALICE, ALICE_VAULT, 12n, 0), // kept
    ];
    const out = checkVaultEmitters(logs, record);
    expect(out.kept.map((l) => [l.blockNumber, l.logIndex])).toEqual([
      [10n, 5],
      [12n, 0],
    ]);
    expect(out.rejected).toBe(3);
  });

  it("the first record of an account stands; a replayed or later row changes nothing", async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    await recordUserVaults(h.d1 as never, 1, [{ eventName: 'UserVaultCreated', args: { user: ALICE, proxy: ALICE_VAULT }, blockNumber: 5n, logIndex: 0 }]);
    await recordUserVaults(h.d1 as never, 1, [{ eventName: 'UserVaultCreated', args: { user: ALICE, proxy: FAKE }, blockNumber: 9n, logIndex: 0 }]);
    const record = await readUserVaults(h.d1 as never, 1, [ALICE]);
    expect(record.get(ALICE)).toEqual({ account: ALICE, vault: ALICE_VAULT, blockNumber: 5, logIndex: 0 });
  });
});

describe('the record seeded from history', () => {
  const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
  function history(h: ReturnType<typeof createSqliteD1>, rows: Array<[block: number, log: number, n: number]>) {
    const act = h.db.prepare(
      `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, args_json, block_at)
       VALUES (1, ?, ?, ?, 'UserVaultCreated', ?, 0)`,
    );
    for (const [block, log, n] of rows) act.run(block, log, `0x${block.toString(16)}${log}`, JSON.stringify({ user: addr(n), proxy: addr(n + 0x10000) }));
  }
  const marks = (h: ReturnType<typeof createSqliteD1>) =>
    h.db.prepare('SELECT kind, last_block FROM indexer_cursor WHERE chain_id = 1 ORDER BY kind').all();

  it('replays every UserVaultCreated up to the cursor, then marks the chain seeded', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    history(h, [[5, 0, 1], [7, 1, 2], [900, 0, 3]]);
    expect(await seedUserVaults(h.d1 as never, 1, 100, 1_000)).toEqual({ state: 'done', replayed: 2 });
    expect(await seedUserVaults(h.d1 as never, 1, 100, 1_000)).toEqual({ state: 'seeded' });
    expect([...(await readUserVaults(h.d1 as never, 1, [addr(1), addr(2), addr(3)])).keys()]).toEqual([addr(1), addr(2)]);
    expect(marks(h)).toEqual([{ kind: USER_VAULT_SEED_CURSOR_KIND, last_block: 100 }]);
  });

  it('a busy history is replayed in whole blocks, one bounded step per call, resuming where it stopped', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    // One page and a bit: the page's last block (10) is not finished by the
    // page, so the first step stops below it.
    const rows: Array<[number, number, number]> = [];
    for (let i = 0; i < USER_VAULT_SEED_PAGE - 1; i++) rows.push([1 + Math.floor(i / 100), i % 100, i + 1]);
    rows.push([10, 0, 9_001], [10, 1, 9_002]);
    history(h, rows);
    const first = await seedUserVaults(h.d1 as never, 1, 50, 1_000);
    expect(first).toEqual({ state: 'progress', replayed: USER_VAULT_SEED_PAGE - 1, through: 5 });
    expect(marks(h)).toEqual([{ kind: USER_VAULT_SEED_PROGRESS_KIND, last_block: 5 }]);
    expect(await seedUserVaults(h.d1 as never, 1, 50, 1_000)).toEqual({ state: 'done', replayed: 2 });
    expect(marks(h)).toEqual([{ kind: USER_VAULT_SEED_CURSOR_KIND, last_block: 50 }]);
    const n = (h.db.prepare('SELECT COUNT(*) AS n FROM user_vaults').get() as { n: number }).n;
    expect(n).toBe(USER_VAULT_SEED_PAGE + 1);
  });
});

describe('the vault-event state on /health/ingest', () => {
  it('states per chain whether the record is seeded, the last rejection and the last refusal', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    expect((await readVaultEventScanHealth(h.d1 as never))?.chains).toEqual([]);
    await recordVaultScanState(h.d1 as never, 84532, { refusedThrough: null, lastRejectedBlock: 500n }, 1_000);
    await recordVaultScanState(h.d1 as never, 84532, { refusedThrough: 600n, lastRejectedBlock: null }, 1_100);
    await recordVaultScanState(h.d1 as never, 97, { refusedThrough: null, lastRejectedBlock: null }, 1_100);
    h.db
      .prepare('INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, ?, ?, ?)')
      .run(97, USER_VAULT_SEED_CURSOR_KIND, 70, 1_100);
    const out = await readVaultEventScanHealth(h.d1 as never);
    expect(out?.chains).toEqual([
      { chainId: 97, recordSeeded: true, lastRejected: null, lastRefused: null, openGaps: null },
      { chainId: 84532, recordSeeded: false, lastRejected: { block: 500, at: 1_000 }, lastRefused: { block: 600, at: 1_100 }, openGaps: null },
    ]);
    // The ranges still to be read: how many, the oldest, and since when.
    const gap = h.db.prepare('INSERT INTO vault_event_gap (chain_id, from_block, to_block, since, healed_at) VALUES (?, ?, ?, ?, ?)');
    gap.run(84532, 700, 800, 1_200, null);
    gap.run(84532, 550, 600, 1_300, null);
    gap.run(84532, 10, 20, 900, 1_000); // read since
    gap.run(5, 1, 2, 1_400, null); // a chain with nothing else recorded
    const gaps = (await readVaultEventScanHealth(h.d1 as never))?.chains.map((c) => [c.chainId, c.openGaps]);
    expect(gaps).toEqual([
      [5, { count: 1, oldest: { fromBlock: 1, toBlock: 2 }, since: 1_400 }],
      [97, null],
      [84532, { count: 2, oldest: { fromBlock: 550, toBlock: 600 }, since: 1_200 }],
    ]);
    // A database before the table: said to be unknown, never "none".
    h.db.exec('DROP TABLE vault_event_gap');
    expect((await readVaultEventScanHealth(h.d1 as never))?.chains[0]).toMatchObject({ chainId: 97, recordSeeded: true, openGaps: 'unknown' });
    expect([VAULT_EVENT_REFUSED_KIND, VAULT_EVENT_REJECTED_KIND]).toEqual(['vault-event-refused', 'vault-event-rejected']);
  });
});
