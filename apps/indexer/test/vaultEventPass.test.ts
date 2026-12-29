/**
 * The events a protected account's own vault emits, through a whole chain
 * pass (VLT-600, VLT-602, VLT-641, VLT-420; keeper #3797 / #4028 root fix):
 * read by topic, checked against the vault the Diamond's factory recorded for
 * the account, and written to the ledger marked with their emitter. A log
 * from any other contract is counted and never written, and a block carrying
 * a vault event waits until the record is complete below the cursor.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { encodeAbiParameters, encodeEventTopics, getAbiItem, type Abi, type AbiEvent } from 'viem';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { VAULT_PROTECT_EVENTS_ABI } from '@vaipakam/lib/protectedAccountView';
import { createSqliteD1 } from './helpers/sqliteD1';
import { REQUIRED_D1_MIGRATIONS } from '../src/requiredMigrations';
import { RECONCILE_BUDGET_SHARED_TICK, runChainIndexerForChain } from '../src/chainIndexer';
import { createBudget } from '../src/subrequestBudget';
import { USER_VAULT_SEED_PAGE } from '../src/userVaults';
import { readVaultEventScanHealth } from '../src/healthRoutes';
import { GAP_KEEP_HEALED_SEC, GAP_PIECE_BLOCKS, healVaultEventGap, openGapStatements, type GapHealDeps } from '../src/vaultEventGaps';
import type { ChainConfig, Env } from '../src/env';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const migrations = () =>
  readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));
const MIGRATIONS_DDL = `CREATE TABLE d1_migrations(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
)`;

const BASE = 84532;
const bundle = getDeployment(BASE);
if (!bundle) throw new Error('deployments.json carries no Base Sepolia (84532) entry');
const DIAMOND = bundle.diamond.toLowerCase();
const CURSOR = bundle.deployBlock + 5;
const HEAD = CURSOR + 100;
const hex = (n: bigint | number) => `0x${BigInt(n).toString(16)}`;

const ALICE = '0x00000000000000000000000000000000000a11ce';
const ALICE_VAULT = '0x00000000000000000000000000000000000aa001';
const FAKE = '0x00000000000000000000000000000000000fa4e0';
const NEW_MANAGER = '0x0000000000000000000000000000000000000ee1';
const ZERO = '0x0000000000000000000000000000000000000000';

const VAULT_ABI = VAULT_PROTECT_EVENTS_ABI;

interface FixtureLog {
  address: string;
  topics: readonly string[];
  data: string;
  block: number;
  logIndex: number;
}

type TxOf = (l: FixtureLog) => number | null;

function wire(l: FixtureLog, txOf: TxOf = () => null) {
  return {
    address: l.address,
    topics: l.topics,
    data: l.data,
    blockNumber: hex(l.block),
    blockHash: `0x${l.block.toString(16).padStart(64, '0')}`,
    transactionHash: `0x${(txOf(l) ?? l.block * 7 + l.logIndex).toString(16).padStart(64, '0')}`,
    transactionIndex: hex(l.logIndex),
    logIndex: hex(l.logIndex),
    removed: false,
  };
}

function created(block: number, logIndex: number, user: string, proxy: string): FixtureLog {
  const topics = encodeEventTopics({ abi: DIAMOND_ABI_VIEM as Abi, eventName: 'UserVaultCreated', args: { user } } as never);
  return { address: DIAMOND, topics, data: encodeAbiParameters([{ type: 'address' }], [proxy as `0x${string}`]), block, logIndex };
}

function locked(emitter: string, block: number, logIndex: number, account: string): FixtureLog {
  const topics = encodeEventTopics({ abi: VAULT_ABI, eventName: 'VaultLocked', args: { account, by: account } } as never);
  return { address: emitter, topics, data: '0x', block, logIndex };
}

function roleChanged(emitter: string, block: number, logIndex: number, account: string): FixtureLog {
  const event = getAbiItem({ abi: VAULT_ABI, name: 'ProtectionRoleChanged' })!;
  const topics = encodeEventTopics({ abi: [event] as Abi, eventName: 'ProtectionRoleChanged', args: { account, role: 1 } } as never);
  const data = encodeAbiParameters([{ type: 'address' }, { type: 'address' }], [ZERO, NEW_MANAGER]);
  return { address: emitter, topics, data, block, logIndex };
}

/** The two records of one switch-off: the vault's and the platform's. */
function disabled(emitter: string, block: number, logIndex: number, account: string): FixtureLog {
  const event = getAbiItem({ abi: VAULT_ABI, name: 'ProtectionDisabled' })!;
  return eventLog(event as AbiEvent, emitter, block, logIndex, { account });
}
function protectionOff(block: number, logIndex: number, account: string): FixtureLog {
  const event = getAbiItem({ abi: DIAMOND_ABI_VIEM as Abi, name: 'ProtectionApplied' })!;
  return eventLog(event as AbiEvent, DIAMOND, block, logIndex, { account, enabled: false });
}
/** A log of `event`: the named arguments, every other one zero. */
function eventLog(event: AbiEvent, address: string, block: number, logIndex: number, args: Record<string, unknown>): FixtureLog {
  const value = (i: { type: string; name?: string }) =>
    args[i.name!] ?? (i.type === 'address' ? ZERO : i.type === 'bool' ? false : i.type.startsWith('bytes') ? `0x${'00'.repeat(Number(i.type.slice(5)) || 0)}` : /int(8|16|24|32|40|48)$/.test(i.type) ? 0 : 0n);
  const all = Object.fromEntries(event.inputs.map((i) => [i.name!, value(i)]));
  const plain = event.inputs.filter((i) => !i.indexed);
  return {
    address,
    topics: encodeEventTopics({ abi: [event] as Abi, eventName: event.name, args: all } as never) as string[],
    data: encodeAbiParameters(plain, plain.map(value) as never),
    block,
    logIndex,
  };
}

