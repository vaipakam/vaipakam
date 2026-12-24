import { useDisplayText } from './displayContext.ts'
import type { State } from './management.ts'

// Move within the current loan. Never change a payment source or authorize a transaction.
export function LoanTasks({ s }: { s: State }) {
  const t = useDisplayText()
  if (!s.dates || s.at > s.dates[3]) return null
  const tasks = s.p.borrower
    ? [
        ['payment', 'Payment options'],
        ['collateral', 'Release limits'],
        ['terms', 'Terms and automation'],
      ]
    : [
        ...(s.debt?.[0].open ? [['debt', 'Repay advance']] : []),
        ...(s.listing ? [['listing', 'Manage listing']] : []),
        ...(s.at < s.dates[2] && s.options
          ? [
              ['sale', 'Sale options'],
              ['advance', 'Advance terms'],
            ]
          : []),
        ['terms', 'Renewal settings'],
      ]
  return (
    <div role="group" className="loanTasks" aria-label={t('Loan actions')}>
      {tasks.map(([id, label]) => (
        <button
          key={id}
          type="button"
          onClick={(event) => {
            const target = event.currentTarget.closest('dialog')?.querySelector<HTMLElement>(`[data-task="${id}"]`)
            if (!target) return
            if (target instanceof HTMLDetailsElement) target.open = true
            const focus = target instanceof HTMLDetailsElement ? target.querySelector('summary') : target
            focus?.focus({ preventScroll: true })
            focus?.scrollIntoView({ block: 'start' })
          }}
        >
          {t(label)}
        </button>
      ))}
    </div>
  )
}
