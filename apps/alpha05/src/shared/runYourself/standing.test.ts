import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, encodeFunctionResult, toFunctionSelector, type Abi, type AbiFunction, type Log, type PublicClient } from 'viem';
import { RepayPeriodicFacetABI, SettlementLegFacetABI, StandingInstructionFacetABI, StandingInstructionPlanFacetABI, TreasuryParkFacetABI } from '@vaipakam/contracts/abis';
import { ASSET_ERC20, LOAN_STATUS_ACTIVE } from '../positions/model';
import {
  measureStanding,
  readStanding,
  paymentsDueAt,
  reserveFacts,
  skipText,
  rentalDay,
  standingBlockers,
  standingChanged,
  standingOffers,
  standingReceipt,
  stillDue,
  type StandingPlan,
  type StandingRead,
  type StandingReview,
  type TopUpItem,
  type WalkSkip,
} from './standing';
import { overdueAt } from './steps';

type Hex = `0x${string}`;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const ME = '0x00000000000000000000000000000000000000aa' as Hex;
const OTHER = '0x00000000000000000000000000000000000000bb' as Hex;
const PAY = '0x0000000000000000000000000000000000000001' as Hex;
const COLL = '0x0000000000000000000000000000000000000002' as Hex;
const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;
const amount = (_a: Hex, v: bigint) => `${v}`;

const plan = ({ topUps = [], topUpSkips = [], ...over }: Partial<StandingPlan> & { topUps?: readonly TopUpItem[]; topUpSkips?: readonly WalkSkip[] } = {}): StandingPlan => ({
  borrowingId: 3n,
  owner: ME,
  paymentAsset: PAY,
  collateralAsset: COLL,
  topUpSet: true,
  payInterest: true,
  repayAtDue: true,
  paymentReserve: 30n,
  collateralReserve: 0n,
  payments: [],
  paymentSkips: [],
  topUp: { items: topUps, skips: topUpSkips },
  ...over,
});
const read = (over: Partial<StandingRead> = {}): StandingRead => ({ loanId: 7n, chainNow: 100_000n, plan: plan(), rental: null, ...over });
const party = { account: ME, party: true, borrowerHolder: ME };

describe('run it yourself part 2: the rental day', () => {
  const base = { id: 7n, assetType: 1, status: LOAN_STATUS_ACTIVE, startTime: 1_000n, durationDays: 5n, principal: 10n, prepayAmount: 50n, prepayAsset: PAY, lastDeductTime: 1_000n };
  it('is due a day after the last deduction, with the days left', () => {
    expect(rentalDay(base)).toEqual({ dueAt: 1_000n + 86_400n, dayFee: 10n, prepay: 50n, asset: PAY, daysLeft: 5n });
  });
  it('is none for an ERC-20 loan, a closed loan, or every day already taken', () => {
    expect(rentalDay({ ...base, assetType: ASSET_ERC20 })).toBeNull();
    expect(rentalDay({ ...base, status: 99 })).toBeNull();
    expect(rentalDay({ ...base, lastDeductTime: 1_000n + 5n * 86_400n })).toBeNull();
  });
});

