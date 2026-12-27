/**
 * #4537 A4 — a basket top-up surface states only what a receipt measured:
 * each parser reads its event from the Diamond's own logs, for the wallet
 * that acted, and says nothing when the receipt does not carry it.
 */
import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, encodeFunctionResult, toFunctionSelector, type AbiEvent, type Address, type Hex, type Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { CLOSE_OUT_ASK } from './closeOutPreview';
import {
  collateralFunded,
  collateralWithdrawn,
  readBasketTopUp,
  reserveLegSet,
  topUpCalls,
  topUpFund,
  topUpCleared,
  topUpLevelsSet,
  topUpRunMoved,
  topUpTarget,
} from './basketTopUpRead';
import { dryRunProof } from './offerPostCommitment';
import { RESERVE_COLLATERAL, reserveCommitment } from './vaultFundingCommitment';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as Address;
const OTHER = '0x00000000000000000000000000000000000000e2' as Address;
const ME = '0x0000000000000000000000000000000000000a11' as Address;
const YOU = '0x0000000000000000000000000000000000000b22' as Address;
const WETH = '0x0000000000000000000000000000000000000c33' as Address;

function eventDef(name: string): AbiEvent {
  const def = (DIAMOND_ABI_VIEM as readonly { type: string; name?: string }[]).find(
    (e) => e.type === 'event' && e.name === name,
  );
  if (!def) throw new Error(`no event ${name} in the Diamond ABI`);
  return def as AbiEvent;
}

function logOf(name: string, args: Record<string, unknown>, address: Address = DIAMOND): Log {
  const def = eventDef(name);
  const topics = encodeEventTopics({ abi: [def], eventName: name, args } as never) as Hex[];
  const data = encodeAbiParameters(
    def.inputs.filter((i) => !i.indexed),
    def.inputs.filter((i) => !i.indexed).map((i) => args[i.name as string]),
  );
  return {
    address,
    topics: topics as [Hex, ...Hex[]],
    data,
    blockHash: null,
    blockNumber: null,
    logIndex: null,
    transactionHash: null,
    transactionIndex: null,
    removed: false,
  } as Log;
}

const HEX = '0x0000000000000000000000000000000000000d44' as Address;
/** The step a receipt is read for: my borrowing 7, named; loan 42. */
const STEP = { diamond: DIAMOND, owner: ME, borrowingId: 7n, loanId: 42n };
/** The same loan when the review found it in no borrowing. */
const OPENS = { ...STEP, borrowingId: 0n };

const moved = (name: string, over: Record<string, unknown> = {}, address?: Address) =>
  logOf(name, { borrowingId: 7n, holder: ME, kind: 1, asset: WETH, amount: 5n, reserved: 20n, ...over }, address);
const joined = (borrowingId: bigint, loanId: bigint) => logOf('BorrowingLoanAdded', { borrowingId, loanId });
const legSet = (over: Record<string, unknown> = {}) => logOf('ReserveLegSet', { borrowingId: 7n, owner: ME, by: ME, asset: WETH, settingsVersion: 3n, ...over });
const levels = (over: Record<string, unknown> = {}) =>
  logOf('StandingInstructionsSet', {
    borrowingId: 7n,
    owner: ME,
    setBy: ME,
    topUpTriggerHf: 12n,
    topUpTargetHf: 15n,
    payInterest: false,
    repayAtDue: false,
    repayLeadSeconds: 0n,
    settingsVersion: 4n,
    ...over,
  });
const cleared = (over: Record<string, unknown> = {}) => logOf('StandingInstructionsCleared', { borrowingId: 7n, owner: ME, by: ME, settingsVersion: 5n, ...over });

describe.each([
  ['collateralFunded', 'BorrowingReserveFunded', collateralFunded],
  ['collateralWithdrawn', 'BorrowingReserveWithdrawn', collateralWithdrawn],
] as const)('%s', (_n, event, read) => {
  const mine = { borrowingId: 7n, asset: WETH, amount: 5n, reserved: 20n };
  it('reads the measured amount and the reserve after it', () => {
    expect(read([moved(event)], STEP, WETH)).toEqual(mine);
  });
  it('ignores the payment reserve, another holder, another asset and another contract', () => {
    expect(read([moved(event, { kind: 0 })], STEP, WETH)).toBeNull();
    expect(read([moved(event, { holder: YOU })], STEP, WETH)).toBeNull();
    expect(read([moved(event, { asset: HEX })], STEP, WETH)).toBeNull();
    expect(read([moved(event, {}, OTHER)], STEP, WETH)).toBeNull();
  });
  it('takes only its own borrowing from a transaction that moved two, whichever came first', () => {
    const other = moved(event, { borrowingId: 6n, asset: HEX, reserved: 900n });
    expect(read([other, moved(event)], STEP, WETH)).toEqual(mine);
    expect(read([moved(event, { borrowingId: 6n }), moved(event)], STEP, WETH)).toEqual(mine);
    expect(read([other], STEP, WETH)).toBeNull();
  });
  it('says nothing when two records match', () => {
    expect(read([moved(event), moved(event, { amount: 6n })], STEP, WETH)).toBeNull();
  });
});

