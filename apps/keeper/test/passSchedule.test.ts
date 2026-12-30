/**
 * The pass schedule (#1896).
 *
 * Two properties matter here, and only one of them is arithmetic.
 *
 * The first is that the stagger actually reduces per-tick work — the
 * whole point of the card. Asserting a cadence constant equals 5 would
 * pass against a table nobody dispatches on, so the test counts what a
 * real hour of ticks would DISPATCH and compares it to the ten-every-
 * minute baseline this replaces.
 *
 * The second is that a skip is never silent. A pass idle because it is
 * not due and a pass idle because it is wedged must be distinguishable
 * in `wrangler tail`, which is the property `passGate.test.ts`
 * established for arming (#1475) and the reason that file asserts
 * emitted text rather than return values.
 */
import { describe, expect, it } from 'vitest';
import {
  KEEPER_PASSES,
  cadenceSkipReason,
  DAILY_SNAPSHOT_HOUR_UTC,
  DAILY_SNAPSHOT_WINDOW_MINUTES,
} from '../src/passSchedule';
import { isTickDue, isWithinUtcMinuteWindow } from '@vaipakam/lib/cronCadence';

/** Epoch for a given UTC hour:minute on a fixed day. */
function tick(hour: number, minute: number): number {
  return Date.UTC(2026, 7, 23, hour, minute, 0, 0);
}

/** How many passes an hour of every-minute ticks would actually run. */
function dispatchesPerHour(): number {
  let n = 0;
  for (let h = 0; h < 24; h += 1) {
    for (let m = 0; m < 60; m += 1) {
      for (const p of KEEPER_PASSES) {
        if (cadenceSkipReason(p, tick(h, m)) === null) n += 1;
      }
    }
  }
  return n;
}

