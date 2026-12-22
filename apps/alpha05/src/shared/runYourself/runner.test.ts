import { describe, expect, it } from 'vitest';
import { runnerLineKey, runnerPosture } from './runner';

describe('#4582: the runner posture', () => {
  const keeper = [
    { pass: 'standingInstructions', armed: 'present' as const, reportedAt: 1_700_000_000 },
    { pass: 'exitRunner', armed: 'absent' as const, reportedAt: null },
  ];
  it('reads the keeper’s own report of the pass', () => {
    expect(runnerPosture(keeper, 'standingInstructions')).toEqual({ armed: 'present', reportedAt: 1_700_000_000 });
    expect(runnerPosture(keeper, 'exitRunner')).toEqual({ armed: 'absent', reportedAt: null });
  });
  it('is not known when the service has no row for it or no report at all', () => {
    expect(runnerPosture([], 'exitRunner')).toEqual({ armed: 'unknown', reportedAt: null });
    expect(runnerPosture(null, 'standingInstructions')).toEqual({ armed: 'unknown', reportedAt: null });
  });
  it('has a sentence for every pass and posture', () => {
    for (const pass of ['standingInstructions', 'exitRunner'] as const)
      for (const armed of ['present', 'absent', 'unknown'] as const) expect(runnerLineKey(pass, armed)).toMatch(/^runYourself\.runner/);
  });
});
