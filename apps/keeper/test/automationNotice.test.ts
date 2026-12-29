/**
 * #4425 — the "automatic step has not run" notice and the term-scaled
 * windows it reads from `LoanClockFacet.getDueWindow` (#4424).
 */
import { describe, expect, it } from 'vitest';
import { ContractFunctionRevertedError, encodeErrorResult, type Abi, type Address } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { getDeployment } from '@vaipakam/contracts/deployments';
import {
  automationNoticesOnce,
  MAX_NOTICES_PER_RUN,
  extendReason,
  noticeStage,
  repayReason,
  repaymentStepsOpenAt,
  stepsDue,
  type DueNotice,
  type DueNoticeKey,
  type DueNoticeStore,
  type DueWindow,
} from '../src/automationNotice';
import { refusalName } from '../src/refusalBytes';
import type { DeliveryOutcome } from '../src/alertDelivery';
import type { UserThresholds } from '../src/db';

const HOUR = 3_600n;
const DAY = 24n * HOUR;
const NOW = 1_800_000_000n;
const HOLDER = '0x00000000000000000000000000000000000000aa' as Address;

/** The window `LibDueWindow` gives a loan of `termDays` due at `maturity`. */
function windowFor(termDays: bigint, maturity: bigint): DueWindow {
  const half = (termDays * DAY) / 2n;
  const lead = half < 3n * DAY ? half : 3n * DAY;
  return {
    continuationOpensAt: maturity - lead,
    repaymentOpensAt: maturity,
    maturity,
    closesAt: maturity + DAY,
    lead,
  };
}

describe('the repayment steps open a third of the lead before the due date', () => {
  it.each([
    [1n, 4n * HOUR],
    [3n, 12n * HOUR],
    [6n, DAY],
    [30n, DAY],
  ])('a %s-day loan: %s seconds before', (days, before) => {
    const w = windowFor(days, NOW);
    expect(NOW - repaymentStepsOpenAt(w)).toBe(before);
  });
});

describe('noticeStage', () => {
  const w = windowFor(1n, NOW); // window opens 4 h before
  it('says nothing before the repayment steps open', () => {
    expect(noticeStage(w, NOW - 5n * HOUR)).toBeNull();
  });
  it('is repaymentOpen from the opening to the due date', () => {
    expect(noticeStage(w, NOW - 4n * HOUR)).toBe('repaymentOpen');
    expect(noticeStage(w, NOW - 1n)).toBe('repaymentOpen');
  });
  it('is due from the due date to the grace end, then nothing', () => {
    expect(noticeStage(w, NOW)).toBe('due');
    expect(noticeStage(w, w.closesAt)).toBe('due');
    expect(noticeStage(w, w.closesAt + 1n)).toBeNull();
  });
});

describe('stepsDue', () => {
  const all = { extend: true, refinance: true, repay: true };
  it('names only the continuation steps at the repayment opening', () => {
    expect(stepsDue('repaymentOpen', all)).toEqual(['extend', 'refinance']);
    expect(stepsDue('repaymentOpen', { extend: false, refinance: false, repay: true })).toEqual([]);
  });
  it('names every step set at the due date', () => {
    expect(stepsDue('due', all)).toEqual(['extend', 'refinance', 'repay']);
  });
});

