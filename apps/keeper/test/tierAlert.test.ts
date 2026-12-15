import { alertStartCutoffMs } from '../src/liquidityConfidence';
import { OPS_POST_TIMEOUT_MS } from '../src/opsAlert';
import { RUN_DEADLINE_MARGIN_MS } from '../src/runWindow';
import { describe, expect, it } from 'vitest';
import type { OpsAlertOutcome } from '../src/opsAlert';
import {
  assessTierAlert,
  effectOnNewLoans,
  HOLD_WAIT_SEC,
  RUN_GAP_SEC,
  outOfStepKey,
  runTierAlert,
  tierAlertArmed,
  type AlertContext,
  type TierAlertDeps,
  type TierAlertRow,
  type TierObservation,
} from '../src/tierAlert';

const CHAIN = 84532;
const ASSET = '0x00000000000000000000000000000000000000AA';
const KEY = ASSET.toLowerCase();
const T0 = 1_800_000_000;

const ctx = (over: Partial<AlertContext> = {}): AlertContext => ({
  chainName: 'base-sepolia',
  chainId: CHAIN,
  asset: KEY,
  sendBlocker: null,
  outsideHold: null,
  tieredTermsOn: true,
  ...over,
});

/** cap = the chain's confidence cap; readsAs defaults to the cap (no hold). */
const obs = (cap: number, measured: number | null, chainTier: number | null, readsAs: number = cap): TierObservation => ({
  cap,
  readsAs,
  holdInForce: cap < readsAs,
  measured,
  routeTier: measured,
  chainTier,
});

function fakeDeps(outcome: OpsAlertOutcome = 'sent') {
  const rows = new Map<string, TierAlertRow>();
  const open = new Set<string>();
  const sent: { key: string; text: string; interval: number }[] = [];
  const deps: TierAlertDeps = {
    get: async (c, a) => rows.get(`${c}:${a}`) ?? null,
    put: async (r) => void rows.set(`${r.chain_id}:${r.asset}`, r),
    send: async (chainId, key, text, interval) => {
      expect(chainId).toBe(CHAIN);
      sent.push({ key, text, interval });
      if (outcome === 'sent') open.add(key);
      return outcome;
    },
    prior: async (key) => (open.has(key) ? { lastSentAt: 0 } : null),
    clear: async (key) => void open.delete(key),
  };
  return { deps, rows, open, sent, row: () => rows.get(`${CHAIN}:${KEY}`) ?? null };
}

describe('tierAlertArmed (#4075)', () => {
  it('is off unless its own flag is true or 1', () => {
    expect(tierAlertArmed({})).toBe(false);
    expect(tierAlertArmed({ LIQUIDITY_TIER_ALERT_ENABLED: 'false' })).toBe(false);
    expect(tierAlertArmed({ LIQUIDITY_TIER_ALERT_ENABLED: 'True' })).toBe(false);
    expect(tierAlertArmed({ LIQUIDITY_TIER_ALERT_ENABLED: 'true' })).toBe(true);
    expect(tierAlertArmed({ LIQUIDITY_TIER_ALERT_ENABLED: '1' })).toBe(true);
  });
});

