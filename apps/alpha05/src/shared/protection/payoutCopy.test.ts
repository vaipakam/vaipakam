import { describe, expect, it } from 'vitest';
import { payoutLegs, routeChanged, routedDestination, routedLeg, routeNotes } from './payoutCopy';

const copy = { text: (k: string) => k, format: (k: string) => k } as never;
const ME = '0x00000000000000000000000000000000000000aa' as const;
const NEXT = '0x00000000000000000000000000000000000000bb' as const;
const on = { enabled: true, locked: false, delaySeconds: 3600, requireCosign: false, retired: false, controller: '0x0000000000000000000000000000000000000000' as const };

describe('payout copy', () => {
  it('leaves the plain wallet route and an unread mode to the flow', () => {
    expect(routedDestination('wallet', on, copy)).toBeNull();
    expect(routedDestination('unknown', null, copy)).toBeNull();
    expect(routeNotes('wallet', on, copy)).toEqual([]);
    expect(routeNotes('unknown', null, copy)).toEqual(['payout.protectionUnread']);
  });
  it('names a secondary signer on a queued payment only while the account requires one', () => {
    expect(routedDestination('queued', { ...on, requireCosign: true }, copy)).toBe('payout.toQueuedCosign');
    expect(routeNotes('queued', { ...on, requireCosign: true }, copy)).toEqual(['payout.queuedNote', 'payout.cosignNote']);
    expect(routeNotes('vault', { ...on, requireCosign: true }, copy)).toEqual(['payout.vaultNote']);
    expect(routedLeg({ kind: 'queued', amount: 1n, releaseAt: 1n, recipient: ME }, '1', { ...on, requireCosign: true }, copy)).toBe('payout.legQueuedCosign');
    expect(routedLeg({ kind: 'held', amount: 1n }, '1', { ...on, locked: true }, copy)).toBe('payout.legHeld');
    // Unlocked, a held payout means the queue was full, or the account locked since the read.
    expect(routedLeg({ kind: 'held', amount: 1n }, '1', on, copy)).toBe('payout.legHeldEither');
    expect(routedLeg({ kind: 'vault', amount: 1n }, '1', on, copy)).toBe('payout.legVault');
  });
  it('names the vault for a credited payment, and the withdrawal delay only under protected mode', () => {
    expect(routedDestination('credit', null, copy)).toBe('payout.toCredit');
    expect(routeNotes('credit', { ...on, enabled: false }, copy)).toEqual(['payout.creditNote']);
    expect(routeNotes('credit', null, copy)).toEqual(['payout.creditNote']);
    expect(routeNotes('credit', on, copy)).toEqual(['payout.creditNote', 'payout.creditProtectedNote']);
    expect(routedLeg({ kind: 'credit', amount: 1n }, '1', on, copy)).toBe('payout.legCredit');
  });
  it('names the expected place, not the wallet, when nothing landed for a credited payment', () => {
    const p = { outcomes: [], wallet: 0n, expected: 5n, protection: null, what: (v: bigint) => `${v}`, exact: (v: bigint) => `${v}`, walletLeg: (w: string) => `wallet ${w}`, walletOther: () => 'other' };
    expect(payoutLegs({ ...p, none: (w) => `vault ${w}` }, copy)).toEqual([{ status: 'unknown', label: 'vault 5', reason: 'other' }]);
    expect(payoutLegs(p, copy)).toEqual([{ status: 'unknown', label: 'wallet 0', reason: 'other' }]);
  });
  it('counts a delay or a secondary signer as a change only on a queued payment', () => {
    expect(routeChanged({ route: 'queued', protection: on }, { route: 'queued', protection: { ...on, delaySeconds: 1 } })).toBe(true);
    expect(routeChanged({ route: 'vault', protection: on }, { route: 'vault', protection: { ...on, delaySeconds: 1 } })).toBe(false);
    expect(routeChanged({ route: 'wallet', protection: on }, { route: 'queued', protection: on })).toBe(true);
  });
});

