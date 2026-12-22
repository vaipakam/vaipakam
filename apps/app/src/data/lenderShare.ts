/**
 * #4145 part 2b — the wallet's own share of money lent over a statement's
 * period, as the indexer serves it, CHECKED by the shared parser before
 * anything renders.
 *
 *   GET /statements/{address}/lender-share?chainId=&from=&to=
 *     apps/indexer/src/statement/lenderShareRoute.ts
 *
 * Past facts about the wallet's own money only. The parser
 * (`@vaipakam/lib/lenderOwnShareAnswer`) recomputes each share from the two
 * sums the answer carries and refuses an answer for another wallet, network
 * or period, so the page never shows a figure its own sums do not give.
 */
import {
  LenderOwnShareAnswerError,
  parseLenderOwnShareAnswer,
  type LenderOwnShareAnswer,
} from '@vaipakam/lib/lenderOwnShareAnswer';
import { indexerOrigin } from '../lib/endpoints';
import { periodSeconds, type StatementPeriod } from '../lib/statement';
import { offChainFetch } from '../lib/offChainNetwork';

/** The read walks the wallet's whole lending history, so it gets the statement's longer budget. */
const TIMEOUT_MS = 20_000;

/** The refusals the indexer names for this read. */
export type LenderShareRefusal = 'index-incomplete' | 'history-too-busy';

export type LenderShareRead =
  | { kind: 'answer'; answer: LenderOwnShareAnswer }
  | { kind: 'refused'; refusal: LenderShareRefusal }
  | { kind: 'unavailable' }
  | { kind: 'malformed'; part: string };

export interface LenderShareQuery {
  chainId: number;
  address: string;
  period: StatementPeriod;
}

export function lenderSharePath(q: LenderShareQuery): string {
  const sp = new URLSearchParams({ chainId: String(q.chainId), from: q.period.from, to: q.period.to });
  return `/statements/${q.address.toLowerCase()}/lender-share?${sp.toString()}`;
}

/** The pure half of the read: a response's status and body, checked against the request. */
export function checkLenderShare(status: number, body: unknown, q: LenderShareQuery): LenderShareRead {
  const bounds = periodSeconds(q.period);
  if (bounds === null) return { kind: 'unavailable' };
  if (status !== 200) {
    const name = (body as { error?: unknown } | null)?.error;
    if (name === 'index-incomplete' || name === 'history-too-busy') return { kind: 'refused', refusal: name };
    return { kind: 'unavailable' };
  }
  try {
    return {
      kind: 'answer',
      answer: parseLenderOwnShareAnswer(body, { chainId: q.chainId, wallet: q.address, ...bounds }),
    };
  } catch (err) {
    if (err instanceof LenderOwnShareAnswerError) return { kind: 'malformed', part: err.part };
    throw err;
  }
}

export async function fetchLenderShare(q: LenderShareQuery): Promise<LenderShareRead> {
  const root = indexerOrigin(import.meta.env);
  if (root === null) return { kind: 'unavailable' };
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await offChainFetch(root + lenderSharePath(q), { headers: { Accept: 'application/json' }, signal: ac.signal });
    const body: unknown = await res.json().catch(() => null);
    return checkLenderShare(res.status, body, q);
  } catch {
    return { kind: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}
