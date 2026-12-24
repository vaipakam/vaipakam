import { useTransactionText } from './displayContext.ts'
import { Notice } from './Notice.tsx'
import {healthTextAtOpen} from "./ltv.ts"
import { refusal } from './waveRefusal.ts'
import { stampText } from './openingStamp.ts'
import { Lender, OpenedLoans } from './LoanParts.tsx'
import { FundFlow } from './FundFlow.tsx'
import {network} from './chains.ts'
import { useState, useEffect } from 'react'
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
import { mixedParts, type Terms } from './instantPlan.ts'
import {
  availability,
  permission,
  changePermission,
  quoteInstant,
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
      fail(explain(e))
      status('Check your receipts before trying again.')
    } finally {
      wait(false)
    }
  }
  const info = (
    <>
      {message && <p role="status"><Notice text={txText(message)}/></p>}
      {hash && (
        <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
          {txText('View transaction')} ↗
        </a>
      )}
      {error && <p role="alert"><Notice text={error}/></p>}
    </>
  )
  return { busy, error, report, run, info }
}

export function InstantRule({ data, rule, changed }: { data: Data; rule: Rule; changed: () => void }) {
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
        Instant lending settings
      </button>
      {!view && info}
      {view && (
        <Dialog
          topic="lending/instant" title="Instant lending"
          close={
            busy
              ? undefined
              : () => {
                  set(undefined)
                  if (done) changed()
                }
          }
        >
          <Identity pair={pair} />
          <p>
            Rule {rule.slot + 1} · {short(data.account)} · {network.name}
          </p>
          {!done && (
            <>
              <p>
                Instant fills are <strong>{on ? 'on' : 'off'}</strong>. Borrowers can use your lending balance
                directly at the rule’s effective minimum APR, without waiting for a keeper or another signature.
              </p>
              <p>
                {pct(Number(rule.minRateBps))} minimum APR · {exact(rule.maxExposure)} {pair.coin} exposure limit ·
                Up to {rule.maxDurationDays} days
              </p>
              <p>
                Interest accrues for time borrowed. Loans can default. Changing this setting leaves existing loans
                and ordinary matching in place. Replacing the rule clears instant permissions.
              </p>
              {on && view.ready > view.now && <UnlockTime at={view.ready} />}
              {view.tokenWarning && <p role="alert">Token risks · {view.tokenWarning}</p>}
              {view.reason && <p>{view.reason}</p>}
              {view.consent.renewal || view.consent.takeover ? (
                <p>Manage renewal and takeover permissions in the original client.</p>
              ) : (
                (on || !view.reason) && (
                  <>
                    {!on && (
                      <p>
                        Allow at least {String(view.age)} seconds after confirmation. By enabling, you accept the
                        loan terms and risks for this rule.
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
                            report('Instant fills enabled. Earliest access · ' + localTime(live.ready))
                        })
                      }
                    >
                      {on ? 'Disable instant fills' : 'Enable instant fills'}
                    </button>
                  </>
                )
              )}
            </>
          )}
          {info}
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
  if (reason !== '') return <small>{reason ?? 'Checking instant access…'}</small>
  const valid =
    terms.days > 0 &&
    terms.days <= 365 &&
    terms.apr > 0 &&
    terms.apr <= 10000 &&
    !!terms.amount &&
    !!terms.collateral
  return (
    <section className="match">
      <b>Compare instant routes</b>
      <p>
        Check Auto-lend and pro-rata orders for your chosen term. A combined route needs one exact direct order,
        one slot and wallet collateral.{' '}
        {valid
          ? 'This uses your full collateral entry.'
          : 'Choose a date and enter the amount, collateral and maximum APR.'}
      </p>
      <button
        type="button"
        disabled={!ready || !valid}
        onClick={() => show({ terms, access, directPlan, review })}
      >
        Check instant rate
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
  const txText = useTransactionText()
  const [openingHash, rememberOpening] = useState<Hex>()
  const [guide, guideGrouping] = useState(true)
  const [parts, offerGroup] = useState<ReturnType<typeof mixedParts>>()
  const [q, set] = useState<InstantQuote>(),
    [done, finish] = useState(false),
    [ok, agree] = useState(false),
    [ack, accept] = useState(false)
  const { busy, error, report, run, info } = useProgress()
  const { pair, amount, days, collateral } = terms
  const coin = ' ' + pair.coin,
    token = ' ' + pair.pledge
  const reset = q && q.allowance !== 0n && q.allowance !== q.wallet
  const directFirst =
    q &&
    directPlan &&
    compareRoutes(terms.preference ?? 'cost', amount, directPlan.cost - q.cost, directPlan.orders.length - q.sources.length) < 0
  const alternative = directPlan && (
    <details>
      <summary>Direct route · {estimate(directPlan.cost) + coin} estimated cost</summary>
      <Allocation
        pair={pair}
        plan={directPlan}
        review={(trade) => {
          close()
          review(trade)
        }}
      />
    </details>
  )
  function check() {
    agree(false)
    accept(false)
    set(undefined)
    run(async () => {
      if (await reconcile({ pair, account, provider }, report)) {
        finish(true)
        return
      }
      set(await quoteInstant({ pair, account, provider }, terms))
      report('')
    })
  }
  useEffect(check, [])
  return (
    <Dialog topic="lending/instant" title={done ? 'Transaction status' : 'Instant borrowing'} close={busy ? undefined : close}>
      <Identity pair={pair} />
      <p>{network.name} · {short(account)}</p>
      {q && !done && (
        <>
          <small>
            Estimated cost through maturity, before discounts and gas. Ranked by {terms.preference === 'fewest' ? 'fewest loans' : terms.preference === 'balanced' ? 'cost and loan count' : 'lowest cost'}. Auto-lend wins equal-cost, equal-size ties.
          </small>
          {directFirst && alternative}
          <h3>Instant · {estimate(q.cost) + coin} estimated cost</h3>
          <FundFlow amount={exact(collateral)+token} from="Vault and wallet amounts below" to="Pledged collateral"
            effect="Each fill opens a loan. Net proceeds go to your vault. Token approval alone opens no loan."/>
          <p>
            Up to 256 balances, 48 rules, 48 pro-rata offers and 16 pairs. {q.limited && 'Search truncated.'} Funds
            are not reserved.
          </p>
          {q.fills.map((f, i) => (
            <section className="panel pad" key={i}>
              <strong>
                {q.sources[i].offerId
                  ? 'Pro-rata order #' + q.sources[i].offerId
                  : 'Auto-lend · Rule ' + (q.sources[i].slot + 1)}{' '}
                · <Lender address={q.sources[i].owner}/>
              </strong>
              <p>
                {exact(f.amount) + coin} · {pct(Number(f.rateBps))} APR · {days} days ·{' '}
                {exact(f.collateral) + token} collateral · Est. health {healthTextAtOpen(q.health[i])}
              </p>
            </section>
          ))}
          {q.fills.length > 1 && (
            <p>
              Weighted APR {pct(q.apr)}. Each loan has its own rate cap. Sign the direct order separately.
              Both loans open in one transaction or neither opens. After opening, you can group them in a
              separate transaction.
            </p>
          )}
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
            <summary>Exact estimates and contract</summary>
            <p>
              Interest {exact(q.interest) + coin} · Total cost {exact(q.interest + q.fee) + coin}
            </p>
            <a href={explorer + '/address/' + diamond} target="_blank" rel="noreferrer">
              {diamond}
            </a>
          </details>
          <p>
            Quote expires {localTime(q.until)}. Estimates use current list fees before discounts and gas. Rates can
            fall and fees can change. The term starts when funded. Partial repayment is allowed. Paying early
            reduces interest.
          </p>
          {!directFirst && alternative}
          {q.tokenWarning && <p role="alert">Token risks · {q.tokenWarning}</p>}
          {q.direct?.review.warning && <p role="alert">{q.direct.review.warning}</p>}
          {!q.gate && <GateNotice />}
          <p className="risk">
            All or nothing. Available vault funds are used first, so the split can change. Up to{' '}
            {exact(q.wallet) + token} may leave your wallet. Your collateral can be liquidated. You can lose all
            pledged funds.
          </p>
          <p>
            {q.allowance === 0n && q.wallet > 0n ? 'Approve the wallet amount, then confirm the loan. ' : ''}A
            separate approval may remain after failure. Check Portfolio to reset it.
          </p>
          {!busy &&
            !error &&
            (reset ? (
              <button
                type="button"
                onClick={() =>
                  run(async () => {
                    await sender(account, provider, report)('approve', [diamond, 0n], assets[pair.pledge])
                    set(undefined)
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
                    <input type="checkbox" checked={ack} onChange={(e) => accept(e.target.checked)} />I accept the
                    unusual rates shown above.
                  </label>
                )}
                {q.direct && q.fills.length === 2 && (
                  <label className="check">
                    <input type="checkbox" checked={guide} onChange={e => guideGrouping(e.target.checked)} />
                    Guide me through grouping after borrowing (pre-selected). I’ll confirm that transaction separately.
                  </label>
                )}
                <label className="check">
                  <input type="checkbox" checked={ok} onChange={(e) => agree(e.target.checked)} />I agree to the
                  loan terms and risks.
                </label>
                <button
                  type="button"
                  className="primary"
                  disabled={!ok || (q.unusual && !ack)}
                  onClick={() =>
                    run(async () => {
                      const loan = await executeInstant(q, ack, report)
                      rememberOpening(loan.openingHash)
                      if (guide) offerGroup(mixedParts(loan.loans))
                      finish(true)
                      report(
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
                  Borrow now
                </button>
              </>
            ))}
        </>
      )}
      {info}
      {done && openingHash && <OpenedLoans account={account} hash={openingHash}/>}
      {error && !q && alternative}
      {error && !done && <button type="button" onClick={close}>Back to routing options</button>}
      {done && parts && (
        <section>
          <h3>Step 2 of 2 · Manage both loans together</h3>
          <p>
            Add loan #{String(parts.direct)} to borrowing #{String(parts.group)} with loan #
            {String(parts.auto)} for one due reminder and a single repayment option. You can still pay each
            loan separately.
          </p>
          <p>
            Both parts will share reserves and automation settings. Grouping takes another transaction and
            costs gas. Close to keep them separate.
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
            Group both loans
          </button>
          <button type="button" disabled={busy} onClick={close}>Keep separate</button>
        </section>
      )}
      {!busy && !done && (!q || error) && (
        <button type="button" onClick={check}>
          Recheck
        </button>
      )}
    </Dialog>
  )
}
