import {networkId} from './chains.ts'
import type { Change } from './marketChanges.ts'

const labels = {
  OfferModified: 'Order updated', OfferCreated: 'Order posted', OfferCanceled: 'Order canceled', OfferAccepted: 'Order accepted',
  OfferMatched: 'Orders matched', LoanInitiated: 'Loan opened', LoanRepaid: 'Loan repaid',
  PartialRepaid: 'Partial repayment', LoanDefaulted: 'Loan defaulted',
  BorrowerFundsClaimed: 'Borrower funds claimed', LenderFundsClaimed: 'Lender funds claimed',
}
type Row = { opening?: Change["opening"]; participants: string[]; key: string; text: string; hash: string; order?: number; loan?: number; block: number }
const id = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined

// Replace the entire preview each time. Removed events disappear on reorg.
export function provisional(raw: unknown, now: number) {
  const p = raw as { readAt: number; finalThrough: number; throughBlock: number; complete: boolean; events: unknown[] }
  if (!p || !id(p.readAt) || p.readAt > now + 10 || now - p.readAt > 120 ||
      !id(p.finalThrough) || !id(p.throughBlock) || !Array.isArray(p.events)) return
  const rows = new Map<string, Row>()
  for (const rawEvent of p.events.slice(0, 100)) {
    const e = rawEvent as Record<string, unknown>
    if (!e || e.chainId !== networkId || e.final !== false || typeof e.kind !== 'string' ||
        !Object.hasOwn(labels, e.kind) || typeof e.txHash !== 'string' || !/^0x[a-f0-9]{64}$/i.test(e.txHash) ||
        !Number.isSafeInteger(e.logIndex) || Number(e.logIndex) < 0) continue
    const block = id(e.blockNumber)
    if (!block || block <= p.finalThrough || block > p.throughBlock) continue
    const hash = e.txHash.toLowerCase()
    const key = hash + '/' + e.logIndex
    const order = id(e.offerId), loan = id(e.loanId)
    const number = e.kind.startsWith('Offer') ? order : loan
    const text = labels[e.kind as keyof typeof labels] + (number ? ' #' + number : '')
    const args = e.args as Record<string, unknown> | null
    const participants = [e.actor, args?.lender, args?.borrower, args?.lenderHolder, args?.borrowerHolder, args?.creator]
      .filter((a): a is string => typeof a === 'string' && /^0x[0-9a-f]{40}$/i.test(a))
      .map(a => a.toLowerCase())
    const principal = args?.principal
    const opening = e.kind === 'LoanInitiated' && typeof principal === 'string' &&
      /^[1-9][0-9]{0,77}$/.test(principal) && e.amount === principal
      ? {block: BigInt(block), principal: BigInt(principal)} : undefined
    rows.set(key, { key, hash, text, order, loan, block, participants, opening })
  }
  const items = [...rows.values()].sort((a,b) => b.block - a.block)
  const changes = new Map<string, Change>()
  for (const {order, loan, opening} of items) {
    if (order) changes.set('o' + order, {kind:'order',id:BigInt(order)})
    if (loan && (opening || !changes.has('l' + loan))) {
      changes.set('l' + loan, {kind:'loan',id:BigInt(loan), ...(opening && {opening})})
    }
  }
  // Only keep verified prices visible across an unchanged observation.
  const revision = JSON.stringify([p.finalThrough, p.complete, items.map(row =>
    [row.key, row.block, row.order, row.loan, row.text, row.opening?.principal.toString()])])
  return { revision, minimum: BigInt(items[0]?.block ?? 0), items, complete: p.complete === true, changes: [...changes.values()] }
}


// Wake the relevant portfolio even when the other side signed the transaction.
export function positionSignal(rows: Row[], account: string, loans: {id:number}[], orders: {id:number}[]) {
  const owner = account.toLowerCase()
  const held = new Set(loans.map(l => l.id))
  const posted = new Set(orders.map(o => o.id))
  const related = rows.filter(r => r.participants.includes(owner) ||
    (r.loan && held.has(r.loan)) || (r.order && posted.has(r.order)))
  return {
    signal: related.map(r => r.key + '@' + r.block).sort().join(','),
    minimum: BigInt(related.reduce((max, r) => Math.max(max, r.block), 0)),
  }
}
