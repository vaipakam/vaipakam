/**
 * What one hourly run reports (#4430): the problems that reach the ops chat,
 * and the public summary written beside the per-chain status files.
 *
 * A problem is either a difference seen twice running, or a chain the run
 * could not check in this run and the one before (an unreadable node or index
 * is not a difference, but two hours without a check is worth knowing).
 */
import type { ChainStatus } from './run';

export interface Problem {
  key: string;
  text: string;
}

/**
 * The reason a chain is out of the checker's scope, not unchecked: the indexer
 * reports it but the bundle has no deployment for it, so there is nothing on
 * chain to compare. Its line is still written; it is never a problem here
 * (the ingest probe owns the indexer's own configuration).
 */
export const NO_DEPLOYMENT = 'no deployment in the bundle';

export function problems(current: readonly ChainStatus[], previous: ReadonlyMap<number, ChainStatus>): Problem[] {
  const out: Problem[] = [];
  for (const s of current) {
    for (const f of s.findings) {
      if (s.confirmed.includes(f.key)) out.push({ key: f.key, text: `${s.name}: ${f.text} (since ${f.since})` });
    }
    const before = previous.get(s.chainId);
    if (s.unchecked[0] === NO_DEPLOYMENT) continue;
    if (s.checked === null && before && before.checked === null) {
      out.push({ key: `unchecked:${s.chainId}`, text: `${s.name}: not checked two runs running (${s.unchecked.join('; ')})` });
    }
  }
  return out;
}

/** The public summary: one line per chain, newest run only. */
export function summary(current: readonly ChainStatus[], at: string): { checkedAt: string; lines: string[]; chains: number[] } {
  return { checkedAt: at, lines: current.map((s) => s.line), chains: current.map((s) => s.chainId) };
}

/** A key as one output token: nothing that could break the output format. */
export const safeKey = (k: string): string => k.replace(/[^0-9A-Za-z_.:/-]/g, '?');
