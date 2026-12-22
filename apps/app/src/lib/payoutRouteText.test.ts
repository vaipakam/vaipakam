import { describe, expect, it } from 'vitest';
import { copy } from '../content/copy';
import { payoutOutcomesText, positionPayoutText } from './payoutRouteText';

const ME = '0x00000000000000000000000000000000000000a1';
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

describe('where a vault withdrawal landed', () => {
  it('says queued only from the receipt’s own row', () => {
    expect(payoutOutcomesText([], ME)).toBeNull();
    expect(payoutOutcomesText([{ kind: 'queued', recipient: ME }], ME)).toBe(copy.protection.payoutOutcomeQueued);
  });
});
