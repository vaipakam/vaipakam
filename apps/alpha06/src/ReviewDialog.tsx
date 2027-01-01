import { useAdvancedText, useTransactionText, useLiquidationText, useTokenNotice } from './transactionContext.ts'
import {datedOpening} from './openings.ts'
import {fillTerm,utcStamp} from './datedOrder.ts'
import { Notice } from './Notice.tsx'
import {healthTextAtOpen} from "./ltv.ts"
import { refusal } from './waveRefusal.ts'
import { Lender, OpenedLoans } from './LoanParts.tsx'
import { FundFlow } from './FundFlow.tsx'
import { Help } from './help/Guide.tsx'
import {network} from './chains.ts'
import { useWalletProvider } from './walletContext.ts'
import { marketText } from './help/marketText.ts'
import { matchText } from './matchText.ts'
import { DisplayLanguage } from './displayContext.ts'
import { displayTime } from './calendar.ts'
import { orderBounds, postedRange } from './orderBook.ts'
import { UnlockTime } from './UnlockTime.tsx'
import { useContext } from 'react'
import { TermsContext } from './Welcome.tsx'
import { utcDate } from './planning.ts'
import { useEffect, useState } from 'react'
import { CheckCircle2, ExternalLink, ShieldCheck } from 'lucide-react'
import { type Address, type Hex } from 'viem'
import { assets, exact, number, units, fees, parse, pct, short } from './model.ts'
import { GateNotice, Dialog, Identity } from './ui.tsx'
import { diamond, explorer, marketAccess, prepare, execute, type Review, type Trade } from './protocol.ts'