/** The fixture chain: Diamond logs answer the address-filtered read, vault
 *  logs the address-less one (which names the vault events by topic). */
function rpc(diamondLogs: FixtureLog[], vaultLogs: FixtureLog[], blockReads: number[] = [], refusing = false, txOf?: TxOf) {
  const fetchFn = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const req = JSON.parse(String(init?.body)) as { id: number; method: string; params?: unknown[] };
    if (req.method === 'eth_getBlockByNumber' && String(req.params?.[0]).startsWith('0x')) blockReads.push(Number(req.params?.[0]));
    const ok = (result: unknown) =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }), { headers: { 'content-type': 'application/json' } });
    const fail = () =>
      new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'unsupported in this fixture' } }), {
        headers: { 'content-type': 'application/json' },
      });
    if (req.method === 'eth_chainId') return ok(hex(BASE));
    if (req.method === 'eth_blockNumber') return ok(hex(HEAD));
    if (req.method === 'eth_getLogs') {
      const q = (req.params?.[0] ?? {}) as { fromBlock: string; toBlock: string; address?: unknown; topics?: unknown[] };
      const inRange = (l: FixtureLog) => l.block >= Number(q.fromBlock) && l.block <= Number(q.toBlock);
      if (q.address === undefined) {
        // The address-less read names every vault event by topic.
        expect(Array.isArray(q.topics?.[0]) && (q.topics![0] as unknown[]).length).toBe(47);
        if (refusing) return fail();
        return ok(vaultLogs.filter(inRange).map((l) => wire(l, txOf)));
      }
      return ok(diamondLogs.filter(inRange).map((l) => wire(l, txOf)));
    }
    if (req.method === 'eth_getBlockByNumber') {
      const tag = req.params?.[0] as string;
      const number = tag === 'safe' || tag === 'latest' ? hex(HEAD) : tag;
      return ok({
        number,
        // One chain: each block's hash is a function of its number, and its
        // parent's is the previous block's, as the reorg guard (#3411) checks.
        hash: `0x${BigInt(number).toString(16).padStart(64, '0')}`,
        parentHash: `0x${(BigInt(number) - 1n).toString(16).padStart(64, '0')}`,
        timestamp: hex(1_700_000_000 + Number(number)),
        transactions: [],
        logsBloom: `0x${'00'.repeat(256)}`,
        gasLimit: '0x1',
        gasUsed: '0x0',
        baseFeePerGas: '0x1',
        difficulty: '0x0',
        extraData: '0x',
        miner: `0x${'00'.repeat(20)}`,
        nonce: '0x0000000000000000',
        sha3Uncles: `0x${'00'.repeat(32)}`,
        size: '0x1',
        stateRoot: `0x${'00'.repeat(32)}`,
        receiptsRoot: `0x${'00'.repeat(32)}`,
        transactionsRoot: `0x${'00'.repeat(32)}`,
        uncles: [],
      });
    }
    return fail();
  });
  return fetchFn;
}

