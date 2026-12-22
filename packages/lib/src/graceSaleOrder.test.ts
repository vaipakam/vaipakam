import { describe, expect, it } from 'vitest';
import { keccak256 } from 'viem';
import {
  GRACE_HAS_EXTENSION,
  GRACE_NO_PARTIAL_FILLS,
  GRACE_POST_INTERACTION,
  GRACE_PRE_INTERACTION,
  freshGraceOrderFields,
  graceMakerTraits,
  graceSalt,
  graceShownToBuyers,
  randomBits,
} from './graceSaleOrder';

const bit = (v: bigint, n: number) => (v >> BigInt(n)) & 1n;
const field = (v: bigint, from: number, width: number) => (v >> BigInt(from)) & ((1n << BigInt(width)) - 1n);

describe('graceMakerTraits (#3334, mirrors LibIntentCommit.requireOrderShape)', () => {
  const taker = '0x1234567890abcdef1234567890abcdef12345678' as const;

  it('sets the four required flags and clears the four refused ones', () => {
    const t = graceMakerTraits({ deadline: 1_900_000_000n, namedTaker: null, nonce: 7n });
    for (const f of [GRACE_NO_PARTIAL_FILLS, GRACE_PRE_INTERACTION, GRACE_POST_INTERACTION, GRACE_HAS_EXTENSION]) {
      expect(t & f).toBe(f);
    }
    for (const n of [254, 250, 248, 247]) expect(bit(t, n)).toBe(0n);
  });

  it('places expiration, nonce and the named buyer in their fields', () => {
    const t = graceMakerTraits({ deadline: 1_900_000_000n, namedTaker: taker, nonce: (1n << 40n) - 1n });
    expect(field(t, 80, 40)).toBe(1_900_000_000n);
    expect(field(t, 120, 40)).toBe((1n << 40n) - 1n);
    expect(field(t, 0, 80)).toBe(BigInt(taker) & ((1n << 80n) - 1n));
    expect(field(graceMakerTraits({ deadline: 5n, namedTaker: null, nonce: 0n }), 0, 80)).toBe(0n);
  });

  it('refuses a deadline or nonce wider than 40 bits', () => {
    expect(() => graceMakerTraits({ deadline: 1n << 40n, namedTaker: null, nonce: 0n })).toThrow();
    expect(() => graceMakerTraits({ deadline: 0n, namedTaker: null, nonce: 0n })).toThrow();
    expect(() => graceMakerTraits({ deadline: 5n, namedTaker: null, nonce: 1n << 40n })).toThrow();
  });
});

describe('graceSalt', () => {
  it('binds the low 160 bits to keccak256(extension)', () => {
    const ext = '0xdeadbeef' as const;
    const s = graceSalt(ext, 3n);
    expect(s & ((1n << 160n) - 1n)).toBe(BigInt(keccak256(ext)) & ((1n << 160n) - 1n));
    expect(s >> 160n).toBe(3n);
    expect(() => graceSalt(ext, 1n << 96n)).toThrow();
  });

  it('fresh fields differ between posts and keep the binding', () => {
    const a = freshGraceOrderFields({ deadline: 99n, namedTaker: null, extension: '0x01' });
    const b = freshGraceOrderFields({ deadline: 99n, namedTaker: null, extension: '0x01' });
    expect(a.salt === b.salt && a.makerTraits === b.makerTraits).toBe(false);
    expect(a.salt & ((1n << 160n) - 1n)).toBe(b.salt & ((1n << 160n) - 1n));
    expect(randomBits(40) < 1n << 40n).toBe(true);
  });
});

describe('graceShownToBuyers', () => {
  it('reads yes only on an acknowledgement, and unknown with no record', () => {
    expect(graceShownToBuyers({ status: 'acknowledged' })).toBe('yes');
    expect(graceShownToBuyers({ status: 'sent' })).toBe('notYet');
    expect(graceShownToBuyers({ status: 'failed', lastError: 'relay_budget' })).toBe('failed');
    expect(graceShownToBuyers({ status: 'ended' })).toBe('unknown');
    expect(graceShownToBuyers({ status: 'whatever' })).toBe('unknown');
    expect(graceShownToBuyers(null)).toBe('unknown');
    expect(graceShownToBuyers(undefined)).toBe('unknown');
  });
});
