import { describe, expect, it } from 'vitest';
import { getAddress, decodeFunctionData, encodeAbiParameters, encodeFunctionData, encodeEventTopics, type Abi, type Log } from 'viem';
import { ClaimFacetABI } from '@vaipakam/contracts/abis';
import {
  claimRunBlockers,
  claimRunCall,
  claimRunChanged,
  claimRunReceipt,
  claimRunState,
  consentRecorded,
  measureClaimRun,
  runRecorded,
  type ClaimRunFacts,
  type ClaimRunLoan,
  type ClaimRunReview,
} from './claimRun';

type Hex = `0x${string}`;
const CLAIM = ClaimFacetABI as Abi;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const HOLDER = '0x00000000000000000000000000000000000000AA' as Hex;
const OTHER = getAddress('0x00000000000000000000000000000000000000bb');
const WETH = '0x00000000000000000000000000000000000000e7' as Hex;
const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;
const short = (a: Hex) => a.slice(-2);
const amount = (v: bigint) => `${v}u`;
const refusal = (code: string) => ({ code, reason: `why ${code}`, reopensAt: null, remedy: null });

const facts = (over: Partial<ClaimRunFacts> = {}): ClaimRunFacts => ({ enabled: true, consent: { holder: null, inForce: false }, ...over });
const loan = (over: Partial<ClaimRunLoan> = {}): ClaimRunLoan => ({ side: 'lender', status: 1, holderNow: HOLDER, open: true, ...over });
const allowedFacts = (over: Partial<ClaimRunFacts> = {}) => facts({ consent: { holder: HOLDER, inForce: true }, ...over });
const review = (over: Partial<ClaimRunReview> = {}): ClaimRunReview => ({
  identity: '1:0xaa',
  loanId: 7n,
  side: 'lender',
  action: 'allow',
  facts: facts(),
  holder: HOLDER,
  dryRun: null,
  readAt: 1,
  ...over,
});

function eventLog(eventName: string, args: Record<string, unknown>, address: Hex = DIAMOND): Log {
  const event = CLAIM.find((e) => e.type === 'event' && e.name === eventName) as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
  const topics = encodeEventTopics({ abi: CLAIM, eventName, args } as never);
  const plain = event.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(plain, plain.map((i) => args[i.name]));
  return { address, topics, data } as unknown as Log;
}
const consentLog = (loanId: bigint, borrowerSide: boolean, allowed: boolean, address?: Hex) =>
  eventLog('ClaimRunConsentSet', { loanId, borrowerSide, holder: HOLDER, by: HOLDER, allowed }, address);
const runLog = (loanId: bigint, borrowerSide: boolean) => eventLog('ClaimRunFor', { loanId, borrowerSide, holder: HOLDER, runner: OTHER });
const paidLog = (loanId: bigint, amt: bigint) => eventLog('LenderFundsClaimed', { loanId, claimant: HOLDER, asset: WETH, amount: amt, newBothClaimed: false });

describe('claim run: the calls', () => {
  it('encodes the side as the protocol’s flag and the step as its function', () => {
    const dec = (c: ReturnType<typeof claimRunCall>) => decodeFunctionData({ abi: CLAIM, data: encodeFunctionData(c as never) });
    expect(dec(claimRunCall(7n, 'borrower', 'run'))).toMatchObject({ functionName: 'runClaim', args: [7n, true] });
    expect(dec(claimRunCall(7n, 'lender', 'allow'))).toMatchObject({ functionName: 'setClaimRunConsent', args: [7n, false, true] });
    expect(dec(claimRunCall(7n, 'lender', 'withdraw'))).toMatchObject({ functionName: 'setClaimRunConsent', args: [7n, false, false] });
  });
});

