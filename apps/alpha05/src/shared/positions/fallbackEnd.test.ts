import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Abi, type Log } from 'viem';
import { FALLBACK_CUSTODY, SETTLEMENT_LEG, TREASURY_PARK, fallbackEndState, finishBlockers, finishChanged, finishReceipt, finishedInKind, measureFinish, type FallbackEnd, type FinishReview } from './fallbackEnd';

type Hex = `0x${string}`;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const CALLER = '0x00000000000000000000000000000000000000aa' as Hex;
const COLL = '0x00000000000000000000000000000000000000c0' as Hex;
const BORROWER = '0x00000000000000000000000000000000000000bb' as Hex;
const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;

const end = (over: Partial<FallbackEnd> = {}): FallbackEnd => ({ enteredAt: 1_000n, waitSeconds: 2_592_000n, endAt: 2_593_000n, finishable: false, lenderLegParked: false, chainNow: null, ...over });
const review = (over: Partial<FinishReview> = {}): FinishReview => ({ identity: '1:0xaa', loanId: 7n, end: end({ finishable: true }), dryRun: null, readAt: 1, ...over });

function eventLog(abi: Abi, eventName: string, args: Record<string, unknown>, address: Hex = DIAMOND): Log {
  const event = abi.find((e) => e.type === 'event' && e.name === eventName) as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
  const topics = encodeEventTopics({ abi, eventName, args } as never);
  const plain = event.inputs.filter((i) => !i.indexed);
  const data = encodeAbiParameters(plain, plain.map((i) => args[i.name]));
  return { address, topics, data } as unknown as Log;
}

function finishedLog(loanId: bigint, lenderPart: bigint, treasuryPart: bigint, borrowerPart: bigint, address: Hex = DIAMOND): Log {
  return eventLog(FALLBACK_CUSTODY, 'FallbackFinishedInKind', { loanId, lenderPart, treasuryPart, borrowerPart, caller: CALLER }, address);
}
const treasuryParkedLog = (asset: Hex, amount: bigint, loanId = 7n) => eventLog(TREASURY_PARK, 'TreasuryShareParked', { owner: BORROWER, asset, loanId, kind: 0, amount });
const lenderParkedLog = (loanId: bigint, amount: bigint) =>
  eventLog(SETTLEMENT_LEG, 'SettlementLegParked', { loanId, payer: BORROWER, asset: COLL, assetType: 0, tokenId: 0n, amount });

describe('fallback dated end state', () => {
  it('says none when the protocol reports no date', () => {
    expect(fallbackEndState(end({ enteredAt: 0n, waitSeconds: 0n, endAt: 0n }), 5_000_000).kind).toBe('none');
  });
  it('waits before the date, and takes the protocol’s word once it is finishable', () => {
    expect(fallbackEndState(end(), 2_000_000).kind).toBe('waiting');
    expect(fallbackEndState(end({ finishable: true }), 2_000_000).kind).toBe('finishable');
  });
  it('says held when the date has passed but the protocol does not allow the finish (a pause)', () => {
    expect(fallbackEndState(end(), 3_000_000).kind).toBe('held');
  });
  it('names a parked lender leg rather than a generic hold', () => {
    expect(fallbackEndState(end({ lenderLegParked: true }), 3_000_000).kind).toBe('parked');
  });
});

