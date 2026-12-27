/**
 * Protected account mode — the pure classification the protection page
 * renders from. The order matters: the contract checks the lock first,
 * then the release time, then the co-signature, so a row is described by
 * the FIRST thing that would refuse its release.
 */
import { describe, expect, it } from 'vitest';
import { additionStatus, ownFundingVerdict, chainNowOf, cosignOffer, hasReplacement, isDue, isManager, payoutStatus, replacementStage, type ProtectedAccountRecord } from './protectedAccount';

const ACCOUNT = '0x00000000000000000000000000000000000000a1';
const CONTROLLER = '0x00000000000000000000000000000000000000c2';
const ZERO = '0x0000000000000000000000000000000000000000';

const record = (over: Partial<ProtectedAccountRecord> = {}): ProtectedAccountRecord => ({
  enabled: true,
  locked: false,
  requireCosign: false,
  retired: false,
  delaySeconds: 172_800,
  pendingDelay: 0,
  pendingDelayAt: 0n,
  pendingDisableAt: 0n,
  pendingUnlockAt: 0n,
  pendingCosignOffAt: 0n,
  cooldownUntil: 0n,
  lockedAt: 0n,
  lockedBy: ZERO,
  controller: ZERO,
  retiredPendingUnpinAt: 0n,
  ...over,
});

describe('payoutStatus', () => {
  const row = { releaseAt: 1_000n, cosigned: false, needsCosign: false as boolean | null };

  it('reports the lock before anything else', () => {
    expect(payoutStatus({ ...row, needsCosign: true }, record({ locked: true }), 5_000n)).toBe('locked');
    expect(payoutStatus({ ...row, needsCosign: null }, record({ locked: true }), 5_000n)).toBe('locked');
  });

  it('waits until the release time, whatever the co-signature answer', () => {
    for (const needsCosign of [true, false, null]) {
      expect(payoutStatus({ ...row, needsCosign }, record(), 999n)).toBe('waiting');
    }
  });

  it('is due at exactly the release time', () => {
    expect(payoutStatus(row, record(), 1_000n)).toBe('due');
  });

  it("takes the row's own answer, not the account's setting", () => {
    // An unverified destination needs a co-signature with the setting off,
    // and an account without signers needs none with it on.
    expect(payoutStatus({ ...row, needsCosign: true }, record(), 1_000n)).toBe('needsCosign');
    expect(payoutStatus(row, record({ requireCosign: true }), 1_000n)).toBe('due');
    expect(payoutStatus({ ...row, needsCosign: true, cosigned: true }, record(), 1_000n)).toBe('due');
  });

  it('states an unread answer as unknown with the setting on or off, never as due', () => {
    for (const requireCosign of [true, false]) {
      expect(payoutStatus({ ...row, needsCosign: null }, record({ requireCosign }), 1_000n)).toBe('cosignUnknown');
    }
  });
});

describe('cosignOffer', () => {
  const ME = '0x00000000000000000000000000000000000000aa' as const;
  const row = {
    recipient: '0x00000000000000000000000000000000000000BB' as `0x${string}`,
    cosigned: false,
    needsCosign: true as boolean | null,
  };

  it('stays open to another signer once one co-signature is in', () => {
    expect(cosignOffer(row, true, ME)).toBe('first');
    expect(cosignOffer({ ...row, cosigned: true }, true, ME)).toBe('another');
  });

  it('is unknown when the row could not say', () => {
    expect(cosignOffer({ ...row, needsCosign: null }, true, ME)).toBe('unknown');
  });

  it('offers nothing where none is needed, to a wallet that is no signer, or for a payout to itself', () => {
    expect(cosignOffer({ ...row, needsCosign: false }, true, ME)).toBe('none');
    expect(cosignOffer(row, false, ME)).toBe('none');
    expect(cosignOffer(row, true, undefined)).toBe('none');
    expect(cosignOffer({ ...row, recipient: ME }, true, ME.toUpperCase().replace('0X', '0x'))).toBe('none');
  });
});

describe('isDue', () => {
  it('treats zero as no pending change, never as due', () => {
    expect(isDue(0n, 10_000n)).toBe(false);
  });

  it('is due from the stated time on', () => {
    expect(isDue(100n, 99n)).toBe(false);
    expect(isDue(100n, 100n)).toBe(true);
  });
});

describe('additionStatus', () => {
  it('waits until it matures, is ready for one further delay, then expires', () => {
    expect(additionStatus(100n, 50, 99n)).toBe('waiting');
    expect(additionStatus(100n, 50, 100n)).toBe('ready');
    expect(additionStatus(100n, 50, 150n)).toBe('ready');
    expect(additionStatus(100n, 50, 151n)).toBe('expired');
  });
});