describe('run it yourself part 2: what is offered', () => {
  const dueAt = 1_000n;
  const late = overdueAt('payments', dueAt);
  const payments = [{ loanId: 7n, kind: 2, fellDueAt: dueAt, amount: 5n }];

  it('offers the payment walk to a party once it is overdue, and not a moment before', () => {
    expect(standingOffers(read({ chainNow: late, plan: plan({ payments }) }), party)).toEqual([{ step: 'payments', dueAt }]);
    expect(standingOffers(read({ chainNow: late - 1n, plan: plan({ payments }) }), party)).toEqual([]);
    expect(standingOffers(read({ chainNow: late, plan: plan({ payments }) }), { ...party, party: false })).toEqual([]);
  });

  it('reads the earliest payment of this loan only', () => {
    const r = read({ plan: plan({ payments: [{ loanId: 8n, kind: 2, fellDueAt: 1n, amount: 1n }, ...payments, { loanId: 7n, kind: 3, fellDueAt: 900n, amount: 1n }] }) });
    expect(paymentsDueAt(r)).toBe(900n);
  });

  it('offers a rental day only while the prepaid amount covers it', () => {
    const rental = { dueAt, dayFee: 10n, prepay: 10n, asset: PAY, daysLeft: 2n };
    const at = overdueAt('deduct', dueAt);
    expect(standingOffers(read({ chainNow: at, rental }), party)).toEqual([{ step: 'deduct', dueAt }]);
    expect(standingOffers(read({ chainNow: at, rental: { ...rental, prepay: 9n } }), party)).toEqual([]);
  });

  it('offers the top-up at once, only to the borrower holder who owns the borrowing', () => {
    const topUps = [{ loanId: 7n, healthFactor: 1n, amount: 4n, onePriceSource: false }];
    // No margin: the step is offered as soon as the plan would move something.
    expect(standingOffers(read({ chainNow: 0n, plan: plan({ topUps }) }), party)).toEqual([{ step: 'topUp' }]);
    // Never to the lender side, nor to a holder who does not own the borrowing.
    expect(standingOffers(read({ plan: plan({ topUps }) }), { ...party, borrowerHolder: OTHER })).toEqual([]);
    expect(standingOffers(read({ plan: plan({ topUps, owner: OTHER }) }), party)).toEqual([]);
    expect(standingOffers(read({ plan: plan({ topUps, topUpSet: false }) }), party)).toEqual([]);
  });

  it('shows a skip as its reason with no step; a top-up the plan would make is offered', () => {
    const topUpSkips = [{ loanId: 7n, reason: 11, missing: 0n, instruction: 1 }];
    expect(standingOffers(read({ plan: plan({ topUpSkips }) }), party)).toEqual([{ step: 'topUpSkipped', reason: 11 }]);
    // A locked account's top-up still runs: only the plan's own lists decide.
    expect(standingOffers(read({ plan: plan({ topUps: [{ loanId: 7n, healthFactor: 1n, amount: 4n, onePriceSource: false }] }) }), party)).toEqual([{ step: 'topUp' }]);
  });
});

describe('run it yourself part 2: a top-up plan the protocol would not give', () => {
  const unread = read({ plan: plan({ topUp: 'unread' }) });
  it('is said to be unread, with no step, and never as nothing due', () => {
    expect(standingOffers(unread, party)).toEqual([{ step: 'topUpUnread' }]);
    // Not the lender side's instruction, so not said there.
    expect(standingOffers(unread, { ...party, borrowerHolder: OTHER })).toEqual([]);
    const f = reserveFacts(plan({ topUp: 'unread' }));
    expect(f.topUpsNow).toBe('unread');
    expect(f.topUpSkips).toEqual([]);
  });
  it('sends nothing, and says why', () => {
    const r: StandingReview = { identity: '1:0xaa', step: 'topUp', read: unread, dryRun: null, readAt: 1 };
    expect(stillDue('topUp', unread)).toBe(false);
    expect(standingBlockers(r, copy)).toEqual(['runYourself.topUpUnread']);
    expect(standingChanged(r, r, copy)).toBe('runYourself.topUpUnread');
  });
});

describe('run it yourself part 2: the read', () => {
  const planAbi = StandingInstructionPlanFacetABI as Abi;
  const item = { loanId: 7n, healthFactor: 1n, amount: 4n, onePriceSource: true };
  /** A chain that answers the reserve view encoded by the compiled ABI, and
   *  the top-up plan as the close-out preview gives it. */
  function chain(triggerHf: bigint, ok: boolean) {
    const asks: unknown[] = [];
    const view = planAbi.find((e) => e.type === 'function' && e.name === 'getBorrowingReserve') as unknown as { outputs: { components: Comp[] }[] };
    type Comp = { name: string; type: string; components?: Comp[] };
    const zero = (c: Comp): unknown => {
      if (c.type.endsWith(']')) return [];
      if (c.type === 'tuple') return Object.fromEntries(c.components!.map((x) => [x.name, zero(x)]));
      return c.type === 'bool' ? false : c.type === 'address' ? PAY : /^u?int(8|16|32|48)?$/.test(c.type) && c.type !== 'uint' ? 0 : 0n;
    };
    const reserve = zero({ name: '', type: 'tuple', components: view.outputs[0]!.components }) as Record<string, unknown>;
    reserve.owner = ME;
    (reserve.instructions as Record<string, unknown>).topUpTriggerHf = triggerHf;
    const fn = planAbi.find((e) => e.type === 'function' && e.name === 'previewCollateralTopUp') as AbiFunction;
    const client = {
      getBlockNumber: async () => 9n,
      getBlock: async () => ({ timestamp: 5n }),
      readContract: async (q: { functionName: string }) =>
        ({ getLoanDetails: { assetType: ASSET_ERC20, status: LOAN_STATUS_ACTIVE }, borrowingOf: 3n, getBorrowingReserve: reserve })[q.functionName],
      simulateContract: async (q: { args: unknown; blockNumber: bigint }) => {
        asks.push([q.args, q.blockNumber]);
        const data = ok ? encodeFunctionResult({ abi: planAbi, functionName: 'previewCollateralTopUp', result: [[item], []] } as never) : '0x';
        return { result: [{ ok, view_: toFunctionSelector(fn), data }] };
      },
    } as unknown as PublicClient;
    return { client, asks };
  }
  it('asks the top-up plan by the borrowing, at the same block', async () => {
    const c = chain(1n, true);
    const r = await readStanding(c.client, DIAMOND, 7n);
    expect(r.plan!.topUp).toEqual({ items: [item], skips: [] });
    expect(c.asks).toEqual([[[[{ id: 3n, kind: 8 }]], 9n]]);
  });
  it('asks nothing while no top-up is set, and keeps a refused plan as unread', async () => {
    const off = chain(0n, true);
    expect((await readStanding(off.client, DIAMOND, 7n)).plan!.topUp).toEqual({ items: [], skips: [] });
    expect(off.asks).toEqual([]);
    expect((await readStanding(chain(1n, false).client, DIAMOND, 7n)).plan!.topUp).toBe('unread');
  });
});

