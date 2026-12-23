import { useOwnStateClient } from '../../chain/ownRail';
import { readMyOffers } from '../../shared/offers/myOffers';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { OwnStamp } from '../../shared/ui/OwnStamp';
import { useAccount } from 'wagmi';
import { PlaceIcon } from '../../shared/ui/Icon';
import { useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useFilters } from './useFilters';
import { Link } from 'react-router-dom';
import { useCopy } from '../../shared/copy/useCopy';
import { personalRole, autoOrder, fitsOrder, pairQuery, postedOrder, urlPair, type Order } from '../../shared/markets/orders';
import { dateForDays, daysInWindow, WINDOW_MAX } from '../../shared/markets/window';
import { readBookPage } from '../../shared/offers/book';
import { listedInBook, useBookLinks } from '../../shared/offers/bookLinks';
import { intentMatching, readLenderIntents } from '../../shared/offers/intents';
import { parseAmount } from '../../shared/post/postModel';
import { useScreenChain, useChainRead } from '../../shared/reads/chainRead';
import { worldKey } from '../../shared/reads/identityKey';
import { assetName, tokenAmount, useTokenMeta } from '../../shared/reads/tokens';
import { useWorldRail } from '../../shared/reads/world/WorldRailContext';
import { indexCurrent } from '../../shared/reads/world/ingestHealth';
import { formatBps, formatUtc, shortAddress } from '../../shared/ui/format';
import { IndexNote } from '../../shared/ui/IndexNote';
import { useNow } from '../../shared/ui/useNow';
import '../../shared/markets/pairs.css';

const PAGE = 20;
const types = ['all', 'borrow', 'offer', 'request', 'auto'] as const;

