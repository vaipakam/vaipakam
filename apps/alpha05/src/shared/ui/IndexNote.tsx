import type { ReactNode } from 'react';
import { useCopy } from '../copy/useCopy';
import { indexWhole } from '../reads/world/ingestHealth';
import { useWorldRail } from '../reads/world/WorldRailContext';
import { formatCount } from './format';

/**
 * The plain notice a world list carries (#3733) while the index it was read
 * from rebuilds that network's records or is many blocks behind the chain, so
 * that a short or empty list is not taken for all there is. The page's
 * freshness line gives the reason; nothing is drawn otherwise.
 */
export function IndexNote({ chainId }: { chainId: number }) {
  const { text, format } = useCopy();
  const f = useWorldRail().freshnessFor(chainId);
  if (f.kind !== 'rebuilding' && f.kind !== 'behind') return null;
  return (
    <p className="tier-a" role="status" data-testid="index-note" data-index={f.kind}>
      {f.kind === 'rebuilding' ? text('rail.listRebuilding') : format('rail.listBehind', { blocks: formatCount(f.lagBlocks) })}
    </p>
  );
}

/** Whether the index says that it holds all of the network's records up to its
 *  scan. Every "there is none" and "that is all" about a list read from the
 *  index depends on it. */
export function useIndexWhole(chainId: number): boolean {
  return indexWhole(useWorldRail().freshnessFor(chainId));
}

/**
 * The words of an empty list read from the index: the list's own words when
 * the index holds all of the network's records, and otherwise only that
 * nothing has been found so far.
 */
export function NoneFound({ chainId, children }: { chainId: number; children: ReactNode }) {
  const { text } = useCopy();
  return <>{useIndexWhole(chainId) ? children : text('rail.noneSoFar')}</>;
}