describe('reasons', () => {
  const base = { switchOn: true, lenderOn: true, refusal: '', unfunded: false };
  it('judges the extension in its own order', () => {
    expect(extendReason({ ...base, switchOn: null })).toBe('unread');
    expect(extendReason({ ...base, switchOn: false, lenderOn: false })).toBe('switchOff');
    expect(extendReason({ ...base, lenderOn: false })).toBe('lenderOff');
    expect(extendReason({ ...base, refusal: 'TermsNotAccepted' })).toBe('terms');
    expect(extendReason({ ...base, refusal: 'InvalidLoanStatus' })).toBe('refused');
    expect(extendReason({ ...base, refusal: null })).toBe('unread');
    expect(extendReason({ ...base, unfunded: true })).toBe('unfunded');
    expect(extendReason({ ...base, unfunded: null })).toBe('unread');
    expect(extendReason(base)).toBe('waiting');
  });
  it('reads the repayment skip for its own loan and instruction only', () => {
    const skips = [
      { loanId: 7n, reason: 2, instruction: 3 },
      { loanId: 8n, reason: 5, instruction: 1 },
    ];
    expect(repayReason(7n, skips)).toBe('reserveEmpty');
    expect(repayReason(8n, skips)).toBe('waiting');
    expect(repayReason(9n, [{ loanId: 9n, reason: 99, instruction: 3 }])).toBe('refused');
    expect(repayReason(7n, null)).toBe('unread');
  });
  it('decodes a preview refusal to its error name', () => {
    expect(refusalName('0x')).toBe('');
    const data = encodeErrorResult({ abi: DIAMOND_ABI_VIEM as Abi, errorName: 'TermsNotAccepted', args: [HOLDER, 2] as never });
    expect(refusalName(data)).toBe('TermsNotAccepted');
    expect(refusalName('0xdeadbeef')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// One chain's run against a fake chain.

// Base Sepolia's recorded Diamond: the pass finds its PositionNFT in the
// deployment record, so a fixed address goes stale at the next fresh deploy.
const DIAMOND = getDeployment(84532)!.diamond as Address;
const BLOCK = 1_234n;
const KEEPER = '0x00000000000000000000000000000000000000Ce' as Address;

interface FakeLoan {
  extend: boolean;
  borrowing: bigint;
  repayAtDue: boolean;
  window: DueWindow;
  status: number;
  retired?: boolean;
  /** Auto-refinance set for the present holder. */
  refinance?: boolean;
  holder?: Address;
  /** The recorded refinance request, and what acceptance would say of it. */
  request?: { offerId: bigint; live: boolean; check?: unknown };
}

type Answer = { status: 'success'; result: unknown } | { status: 'failure'; error: unknown };
const yes = (result: unknown): Answer => ({ status: 'success', result });

function fakeClient(loans: Map<bigint, FakeLoan>, opts: { switchOn?: boolean; skips?: unknown[]; failing?: Set<string>; onHead?: (loans: Map<bigint, FakeLoan>) => void } = {}) {
  const answer = (c: { functionName: string; args: readonly unknown[] }): Answer => {
    const id = c.args[0] as bigint;
    if (opts.failing?.has(`${c.functionName}:${String(id)}`)) return { status: 'failure', error: new Error('read failed') };
    const loan = loans.get(id);
    switch (c.functionName) {
      case 'getAutoExtendBorrowerCaps':
        return yes({ enabled: loan?.extend ?? false });
      case 'borrowingOf':
        return yes(loan?.borrowing ?? 0n);
      case 'getBorrowing': {
        const l = [...loans.values()].find((x) => x.borrowing === id);
        return yes({ instructions: { repayAtDue: l?.repayAtDue ?? false } });
      }
      case 'getDueWindow': {
        const w = loan!.window;
        return yes([w.continuationOpensAt, w.repaymentOpensAt, w.maturity, w.closesAt, w.lead]);
      }
      case 'getLoanDetails':
        return yes({ status: loan!.status, borrowerTokenId: id * 10n });
      case 'holderOf':
        return yes(loans.get(id / 10n)?.holder ?? HOLDER);
      case 'getAutoRefinanceCaps':
        return yes({ enabled: loan?.refinance ?? false });
      case 'getRefinanceRequest':
        return yes([loan?.request?.offerId ?? 0n, loan?.request?.live ?? false]);
      case 'checkRefinanceRequest':
        return loan?.request?.check === undefined ? yes(undefined) : { status: 'failure', error: loan.request.check };
      case 'isPositionRetired':
        return yes(loans.get((c.args[0] as bigint) / 10n)?.retired ?? false);
      case 'getAutoExtendEnabled':
        return yes(opts.switchOn ?? true);
      case 'getAutoExtendLenderCaps':
        return yes({ enabled: true });
      case 'previewExtension':
        if (c.args[1] !== KEEPER) return { status: 'failure', error: new Error('previewed as the wrong caller') };
        return yes([0, 0n, '0x']);
      case 'getExtendFunding':
        // reserve 0 + other free 1 < charge 5: unfunded.
        return yes(['0x0000000000000000000000000000000000000001', 0n, 1n, 5n, 0n]);
      case 'previewPayments':
        return yes([[], opts.skips ?? []]);
      default:
        return { status: 'failure', error: new Error(`unexpected ${c.functionName}`) };
    }
  };
  const read: string[] = [];
  const client = {
    async multicall({ contracts, blockNumber }: { contracts: { functionName: string; args: readonly unknown[] }[]; blockNumber?: bigint }) {
      // The one read at the head is the check just before a send.
      if (blockNumber === undefined) opts.onHead?.(loans);
      else expect(blockNumber).toBe(BLOCK);
      return contracts.map((c) => {
        if (blockNumber !== undefined) read.push(c.functionName);
        return answer(c);
      });
    },
    async readContract(c: { functionName: string; args: readonly unknown[] }) {
      read.push(c.functionName);
      const a = answer(c);
      if (a.status === 'failure') throw a.error;
      return a.result;
    },
  };
  return { client: client as never, read };
}

function memStore(): DueNoticeStore & { keys: DueNoticeKey[] } {
  const keys: DueNoticeKey[] = [];
  const id = (k: DueNoticeKey) => `${k.loanId}/${k.dueAt}/${k.stage}/${k.holder}`;
  return {
    keys,
    async sent(k) {
      return keys.some((x) => id(x) === id(k));
    },
    async markSent(k) {
      keys.push(k);
    },
  };
}

async function run(
  loans: Map<bigint, FakeLoan>,
  o: {
    refinanceOn?: bigint[];
    store?: ReturnType<typeof memStore>;
    outcome?: DeliveryOutcome;
    subs?: Map<string, UserThresholds>;
    skips?: unknown[];
    now?: bigint;
    running?: { extend: boolean; repay: boolean };
    failing?: Set<string>;
    refinanceUnread?: bigint[];
    onHead?: (loans: Map<bigint, FakeLoan>) => void;
  } = {},
) {
  for (const id of o.refinanceOn ?? []) loans.get(id)!.refinance = true;
  const { client, read } = fakeClient(loans, { skips: o.skips, failing: o.failing, onHead: o.onHead });
  const store = o.store ?? memStore();
  const sent: DueNotice[] = [];
  const report = await automationNoticesOnce(84532, DIAMOND, {
    client,
    blockNumber: BLOCK,
    loanIds: [...loans.keys()],
    refinanceOn: new Set(o.refinanceOn ?? []),
    refinanceUnread: new Set(o.refinanceUnread ?? []),
    extendCaller: KEEPER,
    running: o.running ?? { extend: true, repay: true },
    subsByWallet: o.subs ?? new Map(),
    store,
    notify: async (n) => {
      sent.push(n);
      return o.outcome ?? { telegram: 'sent', push: 'off' };
    },
    nowSec: Number(o.now ?? NOW),
  });
  return { report, sent, store, read };
}

const due = (maturity: bigint, extra: Partial<FakeLoan> = {}): FakeLoan => ({
  extend: false,
  borrowing: 0n,
  repayAtDue: false,
  window: windowFor(1n, maturity),
  status: 0,
  ...extra,
});

describe('automationNoticesOnce', () => {
  const NEW_HOLDER = '0x00000000000000000000000000000000000000bb' as Address;
  it.each<[string, (l: FakeLoan) => void]>([
    ['the position moved to another wallet', (l) => { l.holder = NEW_HOLDER; l.refinance = false; }],
    ['the loan was extended', (l) => { l.window = windowFor(1n, NOW + 30n * DAY); }],
    ['the refinance limits were switched off', (l) => { l.refinance = false; }],
    ['the extension was switched off', (l) => { l.extend = false; }],
    ['the repayment at the due date was switched off', (l) => { l.repayAtDue = false; }],
    ['the loan left its borrowing', (l) => { l.borrowing = 0n; }],
    ['its position was retired', (l) => { l.retired = true; }],
  ])('sends and records nothing when, before it goes, %s', async (_label, change) => {
    const store = memStore();
    const loan = () => due(NOW - HOUR, { extend: true, borrowing: 5n, repayAtDue: true });
    const r = await run(new Map([[1n, loan()]]), { store, refinanceOn: [1n], onHead: (l) => change(l.get(1n)!) });
    expect(r.sent).toHaveLength(0);
    expect(store.keys).toHaveLength(0);
    expect(r.report.changed).toBe(1);
    // Unchanged, the same notice goes.
    const same = await run(new Map([[1n, loan()]]), { store, refinanceOn: [1n] });
    expect(same.sent).toHaveLength(1);
  });

  it('says why a refinance has not run from the recorded request, not from the limits alone', async () => {
    const refusal = (errorName: string, args: readonly unknown[] = []) =>
      new ContractFunctionRevertedError({
        abi: DIAMOND_ABI_VIEM as Abi,
        functionName: 'checkRefinanceRequest',
        data: encodeErrorResult({ abi: DIAMOND_ABI_VIEM as Abi, errorName, args }),
      });
    const cases: [FakeLoan['request'], string][] = [
      [undefined, 'noRequest'],
      [{ offerId: 9n, live: false }, 'requestEnded'],
      [{ offerId: 9n, live: true }, 'noMatch'],
      [{ offerId: 9n, live: true, check: refusal('RefinanceRequestTokenMoved', [1n, 9n]) }, 'requestBlocked'],
      [{ offerId: 9n, live: true, check: refusal('FunctionDoesNotExist') }, 'unread'],
      [{ offerId: 9n, live: true, check: new Error('timed out') }, 'unread'],
    ];
    for (const [request, reason] of cases) {
      // eslint-disable-next-line no-await-in-loop
      const r = await run(new Map([[1n, due(NOW + HOUR, { request })]]), { refinanceOn: [1n] });
      expect(r.sent[0].steps).toEqual([{ step: 'refinance', reason }]);
    }
    const failing = await run(new Map([[1n, due(NOW + HOUR)]]), { refinanceOn: [1n], failing: new Set(['getRefinanceRequest:1']) });
    expect(failing.sent[0].steps).toEqual([{ step: 'refinance', reason: 'unread' }]);
  });

  it('tells a pending extension, with its reason, once the repayment steps open', async () => {
    const loans = new Map([[1n, due(NOW + 2n * HOUR, { extend: true })]]);
    const { report, sent } = await run(loans);
    expect(report.sent).toBe(1);
    expect(sent[0]).toMatchObject({ loanId: 1n, stage: 'repaymentOpen', holder: HOLDER });
    expect(sent[0].steps).toEqual([{ step: 'extend', reason: 'unfunded' }]);
  });

  it('says nothing before the window and reads nothing past the plan for a loan with no plan', async () => {
    const loans = new Map([
      [1n, due(NOW + 6n * HOUR, { extend: true })],
      [2n, due(NOW + HOUR)],
    ]);
    const { report, sent, read } = await run(loans);
    expect(sent).toHaveLength(0);
    expect(report.planned).toBe(1);
    expect(read.filter((f) => f === 'getDueWindow')).toHaveLength(1);
    expect(read).not.toContain('getLoanDetails');
  });

  it('holds a repay-at-due plan until the due date, then names every step', async () => {
    const plan = { borrowing: 5n, repayAtDue: true };
    const before = await run(new Map([[1n, due(NOW + HOUR, plan)]]));
    expect(before.sent).toHaveLength(0);
    const after = await run(new Map([[1n, due(NOW - HOUR, { ...plan, request: { offerId: 9n, live: true } })]]), {
      refinanceOn: [1n],
      skips: [{ loanId: 1n, reason: 3, instruction: 3 }],
    });
    expect(after.sent[0].stage).toBe('due');
    expect(after.sent[0].steps).toEqual([
      { step: 'refinance', reason: 'noMatch' },
      { step: 'repay', reason: 'reserveShort' },
    ]);
  });

  it('says a step is not being run when its keeper pass is off, and reads no reason for it', async () => {
    const plan = { borrowing: 5n, repayAtDue: true, extend: true };
    const { sent, read } = await run(new Map([[1n, due(NOW - HOUR, plan)]]), {
      skips: [{ loanId: 1n, reason: 3, instruction: 3 }],
      running: { extend: false, repay: false },
    });
    expect(sent[0].steps).toEqual([
      { step: 'extend', reason: 'notRunning' },
      { step: 'repay', reason: 'notRunning' },
    ]);
    expect(read).not.toContain('previewExtension');
    expect(read).not.toContain('getAutoExtendEnabled');
    expect(read).not.toContain('previewPayments');
  });

  it('sends nothing once a step ran: the loan closed, or its token retired', async () => {
    const loans = new Map([
      [1n, due(NOW - HOUR, { extend: true, status: 1 })],
      [2n, due(NOW - HOUR, { extend: true, retired: true })],
    ]);
    const { sent } = await run(loans);
    expect(sent).toHaveLength(0);
  });

  it('sends each notice once, and again for a new due date', async () => {
    const store = memStore();
    const loans = new Map([[1n, due(NOW + HOUR, { extend: true })]]);
    await run(loans, { store });
    const again = await run(loans, { store });
    expect(again.sent).toHaveLength(0);
    expect(again.report.already).toBe(1);
    // An extension moved the due date; its next window is a new notice.
    const moved = new Map([[1n, due(NOW + 2n * HOUR + DAY, { extend: true })]]);
    const later = await run(moved, { store, now: NOW + DAY });
    expect(later.sent).toHaveLength(1);
  });

  it('keeps a notice no channel took for the next run', async () => {
    const store = memStore();
    const loans = new Map([[1n, due(NOW + HOUR, { extend: true })]]);
    const first = await run(loans, { store, outcome: { telegram: 'retry', push: 'off' } });
    expect(first.report.retry).toBe(1);
    expect(store.keys).toHaveLength(0);
    const second = await run(loans, { store });
    expect(second.sent).toHaveLength(1);
  });

  it.each([
    ['both channels are off', { telegram: 'off', push: 'off' }],
    ['the chat refuses it', { telegram: 'refused', push: 'off' }],
    ['the Push rail cannot send', { telegram: 'off', push: 'refused' }],
  ] as const)('does not record a notice as sent when %s, and sends it once a channel is back', async (_label, outcome) => {
    const store = memStore();
    const loans = new Map([[1n, due(NOW + HOUR, { extend: true })]]);
    const first = await run(loans, { store, outcome });
    expect([first.report.sent, first.report.retry, first.report.unreachable]).toEqual([0, 0, 1]);
    expect(store.keys).toHaveLength(0);
    const back = await run(loans, { store, outcome: { telegram: 'sent', push: 'retry' } });
    expect(back.report.sent).toBe(1);
    expect(store.keys).toHaveLength(1);
    // One channel took it: the other failing sends no second copy.
    const again = await run(loans, { store });
    expect(again.sent).toHaveLength(0);
    expect(again.report.already).toBe(1);
  });

  it('tells nothing and stamps nothing for a loan part of whose plan went unread, then tells it whole', async () => {
    const store = memStore();
    const loans = new Map([[1n, due(NOW - HOUR, { extend: true, borrowing: 5n, repayAtDue: true })]]);
    for (const failing of [new Set(['borrowingOf:1']), new Set(['getBorrowing:5']), new Set(['getAutoExtendBorrowerCaps:1'])]) {
      // eslint-disable-next-line no-await-in-loop
      const r = await run(loans, { store, failing, skips: [{ loanId: 1n, reason: 3, instruction: 3 }] });
      expect(r.sent).toHaveLength(0);
      expect(r.report.unread.length).toBeGreaterThan(0);
      expect(store.keys).toHaveLength(0);
    }
    const whole = await run(loans, { store, skips: [{ loanId: 1n, reason: 3, instruction: 3 }] });
    expect(whole.sent[0].steps.map((x) => x.step)).toEqual(['extend', 'repay']);
  });

  it('tells nothing for a loan whose refinance caps went unread, then tells it whole', async () => {
    const store = memStore();
    const loans = new Map([[1n, due(NOW + HOUR, { extend: true })]]);
    const r = await run(loans, { store, refinanceUnread: [1n] });
    expect(r.sent).toHaveLength(0);
    expect(store.keys).toHaveLength(0);
    const whole = await run(loans, { store, refinanceOn: [1n] });
    expect(whole.sent[0].steps.map((x) => x.step)).toEqual(['extend', 'refinance']);
  });

  it('moves where the capped walk starts, so notices that keep failing cannot hold the rest back', async () => {
    const n = MAX_NOTICES_PER_RUN + 10;
    const loans = new Map(Array.from({ length: n }, (_, i) => [BigInt(i + 1), due(NOW + HOUR, { extend: true })] as const));
    const store = memStore();
    const told = new Set<bigint>();
    // Every send asks to be tried again, so nothing is stamped; across the
    // minutes every loan is still reached.
    for (let m = 0n; m < BigInt(n) && told.size < n; m += 1n) {
      // eslint-disable-next-line no-await-in-loop
      const r = await run(loans, { store, now: NOW + m * 60n, outcome: { telegram: 'retry', push: 'off' } });
      expect(r.sent.length).toBe(MAX_NOTICES_PER_RUN);
      for (const x of r.sent) told.add(x.loanId);
    }
    expect(told.size).toBe(n);
    expect(store.keys).toHaveLength(0);
  });

  it('respects the holder opting out of due-date messages', async () => {
    const subs = new Map([
      [HOLDER.toLowerCase(), { wallet: HOLDER, notify_maturity_approaching: 0 } as unknown as UserThresholds],
    ]);
    const { sent, report } = await run(new Map([[1n, due(NOW + HOUR, { extend: true })]]), { subs });
    expect(sent).toHaveLength(0);
    expect(report.optedOut).toBe(1);
  });
});