describe('run it yourself part 2: the review', () => {
  const topUps = [{ loanId: 7n, healthFactor: 1n, amount: 4n, onePriceSource: false }];
  const review = (r: StandingRead, dryRun: StandingReview['dryRun'] = null): StandingReview => ({ identity: '1:0xaa', step: 'topUp', read: r, dryRun, readAt: 1 });

  it('says when the step is no longer due, and sends nothing', () => {
    expect(stillDue('topUp', read({ plan: plan({ topUps }) }))).toBe(true);
    expect(stillDue('topUp', read())).toBe(false);
    expect(standingBlockers(review(read()), copy)).toEqual(['runYourself.noLongerDue']);
    expect(standingChanged(review(read({ plan: plan({ topUps }) })), review(read()), copy)).toBe('runYourself.noLongerDue');
  });

  it('says when what the step moves changed, and blocks on an unread or refused dry run', () => {
    const a = review(read({ plan: plan({ topUps }) }));
    const b = review(read({ plan: plan({ topUps: [{ ...topUps[0]!, amount: 5n }] }) }));
    // The amount follows the price; another loan in the plan is another step.
    expect(standingChanged(a, b, copy)).toBeNull();
    expect(standingChanged(a, review(read({ plan: plan({ topUps: [...topUps, { ...topUps[0]!, loanId: 8n }] }) })), copy)).toBe('runYourself.planChanged');
    expect(standingChanged(a, a, copy)).toBeNull();
    // The same amount of another token, or of another borrower's, is another step.
    const other = '0x00000000000000000000000000000000000000ee' as Hex;
    for (const over of [{ collateralAsset: other }, { owner: other }]) expect(standingChanged(a, review(read({ plan: plan({ topUps, ...over }) })), copy)).toBe('runYourself.planChanged');
    expect(standingBlockers(review(read({ plan: plan({ topUps }) }), 'unread'), copy)).toEqual(['runYourself.dryRunUnread']);
    expect(standingBlockers(review(read({ plan: plan({ topUps }) })), copy)).toEqual([]);
  });
});

function eventLog(abiIn: unknown, name: string, values: Record<string, unknown>): Log {
  const abi = abiIn as Abi;
  const event = abi.find((e) => e.type === 'event' && e.name === name) as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
  const args: Record<string, unknown> = Object.fromEntries(
    event.inputs.map((i) => [i.name, i.type === 'bool' ? false : i.type === 'address' ? ME : i.type === 'bytes' ? '0x' : i.type.startsWith('uint8') ? 0 : 0n]),
  );
  Object.assign(args, values);
  const topics = encodeEventTopics({ abi, eventName: name, args } as never);
  const plain = event.inputs.filter((i) => !i.indexed);
  return { address: DIAMOND, topics, data: encodeAbiParameters(plain, plain.map((i) => args[i.name])) } as unknown as Log;
}

