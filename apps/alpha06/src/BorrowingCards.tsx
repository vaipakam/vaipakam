import { PartTerms } from './LoanParts.tsx'
import { Help } from './help/Guide.tsx'
import { FundFlow } from './FundFlow.tsx'
import { useState } from 'react'
import { borrowings, type Borrowing } from './borrowings.ts'
import { groupQuote, repayGroup, type GroupQuote } from './repayGroup.ts'
import { resetAllowance, type Holding } from './protocol.ts'
import { displayTime, reminder } from './calendar.ts'
import { exact, pct } from './model.ts'
import { Dialog, Pages } from './ui.tsx'

export function BorrowingCards({
  loans,
  automate,
  time,
  select,
}: {
  automate: (l: Holding) => void
  loans: Holding[]
  time: bigint
  select: (l: Holding) => void
}) {
  const groups = borrowings(loans)
  const [choice, choose] = useState<Borrowing>()
  return (
    <>
      <Pages
        rows={groups}
        size={4}
        render={(rows) =>
          rows.map((g) => {
            const { coin, pledge } = g.parts[0].pair
            return (
              <section className="panel pad borrowingCard" key={String(g.id)}>
                <div className="between">
                  <strong>
                    Borrowing #{String(g.id)} · {g.parts[0].pair.id}
                  </strong>
                  <span>
                    {g.parts.length} {g.parts.length === 1 ? 'loan' : 'loans'}
                  </span>
                </div>
                <p>
                  {g.payoff ? exact(g.payoff) + ' ' + coin + ' to repay now' : 'Total payoff unavailable'} ·{' '}
                  {exact(g.principal)} {coin} principal ·{' '}
                  {g.apr === undefined ? 'APR unavailable' : pct(g.apr) + ' weighted APR'}
                </p>
                <p>Collateral · {exact(g.collateral)} {pledge}</p>
                {g.reserve ? (
                  <p>
                    Estimated reserve target · {exact(g.reserve.target)} {pledge} ·{' '}
                    {g.reserve.gap ? 'Short by ' + exact(g.reserve.gap) + ' ' + pledge : 'Covered'}
                  </p>
                ) : (
                  <p>{g.topUpsEnabled === false
                    ? 'Automatic collateral top-ups are off.'
                    : 'Reserve estimate unavailable. See automation settings.'}</p>
                )}
                <p>{g.next ? 'Next payment · ' + displayTime(g.next) : 'Next payment unavailable'}</p>
                {g.parts.some((p) => !p.due || p.checkpoint === undefined) && (
                  <p>Some deadlines could not be checked. Review each loan.</p>
                )}
                <details open>
                  <summary>Individual loans</summary>
                  {g.parts.map((l) => (
                    <div className="between" key={l.id}>
                      <span>
                        #{l.id} · <PartTerms loan={l}/> {l.payoff ? exact(l.payoff) + ' ' + coin : 'Payoff unavailable'} ·{' '}
                        {l.due ? displayTime(l.due) : 'Maturity unavailable'}
                      </span>
                      <button onClick={() => select(l)}>Manage loan #{l.id}</button>
                    </div>
                  ))}
                </details>
                <div className="between">
                  {g.next > time && (
                    <a
                      download={'borrowing-' + g.id + '.ics'}
                      href={'data:text/calendar;charset=utf-8,' + encodeURIComponent(reminder(g.id, g.next, time))}
                    >
                      Save next reminder
                    </a>
                  )}
                  <button onClick={() => automate(g.parts[0])}>
                    {g.reserve?.gap ? 'Review shortfall' : 'Manage automation'}
                  </button>
                  {g.parts.length > 1 && (
                    <button className="primary" onClick={() => choose(g)}>
                      Repay all parts
                    </button>
                  )}
                </div>
              </section>
            )
          })
        }
      />
      {choice && <GroupReview group={choice} close={() => choose(undefined)} />}
    </>
  )
}
function GroupReview({ group, close }: { group: Borrowing; close: () => void }) {
  const [quote, set] = useState<GroupQuote>(),
    [busy, work] = useState(false),
    [note, tell] = useState(''),
    [done, finish] = useState(false)
  const {
    account,
    provider,
    pair: { coin },
  } = group.parts[0]
  async function run(action: 'check' | 'reset' | 'pay') {
    work(true)
    tell('Checking current balances…')
    try {
      if (action === 'pay' && quote) {
        await repayGroup(quote, tell)
        finish(true)
        tell('All reviewed loans repaid. Check Portfolio for claims and remaining approvals.')
        set(undefined)
      } else {
        if (action === 'reset' && quote) await resetAllowance(account, provider, quote.token, tell)
        set(await groupQuote(group))
        tell('')
      }
    } catch {
      set(undefined)
      tell(
        'Could not confirm this step. Check wallet transactions and any remaining allowance before retrying. You can manage each loan separately.',
      )
    } finally {
      work(false)
    }
  }
  return (
    <Dialog topic="borrowing/repay-all" title={'Borrowing #' + group.id + ' · Repay all parts'} close={busy ? undefined : close}>
      <strong>Repay all parts<Help topic="borrowing/repay-all"/></strong><p>
        Pay from your wallet. The {group.parts.length} listed loans close together or none do. Any later additions need
        a separate payment.
      </p>
      {quote && (
        <>
          {quote.quotes.map((q) => (
            <p className="between" key={q.p.id}>
              Loan #{q.p.id}<PartTerms loan={group.parts.find(p=>p.id===q.p.id)!}/>
              <strong>
                {exact(q.due)} {coin}
              </strong>
            </p>
          ))}
          <FundFlow caption="Total now" amount={exact(quote.due)+' '+coin} from="Your wallet" to="Listed loan repayments" effect="The debit can change as interest accrues. The approval limit is separate."/>
          <p>
            In wallet · {exact(quote.balance)} {coin}
          </p>
          <p>
            Allowance · {exact(quote.allowance)} {coin}
          </p>
          <p>
            Approve up to {exact(quote.cap)} {coin} for accruing interest, then confirm one repayment. Gas is extra.
            Approval is separate and unused allowance can remain even if repayment fails.
          </p>
        </>
      )}
      <p role="status">{note}</p>
      {!done &&
        (!quote ? (
          <button disabled={busy} onClick={() => run('check')}>
            Check payoff
          </button>
        ) : quote.allowance !== 0n ? (
          <button disabled={busy} onClick={() => run('reset')}>
            Reset token allowance
          </button>
        ) : quote.due > quote.balance ? (
          <p>Insufficient wallet balance. Fund your wallet or manage loans individually.</p>
        ) : (
          <button disabled={busy} className="primary" onClick={() => run('pay')}>
            Approve and repay all parts
          </button>
        ))}
    </Dialog>
  )
}