describe('runTierAlert: changes (#4075)', () => {
  it('takes the first tier seen as a baseline, telling nothing', async () => {
    const f = fakeDeps();
    await runTierAlert(f.deps, obs(2, 2, 3), ctx(), T0);
    expect(f.sent).toEqual([]);
    expect(f.row()?.seen_tier).toBe(2);
  });

  it('tells nothing while the tier does not change', async () => {
    const f = fakeDeps();
    await runTierAlert(f.deps, obs(2, 2, 3), ctx(), T0);
    const note = await runTierAlert(f.deps, obs(2, 2, 3), ctx(), T0 + 60);
    expect(f.sent).toEqual([]);
    expect(note).toBe('alert: nothing to tell');
  });

  it('tells a demotion once, with the evidence and what it means for new loans', async () => {
    const f = fakeDeps();
    await runTierAlert(f.deps, obs(3, 3, 3), ctx(), T0);
    await runTierAlert(f.deps, obs(1, 1, 3), ctx(), T0 + 60);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0].text).toContain('DEMOTED');
    expect(f.sent[0].text).toContain(`asset ${KEY} confidence cap 3 -> 1`);
    expect(f.sent[0].text).toContain('the sale routes cleared tier 1');
    expect(f.sent[0].text).toContain("the chain's own measurement is tier 3");
    expect(f.sent[0].text).toContain("Effective tier (the lower of the chain's measurement and the confidence cap): 1");
    expect(f.sent[0].text).toContain("Loans opened against this collateral from now get tier 1's terms.");
    expect(f.sent[0].text).toContain('by itself moves the effective tier 3 -> 1');
    // Told once: its record is cleared, and the next run tells nothing.
    expect(f.open.size).toBe(0);
    await runTierAlert(f.deps, obs(1, 1, 3), ctx(), T0 + 120);
    expect(f.sent).toHaveLength(1);
  });

  it('tells a promotion', async () => {
    const f = fakeDeps();
    await runTierAlert(f.deps, obs(1, 2, 2), ctx(), T0);
    await runTierAlert(f.deps, obs(2, 2, 2), ctx(), T0 + 60);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0].text).toContain('promoted');
    expect(f.sent[0].text).toContain('confidence cap 1 -> 2');
    expect(f.sent[0].text).toContain('by itself moves the effective tier 1 -> 2');
  });

  it('states only the current terms and the change\'s own effect, never a past effective tier', () => {
    expect(effectOnNewLoans({ from: 3, to: 2 }, 1, true)).toContain("get tier 1's terms");
    expect(effectOnNewLoans({ from: 3, to: 2 }, 1, true)).toContain('by itself does not move the effective tier');
    expect(effectOnNewLoans({ from: 3, to: 2 }, 1, true)).not.toContain('do not change');
    expect(effectOnNewLoans({ from: 3, to: 1 }, 3, true)).toContain('by itself moves the effective tier 3 -> 1');
    expect(effectOnNewLoans({ from: 3, to: 2 }, null, true)).toContain('unknown');
    expect(effectOnNewLoans({ from: 3, to: 2 }, 3, false)).toContain('opening cap is switched off');
    expect(effectOnNewLoans({ from: 3, to: 2 }, 3, false)).toContain('liquidation threshold');
    expect(effectOnNewLoans({ from: 3, to: 2 }, 3, false)).toContain('by itself moves the effective tier 3 -> 2');
  });

  it('tells a change on a run no route answered, saying so', async () => {
    const f = fakeDeps();
    await runTierAlert(f.deps, obs(2, 2, 2), ctx(), T0);
    await runTierAlert(f.deps, obs(1, null, null), ctx(), T0 + 60);
    expect(f.sent[0].text).toContain('no sale route answered this run');
    expect(f.sent[0].text).toContain("could not be read");
    expect(f.sent[0].text).toContain("Effective tier (the lower of the chain's measurement and the confidence cap): unknown");
  });

  it('retries a change whose post failed, on the next run', async () => {
    const f = fakeDeps('failed');
    await runTierAlert(f.deps, obs(3, 3, 3), ctx(), T0);
    await runTierAlert(f.deps, obs(2, 2, 3), ctx(), T0 + 60);
    expect(f.row()?.seen_tier).toBe(3);
    await runTierAlert(f.deps, obs(2, 2, 3), ctx(), T0 + 120);
    expect(f.sent.filter((s) => s.text.includes('3 -> 2'))).toHaveLength(2);
  });

  it('keeps a change pending while the ops channel is unconfigured', async () => {
    const f = fakeDeps('unconfigured');
    await runTierAlert(f.deps, obs(3, 3, 3), ctx(), T0);
    await runTierAlert(f.deps, obs(2, 2, 3), ctx(), T0 + 60);
    expect(f.row()?.seen_tier).toBe(3);
    // The channel is set: the next run tells the demotion it held.
    const configured = { ...f.deps, send: async (c: number, k: string, x: string, i: number) => (await f.deps.send(c, k, x, i), 'sent' as const) };
    await runTierAlert(configured, obs(2, 2, 3), ctx(), T0 + 120);
    expect(f.sent.filter((s) => s.text.includes('3 -> 2'))).toHaveLength(2);
    expect(f.row()?.seen_tier).toBe(2);
  });
});

