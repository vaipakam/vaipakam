import { usePendingInstant } from './usePendingInstant.ts'
import {matchText} from './matchText.ts'
import { useAdvancedText, useTransactionText, useLiquidationText, useTokenNotice } from './transactionContext.ts'
import { instantText } from './instantCopy.ts'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { Notice } from './Notice.tsx'
import {healthTextAtOpen} from "./ltv.ts"
import { refusal } from './waveRefusal.ts'
import { Lender, OpenedLoans } from './LoanParts.tsx'
import { FundFlow } from './FundFlow.tsx'
import {network} from './chains.ts'
import { useContext, useState, useEffect } from 'react'
import type { Address, Hex } from 'viem'
import { Dialog, Identity, GateNotice } from './ui.tsx'
import { UnlockTime } from './UnlockTime.tsx'
import { assets, pairs, symbol, short, exact, pct, number, units, type Pair } from './model.ts'
import { diamond, explorer, sender, type AccessSnapshot } from './protocol.ts'
import { localTime } from './waitTime.ts'
import { utcDate } from './planning.ts'
import type { Data, Rule } from './automatic.ts'
import { Allocation } from './Allocation.tsx'
import { compareRoutes, type allocate } from './routing.ts'
import type { Trade } from './protocol.ts'
type Comparison = { directPlan: ReturnType<typeof allocate>; review: (trade: Trade) => void }
import { groupMixed } from './automationData.ts'
import { RouteList } from './RouteList.tsx'
import { mixedParts, sourceClass, type Terms } from './instantPlan.ts'
import {
  availability,
  permission,
  changePermission,
  compareInstant,
  reconcile,
  executeInstant,
  type InstantQuote,
} from './instant.ts'

function estimate(value: bigint) {
  const text = number(units(value))
  return text.replaceAll(',', '') === exact(value) ? text : '≈ ' + text
}
function explain(e: unknown) {
  const reason=refusal(e)
  if(reason) return reason
  return e instanceof Error && e.constructor === Error && e.message.length < 160 && !e.message.includes('http')
    ? e.message
    : 'Could not confirm this action. Check your wallet, market access and current prices.'
}

function useProgress() {
  const locale = useContext(DisplayLanguage)
  const translate = instantText(locale)
  const txText = useTransactionText()
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [message, status] = useState(''),
    [hash, track] = useState<Hex>()
  function report(text: string, h?: Hex) {
    status(text)
    if (h) track(h)
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return
    wait(true)
    fail('')
    status('Checking the network…')
    try {
      await fn()
    } catch (e) {
      const reason=explain(e)
      fail(reason==='The rule changed. Refresh before continuing.' ? 'Rule changed. Refresh Auto-lend.'
        : reason==='Manage renewal and takeover permissions together in the original client.'
          ? 'Renewal or takeover permission is active. These permissions cannot be edited here.' : reason)
      status('Check your receipts before trying again.')
    } finally {
      wait(false)
    }
  }
  const info = (
    <>
      {message && <p role="status"><Notice text={translate(txText(message))}/></p>}
      {hash && (
        <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
          {txText('View transaction')} ↗
        </a>
      )}
      {error && <p role="alert"><Notice text={translate(error)}/></p>}
    </>
  )
  return { busy, error, report, run, info }
}

