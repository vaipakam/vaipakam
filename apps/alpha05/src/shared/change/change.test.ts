import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeErrorResult, encodeEventTopics, getAbiItem, recoverTypedDataAddress, type Abi, type AbiEvent, type Hex, type Log } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { AutoExtendChargeFacetABI, LoanChangeFacetABI, LoanTermsFacetABI } from '@vaipakam/contracts/abis';
import { copyEntry, type CopyAccess } from '../copy/useCopy';
import { changeTypedData, proveChange } from './commit';
import { leastAddedDays, payableNow, readAgreements, readChangeCard, readChangePreview, readyToRun, standsOpen, type ChangePreview, type SideAgreement } from './read';
import { changeReceipt, measureChange } from './receipt';
import { agreementOf, changeCall, changeMoved, changeStops, daysLeft, isFar, type ChangeReview, type ChangeStep } from './review';
import { standFits, typedTerms } from './ChangeTerms';

/** The catalog's own English, so a test reads what the reader reads. */
const copy: CopyAccess = {
  text: (k) => copyEntry(k).text,
  format: (k, vars) => copyEntry(k).text.replace(/\{\{(\w+)\}\}/g, (_m, n: string) => vars[n] ?? `MISSING ${n}`),
  entry: (k) => copyEntry(k),
};
const DIAMOND = '0x1111111111111111111111111111111111111111' as Hex;
const VAULT = '0x5555555555555555555555555555555555555555' as Hex;
const TOKEN = '0x3333333333333333333333333333333333333333' as Hex;
const OTHER = '0x4444444444444444444444444444444444444444' as Hex;
const KEY = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const MARK = `0x${'ab'.repeat(32)}` as Hex;
const NOW = 1_800_000_000n;
const DAY = 86_400n;
const amount = (v: bigint) => `${v} T`;

const agreement = (over: Partial<SideAgreement> = {}): SideAgreement => ({ standing: 'counts', rateBps: 500n, addedDays: 10n, until: NOW + DAY, countsFrom: NOW - 1n, farConfirmed: false, maxPayment: 0n, ...over });
const preview = (over: Partial<ChangePreview> = {}): ChangePreview => ({
  interest: 80n,
  lateFee: 0n,
  openingFee: 20n,
  total: 100n,
  lenderShare: 72n,
  earlierSellersShare: 12n,
  owedAtDueBefore: 1_100n,
  owedAtDueAfter: 1_040n,
  reserve: 60n,
  free: 70n,
  freeOpens: { kind: 'now' },
  dueBefore: NOW + 5n * DAY,
  dueAfter: NOW + 15n * DAY,
  graceEndBefore: NOW + 8n * DAY,
  graceEndAfter: NOW + 18n * DAY,
  rateWarnings: 0,
  wait: { borrower: 0n, lender: 0n },
  refusal: null,
  ...over,
});
const agree = (over: Partial<Extract<ChangeStep, { action: 'agree' }>> = {}): ChangeStep => ({ action: 'agree', side: 'borrower', rateBps: 500n, addedDays: 10n, maxPayment: 120n, until: NOW + 3n * DAY, ...over });
const review = (over: Partial<ChangeReview> = {}): ChangeReview =>
  ({
    identity: 'x',
    loanId: 42n,
    step: agree(),
    loan: { interestRateBps: 700n, principalAsset: TOKEN },
    holders: { borrower: KEY.address, lender: OTHER },
    agreements: { borrower: null, lender: null, loanMark: MARK },
    terms: { rateBps: 500n, addedDays: 10n },
    preview: preview(),
    band: { kind: 'no-band', rateBps: 500n },
    health: 2n * 10n ** 18n,
    now: NOW,
    dryRun: { kind: 'passes', changes: false },
    readAt: 0,
    ...over,
  }) as ChangeReview;
const stops = (r: ChangeReview, far = false) => changeStops(r, r.holders[r.step.side] ?? KEY.address, far, amount, copy).map((s) => s.code);
const far = { kind: 'outside', above: false, averageBps: 900n, distanceBps: 400n, rateBps: 500n, windows: null } as const;
const FAR_BELOW = 4;

