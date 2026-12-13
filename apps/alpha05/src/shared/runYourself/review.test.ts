import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Abi, type Log } from 'viem';
import { ForcedSaleFacetABI } from '@vaipakam/contracts/abis';
import { bonusFromLogs, runBlockers, runChanged, runReceipt, type RunGate, type RunReview } from './review';

type Hex = `0x${string}`;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const ME = '0x00000000000000000000000000000000000000aa' as Hex;
const OTHER = '0x00000000000000000000000000000000000000bb' as Hex;
const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;
const amount = (v: bigint) => `${v}`;

const gate = (over: Partial<RunGate> = {}): RunGate => ({ block: 1n, quoteAccepted: true, saleDue: true, dryRun: null, ending: 'sale', defaulted: true, bonus: 5n, ...over });
const review = (over: Partial<RunReview> = {}, g: Partial<RunGate> = {}): RunReview => ({
  identity: '1:0xaa',
  step: 'default',
  loan: { id: 7n, principalAsset: '0x0000000000000000000000000000000000000001', collateralAsset: '0x0000000000000000000000000000000000000002', assetType: 0, collateralAssetType: 0 },
  dueAt: 1_000,
  overdueAt: 2_200,
  quote: { step: 'default', loanId: 7n, sell: 100n, calls: [], route: 'found' },
  gate: gate(g),
  readAt: 1,
  ...over,
});

function saleLog(keeper: Hex, keeperBonus: bigint, loanId = 7n): Log {
  const abi = ForcedSaleFacetABI as Abi;
  const event = abi.find((e) => e.type === 'event' && e.name === 'ForcedSaleSettled') as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
  const args: Record<string, unknown> = Object.fromEntries(event.inputs.map((i) => [i.name, i.type === 'bool' ? false : i.type === 'address' ? keeper : 0n]));
  Object.assign(args, { loanId, keeper, keeperBonus });
  const topics = encodeEventTopics({ abi, eventName: 'ForcedSaleSettled', args } as never);
  const plain = event.inputs.filter((i) => !i.indexed);
  return { address: DIAMOND, topics, data: encodeAbiParameters(plain, plain.map((i) => args[i.name])) } as unknown as Log;
}

describe('run it yourself: the caller bonus', () => {
  it('reads the bonus paid to this caller from the dry run record', () => {
    expect(bonusFromLogs([saleLog(ME, 42n)], DIAMOND, 7n, ME)).toBe(42n);
  });
  it('is none when no forced sale ran or another caller is named, unknown without logs', () => {
    expect(bonusFromLogs([], DIAMOND, 7n, ME)).toBe(0n);
    expect(bonusFromLogs([saleLog(OTHER, 42n)], DIAMOND, 7n, ME)).toBe(0n);
    expect(bonusFromLogs(null, DIAMOND, 7n, ME)).toBeNull();
  });
});

describe('run it yourself: what stops the send', () => {
  it('a clean default dry run that ends in a sale is ready', () => {
    expect(runBlockers(review(), copy)).toEqual([]);
  });
  it('an unreadable dry run offers no send and says why', () => {
    expect(runBlockers(review({}, { dryRun: 'unread' }), copy)).toEqual(['runYourself.dryRunUnread']);
  });
  it('a refused dry run says the protocol reason', () => {
    expect(runBlockers(review({}, { dryRun: { code: 'X', reason: 'r', reopensAt: null, remedy: null } }), copy)[0]).toContain('runYourself.dryRunRefused');
  });
  it('a default that would enter the fallback, or whose ending is unknown, is not sent', () => {
    expect(runBlockers(review({}, { ending: 'fallback' }), copy)).toEqual(['runYourself.wouldFallback']);
    expect(runBlockers(review({}, { ending: 'unknown' }), copy)).toEqual(['runYourself.endingUnknown']);
    expect(runBlockers(review({}, { defaulted: false }), copy)).toEqual(['runYourself.endingUnknown']);
  });
  it('no route or a quote out of range is said', () => {
    expect(runBlockers(review({ quote: { step: 'default', loanId: 7n, sell: 100n, calls: [], route: 'not-found' } }), copy)).toEqual(['runYourself.noRoute']);
    expect(runBlockers(review({}, { quoteAccepted: false }), copy)).toEqual(['runYourself.changedQuote']);
  });
  it('a period stamp is ready when its dry run passes', () => {
    const stamp = review({ step: 'settle', quote: { step: 'settle', loanId: 7n, sell: 0n, calls: [], route: 'none' } }, { ending: 'stamp', saleDue: false, defaulted: false, bonus: 0n });
    expect(runBlockers(stamp, copy)).toEqual([]);
  });
  it('a change of ending between reads is reported', () => {
    expect(runChanged(review(), review({}, { ending: 'fallback' }), copy)).toBe('runYourself.changedEnding');
    expect(runChanged(review(), review({}, { bonus: 6n }), copy)).toBeNull();
  });
});

describe('run it yourself: the receipt', () => {
  it('states who may send it, that the wallet pays gas, and the caller bonus', () => {
    const r = runReceipt(review(), amount, copy);
    const labels = r.rows.map((x) => x.label);
    expect(labels).toContain('runYourself.rowWho');
    const gas = r.rows.find((x) => x.label === 'runYourself.rowGas');
    expect(gas?.movesOut).toBe(true);
    const bonus = r.rows.find((x) => x.label === 'runYourself.rowBonus');
    expect(bonus?.value).toEqual({ kind: 'text', text: 'runYourself.bonusValue{"amount":"5"}' });
    expect(r.consequences).toContain('runYourself.loseBonusFirst');
  });
  it('states an unknown bonus as unknown', () => {
    const r = runReceipt(review({}, { bonus: null }), amount, copy);
    expect(r.rows.find((x) => x.label === 'runYourself.rowBonus')?.value.kind).toBe('unknown');
  });
});
