import { routeStep } from './routing.ts'
import { useWalletMarket } from './useWalletMarket.ts'
import { Welcome, TermsContext } from './Welcome.tsx'
import { lazy, Suspense } from 'react'
import { subscribe } from './confirmations.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  Activity,
  Bell,
  BriefcaseBusiness,
  CircleHelp,
  LayoutGrid,
  Moon,
  RefreshCw,
  Sun,
  Wallet,
  Layers3,
} from 'lucide-react'
import { type Address } from 'viem'
import { load, pairs, short, type Feed } from './model.ts'
import { Book, Market, Markets } from './Markets.tsx'
import { Dialog, History } from './ui.tsx'
const MyActivity = lazy(() => import('./MyActivity.tsx').then((m) => ({ default: m.MyActivity })))
const Portfolio = lazy(() => import('./Portfolio.tsx').then((m) => ({ default: m.Portfolio })))
const AtomicDialog = lazy(() => import('./AtomicDialog.tsx').then((m) => ({ default: m.AtomicDialog })))
const ReviewDialog = lazy(() => import('./ReviewDialog.tsx').then((m) => ({ default: m.ReviewDialog })))
import type { Trade } from './protocol.ts'
import './style.css'

const tabs = [
  ['markets', 'Markets', LayoutGrid],
  ['orders', 'Orders', Layers3],
  ['portfolio', 'Portfolio', BriefcaseBusiness],
  ['activity', 'Activity', Activity],
] as const
const route = () => location.hash.slice(2).split('/')
function App() {
  const [[path, id], go] = useState(route),
    [feed, data] = useState<Feed>(),
    [account, user] = useState<Address>(),
    [error, fail] = useState(false)
  const [dialog, show] = useState(''),
    [trade, review] = useState<Trade>(),
    [light, theme] = useState(localStorage.theme === 'light'),
    [loading, spin] = useState(false)
  const [dock, setDock] = useState<HTMLDivElement | null>(null)
  const [badge, slot] = useState<HTMLSpanElement | null>(null)
  const [request, ask] = useState(0)
  const [revision, bump] = useState(0)
  const updated = useCallback(() => bump((x) => x + 1), [])
  const running = useRef(false)
  const refresh = useCallback(async () => {
    if (running.current) return
    running.current = true
    spin(true)
    try {
      data(await load())
      fail(false)
    } catch {
      fail(true)
    } finally {
      running.current = false
      spin(false)
    }
  }, [])
  useEffect(() => {
    const change = () => {
      go(route())
      window.scrollTo(0, 0)
    }
    const visible = () => {
      if (!document.hidden) refresh()
    }
    refresh()
    const unsubscribe = subscribe(visible)
    const timer = setInterval(visible, 45000 + Math.random() * 5000)
    window.addEventListener('hashchange', change)
    document.addEventListener('visibilitychange', visible)
    const provider = window.ethereum
    const reset = () => {
      show((current) => (current === 'Wallet' || current === 'Connect to review' ? '' : current))
      user(undefined)
      review(undefined)
    }
    provider?.on?.('accountsChanged', reset)
    provider?.on?.('chainChanged', reset)
    return () => {
      unsubscribe()
      clearInterval(timer)
      window.removeEventListener('hashchange', change)
      document.removeEventListener('visibilitychange', visible)
      provider?.removeListener?.('accountsChanged', reset)
      provider?.removeListener?.('chainChanged', reset)
    }
  }, [refresh])
  async function connect() {
    const w = window.ethereum
    if (!w) return show('Wallet needed')
    try {
      await w.request({ method: 'eth_requestAccounts' })
      if (Number(await w.request({ method: 'eth_chainId' })) !== 84532)
        await w.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x14a34' }] })
      const [a] = await w.request({ method: 'eth_accounts' })
      if (!a || Number(await w.request({ method: 'eth_chainId' })) !== 84532) throw Error()
      user(a)
      show('')
    } catch {
      show('Connection incomplete')
    }
  }
  const page = tabs.find((t) => t[0] === path)?.[0] ?? 'markets',
    pair = pairs.find((x) => x.id === id)

  const inbox = page === 'activity' && id === 'alerts',
    personal = page === 'activity' && id === 'mine'
  const { market, note } = useWalletMarket(account, feed)
  const orders = market?.orders.filter((o) => !o.expiry || o.expiry > Date.now() / 1000) ?? []
  const start = (t: Trade) => (account ? review(t) : show('Connect to review'))
  const content = market && { ...market, orders }
  const layout = (
    <div className={'app' + (light ? ' light' : '')}>
      <header>
        <div className="wrap between">
          <div className="row">
            <a className="brand" aria-label="Vaipakam markets" href="#/markets">
              <img src="/mark.svg" alt="" />
              Vaipakam
            </a>
            <nav>
              {tabs.map(([key, title, Icon]) => (
                <a key={key} href={'#/' + key} aria-current={page === key ? 'page' : undefined}>
                  <Icon />
                  {title}
                </a>
              ))}
            </nav>
          </div>
          <div className="row">
            <span className="network">
              <i />
              Base Sepolia
            </span>
            <a
              className="icon alertBell"
              href="#/activity/alerts"
              title="Needs attention"
              aria-current={inbox ? 'page' : undefined}
            >
              <Bell aria-hidden />
              <span className="bellLabel">Needs attention</span>
              <span ref={slot} />
            </a>
            <button className="icon" aria-label="How it works" onClick={() => show('How it works')}>
              <CircleHelp />
            </button>
            <button
              className="icon"
              aria-label="Switch theme"
              onClick={() => {
                localStorage.theme = light ? 'dark' : 'light'
                theme(!light)
              }}
            >
              {light ? <Moon /> : <Sun />}
            </button>
            <button className="primary" onClick={() => (account ? show('Wallet') : connect())}>
              <Wallet />
              {account ? short(account) : 'Connect wallet'}
            </button>
          </div>
        </div>
      </header>
      <main className="wrap">
        {note && (page === 'markets' || page === 'orders') && (
          <p role="status" className="alertNote">
            {note}
          </p>
        )}
        {account && <Welcome key={'welcome-' + account} account={account} request={request} updated={updated} />}
        {error && (
          <p role="alert">
            Market data could not refresh. {feed ? 'Showing an older snapshot. Verify orders before signing.' : ''}{' '}
            <button onClick={refresh}>Retry</button>
          </p>
        )}
        {page === 'activity' && (
          <>
            <h1>Activity</h1>
            <div className="activityLinks">
              <a href="#/activity" aria-current={!inbox && !personal ? 'page' : undefined}>
                Market activity
              </a>
              <a href="#/activity/mine" aria-current={personal ? 'page' : undefined}>
                My activity
              </a>
              <a href="#/activity/alerts" aria-current={inbox ? 'page' : undefined}>
                Needs attention
              </a>
            </div>
            {inbox && account && (
              <p>Open actions for {short(account)}. Each clears when the underlying condition resolves.</p>
            )}
          </>
        )}
        {page === 'portfolio' && account && <h1>Portfolio</h1>}
        {account && (
          <Portfolio
            badge={badge}
            market={page === 'markets' ? pair : undefined}
            dock={dock}
            key={'positions-' + account}
            account={account}
            feed={content}
            view={inbox ? 'alerts' : personal ? 'mine' : page === 'portfolio' ? 'portfolio' : 'background'}
          />
        )}
        {page === 'portfolio' && account ? null : inbox || personal ? (
          account ? (
            personal ? (
              <MyActivity key={'history-' + account} account={account} />
            ) : null
          ) : (
            <section className="panel empty">
              <Bell />
              <h2>{personal ? 'See your activity' : 'Check your wallet'}</h2>
              <p>
                Connect your wallet to see{' '}
                {personal ? 'your transaction history' : 'loan reminders, expired orders and available claims'}.
              </p>
              <button className="primary" onClick={connect}>
                Connect wallet
              </button>
            </section>
          )
        ) : !content ? (
          !error && <p className="empty">Reading Base Sepolia markets…</p>
        ) : page === 'markets' ? (
          pair ? (
            <Market
              dock={setDock}
              key={id}
              pair={pair}
              feed={content}
              account={account}
              connect={connect}
              review={start}
            />
          ) : (
            <Markets feed={content} />
          )
        ) : page === 'orders' ? (
          <>
            <h1>Orders</h1>
            <p>Compare posted offers and requests across token pairs.</p>
            <section className="panel">
              <Book rows={orders} account={account} review={start} />
            </section>
          </>
        ) : page === 'activity' ? (
          <>
            <p>Supported markets within the latest 200 network loans, including settled loans.</p>
            <section className="panel">
              <History loans={content.loans} />
            </section>
          </>
        ) : (
          <>
            <h1>Portfolio</h1>

            <section className="panel empty">
              <BriefcaseBusiness />
              <h2>See your orders and loans</h2>
              <p>Connect your Base Sepolia wallet to view your activity.</p>
              <button className="primary" onClick={connect}>
                Connect wallet
              </button>
            </section>
          </>
        )}
        {feed && (
          <footer className="between">
            <button className="icon" onClick={refresh} disabled={loading}>
              <RefreshCw className={loading ? 'spin' : ''} /> Index snapshot fetched{' '}
              {new Date(feed.time).toLocaleTimeString()}
            </button>
            <span>Base Sepolia · Four test tokens · Indexing can lag</span>
          </footer>
        )}
      </main>
      {trade && account && trade.route?.atomic ? (
        <AtomicDialog key={account} trade={trade} account={account} close={() => review(undefined)} refresh={refresh} />
      ) : (
        trade &&
        account && (
          <ReviewDialog
            key={trade.take?.id}
            next={
              trade.route && trade.route.index + 1 < trade.route.orders.length
                ? () => {
                    const route = trade.route!
                    review(routeStep(trade.pair, route.orders, route.index + 1))
                  }
                : undefined
            }
            trade={trade}
            account={account}
            close={() => review(undefined)}
            refresh={refresh}
          />
        )
      )}
      {dialog && (
        <Dialog title={dialog} close={() => show('')}>
          {dialog === 'How it works' ? (
            <>
              <h3>1. Choose a market</h3>
              <p>The first token is lent. The second secures the loan. Only Base Sepolia test tokens are supported.</p>
              <h3>2. Compare annual rates</h3>
              <p>
                Lenders earn interest. Borrowers pay interest and an opening fee. Listed rates can differ from live
                terms.
              </p>
              <h3>3. Review before signing</h3>
              <p>
                Take an existing order or post your own. Collateral may be liquidated and funds can be lost. Borrowed
                funds arrive in the protocol vault.
              </p>
              <p>
                Use Portfolio to repay, collect payouts or cancel an order. Claims go to your vault. Withdraw available
                tokens from Your funds in Portfolio.
              </p>
            </>
          ) : dialog === 'Wallet' ? (
            <>
              <p>{account}</p>
              <button
                onClick={() => {
                  user(undefined)
                  review(undefined)
                  show('')
                }}
              >
                Disconnect
              </button>
            </>
          ) : (
            <>
              <p>
                Use a browser wallet on Base Sepolia. Connecting lets you view and review orders without signing. Return
                to the order to continue.
              </p>
              <button onClick={connect}>Connect wallet</button>
            </>
          )}
        </Dialog>
      )}
    </div>
  )
  return <TermsContext.Provider value={{ open: () => ask((x) => x + 1), revision }}>{layout}</TermsContext.Provider>
}
createRoot(document.getElementById('root')!).render(
  <Suspense fallback={<p style={{ color: 'white' }}>Loading wallet tools…</p>}>
    <App />
  </Suspense>,
)
