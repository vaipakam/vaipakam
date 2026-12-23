/**
 * #4145 — how long lender offers on one pair took to fill, as the indexer
 * serves it, CHECKED by the shared parser before anything renders.
 *
 *   GET /lenders/wait?chainId=&lendingAsset=&collateralAsset=
 *     apps/indexer/src/lenderWaitRoutes.ts
 *
 * Past facts only. The answer states its own rule, and a malformed answer is
 * stated as unavailable, never rendered as a figure: the parser
 * (`@vaipakam/lib/lenderWaitAnswer`) is the one the indexer's tests run real
 * rows through, so the app and the index cannot read the shape differently.
 */
import {
  LenderWaitAnswerError,
  parseLenderWaitAnswer,
  type LenderWaitAnswer,
} from '@vaipakam/lib/lenderWaitAnswer';
import {
  AutoLendShareAnswerError,
  parseAutoLendShareAnswer,
  type AutoLendShareAnswer,
} from '@vaipakam/lib/autoLendShareAnswer';
import { getJson } from './indexer';

/** What the page can say: the checked answer, or why there is none. */
export type LenderWaitRead =
  | { kind: 'answer'; answer: LenderWaitAnswer }
  | { kind: 'unavailable' }
  | { kind: 'malformed'; part: string };

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** True when both assets are addresses the read can ask about. */
export function lenderWaitAskable(lendingAsset: string, collateralAsset: string): boolean {
  return (
    ADDRESS.test(lendingAsset) &&
    ADDRESS.test(collateralAsset) &&
    lendingAsset.toLowerCase() !== collateralAsset.toLowerCase() &&
    // A basket's collateral is no one asset, so there is no pair to ask about.
    !/^0x0{40}$/.test(collateralAsset)
  );
}

/** Read one pair's figure and check it against the request. */
export async function fetchLenderWait(
  chainId: number,
  lendingAsset: string,
  collateralAsset: string,
): Promise<LenderWaitRead> {
  const q = new URLSearchParams({
    chainId: String(chainId),
    lendingAsset: lendingAsset.toLowerCase(),
    collateralAsset: collateralAsset.toLowerCase(),
  });
  const body = await getJson<unknown>(`/lenders/wait?${q.toString()}`);
  if (body === null) return { kind: 'unavailable' };
  return checkLenderWait(body, chainId, lendingAsset, collateralAsset);
}

/** The pure half of the read, so the tests run bodies through it. */
export function checkLenderWait(
  body: unknown,
  chainId: number,
  lendingAsset: string,
  collateralAsset: string,
): LenderWaitRead {
  try {
    return { kind: 'answer', answer: parseLenderWaitAnswer(body, { chainId, lendingAsset, collateralAsset }) };
  } catch (err) {
    if (err instanceof LenderWaitAnswerError) return { kind: 'malformed', part: err.part };
    throw err;
  }
}

/** A time to fill in whole units, largest two only: `{ d, h }`, `{ h, m }` or `{ m }`. */
export type WaitDuration =
  | { unit: 'under-minute' }
  | { unit: 'minutes'; m: number }
  | { unit: 'hours'; h: number; m: number }
  | { unit: 'days'; d: number; h: number };

/** Split seconds into the two largest units, rounding down (never overstated as faster). */
export function splitWaitSeconds(sec: number): WaitDuration {
  if (sec < 60) return { unit: 'under-minute' };
  const m = Math.floor(sec / 60);
  if (m < 60) return { unit: 'minutes', m };
  const h = Math.floor(m / 60);
  if (h < 24) return { unit: 'hours', h, m: m % 60 };
  return { unit: 'days', d: Math.floor(h / 24), h: h % 24 };
}

/** What the page can say about the Auto-lend share (#4145 part 2a). */
export type AutoLendShareRead =
  | { kind: 'answer'; answer: AutoLendShareAnswer }
  | { kind: 'unavailable' }
  | { kind: 'malformed'; part: string };

/** Read one lending asset's Auto-lend share and check it against the request. */
export async function fetchAutoLendShare(chainId: number, lendingAsset: string): Promise<AutoLendShareRead> {
  const q = new URLSearchParams({ chainId: String(chainId), lendingAsset: lendingAsset.toLowerCase() });
  const body = await getJson<unknown>(`/lenders/auto-lend-share?${q.toString()}`);
  if (body === null) return { kind: 'unavailable' };
  return checkAutoLendShare(body, chainId, lendingAsset);
}

/** The pure half of the read. */
export function checkAutoLendShare(body: unknown, chainId: number, lendingAsset: string): AutoLendShareRead {
  try {
    return { kind: 'answer', answer: parseAutoLendShareAnswer(body, { chainId, lendingAsset }) };
  } catch (err) {
    if (err instanceof AutoLendShareAnswerError) return { kind: 'malformed', part: err.part };
    throw err;
  }
}
