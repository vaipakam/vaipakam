import { useDisplayText } from './displayContext.ts'
import { useState } from 'react'
import { Plus } from 'lucide-react'
import { chains, networkId, type Network, tokens } from './chains.ts'
import { names, pairs, pct, type SymbolName } from './model.ts'
import { type Books, marketLink } from './Networks.tsx'
import { Dialog } from './ui.tsx'

export function CreateOrder({
  books,
  ids,
  initial,
  owner,
}: {
  owner?: string
  books: Books
  ids: Network[]
  initial?: string
}) {
  const t = useDisplayText()
  const [open, set] = useState(false)
  const [id, choose] = useState<Network>(networkId)
  const [action, act] = useState('lend')
  const [coin, loan] = useState<SymbolName>('mUSDC')
  const [collateral, pledge] = useState<SymbolName | 'NFT'>('mWETH')
  const rental = action === 'owner' || action === 'renter'
  const nft = rental || collateral === 'NFT'
  const lend = action === 'lend'
  const pair = pairs.find((p) => p.coin === coin && p.pledge === collateral)
  const feed = books.find((b) => b.id === id)?.feed
  const orders = feed?.orders.filter(
    (o) =>
      o.owner.toLowerCase() !== owner?.toLowerCase() &&
      o.pair === pair?.id &&
      o.lender !== lend &&
      (!o.expiry || o.expiry > Date.now() / 1000),
  )
  const path =
    'markets/' +
    (rental
      ? 'rent/' + (action === 'owner' ? 'new' : 'request')
      : nft
        ? 'nft/' + (lend ? 'lend' : 'new')
        : pair?.id + '/')
  return (
    <>
      <button
        className="primary"
        onClick={() => {
          choose(ids.includes(networkId) ? networkId : ids[0])
          act(initial === 'borrow' ? 'borrow' : 'lend')
          set(true)
        }}
      >
        <Plus size={17} />
        {t('Create order')}
      </button>
      {open && (
        <Dialog topic="markets/orders" title={t('Create order')} close={() => set(false)}>
          <div className="automation orderCreator">
            <label>
              Network
              <select value={id} onChange={(e) => choose(Number(e.target.value) as Network)}>
                {chains
                  .filter((c) => ids.includes(c.id))
                  .map((c) => (
                    <option value={c.id} key={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </label>
            {ids.length < chains.length && <small>Change the market filter to include more networks.</small>}
            <div className="intentGrid">
              {[
                ['lend', 'Lend'],
                ['borrow', 'Borrow'],
                ['owner', 'Rent out an NFT'],
                ['renter', 'Rent an NFT'],
              ].map(([key, label]) => (
                <button key={key} aria-pressed={action === key} onClick={() => act(key)}>
                  {label}
                </button>
              ))}
            </div>
            {!rental && (
              <>
                <label>
                  Collateral
                  <select
                    value={collateral}
                    onChange={(e) => {
                      const asset = e.target.value as typeof collateral
                      pledge(asset)
                      if (coin === asset) loan(names.find((n) => n !== asset)!)
                    }}
                  >
                    {[...names, 'NFT'].map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
                {!nft && (
                  <label>
                    Loan asset
                    <select value={coin} onChange={(e) => loan(e.target.value as SymbolName)}>
                      {names
                        .filter((n) => n !== collateral)
                        .map((n) => (
                          <option key={n}>{n}</option>
                        ))}
                    </select>
                  </label>
                )}
              </>
            )}
            {nft ? (
              <>
                <p>
                  Use mUSDC. Choose the collection and exact token number on the next screen. Check existing orders
                  first.
                </p>
                <a href={marketLink(id, 'markets/' + (rental ? 'rent' : 'nft'))} onClick={() => set(false)}>
                  Browse NFT orders
                </a>
                <a className="primary" href={marketLink(id, path)} onClick={() => set(false)}>
                  Continue
                </a>
              </>
            ) : (
              pair && (
                <>
                  <details>
                    <summary>Check token contracts</summary>
                    {[pair.coin, pair.pledge].map((n) => (
                      <p key={n}>
                        {n} · {tokens(id)[n]}
                      </p>
                    ))}
                  </details>
                  {orders?.length ? (
                    <>
                      <p>
                        {orders.length} opposite orders · {lend ? 'Up to ' : 'From '}
                        {pct((lend ? Math.max : Math.min)(...orders.map((o) => o.rate)))} APR. Check size, dates and
                        eligibility in the market.
                      </p>
                      <a className="primary" href={marketLink(id, path + action)} onClick={() => set(false)}>
                        Review match
                      </a>
                    </>
                  ) : (
                    <p>
                      {orders ? 'No opposite orders in this snapshot.' : 'Order data unavailable for this network.'}{' '}
                      Check the market for Auto-lend and live availability.
                    </p>
                  )}
                  <a
                    className={orders?.length ? '' : 'primary'}
                    href={marketLink(id, path + 'post-' + action)}
                    onClick={() => set(false)}
                  >
                    Set my own rate
                  </a>
                </>
              )
            )}
            <small>
              Only supported test assets are shown. Verify the contracts before signing. A listing does not establish
              liquidity or a fair price. Thin markets are easier to manipulate.
            </small>
          </div>
        </Dialog>
      )}
    </>
  )
}
