import { describe, expect, it } from 'vitest';
import { coverStatus, refinanceCoverRows, walletPart, type RefinanceCover } from './refinanceCover';

const copy = { text: (k: string) => k, format: (k: string) => k } as never;
const LEND = '0x00000000000000000000000000000000000000a1' as const;
const SIGNER = '0x00000000000000000000000000000000000000b1' as const;
const ZERO = '0x0000000000000000000000000000000000000000' as const;
const read = (p: Partial<Extract<RefinanceCover, { kind: 'read' }>> = {}): RefinanceCover => ({
  kind: 'read',
  payoffNow: 1000n,
  signer: SIGNER,
  maxAmount: 300n,
  deadline: 2000n,
  nonceSpent: false,
  ...p,
});

describe('refinance cover (Codex #4505 r7)', () => {
  it('sizes the wallet part as the payoff less the least net principal, floored at zero', () => {
    expect(walletPart(read(), 800n)).toBe(200n);
    expect(walletPart(read(), 1200n)).toBe(0n);
    expect(walletPart(read(), null)).toBeNull();
    expect(walletPart({ kind: 'unread' }, 800n)).toBeNull();
  });
  it('says whether the permission, as read, can pay it', () => {
    expect(coverStatus(read(), 200n, 1000)).toBe('covers');
    expect(coverStatus(read(), 0n, 1000)).toBe('not-needed');
    expect(coverStatus(read({ signer: ZERO }), 200n, 1000)).toBe('missing');
    expect(coverStatus(read({ nonceSpent: true }), 200n, 1000)).toBe('spent');
    expect(coverStatus(read(), 200n, 3000)).toBe('expired');
    expect(coverStatus(read({ maxAmount: 100n }), 200n, 1000)).toBe('short');
    expect(coverStatus({ kind: 'unread' }, null, 1000)).toBe('unknown');
  });
  it('states the part and the permission, or marks them unread', () => {
    const rows = refinanceCoverRows(read(), 7n, LEND, 800n, 1000, copy);
    expect(rows[0].value).toEqual({ kind: 'amount', asset: LEND, amount: 200n });
    expect(rows[1].value).toEqual({ kind: 'text', text: 'refinanceCover.covers' });
    expect(rows[2].value).toEqual({ kind: 'amount', asset: LEND, amount: 300n });
    const unread = refinanceCoverRows({ kind: 'unread' }, 7n, LEND, 800n, 1000, copy);
    expect(unread).toHaveLength(2);
    expect(unread[0].value.kind).toBe('unknown');
    expect(refinanceCoverRows(read({ signer: ZERO }), 7n, LEND, 800n, 1000, copy)).toHaveLength(2);
  });
});
