import { borrowings, type Borrowing } from './borrowings.ts'
import { deadline, health, outstanding, upcoming } from './planning.ts'
import type { Holding, HeldOffer } from './protocol.ts'

type Payment = { loanId: bigint; kind: number; fellDueAt: bigint }
type Skip = { loanId: bigint; instruction: number; reason: number }
export type Plan = readonly [Payment[], Skip[]]
// LibStandingInstructions skip codes. The current plan cannot prove that a keeper transaction failed.
const reasons: Record<number, string> = {
  1: 'holder changed',
  2: 'payment reserve empty',
  3: 'payment reserve too low',
  4: 'loan busy',
  5: 'price unavailable',
  6: 'protocol paused',
  7: 'account locked',
  8: 'borrowing needs consolidation',
  9: 'payment refused',
  10: 'account restricted',
  11: 'market unsettled',
  12: 'checkpoint missing',
  13: 'insufficient coverage',
  14: 'collateral top-up needed',
  15: 'new holder waiting period',
  16: 'only one price source is available and the holder chose to wait for a calm market',
}
export function paymentState(plan: Plan, id: bigint) {
  const skip = plan[1].find((x) => x.loanId === id)
  if (skip)
    return (
      'Automatic ' +
      (skip.instruction === 2 ? 'interest payment' : 'repayment') +
      ' blocked · ' +
      (reasons[skip.reason] ?? 'check settings')
    )
  const due = plan[0].find((x) => x.loanId === id)
  if (due) return due.kind === 2 ? 'Automatic interest payment pending' : 'Automatic repayment pending'
  return null
}

type Action = {
  title: string
  key: string
  priority: number
  target: Holding | HeldOffer
  at?: bigint
  group?: Borrowing
  automation?: boolean
}
export function walletActions(loans: Holding[], orders: HeldOffer[], now: bigint) {
  const actions: Action[] = [],
    unknown: string[] = []
  const first = new Map(borrowings(loans).map((b) => [b.parts[0], b]))
  for (const l of loans) {
    const missing: string[] = []
    const add = (title: string, priority: number, at?: bigint, automation = false, group?: Borrowing) =>
      actions.push({ title, priority, at, automation, group, target: l, key: [l.id, l.borrower, title, at].join('-') })
    if (l.pending === undefined) missing.push('claim')
    if (l.pending)
      add(l.status === 1 ? (l.borrower ? 'Claim borrower funds' : 'Claim loan payout') : 'Check pending claim', 3)
    if (outstanding(l.status)) {
      if (l.status === 4) {
        add(
          l.borrower ? 'Fallback pending · check repayment now' : 'Fallback pending · check settlement',
          0,
          l.fallbackEnd,
        )
      } else {
        if (l.hf === undefined) missing.push('health')
        else if (l.hf < 12n * 10n ** 17n) add(health(l.hf), l.hf < 10n ** 18n ? 0 : 1)
        if (!l.due) missing.push('maturity')
        if (l.checkpoint === undefined) missing.push('interest checkpoint')
        const at = upcoming(l),
          notice = at && deadline(at, now)
        if (notice && (!l.borrowingId || first.has(l)))
          add(
            (l.borrowingId ? 'Borrowing #' + l.borrowingId + ' · ' : '') +
              (at === l.checkpoint ? 'Interest · ' : l.borrowingId ? '' : 'Loan · ') +
              notice,
            at <= now ? 0 : 2,
            at,
            false,
            first.get(l),
          )
        if (l.borrower) {
          if (l.reserveGroup && l.reserveLow === undefined) missing.push('collateral reserve')
          if (l.reserveLow) add('Shared collateral reserve below estimate', 1, undefined, true)
          if (l.paymentState === undefined) missing.push('automatic payment')
          else if (l.paymentState) add(l.paymentState, 1, undefined, true)
        }
      }
      if (!l.borrower) {
        if (l.held === undefined) missing.push('payment')
        else if (l.held && l.collect) add('Collect held payment', 3)
        else if (l.held) missing.push('payment on hold')
      }
    }
    if (missing.length) unknown.push('Loan #' + l.id + ' · ' + missing.join(', '))
  }
  for (const target of orders)
    if (target.expired)
      actions.push({ title: 'Expired order · review cancellation', priority: 4, key: 'expired' + target.id, target })
  return {
    actions: actions.sort(
      (a, b) => a.priority - b.priority || Number((a.at ?? 0n) - (b.at ?? 0n)) || a.target.id - b.target.id,
    ),
    unknown,
  }
}
