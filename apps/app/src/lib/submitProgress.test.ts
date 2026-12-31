import { describe, expect, it } from 'vitest';
import { planPulls } from './submitProgress';

const pull = (token: string, amount: bigint) => ({ token: token as `0x${string}`, amount });

describe('the approvals a step with several tokens asks for', () => {
  const pulls = [pull('0xa', 10n), pull('0xb', 10n), pull('0xc', 10n)];

  it('leaves out a covering allowance and counts a reset', () => {
    const plan = planPulls(pulls, [10n, 0n, 4n]);
    expect(plan.approvals.map((a) => [a.token, a.prompts])).toEqual([['0xb', 1], ['0xc', 2]]);
    expect(plan).toMatchObject({ prompts: 3, known: true });
  });

  it('plans the ceiling for an allowance that is not read, and says so', () => {
    const plan = planPulls(pulls, [undefined, 10n, 10n]);
    expect(plan.approvals).toMatchObject([{ token: '0xa', prompts: 2, known: false }]);
    expect(plan).toMatchObject({ prompts: 2, known: false });
  });
});