describe('#4192: reading the agreements and the preview', () => {
  const consent = { rateBps: 500, addedDays: 10, until: 9n, countsFrom: 3n, rateFarFromAverageAcknowledged: true, maxPayment: 7n };
  const client = (answers: Record<string, unknown>) => ({ getBlockNumber: async () => 5n, readContract: async ({ functionName }: { functionName: string }) => answers[functionName] }) as never;
  const raw = (refusal: Hex) => ({ interest: 1n, lateFee: 2n, extensionFee: 4n, lenderShare: 0n, earlierSellersShare: 0n, owedAtDueBefore: 0n, owedAtDueAfter: 0n, reserveForIt: 0n, freeForIt: 0n, freeOpensAt: 2n ** 256n - 1n, maturityBefore: 0n, maturityAfter: 0n, graceEndBefore: 0n, graceEndAfter: 0n, rateWarnings: 0, borrowerWait: 0n, lenderWait: 0n, refusal });
  const refuse = (errorName: string, args: readonly unknown[]) => encodeErrorResult({ abi: LoanChangeFacetABI as Abi, errorName, args });

  it('names each standing, and one it does not know is unknown, never open', async () => {
    const at = async (b: number, l: number) => readAgreements(client({ getLoanChange: [consent, b, consent, l, MARK] }), DIAMOND, 42n);
    expect(await at(0, 1)).toMatchObject({ borrower: null, lender: { standing: 'waiting', rateBps: 500n, addedDays: 10n, maxPayment: 7n } });
    expect(await at(2, 3)).toMatchObject({ borrower: { standing: 'counts' }, lender: { standing: 'ended' } });
    const odd = (await at(9, 3)).borrower;
    expect(odd?.standing).toBe('unknown');
    expect(standsOpen(odd)).toBe(false);
  });

  it('adds up the total and reads "not while locked" from the largest number', async () => {
    const p = await readChangePreview(client({ previewLoanChange: raw('0x') }), DIAMOND, 42n, { rateBps: 1n, addedDays: 0n });
    expect(p).toMatchObject({ total: 7n, freeOpens: { kind: 'locked' }, refusal: null });
  });

  it('closes the card on a refusal about the loan, not on one about the terms it asked with', async () => {
    const card = (r: Hex) => readChangeCard(client({ getLoanChange: [consent, 0, consent, 0, MARK], previewLoanChange: raw(r) }), DIAMOND, 42n, 700n);
    expect((await card(refuse('LoanChangeBlockedByOffer', [42n, 7n]))).closed?.code).toBe('LoanChangeBlockedByOffer');
    expect((await card(refuse('LoanChangeTermTooLong', [400n, 365n]))).closed).toBeNull();
    expect((await card(refuse('TermsLeaveLoanLate', [42n, 9n, 3n]))).closed).toBeNull();
  });

  it('counts the free balance only once it is open', () => {
    expect(payableNow(preview(), NOW)).toBe(130n);
    expect(payableNow(preview({ freeOpens: { kind: 'at', time: NOW + 1n } }), NOW)).toBe(60n);
    expect(payableNow(preview({ freeOpens: { kind: 'at', time: NOW } }), NOW)).toBe(130n);
    expect(payableNow(preview({ freeOpens: { kind: 'locked' } }), NOW)).toBe(60n);
  });

  it('is ready only when both count on the same terms', () => {
    const a = (b: SideAgreement | null, l: SideAgreement | null) => readyToRun({ borrower: b, lender: l, loanMark: MARK });
    expect(a(agreement(), agreement())).toBe(true);
    expect(a(agreement(), agreement({ addedDays: 11n }))).toBe(false);
    expect(a(agreement(), agreement({ standing: 'waiting' }))).toBe(false);
    expect(a(null, agreement())).toBe(false);
  });
});

