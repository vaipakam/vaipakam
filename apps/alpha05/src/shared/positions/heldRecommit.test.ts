import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Abi, type Log } from 'viem';
import { LenderIntentFacetABI } from '@vaipakam/contracts/abis';
import { NOT_ROLLABLE, measureRecommit, recommitBlockers, recommitChanged, recommitReceipt, recommitState, recommitted, type RecommitReview } from './heldRecommit';

type Hex = `0x${string}`;
const INTENT = LenderIntentFacetABI as Abi;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const OWNER = '0x00000000000000000000000000000000000000aa' as Hex;
const COLL = '0x00000000000000000000000000000000000000c0' as Hex;
const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;
const amount = (v: bigint) => `${v}u`;
const refusal = (code: string) => ({ code, reason: `why ${code}`, reopensAt: null, remedy: null });
const review = (over: Partial<RecommitReview> = {}): RecommitReview => ({ identity: '1:0xaa', loanId: 7n, held: 500n, dryRun: null, readAt: 1, ...over });

function recommitLog(loanId: bigint, amt: bigint, slot: number, newBalance: bigint, leftFree = 0n, address: Hex = DIAMOND): Log {
  const args = { owner: OWNER, roller: OWNER, loanId, collateralAsset: COLL, slot, amount: amt, leftFree, newBalance };
  const event = INTENT.find((e) => e.type === 'event' && e.name === 'HeldRecommittedToIntent') as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
  const topics = encodeEventTopics({ abi: INTENT, eventName: 'HeldRecommittedToIntent', args } as never);
  const plain = event.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(plain, plain.map((i) => (args as Record<string, unknown>)[i.name]));
  return { address, topics, data } as unknown as Log;
}

describe('lend again what a running loan paid: state', () => {
  it('offers the step only when something is held and the dry run passes', () => {
    expect(recommitState(review())).toEqual({ kind: 'open', held: 500n });
    expect(recommitState(review({ held: 0n })).kind).toBe('none');
  });
  it('stays away from a loan that is not an Auto-lend loan of the reader', () => {
    expect(recommitState(review({ dryRun: refusal(NOT_ROLLABLE) })).kind).toBe('none');
  });
  it('says any other refusal in the protocol’s words', () => {
    const s = recommitState(review({ dryRun: refusal('LenderIntentEnded') }));
    expect(s.kind).toBe('refused');
    expect(recommitBlockers(review({ dryRun: refusal('LenderIntentEnded') }), copy)[0]).toContain('why LenderIntentEnded');
  });
  it('never reads an unread amount or dry run as none', () => {
    expect(recommitState(review({ held: null })).kind).toBe('unread');
    expect(recommitState(review({ dryRun: 'unread' })).kind).toBe('unread');
    expect(recommitBlockers(review({ dryRun: 'unread' }), copy)).toEqual(['heldRecommit.unread']);
  });
  it('has no blocker when open', () => {
    expect(recommitBlockers(review(), copy)).toEqual([]);
  });
});

describe('lend again: re-read and receipt', () => {
  it('notices a changed amount or a changed verdict', () => {
    expect(recommitChanged(review(), review(), copy)).toBeNull();
    expect(recommitChanged(review(), review({ held: 600n }), copy)).toBe('heldRecommit.changedAmount');
    expect(recommitChanged(review(), review({ dryRun: refusal('LenderIntentEnded') }), copy)).toBe('heldRecommit.changedAllowed');
  });
  it('states the amount as what is held now, not as binding, and says nothing leaves the vault', () => {
    const r = recommitReceipt(review(), amount, copy);
    // The step moves everything held when it runs, so the figure is a snapshot.
    expect(r.rows[0]).toMatchObject({ binding: false, value: { kind: 'text', text: '500u' } });
    expect(r.rows.at(-1)).toMatchObject({ label: 'heldRecommit.rowInterest', value: { kind: 'text', text: 'heldRecommit.interestValue' } });
    expect(r.consequences[0]).toBe('heldRecommit.amountAtRun');
    expect(r.consequences).toContain('heldRecommit.staysInVault');
    expect(r.consequences).toContain('heldRecommit.slotTerms');
    expect(r.prompts).toBe(1);
  });
  it('shows an unread amount as unknown, never as a figure', () => {
    expect(recommitReceipt(review({ held: null }), amount, copy).rows[0]!.value).toEqual({ kind: 'text', text: 'receipt.unknown' });
  });
});

describe('lend again: measured outcome', () => {
  it('reads the amount and balance from the Diamond’s own record', () => {
    const logs = [recommitLog(7n, 480n, 2, 1_480n, 20n)];
    expect(recommitted(logs, DIAMOND, 7n)).toEqual({ amount: 480n, leftFree: 20n, slot: 2, newBalance: 1_480n });
    const legs = measureRecommit(review(), logs, DIAMOND, amount, copy);
    expect(legs[0]).toMatchObject({ status: 'done' });
    expect(legs[0]!.label).toContain('480u');
    expect(legs[0]!.label).toContain('"slot":"3"');
    // Interest the signed terms left out is stated, never folded into the
    // amount set aside.
    expect(legs[1]!.label).toBe('heldRecommit.legFree{"amount":"20u"}');
    expect(legs[2]!.label).toContain('1480u');
  });
  it('says so when all of it was set aside', () => {
    const legs = measureRecommit(review(), [recommitLog(7n, 500n, 0, 500n)], DIAMOND, amount, copy);
    expect(legs[1]!.label).toBe('heldRecommit.legFreeNone{"amount":"0u"}');
  });
  it('ignores another loan’s record and another contract’s log', () => {
    expect(recommitted([recommitLog(8n, 1n, 0, 1n)], DIAMOND, 7n)).toBeNull();
    expect(recommitted([recommitLog(7n, 1n, 0, 1n, 0n, '0x00000000000000000000000000000000000000ee')], DIAMOND, 7n)).toBeNull();
    expect(measureRecommit(review(), [], DIAMOND, amount, copy)[0]).toMatchObject({ status: 'not-done', reason: 'heldRecommit.notDone' });
  });
});
