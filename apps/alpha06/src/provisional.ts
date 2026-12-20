import type { Change } from './marketChanges.ts'

const labels = {
  OfferModified: 'Order updated', OfferCreated: 'Order posted', OfferCanceled: 'Order canceled', OfferAccepted: 'Order accepted',
  OfferMatched: 'Orders matched', LoanInitiated: 'Loan opened', LoanRepaid: 'Loan repaid',
  PartialRepaid: 'Partial repayment', LoanDefaulted: 'Loan defaulted',
  BorrowerFundsClaimed: 'Borrower funds claimed', LenderFundsClaimed: 'Lender funds claimed',
}
type Row = { key: string; text: string; hash: string; order?: number; loan?: number; block: number }
const id = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined

// Replace the entire preview each time. Removed events disappear on reorg.
export function provisional(raw: unknown, now: number) {
  const p = raw as { readAt: number; finalThrough: number; throughBlock: number; complete: boolean; events: unknown[] }
  if (!p || !id(p.readAt) || p.readAt > now + 10 || now - p.readAt > 120 ||
      !id(p.finalThrough) || !id(p.throughBlock) || !Array.isArray(p.events)) return
  const rows = new Map<string, Row>()
  for (const rawEvent of p.events.slice(0, 100)) {
    const e = rawEvent as Record<string, unknown>
    if (!e || e.chainId !== 84532 || e.final !== false || typeof e.kind !== 'string' ||
        !Object.hasOwn(labels, e.kind) || typeof e.txHash !== 'string' || !/^0x[a-f0-9]{64}$/i.test(e.txHash) ||
        !Number.isSafeInteger(e.logIndex) || Number(e.logIndex) < 0) continue
    const block = id(e.blockNumber)
    if (!block || block <= p.finalThrough || block > p.throughBlock) continue
    const hash = e.txHash.toLowerCase()
    const key = hash + '/' + e.logIndex
    const order = id(e.offerId), loan = id(e.loanId)
    const number = e.kind.startsWith('Offer') ? order : loan
    const text = labels[e.kind as keyof typeof labels] + (number ? ' #' + number : '')
    rows.set(key, { key, hash, text, order, loan, block })
  }
  const items = [...rows.values()].sort((a,b) => b.block - a.block)
  const changes = new Map<string, Change>()
  for (const {order, loan} of items) {
    if (order) changes.set('o' + order, {kind:'order',id:BigInt(order)})
    if (loan) changes.set('l' + loan, {kind:'loan',id:BigInt(loan)})
  }
  return { minimum: BigInt(items[0]?.block ?? 0), items, complete: p.complete === true, changes: [...changes.values()] }
}
