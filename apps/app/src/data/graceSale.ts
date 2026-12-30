/**
 * #3334 — the loan's grace-period sale, read for the loan page.
 *
 * Everything the card states about the order comes from the chain
 * (`GraceSaleFacet.graceSaleWindow`, `GraceSaleQuoteFacet.getGraceSale`); the
 * indexer adds only whether the agent handed the order to the order relay,
 * which the chain cannot know. That answer is shown only for the order the
 * chain says is live (same order hash), and anything short of the relay's
 * acknowledgement never reads as "shown to buyers".
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { maxUint256, type Address, type PublicClient } from 'viem';
import {
  gracePostureBlock,
  graceWillRetry,
  parseGraceRelayPosture,
  type GraceRelayPosture,
  type GraceRelayStatus,
  type GracePublicBlock,
} from '@vaipakam/lib/graceRelay';
import { graceShownToBuyers, type GraceShownToBuyers } from '@vaipakam/lib/graceSaleOrder';
import { useActiveChain } from '../chain/useActiveChain';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { readPositionOwnerOn } from '../contracts/positionNft';
import { isFunctionDoesNotExistRevert } from '../contracts/preflights';
import { idleAware } from '../lib/idle';
import { agentOrigin } from '../lib/endpoints';
import { chainRouteVerdict, readLoanFlows, type FlowMoved } from './positionFlowMoved';
import type { IndexedGraceSale } from './indexer';

/** The live order, as `getGraceSale` reports it. */
export interface GraceSaleOrder {
  byAnyone: boolean;
  orderHash: `0x${string}`;
  lot: bigint;
  startTime: number;
  endTime: number;
  startPrice: bigint;
  minPrice: bigint;
  floorNow: bigint;
  /** Zero, and not a price, while `fill.blocks` holds `priceWaits`. */
  priceNow: bigint;
  guardedBound: bigint;
  route: number;
  sizing: number;
  namedTaker: Address | null;
  namedTakerRefused: boolean;
  /** What stops a fill now, from the checks every fill makes
   *  (`GraceSaleFacet.requireIntentFillAllowed` and the fill hook) that do
   *  not depend on the buyer or the price paid: the position moved since
   *  posting (for good), the default route turned to a sale for a whole-lot
   *  order by anyone, a sequencer outage or its recovery time, a price the
   *  network does not vouch for now (an order by anyone), and the holder's position lock for the holder's own
   *  order (an order by anyone is a forced close, which a lock never stops). `unknownChecks` names the checks whose read failed:
   *  never rounded to either answer. The end time is the card's, against
   *  the clock it renders with. */
  fill: GraceFillVerdict;
}

export type GraceFillBlock = 'moved' | 'routeSale' | 'outage' | 'locked' | 'priceWaits';

export interface GraceFillVerdict {
  blocks: GraceFillBlock[];
  unknownChecks: GraceFillBlock[];
}

/** `LotSizing.SizedToNeed`: a lot sized to need fills whatever the route. */
const SIZING_SIZED_TO_NEED = 1;
/** `LibProtectedAccount.PositionExit.Held`: the holder's positions, and the
 *  collateral behind them, may not leave by a step the holder chose. */
const POSITION_EXIT_HELD = 2;
/** `LibDefaultRoute.Route`, by name: a route is never read by its number
 *  alone. `graceSale.test.ts` holds it to the contract's own list. */
export const DEFAULT_ROUTE = { Sale: 0, InKind: 1, Refused: 2, LastResort: 3 } as const;

/** `LibPositionNFT.RouteReason.SwapToRepayIntent`, the route every grace
 *  sale order is bound to. */
const ROUTE_SWAP_TO_REPAY_INTENT = 4;

export interface GraceSaleState {
  /** False on a Diamond that does not route the grace sale. */
  supported: boolean;
  /** The platform switch (`graceSaleEnabled`). */
  enabled: boolean;
  dueAt: number;
  graceEnd: number;
  /** The one deadline an order by anyone carries. */
  anyoneDeadline: number;
  /** The loan's terms allow a sale before default. */
  allowed: boolean;
  /** The holder opted out of the order by anyone. */
  optedOut: boolean;
  floorNow: bigint;
  /** When the holder's own order may be posted: a time, already past when it
   *  may be now, or `locked` while the holder's account is locked. An order
   *  by anyone never waits. */
  holderOpensAt: number | 'locked';
  order: GraceSaleOrder | null;
}

/** The route value `getGraceSale` reports for the holder's own order. */
export const ROUTE_NOT_READ = 255;

const ZERO = '0x0000000000000000000000000000000000000000';

/** Whether an order by anyone may be posted at `now` (seconds): the
 *  contract takes it strictly after the due second and before the grace end
 *  (`GraceSaleFacet`). The contract's own check stays the last word. */