describe('cadence arithmetic', () => {
  it('a cadence of 1 runs on every minute of the hour', () => {
    for (let m = 0; m < 60; m += 1) {
      expect(isTickDue(tick(3, m), 1)).toBe(true);
    }
  });

  it('a cadence of 5 runs 12 times an hour, on the multiples', () => {
    const due = [...Array(60).keys()].filter((m) => isTickDue(tick(3, m), 5));
    expect(due).toEqual([0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
  });

  it('uses the SCHEDULED minute, so a late delivery cannot skip a slot', () => {
    // A tick scheduled for :05 but delivered at :06 must still count as
    // :05 — reading `Date.now()` here is the bug this guards.
    expect(isTickDue(tick(3, 5), 5)).toBe(true);
    expect(isTickDue(tick(3, 6), 5)).toBe(false);
  });

  it('FAILS OPEN when the scheduled time is missing or unusable', () => {
    // A doubled tick is idempotent and wasteful; a never-running tick is
    // an outage. Every unusable input must run.
    for (const bad of [undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(isTickDue(bad as number | undefined, 5)).toBe(true);
      expect(isWithinUtcMinuteWindow(bad as number | undefined, 0, 10)).toBe(true);
    }
  });

  it('opens the daily window only inside it', () => {
    expect(
      isWithinUtcMinuteWindow(
        tick(DAILY_SNAPSHOT_HOUR_UTC, 0),
        DAILY_SNAPSHOT_HOUR_UTC,
        DAILY_SNAPSHOT_WINDOW_MINUTES,
      ),
    ).toBe(true);
    expect(
      isWithinUtcMinuteWindow(
        tick(DAILY_SNAPSHOT_HOUR_UTC, DAILY_SNAPSHOT_WINDOW_MINUTES),
        DAILY_SNAPSHOT_HOUR_UTC,
        DAILY_SNAPSHOT_WINDOW_MINUTES,
      ),
    ).toBe(false);
    expect(
      isWithinUtcMinuteWindow(tick(13, 30), DAILY_SNAPSHOT_HOUR_UTC, DAILY_SNAPSHOT_WINDOW_MINUTES),
    ).toBe(false);
  });
});

describe('the stagger reduces real dispatched work', () => {
  it('dispatches fewer passes per day, though not by much', () => {
    // Deliberately a weak assertion, and the weakness is the finding.
    // An earlier version of this test demanded a 40% reduction and
    // passed — but only while three passes were staggered that turn out
    // not to be safe to stagger (Codex #1913 r1/r2). Once they went back
    // to every tick the real figure was ~27%, and the honest response
    // was to correct the claim rather than relax the threshold quietly
    // until it went green again.
    const baseline = KEEPER_PASSES.length * 60 * 24;
    expect(dispatchesPerHour()).toBeLessThan(baseline);
  });

  it('records WHICH passes cannot be staggered — the durable finding', () => {
    // The useful output of this work is not the saving, it is the list.
    // Seven passes cannot be slowed without a correctness or
    // safety cost, each for a reason written in its own file, and three
    // of those seven were found only after I had already slowed them.
    // Pinning the set means a future edit that quietly re-slows one has
    // to argue with this test.
    const alwaysOn = KEEPER_PASSES.filter(
      (p) => p.cadenceMinutes <= 1 && p.dailyWindow !== true,
    ).map((p) => p.name);
    expect(alwaysOn.sort()).toEqual(
      [
        'commitmentReport', // resumes a persisted frontier
        'crossCheckReading', // a silent source's wait opens a run after it is announced, and close-outs on the asset wait for it; no staggered minute is free (#4009)
        'exitRunner', // due ahead of a liquidation; no staggered minute is free (#3752)
        'keeperFeeBalance', // fees spike in the crash that makes liquidations due (#3365)
        'liquidator', // protocol safety
        'liquidityConfidence', // demotes with no window
        'matcher', // user-visible latency
        'sanctionsFreshness', // paced hourly per chain inside; no staggered minute is free (#4319)
        'priceChangeDue', // paced hourly per chain inside, as sanctionsFreshness is
        'protectedAccount', // due the second a delay ends; no staggered minute is free
        'sequencerRecord', // its closing record ends a loan's outage protection, and a lag extends it by that much; no staggered minute is free (#4003)
        'remitAck', // first-receipt discovery is unbounded by the re-send backoff
        'standingInstructions', // a top-up answers a falling health factor; no staggered minute is free (#3681)
        'termsAnnouncementAlert', // no staggered minute is free; paces itself hourly per chain (#3734)
        'pauseRecord', // no staggered minute is free; paces itself hourly per chain (#4230)
        'watcher', // protocol safety
      ].sort(),
    );
  });

  it('BOUNDS THE PEAK TICK — the number the CPU limit actually charges', () => {
    // The load-bearing assertion of this whole change. A Worker's CPU
    // limit is per invocation, so the busiest minute is what matters and
    // the daily total is a distraction. The first version of the table
    // used bare modulo cadences, which all coincide at :00 — it cut
    // daily dispatches by 63% while leaving the peak tick at nine
    // passes, i.e. it would not have fixed the bug at all. This is the
    // test that caught that, so it must stay pinned to the peak.
    let worst = 0;
    let worstAt = '';
    for (let h = 0; h < 24; h += 1) {
      for (let m = 0; m < 60; m += 1) {
        const n = KEEPER_PASSES.filter(
          (p) => cadenceSkipReason(p, tick(h, m)) === null,
        ).length;
        if (n > worst) {
          worst = n;
          worstAt = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
        }
      }
    }
    // Expressed against the table rather than as a magic number, so a
    // future cadence change cannot quietly loosen the bound: every
    // always-on pass, plus AT MOST three staggered ones (two of the
    // five-minute group and one slower), plus the daily-window pass
    // during its ten minutes.
    const alwaysOn = KEEPER_PASSES.filter(
      (p) => p.cadenceMinutes <= 1 && p.dailyWindow !== true,
    ).length;
    expect(
      worst,
      `busiest tick was ${worstAt} with ${worst} passes (${alwaysOn} always-on)`,
    ).toBeLessThanOrEqual(alwaysOn + 4);
    // 18 since four passes left the every-minute set, plus the two that wake
    // every minute only to pace themselves hourly (priceChangeDue, pauseRecord).
    expect(worst).toBeLessThanOrEqual(20);
  });

  it('no two passes slower than five minutes share a minute', () => {
    const staggered = KEEPER_PASSES.filter(
      (p) => p.cadenceMinutes > 5 && p.dailyWindow !== true,
    );
    for (let m = 0; m < 60; m += 1) {
      const due = staggered.filter((p) => cadenceSkipReason(p, tick(6, m)) === null);
      expect(
        due.map((p) => p.name),
        `minute :${String(m).padStart(2, '0')} has more than one slow pass`,
      ).toHaveLength(due.length > 0 ? 1 : 0);
    }
  });

  it('keeps the read groups: what may be slower, and what may not be', () => {
    const cadence = Object.fromEntries(KEEPER_PASSES.map((p) => [p.name, p.cadenceMinutes]));
    for (const name of ['autoLifecycle', 'prepayAutoList', 'graceSale', 'rateReferenceUpdate', 'graceDefault', 'rewardBudgetRemit']) {
      expect(cadence[name], name).toBe(5);
    }
    // Missed interest is alerted when a loan has waited 30 minutes for a try.
    expect(cadence.periodicSettle).toBeLessThan(30);
    // One price record an hour: a slower pass has a single try at it.
    expect(cadence.priceCheckpoint).toBeLessThanOrEqual(30);
    for (const name of ['preGraceWatcher', 'rewardDayClose', 'rewardCloseOut', 'rewardZeroedDay', 'rewardDeliveryConflict']) {
      expect(cadence[name], name).toBe(30);
    }
  });

  it('runs the two grace-period passes in one minute, so they share one reading of the loans', () => {
    const at = (name: string) => KEEPER_PASSES.find((p) => p.name === name)!;
    expect(at('prepayAutoList').offsetMinutes).toBe(at('graceSale').offsetMinutes);
  });

  it('never skips the three latency-sensitive passes', () => {
    // watcher and liquidator are protocol-safety functions; matcher is
    // the one users feel; liquidityConfidence demotes a degraded asset's
    // tier with no window, which is the same kind of safety. If a future
    // edit slows one of these, it should be a deliberate decision with a
    // profile behind it, not a silent consequence of editing a table.
    //
    // liquidityConfidence is here BECAUSE it was slowed by mistake once
    // (Codex #1913 r1 P1) — the 30m cadence was derived from a TTL that
    // governs promotion, not the per-tick demotion path.
    for (const name of ['watcher', 'liquidator', 'matcher', 'liquidityConfidence']) {
      // (the full always-on set is pinned by its own test above)
      const pass = KEEPER_PASSES.find((p) => p.name === name);
      expect(pass, `${name} missing from the table`).toBeDefined();
      for (let m = 0; m < 60; m += 1) {
        expect(cadenceSkipReason(pass!, tick(7, m)), `${name} at :${m}`).toBeNull();
      }
    }
  });

  it('still reaches every pass over an hour — nothing is stranded', () => {
    const reached = new Set<string>();
    for (let h = 0; h < 24; h += 1) {
      for (let m = 0; m < 60; m += 1) {
        for (const p of KEEPER_PASSES) {
          if (cadenceSkipReason(p, tick(h, m)) === null) reached.add(p.name);
        }
      }
    }
    expect([...reached].sort()).toEqual(KEEPER_PASSES.map((p) => p.name).sort());
  });
});

describe('a skip is never silent', () => {
  it('gives a reason naming the cadence and why it was chosen', () => {
    const staggered = KEEPER_PASSES.find((p) => p.cadenceMinutes > 1)!;
    // Picked from the table rather than named, so this cannot silently
    // start testing an every-tick pass the way it did when `remitAck`
    // was staggered and then correctly put back.
    const notDue = [...Array(60).keys()]
      .map((m) => tick(3, m))
      .find((t) => cadenceSkipReason(staggered, t) !== null)!;
    const reason = cadenceSkipReason(staggered, notDue);
    expect(reason).not.toBeNull();
    expect(reason).toContain('cadence');
    // The rationale travels with the skip, so an operator reading the
    // log does not have to open the source to learn why a pass is idle.
    expect(reason).toContain(staggered.why);
  });

  it('names the window, not just "skipped", for the daily pass', () => {
    const daily = KEEPER_PASSES.find((p) => p.name === 'dailyOracleSnapshot')!;
    const reason = cadenceSkipReason(daily, tick(13, 30));
    expect(reason).not.toBeNull();
    expect(reason).toContain('UTC window');
  });

  it('every pass carries a non-empty rationale', () => {
    for (const p of KEEPER_PASSES) {
      expect(p.why.trim().length, `${p.name} has no rationale`).toBeGreaterThan(0);
    }
  });
});

describe('runDeadline — every run ends inside its own cadence (#2497 r18)', () => {
  it('is the scheduled minute plus the cadence, less the margin', async () => {
    const { runDeadline, RUN_DEADLINE_MARGIN_MS } = await import('../src/passSchedule');
    expect(runDeadline({ cadenceMinutes: 60 }, 3_600_000)).toBe(3_600_000 + 3_600_000 - RUN_DEADLINE_MARGIN_MS);
    expect(runDeadline({ cadenceMinutes: 5 }, undefined, 1_000)).toBe(1_000 + 300_000 - RUN_DEADLINE_MARGIN_MS);
  });
});