describe('run it yourself part 2: what the step did', () => {
  it('states each top-up and skip from the record, on every loan', () => {
    const r: StandingReview = { identity: 'x', step: 'topUp', read: read({ plan: plan() }), dryRun: null, readAt: 1 };
    const logs = [
      eventLog(StandingInstructionFacetABI, 'CollateralTopUpRun', { loanId: 7n, amount: 4n, hfAfter: 15n * 10n ** 17n, hfAfterRead: true }),
      eventLog(StandingInstructionFacetABI, 'StandingInstructionSkipped', { loanId: 8n, reason: 2 }),
    ];
    const legs = measureStanding(r, logs, DIAMOND, amount, copy);
    expect(legs.map((l) => l.status)).toEqual(['done', 'done', 'not-done']);
    expect(legs[0]!.label).toContain('"amount":"4"');
    expect(legs[1]!.label).toBe('runYourself.legTopUpHealth{"id":"7","hf":"1.50"}');
  });

  it('takes the health after a top-up from the event’s own word: a zero read is stated, an unread one is unknown', () => {
    const r: StandingReview = { identity: 'x', step: 'topUp', read: read({ plan: plan() }), dryRun: null, readAt: 1 };
    const of = (values: Record<string, unknown>) => measureStanding(r, [eventLog(StandingInstructionFacetABI, 'CollateralTopUpRun', { loanId: 7n, amount: 4n, ...values })], DIAMOND, amount, copy);
    expect(of({ hfAfter: 0n, hfAfterRead: true })[1]).toEqual({ status: 'done', label: 'runYourself.legTopUpHealth{"id":"7","hf":"0.00"}' });
    expect(of({ hfAfter: 0n, hfAfterRead: false })[1]).toMatchObject({ status: 'unknown', reason: 'runYourself.topUpHealthUnread' });
    expect(of({ hfAfterRead: true })).toHaveLength(2);
    expect(of({ hfAfterRead: true, onePriceSource: true })[2]!.label).toContain('runYourself.legOnePriceSource');
  });

  it('names the skip for a price that rests on one source, and states it on a top-up review', () => {
    expect(skipText(16, copy)).toBe('runYourself.skipOnePriceSource');
    const item = { loanId: 7n, healthFactor: 1n, amount: 4n, onePriceSource: true };
    const rows = (one: boolean) =>
      standingReceipt({ identity: 'x', step: 'topUp', read: read({ plan: plan({ topUps: [{ ...item, onePriceSource: one }] }) }), dryRun: null, readAt: 1 }, amount, copy).rows.map((x) => x.label);
    expect(rows(true)).toContain('runYourself.rowPriceSource');
    expect(rows(false)).not.toContain('runYourself.rowPriceSource');
  });

  it('states a basket leg top-up in the leg asset the event names, never the plan asset', () => {
    const LEG = '0x0000000000000000000000000000000000000003' as Hex;
    const r: StandingReview = { identity: 'x', step: 'topUp', read: read({ plan: plan() }), dryRun: null, readAt: 1 };
    const seen: Hex[] = [];
    const byAsset = (a: Hex, v: bigint) => {
      seen.push(a);
      return `${v}`;
    };
    const logs = [eventLog(StandingInstructionFacetABI, 'BasketLegTopUpRun', { loanId: 7n, asset: LEG, amount: 9n })];
    const legs = measureStanding(r, logs, DIAMOND, byAsset, copy);
    expect(legs.map((l) => l.status)).toEqual(['done', 'unknown']);
    expect(legs[0]!.label).toContain('"amount":"9"');
    expect(seen).toEqual([LEG]);
  });

  it('states a single-asset top-up whose token it cannot read without an amount', () => {
    const r: StandingReview = { identity: 'x', step: 'topUp', read: read({ plan: null }), dryRun: null, readAt: 1 };
    const legs = measureStanding(r, [eventLog(StandingInstructionFacetABI, 'CollateralTopUpRun', { loanId: 7n, amount: 4n })], DIAMOND, amount, copy);
    expect(legs[0]!.label).toContain('runYourself.legTopUpAssetUnread');
  });

  it('reads the rent taken, and says when nothing ran', () => {
    const rental = { dueAt: 1n, dayFee: 10n, prepay: 50n, asset: PAY, daysLeft: 2n };
    const r: StandingReview = { identity: 'x', step: 'deduct', read: read({ rental }), dryRun: null, readAt: 1 };
    const legs = measureStanding(r, [eventLog(RepayPeriodicFacetABI, 'AutoDailyDeducted', { loanId: 7n, dayFeeDeducted: 10n })], DIAMOND, amount, copy);
    expect(legs).toEqual([{ status: 'done', label: expect.stringContaining('"amount":"10"') }]);
    expect(measureStanding(r, [], DIAMOND, amount, copy)[0]!.status).toBe('unknown');
  });
});

