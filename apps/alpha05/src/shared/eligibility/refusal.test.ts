import { describe, expect, it } from 'vitest';
import { DEADLINE_PASSED, UNRECOGNISED, USER_REJECTED, refusalFromError, stoppedSend } from './refusal';
import { SubmissionUnknown } from '../tx/submission';

describe('refusalFromError', () => {
  it('names the wallet decline', () => {
    const r = refusalFromError(Object.assign(new Error('User rejected the request.'), { code: 4001 }));
    expect(r.code).toBe(USER_REJECTED);
    expect(r.reason).toMatch(/Nothing was sent/);
  });
  it("uses the protocol's own custom-error name from the decoded revert", () => {
    const err = Object.assign(new Error('reverted'), { cause: { data: { errorName: 'InsufficientCollateral' } } });
    const r = refusalFromError(err);
    expect(r.code).toBe('InsufficientCollateral');
    expect(r.reason).toMatch(/^The protocol refused this step: /);
  });
  it('words a deadline that ran out in plain copy (#3412)', () => {
    const err = Object.assign(new Error('reverted'), { cause: { data: { errorName: 'DeadlinePassed' } } });
    const r = refusalFromError(err);
    expect(r.code).toBe(DEADLINE_PASSED);
    expect(r.reason).toMatch(/waited too long/);
    expect(r.reason).toMatch(/send it again/);
    // Known by its selector alone, it reads the same.
    expect(refusalFromError(Object.assign(new Error('x'), { data: '0xbfb22adf' + '00'.repeat(32) })).code).toBe(DEADLINE_PASSED);
  });
  it('words a flagged wallet for any step, a withdrawal of its own money included (PLT-065)', () => {
    const named = refusalFromError(Object.assign(new Error('reverted'), { cause: { data: { errorName: 'SanctionedAddress' } } }));
    expect(named.code).toBe('SanctionedAddress');
    expect(named.reason).toMatch(/sanctions screen flags a wallet in it/);
    expect(named.reason).toMatch(/cannot be read, a flag confirmed earlier still counts/);
    // The catalogue's text is about pairing two parties of an offer.
    expect(named.reason).not.toMatch(/pair you/);
    expect(refusalFromError(Object.assign(new Error('x'), { data: '0x80279111' + '00'.repeat(32) }))).toEqual(named);
  });
  it('words a lending asset that cannot be sold readily (#4537)', () => {
    const lending = refusalFromError(Object.assign(new Error('x'), { data: '0x58997a9a' + '00'.repeat(32) }));
    expect(lending.code).toBe('BasketLendingAssetNotLiquid');
    expect(lending.reason).toMatch(/Pick another asset to lend/);
  });
  it('resolves a known selector without a decoded name', () => {
    const err = Object.assign(new Error('x'), { data: '0xa9ad62f8' });
    expect(refusalFromError(err).code).toBe('FunctionDoesNotExist');
  });
  it('keeps an unknown selector as the refusal code, stated as unnamed', () => {
    const err = Object.assign(new Error('x'), { data: '0xdeadbeef' + '00'.repeat(32) });
    const r = refusalFromError(err);
    expect(r.code).toBe('0xdeadbeef');
    expect(r.reason).toMatch(/cannot name/);
  });
  it('is still a refusal, with a stated unknown, for anything else', () => {
    const r = refusalFromError(new Error('socket hang up'));
    expect(r.code).toBe(UNRECOGNISED);
    expect(r.reason).toMatch(/cannot name: socket hang up/);
    expect(refusalFromError(undefined).code).toBe(UNRECOGNISED);
  });
  it('carries the remedy the caller can offer', () => {
    expect(refusalFromError(new Error('x'), { label: 'Add collateral', to: '/positions/1' }).remedy).toEqual({ label: 'Add collateral', to: '/positions/1' });
  });
  it('words a send whose outcome is unknown as that, never as a refusal', () => {
    const e = new SubmissionUnknown('It may have been sent.', Object.assign(new Error('timeout'), { code: -1 }));
    expect(refusalFromError(stoppedSend('X', e, (r) => `stopped: ${r}`))).toMatchObject({ reason: 'It may have been sent.' });
    expect(refusalFromError(stoppedSend('X', new Error('no'), (r) => `stopped: ${r}`)).reason).toMatch(/^stopped: /);
  });
});
