import { PlaceIcon } from '../../shared/ui/Icon';
import { useFilters } from './useFilters';
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { useCopy } from '../../shared/copy/useCopy';
import { useScreenChain } from '../../shared/reads/chainRead';
import { Markets } from '../../shared/markets/PairBrowser';
import { MarketDetail } from '../../shared/markets/MarketDetail';
import { pairQuery, urlPair } from '../../shared/markets/orders';

export function MarketsPage() {
  const { text } = useCopy();
  const { address } = useAccount();
  const chain = useScreenChain();
  const { q, navigate: set, change } = useFilters();
  const pair = urlPair(q, chain.chainId);
  const borrow = q.get('side') !== 'lend';
  return <main className="page">
    <div className="market-bar journey-bar">
      <h1><PlaceIcon place="/markets" size={27} />{text('orders.markets')}</h1>
      <div className="market-modes">
        <button type="button" aria-pressed={borrow} onClick={() => change('side', 'borrow')}>{text('orders.borrow')}</button>
        <button type="button" aria-pressed={!borrow} onClick={() => change('side', 'lend')}>{text('orders.lend')}</button>
      </div>
      {!pair && <Link className="btn" to={'/orders?side=' + (borrow ? 'borrow' : 'lend')}>{text('orders.individual')}</Link>}
    </div>
    <div className="pair-browser">
      {!pair && (q.has('lending') || q.has('collateral')) && <p role="alert">{text('orders.invalid')}</p>}
      {pair ? <MarketDetail chain={chain} viewer={address} pair={{ ...pair, days: [] }} borrow={borrow}
        dateFilter={{ value: q.get('date') ?? '', change: d => change('date', d) }}
        close={() => set({ side: borrow ? 'borrow' : 'lend' })} /> :
        <Markets chain={chain} viewer={address} borrow={borrow}
          select={m => set(pairQuery(m, chain.chainId, borrow))} />}
    </div>
  </main>;
}
