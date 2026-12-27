import { useQuery } from '@tanstack/react-query';
import { useAccount } from 'wagmi';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { readMarketBook } from '../desk/markets';
import { useBookLinks } from '../offers/bookLinks';
import { worldKey } from '../reads/identityKey';
import { useWorldRail } from '../reads/world/WorldRailContext';
import { formatBps } from '../ui/format';
import { useNow } from '../ui/useNow';
import { waitingRate } from './waitingRate';

type Hex = `0x${string}`;

/**
 * #4531 — a line under the rate when offers waiting on the other side of the
 * same pair and term already meet it. The rates come from the index's open
 * offers; when they cannot be read the line says so and names no figure.
 */
export function WaitingRates({ lender, chain, lending, collateral, durationDays, rateBps }: {
  lender: boolean; chain: SupportedChain; lending: Hex; collateral: Hex; durationDays: number; rateBps: bigint;
}) {
  const { text, format } = useCopy();
  const { address } = useAccount();
  const world = useWorldRail();
  const off = world.indexer.origin === null;
  const market = { lending, collateral, durationDays };
  const { data, isError } = useQuery({
    queryKey: worldKey(chain.chainId, 'waitingRates', lending.toLowerCase(), collateral.toLowerCase(), durationDays),
    queryFn: () => readMarketBook(world.indexerFor(chain.chainId), chain.chainId, market),
    enabled: !off,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: 1,
  });
  const links = useBookLinks(chain, data?.rows ?? []);
  const nowSec = Math.floor(useNow() / 1000);
  if (off || isError)
    return (
      <p className="tier-b" data-testid="waiting-rates" data-state="unread">
        {text('waitingRates.unread')}
      </p>
    );
  // The chain's word on which offers can be taken is still being read.
  if (data === undefined || (data.rows.length > 0 && links.state === 'reading')) return null;
  const w = waitingRate(data, market, address ?? '', nowSec, links.data, lender, rateBps);
  if (!w.crosses && !w.partial) return null;
  return (
    <p className={w.crosses ? 'tier-a' : 'tier-b'} data-testid="waiting-rates" data-state={w.crosses ? 'crosses' : 'partial'}>
      {w.crosses && format(lender ? 'waitingRates.lender' : 'waitingRates.borrower', { best: formatBps(w.bestBps!), rate: formatBps(rateBps) })}
      {w.partial && ` ${text('waitingRates.partial')}`}
    </p>
  );
}
