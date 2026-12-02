/**
 * #4147 — the Rate Desk market view's data: one pair's lend book as the
 * indexer serves it, CHECKED by the shared parser before anything renders,
 * and the two switches that decide whether Auto-lend slots fill at all.
 *
 *   GET /market/lend-book?chainId=&lendingAsset=&collateralAsset=
 *     apps/indexer/src/lendBookRoute.ts
 *
 * Three sources, stated apart: Auto-lend slots, on-book lender offers and
 * signed lender offers, per term range. A malformed answer is stated as
 * unavailable, never rendered as a figure: the parser
 * (`@vaipakam/lib/lendBookAnswer`) is the one the indexer's tests run real
 * rows through.
 *
 * `ladderRows` is the one place the three sources meet: per rate, each
 * source's amount on its own, their sum and the running depth. The depth
 * chart draws from these same rows.
 */
import { useQuery } from '@tanstack/react-query';
import { useReadContract } from 'wagmi';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import {
  LendBookAnswerError,
  parseLendBookAnswer,
  type LendBookAnswer,
  type TermRangeKey,
} from '@vaipakam/lib/lendBookAnswer';
import { useActiveChain } from '../chain/useActiveChain';
import { idleAware } from '../lib/idle';
import { getJson } from './indexer';
import { usePartialFillEnabled } from './protocol';
import type { DeskPair } from './desk';

/** What the view can say: the checked answer, or why there is none. */
export type LendBookRead =
  | { kind: 'answer'; answer: LendBookAnswer }
  | { kind: 'unavailable' }
  | { kind: 'malformed'; part: string };

/** The pure half of the read, so the tests run bodies through it. */
export function checkLendBook(body: unknown, chainId: number, pair: DeskPair): LendBookRead {
  try {
    return {
      kind: 'answer',
      answer: parseLendBookAnswer(body, { chainId, lendingAsset: pair.lendingAsset, collateralAsset: pair.collateralAsset }),
    };
  } catch (err) {
    if (err instanceof LendBookAnswerError) return { kind: 'malformed', part: err.part };
    throw err;
  }
}

export async function fetchLendBook(chainId: number, pair: DeskPair): Promise<LendBookRead> {
  const q = new URLSearchParams({
    chainId: String(chainId),
    lendingAsset: pair.lendingAsset.toLowerCase(),
    collateralAsset: pair.collateralAsset.toLowerCase(),
  });
  // Any refusal (including the index still filling this network's book,
  // which it answers 503) is stated as unavailable, with that reason named.
  const body = await getJson<unknown>(`/market/lend-book?${q.toString()}`);
  if (body === null) return { kind: 'unavailable' };
  return checkLendBook(body, chainId, pair);
}

const REFRESH_MS = 30_000;

export function useLendBook(pair: DeskPair | null) {
  const { readChain } = useActiveChain();
  return useQuery({
    queryKey: ['lendBook', readChain.chainId, pair?.lendingAsset.toLowerCase() ?? null, pair?.collateralAsset.toLowerCase() ?? null],
    queryFn: () => fetchLendBook(readChain.chainId, pair!),
    enabled: pair !== null,
    staleTime: 15_000,
    refetchInterval: idleAware(REFRESH_MS),
  });
}

/** A switch as the chain reports it: on, off, or not known (read failed or pending). */
export type SwitchState = 'on' | 'off' | 'unknown';

/** What decides whether the shown money can fill, read from the Diamond:
 *  the network-wide pause (`paused`, 'on' while paused) and three switches,
 *  Auto-lend, the instant market, and matching (the partial-fill switch).
 *  While paused, nothing fills (matching and instant borrowing both refuse a
 *  paused Diamond); with matching off, neither a slot nor the instant market
 *  fills, whatever the other two say. */
/** How often the market view re-reads the switches. The figures beside them
 *  refresh every {@link REFRESH_MS}; staleness alone schedules no re-read, so
 *  a switch turned off while the view stays open would otherwise keep
 *  reading "on" beside fresh figures. */
const SWITCH_REFRESH_MS = 60_000;

export function useLendSwitches(): { paused: SwitchState; autoLend: SwitchState; instant: SwitchState; matching: SwitchState } {
  const matching = usePartialFillEnabled({ refetchInterval: idleAware(SWITCH_REFRESH_MS) });
  const { readChain } = useActiveChain();
  const intent = useReadContract({
    chainId: readChain.chainId,
    address: readChain.diamondAddress,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'isLenderIntentEnabled',
    query: { staleTime: 60_000, refetchInterval: idleAware(SWITCH_REFRESH_MS) },
  });
  const paused = useReadContract({
    chainId: readChain.chainId,
    address: readChain.diamondAddress,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'paused',
    query: { staleTime: 60_000, refetchInterval: idleAware(SWITCH_REFRESH_MS) },
  });
  const instant = useReadContract({
    chainId: readChain.chainId,
    address: readChain.diamondAddress,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getInstantMarketConfig',
    query: { staleTime: 60_000, refetchInterval: idleAware(SWITCH_REFRESH_MS) },
  });
  const flag = (v: unknown): SwitchState => (v === true ? 'on' : v === false ? 'off' : 'unknown');
  const instantOn = Array.isArray(instant.data) ? (instant.data as readonly unknown[])[0] : undefined;
  return {
    paused: flag(paused.data),
    autoLend: flag(intent.data),
    instant: flag(instantOn),
    matching: flag(matching.data),
  };
}