function approx(n: bigint) {
  const text = number(units(n))
  return (text.replaceAll(',', '') === exact(n) ? '' : '≈ ') + text
}
function problem(error: unknown) {
  const reason=refusal(error)
  if(reason) return reason
  if (
    error instanceof Error &&
    error.constructor === Error &&
    error.message.length < 150 &&
    !error.message.includes('http')
  )
    return error.message
  return 'The wallet declined or the protocol could not verify this action. Check the network, order, balance and allowance.'
}
export function ReviewDialog({
  trade,
  next,
  account,
  close,
  refresh,
}: {
  trade: Trade
  next?: () => void
  account: Address
  close: () => void
  refresh: () => void
}) {
  const tokenNotice = useTokenNotice()
  const msg = matchText(useContext(DisplayLanguage))
  const stampText = useLiquidationText()
  const a = useAdvancedText()
  const txText = useTransactionText()
  const selectedProvider = useWalletProvider()
  const m = marketText(useContext(DisplayLanguage))
  const terms = useContext(TermsContext)
  const [data, set] = useState<Review>(),
    [message, status] = useState('Checking on ' + network.name + '…'),
    [error, fail] = useState(''),
    [busy, pending] = useState(false),
    [done, finish] = useState(false),
    [hash, tx] = useState<Hex>(),
    [ok, agree] = useState(false)
  const [actual, setActual] = useState<ReturnType<typeof datedOpening>>()
  const [opened, markOpened] = useState(false)
  const [ack, acknowledge] = useState(false)
  const [recordedUntil, record] = useState<bigint>()
  const [attempt, retry] = useState(0)
  const { pair, amount, collateral, days, rate, take, lend } = trade
  const deadline = trade.deadline?.dueBy ?? take?.dueBy
  const expiry = trade.deadline?.expiry ?? take?.expiry
  useEffect(() => {
    let live = true
    const provider = selectedProvider
    if (provider)
      prepare(trade, account, provider)
        .then(({ review }) => {
          if (live) {
            set(review)
            status('')
          }
        })
        .catch((e) => {
          if (live) {
            fail(problem(e))
            status('')
          }
        })
    else fail('Reconnect your wallet.')
    return () => {
      live = false
    }
  }, [attempt, trade, account, selectedProvider])
  function reset() {
    record(undefined)
    set(undefined)
    fail('')
    status('Rechecking…')
    retry((x) => x + 1)
    agree(false)
    acknowledge(false)
    finish(false)
    tx(undefined)
  }
  async function run(revoke: boolean) {
    if (!data || busy) return
    pending(true)
    status('Rechecking terms…')
    fail('')
    tx(undefined)
    try {
      const result = await execute(
        data,
        (s, h) => {
          status(s)
          if (h) tx(h)
        },
        revoke,
        ack,
        logs=>{
          if(take?.dueBy) try {
            setActual(datedOpening(logs,diamond,account,BigInt(take.id),BigInt(take.dueBy),BigInt(days)))
          } catch { setActual(undefined) }
        },
      )
      if (!revoke && !data.setup && take) {
        markOpened(true)
        if (lend) trade.onFunded?.(data.account)
      }
      tx(result)
      finish(true)
      refresh()
      if (data.setup && !revoke) {
        status('Access change confirmed. Checking the waiting period…')
        const next = await marketAccess(pair, account, data.provider).catch(() => undefined)
        record(next?.access.unlock)
        status(data.setup + ' recorded. ' + (next?.access.unlock ? '' : 'Recheck access before continuing.'))
        return
      }
      status(
        revoke
          ? 'Allowance reset.'
          : take
            ? 'Loan transaction confirmed. Check your portfolio after indexing.'
            : 'Order posted. The index may take a few minutes to update.',
      )
    } catch (e) {
      fail(problem(e))
      status('Check receipts before retrying. A token approval may remain. Check token approvals in Portfolio.')
    } finally {
      pending(false)
    }
  }
  const fee = data ? fees(amount, days, data.fee) : 0n,
    interest = (amount * BigInt(rate * days)) / 3650000n
  const resetNeeded = data && data.allowance !== 0n && data.allowance !== data.stake
  return (
    <Dialog
      title={
        done
          ? txText('Confirmed')
          : (data?.setup ? txText(data.setup) : (take ? txText('Take order') + ' #' + take.id : txText(lend ? 'Review offer' : 'Review request')))
      }
      close={busy ? undefined : close}
    >
      <p data-review-attempt={attempt}>{network.name} · {short(account)}</p>
      <Identity pair={pair} />
      {opened && take?.dueBy && <p role="status">{actual
        ? 'Loan #'+actual.loanId+' · '+actual.days+' days · Due '+utcStamp(Number(actual.due))
        : 'Loan confirmed. Deadline unavailable in this receipt. See Portfolio.'}</p>}
      {opened && !lend && <OpenedLoans account={account} hash={hash}/>}
      {data && !done && (
        <>
          {take && lend && take.open > take.direct && <p className="risk">{msg('closes')}</p>}
          {take && !lend && <Lender address={take.owner}/>}
          {!data.setup && <FundFlow from="Your wallet" amount={exact(data.stake)+' '+(lend ? pair.coin : pair.pledge)}
            to={take ? lend ? 'Loan funding' : 'Pledged collateral' : 'Reserved in your vault'}
            effect={take ? 'Approval alone opens no loan. Acceptance uses the order terms below.' : 'Posting reserves funds. Each match opens a separate loan. Approval alone does not post the order.'}/>}
          {data.setup === 'Risk level' && <strong>{a('scope')}</strong>}
          {data.floor !== undefined && data.amountCap !== undefined && (
            <p className={amount > data.amountCap || collateral < data.floor ? 'risk' : undefined}>
              {a('floor', {amount: exact(amount) + ' ' + pair.coin})} · {exact(data.floor)} {pair.pledge}
              <br />
              {a('cap', {amount: exact(collateral) + ' ' + pair.pledge})} · {exact(data.amountCap)} {pair.coin}
            </p>
          )}
          {lend && (
            <p>
              {txText('Estimated net interest at maturity · {amount} after protocol fees, assuming a full fill at this rate.', { amount: exact(interest - (interest * data.share) / 10000n) + ' ' + pair.coin })}
            </p>
          )}
          {data.stake > data.balance && (
            <p className="risk">
              {a('short', { amount: exact(data.stake - data.balance) + ' ' + (lend ? pair.coin : pair.pledge), network: network.name })}
            </p>
          )}
          {!lend && !trade.refinance && (
            <p>
              {txText('Estimated for one full fill · Receive {amount} in your vault · Repay ≈ {due} at maturity without early payments.', { amount: approx(amount - fee) + ' ' + pair.coin, due: exact(amount + interest) + ' ' + pair.coin })}
            </p>
          )}
        </>
      )}
      {trade.route && trade.route.orders.length > 1 && (
        <p className="risk">
          {a('separate', { n: trade.route.index + 1, count: trade.route.orders.length })}
        </p>
      )}
      {trade.refinance !== undefined && (
        <p>
          {a('refi', { id: String(trade.refinance) })}
        </p>
      )}
      {data && !done && (
        <>
          {trade.limit && (
            <p>
              {a('range', {range: '\u2066' + postedRange(trade) + '\u2069'})}{' '}
              {lend && a('shorter')}{' '}{a('assume')}
            </p>
          )}
          {trade.minimum && (
            <p className="risk">
              {a('partial')}{' '}
              {lend ? a('directBorrow') : a('directLend', {amount: exact(orderBounds(trade).collateralAmount) + ' ' + pair.pledge})}
            </p>
          )}
          {data.stamp && <p className="fundFlow">{stampText(data.stamp)}</p>}
          {!data.setup && !data.stop && <p>{txText('One wallet signature authorizes the terms for your vault. Token approval and transaction confirmation are separate.')}</p>}
          <dl className="reviewFigures">
            {[
              ...(trade.minimum ? [['Minimum per fill', exact(trade.minimum) + ' ' + pair.coin]] : []),
              [trade.minimum ? 'Maximum principal' : lend ? 'You lend' : 'You borrow', exact(amount) + ' ' + pair.coin],
              [trade.minimum ? 'Collateral at full size' : 'Collateral', exact(collateral) + ' ' + pair.pledge],
              [
                'Loan-to-value / opening limit',
                data.ltv === undefined ? txText('Unavailable') : pct(Number(data.ltv)) + ' / ' + pct(Number(data.cap)),
              ],
              ["Estimated opening health", txText(healthTextAtOpen(data.health))],
              [
                trade.limit ? (lend ? 'Minimum APR · max term' : 'Maximum APR · term') : 'Annual rate · term',
                pct(rate) + ' · ' + days + ' ' + txText('days'),
              ],
              ...(deadline && expiry ? [
                [take ? 'Due by' : 'Due date',utcStamp(deadline)],
                ['Funding closes',utcStamp(expiry)],
                ['Due if filled at review time',utcStamp(Number(data.time)+days*86400)],
                ['Term changes or funding ends',utcStamp(Math.min(expiry,Number(fillTerm(deadline,Number(data.time)).changesAt)))],
              ] : trade.schedule && lend ? [
                ['Due date', trade.schedule.due + ' UTC'],
                ['Funding closes', utcStamp(Number(trade.schedule.cutoff))],
              ] : [[trade.schedule ? 'Scheduled due date (UTC)' : 'Due if funded today (UTC)',
                trade.schedule?.due ?? utcDate(Number(data.time)*1000,days)]]),
              ['Borrower opening fee', approx(fee) + ' ' + pair.coin],
              [
                trade.refinance ? 'Applied toward payoff (estimate)' : 'Borrower receives in vault',
                approx(amount - fee) + ' ' + pair.coin,
              ],
              ['Interest at maturity', approx(interest) + ' ' + pair.coin],
              ['Protocol share of interest', pct(Number(data.share))],
              ['Shared collateral room', data.room === undefined ? txText('Unknown') : approx(data.room) + ' ' + pair.pledge],
              ['Your wallet', approx(data.balance) + ' ' + (lend ? pair.coin : pair.pledge)],
              ['Allowance', exact(data.allowance) + ' ' + (lend ? pair.coin : pair.pledge)],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{txText(k)}
                  {k === 'Loan-to-value / opening limit' && <Help topic="borrowing/loan-to-value" />}
                  {(k === 'Due date' || k === 'Due by' || k === 'Scheduled due date (UTC)' || k === 'Due if funded today (UTC)') &&
                    <Help topic={lend && trade.limit ? 'lending/loan-term' : 'borrowing/timing'} />}
                  {k === 'Interest at maturity' && <Help topic="markets/interest" />}
                </dt>
                <dd><bdi dir="ltr">{v}</bdi></dd>
              </div>
            ))}
          </dl>
          {!data.gate && <GateNotice />}
          <p>
            {txText('Estimates at current list fees, before discounts, delays and gas. Fees can change before funding.')}{' '}
            {txText(take?.pro === false ? 'Full interest applies even if repaid early.' : 'Early repayment reduces interest.')}{' '}
            {txText(take && !take.partial ? 'No partial repayments.' : 'Partial repayment allowed.')}
          </p>
          <details>
            <summary>{txText('Exact estimates and contracts')}</summary>
            <p>
              {txText('Opening fee')} {exact(fee)} {pair.coin} · {txText('Net proceeds')} {exact(amount - fee)} {pair.coin} · {txText('Interest')}{' '}
              {exact(interest)} {pair.coin}
            </p>
            {[diamond, assets[pair.coin], assets[pair.pledge]].map((a, i) => (
              <p key={a}>
                {['Protocol', pair.coin, pair.pledge][i]}{' '}
                <a href={explorer + '/address/' + a} target="_blank" rel="noreferrer">
                  {a}
                </a>
              </p>
            ))}
          </details>
          {data.tokenWarning && <p role="alert">{tokenNotice(data.tokenWarning)}</p>}
          {data.warning && <p role="alert">{data.warning}</p>}
          {data.stop ? (
            <p role="alert">
              {data.stop}
              {data.unlock ? <UnlockTime at={data.unlock} /> : null}
            </p>
          ) : data.setup === 'Terms' ? (
            <button
              onClick={() => {
                close()
                terms.open()
              }}
            >
              {a('terms')}
            </button>
          ) : data.setup === 'Risk level' ? (
            <p>
              {a('level', {level: data.risk?.level ?? txText('Unknown')})} · {a(data.risk?.level === 2 ? 'allAssets' : 'liquid')}
            </p>
          ) : data.setup === 'Strict pair acknowledgement' ? (
            <p>
              {a('strict')}
            </p>
          ) : data.setup ? (
            <p>
              {a('high')}
            </p>
          ) : (
            <p>
              {deadline
                ? txText(take ? 'Your signature binds the current whole days and deadline. If the term changes, a new review is required.'
                   : 'Posting locks collateral. Each fill uses the whole days left at funding. Later fills can have shorter terms, different fees and earlier repayments. Cancel unfilled amounts in Portfolio to release collateral.') +
                  ' ' + txText('A network pause or an agreed extension can move repayment later.')
                : take
                ? txText('Signing binds these terms for up to ten minutes.')
                : lend && trade.schedule
                  ? m('onceReview') + ' ' + txText('A network pause or an agreed extension can move repayment later.')
                : trade.schedule
                  ? a('scheduled', { cutoff: displayTime(trade.schedule.cutoff), due: trade.schedule.due })
                  : txText('This order locks funds now. It expires after seven days. Cancel an unfilled order in Portfolio to recover funds, even after expiry. The term starts at funding. A later fill can move the due date past your target.')}{' '}
              {txText('Approve exactly {amount} if needed, then confirm. A failed transaction can leave an approval.', { amount: exact(data.stake) + ' ' + (lend ? pair.coin : pair.pledge) })}
            </p>
          )}
          <p className="risk">
            {txText('Collateral can be liquidated. If a sale cannot proceed, the lender may get collateral instead of the loan token. If pricing fails or liquidity disappears, all collateral may transfer regardless of its value. The lender may recover much less than the amount lent. You can lose all your funds. Transactions cannot be reversed.')}
          </p>
          {!data.setup && (
            <p>
              {data.band.available
                ? a('average') + ' ' + pct(Number(data.band.termAverage1e18) / 1e14) + ' APR'
                : txText('No term average available for comparison.')}
            </p>
          )}
          {!data.stop && data.balance >= data.stake && data.setup !== 'Terms' && !error && !busy && (
            <>
              {!data.setup && data.band.outside && (
                <label className="check risk">
                  <input type="checkbox" checked={ack} onChange={(e) => acknowledge(e.target.checked)} />
                  {a('outside', { rate: pct(rate) })} · <bdi dir="ltr">{data.band.above ? '+' : '−'}{String(data.band.distanceBps)}</bdi>
                </label>
              )}
              <label className="check">
                <input type="checkbox" checked={ok} onChange={(e) => agree(e.target.checked)} />
                {txText(data.setup === 'Risk level'
                  ? 'I accept this account-wide risk level.'
                  : data.setup
                    ? 'I agree to this pair and its risks.'
                    : 'I agree to these amounts, terms and risks.')}
              </label>
              <button
                className="primary"
                disabled={!ok || (!data.setup && (resetNeeded || (data.band.outside && !ack)))}
                onClick={() => run(false)}
              >
                <ShieldCheck />
                {data.setup ? txText('Confirm') + ' · ' + txText(data.setup) : txText(take ? 'Confirm loan' : 'Confirm order')}
              </button>
            </>
          )}
          {!busy && !error && data.allowance > 0n && (
            <button onClick={() => run(true)}>{txText('Reset token allowance to zero')}</button>
          )}
        </>
      )}
      {message && (
        <p role="status">
          {done && <CheckCircle2 />} {message === 'Checking on ' + network.name + '…' ? txText('Checking on') + ' ' + network.name + '…' : <Notice text={txText(message)}/>}
        </p>
      )}
      {done && recordedUntil ? <UnlockTime at={recordedUntil} /> : null}
      {hash && (
        <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
          {txText('View transaction')} <ExternalLink />
        </a>
      )}
      {opened && next && (
        <button className="primary" onClick={next}>
          {txText('Review next loan')}
        </button>
      )}
      {error && <p role="alert"><Notice text={error}/></p>}
      {!busy && (error || data?.stop || done) && (
        <button onClick={done && !data?.setup && !resetNeeded ? close : reset}>
          {done && !data?.setup && !resetNeeded ? txText('Close') : txText('Recheck')}
        </button>
      )}
    </Dialog>
  )
}
