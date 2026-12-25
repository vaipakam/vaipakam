import { useDisplayText } from './displayContext.ts'
import {utcStamp} from './datedOrder.ts'
import { indexed } from './indexAgreement.ts'
import { limited } from './discovery.ts'
import { readQueue } from './readQueue.ts'
import { Dialog } from './ui.tsx'
import { ChevronDown, Check, ArrowRight } from 'lucide-react'
import { effectiveDate, heldLoans, heldOrders, omission } from './holders.ts'
import { lazy } from 'react'
const CancelItem = lazy(() => import('./Items.tsx').then((m) => ({ default: m.CancelItem })))
const ManageItem = lazy(() => import('./Items.tsx').then((m) => ({ default: m.ManageItem })))
import type { Address } from 'viem'
import { useEffect, useState, useRef } from 'react'
import { chains, network, networkId, destination, type Network } from './chains.ts'
import { snapshot, marketPath, type Feed } from './model.ts'
export type Books = { id: Network; feed: Feed }[]
export function useNetworks(scope: 'off' | 'home' | 'directory' | 'full', current: Feed | undefined, failed: boolean, filterOverride?: ReturnType<typeof useAccountNetworks>) {
  const [others, set] = useState<Partial<Record<Network, { compact: boolean; feed: Feed | null }>>>({})
  const [savedIds, filter] = useState<Network[]>(() => {
    try {
      const saved = localStorage.getItem('alpha06.networks')?.split(',')
      const known = chains.filter((n) => saved?.includes(String(n.id))).map((n) => n.id)
      if (known.length) return known
    } catch {}
    return chains.map((n) => n.id)
  })
  const ids = filterOverride?.ids ?? savedIds
  const retry = useRef<(id: Network)=>void>(()=>{})
  const [revision, reload] = useState(0)
  const compact = scope !== 'full'
  const target = scope === 'home' ? chains.map((c) => c.id) : ids
  const requested = target.filter((id) => id !== networkId).join(',')
  useEffect(() => {
    if (scope === 'off' || !requested) return
    const controller = new AbortController()
    const { signal } = controller
    const ids = requested.split(',').map(Number) as Network[]
    const load = readQueue<Network>(signal, async id => {
      const url = marketPath(id)
      let feed: Feed | null = null
      try {
        const response = await indexed(id, url + (compact ? (url.includes('?') ? '&' : '?') + 'view=directory' : ''), {
          signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        })
        if (response.ok) feed = snapshot(await response.json(), id)
      } catch {}
      if (!signal.aborted) set(old => ({ ...old, [id]: { feed, compact } }))
    })
    retry.current = id => {
      if (signal.aborted || !ids.includes(id)) return
      set(old => ({...old, [id]: undefined}))
      load([id])
    }
    const refresh = () => { if (!document.hidden) load(ids) }
    refresh()
    const timer = setInterval(refresh, 45000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      controller.abort()
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [scope, requested, compact, revision])
  const books: Books = []
  const states = chains.map((n) => {
    const other = others[n.id]
    const feed =
      n.id === networkId
        ? current
        : scope !== 'off' && target.includes(n.id) && other?.compact === compact
          ? other.feed
          : undefined
    if (feed) books.push({ id: n.id, feed })
    return {
      ...n,
      state:
        scope === 'off' || !target.includes(n.id)
          ? ''
          : feed === null
            ? 'Unavailable'
            : n.id === networkId && failed
              ? 'Refresh failed'
              : feed
                ? 'Fetched ' + new Date(feed.time).toLocaleTimeString()
                : 'Loading…',
    }
  })
  function change(ids: Network[]) {
    const next = ids.length ? ids : chains.map((n) => n.id)
    if (filterOverride) return filterOverride.change(next)
    filter(next)
    try {
      localStorage.setItem('alpha06.networks', next.length === chains.length ? '' : next.join(','))
    } catch {}
  }
  return { books: books.filter((b) => ids.includes(b.id)), all: books, states, ids, change, retry: (id:Network) => retry.current(id), reload: () => reload(n => n + 1) }
}
// Account filters never write the public Markets and Orders preference.
export function useAccountNetworks(currentOnly = false) {
  const [ids, change] = useState<Network[]>(() => currentOnly ? [networkId] : chains.map(c => c.id))
  const states = chains.map(c => ({ ...c, state: ids.includes(c.id) ? 'Selected' : '' }))
  return { ids, change: (next: Network[]) => change(next), states }
}
// Keep status outside the toolbar so the filter and order actions stay aligned.
export function NetworkStatus({data,refresh,stale}:{
  data:ReturnType<typeof useNetworks>
  refresh:()=>void
  stale:boolean
}) {
  const t=useDisplayText()
  const selected=data.states.filter(n=>data.ids.includes(n.id))
  const failed=selected.filter(n=>n.state==='Refresh failed'||n.state==='Unavailable')
  const loading=selected.some(n=>n.state==='Loading…')
  if(!failed.length&&!loading)return null
  return <div className="networkStatus">
    {!!failed.length && <div role="alert">
      {failed.map(n=><div key={n.id} className="networkFailure">
        <Mark id={n.id}/>
        <div>
          <strong>{n.name}</strong>
          <small>{t(n.state)}</small>
          {n.id===networkId && <small>{t('Market data could not refresh. The index may be catching up with this deployment.')}
            {stale && ' '+t('Showing an older snapshot. Verify orders before signing.')}</small>}
        </div>
        <button type="button" aria-label={t('Retry')+' '+n.name}
          onClick={()=>n.id===networkId ? refresh() : data.retry(n.id)}>{t('Retry')}</button>
      </div>)}
    </div>}
    {loading && <small role="status">{t('Loading network data…')}</small>}
  </div>
}

export function NetworkFilters({ data, all, hint }: { data: ReturnType<typeof useAccountNetworks> & {retry?: (id:Network)=>void}; all: string; hint?: string }) {
  const t = useDisplayText()
  const { states, ids, change } = data
  const [open, show] = useState(false)
  const [draft, set] = useState(ids)
  const [q, search] = useState('')
  const selected = states.filter((n) => ids.includes(n.id))
  const [visits] = useState<Record<number, number>>(() => {
    try {
      return JSON.parse(localStorage.getItem('alpha06.visits') || '{}') ?? {}
    } catch {
      return {}
    }
  })
  const visible = states
    .filter((n) => (n.name + ' ' + n.id).toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => (visits[b.id] || 0) - (visits[a.id] || 0))
  return (
    <div className="scopeBar">
      <div className="networkShortcuts" role="group" aria-label={t('Choose networks')}>
        <button aria-pressed={ids.length === states.length} onClick={() => change(states.map(n=>n.id))}>{all}</button>
        {visibleNetworks(states, visits, ids).map(n =>
          <button key={n.id} aria-pressed={ids.length !== states.length && ids.includes(n.id)}
            onClick={() => change([n.id])}><Mark id={n.id}/>{n.name}</button>
        )}
      </div>
      <button className="networkTrigger"
        aria-label={t('Choose networks')+' · ' + (ids.length === chains.length ? all : selected.map(n=>n.name).join(', '))}
        aria-haspopup="dialog"
        onClick={() => {
          search('')
          set(ids)
          show(true)
        }}
      >
        <span className="networkMarks">{selected.slice(0, 3).map((n) => (
          <Mark key={n.id} id={n.id} />
        ))}</span>
        <span className="scopeName">{ids.length === chains.length ? all : ids.length === 1 ? selected[0].name : ids.length + ' '+t('networks')}</span>
        <span className="scopeCount">{t('Filter')} · {ids.length}/{chains.length}</span>
        <ChevronDown size={16} />
      </button>
      {open && (
        <Dialog topic="settings/networks" title={t('Choose networks')} close={() => show(false)}>
          <div className="automation networkPicker">
            <small>{hint ?? t('Filters markets and orders on this device. Your wallet stays on its current network.')}</small>
            <input
              className="input"
              type="search"
              placeholder={t('Search networks')}
              aria-label={t('Search networks')}
              value={q}
              onChange={(e) => search(e.target.value)}
            />
            <label className="row">
              <input
                type="checkbox"
                checked={draft.length === chains.length}
                onChange={(e) => set(e.target.checked ? states.map((n) => n.id) : [])}
              />
              {all}
            </label>
            <div className="networkList">
              {visible.map(({ id, name, state }) => (
                <div className="scopeOption" key={id}>
                <label className="row">
                  <input
                    type="checkbox"
                    checked={draft.includes(id)}
                    onChange={(e) => set(e.target.checked ? [...draft, id] : draft.filter((v) => v !== id))}
                  />
                  <Mark id={id} />
                  <span>
                    {name}
                    <small>{state.startsWith('Fetched ') ? t('Fetched')+' '+state.slice(8) : t(state || 'Outside current filter')} · ID {id}</small>
                  </span>
                </label>
                <button aria-label={t('Only')+' '+name} onClick={()=>{change([id]);show(false)}}>{t('Only')}</button>
                </div>
              ))}
              {!visible.length && <p>{t('No matching networks.')}</p>}
            </div>
            <div className="between">
              <button
                onClick={() => {
                  set(states.map((n) => n.id))
                  search('')
                }}
              >
                {t('Reset')}
              </button>
              <button
                className="primary"
                disabled={!draft.length}
                onClick={() => {
                  change(draft)
                  show(false)
                }}
              >
                {t('Apply')}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}

function visibleNetworks<T extends {id:Network}>(states:T[], visits:Record<number, number>, ids:Network[]) {
  if (states.length <= 3) return states
  return [...states].sort((a,b)=> Number(ids.includes(b.id))-Number(ids.includes(a.id)) ||
    (visits[b.id]||0)-(visits[a.id]||0)).slice(0,3)
}

export function NetworkNav({path}:{path:string}) {
  const [open, set] = useState(false)
  return <div className="networkNav scopeBar">
    <div role="group" className="networkShortcuts" aria-label="View one network">
      {visibleNetworks([...chains], {}, [networkId]).map(c =>
        <a key={c.id} aria-current={c.id===networkId?'page':undefined} href={marketLink(c.id,path)}>
          <Mark id={c.id}/>{c.name}
        </a>
      )}
    </div>
    <button className="networkTrigger" aria-haspopup="dialog" onClick={()=>set(true)}>
      <span className="scopeName"><Mark id={networkId}/>{network.name}</span><span className="scopeCount">View network</span><ChevronDown size={16}/>
    </button>
    {open && <Dialog topic="settings/networks" title="View another network" close={()=>set(false)}>
      <div className="networkPicker">
        <p>This changes the page you view. Your wallet may ask to switch before a transaction.</p>
        {chains.map(c=><a key={c.id} className="scopeOption" aria-current={c.id===networkId?'page':undefined} onClick={()=>set(false)}
          href={marketLink(c.id,path)}><Badge id={c.id}/><span>{c.id===networkId ? <>Current <Check aria-hidden /></> : <>Open <ArrowRight aria-hidden /></>}</span></a>)}
      </div>
    </Dialog>}
  </div>
}

export function Mark({ id }: { id: Network }) {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
      {id === 84532 ? (
        <>
          <circle cx="12" cy="12" r="12" fill="#175cff" />
          <path fill="white" d="M4 11a8 8 0 1 1 0 2h9v-2z" />
        </>
      ) : id === 97 ? (
        <>
          <circle cx="12" cy="12" r="12" fill="#efb31e" />
          <path
            fill="white"
            d="m12 3 5 5-2 2-3-3-3 3-2-2zm0 18-5-5 2-2 3 3 3-3 2 2zm0-12 3 3-3 3-3-3zM5 10l2 2-2 2-2-2zm14 0 2 2-2 2-2-2z"
          />
        </>
      ) : (
        <>
          <path fill="#203650" stroke="#8acfff" d="M12 1 22 6v12l-10 5-10-5V6z" />
          <path fill="white" d="M3 17 9 6h4L6 19zM8 20l7-14h3l-7 16z" />
          <path fill="#54a5ef" d="m14 17 2-4 4 6-3 2z" />
        </>
      )}
    </svg>
  )
}
export function Badge({ id }: { id: Network }) {
  return (
    <small className="chainTag">
      <Mark id={id} />
      {chains.find((c) => c.id === id)?.name}
    </small>
  )
}
export function marketLink(id: Network, path: string) {
  return id === networkId ? '#/' + path : destination(id, path)
}

export function NetworkPositions({
  data,
  owner,
  verified,
  alerts = false,
  ids,
}: {
  data: ReturnType<typeof useNetworks>
  owner: string
  verified: boolean
  alerts?: boolean
  ids: Network[]
}) {
  const t = useDisplayText()
  const address = owner.toLowerCase()
  const [records, save] = useState<
    Partial<
      Record<
        Network,
        {
          address: string
          loans?: Awaited<ReturnType<typeof heldLoans>>
          orders?: Awaited<ReturnType<typeof heldOrders>>
        }
      >
    >
  >({})
  const revision = data.all.find((b) => b.id === networkId)?.feed.time
  useEffect(() => {
    const cancel = new AbortController()
    // Keep matching rows mounted during a background refresh. Their NFT
    // dialogs own the pending transaction state. Discard deselected networks.
    save(old => Object.fromEntries(Object.entries(old).filter(([id, record]) =>
      record?.address === address && ids.some(selected => selected === Number(id))
    )))
    void limited(chains.filter(c => ids.includes(c.id)), cancel.signal, async ({ id }) => {
      const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(15000)])
      await Promise.all([
        heldLoans(address, id, signal).catch(() => undefined),
        heldOrders(address, id, signal).catch(() => undefined),
      ]).then(([loans, orders]) => {
        if (!cancel.signal.aborted) save((old) => ({ ...old, [id]: { address, loans, orders } }))
      })
    })
    return () => cancel.abort()
  }, [address, revision, ids])

  return (
    <section className="panel pad overview">

      <p>
        {t('The indexer checks your public wallet address on the selected networks. Open a network to verify your current positions and claims. Deadlines below are estimates. Extensions and transfers may still be indexing.')}
      </p>
      {data.states.filter(n => ids.includes(n.id)).map((n) => {
        const record = records[n.id]?.address === address ? records[n.id] : undefined
        const owned =
          record?.loans?.rows.filter(
            (l) =>
              [l.borrowerCurrentOwner, l.lenderCurrentOwner].some((a) => a?.toLowerCase() === address) &&
              (l.status === 'active' ||
                ((l.assetType || l.collateralAssetType) && ['repaid', 'defaulted'].includes(l.status))),
          ) ?? []
        const orders = record?.orders?.rows ?? []
        return (
          <div key={n.id} className="netRow">
            <div className="between">
              <div>
                <Badge id={n.id} />
                <b>
                  {record?.loans
                    ? t('Positions') + ' · ' + owned.length
                    : record
                      ? t('Positions unavailable')
                      : t('Checking positions…')}{' '}
                  · {record?.orders ? t('Orders') + ' · ' + orders.length : record ? t('Orders unavailable') : t('Checking orders…')}
                </b>{' '}
                <small>{n.state}</small>
              </div>
              {n.id !== networkId ? <a href={marketLink(n.id, alerts ? 'activity/alerts' : 'portfolio/networks')}>
                {t('Open')} →
              </a> : <small>{t('Selected')}</small>}
            </div>
            {!!record?.orders?.hidden && <p>{omission(record.orders.hidden, 'order')} This overview excludes unverified terms and multiple collateral assets.</p>}
            {!!record?.loans?.hidden && <p>{omission(record.loans.hidden, 'position')} This overview excludes loans with multiple collateral assets.</p>}
            {owned.map((l) => {
              const borrower = l.borrowerCurrentOwner.toLowerCase() === address
              const end = effectiveDate(l.deadlines)
              if (alerts && (l.status !== 'active' || (n.id === networkId && !l.assetType && !l.collateralAssetType)))
                return null
              if (
                alerts &&
                l.status === 'active' &&
                (!borrower || (end !== undefined && end > Date.now() + 3 * 86400000))
              )
                return null
              return (
                <div key={address + l.loanId}>
                  <p>
                    {l.status} · {l.assetType ? (borrower ? 'Renting' : 'Rented out') : borrower ? 'Borrowed' : 'Lent'}{' '}
                    · #{l.loanId} · {l.pair || l.lendingAsset} ·{' '}
                    {l.status === 'active' && (end ? new Date(end).toLocaleString() : 'Deadline unavailable')}
                    {l.deadlines?.pauseInForce ? ' · Paused · deadline may move' : ''}
                  </p>
                  {verified && n.id === networkId &&
                    !!(l.assetType || l.collateralAssetType) && (
                      <ManageItem
                        key={l.status + ':' + borrower}
                        account={owner as Address}
                        id={l.loanId}
                        borrower={borrower}
                      />
                    )}
                </div>
              )
            })}
            {!alerts && orders.filter(o=>o.dueBy).map(o=><p key={'date'+o.offerId}>
              #{o.offerId} · {o.expiresAt <= Date.now()/1000 ? 'Expired · ' : ''}Due by {utcStamp(o.dueBy!)}
            </p>)}
            {orders
              .filter((o) => !alerts && (o.assetType || o.collateralAssetType))
              .map((o) => (
                <div key={o.offerId}>
                  <p>
                    {o.expiresAt && o.expiresAt <= Date.now() / 1000 ? 'Expired · ' : ''}
                    {o.assetType ? 'Rental' : 'NFT collateral'} order #{o.offerId} ·{' '}
                    {o.assetType ? o.lendingAsset : o.collateralAsset} #{o.assetType ? o.tokenId : o.collateralTokenId}
                  </p>
                  {verified && n.id === networkId && <CancelItem account={owner as Address} id={o.offerId} />}
                </div>
              ))}
          </div>
        )
      })}
    </section>
  )
}
