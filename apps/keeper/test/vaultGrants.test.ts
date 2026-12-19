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
