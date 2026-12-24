import { useTransactionText } from './displayContext.ts'
import { Notice } from './Notice.tsx'
import {healthTextAtOpen} from "./ltv.ts"
import { refusal } from './waveRefusal.ts'
import { stampText } from './openingStamp.ts'
import { Lender, OpenedLoans } from './LoanParts.tsx'
import { FundFlow } from './FundFlow.tsx'
import {network} from './chains.ts'
import { useWalletProvider } from './walletContext.ts'
import { useEffect, useState } from 'react'
import type { Address, Hex } from 'viem'
import { previewAtomic, borrowAtomic, type Batch } from './atomic.ts'
import { diamond, explorer, sender, type Trade } from './protocol.ts'
import { Dialog, Identity, GateNotice } from './ui.tsx'
import { short, pct, exact, number, units } from './model.ts'
import { utcDate } from './planning.ts'

function estimate(value: bigint) {
  const rounded = number(units(value))
  return rounded.replaceAll(',', '') === exact(value) ? rounded : '≈ ' + rounded
}
function problem(e: unknown) {
  const reason=refusal(e)
  if(reason) return reason
  return e instanceof Error && e.constructor === Error && e.message.length < 150 && !e.message.includes('http')
    ? e.message
    : 'Could not verify the full route. Check your wallet, access and current offers.'
}

