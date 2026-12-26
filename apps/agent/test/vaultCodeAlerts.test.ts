/**
 * #3422 — the vault code change alerts, over the real tables (the indexer's
 * migrations) on Node's SQLite.
 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { renderTelegramAlert, type AddressedAlert } from '@vaipakam/lib/telegramAlerts/message';
import {
  CODE_MAX_ATTEMPTS,
  CODE_ROWS_PER_TICK,
  CODE_NOTICE_WINDOW_SECONDS,
  CODE_REMINDER_LEAD_SECONDS,
  decide,
  ranAtWithdrawal,
  noticesDue,
  registryEvent,
  runVaultCodePass,
  type ProposalRow,
  type VaultCodePassDeps,
  type VaultCodeState,
} from '../src/vaultCodeAlerts';
import type { KeeperChannelResult } from '../src/keeperRoutes';
import { newAlertBudget } from '../src/ownerAlertBudget';

const MIGRATIONS = [
  '0001_init.sql',
  '0002_user_locale.sql',
  '0004_offer_indexer.sql',
  '0005_loans_and_activity.sql',
  '0027_notify_maturity_opt_in.sql',
  '0034_test_alert_cooldown.sql',
  '0063_indexer_deployment.sql',
  '0116_settings_issued_at.sql',
  '0125_event_and_state_history.sql',
  '0145_user_vaults_and_vault_events.sql',
  '0148_owner_outflow_and_delegation_alerts.sql',
  '0149_vault_code_alerts.sql',
  '0170_indexer_replay_state.sql',
];

const CHAIN = 84532;
const BEACON = '0x9999999999999999999999999999999999999999';
const NOW = 1_800_000_000;
const DAY = 86_400;
const wallet = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;
const vaultOf = (n: number) => `0x${(n + 0x5000).toString(16).padStart(40, '0')}`;
const tx = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;

function sqliteD1() {
  const db = new DatabaseSync(':memory:');
  for (const name of MIGRATIONS) db.exec(readFileSync(new URL(`../../indexer/migrations/${name}`, import.meta.url), 'utf8'));
  db.prepare(`INSERT INTO indexer_cursor (chain_id, kind, last_block, updated_at) VALUES (?, 'diamond', 1000000, 0)`).run(CHAIN);
  db.prepare(`INSERT INTO indexer_deployment (chain_id, diamond, deploy_block, adopted_at, replay_reason) VALUES (?, '0xd', 1, 1, NULL)`).run(CHAIN);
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

function owner(db: DatabaseSync, n: number, flag: number | null = null) {
  db.prepare(
    `INSERT INTO user_thresholds (wallet, chain_id, warn_hf, alert_hf, critical_hf, created_at, updated_at, notify_vault_outflow)
     VALUES (?, ?, 1.5, 1.2, 1.05, 0, 0, ?)`,
  ).run(wallet(n), CHAIN, flag);
  db.prepare(`INSERT INTO user_vaults (chain_id, account, vault, block_number, log_index) VALUES (?, ?, ?, 1, ?)`).run(CHAIN, wallet(n), vaultOf(n), n);
}
function protectedHint(db: DatabaseSync, n: number, block: number, kind = 'ProtectionEnabled') {
  db.prepare(
    `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, args_json, block_at, vault_emitter)
     VALUES (?, ?, ?, ?, ?, '{}', 0, ?)`,
  ).run(CHAIN, block, n, tx(block), kind, vaultOf(n));
}
let logIdx = 0;
function registry(db: DatabaseSync, block: number, name: string, args: Record<string, unknown>, at = NOW - 60, address = BEACON) {
  db.prepare(
    `INSERT INTO chain_event_log (chain_id, block_number, log_index, tx_index, tx_hash, address, topic0, event_name, args_json, raw_json, block_at)
     VALUES (?, ?, ?, 0, ?, ?, NULL, ?, ?, NULL, ?)`,
  ).run(CHAIN, block, logIdx++, tx(block), address, name, JSON.stringify(args), at);
}

interface Sent {
  wallet: string;
  chat: string;
  alert: AddressedAlert;
}

function deps(
  d1: D1Database,
  opts: {
    now?: number;
    states?: Map<string, VaultCodeState>;
    protectedOwners?: Set<string>;
    telegram?: (wallet: string) => KeeperChannelResult;
    noChat?: Set<string>;
    pushOff?: Set<string>;
    beacon?: string | null;
  } = {},
) {
  const sent: Sent[] = [];
  const pushed: { wallet: string; alert: AddressedAlert }[] = [];
  const d: VaultCodePassDeps = {
    db: d1,
    chainId: CHAIN,
    beacon: opts.beacon === undefined ? BEACON : opts.beacon,
    now: opts.now ?? NOW,
    stateOf: async (vault) => opts.states?.get(vault) ?? { runs: 2, pinned: 0, pinPending: false, pinDelay: 0, current: 2 },
    protection: async (w) => ({ enabled: opts.protectedOwners?.has(w) ?? false, delaySeconds: 0 }),
    chatsOf: async (pairs) => pairs.map((p) => (opts.noChat?.has(p.wallet) ? null : `chat-${p.wallet}`)),
    deliver: async (m, chat) => {
      const r = opts.telegram?.(m.wallet) ?? 'sent';
      if (r === 'sent') sent.push({ wallet: m.wallet, chat, alert: m });
      return r;
    },
    push: async (w, m) => {
      if (opts.pushOff?.has(w)) return false;
      pushed.push({ wallet: w, alert: m });
      return true;
    },
    budget: newAlertBudget(),
  };
  return { d, sent, pushed };
}

describe('registryEvent', () => {
  it('reads each registry event and refuses one out of shape', () => {
    expect(registryEvent({ event_name: 'CurrentVaultVersionProposed', args_json: '{"id":"3","executableAt":"1800000000"}' })).toEqual({
      name: 'CurrentVaultVersionProposed',
      id: 3,
      executableAt: 1_800_000_000,
    });
    expect(registryEvent({ event_name: 'VaultVersionRevoked', args_json: '{"id":"2","successorId":"3","byGuardian":true}' })).toEqual({
      name: 'VaultVersionRevoked',
      id: 2,
      successorId: 3,
      byGuardian: true,
    });
    expect(registryEvent({ event_name: 'CurrentVaultVersionProposed', args_json: '{"id":"-1","executableAt":"1"}' })).toBeNull();
    expect(registryEvent({ event_name: 'VaultVersionRevoked', args_json: '{"id":"2","successorId":"3"}' })).toBeNull();
    expect(registryEvent({ event_name: 'CurrentVaultVersionProposed', args_json: 'not json' })).toBeNull();
    expect(registryEvent({ event_name: 'Other', args_json: '{}' })).toBeNull();
  });
});

describe('decide', () => {
  const p = (over: Partial<ProposalRow> = {}): ProposalRow => ({
    proposal_key: '1:0',
    kind: 'current',
    version_id: 3,
    successor_id: 0,
    executable_at: NOW + 7 * DAY,
    state: 'pending',
    opened_at: NOW,
    closed_at: null,
    ...over,
  });
  const s = (over: Partial<VaultCodeState> = {}): VaultCodeState => ({ runs: 2, pinned: 0, pinPending: false, pinDelay: 0, current: 2, ...over });

  it('tells every owner of a new current version, with what the vault runs', () => {
    expect(decide(p(), 'proposed', s(), null)).toEqual({
      send: { kind: 'vaultCode', notice: 'proposed', change: 'current', version: 3, next: 3, runs: 2, pinned: 0, pinPending: false, pinDelay: 0, effectiveAt: NOW + 7 * DAY },
    });
    // An unread state is said to be unknown in the message, not guessed.
    expect(decide(p(), 'proposed', s({ runs: null, pinned: null }), null)).toMatchObject({ send: { runs: 0, pinned: null } });
  });

  it('tells of a withdrawal only the vaults that run the version, and what they run next', () => {
    const r = p({ kind: 'revoke', version_id: 2, successor_id: 0 });
    expect(decide(r, 'proposed', s({ runs: 1, pinned: 1 }), null)).toEqual({ skip: true });
    expect(decide(r, 'proposed', s({ runs: 2, pinned: 2, current: 4 }), null)).toMatchObject({ send: { change: 'revoke', next: 4 } });
    expect(decide(p({ kind: 'revoke', version_id: 2, successor_id: 5 }), 'proposed', s({ runs: 2 }), null)).toMatchObject({ send: { next: 5 } });
    expect(decide(r, 'proposed', s({ runs: null }), null)).toEqual({ unknown: true });
  });

  it('reminds only a protected account whose vault will move', () => {
    expect(decide(p(), 'reminder', s(), true)).toMatchObject({ send: { notice: 'reminder' } });
    expect(decide(p(), 'reminder', s(), false)).toEqual({ skip: true });
    expect(decide(p(), 'reminder', s({ pinned: 2 }), true)).toEqual({ skip: true });
    expect(decide(p(), 'reminder', s({ pinPending: true }), true)).toEqual({ skip: true });
    expect(decide(p(), 'reminder', s({ runs: 3 }), true)).toEqual({ skip: true });
    expect(decide(p(), 'reminder', s(), null)).toEqual({ unknown: true });
    expect(decide(p(), 'reminder', s({ pinPending: null }), true)).toEqual({ unknown: true });
  });

  it('sends the guardian notice only to a vault that ran the version, from the history', () => {
    const g = p({ kind: 'guardian', version_id: 2, successor_id: 3, state: 'applied', closed_at: NOW - 60, executable_at: NOW - 60 });
    expect(decide(g, 'revoked', s({ pinned: 0, runs: 3 }), null, true)).toMatchObject({ send: { change: 'guardian', next: 3, effectiveAt: NOW - 60 } });
    expect(decide(g, 'revoked', s({ pinned: 0, runs: 3 }), null, false)).toEqual({ skip: true });
    expect(decide(g, 'revoked', s(), null, null)).toEqual({ unknown: true });
  });

  it('states what the vault runs now, not the successor the withdrawal named (r2)', () => {
    const g = p({ kind: 'guardian', version_id: 2, successor_id: 3, state: 'applied', closed_at: NOW - 60 });
    // Version 3 was itself replaced by 4 before this owner was reached.
    expect(decide(g, 'revoked', s({ pinned: 0, runs: 4, current: 4 }), null, true)).toMatchObject({ send: { next: 4, runs: 4 } });
    expect(decide(g, 'revoked', s({ pinned: 0, runs: null, current: 4 }), null, true)).toMatchObject({ send: { next: 0, runs: 0 } });
  });

  it('carries a waiting pin change into the proposal message (r3)', () => {
    expect(decide(p(), 'proposed', s({ pinPending: true }), null)).toMatchObject({ send: { pinPending: true } });
    expect(decide(p(), 'proposed', s({ pinPending: null }), null)).toMatchObject({ send: { pinPending: null } });
  });
});

describe('noticesDue', () => {
  const p = (over: Partial<ProposalRow>): ProposalRow => ({
    proposal_key: 'k',
    kind: 'current',
    version_id: 3,
    successor_id: 0,
    executable_at: NOW + DAY,
    state: 'pending',
    opened_at: NOW - DAY,
    closed_at: null,
    ...over,
  });
  it('puts the guardian notice first, then proposals, then reminders, and drops what is past or stale', () => {
    const due = noticesDue(
      [
        p({ proposal_key: 'w', state: 'withdrawn', closed_at: NOW - DAY }),
        p({ proposal_key: 'old', state: 'withdrawn', closed_at: NOW - CODE_NOTICE_WINDOW_SECONDS - 1 }),
        p({ proposal_key: 'past', executable_at: NOW }),
        p({ proposal_key: 'soon' }),
        p({ proposal_key: 'far', executable_at: NOW + CODE_REMINDER_LEAD_SECONDS + 1 }),
        p({ proposal_key: 'g', kind: 'guardian', state: 'applied', closed_at: NOW - DAY }),
      ],
      NOW,
    );
    expect(due.map((x) => `${x.proposal.proposal_key}:${x.notice}`)).toEqual(['g:revoked', 'soon:proposed', 'far:proposed', 'soon:reminder', 'w:withdrawn']);
  });
});

describe('runVaultCodePass', () => {
  it('reads the registry rows of finished blocks only, from the registry only', async () => {
    const { d1, db } = sqliteD1();
    registry(db, 10, 'CurrentVaultVersionProposed', { id: '3', executableAt: String(NOW + 7 * DAY) });
    registry(db, 11, 'CurrentVaultVersionProposed', { id: '9', executableAt: String(NOW + 7 * DAY) }, NOW, wallet(77));
    registry(db, 2_000_000, 'VaultCodeProposalCancelled', { kind: '1', id: '3', by: wallet(1) });
    const r = await runVaultCodePass(deps(d1).d);
    expect(r.read).toBe(1);
    const rows = db.prepare(`SELECT kind, version_id, state FROM vault_code_proposal`).all();
    expect(rows).toEqual([{ kind: 'current', version_id: 3, state: 'pending' }]);
    // The cancellation's block is finished: it closes the proposal.
    db.prepare(`UPDATE indexer_cursor SET last_block = 2000000`).run();
    await runVaultCodePass(deps(d1).d);
    expect(db.prepare(`SELECT state FROM vault_code_proposal`).get()).toEqual({ state: 'withdrawn' });
  });

  it('does nothing on a network without a registry', async () => {
    const { d1, db } = sqliteD1();
    registry(db, 10, 'CurrentVaultVersionProposed', { id: '3', executableAt: String(NOW + 7 * DAY) });
    expect((await runVaultCodePass(deps(d1, { beacon: null }).d)).read).toBe(0);
  });

  it('tells protected accounts first, then the rest, each once, and respects vault alerts off', async () => {
    const { d1, db } = sqliteD1();
    for (let n = 1; n <= 6; n++) owner(db, n, n === 2 ? 0 : null);
    protectedHint(db, 5, 3);
    protectedHint(db, 6, 3);
    protectedHint(db, 6, 4, 'ProtectionDisabled');
    // No vault: never a candidate.
    db.prepare(
      `INSERT INTO user_thresholds (wallet, chain_id, warn_hf, alert_hf, critical_hf, created_at, updated_at) VALUES (?, ?, 1.5, 1.2, 1.05, 0, 0)`,
    ).run(wallet(40), CHAIN);
    registry(db, 10, 'CurrentVaultVersionProposed', { id: '3', executableAt: String(NOW + 7 * DAY) });
    const first = deps(d1);
    await runVaultCodePass(first.d);
    expect(first.sent.map((s) => s.wallet)).toEqual([wallet(5), wallet(1), wallet(3), wallet(4)]);
    expect(first.pushed).toHaveLength(4);
    const text = renderTelegramAlert(first.sent[0]!.alert, { locale: null, chainName: 'Base Sepolia', appOrigin: 'https://app' }).text;
    expect(text).toContain('version 3');
    const second = deps(d1);
    await runVaultCodePass(second.d);
    expect(second.sent.map((s) => s.wallet)).toEqual([wallet(6)]);
    const third = deps(d1);
    await runVaultCodePass(third.d);
    expect(third.sent).toHaveLength(0);
  });

  it('waits while the indexer reads the network again, and tells nobody a second time after it', async () => {
    const { d1, db } = sqliteD1();
    owner(db, 1);
    registry(db, 10, 'CurrentVaultVersionProposed', { id: '3', executableAt: String(NOW + 7 * DAY) });
    const before = deps(d1);
    await runVaultCodePass(before.d);
    expect(before.sent).toHaveLength(1);

    // The rebuild clears what is read again and keeps who was told.
    db.prepare(`UPDATE indexer_deployment SET replay_reason = 'rebuild'`).run();
    db.exec(`DELETE FROM vault_code_alert_cursor; DELETE FROM vault_code_proposal`);
    owner(db, 2);
    const during = deps(d1);
    await runVaultCodePass(during.d);
    expect(during.sent).toEqual([]);
    expect(db.prepare(`SELECT COUNT(*) AS n FROM vault_code_alert_cursor`).get()).toEqual({ n: 0 });

    db.prepare(`UPDATE indexer_deployment SET replay_reason = NULL`).run();
    const after = deps(d1);
    await runVaultCodePass(after.d);
    expect(after.sent.map((s) => s.wallet)).toEqual([wallet(2)]);
    expect(after.pushed.map((s) => s.wallet)).toEqual([wallet(2)]);
  });

  it('tells of the proposal that took the place of one a reorganisation removed', async () => {
    const { d1, db } = sqliteD1();
    owner(db, 1);
    registry(db, 10, 'CurrentVaultVersionProposed', { id: '3', executableAt: String(NOW + 7 * DAY) });
    const before = deps(d1);
    await runVaultCodePass(before.d);
    expect(before.sent).toHaveLength(1);

    // The rebuild reads another event at the same block and position.
    db.exec(`DELETE FROM vault_code_alert_cursor; DELETE FROM vault_code_proposal`);
    db.prepare(`UPDATE chain_event_log SET tx_hash = ?, args_json = ?`).run(tx(999), JSON.stringify({ id: '4', executableAt: String(NOW + 7 * DAY) }));
    const after = deps(d1);
    await runVaultCodePass(after.d);
    expect(after.sent.map((s) => s.wallet)).toEqual([wallet(1)]);
    expect(renderTelegramAlert(after.sent[0]!.alert, { locale: null, chainName: 'Base Sepolia', appOrigin: 'https://app' }).text).toContain('version 4');
  });

  it('retries a Telegram send without repeating Push, and gives up after the last attempt', async () => {
    const { d1, db } = sqliteD1();
    owner(db, 1);
    registry(db, 10, 'CurrentVaultVersionProposed', { id: '3', executableAt: String(NOW + 7 * DAY) });
    let pushes = 0;
    for (let i = 0; i < CODE_MAX_ATTEMPTS + 2; i++) {
      const x = deps(d1, { telegram: () => 'retry' });
      await runVaultCodePass(x.d);
      pushes += x.pushed.length;
    }
    expect(pushes).toBe(1);
    const row = db.prepare(`SELECT outcome, attempts FROM vault_code_alert_sent`).get() as { outcome: string; attempts: number };
    expect(row).toEqual({ outcome: 'sent', attempts: CODE_MAX_ATTEMPTS });
  });

  it('tells of a withdrawn proposal exactly the owners it reached', async () => {
    const { d1, db } = sqliteD1();
    owner(db, 1);
    owner(db, 2);
    registry(db, 10, 'CurrentVaultVersionProposed', { id: '3', executableAt: String(NOW + 7 * DAY) });
    // Owner 2 has neither a chat nor Push this time: nothing reached them.
    const x = deps(d1, { noChat: new Set([wallet(2)]) });
    x.d.push = undefined;
    await runVaultCodePass(x.d);
    expect(x.sent.map((s) => s.wallet)).toEqual([wallet(1)]);
    registry(db, 20, 'VaultCodeProposalCancelled', { kind: '1', id: '3', by: wallet(9) });
    const y = deps(d1);
    await runVaultCodePass(y.d);
    expect(y.sent.map((s) => [s.wallet, s.alert.alert.kind === 'vaultCode' && s.alert.alert.notice])).toEqual([[wallet(1), 'withdrawn']]);
  });

  it('counts an owner as told only when a channel actually sent (r2)', async () => {
    const { d1, db } = sqliteD1();
    owner(db, 1);
    registry(db, 10, 'CurrentVaultVersionProposed', { id: '3', executableAt: String(NOW + 7 * DAY) });
    // No chat, and not opted in to Push: nothing reached the owner.
    await runVaultCodePass(deps(d1, { noChat: new Set([wallet(1)]), pushOff: new Set([wallet(1)]) }).d);
    expect(db.prepare(`SELECT told, outcome FROM vault_code_alert_sent`).get()).toEqual({ told: 0, outcome: 'sent' });
    // They link a chat, then the proposal is cancelled: no withdrawal notice.
    registry(db, 20, 'VaultCodeProposalCancelled', { kind: '1', id: '3', by: wallet(9) });
    const y = deps(d1);
    await runVaultCodePass(y.d);
    expect(y.sent).toHaveLength(0);
  });

  it('reminds a protected owner whose vault will move, 48 hours ahead', async () => {
    const { d1, db } = sqliteD1();
    owner(db, 1);
    owner(db, 2);
    owner(db, 3);
    registry(db, 10, 'CurrentVaultVersionProposed', { id: '3', executableAt: String(NOW + CODE_REMINDER_LEAD_SECONDS - 60) });
    const states = new Map<string, VaultCodeState>([[vaultOf(3), { runs: 2, pinned: 2, pinPending: false, pinDelay: 0, current: 2 }]]);
    const protectedOwners = new Set([wallet(1), wallet(3)]);
    // First the proposal reaches all three; then the reminder goes to owner 1
    // only (owner 2 is not protected, owner 3's vault stays on version 2).
    const all: Sent[] = [];
    for (let i = 0; i < 3; i++) {
      const x = deps(d1, { states, protectedOwners });
      await runVaultCodePass(x.d);
      all.push(...x.sent);
    }
    const reminders = all.filter((s) => s.alert.alert.kind === 'vaultCode' && s.alert.alert.notice === 'reminder');
    expect(reminders.map((s) => s.wallet)).toEqual([wallet(1)]);
  });

  it('tells of a guardian withdrawal the vaults that ran it, and nothing past the window', async () => {
    const { d1, db } = sqliteD1();
    owner(db, 1);
    owner(db, 2);
    // Owner 2's vault was set to stay on version 2 when the guardian withdrew it.
    registry(db, 5, 'VaultVersionPinned', { vault: vaultOf(2).toUpperCase().replace('0X', '0x'), id: '2' });
    registry(db, 10, 'VaultVersionRevoked', { id: '2', successorId: '0', byGuardian: true });
    const states = new Map<string, VaultCodeState>([[vaultOf(2), { runs: 3, pinned: 2, pinPending: false, pinDelay: 0, current: 3 }]]);
    const x = deps(d1, { states });
    await runVaultCodePass(x.d);
    expect(x.sent.map((s) => s.wallet)).toEqual([wallet(2)]);
    expect(x.sent[0]!.alert.alert).toMatchObject({ notice: 'revoked', change: 'guardian', version: 2, next: 3 });
    const { d1: d2, db: db2 } = sqliteD1();
    owner(db2, 2);
    registry(db2, 10, 'VaultVersionRevoked', { id: '2', successorId: '0', byGuardian: true }, NOW - CODE_NOTICE_WINDOW_SECONDS - 1);
    const y = deps(d2, { states });
    await runVaultCodePass(y.d);
    expect(y.sent).toHaveLength(0);
  });

  it('reads who ran a withdrawn version from the history at the withdrawal, not today (r3)', async () => {
    const { d1, db } = sqliteD1();
    const d = deps(d1).d;
    const vault = vaultOf(1);
    const at = (block: number, log: number, over: Partial<ProposalRow> = {}): ProposalRow => ({
      proposal_key: `${block}:${log}:${tx(block)}`,
      kind: 'guardian',
      version_id: 2,
      successor_id: 0,
      executable_at: NOW,
      state: 'applied',
      opened_at: NOW,
      closed_at: NOW,
      ...over,
    });
    const c = { vault, created_block: 1, created_log: 0 };
    // Pinned to 2, then unpinned after the withdrawal: it ran 2.
    registry(db, 10, 'VaultVersionPinned', { vault, id: '2' });
    registry(db, 30, 'VaultVersionUnpinned', { vault });
    expect(await ranAtWithdrawal(d, c, at(20, 0))).toBe(true);
    // Created after the withdrawal: it never ran it.
    expect(await ranAtWithdrawal(d, { ...c, created_block: 25 }, at(20, 0))).toBe(false);
    // Unpinned when a non-current version was withdrawn: it ran the current one.
    expect(await ranAtWithdrawal(d, c, at(40, 0))).toBe(false);
    // Unpinned when the current version was withdrawn (a successor named): it ran it.
    expect(await ranAtWithdrawal(d, c, at(40, 0, { successor_id: 3 }))).toBe(true);
    // Pinned to 1, which had been withdrawn earlier: it ran the current version.
    registry(db, 50, 'VaultVersionPinned', { vault, id: '1' });
    expect(await ranAtWithdrawal(d, c, at(60, 0, { successor_id: 3 }))).toBe(false);
    registry(db, 55, 'VaultVersionRevoked', { id: '1', successorId: '0', byGuardian: false });
    expect(await ranAtWithdrawal(d, c, at(60, 0, { successor_id: 3 }))).toBe(true);
  });

  it('shares each tick across the notices due, so an emergency notice never waits behind a proposal (r4)', async () => {
    const { d1, db } = sqliteD1();
    for (let n = 1; n <= 6; n++) owner(db, n);
    registry(db, 10, 'CurrentVaultVersionProposed', { id: '3', executableAt: String(NOW + 7 * DAY) });
    registry(db, 11, 'VaultVersionRevoked', { id: '2', successorId: '1', byGuardian: true });
    const x = deps(d1);
    await runVaultCodePass(x.d);
    const notices = x.sent.map((s) => (s.alert.alert.kind === 'vaultCode' ? s.alert.alert.notice : ''));
    expect(notices.filter((n) => n === 'revoked')).toHaveLength(2);
    expect(notices.filter((n) => n === 'proposed')).toHaveLength(2);
    // Once one notice runs dry, the next tick gives its room to the other.
    const y = deps(d1);
    await runVaultCodePass(y.d);
    expect(y.sent).toHaveLength(4);
  });

  it('announces nothing until the registry history is read through (r3)', async () => {
    const { d1, db } = sqliteD1();
    owner(db, 1);
    // A page of cancellations of nothing, then a proposal and its cancellation.
    for (let n = 0; n < CODE_ROWS_PER_TICK - 1; n++) registry(db, 10 + n, 'VaultCodeProposalCancelled', { kind: '2', id: String(100 + n), by: wallet(9) });
    registry(db, 100, 'CurrentVaultVersionProposed', { id: '3', executableAt: String(NOW + 7 * DAY) });
    registry(db, 101, 'VaultCodeProposalCancelled', { kind: '1', id: '3', by: wallet(9) });
    const x = deps(d1);
    await runVaultCodePass(x.d);
    expect(x.sent).toHaveLength(0);
    const y = deps(d1);
    await runVaultCodePass(y.d);
    expect(y.sent).toHaveLength(0);
    expect(db.prepare(`SELECT state FROM vault_code_proposal`).get()).toEqual({ state: 'withdrawn' });
  });

  it('ends every waiting change a guardian withdrawal leaves unable to apply (VLT-224, r1)', async () => {
    const make = async (events: [number, string, Record<string, unknown>][]) => {
      const { d1, db } = sqliteD1();
      for (const [b, name, args] of events) registry(db, b, name, args);
      await runVaultCodePass(deps(d1).d);
      return db.prepare(`SELECT kind, version_id, state FROM vault_code_proposal WHERE kind <> 'guardian' ORDER BY proposal_key`).all();
    };
    const at = String(NOW + 7 * DAY);
    // Making the withdrawn version current.
    expect(await make([[10, 'CurrentVaultVersionProposed', { id: '3', executableAt: at }], [11, 'VaultVersionRevoked', { id: '3', successorId: '0', byGuardian: true }]])).toEqual([
      { kind: 'current', version_id: 3, state: 'withdrawn' },
    ]);
    // Withdrawing the current version onto the one the guardian withdrew.
    expect(
      await make([[10, 'VaultRevokeProposed', { id: '2', successorId: '3', executableAt: at }], [11, 'VaultVersionRevoked', { id: '3', successorId: '0', byGuardian: true }]]),
    ).toEqual([{ kind: 'revoke', version_id: 2, state: 'withdrawn' }]);
    // Withdrawing the version the guardian made current.
    expect(
      await make([
        [10, 'VaultRevokeProposed', { id: '4', successorId: '0', executableAt: at }],
        [11, 'CurrentVaultVersionSet', { oldId: '2', newId: '4' }],
        [12, 'VaultVersionRevoked', { id: '2', successorId: '4', byGuardian: true }],
      ]),
    ).toEqual([{ kind: 'revoke', version_id: 4, state: 'withdrawn' }]);
    // A waiting withdrawal of the same version is overtaken: applied.
    expect(await make([[10, 'VaultRevokeProposed', { id: '1', successorId: '0', executableAt: at }], [11, 'VaultVersionRevoked', { id: '1', successorId: '0', byGuardian: true }]])).toEqual([
      { kind: 'revoke', version_id: 1, state: 'applied' },
    ]);
  });

  it('keeps what an earlier attempt delivered when a retry cannot read the vault (r1)', async () => {
    const { d1, db } = sqliteD1();
    owner(db, 1);
    registry(db, 10, 'CurrentVaultVersionProposed', { id: '3', executableAt: String(NOW + 7 * DAY) });
    registry(db, 11, 'VaultRevokeProposed', { id: '2', successorId: '0', executableAt: String(NOW + 7 * DAY) });
    // Push went, Telegram must be retried: told = 1, telegram_done = 0.
    await runVaultCodePass(deps(d1, { telegram: () => 'retry' }).d);
    const key = `SELECT telegram_done, push_done, told, outcome FROM vault_code_alert_sent WHERE notice = 'proposed' AND proposal_key = (SELECT proposal_key FROM vault_code_proposal WHERE kind = 'revoke')`;
    expect(db.prepare(key).get()).toEqual({ telegram_done: 0, push_done: 1, told: 1, outcome: 'retry' });
    // The next attempt cannot read the vault: the delivered state is kept.
    const unread = new Map<string, VaultCodeState>([[vaultOf(1), { runs: null, pinned: null, pinPending: null, pinDelay: null, current: null }]]);
    await runVaultCodePass(deps(d1, { states: unread }).d);
    expect(db.prepare(key).get()).toEqual({ telegram_done: 0, push_done: 1, told: 1, outcome: 'retry' });
  });

  it('announces nothing about a proposal already past, read late', async () => {
    const { d1, db } = sqliteD1();
    owner(db, 1);
    registry(db, 10, 'CurrentVaultVersionProposed', { id: '3', executableAt: String(NOW - 1) }, NOW - 8 * DAY);
    const x = deps(d1);
    await runVaultCodePass(x.d);
    expect(x.sent).toHaveLength(0);
  });

  it('stops when the budget runs out and leaves the rest for the next tick', async () => {
    const { d1, db } = sqliteD1();
    for (let n = 1; n <= 3; n++) owner(db, n);
    registry(db, 10, 'CurrentVaultVersionProposed', { id: '3', executableAt: String(NOW + 7 * DAY) });
    const x = deps(d1);
    x.d.budget = newAlertBudget(5 + 2 + 7); // open, one notice, one owner
    await runVaultCodePass(x.d);
    expect(x.sent).toHaveLength(1);
    const y = deps(d1);
    await runVaultCodePass(y.d);
    expect(y.sent).toHaveLength(2);
  });
});