export function OrdersPage() {
  const { text, format } = useCopy();
  const chain = useScreenChain();
  const { chainId } = chain;
  const world = useWorldRail();
  const index = world.indexerFor(chainId);
  const now = useNow();
  const { address, status } = useAccount();
  const owner = status === 'connected' ? address?.toLowerCase() : undefined;
  const own = useOwnStateClient();
  const { q, navigate: set, change: update } = useFilters();
  const [limit, setLimit] = useState(PAGE);
  const param = (key: string) => q.get(key) ?? '';
  const change = (key: string, value: string) => {
    setLimit(PAGE);
    update(key, value);
  };
  const onlyMine = q.has('mine');
  const activeFilters = ['min', 'max', 'pro', 'partial', 'amount'].filter(key => q.has(key)).length;
  const [expanded, setExpanded] = useState(activeFilters > 0);
  const pair = urlPair(q, chainId);
  const badPair = !pair && (q.has('lending') || q.has('collateral'));
  const side = param('side') === 'lend' ? 'request' : types.find(t => t === param('side')) ?? 'all';
  const checkHeld = onlyMine && !!owner && side !== 'auto';
  const sameWallet = own?.chainId === chainId && own.account.toLowerCase() === owner;
  const inventory = useOwnRead(['offers', 'mine', chain.diamondAddress],
    client => readMyOffers(client, chain.diamondAddress, own!.account),
    { enabled: checkHeld && sameWallet });
  const current = checkHeld && sameWallet && inventory.error === null ? inventory.data : null;
  const held = new Set(current?.rows.filter(row => row.held && row.state === 'open').map(row => row.id));
  const role = (o: Order) => personalRole(o, owner, held);
  const date = param('date');
  const days = daysInWindow(date, now);
  const book = useInfiniteQuery({
    queryKey: worldKey(chainId, 'individualOrders', pair?.lending, pair?.collateral),
    queryFn: ({ pageParam }) => readBookPage(index, chainId, pageParam, 100, pair),
    initialPageParam: null as string | null, getNextPageParam: page => page.nextBefore,
    enabled: index.origin !== null && side !== 'auto', staleTime: 30000, refetchInterval: 60000, retry: 1,
  });
  const showAuto = side === 'all' || side === 'borrow' || side === 'auto';
  const read = useChainRead(['marketFunding'], c => readLenderIntents(c, chain.diamondAddress), { chain, enabled: showAuto });
  const fund = read.error === null && read.data && intentMatching(read.data) === 'on' ? read.data : null;
  const seconds = BigInt(Math.floor(now / 1000));
  const orders: Order[] = [];
  const seen = new Set<bigint>();
  for (const page of book.data?.pages ?? []) for (const row of page.rows) {
    const o = postedOrder(row, Number(seconds));
    if (o && !seen.has(row.id)) orders.push(o);
    seen.add(row.id);
  }
  if (showAuto && fund) for (const i of fund.intents) {
    if (fund.pausedOwners?.includes(i.owner.toLowerCase())) continue;
    const o = autoOrder(i, fund.at > seconds ? fund.at : seconds);
    if (o) orders.push(o);
  }
  const meta = useTokenMeta([...(pair ? [pair.lending, pair.collateral] : []), ...orders.flatMap(o => [o.lending, o.collateral])]).data;
  const name = (a: Order['lending']) => assetName(a, meta);
  const words = param('q').toLowerCase().trim().split(/\s+/);
  const min = param('min') ? parseAmount(param('min'), 2) : null;
  const max = param('max') ? parseAmount(param('max'), 2) : null;
  const invalid = (v: ReturnType<typeof parseAmount> | null) => v && !v.ok && v.error !== 'zero';
  const low = min?.ok ? min.value : 0n;
  const high = max?.ok ? max.value : max ? 0n : null;
  const badRate = invalid(min) || invalid(max) || (high !== null && low > high);
  const decimals = pair && meta?.[pair.lending.toLowerCase()]?.decimals;
  const minimum = pair && param('amount') && decimals != null ? parseAmount(param('amount'), decimals) : null;
  const badAmount = !!pair && !!param('amount') && (!minimum || invalid(minimum));
  const matches = orders.filter(o => {
    if (onlyMine && !role(o)) return false;
    if (badPair || badRate || badAmount || (minimum?.ok && o.amount < minimum.value) || (date && !days)) return false;
    if (side === 'borrow' ? o.kind === 'request' : side !== 'all' && side !== o.kind) return false;
    if (pair && (pair.lending.toLowerCase() !== o.lending.toLowerCase() || pair.collateral.toLowerCase() !== o.collateral.toLowerCase())) return false;
    if (o.rate < low || (high !== null && o.rate > high)) return false;
    if (!fitsOrder(o, days, q.has('pro'), q.has('partial'))) return false;
    const search = [name(o.lending), name(o.collateral), o.lending, o.collateral, o.owner, o.offer ? '#' + o.offer.id : ''].join(' ').toLowerCase();
    return words.every(w => search.includes(w));
  });
  if (param('sort')) matches.sort((a,b) => {
    if (param('sort') === 'short') return a.days - b.days;
    if (param('sort') === 'long') return b.days - a.days;
    return (a.rate < b.rate ? -1 : a.rate > b.rate ? 1 : 0) * (param('sort') === 'high' ? -1 : 1);
  });
  const visible = matches.slice(0, limit);
  const posted = visible.flatMap(o => o.offer ? [o.offer] : []);
  const links = useBookLinks(chain, posted);
  const rows = visible.filter(o => !o.offer || listedInBook(links.data?.get(String(o.offer.id))));
  const checking = checkHeld && sameWallet && inventory.state === 'reading';
  const loading = checking || (side !== 'auto' && index.origin && book.isPending) || (showAuto && read.state === 'reading');
  const partial = (showAuto && (!fund || BigInt(fund.scanned) < fund.total)) ||
    (side !== 'auto' && (!index.origin || book.isError || book.data?.pages.some(p => p.unread) ||
      !indexCurrent(world.freshnessFor(chainId)) ||
      links.error || posted.some(o => !links.data || links.data.get(String(o.id)) === 'unread')));
  return <main className="page">
    <div className="market-bar journey-bar order-heading">
      <h1><PlaceIcon place="/orders" size={27} />{text('orders.title')}</h1><span className="badge">{chain.name}</span>
      <Link className="btn" to={pair ? '/markets?' + pairQuery(pair,chainId,side !== 'request',date) : '/markets'}>{text('orders.markets')}</Link>
      <Link className="btn" to="/offers">{text('orders.manage')}</Link>
    </div>
    <div className="pair-browser"><section className="market-panel">
      <p>{text('orders.lead')}</p>
      {pair && <p><strong><bdi>{name(pair.lending)}</bdi> / <bdi>{name(pair.collateral)}</bdi></strong> · {shortAddress(pair.lending)} / {shortAddress(pair.collateral)}</p>}
      <div className="market-bar order-filters">
        <label>{text('orders.find')}<input type="search" value={param('q')} onChange={e => change('q',e.target.value)} /></label>
        <label>{text('orders.type')}<select value={side} onChange={e => change('side',e.target.value)}>
          {types.map(k => <option key={k} value={k}>{text(k === 'borrow' ? 'orders.supply' : `orders.${k}`)}</option>)}
        </select></label>
        <label>{text('orders.date')}<input type="date" value={date} min={dateForDays(now,1)} max={dateForDays(now,WINDOW_MAX)} onChange={e => change('date',e.target.value)} /></label>
        <label>{text('orders.sort')}<select value={param('sort')} onChange={e => change('sort',e.target.value)}>
          <option value="">{text('orders.defaultSort')}</option>
          {(['low','high','short','long'] as const).map(k => <option key={k} value={k}>{text(`orders.${k}`)}</option>)}
        </select></label>
      </div>
      <div className="market-bar order-tools">
        <button className="btn" aria-expanded={expanded} aria-controls="extra-filters" onClick={() => setExpanded(!expanded)}>
          {text('orders.filters')}{activeFilters > 0 && ' (' + activeFilters + ')'}
        </button>
        {(owner || onlyMine) && <button className="btn" aria-pressed={onlyMine} onClick={() => change('mine',onlyMine ? '' : '1')}>{text('orders.mine')}</button>}
        <button className="btn" type="button" onClick={() => {set({}); setLimit(PAGE);}}>{text('orders.clear')}</button>
        {!loading && <span role="status">{format('orders.shown',{ count: String(rows.length) })}</span>}
      </div>
      <div id="extra-filters" hidden={!expanded}>
        <div className="market-bar order-filters">
        {(['min','max'] as const).map(k => <label key={k}>{text(`orders.${k}`)}<input inputMode="decimal" value={param(k)} onChange={e => change(k,e.target.value)} /></label>)}
        {pair && <label>{format('orders.amount', { token: name(pair.lending) })}<input inputMode="decimal" value={param('amount')} onChange={e => change('amount',e.target.value)} /></label>}
        </div>
        <div className="market-bar">
        {(['pro','partial'] as const).map(k => <label key={k} className="market-candles">
          <input type="checkbox" checked={q.has(k)} onChange={e => change(k,e.target.checked ? '1' : '')} />{text(`orders.${k}`)}</label>)}
        </div>
      </div>
      {checkHeld && sameWallet && <OwnStamp reads={[inventory]} />}
      {checkHeld && !checking && !current?.complete && <p role="status">{text('orders.ownershipUnknown')}</p>}
      {date && <p>{text(days ? 'orders.dateHint' : 'markets.waitDate')}</p>}
      {badAmount && <p role="alert">{text('orders.badAmount')}</p>}
      {badRate && <p role="alert">{text('orders.badRate')}</p>}
      {badPair && <p role="alert">{text('orders.invalid')}</p>}
      {showAuto && <p>{text('orders.autoHint')}</p>}
      {loading ? <p role="status">{text('markets.loading')}</p> : partial && <p role="status">{text('markets.partial')}</p>}
      {side !== 'auto' && <IndexNote chainId={chainId} />}
      {!loading && !rows.length && <p>{text(onlyMine && !owner ? 'orders.connect' : 'orders.empty')}</p>}
      <div className="order-list">
        {rows.map(o => <article className="order-row" key={o.offer ? String(o.offer.id) : [o.owner,o.lending,o.collateral,o.intent?.slot].join(':')}>
          <div><small>{role(o) && <span className="order-owner">{text(`orders.${role(o)!}`)}</span>}{text(`orders.${o.kind}`)} {o.offer && '#' + o.offer.id}</small>
            <Link to={'/markets?' + pairQuery(o,chainId,o.kind !== 'request',date)}><bdi>{name(o.lending)}</bdi> / <bdi>{name(o.collateral)}</bdi></Link>
          </div>
          <div><small>{text(o.intent ? 'orders.stored' : o.kind === 'offer' ? 'orders.min' : 'orders.max')}</small><strong>{formatBps(o.rate)}%</strong></div>
          <div><small>{text(o.intent ? 'orders.limit' : 'orders.remaining')}</small><bdi>{tokenAmount(o.amount,o.lending,meta,format)}</bdi></div>
          <div><small>{text(o.intent ? 'orders.longest' : 'orders.term')}</small>{o.days === 1 ? text('markets.oneDay') : format('markets.dayCount',{ n: String(o.days) })}</div>
          {o.offer ? <Link className="btn" to={'/offers/' + o.offer.id}>{text('orders.inspect')}</Link> :
            <Link className="btn" to={'/markets?' + pairQuery(o,chainId,true,date)}>{text('orders.openMarket')}</Link>}
          <details><summary>{shortAddress(o.owner)} · {text('orders.details')}</summary>
            <p><bdi>{o.offer ? format('orders.creator', { address: o.owner }) : o.owner}</bdi></p>
            <p><bdi>{o.lending}</bdi> / <bdi>{o.collateral}</bdi></p>
            <p>{text(o.prorata === undefined ? 'orders.unknown' : o.prorata ? 'orders.pro' : 'orders.full')}</p>
            {o.offer && <p>{text(o.partial === undefined ? 'orders.fillUnknown' : o.partial ? 'orders.partial' : 'orders.single')}</p>}
            {o.intent && <>
              <p>{format('orders.slot',{ slot: String(o.intent.slot), ltv: formatBps(BigInt(o.intent.maxInitLtvBps)), min: tokenAmount(o.intent.minFillAmount,o.lending,meta,format) })}</p>
              <p>{o.intent.lendUntil ? format('orders.until',{ date: formatUtc(Number(o.intent.lendUntil)) }) : text('orders.openEnded')}</p>
              {o.intent.requiresKeeperAuth && <p>{text('orders.restricted')}</p>}
            </>}
          </details>
        </article>)}
      </div>
      {matches.length > limit ? <button className="btn" onClick={() => setLimit(limit + PAGE)}>{text('orders.more')}</button> :
        side !== 'auto' && book.hasNextPage && <button className="btn" disabled={book.isFetching} onClick={() => void book.fetchNextPage()}>{text('markets.moreOrders')}</button>}
    </section></div>
  </main>;
}