describe('run it yourself part 2: refused legs and the last rental day', () => {
  it('states a refused lender leg and treasury share as waiting, not delivered', () => {
    const r: StandingReview = { identity: 'x', step: 'payments', read: read({ plan: plan() }), dryRun: null, readAt: 1 };
    const logs = [
      eventLog(StandingInstructionFacetABI, 'DueRepaymentRun', { loanId: 7n, amount: 9n }),
      eventLog(SettlementLegFacetABI, 'SettlementLegParked', { loanId: 7n, asset: PAY, amount: 8n }),
      eventLog(TreasuryParkFacetABI, 'TreasuryShareParked', { asset: PAY, amount: 1n }),
    ];
    const legs = measureStanding(r, logs, DIAMOND, amount, copy);
    expect(legs.map((l) => l.status)).toEqual(['done', 'not-done', 'not-done']);
    expect(legs[1]!.label).toContain('runYourself.legLenderParked');
    expect(legs[2]!.label).toContain('runYourself.legTreasuryParked');
  });

  it('says the last day closes the rental, and names the buffer', () => {
    const rental = { dueAt: 1n, dayFee: 10n, prepay: 15n, asset: PAY, daysLeft: 1n };
    const r: StandingReview = { identity: 'x', step: 'deduct', read: read({ rental }), dryRun: null, readAt: 1 };
    const receipt = standingReceipt(r, amount, copy);
    expect(receipt.title).toContain('runYourself.titleDeductFinal');
    expect(receipt.consequences).toContain('runYourself.loseDeductFinal');
    expect(receipt.rows.map((x) => x.label)).toContain('runYourself.rowBufferLeft');
    const mid = standingReceipt({ ...r, read: read({ rental: { ...rental, daysLeft: 2n } }) }, amount, copy);
    expect(mid.consequences).not.toContain('runYourself.loseDeductFinal');
  });
});

describe('#4582: what a reserve is short of', () => {
  it('states the shortfall the protocol gives for a repayment, and the plain reason otherwise', () => {
    expect(skipText(3, copy, '12')).toBe('runYourself.skipReserveShortBy{"amount":"12"}');
    expect(skipText(3, copy, null)).toBe('runYourself.skipReserveShort');
    expect(skipText(2, copy, '12')).toBe('runYourself.skipReserveEmpty');
  });

  it('names the shortfall a recorded skip carries', () => {
    const r: StandingReview = { identity: 'x', step: 'payments', read: read({ plan: plan() }), dryRun: null, readAt: 1 };
    const logs = [eventLog(StandingInstructionFacetABI, 'StandingInstructionSkipped', { loanId: 7n, instruction: 3, reason: 3, missing: 12n, caller: ME })];
    const legs = measureStanding(r, logs, DIAMOND, amount, copy);
    expect(legs[0]!.status).toBe('not-done');
    expect((legs[0] as { reason: string }).reason).toBe('runYourself.skipReserveShortBy{"amount":"12"}');
  });

  it('sums what the walks move now and lists every skip with its reason, with a figure only where the protocol gives one', () => {
    const f = reserveFacts(
      plan({
        payments: [
          { loanId: 7n, kind: 2, fellDueAt: 1n, amount: 5n },
          { loanId: 8n, kind: 2, fellDueAt: 2n, amount: 6n },
        ],
        paymentSkips: [
          { loanId: 9n, reason: 3, missing: 40n, instruction: 3 },
          { loanId: 10n, reason: 2, missing: 0n, instruction: 2 },
          { loanId: 11n, reason: 6, missing: 0n, instruction: 2 },
        ],
        topUps: [{ loanId: 7n, healthFactor: 1n, amount: 4n, onePriceSource: false }],
        topUpSkips: [{ loanId: 12n, reason: 2, missing: 0n, instruction: 1 }],
      }),
    );
    expect(f.paymentsNow).toBe(11n);
    expect(f.topUpsNow).toBe(4n);
    expect(f.paymentSkips).toEqual([
      { loanId: 9n, kind: 3, reason: 3, missing: 40n },
      { loanId: 10n, kind: 2, reason: 2, missing: null },
      { loanId: 11n, kind: 2, reason: 6, missing: null },
    ]);
    expect(f.topUpSkips).toEqual([{ loanId: 12n, reason: 2 }]);
    expect(f.paymentReserve).toBe(30n);
  });
});