export function InstantRule({ data, rule, changed }: { data: Data; rule: Rule; changed: () => void }) {
  const locale = useContext(DisplayLanguage)
  const translate = instantText(locale)
  const tokenNotice = useTokenNotice()
  const t = useDisplayText()
  const a = useAdvancedText()
  const pair = pairs.find((p) => p.coin === data.coin && p.pledge === symbol(rule.collateralAsset))
  const [view, set] = useState<Awaited<ReturnType<typeof permission>>>(),
    [done, finish] = useState(false)
  const { busy, report, run, info } = useProgress()
  if (!pair) return null
  const k = { pair, provider: data.provider, account: data.account }
  const on = view?.consent.fills
  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() =>
          run(async () => {
            const p = await permission(k, rule.slot)
            if (p.rule.termsSetAt !== rule.detail.termsSetAt) throw Error('Rule changed. Refresh Auto-lend.')
            set(p)
            report('')
          })
        }
      >
        {translate('Instant lending settings')}
      </button>
      {!view && info}
      {view && (
        <Dialog
          topic="lending/instant" title={translate('Instant lending')}
          close={
            busy
              ? undefined
              : () => {
                  set(undefined)
                  if (done) changed()
                }
          }
        >
          <div className="instantPermission">
          <Identity pair={pair} />
          <p>
            {a('rule')} {rule.slot + 1} · {short(data.account)} · {network.name}
          </p>
          {!done && (
            <>
              <p>
                <strong>{translate(on ? 'Instant fills enabled.' : 'Instant fills disabled.')}</strong>{' '}{translate('When enabled, borrowers can use your lending balance directly at the rule’s effective minimum APR, without waiting for a keeper or another signature.')}
              </p>
              <dl className="reviewFigures">
                <div><dt>{translate('Minimum APR')}</dt><dd>{pct(Number(rule.minRateBps))}</dd></div>
                <div><dt>{translate('Exposure limit')}</dt><dd><bdi>{exact(rule.maxExposure)} {pair.coin}</bdi></dd></div>
                <div><dt>{translate('Maximum term')}</dt><dd>{rule.maxDurationDays} {t('days')}</dd></div>
              </dl>
              <p>
                {translate('Interest accrues for time borrowed. Loans can default. Changing this setting leaves existing loans and ordinary matching in place. Replacing the rule clears instant permissions.')}
              </p>
              {on && view.ready > view.now && <UnlockTime at={view.ready} />}
              {view.tokenWarning && <p role="alert">{tokenNotice(view.tokenWarning)}</p>}
              {view.reason && <p>{translate(view.reason)}</p>}
              {view.consent.renewal || view.consent.takeover ? (
                <p>{translate('Renewal or takeover permission is active. These permissions cannot be edited here.')}</p>
              ) : (
                (on || !view.reason) && (
                  <>
                    {!on && (
                      <p>
                        {translate('Allow at least {seconds} seconds after confirmation. By enabling, you accept the loan terms and risks for this rule.',{seconds:String(view.age)})}
                      </p>
                    )}
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          await changePermission(k, view, report)
                          finish(true)
                          report(on ? 'Instant fills disabled.' : 'Instant fills enabled.')
                          const live = await permission(k, rule.slot)
                          if (live.consent.fills)
                            report(translate('Instant fills enabled.')+' '+translate('Earliest access')+' · '+localTime(live.ready,locale))
                        })
                      }
                    >
                      {translate(on ? 'Disable instant fills' : 'Enable instant fills')}
                    </button>
                  </>
                )
              )}
            </>
          )}
          {info}
          </div>
        </Dialog>
      )}
    </>
  )
}

export function InstantBorrow({
  access,
  terms,
  ready,
  directPlan,
  review,
}: Comparison & { access?: AccessSnapshot; terms: Terms; ready: boolean }) {
  const locale = useContext(DisplayLanguage)
  const translate = instantText(locale)
  const pending = usePendingInstant(access?.account)
  const [reason, stop] = useState<string>(),
    [open, show] = useState<{ terms: Terms; access: AccessSnapshot } & Comparison>()
  useEffect(() => {
    let active = true
    if (!access) return
    availability(access)
      .then((s) => {
        if (active) stop(s ?? '')
      })
      .catch(() => {
        if (active) stop('Instant access could not be verified.')
      })
    return () => {
      active = false
    }
  }, [access])
  // A background access refresh or UTC rollover must not replace the terms
  // being reviewed or hide a pending wallet transaction.
  if (open)
    return (
      <InstantReview
        terms={open.terms}
        directPlan={open.directPlan}
        review={open.review}
        account={open.access.account}
        provider={open.access.provider}
        close={() => show(undefined)}
      />
    )
  if (!access) return null
  if (pending) return (
    <section className="match">
      <p role="status">{matchText(locale)('receiptHold')}</p>
      <button type="button" onClick={() => show({ terms, access, directPlan, review })}>
        {translate('Recheck')}
      </button>
    </section>
  )
  if (reason !== '') return <small>{translate(reason ?? 'Checking instant access…')}</small>
  const valid =
    terms.days > 0 &&
    terms.days <= 365 &&
    terms.apr > 0 &&
    terms.apr <= 10000 &&
    !!terms.amount &&
    !!terms.collateral
  return (
    <section className="match">
      <b>{translate('Compare instant routes')}</b>
      <p>
        {matchText(locale)('joint')}{' '}
        {translate(valid
          ? 'This uses your full collateral entry.'
          : 'Choose a date and enter the amount, collateral and maximum APR.')}
      </p>
      <button
        type="button"
        disabled={!ready || !valid}
        onClick={() => show({ terms, access, directPlan, review })}
      >
        {translate('Check instant rate')}
      </button>
    </section>
  )
}