describe('#4192: what is signed is what is sent', () => {
  it('signs the reviewed terms and mark in the vault’s domain, and the call carries the same', async () => {
    const r = review();
    const a = agreementOf(r, false);
    const proved = await proveChange({ chainId: 84532, readVault: async () => VAULT, say: () => undefined, sign: (t) => KEY.signTypedData(t) }, a, 99n);
    if (proved.kind !== 'proved') throw new Error(proved.kind);
    const typed = changeTypedData(84532, VAULT, a, proved.proof.nonce, 99n);
    expect(await recoverTypedDataAddress({ ...typed, signature: proved.proof.sig })).toBe(KEY.address);
    expect(typed.message).toMatchObject({ loanId: 42n, lenderSide: false, rateBps: 500n, addedDays: 10n, loanMark: MARK, until: NOW + 3n * DAY, maxPayment: 120n, setAsideAmount: 0n });
    expect(changeCall(r, false, proved.proof).args).toEqual([42n, false, { rateBps: 500n, addedDays: 10n, loanMark: MARK }, { until: NOW + 3n * DAY, maxPayment: 120n, rateFarFromAverageAcknowledged: false }, proved.proof]);
  });

  it('states 0 for the lender’s side whatever was typed', () => {
    expect(agreementOf(review({ step: agree({ side: 'lender', maxPayment: 5n }) }), false).maxPayment).toBe(0n);
  });

  it('acknowledges a far rate only where there is one and the reader said yes', () => {
    const r = review({ band: far, preview: preview({ rateWarnings: FAR_BELOW }) });
    expect(isFar(r)).toBe(true);
    expect(agreementOf(r, true).rateFarFromAverageAcknowledged).toBe(true);
    expect(agreementOf(r, false).rateFarFromAverageAcknowledged).toBe(false);
    expect(agreementOf(review(), true).rateFarFromAverageAcknowledged).toBe(false);
  });

  it('never sends an agreement without its proof', () => {
    expect(() => changeCall(review(), false, null)).toThrow();
  });
});

describe('#4192: what stops a step', () => {
  it('lets a sound agreement through', () => expect(stops(review())).toEqual([]));
  it('stops a wallet that no longer holds the side', () => expect(changeStops(review(), OTHER, false, amount, copy)[0]?.code).toBe('ChangeTerms:notHolder'));
  it('stops a highest payment below what it takes now', () => expect(stops(review({ step: agree({ maxPayment: 99n }) }))).toEqual(['ChangeTerms:ceiling']));
  it('stops an end before the account’s wait is over, and one beyond 14 days', () => {
    expect(stops(review({ preview: preview({ wait: { borrower: 4n * DAY, lender: 0n } }) }))).toEqual(['ChangeTerms:until']);
    expect(stops(review({ step: agree({ until: NOW + 15n * DAY }) }))).toEqual(['ChangeTerms:until']);
  });
  it('asks for the confirmation of a far rate', () => {
    const r = review({ band: far, preview: preview({ rateWarnings: FAR_BELOW }) });
    expect(stops(r)).toEqual(['ChangeTerms:rateFar']);
    expect(stops(r, true)).toEqual([]);
  });
  it('does not stop a mere record for want of funds, but stops one that would change the loan now', () => {
    const poor = preview({ free: 0n });
    expect(stops(review({ preview: poor }))).toEqual([]);
    const met = { borrower: null, lender: agreement(), loanMark: MARK };
    expect(stops(review({ preview: poor, agreements: met }))).toEqual(['ChangeTerms:funds']);
  });
  it('stops completing a change that outgrew the borrower’s limit, worded for each side', () => {
    const agreements = { borrower: agreement({ maxPayment: 90n }), lender: agreement(), loanMark: MARK };
    const run = (side: 'borrower' | 'lender') => changeStops(review({ step: { action: 'run', side }, agreements, dryRun: { kind: 'passes', changes: true } }), side === 'borrower' ? KEY.address : OTHER, false, amount, copy)[0]!;
    expect(run('borrower').reason).toContain('your vault');
    expect(run('lender').reason).toContain('borrower has to agree again');
  });
  it('says when a full enough vault can pay, in place of asking for more', () => {
    const met = { borrower: null, lender: agreement(), loanMark: MARK };
    const at = (free: bigint) => changeStops(review({ agreements: met, preview: preview({ free, freeOpens: { kind: 'at', time: NOW + DAY } }) }), KEY.address, false, amount, copy)[0]!;
    expect(at(70n).code).toBe('ChangeTerms:fundsLater');
    expect(at(70n).reason).toContain('can pay only from');
    expect(at(10n).code).toBe('ChangeTerms:funds');
  });
  it('does not name an account’s standing to the other side', () => {
    const r = review({ dryRun: { kind: 'refused', refusal: { code: 'SanctionedAddress', reason: 'secret', reopensAt: null, remedy: null } } });
    expect(changeStops(r, KEY.address, false, amount, copy)[0]!.reason).toBe('This loan takes no new terms now, because one side’s account cannot open new terms.');
  });
  it('keeps taking an agreement back open while the loan takes no change', () => {
    const r = review({ step: { action: 'withdraw', side: 'borrower' }, preview: null, agreements: { borrower: agreement({ standing: 'ended' }), lender: null, loanMark: MARK } });
    expect(stops(r)).toEqual([]);
    expect(stops({ ...r, agreements: { borrower: null, lender: null, loanMark: MARK } })).toEqual(['ChangeTerms:none']);
  });
});