/** One rate on the market view's ladder: each source's amount, their sum
 *  and the running depth from the lowest rate. Amounts in base units. */
export interface MarketLadderRow {
  rateBps: number;
  /** The row's money is linked to a market rate (slots or offers, or offers
   *  whose link is not recorded): it lends at this floor or a higher rate. */
  atLeast: boolean;
  autoLend: bigint;
  autoLendSlots: number;
  /** The part of `autoLend` whose slots consent to the instant market. */
  instant: bigint;
  /** The shortest and longest of the slots' longest terms (days); null with no slot. */
  longest: { min: number; max: number } | null;
  offers: bigint;
  offerCount: number;
  signed: bigint;
  signedCount: number;
  total: bigint;
  /** The running total of FIRM money at this rate or lower: rows at a fixed
   *  rate only. A linked ("at least") row's money is never added, because
   *  its rate may be above any later row's; on that row this is the firm
   *  total of the rows before it. */
  cumulative: bigint;
}

/** Why a source is left out of the ladder, or `null` when it is in it. A
 *  source answered `too-many` is left out rather than shown from part of it;
 *  the signed source is left out while a reorg rebuild's re-read of its
 *  fills and cancellations is pending (`replay-pending`). Each is said. */
export type LeftOutReason = 'too-many' | 'replay-pending' | null;

export interface MarketLadder {
  rows: MarketLadderRow[];
  left: { autoLend: LeftOutReason; offers: LeftOutReason; signed: LeftOutReason };
  idleSlots: number;
  lenders: number;
  /** Money in linked ("at least") rows: kept out of every running total. */
  linked: bigint;
}

/**
 * The ladder for one term range: the three sources' levels at each rate,
 * lowest rate first. At one rate the linked money (slots and offers) is its
 * own row ("at least"), after the fixed one.
 */
export function ladderRows(answer: LendBookAnswer, range: TermRangeKey): MarketLadder {
  const rows = new Map<string, MarketLadderRow>();
  const row = (rateBps: number, atLeast: boolean): MarketLadderRow => {
    const key = `${rateBps}:${atLeast ? 1 : 0}`;
    let r = rows.get(key);
    if (!r) {
      r = {
        rateBps,
        atLeast,
        autoLend: 0n,
        autoLendSlots: 0,
        instant: 0n,
        longest: null,
        offers: 0n,
        offerCount: 0,
        signed: 0n,
        signedCount: 0,
        total: 0n,
        cumulative: 0n,
      };
      rows.set(key, r);
    }
    return r;
  };
  let idleSlots = 0;
  let lenders = 0;
  if (answer.autoLend.state === 'shown') {
    const ar = answer.autoLend.ranges.find((x) => x.key === range);
    idleSlots = ar?.idleSlots ?? 0;
    lenders = ar?.lenders ?? 0;
    for (const lv of ar?.levels ?? []) {
      const r = row(lv.rateBps, lv.atLeast);
      r.autoLend += BigInt(lv.amount);
      r.autoLendSlots += lv.slots;
      r.instant += BigInt(lv.instantAmount);
      r.longest = { min: lv.longestMinDays, max: lv.longestMaxDays };
    }
  }
  for (const [part, put] of [
    [answer.offers, (r: MarketLadderRow, a: bigint, n: number) => ((r.offers += a), (r.offerCount += n))],
    [answer.signed, (r: MarketLadderRow, a: bigint, n: number) => ((r.signed += a), (r.signedCount += n))],
  ] as const) {
    if (part.state !== 'shown') continue;
    for (const lv of part.ranges.find((x) => x.key === range)?.levels ?? []) {
      put(row(lv.rateBps, lv.atLeast), BigInt(lv.amount), lv.count);
    }
  }
  const out = [...rows.values()].sort((a, b) => a.rateBps - b.rateBps || Number(a.atLeast) - Number(b.atLeast));
  let run = 0n;
  let linked = 0n;
  for (const r of out) {
    r.total = r.autoLend + r.offers + r.signed;
    if (r.atLeast) linked += r.total;
    else run += r.total;
    r.cumulative = run;
  }
  return {
    rows: out,
    left: {
      autoLend: answer.autoLend.state === 'shown' ? null : answer.autoLend.state,
      offers: answer.offers.state === 'shown' ? null : answer.offers.state,
      signed: answer.signed.state === 'shown' ? null : answer.signed.state,
    },
    idleSlots,
    lenders,
    linked,
  };
}
