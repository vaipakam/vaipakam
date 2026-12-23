import { describe, expect, it } from 'vitest';
import { ContractFunctionRevertedError, getAddress, decodeFunctionData, encodeAbiParameters, encodeFunctionData, encodeEventTopics, type Abi, type Log } from 'viem';
import { ClaimFacetABI, VaultOutflowFacetABI } from '@vaipakam/contracts/abis';
import {
  claimRunBlockers,
  claimRunCall,
  claimRunChanged,
  claimRunReceipt,
  claimRunState,
  consentRecorded,
  measureClaimRun,
  readClaimRunFacts,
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
const HOLDER_VAULT = '0x00000000000000000000000000000000000000cc' as Hex;
const NFT = '0x00000000000000000000000000000000000000e3' as Hex;
const STRAY = '0x00000000000000000000000000000000000000e9' as Hex;
const words = { copy, short, payout: (p: { asset: Hex; assetType: number; tokenId: bigint }, n: bigint) => (p.assetType === 0 ? `${n}u` : `nft#${p.tokenId}x${n}`) };
const KNOWN = [
  { asset: WETH, assetType: 0, tokenId: 0n },
  { asset: NFT, assetType: 1, tokenId: 5n },
];
const refusal = (code: string) => ({ code, reason: `why ${code}`, reopensAt: null, remedy: null });

const facts = (over: Partial<ClaimRunFacts> = {}): ClaimRunFacts => ({ enabled: true, consent: { holder: null, inForce: false }, manager: HOLDER, ...over });
const loan = (over: Partial<ClaimRunLoan> = {}): ClaimRunLoan => ({ side: 'lender', status: 1, holderNow: HOLDER, open: true, ...over });
const allowedFacts = (over: Partial<ClaimRunFacts> = {}) => facts({ consent: { holder: HOLDER, inForce: true }, ...over });
const review = (over: Partial<ClaimRunReview> = {}): ClaimRunReview => ({
  identity: '1:0xaa',
  loanId: 7n,
  side: 'lender',
  action: 'allow',
  facts: facts(),
  holder: HOLDER,
  managed: null,
  dryRun: null,
  known: KNOWN,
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
function outflowLog(args: Record<string, unknown>): Log {
  const abi = VaultOutflowFacetABI as Abi;
  const event = abi.find((e) => e.type === 'event' && e.name === 'VaultOutflow') as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
  const topics = encodeEventTopics({ abi, eventName: 'VaultOutflow', args } as never);
  const plain = event.inputs.filter((i) => !i.indexed);
  return { address: DIAMOND, topics, data: encodeAbiParameters(plain, plain.map((i) => args[i.name])) } as unknown as Log;
}
/** A credit the protocol recorded into the holder's vault for loan `ref`. */
const credit = (asset: Hex, delivered: bigint, o: { ref?: bigint; tokenId?: bigint; to?: Hex } = {}) =>
  outflowLog({ owner: OTHER, vault: OTHER, asset, tokenId: o.tokenId ?? 0n, amount: delivered, delivered, to: o.to ?? HOLDER_VAULT, class_: 2, reason: 1, ref: o.ref ?? 7n });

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
    expect(claimRunState(facts(), loan({ status: 0 }), HOLDER)).toEqual({ kind: 'allowable', lapsed: false, managed: null });
    expect(claimRunState(facts(), loan(), HOLDER)).toEqual({ kind: 'allowable', lapsed: false, managed: null });
  });
  it('gives the holder’s choice to the wallet that manages the account, and only to it', () => {
    const managed = { manager: OTHER };
    expect(claimRunState(facts(managed), loan(), OTHER)).toEqual({ kind: 'allowable', lapsed: false, managed: HOLDER });
    expect(claimRunState(allowedFacts({ ...managed, enabled: false }), loan(), OTHER)).toEqual({ kind: 'allowed', off: true, managed: HOLDER });
    // The replaced wallet can no longer choose, and like anyone may run it.
    expect(claimRunState(facts(managed), loan(), HOLDER).kind).toBe('none');
    expect(claimRunState(allowedFacts(managed), loan(), HOLDER)).toEqual({ kind: 'runnable', holder: HOLDER });
    expect(claimRunState(facts({ manager: null }), loan(), HOLDER).kind).toBe('unread');
    expect(claimRunState(allowedFacts({ manager: null }), loan(), OTHER)).toEqual({ kind: 'runnable', holder: HOLDER });
  });
  it('names the account a manager acts for in both steps', () => {
    for (const action of ['allow', 'withdraw'] as const) {
      const r = claimRunReceipt(review({ action, managed: HOLDER }), short, copy);
      expect(r.rows[0]).toEqual({ label: 'claimRun.rowHolder', value: { kind: 'text', text: 'AA' }, binding: false });
      expect(r.consequences.at(-1)).toContain('claimRun.managedNote');
    }
  });
  it('says the switch is off to the holder rather than hiding it', () => {
    expect(claimRunState(facts({ enabled: false }), loan(), HOLDER)).toEqual({ kind: 'off', managed: null });
    expect(claimRunState(allowedFacts({ enabled: false }), loan(), HOLDER)).toEqual({ kind: 'allowed', off: true, managed: null });
  });
  it('offers withdrawing an allowance in force, and allowing again after it lapsed', () => {
    expect(claimRunState(allowedFacts(), loan(), HOLDER)).toEqual({ kind: 'allowed', off: false, managed: null });
    expect(claimRunState(facts({ consent: { holder: HOLDER, inForce: false } }), loan(), HOLDER)).toEqual({ kind: 'allowable', lapsed: true, managed: null });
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
  it('says unread to another wallet when what a run stands on could not be read, never hides it', () => {
    expect(claimRunState(allowedFacts({ enabled: null }), loan(), OTHER).kind).toBe('unread');
    expect(claimRunState(facts({ consent: null }), loan(), OTHER).kind).toBe('unread');
    expect(claimRunState(allowedFacts(), loan({ open: null }), OTHER).kind).toBe('unread');
    expect(claimRunState(allowedFacts(), loan({ holderNow: null }), OTHER).kind).toBe('unread');
    // A confirmed disqualification still hides the row, whatever else is unread.
    expect(claimRunState(facts({ enabled: false, consent: null }), loan(), OTHER).kind).toBe('none');
    expect(claimRunState(facts({ enabled: null }), loan(), OTHER).kind).toBe('none');
    expect(claimRunState(facts({ consent: null }), loan({ status: 0 }), OTHER).kind).toBe('none');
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
    expect(measureClaimRun(review(), [consentLog(7n, false, true)], DIAMOND, null, words)).toEqual([{ status: 'done', label: 'claimRun.legAllowed' }]);
    expect(measureClaimRun(review({ action: 'withdraw' }), [consentLog(7n, false, true)], DIAMOND, null, words)[0]!.status).toBe('not-done');
  });
  it('measures every credit a run made into the holder’s vault, each by its kind', () => {
    // The claim row, funds held for the lender in the same token, and an NFT:
    // a run can pay more than the claim row, so each credit is measured.
    const logs = [credit(WETH, 900n), credit(WETH, 100n), credit(NFT, 1n, { tokenId: 5n }), runLog(7n, false)];
    expect(runRecorded(logs, DIAMOND, 7n, 'lender')).toEqual({ holder: HOLDER, runner: OTHER });
    const legs = measureClaimRun(review({ action: 'run' }), logs, DIAMOND, HOLDER_VAULT, words);
    expect(legs.map((l) => l.status)).toEqual(['done', 'done', 'done']);
    expect(legs[1]!.label).toContain('1000u');
    expect(legs[2]!.label).toContain('nft#5x1');
  });
  it('leaves out credits to another vault or for another loan', () => {
    const logs = [credit(WETH, 900n), credit(WETH, 50n, { ref: 8n }), credit(WETH, 70n, { to: STRAY }), runLog(7n, false)];
    const legs = measureClaimRun(review({ action: 'run' }), logs, DIAMOND, HOLDER_VAULT, words);
    expect(legs).toHaveLength(2);
    expect(legs[1]!.label).toContain('900u');
  });
  it('states a token outside the loan’s own as unnamed, with the raw count', () => {
    const legs = measureClaimRun(review({ action: 'run' }), [credit(STRAY, 42n), runLog(7n, false)], DIAMOND, HOLDER_VAULT, words);
    expect(legs[1]).toMatchObject({ status: 'unknown', reason: 'claimRun.paidUnnamed' });
    expect(legs[1]!.label).toContain('42');
  });
  it('says the payout is unmeasured when the holder’s vault could not be read, or none was recorded', () => {
    expect(measureClaimRun(review({ action: 'run' }), [credit(WETH, 900n), runLog(7n, false)], DIAMOND, null, words)[1]).toMatchObject({
      status: 'unknown',
      reason: 'claimRun.paidVaultUnread',
    });
    expect(measureClaimRun(review({ action: 'run' }), [runLog(7n, false)], DIAMOND, HOLDER_VAULT, words)[1]).toMatchObject({ status: 'unknown', reason: 'claimRun.paidNone' });
  });
  it('says a run that left no record was not done', () => {
    expect(measureClaimRun(review({ action: 'run' }), [], DIAMOND, null, words)[0]).toMatchObject({ status: 'not-done', reason: 'claimRun.notDoneRun' });
  });
});

describe('claim run: facts read', () => {
  const client = (fail: (fn: string) => Error | null) =>
    ({
      readContract: async ({ functionName }: { functionName: string }) => {
        const e = fail(functionName);
        if (e) throw e;
        return functionName === 'claimRunEnabled' ? true : functionName === 'protectionManagerOf' ? OTHER : [HOLDER, true];
      },
    }) as never;
  it('says a read the contract refused unread', async () => {
    const revert = new ContractFunctionRevertedError({ abi: CLAIM, functionName: 'claimRunEnabled', data: '0x' });
    expect(await readClaimRunFacts(client((fn) => (fn === 'claimRunEnabled' ? revert : null)), DIAMOND, 7n, 'lender', HOLDER)).toEqual({
      enabled: null,
      consent: { holder: HOLDER, inForce: true },
      manager: OTHER,
    });
  });
  it('throws a source that failed, so the own rail tries its next source', async () => {
    await expect(readClaimRunFacts(client((fn) => (fn === 'getClaimRunConsent' ? new Error('timeout') : null)), DIAMOND, 7n, 'lender', HOLDER)).rejects.toThrow('timeout');
  });
});
