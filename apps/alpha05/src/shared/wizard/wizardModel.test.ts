import { describe, expect, it } from 'vitest';
import { backStep, clampStep, firstOpenProblem, goToStep, isLastStep, markReviewed, nextStep, reconcile, startState } from './wizardModel';

describe('wizard model (#4520)', () => {
  it('starts at the first step, not yet reviewed', () => {
    expect(startState('1:0xa')).toEqual({ step: 0, reviewed: false, identity: '1:0xa' });
  });

  it('keeps a record for the same wallet and network, at a step that exists', () => {
    const r = reconcile({ step: 7, reviewed: true, identity: '1:0xa' }, '1:0xa', 5);
    expect(r).toEqual({ state: { step: 4, reviewed: true, identity: '1:0xa' }, cleared: false });
  });

  it('drops a record from another wallet or network and says so', () => {
    const r = reconcile({ step: 3, reviewed: true, identity: '1:0xa' }, '1:0xb', 5);
    expect(r.cleared).toBe(true);
    expect(r.state).toEqual(startState('1:0xb'));
    expect(reconcile({ step: 3, reviewed: false, identity: '1:0xa' }, '8453:0xa', 5).cleared).toBe(true);
  });

  it('starts fresh, without a notice, when nothing was stored', () => {
    expect(reconcile(null, '1:0xa', 5)).toEqual({ state: startState('1:0xa'), cleared: false });
  });

  it('moves forward and back within the steps', () => {
    const s = startState('x');
    expect(backStep(s, 5).step).toBe(0);
    expect(nextStep(s, 5).step).toBe(1);
    expect(nextStep({ ...s, step: 4 }, 5).step).toBe(4);
    expect(isLastStep({ ...s, step: 4 }, 5)).toBe(true);
    expect(isLastStep({ ...s, step: 3 }, 5)).toBe(false);
  });

  it('opens any step from the list and keeps the review mark', () => {
    const s = markReviewed({ ...startState('x'), step: 4 });
    expect(goToStep(s, 1, 5)).toEqual({ step: 1, reviewed: true, identity: 'x' });
    expect(goToStep(s, 9, 5).step).toBe(4);
    expect(clampStep(-2, 5)).toBe(0);
    expect(clampStep(2, 0)).toBe(0);
  });

  it('finds the first step that still holds a problem', () => {
    expect(firstOpenProblem([true, true, true])).toBeNull();
    expect(firstOpenProblem([true, false, false])).toBe(1);
  });
});
