import { effectiveDate, heldLoans, heldOrders } from './holders.ts'
import { lazy } from 'react'
const CancelItem = lazy(() => import('./Items.tsx').then((m) => ({ default: m.CancelItem })))
const ManageItem = lazy(() => import('./Items.tsx').then((m) => ({ default: m.ManageItem })))
import type { Address } from 'viem'
import { useEffect, useState } from 'react'
import { chains, networkId, destination, type Network } from './chains.ts'
import { snapshot, marketPath, type Feed } from './model.ts'
export type Books = { id: Network; feed: Feed }[]
export function useNetworks(active: boolean, current: Feed | undefined, failed: boolean) {
  const [others, set] = useState<Partial<Record<Network, Feed | null>>>({})
  const [ids, filter] = useState<Network[]>(() => {
    try {
      const saved = sessionStorage.getItem('network-filter')?.split(',')
      const known = chains.filter((n) => saved?.includes(String(n.id))).map((n) => n.id)
      if (known.length) return known
    } catch {}
    return chains.map((n) => n.id)
  })
  const [retry, tick] = useState(0)
  useEffect(() => {
    if (!failed || !active) return
    const timer = setInterval(() => {
      if (!document.hidden) tick((n) => n + 1)
    }, 45000)
    return () => clearInterval(timer)
  }, [failed, active])
  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    for (const { id } of chains)
      if (id !== networkId) {
        const save = (feed: Feed | null) => {
          if (!controller.signal.aborted) set((old) => ({ ...old, [id]: feed }))
        }
        fetch(marketPath(id), { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]) })
          .then(async (r) => {
            if (!r.ok) throw Error()
            save(snapshot(await r.json(), id))
          })
          .catch(() => save(null))
      }
    return () => controller.abort()
  }, [active, current?.time, failed, retry])
  const books: Books = []
  const states = chains.map((n) => {
    const feed = n.id === networkId ? current : others[n.id]
    if (feed) books.push({ id: n.id, feed })
    return {
      ...n,
      state:
        feed === null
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
    filter(next)
    try {
      sessionStorage.setItem('network-filter', next.join(','))
    } catch {}
  }
  return { books: books.filter((b) => ids.includes(b.id)), all: books, states, ids, change }
}
export function NetworkFilters({ data, all }: { data: ReturnType<typeof useNetworks>; all: string }) {
  const { states, ids, change } = data
  return (
    <div className="networks">
      <button aria-pressed={ids.length === chains.length} onClick={() => change([])}>
        {all}
      </button>
      {states.map(({ id, name, state }) => (
        <label key={id}>
          <input
            type="checkbox"
            checked={ids.includes(id)}
            onChange={(e) => change(e.target.checked ? [...ids, id] : ids.filter((v) => v !== id))}
          />
          <span>
            {name}
            <small>{state}</small>
          </span>
        </label>
      ))}
    </div>
  )
}
export function Badge({ id }: { id: Network }) {
  return (
    <small className="chainTag">
      <i style={{ background: id === 97 ? '#e0a800' : id === 421614 ? '#56bfe4' : '#478aff' }} />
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
  alerts = false,
}: {
  data: ReturnType<typeof useNetworks>
  owner: string
  alerts?: boolean
}) {
  const address = owner.toLowerCase()
  const [records, save] = useState<
    Partial<
      Record<
        Network,
        {
          address: string
          rows?: Awaited<ReturnType<typeof heldLoans>>
          orders?: Awaited<ReturnType<typeof heldOrders>>
        }
      >
    >
  >({})
  const revision = data.all.find((b) => b.id === networkId)?.feed.time
  useEffect(() => {
    const cancel = new AbortController()
    for (const { id } of chains) {
      const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(15000)])
      Promise.all([
        heldLoans(address, id, signal).catch(() => undefined),
        heldOrders(address, id, signal).catch(() => undefined),
      ]).then(([rows, orders]) => {
        if (!cancel.signal.aborted) save((old) => ({ ...old, [id]: { address, rows, orders } }))
      })
    }
    return () => cancel.abort()
  }, [address, revision])

  return (
    <section className="panel pad overview">
      <h2>{alerts ? 'Upcoming deadlines across networks' : 'Across test networks'}</h2>
      <p>
        The indexer checks this public wallet address on each network. Open a network to verify your current positions
        and claims. Deadlines below are estimates. Extensions and transfers may still be indexing.
      </p>
      {data.states.map((n) => {
        const record = records[n.id]?.address === address ? records[n.id] : undefined
        const owned =
          record?.rows?.filter(
            (l) =>
              [l.borrowerCurrentOwner, l.lenderCurrentOwner].some((a) => a?.toLowerCase() === address) &&
              (l.status === 'active' ||
                ((l.assetType || l.collateralAssetType) && ['repaid', 'defaulted'].includes(l.status))),
          ) ?? []
        const orders = record?.orders ?? []
        return (
          <div key={n.id} className="netRow">
            <div className="between">
              <div>
                <Badge id={n.id} />
                <b>
                  {record?.rows
                    ? owned.length + ' positions'
                    : record
                      ? 'Positions unavailable'
                      : 'Checking positions…'}{' '}
                  · {record?.orders ? orders.length + ' orders' : 'Orders unavailable'}
                </b>{' '}
                <small>{n.state}</small>
              </div>
              <a href={marketLink(n.id, alerts ? 'activity/alerts' : 'portfolio')}>
                {n.id === networkId ? 'Selected' : 'Open →'}
              </a>
            </div>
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
                  {n.id === networkId &&
                    !!(l.assetType || l.collateralAssetType) &&
                    (borrower || l.status !== 'active') && (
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
            {orders
              .filter((o) => !alerts && (o.assetType || o.collateralAssetType))
              .map((o) => (
                <div key={o.offerId}>
                  <p>
                    {o.expiresAt && o.expiresAt <= Date.now() / 1000 ? 'Expired · ' : ''}
                    {o.assetType ? 'Rental' : 'NFT collateral'} order #{o.offerId} ·{' '}
                    {o.assetType ? o.lendingAsset : o.collateralAsset} #{o.assetType ? o.tokenId : o.collateralTokenId}
                  </p>
                  {n.id === networkId && <CancelItem account={owner as Address} id={o.offerId} />}
                </div>
              ))}
          </div>
        )
      })}
    </section>
  )
}