function chainDb() {
  const h = createSqliteD1([...migrations(), MIGRATIONS_DDL]);
  for (const n of REQUIRED_D1_MIGRATIONS) h.db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run(n);
  h.db
    .prepare(
      'INSERT INTO indexer_deployment (chain_id, diamond, deploy_block, adopted_at, reset_pending, adopted_blind) VALUES (?, ?, ?, ?, 0, 0)',
    )
    .run(BASE, bundle!.diamond, bundle!.deployBlock, 1_000);
  h.db.prepare('INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, ?, ?, ?)').run(BASE, 'diamond', CURSOR, 1);
  return h;
}

const chain = { id: BASE, rpc: 'https://rpc.invalid', diamond: bundle.diamond } as unknown as ChainConfig;

async function pass(
  h: ReturnType<typeof chainDb>,
  diamondLogs: FixtureLog[],
  vaultLogs: FixtureLog[],
  blockReads: number[] = [],
  opts: { refusing?: boolean; txOf?: TxOf; budget?: ReturnType<typeof createBudget> } = {},
) {
  vi.stubGlobal('fetch', rpc(diamondLogs, vaultLogs, blockReads, opts.refusing, opts.txOf));
  // A generous allowance: what is under test is the check, not the budget
  // (a cold pass also pays every seed's first step).
  return runChainIndexerForChain(
    { DB: h.d1 } as unknown as Env,
    chain,
    RECONCILE_BUDGET_SHARED_TICK,
    opts.budget ?? createBudget('test pass', { external: 500, d1Queries: 500 }),
  );
}

const cursorOf = (h: ReturnType<typeof chainDb>) =>
  (h.db.prepare(`SELECT last_block FROM indexer_cursor WHERE chain_id = ? AND kind = 'diamond'`).get(BASE) as { last_block: number }).last_block;

