/**
 * @file basketTopUpRead.ts
 * @notice #4537 A4 — the one read both apps make for the standing top-up on
 *         a basket loan, and the parsers that measure each of its steps from
 *         a receipt. The rule for which step is open is `./basketTopUp`;
 *         this file only reads the chain and the receipt.
 *
 *         Every figure is read at one block. A read whose failure is an
 *         unknown comes back `null` (a leg whose price could not be read is
 *         not offered, and a step that depends on it says the fact is
 *         unknown); a read the whole surface stands on throws.
 *
 *         Each parser reads its event from the Diamond's own logs only, for
 *         the wallet that acted, and returns `null` when the receipt carries
 *         none, so the caller says it could not tell rather than guess.
 */
import { parseEventLogs, type Address, type Log, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { borrowingTarget } from './borrowingTarget';
import { askAsCloseOut } from './closeOutPreview';
import { LIQUIDITY_ANSWER, liquidNow } from './liquidityAnswer';
import type { VaultProof } from './offerPostCommitment';
import { reserveArgs, type ReserveFund } from './vaultFundingCommitment';
import { COLLATERAL_RESERVE_KIND, type BasketTopUpFacts, type TopUpBounds } from './basketTopUp';

const ZERO = '0x0000000000000000000000000000000000000000';

/** `CollateralKind.Basket`. */
const KIND_BASKET = 1;

export interface BasketTopUpRead {
  facts: BasketTopUpFacts;
  bounds: TopUpBounds;
  /** What a top-up run now would move into the leg (the walk's own plan,
   *  `previewCollateralTopUp` asked as a close-out, the way the walk prices);
   *  null when no run is due or there is no borrowing. */
  topUpNow: { healthFactor: bigint; amount: bigint } | null;
  /** Why a top-up run now would move nothing for this loan, as the same plan
   *  says: the `StandingInstructionSkipped` reason
   *  code and what was missing. Null when the plan names no skip for it: the
   *  loan is above its starting level, or nothing is set or reserved. A
   *  surface states this reason, never a guessed cause. */
  topUpSkipNow: { reason: number; missing: bigint } | null;
  /** The block every figure was read at. */
  block: bigint;
}

type Ctx = { client: PublicClient; diamond: Address };

async function read<T>(ctx: Ctx, functionName: string, args: readonly unknown[], blockNumber: bigint): Promise<T> {
  return (await ctx.client.readContract({ address: ctx.diamond, abi: DIAMOND_ABI_VIEM, functionName, args, blockNumber } as never)) as T;
}

/** A read whose failure is an unknown, not a refusal of the whole surface. */
async function maybe<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

type TopUpPlan = readonly [
  readonly { loanId: bigint; healthFactor: bigint; amount: bigint }[],
  readonly { loanId: bigint; reason: number; missing: bigint; instruction: number }[],
];

/** The borrowing's top-up plan. A plan that could not be read throws: "no run
 *  is due" would be a guess. */
async function topUpPlan(ctx: Ctx, borrowingId: bigint, at: bigint): Promise<TopUpPlan> {
  const [answer] = await askAsCloseOut({ client: ctx.client, diamond: ctx.diamond, blockNumber: at }, [{ id: borrowingId, kind: 'TopUpPlan' }]);
  if (!answer?.ok) throw new Error(`the top-up plan of borrowing ${borrowingId} could not be read`);
  return answer.value as TopUpPlan;
}

/** What the caller already knows of the loan and the wallet. */
export interface BasketTopUpSubject {
  loanId: bigint;
  wallet: Address;
  /** The wallet holds the loan's borrower position. */
  holdsBorrowerPosition: boolean;
  /** The loan is open. */
  active: boolean;
  /** The loan's lending asset. */
  lendingAsset: Address;
}

/**
 * @notice Everything a basket top-up surface states, at one block (the
 *         latest when `block` is not given). Returns null for a
 *         single-collateral loan: there is nothing to show. Throws when a
 *         read the whole surface stands on fails.
 */
export async function readBasketTopUp(ctx: Ctx, subject: BasketTopUpSubject, block?: bigint): Promise<BasketTopUpRead | null> {
  const at = block ?? (await ctx.client.getBlockNumber());
  const { loanId, wallet } = subject;
  const [kind, legs] = await read<readonly [number, readonly { asset: Address; amount: bigint }[]]>(ctx, 'getLoanCollateral', [loanId], at);
  if (Number(kind) !== KIND_BASKET) return null;
  const [borrowingId, cfg, principalPriced, legPrices] = await Promise.all([
    read<bigint>(ctx, 'borrowingOf', [loanId], at),
    read<{ triggerMinHf: bigint; triggerMaxHf: bigint; targetMaxHf: bigint; minMarginHf: bigint }>(ctx, 'getStandingInstructionConfig', [], at),
    priced(ctx, subject.lendingAsset, at),
    Promise.all(legs.map((l) => priced(ctx, l.asset, at))),
  ]);
  let owner: string | null = null;
  let countedLoans: bigint[] = [];
  let reserveLeg: string | null = null;
  let reserved = 0n;
  let triggerHf = 0n;
  let targetHf = 0n;
  let topUpNow: BasketTopUpRead['topUpNow'] = null;
  let topUpSkipNow: BasketTopUpRead['topUpSkipNow'] = null;
  if (borrowingId !== 0n) {
    const [view, loans] = await Promise.all([
      read<{
        owner: Address;
        collateralAsset: Address;
        collateralReserve: bigint;
        instructions: { topUpTriggerHf: bigint; topUpTargetHf: bigint };
      }>(ctx, 'getBorrowingReserve', [borrowingId, wallet], at),
      read<readonly bigint[]>(ctx, 'getBorrowingLoans', [borrowingId], at),
    ]);
    owner = view.owner;
    countedLoans = [...loans];
    reserveLeg = view.collateralAsset.toLowerCase() === ZERO ? null : view.collateralAsset;
    reserved = view.collateralReserve;
    triggerHf = BigInt(view.instructions.topUpTriggerHf);
    targetHf = BigInt(view.instructions.topUpTargetHf);
    const [items, skips] = triggerHf === 0n ? [[], []] : await topUpPlan(ctx, borrowingId, at);
    const item = items.find((t) => t.loanId === loanId);
    topUpNow = item ? { healthFactor: item.healthFactor, amount: item.amount } : null;
    const skip = skips.find((t) => t.loanId === loanId && Number(t.instruction) === TOP_UP_INSTRUCTION);
    // `accountSkipNow` is not read: a top-up from the reserve goes on while
    // the owner's account is locked, replaced or recovered.
    if (!item && skip) topUpSkipNow = { reason: Number(skip.reason), missing: BigInt(skip.missing) };
  }
  return {
    facts: {
      loanId,
      holdsBorrowerPosition: subject.holdsBorrowerPosition,
      active: subject.active,
      legs: legs.map((l, i) => ({ asset: l.asset, amount: l.amount, priced: legPrices[i] ?? null })),
      borrowingId,
      owner,
      countedLoans,
      reserveLeg,
      reserved,
      triggerHf,
      targetHf,
      principalPriced,
    },
    bounds: {
      triggerMinHf: BigInt(cfg.triggerMinHf),
      triggerMaxHf: BigInt(cfg.triggerMaxHf),
      targetMaxHf: BigInt(cfg.targetMaxHf),
      minMarginHf: BigInt(cfg.minMarginHf),
    },
    topUpNow,
    topUpSkipNow,
    block: at,
  };
}

/** Whether the protocol prices `asset` (the same test the reserve funding
 *  applies); null when the read failed or a price cannot be used now. */
async function priced(ctx: Ctx, asset: Address, block: bigint): Promise<boolean | null> {
  const answer = await maybe(read<unknown>(ctx, LIQUIDITY_ANSWER, [asset], block));
  return answer === null ? null : liquidNow(answer);
}

/** `StandingInstructionSkipped.instruction` for the collateral top-up. */
const TOP_UP_INSTRUCTION = 1;

/** The (borrowingId, loanId) pair every call below names: the shared rule
 *  (`./borrowingTarget`), the borrowing when there is one, else the loan. */
export const topUpTarget = borrowingTarget;

/**
 * What adding `amount` to the collateral reserve sets aside, as the owner's
 * `Reserve` commitment and the call both name it. The asset is the reserve's
 * own leg (`facts.reserveLeg`), never the loan's `collateralAsset`, which is
 * empty on a basket loan. Sign this value and hand the same one to
 * {@link topUpCalls}.fund, so what is signed is what is sent.
 */
export function topUpFund(borrowingId: bigint, loanId: bigint, reserveLeg: Address, amount: bigint): ReserveFund {
  const [b, l] = topUpTarget(borrowingId, loanId);
  return { asset: reserveLeg, amount, borrowingId: b, loanId: l, kind: COLLATERAL_RESERVE_KIND };
}

/** The arguments of each step's call, one shape for both apps. The first
 *  three name the borrowing or the loan through {@link topUpTarget}, so a
 *  step on a loan with no borrowing yet opens one for it. */
export const topUpCalls = {
  setReserveLeg: (borrowingId: bigint, loanId: bigint, asset: Address) => ({
    functionName: 'setReserveLeg' as const,
    args: [...topUpTarget(borrowingId, loanId), asset] as const,
  }),
  /** `fund` from {@link topUpFund}, with the proof of the owner's `Reserve`
   *  commitment to it (#3379 B3 part 2c-3a). */
  fund: (fund: ReserveFund, proof: VaultProof) => ({
    functionName: 'fundBorrowingReserve' as const,
    args: [...reserveArgs(fund), proof] as const,
  }),
  /** `setStandingInstructions` with the top-up levels; `instructions` is
   *  `topUpInstructionInput(trigger, target)`. */
  arm: <I>(borrowingId: bigint, loanId: bigint, instructions: I) => ({
    functionName: 'setStandingInstructions' as const,
    args: [...topUpTarget(borrowingId, loanId), instructions] as const,
  }),
  withdraw: (account: Address, borrowingId: bigint, amount: bigint) => ({
    functionName: 'withdrawBorrowingReserve' as const,
    args: [account, borrowingId, COLLATERAL_RESERVE_KIND, amount] as const,
  }),
  clear: (borrowingId: bigint) => ({ functionName: 'clearStandingInstructions' as const, args: [borrowingId] as const }),
};

function ownEvents(logs: readonly Log[], diamond: Address, eventName: string): Record<string, unknown>[] {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: DIAMOND_ABI_VIEM, logs: [...own], eventName: eventName as never, strict: false }) as unknown as {
    args: Record<string, unknown>;
  }[];
  return events.map((e) => e.args);
}

