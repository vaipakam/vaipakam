import { describe, expect, it } from 'vitest';
import { chainFindsNoteFacts, type ChainFinds } from './chainFinds';

describe('chainFindsNoteFacts', () => {
  const finds: ChainFinds = {
    active: true,
    ids: [7n, 9n],
    walk: { walk: { tokens: [{ tokenId: 1n, loanId: 7n, isLender: true, retired: true }], held: 3, read: 2, unanswered: 1, block: 10n }, ids: [7n], unanswered: 1 },
    walkError: null,
    remembered: 1,
  };
  it('carries numbers only, so React can log the note’s props in development', () => {
    const facts = chainFindsNoteFacts(finds);
    expect(() => JSON.stringify(facts)).not.toThrow();
    expect(facts.walk).toEqual({ read: 2, held: 3, unanswered: 2, partial: true });
  });
  it('is null while the walk has not answered', () => {
    expect(chainFindsNoteFacts({ ...finds, walk: null }).walk).toBeNull();
  });
});
