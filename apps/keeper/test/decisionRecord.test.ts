/**
 * #3920 — the keeper decision record (TroubleshootingPictureDesign §4.4 and
 * its acceptance items 6, 7, 8 and 15). Real SQL on the real keeper
 * migrations; the clock is injected so retention and the hourly
 * switched-off row are tested without waiting.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ContractFunctionRevertedError, encodeErrorResult, type Abi } from 'viem';
import { getDeployment } from '@vaipakam/contracts/deployments';
import {
  armDecisionRecord,
  DECISION_RETENTION_MS,
  flushDecisionCounts,
  noteRead,
  noteSend,
  noteSwitch,
  pruneDecisionRecord,
  recordDecision,
  recordedRun,
  recordSwitches,
  resetDecisionRecordForTest,
  setKeeperBuild,
  setRunSink,
  SWITCHED_OFF_ROW_INTERVAL_MS,
  withholdAddresses,
  withSubject,
} from '../src/decisionRecord';
import { StepSender } from '../src/stepSender';
import { listResetOnDiamondChange } from '../src/keeperEpoch';
import type { KeeperContext } from '../src/keeper';
import type { KeeperD1 } from '../src/env';
import { createKeeperD1 } from './helpers/schemas';

const CHAIN = 84532;
const DIAMOND = getDeployment(CHAIN)!.diamond;
const WALLET = '0x00000000000000000000000000000000000000ee';
const T0 = 1_800_000_000_000;

let clock = T0;
let keeper: ReturnType<typeof createKeeperD1>;
let db: KeeperD1;

function arm(): void {
  armDecisionRecord(db, [{ id: CHAIN, diamond: DIAMOND }], () => clock);
}

function rows<T>(sql: string, ...args: unknown[]): T[] {
  return keeper.db.prepare(sql).all(...(args as never[])) as T[];
}

beforeEach(() => {
  resetDecisionRecordForTest();
  keeper = createKeeperD1();
  db = keeper.d1 as unknown as KeeperD1;
  clock = T0;
  setKeeperBuild('abc123');
  arm();
});

afterEach(() => resetDecisionRecordForTest());

describe('decisions by change', () => {
  it('sixty identical sightings give one history row with a count of sixty; a changed reason adds a second', async () => {
    for (let i = 0; i < 60; i += 1) {
      clock = T0 + i * 60_000;
      // eslint-disable-next-line no-await-in-loop
      await recordedRun('graceDefault', async () => {
        recordDecision({ chainId: CHAIN, subject: 7, outcome: 'skipped', reason: 'not past grace' });
      });
    }
    await flushDecisionCounts(clock, true);
    let hist = rows<{ outcome: string; reason: string; seen: number; since: number; last_seen: number }>(
      'SELECT outcome, reason, seen, since, last_seen FROM keeper_decision_history ORDER BY id',
    );
    expect(hist).toEqual([{ outcome: 'skipped', reason: 'not past grace', seen: 60, since: T0, last_seen: T0 + 59 * 60_000 }]);

    clock += 60_000;
    await recordedRun('graceDefault', async () => {
      recordDecision({ chainId: CHAIN, subject: 7, outcome: 'skipped', reason: 'repaid since' });
    });
    hist = rows('SELECT outcome, reason, seen FROM keeper_decision_history ORDER BY id');
    expect(hist).toEqual([
      { outcome: 'skipped', reason: 'not past grace', seen: 60 },
      { outcome: 'skipped', reason: 'repaid since', seen: 1 },
    ]);
    const cur = rows<{ reason: string }>(
      `SELECT h.reason FROM keeper_decision d JOIN keeper_decision_history h ON h.id = d.history_id WHERE d.subject = '7'`,
    );
    expect(cur).toEqual([{ reason: 'repaid since' }]);
  });

  it('a restarted process carries on counting the stretch it finds open', async () => {
    await recordedRun('graceDefault', async () => {
      recordDecision({ chainId: CHAIN, subject: 7, outcome: 'skipped', reason: 'not past grace' });
    });
    resetDecisionRecordForTest();
    arm();
    clock += 60_000;
    await recordedRun('graceDefault', async () => {
      recordDecision({ chainId: CHAIN, subject: 7, outcome: 'skipped', reason: 'not past grace' });
    });
    await flushDecisionCounts(clock, true);
    expect(rows('SELECT seen FROM keeper_decision_history')).toEqual([{ seen: 2 }]);
  });
});

describe('the chain-only journal sink (#4850)', () => {
  it('journals each send the moment it is noted, before its pass ends, and the run when it ends', async () => {
    const events: string[] = [];
    setRunSink({
      send: (pass, send) => events.push(`send ${pass} ${send.tx}`),
      run: (run) => events.push(`run ${run.pass} ${run.sends.length}`),
    });
    await expect(
      recordedRun('graceDefault', async () => {
        noteSend(CHAIN, '0x' + 'ab'.repeat(32), '0x12345678', true);
        events.push('still running');
        throw new Error('crash after the send');
      }),
    ).rejects.toThrow('crash after the send');
    expect(events).toEqual([`send graceDefault 0x${'ab'.repeat(32)}`, 'still running', 'run graceDefault 1']);
    expect(rows('SELECT pass FROM keeper_pass_run')).toEqual([]);
  });
});

describe('pass runs', () => {
  it('a switched-off pass leaves a run row that says so, at most once an hour', async () => {
    const offRun = () =>
      recordedRun('graceDefault', async () => {
        noteSwitch('graceDefault', false, 'GRACE_DEFAULT_ENABLED unset');
      });
    await offRun();
    clock += 60_000;
    await offRun();
    let runs = rows<{ switch: string; ended: string; held_by: string; build: string }>(
      'SELECT switch, ended, held_by, build FROM keeper_pass_run',
    );
    expect(runs).toEqual([{ switch: 'off', ended: 'switched-off', held_by: 'GRACE_DEFAULT_ENABLED unset', build: 'abc123' }]);
    clock = T0 + SWITCHED_OFF_ROW_INTERVAL_MS;
    await offRun();
    runs = rows('SELECT ended FROM keeper_pass_run');
    expect(runs).toHaveLength(2);
  });

  it('the run row says what the pass read, and a failed run says why, with its outcome unchanged', async () => {
    await recordedRun('periodicSettle', async () => {
      noteSwitch('periodicSettle', true);
      noteRead({ chainId: CHAIN, feed: 'active-loan window', count: 400, from: 400, to: 800, of: 1000, block: '123' });
    });
    await expect(
      recordedRun('liquidator', async () => {
        throw new Error(`boom at ${WALLET}`);
      }),
    ).rejects.toThrow('boom');
    const runs = rows<{ pass: string; ended: string; reads: string; failure: string | null; chains: string }>(
      'SELECT pass, ended, reads, failure, chains FROM keeper_pass_run ORDER BY id',
    );
    expect(runs[0]).toMatchObject({ pass: 'periodicSettle', ended: 'done', chains: String(CHAIN), failure: null });
    expect(JSON.parse(runs[0].reads)).toEqual([
      { chainId: CHAIN, feed: 'active-loan window', count: 400, from: 400, to: 800, of: 1000, block: '123' },
    ]);
    expect(runs[1]).toMatchObject({ pass: 'liquidator', ended: 'failed', failure: 'Error: boom at withheld' });
  });

  it("a failure's RPC URL, provider key and all, never reaches the run row", async () => {
    const KEY = 'k3yk3yk3yk3yk3yk3yk3yk3y';
    const rpcError = new Error(`HTTP request failed.\n\nURL: https://base-sepolia.g.alchemy.com/v2/${KEY}\nRequest body: {}`);
    rpcError.name = 'HttpRequestError';
    await expect(
      recordedRun('liquidator', async () => {
        throw rpcError;
      }),
    ).rejects.toThrow('HTTP request failed');
    const [run] = rows<{ failure: string }>('SELECT failure FROM keeper_pass_run');
    expect(run.failure).toContain('HttpRequestError: HTTP request failed.');
    expect(run.failure).not.toContain(KEY);
    expect(run.failure).not.toContain('alchemy');
  });

  it('outside a run nothing is recorded', async () => {
    recordDecision({ chainId: CHAIN, subject: 1, outcome: 'acted', reason: 'x' });
    noteRead({ chainId: CHAIN, feed: 'f', count: 1 });
    expect(rows('SELECT * FROM keeper_decision_history')).toEqual([]);
    expect(rows('SELECT * FROM keeper_pass_run')).toEqual([]);
  });
});

describe('the shared sender', () => {
  const ABI = [
    { type: 'function', name: 'doIt', stateMutability: 'nonpayable', inputs: [{ name: 'id', type: 'uint256' }], outputs: [] },
    {
      type: 'error',
      name: 'Screened',
      inputs: [
        { name: 'who', type: 'address' },
        { name: 'where', type: 'address' },
        { name: 'id', type: 'uint256' },
      ],
    },
  ] as const satisfies Abi;

  function sender(refuse: () => boolean) {
    const client = {
      simulateContract: async () => {
        if (!refuse()) return { result: undefined };
        throw new ContractFunctionRevertedError({
          abi: ABI as Abi,
          data: encodeErrorResult({ abi: ABI, errorName: 'Screened', args: [WALLET, DIAMOND, 9n] }),
          functionName: 'doIt',
        });
      },
      getTransactionCount: async () => 3,
      waitForTransactionReceipt: async ({ hash }: { hash: string }) => ({ transactionHash: hash, status: 'success' }),
    };
    const wallet = {
      account: { address: WALLET },
      writeContract: async () => {
        // The broadcast path records the send against the named subject.
        noteSend(CHAIN, '0x' + 'ab'.repeat(32), '0x12345678', true);
        return '0x' + 'ab'.repeat(32);
      },
    };
    const ctx = { client, diamond: DIAMOND, chainId: CHAIN, wallet } as unknown as KeeperContext;
    return new StepSender(
      { pass: 'positionUpkeep', abi: ABI, maxSends: 4, receiptTimeoutMs: 1000, races: new Set(), pausedRefusal: 'EnforcedPause', describe: (s) => `loan ${s}`, spends: 'the gas' },
      { chainId: CHAIN, context: () => ctx, sendDeadline: Number.POSITIVE_INFINITY },
    );
  }

  it('every send has a decision row and a send row naming its pass and subject', async () => {
    await recordedRun('positionUpkeep', async () => {
      expect(await sender(() => false).call('release', 42, 'doIt', [42n])).toBe('landed');
    });
    expect(rows('SELECT pass, step, subject, outcome, reason, tx FROM keeper_decision_history')).toEqual([
      { pass: 'positionUpkeep', step: 'release', subject: '42', outcome: 'acted', reason: 'doIt', tx: '0x' + 'ab'.repeat(32) },
    ]);
    expect(rows('SELECT pass, step, subject, attributed, selector, answered FROM keeper_send')).toEqual([
      { pass: 'positionUpkeep', step: 'release', subject: '42', attributed: 1, selector: '0x12345678', answered: 1 },
    ]);
  });

  it('a refusal row carries the decoded error, its selector and values, with a wallet withheld and the Diamond kept', async () => {
    await recordedRun('positionUpkeep', async () => {
      expect(await sender(() => true).call('release', 42, 'doIt', [42n])).toBe('Screened');
    });
    const [row] = rows<{ outcome: string; reason: string }>('SELECT outcome, reason FROM keeper_decision_history');
    expect(row.outcome).toBe('refused');
    expect(row.reason).toMatch(/^Screened\(withheld, 0x[0-9a-fA-F]{40}, 9\) \[0x[0-9a-f]{8}\]$/);
    expect(row.reason.toLowerCase()).toContain(DIAMOND.toLowerCase());
    expect(row.reason.toLowerCase()).not.toContain(WALLET.slice(2));
  });

  it("a step's own decline is recorded as a skip", async () => {
    await recordedRun('positionUpkeep', async () => {
      sender(() => false).refused.set('release:43', 'the holder is screened');
    });
    expect(rows('SELECT subject, outcome, reason FROM keeper_decision_history')).toEqual([
      { subject: '43', outcome: 'skipped', reason: 'the holder is screened' },
    ]);
  });
});

describe('sends outside the shared sender', () => {
  it('are recorded against the pass, and said to be unattributed when no subject was named', async () => {
    await recordedRun('liquidator', async () => {
      noteSend(CHAIN, '0x' + '01'.repeat(32), '0xaaaaaaaa', false);
      await withSubject(CHAIN, 'liquidate', 5, async () => noteSend(CHAIN, '0x' + '02'.repeat(32), '0xbbbbbbbb', true));
    });
    expect(rows('SELECT subject, attributed, answered FROM keeper_send ORDER BY id')).toEqual([
      { subject: '', attributed: 0, answered: 0 },
      { subject: '5', attributed: 1, answered: 1 },
    ]);
  });
});

describe('switch history', () => {
  it('writes every switch at start and then only the changes, by name and on or off', async () => {
    await recordSwitches({ KEEPER_ENABLED: true, GRACE_DEFAULT_ENABLED: false });
    await recordSwitches({ KEEPER_ENABLED: true, GRACE_DEFAULT_ENABLED: false });
    clock += 1;
    await recordSwitches({ KEEPER_ENABLED: true, GRACE_DEFAULT_ENABLED: true });
    expect(rows('SELECT name, is_on, kind FROM keeper_switch_history ORDER BY id')).toEqual([
      { name: 'KEEPER_ENABLED', is_on: 1, kind: 'start' },
      { name: 'GRACE_DEFAULT_ENABLED', is_on: 0, kind: 'start' },
      { name: 'GRACE_DEFAULT_ENABLED', is_on: 1, kind: 'change' },
    ]);
  });
});

describe('retention', () => {
  it('prunes only rows older than the period, and keeps the switch history', async () => {
    await recordSwitches({ KEEPER_ENABLED: true });
    await recordedRun('a', async () => {
      recordDecision({ chainId: CHAIN, subject: 1, outcome: 'skipped', reason: 'old' });
      noteSend(CHAIN, '0x' + '03'.repeat(32), '', true);
    });
    clock = T0 + 10 * 24 * 60 * 60 * 1000;
    await recordedRun('b', async () => {
      recordDecision({ chainId: CHAIN, subject: 2, outcome: 'skipped', reason: 'new' });
    });
    await pruneDecisionRecord(db, T0 + DECISION_RETENTION_MS + 1);
    expect(rows('SELECT pass FROM keeper_pass_run')).toEqual([{ pass: 'b' }]);
    expect(rows('SELECT reason FROM keeper_decision_history')).toEqual([{ reason: 'new' }]);
    expect(rows('SELECT subject FROM keeper_decision')).toEqual([{ subject: '2' }]);
    expect(rows('SELECT COUNT(*) AS n FROM keeper_send')).toEqual([{ n: 0 }]);
    expect(rows('SELECT COUNT(*) AS n FROM keeper_switch_history')).toEqual([{ n: 1 }]);
  });

  it("a new Diamond's epoch reset leaves the record for the retention prune", async () => {
    const reset = await listResetOnDiamondChange(db);
    for (const t of ['keeper_pass_run', 'keeper_decision', 'keeper_decision_history', 'keeper_send', 'keeper_switch_history']) {
      expect(reset, t).not.toContain(t);
    }
  });
});

describe('withholdAddresses', () => {
  it('withholds every address but the listed ones, and never touches a 32-byte hash', () => {
    const own = new Set([DIAMOND.toLowerCase()]);
    const hash = '0x' + 'ab'.repeat(32);
    expect(withholdAddresses(`${WALLET} ${DIAMOND} ${hash}`, own)).toBe(`withheld ${DIAMOND} ${hash}`);
  });
});
