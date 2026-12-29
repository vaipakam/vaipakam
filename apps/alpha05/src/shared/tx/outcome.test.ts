import { describe, expect, it } from 'vitest';
import { missing, nothingChanged, recordedOther, summarize } from './outcome';

describe('summarize', () => {
  it('is unknown with no legs or only unknown legs', () => {
    expect(summarize([], 1).verdict).toBe('unknown');
    expect(summarize([{ status: 'unknown', label: 'a', reason: 'r' }], 1).verdict).toBe('unknown');
  });
  it('is partial when some legs are done and some are not', () => {
    const out = summarize(
      [
        { status: 'done', label: 'approve' },
        { status: 'not-done', label: 'accept', reason: 'reverted', proof: 'reverted' },
      ],
      1,
    );
    expect(out.verdict).toBe('partial');
  });
  it('is partial, never done, when a done leg sits beside an unknown one', () => {
    const out = summarize(
      [
        { status: 'done', label: 'a' },
        { status: 'unknown', label: 'b', reason: 'read failed' },
      ],
      1,
    );
    expect(out.verdict).toBe('partial');
  });
  it('is unknown, never partial, when nothing is confirmed done and a leg is unknown', () => {
    const out = summarize(
      [
        { status: 'not-done', label: 'claim 1', reason: 'reverted', proof: 'reverted' },
        { status: 'unknown', label: 'claim 2', reason: 'read-back failed' },
      ],
      1,
    );
    expect(out.verdict).toBe('unknown');
  });
  it('is not-done when every leg is confirmed not done', () => {
    expect(summarize([{ status: 'not-done', label: 'a', reason: 'reverted', proof: 'reverted' }], 1).verdict).toBe('not-done');
  });
  it('is done only when every leg is done', () => {
    expect(summarize([{ status: 'done', label: 'a' }], 1).verdict).toBe('done');
  });
});

describe('what a missing record proves', () => {
  it('is unknown without a read-back, or when the read-back moved or failed', () => {
    for (const same of [undefined, null, false]) expect(missing('a', 'r', same)).toEqual({ status: 'unknown', label: 'a', reason: 'r' });
  });
  it('is not done when the chain still shows the old value', () => {
    expect(missing('a', 'r', true)).toEqual({ status: 'not-done', label: 'a', reason: 'r', proof: 'read-back' });
  });
  it('is stated when the transaction recorded another value', () => {
    expect(recordedOther(false, 'a', 'r')).toMatchObject({ status: 'not-done', proof: 'stated' });
    expect(recordedOther(null, 'a', 'r').status).toBe('unknown');
  });
  it('says nothing changed only when every part failed or was never sent', () => {
    const at = (proof: 'reverted' | 'stated' | 'read-back') => ({ status: 'not-done' as const, label: 'a', reason: 'r', proof });
    expect(nothingChanged([at('reverted'), at('reverted')])).toBe(true);
    expect(nothingChanged([at('reverted'), at('read-back')])).toBe(false);
    expect(nothingChanged([at('stated')])).toBe(false);
    expect(nothingChanged([])).toBe(false);
  });
});
