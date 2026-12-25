import { CollateralConcentrationFacetABI } from '@vaipakam/contracts/abis';
import type { Abi } from 'viem';
import { type ReactNode, lazy, Suspense, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { collateralRoom, type Exposure } from './capacity';
import { pairQuery } from './orders';
import { useQuery } from '@tanstack/react-query';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { LADDER_PAGES, deskLadder, readMarketBook, readMarkets, type DeskStep, type Market } from '../desk/markets';
import { DAY, dailyRates, comparisonRange, readHistory } from './history';
import { useBookLinks } from '../offers/bookLinks';
import { worldKey } from '../reads/identityKey';
import { assetName, tokenAmount, useTokenMeta } from '../reads/tokens';
import { useWorldRail } from '../reads/world/WorldRailContext';
import { indexCurrent } from '../reads/world/ingestHealth';
import { formatBps, formatUtcDate, shortAddress } from '../ui/format';
import { IndexNote, NoneFound } from '../ui/IndexNote';
import { useNow } from '../ui/useNow';
import { intentMatching, intentTermDays, readLenderIntents, standingReady } from '../offers/intents';
import { useChainRead } from '../reads/chainRead';
import { fitsWindow, dateForDays, daysInWindow, WINDOW_MAX } from './window';
import { DurationChart } from './DurationChart';
import type { PairMarket } from './pairs';

const RateCanvas = lazy(() => import('./RateCanvas').catch(() => ({ default: ChartUnavailable })));
const PriceSources = lazy(() => import('./PriceSources').then((m) => ({ default: m.PriceSources }), () => ({ default: PricesUnavailable })));
function PricesUnavailable() {
  const { text } = useCopy();
  return <p>{text('priceSources.failed')}</p>;
}
function ChartUnavailable() {
  const { text } = useCopy();
  return <p>{text('markets.tableFallback')}</p>;
}

type Pair = Pick<Market, 'lending' | 'collateral'>;
type Term = Pair & Pick<Market, 'durationDays'>;

export function MarketDetail({ pair, chain, viewer, borrow, close, applyDate, dateFilter, initialDate, ticket }: {
  ticket?: { sides: ReactNode; render: (days: number | null) => ReactNode };
  initialDate?: string;
  dateFilter?: { value: string; change: (v: string) => void };
  pair: Pair & Pick<PairMarket, 'days'>; chain: SupportedChain; viewer?: `0x${string}`; applyDate?: (date: string) => void; borrow: boolean; close: () => void;
}) {
  const { text, format } = useCopy();
  const clock = useNow();
  const [localDate, setLocalDate] = useState(initialDate ?? '');
  const date = dateFilter?.value ?? localDate;
  const setDate = dateFilter?.change ?? setLocalDate;
  const windowDays = daysInWindow(date, clock);
  const [prices, setPrices] = useState(false);
  const meta = useTokenMeta([pair.lending, pair.collateral]).data;
  const market = { lending: pair.lending, collateral: pair.collateral, durationDays: pair.days[0] ?? 30 };
  const world = useWorldRail();
  const quotes = useQuery({
    queryKey: worldKey(chain.chainId, 'deskMarkets'),
    queryFn: () => readMarkets(world.indexer, chain.chainId),
    enabled: world.indexer.origin !== null, staleTime: 30000, refetchInterval: 60000, retry: 1,
  });
  const stale = quotes.isError || quotes.data?.truncated || !!quotes.data?.unread || !indexCurrent(world.freshnessFor(chain.chainId));
  return <section className="market-panel market-detail" data-testid="market-detail">
    <div className="market-bar">
      <button type="button" className="btn" onClick={close}>{text('markets.back')}</button>
      <h2><bdi>{assetName(pair.lending, meta)}</bdi> / <bdi>{assetName(pair.collateral, meta)}</bdi></h2>
      <span className="badge">{chain.name}</span>
    </div>
    <div className="market-bar">
      <small>{shortAddress(pair.lending)} / {shortAddress(pair.collateral)}</small>
      <Link to={'/orders?' + pairQuery(pair, chain.chainId, borrow, date)}>{text('orders.individual')}</Link>
      {ticket && <a className="market-jump" href="#market-rates">{text('markets.agreedApr')}</a>}
      {viewer && !dateFilter && <a href={borrow ? '#borrownow-form-title' : '#lend-offer-open'}>{text(borrow ? 'markets.toBorrow' : 'markets.toLend')}</a>}
    </div>
    <div className={ticket ? 'market-workspace' : 'market-stack'}>
      <div className={ticket ? 'market-ticket' : 'market-stack'}>
        {ticket?.sides}
        <div className="market-bar market-window">
          <label>{text(ticket ? 'markets.orderTerm' : borrow ? 'markets.needUntil' : 'markets.dueBy')} <input type="date" data-testid="book-date"
            min={dateForDays(clock, 1)} max={dateForDays(clock, WINDOW_MAX)} value={date} onChange={(e) => setDate(e.target.value)} /></label>
          {date && <button type="button" className="btn" onClick={() => setDate('')}>{text('markets.clearDate')}</button>}
          {windowDays && applyDate && <button className="btn btn-primary" type="button" onClick={() => {
            applyDate(date);
            requestAnimationFrame(() => document.getElementById(borrow ? 'borrownow-form-title' : 'autolend-form-title')?.scrollIntoView());
          }}>{text(borrow ? 'markets.applyBorrow' : 'markets.applyLend')}</button>}
        </div>
        <p role="status">{!date ? text(ticket ? 'markets.pickDate' : 'markets.viewOnly') : windowDays ?
          format(borrow ? 'markets.borrowWindow' : 'markets.lendWindow', { days: windowDays === 1 ? text('markets.oneDay') : format('markets.dayCount', { n: String(windowDays) }) }) : text('markets.waitDate')}</p>
        {ticket && <>
          {windowDays && <div className="market-term">
            <strong>{text('markets.duration')} · {windowDays === 1 ? text('markets.oneDay') : format('markets.dayCount', { n: String(windowDays) })}</strong>
            <small>{text('markets.durationHintDate')}</small>
          </div>}
          <Capacity chain={chain} collateral={pair.collateral} />
          {ticket.render(windowDays)}
          <Link to={borrow ? '/borrow' : '/lend'} state={{ market: pairQuery(pair, chain.chainId, borrow, date).toString() }}>
            {text(borrow ? 'markets.guidedBorrow' : 'markets.guidedLend')}
          </Link>
        </>}
      </div>
      <div className="market-stack" id={ticket ? 'market-rates' : undefined}>
        {stale && <p role="status">{text('markets.partial')}</p>}
        <IndexNote chainId={chain.chainId} />
        <div className="market-columns">
          <div className="market-chart">
            <div className="market-modes" role="group" aria-label={text('priceSources.group')}>
              <button type="button" aria-pressed={!prices} onClick={() => setPrices(false)}>{text('priceSources.ratesTab')}</button>
              <button type="button" aria-pressed={prices} onClick={() => setPrices(true)} data-testid="market-prices">{text('priceSources.tab')}</button>
            </div>
            {prices ? <Suspense fallback={<p>{text('priceSources.reading')}</p>}>
              <PriceSources chain={chain} lending={pair.lending} collateral={pair.collateral} />
            </Suspense> : <History market={pair} windowDays={windowDays} />}
          </div>
          {date && !windowDays ? null :
            <Depth chain={chain} market={market} windowDays={windowDays} borrow={borrow} viewer={viewer} />}
        </div>
      </div>
    </div>
  </section>;
}

function Capacity({ chain, collateral }: { chain: SupportedChain; collateral: Pair['collateral'] }) {
  const { text, format } = useCopy();
  const meta = useTokenMeta([collateral]).data;
  const read = useChainRead(['marketExposure', collateral], c => c.readContract({
    address: chain.diamondAddress, abi: CollateralConcentrationFacetABI as Abi,
    functionName: 'getExposure', args: [collateral],
  }) as Promise<Exposure>, { chain });
  const room = collateralRoom(read.data, read.error !== null);
  if (room === 'stopped') return <div className="market-stop" role="alert">
    <strong>{format('markets.capacityStopped', { asset: assetName(collateral, meta) })}</strong>
    {read.error !== null && <p>{text('markets.capacityRefreshFailed')}</p>}
  </div>;
  return <details className="market-capacity">
    <summary>{text('markets.capacity')} ⓘ
      <strong>{room === null ? text('markets.capacityUnknown') : room === 0n ? text('markets.capacityFull') :
        format('markets.capacityLeft', { amount: tokenAmount(room, collateral, meta, format, true) })}</strong>
    </summary>
    <p>{text('markets.capacityInfo')}</p>
  </details>;
}

function History({ market, windowDays }: { market: Pair; windowDays: number | null }) {
  const { text, format } = useCopy();
  const world = useWorldRail();
  const meta = useTokenMeta([market.lending]).data;
  const [candles, setCandles] = useState(false);
  const [duration, setDuration] = useState(false);
  const today = Math.floor(useNow(60000) / (DAY * 1000)) * DAY;
  const off = world.indexer.origin === null;
  const { data, isError } = useQuery({
    queryKey: worldKey(world.chainId, 'pairHistory', market.lending, market.collateral, today),
    queryFn: ({ signal }) => readHistory(world.indexer, world.chainId, market, today, signal),
    enabled: !off, staleTime: 30000, refetchInterval: 60000, retry: 1,
  });
  const days = useMemo(() => dailyRates(data?.loans ?? [], windowDays), [data, windowDays]);
  const range = windowDays && comparisonRange(windowDays);
  if (!data) return <p role="status">{text(off || isError ? 'markets.noHistory' : 'desk.chartReading')}</p>;
  return <>
    <div className="market-bar">
      <h3>{text('markets.agreedApr')}</h3>
      <div className="market-modes" role="group" aria-label={text('markets.agreedApr')}>
        <button type="button" aria-pressed={!duration} onClick={() => setDuration(false)}>{text('markets.overTime')}</button>
        <button type="button" aria-pressed={duration} onClick={() => setDuration(true)}>{text('markets.byDuration')}</button>
      </div>
    </div>
    <small>{text(duration ? 'markets.durationHint' : 'markets.historyHint')}</small>
    {(isError || data.truncated) && <p role="status">{text('desk.chartTipPartial')}</p>}
    {data.excluded > 0 && <p>{format('markets.excluded', { n: String(data.excluded) })}</p>}
    {!days.length ? <p className="market-empty">{data.excluded || data.truncated ? text('markets.noHistory') : <NoneFound chainId={world.chainId}>{text('desk.chartNone')}</NoneFound>}</p> : <>
      {range && <small role="status" className="market-comparison">
        {format('markets.similar', { days: range.min === range.max ? String(range.min) : range.min + '–' + range.max })}
        {!days.some(d => d.similar) && ' ' + text('markets.noSimilar')}
      </small>}
      {duration ? <DurationChart loans={data.loans} lending={market.lending} windowDays={windowDays} /> : <>
      <label className="market-candles">
        <input type="checkbox" checked={candles} onChange={e => setCandles(e.target.checked)} />
        {text('markets.candles')}
      </label>
      {candles && <small>{text('markets.candleHint')}</small>}
      <Suspense fallback={<p>{text('desk.chartReading')}</p>}>
        <RateCanvas lending={market.lending} days={days} today={today} candles={candles} />
      </Suspense>
      <details>
        <summary>{text('desk.chartTable')}</summary>
        {[...days].reverse().map(d => <p key={d.t}>
          <strong>{formatUtcDate(d.t)}</strong> · {format('markets.allApr', { rate: formatBps(d.apr) })}<br />
          {candles && <>{format('desk.chartTipRates', { open: formatBps(d.open), high: formatBps(d.high), low: formatBps(d.low), close: formatBps(d.close) })}<br /></>}
          {d.similar && <span className="market-comparison">{format('markets.matchApr', { rate: formatBps(d.similar.apr), n: String(d.similar.count) })}<br /></span>}
          {format('desk.chartTipFills', { count: String(d.count) })} · {tokenAmount(d.volume, market.lending, meta, format)}
        </p>)}
      </details>
      </>}
    </>}
  </>;
}

function Depth({ chain, market, windowDays, borrow, viewer }: {
  chain: SupportedChain; market: Term; windowDays: number | null; borrow: boolean; viewer?: `0x${string}`;
}) {
  const { text, format } = useCopy();
  const world = useWorldRail();
  const off = world.indexer.origin === null;
  const now = useNow();
  const meta = useTokenMeta([market.lending, market.collateral]).data;
  const [pages, setPages] = useState(LADDER_PAGES);
  const { data, isError } = useQuery({
    queryKey: worldKey(chain.chainId, 'pairDepth', market.lending, market.collateral, pages),
    queryFn: () => readMarketBook(world.indexer, chain.chainId,
      { lending: market.lending, collateral: market.collateral }, pages),
    enabled: !off, staleTime: 30000, refetchInterval: 60000, retry: 1,
  });
  const listed = data?.rows ?? [];
  const rows = listed.filter((r) => fitsWindow(r, windowDays, borrow, viewer));
  const links = useBookLinks(chain, rows);
  const ladder = data && deskLadder(rows, market, now / 1000, links.data, () => true);
  const funding = useChainRead(['marketFunding'], (c) => readLenderIntents(c, chain.diamondAddress), { chain, enabled: borrow });
  const fund = funding.error === null ? funding.data : null;
  const at = BigInt(Math.floor(now / 1000));
  const standing = fund && intentMatching(fund) === 'on' ?
    standingReady(fund.intents.filter((i) => i.acceptsProRata && intentTermDays(i, at > fund.at ? at : fund.at) >= (windowDays ?? 1)),
      market.lending, market.collateral, fund.at, { limited: false, unavailable: fund.pausedOwners, exclude: viewer }) : null;
  const largest = ladder ? [...ladder.asks, ...ladder.bids].reduce((max, s) => s.open > max ? s.open : max, 1n) : 1n;
  const side = (steps: DeskStep[], ask: boolean) => {
    return <div className="market-side" data-ask={ask}>
      <h4>{text(ask ? 'markets.asks' : 'markets.bids')}</h4>
      {!steps.length && windowDays === null && <p><NoneFound chainId={chain.chainId}>{text(ask ? 'desk.noAsk' : 'desk.noBid')}</NoneFound></p>}
      {!steps.length && windowDays !== null && <p>{text('markets.noWindow')}</p>}
      {steps.map((s) => <div key={String(s.rateBps)}><div className="market-level">
        <span aria-hidden="true" style={{ width: Number(s.open * 10000n / largest) / 100 + '%' }} />
        <strong>{formatBps(s.rateBps)}%</strong><span>{tokenAmount(s.open, market.lending, meta, format)}</span>
      </div>
        <small>{format('markets.terms', { days: [...new Set(s.offers.map((r) => Number(r.durationDays)))].sort((a,b) => a-b).join(', ') })}</small>
      </div>)}
    </div>;
  };
  return <div className="market-depth">
    <h3>{text('markets.depth')}</h3>
    {off || isError ? <p>{text('markets.noBook')}</p> : !data || !ladder ? <p>{text('desk.ladderReading')}</p> : <>
      {(data.more || data.unread > 0 || (windowDays !== null && listed.some((r) => r.useFullTermInterest === undefined)) || rows.some((r) => (links.data?.get(String(r.id)) ?? 'unread') === 'unread')) && <p>{text('markets.partial')}</p>}
      {(windowDays === null || borrow) && side(ladder.asks, true)}
      {(windowDays === null || !borrow) && side(ladder.bids, false)}
      {data.more && <button className="btn" type="button"
        onClick={() => setPages((n) => n + LADDER_PAGES)}>{text('markets.moreOrders')}</button>}
      <small>{text('markets.depthHint')}</small>
    </>}
    {borrow && <div><h4>{text('markets.auto')}</h4>
        {standing && <p>{format('markets.standing', { count: String(standing.lenders), amount: tokenAmount(standing.largest, market.lending, meta, format) })}</p>}
        {standing && <small>{text('markets.unpriced')}</small>}
        {!fund || intentMatching(fund) !== 'on' || funding.error || BigInt(fund.scanned) < fund.total ?
          <small>{text('markets.partial')}</small> : !standing && <small>{text('markets.noWindow')}</small>}
      </div>}
    {windowDays !== null && <small>{text(borrow ? 'markets.checkBorrow' : 'markets.checkLend')}</small>}
  </div>;
}
