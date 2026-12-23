/**
 * The block one run checks a chain at (#4430). Both sides must be read at the
 * same block, or every event between the two reads is a false difference. The
 * block is the indexer's own `lastBlock` from `/health/ingest`: the index's
 * answers describe the chain through that block, and the chain is read there.
 *
 * Two cases leave that block:
 *   - the index is behind the chain by more than STALE_INDEX_SECONDS, or has
 *     no cursor: that is itself a finding, and the check reads the chain at
 *     its latest block (the index is then compared against the chain as it is
 *     now, which is what a user of the index is shown);
 *   - the checker's node is behind the index: the block does not exist yet
 *     for this node, so the chain is left unchecked this run and says so.
 * How far behind is the time between the index's block and the latest one, as
 * the chain dates them. The age the index reports is of its last write, which
 * a rebuild working through old blocks keeps recent; an old or unknown one
 * still counts as behind, since then nothing is known to be writing.
 * A node that no longer holds the state of the pinned block is found at the
 * first read (`stateGone`), and the chain is left unchecked the same way.
 */
import type { Finding, IndexChainHealth } from './types';

/** Thirty minutes: an index further behind than this is reported and not pinned to. */
export const STALE_INDEX_SECONDS = 1800;

export type Pin =
  | { block: bigint; timestamp: bigint; source: 'index' | 'latest'; finding: Finding | null }
  | { unchecked: string };

export interface BlockTime {
  number: bigint;
  timestamp: bigint;
}

/** `timeOf` reads a block's own time from the checker's node. */
export async function choosePin(chainId: number, health: IndexChainHealth | undefined, latest: BlockTime, timeOf: (block: bigint) => Promise<bigint>): Promise<Pin> {
  const atLatest = (key: string, text: string): Pin => ({
    block: latest.number,
    timestamp: latest.timestamp,
    source: 'latest',
    finding: { key: `index:${chainId}:${key}`, kind: 'index-stale', text: `${text}; checked at the latest block` },
  });
  if (!health || health.lastBlock === null) return atLatest('no-cursor', 'the index reports no last block for this chain');
  const over = `over ${STALE_INDEX_SECONDS / 60} minutes`;
  if (health.ageSeconds === null) return atLatest('stale', `the index's last block ${health.lastBlock} was written at an unknown time`);
  if (health.ageSeconds > STALE_INDEX_SECONDS) {
    return atLatest('stale', `the index's last block ${health.lastBlock} was written ${Math.round(health.ageSeconds / 60)} minutes ago (${over})`);
  }
  const block = BigInt(health.lastBlock);
  if (block > latest.number) {
    return { unchecked: `the checker's node is at block ${latest.number}, behind the index's ${block}` };
  }
  const timestamp = await timeOf(block);
  const behind = latest.timestamp - timestamp;
  if (behind > BigInt(STALE_INDEX_SECONDS)) {
    return atLatest('stale', `the index's last block ${block} is ${behind / 60n} minutes behind the chain (${over})`);
  }
  return { block, timestamp, source: 'index', finding: null };
}
