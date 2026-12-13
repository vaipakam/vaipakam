/**
 * The events a protected account's own vault emits, through a whole chain
 * pass (VLT-600, VLT-602, VLT-641, VLT-420; keeper #3797 / #4028 root fix):
 * read by topic, checked against the vault the Diamond's factory recorded for
 * the account, and written to the ledger marked with their emitter. A log
 * from any other contract is counted and never written, and a block carrying
 * a vault event waits until the record is complete below the cursor.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { encodeAbiParameters, encodeEventTopics, getAbiItem, type Abi } from 'viem';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { DIAMOND_ABI_VIEM, VaultProtectionABI } from '@vaipakam/contracts/abis';
import { createSqliteD1 } from './helpers/sqliteD1';
import { REQUIRED_D1_MIGRATIONS } from '../src/requiredMigrations';
import { RECONCILE_BUDGET_SHARED_TICK, runChainIndexerForChain } from '../src/chainIndexer';
import { createBudget } from '../src/subrequestBudget';
import { USER_VAULT_SEED_PAGE } from '../src/userVaults';
import { readVaultEventScanHealth } from '../src/healthRoutes';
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

const VAULT_ABI = VaultProtectionABI as Abi;

interface FixtureLog {
  address: string;
  topics: readonly string[];
  data: string;
  block: number;
  logIndex: number;
}

function wire(l: FixtureLog) {
  return {
    address: l.address,
    topics: l.topics,
    data: l.data,
    blockNumber: hex(l.block),
    blockHash: `0x${l.block.toString(16).padStart(64, '0')}`,
    transactionHash: `0x${(l.block * 7 + l.logIndex).toString(16).padStart(64, '0')}`,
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

/** The fixture chain: Diamond logs answer the address-filtered read, vault
 *  logs the address-less one (which names the vault events by topic). */
function rpc(diamondLogs: FixtureLog[], vaultLogs: FixtureLog[], blockReads: number[] = []) {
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
        expect(Array.isArray(q.topics?.[0]) && (q.topics![0] as unknown[]).length).toBe(41);
        return ok(vaultLogs.filter(inRange).map(wire));
      }
      return ok(diamondLogs.filter(inRange).map(wire));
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

async function pass(h: ReturnType<typeof chainDb>, diamondLogs: FixtureLog[], vaultLogs: FixtureLog[], blockReads: number[] = []) {
  vi.stubGlobal('fetch', rpc(diamondLogs, vaultLogs, blockReads));
  // A generous allowance: what is under test is the check, not the budget
  // (a cold pass also pays every seed's first step).
  return runChainIndexerForChain(
    { DB: h.d1 } as unknown as Env,
    chain,
    RECONCILE_BUDGET_SHARED_TICK,
    createBudget('test pass', { external: 500, d1Queries: 500 }),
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
