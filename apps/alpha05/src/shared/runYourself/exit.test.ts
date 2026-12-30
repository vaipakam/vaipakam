import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeErrorResult, encodeEventTopics, type Abi, type Log } from 'viem';
import { BasketExitFacetABI, ExitInstructionFacetABI } from '@vaipakam/contracts/abis';
import { EXIT_FORM, exitBlockers, exitCall, exitChanged, exitFunction, exitInstructionSet, exitOffer, exitReceipt, exitStillDue, healthText, measureExit, toPreview, type ExitPreview, type ExitSale, type ExitRead, type ExitReview } from './exit';

type Hex = `0x${string}`;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const ME = '0x00000000000000000000000000000000000000aa' as Hex;
const OTHER = '0x00000000000000000000000000000000000000bb' as Hex;
const PAY = '0x0000000000000000000000000000000000000001' as Hex;
const COLL = '0x0000000000000000000000000000000000000002' as Hex;
const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;
const amount = (_a: Hex, v: bigint) => `${v}`;
const E18 = 10n ** 18n;

const sale = (over: Partial<ExitSale> = {}): ExitSale => ({ collateralToSell: 50n, minProceeds: 40n, debtToPay: 45n, targetUsed: 0n, ...over });
const preview = (over: Partial<ExitPreview> = {}): ExitPreview => ({
  set: true,
  due: true,
  skip: 0,
  form: EXIT_FORM.Close,
  healthFactor: (11n * E18) / 10n,
  calm: 0,
  waitOff: false,
  toleranceBps: 300,
  notBefore: 0n,
  onePriceSource: false,
  sale: sale(),
  refusal: null,
  ...over,
});
const read = (over: Partial<ExitRead> = {}): ExitRead => ({
  loanId: 7n,
  block: 100n,
  chainNow: 1_000n,
  borrowingId: 3n,
  owner: ME,
  inForceForm: EXIT_FORM.Close,
  levelHf: (12n * E18) / 10n,
  preview: preview(),
  principalAsset: PAY,
  collateralAsset: COLL,
  swappable: true,
  active: true,
  ...over,
});
const review = (over: Partial<ExitReview> = {}): ExitReview => ({
  identity: 'x',
  form: EXIT_FORM.Close,
  read: read(),
  quote: { sell: 50n, form: EXIT_FORM.Close, calls: [], route: 'found' },
  validUntil: 1_300n,
  dryRun: null,
  senderBar: null,
  readAt: 1,
  ...over,
});
const me = { account: ME, borrowerHolder: ME };

describe('run it yourself part 3: who is offered the exit, and when', () => {
  it('offers the due run to the borrower holder who owns the instruction, in its form', () => {
    expect(exitOffer(read(), me)).toEqual({ step: 'exit', form: EXIT_FORM.Close });
    expect(exitOffer(read({ inForceForm: EXIT_FORM.Reduce }), me)).toEqual({ step: 'exit', form: EXIT_FORM.Reduce });
  });
  it('offers nothing to anyone else, nor when no instruction is in force', () => {
    expect(exitOffer(read(), { account: OTHER, borrowerHolder: ME })).toBeNull();
    expect(exitOffer(read({ owner: OTHER }), me)).toBeNull();
    expect(exitOffer(read({ owner: null }), me)).toBeNull();
    expect(exitOffer(read({ inForceForm: EXIT_FORM.None }), me)).toBeNull();
    expect(exitOffer(read({ preview: preview({ set: false }) }), me)).toBeNull();
    expect(exitOffer(read({ active: false }), me)).toBeNull();
    expect(exitOffer(read({ preview: preview({ sale: sale({ collateralToSell: 0n }) }) }), me)).toBeNull();
  });
  it('says a loan that cannot be sold through a swap cannot run, with no button', () => {
    expect(exitOffer(read({ swappable: false }), me)).toEqual({ step: 'exitNotSwappable' });
  });
  it('says a due run on several collateral assets is not sent from here, and why one would be refused', () => {
    expect(exitOffer(read({ preview: preview({ sale: null }) }), me)).toEqual({ step: 'exitBasket' });
    const refusal = { code: 'X', reason: 'r', reopensAt: null, remedy: null };
    expect(exitOffer(read({ preview: preview({ due: false, sale: null, refusal }) }), me)).toEqual({ step: 'exitRefused', refusal });
    expect(exitStillDue(read({ preview: preview({ sale: null }) }), EXIT_FORM.Close)).toBe(false);
  });
  it('reads the preview by the view the loan’s type picked, with no sale figures for a basket', () => {
    const both = { set: true, due: true, skip: 0, form: 1, healthFactor: E18, calm: 0, waitOff: false, toleranceBps: 300, notBefore: 0n, onePriceSource: true };
    const one = toPreview({ view: 'previewExit', value: { ...both, ...sale() } });
    expect(one.sale).toEqual(sale());
    expect(one.refusal).toBeNull();
    const plan = { need: 9n, legs: [], covered: true } as never;
    const basket = { ...both, levelHf: E18, targetHf: 0n, need: 9n, plan };
    expect(toPreview({ view: 'previewBasketExit', value: { ...basket, refusal: '0x' } })).toEqual({ ...both, sale: null, refusal: null });
    const refused = encodeErrorResult({ abi: BasketExitFacetABI as Abi, errorName: 'BasketHolderSaleShort', args: [7n, 9n, 8n] });
    expect(toPreview({ view: 'previewBasketExit', value: { ...basket, due: false, refusal: refused } }).refusal?.code).toBe('BasketHolderSaleShort');
  });
  it('shows a skip as its reason', () => {
    expect(exitOffer(read({ preview: preview({ due: false, skip: 4 }) }), me)).toEqual({ step: 'exitSkipped', reason: 4 });
  });
  it('shows when a reduction may run again, only while below the level', () => {
    const waiting = preview({ due: false, notBefore: 2_000n });
    expect(exitOffer(read({ preview: waiting }), me)).toEqual({ step: 'exitWaiting', notBefore: 2_000n });
    expect(exitOffer(read({ preview: { ...waiting, healthFactor: 2n * E18 } }), me)).toBeNull();
    expect(exitOffer(read({ preview: waiting, chainNow: null }), me)).toBeNull();
  });
  it('calls the executor the instruction names', () => {
    expect(exitFunction(EXIT_FORM.Close)).toBe('runExit');
    expect(exitFunction(EXIT_FORM.Reduce)).toBe('runReduce');
    expect(exitFunction(EXIT_FORM.None)).toBeNull();
    expect(exitCall(review({ form: EXIT_FORM.Reduce })).functionName).toBe('runReduce');
    expect(exitCall(review()).args).toEqual([7n, [], 1_300n]);
  });
});

