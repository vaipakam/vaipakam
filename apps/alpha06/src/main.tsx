import { DisplayLanguage } from './displayContext.ts'
import {useOrderClock} from './useOrderClock.ts'
import {currentOrders} from './datedOrder.ts'
import { NoticeLanguage } from './Notice.tsx'
import { AccountNotices, useAccountNotices } from './AccountNotices.tsx'
import { SwitchTarget } from './walletContext.ts'
import { chains } from './chains.ts'
import { Layers, ListOrdered, WalletCards, Repeat2, History as ClockHistory, Globe2 } from 'lucide-react'
import { prepareGuide } from './help/useGuide.ts'
import { Guide, Help } from './help/Guide.tsx'
import { recentLoans } from './discovery.ts'
import { Badge, marketLink, useAccountNetworks, Mark, NetworkNav, NetworkPositions, useNetworks, NetworkFilters, NetworkStatus } from './Networks.tsx'
import { networkId, destination } from './chains.ts'
import { network } from './chains.ts'
import { initial, remember, languages, translate, label } from './language.ts'
import { Home, Overview } from './Home.tsx'
import { House, Monitor, Sun, Moon, Check, Languages, ChevronDown, ShieldCheck, BookOpen, ChartNoAxesCombined, CircleHelp, ArrowUpRight, KeyRound } from 'lucide-react'
import { listen } from './marketPush.ts'
import { indexer, supportedNetwork } from './network.ts'
import { pendingReview } from './walletSession.ts'
import type { Renewal } from './planning.ts'
import { useWallet, WalletRoot, WalletSession } from './wallet.tsx'
import { routeStep } from './routing.ts'
import { useWalletMarket } from './useWalletMarket.ts'
import { Welcome, TermsContext } from './Welcome.tsx'
import { lazy, Suspense } from 'react'
import { subscribe } from './confirmations.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Activity, Bell, BriefcaseBusiness, Settings, LayoutGrid, RefreshCw, Wallet, X, Layers3 } from 'lucide-react'
import { load, pairs, short, type Feed } from './model.ts'
import { Dialog, History, Identity } from './ui.tsx'
const ChannelSettings = lazy(() => import('./Channels.tsx').then(m => ({ default: m.ChannelSettings })))
const RecentEvents = lazy(() => import('./Channels.tsx').then(m => ({ default: m.RecentEvents })))
const CreateOrder = lazy(() => import('./CreateOrder.tsx').then(m => ({ default: m.CreateOrder })))
const Book = lazy(() => import('./Markets.tsx').then(m => ({ default: m.Book })))
const Market = lazy(() => import('./Markets.tsx').then(m => ({ default: m.Market })))
const Markets = lazy(() => import('./Markets.tsx').then(m => ({ default: m.Markets })))
const SettingsCenter = lazy(() => import('./Security.tsx').then((m) => ({ default: m.ProtectionCenter })))
const ItemVault = lazy(() => import('./Items.tsx').then((m) => ({ default: m.ItemVault })))
const Items = lazy(() => import('./Items.tsx').then((m) => ({ default: m.Items })))
const MyActivity = lazy(() => import('./MyActivity.tsx').then((m) => ({ default: m.MyActivity })))
const Private = lazy(() => import('./Private.tsx'))
const Portfolio = lazy(() => import('./Portfolio.tsx').then((m) => ({ default: m.Portfolio })))
const AtomicDialog = lazy(() => import('./AtomicDialog.tsx').then((m) => ({ default: m.AtomicDialog })))
const ReviewDialog = lazy(() => import('./ReviewDialog.tsx').then((m) => ({ default: m.ReviewDialog })))
import type { Trade } from './protocol.ts'
import './style.css'
import './accessibility.css'
import './controls.css'

