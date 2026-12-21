/**
 * #4537 A4 — what the loan page's basket top-up card reads, at one block:
 * the loan's legs and whether each is priced, the borrowing the loan counts
 * in, the leg its collateral reserve holds, what the wallet has reserved,
 * the top-up as set, the top-up the protocol would run now, and the governed
 * bounds. The rule for which step is open is the shared one
 * (`@vaipakam/lib/basketTopUp`); this file only reads.
 *
 * A read that fails is an unknown (`data` undefined, or a `null` field),
 * never a guess: a leg whose price could not be read is not offered, and a
 * step that depends on it says the fact is unknown.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { parseEventLogs, type Address, type Log, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { COLLATERAL_RESERVE_KIND, type BasketTopUpFacts, type TopUpBounds } from '@vaipakam/lib/basketTopUp';
import { useActiveChain } from '../chain/useActiveChain';
import { signalAware } from '../chain/railHealth';
import { freshData } from '../lib/freshData';

const REFRESH_MS = 30_000;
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

/** A read whose failure is an unknown, not a refusal of the whole card. */
async function maybe<T>(p: Promise<T>): Promise<T | null> {
  try {
    return await p;
  } catch {
    return null;
  }
}

/**
 * Everything the card states, at one block. Returns null for a
 * single-collateral loan (the card shows nothing). Throws when a read the
 * whole card stands on fails.
 */
export async function readBasketTopUp(
  ctx: Ctx,
  loanId: bigint,
  wallet: Address,
  holdsBorrowerPosition: boolean,
  active: boolean,
  lendingAsset: Address,
): Promise<BasketTopUpRead | null> {
  const block = await ctx.client.getBlockNumber();
  const [kind, legs] = await read<readonly [number, readonly { asset: Address; amount: bigint }[]]>(ctx, 'getLoanCollateral', [loanId], block);
  if (Number(kind) !== KIND_BASKET) return null;
  const [borrowingId, cfg, principalPriced, legPrices] = await Promise.all([
    read<bigint>(ctx, 'borrowingOf', [loanId], block),
    read<{ triggerMinHf: bigint; triggerMaxHf: bigint; targetMaxHf: bigint; minMarginHf: bigint }>(ctx, 'getStandingInstructionConfig', [], block),
    priced(ctx, lendingAsset, block),
    Promise.all(legs.map((l) => priced(ctx, l.asset, block))),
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
      }>(ctx, 'getBorrowingReserve', [borrowingId, wallet], block),
      read<readonly bigint[]>(ctx, 'getBorrowingLoans', [borrowingId], block),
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
      holdsBorrowerPosition,
      active,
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
    block,
  };
}

/** Whether the protocol prices `asset` (the same test the reserve funding
 *  applies, `checkLiquidity` = Liquid); null when the read failed. */
async function priced(ctx: Ctx, asset: Address, block: bigint): Promise<boolean | null> {
  const status = await maybe(read<number>(ctx, 'checkLiquidity', [asset], block));
  return status === null ? null : Number(status) === LIQUID;
}

/** The card's read for the connected wallet. */
export function useBasketTopUp(args: {
  loanId: number;
  holdsBorrowerPosition: boolean;
  active: boolean;
  lendingAsset: Address;
}) {
  const { readChain, address } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const q = useQuery({
    queryKey: ['basketTopUp', readChain.chainId, args.loanId, address?.toLowerCase(), args.holdsBorrowerPosition, args.active],
    enabled: Boolean(address) && Boolean(client),
    refetchInterval: signalAware(REFRESH_MS),
    queryFn: () =>
      readBasketTopUp(
        { client: client as PublicClient, diamond: readChain.diamondAddress as Address },
        BigInt(args.loanId),
        address as Address,
        args.holdsBorrowerPosition,
        args.active,
        args.lendingAsset,
      ),
  });
  return { ...q, data: freshData(q) };
}

/** The protocol's own record of a step, read from its receipt: only the
 *  Diamond's logs, only rows for this borrowing (or, for a step that named
 *  the loan, the borrowing it ran on) and this wallet. `null` when the
 *  receipt carries none, so the caller says it could not tell. */
function ownEvents(logs: readonly Log[], diamond: Address, eventName: string): Record<string, unknown>[] {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  const events = parseEventLogs({ abi: DIAMOND_ABI_VIEM, logs: [...own], eventName: eventName as never, strict: false }) as unknown as {
    args: Record<string, unknown>;
  }[];
  return events.map((e) => e.args);
}

const sameAddr = (a: unknown, b: string) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();

/** What a collateral-reserve deposit added and what the reserve then held
 *  (`BorrowingReserveFunded`, kind 1, this holder). */
export function collateralFunded(
  logs: readonly Log[],
  diamond: Address,
  holder: Address,
): { borrowingId: bigint; asset: Address; amount: bigint; reserved: bigint } | null {
  const hit = ownEvents(logs, diamond, 'BorrowingReserveFunded').find(
    (a) => Number(a.kind) === COLLATERAL_RESERVE_KIND && sameAddr(a.holder, holder) && typeof a.amount === 'bigint' && typeof a.reserved === 'bigint',
  );
  return hit
    ? { borrowingId: hit.borrowingId as bigint, asset: hit.asset as Address, amount: hit.amount as bigint, reserved: hit.reserved as bigint }
    : null;
}

/** The reserve leg a `setReserveLeg` named (`ReserveLegSet`, this owner). */
export function reserveLegSet(logs: readonly Log[], diamond: Address, owner: Address): { borrowingId: bigint; asset: Address } | null {
  const hit = ownEvents(logs, diamond, 'ReserveLegSet').find((a) => sameAddr(a.owner, owner) && typeof a.asset === 'string');
  return hit ? { borrowingId: hit.borrowingId as bigint, asset: hit.asset as Address } : null;
}

/** The top-up levels a `setStandingInstructions` recorded
 *  (`StandingInstructionsSet`, this owner). */
export function topUpLevelsSet(logs: readonly Log[], diamond: Address, owner: Address): { trigger: bigint; target: bigint } | null {
  const hit = ownEvents(logs, diamond, 'StandingInstructionsSet').find((a) => sameAddr(a.owner, owner));
  return hit ? { trigger: BigInt(hit.topUpTriggerHf as bigint), target: BigInt(hit.topUpTargetHf as bigint) } : null;
}
