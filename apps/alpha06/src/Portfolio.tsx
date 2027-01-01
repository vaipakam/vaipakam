import { Handover } from './Handover.tsx'
import {holderWait, secondsLeft} from './positionFeedback.ts'
import { useAdvancedText, useTransactionText } from './transactionContext.ts'
import { useNftLoanText } from './nftLoanCopy.ts'
import { NftRows } from './NftRows.tsx'
import { repaymentLabels, windowLabels } from './advancedText.ts'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import {utcStamp} from './datedOrder.ts'
import { payoffParts } from './positionRules.ts'
import {DraftFields} from "./managementDraft.ts"
import { PartialCost, Release } from "./LoanPreview.tsx"
import {PositionTarget} from "./PositionTarget.tsx"
import {healthTextAtOpen} from "./ltv.ts"
import { omission } from './holders.ts'
import { Management } from './LenderOptions.tsx'
import { manage, reviewManagement, submitManagement, type State, type Intent, type Review } from './management.ts'
import { localTime } from './waitTime.ts'
import { positionMatches, orderMatches } from './accountFilters.ts'
import { PartTerms } from './LoanParts.tsx'
import { FundFlow } from './FundFlow.tsx'
import { Help } from './help/Guide.tsx'
import {network} from './chains.ts'
import { positionSignal } from './provisional.ts'
import { claimStatus } from './claimStatus.ts'
import type { Renewal } from './planning.ts'
import { useWalletProvider } from './walletContext.ts'
import { summarize } from './routing.ts'
import { Claims } from './Claims.tsx'
import { eligible, maxBatch, payoutSummary } from './claimPlan.ts'
import { createPortal } from 'react-dom'
import { ProtectionCenter } from './Security.tsx'
import { Alternatives, RefinanceLookup } from './Advanced.tsx'
import { Automation, ReserveLookup } from './Automation.tsx'
import { claimedFunds, loanOutcome } from './receipt.ts'
import { Earnings } from './Earnings.tsx'
import { repaymentWindow, projectedHealth, type Purpose, type Source } from './loanTools.ts'
import { Slider } from './Slider.tsx'
import { Auto } from './Auto.tsx'
import { Alerts, Insights, Health } from './Insights.tsx'
import { estimate, type Funds } from './funds.ts'
import { Balances, Transfer } from './Balances.tsx'
import { subscribe, confirmations, receiptRevision } from './confirmations.ts'
import { useContext, useEffect, useState, useSyncExternalStore } from 'react'
import type { Address, Hex } from 'viem'
import { assets, type Feed, type Pair, exact, parse, pct, short } from './model.ts'
import { Dialog, History, Identity, Pages } from './ui.tsx'
import {
  diamond,
  paymentFunds,
  allowances,
  inventory,
  type HeldOffer,
  inspect,
  pay,
  resetAllowance,
  explorer,
  cancelOrder,
  reviewCancellation,
  remainingApproval,
  type Payment,
  type Holding,
  type Progress,
} from './protocol.ts'
export function Portfolio({
  section,
  renew,
  market,
  dock,
  feed,
  account,
  badge,
  view,
}: {
  section: string
  renew: (value: Renewal) => void
  market?: Pair
  dock: HTMLDivElement | null
  badge: HTMLSpanElement | null
  view: 'alerts' | 'mine' | 'portfolio' | 'background'
  feed?: Feed
  account: Address
}) {
  const t = useDisplayText()
  const locale = useContext(DisplayLanguage)
  const selectedProvider = useWalletProvider()
  const own = (a: string) => !!a && a.toLowerCase() === account.toLowerCase()
  const loans = (feed?.loans ?? []).filter((l) =>
    [l.lender, l.borrower, l.lenderCurrentOwner, l.borrowerCurrentOwner].some(own),
  )
  const recent = useSyncExternalStore(subscribe, () => confirmations(account))
  const nftText = useNftLoanText()
  const [items, update] = useState<Awaited<ReturnType<typeof inventory>>>()
  const [error, fail] = useState(false),
    [nonce, reload] = useState(0)
  const { signal, minimum } = positionSignal(feed?.preview?.items ?? [], account, items?.loans ?? [], items?.orders ?? [])
  const refreshKey = nonce + ':' + receiptRevision(recent)
  useEffect(() => {
    let live = true
    let timer: number | undefined
    let fallback: number | undefined
    let busy = false, queued = false
    // A push can outlive its preview or arrive during a partial scan. Give
    // targeted reads first chance, then coalesce any remaining invalidations.
    function pushed() {
      if (fallback !== undefined) return
      fallback = window.setTimeout(() => {
        fallback = undefined
        tick()
      }, 2000)
    }
    async function read() {
      if (busy) {
        queued = true
        return
      }
      let retry = false
      busy = true
      window.clearTimeout(timer)
      try {
        if (!selectedProvider) throw Error()
        const next = await inventory(account, selectedProvider, minimum)
        if (live) {
          update(next)
          fail(false)
        }
      } catch {
        retry = true
        if (live) fail(true)
      } finally {
        busy = false
        if (live) timer = window.setTimeout(tick, queued ? 1000 : retry ? 8000 : 45000 + Math.random() * 5000)
        queued = false
      }
    }
    function tick() {
      if (document.hidden) return
      void read()
    }
    void read()
    window.addEventListener('market-change', pushed)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.removeEventListener('market-change', pushed)
      window.clearTimeout(fallback)
      document.removeEventListener('visibilitychange', tick)
      live = false
      window.clearTimeout(timer)
    }
  }, [account, nonce, recent, view, selectedProvider, signal, minimum])
  const [batch, collect] = useState<{ loans: Holding[]; first?: Holding }>()
  const [target, select] = useState<Holding | HeldOffer>()
  const [options, open] = useState<Holding>()
  const [automation, automate] = useState<Holding>()
  useEffect(() => {
    collect(undefined)
    select(undefined)
    open(undefined)
    automate(undefined)
  }, [view, market, section])
  const [positionQuery, searchPositions] = useState('')
  const [orderQuery, searchOrders] = useState('')
  const positions = items?.loans.filter(l => positionMatches(l, !!eligible(l), positionQuery)) ?? []
  const offers = items?.orders.filter(o => orderMatches(o, orderQuery)) ?? []
  const payout = !error && items ? payoutSummary(items.loans) : undefined
  const alerts = error ? (
    <>
      {badge &&
        createPortal(
          <span className="bellBadge" title={t('Wallet alerts unavailable')}>
            !
          </span>,
          badge,
        )}
      {view !== 'background' && (
        <p role="status">
          {t('Cannot check wallet actions.')} <button onClick={() => reload((x) => x + 1)}>{t('Retry')}</button>
        </p>
      )}
    </>
  ) : items ? (
    <Alerts
      account={account}
      items={items}
      automate={automate}
      badge={badge}
      visible={view === 'alerts'}
      select={select}
    />
  ) : null
  return (
    <>
      {alerts}
      {dock &&
        market &&
        createPortal(<MarketWallet key={market.id} pair={market} items={items} error={error} select={select} />, dock)}
      {view === 'mine' && !error && items && items.loans.length > 0 && (
        <details className="panel pad">
          <summary>
            On-chain positions · {network.name} · {items.loans.length} · {new Date(Number(items.time) * 1000).toLocaleTimeString()}
          </summary>
          <Pages
            rows={items.loans}
            size={5}
            render={(rows) =>
              rows.map((l) => (
                <div className="between pad" key={l.id + String(l.borrower)}>
                  Loan #{l.id} · {l.borrower ? t('Borrowing') : t('Lending')} ·{' '}
                  {l.status === 0 || l.status === 4
                    ? exact(l.principal) + ' ' + l.pair.coin + ' outstanding'
                    : (['Active', 'Repaid', 'Defaulted', 'Settled', 'Fallback pending', 'Internally matched'][
                        l.status
                      ] ?? 'Check status')}
                  <button onClick={() => select(l)}>Review</button>
                </div>
              ))
            }
          />
        </details>
      )}
      {view === 'alerts' && !items && !error && <p role="status">Checking wallet actions…</p>}
      {view === 'portfolio' && (
        <>
          {section !== 'networks' && <div className="between portfolioBar">
            <p>{short(account)} · {network.name}</p>
            <button onClick={() => reload((x) => x + 1)}>{t('Refresh portfolio')}</button>
            <ProtectionCenter account={account} refresh={() => reload((n) => n + 1)} />
          </div>}
          {section === 'positions' && !error && items && !!items.hiddenPositions &&
            <p role="status">{omission(items.hiddenPositions, 'position')} Loans with multiple collateral assets are excluded.</p>}
          {section === 'positions' && payout && items && (payout.count > 0 || payout.missing > 0) && (
            <section className="panel pad payouts">
              <div className="between">
                <h2>Available to claim<Help topic="portfolio/claims"/></h2>
                {payout.count > 0 && (
                  <button className="primary" onClick={() => collect({ loans: items.loans })}>
                    {payout.count > maxBatch
                      ? 'Review first ' + maxBatch + ' of ' + payout.count
                      : 'Review all claims (' + payout.count + ')'}
                  </button>
                )}
              </div>
              <div className="payoutAmounts">
                {payout.amounts.map((c) => (
                  <p key={c.coin}>
                    <strong>
                      {exact(c.amount)} {c.coin}
                    </strong>
                  </p>
                ))}
              </div>
              {payout.missing > 0 && <p>{payout.missing} pending positions excluded. Review these individually.</p>}
              <small>
                Estimated payouts · Up to {maxBatch} per confirmation. You can keep funds in your vault or review a
                withdrawal.
              </small>
            </section>
          )}
          {section === 'positions' && !error && items && <Insights automate={automate} items={items} select={select} />}
          {options && (
            <Alternatives
              p={options}
              close={() => {
                open(undefined)
                reload((n) => n + 1)
              }}
            />
          )}

          {section === 'auto' && <>
          <Auto account={account} refresh={nonce} changed={() => reload((x) => x + 1)} />
          <Earnings account={account} loans={error ? undefined : items?.loans} refresh={refreshKey} />
          </>}
          {section === 'funds' && <>
          <Balances
            loans={error ? undefined : items?.loans}
            account={account}
            refresh={refreshKey}
            changed={() => reload((x) => x + 1)}
          />
          <Approvals account={account} />
          <div className="portfolioLookups">
            <ReserveLookup account={account} refresh={() => reload((n) => n + 1)} />
          </div>
          </>}
          {section==='positions' && !error && !!items?.nftPositions.length && <>
            <div className="between section"><h2>{nftText('positions')} <Help topic={items.nftPositions.every(l=>l.rent)?'nfts/renting':'nfts/collateral'}/></h2></div>
            <section className="panel">
              <Pages rows={items.nftPositions} render={rows =>
                <NftRows rows={rows} blockNumber={items.blockNumber} account={account} />
              } />
            </section>
          </>}
          {section === 'positions' && <div className="between section">
            <h2>{t('Current positions')}<Help topic="borrowing/repayment"/></h2>
            {!!items?.loans.length && !error && <label className="listQuery">
              <span>{positions.length} / {items.loans.length}</span>
              <input type="search" aria-label={t('Filter positions')} placeholder={t('Asset, loan # or role')} value={positionQuery} onChange={e=>searchPositions(e.target.value)}/>
            </label>}
          </div>}
          {(section === 'positions' || section === 'orders') && (error ? (
            <p role="alert">{t('Could not verify your positions. Refresh your portfolio.')}</p>
          ) : !items ? (
            <p>{t('Reading position tokens…')}</p>
          ) : (
            section === 'positions' ?
              <section className="panel">
                {!positions.length ? (
                  <p className="empty">{items.loans.length ? <>{t('No matching positions.')} <button onClick={()=>searchPositions('')}>{t('Clear filter')}</button></> : items.hiddenPositions ? t('No other token loan positions found.') : t('No token loan positions found.')}</p>
                ) : (
                  <Pages
                    key={positionQuery} rows={positions}
                    render={(rows) =>
                      rows.map((l) => (
                        <article className="accountRow" key={l.id + String(l.borrower)}>
                          <div><Identity pair={l.pair} /><small>{l.borrower ? t('Borrowing') : t('Lending')}</small></div>
                          <div className="rowFacts"><strong>{t('Loan')} #{l.id} ·{' '}
                          {t(l.status === 0
                            ? (locale === 'en' ? 'Active' : 'Active loan')
                            : l.status === 1
                              ? (l.pending ? 'Repaid · Available to claim' : 'Repaid')
                              : l.status === 4
                                ? 'Fallback pending'
                                : l.status === 2 ? 'Defaulted' : l.status === 5 ? 'Closed by matching' : 'Settled')}</strong>
                          {l.borrower ? <PartTerms loan={l}/> : <span>{exact(l.principal)} {l.pair.coin} {locale === 'en' ? 'principal' : t('Loan principal')} · {pct(l.rate)} APR · {l.days ? l.days+' '+t(l.days === 1 ? 'day' : 'days') : t('Loan term unavailable')}</span>}
                          <Health l={l} />
                          {l.borrower && l.status === 0 && <Handover key={account + l.id} account={account} id={l.id}/>}
                          {l.estimate && (
                            <small>
                              Borrowing #{String(l.reserveGroup)} · Shared collateral target ≈ {exact(l.estimate.target)}{' '}
                              {l.pair.pledge} · Short by {exact(l.estimate.gap)} {l.pair.pledge}
                            </small>
                          )}
                          </div><div className="rowControls">
                          {l.status === 0 && (
                            <button onClick={() => automate(l)}>{l.borrower ? t('Automate') : t('Renewal')}</button>
                          )}
                          {l.status === 0 && l.borrower && (
                            <button onClick={() => open(l)}>{t('Convert or refinance')}</button>
                          )}
                          <button onClick={() => select(l)}>{t(l.borrower ? 'Manage borrowing' : 'Manage lending')}</button>
                          </div>
                        </article>
                      ))
                    }
                  />
                )}
              </section>
              : <>
              {!!items.hiddenOrders && <p role="status">{omission(items.hiddenOrders, 'order')} Orders with multiple collateral assets are excluded.</p>}
              <div className="section between"><h2>{t('Orders you hold')}<Help topic="markets/orders"/></h2>
                {!!items.orders.length && <label className="listQuery">
                  <span>{offers.length} / {items.orders.length}</span>
                  <input type="search" aria-label="Filter open orders" placeholder="Asset, order # or role" value={orderQuery} onChange={e=>searchOrders(e.target.value)}/>
                </label>}
              </div>
              <section className="panel">
                {!offers.length ? (
                  <p className="empty">{items.orders.length ? <>{t('No matching orders.')} <button onClick={()=>searchOrders('')}>{t('Clear filter')}</button></> : t('No supported open orders found.')}</p>
                ) : (
                  <Pages
                    key={orderQuery} rows={offers}
                    render={(rows) =>
                      rows.map((o) => (
                        <article key={o.id} className="accountRow">
                          <a href={'#/markets/'+o.pair.id}><Identity pair={o.pair} /></a>
                          <div className="rowFacts"><strong>
                            #{o.id} · {o.lender ? 'Lend' : 'Borrow'} {exact(o.open)} {o.pair.coin}
                          </strong><small>{o.expired ? 'Expired · Cancellation releases funds' : 'Unfilled balance'}</small></div>
                          <div className="rowControls">
                          {o.term === 'dated' && <small>Due by {utcStamp(o.dueBy!)} · Cancellation only</small>}
                          {o.term === 'unknown' && <small>Term unavailable · Cancellation only</small>}
                          {!o.lender && o.expired && o.term === 'fixed' && (
                            <button
                              onClick={() => {
                                renew({ account, pair: o.pair.id, amount: o.open, id: o.id })
                                location.hash = '/markets/' + o.pair.id
                              }}
                            >
                              Renew remaining request
                            </button>
                          )}
                          <button onClick={() => select(o)}>Cancel order</button>
                          </div>
                        </article>
                      ))
                    }
                  />
                )}
              </section>
            </>
          ))}
          {section === 'orders' && <div className="portfolioLookups">
            <RefinanceLookup account={account} refresh={() => reload((n) => n + 1)} />
          </div>}
          {section === 'history' && <>
          <h2 className="section">Loan history<Help topic="portfolio/history"/></h2>
          <p>Loans linked to this wallet in the latest 200 network loans. Earlier loans may be missing.</p>
          <section className="panel historyPanel">{feed ? <History loans={loans} /> : <p>History is unavailable.</p>}</section>
          </>}
        </>
      )}
      {automation && (
        <Automation
          source={automation}
          close={() => {
            automate(undefined)
            reload((n) => n + 1)
          }}
        />
      )}
      {(view !== 'background' || market) && batch && (
        <Claims
          {...batch}
          close={() => {
            collect(undefined)
            select(undefined)
            reload((n) => n + 1)
          }}
        />
      )}
      {(view !== 'background' || market) && !batch && target && (
        <Manage
          key={account+":"+target.id}
          route={(l,action)=>{select(undefined); if(action==='automation') automate(l); else open(l)}}
          combine={
            'borrower' in target && eligible(target)
              ? () => collect({ loans: items?.loans ?? [], first: target })
              : undefined
          }
          account={account}
          target={target}
          close={() => {
            select(undefined)
            reload((x) => x + 1)
          }}
        />
      )}
    </>
  )
}