const vaultRows = (h: ReturnType<typeof chainDb>) =>
  h.db
    .prepare(
      `SELECT block_number, log_index, kind, actor, vault_emitter FROM activity_events
        WHERE chain_id = ? AND vault_emitter IS NOT NULL ORDER BY block_number, log_index`,
    )
    .all(BASE);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('vault-emitted events through a chain pass', () => {
  it("writes a log only when the account's recorded vault emitted it, and counts the rest", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = chainDb();
    const A = CURSOR + 10;
    const B = CURSOR + 20;
    await pass(
      h,
      [created(A, 0, ALICE, ALICE_VAULT)],
      [
        locked(ALICE_VAULT, A, 1, ALICE), // after the creation, in its block: kept
        locked(FAKE, B, 0, ALICE), // the same topics from someone else's contract: rejected
        roleChanged(ALICE_VAULT, B, 1, ALICE), // kept, and reaches the inbox
      ],
    );
    expect(cursorOf(h)).toBe(HEAD);
    expect(vaultRows(h)).toEqual([
      { block_number: A, log_index: 1, kind: 'VaultLocked', actor: ALICE, vault_emitter: ALICE_VAULT },
      { block_number: B, log_index: 1, kind: 'ProtectionRoleChanged', actor: ALICE, vault_emitter: ALICE_VAULT },
    ]);
    // A Diamond row carries no emitter.
    expect(
      h.db.prepare(`SELECT vault_emitter FROM activity_events WHERE chain_id = ? AND kind = 'UserVaultCreated'`).get(BASE),
    ).toEqual({ vault_emitter: null });
    // The account is the row's participant.
    expect(
      h.db.prepare('SELECT wallet FROM activity_participants WHERE chain_id = ? AND block_number = ? AND log_index = ?').all(BASE, B, 1),
    ).toEqual([{ wallet: ALICE }]);
    expect(
      h.db.prepare(`SELECT recipient, kind, event_kind FROM notifications WHERE chain_id = ? AND event_kind = 'ProtectionRoleChanged'`).all(BASE),
    ).toEqual([{ recipient: ALICE, kind: 'protection_changed', event_kind: 'ProtectionRoleChanged' }]);
    const health = await readVaultEventScanHealth(h.d1 as never);
    expect(health?.chains[0]).toMatchObject({ chainId: BASE, lastRejected: { block: B }, lastRefused: null });
  });

  it('checks against a vault created before the cursor, through the seed from history', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = chainDb();
    h.db
      .prepare(
        `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, args_json, block_at)
         VALUES (?, ?, 0, '0x01', 'UserVaultCreated', ?, 0)`,
      )
      .run(BASE, CURSOR - 1, JSON.stringify({ user: ALICE, proxy: ALICE_VAULT }));
    await pass(h, [], [locked(ALICE_VAULT, CURSOR + 30, 0, ALICE)]);
    expect(cursorOf(h)).toBe(HEAD);
    expect(vaultRows(h)).toEqual([{ block_number: CURSOR + 30, log_index: 0, kind: 'VaultLocked', actor: ALICE, vault_emitter: ALICE_VAULT }]);
    expect((await readVaultEventScanHealth(h.d1 as never))?.chains[0]).toMatchObject({ recordSeeded: true, lastRejected: null });
  });

  it('holds a vault-event block until the record is complete, never dropping its log', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = chainDb();
    // A history longer than one seed step: the first step does not finish.
    const act = h.db.prepare(
      `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, args_json, block_at)
       VALUES (?, ?, ?, ?, 'UserVaultCreated', ?, 0)`,
    );
    for (let i = 0; i < USER_VAULT_SEED_PAGE + 5; i++) {
      const user = `0x${(i + 1).toString(16).padStart(40, '0')}`;
      act.run(BASE, CURSOR - 10 + Math.floor(i / 100), i % 100, `0x${i.toString(16)}`, JSON.stringify({ user, proxy: user }));
    }
    act.run(BASE, CURSOR, 0, '0xa1', JSON.stringify({ user: ALICE, proxy: ALICE_VAULT }));
    const V = CURSOR + 40;
    const logs = [locked(ALICE_VAULT, V, 0, ALICE)];
    await pass(h, [], logs);
    // Stopped before the vault-event block: nothing of it written.
    expect(cursorOf(h)).toBe(V - 1);
    expect(vaultRows(h)).toEqual([]);
    // The next pass finishes the seed and keeps the log.
    await pass(h, [], logs);
    expect(cursorOf(h)).toBe(HEAD);
    expect(vaultRows(h)).toEqual([{ block_number: V, log_index: 0, kind: 'VaultLocked', actor: ALICE, vault_emitter: ALICE_VAULT }]);
  });

  it('rejects forged logs without reading their blocks, once the record is complete', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = chainDb();
    h.db.prepare("INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, 'user_vaults_seed', ?, 1)").run(BASE, CURSOR);
    h.db.prepare('INSERT INTO user_vaults (chain_id, account, vault, block_number, log_index) VALUES (?, ?, ?, ?, 0)').run(BASE, ALICE, ALICE_VAULT, CURSOR - 1);
    const forged = Array.from({ length: 8 }, (_, i) => locked(FAKE, CURSOR + 50 + i, 0, ALICE));
    const blockReads: number[] = [];
    await pass(h, [], [...forged, locked(ALICE_VAULT, CURSOR + 70, 0, ALICE)], blockReads);
    expect(cursorOf(h)).toBe(HEAD);
    expect(vaultRows(h)).toEqual([{ block_number: CURSOR + 70, log_index: 0, kind: 'VaultLocked', actor: ALICE, vault_emitter: ALICE_VAULT }]);
    // Only the genuine log's block was read; the forged ones cost nothing per block.
    expect(blockReads.filter((b) => b > CURSOR && b < HEAD)).toEqual([CURSOR + 70]);
    expect((await readVaultEventScanHealth(h.d1 as never))?.chains[0]).toMatchObject({ lastRejected: { block: CURSOR + 57 } });
  });
});

