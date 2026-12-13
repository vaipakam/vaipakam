import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PIN_DELAY_TYPES } from './pinDelay';
import { CANCEL_PIN_TYPES, PIN_CHANGE_TYPES, pinSignatureExpiry, PIN_SIGNATURE_LIFETIME_SECONDS } from './vaultCode';

// The registry hashes each signed step against a type string of its own. The
// app's typed-data definitions must name the same fields in the same order,
// or every signature the wallet makes is refused; read the strings from the
// contract itself so the two cannot drift.
const sol = readFileSync(new URL('../../../../../contracts/src/VaultBeacon.sol', import.meta.url), 'utf8');
const typeString = (types: Record<string, readonly { name: string; type: string }[]>) =>
  Object.entries(types).map(([name, fields]) => `${name}(${fields.map((f) => `${f.type} ${f.name}`).join(',')})`)[0];

describe('the signed pin steps match the registry', () => {
  for (const [name, types] of [['PinChange', PIN_CHANGE_TYPES], ['CancelPin', CANCEL_PIN_TYPES], ['PinDelay', PIN_DELAY_TYPES]] as const) {
    it(`${name} carries the registry's fields, expiry included`, () => {
      const s = typeString(types);
      expect(sol).toContain(`keccak256("${s}")`);
      expect(s).toContain('uint64 expiry');
    });
  }
  it('the expiry is a nonzero time after the chain clock it was counted from', () => {
    expect(pinSignatureExpiry(1_000n)).toBe(1_000n + BigInt(PIN_SIGNATURE_LIFETIME_SECONDS));
    expect(PIN_SIGNATURE_LIFETIME_SECONDS).toBeGreaterThan(0);
  });
});
