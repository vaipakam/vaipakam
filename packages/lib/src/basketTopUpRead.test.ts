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

const funded = (holder: Address, kind: number, address?: Address) =>
  logOf(
    'BorrowingReserveFunded',
    { borrowingId: 7n, holder, kind, asset: WETH, amount: 5n * 10n ** 17n, reserved: 2n * 10n ** 18n },
    address,
  );

describe('collateralFunded', () => {
  it('reads the measured amount and the reserve after it, for the holder that acted', () => {
    expect(collateralFunded([funded(ME, 1)], DIAMOND, ME)).toEqual({
      borrowingId: 7n,
      asset: WETH,
      amount: 5n * 10n ** 17n,
      reserved: 2n * 10n ** 18n,
    });
  });
  it('ignores the payment reserve, another holder and another contract', () => {
    expect(collateralFunded([funded(ME, 0)], DIAMOND, ME)).toBeNull();
    expect(collateralFunded([funded(YOU, 1)], DIAMOND, ME)).toBeNull();
    expect(collateralFunded([funded(ME, 1, OTHER)], DIAMOND, ME)).toBeNull();
  });
});

describe('reserveLegSet', () => {
  it('reads the asset the owner named', () => {
    const log = logOf('ReserveLegSet', { borrowingId: 7n, owner: ME, by: ME, asset: WETH, settingsVersion: 3n });
    expect(reserveLegSet([log], DIAMOND, ME)).toEqual({ borrowingId: 7n, asset: WETH });
    expect(reserveLegSet([log], DIAMOND, YOU)).toBeNull();
    expect(reserveLegSet([], DIAMOND, ME)).toBeNull();
  });
});

describe('topUpLevelsSet', () => {
  it('reads the levels the instruction recorded', () => {
    const log = logOf('StandingInstructionsSet', {
      borrowingId: 7n,
      owner: ME,
      setBy: ME,
      topUpTriggerHf: 12n * 10n ** 17n,
      topUpTargetHf: 15n * 10n ** 17n,
      payInterest: false,
      repayAtDue: false,
      repayLeadSeconds: 0n,
      settingsVersion: 4n,
    });
    expect(topUpLevelsSet([log], DIAMOND, ME)).toEqual({ borrowingId: 7n, trigger: 12n * 10n ** 17n, target: 15n * 10n ** 17n });
    expect(topUpLevelsSet([log], DIAMOND, YOU)).toBeNull();
  });
});

describe('collateralWithdrawn', () => {
  it('reads what left the collateral reserve and what it kept, for the holder that acted', () => {
    const log = logOf('BorrowingReserveWithdrawn', { borrowingId: 7n, holder: ME, kind: 1, asset: WETH, amount: 3n, reserved: 0n });
    expect(collateralWithdrawn([log], DIAMOND, ME)).toEqual({ borrowingId: 7n, asset: WETH, amount: 3n, reserved: 0n });
    expect(collateralWithdrawn([log], DIAMOND, YOU)).toBeNull();
    expect(collateralWithdrawn([funded(ME, 1)], DIAMOND, ME)).toBeNull();
  });
  it('ignores a payment-reserve withdrawal', () => {
    const log = logOf('BorrowingReserveWithdrawn', { borrowingId: 7n, holder: ME, kind: 0, asset: WETH, amount: 3n, reserved: 0n });
    expect(collateralWithdrawn([log], DIAMOND, ME)).toBeNull();
  });
});

describe('topUpCleared', () => {
  it('is true only for this owner and borrowing', () => {
    const log = logOf('StandingInstructionsCleared', { borrowingId: 7n, owner: ME, by: ME, settingsVersion: 5n });
    expect(topUpCleared([log], DIAMOND, ME, 7n)).toBe(true);
    expect(topUpCleared([log], DIAMOND, ME, 8n)).toBe(false);
    expect(topUpCleared([log], DIAMOND, YOU, 7n)).toBe(false);
    expect(topUpCleared([log], OTHER, ME, 7n)).toBe(false);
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