export function AtomicDialog({
  trade,
  account,
  close,
  refresh,
}: {
  trade: Trade
  account: Address
  close: () => void
  refresh: () => void
}) {
  const txText = useTransactionText()
  const selectedProvider = useWalletProvider()
  const [plan, set] = useState<Batch>(),
    [busy, pending] = useState(false),
    [error, fail] = useState(''),
    [message, status] = useState('Checking all orders…'),
    [hash, tx] = useState<Hex>(),
    [ok, agree] = useState(false),
    [ack, warn] = useState(false),
    [done, finish] = useState(false),
    [attempt, retry] = useState(0)
  const { pair } = trade
  const coin = ' ' + pair.coin,
    token = ' ' + pair.pledge
  useEffect(() => {
    let live = true
    if (selectedProvider)
      previewAtomic(trade, account, selectedProvider)
        .then((p) => {
          if (live) {
            set(p)
            status('')
          }
        })
        .catch((e) => {
          if (live) {
            fail(problem(e))
            status('')
          }
        })
    else {
      fail('Reconnect your wallet.')
      status('')
    }
    return () => {
      live = false
    }
  }, [trade, account, attempt, selectedProvider])
  const reset = plan && plan.allowance !== 0n && plan.allowance !== plan.stake
  const unusual = plan?.legs.filter((l) => l.r.band.outside) ?? []
  function recheck() {
    agree(false)
    warn(false)
    set(undefined)
    fail('')
    tx(undefined)
    status('Checking all orders…')
    retry((x) => x + 1)
  }
  async function run(revoke: boolean) {
    if (!plan || busy) return
    pending(true)
    const progress = (s: string, h?: Hex) => {
      status(s)
      tx(h)
    }
    progress('Rechecking terms…')
    try {
      if (revoke) {
        await sender(account, plan.provider, progress)('approve', [diamond, 0n], plan.token)
        recheck()
        return
      }
      const ids = await borrowAtomic(plan, progress, ack)
      finish(true)
      status('Opened loans #' + ids.join(' and #') + '. Manage each repayment in Portfolio.')
      refresh()
    } catch (e) {
      fail(problem(e))
      status('Check receipts before retrying. A separate approval can remain. Reset unused approvals in Portfolio.')
    } finally {
      pending(false)
    }
  }
  return (
    <Dialog topic="borrowing/routes" title={txText(done ? 'Confirmed' : 'All or nothing')} close={busy ? undefined : close}>
      <p>{network.name} · {short(account)}</p>
      <Identity pair={pair} />
      {plan && !done && (
        <>
          <FundFlow amount={exact(plan.stake)+token} from="Your wallet" to="Collateral across the loans"
            effect="Net proceeds go to your vault. A separate token approval can remain if opening fails."/>
          <p>Open all {plan.legs.length} loans together. If one fails, no loan opens. Gas may still be charged.</p>
          {plan.legs[0].r.stamp && <p className="fundFlow">{stampText(plan.legs[0].r.stamp)}</p>}
          <dl className="reviewFigures">
            {[
              ['Borrow', exact(plan.amount) + coin],
              ['Weighted APR', pct(plan.apr)],
              ['Lock', exact(plan.stake) + token],
              ['Opening fees', estimate(plan.fee) + coin],
              ['Receive in vault', estimate(plan.amount - plan.fee) + coin],
              ['Interest at maturity', estimate(plan.interest) + coin],
              ['Total estimated cost', estimate(plan.fee + plan.interest) + coin],
              ['Wallet balance', estimate(plan.legs[0].r.balance) + token],
              ['Current approval', exact(plan.allowance) + token],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{txText(k)}</dt>
                <dd><bdi dir="ltr">{v}</bdi></dd>
              </div>
            ))}
          </dl>
          <details>
            <summary>Exact estimates and protocol</summary>
            <p>
              Fees {exact(plan.fee) + coin} · Proceeds {exact(plan.amount - plan.fee) + coin} · Interest{' '}
              {exact(plan.interest) + coin}
            </p>
            <a href={explorer + '/address/' + diamond} target="_blank" rel="noreferrer">
              {diamond}
            </a>
          </details>
          <p>
            Estimates use current list fees before discounts and gas. Fees may change. Each term starts at funding. Pay
            each loan separately. Partial repayment is allowed and early repayment reduces interest.
          </p>
          {plan.legs.map(({ o, r, fee, interest }) => (
            <section key={o.id}>
              <h3>
                Order #{o.id} · <Lender address={o.owner}/>
              </h3>
              <p>
                {exact(o.direct) + coin} at {pct(o.rate)} · {o.days} days · Due {utcDate(Number(r.time) * 1000, o.days)}{' '}
                UTC if funded today
              </p>
              <p>
                {exact(o.collateral) + token} collateral · LTV{' '}
                {r.ltv === undefined ? 'unavailable' : pct(Number(r.ltv))} · Est. health {healthTextAtOpen(r.health)} · Opening fee {estimate(fee) + coin} ·
                Interest {estimate(interest) + coin}
              </p>
              <small>
                {r.band.available
                  ? 'Term average ' + pct(Number(r.band.termAverage1e18) / 1e14)
                  : 'No term average available.'}
              </small>
              {r.tokenWarning && <p role="alert">Token risks · {r.tokenWarning}</p>}
              {r.warning && <p role="alert">{r.warning}</p>}
              {!r.gate && <GateNotice />}
            </section>
          ))}
          <p className="risk">
            Collateral can be liquidated. If prices fail or liquidity disappears, you could lose all your collateral.
            Transactions cannot be reversed.
          </p>
          <p>
            Approve exactly {exact(plan.stake) + token} if needed. Sign each loan’s terms, valid for up to ten minutes.
            Then confirm one transaction for all loans. Approval can remain if you stop.
          </p>
          {!busy && !error && (
            <>
              {reset ? (
                <p>Reset the current approval before borrowing.</p>
              ) : (
                <>
                  {unusual.length > 0 && (
                    <label className="check risk">
                      <input type="checkbox" checked={ack} onChange={(e) => warn(e.target.checked)} />I accept unusual
                      rates for {unusual.map(({ o }) => '#' + o.id + ' at ' + pct(o.rate)).join(', ')}.
                    </label>
                  )}
                  <label className="check">
                    <input type="checkbox" checked={ok} onChange={(e) => agree(e.target.checked)} />I agree to all loan
                    amounts, terms and risks.
                  </label>
                  <button className="primary" disabled={!ok || (!ack && !!unusual.length)} onClick={() => run(false)}>
                    {txText('Confirm all loans')}
                  </button>
                </>
              )}
              {plan.allowance > 0n && <button onClick={() => run(true)}>{txText('Reset token allowance to zero')}</button>}
            </>
          )}
        </>
      )}
      {done && <OpenedLoans account={account} hash={hash}/>}
      {message && <p role="status"><Notice text={txText(message)}/></p>}
      {hash && (
        <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
          {txText('View transaction')} ↗
        </a>
      )}
      {error && (
        <>
          <p role="alert"><Notice text={error}/></p>
          <button disabled={busy} onClick={recheck}>
            Recheck
          </button>
        </>
      )}
      {done && <button onClick={close}>Close</button>}
    </Dialog>
  )
}