const sameAddr = (a: unknown, b: string) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();

/** A collateral-reserve movement for one holder (kind 1). */
export interface CollateralReserveMove {
  borrowingId: bigint;
  asset: Address;
  amount: bigint;
  /** What the holder's reserve held after the movement. */
  reserved: bigint;
}

/** The step a receipt is read for: the wallet that acted, and what the call
 *  named, as {@link topUpTarget} takes it (`borrowingId` 0 = the loan was in
 *  no borrowing, so the call named the loan). */
export interface TopUpStep {
  diamond: Address;
  owner: Address;
  borrowingId: bigint;
  loanId: bigint;
}

/** The borrowing the step acted on: the one it named, or the one the
 *  transaction added its loan to (`BorrowingLoanAdded`). Null when the
 *  transaction names none, or more than one. */
function steppedBorrowing(logs: readonly Log[], step: TopUpStep): bigint | null {
  if (step.borrowingId !== 0n) return step.borrowingId;
  const added = new Set(ownEvents(logs, step.diamond, 'BorrowingLoanAdded').filter((a) => a.loanId === step.loanId).map((a) => a.borrowingId as bigint));
  return added.size === 1 ? [...added][0]! : null;
}

/** The step's own event: the one `eventName` record of its borrowing that
 *  `matches`. One transaction can carry several steps, so a record of another
 *  borrowing is never taken for this one, and two records that both match
 *  state nothing. */
