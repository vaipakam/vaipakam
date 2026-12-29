import { describe, expect, it, vi } from 'vitest';
import { ContractFunctionRevertedError, encodeErrorResult, type Hex } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import {
  leastDays,
  agreementOf,
  changeMoved,
  changesNow,
  changeStop,
  payableNow,
  readChangeReview,
  readLoanChange,
  readyToRun,
  type ChangeReview,
  type SideAgreement,
} from './loanChange';

const MARK = `0x${'ab'.repeat(32)}` as Hex;
const NOW = 1_800_000_000n;
const DAY = 86_400n;
const err = (errorName: string, args: unknown[]): Hex =>
  encodeErrorResult({ abi: DIAMOND_ABI_VIEM, errorName, args } as never);

const raw = {
  interest: 10n,
  lateFee: 0n,
  extensionFee: 2n,
  lenderShare: 9n,
  earlierSellersShare: 0n,
  owedAtDueBefore: 1_050n,
  owedAtDueAfter: 1_060n,
  reserveForIt: 5n,
  freeForIt: 100n,
  freeOpensAt: 0n,
  maturityBefore: NOW + 5n * DAY,
  maturityAfter: NOW + 6n * DAY,
  graceEndBefore: NOW + 8n * DAY,
  graceEndAfter: NOW + 9n * DAY,
  rateWarnings: 0,
  borrowerWait: 0n,
  lenderWait: 0n,
  refusal: '0x' as Hex,
};
const consent = (p: object = {}) => ({
  rateBps: 600,
  addedDays: 1,
  until: NOW + DAY,
  countsFrom: NOW,
  rateFarFromAverageAcknowledged: false,
  maxPayment: 20n,
  ...p,
});

function client(o: { change?: unknown; preview?: object; fail?: unknown } = {}) {
  const blocks: unknown[] = [];
  return {
    blocks,
    getBlockNumber: async () => 7n,
    getBlock: async () => ({ number: 7n, timestamp: NOW }),
    readContract: vi.fn(async (c: { functionName: string; blockNumber: bigint }) => {
      blocks.push(c.blockNumber);
      if (o.fail) throw o.fail;
      if (c.functionName === 'getLoanChange') return o.change ?? [consent(), 0, consent(), 0, MARK];
      if (c.functionName === 'previewLoanChange') return { ...raw, ...o.preview };
      return { interestRateBps: 500n, principalAsset: '0x01', borrowerTokenId: 1n, lenderTokenId: 2n };
    }),
  };
}
const ctx = (c: unknown) => ({ client: c as never, diamond: '0x01' as const });
const noFar = async () => null;
const agree = { action: 'agree', side: 'borrower', rateBps: 600n, addedDays: 1n, maxPayment: 20n, until: NOW + 3n * DAY } as const;

async function review(o: Parameters<typeof client>[0] = {}, step: ChangeReview['step'] = agree): Promise<ChangeReview> {
  return (await readChangeReview(ctx(client(o)), 3, step, noFar))!;
}
const lenderCounts = [consent(), 0, consent({ maxPayment: 0n }), 2, MARK];
const bothCount = [consent(), 2, consent({ maxPayment: 0n }), 2, MARK];

describe('readLoanChange', () => {
  it('reads both agreements at one block and tells an ended one from none', async () => {
    const c = client({ change: [consent(), 3, consent(), 0, MARK] });
    const s = await readLoanChange(ctx(c), 3);
    expect(s).toMatchObject({ kind: 'ready', rateBps: 500n, closed: null, agreements: { borrower: { standing: 'ended' }, lender: null } });
    expect(new Set(c.blocks)).toEqual(new Set([7n]));
  });

  it('keeps a refusal about the loan and drops one about the terms asked', async () => {
    const blocked = err('LoanChangeBlockedByOffer', [3n, 9n]);
    expect(await readLoanChange(ctx(client({ preview: { refusal: blocked } })), 3)).toMatchObject({ closed: blocked });
    const tooLong = err('LoanChangeTermTooLong', [400n, 365n]);
    expect(await readLoanChange(ctx(client({ preview: { refusal: tooLong } })), 3)).toMatchObject({ closed: null });
  });

  it('a failed read is unknown, and only a missing route is unsupported', async () => {
    expect(await readLoanChange(ctx(client({ fail: new Error('timeout') })), 3)).toEqual({ kind: 'unknown' });
    const missing = new ContractFunctionRevertedError({ abi: DIAMOND_ABI_VIEM, functionName: 'getLoanChange', data: err('FunctionDoesNotExist', []) });
    expect(await readLoanChange(ctx(client({ fail: missing })), 3)).toEqual({ kind: 'unsupported' });
  });
});

describe('when a step changes the loan', () => {
  it('agreeing changes it only when the other side counts on the same terms and nothing waits', async () => {
    expect(changesNow(await review())).toBe(false);
    expect(changesNow(await review({ change: lenderCounts }))).toBe(true);
    expect(changesNow(await review({ change: lenderCounts, preview: { borrowerWait: 60n } }))).toBe(false);
    expect(changesNow(await review({ change: [consent(), 0, consent({ rateBps: 601 }), 2, MARK] }))).toBe(false);
    expect(changesNow(await review({ change: [consent(), 0, consent(), 1, MARK] }))).toBe(false);
  });

  it('completing needs both agreements to count on the same terms', async () => {
    const r = await review({ change: bothCount }, { action: 'run', side: 'lender' });
    expect(readyToRun(r.agreements)).toBe(true);
    expect(changeStop(r)).toBeNull();
    const w = await review({ change: [consent(), 2, consent(), 1, MARK] }, { action: 'run', side: 'lender' });
    expect(changeStop(w)).toEqual({ kind: 'notReady' });
    expect(await readChangeReview(ctx(client()), 3, { action: 'run', side: 'lender' }, noFar)).toBeNull();
  });
});

