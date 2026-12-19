import { expect, test } from 'vitest';
import { enabledClaim, nominatedId } from '../src/vaultGrants';

test('only positive uint256 ids nominate a permission check', () => {
  expect(nominatedId('123')).toBe(123n);
  for (const x of [undefined, 0, '1e3', '-2', 1n << 256n]) expect(nominatedId(x)).toBeNull();
});
test('only a currently eligible and enabled position can proceed to simulation', () => {
  expect(enabledClaim(['owner', true, true])).toBe(true);
  for (const row of [undefined, [], ['owner', false, true], ['owner', true, false]])
    expect(enabledClaim(row)).toBe(false);
});

import { refillDue } from '../src/vaultGrants';
test('refills require live permission and a positive on-chain amount', () => {
  expect(refillDue({ live: true, amount: 1n })).toBe(true);
  for (const x of [null, { live: true, amount: 0n }, { live: false, amount: 1n }]) expect(refillDue(x)).toBe(false);
});
