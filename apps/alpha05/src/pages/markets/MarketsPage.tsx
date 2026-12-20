import { holdsFlow, useTxEntries } from '../../shared/tx/txStore';
import { useOwnStateClient } from '../../chain/ownRail';
import { OrderTicket } from '../desk/OrderTicket';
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
  const copy = useCopy();
  const { text } = copy;
  const own = useOwnStateClient();
  const { address } = useAccount();
  const chain = useScreenChain();
  const { q, navigate: set, change } = useFilters();
  const pair = urlPair(q, chain.chainId);
  const borrow = q.get('side') !== 'lend';
  const date = q.get('date') ?? '';
  const side = borrow ? 'borrower' : 'lender';
  // A day can roll over during wallet prompts. Keep the submitted term
  // reachable from the original URL until its receipt is dismissed.
  const prefix = ['markets', chain.chainId, pair?.lending, pair?.collateral, side, encodeURIComponent(date), address, ''].join(':');
  const held = useTxEntries().find(([key, entry]) => key.startsWith(prefix) && holdsFlow(entry.phase));
  const heldDays = held ? Number(held[0].slice(prefix.length).split('.')[0]) : null;
  const sides = <div className="market-modes" role="group" aria-label={text('ticket.sideLabel')}>
    <button type="button" aria-pressed={borrow} onClick={() => change('side', 'borrow')}>{text('orders.borrow')}</button>
    <button type="button" aria-pressed={!borrow} onClick={() => change('side', 'lend')}>{text('orders.lend')}</button>
  </div>;
  return <main className="page">
    <div className="market-bar journey-bar">
      <h1><PlaceIcon place="/markets" size={27} />{text('orders.markets')}</h1>
      {!pair && sides}
      {!pair && <Link className="btn" to={'/orders?side=' + (borrow ? 'borrow' : 'lend')}>{text('orders.individual')}</Link>}
    </div>
    <div className="pair-browser">
      {!pair && (q.has('lending') || q.has('collateral')) && <p role="alert">{text('orders.invalid')}</p>}
      {pair ? <MarketDetail chain={chain} viewer={address} pair={{ ...pair, days: [] }} borrow={borrow}
        ticket={{ sides, render: windowDays => {
          const days = heldDays ?? windowDays;
          if (!days) return null;
          const flowKey = prefix + days;
          return <OrderTicket
            key={flowKey}
            market={{ ...pair, durationDays: days }} marketLabel="" inline={{ side, flowKey }}
            own={own} worldChainId={chain.chainId} copy={copy} />;
        } }}
        dateFilter={{ value: date, change: d => change('date', d) }}
        close={() => set({ side: borrow ? 'borrow' : 'lend' })} /> :
        <Markets chain={chain} viewer={address} borrow={borrow}
          select={m => set(pairQuery(m, chain.chainId, borrow))} />}
    </div>
  </main>;
}