describe('chainNowOf', () => {
  it('adds wall time elapsed since the pinned read to the block time', () => {
    expect(chainNowOf({ chainNowSec: 500n, fetchedAtMs: 1_000_000 }, 1_030)).toBe(530n);
  });

  it('never moves the clock backwards when the wall clock is behind', () => {
    expect(chainNowOf({ chainNowSec: 500n, fetchedAtMs: 1_000_000 }, 900)).toBe(500n);
  });
});

describe('isManager', () => {
  it('is the account itself while it is not retired', () => {
    expect(isManager(ACCOUNT, record(), ACCOUNT.toUpperCase().replace('0X', '0x'))).toBe(true);
    expect(isManager(ACCOUNT, record(), CONTROLLER)).toBe(false);
  });

  it('is only the controller once the account is retired', () => {
    const r = record({ retired: true, controller: CONTROLLER });
    expect(isManager(ACCOUNT, r, CONTROLLER)).toBe(true);
    expect(isManager(ACCOUNT, r, ACCOUNT)).toBe(false);
  });

  it('is nobody without a connected wallet', () => {
    expect(isManager(ACCOUNT, record(), undefined)).toBe(false);
  });
});

describe('hasReplacement', () => {
  it('reads a zero nominee or an unread state as no proposal', () => {
    expect(hasReplacement(null)).toBe(false);
    expect(
      hasReplacement({ nominee: ZERO, proposedBy: ZERO, readyAt: 0n, round: 0, approvals: 0, threshold: 0 }),
    ).toBe(false);
    expect(
      hasReplacement({ nominee: CONTROLLER, proposedBy: ACCOUNT, readyAt: 0n, round: 1, approvals: 1, threshold: 2 }),
    ).toBe(true);
  });
});

describe('replacementStage', () => {
  const account = '0x00000000000000000000000000000000000000a1' as const;
  const nominee = '0x00000000000000000000000000000000000000b2' as const;
  const s = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      signer: `0x${(0xc0 + i).toString(16).padStart(40, '0')}` as `0x${string}`,
      removeAt: 0n,
    }));
  const rec = { retired: false, controller: '0x0000000000000000000000000000000000000000' } as unknown as Parameters<
    typeof replacementStage
  >[1];
  const base = { nominee, proposedBy: s(1)[0].signer, readyAt: 100n, round: 1, approvals: 2, threshold: 2 };

  it('is due once a signer-led move keeps its majority past readyAt', () => {
    expect(replacementStage(base, rec, account, s(3), 100n)).toBe('due');
    expect(replacementStage(base, rec, account, s(3), 99n)).toBe('scheduled');
  });
  it('reports a lost quorum instead of offering completion', () => {
    expect(replacementStage({ ...base, approvals: 1 }, rec, account, s(3), 200n)).toBe('quorumLost');
    expect(replacementStage(base, rec, account, s(2), 200n)).toBe('quorumLost');
    expect(replacementStage({ ...base, readyAt: 0n, approvals: 1 }, rec, account, s(3), 200n)).toBe('collecting');
  });
  it('needs no signer approval for the manager’s own move', () => {
    expect(replacementStage({ ...base, proposedBy: account, approvals: 0 }, rec, account, [], 200n)).toBe('due');
  });
  it('refuses a nominee who became a signer, and is unknown without the signer list', () => {
    expect(replacementStage({ ...base, nominee: s(3)[2].signer }, rec, account, s(3), 200n)).toBe('nomineeIsSigner');
    expect(replacementStage(base, rec, account, null, 200n)).toBeNull();
  });
});

describe('ownFundingVerdict', () => {
  const rec = (retired: boolean) =>
    ({ retired, controller: '0x00000000000000000000000000000000000000c1' }) as unknown as ProtectedAccountRecord;
  it('is unread until the record is read', () => {
    expect(ownFundingVerdict(undefined, false).kind).toBe('unread');
    expect(ownFundingVerdict({ supported: true, recordFailed: false, record: rec(false) }, true).kind).toBe('unread');
    expect(ownFundingVerdict({ supported: true, recordFailed: true, record: null }, false).kind).toBe('unread');
  });
  it('is open on a Diamond without protected account mode', () => {
    expect(ownFundingVerdict({ supported: false, recordFailed: false, record: null }, false).kind).toBe('open');
  });
  it('refuses a retired wallet and names its controller', () => {
    expect(ownFundingVerdict({ supported: true, recordFailed: false, record: rec(true) }, false)).toEqual({
      kind: 'retired',
      controller: '0x00000000000000000000000000000000000000c1',
    });
    expect(ownFundingVerdict({ supported: true, recordFailed: false, record: rec(false) }, false).kind).toBe('open');
  });
});

