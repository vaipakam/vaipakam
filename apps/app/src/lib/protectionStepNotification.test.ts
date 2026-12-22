import { describe, expect, it } from 'vitest';
import { PROTECTION_PHASES, PROTECTION_STEP_KINDS } from '@vaipakam/lib/protectionSteps';
import { protectionStepOf, stepAddressesOf, stepValueOf } from './protectionStepNotification';

const A = '0x00000000000000000000000000000000000000Aa';
const B = '0x00000000000000000000000000000000000000bb';
const row = (data: Record<string, unknown>, kind = 'protection_step') => ({ kind, data }) as never;

describe('#4890 — a protection_step row', () => {
  it('keeps only well-formed values, lowercased, and refuses a row with no kind or no known phase', () => {
    expect(
      protectionStepOf(row({ step: 'signerAdd', phase: 'requested', subject: A, by: 'nope', effectiveAt: 2_000, value: '-1' })),
    ).toEqual({ step: 'signerAdd', phase: 'requested', subject: A.toLowerCase(), effectiveAt: 2_000 });
    expect(protectionStepOf(row({ step: 'signerAdd', phase: 'inForce' }))).toBeNull();
    expect(protectionStepOf(row({ phase: 'completed' }))).toBeNull();
    // A step the classifier does not name is refused, so a row can never
    // carry a kind the copy has no line for.
    expect(protectionStepOf(row({ step: 'notAStep', phase: 'completed' }))).toBeNull();
    expect(protectionStepOf(row({ step: 'toString', phase: 'completed' }))).toBeNull();
    expect(protectionStepOf(row({ step: 'signerAdd', phase: 'completed' }, 'protection_changed'))).toBeNull();
  });

  it('reads the figure by kind: a span, a Ready top-up amount of its token, a borrowing, a payout', () => {
    const s = (data: Record<string, unknown>) => protectionStepOf(row({ phase: 'completed', ...data }))!;
    expect(stepValueOf(s({ step: 'delaySet', value: '86400' }))).toEqual({ kind: 'span', label: 'delay', seconds: 86_400 });
    const topUp = s({ step: 'readyTopUp', value: '5', subject: B });
    expect(stepValueOf(topUp)).toEqual({ kind: 'amount', raw: '5', asset: B });
    // The top-up's subject is its token: never shown as "the address".
    expect(stepAddressesOf(topUp)).toEqual([]);
    expect(stepValueOf(s({ step: 'readyTopUp', value: '5' })), 'no token, no amount').toBeNull();
    expect(stepValueOf(s({ step: 'exitLoosen', value: '3' }))).toEqual({ kind: 'borrowing', id: '3' });
    expect(stepValueOf(s({ step: 'payout', value: '9', subject: A }))).toEqual({ kind: 'payout', id: '9' });
    expect(stepAddressesOf(s({ step: 'payout', value: '9', subject: A }))).toEqual([{ role: 'address', address: A.toLowerCase() }]);
    expect(stepValueOf(s({ step: 'lock' }))).toBeNull();
  });

  it('keeps a payout row\'s figures apart, well-formed only, and only on a payout step (#4890)', () => {
    const s = (data: Record<string, unknown>) => protectionStepOf(row({ phase: 'completed', ...data }))!;
    const part = s({ step: 'payoutPart', value: '3', subject: A, payout: { asset: B, amount: '4', delivered: '3', remaining: '6', tokenId: 'x', assetKind: 9 } });
    expect(part.payout).toEqual({ asset: B.toLowerCase(), amount: '4', delivered: '3', remaining: '6' });
    expect(stepValueOf(part)).toEqual({ kind: 'payout', id: '3' });
    expect(s({ step: 'payout', payout: { assetKind: 1, tokenId: '77', asset: B } }).payout).toEqual({ assetKind: 1, tokenId: '77', asset: B.toLowerCase() });
    // A payout that states nothing usable has no figures; another step never carries them.
    expect(s({ step: 'payout', payout: { amount: '-1' } }).payout).toBeUndefined();
    expect(s({ step: 'lock', payout: { amount: '1' } }).payout).toBeUndefined();
  });

  it('reads a Ready idle period of 0 as no expiry, never as a span of nothing', () => {
    const s = (data: Record<string, unknown>) => protectionStepOf(row({ phase: 'completed', ...data }))!;
    expect(stepValueOf(s({ step: 'readyIdleSet', value: '0' }))).toEqual({ kind: 'noExpiry' });
    expect(stepValueOf(s({ step: 'readyIdle', value: '0' }))).toEqual({ kind: 'noExpiry' });
    expect(stepValueOf(s({ step: 'readyIdle', value: '3600' }))).toEqual({ kind: 'span', label: 'idle', seconds: 3_600 });
    // A zero delay stays a span: only the idle period reads 0 as "none".
    expect(stepValueOf(s({ step: 'delaySet', value: '0' }))).toEqual({ kind: 'span', label: 'delay', seconds: 0 });
  });

  it('reads a pair consent withdrawal with both assets, a gather with its loan, a level and a role (#4890)', () => {
    const s = (data: Record<string, unknown>) => protectionStepOf(row({ phase: 'completed', ...data }))!;
    expect(stepAddressesOf(s({ step: 'pairConsentOff', subject: A, other: B }))).toEqual([
      { role: 'lendAsset', address: A.toLowerCase() },
      { role: 'collateralAsset', address: B.toLowerCase() },
    ]);
    expect(stepValueOf(s({ step: 'gather', value: '2', ref: '7' }))).toEqual({ kind: 'gather', borrowing: '2', loan: '7' });
    expect(stepValueOf(s({ step: 'riskTier', value: '3' }))).toEqual({ kind: 'riskLevel', level: 3 });
    expect(stepValueOf(s({ step: 'role', value: '2' }))).toEqual({ kind: 'role', role: 'ownerNominee', code: 2 });
  });

  it('reads a replacement delay of 0 as unset, so the payout delay applies, never as a duration (#4890)', () => {
    const s = (data: Record<string, unknown>) => protectionStepOf(row({ phase: 'completed', ...data }))!;
    expect(stepValueOf(s({ step: 'replacementDelay', value: '0' }))).toEqual({ kind: 'payoutDelayApplies' });
    expect(stepValueOf(s({ step: 'replacementDelay', value: '86400' }))).toEqual({ kind: 'span', label: 'delay', seconds: 86_400 });
    expect(stepValueOf(s({ step: 'claimSetting', value: '604800' }))).toEqual({ kind: 'span', label: 'claimWait', seconds: 604_800 });
  });

  it("reads an exit loosening's settings by the one rule, and only on that step (#4890)", () => {
    const s = (data: Record<string, unknown>) => protectionStepOf(row({ phase: 'completed', ...data }))!;
    const exit = { form: 2, levelHf: '1100000000000000000', targetHf: '1350000000000000000', toleranceBps: 150, actInFastMarket: false };
    expect(s({ step: 'exitLoosen', value: '3', exit }).exit).toEqual({
      form: 'reduce',
      formCode: 2,
      levelHf: '1.1',
      targetHf: '1.35',
      tolerancePercent: '1.5',
      fastMarket: false,
    });
    // A close restores no level; a malformed figure is dropped, not guessed.
    expect(s({ step: 'exitLoosen', exit: { ...exit, form: 1, levelHf: 'x' } }).exit).toMatchObject({ form: 'close', targetHf: null, levelHf: null });
    expect(s({ step: 'delayLower', exit }).exit).toBeUndefined();
    expect(s({ step: 'exitLoosen' }).exit).toBeUndefined();
  });

  it('keeps a later time the step names only when the one rule reads it (#4890)', () => {
    const s = (data: Record<string, unknown>) => protectionStepOf(row({ phase: 'requested', step: 'recoveryClaim', ...data }))!;
    expect(s({ until: { label: 'claimLapses', at: 3_000 } }).until).toEqual({ label: 'claimLapses', at: 3_000 });
    expect(s({ until: { label: 'later', at: 3_000 } }).until).toBeUndefined();
    expect(s({ until: { label: 'claimLapses', at: -1 } }).until).toBeUndefined();
  });

  it('accepts every kind and phase the one classifier names', () => {
    for (const step of PROTECTION_STEP_KINDS) {
      for (const phase of PROTECTION_PHASES) {
        expect(protectionStepOf(row({ step, phase }))).toEqual({ step, phase });
      }
    }
  });
});
