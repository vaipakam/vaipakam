import { describe, expect, it } from 'vitest';
import { copy } from '../content/copy';
import { positionPayoutText } from './payoutRouteText';

const CTL = '0x00000000000000000000000000000000000000c0';

describe('where a claim on a loan position pays', () => {
  it('is the holder’s vault, and names no wait of its own', () => {
    expect(positionPayoutText(null)).toBe(copy.protection.claimPaysVault);
  });
  it('names the account that manages that vault', () => {
    expect(positionPayoutText(CTL)).not.toBe(copy.protection.claimPaysVault);
    expect(positionPayoutText(CTL)).toContain('0x0000');
  });
});
