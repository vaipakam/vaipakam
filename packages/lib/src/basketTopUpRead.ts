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
import { COLLATERAL_RESERVE_KIND, type BasketTopUpFacts, type TopUpBounds } from './basketTopUp';

const ZERO = '0x0000000000000000000000000000000000000000';

/** `CollateralKind.Basket`. */
const KIND_BASKET = 1;
/** `LiquidityStatus.Liquid`. */
const LIQUID = 0;

export interface BasketTopUpRead {
  facts: BasketTopUpFacts;
  bounds: TopUpBounds;
  /** What a top-up run now would move into the leg (the protocol's own
   *  plan, `getBorrowingReserve(...).topUpsNow`); null when no run is due or
   *  there is no borrowing. */
  topUpNow: { healthFactor: bigint; amount: bigint } | null;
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
  if (borrowingId !== 0n) {
    const [view, loans] = await Promise.all([
      read<{
        owner: Address;
        collateralAsset: Address;
        collateralReserve: bigint;
        instructions: { topUpTriggerHf: bigint; topUpTargetHf: bigint };
        topUpsNow: readonly { loanId: bigint; healthFactor: bigint; amount: bigint }[];
      }>(ctx, 'getBorrowingReserve', [borrowingId, wallet], at),
      read<readonly bigint[]>(ctx, 'getBorrowingLoans', [borrowingId], at),
    ]);
    owner = view.owner;
    countedLoans = [...loans];
    reserveLeg = view.collateralAsset.toLowerCase() === ZERO ? null : view.collateralAsset;
    reserved = view.collateralReserve;
    triggerHf = BigInt(view.instructions.topUpTriggerHf);
    targetHf = BigInt(view.instructions.topUpTargetHf);
    const item = view.topUpsNow.find((t) => t.loanId === loanId);
    topUpNow = item ? { healthFactor: item.healthFactor, amount: item.amount } : null;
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
    block: at,
  };
}

/** Whether the protocol prices `asset` (the same test the reserve funding
 *  applies, `checkLiquidity` = Liquid); null when the read failed. */
async function priced(ctx: Ctx, asset: Address, block: bigint): Promise<boolean | null> {
  const status = await maybe(read<number>(ctx, 'checkLiquidity', [asset], block));
  return status === null ? null : Number(status) === LIQUID;
}

/** The arguments of each step's call, one shape for both apps. The first
 *  three take the loan as well as the borrowing, so a step on a loan with no
 *  borrowing yet opens one for it (`borrowingId` 0). */
export const topUpCalls = {
  setReserveLeg: (borrowingId: bigint, loanId: bigint, asset: Address) => ({ functionName: 'setReserveLeg' as const, args: [borrowingId, loanId, asset] as const }),
  fund: (borrowingId: bigint, loanId: bigint, amount: bigint) => ({
    functionName: 'fundBorrowingReserve' as const,
    args: [borrowingId, loanId, COLLATERAL_RESERVE_KIND, amount] as const,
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

function reserveMove(logs: readonly Log[], diamond: Address, holder: Address, eventName: string): CollateralReserveMove | null {
  const hit = ownEvents(logs, diamond, eventName).find(
    (a) => Number(a.kind) === COLLATERAL_RESERVE_KIND && sameAddr(a.holder, holder) && typeof a.amount === 'bigint' && typeof a.reserved === 'bigint',
  );
  return hit ? { borrowingId: hit.borrowingId as bigint, asset: hit.asset as Address, amount: hit.amount as bigint, reserved: hit.reserved as bigint } : null;
}

/** What an addition to the collateral reserve added, as measured, and what
 *  the reserve then held (`BorrowingReserveFunded`, kind 1, this holder). */
export function collateralFunded(logs: readonly Log[], diamond: Address, holder: Address): CollateralReserveMove | null {
  return reserveMove(logs, diamond, holder, 'BorrowingReserveFunded');
}

/** What a withdrawal took out of the collateral reserve into the holder's
 *  free vault balance, and what it left (`BorrowingReserveWithdrawn`, kind
 *  1, this holder). */
export function collateralWithdrawn(logs: readonly Log[], diamond: Address, holder: Address): CollateralReserveMove | null {
  return reserveMove(logs, diamond, holder, 'BorrowingReserveWithdrawn');
}

/** The reserve leg a `setReserveLeg` named (`ReserveLegSet`, this owner). */
export function reserveLegSet(logs: readonly Log[], diamond: Address, owner: Address): { borrowingId: bigint; asset: Address } | null {
  const hit = ownEvents(logs, diamond, 'ReserveLegSet').find((a) => sameAddr(a.owner, owner) && typeof a.asset === 'string');
  return hit ? { borrowingId: hit.borrowingId as bigint, asset: hit.asset as Address } : null;
}

/** The top-up levels a `setStandingInstructions` recorded
 *  (`StandingInstructionsSet`, this owner). */
export function topUpLevelsSet(logs: readonly Log[], diamond: Address, owner: Address): { borrowingId: bigint; trigger: bigint; target: bigint } | null {
  const hit = ownEvents(logs, diamond, 'StandingInstructionsSet').find((a) => sameAddr(a.owner, owner));
  return hit ? { borrowingId: hit.borrowingId as bigint, trigger: BigInt(hit.topUpTriggerHf as bigint), target: BigInt(hit.topUpTargetHf as bigint) } : null;
}

/** Whether a `clearStandingInstructions` cleared this owner's instructions
 *  on the borrowing (`StandingInstructionsCleared`). */
export function topUpCleared(logs: readonly Log[], diamond: Address, owner: Address, borrowingId: bigint): boolean {
  return ownEvents(logs, diamond, 'StandingInstructionsCleared').some((a) => sameAddr(a.owner, owner) && a.borrowingId === borrowingId);
}