describe('finish review', () => {
  it('is blocked when not finishable, when the dry run is unread, and when it refuses', () => {
    expect(finishBlockers(review(), copy)).toEqual([]);
    expect(finishBlockers(review({ end: end() }), copy)).toEqual(['fallbackEnd.notFinishableNow']);
    expect(finishBlockers(review({ end: end({ endAt: 0n }) }), copy)).toEqual(['fallbackEnd.noneNow']);
    expect(finishBlockers(review({ dryRun: 'unread' }), copy)).toEqual(['fallbackEnd.dryRunUnread']);
    expect(finishBlockers(review({ dryRun: { code: 'X', reason: 'no', reopensAt: null, remedy: null } }), copy)).toEqual(['repay.dryRunRefused{"reason":"no"}']);
  });
  it('maps a parked lender leg, from the read and from the dry run, to its own words', () => {
    expect(finishBlockers(review({ end: end({ lenderLegParked: true }) }), copy)).toEqual(['fallbackEnd.lenderLegParked']);
    const refused = { code: 'FallbackLenderLegParked', reason: 'x', reopensAt: null, remedy: null };
    expect(finishBlockers(review({ dryRun: refused }), copy)).toEqual(['fallbackEnd.lenderLegParked']);
    expect(finishChanged(review(), review({ end: end({ finishable: true, lenderLegParked: true }) }), copy)).toBe('fallbackEnd.changed');
  });
  it('reopens only when whether it can be finished changes, not when the date moves', () => {
    expect(finishChanged(review(), review({ end: end({ finishable: true, endAt: 2_600_000n }) }), copy)).toBeNull();
    expect(finishChanged(review(), review({ end: end() }), copy)).toBe('fallbackEnd.changed');
  });
  it('states the caller receives nothing, and what the finish does', () => {
    const r = finishReceipt(review(), copy);
    expect(r.rows.map((x) => x.label)).toEqual(['fallbackEnd.rowEnd', 'fallbackEnd.rowYouGet']);
    expect(r.rows[1]!.value).toEqual({ kind: 'text', text: 'fallbackEnd.youGetNothing' });
    expect(r.consequences).toEqual(['fallbackEnd.applySplit', 'fallbackEnd.defaulted', 'fallbackEnd.eachClaims', 'fallbackEnd.refusedSlices', 'loanClaim.pauseHolds']);
    expect(r.prompts).toBe(1);
  });
});

describe('finish record', () => {
  it('reads only this loan’s finish from the Diamond', () => {
    expect(finishedInKind([finishedLog(8n, 1n, 1n, 1n)], DIAMOND, 7n, COLL)).toBeNull();
    expect(finishedInKind([finishedLog(7n, 1n, 1n, 1n, '0x00000000000000000000000000000000000000e1')], DIAMOND, 7n, COLL)).toBeNull();
    const got = finishedInKind([finishedLog(7n, 60n, 5n, 35n)], DIAMOND, 7n, COLL);
    expect(got).toMatchObject({ lenderPart: 60n, treasuryPart: 5n, borrowerPart: 35n, lenderParked: null, treasuryParked: null });
    expect(got!.caller.toLowerCase()).toBe(CALLER);
  });
  it('measures the finish and the split the protocol recorded', () => {
    const legs = measureFinish(review(), [finishedLog(7n, 60n, 5n, 35n)], DIAMOND, COLL, (v) => `${v}`, copy);
    expect(legs.map((l) => l.status)).toEqual(['done', 'done', 'done', 'done']);
    expect(legs.map((l) => l.label)).toEqual([
      'fallbackEnd.legFinished{"id":"7"}',
      'fallbackEnd.legLender{"amount":"60"}',
      'fallbackEnd.legBorrower{"amount":"35"}',
      'fallbackEnd.legTreasury{"amount":"5"}',
    ]);
    expect(measureFinish(review(), [], DIAMOND, COLL, (v) => `${v}`, copy)).toEqual([{ status: 'unknown', label: 'fallbackEnd.legFinished{"id":"7"}', reason: 'fallbackEnd.notFinished' }]);
  });
  it('labels a refused treasury slice as waiting, never as paid', () => {
    const logs = [treasuryParkedLog(COLL, 5n), finishedLog(7n, 60n, 0n, 35n)];
    const legs = measureFinish(review(), logs, DIAMOND, COLL, (v) => `${v}`, copy);
    expect(legs[3]).toEqual({ status: 'not-done', label: 'fallbackEnd.legTreasuryParked{"amount":"5"}', reason: 'fallbackEnd.treasuryParkedWhy', proof: 'stated' });
    expect(legs.slice(0, 3).map((l) => l.status)).toEqual(['done', 'done', 'done']);
    // A share parked in another asset is not this finish's.
    expect(finishedInKind([treasuryParkedLog(DIAMOND, 5n), finishedLog(7n, 60n, 0n, 35n)], DIAMOND, 7n, COLL)!.treasuryParked).toBeNull();
  });
  it('labels a refused lender slice as waiting for the lender side', () => {
    const legs = measureFinish(review(), [lenderParkedLog(7n, 60n), finishedLog(7n, 60n, 5n, 35n)], DIAMOND, COLL, (v) => `${v}`, copy);
    expect(legs[1]).toEqual({ status: 'not-done', label: 'fallbackEnd.legLenderParked{"amount":"60"}', reason: 'fallbackEnd.lenderParkedWhy', proof: 'stated' });
    expect(finishedInKind([lenderParkedLog(8n, 60n), finishedLog(7n, 60n, 5n, 35n)], DIAMOND, 7n, COLL)!.lenderParked).toBeNull();
  });
});