describe('#4192: what sends the reader back to the review', () => {
  const a = review();
  it('is not the interest growing', () => expect(changeMoved(a, review({ preview: preview({ interest: 81n, total: 101n }), now: NOW + 12n }), copy)).toBeNull());
  it('is a moved loan, a changed agreement, a moved date and a changed effect', () => {
    expect(changeMoved(a, review({ agreements: { ...a.agreements, loanMark: `0x${'cd'.repeat(32)}` } }), copy)).toMatch(/position moved/);
    expect(changeMoved(a, review({ agreements: { ...a.agreements, lender: agreement() } }), copy)).toMatch(/agreement/i);
    expect(changeMoved(a, review({ preview: preview({ graceEndAfter: 1n }) }), copy)).not.toBeNull();
    expect(changeMoved(a, review({ dryRun: { kind: 'passes', changes: true } }), copy)).toMatch(/at once/);
    expect(changeMoved(a, review({ preview: preview({ lateFee: 1n }) }), copy)).not.toBeNull();
  });
});

describe('#4192: the receipt and the finish card', () => {
  const values = (r: ChangeReview) => Object.fromEntries(changeReceipt(r, amount, copy).rows.map((x) => [x.label, x.value.kind === 'text' ? x.value.text : x.value.kind]));

  it('states the borrower’s parts one by one, and what they are paid from', () => {
    const v = values(review());
    expect(v['Interest to now, paid at the change']).toBe('80 T');
    expect(v['Opening fee for the days added']).toBe('20 T');
    expect(v['Leaves your vault, if changed now']).toBe('100 T');
    expect(v['The most you agree may leave']).toBe('120 T');
    expect(v['Paid from']).toContain('60 T');
    expect(v['Late fee to now, paid at the change']).toBeUndefined();
    expect(v['What this does']).toMatch(/Records your agreement only/);
  });

  it('gives the lender what is left after earlier sellers, and never as leaving their vault', () => {
    const r = changeReceipt(review({ step: agree({ side: 'lender' }) }), amount, copy);
    const row = r.rows.find((x) => x.label === 'Comes to your vault, if changed now');
    expect(row?.value).toMatchObject({ text: '60 T' });
    expect(r.rows.some((x) => x.movesOut)).toBe(false);
    expect(r.rows.some((x) => x.label === 'Goes to earlier sellers of this position')).toBe(true);
  });

  it('says that the effect is not known when the protocol did not answer', () => {
    expect(values(review({ dryRun: { kind: 'unreadable', reason: 'down' } }))['What this does']).toMatch(/Not known/);
  });

  const log = (abi: unknown, eventName: string, args: Record<string, unknown>): Log => {
    const ev = getAbiItem({ abi: abi as Abi, name: eventName }) as AbiEvent;
    const plain = ev.inputs.filter((i) => !i.indexed);
    return { address: DIAMOND, topics: encodeEventTopics({ abi: [ev], eventName, args } as never), data: encodeAbiParameters(plain, plain.map((i) => args[i.name!]) as never) } as unknown as Log;
  };
  const agreed = log(LoanChangeFacetABI, 'LoanChangeAgreed', { loanId: 42n, lenderSide: false, by: KEY.address, rateBps: 500n, addedDays: 10n, maxPayment: 120n, countsFrom: NOW, until: NOW + DAY });
  const changed = log(LoanTermsFacetABI, 'LoanTermsChanged', { loanId: 42n, caller: KEY.address, byAgreement: true, oldRateBps: 700n, newRateBps: 500n, oldStartTime: 1n, newStartTime: 1n, oldDurationDays: 30n, newDurationDays: 40n, accruedInterest: 80n });
  const drawn = log(AutoExtendChargeFacetABI, 'ExtendChargeDrawn', { loanId: 42n, holder: KEY.address, asset: TOKEN, fromReserve: 60n, fromFree: 40n, reserved: 0n });
  const measured = (r: ChangeReview, logs: Log[]) => measureChange(r, logs, DIAMOND, amount, copy);

  it('tells a record from a change, from the events alone', () => {
    const only = measured(review(), [agreed]);
    expect(only.map((l) => l.status)).toEqual(['done', 'done']);
    expect(only[1]!.label).toMatch(/unchanged so far/);
    const both = measured(review(), [agreed, drawn, changed]);
    expect(both.map((l) => l.label).join('|')).toMatch(/terms are now: 5% a year, due 10 day\(s\) later.*100 T left the borrower’s vault: 60 T/);
  });

  it('does not take another loan’s, another side’s or another contract’s event for its own', () => {
    const lender = review({ step: agree({ side: 'lender' }) });
    expect(measured(lender, [agreed])[0]!.status).toBe('unknown');
    expect(measured(review({ loanId: 7n }), [agreed])[0]!.status).toBe('unknown');
    expect(measured(review(), [{ ...agreed, address: OTHER }])[0]!.status).toBe('unknown');
    expect(measured(review({ step: { action: 'run', side: 'borrower' } }), [agreed])[0]!.status).toBe('unknown');
  });

  it('labels what a past-due loan owes as owed now', () => {
    const cured = review({ preview: preview({ dueBefore: NOW - 5n * DAY }) });
    expect(Object.keys(values(cured))).toEqual(expect.arrayContaining([copy.text('changeTerms.rowOwedNow'), copy.text('changeTerms.rowOwedAfter')]));
  });
  it('asks for enough days that the loan is on time when the agreement counts', () => {
    // A due date exactly now is not ahead, as the protocol counts it.
    expect([leastAddedDays(NOW + 1n, NOW), leastAddedDays(NOW, NOW), leastAddedDays(NOW - DAY + 1n, NOW), leastAddedDays(NOW - DAY, NOW)]).toEqual([0n, 1n, 1n, 2n]);
    const late = (addedDays: bigint, wait = 0n) =>
      stops(review({ step: agree({ addedDays }), preview: preview({ dueBefore: NOW - 5n * DAY, wait: { borrower: wait, lender: 0n } }) }));
    expect(late(5n)).toEqual(['ChangeTerms:late']);
    expect(late(6n)).toEqual([]);
    // Counted from the end of a wait, not from now.
    expect(late(6n, DAY)).toEqual(['ChangeTerms:late']);
    expect(late(7n, DAY)).toEqual([]);
  });
});