describe('a step that opened the borrowing', () => {
  it('finds it by the loan the transaction added', () => {
    const logs = [joined(6n, 41n), moved('BorrowingReserveFunded', { borrowingId: 6n }), joined(7n, 42n), moved('BorrowingReserveFunded')];
    expect(collateralFunded(logs, OPENS, WETH)?.borrowingId).toBe(7n);
    expect(reserveLegSet([joined(7n, 42n), legSet({ borrowingId: 6n }), legSet()], OPENS)).toEqual({ borrowingId: 7n, asset: WETH });
  });
  it('says nothing when the transaction added the loan nowhere, or to two', () => {
    expect(collateralFunded([moved('BorrowingReserveFunded')], OPENS, WETH)).toBeNull();
    expect(collateralFunded([joined(6n, 42n), joined(7n, 42n), moved('BorrowingReserveFunded')], OPENS, WETH)).toBeNull();
  });
});

describe('reserveLegSet, topUpLevelsSet and topUpCleared', () => {
  it('read their own borrowing for the owner that acted', () => {
    expect(reserveLegSet([legSet({ borrowingId: 6n, asset: HEX }), legSet()], STEP)).toEqual({ borrowingId: 7n, asset: WETH });
    expect(topUpLevelsSet([levels({ borrowingId: 6n, topUpTriggerHf: 1n }), levels()], STEP)).toEqual({ borrowingId: 7n, trigger: 12n, target: 15n });
    expect(topUpCleared([cleared({ borrowingId: 6n }), cleared()], STEP)).toBe(true);
  });
  it('say nothing for another owner, borrowing or contract, or an empty receipt', () => {
    const you = { ...STEP, owner: YOU };
    const elsewhere = { ...STEP, borrowingId: 8n };
    const other = { ...STEP, diamond: OTHER };
    for (const step of [you, elsewhere, other]) {
      expect(reserveLegSet([legSet()], step)).toBeNull();
      expect(topUpLevelsSet([levels()], step)).toBeNull();
      expect(topUpCleared([cleared()], step)).toBe(false);
    }
    expect(reserveLegSet([], STEP)).toBeNull();
  });
});

describe('topUpTarget and topUpCalls', () => {
  const PROOF = dryRunProof({ nonce: 1n, deadline: 2n });
  it('sends exactly the reserve funding that is signed: the leg, the amount, the borrowing and the kind, then the proof', () => {
    const fund = topUpFund(7n, 42n, WETH, 5n);
    expect(fund).toEqual({ asset: WETH, amount: 5n, borrowingId: 7n, loanId: 0n, kind: RESERVE_COLLATERAL });
    const call = topUpCalls.fund(fund, PROOF);
    expect(call.args).toEqual([7n, 0n, RESERVE_COLLATERAL, 5n, PROOF]);
    expect(reserveCommitment(fund, { nonce: 1n, deadline: 2n }).message).toMatchObject({
      setAsideAsset: WETH, setAsideAmount: 5n, borrowingId: 7n, loanId: 0n, reserveKind: RESERVE_COLLATERAL,
    });
    // The arguments encode against the compiled Diamond's own signature.
    expect(() => encodeFunctionData({ abi: DIAMOND_ABI_VIEM, functionName: call.functionName, args: call.args } as never)).not.toThrow();
  });
  it('names the borrowing that was reviewed, and the loan alone when it counts in none', () => {
    expect(topUpTarget(7n, 42n)).toEqual([7n, 0n]);
    expect(topUpTarget(0n, 42n)).toEqual([0n, 42n]);
    expect(topUpTarget(7n, 0n)).toEqual([7n, 0n]);
  });
  it('builds every step that may open a borrowing with exactly one identifier', () => {
    const calls = [
      topUpCalls.setReserveLeg(7n, 42n, WETH).args,
      topUpCalls.fund(topUpFund(7n, 42n, WETH, 5n), PROOF).args,
      topUpCalls.arm(7n, 42n, { any: 1 }).args,
    ];
    for (const a of calls) expect([a[0], a[1]]).toEqual([7n, 0n]);
    expect(topUpCalls.fund(topUpFund(0n, 42n, WETH, 5n), PROOF).args.slice(0, 2)).toEqual([0n, 42n]);
    expect(topUpCalls.arm(7n, 42n, 'x').functionName).toBe('setStandingInstructions');
  });
});

