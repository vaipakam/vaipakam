// @vitest-environment jsdom
/**
 * #4192 — the loan change card: what its review states, and that nothing is
 * signed or sent once what was reviewed no longer holds.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type AbiEvent, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { copy } from '../content/copy';
import type { ChangeReview, LoanChangeState } from '../data/loanChange';

const ME = '0x00000000000000000000000000000000000000a1';
const DIAMOND = '0x00000000000000000000000000000000000000d1';
const MARK = `0x${'ab'.repeat(32)}` as const;
const NOW = 1_800_000_000n;
const DAY = 86_400n;

const m = vi.hoisted(() => ({
  state: undefined as unknown,
  reads: [] as unknown[],
  preview: undefined as unknown,
  simulate: vi.fn(),
  write: vi.fn(),
  sign: vi.fn(),
  held: vi.fn(),
  terms: vi.fn(),
}));

vi.mock('wagmi', () => ({
  usePublicClient: () => ({ simulateContract: m.simulate, getBlock: async () => ({ number: 7n, timestamp: NOW }), getBlockNumber: async () => 7n }),
  useWalletClient: () => ({ data: {} }),
}));
vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useQuery: () => ({ data: m.preview, isError: false, isSuccess: true, isPlaceholderData: false }),
}));
vi.mock('../chain/useActiveChain', () => {
  const chain = { chainId: 84532, diamondAddress: DIAMOND };
  return { useActiveChain: () => ({ readChain: chain, walletChain: chain, onSupportedChain: true, address: ME }) };
});
vi.mock('../contracts/diamond', async (orig) => ({
  ...(await orig<object>()),
  useDiamondWrite: () => ({ write: m.write }),
  useTermsBlockNonExitWrites: () => m.terms,
}));
vi.mock('../contracts/loanChangeProof', () => ({ signLoanChangeProof: m.sign }));
vi.mock('../contracts/offerPostProof', async (orig) => ({ ...(await orig<object>()), creatorVaultAddress: async () => DIAMOND }));
vi.mock('../contracts/preflights', async (orig) => ({ ...(await orig<object>()), assertPositionNftHeldLive: m.held }));
vi.mock('../data/loanChange', async (orig) => ({
  ...(await orig<object>()),
  useLoanChange: () => ({ data: m.state, isError: false }),
  readChangeReview: async () => m.reads.shift(),
}));

const { LoanChangeCard, changeOutcome, leastDaysText, reviewLines, standingText } = await import('./LoanChangeCard');

const counts = { standing: 'counts' as const, rateBps: 600n, addedDays: 1n, until: NOW + DAY, countsFrom: NOW, farConfirmed: false, maxPayment: 20n };
const review = (p: Partial<ChangeReview> = {}, pre: Partial<ChangeReview['preview']> = {}): ChangeReview => ({
  loanId: 3,
  step: { action: 'run', side: 'lender' },
  terms: { rateBps: 600n, addedDays: 1n },
  rateNowBps: 500n,
  positionTokens: { borrower: 1n, lender: 2n },
  agreements: { borrower: counts, lender: { ...counts, maxPayment: 0n }, loanMark: MARK },
  preview: {
    interest: 10n, lateFee: 0n, openingFee: 2n, total: 12n, lenderShare: 9n, earlierSellersShare: 4n,
    owedAtDueBefore: 1_050n, owedAtDueAfter: 1_060n, reserve: 5n, free: 100n, freeOpens: { kind: 'now' },
    dueBefore: NOW + 5n * DAY, dueAfter: NOW + 6n * DAY, graceEndBefore: NOW + 8n * DAY, graceEndAfter: NOW + 9n * DAY,
    rateWarnings: 0, wait: { borrower: 0n, lender: 0n }, refusal: null, ...pre,
  },
  far: null,
  now: NOW,
  ...p,
});
const amount = (v: bigint) => `${v}u`;
const c = copy.loanChange;

let root: Root;
let host: HTMLDivElement;
const get = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (id: string) => {
  await act(async () => {
    get(id)!.click();
  });
};
async function mount(p: { holdsBorrower?: boolean; holdsLender?: boolean } = {}) {
  await act(async () => {
    root.render(
      <LoanChangeCard loanId={3} active isRental={false} holdsBorrower={p.holdsBorrower ?? false} holdsLender={p.holdsLender ?? true} meta={{ decimals: 0, symbol: 'U' }} busy={false} setBusy={() => {}} />,
    );
  });
}
const ready = (p: object = {}): LoanChangeState => ({ kind: 'ready', agreements: review().agreements, rateBps: 500n, closed: null, ...p }) as LoanChangeState;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  m.state = ready();
  m.reads = [];
  for (const f of [m.simulate, m.write, m.sign, m.held, m.terms]) f.mockReset();
  m.terms.mockResolvedValue('ok');
  m.simulate.mockResolvedValue({ result: undefined });
  m.write.mockResolvedValue({ receipt: { logs: [] } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('the review', () => {
  const rows = (r: ChangeReview) => Object.fromEntries(reviewLines(r, amount).rows);

  it('puts the loan before and after, and names every part and who gets it', () => {
    const lender = rows(review());
    expect(lender[c.rowRate]).toBe(c.fromTo('5%', '6%'));
    expect(lender[c.rowTotalOther]).toBe('12u');
    expect(lender[c.rowYouGet]).toBe('5u');
    expect(lender[c.rowSellersGet]).toBe('4u');
    expect(lender[c.rowEffect]).toBe(c.effectNow);
    const mine = rows(review({ step: { action: 'run', side: 'borrower' } }));
    expect(mine[c.rowTotalYou]).toBe('12u');
    expect(mine[c.rowMax]).toBe('20u');
    expect(mine[c.rowPaysFrom]).toBe(c.paysFrom('5u', '100u'));
  });

  it('says a recorded agreement is only recorded, and that the other side may complete it', () => {
    const r = review({
      step: { action: 'agree', side: 'borrower', rateBps: 600n, addedDays: 1n, maxPayment: 20n, until: NOW + 3n * DAY },
      agreements: { borrower: null, lender: null, loanMark: MARK },
    });
    const { notes } = reviewLines(r, amount);
    expect(rows(r)[c.rowEffect]).toBe(c.effectRecords);
    expect(notes).toEqual(expect.arrayContaining([c.noteOtherCompletes, c.noteInterestGrows, c.noteBorrowerMore]));
    expect(notes).not.toContain(c.noteReplaces);
  });

  it('labels what a past-due loan owes as owed now, and names no figure for terms that leave it late', () => {
    const late = review({}, { dueBefore: NOW - 5n * DAY, dueAfter: NOW - 4n * DAY, owedAtDueAfter: 1_000n });
    expect(rows(late)[c.rowOwedNow]).toBe('1050u');
    expect(rows(late)[c.rowOwedAfter]).toBeUndefined();
    const onTime = review({}, { dueBefore: NOW - 5n * DAY, dueAfter: NOW + 1n * DAY, owedAtDueAfter: 1_000n });
    expect(rows(onTime)[c.rowOwedAfter]).toBe('1000u');
  });

  it('says how many days a late loan needs, and from when they count', () => {
    expect(leastDaysText({ days: 6n, lateNow: true, wait: 0n })).toBe(c.lateNow(copy.units.durationDay(6)));
    expect(leastDaysText({ days: 8n, lateNow: true, wait: 2n * DAY })).toBe(c.lateNowWaits(copy.units.durationDay(8)));
    expect(leastDaysText({ days: 1n, lateNow: false, wait: 2n * DAY })).toBe(c.lateByThen(copy.units.durationDay(1)));
  });
});

describe('changeOutcome', () => {
  const log = (name: string, indexed: object, data: unknown[]): Log => {
    const ev = (DIAMOND_ABI_VIEM as readonly AbiEvent[]).find((e) => e.type === 'event' && e.name === name)!;
    return {
      address: DIAMOND,
      topics: encodeEventTopics({ abi: [ev], eventName: name, args: indexed } as never),
      data: encodeAbiParameters(ev.inputs.filter((i) => !i.indexed), data as never),
    } as unknown as Log;
  };
  it('reads what happened from the transaction, and says when it shows nothing', () => {
    const changed = log('LoanTermsChanged', { loanId: 3n, caller: ME }, [true, 500n, 600n, 1n, 1n, 30n, 31n, 10n]);
    const drawn = log('ExtendChargeDrawn', { loanId: 3n, holder: ME }, [DIAMOND, 5n, 7n, 0n]);
    expect(changeOutcome([changed, drawn], DIAMOND, 3, amount)).toEqual([
      c.doneChanged(c.terms('6%', copy.units.durationDay(1))),
      c.donePaid('12u', '5u', '7u'),
    ]);
    expect(changeOutcome([changed], DIAMOND, 4, amount)).toEqual([c.doneUnread]);
    expect(changeOutcome([log('LoanChangeWithdrawn', { loanId: 3n, lenderSide: true, by: ME }, [])], DIAMOND, 3, amount)).toEqual([c.doneWithdrawn]);
  });
});

describe('the card', () => {
  it('shows nothing where the network lacks the step, and says when a read failed', async () => {
    m.state = { kind: 'unsupported' };
    await mount();
    expect(host.textContent).toBe('');
    m.state = { kind: 'unknown' };
    await mount();
    expect(host.textContent).toContain(c.unread);
  });

  it('offers taking back whatever else is closed, and nothing else then', async () => {
    m.state = ready({ closed: '0xdeadbeef' });
    await mount();
    expect(get('loan-change-withdraw')).not.toBeNull();
    for (const id of ['loan-change-run', 'loan-change-name', 'loan-change-accept']) expect(get(id)).toBeNull();
    await click('loan-change-withdraw');
    expect(m.write.mock.calls[0].slice(1)).toEqual(['withdrawLoanChange', [3n, true]]);
    expect(m.terms).not.toHaveBeenCalled();
  });

  it('completes a change after the tick, and only then', async () => {
    m.reads = [review(), review({}, { interest: 11n, total: 13n })];
    await mount();
    await click('loan-change-run');
    expect((get('loan-change-confirm') as HTMLButtonElement).disabled).toBe(true);
    await click('loan-change-consent');
    await click('loan-change-confirm');
    expect(m.write.mock.calls[0].slice(1)).toEqual(['runLoanChange', [3n]]);
    expect(m.held).toHaveBeenCalledWith(expect.objectContaining({ tokenId: '2', expectedOwner: ME }));
  });

  it('sends nothing when the loan moved since the review, and clears the tick', async () => {
    m.reads = [review(), review({ rateNowBps: 550n })];
    await mount();
    await click('loan-change-run');
    await click('loan-change-consent');
    await click('loan-change-confirm');
    expect(m.write).not.toHaveBeenCalled();
    expect(host.textContent).toContain(c.movedLoan);
    expect((get('loan-change-consent') as HTMLInputElement).checked).toBe(false);
  });

  it('sends nothing without the Terms', async () => {
    m.terms.mockResolvedValue('blocked');
    m.reads = [review()];
    await mount();
    await click('loan-change-run');
    await click('loan-change-consent');
    await click('loan-change-confirm');
    expect(m.write).not.toHaveBeenCalled();
    expect(host.textContent).toContain(copy.errors.termsNotAccepted);
  });

  it('says a refusal of the assumed run before anything is signed', async () => {
    m.reads = [review({}, { total: 25n })];
    await mount();
    await click('loan-change-run');
    expect(get('loan-change-stop')!.textContent).toBe(c.stopCeilingOther);
    expect((get('loan-change-confirm') as HTMLButtonElement).disabled).toBe(true);
  });

  it('signs an agreement, and sends it only when its run does what the review said', async () => {
    const step = { action: 'agree', side: 'lender', rateBps: 600n, addedDays: 1n, maxPayment: 0n, until: NOW + DAY } as const;
    const only = { borrower: counts, lender: null, loanMark: MARK };
    const r = review({ step, agreements: only });
    m.state = ready({ agreements: only });
    m.preview = r.preview;
    m.sign.mockResolvedValue('PROOF');
    const run = async (answers: boolean) => {
      m.reads = [r, r, r];
      m.simulate.mockResolvedValue({ result: answers });
      await mount();
      await click('loan-change-accept');
      expect((get('loan-change-review') as HTMLButtonElement).disabled).toBe(true);
      await click('loan-change-stand-1');
      await click('loan-change-review');
      await click('loan-change-consent');
      await click('loan-change-confirm');
    };
    await run(true);
    const terms = { rateBps: 600n, addedDays: 1n, loanMark: MARK };
    const limits = { until: NOW + DAY, maxPayment: 0n, rateFarFromAverageAcknowledged: false };
    expect(m.write.mock.calls[0].slice(1)).toEqual(['agreeLoanChange', [3n, true, terms, limits, 'PROOF']]);
    m.write.mockClear();
    await run(false);
    expect(m.sign).toHaveBeenCalledTimes(2);
    expect(m.write).not.toHaveBeenCalled();
    expect(host.textContent).toContain(c.movedWhen);
  });

  it('names each side’s standing', () => {
    expect(standingText(null)).toBe(c.standingNone);
    expect(standingText({ ...counts, standing: 'ended' })).toBe(c.standingEnded);
  });
});