function stepEvent(
  logs: readonly Log[],
  step: TopUpStep,
  eventName: string,
  matches: (args: Record<string, unknown>) => boolean,
): { borrowingId: bigint; args: Record<string, unknown> } | null {
  const borrowingId = steppedBorrowing(logs, step);
  if (borrowingId === null) return null;
  const hits = ownEvents(logs, step.diamond, eventName).filter((a) => a.borrowingId === borrowingId && matches(a));
  return hits.length === 1 ? { borrowingId, args: hits[0]! } : null;
}

function reserveMove(logs: readonly Log[], step: TopUpStep, asset: Address, eventName: string): CollateralReserveMove | null {
  const hit = stepEvent(
    logs,
    step,
    eventName,
    (a) =>
      Number(a.kind) === COLLATERAL_RESERVE_KIND &&
      sameAddr(a.holder, step.owner) &&
      sameAddr(a.asset, asset) &&
      typeof a.amount === 'bigint' &&
      typeof a.reserved === 'bigint',
  );
  return hit ? { borrowingId: hit.borrowingId, asset: hit.args.asset as Address, amount: hit.args.amount as bigint, reserved: hit.args.reserved as bigint } : null;
}

/** What an addition to the collateral reserve added, as measured, and what
 *  the reserve then held (`BorrowingReserveFunded`, kind 1, in `asset`, the
 *  reserve's leg). Null when the receipt does not state it for this step. */
