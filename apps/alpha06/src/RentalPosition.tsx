import { useTransactionText } from './transactionContext.ts'
import { useNftLoanText } from './nftLoanCopy.ts'
import { useContext } from 'react'
import type { settlement } from './collectibles.ts'
import { DisplayLanguage, useDisplayText } from './displayContext.ts'
import { supportedCollections } from './discovery.ts'
import { network, networkId } from './chains.ts'
import { exact } from './model.ts'
import { useRentalText } from './rentalCopy.ts'
import { localTime } from './waitTime.ts'
import './rentals.css'

type Position = Awaited<ReturnType<typeof settlement>>

export function RentalPosition({
  loan,
  busy,
  act,
}: {
  loan: Position
  busy: boolean
  act: (action: 'settle' | 'day' | 'default') => void
}) {
  const l = useNftLoanText()
  const language = useContext(DisplayLanguage)
  const t = useDisplayText(),
    tx = useTransactionText(),
    r = useRentalText()
  const { deadlines, claim, rental } = loan
  const collection = supportedCollections(networkId).find(
    (c) => c.address.toLowerCase() === loan.contract.toLowerCase(),
  )
  const date = (epoch: bigint) => (
    <strong>
      <bdi>{localTime(epoch, language)}</bdi>
    </strong>
  )
  const row = (label: string, amount: bigint) => (
    <div>
      <dt>{label}</dt>
      <dd>
        <bdi dir="ltr">{exact(amount)} mUSDC</bdi>
      </dd>
    </div>
  )
  return (
    <>
      <div className="between">
        <strong>
          {r(loan.borrower ? 'renting' : 'out')} · {t(loan.stage)}
        </strong>
        <small>
          {network.name} · {t('Block')} {String(loan.block)}
        </small>
      </div>
      <details className="rentIdentity">
        <summary>
          {collection?.name} <bdi>#{String(loan.token)}</bdi> · {t('Quantity')} {String(loan.quantity)}
        </summary>
        <bdi>{loan.contract}</bdi>
      </details>
      {deadlines && (
        <>
          <div className="loanClock">
            <span>
              {r(loan.time >= loan.usageEnd ? 'ended' : 'ends')}
              {date(loan.usageEnd)}
            </span>
            {loan.usageEnd !== deadlines[2] && (
              <span>
                {t('Due')}
                {date(deadlines[2])}
              </span>
            )}
            <span>
              {t('Grace ends')}
              {date(deadlines[3])}
            </span>
          </div>
          {loan.usageEnd !== deadlines[2] && <small>{r('timing')}</small>}
          <dl className="rentFigures">
            {row(t('Daily rent'), loan.principal)}
            {row(r('remaining'), loan.prepay)}
            {row(r('buffer'), loan.buffer)}
          </dl>
          {loan.overdue ? (
            <>
              <p>{r('defaultNote')}</p>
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
              <div className="rentSummary">
                <strong>{r('returning')}</strong>
                {rental ? (
                  <dl className="rentFigures">
                    {row(r('accrued'), rental.rent)}
                    {row(t('Late fee'), loan.due)}
                    {row(r('refund'), rental.refund)}
                  </dl>
                ) : (
                  <span>{r('unknown')}</span>
                )}
                <small>{r(loan.fullTerm ? 'full' : 'rounded')}</small>
                {loan.borrower && (
                  <button className="primary" disabled={busy || !rental} onClick={() => act('settle')}>
                    {r('back')}
                  </button>
                )}
              </div>
              {loan.daily && (
                <section>
                  <strong>
                    {r('charge')} · <bdi dir="ltr">{exact(loan.principal)} mUSDC</bdi>
                  </strong>
                  <small>{r('daily')}</small>
                  <button disabled={busy} onClick={() => act('day')}>
                    {r('charge')}
                  </button>
                </section>
              )}
            </>
          )}
        </>
      )}
      {!!loan.status &&
        (claim?.empty ? (
          <p>{l('empty')}</p>
        ) : claim ? (
          <>
            <dl className="rentFigures">
              {row(r('recorded'), claim.amount)}
              {row(r('held'), claim.held)}
              {claim.surplus > 0n && row(r('extra'), claim.surplus)}
            </dl>
            {claim.nft && (
              <strong>
                {tx('Selected NFT')} · {collection?.name} <bdi>#{String(loan.token)}</bdi> → {tx('Your vault')}
              </strong>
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
          </>
        ) : (
          <p>{r('unavailable')}</p>
        ))}
      <small>{tx('Network fees may apply separately')}</small>
    </>
  )
}
