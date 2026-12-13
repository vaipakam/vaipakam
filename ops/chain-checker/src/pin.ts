/**
 * The block one run checks a chain at (#4430). Both sides must be read at the
 * same block, or every event between the two reads is a false difference. The
 * block is the indexer's own `lastBlock` from `/health/ingest`: the index's
 * answers describe the chain through that block, and the chain is read there.
 *
 * Two cases leave that block:
 *   - the index is older than STALE_INDEX_SECONDS, or has no cursor: that is
 *     itself a finding, and the check reads the chain at its latest block (the
 *     index is then compared against the chain as it is now, which is what a
 *     user of the index is shown);
 *   - the checker's node is behind the index: the block does not exist yet
 *     for this node, so the chain is left unchecked this run and says so.
 * A node that no longer holds the state of the pinned block is found at the
 * first read (`stateGone`), and the chain is left unchecked the same way.
 */
import type { Finding, IndexChainHealth } from './types';

/** Thirty minutes: an index older than this is reported and not pinned to. */
export const STALE_INDEX_SECONDS = 1800;

export type Pin =
  | { block: bigint; source: 'index' | 'latest'; finding: Finding | null }
  | { unchecked: string };

export function choosePin(chainId: number, health: IndexChainHealth | undefined, latest: bigint): Pin {
  if (!health || health.lastBlock === null) {
    return {
      block: latest,
      source: 'latest',
      finding: { key: `index:${chainId}:no-cursor`, kind: 'index-stale', text: 'the index reports no last block for this chain; checked at the latest block' },
    };
  }
  if (health.ageSeconds === null || health.ageSeconds > STALE_INDEX_SECONDS) {
    const age = health.ageSeconds === null ? 'an unknown time' : `${Math.round(health.ageSeconds / 60)} minutes`;
    return {
      block: latest,
      source: 'latest',
      finding: {
        key: `index:${chainId}:stale`,
        kind: 'index-stale',
        text: `the index's last block ${health.lastBlock} is ${age} old (over ${STALE_INDEX_SECONDS / 60} minutes); checked at the latest block`,
      },
    };
  }
  const block = BigInt(health.lastBlock);
  if (block > latest) {
    return { unchecked: `the checker's node is at block ${latest}, behind the index's ${block}` };
  }
  return { block, source: 'index', finding: null };
}