function healthText(h?: bigint) {
  return h === undefined ? 'Unavailable' : exact((h / 10n ** 15n) * 10n ** 15n)
}
function Manage({
  route,
  target,
  account,
  close,
  combine,
}: {
  route:(l:Holding,action:"automation"|"replace")=>void
  combine?: () => void
  target: Holding | HeldOffer
  account: Address
  close: () => void
}) {
  const language = useContext(DisplayLanguage)
  const t = useDisplayText()
  const a = useAdvancedText()
  const txText = useTransactionText()
  const selectedProvider = useWalletProvider()
  const [credits, credit] = useState<ReturnType<typeof claimedFunds>>([])
  const [withdraw, choose] = useState<{ funds: Funds; preview: bigint }>()
  const [part, input] = useState(''),
    [r, quote] = useState<Payment>(),
    [busy, pending] = useState(false),
    [msg, status] = useState(''),
    [hash, tx] = useState<Hex>(),
    [done, finish] = useState(false)
  const [drafts]=useState(()=>new Map<string,string>())
  const [purpose, pick] = useState<Purpose>('Full repayment')
  const [source, from] = useState<Source>('Wallet')
  const token = purpose === 'Add collateral' ? target.pair.pledge : target.pair.coin
  const position = 'borrower' in target ? target : null
  const [state, snapshot] = useState<State|null>()
  const [revision,refresh] = useState(0)
  const [plan,preview] = useState<Review>()
  useEffect(()=>{
    if(!position || position.status===1 || done) return
    let live=true
    snapshot(undefined)
    void manage(position).then(s=>{
      if(!live)return
      if(position.borrower && s.stage==='Grace ended'){
        pick('Add collateral')
        input('')
      }
      snapshot(s)
    }).catch(()=>{if(live)snapshot(null)})
    return ()=>{live=false}
  },[position,revision,done])
  async function operation(intent:Intent,confirmed=false){
    if(!position||busy)return
    pending(true)
    status('Checking current terms…')
    tx(undefined)
    try{
      if(confirmed && plan){
        const hash=await submitManagement(plan,progress)
        tx(hash)
        finish(true)
        status('Confirmed. Close to refresh the position and vault balances.')
      }else{
        preview(await reviewManagement(position,intent))
        status('')
      }
    }catch(error){
      preview(undefined)
      refresh(n=>n+1)
      status(error instanceof Error && error.constructor===Error && error.message.length<155 && !error.message.includes('http')?error.message:'Action unavailable or cancelled. Check the position and any submitted transaction before retrying.')
    }finally{pending(false)}
  }
  const [automatic, explain] = useState<{ position: Holding; key: Awaited<ReturnType<typeof claimStatus>> }>()
  useEffect(() => {
    let live = true
    explain(undefined)
    if (position?.pending && position.status === 1) {
      void claimStatus(position).then(key => { if (live) explain({ position, key }) })
    }
    return () => { live = false }
  }, [position, revision])
  const [funds, loaded] = useState<{ token: string; source: Source; amount: bigint }>()
  useEffect(() => {
    let live = true
    if (position?.borrower && [0,4].includes(position.status) && purpose !== 'Full repayment') {
      loaded(undefined)
      paymentFunds(position, source, assets[token])
        .then((amount) => {
          if (live) loaded({ source, token, amount })
        })
        .catch(() => {})
    }
    return () => {
      live = false
    }
  }, [position, source, token, purpose])
  useEffect(() => {
    if (position?.status !== 1 || !position.pending) return
    let live = true
    pending(true)
    status('Checking your claim…')
    inspect(position, 0n)
      .then((next) => {
        if (!live) return
        if (next.l.status !== 1) throw Error()
        quote(next)
        status('')
      })
      .catch(() => {
        if (live) status('Could not verify this claim. Check the current position again.')
      })
      .finally(() => {
        if (live) pending(false)
      })
    return () => {
      live = false
    }
  }, [position])
  const [approval, setApproval] = useState<bigint | null>()
  useEffect(() => {
    if (!done || !hash || !r || !r.p.borrower || r.source !== 'Wallet' || r.l.status === 1) return
    let live = true
    remainingApproval(r,hash).then(amount => { if (live) setApproval(amount) })
      .catch(() => { if (live) setApproval(null) })
    return () => { live = false }
  }, [done, r, hash])
  const [refinance, reviewTarget] = useState<bigint>()
  const [until, setUntil] = useState<bigint>()
  const [seconds, tick] = useState(0)
  useEffect(() => {
    if (!('open' in target)) return
    let live = true
    reviewTarget(undefined)
    setUntil(undefined)
    let timer: number | undefined
    reviewCancellation(target, account, selectedProvider!)
      .then(({refinance: id, at, until}) => {
        if (!live) return
        status('')
        if (!until) return reviewTarget(id)
        setUntil(until)
        const start = performance.now()
        const update = () => {
          const left = secondsLeft(until, at, performance.now() - start)
          tick(left)
          if (!left) window.clearInterval(timer)
        }
        timer = window.setInterval(update,1000)
        update()
      })
      .catch(() => {
        if (live) status('Could not verify order. Refresh and try again.')
      })
    return () => {
      live = false
      window.clearInterval(timer)
    }
  }, [target, account, selectedProvider, revision])
  const vaultWait = state && holderWait(state.holderBlocker, state.at)
  const available = funds?.token === token && funds.source === source ? funds.amount : undefined
  const progress: Progress = (s, h) => {
    status(s)
    if (h) tx(h)
  }
  async function run(action: 'inspect' | 'confirm' | 'reset') {
    if (busy) return
    pending(true)
    status('Checking the chain…')
    tx(undefined)
    try {
      if (action === 'inspect' && position) {
        if (purpose !== 'Full repayment' && !parse(part)) throw Error('Invalid amount.')
        quote(await inspect(position, parse(part), purpose, source))
        status('')
        return
      }
      let detail = ''
      const receipt =
        'open' in target
          ? await cancelOrder(target, account, selectedProvider!, progress, refinance)
          : action === 'reset'
            ? await resetAllowance(account, target.provider, r!.token, progress)
            : await pay(r!, progress, (logs) => {
                if (r?.l.status === 1) credit(claimedFunds(logs, diamond, account, r.id, r.p.borrower))
                if (r?.p.borrower && r.l.status !== 1)
                  detail = loanOutcome(logs, diamond, account, r.id, token, r.source)
              })
      if (action === 'confirm' && r?.l.status === 1)
        detail = r.p.borrower
          ? 'Borrower funds claimed. Check your vault for the proceeds.'
          : 'Payout claimed. Check your vault for the proceeds.'
      tx(receipt)
      finish(true)
      status(action === 'reset' ? 'Allowance reset. Close and reopen to continue.' : 'Confirmed. ' + detail)
      if (action === 'reset') quote(undefined)
    } catch (e) {
      if (action === 'confirm' && r) quote(undefined)
      status(
        e instanceof Error && e.constructor === Error
          ? e.message
          : 'Unable to finish. Check receipts and allowances before retrying. The position may have changed.',
      )
    } finally {
      pending(false)
    }
  }
  async function reviewWithdrawal(item: (typeof credits)[number]) {
    if (busy || !position) return
    const funds = { ...item, provider: position.provider, account }
    pending(true)
    try {
      const preview = await estimate(funds)
      choose({ funds, preview })
    } catch {
      status('Claim confirmed. Check available funds and withdrawal limits in your vault.')
    } finally {
      pending(false)
    }
  }
  if (withdraw) return <Transfer funds={withdraw.funds} preview={withdraw.preview} close={close} />
  return (
    <Dialog topic={position ? position.borrower ? 'borrowing/repayment' : 'lending/exit' : 'markets/orders'} title={(position ? t('Loan')+' #' : 'Cancel order #') + target.id} close={busy ? undefined : close}>
      {!position && 'open' in target && !done && (
        <>
          <p>
            Cancel the unfilled part of your {target.pair.id} order for {exact(target.open)} {target.pair.coin}? Any
            existing loans continue. Check your vault for released funds after cancellation. New unfilled orders
            normally have a five-minute cancellation delay.
            {refinance
              ? ' This cancels the refinance request for loan #' +
                refinance +
                '. Check any remaining Permit2 approval separately.'
              : ''}
          </p>
          {until && <section className="draftRisk">
            <span>{t('Cancellation wait ends')} · {localTime(until, language)}</span>
            <strong>{seconds > 0 ? <bdi>{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</bdi> : null}</strong>
          </section>}
          {refinance === undefined && (until || msg) && <button disabled={busy} onClick={()=>{status('');refresh(n=>n+1)}}>{t('Check again')}</button>}
          <button disabled={busy || refinance === undefined} onClick={() => run('confirm')}>
            Confirm cancellation
          </button>
        </>
      )}
      {position && !done && (
        <>
          <Identity pair={position.pair} />
          {plan ? <section className="management">
            <strong>{a(plan.intent.kind)} · {network.name}</strong>
            {language !== 'en' && <p>{plan.intent.kind === 'claim' && position.status === 4 ? a('claimFallback') : a(`${plan.intent.kind}Note` as const)}</p>}
            {plan.details.map((d,i)=><p key={i} lang="en" dir="ltr">{d}</p>)}
            <small>{a('block')} {String(plan.block)} · {a('expiry',{date:localTime(plan.deadline)})}</small>
            <button className="primary" disabled={busy} onClick={()=>operation(plan.intent,true)}>{a(plan.intent.kind)}</button>
            <button disabled={busy} onClick={()=>{preview(undefined);refresh(n=>n+1)}}>{language === 'en' ? 'Back to position' : a('back')}</button>
          </section> : !r ? (
            <>
              {position.status!==1 && (state ? <fieldset className="managementFrame" disabled={busy}>
                <DraftFields.Provider value={drafts}><Management s={state} review={operation}/></DraftFields.Provider>
                <button className="refreshLoan" onClick={()=>refresh(n=>n+1)}>{t('Refresh deadlines and options')}</button>
              </fieldset> : state===null ? <p role="status">{t('Position check unavailable.')} <button onClick={()=>refresh(n=>n+1)}>{t('Retry')}</button></p> : <small>{t('Checking deadlines and position…')}</small>)}
              {position.borrower && [0,4].includes(position.status) && state && (
                <>
                  {position.status===4 && <p>
                    {a('remainingPrincipal')} · {exact(state.loan.principal)} {position.pair.coin} · {txText('Collateral')}{' '}
                    {exact(state.loan.collateralAmount)} {position.pair.pledge}
                  </p>}
                  {state.stage==='Grace ended' && <p>{a('closedAdd')}</p>}
                  <section className="paymentPanel">
                  <strong tabIndex={-1} data-task="payment">{t('Payment and collateral')}</strong>
                  <div className="loanActions">
                    {(['Full repayment', 'Partial repayment', 'Interest only', 'Add collateral'] as const).map((x) =>
                      (state.stage==='Grace ended' && x!=='Add collateral') || (position.status===4 && x!=='Full repayment' && x!=='Add collateral') || (x === 'Partial repayment' && !position.allowsPartialRepay) ? null : (
                        <button
                          key={x}
                          disabled={busy}
                          aria-pressed={purpose === x}
                          onClick={() => {
                            if(x===purpose)return
                            pick(x)
                            input('')
                            status('')
                            if (x === 'Interest only') from('Wallet')
                          }}
                        >
                          {a(repaymentLabels[x])}
                        </button>
                      ),
                    )}
                  </div>
                  <small>{t({'Full repayment':'Pay the total due. Claiming released funds is separate.','Partial repayment':'Enter principal only. Interest and fees are added separately.','Add collateral':'Pledge more collateral. Debt and maturity stay unchanged.','Interest only':'Principal stays unchanged.'}[purpose])}</small>
                  {purpose !== 'Interest only' && (
                    <>
                      <p>{a('payFrom')} <Help topic="borrowing/payment-source"/></p>
                      <div className="switch">
                        {(['Wallet', 'Vault'] as const).map((x) => (
                          <button
                            key={x}
                            disabled={busy}
                            aria-pressed={source === x}
                            onClick={() => {
                              from(x)
                              status('')
                            }}
                          >
                            {txText(x)}
                          </button>
                        ))}
                      </div>
                      {purpose !== 'Add collateral' && state && vaultWait && <p className="risk">
                        {t(vaultWait)}{state.holderBlocker?.[0] === 2 && state.holderBlocker[1] > state.at && <> · {localTime(state.holderBlocker[1], language)}</>}
                      </p>}
                      {source === 'Vault' && (
                        <p>
                          {a('vaultSpend')}
                        </p>
                      )}
                    </>
                  )}
                  {purpose !== 'Full repayment' && (
                    <>
                      <label>
                        {purpose === 'Add collateral'
                          ? a('moreAmount')
                          : purpose === 'Interest only'
                            ? a('maxInterest')
                            : a('payPrincipal')}{' '}
                        ({token})
                        <span className="input">
                          <input
                            inputMode="decimal"
                            disabled={busy}
                            value={part}
                            placeholder="0.00"
                            onChange={(e) => input(e.target.value)}
                          />
                        </span>
                      </label>
                      {available !== undefined && (
                        <small>
                          {txText(source)} · {exact(available)} {token}
                        </small>
                      )}
                      {(purpose === 'Add collateral' || purpose === 'Partial repayment') && (
                        <PositionTarget
                          key={purpose + state.block}
                          adding={purpose === 'Add collateral'}
                          token={token}
                          hf={state.hf}
                          base={purpose === 'Add collateral' ? state.hf : state.principalHealth}
                          size={purpose === 'Add collateral' ? state.loan.collateralAmount : state.loan.principal}
                          available={available}
                          busy={busy}
                          set={input}
                          amount={parse(part)}
                        />
                      )}
                      {purpose === 'Add collateral' && available !== undefined && (
                        <Slider label={a('availableCollateral')} value={part} set={input} max={available} disabled={busy} />
                      )}
                      {purpose === 'Partial repayment' && (
                        <Slider
                          label={a('remainingPrincipal')}
                          value={part}
                          set={input}
                          max={state.loan.principal}
                          disabled={busy}
                          partial
                        />
                      )}
                      {purpose==='Partial repayment' && <PartialCost s={state} n={parse(part)}/>}
                      {purpose === 'Interest only' && (
                        <p>
                          {a('payInterestLimit')}
                        </p>
                      )}
                    </>
                  )}
                  </section>
                </>
              )}
              {(position.status===1 || (position.status===0 && (!position.borrower || (state && (state.stage!=='Grace ended' || purpose==='Add collateral')))) || (position.borrower && position.status===4 && state)) && <button disabled={busy} onClick={() => run('inspect')}>
                {position.borrower && [0,4].includes(position.status)
                  ? language === 'en' ? 'Review ' + purpose.toLowerCase() : a('review')+' · '+a(repaymentLabels[purpose])
                  : a('checkPosition')}
              </button>}
              {position.borrower && position.status===0 && state && state.stage!=='Grace ended' && <fieldset className="managementFrame" disabled={busy}><DraftFields.Provider value={drafts}><Release s={state} review={operation}/></DraftFields.Provider></fieldset>}
              {position.status===0 && state && state.stage!=='Grace ended' && <fieldset disabled={busy} className="managementFrame">
                <details className="releaseLoan" data-task="terms">
                  <summary>{position.borrower?t('Loan terms and automation'):t('Renewal settings')}</summary>
                  <small>{t('These settings open separately. Unsubmitted edits here will close.')}</small>
                  <button onClick={()=>route(position,'automation')}>{position.borrower?t('Payments, reserves and renewal'):t('Manage renewal terms')}</button>
                  {position.borrower && <button onClick={()=>route(position,'replace')}>{t('Conversion and refinancing')}</button>}
                </details>
              </fieldset>}
          </>) : r.l.status === 1 ? (
            <>
              {position.pending && <div className="claimPermission">
                <strong>{a('claimReady')} <Help topic="portfolio/claims" /></strong>
                <small role="status">{a(automatic?.position === position ? automatic.key : 'claimChecking')}</small>
              </div>}
              <p>
                {position.credits?.length ? (
                  <strong>
                    {a('estimateClaim')} · {position.credits.map((c) => exact(c.amount) + ' ' + c.coin).join(' + ')}
                    <br />
                  </strong>
                ) : (
                  a('claimUnknown')+' '
                )}
                {!position.borrower && !!position.held && !!position.credits?.length && (
                  <>
                    {a('includesHeld',{amount:exact(position.held)+' '+position.pair.coin})}{' '}
                  </>
                )}
                {a('repaidClaim')}
              </p>
              <button className="claimAction" disabled={busy} onClick={() => run('confirm')}>
                {a('claim')}
              </button>
              {combine && (
                <button className="claimAction" disabled={busy} onClick={combine}>
                  {a('otherOptions')}
                </button>
              )}
            </>
          ) : (
            <>
              <p>
                {a('principal')} {exact(r.l.principal)} {position.pair.coin}
                {r.l.status === 4
                  ? ' · '+a('pendingFallback')
                  : ' · '+a('maturity')+' ' + new Date(Number(r.maturity) * 1000).toLocaleString()}
              </p>
              {r.l.status === 0 && <section className="draftRisk">
                <strong>{a(windowLabels[repaymentWindow(r.at,r.maturity,r.graceEnd)])} · {txText('At review')} <Help topic="portfolio/deadlines"/></strong>
                {r.graceEnd >= r.maturity && r.maturity > 0n && <small>{a('graceEnd')} {new Date(Number(r.graceEnd)*1000).toLocaleString()}</small>}
                {r.at > r.graceEnd ? <small>{a('closedPay')}</small> :
                  r.at > r.maturity && <small>{a('pastDue')}</small>}
              </section>}
              <p>
                {txText('Collateral')} {exact(r.l.collateralAmount)} {position.pair.pledge} · {pct(Number(r.l.interestRateBps))} APR
              </p>
              <p>
                {position.borrower ? a(repaymentLabels[r.purpose]) : a('payoff')} · {r.purpose === 'Interest only' ? a('maximum')+' ' : ''}
                {exact(r.due)} {token}
              </p>
              {position.borrower && r.l.status===0 && r.purpose==='Full repayment' && (()=>{
                const parts=payoffParts(r.l.principal,r.due,r.at,r.maturity)
                return <section className="draftRisk">
                  <span>Principal · {exact(r.l.principal)} {token}</span>
                  {parts && <span>{parts.label} · {exact(parts.amount)} {token}</span>}
                  <small>After repayment the borrower position holder can claim {exact(r.l.collateralAmount)} {position.pair.pledge} to their vault.</small>
                </section>
              })()}
              {r.held && (
                <>
                  <p>
                    {a('heldForYou')} · {exact(r.held[1])} {position.pair.coin}
                  </p>
                  {r.held[1] > 0n &&
                    (r.held[3] ? (
                      <>
                        <p>{a('heldOpen')}</p>
                        <button disabled={busy} onClick={() => run('confirm')}>
                          {a('collect')}
                        </button>
                      </>
                    ) : (
                      <p>{a('frozen')}</p>
                    ))}
                </>
              )}
              {position.borrower && (
                <>
                  <p>
                    {txText(source)} · {r.available === undefined ? txText('Unavailable') : exact(r.available)} {token}
                  </p>
                  <FundFlow from={source} to={purpose === 'Add collateral' ? 'Pledged collateral' : 'Loan settlement'}
                    caption="At review" amount={exact(r.due)+' '+token}
                    effect={purpose === 'Add collateral' ? 'Added collateral is reserved for this loan.' : 'Interest and fees can change before confirmation. Any claim is separate.'}/>
                  {purpose === 'Add collateral' && (
                    <div className="access">
                      <b>
                        {txText('Collateral')} · {exact(r.l.collateralAmount + r.part)} {token}
                      </b>
                      <p>
                        HF · {txText(healthText(r.hf))} → ≈ {txText(healthText(projectedHealth(r.hf, r.l.collateralAmount, r.part)))} · {a('health')}
                      </p>
                    </div>
                  )}
                  {purpose === 'Partial repayment' && (
                    <p>
                      {a('partialDue',{amount:exact(r.l.principal - r.part)+' '+token,fees:exact(r.due - r.part)+' '+token})}
                      {" "}{a("afterHealth")} · {txText(healthTextAtOpen(r.afterHealth))}
                    </p>
                  )}
                  {source === 'Vault' ? (
                    <p>
                      {a('noApproval')}{' '}
                      {purpose !== 'Add collateral' &&
                        a('uncapped')}
                    </p>
                  ) : (
                    <p>
                      {a('upTo',{amount:exact(r.cap)+' '+token})}
                      {r.cap > r.due && <small> {t('The approval includes a margin for interest. Unused approval may remain after payment.')}</small>}
                    </p>
                  )}
                  {source === 'Wallet' && r.allowance > 0n ? (
                    <p>{a('resetFirst')}</p>
                  ) : (r.available ?? 0n) < r.due ? (
                    <p role="alert">{a('lowBalance')}</p>
                  ) : (
                    <button className="primary" disabled={busy} onClick={() => run('confirm')}>
                      {txText(source === 'Vault' ? 'Confirm from vault' : 'Approve and confirm')}
                    </button>
                  )}
                  <button
                    disabled={busy}
                    onClick={() => {
                      quote(undefined)
                      status('')
                    }}
                  >
                    {a('edit')}
                  </button>
                </>
              )}
            </>
          )}
        </>
      )}
      {msg && <p role="status">{txText(msg)}</p>}
      {done && r && approval === null && <p>{t('Could not verify the remaining approval.')}</p>}
      {done && r && approval != null && approval > 0n && <section className="draftRisk">
        <strong>{t('Remaining token approval')} · <bdi>{exact(approval)} {token}</bdi></strong>
        <small>{t('Resetting removes permission to spend this token. It requires a separate wallet transaction.')}</small>
      </section>}
      {done &&
        r?.l.status === 1 &&
        credits.map((item) => (
          <button key={item.coin} className="primary claimWithdrawal" disabled={busy} onClick={() => reviewWithdrawal(item)}>
            <span>{a('reviewWithdrawal')}</span> <span>{exact(item.amount)} {item.coin}</span>
          </button>
        ))}
      {done && r?.l.status === 1 && (
        <button
          disabled={busy}
          onClick={() => {
            close()
            if (location.hash === '#/portfolio/funds') document.getElementById('vault-funds')?.scrollIntoView()
            else location.hash = '#/portfolio/funds'
          }}
        >
          View vault funds
        </button>
      )}
      {done && (
        <p>
          <a href="#/activity/mine" onClick={close}>
            My activity
          </a>
        </p>
      )}
      {hash && (
        <a target="_blank" rel="noreferrer" href={explorer + '/tx/' + hash}>
          {txText('View transaction')}
        </a>
      )}
      {(!done || approval === null || (approval !== undefined && approval > 0n)) && r?.source === 'Wallet' && r.p.borrower && (r.l.status === 0 || r.l.status === 4) && !busy && (
        <button onClick={() => run('reset')}>Reset {token} allowance to zero</button>
      )}
    </Dialog>
  )
}

function Approvals({ account }: { account: Address }) {
  const txText = useTransactionText()
  const selectedProvider = useWalletProvider()
  const [rows, set] = useState<Awaited<ReturnType<typeof allowances>>>()
  const [busy, pending] = useState(false),
    [message, status] = useState(''),
    [hash, tx] = useState<Hex>()
  async function check(coin?: keyof typeof assets, shared = false) {
    if (
      coin &&
      shared &&
      !window.confirm(
        'Reset the entire ' +
          coin +
          ' approval for Permit2? This can interrupt refinance requests and trades in other apps.',
      )
    )
      return
    const provider = selectedProvider
    if (!provider || busy) return
    pending(true)
    status('Reading wallet…')
    tx(undefined)
    try {
      if (coin)
        await resetAllowance(
          account,
          provider,
          assets[coin],
          (s, h) => {
            status(s)
            if (h) tx(h)
          },
          shared,
        )
      const result = await allowances(account, provider)
      set(result)
      status(result.length ? '' : 'No remaining approvals for supported tokens.')
    } catch {
      set(undefined)
      status('Could not verify approvals. Check the network and your wallet.')
    } finally {
      pending(false)
    }
  }
  return (
    <details className="panel pad">
      <summary>Check token approvals</summary>
      <p>
        After a failed trade or a repayment, your wallet may still allow the protocol to spend tokens. Reset unused
        approvals here.
      </p>
      <button disabled={busy} onClick={() => check()}>
        Check wallet
      </button>
      {rows?.map(({ coin, amount, shared }) => (
        <p key={coin + shared}>
          {shared ? 'Permit2 (shared across apps)' : 'Vaipakam'} · {exact(amount)} {coin}{' '}
          <button disabled={busy} onClick={() => check(coin, shared)}>
            Reset {coin} allowance to zero
          </button>
        </p>
      ))}
      <span role="status">{txText(message)}</span>{' '}
      {hash && (
        <a target="_blank" rel="noreferrer" href={explorer + '/tx/' + hash}>
          {txText('View receipt')}
        </a>
      )}
    </details>
  )
}

function MarketWallet({
  pair,
  items,
  error,
  select,
}: {
  pair: Pair
  items?: Awaited<ReturnType<typeof inventory>>
  error: boolean
  select: (p: Holding | HeldOffer) => void
}) {
  const [orders, switchTab] = useState(false)
  const positions = items?.loans.filter((l) => l.pair.id === pair.id) ?? []
  const open = items?.orders.filter((l) => l.pair.id === pair.id) ?? []
  const borrowed = positions.filter((l) => l.borrower && l.status === 0)
  const group = summarize(borrowed)
  const rows: (Holding | HeldOffer)[] = orders ? open : positions
  return (
    <section className="panel marketWallet">
      <div className="between">
        <div className="tabs">
          <button aria-pressed={!orders} onClick={() => switchTab(false)}>
            My positions {items && !error && positions.length}
          </button>
          <button aria-pressed={orders} onClick={() => switchTab(true)}>
            My orders {items && !error && open.length}
          </button>
        </div>
        <a href="#/activity/mine">My activity ↗</a>
      </div>
      {!orders && !error && borrowed.length > 1 && (
        <div className="leg">
          <b>
            {exact(group.amount)} {pair.coin} borrowed · {pct(group.apr)} weighted APR
          </b>
          <small>
            {borrowed.length} active loans in this market · {exact(group.collateral)} {pair.pledge} collateral. Manage
            repayments separately.
          </small>
        </div>
      )}
      {error ? (
        <p role="alert">Could not verify your positions.</p>
      ) : !items ? (
        <p>Checking wallet…</p>
      ) : !rows.length ? (
        <p>No {orders ? 'orders' : 'positions'} for this pair.</p>
      ) : (
        <Pages
          key={String(orders)}
          rows={rows}
          size={5}
          render={(page) =>
            page.map((l) => (
              <div key={l.id + ('borrower' in l ? String(l.borrower) : 'order')} className="between leg">
                {'borrower' in l ? (
                  <span>
                    {l.borrower && <PartTerms loan={l}/>}
                    Loan #{l.id} · {l.borrower ? 'Borrow' : 'Lend'} ·{' '}
                    {l.status === 0
                      ? exact(l.principal) + ' ' + pair.coin + ' at ' + pct(l.rate)
                      : l.status === 1
                        ? 'Repaid'
                        : 'Check settlement'}
                    {l.status === 0 && (
                      <small>
                        {l.due ? 'Due ' + new Date(Number(l.due) * 1000).toLocaleString() : 'Due date unavailable'}
                      </small>
                    )}
                  </span>
                ) : (
                  <span>
                    #{l.id} · {l.lender ? 'Lend' : 'Borrow'} · {exact(l.open)} {pair.coin}{' '}
                    {l.expired ? 'expired' : 'unfilled'}
                  </span>
                )}
                <button onClick={() => select(l)}>{'borrower' in l ? 'Manage' : 'Cancel order'}</button>
              </div>
            ))
          }
        />
      )}
      <a href="#/portfolio/auto">Manage Auto-lend ↗</a>
    </section>
  )
}
