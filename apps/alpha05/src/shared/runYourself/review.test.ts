import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeErrorResult, encodeEventTopics, encodeFunctionResult, toFunctionSelector, type Abi, type AbiFunction, type Log, type PublicClient } from 'viem';
import { DefaultedFacetABI, ForcedSaleFacetABI, ForcedSalePreviewFacetABI, NumeraireValueFacetABI, RepayPeriodicFacetABI, RiskMatchLiquidationFacetABI } from '@vaipakam/contracts/abis';
import { bonusFromLogs, EndingUnreadAtSource, readRunGate, readRunQuote, measureRun, runBlockers, runChanged, runReceipt, type RunGate, type RunReview, type Unsized } from './review';

type Hex = `0x${string}`;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const ME = '0x00000000000000000000000000000000000000aa' as Hex;
const OTHER = '0x00000000000000000000000000000000000000bb' as Hex;
const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;
const amount = (v: bigint) => `${v}`;

const gate = (over: Partial<RunGate> = {}): RunGate => ({ block: 1n, quoteAccepted: true, saleDue: true, dryRun: null, ending: 'sale', defaulted: true, bonus: 5n, handlingFee: 3n, recovery: { owed: 100n, recovered: 100n, lenderPaid: 98n, cleared: 100n }, periodEnd: null, senderBar: null, ...over });
const review = (over: Partial<RunReview> = {}, g: Partial<RunGate> = {}): RunReview => ({
  identity: '1:0xaa',
  step: 'default',
  loan: { id: 7n, principalAsset: '0x0000000000000000000000000000000000000001', collateralAsset: '0x0000000000000000000000000000000000000002', assetType: 0, collateralAssetType: 0 },
  dueAt: 1_000,
  overdueAt: 2_200,
  quote: { step: 'default', loanId: 7n, sell: 100n, calls: [], route: 'found', periodEnd: null },
  gate: gate(g),
  readAt: 1,
  ...over,
});