describe('a range whose vault events the provider refused', () => {
  const quiet = () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  };
  const A = CURSOR + 10;
  const B = CURSOR + 20;
  const platform = [created(A, 0, ALICE, ALICE_VAULT)];
  const vault = [
    locked(ALICE_VAULT, A, 1, ALICE),
    locked(FAKE, B, 0, ALICE), // someone else's contract: rejected on the later read too
    roleChanged(ALICE_VAULT, B, 1, ALICE),
  ];
  const healed = [
    { block_number: A, log_index: 1, kind: 'VaultLocked', actor: ALICE, vault_emitter: ALICE_VAULT },
    { block_number: B, log_index: 1, kind: 'ProtectionRoleChanged', actor: ALICE, vault_emitter: ALICE_VAULT },
  ];

  const gaps = (h: ReturnType<typeof chainDb>) =>
    h.db.prepare('SELECT from_block, to_block, attempts, healed_at IS NOT NULL AS healed, rows_added FROM vault_event_gap ORDER BY id').all();
  /** A pass at `at` seconds after the first one. */
  const START = Math.floor(Date.UTC(2026, 11, 1) / 1000);
  const passAt = async (h: ReturnType<typeof chainDb>, at: number, ...rest: Parameters<typeof pass> extends [unknown, ...infer R] ? R : never) => {
    vi.useFakeTimers({ toFake: ['Date'], now: (START + at) * 1000 });
    try {
      return await pass(h, ...rest);
    } finally {
      vi.useRealTimers();
    }
  };
  const openGaps = async (h: ReturnType<typeof chainDb>) => (await readVaultEventScanHealth(h.d1 as never))?.chains[0]?.openGaps;

  it('is read again once the provider answers, with every row there once', async () => {
    quiet();
    const h = chainDb();
    await passAt(h, 0, platform, vault, [], { refusing: true });
    // The platform's own events were stored and the cursor moved on.
    expect(cursorOf(h)).toBe(HEAD);
    expect(h.db.prepare(`SELECT COUNT(*) AS n FROM activity_events WHERE chain_id = ? AND kind = 'UserVaultCreated'`).get(BASE)).toEqual({ n: 1 });
    expect(vaultRows(h)).toEqual([]);
    // The range is written down, and stated as still to be read.
    expect(gaps(h)).toEqual([{ from_block: CURSOR + 1, to_block: HEAD, attempts: 0, healed: 0, rows_added: 0 }]);
    expect(await openGaps(h)).toEqual({ count: 1, oldest: { fromBlock: CURSOR + 1, toBlock: HEAD }, since: START });
    const late = await passAt(h, 61, platform, vault);
    expect(vaultRows(h)).toEqual(healed);
    expect(late).toMatchObject({ activityEvents: 2, calendarNotifications: 2, hints: { truncated: true } });
    // The participant rows too, and the range as read, with what it held.
    expect(h.db.prepare('SELECT wallet FROM activity_participants WHERE block_number = ? AND log_index = 1').all(B)).toEqual([{ wallet: ALICE }]);
    expect(gaps(h)).toEqual([{ from_block: CURSOR + 1, to_block: HEAD, attempts: 0, healed: 1, rows_added: 2 }]);
    expect(await openGaps(h)).toBeNull();
    await passAt(h, 200, platform, vault);
    expect(vaultRows(h)).toEqual(healed);
    expect(cursorOf(h)).toBe(HEAD);
  });

  it("puts a late step in the inbox once, unread, with the event's own time", async () => {
    quiet();
    const h = chainDb();
    await passAt(h, 0, platform, vault, [], { refusing: true });
    await passAt(h, 61, platform, vault);
    const inbox = () =>
      h.db
        .prepare(`SELECT recipient, event_kind, block_number, log_index, created_at FROM notifications WHERE chain_id = ? ORDER BY created_at`)
        .all(BASE);
    // Placed at the block the inbox is complete to, above all it held before.
    expect(inbox()).toEqual([
      { recipient: ALICE, event_kind: 'VaultLocked', block_number: HEAD, log_index: 1_000_000, created_at: 1_700_000_000 + A },
      { recipient: ALICE, event_kind: 'ProtectionRoleChanged', block_number: HEAD, log_index: 1_000_000, created_at: 1_700_000_000 + B },
    ]);
    // A piece read twice (its record lost) tells nothing twice.
    h.db.prepare('INSERT INTO vault_event_gap (chain_id, from_block, to_block, since) VALUES (?, ?, ?, ?)').run(BASE, A, B, START);
    await passAt(h, 200, platform, vault);
    expect(inbox()).toHaveLength(2);
    expect(vaultRows(h)).toEqual(healed);
  });

  it('does not repeat a switch-off that the platform event of its transaction already told', async () => {
    quiet();
    const h = chainDb();
    const off = [...platform, protectionOff(B, 3, ALICE)];
    const fromVault = [disabled(ALICE_VAULT, B, 2, ALICE)];
    const tx = { txOf: (l: FixtureLog) => (l.block === B ? 1 : null) };
    await passAt(h, 0, off, fromVault, [], { refusing: true, ...tx });
    await passAt(h, 61, off, fromVault, [], tx);
    expect(vaultRows(h)).toMatchObject([{ kind: 'ProtectionDisabled' }]);
    expect(h.db.prepare('SELECT event_kind FROM notifications WHERE chain_id = ?').all(BASE)).toEqual([{ event_kind: 'ProtectionApplied' }]);
  });

  it('waits longer and asks for less after each refusal, and one range grows while it lasts', async () => {
    quiet();
    const h = chainDb();
    await passAt(h, 0, platform, vault, [], { refusing: true });
    await passAt(h, 30, platform, vault, [], { refusing: true });
    expect(gaps(h)).toMatchObject([{ attempts: 0 }]); // too early to ask again
    await passAt(h, 61, platform, vault, [], { refusing: true });
    expect(gaps(h)).toMatchObject([{ attempts: 1 }]);
    await passAt(h, 122, platform, vault);
    expect(vaultRows(h)).toEqual([]); // 120 seconds after the second refusal
    await passAt(h, 182, platform, vault);
    expect(vaultRows(h)).toEqual(healed);
  });

  it('records a block with many events in the same few statements as one with two', async () => {
    quiet();
    const cost = async (events: FixtureLog[]) => {
      const h = chainDb();
      await passAt(h, 0, platform, events, [], { refusing: true });
      const batches: number[] = [];
      const batch = h.d1.batch.bind(h.d1);
      h.d1.batch = ((list: never[]) => (batches.push(list.length), batch(list))) as never;
      const budget = createBudget('test pass', { external: 500, d1Queries: 500 });
      await passAt(h, 61, platform, events, [], { budget });
      expect(vaultRows(h)).toHaveLength(events.length);
      return { largest: Math.max(...batches), left: budget.d1Queries.remaining };
    };
    const many = Array.from({ length: 300 }, (_, i) => locked(ALICE_VAULT, A, i + 1, ALICE));
    const two = await cost(many.slice(0, 2));
    const lots = await cost(many);
    expect(lots.largest).toBeLessThanOrEqual(two.largest + 1);
    expect(lots.largest).toBeLessThan(12);
    expect(two.left - lots.left).toBeLessThanOrEqual(8);
  });

  it('reads nothing late when the pass cannot afford it, and leaves the range open', async () => {
    quiet();
    const h = chainDb();
    await passAt(h, 0, platform, vault, [], { refusing: true });
    await passAt(h, 61, platform, vault, [], { budget: createBudget('test pass', { external: 8, d1Queries: 500 }) });
    expect(vaultRows(h)).toEqual([]);
    expect(await openGaps(h)).toMatchObject({ count: 1 });
  });
});