describe('run it yourself part 3: before sending', () => {
  it('is still due only in the reviewed form', () => {
    expect(exitStillDue(read(), EXIT_FORM.Close)).toBe(true);
    expect(exitStillDue(read(), EXIT_FORM.Reduce)).toBe(false);
    expect(exitStillDue(read({ preview: preview({ due: false }) }), EXIT_FORM.Close)).toBe(false);
  });
  it('refuses a re-read that is no longer due, sells a different amount, or takes another form', () => {
    const a = review();
    expect(exitChanged(a, review(), copy)).toBeNull();
    expect(exitChanged(a, review({ read: read({ preview: preview({ due: false }) }) }), copy)).toBe('runYourself.exitNoLongerDue');
    expect(exitChanged(a, review({ quote: { ...a.quote, sell: 51n } }), copy)).toBeNull();
    expect(exitChanged(a, review({ read: read({ preview: preview({ form: EXIT_FORM.Reduce }) }) }), copy)).toBe('runYourself.exitFormChanged');
  });
  it('blocks on no route, an unread dry run, or a refusing one', () => {
    expect(exitBlockers(review(), copy)).toEqual([]);
    expect(exitBlockers(review({ senderBar: 'flagged', dryRun: 'unread' }), copy)).toEqual(['runYourself.senderFlagged']);
    expect(exitBlockers(review({ senderBar: 'outage' }), copy)).toEqual(['runYourself.senderOutage']);
    expect(exitBlockers(review({ dryRun: 'unread' }), copy)).toEqual(['runYourself.dryRunUnread']);
    expect(exitBlockers(review({ dryRun: { reason: 'r' } as never }), copy)[0]).toContain('runYourself.dryRunRefused');
    expect(exitBlockers(review({ quote: { sell: 50n, form: 1, calls: [], route: 'not-found' } }), copy).length).toBeGreaterThan(0);
  });
  it('states the sale, the least proceeds and the target before signing', () => {
    const close = exitReceipt(review(), copy);
    expect(close.rows.find((row) => row.label === 'runYourself.rowExitLeast')?.binding).toBe(false);
    expect(close.rows.find((row) => row.label === 'runYourself.rowExitSell')?.binding).toBe(false);
    expect(close.rows.some((row) => row.label === 'runYourself.rowTarget')).toBe(false);
    const reduce = exitReceipt(review({ form: EXIT_FORM.Reduce, read: read({ preview: preview({ form: EXIT_FORM.Reduce, sale: sale({ targetUsed: 15n * 10n ** 17n }) }) }) }), copy);
    expect(reduce.rows.some((row) => row.label === 'runYourself.rowTarget')).toBe(true);
    expect(reduce.rows.find((row) => row.label === 'runYourself.rowStep')?.binding).toBe(false);
    expect(close.rows.find((row) => row.label === 'runYourself.rowStep')?.binding).toBe(true);
    const reduceCloses = exitReceipt(review({ form: EXIT_FORM.Reduce, read: read({ preview: preview({ form: EXIT_FORM.Close }) }) }), copy);
    expect(reduceCloses.rows.find((row) => row.label === 'runYourself.rowStep')?.binding).toBe(false);
    expect(reduceCloses.consequences).toContain('runYourself.loseExitReduceCloses');
    expect(reduceCloses.consequences).not.toContain('runYourself.loseExitClose');
    expect(healthText((11n * E18) / 10n)).toBe('1.10');
  });
  it('states the price check now, even with the wait switched off', () => {
    const off = exitReceipt(review({ read: read({ preview: preview({ waitOff: true, calm: 2 }) }) }), copy);
    const row = off.rows.find((r) => r.label === 'runYourself.rowCalmNow');
    expect(row?.value).toEqual({ kind: 'text', text: 'runYourself.calmNowMoving' });
  });
});

