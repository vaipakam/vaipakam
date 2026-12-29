import { describe, expect, it } from 'vitest';
import { candidateTokenIds, sortCheckAnswers } from './walletPositions';

const ME = '0x' + 'aa'.repeat(20);
const YOU = '0x' + 'bb'.repeat(20);
const ok = (result: unknown) => ({ status: 'success' as const, result });
const fail = { status: 'failure' as const, error: new Error('reverted') };
const summary = (over: Partial<{ loanId: bigint; offerId: bigint; isLender: boolean; nftStatus: number }> = {}) =>
  ok({ loanId: 4n, offerId: 9n, isLender: true, nftStatus: 2, ...over });

describe('candidateTokenIds (#4358)', () => {
  it('takes only the sides this wallet holds, plus held offers, newest first and once each', () => {
    const ids = candidateTokenIds(
      ME,
      [
        { lenderTokenId: '3', borrowerTokenId: '4', lenderCurrentOwner: ME.toUpperCase().replace('0X', '0x'), borrowerCurrentOwner: YOU },
        { lenderTokenId: '7', borrowerTokenId: '8', lenderCurrentOwner: YOU, borrowerCurrentOwner: ME },
      ],
      [{ positionTokenId: '11' }, { positionTokenId: '3' }, { positionTokenId: '0' }],
    );
    expect(ids).toEqual([11n, 8n, 3n]);
  });
});

describe('sortCheckAnswers (#4358)', () => {
  it('shows only tokens the chain says this wallet holds now', () => {
    const ids = [5n, 6n, 7n, 8n];
    const answers = [
      // 5: held by me, live
      ok(ME), ok(false), summary(), ok(0),
      // 6: someone else holds it now (the indexer was behind)
      ok(YOU), ok(false), summary(), ok(0),
      // 7: nobody holds it — never minted
      ok('0x0000000000000000000000000000000000000000'), ok(false), fail, fail,
      // 8: retired — a closed position keeps its owner
      ok(ME), ok(true), summary(), ok(0),
      // the holder lock
      ok([true, true, false, false]),
    ];
    const out = sortCheckAnswers(84532, ME, ids, answers);
    expect(out.positions).toEqual([
      { chainId: 84532, tokenId: '5', isLender: true, loanId: '4', offerId: '9', status: 2, route: 0 },
    ]);
    expect(out.unverified).toBe(0);
    expect(out.holderLocked).toBe(true);
  });

  it('never shows a token whose retired read failed, and counts it unverified', () => {
    const out = sortCheckAnswers(1, ME, [5n], [ok(ME), fail, summary(), ok(0), fail]);
    expect(out.positions).toEqual([]);
    expect(out.unverified).toBe(1);
    expect(out.holderLocked).toBeNull();
  });

  it('reads a holder held by their vault as held, and one whose vault did not answer as unknown', () => {
    const lockOf = (hold: boolean[]) => sortCheckAnswers(1, ME, [5n], [ok(ME), ok(false), summary(), ok(0), ok(hold)]).holderLocked;
    expect(lockOf([true, false, true, false])).toBe(true);
    expect(lockOf([true, false, false, true])).toBeNull();
    expect(lockOf([false, false, false, false])).toBe(false);
  });

  it('counts a token whose holder read failed as unverified, never dropping it in silence', () => {
    const out = sortCheckAnswers(1, ME, [5n], [fail, ok(false), summary(), ok(0), ok([false, false, false, false])]);
    expect(out.positions).toEqual([]);
    expect(out.unverified).toBe(1);
  });

  it('keeps a confirmed token whose summary or route could not be read, saying so', () => {
    const out = sortCheckAnswers(1, ME, [5n], [ok(ME), ok(false), fail, fail, ok([false, false, false, false])]);
    expect(out.positions).toEqual([
      { chainId: 1, tokenId: '5', isLender: null, loanId: null, offerId: null, status: null, route: null },
    ]);
  });
});
