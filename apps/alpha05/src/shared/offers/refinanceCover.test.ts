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

const net = (least: bigint, most: bigint) => ({ least, most });

describe('refinance cover (Codex #4505 r7, r9)', () => {
  it('sizes the wallet part as a range: the payoff less the most and the least net principal, floored at zero', () => {
    expect(walletPart(read(), net(800n, 900n))).toEqual({ least: 100n, most: 200n });
    expect(walletPart(read(), net(1200n, 1300n))).toEqual({ least: 0n, most: 0n });
    expect(walletPart(read(), net(950n, 1100n))).toEqual({ least: 0n, most: 50n });
    expect(walletPart(read(), null)).toBeNull();
    expect(walletPart({ kind: 'unread' }, net(800n, 900n))).toBeNull();
  });
  it('says whether the permission, as read, can pay it', () => {
    expect(coverStatus(read(), net(100n, 200n), 1000)).toBe('covers');
    expect(coverStatus(read(), net(0n, 0n), 1000)).toBe('not-needed');
    expect(coverStatus(read({ signer: ZERO }), net(100n, 200n), 1000)).toBe('missing');
    expect(coverStatus(read({ nonceSpent: true }), net(100n, 200n), 1000)).toBe('spent');
    expect(coverStatus(read(), net(100n, 200n), 3000)).toBe('expired');
    expect(coverStatus(read({ maxAmount: 50n }), net(100n, 200n), 1000)).toBe('short');
    expect(coverStatus({ kind: 'unread' }, null, 1000)).toBe('unknown');
    expect(coverStatus(read({ nonceSpent: null }), net(100n, 200n), 1000)).toBe('use-unread');
    expect(coverStatus(read({ nonceSpent: null, maxAmount: 50n }), net(100n, 200n), 1000)).toBe('short');
  });
  it('never states a refusal the fee charged at the opening could lift', () => {
    // The permission covers the part at the least fee but not at the full fee.
    expect(coverStatus(read({ maxAmount: 150n }), net(100n, 200n), 1000)).toBe('unsure');
    // No permission, but at the least fee the wallet pays nothing.
    expect(coverStatus(read({ signer: ZERO }), net(0n, 50n), 1000)).toBe('unsure');
  });
  it('states the part and the permission, or marks them unread', () => {
    const rows = refinanceCoverRows(read(), 7n, LEND, net(800n, 900n), 1000, copy);
    expect(rows[0].value).toEqual({ kind: 'amount', asset: LEND, amount: 200n });
    expect(rows[1].value).toEqual({ kind: 'amount', asset: LEND, amount: 100n });
    expect(rows[2].value).toEqual({ kind: 'text', text: 'refinanceCover.covers' });
    expect(rows[3].value).toEqual({ kind: 'amount', asset: LEND, amount: 300n });
    const unread = refinanceCoverRows({ kind: 'unread' }, 7n, LEND, net(800n, 900n), 1000, copy);
    expect(unread).toHaveLength(2);
    expect(unread[0].value.kind).toBe('unknown');
    expect(refinanceCoverRows(read({ signer: ZERO }), 7n, LEND, net(800n, 800n), 1000, copy)).toHaveLength(2);
  });
});
