import { useAdvancedText, useTransactionText } from './transactionContext.ts'
import { repaymentText } from './repaymentCopy.ts'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { Help } from './help/Guide.tsx'
import {network} from './chains.ts'
import { useWalletProvider } from './walletContext.ts'
import { ArrowLeftRight } from 'lucide-react'
import { NumberLookup } from './PortfolioPanel.tsx'
import { useContext, useEffect, useState, type ReactNode } from 'react'
import { zeroAddress, type Address, type Hex } from 'viem'
import { exact, parse, names, pct, type SymbolName } from './model.ts'
import { explorer, type Holding, type Trade } from './protocol.ts'
import {
  action,
  createRequest,
  details,
  findRequest,
  permitTask,
  vaultSale,
  type Task,
  type Details,
} from './replaceLoan.ts'
import { requestWindow, saleLimit, readyPermit, permit2 } from './conversion.ts'
import { Dialog } from './ui.tsx'
import { stamp } from './rules.ts'
import { ReviewDialog } from './ReviewDialog.tsx'
export function Workflow({
  title,
  showRefresh = true,
  close,
  children,
}: {
  title: string
  showRefresh?: boolean
  close: () => void
  children: (review: (t: Task) => void) => ReactNode
}) {
  const a = useAdvancedText()
  const txText = useTransactionText()
  const locale = useContext(DisplayLanguage)
  const r = repaymentText(locale)
  const [ack, accept] = useState(false),
    [task, set] = useState<Task>(),
    [busy, lock] = useState(false),
    [msg, status] = useState(''),
    [hash, link] = useState<Hex>(),
    [nonce, reload] = useState(0)
  async function confirm() {
    if (!task || busy || (task.warning && !ack)) return
    lock(true)
    status(r('Checking the latest state…'))
    link(undefined)
    try {
      await task.run((message, h) => {
        status(message)
        if (h) link(h)
      })
      status(r('Confirmed. Check the updated details below.'))
    } catch {
      status(r('Could not confirm. Check the latest settings, receipts and any token approvals before trying again.'))
    } finally {
      set(undefined)
      reload((n) => n + 1)
      lock(false)
    }
  }
  return (
    <Dialog title={title} close={busy ? undefined : close}>
      <div className="automation">
        {msg && (
          <p role="status">
            {txText(msg)}{' '}
            {hash && (
              <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
                {txText('View receipt')} ↗
              </a>
            )}
          </p>
        )}
        {task ? (
          <>
            <h3>{a('review')} · {network.name}</h3>
            {task.accessReview ? (
              <section className="accessReview">
                <div className="reviewAccount">Vault <bdi dir="ltr">{task.accessReview.account}</bdi></div>
                <strong>{task.accessReview.change}</strong>
                {task.accessReview.enforcement && <p className="enforcementNote">{task.accessReview.enforcement}</p>}
                <p>{task.accessReview.risk}</p>
                {task.accessReview.terms && <p>{task.accessReview.terms}</p>}
                <p className="reviewCost">{task.accessReview.cost}</p>
              </section>
            ) : <p>{task.label}</p>}
            {task.warning && (
              <label className="reviewConsent">
                <input type="checkbox" checked={ack} onChange={(e) => accept(e.target.checked)} />
                <span>{task.warning}</span>
              </label>
            )}
            <button className="primary" disabled={busy || (!!task.warning && !ack)} onClick={confirm}>
              {txText('Confirm in wallet')}
            </button>
            <button disabled={busy} onClick={() => set(undefined)}>
              {a('back')}
            </button>
          </>
        ) : (
          <div key={nonce} className="automation">
            {children((t) => {
              accept(false)
              set(t)
              status('')
              link(undefined)
            })}
            {showRefresh && <button onClick={() => reload((n) => n + 1)}>{r('Refresh details')}</button>}
          </div>
        )}
      </div>
    </Dialog>
  )
}
export function RefinanceLookup({ account, refresh }: { account: Address; refresh: () => void }) {
  const txText = useTransactionText()
  const locale = useContext(DisplayLanguage)
  const r = repaymentText(locale)
  const selectedProvider = useWalletProvider()
  const [id, set] = useState(''),
    [trade, open] = useState<Trade>(),
    [msg, say] = useState('')
  async function check() {
    say(r('Checking request…'))
    try {
      open(await findRequest(parse(id, 0), account, selectedProvider!))
      say('')
    } catch {
      say(r('No supported refinance request found. Check the order number and network.'))
    }
  }
  return (
    <NumberLookup topic="borrowing/refinance"
      icon={ArrowLeftRight}
      title={r('Fund a refinance request')}
      help={r('Enter the request number shared by the borrower to review the rate and collateral before lending.')}
      label={r('Request number')}
      value={id}
      change={set}
      submit={check}
      action={r('Check request')}
    >
      {msg && <p role="status">{txText(msg)}</p>}
      {trade && (
        <ReviewDialog
          account={account}
          trade={trade}
          close={() => {
            open(undefined)
            refresh()
          }}
          refresh={refresh}
        />
      )}
    </NumberLookup>
  )
}
type Props = { d: Details; review: (t: Task) => void }
export function Alternatives({ p, close }: { p: Holding; close: () => void }) {
  const locale = useContext(DisplayLanguage)
  const r = repaymentText(locale)
  const t = useDisplayText()
  const [swap, choose] = useState(true)
  return (
    <Workflow title={t('Loan') + ' #' + p.id + ' · ' + r('Repayment options')} close={close}>
      {(review) => <Options p={p} review={review} swap={swap} choose={choose} />}
    </Workflow>
  )
}
function Options({
  p,
  review,
  swap,
  choose,
}: {
  p: Holding
  review: Props['review']
  swap: boolean
  choose: (swap: boolean) => void
}) {
  const locale = useContext(DisplayLanguage)
  const r = repaymentText(locale)
  const t = useDisplayText()
  const [d, set] = useState<Details>(),
    [error, fail] = useState(false)
  useEffect(() => {
    let live = true
    details(p)
      .then((x) => {
        if (live) set(x)
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [p])
  if (!d)
    return <p>{error ? r('Active loan unavailable. Refresh Portfolio to check settlement.') : r('Reading loan terms…')}</p>
  return (
    <>
      <strong>
        {exact(d.old.principal)} {p.pair.coin} · {pct(Number(d.old.interestRateBps))} APR
      </strong>
      <p>{t('Due')} {stamp(d.s.loan!.due)}</p>
      <div className="switch">
        <button aria-pressed={swap} onClick={() => choose(true)}>
          {r('Convert & repay')}
        </button>
        <button aria-pressed={!swap} onClick={() => choose(false)}>
          {r('Refinance')}
        </button>
      </div>
      {swap ? <Sale d={d} review={review} /> : <Refinance d={d} review={review} />}
    </>
  )
}
function Sale({ d, review }: Props) {
  const a = useAdvancedText()
  const {
    p: {
      pair: { pledge, coin },
    },
    sale,
    hold,
    old,
  } = d
  const locale = useContext(DisplayLanguage)
  const r = repaymentText(locale)
  const [asset, pick] = useState<SymbolName>(pledge),
    [amount, set] = useState(''),
    [error, fail] = useState(false)
  const cap = sale ? saleLimit(sale[0], old.collateralAmount) : 0n
  const blocked = !!hold[0] || !d.routes.length || d.s.paused !== false
  return (
    <>
      <p>{r('Close the loan by selling tokens on {network}. Only the registered test swap adapter is supported.',{network:network.name})}</p>
      {blocked && (
        <p role="alert">
          {hold[0] === 2
            ? r('Conversion unlocks {time}. You can still pay from your wallet.',{time:stamp(hold[1])})
            : r('No verified route available right now.')}
        </p>
      )}
      <h3>{r('Use pledged collateral')}<Help topic="borrowing/conversion"/></h3>
      {sale ? (
        <>
          <p>
            {r('Estimated sale')} · {exact(sale[0])} / {exact(old.collateralAmount)} {pledge} · {r('Payoff now')} · {exact(sale[2])} {coin}.{' '}
            {r('The sale limit includes up to 1% extra for price changes.')}
          </p>
          <button
            disabled={blocked}
            onClick={() =>
              review(
                action(
                  d,
                  a('sale',{amount:exact(cap)+' '+pledge, net:exact(sale[1])+' '+coin}),
                  { name: 'swapToRepayFull', args: [d.s.id, d.routes, cap, d.now + 300n] },
                ),
              )
            }
          >
            {a('reviewSale')}
          </button>
        </>
      ) : (
        <p>{r('No full payoff quote for this collateral.')}</p>
      )}
      <h3>{r('Use available vault funds')}<Help topic="portfolio/vault"/></h3>
      <label>
        {r('Sell from vault')}{' '}
        <select
          value={asset}
          onChange={(e) => {
            pick(e.target.value as SymbolName)
            set('')
          }}
        >
          {names
            .filter((n) => n !== coin)
            .map((n) => (
              <option key={n}>{n}</option>
            ))}
        </select>
      </label>
      <label className="input">
        {r('Amount')}
        <input inputMode="decimal" value={amount} onChange={(e) => set(e.target.value)} />
        {asset}
      </label>
      <button
        disabled={blocked || !parse(amount)}
        onClick={() =>
          vaultSale(d, asset, parse(amount), locale)
            .then(review)
            .catch(() => fail(true))
        }
      >
        {r('Preview vault sale')}
      </button>
      {error && (
        <p role="alert">{r('Check your vault balance and enter enough to cover the debt. A reliable price is required.')}</p>
      )}
    </>
  )
}
function Refinance({ d, review }: Props) {
  const a = useAdvancedText()
  const txText = useTransactionText()
  const locale = useContext(DisplayLanguage)
  const r = repaymentText(locale)
  const t = useDisplayText()
  const { s, p, old, caps, offerId, live, offer, payment, approval } = d,
    coin = p.pair.coin
  const [checking, check] = useState(false),
    [failed, fail] = useState(false),
    [rate, set] = useState(String(Number(old.interestRateBps) / 100)),
    [term, days] = useState(''),
    [end, date] = useState('')
  const expiry = Date.parse(end + 'T23:59:59Z'),
    limit = Number.isFinite(expiry) ? BigInt(expiry / 1000) : 0n
  const bps = Number(parse(rate, 2)),
    until = requestWindow(term, caps.maxNewExpiry, d.now, d.grace)
  const valid = (bps > 0 || /^0(\.0{1,2})?$/.test(rate)) && bps <= 10000
  const authorized = readyPermit(payment, p.account, d.now)
  return (
    <>
      <p>
        {a('carry')}
      </p>
      <p>
        {r('Payoff now')} · {exact(payment[1])} {coin}. {r('Wallet share now')} · {exact(payment[3])} {coin}.
      </p>
      {!d.auto && <p>{r('Automatic matching is off. A lender can accept a shared request directly.')}</p>}
      {caps.enabled && (
        <p>
          {r('Current limit')} · {pct(caps.maxRateBps)} APR · {r('Latest new end (UTC)')} · {stamp(caps.maxNewExpiry)}
        </p>
      )}
      {!!offerId && offer ? (
        <>
          <h3>{r('Request')} #{String(offerId)}</h3>
          <p>
            {live ? r('Open') : r('Inactive')} · {pct(Number(offer.interestRateBps))} APR · {String(offer.durationDays)} {t('days')}
            · {r('Expires')} {stamp(offer.expiresAt)}. {r('Cancellation')} · {t('Orders you hold')}
          </p>
          {!offer.refinanceCarryOver && (
            <p>{r('This request uses separate collateral. Authorization here requires a carry-over request.')}</p>
          )}
          {live && (
            <>
              <p>
                {r('Maximum wallet share through expiry')} · {exact(payment[4])} {coin}.
              </p>
              {authorized ? (
                approval < payment[3] || s.funds[0].balance < payment[3] ? (
                  <p>
                    {r('Insufficient wallet funds or Permit2 approval. Restore funds or remove permission and authorize again.')}
                  </p>
                ) : (
                  <p>{r('Share request #{id} with a lender. Keep the payoff funds available.',{id:String(offerId)})}</p>
                )
              ) : (
                payment[5] === zeroAddress &&
                offer.refinanceCarryOver && (
                  <>
                    <p>
                      {r('Approve the exact maximum for Permit2, sign once for this request, then attach the signature. The loan remains due until filled.')}
                    </p>
                    <button
                      disabled={s.funds[0].balance < payment[4] || (!!approval && approval !== payment[4])}
                      onClick={() => review({...permitTask(d),label:a('permit',{amount:exact(payment[4])+' '+coin,id:String(offerId)})})}
                    >
                      {a('review')} · {a('authorization')}
                    </button>
                    {s.funds[0].balance < payment[4] && <p>{r('Insufficient {coin} in wallet.',{coin})}</p>}
                  </>
                )
              )}
              {payment[5] !== zeroAddress && (
                <button
                  onClick={() =>
                    review(
                      action(
                        d,
                        a('remove',{id:String(offerId)}),
                        { name: 'clearRefinancePayoffPermit', args: [offerId] },
                      ),
                    )
                  }
                >
                  {a('review')} · {a('turnOff')} · {a('authorization')}
                </button>
              )}
            </>
          )}
        </>
      ) : s.group?.instructions.repayAtDue ? (
        <p>{r('Turn off automatic full repayment before setting limits.')}</p>
      ) : (
        <>
          <label className="input">
            APR
            <input inputMode="decimal" value={rate} onChange={(e) => set(e.target.value)} />%
          </label>
          <label className="input">
            {r('Latest new end (UTC)')}
            <input type="date" value={end} onChange={(e) => date(e.target.value)} />
          </label>
          <button
            disabled={!valid || limit <= d.now}
            onClick={() =>
              review(
                action(
                  d,
                  a('bounds',{ rate:pct(bps), date:stamp(limit) }),
                  { name: 'setAutoRefinanceCaps', args: [s.id, true, bps, limit] },
                ),
              )
            }
          >
            {a('reviewLimits')}
          </button>
          {caps.enabled && (
            <>
              <label className="input">
                {r('New term')}
                <input value={term} inputMode="numeric" onChange={(e) => days(e.target.value)} />
                {t('days')}
              </label>
              <p>
                {r('Enter 1–365 days within your limit. Requests stay open for up to two days. Cancel the request before changing this loan.')}
              </p>
              <button
                className="primary"
                disabled={checking || !valid || bps > caps.maxRateBps || !until || !!s.funds[1].allowance}
                onClick={() => {
                  check(true)
                  fail(false)
                  createRequest(
                    d,
                    bps,
                    Number(term),
                    until!,
                    [
                      r('Single-fill refinance request'), exact(old.principal)+' '+coin,
                      pct(bps)+' APR', term+' '+t('days'),
                      t('Collateral')+' '+exact(old.collateralAmount)+' '+p.pair.pledge,
                      r('Expires')+' '+stamp(until!),
                      r('Pro-rata interest and partial repayment allowed. Payoff permission may still be required. An open request blocks renewal.'),
                    ].join(' · '),
                    locale,
                  )
                    .then(review)
                    .catch(() => fail(true))
                    .finally(() => check(false))
                }}
              >
                {checking ? a('checkRate') : txText('Review request')}
              </button>
              {failed && <p role="alert">{r('Unable to verify the rate. Refresh the loan and try again.')}</p>}
              {!!s.funds[1].allowance && <p>{r('Reset the protocol collateral approval in Portfolio first.')}</p>}
              <button
                onClick={() =>
                  review(
                    action(d, a('turnOff') + ' · ' + a('limits'), {
                      name: 'setAutoRefinanceCaps',
                      args: [s.id, false, 0, 0n],
                    }),
                  )
                }
              >
                {a('review')} · {a('turnOff')} · {a('limits')}
              </button>
            </>
          )}
        </>
      )}
      {!!approval && (
        <button
          onClick={() =>
            review(
              action(
                d,
                a('permitReset',{amount:exact(approval)+' '+coin}),
                { name: 'approve', args: [permit2, 0n] },
                s.tokens[0],
              ),
            )
          }
        >
          {a('review')} · Permit2 · {txText('Reset token allowance to zero')}
        </button>
      )}
    </>
  )
}
