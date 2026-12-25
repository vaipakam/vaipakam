import { useTransactionText } from './transactionContext.ts'
import { useContext } from 'react'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { diamond } from './protocol.ts'
import { network, networkId } from './chains.ts'
import { supportedCollections } from './discovery.ts'
import { pct } from './model.ts'
import { useNftLoanText } from './nftLoanCopy.ts'
import { useRentalText } from './rentalCopy.ts'
import { amountRow } from './NftLoan.tsx'
import { payoffParts } from './positionRules.ts'
import { localTime } from './waitTime.ts'
import type { settlement } from './collectibles.ts'

export function NftLoanPosition({
  loan,
  act,
  busy,
}: {
  loan: Awaited<ReturnType<typeof settlement>>
  act: (action: 'default' | 'settle') => void
  busy: boolean
}) {
  const t = useDisplayText(),
    tx = useTransactionText(),
    r = useRentalText(),
    l = useNftLoanText()
  const language = useContext(DisplayLanguage)
  const { borrower, claim, deadlines, overdue, approved } = loan
  const collection = supportedCollections(networkId).find(
    (c) => c.address.toLowerCase() === loan.contract.toLowerCase(),
  )
  const charges = deadlines && !overdue ? payoffParts(loan.principal, loan.due, loan.time, deadlines[2]) : undefined
  const identity = (
    <>
      {collection?.name} <bdi>#{String(loan.token)}</bdi> · {t('Quantity')} <bdi>{String(loan.quantity)}</bdi>
    </>
  )
  return (
    <>
      <div className="between">
        <strong>
          {t(borrower ? 'Borrowing' : 'Lending')} · {t(loan.stage)}
        </strong>
        <small>
          {network.name} · {t('Block')} {String(loan.block)}
        </small>
      </div>
      <details className="rentIdentity">
        <summary>{identity}</summary>
        <bdi>{loan.contract}</bdi>
      </details>
      {deadlines ? (
        <>
          <div className="loanClock">
            <span>
              {t('Due')}
              <strong>
                <bdi>{localTime(deadlines[2], language)}</bdi>
              </strong>
            </span>
            <span>
              {t('Grace ends')}
              <strong>
                <bdi>{localTime(deadlines[3], language)}</bdi>
              </strong>
            </span>
          </div>
          <div className="rentSummary">
            <dl className="rentFigures">
              <div>
                <dt>APR</dt>
                <dd>
                  <bdi dir="ltr">{pct(Number(loan.rate))}</bdi>
                </dd>
              </div>
              {amountRow(t('Loan principal'), loan.principal)}
              {charges && amountRow(t(charges.label), charges.amount)}
              {!overdue && amountRow(l('payoff'), loan.due || undefined)}
            </dl>
            {overdue ? (
              <>
                <small>{l('defaultNote')}</small>
                {loan.canDefault ? (
                  <button className="primary" disabled={busy} onClick={() => act('default')}>
                    {r('defaulting')}
                  </button>
                ) : (
                  <small>
                    {r('defaulting')} · {r('blocked')}
                  </small>
                )}
              </>
            ) : (
              <>
                <small>{l('returning')}</small>
                {borrower ? (
                  <>
                    {!approved && (
                      <>
                        <dl className="rentFigures">{amountRow(tx('Allowance'), loan.cap)}</dl>
                        <small>{l('budget')}</small>
                        <small>
                          Protocol · <bdi>{diamond}</bdi>
                        </small>
                      </>
                    )}
                    <button className="primary" disabled={busy || !loan.due} onClick={() => act('settle')}>
                      {l(approved ? 'repay' : 'approve')}
                    </button>
                  </>
                ) : (
                  <small>{l('lender')}</small>
                )}
              </>
            )}
          </div>
        </>
      ) : claim?.empty ? (
        <p>{l('empty')}</p>
      ) : claim ? (
        <div className="rentSummary">
          <strong>
            {t('Recorded claim')} → {tx('Your vault')}
          </strong>
          {claim.nft && <bdi dir="ltr">{claim.nft}</bdi>}
          {(!claim.nft || claim.amount > 0n || claim.held > 0n || claim.surplus > 0n) && (
            <dl className="rentFigures">
              {(!claim.nft || claim.amount > 0n) && amountRow(r('recorded'), claim.amount)}
              {claim.held > 0n && amountRow(r('held'), claim.held)}
              {claim.surplus > 0n && amountRow(r('extra'), claim.surplus)}
            </dl>
          )}
          <small>{r('collect')}</small>
          {!claim.available && (
            <small>
              {r('held')} · {r('blocked')}
            </small>
          )}
          <button disabled={busy || !claim.available} className="primary" onClick={() => act('settle')}>
            {tx('Claim to vault')}
          </button>
        </div>
      ) : (
        <p>{r('unavailable')}</p>
      )}
      <small>{tx('Network fees may apply separately')}</small>
    </>
  )
}
