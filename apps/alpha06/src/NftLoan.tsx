import { useTransactionText } from './transactionContext.ts'
import { ArrowRight } from 'lucide-react'
import type { ItemReview } from './collectibles.ts'
import { useDisplayText } from './displayContext.ts'
import { Help } from './help/Guide.tsx'
import { compactBalance, exact, fees, pct, type AssetOrder } from './model.ts'
import { loanDraft, nftUnits } from './nftLoan.ts'
import { useNftLoanText } from './nftLoanCopy.ts'
import { useRentalText } from './rentalCopy.ts'

export function LoanTerms({ o, mine = false }: { o: AssetOrder; mine?: boolean }) {
  const t = useDisplayText(),
    r = useRentalText(),
    l = useNftLoanText()
  return (
    <>
      <div>
        <small>
          {mine ? r('mine') : r('order')} #{o.offerId}
        </small>
        <strong>{l(o.offerType === 0 ? 'offer' : 'request')}</strong>
        <small>
          {t('Quantity')} <bdi>{String(nftUnits(o.collateralAssetType, BigInt(o.collateralQuantity)))}</bdi>
        </small>
      </div>
      <div>
        <small>{t('Loan amount')}</small>
        <strong>
          <bdi dir="ltr">{exact(BigInt(o.amount))} mUSDC</bdi>
        </strong>
      </div>
      <div>
        <small>APR</small>
        <bdi dir="ltr">{pct(o.interestRateBps)}</bdi>
      </div>
      <div>
        <small>{t('Term in days')}</small>
        <bdi>{o.durationDays}</bdi>
      </div>
      <span>
        {t('Check terms')} <ArrowRight size={17} />
      </span>
    </>
  )
}

export function amountRow(label: string, value?: bigint, compact = false) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value === undefined ? '—' : <bdi dir="ltr">{compact ? compactBalance(value) : exact(value)} mUSDC</bdi>}</dd>
    </div>
  )
}

export function LoanSummary({
  amount,
  days,
  apr,
  review,
}: {
  amount: string
  days: string
  apr: string
  review?: ItemReview
}) {
  const t = useDisplayText(),
    tx = useTransactionText(),
    l = useNftLoanText(),
    r = useRentalText()
  const quote = loanDraft(amount, days, apr)
  return (
    <aside className="rentSummary">
      <h3>
        {l('maturity')} <Help topic="nfts/collateral" />
      </h3>
      <dl className="rentFigures" aria-live="polite">
        {amountRow(t('Loan principal'), quote?.principal)}
        {amountRow(tx('Interest at maturity'), quote?.interest, !review)}
        {amountRow(l('cost'), quote?.total, !review)}
      </dl>
      {quote && quote.rate > 0 && <small>{tx('Early repayment reduces interest.')}</small>}
      <div className="rentRecord">
        <strong>
          {tx('Opening fee')} ·{' '}
          {review ? (
            <bdi dir="ltr">≈ {exact(fees(review.order.amount, review.order.days, review.fee))} mUSDC</bdi>
          ) : (
            r('atReview')
          )}
        </strong>
        <small>{l('net')}</small>
      </div>
    </aside>
  )
}