describe('changeStop', () => {
  it('refuses a limit below what the change would take', async () => {
    expect(changeStop(await review({}, { ...agree, maxPayment: 11n }))).toEqual({ kind: 'ceilingLow', total: 12n, max: 11n });
    expect(changeStop(await review({}, { ...agree, maxPayment: 12n }))).toBeNull();
  });

  it('holds a completed change to the ceiling the borrower side agreed to', async () => {
    const r = await review({ change: [consent({ maxPayment: 11n }), 2, consent(), 2, MARK] }, { action: 'run', side: 'lender' });
    expect(changeStop(r)).toEqual({ kind: 'ceilingAgreed' });
  });

  it('asks for the funds only when the step changes the loan now', async () => {
    const poor = { freeForIt: 6n };
    expect(changeStop(await review({ preview: poor }))).toBeNull();
    expect(changeStop(await review({ preview: poor, change: lenderCounts }))).toEqual({ kind: 'funds', total: 12n, pays: 11n });
  });

  it('counts the free balance only once it is open', () => {
    const p = { reserve: 5n, free: 100n };
    expect(payableNow({ ...p, freeOpens: { kind: 'now' } }, NOW)).toBe(105n);
    expect(payableNow({ ...p, freeOpens: { kind: 'at', time: NOW + 1n } }, NOW)).toBe(5n);
    expect(payableNow({ ...p, freeOpens: { kind: 'at', time: NOW } }, NOW)).toBe(105n);
    expect(payableNow({ ...p, freeOpens: { kind: 'locked' } }, NOW)).toBe(5n);
  });

  it('refuses an end before the agreement counts, and one past 14 days', async () => {
    expect(changeStop(await review({ preview: { borrowerWait: 4n * DAY } }))).toEqual({ kind: 'untilEarly', from: NOW + 4n * DAY });
    expect(changeStop(await review({}, { ...agree, until: NOW + 14n * DAY + 1n }))).toEqual({ kind: 'untilLate' });
  });

  it('refuses a far rate the other recorded agreement did not confirm', async () => {
    const o = { change: lenderCounts, preview: { rateWarnings: 1 } };
    const far = async () => ({ above: true, averageBps: 400 });
    const r = (await readChangeReview(ctx(client(o)), 3, agree, far))!;
    expect(changeStop(r)).toEqual({ kind: 'rateUnconfirmed' });
    expect(agreementOf(r, true).rateFarFromAverageAcknowledged).toBe(true);
    expect(agreementOf(await review(), true).rateFarFromAverageAcknowledged).toBe(false);
  });
});

describe('agreementOf', () => {
  it('names the loan as read, and the lender side states no payment', async () => {
    const r = await review({}, { ...agree, side: 'lender' });
    expect(agreementOf(r, false)).toMatchObject({ loanId: 3n, lenderSide: true, loanMark: MARK, maxPayment: 0n, addedDays: 1n });
  });
});

describe('changeMoved', () => {
  it('lets the interest grow, and stops on everything else the review binds', async () => {
    const a = await review();
    const b = (p: Partial<ChangeReview>): ChangeReview => ({ ...a, ...p });
    expect(changeMoved(a, b({ preview: { ...a.preview, interest: 11n, total: 13n } }))).toBeNull();
    expect(changeMoved(a, b({ agreements: { ...a.agreements, loanMark: '0x00' } }))).toBe('loan');
    expect(changeMoved(a, b({ rateNowBps: 501n }))).toBe('loan');
    expect(changeMoved(a, b({ agreements: { ...a.agreements, lender: {} as SideAgreement } }))).toBe('agreement');
    expect(changeMoved(a, b({ preview: { ...a.preview, openingFee: 3n } }))).toBe('figures');
    expect(changeMoved(a, b({ preview: { ...a.preview, dueBefore: 1n } }))).toBe('figures');
    expect(changeMoved(a, b({ preview: { ...a.preview, lateFee: 1n } }))).toBe('figures');
    expect(changeMoved(a, b({ far: { above: true, averageBps: 1 } }))).toBe('band');
  });
});

describe('leastDays', () => {
  const at = (dueBefore: bigint, borrower = 0n, lender = 0n) => leastDays({ dueBefore, wait: { borrower, lender } }, NOW);
  it('asks nothing of a loan that is on time', () => {
    expect(at(NOW + 1n)).toBeNull();
  });
  it('counts whole days past the due date, the due second itself being late', () => {
    expect(at(NOW)).toEqual({ days: 1n, lateNow: true, wait: 0n });
    expect(at(NOW - 86_399n)?.days).toBe(1n);
    expect(at(NOW - 86_400n)?.days).toBe(2n);
  });
  it('counts from the end of the longer wait', () => {
    expect(at(NOW - 86_400n, 0n, 172_800n)).toEqual({ days: 4n, lateNow: true, wait: 172_800n });
    expect(at(NOW + 3_600n, 172_800n)).toEqual({ days: 2n, lateNow: false, wait: 172_800n });
    expect(at(NOW + 172_801n, 172_800n)).toBeNull();
  });
});
