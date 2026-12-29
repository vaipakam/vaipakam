import { describe, expect, it } from 'vitest';
import { judgeSteps } from './simulateSteps';

describe('several calls in a row', () => {
  const ok = { status: 'success' as const, logs: [] };
  it('pass only when every one did', () => {
    expect(judgeSteps([ok, ok], 2)).toEqual({ kind: 'passes', logs: [[], []] });
  });
  it('answer with the first refusal and its place', () => {
    const error = new Error('no');
    expect(judgeSteps([ok, { status: 'failure', error }, { status: 'failure', error: new Error('after') }], 3)).toEqual({ kind: 'reverted', step: 1, error });
  });
  it('are unread when the node answered fewer than it was asked', () => {
    expect(judgeSteps([ok], 2)).toMatchObject({ kind: 'unreadable' });
  });
});