describe('#4192: the form', () => {
  it('reads only what was chosen to change, and refuses the rate the loan has', () => {
    expect(typedTerms({ what: null, rate: '5', days: '3' }, 700n).terms).toBeNull();
    expect(typedTerms({ what: 'rate', rate: '5', days: '3' }, 700n).terms).toEqual({ rateBps: 500n, addedDays: 0n });
    expect(typedTerms({ what: 'due', rate: '5', days: '3' }, 700n).terms).toEqual({ rateBps: 700n, addedDays: 3n });
    expect(typedTerms({ what: 'both', rate: '7', days: '3' }, 700n)).toMatchObject({ terms: null, rateError: 'changeTerms.errRateSame' });
    expect(typedTerms({ what: 'both', rate: '5', days: '1.5' }, 700n)).toMatchObject({ terms: null, daysError: 'changeTerms.errDays' });
  });
  it('offers only a time that outlasts the account’s wait', () => {
    expect([1, 3, 7, 14].map((d) => standFits(d, 0n))).toEqual([true, true, true, true]);
    expect([1, 3, 7, 14].map((d) => standFits(d, 3n * DAY))).toEqual([false, false, true, true]);
    expect([1, 3, 7, 14].some((d) => standFits(d, 14n * DAY))).toBe(false);
  });
  it('counts the days left as the protocol does, a part day as a day', () => {
    expect(daysLeft(NOW + DAY + 1n, NOW)).toBe(2n);
    expect(daysLeft(NOW + DAY, NOW)).toBe(1n);
    expect(daysLeft(NOW, NOW)).toBe(0n);
  });
});
