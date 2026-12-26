import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { readMarkets } from '../desk/markets';
import { intentMatching, readLenderIntents } from '../offers/intents';
import { useChainRead } from '../reads/chainRead';
import { worldKey } from '../reads/identityKey';
import { assetName, tokenAmount, useTokenMeta } from '../reads/tokens';
import { useWorldRail } from '../reads/world/WorldRailContext';
import { indexCurrent } from '../reads/world/ingestHealth';
import { formatBps, shortAddress } from '../ui/format';
import { IndexNote } from '../ui/IndexNote';
import { byRate, headline, pairMarkets, type PairMarket } from './pairs';
import { MarketDetail } from './MarketDetail';
import './pairs.css';

type Hex = `0x${string}`;
interface Props {
  chain: SupportedChain;
  borrow: boolean;
  viewer?: Hex;
  pair: { lending: Hex | null; collateral: Hex | null };
  initialDate?: string;
  applyDate?: (date: string) => void;
  onPick: (pair: { lending: Hex; collateral: Hex }) => void;
}

export function PairBrowser(props: Props) {
  const { text } = useCopy();
  const [open, setOpen] = useState(false);
  const { lending, collateral } = props.pair;
  const [detail, setDetail] = useState<Pick<PairMarket, 'lending' | 'collateral' | 'days'> | null>(
    props.initialDate && lending && collateral ? { lending, collateral, days: [] } : null,
  );
  const show = !props.viewer || open;
  if (detail && detail.lending === lending && detail.collateral === collateral) {
    return <div className="pair-browser" data-testid="pair-browser">
      <MarketDetail chain={props.chain} pair={detail} initialDate={props.initialDate} viewer={props.viewer} applyDate={props.applyDate} borrow={props.borrow}
        close={() => { setDetail(null); setOpen(true); }} />
    </div>;
  }
  return (
    <section className="pair-browser" data-testid="pair-browser">
      <div className="market-bar">
        {props.viewer && <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen(!open)}>
          {text(open ? 'markets.hide' : 'markets.browse')}
        </button>}
        {lending && collateral && <button type="button" className="btn" onClick={() => setDetail({ lending, collateral, days: [] })}>
          {text('markets.rates')}
        </button>}
      </div>
      {show && <Markets {...props} select={(m) => {
        props.onPick({ lending: m.lending, collateral: m.collateral });
        setDetail(m);
        setOpen(false);
      }} />}
    </section>
  );
}

const PAGE = 8;

export function Markets({ chain, borrow, viewer, select }: Pick<Props, 'chain' | 'borrow' | 'viewer'> & { select: (m: PairMarket) => void }) {
  const { text, format } = useCopy();
  const world = useWorldRail();
  const index = world.indexerFor(chain.chainId);
  const book = useQuery({
    queryKey: worldKey(chain.chainId, 'deskMarkets'),
    queryFn: () => readMarkets(index, chain.chainId),
    enabled: index.origin !== null,
    refetchInterval: 60_000, staleTime: 30_000, retry: 1,
  });
  const read = useChainRead(['marketFunding'], (client) => readLenderIntents(client, chain.diamondAddress), { chain, enabled: borrow });
  const funding = read.error === null && read.data && intentMatching(read.data) === 'on' ? read.data : null;
  const pairs = pairMarkets(book.data?.markets ?? [], borrow ? funding : null, viewer);
  const meta = useTokenMeta(pairs.flatMap((m) => [m.lending, m.collateral])).data;
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('rate');
  const [limit, setLimit] = useState(PAGE);
  const [list, setList] = useState(true);
  const query = search.trim().toLowerCase();
  const matches = pairs.filter((m) => {
    const value = [assetName(m.lending, meta), assetName(m.collateral, meta), m.key].join(' ').toLowerCase();
    return query.split(/\s+/).every((word) => value.includes(word));
  });
  const count = (m: PairMarket) => borrow ? m.offers : m.requests;
  matches.sort((a, b) => (sort === 'count' ? count(b) - count(a) : 0) || byRate(a, b, borrow));
  const loading = (index.origin !== null && book.isPending) || (borrow && read.state === 'reading');
  const incomplete = index.origin === null || book.isError || book.data?.truncated || book.data?.unread ||
    !indexCurrent(world.freshnessFor(chain.chainId)) ||
    (borrow && (read.error !== null || read.state === 'failed' || !funding || BigInt(funding.scanned) < funding.total));
  return (
    <div className="market-panel">
      <div className="market-bar">
        <h2>{text('markets.title')}</h2><span className="badge">{chain.name}</span>
      </div>
      {!loading && incomplete && <p className="tier-a" role="status">{text('markets.partial')}</p>}
      <IndexNote chainId={chain.chainId} />
      {loading && <p role="status">{text('markets.loading')}</p>}
      {pairs.length === 0 && !loading && <p>{text(incomplete ? 'markets.unavailable' : 'markets.empty')}</p>}
      {pairs.length > 0 && <>
        <p>{text(borrow ? 'markets.askHint' : 'markets.bidHint')}</p>
        <div className="market-bar">
          <input type="search" aria-label={text('markets.search')} placeholder={text('markets.search')} value={search}
            onChange={(e) => { setSearch(e.target.value); setLimit(PAGE); }} />
          <select value={sort} aria-label={text('markets.sort')} onChange={(e) => setSort(e.target.value)}>
            <option value="rate">{text(borrow ? 'markets.low' : 'markets.high')}</option>
            <option value="count">{text(borrow ? 'markets.mostOffers' : 'markets.mostRequests')}</option>
          </select>
          <button type="button" className="btn" onClick={() => setList(!list)}>{text(list ? 'markets.cards' : 'markets.list')}</button>
        </div>
        <p role="status">{format('markets.found', { count: String(matches.length) })}</p>
        <div className="market-grid" data-list={list}>
          {matches.slice(0, limit).map((m) => {
            const rate = headline(m, borrow);
            return <article key={m.key} className="market-pair">
              <div>
                <h3><bdi>{assetName(m.lending, meta)}</bdi> / <bdi>{assetName(m.collateral, meta)}</bdi></h3>
                <small>{shortAddress(m.lending)} / {shortAddress(m.collateral)}</small>
              </div>
              <div className="market-rate">
                <small>{text(borrow ? 'markets.floor' : 'markets.ceiling')}</small>
                <strong className={rate === null ? 'market-unpriced' : undefined}>{rate === null ? text('markets.noPosted') : formatBps(rate) + '%'}</strong>
              </div>
              <div>
                <span>{format(borrow ? 'markets.offers' : 'markets.requests', { count: String(count(m)) })}</span>
                {m.standing && <small>{format('markets.standing', { count: String(m.standing.lenders), amount: tokenAmount(m.standing.largest, m.lending, meta, format) })}</small>}
                <details>
                  <summary>{text('markets.details')}</summary>
                  {m.days.length > 0 && <p>{format('markets.terms', { days: [...m.days].sort((a,b) => a-b).join(', ') })}</p>}
                  {m.standing && <p>{format('markets.longest', { days: String(m.standing.maxDays) })}</p>}
                  <bdi>{m.lending}</bdi><br /><bdi>{m.collateral}</bdi>
                </details>
              </div>
              <button type="button" className="btn" onClick={() => select(m)}>{text('markets.select')}</button>
            </article>;
          })}
        </div>
        {limit < matches.length && <button className="btn" type="button" onClick={() => setLimit(limit + PAGE)}>{text('markets.more')}</button>}
      </>}
    </div>
  );
}