describe('the platform’s withdrawal limit and the escape’s recovery address', () => {
  const said = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k}(${Object.values(v).join('|')})` } as never;
  const off = { ...on, enabled: false, delaySeconds: 0 };
  const exit = (waits: boolean | null, delaySeconds: number) => ({ limit: { waits, delaySeconds, payableNow: 5n }, escaping: false, recovery: null }) as const;
  it('names how long a held withdrawal waits and what could be paid at once', () => {
    expect(routedDestination('limited', off, said, { exit: exit(true, 86_400) })).toBe('payout.toLimited(24 h)');
    expect(routedDestination('limited', off, said, { exit: { ...exit(true, 0), limit: null } })).toBe('payout.toLimitedUnread');
    expect(routeNotes('limited', off, said, { exit: exit(true, 86_400), atOnce: '5 X' })).toEqual(['payout.limitedNote', 'payout.limitedAtOnce(5 X)']);
  });
  it('states the longer of the two waits for a protected account', () => {
    expect(routedDestination('queued', on, said, { exit: exit(true, 86_400) })).toContain('24 h');
    expect(routeNotes('queued', on, said, { exit: exit(true, 86_400) })).toContain('payout.limitLonger(24 h)');
    expect(routeNotes('queued', on, said, { exit: exit(null, 86_400) })).toContain('payout.limitMayBeLonger(24 h)');
    expect(routeNotes('queued', on, said, { exit: exit(true, 60) })).toEqual(['payout.queuedNote']);
    expect(routeNotes('queued', on, said, { exit: { ...exit(true, 0), limit: null } })).toContain('payout.limitUnread');
  });
  it('names the recovery address the open escape route pays, or that it was not read', () => {
    const escape = { limit: { waits: false, delaySeconds: 0, payableNow: null }, escaping: true, recovery: NEXT } as const;
    expect(routedDestination('recovery', off, said, { exit: escape })).toBe(`payout.toRecovery(${NEXT})`);
    expect(routeNotes('recovery', off, said, { exit: escape })).toEqual(['payout.recoveryNote']);
    expect(routeNotes('unknown', off, said, { exit: { ...escape, recovery: 'unread' } })).toEqual(['payout.recoveryUnread']);
    expect(routeNotes('unknown', off, said, { exit: { ...exit(true, 0), limit: null } })).toEqual(['payout.limitUnread']);
  });
  it('counts a new wait or a new address as a change, never what the limit would pay at once', () => {
    const at = (e: ReturnType<typeof exit>) => ({ route: 'limited', protection: off, exit: e }) as const;
    expect(routeChanged(at(exit(true, 60)), at(exit(true, 120)))).toBe(true);
    expect(routeChanged(at(exit(true, 60)), { ...at(exit(true, 60)), exit: { ...exit(true, 60), limit: { waits: true, delaySeconds: 60, payableNow: 1n } } })).toBe(false);
  });
});

describe('a retired account', () => {
  // The words the copy is given, so the wallet a release goes to shows.
  const said = {
    text: (k: string) => k,
    format: (k: string, v: Record<string, string>) => `${k}(${Object.values(v).join('|')})`,
  } as never;
  const retired = { ...on, retired: true, controller: NEXT };
  it('names the wallet that now manages it as where a queued payout is released', () => {
    expect(routedDestination('queued', on, said)).toContain('payout.yourWallet');
    expect(routedDestination('queued', retired, said)).toContain('payout.controllerWallet(0x0000…00bb)');
    expect(routeNotes('queued', retired, said)).toEqual([`payout.queuedControllerNote(${NEXT})`]);
    expect(routedLeg({ kind: 'queued', amount: 1n, releaseAt: 1n, recipient: NEXT }, '1', retired, said)).toContain('payout.controllerWallet(0x0000…00bb)');
  });
  it('counts a retirement or a new controller as a change to a queued payment', () => {
    expect(routeChanged({ route: 'queued', protection: on }, { route: 'queued', protection: retired })).toBe(true);
    expect(routeChanged({ route: 'queued', protection: retired }, { route: 'queued', protection: { ...retired, controller: ME } })).toBe(true);
    expect(routeChanged({ route: 'queued', protection: retired }, { route: 'queued', protection: { ...retired } })).toBe(false);
  });
});

describe('payoutLegs', () => {
  const base = {
    wallet: 0n,
    protection: on,
    what: (v: bigint) => v.toString(),
    exact: (v: bigint) => v.toString(),
    walletLeg: (w: string) => `wallet ${w}`,
    walletOther: (g: string, e: string) => `wallet ${g}/${e}`,
  };
  it('states each place a split payment went and counts them together', () => {
    const legs = payoutLegs(
      {
        ...base,
        outcomes: [
          { kind: 'queued', amount: 7n, releaseAt: 1n, recipient: ME },
          { kind: 'held', amount: 5n },
        ],
        expected: 12n,
      },
      copy,
    );
    expect(legs).toEqual([
      { status: 'done', label: 'payout.legQueued' },
      { status: 'done', label: 'payout.legHeldEither' },
    ]);
  });
  it('flags a total short of the review on the last leg', () => {
    const legs = payoutLegs({ ...base, outcomes: [{ kind: 'queued', amount: 7n, releaseAt: 1n, recipient: ME }], expected: 12n }, copy);
    expect(legs.at(-1)).toMatchObject({ status: 'unknown', reason: 'payout.totalOther' });
    expect(payoutLegs({ ...base, outcomes: [], expected: 3n }, copy)).toEqual([{ status: 'unknown', label: 'wallet 0', reason: 'wallet 0/3' }]);
  });
});