describe('the open ranges', () => {
  const db = chainDb;
  const open = async (h: ReturnType<typeof chainDb>, refused: { from: bigint; to: bigint }[], through: bigint) => {
    await h.d1.batch([
      ...openGapStatements(h.d1, { chainId: BASE, cursorKind: 'diamond', refused, through, nowSec: 100 }),
      h.d1.prepare(`UPDATE indexer_cursor SET last_block = MAX(last_block, ?) WHERE chain_id = ? AND kind = 'diamond'`).bind(Number(through), BASE),
    ]);
  };
  const rows = (h: ReturnType<typeof chainDb>) =>
    h.db.prepare('SELECT from_block - ? AS f, to_block - ? AS t FROM vault_event_gap WHERE healed_at IS NULL ORDER BY id').all(CURSOR, CURSOR);
  const at = (n: number) => BigInt(CURSOR + n);

  it('join when they touch, end where the pass ended, and open nothing for a pass that moved no cursor', async () => {
    const h = db();
    await open(h, [{ from: at(1), to: at(50) }, { from: at(51), to: at(90) }], at(60));
    expect(rows(h)).toEqual([{ f: 1, t: 60 }]);
    await open(h, [{ from: at(61), to: at(80) }], at(80));
    expect(rows(h)).toEqual([{ f: 1, t: 80 }]);
    // An overlapping pass that finished after a newer one: its cursor write changes nothing.
    await open(h, [{ from: at(70), to: at(75) }], at(75));
    expect(rows(h)).toEqual([{ f: 1, t: 80 }]);
    await open(h, [{ from: at(101), to: at(110) }], at(120));
    expect(rows(h)).toEqual([{ f: 1, t: 80 }, { f: 101, t: 110 }]);
  });

  const heal = (h: ReturnType<typeof chainDb>, over: Partial<GapHealDeps>) =>
    healVaultEventGap({
      db: h.d1,
      chainId: BASE,
      nowSec: 1_000,
      canRead: () => true,
      recordComplete: async () => true,
      readLogs: async () => ({ logs: [], refused: false }),
      blockTime: async () => 1,
      notify: async () => 0,
      recordStatements: async () => [],
      ...over,
    });

  it('are read in pieces, a few a pass, each piece its own finished row', async () => {
    const h = db();
    const size = BigInt(GAP_PIECE_BLOCKS);
    await open(h, [{ from: at(1), to: at(1) + 6n * size }], at(1) + 6n * size);
    const asked: string[] = [];
    await heal(h, { readLogs: async (r) => (asked.push(`${r.from - at(0)}-${r.to - at(0)}`), { logs: [], refused: false }) });
    expect(asked).toEqual(['1-5000', '5001-10000', '10001-15000', '15001-20000']);
    expect(rows(h)).toEqual([{ f: 20_001, t: 30_001 }]);
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM vault_event_gap WHERE healed_at = 1000').get()).toEqual({ n: 4 });
  });

  it('are read to the end from a provider that answers a hundred blocks at most, or one', async () => {
    for (const limit of [100n, 1n]) {
      const h = db();
      await open(h, [{ from: at(1), to: at(400) }], at(400));
      let now = 1_000;
      const read = new Set<bigint>();
      const readLogs = async (r: { from: bigint; to: bigint }) => {
        if (r.to - r.from + 1n > limit) return { logs: [], refused: true };
        for (let b = r.from; b <= r.to; b++) read.add(b);
        return { logs: [], refused: false };
      };
      for (let pass = 0; pass < 900 && rows(h).length > 0; pass++, now += 120) await heal(h, { nowSec: now, readLogs });
      expect(rows(h), `limit ${limit}`).toEqual([]);
      expect(read.size).toBe(400);
    }
  });

  it('go back to full pieces soon after a provider that was down answers again', async () => {
    const h = db();
    await open(h, [{ from: at(1), to: at(60_000) }], at(60_000));
    h.db.prepare('UPDATE vault_event_gap SET piece = 1250, attempts = 2').run();
    const asked: number[] = [];
    await heal(h, { readLogs: async (r) => (asked.push(Number(r.to - r.from) + 1), { logs: [], refused: false }) });
    expect(asked).toEqual([1250, 2500, 5000, 5000]);
  });

  it('stay open when the piece could not be told or recorded', async () => {
    const h = db();
    await open(h, [{ from: at(1), to: at(9) }], at(9));
    h.db.prepare('INSERT INTO user_vaults (chain_id, account, vault, block_number, log_index) VALUES (?, ?, ?, ?, 0)').run(BASE, ALICE, ALICE_VAULT, CURSOR - 1);
    const logs = [{ eventName: 'VaultLocked', args: { account: ALICE }, account: ALICE, emitter: ALICE_VAULT, blockNumber: at(5), logIndex: 0, transactionHash: '0x1' }] as never;
    const readLogs = async () => ({ logs, refused: false });
    await expect(heal(h, { readLogs, notify: async () => Promise.reject(new Error('inbox')) })).rejects.toThrow('inbox');
    expect(rows(h)).toEqual([{ f: 1, t: 9 }]);
    await expect(heal(h, { readLogs, recordStatements: async () => [h.d1.prepare('INSERT INTO vault_event_gap (chain_id) VALUES (NULL)')] })).rejects.toThrow();
    expect(rows(h)).toEqual([{ f: 1, t: 9 }]);
    expect(await heal(h, { readLogs })).toEqual({ events: 1, notifications: 0 });
    expect(rows(h)).toEqual([]);
  });

  it('are forgotten 30 days after they were read, never while open', async () => {
    const h = db();
    await open(h, [{ from: at(1), to: at(9) }], at(9));
    await heal(h, { nowSec: 1_000 });
    await open(h, [{ from: at(20), to: at(29) }], at(29));
    await heal(h, { nowSec: 1_000 + GAP_KEEP_HEALED_SEC + 1 });
    expect(h.db.prepare('SELECT from_block - ? AS f FROM vault_event_gap').all(CURSOR)).toEqual([{ f: 20 }]);
  });
});