function InstantReview({
  directPlan,
  review,
  terms,
  account,
  provider,
  close,
}: {
  directPlan: Comparison['directPlan']
  review: Comparison['review']
  terms: Terms
  account: Address
  provider: AccessSnapshot['provider']
  close: () => void
}) {
  const locale = useContext(DisplayLanguage)
  const translate = instantText(locale)
  const tokenNotice = useTokenNotice()
  const stampText = useLiquidationText()
  const a = useAdvancedText()
  const txText = useTransactionText()
  const [settled, receipt] = useState<Awaited<ReturnType<typeof executeInstant>>>()
  const [openingHash, rememberOpening] = useState<Hex>()
  const [guide, guideGrouping] = useState(true)
  const [parts, offerGroup] = useState<ReturnType<typeof mixedParts>>()
  const [quotes, set] = useState<InstantQuote[]>([]),
    [selected, select] = useState(""),
    [done, finish] = useState(false),
    [ok, agree] = useState(false),
    [ack, accept] = useState(false)
  const { busy, error, report, run, info } = useProgress()
  const { pair, amount, days, collateral } = terms
  const coin = ' ' + pair.coin,
    token = ' ' + pair.pledge
  const pending = usePendingInstant(account)
  useEffect(() => {
    if (pending) {
      agree(false)
      accept(false)
    }
  }, [pending])
  const rows = [
    ...(directPlan?.options ?? []).map(plan => ({
      ...plan, id: 'd' + plan.orders.length, label: translate('Direct route'), count: plan.orders.length,
    })),
    ...quotes.map((quote, i) => {
      const kind = sourceClass(quote.sources)
      const label = kind === 'rules' ? 'Auto-lend' : kind === 'orders' ? 'Pro-rata'
        : quote.native ? 'Pro-rata + Auto-lend' : translate('Direct route') + ' + Auto-lend'
      return { ...quote, id: 'i' + i, label, count: quote.sources.length, collateral }
    }),
  ].sort((x,y) => compareRoutes(terms.preference ?? 'cost', amount, x.cost-y.cost, x.count-y.count))
  const current = rows.find(row => row.id === selected) ?? rows[0]
  const q = current && 'sources' in current ? current : undefined
  const direct = current && 'orders' in current ? current : undefined
  const reset = q && q.allowance !== 0n && q.allowance !== q.wallet
  function choose(id: string) {
    agree(false)
    accept(false)
    guideGrouping(true)
    select(id)
  }
  function check() {
    agree(false)
    accept(false)
    set([])
    select("")
    run(async () => {
      if (await reconcile({ pair, account, provider }, report)) {
        finish(true)
        return
      }
      set(await compareInstant({ pair, account, provider }, terms))
      report('')
    })
  }
  useEffect(check, [])
  return (
    <Dialog topic="lending/instant" title={a(done ? 'status' : 'instant')} close={busy ? undefined : close}>
      <Identity pair={pair} />
      <p>{network.name} · {short(account)}</p>
      {!pending && !done && (quotes.length > 0 || !!error) && rows.length > 0 && (
        <>
          <small>
            {a('rank')} · {a(terms.preference === 'fewest' ? 'fewest' : terms.preference === 'balanced' ? 'balanced' : 'lowest')}
          </small>
          <RouteList rows={rows} pair={pair} active={current.id} disabled={busy} select={choose}/>
          {direct && !busy && <Allocation pair={pair} plan={direct} review={trade => { close(); review(trade) }}/>}
        </>
      )}
      {q && !pending && !done && (
        <>
          <h3>{a('instant')} · {txText('Total estimated cost')} {estimate(q.cost) + coin}</h3>
          <FundFlow amount={exact(collateral)+token} from="Vault and wallet amounts below" to="Pledged collateral"
            effect="Each fill opens a loan. Net proceeds go to your vault. Token approval alone opens no loan."/>
          <p>
            {a('search')} {q.limited && a('limited')}
          </p>
          {q.fills.map((f, i) => (
            <section className="panel pad" key={i}>
              <strong>
                {q.sources[i].offerId
                  ? 'Pro-rata · ' + a('order') + ' #' + q.sources[i].offerId
                  : 'Auto-lend · ' + a('rule') + ' ' + (q.sources[i].slot + 1)}{' '}
                · <Lender address={q.sources[i].owner}/>
              </strong>
              <p>
                {exact(f.amount) + coin} · {pct(Number(f.rateBps))} APR · {days} {txText('days')} ·{' '}
                {exact(f.collateral) + token} {txText('Collateral')} · {txText('Estimated opening health')} {txText(healthTextAtOpen(q.health[i]))}
              </p>
            </section>
          ))}
          {q.fills.length > 1 && (
            <p>
              {txText('Weighted APR')} {pct(q.apr)}. {q.native ? matchText(locale)('joint') : a('mixed')}
            </p>
          )}
          {q.native && <p className="risk">{matchText(locale)('variableSplit')}</p>}
          {q.stamp && <p className="fundFlow">{stampText(q.stamp)}</p>}
          <dl className="reviewFigures">
            {[
              ['Borrow', exact(amount) + coin],
              ['Maximum APR', pct(q.rate)],
              ['Term', days + ' ' + txText('days')],
              ['Due if funded today', utcDate(Date.now(), days) + ' UTC'],
              ['Collateral to lock', exact(collateral) + token],
              ['From vault', exact(q.vault) + token],
              ['From wallet', exact(q.wallet) + token],
              ['Wallet approval', exact(q.allowance) + token],
              ['Loan to value', pct(Number(q.ltv))],
              ['Opening fee', exact(q.fee) + coin],
              ['Receive in vault', exact(amount - q.fee) + coin],
              ['Interest at maturity', estimate(q.interest) + coin],
              ['Total cost', estimate(q.interest + q.fee) + coin],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{txText(k)}</dt>
                <dd><bdi dir="ltr">{v}</bdi></dd>
              </div>
            ))}
          </dl>
          <details>
            <summary>{txText('Exact estimates and contracts')}</summary>
            <p>
              {txText('Interest')} {exact(q.interest) + coin} · {txText('Total cost')} {exact(q.interest + q.fee) + coin}
            </p>
            <a href={explorer + '/address/' + diamond} target="_blank" rel="noreferrer">
              {diamond}
            </a>
          </details>
          <p>
            {a('quote',{time:localTime(q.until)})} {a('fees')} {txText('Partial repayment allowed.')} {txText('Early repayment reduces interest.')}
          </p>
          {q.tokenWarning && <p role="alert">{tokenNotice(q.tokenWarning)}</p>}
          {q.direct?.review.warning && <p role="alert">{q.direct.review.warning}</p>}
          {!q.gate && <GateNotice />}
          <p className="risk">
            {a('walletFirst', {amount:exact(q.wallet)+token})} {a('risk')}
          </p>
          <p>
            {q.allowance === 0n && q.wallet > 0n && a('approve')} {a('remains')}
          </p>
          {!busy &&
            !error &&
            (reset ? (
              <button
                type="button"
                onClick={() =>
                  run(async () => {
                    await sender(account, provider, report)('approve', [diamond, 0n], assets[pair.pledge])
                    set([])
                    select('')
                    report('Approval reset. Check the rate again.')
                  })
                }
              >
                {txText('Reset token allowance to zero')}
              </button>
            ) : (
              <>
                {q.unusual && (
                  <label className="check risk">
                    <input type="checkbox" checked={ack} onChange={(e) => accept(e.target.checked)} />{a('unusual')}
                  </label>
                )}
                {q.direct && q.fills.length === 2 && (
                  <label className="check">
                    <input type="checkbox" checked={guide} onChange={e => guideGrouping(e.target.checked)} />
                    {a('guide')}
                  </label>
                )}
                <label className="check">
                  <input type="checkbox" checked={ok} onChange={(e) => agree(e.target.checked)} />{txText('I agree to these amounts, terms and risks.')}
                </label>
                <button
                  type="button"
                  className="primary"
                  disabled={!ok || (q.unusual && !ack)}
                  onClick={() =>
                    run(async () => {
                      const loan = await executeInstant(q, ack, report)
                      if (q.native) receipt(loan)
                      rememberOpening(loan.openingHash)
                      if (guide) offerGroup(mixedParts(loan.loans))
                      finish(true)
                      report(
                        locale !== 'en' ?
                          loan.loans.map(l=>translate('Loan opened')+' #'+l.loanId+' · '+pct(Number(l.rateBps))+' APR').join(' / ')+
                          ' · '+translate('Locked from wallet')+' · '+exact(loan.fromWallet)+token+
                          ' · '+translate('Locked from vault')+' · '+exact(loan.collateral-loan.fromWallet)+token :
                        (loan.loans.length > 1
                          ? 'Loans ' +
                            loan.loans.map((l) => '#' + l.loanId + ' at ' + pct(Number(l.rateBps))).join(' and ') +
                            ' opened'
                          : 'Loan #' + loan.loanId + ' opened at ' + pct(Number(loan.rateBps))) +
                          '. Locked ' +
                          exact(loan.fromWallet) +
                          token +
                          ' from your wallet and ' +
                          exact(loan.collateral - loan.fromWallet) +
                          token +
                          ' from your vault.',
                      )
                    })
                  }
                >
                  {a('borrowNow')}
                </button>
              </>
            ))}
        </>
      )}
      {pending && !busy && !error && !done && <p role="status">{matchText(locale)('receiptHold')}</p>}
      {info}
      {done && settled && q && settled.loans.map(l => (
        <section key={String(l.loanId)} className="panel pad">
          <strong>{translate('Loan opened')} #{String(l.loanId)} · <Lender address={q.sources[Number(l.sourceIndex)].owner}/></strong>
          <p>{exact(l.amount) + coin} · {pct(Number(l.rateBps))} APR · {txText('Collateral')} {exact(l.collateral) + token}</p>
        </section>
      ))}
      {done && openingHash && <OpenedLoans account={account} hash={openingHash}/>}
      {error && !done && <button type="button" onClick={close}>{a('back')}</button>}
      {done && parts && (
        <section>
          <h3>{translate('Step 2 of 2 · Manage both loans together')}</h3>
          <p>
            {translate('Add loan #{direct} to borrowing #{group} with loan #{auto} for one due reminder and a single repayment option. You can still pay each loan separately.',{direct:String(parts.direct),group:String(parts.group),auto:String(parts.auto)})}
          </p>
          <p>
            {translate('Both parts will share reserves and automation settings. Grouping takes another transaction and costs gas. Close to keep them separate.')}
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const grouped = await groupMixed({ pair, account, provider }, parts, report)
                offerGroup(undefined)
                report(
                  grouped
                    ? 'Loans grouped. Use Repay all parts in Portfolio.'
                    : 'Grouping is unconfirmed. Check both loans in Portfolio.',
                )
              })
            }
          >
            {translate('Group both loans')}
          </button>
          <button type="button" disabled={busy} onClick={close}>{translate('Keep separate')}</button>
        </section>
      )}
      {!busy && !done && (pending || !q || error) && (
        <button type="button" onClick={check}>
          {translate('Recheck')}
        </button>
      )}
    </Dialog>
  )
}