function saleLog(keeper: Hex, keeperBonus: bigint, loanId = 7n, extra: Record<string, unknown> = {}): Log {
  const abi = ForcedSaleFacetABI as Abi;
  const event = abi.find((e) => e.type === 'event' && e.name === 'ForcedSaleSettled') as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
  const args: Record<string, unknown> = Object.fromEntries(event.inputs.map((i) => [i.name, i.type === 'bool' ? false : i.type === 'address' ? keeper : 0n]));
  Object.assign(args, { loanId, keeper, keeperBonus }, extra);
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

describe('run it yourself: the default’s sale plan', () => {
  const loan = { id: 7n, principalAsset: OTHER, collateralAsset: ME, assetType: 0, collateralAssetType: 0 };
  /** One source whose close-out preview gives `raw`, or fails with `error`. */
  const ownWith = (raw: unknown, error?: Error) => {
    const client = {
      simulateContract: async () => {
        if (error) throw error;
        return { result: [raw] };
      },
    } as unknown as PublicClient;
    return { chainId: 1, account: ME, sources: [{ client }], read: async (fn: (c: PublicClient) => Promise<unknown>) => ({ value: await fn(client) }) } as never;
  };
  const selector = (abi: unknown, name: string) => toFunctionSelector((abi as Abi).find((e) => e.type === 'function' && e.name === name) as AbiFunction);
  const SALE = selector(ForcedSalePreviewFacetABI, 'previewForcedSale');

  it('a refusal is the answer, with the asset it names', async () => {
    const reason = encodeErrorResult({ abi: NumeraireValueFacetABI as Abi, errorName: 'TokenDecimalsUnreadable', args: [ME] });
    const q = await readRunQuote(ownWith({ ok: false, view_: SALE, data: reason }), DIAMOND, loan, 'default');
    expect(q.route).toBe('refused');
    expect(q.unsized?.refusal.code).toBe('TokenDecimalsUnreadable');
    expect(q.unsized?.waitsFor?.what).toBe('decimals');
    expect(q.unsized?.waitsFor?.asset.toLowerCase()).toBe(ME);
  });
  it('a source that could not answer is a failed read, never a refusal', async () => {
    await expect(readRunQuote(ownWith(null, new Error('timeout')), DIAMOND, loan, 'default')).rejects.toThrow('timeout');
  });
  it('a plan with no sale due quotes nothing', async () => {
    const data = encodeFunctionResult({
      abi: ForcedSalePreviewFacetABI as Abi,
      functionName: 'previewForcedSale',
      result: { debt: 5n, need: 0n, sell: 0n, floor: 0n, covered: false, maxSell: 0n, floorBps: 0n, bonus: 0n, handlingFee: 0n, proceedsFloor: 0n },
    } as never);
    expect((await readRunQuote(ownWith({ ok: true, view_: SALE, data }), DIAMOND, loan, 'default')).route).toBe('none');
  });
});

describe('run it yourself: what stops the send', () => {
  it('a clean default dry run that ends in a sale is ready', () => {
    expect(runBlockers(review(), copy)).toEqual([]);
  });
  it('a wallet the protocol refuses as the sender is told so first, whatever else the review read', () => {
    expect(runBlockers(review({}, { senderBar: 'flagged' }), copy)).toEqual(['runYourself.senderFlagged']);
    expect(runBlockers(review({}, { senderBar: 'outage', dryRun: 'unread' }), copy)).toEqual(['runYourself.senderOutage']);
  });
  it('an unreadable dry run offers no send and says why', () => {
    expect(runBlockers(review({}, { dryRun: 'unread' }), copy)).toEqual(['runYourself.dryRunUnread']);
  });
  it('a refused dry run says the protocol reason', () => {
    expect(runBlockers(review({}, { dryRun: { code: 'X', reason: 'r', reopensAt: null, remedy: null } }), copy)[0]).toContain('runYourself.dryRunRefused');
  });
  it('a default that would enter the fallback, or whose ending is unknown, is not sent', () => {
    expect(runBlockers(review({}, { ending: 'fallback' }), copy)).toEqual(['runYourself.wouldFallback']);
    expect(runBlockers(review({}, { ending: 'deferred', defaulted: false }), copy)).toEqual(['runYourself.wouldDefer']);
    expect(runBlockers(review({}, { ending: 'unknown' }), copy)).toEqual(['runYourself.endingUnknown']);
    expect(runBlockers(review({}, { defaulted: false }), copy)).toEqual(['runYourself.endingUnknown']);
  });
  it('no route or a quote out of range is said', () => {
    const nf = (noQuote: 'declined' | 'unconfigured' | 'unreachable', posture?: 'no-enabled-venue') =>
      runBlockers(review({ quote: { step: 'default', loanId: 7n, sell: 100n, calls: [], route: 'not-found', noQuote, posture, periodEnd: null } }), copy);
    expect(nf('declined')).toEqual(['runYourself.noRouteDeclined', 'runYourself.noRouteRunner']);
    // A deployment that cannot ask the venues says so, never "no market".
    expect(nf('unconfigured')).toEqual(['runYourself.noRouteUnconfigured', 'runYourself.noRouteRunner']);
    expect(nf('unreachable')).toEqual(['runYourself.noRouteUnreachable', 'runYourself.noRouteRunner']);
    expect(nf('unreachable', 'no-enabled-venue')).toEqual(['runYourself.noRouteNoVenue']);
    expect(runBlockers(review({}, { quoteAccepted: false }), copy)).toEqual(['runYourself.changedQuote']);
  });
  it('a period stamp is ready when its dry run passes', () => {
    const stamp = review({ step: 'settle', quote: { step: 'settle', loanId: 7n, sell: 0n, calls: [], route: 'none', periodEnd: 500n } }, { ending: 'stamp', saleDue: false, defaulted: false, bonus: 0n, periodEnd: 500n });
    expect(runBlockers(stamp, copy)).toEqual([]);
  });
  it('a default that waits for a price names the asset, and any other refusal to size it gives its reason', () => {
    const asset = '0x0000000000000000000000000000000000000002' as Hex;
    const refusal = { code: 'CloseOutPriceMissing', reason: 'r', reopensAt: null, remedy: null };
    const at = (waitsFor: Unsized['waitsFor']) =>
      runBlockers(review({ quote: { step: 'default', loanId: 7n, sell: 0n, calls: [], route: 'refused', unsized: { refusal, waitsFor }, periodEnd: null } }, { dryRun: 'unread', saleDue: 'unread' }), copy, () => 'WETH');
    expect(at({ what: 'price', asset })).toEqual(['runYourself.waitsForPrice{"asset":"WETH"}']);
    expect(at({ what: 'decimals', asset })).toEqual(['runYourself.waitsForDecimals{"asset":"WETH"}']);
    expect(at(null)).toEqual(['runYourself.unsized{"reason":"r"}']);
  });
  it('a default on several collateral assets is not sent from here', () => {
    expect(runBlockers(review({ quote: { step: 'default', loanId: 7n, sell: 0n, calls: [], route: 'basket', periodEnd: null } }), copy)).toEqual(['runYourself.notOfferedBasket']);
  });
  it('an NFT rental default is not sent from here', () => {
    expect(runBlockers(review({ quote: { step: 'default', loanId: 7n, sell: 0n, calls: [], route: 'not-offered', periodEnd: null } }), copy)).toEqual(['runYourself.notOfferedRental']);
  });
  it('a settlement whose period moved on since the quote is stopped and reported', () => {
    const q = { step: 'settle' as const, loanId: 7n, sell: 0n, calls: [], route: 'none' as const, periodEnd: 500n };
    const before = review({ step: 'settle', quote: q }, { ending: 'stamp', saleDue: false, defaulted: false, bonus: 0n, periodEnd: 500n });
    const after = review({ step: 'settle', quote: q }, { ending: 'stamp', saleDue: false, defaulted: false, bonus: 0n, periodEnd: 600n });
    expect(runBlockers(after, copy)).toEqual(['runYourself.changedPeriod']);
    expect(runChanged(before, after, copy)).toBe('runYourself.changedPeriod');
    expect(runBlockers(review({ step: 'settle', quote: q }, { ending: 'stamp', saleDue: false, defaulted: false, periodEnd: 'unread' }), copy)).toEqual(['runYourself.dryRunUnread']);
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
  it('states the handling fee and the treasury share of a sale, unknown when unread', () => {
    const r = runReceipt(review(), amount, copy);
    expect(r.rows.find((x) => x.label === 'runYourself.rowHandlingFee')?.value).toEqual({ kind: 'text', text: 'runYourself.handlingFeeValue{"amount":"3"}' });
    expect(r.rows.find((x) => x.label === 'runYourself.rowTreasuryShare')?.value.kind).toBe('unknown');
    expect(r.consequences).toContain('runYourself.loseHandlingFee');
    expect(r.consequences).toContain('runYourself.loseTreasuryShare');
    expect(runReceipt(review({}, { handlingFee: null }), amount, copy).rows.find((x) => x.label === 'runYourself.rowHandlingFee')?.value.kind).toBe('unknown');
  });
  it('states what the lender side receives and any part the sale leaves unrecovered (Codex #4448 r7)', () => {
    const full = runReceipt(review(), amount, copy);
    expect(full.rows.find((x) => x.label === 'runYourself.rowLenderRecovery')?.value).toEqual({ kind: 'text', text: 'runYourself.recoveryValue{"recovered":"100","owed":"100","paid":"98"}' });
    expect(full.rows.find((x) => x.label === 'runYourself.rowUnrecovered')?.value).toEqual({ kind: 'text', text: 'runYourself.unrecoveredNone' });
    expect(full.consequences).not.toContain('runYourself.loseShortDefault');
    const short = runReceipt(review({}, { recovery: { owed: 100n, recovered: 60n, lenderPaid: 58n, cleared: 60n } }), amount, copy);
    expect(short.rows.find((x) => x.label === 'runYourself.rowUnrecovered')?.value).toEqual({ kind: 'text', text: 'runYourself.unrecoveredDefault{"amount":"40"}' });
    expect(short.consequences).toContain('runYourself.loseShortDefault');
    const settle = runReceipt(review({ step: 'settle' }, { recovery: { owed: 10n, recovered: 5n, lenderPaid: 3n, cleared: 4n } }), amount, copy);
    expect(settle.rows.find((x) => x.label === 'runYourself.rowUnrecovered')?.value).toEqual({ kind: 'text', text: 'runYourself.unrecoveredSettle{"amount":"6"}' });
    expect(settle.consequences).toContain('runYourself.loseShortSettle');
    expect(runReceipt(review({}, { recovery: null }), amount, copy).rows.find((x) => x.label === 'runYourself.rowLenderRecovery')?.value.kind).toBe('unknown');
  });
  it('the outcome states the recovery from the receipt, and a shortfall as not done', () => {
    const logs = [eventLog(DefaultedFacetABI as Abi, 'LoanDefaulted', { loanId: 7n }), saleLog(OTHER, 0n, 7n, { kind: 3, debt: 100n, proceeds: 80n, handlingFee: 0n, borrowerExtra: 0n, lenderPaid: 68n })];
    const legs = measureRun(review(), logs, DIAMOND, ME, amount, copy, null);
    expect(legs[1].label).toBe('runYourself.legRecoveryValue{"recovered":"80","owed":"100","paid":"68"}');
    expect(legs[2]).toMatchObject({ status: 'not-done', label: 'runYourself.unrecoveredDefault{"amount":"20"}' });
    // A covered sale whose treasury share leaves the lender side less than
    // the debt is not a shortfall (Codex #4448 r8).
    const covered = [logs[0], saleLog(OTHER, 2n, 7n, { kind: 3, debt: 100n, proceeds: 110n, handlingFee: 3n, borrowerExtra: 5n, lenderPaid: 90n })];
    const c = measureRun(review(), covered, DIAMOND, ME, amount, copy, null);
    expect(c[1].label).toBe('runYourself.legRecoveryValue{"recovered":"100","owed":"100","paid":"90"}');
    expect(c.some((l) => l.status === 'not-done')).toBe(false);
  });
  it('a periodic sale counts as cleared only what its booking settled (Codex #4448 r9)', () => {
    const sale = saleLog(OTHER, 0n, 7n, { kind: 0, debt: 100n, proceeds: 100n, handlingFee: 0n, borrowerExtra: 0n, lenderPaid: 81n });
    const settled = eventLog(RepayPeriodicFacetABI as Abi, 'PeriodicInterestSettled', { loanId: 7n, periodEndAt: 500n });
    const booked = eventLog(RepayPeriodicFacetABI as Abi, 'InterestPaymentBooked', { loanId: 7n, source: 0, gross: 100n, recovered: 100n, lenderPaid: 81n, treasuryPaid: 10n, settled: 91n });
    const q = { step: 'settle' as const, loanId: 7n, sell: 10n, calls: [], route: 'found' as const, periodEnd: 500n };
    const r = review({ step: 'settle', quote: q }, { periodEnd: 500n });
    const legs = measureRun(r, [settled, sale, booked], DIAMOND, ME, amount, copy, null);
    expect(legs.find((l) => l.status === 'not-done')?.label).toBe('runYourself.unrecoveredSettle{"amount":"9"}');
    const unread = measureRun(r, [settled, sale], DIAMOND, ME, amount, copy, null);
    expect(unread.find((l) => l.label === 'runYourself.rowUnrecovered')?.status).toBe('unknown');
  });
  it('figures in the receipt carry their exact digits', () => {
    const short = (v: bigint, exact?: boolean) => (exact ? `${v}.000001` : `${v}`);
    const row = runReceipt(review(), short, copy).rows.find((x) => x.label === 'runYourself.rowHandlingFee');
    expect(row?.value).toEqual({ kind: 'text', text: 'runYourself.handlingFeeValue{"amount":"3"}', exact: 'runYourself.handlingFeeValue{"amount":"3.000001"}' });
  });
  it('a period stamp sells nothing: its own consequence, no fee or bonus lines', () => {
    const q = { step: 'settle' as const, loanId: 7n, sell: 0n, calls: [], route: 'none' as const, periodEnd: 500n };
    const r = runReceipt(review({ step: 'settle', quote: q }, { ending: 'stamp', saleDue: false, defaulted: false, bonus: 0n, handlingFee: 0n, periodEnd: 500n }), amount, copy);
    expect(r.consequences[0]).toBe('runYourself.loseStamp');
    expect(r.consequences).not.toContain('runYourself.loseHandlingFee');
    expect(r.consequences).not.toContain('runYourself.loseBonusFirst');
    expect(r.rows.some((x) => x.label === 'runYourself.rowHandlingFee')).toBe(false);
  });
});

function eventLog(abi: Abi, eventName: string, values: Record<string, unknown>): Log {
  const event = abi.find((e) => e.type === 'event' && e.name === eventName) as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
  const args: Record<string, unknown> = Object.fromEntries(
    event.inputs.map((i) => [i.name, i.type === 'bool' ? false : i.type === 'address' ? ME : i.type.startsWith('uint') ? 0n : 0]),
  );
  Object.assign(args, values);
  const topics = encodeEventTopics({ abi, eventName, args } as never);
  const plain = event.inputs.filter((i) => !i.indexed);
  return { address: DIAMOND, topics, data: encodeAbiParameters(plain, plain.map((i) => args[i.name])) } as unknown as Log;
}

describe('run it yourself: what the send did', () => {
  it('a default that defaulted is done', () => {
    const legs = measureRun(review(), [eventLog(DefaultedFacetABI as Abi, 'LoanDefaulted', { loanId: 7n })], DIAMOND, ME, amount, copy, null);
    expect(legs[0].status).toBe('done');
  });
  it('a default that went into the fallback reports that, not "nothing changed"', () => {
    const legs = measureRun(review(), [eventLog(DefaultedFacetABI as Abi, 'LoanFallbackPending', { loanId: 7n })], DIAMOND, ME, amount, copy, null);
    expect(legs.map((l) => l.status)).toEqual(['done', 'not-done']);
    expect(legs[0].label).toContain('runYourself.legFallback');
  });
  it('a recorded failed sale reports the deferral', () => {
    const legs = measureRun(review(), [eventLog(ForcedSaleFacetABI as Abi, 'ForcedSaleFallbackDeferred', { loanId: 7n, fallbackOpensAt: 1_000n })], DIAMOND, ME, amount, copy, null);
    expect(legs[0].label).toContain('runYourself.legDeferred');
  });
  it('a receipt with none of the endings is unknown', () => {
    const legs = measureRun(review(), [], DIAMOND, ME, amount, copy, null);
    expect(legs).toEqual([{ status: 'unknown', label: 'runYourself.legDefault{"id":"7"}', reason: 'runYourself.endingNotRead' }]);
  });
  it('a settlement of a later period than the one reviewed says so', () => {
    const q = { step: 'settle' as const, loanId: 7n, sell: 0n, calls: [], route: 'none' as const, periodEnd: 500n };
    const r = review({ step: 'settle', quote: q }, { ending: 'stamp', periodEnd: 500n });
    const legs = measureRun(r, [eventLog(RepayPeriodicFacetABI as Abi, 'PeriodicInterestSettled', { loanId: 7n, periodEndAt: 600n })], DIAMOND, ME, amount, copy, null);
    expect(legs.some((l) => l.label.includes('runYourself.legOtherPeriod'))).toBe(true);
  });
  it('a match that cleared only part of the debt says so, from the loan after the receipt', () => {
    const log = eventLog(RiskMatchLiquidationFacetABI as Abi, 'InternalMatchLegSettled', { loanId: 7n });
    const part = measureRun(review(), [log], DIAMOND, ME, amount, copy, { status: 0, principal: 40n });
    expect(part[0].label).toBe('runYourself.legMatchedPart{"id":"7","amount":"40"}');
    expect(part[1]).toMatchObject({ status: 'not-done', reason: 'runYourself.notDefaultedMatchedPart' });
    expect(measureRun(review(), [log], DIAMOND, ME, amount, copy, null)[0].status).toBe('unknown');
    // A close needs the receipt's record to say the debt was paid in full.
    expect(measureRun(review(), [log], DIAMOND, ME, amount, copy, { status: 1, principal: 0n })[0].status).toBe('unknown');
    const rec = (unpaid: bigint) =>
      eventLog(RiskMatchLiquidationFacetABI as Abi, 'OwedAtInternalMatchRecorded', {
        loanId: 7n, asset: DIAMOND, principal: 1n, interest: 0n, lateFee: 0n, lenderProceeds: 1n, matcherFee: 0n, principalUnpaid: unpaid,
      });
    expect(measureRun(review(), [log, rec(0n)], DIAMOND, ME, amount, copy, { status: 1, principal: 0n })[0].label).toBe('runYourself.legMatched{"id":"7"}');
    const short = measureRun(review(), [log, rec(25n)], DIAMOND, ME, amount, copy, { status: 1, principal: 0n });
    expect(short[0].label).toBe('runYourself.legMatchedShort{"id":"7","amount":"25"}');
    expect(short[1]).toMatchObject({ status: 'not-done', reason: 'runYourself.notDefaultedMatchedShort' });
  });
});

describe('readRunGate: a source that cannot show the ending passes to the next', () => {
  const quote = { step: 'default' as const, loanId: 7n, sell: 10n, calls: [], route: 'none' as const, periodEnd: null };
  const own = (err: unknown) => ({ chainId: 1, account: '0x00000000000000000000000000000000000000aa' as const, read: () => Promise.reject(err) }) as never;
  it('uses the carried answer only when every source failed to show it', async () => {
    const g = gate({ ending: 'unknown' });
    await expect(readRunGate(own(new EndingUnreadAtSource(g)), '0x00000000000000000000000000000000000000dd', quote)).resolves.toBe(g);
    await expect(readRunGate(own(new Error('down', { cause: [new EndingUnreadAtSource(g)] })), '0x00000000000000000000000000000000000000dd', quote)).resolves.toBe(g);
  });
  it('rethrows a read that no source answered', async () => {
    await expect(readRunGate(own(new Error('down')), '0x00000000000000000000000000000000000000dd', quote)).rejects.toThrow('down');
  });
});
