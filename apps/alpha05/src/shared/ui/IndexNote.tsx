import { useCopy } from '../copy/useCopy';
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