export function gracePostingOpen(dueAt: number, graceEnd: number, now: number): boolean {
  return now > dueAt && now < graceEnd;
}

/** An order can still be filled in its end second. */
export function graceOrderExpired(endTime: number, now: number): boolean {
  return now > endTime;
}

export async function readGraceSale(
  client: PublicClient,
  diamond: Address,
  loanId: bigint,
): Promise<GraceSaleState> {
  const call = (functionName: string, args: readonly unknown[] = []) =>
    client.readContract({ address: diamond, abi: DIAMOND_ABI_VIEM, functionName, args } as never) as Promise<unknown>;
  let enabled: boolean;
  try {
    enabled = (await call('graceSaleEnabled')) as boolean;
  } catch (err) {
    if (isFunctionDoesNotExistRevert(err)) {
      return {
        supported: false, enabled: false, dueAt: 0, graceEnd: 0, anyoneDeadline: 0,
        allowed: false, optedOut: false, floorNow: 0n, holderOpensAt: 0, order: null,
      };
    }
    throw err;
  }
  const [w, v] = await Promise.all([
    call('graceSaleWindow', [loanId]) as Promise<readonly [bigint, bigint, bigint, boolean, boolean, bigint, bigint]>,
    call('getGraceSale', [loanId]) as Promise<{
      live: boolean; byAnyone: boolean; orderHash: `0x${string}`; lot: bigint; startTime: bigint;
      endTime: bigint; startPrice: bigint; minPrice: bigint; floorNow: bigint; priceNow: bigint;
      guardedBound: bigint; route: number; sizing: number; namedTaker: Address; namedTakerRefused: boolean;
      priceWaits: boolean;
    }>,
  ]);
  const fill: GraceFillVerdict = { blocks: [], unknownChecks: [] };
  if (v.live) {
    if (v.priceWaits) fill.blocks.push('priceWaits');
    const check = async (name: GraceFillBlock, blocked: () => Promise<boolean>) => {
      const r: FlowMoved = await chainRouteVerdict(blocked);
      if (r === 'yes') fill.blocks.push(name);
      else if (r === 'unknown') fill.unknownChecks.push(name);
    };
    const borrowerToken = async () =>
      ((await call('getLoanDetails', [loanId])) as { borrowerTokenId: bigint }).borrowerTokenId;
    await Promise.all([
      check('moved', async () =>
        (await call('isPositionRouteDead', [await borrowerToken(), ROUTE_SWAP_TO_REPAY_INTENT])) as boolean,
      ),
      v.byAnyone
        ? Promise.resolve()
        : check('locked', async () => {
            const holder = await readPositionOwnerOn(client, diamond, await borrowerToken());
            return Number(await call('positionExitOf', [holder])) === POSITION_EXIT_HELD;
          }),
      v.byAnyone && Number(v.sizing) !== SIZING_SIZED_TO_NEED
        ? check('routeSale', async () => {
            const [readable, route] = (await call('graceSaleRouteNow', [loanId])) as readonly [boolean, number];
            return readable && Number(route) === DEFAULT_ROUTE.Sale;
          })
        : Promise.resolve(),
      check('outage', async () => {
        const [, windowEnd] = (await call('getSequencerOutageWindow')) as readonly [bigint, bigint];
        return Number(windowEnd) > Math.floor(Date.now() / 1000);
      }),
    ]);
  }
  return {
    supported: true,
    enabled,
    dueAt: Number(w[0]),
    graceEnd: Number(w[1]),
    anyoneDeadline: Number(w[2]),
    allowed: w[3],
    optedOut: w[4],
    floorNow: w[5],
    holderOpensAt: w[6] === maxUint256 ? 'locked' : Number(w[6]),
    order: v.live
      ? {
          byAnyone: v.byAnyone,
          orderHash: v.orderHash,
          lot: v.lot,
          startTime: Number(v.startTime),
          endTime: Number(v.endTime),
          startPrice: v.startPrice,
          minPrice: v.minPrice,
          floorNow: v.floorNow,
          priceNow: v.priceNow,
          guardedBound: v.guardedBound,
          route: Number(v.route),
          sizing: Number(v.sizing),
          namedTaker: v.namedTaker.toLowerCase() === ZERO ? null : v.namedTaker,
          namedTakerRefused: v.namedTakerRefused,
          fill,
        }
      : null,
  };
}

export function useGraceSale(loanId: number, enabled: boolean) {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  return useQuery({
    queryKey: ['graceSale', readChain.chainId, loanId],
    enabled: enabled && Boolean(client),
    staleTime: 30_000,
    refetchInterval: idleAware(60_000),
    queryFn: () => readGraceSale(client as PublicClient, readChain.diamondAddress as Address, BigInt(loanId)),
  });
}

/** The indexer's record, when it is for `orderHash`. */
function recordFor(indexed: IndexedGraceSale | null | undefined, orderHash: string): IndexedGraceSale | null {
  return indexed && indexed.orderHash.toLowerCase() === orderHash.toLowerCase() ? indexed : null;
}