describe('topUpRunMoved', () => {
  const base = { loanId: 42n, borrowingId: 7n, holder: ME, amount: 5n, hfBefore: 1n, hfAfter: 2n, reserveLeft: 0n, caller: YOU, hfAfterRead: true, onePriceSource: false };
  it('reads a single-asset run and a basket leg run by the one rule', () => {
    expect(topUpRunMoved('CollateralTopUpRun', { ...base, newCollateralAmount: 9n })).toEqual({ loanId: 42n, borrowingId: 7n, asset: null, amount: 5n });
    expect(topUpRunMoved('BasketLegTopUpRun', { ...base, asset: WETH, legIndex: 1n, newLegAmount: 9n })).toEqual({
      loanId: 42n,
      borrowingId: 7n,
      asset: WETH,
      amount: 5n,
    });
  });
  it('is null for any other event', () => {
    expect(topUpRunMoved('StandingInstructionSkipped', base)).toBeNull();
  });
});

describe('readBasketTopUp', () => {
  const TOP_UP_VIEW = toFunctionSelector('previewCollateralTopUp(uint256)');
  const LOAN = 42n;
  type Plan = {
    items?: readonly { loanId: bigint; healthFactor: bigint; amount: bigint }[];
    skips?: readonly { loanId: bigint; reason: number; missing: bigint; instruction: number }[];
    refused?: boolean;
  };
  /** `plan` is what the top-up plan answers when asked as a close-out. */
  function ctx(plan: Plan, view: Record<string, unknown> = {}) {
    const asked: unknown[] = [];
    const answers: Record<string, unknown> = {
      getLoanCollateral: [1, [{ asset: WETH, amount: 10n }]],
      borrowingOf: 7n,
      getStandingInstructionConfig: { triggerMinHf: 1n, triggerMaxHf: 2n, targetMaxHf: 3n, minMarginHf: 0n },
      liquidityAnswer: [0, '0x0000000000000000000000000000000000000000'],
      getBorrowingReserve: {
        owner: ME,
        collateralAsset: WETH,
        collateralReserve: 5n,
        instructions: { topUpTriggerHf: 1n, topUpTargetHf: 2n },
        accountSkipNow: 0,
        ...view,
      },
      getBorrowingLoans: [LOAN],
    };
    const client = {
      getBlockNumber: async () => 100n,
      readContract: async ({ functionName }: { functionName: string }) => answers[functionName],
      simulateContract: async (call: { functionName: string; args: unknown; blockNumber?: bigint }) => {
        asked.push({ functionName: call.functionName, args: call.args, blockNumber: call.blockNumber });
        if (plan.refused) return { result: [{ ok: false, view_: TOP_UP_VIEW, data: '0x' }] };
        const data = encodeFunctionResult({
          abi: DIAMOND_ABI_VIEM,
          functionName: 'previewCollateralTopUp',
          result: [(plan.items ?? []).map((i) => ({ onePriceSource: false, ...i })), plan.skips ?? []],
        } as never);
        return { result: [{ ok: true, view_: TOP_UP_VIEW, data }] };
      },
    };
    return { client: client as never, diamond: DIAMOND, asked };
  }
  const subject = { loanId: LOAN, wallet: ME, holdsBorrowerPosition: true, active: true, lendingAsset: OTHER };
  it("states the plan's skip reason for this loan's top-up", async () => {
    const r = await readBasketTopUp(
      ctx({ skips: [{ loanId: LOAN, reason: 5, missing: 0n, instruction: 1 }, { loanId: 9n, reason: 2, missing: 0n, instruction: 1 }] }),
      subject,
    );
    expect(r?.topUpNow).toBeNull();
    expect(r?.topUpSkipNow).toEqual({ reason: 5, missing: 0n });
  });
  it('names no skip for a held account: a top-up from the reserve goes on', async () => {
    const r = await readBasketTopUp(ctx({}, { accountSkipNow: 7 }), subject);
    expect(r?.topUpSkipNow).toBeNull();
  });
  it('names no skip when a run would move collateral, or when the plan names none', async () => {
    const due = await readBasketTopUp(ctx({ items: [{ loanId: LOAN, healthFactor: 1n, amount: 3n }] }), subject);
    expect(due?.topUpNow).toEqual({ healthFactor: 1n, amount: 3n });
    expect(due?.topUpSkipNow).toBeNull();
    const none = await readBasketTopUp(ctx({}), subject);
    expect(none?.topUpSkipNow).toBeNull();
  });
  it('asks the plan as a close-out, for the borrowing, at the block of the other reads', async () => {
    const c = ctx({});
    await readBasketTopUp(c, subject);
    expect(c.asked).toEqual([{ functionName: 'previewAsCloseOut', args: [[{ id: 7n, kind: CLOSE_OUT_ASK.TopUpPlan }]], blockNumber: 100n }]);
  });
  it('asks no plan when no top-up is set, and throws when the plan cannot be read', async () => {
    const off = ctx({ refused: true }, { instructions: { topUpTriggerHf: 0n, topUpTargetHf: 0n } });
    expect((await readBasketTopUp(off, subject))?.topUpNow).toBeNull();
    expect(off.asked).toEqual([]);
    await expect(readBasketTopUp(ctx({ refused: true }), subject)).rejects.toThrow('could not be read');
  });
});
