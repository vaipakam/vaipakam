import { describe, expect, it } from 'vitest';
import { DEFAULT_RENEWAL_INPUT, NO_RENEWAL, parseRenewal } from './renewal';

const TODAY = '2027-01-10';

describe('#3379 B3 part 2c-3a: the renewal terms the owner types', () => {
  it('is never pre-filled, and an empty limit is refused', () => {
    expect(DEFAULT_RENEWAL_INPUT.renewCeiling).toBe('');
    expect(parseRenewal(DEFAULT_RENEWAL_INPUT, 6, TODAY)).toEqual({ ok: false, errors: { renewCeiling: 'empty' } });
    expect(parseRenewal({}, 6, TODAY)).toEqual({ ok: false, errors: { renewCeiling: 'empty' } });
  });

  it('reads 0 as no renewal, whatever the other fields say', () => {
    expect(parseRenewal({ renewCeiling: '0', renewInterest: true, renewUntil: 'x' }, 6, TODAY)).toEqual({ ok: true, terms: NO_RENEWAL });
    expect(NO_RENEWAL).toEqual({ ceiling: 0n, interest: false, until: 0n });
  });

  it('needs a last day after today for a limit above 0', () => {
    expect(parseRenewal({ renewCeiling: '10', renewUntil: '' }, 6, TODAY)).toEqual({ ok: false, errors: { renewUntil: 'date' } });
    expect(parseRenewal({ renewCeiling: '10', renewUntil: TODAY }, 6, TODAY)).toEqual({ ok: false, errors: { renewUntil: 'past' } });
    const ok = parseRenewal({ renewCeiling: '10.5', renewInterest: true, renewUntil: '2027-02-01' }, 6, TODAY);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.terms.ceiling).toBe(10_500_000n);
      expect(ok.terms.interest).toBe(true);
      // The last second of that day where the reader is.
      expect(ok.terms.until).toBe(BigInt(Math.floor(new Date(2027, 1, 1, 23, 59, 59).getTime() / 1000)));
    }
  });

  it('refuses a limit with more decimals than the asset has', () => {
    expect(parseRenewal({ renewCeiling: '1.1234567', renewUntil: '2027-02-01' }, 6, TODAY)).toEqual({ ok: false, errors: { renewCeiling: 'decimals' } });
  });
});
