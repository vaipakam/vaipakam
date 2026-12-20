/**
 * #4795 — the standby readiness check: the rule, the RPC probe, and that a
 * run reads the lease without ever claiming it.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assessReadiness, readinessArmed, readLease, readServedNetworks, readSwitchDiff, rpcChainProblem, runReadiness, UPDATE_FRESH_MS, type ReadinessFacts } from '../host/readinessHost';
import { createSqliteD1 } from './helpers/sqliteD1';

const NOW = 1_800_000_000_000;
const MIN = 60_000;

function facts(over: Partial<ReadinessFacts> = {}): ReadinessFacts {
  return {
    selfId: 'host:standby',
    nowMs: NOW,
    schemaProblem: null,
    lease: { holder: 'host:primary', expiresAt: NOW + 5 * MIN },
    keeperEnabled: true,
    keyProblem: null,
    signer: '0x00000000000000000000000000000000000000aA',
    holderSigner: '0x00000000000000000000000000000000000000aa',
    networks: [{ id: 84532, name: 'Base Sepolia', problem: null }],
    servedNetworks: [84532],
    update: { at: NOW - MIN, result: 'success' },
    switchDiff: [],
    ...over,
  };
}

describe('assessReadiness', () => {
  it('is ready when nothing stands in the way, and names the holder', () => {
    const v = assessReadiness(facts());
    expect(v).toMatchObject({ ready: true, leaseLapsed: false });
    expect(v.note).toBe('ready; lease held by "host:primary"');
  });

  it('lists every problem, not just the first', () => {
    const v = assessReadiness(
      facts({
        keeperEnabled: false,
        signer: '0x00000000000000000000000000000000000000bb',
        networks: [{ id: 84532, name: 'Base Sepolia', problem: 'did not answer (timed out)' }],
        update: { at: NOW - MIN, result: 'exit-code' },
        switchDiff: [{ name: 'GRACE_DEFAULT_ENABLED', recordedOn: true, selfOn: false }],
      }),
    );
    expect(v.ready).toBe(false);
    expect(v.note).toContain('KEEPER_ENABLED is off here');
    expect(v.note).toContain('the holder signs as 0x00000000000000000000000000000000000000aa');
    expect(v.note).toContain('Base Sepolia (84532) RPC did not answer (timed out)');
    expect(v.note).toContain('updater\'s last run ended "exit-code"');
    expect(v.note).toContain('GRACE_DEFAULT_ENABLED off here, on there');
  });

  it('reads an updater record older than four runs as stopped, and a missing one as a problem', () => {
    expect(assessReadiness(facts({ update: { at: NOW - UPDATE_FRESH_MS - MIN, result: 'success' } })).ready).toBe(false);
    expect(assessReadiness(facts({ update: null })).note).toContain('no updater record');
  });

  it('says the key was not compared when the holder recorded no address, without failing for it', () => {
    const v = assessReadiness(facts({ holderSigner: null }));
    expect(v.ready).toBe(true);
    expect(v.note).toContain('the key was not compared');
  });

  it('flags a lapsed lease: the keeper is running nowhere', () => {
    expect(assessReadiness(facts({ lease: { holder: 'host:primary', expiresAt: NOW - 3 * MIN } }))).toMatchObject({ leaseLapsed: true, ready: true });
    expect(assessReadiness(facts({ lease: null })).leaseLapsed).toBe(true);
    // An unread lease is a problem, never read as lapsed.
    expect(assessReadiness(facts({ lease: 'network error' }))).toMatchObject({ leaseLapsed: false, ready: false });
  });
});

describe('the networks the keeper serves', () => {
  it('is not ready when the keeper serves a network this machine has no RPC for', () => {
    const v = assessReadiness(facts({ servedNetworks: [84532, 421614, 97] }));
    expect(v.ready).toBe(false);
    expect(v.note).toContain('no RPC here for networks the keeper serves: 421614, 97');
  });
  it('says what it could not compare, without failing for it', () => {
    expect(assessReadiness(facts({ servedNetworks: 'no such table' }))).toMatchObject({ ready: true });
    expect(assessReadiness(facts({ servedNetworks: 'no such table' })).note).toContain('networks the keeper serves not compared (no such table)');
    expect(assessReadiness(facts({ servedNetworks: [] })).note).toContain('recorded no run in the last hour');
  });
  it('reads the served networks from recent runs only', async () => {
    const RECORD = readFileSync(new URL('../migrations/0012_keeper_decision_record.sql', import.meta.url), 'utf8');
    const { d1, db } = createSqliteD1([RECORD]);
    db.exec(`
      INSERT INTO keeper_pass_run (pass, chains, switch, held_by, started_at, ended_at, ended, failure, reads, build) VALUES
        ('liquidator', '84532,421614', 'on', 'h', ${NOW - 5 * MIN}, ${NOW - 4 * MIN}, 'done', NULL, '[]', 'b'),
        ('graceDefault', '97', 'on', 'h', ${NOW - 30 * MIN}, ${NOW - 30 * MIN}, 'done', NULL, '[]', 'b'),
        ('liquidator', '11155111', 'on', 'h', ${NOW - 120 * MIN}, ${NOW - 120 * MIN}, 'done', NULL, '[]', 'b');
    `);
    expect(await readServedNetworks(d1 as unknown as D1Database, NOW - 60 * MIN)).toEqual([97, 84532, 421614]);
    const { d1: empty } = createSqliteD1([]);
    expect(typeof (await readServedNetworks(empty as unknown as D1Database, NOW))).toBe('string');
  });
});

describe('rpcChainProblem', () => {
  const answer = (body: unknown, status = 200) =>
    (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  it('accepts the expected chain id', async () => {
    expect(await rpcChainProblem('https://rpc.example/KEY', 84532, answer({ result: '0x14a34' }))).toBeNull();
  });
  it('names a wrong chain, an HTTP refusal and a failure, never the URL', async () => {
    expect(await rpcChainProblem('https://rpc.example/KEY', 84532, answer({ result: '0x1' }))).toBe('names chain 1');
    expect(await rpcChainProblem('https://rpc.example/KEY', 84532, answer({}, 401))).toBe('answered HTTP 401');
    const failing = (async () => {
      throw new Error('connect ECONNREFUSED https://rpc.example/KEY');
    }) as unknown as typeof fetch;
    const p = await rpcChainProblem('https://rpc.example/KEY', 84532, failing);
    expect(p).toBe('did not answer (request failed)');
  });
});

describe('runReadiness', () => {
  it('does nothing unless armed', async () => {
    const lines: string[] = [];
    expect(readinessArmed({ STANDBY_READINESS_ENABLED: 'True' })).toBe(false);
    expect(await runReadiness({ vars: () => ({}), log: (l) => lines.push(l) })).toBe(0);
    expect(lines[0]).toContain('STANDBY_READINESS_ENABLED is not on');
  });

  it('refuses to run without its databases', async () => {
    const lines: string[] = [];
    expect(await runReadiness({ vars: () => ({ STANDBY_READINESS_ENABLED: 'true' }), log: (l) => lines.push(l) })).toBe(1);
    expect(lines[0]).toContain('cannot run');
  });

  it('never claims the lease: the source has no lease write', () => {
    const src = readFileSync(new URL('../host/readinessHost.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/claimRunnerLease|renewHeldLease|INSERT INTO keeper_runner_lease|UPDATE keeper_runner_lease/);
    expect(src).not.toMatch(/signGuarded|sendTransaction|writeContract/);
  });

  it('reads the lease row without changing it', async () => {
    const { d1, db } = createSqliteD1([readFileSync(new URL('../migrations/0009_keeper_runner_lease.sql', import.meta.url), 'utf8')]);
    const priv = d1 as unknown as D1Database;
    expect(await readLease(priv)).toBeNull();
    db.exec(`INSERT INTO keeper_runner_lease (lease, holder, acquired_at, renewed_at, expires_at) VALUES ('keeper', 'host:primary', ${NOW}, ${NOW}, ${NOW + 10 * MIN})`);
    expect(await readLease(priv)).toEqual({ holder: 'host:primary', expiresAt: NOW + 10 * MIN });
    expect(db.prepare('SELECT renewed_at FROM keeper_runner_lease').get()).toEqual({ renewed_at: NOW });
  });

  it('compares this machine\'s switches with the latest the keeper recorded, ignoring names this build does not know', async () => {
    const { d1, db } = createSqliteD1([readFileSync(new URL('../migrations/0012_keeper_decision_record.sql', import.meta.url), 'utf8')]);
    const priv = d1 as unknown as D1Database;
    expect(await readSwitchDiff(priv, { KEEPER_ENABLED: true })).toBe('the keeper has recorded no switches');
    db.exec(`INSERT INTO keeper_switch_history (name, is_on, kind, at) VALUES
      ('KEEPER_ENABLED', 1, 'start', 1), ('GRACE_DEFAULT_ENABLED', 0, 'start', 1), ('GRACE_DEFAULT_ENABLED', 1, 'change', 2),
      ('RETIRED_FLAG', 1, 'start', 1)`);
    expect(await readSwitchDiff(priv, { KEEPER_ENABLED: true, GRACE_DEFAULT_ENABLED: false })).toEqual([
      { name: 'GRACE_DEFAULT_ENABLED', recordedOn: true, selfOn: false },
    ]);
  });
});