export function collateralFunded(logs: readonly Log[], step: TopUpStep, asset: Address): CollateralReserveMove | null {
  return reserveMove(logs, step, asset, 'BorrowingReserveFunded');
}

/** What a withdrawal took out of the collateral reserve into the holder's
 *  free vault balance, and what it left (`BorrowingReserveWithdrawn`, kind 1,
 *  in `asset`). Null when the receipt does not state it for this step. */
export function collateralWithdrawn(logs: readonly Log[], step: TopUpStep, asset: Address): CollateralReserveMove | null {
  return reserveMove(logs, step, asset, 'BorrowingReserveWithdrawn');
}

/** The reserve leg a `setReserveLeg` named (`ReserveLegSet`). */
export function reserveLegSet(logs: readonly Log[], step: TopUpStep): { borrowingId: bigint; asset: Address } | null {
  const hit = stepEvent(logs, step, 'ReserveLegSet', (a) => sameAddr(a.owner, step.owner) && typeof a.asset === 'string');
  return hit ? { borrowingId: hit.borrowingId, asset: hit.args.asset as Address } : null;
}

/** The top-up levels a `setStandingInstructions` recorded
 *  (`StandingInstructionsSet`). */
export function topUpLevelsSet(logs: readonly Log[], step: TopUpStep): { borrowingId: bigint; trigger: bigint; target: bigint } | null {
  const hit = stepEvent(logs, step, 'StandingInstructionsSet', (a) => sameAddr(a.owner, step.owner));
  return hit
    ? { borrowingId: hit.borrowingId, trigger: BigInt(hit.args.topUpTriggerHf as bigint), target: BigInt(hit.args.topUpTargetHf as bigint) }
    : null;
}

/** Whether a `clearStandingInstructions` cleared the instructions on the
 *  step's borrowing (`StandingInstructionsCleared`). */
export function topUpCleared(logs: readonly Log[], step: TopUpStep): boolean {
  return stepEvent(logs, step, 'StandingInstructionsCleared', (a) => sameAddr(a.owner, step.owner)) !== null;
}

/** The two events a collateral top-up run moves collateral with: one asset
 *  (`CollateralTopUpRun`) or one leg of a basket (`BasketLegTopUpRun`). A
 *  receipt consumer filters by these names, never by one of them. */
export const TOP_UP_RUN_EVENTS = ['CollateralTopUpRun', 'BasketLegTopUpRun'] as const;

/**
 * @notice What a top-up run event moved: the loan, the borrowing, the asset
 *         (the basket leg's asset; null for a single-asset loan, whose asset
 *         is the loan's collateral) and the amount. Null for any other event,
 *         so a consumer reads both forms through this one rule.
 */
export function topUpRunMoved(
  eventName: string,
  args: Record<string, unknown>,
): { loanId: bigint; borrowingId: bigint; asset: Address | null; amount: bigint } | null {
  if (!(TOP_UP_RUN_EVENTS as readonly string[]).includes(eventName)) return null;
  if (typeof args.loanId !== 'bigint' || typeof args.borrowingId !== 'bigint' || typeof args.amount !== 'bigint') return null;
  const asset = eventName === 'BasketLegTopUpRun' && typeof args.asset === 'string' ? (args.asset as Address) : null;
  return { loanId: args.loanId, borrowingId: args.borrowingId, asset, amount: args.amount };
}
