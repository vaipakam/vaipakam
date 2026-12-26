/**
 * #4795 — the private per-machine status: the updater record, the machine
 * rows, the problem rule the lease holder alerts on, the per-network read
 * from the decision record, and the holder's step itself.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import {
  formatOpsStatus,
  machineProblemKeys,
  machineProblems,
  parseUpdateRecord,
  readMachines,
  readNetworkStatus,
  recordReadiness,
  recordTickRole,
  setUpdateRecordReader,
  type MachineRow,
} from '../src/machineStatus';
import { opsStatusOn, recordDecline, runMachineStatus, type MachineStatusDeps } from '../src/machineStatusPass';
import type { Env } from '../src/env';
import { createSqliteD1 } from './helpers/sqliteD1';

const ddl = (f: string) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8');
const MACHINE = `${ddl('0024_keeper_machine.sql')};\n${ddl('0026_keeper_machine_providers.sql')}`;
const RECORD = ddl('0012_keeper_decision_record.sql');

const MIN = 60_000;
const NOW = 1_800_000_000_000;

function row(over: Partial<MachineRow>): MachineRow {
  return {
    runnerId: 'host:standby',
    role: null,
    roleNote: null,
    build: 'abc',
    signer: null,
    providers: null,
    tickAt: null,
    updateAt: NOW - MIN,
    updateResult: 'success',
    ready: true,
    readyNote: 'ready',
    readyAt: NOW - MIN,
    ...over,
  };
}

afterEach(() => setUpdateRecordReader(() => null));

describe('parseUpdateRecord', () => {
  it('reads the line the update unit writes', () => {
    expect(parseUpdateRecord('1800000000 success 0\n')).toEqual({ at: 1_800_000_000_000, result: 'success' });
    expect(parseUpdateRecord('1800000000 exit-code 1')).toEqual({ at: 1_800_000_000_000, result: 'exit-code' });
  });
  it('reads anything else as unknown, never as a success', () => {
    for (const bad of [null, undefined, '', 'success', 'yesterday success 0', '1800000000 SUCCESS 0', '1800000000 success 0 extra']) {
      expect(parseUpdateRecord(bad as string), String(bad)).toBeNull();
    }
  });
});

describe('machineProblems', () => {
  it('finds nothing wrong with a fresh, ready standby', () => {
    expect(machineProblems([row({})], 'host:primary', NOW)).toEqual([]);
  });
  it('names a standby that is not ready, with its reason', () => {
    const p = machineProblems([row({ ready: false, readyNote: 'Base Sepolia (84532) RPC did not answer' })], 'host:primary', NOW);
    expect(p.map((x) => x.key)).toEqual(['keeper-machine-not-ready:host:standby']);
    expect(p[0]?.text).toContain('Base Sepolia (84532) RPC did not answer');
  });
  it('names a standby that stopped reporting, instead of its old verdict', () => {
    const p = machineProblems([row({ ready: false, readyAt: NOW - 20 * MIN, updateAt: NOW - 20 * MIN })], 'host:primary', NOW);
    expect(p.map((x) => x.key)).toEqual(['keeper-machine-silent:host:standby']);
  });
  it('never judges the holder by the standby rule', () => {
    expect(machineProblems([row({ runnerId: 'host:primary', ready: false, readyAt: NOW - 60 * MIN, tickAt: NOW })], 'host:primary', NOW)).toEqual([]);
  });
  it('names an updater that failed, on any machine', () => {
    const p = machineProblems([row({ runnerId: 'host:primary', updateResult: 'exit-code', tickAt: NOW, readyAt: null })], 'host:primary', NOW);
    expect(p.map((x) => x.key)).toEqual(['keeper-machine-update-failed:host:primary']);
  });
  it('names an updater that stopped, but only from a row that is itself fresh', () => {
    const stale = row({ runnerId: 'host:primary', tickAt: NOW, readyAt: null, updateAt: NOW - 30 * MIN });
    expect(machineProblems([stale], 'host:primary', NOW).map((x) => x.key)).toEqual(['keeper-machine-update-silent:host:primary']);
    const gone = row({ runnerId: 'host:old', tickAt: NOW - 120 * MIN, readyAt: null, updateAt: NOW - 120 * MIN });
    expect(machineProblems([gone], 'host:primary', NOW)).toEqual([]);
  });
  it('lists every key a machine can raise, for clearing', () => {
    expect(machineProblemKeys('host:a')).toEqual([
      'keeper-machine-silent:host:a',
      'keeper-machine-not-ready:host:a',
      'keeper-machine-update-failed:host:a',
      'keeper-machine-update-silent:host:a',
    ]);
  });
});

describe('keeper_machine rows', () => {
  it('records the holder, keeps its signer and updater record through a decline, and stores readiness beside them', async () => {
    const { d1 } = createSqliteD1([MACHINE]);
    const db = d1 as unknown as D1Database;
    await recordTickRole(db, { runnerId: 'host:a', role: 'holder', roleNote: null, build: 'b1', signer: '0xABCD', providers: '84532 2/2', nowMs: NOW, update: { at: NOW - MIN, result: 'success' } });
    expect((await readMachines(db))[0]?.providers).toBe('84532 2/2');
    await recordTickRole(db, { runnerId: 'host:a', role: 'declined', roleNote: 'runner "host:b" holds the one-runner lease', build: 'b2', signer: null, providers: null, nowMs: NOW + MIN, update: null });
    await recordReadiness(db, { runnerId: 'host:b', build: 'b2', ready: false, note: 'no updater record', nowMs: NOW, update: null });
    const rows = await readMachines(db);
    expect(rows).toHaveLength(2);
    const a = rows.find((r) => r.runnerId === 'host:a');
    expect(a).toMatchObject({ role: 'declined', build: 'b2', signer: '0xabcd', tickAt: NOW + MIN, updateAt: NOW - MIN, updateResult: 'success' });
    expect(rows.find((r) => r.runnerId === 'host:b')).toMatchObject({ ready: false, readyNote: 'no updater record', readyAt: NOW, role: null });
  });
  it('never throws on a failed write', async () => {
    const { d1 } = createSqliteD1([]); // no table
    expect(await recordTickRole(d1 as unknown as D1Database, { runnerId: 'x', role: 'holder', roleNote: null, build: 'b', signer: null, providers: null, nowMs: NOW, update: null })).toBe(false);
  });
});

describe('readNetworkStatus', () => {
  it('reads the last scan, last finished run, last accepted send and last skip per network', async () => {
    const { d1, db } = createSqliteD1([RECORD]);
    db.exec(`
      INSERT INTO keeper_pass_run (pass, chains, switch, held_by, started_at, ended_at, ended, failure, reads, build) VALUES
        ('liquidator', '84532,421614', 'on', 'h', ${NOW - 10 * MIN}, ${NOW - 9 * MIN}, 'done', NULL, '[]', 'b'),
        ('liquidator', '84532,421614', 'on', 'h', ${NOW - 2 * MIN}, ${NOW - MIN}, 'failed', 'rpc', '[]', 'b'),
        ('graceDefault', '421614', 'on', 'h', ${NOW - 3 * MIN}, ${NOW - 3 * MIN}, 'done', NULL, '[]', 'b');
      INSERT INTO keeper_send (chain_id, diamond, pass, step, subject, attributed, selector, tx, answered, sent_at) VALUES
        (84532, '0xd', 'liquidator', 's', '1', 1, '0x1', '0xaaa', 1, ${NOW - 5 * MIN}),
        (84532, '0xd', 'liquidator', 's', '2', 1, '0x1', '0xbbb', 0, ${NOW - MIN});
      INSERT INTO keeper_decision_history (chain_id, diamond, pass, step, subject, outcome, reason, tx, since, last_seen, seen) VALUES
        (84532, '0xd', 'liquidator', 'quote', '7', 'skipped', 'NoQuote', NULL, ${NOW - 30 * MIN}, ${NOW - 20 * MIN}, 3),
        (84532, '0xd', 'liquidator', 'quote', '8', 'refused', 'HealthFactorAboveOne', NULL, ${NOW - 4 * MIN}, ${NOW - 4 * MIN}, 1);
    `);
    const [base, arb] = await readNetworkStatus(d1 as unknown as D1Database, [84532, 421614]);
    expect(base?.passes).toEqual([{ pass: 'liquidator', lastRunAt: NOW - MIN, lastRunEnded: 'failed', lastDoneAt: NOW - 9 * MIN }]);
    // The send with no RPC answer is not a send the network accepted.
    expect(base?.lastSend).toEqual({ at: NOW - 5 * MIN, pass: 'liquidator', tx: '0xaaa' });
    expect(base?.skips).toEqual([{ pass: 'liquidator', step: 'quote', outcome: 'refused', reason: 'HealthFactorAboveOne', at: NOW - 4 * MIN }]);
    expect(arb?.passes.map((p) => p.pass)).toEqual(['graceDefault', 'liquidator']);
    expect(arb?.lastSend).toBeNull();

    const text = formatOpsStatus(
      [row({ runnerId: 'host:a', role: 'holder', tickAt: NOW, signer: '0xabc' })],
      { holder: 'host:a', expiresAt: NOW + 8 * MIN },
      [base!, arb!],
      NOW,
    ).join('\n');
    expect(text).toContain('Keeper lease: held by "host:a" (runs out 8 min from now unless renewed)');
    expect(text).toContain('host:a: held the lease at its last tick');
    expect(text).toContain('liquidator: last scan of this network 1 min ago (failed); last finished 9 min ago');
    expect(text).toContain('last accepted send: 5 min ago by liquidator (0xaaa)');
    expect(text).toContain('Network 421614:\n  last accepted send: none recorded');
    expect(text).not.toMatch(/delivered|your loan/i);
  });
});

describe('the lease in the status', () => {
  it('takes the current holder from the lease row, never from a stopped machine\'s last role', () => {
    const machines = [
      row({ runnerId: 'host:primary', role: 'holder', tickAt: NOW - 30 * MIN }),
      row({ runnerId: 'host:standby', role: 'holder', tickAt: NOW - MIN }),
    ];
    const taken = formatOpsStatus(machines, { holder: 'host:standby', expiresAt: NOW + 9 * MIN }, [], NOW).join('\n');
    expect(taken).toContain('Keeper lease: held by "host:standby"');
    expect(taken).not.toContain('holds the lease');
    expect(taken).toContain('host:primary: held the lease at its last tick; build abc; last tick 30 min ago');
    expect(formatOpsStatus(machines, { holder: 'host:primary', expiresAt: NOW - 5 * MIN }, [], NOW)[0]).toBe(
      'Keeper lease: LAPSED 5 min ago (last holder "host:primary"); the keeper is running nowhere',
    );
    expect(formatOpsStatus(machines, null, [], NOW)[0]).toContain('never held');
    expect(formatOpsStatus(machines, 'network error', [], NOW)[0]).toBe('Keeper lease: not read (network error)');
  });
});

describe('readNetworkStatus per network', () => {
  it('reads each network from the runs that served it, not from the pass\'s latest run anywhere', async () => {
    const { d1, db } = createSqliteD1([RECORD]);
    db.exec(`
      INSERT INTO keeper_pass_run (pass, chains, switch, held_by, started_at, ended_at, ended, failure, reads, build) VALUES
        ('liquidator', '8453,84532', 'on', 'h', ${NOW - 20 * MIN}, ${NOW - 19 * MIN}, 'done', NULL, '[]', 'b'),
        ('liquidator', '84532', 'on', 'h', ${NOW - 10 * MIN}, ${NOW - 9 * MIN}, 'failed', 'rpc', '[]', 'b'),
        ('liquidator', '421614', 'on', 'h', ${NOW - 2 * MIN}, ${NOW - MIN}, 'done', NULL, '[]', 'b');
    `);
    const [base, arb, mainnetBase] = await readNetworkStatus(d1 as unknown as D1Database, [84532, 421614, 8453]);
    // Base Sepolia's latest run is its own failed one, and its last finish the
    // shared run, though a later run on another network finished.
    expect(base?.passes).toEqual([{ pass: 'liquidator', lastRunAt: NOW - 9 * MIN, lastRunEnded: 'failed', lastDoneAt: NOW - 19 * MIN }]);
    expect(arb?.passes).toEqual([{ pass: 'liquidator', lastRunAt: NOW - MIN, lastRunEnded: 'done', lastDoneAt: NOW - MIN }]);
    // 8453 is matched as a whole id, never as a prefix of 84532.
    expect(mainnetBase?.passes).toEqual([{ pass: 'liquidator', lastRunAt: NOW - 19 * MIN, lastRunEnded: 'done', lastDoneAt: NOW - 19 * MIN }]);
  });
});

describe('the holder step', () => {
  const env = { KEEPER_PRIVATE_KEY: `0x${'11'.repeat(32)}` } as unknown as Env;
  function deps(rows: MachineRow[]) {
    const sent: string[] = [];
    const cleared: string[][] = [];
    const recorded: unknown[] = [];
    const d: MachineStatusDeps = {
      record: async (_db, r) => {
        recorded.push(r);
        return true;
      },
      read: async () => rows,
      send: async (_e, key) => {
        sent.push(key);
        return 'sent';
      },
      clear: async (_e, keys) => {
        cleared.push([...keys]);
      },
    };
    return { d, sent, cleared, recorded };
  }

  it('records itself as holder with its signing address and the updater record', async () => {
    setUpdateRecordReader(() => ({ at: NOW - MIN, result: 'success' }));
    const { d, recorded } = deps([]);
    await runMachineStatus(env, {} as D1Database, 'host:primary', NOW, d);
    expect(recorded[0]).toMatchObject({ runnerId: 'host:primary', role: 'holder', update: { at: NOW - MIN, result: 'success' } });
    expect((recorded[0] as { signer: string }).signer).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });

  it('alerts each problem and clears every other key', async () => {
    const { d, sent, cleared } = deps([row({ ready: false, readyNote: 'KEEPER_ENABLED is off here' }), row({ runnerId: 'host:primary', tickAt: NOW, readyAt: null })]);
    const r = await runMachineStatus(env, {} as D1Database, 'host:primary', NOW, d);
    expect(sent).toEqual(['keeper-machine-not-ready:host:standby']);
    expect(r.alerted).toEqual(sent);
    expect(cleared[0]).not.toContain('keeper-machine-not-ready:host:standby');
    expect(cleared[0]).toContain('keeper-machine-silent:host:standby');
    expect(cleared[0]).toContain('keeper-machine-update-failed:host:primary');
  });

  it('records a decline with the holder named and no signer', async () => {
    const { d1 } = createSqliteD1([MACHINE]);
    await recordDecline(d1 as unknown as D1Database, 'host:b', 'runner "host:a" holds the one-runner lease until …', NOW);
    const [b] = await readMachines(d1 as unknown as D1Database);
    expect(b).toMatchObject({ runnerId: 'host:b', role: 'declined', signer: null });
    expect(b?.roleNote).toContain('host:a');
  });

  it('reads the flag as the pass gates do', () => {
    expect(opsStatusOn({ OPS_STATUS_ENABLED: 'true' })).toBe(true);
    expect(opsStatusOn({ OPS_STATUS_ENABLED: '1' })).toBe(true);
    expect(opsStatusOn({ OPS_STATUS_ENABLED: 'True' })).toBe(false);
    expect(opsStatusOn({})).toBe(false);
  });
});