const tabs = [
  ['home', 'Home', House],
  ['markets', 'Markets', LayoutGrid],
  ['orders', 'Orders', Layers3],
  ['portfolio', 'Portfolio', BriefcaseBusiness],
  ['activity', 'Activity', Activity],
] as const
const sections = [
  ['positions', 'Positions', Layers],
  ['orders', 'Orders', ListOrdered],
  ['funds', 'Vault', WalletCards],
  ['auto', 'Auto-lend', Repeat2],
  ['history', 'History', ClockHistory],
  ['networks', 'Networks', Globe2],
] as const
const route = () =>
  location.hash.startsWith('#l=')
    ? ['portfolio', 'private', '', location.hash.slice(1)]
    : location.hash.slice(2).split('/', 3)
function Root() {
  const [appearance, theme] = useState(() =>
    ['system', 'light'].includes(localStorage.theme) ? String(localStorage.theme) : 'dark',
  )
  const [system, setSystem] = useState(() => matchMedia('(prefers-color-scheme: light)').matches)
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: light)')
    const update = () => setSystem(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const light = appearance === 'system' ? system : appearance === 'light'
  return (
    <WalletSession>
      <App
        light={light}
        appearance={appearance}
        theme={(v) => {
          theme(v)
          try {
            localStorage.theme = v
          } catch {}
        }}
      />
    </WalletSession>
  )
}
function App({ light, appearance, theme }: { light: boolean; appearance: string; theme: (value: string) => void }) {
  const {
    account,
    viewing,
    chainId,
    safe,
    connect,
    disconnect,
    openError,
    open,
    cancelPairing,
    picker,
    pickerFailed,
    loadingPicker,
    cancelLoading,
    status,
    restoring,
    isPending,
    error: switchError,
  } = useWallet(light)
  const [lang, setLang] = useState(initial)
  useEffect(() => prepareGuide(lang), [lang])
  const t = (key: string) => translate(lang, key)
  const [[path, id, payload, listLink], go] = useState(route),
    [feed, data] = useState<Feed>(),
    [error, fail] = useState(false)
  const [walletMenu, showWalletMenu] = useState(false)
  const [prefs, settings] = useState(false)
  const [security, protect] = useState<'account' | 'access'>()
  useEffect(() => protect(undefined), [account])
  const [help, showHelp] = useState(false),
    [trade, review] = useState<Trade>(),
    [loading, spin] = useState(false)
  const [homeSearch, setHomeSearch] = useState<import('./orderLimits.ts').HomeSearch>()
  const [draft, renew] = useState<Renewal>()
  const [dock, setDock] = useState<HTMLDivElement | null>(null)
  const [badge, slot] = useState<HTMLSpanElement | null>(null)
  const [request, ask] = useState(0)
  const [revision, bump] = useState(0)
  const updated = useCallback(() => bump((x) => x + 1), [])
  const again = useRef(false),
    running = useRef(false)
  const refresh = useCallback(async () => {
    if (running.current) {
      again.current = true
      return
    }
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
      if (again.current) {
        again.current = false
        void refresh()
      }
    }
  }, [])
  useEffect(() => {
    const change = () => {
      const next = route()
      renew((old) => (next[0] === 'markets' && next[1] === old?.pair ? old : undefined))
      if (next[0] !== 'home' && !(next[0] === 'orders' && next[1] === 'home')) setHomeSearch(undefined)
      go(next)
      window.scrollTo(0, 0)
    }
    const visible = () => {
      if (!document.hidden) refresh()
    }
    refresh()
    const stop = listen(visible, indexer)
    const unsubscribe = subscribe(visible)
    const timer = setInterval(visible, 45000 + Math.random() * 5000)
    window.addEventListener('hashchange', change)
    document.addEventListener('visibilitychange', visible)
    return () => {
      stop()
      unsubscribe()
      clearInterval(timer)
      window.removeEventListener('hashchange', change)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [refresh])
  const page = path === 'insights' || path === 'guide' ? path : tabs.find((t) => t[0] === path)?.[0] ?? 'home',
    pair = pairs.find((x) => x.id === id)

  const section = sections.find(([key]) => key === id)?.[0] ?? 'positions'
  const switching = status === 'switch'
  const localMenu = safe || switching || (pickerFailed && !!account)
  useEffect(() => showWalletMenu(false), [status, viewing])
  const privatePage = page === 'portfolio' && id === 'private'
  const inbox = page === 'activity' && id === 'alerts',
    personal = page === 'activity' && id === 'mine'
  const notices = useAccountNotices(viewing, inbox)
  const { market, note } = useWalletMarket(account, feed)
  const orders = currentOrders(market?.orders ?? [])
  const pendingOrder = useRef<{ order: Trade; path: string; until: number } | undefined>(undefined)
  const start = (t: Trade) => {
    if (account) return review(t)
    if (t.take && !isPending) pendingOrder.current = { order: t, path: location.hash, until: Date.now() + 120000 }
    connect()
  }
  useEffect(() => {
    const next = pendingOrder.current
    if (!next) return
    const result = pendingReview(next, {
      path: location.hash,
      now: Date.now(),
      open,
      pending: isPending,
      status,
      terms: revision > 0,
      account,
    })
    if (result !== 'wait') pendingOrder.current = undefined
    if (result === 'review') review(next.order)
  }, [account, open, isPending, status, path, id, revision])
  const content = market && { ...market, orders }
  const browse = (page === 'markets' && !pair) || page === 'orders'
  const itemPage = page === 'markets' && (id === 'rent' || id === 'nft')
  const scope =
    page === 'insights'
      ? 'home'
      : !browse || (itemPage && payload)
        ? 'off'
        : itemPage || page === 'orders'
          ? 'full'
          : 'directory'
  const marketLog = page === 'activity' && !personal && !inbox
  const activityNetworks = useAccountNetworks()
  const historyNetworks = useAccountNetworks(true)
  const positionNetworks = useAccountNetworks()
  const orderNetworks = useAccountNetworks(true)
  const fromHome = page === 'orders' && id === 'home' && homeSearch
  const networks = useNetworks(marketLog ? 'full' : scope, content, error, marketLog ? activityNetworks : fromHome ? orderNetworks : undefined)
  useEffect(() => {
    if (!pair && !(itemPage && payload)) return
    try {
      const key = 'alpha06.visits'
      const visits = JSON.parse(localStorage.getItem(key) || '{}')
      visits[networkId] = (visits[networkId] || 0) + 1
      localStorage.setItem(key, JSON.stringify(visits))
    } catch {}
  }, [pair, itemPage, payload])
  const books = networks.books
  useOrderClock([...(market?.orders ?? []), ...books.flatMap(b=>b.feed.orders)])
  const directory = browse && !(itemPage && payload)
  const showCurrent = (!directory && !marketLog) || networks.ids.includes(networkId)
  const needsWallet = (page === 'portfolio' && section !== 'networks') || inbox || pair || (itemPage && payload)
  const walletNetwork = chains.find(c => c.id === chainId)?.name ?? (chainId === undefined ? t('Unknown network') : String(chainId))
  const switchPanel = (
    <section className="walletRoute panel">
      <Mark id={networkId} />
      <div>
        <strong>{t('Actions on {network}').replace('{network}', network.name)}</strong>
        <small>{t('Wallet on {network}. Browsing works across networks.').replace('{network}', walletNetwork)}</small>
        {switchError && <small role="alert">{t('Network switch not confirmed.')}</small>}
      </div>
      <button onClick={connect} disabled={isPending}>{isPending ? t('Switching…') : t('Switch to {network}').replace('{network}', network.name)}</button>
    </section>
  )
  const portfolioPath = section === 'positions' ? 'portfolio' : 'portfolio/' + section
  const layout = (
    <div className={'app' + (light ? ' light' : '')}>
      <button className="skipNav" type="button" onClick={() => {
        const content = document.getElementById('alpha06-content')
        content?.focus({preventScroll:true})
        content?.scrollIntoView({block:'start'})
      }}>
        {t('Skip to content')}
      </button>
      <header>
        <div className="wrap between">
          <div className="row navigation">
            <div className="brandSlot">
              <a className="brand" aria-label="Vaipakam markets" href="#/markets">
                <img className="shield" src={light ? '/mark.svg' : '/icon-dark.svg'} alt="" />
                <img className="wordmark" src={light ? '/logo-light.svg' : '/logo-dark.svg'} alt="" />
              </a>
            </div>
            <nav aria-label={t('Main navigation')}>
              {tabs.map(([key, title, Icon]) => (
                <a key={key} href={'#/' + key} aria-current={page === key ? 'page' : undefined}>
                  <Icon aria-hidden />
                  {t(title)}
                </a>
              ))}
            </nav>
          </div>
          <div className="row">
            {((page === 'markets' && (pair || (itemPage && payload))) || privatePage) &&
              <span className="network"><Mark id={networkId}/>{network.name}</span>}
            <a
              className="icon alertBell"
              href="#/activity/alerts"
              title={t('Needs attention')}
              aria-current={inbox ? 'page' : undefined}
            >
              <Bell aria-hidden />
              <span className="bellLabel">{t('Needs attention')}</span>
              {notices.recent && <span className="changeDot" title="Account changes recorded in the last 24 hours">
                <span className="bellLabel">Account changes recorded in the last 24 hours</span>
              </span>}
              <span ref={slot} />
            </a>
            <button className="icon" aria-label={t('Settings')} aria-haspopup="dialog" onClick={() => settings(true)}>
              <Settings />
            </button>
            <button
              className="primary"
              onClick={cancelLoading ?? (localMenu ? () => showWalletMenu(true) : connect)}
              aria-label={loadingPicker ? t('Cancel opening the wallet menu') : switching ? t('Wallet network options') : undefined}
              disabled={!loadingPicker && (status === 'checking' || isPending)}
            >
              {loadingPicker ? (
                <>{t('Loading…')}<X aria-hidden className="cancelMenuLoad" /></>
              ) : (
                <>
                  <Wallet />
                  {viewing ? <bdi>{short(viewing)}</bdi>
                    : switching ? t('Wallet')
                    : restoring ? t('Restoring wallet…')
                    : status === 'checking' ? t('Checking…')
                    : t('Connect wallet')}
                </>
              )}
            </button>
          </div>
        </div>
      </header>
      <main id="alpha06-content" tabIndex={-1} className={page === 'activity' || (page === 'portfolio' && !privatePage) ? 'wrap accountView' : 'wrap'}>
        {prefs && (
          <Dialog topic="settings/preferences" title={t('Settings')} close={() => settings(false)}>
            <div className="automation preferences">
              <div role="group" aria-label={t('Appearance')} className="appearance">
                {([['system', 'System', Monitor], ['light', 'Light', Sun], ['dark', 'Dark', Moon]] as const)
                  .map(([mode, name, Icon]) => (
                    <button key={mode} data-theme={mode} aria-pressed={appearance === mode} onClick={() => theme(mode)}>
                      <Icon aria-hidden /> {t(name)}
                    </button>
                  ))}
              </div>
              <details className="locale">
                <summary><Languages aria-hidden />{t('Language')}<b>{label(lang)}</b><ChevronDown aria-hidden /></summary>
                <div className="languageOptions">
                  {languages.map(l => (
                    <button key={l} lang={l} aria-pressed={lang === l} onClick={e => {
                      const picker = e.currentTarget.closest('details')!
                      picker.open = false
                      picker.querySelector('summary')?.focus()
                      remember(l)
                      setLang(l)
                    }}>
                      {label(l)} {lang === l && <Check aria-hidden />}
                    </button>
                  ))}
                </div>
              </details>
              {lang !== 'en' && <small className="languageNotice">{t('Some transaction details and signing requests remain in English.')}</small>}
              {account && (
                <>
                  <button
                    onClick={() => {
                      settings(false)
                      protect('account')
                    }}
                  >
                    <ShieldCheck aria-hidden /> {t('Account controls')}
                  </button>
                  <button
                    onClick={() => {
                      settings(false)
                      protect('access')
                    }}
                  >
                    <KeyRound aria-hidden /> {t('Market access')}
                  </button>
                </>
              )}
              <button
                onClick={() => {
                  settings(false)
                  showHelp(true)
                }}
              >
                <CircleHelp aria-hidden /> {t('How it works')}
              </button>
              <a href="#/guide" onClick={() => settings(false)}><BookOpen aria-hidden />{t('User guide')}</a>
              <a href="#/insights" onClick={() => settings(false)}><ChartNoAxesCombined aria-hidden />{t('Insights')}</a>
              <details>
                <summary>{t('Glossary')}</summary>
                <p>
                  APR is the annual interest rate. Collateral is the asset pledged for a loan. A vault holds your
                  available or reserved assets on one network.
                </p>
              </details>
              <Suspense fallback={<p role="status">{t('Loading alert preferences…')}</p>}><ChannelSettings key={account} account={account} /></Suspense>
              <a href="https://vaipakam.com/terms/v1" target="_blank" rel="noreferrer">
                <ArrowUpRight aria-hidden /> {t('Terms and risks')}
              </a>
            </div>
          </Dialog>
        )}
        {account && security && (
          <SettingsCenter
            key={account}
            start={security}
            account={account}
            refresh={() => {
              protect(undefined)
              refresh()
            }}
          />
        )}
        {lang !== 'en' && <small className="languageNotice">{t('Some transaction details and signing requests remain in English.')}</small>}
        {pickerFailed && (
          <div role="alert" className="walletLoadNotice">
            <span>{t('The wallet menu could not load. Reloading clears unsaved edits.')}</span>
            <Help topic="start/wallet" />
          </div>
        )}
        {cancelPairing && (
          <div className="walletWaiting risk" role="status">
            <span>{t('Connection pending. Reloading stops this page waiting and clears unsaved edits.')}</span>
            <button onClick={cancelPairing}>{t('Cancel and reload')}</button>
          </div>
        )}
        {openError && !account && (
          <p role="alert">{t('Could not connect to the host wallet on {network}.').replace('{network}', network.name)}</p>
        )}
        {switching && !walletMenu && (needsWallet || switchError) && switchPanel}
        {status === 'failed' && (
          <div role="alert" className="alertNote">
            {t('Could not verify this wallet.')}
            <button onClick={connect} disabled={isPending}>{t('Retry')}</button>
            <button onClick={() => disconnect()}>{t('Disconnect')}</button>
          </div>
        )}
        {showCurrent && feed && !feed.preview?.complete && (page === 'markets' || page === 'orders') && (
          <p className="muted" role="status">
            {network.name} · {t(feed.preview ? 'Recent updates are incomplete.' : 'Recent updates unavailable.')} {t('Indexed orders can lag. Verify terms before signing.')}
          </p>
        )}
        {showCurrent && feed?.preview?.items.length && (page === 'markets' || page === 'orders') ? (
          <details className="alertNote">
            <summary>{network.name} · Awaiting finality · {feed.preview.items.length} recent market updates</summary>
            <p>Across all pairs. These updates may change. Affected orders are hidden until verified.</p>
            {feed.preview.items.map((row) => (
              <div key={row.key}>
                <a href={network.blockExplorers.default.url + '/tx/' + row.hash} target="_blank" rel="noreferrer">
                  {row.text}
                </a>
              </div>
            ))}
          </details>
        ) : null}
        {showCurrent && note && (page === 'markets' || page === 'orders') && (
          <p role="status" className="alertNote">
            {note}
          </p>
        )}
        {account && <Welcome disconnect={safe ? undefined : () => disconnect()} key={'welcome-' + account} account={account} request={request} updated={updated} />}
        {showCurrent && error && !directory && !marketLog && (
          <p role="alert">
            {network.name} · {t('Market data could not refresh. The index may be catching up with this deployment.')} {feed ? t('Showing an older snapshot. Verify orders before signing.') : ''}{' '}
            <button onClick={refresh}>{t('Retry')}</button>
          </p>
        )}
        <Suspense fallback={<p role="status">{t('Loading page…')}</p>}>
        {directory && (
          <div className="directoryTools">
            <NetworkFilters data={networks} all={t('All networks')} />
            {!itemPage && <div className="networks">
              <a href="#/markets/nft">{t('NFT collateral')}</a>
              <a href="#/markets/rent">{t('Rental market')}</a>
              <CreateOrder owner={viewing} books={networks.all} ids={networks.ids} initial={id} />
            </div>}
          </div>
        )}
        {directory && <NetworkStatus data={networks} refresh={refresh} stale={!!feed}/>}
            {account && notices.page && <Suspense fallback={null}><RecentEvents key={account} wallet={account} rows={notices.page.events} visible={inbox}/></Suspense>}
        {page === 'activity' && (
          <>
            <h1>{t('Activity')}<Help topic="settings/activity"/></h1>
            <div className="activityLinks">
              <a href="#/activity" aria-current={!inbox && !personal ? 'page' : undefined}>
                {t('Market activity')}
              </a>
              <a href="#/activity/mine" aria-current={personal ? 'page' : undefined}>
                {t('My activity')}
              </a>
              <a href="#/activity/alerts" aria-current={inbox ? 'page' : undefined}>
                {t('Needs attention')}
              </a>
            </div>
            {marketLog && <NetworkStatus data={networks} refresh={refresh} stale={!!feed}/>}
            {marketLog && <NetworkFilters data={networks} all={t('All networks')} hint="Filter market activity. Your wallet network stays unchanged."/>}
            {personal && viewing && <>
              <NetworkFilters data={historyNetworks} all={t('All networks')} hint="The indexer checks this address on each selected network."/>
              <p>Orders, loans and payments for {short(viewing)}, including activity by other parties. Each network updates separately.</p>
            </>}
            {inbox && <NetworkNav path="activity/alerts"/>}
            {inbox && viewing && <AccountNotices key={viewing} state={notices}
              review={account ? () => protect('account') : undefined} />}
            {inbox && account && (
              <p>{t('Open actions for')} <bdi>{short(account)}</bdi> · <bdi>{network.name}</bdi>. {t('Each clears when the underlying condition resolves.')}</p>
            )}
          </>
        )}
        {page === 'portfolio' &&
          viewing &&
          (privatePage ? account && (
            networkId !== 84532 ? (
              <a
                href={
                  listLink
                    ? '?network=84532#' + listLink
                    : destination(84532, 'portfolio/private' + (payload ? '/' + payload : ''))
                }
              >
                Open private offers on Base Sepolia →
              </a>
            ) : (
              <Private
                key={account + (listLink ?? payload ?? '')}
                account={account}
                payload={payload}
                fragment={listLink}
              />
            )
          ) : (
            <>
              <h1>{t('Portfolio')}<Help topic="portfolio/overview"/></h1>
              <div role="navigation" aria-label="Portfolio sections" className="portfolioTabs">
                {sections.map(([key, title, Icon]) => (
                  <a key={key} href={key === 'positions' ? '#/portfolio' : '#/portfolio/' + key}
                    aria-current={key === section ? 'page' : undefined}>
                    <Icon aria-hidden />{t(title)}
                  </a>
                ))}
              </div>
              {section !== 'networks' && <NetworkNav path={portfolioPath}/>}
              {(section === 'positions' || section === 'orders') && (
                <a className="itemPositions" href="#/portfolio/networks">{t('NFT loans and rentals across networks')} →</a>
              )}
              {section === 'orders' && <a
                className="privateEntry"
                href={networkId === 84532 ? '#/portfolio/private' : destination(84532, 'portfolio/private')}
              >
                {t('Private offers and contacts')} {networkId !== 84532 && 'on Base Sepolia '}→
              </a>}
            </>
          ))}

        {account && (
          <Portfolio
            section={section}
            renew={renew}
            badge={badge}
            market={page === 'markets' ? pair : undefined}
            dock={dock}
            key={'positions-' + account}
            account={account}
            feed={content}
            view={
              inbox ? 'alerts' : personal && historyNetworks.ids.includes(networkId) ? 'mine' : page === 'portfolio' && !privatePage ? 'portfolio' : 'background'
            }
          />
        )}
        {account && page === 'portfolio' && section === 'funds' && !privatePage && <ItemVault key={account} account={account} />}
        {viewing && (inbox || (page === 'portfolio' && !privatePage && section === 'networks')) && (
          <div className="networkSummary">
            <h2>{t(inbox ? 'Indexed deadlines' : 'Positions and orders')}<Help topic="settings/networks"/></h2>
            <NetworkFilters data={positionNetworks} all={t('All networks')} hint="Filter indexed positions and deadlines. Wallet actions stay on the current network."/>
            <NetworkPositions data={networks} ids={positionNetworks.ids} owner={viewing} verified={!!account} alerts={inbox}/>
          </div>
        )}
        {page === 'portfolio' && viewing ? null : inbox || personal ? (
          viewing ? (
            personal ? (
              chains.filter(c => historyNetworks.ids.includes(c.id)).map(c =>
                <MyActivity key={viewing + c.id} account={viewing} chain={c.id}/>
              )
            ) : null
          ) : (
            <section className="panel empty">
              <Bell />
              <h2>{t(personal ? 'See your activity' : 'Check your wallet')}</h2>
              <p>
                {t(personal ? 'Connect your wallet to see your transaction history.' : 'Connect your wallet to see loan reminders, expired orders and available claims.')}
              </p>
              <button className="primary" onClick={connect}>
                {t('Connect wallet')}
              </button>
            </section>
          )
        ) : page === 'home' ? (
          <>
            <Home previous={homeSearch} advanced={search => { orderNetworks.change([networkId]); setHomeSearch(search); location.hash = '#/orders/home' }} account={account} review={start} connect={connect} t={t} connected={!!account} feed={content} />
            <div className="section guideLinks">
              <a href="#/guide">{t('User guide')} →</a>
              <a href="#/insights">{t('Insights')} →</a>
            </div>
          </>
        ) : page === 'guide' ? (
          <Guide path={[id,payload].filter(Boolean).join('/')} />
        ) : page === 'insights' ? (
          <><a href="#/home">← {t('Home')}</a><h1>{t('Insights')}<Help topic="markets/insights"/></h1>
          <Overview books={networks.all} title={t('Protocol overview')} /></>
        ) : itemPage ? (
          <Items
            ids={networks.ids}
            t={t}
            key={id + String(payload)}
            books={payload ? networks.all : books}
            rent={id === 'rent'}
            selected={payload}
            account={account}
            connect={connect}
            refresh={refresh}
          />
        ) : browse && page === 'markets' ? (
          <Markets t={t} books={books} side={id === 'lend' || id === 'borrow' ? id : undefined} />
        ) : !content && !browse && !marketLog ? (
          !error && <p className="empty">Reading {network.name} markets…</p>
        ) : page === 'markets' && content ? (
          pair ? (
            <Market
              viewer={viewing}
              dock={setDock}
              initialLend={payload === 'lend' || payload === 'post-lend'}
              initialPost={payload === 'post-lend' || payload === 'post-borrow'}
              key={draft ? id + account : id + String(payload)}
              draft={draft?.account === account && draft?.pair === id ? draft : undefined}
              pair={pair}
              feed={content}
              account={account}
              connect={connect}
              review={start}
            />
          ) : (
            <Markets t={t} books={books} side={id === 'lend' || id === 'borrow' ? id : undefined} />
          )
        ) : page === 'orders' ? (
          <>
            <div className="headingHelp"><h1>{t('Orders')}</h1><Help topic="markets/orders"/></div>
            <p>{t('Compare posted offers and requests across token pairs.')}</p>
            <section className="panel">
              <Book key={id} home={id === "home" ? homeSearch : undefined}
                rows={books.flatMap((b) => currentOrders(b.feed.orders))}
                account={account}
                review={start}
              />
            </section>
          </>
        ) : marketLog ? (
          <>
            <p>Newest first · Supported markets in the latest 200 loans per selected network.</p>
            <section className="panel historyPanel">
              {networks.books.length ? <History key={networks.ids.join()} loans={recentLoans(networks.books)} market={(id,pair) => (
                <a className="loanMarket" href={marketLink(id,'markets/'+pair.id)}><Identity pair={pair}/><Badge id={id}/></a>
              )}/> : <p className="empty">{t('No network history loaded.')}</p>}
            </section>
          </>
        ) : (
          <>
            <h1>{t('Portfolio')}<Help topic="portfolio/overview"/></h1>

            <section className="panel empty">
              <BriefcaseBusiness />
              <h2>{t('See your orders and loans')}</h2>
              <p>{network.name} · {t('Connect your wallet to view your activity.')}</p>
              <button className="primary" onClick={connect}>
                {t('Connect wallet')}
              </button>
            </section>
          </>
        )}
        {directory ? (
          <footer className="between">
            <button onClick={() => {
              if (showCurrent) void refresh()
              networks.reload()
            }}>
              <RefreshCw size={16}/> {t('Refresh selected networks')}
            </button>
            <span>{t('Snapshots loaded')} <bdi dir="ltr">{books.length}/{networks.ids.length}</bdi> · {t('Indexing can lag')}</span>
          </footer>
        ) : feed && (
          <footer className="between">
            <button className="icon" onClick={refresh} disabled={loading}>
              <RefreshCw className={loading ? 'spin' : ''} /> {t('Index snapshot fetched')}{' '}
              {new Date(feed.time).toLocaleTimeString()}
            </button>
            <span>{network.name} · {t('Four test tokens · Indexing can lag')}</span>
          </footer>
        )}
        </Suspense>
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
      {localMenu && walletMenu && (
        <Dialog topic="start/wallet" title={t('Connected wallet')} close={() => showWalletMenu(false)}>
          <p className="walletAddress" dir="ltr">{viewing}</p>
          {switching && switchPanel}
          <button onClick={() => disconnect()}>{t('Disconnect')}</button>
        </Dialog>
      )}
      {help && (
        <Dialog title={t('How it works')} close={() => showHelp(false)}>
          <h3>1. Choose a market<Help topic="start/overview"/></h3>
          <p>The first token is lent. The second secures the loan. You are browsing {network.name}.</p>
          <h3>2. Compare annual rates<Help topic="markets/interest"/></h3>
          <p>
            Lenders earn interest. Borrowers pay interest and an opening fee. Listed rates can differ from live terms.
          </p>
          <h3>3. Review before signing<Help topic="start/wallet"/></h3>
          <p>
            Take an existing order or post your own. Collateral may be liquidated and funds can be lost. Borrowed funds
            arrive in your own vault.
          </p>
          <p>
            Use Portfolio to repay, collect payouts or cancel an order. Claims go to your vault. Withdraw available
            tokens from Your funds in Portfolio.
          </p>
        </Dialog>
      )}
    </div>
  )
  return <TermsContext.Provider value={{ open: () => ask((x) => x + 1), revision }}><SwitchTarget.Provider value={switching ? network.name : undefined}><NoticeLanguage.Provider value={lang}><DisplayLanguage.Provider value={lang}>{layout}{picker}</DisplayLanguage.Provider></NoticeLanguage.Provider></SwitchTarget.Provider></TermsContext.Provider>
}
createRoot(document.getElementById('root')!).render(
  !supportedNetwork ? (
    <p role="alert">Unsupported default network. Choose a supported test network.</p>
  ) : (
    <WalletRoot>
      <Suspense fallback={<p style={{ color: 'white' }}>Loading wallet tools…</p>}>
        <Root />
      </Suspense>
    </WalletRoot>
  ),
)