/** Whether buyers are shown `orderHash`, from the indexer's record. A record
 *  for another order, or none, is `unknown`. */
export function shownToBuyersFor(
  indexed: IndexedGraceSale | null | undefined,
  orderHash: string,
): { shown: GraceShownToBuyers; lastError: string | null } {
  const row = recordFor(indexed, orderHash);
  if (!row) return { shown: 'unknown', lastError: null };
  return { shown: graceShownToBuyers(row.relay), lastError: row.relay?.lastError ?? null };
}

export function useGraceRelay(loanId: number, enabled: boolean) {
  const { readChain } = useActiveChain();
  return useQuery({
    queryKey: ['graceRelay', readChain.chainId, loanId],
    enabled,
    staleTime: 30_000,
    refetchInterval: idleAware(60_000),
    queryFn: async () => (await readLoanFlows(readChain.chainId, loanId))?.graceSale ?? null,
  });
}

/** The plan of an order by anyone posted now, or the refusal's error. */
export function useAnyonePlan(loanId: number, endTime: number, enabled: boolean) {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  return useQuery({
    queryKey: ['graceAnyonePlan', readChain.chainId, loanId, endTime],
    enabled: enabled && Boolean(client) && endTime > 0,
    staleTime: 30_000,
    retry: false,
    // A refusal can be passing (the pair not calm, a sequencer recovery,
    // the node), so the plan is read again rather than held.
    refetchInterval: idleAware(60_000),
    queryFn: async () => {
      const p = (await client!.readContract({
        address: readChain.diamondAddress as Address,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'planGraceSaleByAnyone',
        args: [BigInt(loanId), BigInt(endTime)],
      } as never)) as { lot: bigint; startPrice: bigint; route: number; sizing: number };
      return { lot: p.lot, startPrice: p.startPrice, route: Number(p.route), sizing: Number(p.sizing) };
    },
  });
}

/** The extension every grace-sale order carries, read fresh for a post. */
export async function readGraceExtension(client: PublicClient, diamond: Address): Promise<`0x${string}`> {
  return (await client.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'graceSaleExtension',
  } as never)) as `0x${string}`;
}

/** The agent's grace relay posture (`GET /intent/grace/relay-posture`):
 *  `'absent'` when this build names no agent, `'unread'` when it could not
 *  be read. */
export type GraceRelayPostureRead = 'absent' | 'unread' | GraceRelayPosture;

export async function readGraceRelayPosture(
  origin: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<GraceRelayPostureRead> {
  if (origin === null) return 'absent';
  try {
    const res = await fetchImpl(`${origin}/intent/grace/relay-posture`);
    if (!res.ok) return 'unread';
    return parseGraceRelayPosture(await res.json().catch(() => null)) ?? 'unread';
  } catch {
    return 'unread';
  }
}

/** Why this service may not send an order on `chainId` to the order relay:
 *  a standing reason, its automatic sending switched off, or `unknown` when
 *  its posture could not be read; null when nothing stops it. */
export type GraceRelayBlock = GracePublicBlock | 'retry_off' | 'unknown' | null;

export function graceRelayBlock(posture: GraceRelayPostureRead | undefined, chainId: number): GraceRelayBlock {
  if (posture === undefined || posture === 'absent' || posture === 'unread') return 'unknown';
  return gracePostureBlock(posture, chainId) ?? (posture.retryPassArmed ? null : 'retry_off');
}

/** What the card says about buyers seeing one order, from its hash, the
 *  relay record and the service's posture together. */
export interface GraceOrderSending {
  shown: GraceShownToBuyers;
  lastError: string | null;
  /** What may stop it; null once the relay confirmed it. */
  block: GraceRelayBlock;
  /** It is sent again without anyone asking. Stated only when known. */
  retried: boolean;
}

export function graceOrderSending(
  indexed: IndexedGraceSale | null | undefined,
  orderHash: string,
  posture: GraceRelayPostureRead | undefined,
  chainId: number,
): GraceOrderSending {
  const { shown, lastError } = shownToBuyersFor(indexed, orderHash);
  const status = (recordFor(indexed, orderHash)?.relay?.status ?? null) as GraceRelayStatus | null;
  const over = status === 'acknowledged' || status === 'ended';
  const known = typeof posture === 'object' ? posture : null;
  return {
    shown,
    lastError,
    block: over ? null : graceRelayBlock(posture, chainId),
    retried: known !== null && graceWillRetry(status, known.retryPassArmed, gracePostureBlock(known, chainId) !== null),
  };
}

export function useGraceRelayPosture(enabled: boolean) {
  return useQuery({
    queryKey: ['graceRelayPosture'],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: () => readGraceRelayPosture(agentOrigin(import.meta.env)),
  });
}
