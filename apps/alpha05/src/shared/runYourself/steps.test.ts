import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isOverdue, NOT_OFFERED_PASSES, NOT_OFFERED_STEPS, OFFERED, overdueAt, OVERDUE_MARGIN_SEC, LATER, ON_OWN_CARD, ON_PLAN } from './steps';

const root = new URL('../../../../../', import.meta.url);
const ledger = JSON.parse(readFileSync(new URL('contracts/permissionless-steps.json', root), 'utf8')) as {
  steps: Record<string, { class: string; pass?: string }>;
};
const keeperSource = (file: string) => readFileSync(new URL(`apps/keeper/src/${file}`, root), 'utf8');

/** `PASS_CADENCE_SEC = a * b` (or a plain number) from a keeper pass. */
function passCadence(file: string): bigint {
  const m = keeperSource(file).match(/export const PASS_CADENCE_SEC = ([\d\s*]+);/);
  if (!m) throw new Error(`no PASS_CADENCE_SEC in ${file}`);
  return m[1]!.split('*').reduce((acc, n) => acc * BigInt(n.trim()), 1n);
}

/** `cadenceMinutes: N` from one named entry of the keeper's schedule. */
function scheduleMinutes(name: string): bigint {
  const src = keeperSource('passSchedule.ts');
  const at = src.indexOf(`name: '${name}'`);
  if (at < 0) throw new Error(`no schedule entry ${name}`);
  const m = src.slice(at).match(/cadenceMinutes: (\d+)/);
  if (!m) throw new Error(`no cadenceMinutes for ${name}`);
  return BigInt(m[1]!);
}

const bare = (signature: string) => signature.replace(/\(.*$/, '');

describe('#4428 — the step list matches the ledger', () => {
  const keeperRows = Object.entries(ledger.steps).filter(([, r]) => r.class === 'keeper');

  it('places every keeper-backed row: offered, offered on the plan, later, or not offered with a reason', () => {
    const offered = new Set([...Object.values(OFFERED), ...Object.values(ON_PLAN)].map((s) => s.signature));
    const unplaced = keeperRows
      .filter(([sig, r]) => !offered.has(sig) && !(sig in LATER) && !(sig in ON_OWN_CARD) && !(bare(sig) in NOT_OFFERED_STEPS) && !(r.pass! in NOT_OFFERED_PASSES))
      .map(([sig]) => sig);
    expect(unplaced).toEqual([]);
  });

  it('names each offered and later step with its ledger pass', () => {
    for (const s of [...Object.values(OFFERED), ...Object.values(ON_PLAN)]) {
      expect(ledger.steps[s.signature], s.signature).toBeDefined();
      expect(ledger.steps[s.signature]!.class).toBe('keeper');
      expect(ledger.steps[s.signature]!.pass).toBe(s.pass);
    }
    for (const [sig, pass] of Object.entries({ ...LATER, ...ON_OWN_CARD })) {
      expect(ledger.steps[sig], sig).toBeDefined();
      expect(ledger.steps[sig]!.pass).toBe(pass);
    }
  });

  it('lists no step or pass the ledger no longer has', () => {
    const passes = new Set(keeperRows.map(([, r]) => r.pass));
    expect(Object.keys(NOT_OFFERED_PASSES).filter((p) => !passes.has(p))).toEqual([]);
    const bares = new Set(keeperRows.map(([sig]) => bare(sig)));
    expect(Object.keys(NOT_OFFERED_STEPS).filter((s) => !bares.has(s))).toEqual([]);
  });

  it('never marks a pass not offered while one of its steps is offered', () => {
    const offeredPasses = [...Object.values(OFFERED).map((s) => s.pass), ...Object.values(ON_PLAN).map((s) => s.pass), ...Object.values(LATER), ...Object.values(ON_OWN_CARD)];
    expect(offeredPasses.filter((p) => p in NOT_OFFERED_PASSES)).toEqual([]);
  });

  it('uses the keeper schedule for each offered step', () => {
    expect(OFFERED.default.cadenceSec).toBe(scheduleMinutes('graceDefault') * 60n);
    expect(OFFERED.settle.cadenceSec).toBe(passCadence('periodicSettle.ts'));
    expect(OFFERED.finish.cadenceSec).toBe(passCadence('fallbackEnd.ts'));
    expect(OFFERED.finish.cadenceSec).toBe(passCadence('positionUpkeep.ts'));
    expect(OFFERED.payments.cadenceSec).toBe(passCadence('standingInstructions.ts'));
    expect(OFFERED.deduct.cadenceSec).toBe(passCadence('positionUpkeep.ts'));
  });
});

describe('#4428 — overdue', () => {
  const due = 1_000_000n;
  const at = overdueAt('default', due);

  it('is the due time plus one pass interval plus the margin', () => {
    expect(at).toBe(due + 300n + OVERDUE_MARGIN_SEC);
  });

  it('is not overdue before the margin, and is from it', () => {
    expect(isOverdue('default', due, at - 1n)).toBe(false);
    expect(isOverdue('default', due, at)).toBe(true);
  });

  it('is never overdue on an unread time or date', () => {
    expect(isOverdue('settle', null, at * 2n)).toBe(false);
    expect(isOverdue('settle', due, null)).toBe(false);
    expect(isOverdue('finish', 0n, at * 2n)).toBe(false);
  });
});
