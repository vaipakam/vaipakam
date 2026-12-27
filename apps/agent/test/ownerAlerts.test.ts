/**
 * #3434 — the owner vault-outflow alert pass and the EIP-7702 delegation
 * watch, over the real tables (the indexer's migrations) on Node's SQLite.
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { renderTelegramAlert, type AddressedAlert } from '@vaipakam/lib/telegramAlerts/message';
import {
  OUTFLOW_MAX_AGE_AFTER_REPLAY_SECONDS,
  OUTFLOW_MAX_AGE_SECONDS,
  OUTFLOW_OPEN_COST,
  OUTFLOW_OWNER_COST,
  OUTFLOW_SETTINGS_COST,
  OUTFLOW_ALERTS_PER_TICK,
  OUTFLOW_ROWS_PER_TICK,
  movementOf,
  runVaultOutflowPass,
  wantsOutflowAlert,
  type OutflowPassDeps,
} from '../src/vaultOutflowAlerts';
import {
  DELEGATION_CHATS_COST,
  DELEGATION_OPEN_COST,
  DELEGATION_TELL_COST,
  delegateOf,
  runDelegationPass,
  type DelegationPassDeps,
} from '../src/delegationWatch';
import { ownerAlertPassAt } from '../src/tickCadence';
import type { KeeperChannelResult } from '../src/keeperRoutes';
import { keepsVaultOutflowChoice, upsertThresholds } from '../src/db';
import { newAlertBudget } from '../src/ownerAlertBudget';

const MIGRATIONS = [
  '0001_init.sql',
  '0002_user_locale.sql',
  '0004_offer_indexer.sql',
  '0005_loans_and_activity.sql',
  '0007_periodic_interest.sql',
  '0027_notify_maturity_opt_in.sql',
  '0034_test_alert_cooldown.sql',
  '0063_indexer_deployment.sql',
  '0116_settings_issued_at.sql',
  '0145_user_vaults_and_vault_events.sql',
  '0148_owner_outflow_and_delegation_alerts.sql',
  '0170_indexer_replay_state.sql',
  '0175_replay_times_and_reminder_sent.sql',
];

function sqliteD1() {
  const db = new DatabaseSync(':memory:');
  for (const name of MIGRATIONS) db.exec(readFileSync(new URL(`../../indexer/migrations/${name}`, import.meta.url), 'utf8'));
  // The indexer has finished every block these tests store, unless a test
  // says otherwise (`ingested`).
  db.prepare(`INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, 'diamond', 1000000, 0)`).run(84532);
  db.prepare(`INSERT INTO indexer_deployment (chain_id, diamond, deploy_block, adopted_at, replay_reason) VALUES (?, '0xd', 1, 1, NULL)`).run(84532);
  const stmt = (sql: string) => {
    let args: unknown[] = [];
    const s = {
      bind(...a: unknown[]) {
        args = a;
        return s;
      },
      async first<T>() {
        return (db.prepare(sql).get(...(args as never[])) as T | undefined) ?? null;
      },
      async all<T>() {
        return { results: db.prepare(sql).all(...(args as never[])) as T[] };
      },
      async run() {
        const r = db.prepare(sql).run(...(args as never[]));
        return { meta: { changes: Number(r.changes) } };
      },
    };
    return s;
  };
  const d1 = {
    prepare: stmt,
    async batch(list: { run(): Promise<unknown> }[]) {
      const out = [];
      for (const s of list) out.push(await s.run());
      return out;
    },
  };
  return { d1: d1 as unknown as D1Database, db };
}

const CHAIN = 84532;
const OWNER = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const ASSET = '0x3333333333333333333333333333333333333333';
const TO = '0x4444444444444444444444444444444444444444';
const NOW = 1_800_000_000;
const tx = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;

function addRow(
  db: DatabaseSync,
  block: number,
  log: number,
  txn: number,
  args: Record<string, unknown>,
  at = NOW - 60,
  emitter: string | null = null,
  kind = 'VaultOutflow',
) {
  db.prepare(
    `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, args_json, block_at, vault_emitter)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(CHAIN, block, log, tx(txn), kind, JSON.stringify(args), at, emitter);
}
const SPENDER = '0x6666666666666666666666666666666666666666';
const grant = (owner = OWNER, consumed = '900') => ({
  owner,
  vault: '0x5555555555555555555555555555555555555555',
  spender: SPENDER,
  asset: ASSET,
  tokenId: '0',
  consumed,
  ref: '9',
});
const move = (owner = OWNER, cls = 0, amount = '1500000') => ({
  owner,
  vault: '0x5555555555555555555555555555555555555555',
  asset: ASSET,
  tokenId: '0',
  amount,
  delivered: amount,
  to: TO,
  class_: cls,
  reason: 0,
  ref: '7',
});
function settings(db: DatabaseSync, wallet: string, flag: number | null) {
  db.prepare(
    `INSERT INTO user_thresholds (wallet, chain_id, warn_hf, alert_hf, critical_hf, created_at, updated_at, notify_vault_outflow)
     VALUES (?, ?, 1.5, 1.2, 1.05, 0, 0, ?)`,
  ).run(wallet, CHAIN, flag);
}
function ingested(db: DatabaseSync, block: number) {
  db.prepare(`UPDATE indexer_cursor SET last_block = ? WHERE chain_id = ? AND kind = 'diamond'`).run(block, CHAIN);
}
function setCursor(db: DatabaseSync, block: number, log: number) {
  db.prepare(`INSERT INTO vault_outflow_alert_cursor (chain_id, block_number, log_index, updated_at) VALUES (?, ?, ?, 0)`).run(CHAIN, block, log);
}
const cursorOf = (db: DatabaseSync) =>
  db.prepare(`SELECT block_number AS b, log_index AS l FROM vault_outflow_alert_cursor WHERE chain_id = ?`).get(CHAIN) as { b: number; l: number } | undefined;

function outflowDeps(d1: D1Database, over: Partial<OutflowPassDeps> = {}) {
  const sent: AddressedAlert[] = [];
  const deps: OutflowPassDeps = {
    db: d1,
    chainId: CHAIN,
    now: NOW,
    chatsOf: async (pairs) => pairs.map(() => 'chat-1'),
    deliver: async (m) => {
      sent.push(m);
      return 'sent';
    },
    protection: async () => ({ enabled: true, delaySeconds: 3600 }),
    label: async (_a, _t, amount) => `${amount} USDC`,
    budget: newAlertBudget(1_000_000),
    ...over,
  };
  return { deps, sent };
}

describe('movementOf', () => {
  it('reads a stored row and refuses one out of shape', () => {
    expect(movementOf(JSON.stringify(move()))).toMatchObject({ owner: OWNER, amount: 1_500_000n, classOrdinal: 0, ref: 7n });
    expect(movementOf(JSON.stringify({ ...move(), to: 'nope' }))).toBeNull();
    expect(movementOf('not json')).toBeNull();
  });
});

describe('wantsOutflowAlert', () => {
  const protectedAcct = async () => ({ enabled: true, delaySeconds: 1 });
  const open = async () => ({ enabled: false, delaySeconds: 0 });
  const unknown = async () => null;
  it('follows the flag, then protection, and sends when protection is unread', async () => {
    expect(await wantsOutflowAlert(1, open, OWNER, CHAIN)).toBe(true);
    expect(await wantsOutflowAlert(0, protectedAcct, OWNER, CHAIN)).toBe(false);
    expect(await wantsOutflowAlert(null, protectedAcct, OWNER, CHAIN)).toBe(true);
    expect(await wantsOutflowAlert(null, open, OWNER, CHAIN)).toBe(false);
    expect(await wantsOutflowAlert(null, unknown, OWNER, CHAIN)).toBe(true);
  });
});

describe('runVaultOutflowPass', () => {
  it('starts at the newest row on its first run and announces nothing stored before', async () => {
    const { d1, db } = sqliteD1();
    settings(db, OWNER, 1);
    addRow(db, 10, 0, 1, move());
    const { deps, sent } = outflowDeps(d1);
    await runVaultOutflowPass(deps);
    expect(sent).toEqual([]);
    expect(cursorOf(db)).toEqual({ b: 10, l: 0 });
  });

  it('waits while the indexer reads the network again, then tells each movement still recent, once', async () => {
    const { d1, db } = sqliteD1();
    settings(db, OWNER, 1);
    const { deps, sent } = outflowDeps(d1);
    // The rebuild left its mark; the rows come back as the replay advances.
    setCursor(db, -1, -1);
    db.prepare(`UPDATE indexer_deployment SET replay_reason = 'rebuild'`).run();
    addRow(db, 10, 0, 1, move(), NOW - OUTFLOW_MAX_AGE_SECONDS - 1);
    addRow(db, 11, 0, 2, move(), NOW - 600);
    await runVaultOutflowPass(deps);
    expect(sent).toEqual([]);
    expect(cursorOf(db)).toEqual({ b: -1, l: -1 });
    // The indexer cannot say: still not settled.
    db.prepare(`UPDATE indexer_deployment SET replay_reason = 'unrecorded'`).run();
    await runVaultOutflowPass(deps);
    expect(cursorOf(db)).toEqual({ b: -1, l: -1 });

    db.prepare(`UPDATE indexer_deployment SET replay_reason = NULL`).run();
    await runVaultOutflowPass(deps);
    expect(sent.map((m) => (m.alert as { txHash: string }).txHash)).toEqual([tx(2)]);
    expect(cursorOf(db)).toEqual({ b: 11, l: 0 });
    await runVaultOutflowPass(deps);
    expect(sent).toHaveLength(1);
  });

  it('tells what happened just before and during a replay longer than the age bound, with its time', async () => {
    const { d1, db } = sqliteD1();
    settings(db, OWNER, 1);
    setCursor(db, -1, -1);
    const claimed = NOW - 20 * 3600;
    db.prepare(`UPDATE indexer_deployment SET replay_waits_since = ?, replay_ended_at = ?`).run(claimed, NOW - 60);
    addRow(db, 10, 0, 1, move(), claimed - OUTFLOW_MAX_AGE_SECONDS - 120); // already old before the replay
    addRow(db, 11, 0, 2, move(), claimed - 600);
    addRow(db, 12, 0, 3, move(), claimed + 3600);
    const { deps, sent } = outflowDeps(d1);
    await runVaultOutflowPass(deps);
    expect(sent.map((m) => (m.alert as { txHash: string }).txHash)).toEqual([tx(2), tx(3)]);
    expect(sent[0]!.alert).toMatchObject({ at: claimed - 600 });
    expect(cursorOf(db)).toEqual({ b: 12, l: 0 });
  });

  it('never goes back further than the ceiling, however long the replay took', async () => {
    const { d1, db } = sqliteD1();
    settings(db, OWNER, 1);
    setCursor(db, -1, -1);
    db.prepare(`UPDATE indexer_deployment SET replay_waits_since = ?, replay_ended_at = ?`).run(NOW - 30 * 86_400, NOW - 60);
    addRow(db, 10, 0, 1, move(), NOW - OUTFLOW_MAX_AGE_AFTER_REPLAY_SECONDS - 1);
    addRow(db, 11, 0, 2, move(), NOW - OUTFLOW_MAX_AGE_AFTER_REPLAY_SECONDS + 60);
    const { deps, sent } = outflowDeps(d1);
    await runVaultOutflowPass(deps);
    expect(sent.map((m) => (m.alert as { txHash: string }).txHash)).toEqual([tx(2)]);
  });

  it('takes up again after a rebuild even with nothing recent to tell', async () => {
    const { d1, db } = sqliteD1();
    settings(db, OWNER, 1);
    setCursor(db, -1, -1);
    addRow(db, 10, 3, 1, move(), NOW - OUTFLOW_MAX_AGE_SECONDS - 1);
    const { deps, sent } = outflowDeps(d1);
    await runVaultOutflowPass(deps);
    expect(sent).toEqual([]);
    expect(cursorOf(db)).toEqual({ b: 10, l: 3 });
  });

  it('leaves the mark of a rebuild that lands while it works', async () => {
    const { d1, db } = sqliteD1();
    settings(db, OWNER, 1);
    setCursor(db, 1, 0);
    addRow(db, 10, 0, 1, move());
    const { deps } = outflowDeps(d1, {
      deliver: async () => {
        db.prepare(`UPDATE indexer_deployment SET replay_reason = 'rebuild'`).run();
        db.prepare(`UPDATE vault_outflow_alert_cursor SET block_number = -1, log_index = -1`).run();
        return 'sent';
      },
    });
    await runVaultOutflowPass(deps);
    expect(cursorOf(db)).toEqual({ b: -1, l: -1 });
  });

  it('sends one alert per owner and transaction, and skips OwnRelease and owners without settings', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    settings(db, OWNER, null);
    addRow(db, 10, 0, 1, move());
    addRow(db, 10, 1, 1, move(OWNER, 5, '30'));
    addRow(db, 10, 2, 1, move(OWNER, 19)); // OwnRelease: moves nothing
    addRow(db, 10, 3, 1, move(OTHER)); // no settings row
    addRow(db, 11, 0, 2, move(), NOW - 60, '0x5555555555555555555555555555555555555555'); // vault-emitted: ignored
    const { deps, sent } = outflowDeps(d1);
    const r = await runVaultOutflowPass(deps);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.alert).toMatchObject({
      kind: 'outflow',
      txHash: tx(1),
      more: 0,
      items: [
        { what: '1500000 USDC', to: TO, route: 'wallet', className: 'Owner', ref: 7 },
        { what: '30 USDC', to: TO, route: 'fee', className: 'Treasury', ref: 7 },
      ],
    });
    expect(r.skipped).toBe(1);
    expect(cursorOf(db)).toEqual({ b: 10, l: 3 });
  });

  it('does not send by default to an account that is not protected, nor to one that turned it off', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    settings(db, OWNER, null);
    settings(db, OTHER, 0);
    addRow(db, 10, 0, 1, move());
    addRow(db, 10, 1, 1, move(OTHER));
    const { deps, sent } = outflowDeps(d1, { protection: async () => ({ enabled: false, delaySeconds: 0 }) });
    await runVaultOutflowPass(deps);
    expect(sent).toEqual([]);
    expect(cursorOf(db)).toEqual({ b: 10, l: 1 });
  });

  it('never alerts a movement older than the age bound, but moves past it', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    settings(db, OWNER, 1);
    addRow(db, 10, 0, 1, move(), NOW - OUTFLOW_MAX_AGE_SECONDS - 1);
    const { deps, sent } = outflowDeps(d1);
    await runVaultOutflowPass(deps);
    expect(sent).toEqual([]);
    expect(cursorOf(db)).toEqual({ b: 10, l: 0 });
  });

  it('holds the cursor at a transaction whose Telegram send must be retried', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    settings(db, OWNER, 1);
    addRow(db, 10, 0, 1, move());
    addRow(db, 11, 0, 2, move());
    let calls = 0;
    const { deps } = outflowDeps(d1, {
      deliver: async (): Promise<KeeperChannelResult> => (++calls === 2 ? 'retry' : 'sent'),
    });
    const r = await runVaultOutflowPass(deps);
    expect(r.heldForRetry).toBe(true);
    expect(cursorOf(db)).toEqual({ b: 10, l: 0 });
  });

  it('reads whole transactions: one cut by the read limit waits, a single long one is counted', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    settings(db, OWNER, 1);
    addRow(db, 10, 0, 1, move());
    for (let i = 0; i < OUTFLOW_ROWS_PER_TICK + 5; i++) addRow(db, 11, i, 2, move());
    const { deps, sent } = outflowDeps(d1);
    await runVaultOutflowPass(deps);
    expect(sent).toHaveLength(1);
    expect(cursorOf(db)).toEqual({ b: 10, l: 0 });
    // Next tick: only the long transaction is left, so it is read and counted.
    await runVaultOutflowPass(deps);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.alert).toMatchObject({ kind: 'outflow', txHash: tx(2), more: OUTFLOW_ROWS_PER_TICK + 5 - 10 });
    expect(cursorOf(db)).toEqual({ b: 11, l: OUTFLOW_ROWS_PER_TICK + 4 });
  });

  it('tells an owner whose movements come only after the first read of a long transaction', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    settings(db, OWNER, 1);
    settings(db, OTHER, 1);
    for (let i = 0; i < OUTFLOW_ROWS_PER_TICK + 1; i++) addRow(db, 11, i, 2, move());
    addRow(db, 11, OUTFLOW_ROWS_PER_TICK + 1, 2, move(OTHER));
    const { deps, sent } = outflowDeps(d1);
    await runVaultOutflowPass(deps);
    expect(sent.map((m) => m.wallet).sort()).toEqual([OWNER, OTHER].sort());
    expect(cursorOf(db)).toEqual({ b: 11, l: OUTFLOW_ROWS_PER_TICK + 1 });
  });

  it('does not list a payout to the same vault, which only frees a balance already there', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    settings(db, OWNER, 1);
    const sameVault = { ...move(OWNER, 2), to: '0x5555555555555555555555555555555555555555' };
    addRow(db, 10, 0, 1, sameVault);
    const { deps, sent } = outflowDeps(d1);
    await runVaultOutflowPass(deps);
    expect(sent).toEqual([]);
    expect(cursorOf(db)).toEqual({ b: 10, l: 0 });
  });

  it('lists what a spender took through an allowance, and not a settlement that took nothing', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    settings(db, OWNER, 1);
    addRow(db, 10, 0, 1, grant(), NOW - 60, null, 'VaultGrantSettled');
    addRow(db, 10, 1, 1, grant(OWNER, '0'), NOW - 60, null, 'VaultGrantSettled');
    addRow(db, 12, 0, 3, grant(OWNER, '0'), NOW - 60, null, 'VaultGrantSettled');
    const { deps, sent } = outflowDeps(d1);
    await runVaultOutflowPass(deps);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.alert).toMatchObject({
      kind: 'outflow',
      txHash: tx(1),
      more: 0,
      items: [{ what: '900 USDC', to: SPENDER, byAllowance: true, route: 'sale', className: 'AllowanceTaken', ref: 9 }],
    });
    // The spender is not called the recipient: the event records none.
    const text = renderTelegramAlert(sent[0]!, { locale: null, chainName: 'Base Sepolia', appOrigin: 'https://app.example' }).text;
    expect(text).toContain(`taken through a one-transaction allowance by ${SPENDER}`);
    expect(text).toContain('where it was sent is not recorded');
    expect(cursorOf(db)).toEqual({ b: 12, l: 0 });
    expect(movementOf(JSON.stringify(grant()), 'VaultGrantSettled')).toMatchObject({ amount: 900n, to: SPENDER, classOrdinal: null });
    expect(movementOf(JSON.stringify(grant()), 'Other')).toBeNull();
  });

  it('counts allowance settlements in a long transaction', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    settings(db, OTHER, 1);
    for (let i = 0; i < OUTFLOW_ROWS_PER_TICK + 1; i++) addRow(db, 11, i, 2, move(OWNER, 19));
    addRow(db, 11, OUTFLOW_ROWS_PER_TICK + 1, 2, grant(OTHER), NOW - 60, null, 'VaultGrantSettled');
    addRow(db, 11, OUTFLOW_ROWS_PER_TICK + 2, 2, grant(OTHER, '0'), NOW - 60, null, 'VaultGrantSettled');
    const { deps, sent } = outflowDeps(d1);
    await runVaultOutflowPass(deps);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.alert).toMatchObject({ kind: 'outflow', more: 0, items: [{ className: 'AllowanceTaken', to: SPENDER }] });
    expect(cursorOf(db)).toEqual({ b: 11, l: OUTFLOW_ROWS_PER_TICK + 2 });
  });

  it('reads only blocks the indexer has finished, and nothing before its first', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    settings(db, OWNER, 1);
    addRow(db, 10, 0, 1, move());
    addRow(db, 11, 0, 2, move());
    ingested(db, 10);
    const { deps, sent } = outflowDeps(d1);
    await runVaultOutflowPass(deps);
    expect(sent.map((m) => (m.alert as { txHash: string }).txHash)).toEqual([tx(1)]);
    expect(cursorOf(db)).toEqual({ b: 10, l: 0 });
    // A row added to block 11 while it was being stored is still in the one alert.
    addRow(db, 11, 1, 2, move());
    ingested(db, 11);
    await runVaultOutflowPass(deps);
    expect(sent).toHaveLength(2);
    expect((sent[1]!.alert as { items: unknown[] }).items).toHaveLength(2);
    db.prepare(`DELETE FROM indexer_cursor`).run();
    await runVaultOutflowPass(deps);
    expect(sent).toHaveLength(2);
  });

  it('looks up the settings of more owners than one statement may name', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    const owners = Array.from({ length: 120 }, (_, i) => `0x${(0x1000 + i).toString(16).padStart(40, '0')}`);
    for (const o of owners) {
      settings(db, o, 1);
      addRow(db, 10, owners.indexOf(o), 1, move(o));
    }
    // The D1 cap, which Node's SQLite does not apply on its own.
    const capped = { ...d1, prepare: (q: string) => {
      const st = d1.prepare(q);
      return { ...st, bind: (...b: unknown[]) => {
        if (b.length > 100) throw new Error('too many SQL variables');
        return st.bind(...b);
      } };
    } } as unknown as D1Database;
    const { deps, sent } = outflowDeps(capped);
    // At most OUTFLOW_ALERTS_PER_TICK owners a tick, even inside one
    // transaction, which is held with what is done until every owner is told
    // once.
    await runVaultOutflowPass(deps);
    expect(sent).toHaveLength(OUTFLOW_ALERTS_PER_TICK);
    expect(cursorOf(db)).toEqual({ b: 1, l: 0 });
    for (let t = 0; t < 30; t++) await runVaultOutflowPass(deps);
    expect(sent).toHaveLength(120);
    expect(new Set(sent.map((m) => m.wallet)).size).toBe(120);
    expect(cursorOf(db)).toEqual({ b: 10, l: 119 });
  });

  it('shows a bare domain in a token label without its link-forming dot', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    settings(db, OWNER, 1);
    addRow(db, 10, 0, 1, move());
    const { deps, sent } = outflowDeps(d1, { label: async () => '1 claim at evil.com' });
    await runVaultOutflowPass(deps);
    const what = (sent[0]!.alert as { items: { what: string }[] }).items[0]!.what;
    expect(what).not.toContain('evil.com');
    expect(what).toBe('1 claim at evil\u2024com');
  });
});

describe('delegateOf', () => {
  it('reads an EIP-7702 designator and nothing else', () => {
    expect(delegateOf(`0xef0100${'ab'.repeat(20)}`)).toBe(`0x${'ab'.repeat(20)}`);
    expect(delegateOf('0x')).toBeNull();
    expect(delegateOf('0x6080604052')).toBeNull();
    expect(delegateOf(null)).toBeNull();
  });
});

describe('runDelegationPass', () => {
  const D1 = `0x${'aa'.repeat(20)}`;
  const D2 = `0x${'bb'.repeat(20)}`;
  const code = (d: string) => `0xef0100${d.slice(2)}`;
  function deps(d1: D1Database, codes: (string | null)[], over: Partial<DelegationPassDeps> = {}) {
    const sent: AddressedAlert[] = [];
    const dep: DelegationPassDeps = {
      db: d1,
      chainId: CHAIN,
      now: NOW,
      codesOf: async () => codes,
      chatsOf: async (pairs) => pairs.map(() => 'chat-1'),
      deliver: async (m) => {
        sent.push(m);
        return 'sent';
      },
      budget: newAlertBudget(1_000_000),
      ...over,
    };
    return { dep, sent };
  }
  const watchRow = (db: DatabaseSync) =>
    db.prepare(`SELECT delegate, checked_at, changed_at FROM wallet_delegation_watch WHERE chain_id = ? AND wallet = ?`).get(CHAIN, OWNER) as
      | { delegate: string | null; checked_at: number | null; changed_at: number | null }
      | undefined;

  it('records a new undelegated wallet silently, then tells each change', async () => {
    const { d1, db } = sqliteD1();
    settings(db, OWNER, null);
    const first = deps(d1, ['0x']);
    await runDelegationPass(first.dep);
    expect(first.sent).toEqual([]);
    expect(watchRow(db)).toMatchObject({ delegate: null });

    const second = deps(d1, [code(D1)], { now: NOW + 10 });
    await runDelegationPass(second.dep);
    expect(second.sent[0]!.alert).toEqual({ kind: 'delegation', delegate: D1, previous: null });

    const third = deps(d1, [code(D2)], { now: NOW + 20 });
    await runDelegationPass(third.dep);
    expect(third.sent[0]!.alert).toEqual({ kind: 'delegation', delegate: D2, previous: D1 });

    const same = deps(d1, [code(D2)], { now: NOW + 30 });
    await runDelegationPass(same.dep);
    expect(same.sent).toEqual([]);
    expect(watchRow(db)).toEqual({ delegate: D2, checked_at: NOW + 30, changed_at: NOW + 20 });
  });

  it('tells a wallet first seen already delegated, but not one with vault alerts off', async () => {
    const { d1, db } = sqliteD1();
    settings(db, OWNER, null);
    settings(db, OTHER, 0);
    const run = deps(d1, [code(D1), code(D1)]);
    const r = await runDelegationPass(run.dep);
    expect(r.changed).toBe(2);
    expect(run.sent.map((m) => m.wallet)).toEqual([OWNER]);
  });

  it('changes nothing on a failed read, and keeps the old record when a send must be retried', async () => {
    const { d1, db } = sqliteD1();
    settings(db, OWNER, null);
    await runDelegationPass(deps(d1, [null]).dep);
    expect(watchRow(db)).toEqual({ delegate: null, checked_at: null, changed_at: null });
    await runDelegationPass(deps(d1, [code(D1)], { deliver: async () => 'retry' }).dep);
    expect(watchRow(db)).toEqual({ delegate: null, checked_at: null, changed_at: null });
    const again = deps(d1, [code(D1)]);
    await runDelegationPass(again.dep);
    expect(again.sent).toHaveLength(1);
  });
});

describe('the stored vault outflow choice', () => {
  it('writes on, off and the default, keeps it when a save leaves it out, and says the column is there', async () => {
    const { d1, db } = sqliteD1();
    const flag = () => (db.prepare(`SELECT notify_vault_outflow AS f FROM user_thresholds WHERE wallet = ?`).get(OWNER) as { f: number | null }).f;
    const base = { wallet: OWNER, chain_id: CHAIN };
    expect(await upsertThresholds(d1, { ...base, notify_vault_outflow: true, issued_at: 1 })).toBe('applied');
    expect(flag()).toBe(1);
    expect(await upsertThresholds(d1, { ...base, notify_maturity_approaching: false, issued_at: 2 })).toBe('applied');
    expect(flag()).toBe(1);
    expect(await upsertThresholds(d1, { ...base, notify_vault_outflow: false, issued_at: 3 })).toBe('applied');
    expect(flag()).toBe(0);
    expect(await upsertThresholds(d1, { ...base, notify_vault_outflow: null, issued_at: 4 })).toBe('applied');
    expect(flag()).toBeNull();
    expect(await keepsVaultOutflowChoice(d1)).toBe(true);
  });
});

describe('delegation watch rotation', () => {
  it('moves a wallet whose read failed to the back, so the next wallets get their turn', async () => {
    const { d1, db } = sqliteD1();
    const wallets = Array.from({ length: 25 }, (_, i) => `0x${(i + 1).toString(16).padStart(40, '0')}`);
    for (const w of wallets) settings(db, w, null);
    const picked: string[][] = [];
    const run = (now: number) =>
      runDelegationPass({
        db: d1,
        chainId: CHAIN,
        now,
        codesOf: async (ws) => {
          picked.push([...ws]);
          return ws.map(() => null); // every read fails
        },
        chatsOf: async (pairs) => pairs.map(() => null),
        deliver: async () => 'sent',
        budget: newAlertBudget(1_000_000),
      });
    await run(NOW);
    await run(NOW + 1);
    expect(picked[0]).toHaveLength(20);
    expect(picked[1]!.slice(0, 5)).toEqual(wallets.slice(20));
  });
});

describe('each channel on its own', () => {
  it('outflow: Push goes while Telegram must be retried, once; the retry sends only what did not go', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    settings(db, OWNER, 1);
    settings(db, OTHER, 1);
    addRow(db, 10, 0, 1, move(OWNER));
    addRow(db, 10, 1, 1, move(OTHER));
    const telegram: string[] = [];
    const pushed: string[] = [];
    let otherFails = true;
    const { deps } = outflowDeps(d1, {
      deliver: async (m): Promise<KeeperChannelResult> => {
        if (m.wallet === OTHER && otherFails) return 'retry';
        telegram.push(m.wallet);
        return 'sent';
      },
      push: async (w) => {
        pushed.push(w);
      },
    });
    const first = await runVaultOutflowPass(deps);
    expect(first.heldForRetry).toBe(true);
    expect(telegram).toEqual([OWNER]);
    expect(pushed.sort()).toEqual([OWNER, OTHER].sort());
    expect(cursorOf(db)).toEqual({ b: 1, l: 0 });
    // Telegram still down: nothing is repeated.
    await runVaultOutflowPass(deps);
    expect(telegram).toEqual([OWNER]);
    expect(pushed).toHaveLength(2);
    // Telegram back: only the missing message goes, and the cursor moves on.
    otherFails = false;
    await runVaultOutflowPass(deps);
    expect(telegram).toEqual([OWNER, OTHER]);
    expect(pushed).toHaveLength(2);
    expect(cursorOf(db)).toEqual({ b: 10, l: 1 });
  });

  it('delegation: Push goes while Telegram must be retried, once per change', async () => {
    const { d1, db } = sqliteD1();
    settings(db, OWNER, null);
    const pushed: string[] = [];
    let fails = true;
    const dep = (now: number): DelegationPassDeps => ({
      db: d1,
      chainId: CHAIN,
      now,
      codesOf: async () => [`0xef0100${'aa'.repeat(20)}`],
      chatsOf: async (pairs) => pairs.map(() => 'chat-1'),
      deliver: async () => (fails ? 'retry' : 'sent'),
      push: async (w) => {
        pushed.push(w);
      },
      budget: newAlertBudget(1_000_000),
    });
    await runDelegationPass(dep(NOW));
    await runDelegationPass(dep(NOW + 1));
    expect(pushed).toEqual([OWNER]);
    fails = false;
    const r = await runDelegationPass(dep(NOW + 2));
    expect(r.told).toBe(1);
    expect(pushed).toEqual([OWNER]);
    const row = db.prepare(`SELECT delegate, pushed_for FROM wallet_delegation_watch WHERE wallet = ?`).get(OWNER);
    expect(row).toEqual({ delegate: `0x${'aa'.repeat(20)}`, pushed_for: null });
  });
});

describe('owner alert budget (#3434)', () => {
  const owner = (i: number) => `0x${(0x2000 + i).toString(16).padStart(40, '0')}`;

  it('outflow: starts nothing it cannot afford, and continues a held transaction where it stopped', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    for (let i = 0; i < 4; i++) {
      settings(db, owner(i), 1);
      addRow(db, 10, i, 1, move(owner(i)));
    }
    const { deps, sent } = outflowDeps(d1);
    // Too little to open: nothing read, nothing written.
    await runVaultOutflowPass({ ...deps, budget: newAlertBudget(OUTFLOW_OPEN_COST - 1) });
    expect(sent).toEqual([]);
    expect(cursorOf(db)).toEqual({ b: 1, l: 0 });
    // Enough for two owners: two told, the transaction held.
    await runVaultOutflowPass({ ...deps, budget: newAlertBudget(OUTFLOW_OPEN_COST + OUTFLOW_SETTINGS_COST + 2 * OUTFLOW_OWNER_COST) });
    expect(sent.map((m) => m.wallet)).toEqual([owner(0), owner(1)]);
    expect(cursorOf(db)).toEqual({ b: 1, l: 0 });
    // The next invocation tells the other two, and nobody twice.
    await runVaultOutflowPass({ ...deps, budget: newAlertBudget(1_000) });
    expect(sent.map((m) => m.wallet)).toEqual([owner(0), owner(1), owner(2), owner(3)]);
    expect(cursorOf(db)).toEqual({ b: 10, l: 3 });
  });

  it('outflow: owners whose send must be retried wait behind those not tried yet', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    for (let i = 0; i < 6; i++) {
      settings(db, owner(i), 1);
      addRow(db, 10, i, 1, move(owner(i)));
    }
    const tried: string[] = [];
    const { deps } = outflowDeps(d1, {
      deliver: async (m) => {
        tried.push(m.wallet);
        return m.wallet === owner(5) ? 'sent' : 'retry';
      },
    });
    await runVaultOutflowPass(deps);
    expect(tried).toEqual([0, 1, 2, 3, 4].map(owner));
    await runVaultOutflowPass(deps);
    expect(tried.slice(5, 6)).toEqual([owner(5)]);
  });

  it('outflow: owners whose send must be retried take turns, the longest since their last attempt first', async () => {
    const { d1, db } = sqliteD1();
    setCursor(db, 1, 0);
    for (let i = 0; i < 6; i++) {
      settings(db, owner(i), 1);
      addRow(db, 10, i, 1, move(owner(i)));
    }
    const passes: string[][] = [];
    let attemptsOf5 = 0;
    const { deps } = outflowDeps(d1, {
      deliver: async (m) => {
        passes[passes.length - 1]!.push(m.wallet);
        if (m.wallet !== owner(5)) return 'retry';
        attemptsOf5 += 1;
        // Owner 5's chat fails on the first attempt, then recovers.
        return attemptsOf5 === 1 ? 'retry' : 'sent';
      },
    });
    for (let p = 0; p < 3; p++) {
      passes.push([]);
      await runVaultOutflowPass(deps);
    }
    expect(passes[0]).toEqual([0, 1, 2, 3, 4].map(owner));
    expect(passes[1]).toEqual([5, 0, 1, 2, 3].map(owner));
    // Owner 4 and owner 5 waited longest, so they go first; owner 5 is told.
    expect(passes[2]).toEqual([4, 5, 0, 1, 2].map(owner));
    expect(attemptsOf5).toBe(2);
  });

  it('delegation: a change it cannot afford to tell is left for the next invocation, first in line', async () => {
    const { d1, db } = sqliteD1();
    for (let i = 0; i < 3; i++) settings(db, owner(i), null);
    const told: string[] = [];
    const picked: string[][] = [];
    const dep = (budget: number, now: number): DelegationPassDeps => ({
      db: d1,
      chainId: CHAIN,
      now,
      codesOf: async (ws) => {
        picked.push([...ws]);
        return ws.map(() => `0xef0100${'aa'.repeat(20)}`);
      },
      chatsOf: async (pairs) => pairs.map(() => 'chat-1'),
      deliver: async (m) => {
        told.push(m.wallet);
        return 'sent';
      },
      budget: newAlertBudget(budget),
    });
    await runDelegationPass(dep(DELEGATION_OPEN_COST + DELEGATION_CHATS_COST + DELEGATION_TELL_COST, NOW));
    expect(told).toEqual([owner(0)]);
    const rows = db.prepare(`SELECT wallet FROM wallet_delegation_watch WHERE chain_id = ? ORDER BY wallet`).all(CHAIN) as { wallet: string }[];
    expect(rows.map((r) => r.wallet)).toEqual([owner(0)]);
    await runDelegationPass(dep(1_000, NOW + 1));
    expect(picked[1]!.slice(0, 2)).toEqual([owner(1), owner(2)]);
    expect(told).toEqual([owner(0), owner(1), owner(2)]);
  });

  it('gives each owner alert pass a minute of its own, and none when the time is unknown', () => {
    const at = (minute: number) => Date.UTC(2026, 11, 8, 3, minute);
    expect([0, 1, 2, 3, 4, 5, 7, 8, 9, 14].map((m) => ownerAlertPassAt(at(m)))).toEqual([
      null, null, 'outflow', 'delegation', 'vaultCode', null, 'outflow', 'delegation', 'watchedLoans', 'vaultCode',
    ]);
    expect(ownerAlertPassAt(undefined)).toBeNull();
    expect(ownerAlertPassAt(Number.NaN)).toBeNull();
  });
});