describe('claim run: what the card offers', () => {
  it('offers the holder the allowance on a running or repaid loan', () => {
    expect(claimRunState(facts(), loan({ status: 0 }), HOLDER)).toEqual({ kind: 'allowable', lapsed: false });
    expect(claimRunState(facts(), loan(), HOLDER)).toEqual({ kind: 'allowable', lapsed: false });
  });
  it('says the switch is off to the holder rather than hiding it', () => {
    expect(claimRunState(facts({ enabled: false }), loan(), HOLDER)).toEqual({ kind: 'off' });
    expect(claimRunState(allowedFacts({ enabled: false }), loan(), HOLDER)).toEqual({ kind: 'allowed', off: true });
  });
  it('offers withdrawing an allowance in force, and allowing again after it lapsed', () => {
    expect(claimRunState(allowedFacts(), loan(), HOLDER)).toEqual({ kind: 'allowed', off: false });
    expect(claimRunState(facts({ consent: { holder: HOLDER, inForce: false } }), loan(), HOLDER)).toEqual({ kind: 'allowable', lapsed: true });
  });
  it('offers nothing on a default, a liquidation or a fallback, nor on a side already collected', () => {
    for (const status of [2, 3, 4, 5]) expect(claimRunState(allowedFacts(), loan({ status }), HOLDER).kind).toBe('none');
    expect(claimRunState(allowedFacts(), loan({ open: false }), HOLDER).kind).toBe('none');
    expect(claimRunState(allowedFacts(), loan({ open: false }), OTHER).kind).toBe('none');
  });
  it('offers another wallet the run only on a repaid loan with the holder’s allowance in force and the switch on', () => {
    expect(claimRunState(allowedFacts(), loan(), OTHER)).toEqual({ kind: 'runnable', holder: HOLDER });
    expect(claimRunState(allowedFacts(), loan({ status: 0 }), OTHER).kind).toBe('none');
    expect(claimRunState(allowedFacts({ enabled: false }), loan(), OTHER).kind).toBe('none');
    expect(claimRunState(facts({ consent: { holder: HOLDER, inForce: false } }), loan(), OTHER).kind).toBe('none');
    expect(claimRunState(facts(), loan(), OTHER).kind).toBe('none');
  });
  it('never takes an unread fact as no allowance for the holder', () => {
    expect(claimRunState(facts({ enabled: null }), loan(), HOLDER).kind).toBe('unread');
    expect(claimRunState(facts({ consent: null }), loan(), HOLDER).kind).toBe('unread');
    expect(claimRunState(facts(), loan({ open: null }), HOLDER).kind).toBe('unread');
    expect(claimRunState(facts(), loan({ holderNow: null }), HOLDER).kind).toBe('unread');
  });
});

describe('claim run: review', () => {
  it('blocks on the protocol’s refusal in its words, and on an unread dry run', () => {
    expect(claimRunBlockers(review(), copy)).toEqual([]);
    expect(claimRunBlockers(review({ dryRun: refusal('ClaimRunDisabled') }), copy)[0]).toContain('why ClaimRunDisabled');
    expect(claimRunBlockers(review({ dryRun: 'unread' }), copy)).toEqual(['claimRun.unread']);
  });
  it('notices a changed switch, allowance or verdict', () => {
    expect(claimRunChanged(review(), review(), copy)).toBeNull();
    expect(claimRunChanged(review(), review({ facts: facts({ enabled: false }) }), copy)).toBe('claimRun.changedSwitch');
    expect(claimRunChanged(review({ action: 'run' }), review({ action: 'run', holder: OTHER }), copy)).toBe('claimRun.changedAllowance');
    expect(claimRunChanged(review(), review({ dryRun: refusal('X') }), copy)).toBe('claimRun.changedAllowed');
  });
  it('states for a run that it pays the holder’s own vault and the runner nothing', () => {
    const r = claimRunReceipt(review({ action: 'run' }), short, copy);
    expect(r.rows.map((x) => x.value)).toEqual([
      { kind: 'text', text: 'AA' },
      { kind: 'text', text: 'claimRun.paidToValue' },
      { kind: 'text', text: 'claimRun.youGetValue' },
    ]);
    expect(r.consequences).toContain('claimRun.runNoChoice');
  });
  it('states for an allowance when it applies, that it pays the same and how it ends', () => {
    const r = claimRunReceipt(review(), short, copy);
    expect(r.consequences).toEqual(['claimRun.allowWhen', 'claimRun.allowSame', 'claimRun.allowNoPay', 'claimRun.allowLapses', 'claimRun.allowYouStill']);
  });
});

describe('claim run: measured outcome', () => {
  it('reads an allowance change from the Diamond’s own record, for that side only', () => {
    expect(consentRecorded([consentLog(7n, false, true)], DIAMOND, 7n, 'lender')).toEqual({ holder: HOLDER, allowed: true });
    expect(consentRecorded([consentLog(7n, true, true)], DIAMOND, 7n, 'lender')).toBeNull();
    expect(consentRecorded([consentLog(7n, false, true, '0x00000000000000000000000000000000000000ee')], DIAMOND, 7n, 'lender')).toBeNull();
    expect(measureClaimRun(review(), [consentLog(7n, false, true)], DIAMOND, short, amount, copy)).toEqual([{ status: 'done', label: 'claimRun.legAllowed' }]);
    expect(measureClaimRun(review({ action: 'withdraw' }), [consentLog(7n, false, true)], DIAMOND, short, amount, copy)[0]!.status).toBe('not-done');
  });
  it('reads a run and what it paid into the holder’s vault', () => {
    const logs = [paidLog(7n, 900n), runLog(7n, false)];
    expect(runRecorded(logs, DIAMOND, 7n, 'lender')).toEqual({ holder: HOLDER, runner: OTHER });
    const legs = measureClaimRun(review({ action: 'run' }), logs, DIAMOND, short, amount, copy);
    expect(legs.map((l) => l.status)).toEqual(['done', 'done']);
    expect(legs[1]!.label).toContain('900u');
  });
  it('says a run that left no record was not done', () => {
    expect(measureClaimRun(review({ action: 'run' }), [], DIAMOND, short, amount, copy)[0]).toMatchObject({ status: 'not-done', reason: 'claimRun.notDoneRun' });
  });
});