/** Runs at `from`, then every RUN_GAP_SEC, ending with a run at exactly
 *  `to`: the cadence the held time is counted at. Returns the last note. */
async function runEvery(f: ReturnType<typeof fakeDeps>, o: TierObservation, c: AlertContext, from: number, to: number): Promise<string> {
  let note = '';
  for (let t = from; t < to; t += RUN_GAP_SEC) note = await runTierAlert(f.deps, o, c, t);
  return runTierAlert(f.deps, o, c, to);
}

describe('runTierAlert: out of step (#4075, #4083 hold)', () => {
  it('waits, then alerts a step down that has not landed, naming the blocker', async () => {
    const f = fakeDeps();
    const c = ctx({ sendBlocker: 'LIQUIDITY_TIER_ENABLED is unset' });
    const waiting = await runEvery(f, obs(3, 1, 3), c, T0, T0 + HOLD_WAIT_SEC);
    expect(waiting).toContain('out of step down');
    expect(f.sent).toEqual([]);
    await runTierAlert(f.deps, obs(3, 1, 3), c, T0 + HOLD_WAIT_SEC + 1);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0].key).toBe(outOfStepKey(CHAIN, KEY, 'down'));
    expect(f.sent[0].interval).toBe(24 * 3600);
    expect(f.sent[0].text).toContain("clear less than the confidence cap 3, and the keeper's hold has not landed");
    expect(f.sent[0].text).toContain('Not sent because LIQUIDITY_TIER_ENABLED is unset');
  });

  it('alerts a hold the routes no longer support whose release has not landed', async () => {
    const f = fakeDeps();
    // Held at 1 while the asset reads as 3 without the hold, and the routes
    // clear 3 again: the release should land in the run that sees it.
    const waiting = await runEvery(f, obs(1, 3, 3, 3), ctx(), T0, T0 + HOLD_WAIT_SEC);
    expect(waiting).toContain('out of step up');
    expect(f.sent).toEqual([]);
    await runTierAlert(f.deps, obs(1, 3, 3, 3), ctx(), T0 + HOLD_WAIT_SEC + 1);
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0].key).toBe(outOfStepKey(CHAIN, KEY, 'up'));
    expect(f.sent[0].text).toContain('a keeper hold keeps the confidence cap at 1 while the routes clear tier 3');
    expect(f.sent[0].text).toContain('a keeper hold stands (without it the asset reads as tier 3)');
  });

  it('is not out of step upward without a hold: steps up are the chain\'s', async () => {
    const f = fakeDeps();
    await runEvery(f, obs(1, 3, 3), ctx(), T0, T0 + 2 * HOLD_WAIT_SEC);
    expect(f.sent).toEqual([]);
    expect(f.row()?.out_dir).toBeNull();
  });

  it('counts held time as the rule does: a gap longer than the interval does not count', async () => {
    const f = fakeDeps();
    // Sparse runs, two days apart: nothing counts toward a step down, and the
    // rule's own count toward a step up stays 0, so nothing is reported stuck.
    for (let i = 0; i < 5; i++) await runTierAlert(f.deps, obs(3, 1, 3), ctx(), T0 + i * 2 * 24 * 3600);
    expect(f.sent).toEqual([]);
    expect(f.row()).toMatchObject({ out_dir: 'down', out_held: 0 });
    const g = fakeDeps();
    for (let i = 0; i < 5; i++) await runTierAlert(g.deps, obs(1, 3, 3, 3), ctx(), T0 + i * 2 * 24 * 3600);
    expect(g.sent).toEqual([]);
    expect(g.row()).toMatchObject({ out_dir: 'up', out_held: 0 });
  });

  it('stops a step at its deadline, leaving the state unchanged', async () => {
    const f = fakeDeps();
    f.deps.get = () => new Promise(() => undefined);
    const note = await runTierAlert(f.deps, obs(1, 1, 1), ctx(), T0, Date.now() + 20);
    expect(note).toBe('alert step stopped at its deadline, state unchanged');
    expect(f.row()).toBeNull();
  });

  it('is not out of step when the chain\'s own measurement caps the tier', async () => {
    const f = fakeDeps();
    await runTierAlert(f.deps, obs(1, 3, 1), ctx(), T0);
    await runTierAlert(f.deps, obs(1, 3, 1), ctx(), T0 + 30 * 24 * 3600);
    expect(f.sent).toEqual([]);
    expect(f.row()?.out_dir).toBeNull();
  });

  it('closes an open alert with one recovery message', async () => {
    const f = fakeDeps();
    await runEvery(f, obs(3, 1, 3), ctx(), T0, T0 + HOLD_WAIT_SEC + 1);
    expect(f.open.has(outOfStepKey(CHAIN, KEY, 'down'))).toBe(true);
    await runTierAlert(f.deps, obs(1, 1, 3), ctx(), T0 + HOLD_WAIT_SEC + 60);
    const last = f.sent.at(-1)!;
    expect(last.text).toContain('Recovered');
    expect(f.open.size).toBe(0);
  });

  it('treats a gap that turns the other way as a new condition, closing the old one', async () => {
    const f = fakeDeps();
    await runEvery(f, obs(2, 1, 3), ctx(), T0, T0 + HOLD_WAIT_SEC + 1);
    expect(f.sent.at(-1)!.key).toBe(outOfStepKey(CHAIN, KEY, 'down'));
    const start = T0 + HOLD_WAIT_SEC + 1 + RUN_GAP_SEC;
    // The hold landed at 2 (the asset reads as 3), and the routes now clear 3.
    await runTierAlert(f.deps, obs(2, 3, 3, 3), ctx(), start);
    expect(f.sent.at(-1)!.text).toContain('no longer out of step downward');
    expect(f.open.has(outOfStepKey(CHAIN, KEY, 'down'))).toBe(false);
    await runEvery(f, obs(2, 3, 3, 3), ctx(), start + 60, start + 60 + HOLD_WAIT_SEC + 1);
    expect(f.sent.at(-1)!.key).toBe(outOfStepKey(CHAIN, KEY, 'up'));
  });

  it('keeps its wait across a run with no evidence, never reading it as agreement', async () => {
    const f = fakeDeps();
    await runTierAlert(f.deps, obs(3, 1, 3), ctx(), T0);
    const note = await runTierAlert(f.deps, obs(3, null, null), ctx(), T0 + 60);
    expect(note).toContain('unchanged');
    expect(f.row()).toMatchObject({ out_dir: 'down', out_since: T0 });
  });

  it('starts the wait again when the cap moves', () => {
    const prev: TierAlertRow = { chain_id: CHAIN, asset: KEY, seen_tier: 1, out_dir: 'up', out_since: T0, out_tier: 1, out_last: T0, out_held: 0 };
    const a = assessTierAlert(prev, obs(2, 3, 3, 3), CHAIN, KEY, T0 + 1000);
    expect(a.outOfStep).toMatchObject({ kind: 'waiting', dir: 'up', since: T0 + 1000, waitSec: HOLD_WAIT_SEC });
  });

  it('never throws: a store failure leaves the state unchanged', async () => {
    const f = fakeDeps();
    f.deps.get = async () => {
      throw new Error('d1 down');
    };
    expect(await runTierAlert(f.deps, obs(1, 1, 1), ctx(), T0)).toContain('state unchanged');
  });
});

describe('alertStartCutoffMs (#4075 r2)', () => {
  it('lets a step that starts at the cutoff end by half the run margin past the deadline', () => {
    const deadline = 1_000_000;
    const cutoff = alertStartCutoffMs(deadline);
    expect(cutoff + 2 * OPS_POST_TIMEOUT_MS + 5_000).toBe(deadline + RUN_DEADLINE_MARGIN_MS / 2);
  });
});
