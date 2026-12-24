import { describe, expect, it } from 'vitest';
import { consentStands, consentSubject } from './consentFor';

const A = '0x00000000000000000000000000000000000000Aa';
const B = '0x00000000000000000000000000000000000000bb';

describe('a tick on a final step', () => {
  it('stands for exactly what it was given for', () => {
    expect(consentStands(consentSubject(A), consentSubject(A.toLowerCase()))).toBe(true);
    expect(consentStands(consentSubject(5, 0), consentSubject(5, 0))).toBe(true);
  });
  it('comes off when the address, the fee or the share changes', () => {
    expect(consentStands(consentSubject(A), consentSubject(B))).toBe(false);
    expect(consentStands(consentSubject(5, 0), consentSubject(50, 0))).toBe(false);
    expect(consentStands(consentSubject(5, 0), consentSubject(5, 1000))).toBe(false);
  });
  it('covers nothing while a part is not known, and nothing before it is given', () => {
    expect(consentSubject(null, 0)).toBeNull();
    expect(consentSubject(5, undefined)).toBeNull();
    expect(consentStands(consentSubject(null), consentSubject(null))).toBe(false);
    expect(consentStands(null, consentSubject(A))).toBe(false);
  });
});