function eventLog(name: string, values: Record<string, unknown>): Log {
  const abi = ExitInstructionFacetABI as Abi;
  const event = abi.find((e) => e.type === 'event' && e.name === name) as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
  const args: Record<string, unknown> = Object.fromEntries(
    event.inputs.map((i) => [i.name, i.type === 'bool' ? false : i.type === 'address' ? ME : i.type === 'bytes' ? '0x' : i.type.startsWith('uint8') ? 0 : 0n]),
  );
  Object.assign(args, values);
  const topics = encodeEventTopics({ abi, eventName: name, args } as never);
  const plain = event.inputs.filter((i) => !i.indexed);
  return { address: DIAMOND, topics, data: encodeAbiParameters(plain, plain.map((i) => args[i.name])) } as unknown as Log;
}

describe('run it yourself part 3: what the run did', () => {
  it('states a close: sold, debt paid, surplus and collateral back', () => {
    const logs = [eventLog('ExitInstructionChangeApplied', { borrowingId: 3n, settings: { form: 1, actInFastMarket: false, toleranceBps: 300, levelHf: 1n, targetHf: 0n } }), eventLog('ExitInstructionRun', { loanId: 7n, collateralSold: 50n, proceeds: 48n, debtPaid: 45n, surplus: 3n, collateralReleased: 9n })];
    const legs = measureExit(review(), logs, DIAMOND, amount, copy);
    expect(legs.map((l) => l.label.split('{')[0])).toEqual([
      'runYourself.legExitClosed',
      'runYourself.legExitSold',
      'runYourself.legExitDebtPaid',
      'runYourself.legExitSurplus',
      'runYourself.legExitReleased',
    ]);
  });
  it('says when a run, or the run to come, rests on one price source', () => {
    const run = (one: boolean) => measureExit(review(), [eventLog('ExitInstructionRun', { loanId: 7n, onePriceSource: one })], DIAMOND, amount, copy).map((l) => l.label.split('{')[0]);
    expect(run(true)).toContain('runYourself.legOnePriceSource');
    expect(run(false)).not.toContain('runYourself.legOnePriceSource');
    const rows = (one: boolean) => exitReceipt(review({ read: read({ preview: preview({ onePriceSource: one }) }) }), copy).rows.map((r) => r.label);
    expect(rows(true)).toContain('runYourself.rowPriceSource');
    expect(rows(false)).not.toContain('runYourself.rowPriceSource');
  });
  it('states a reduction with the health before and after', () => {
    const logs = [eventLog('ExitReductionRun', { loanId: 7n, collateralSold: 20n, proceeds: 19n, principalRetired: 18n, hfBefore: (11n * E18) / 10n, hfAfter: (15n * E18) / 10n })];
    const legs = measureExit(review({ form: EXIT_FORM.Reduce }), logs, DIAMOND, amount, copy);
    expect(legs[2]!.label).toContain('"after":"1.50"');
  });
  it('states a skip with its reason, ignores other loans, and says when nothing ran', () => {
    const skipped = measureExit(review(), [eventLog('StandingInstructionSkipped', { loanId: 7n, instruction: 4, reason: 2 })], DIAMOND, amount, copy);
    expect(skipped.map((l) => l.status)).toEqual(['not-done']);
    expect(skipped[0]!.label).toContain('runYourself.legSkipped');
    const other = measureExit(review(), [eventLog('ExitInstructionRun', { loanId: 8n })], DIAMOND, amount, copy);
    expect(other).toEqual([{ status: 'unknown', label: 'runYourself.titleExitClose{"id":"7"}', reason: 'runYourself.notRun' }]);
  });
});

describe('#4582: the runner posture shows before the exit is due', () => {
  it('counts a live instruction as set whether or not it is due', () => {
    expect(exitInstructionSet(read({ preview: preview({ due: false, healthFactor: 2n * E18 }) }))).toBe(true);
    expect(exitInstructionSet(read({ preview: preview({ set: false }) }))).toBe(false);
    expect(exitInstructionSet(read({ active: false }))).toBe(false);
  });
});
