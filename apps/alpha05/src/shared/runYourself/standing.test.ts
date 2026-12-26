import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Abi, type Log } from 'viem';
import { RepayPeriodicFacetABI, SettlementLegFacetABI, StandingInstructionFacetABI, TreasuryParkFacetABI, VPFIDiscountFacetABI } from '@vaipakam/contracts/abis';
import { ASSET_ERC20, LOAN_STATUS_ACTIVE } from '../positions/model';
import {
  measureStanding,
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

const plan = (over: Partial<StandingPlan> = {}): StandingPlan => ({
  borrowingId: 3n,
  owner: ME,
  paymentAsset: PAY,
  collateralAsset: COLL,
  accountSkip: 0,
  topUpSet: true,
  payInterest: true,
  repayAtDue: true,
  paymentReserve: 30n,
  collateralReserve: 0n,
  payments: [],
  paymentSkips: [],
  topUps: [],
  topUpSkips: [],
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
    const topUps = [{ loanId: 7n, healthFactor: 1n, amount: 4n }];
    // No margin: the step is offered as soon as the plan would move something.
    expect(standingOffers(read({ chainNow: 0n, plan: plan({ topUps }) }), party)).toEqual([{ step: 'topUp' }]);
    // Never to the lender side, nor to a holder who does not own the borrowing.
    expect(standingOffers(read({ plan: plan({ topUps }) }), { ...party, borrowerHolder: OTHER })).toEqual([]);
    expect(standingOffers(read({ plan: plan({ topUps, owner: OTHER }) }), party)).toEqual([]);
    expect(standingOffers(read({ plan: plan({ topUps, topUpSet: false }) }), party)).toEqual([]);
  });

  it('shows a skip as its reason with no step, the account skip first', () => {
    const topUpSkips = [{ loanId: 7n, reason: 11, missing: 0n, instruction: 1 }];
    expect(standingOffers(read({ plan: plan({ topUpSkips }) }), party)).toEqual([{ step: 'topUpSkipped', reason: 11 }]);
    expect(standingOffers(read({ plan: plan({ topUpSkips, accountSkip: 7, topUps: [{ loanId: 7n, healthFactor: 1n, amount: 4n }] }) }), party)).toEqual([
      { step: 'topUpSkipped', reason: 7 },
    ]);
  });
});

describe('run it yourself part 2: the review', () => {
  const topUps = [{ loanId: 7n, healthFactor: 1n, amount: 4n }];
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
      eventLog(StandingInstructionFacetABI, 'CollateralTopUpRun', { loanId: 7n, amount: 4n }),
      eventLog(StandingInstructionFacetABI, 'StandingInstructionSkipped', { loanId: 8n, reason: 2 }),
    ];
    const legs = measureStanding(r, logs, DIAMOND, amount, copy);
    expect(legs.map((l) => l.status)).toEqual(['done', 'not-done']);
    expect(legs[0]!.label).toContain('"amount":"4"');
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
    expect(legs.map((l) => l.status)).toEqual(['done']);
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
    expect(measureStanding(r, [], DIAMOND, amount, copy)[0]!.status).toBe('not-done');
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

  it('states VPFI taken from the lender for their fee, and discloses it before signing', () => {
    const rental = { dueAt: 1n, dayFee: 10n, prepay: 50n, asset: PAY, daysLeft: 2n };
    const r: StandingReview = { identity: 'x', step: 'deduct', read: read({ rental }), dryRun: null, readAt: 1 };
    const logs = [
      eventLog(RepayPeriodicFacetABI, 'AutoDailyDeducted', { loanId: 7n, dayFeeDeducted: 10n }),
      eventLog(VPFIDiscountFacetABI, 'VPFIYieldFeeDiscountApplied', { loanId: 7n, lendingAsset: PAY, vpfiDeducted: 2n * 10n ** 18n }),
    ];
    const legs = measureStanding(r, logs, DIAMOND, amount, copy);
    expect(legs.map((l) => l.status)).toEqual(['done', 'done']);
    expect(legs[1]!.label).toContain('runYourself.legVpfiFee');
    expect(legs[1]!.label).toContain('"amount":"2"');
    expect(standingReceipt(r, amount, copy).consequences).toContain('runYourself.loseVpfiFee');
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
        topUps: [{ loanId: 7n, healthFactor: 1n, amount: 4n }],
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
