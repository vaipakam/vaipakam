import { openingTerms,openingEvents } from './openings.ts'
import {networkId} from './chains.ts'
import { indexer } from './network.ts'
import type { Change } from './marketChanges.ts'
import { parseEventLogs, type TransactionReceipt } from 'viem'

type Receipt = Pick<TransactionReceipt, 'transactionHash' | 'blockNumber' | 'from' | 'to' | 'status'> & {
  logs?: { transactionHash: string | null }[]
}
type Opened = ReturnType<typeof openingTerms>[number] & {sourceKind?:number;sourceRef?:string}
type Confirmation = { submission: string; opened: Opened[]; hash: string; block: bigint; title: string; at: number; change?: Change; changes?: Change[] }
const names: Record<string, string> = {
  setSaleInstruction:'Sale instruction set', clearSaleInstruction:'Sale instruction cleared', createLoanSaleOffer: 'Position listed', sellNow:'Position sold', takeAdvance:'Advance taken', repayAdvance:'Advance repayment',
  autoDeductDaily:'Prepaid rent charged', extendLoanInPlace:'Loan extended', triggerDefault:'Default check confirmed', finishFallbackInKind:'Fallback completed', claimAsLenderWithRetry:'Lender claim confirmed',
  acceptSignedOffer: 'Private offer accepted',
  cancelSignedOffer: 'Private offer cancelled',
  depositToVault: 'Vault funded',
  repayPartial: 'Partial repayment',
  repayPartialFromVault: 'Partial repayment',
  repayLoan: 'Loan repaid',
  repayLoanFromVault: 'Loan repaid',
  claimBatch: 'Position claims confirmed',
  claimAsBorrower: 'Borrower funds claimed',
  claimAsLender: 'Lender funds claimed',
  createOffer: 'Order posted',
  borrowInstant: 'Instant loan opened',
  setInstantSlot: 'Instant lending updated',
  gather: 'Loan grouping requested',
  repayGroup: 'Borrowing parts repaid',
  atomicBorrow: 'All loans opened',
  acceptOffer: 'Order accepted',
  cancelOffer: 'Order canceled',
  addCollateral: 'Collateral added',
  addCollateralFromVault: 'Collateral added',
  payInterest: 'Interest paid',
}
const recent = new Map<string, Confirmation[]>()
const listeners = new Set<() => void>()
export function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function confirmations(account: string) {
  return recent.get(account.toLowerCase())
}

// Keep network-scoped receipts in this tab, without persisting account history.
export function confirmed(
  account: string,
  contract: string,
  hash: string,
  r: Receipt,
  method: string,
  id?: unknown,
  orders: bigint[] = [],
) {
  const key = account.toLowerCase()
  if (
    r.status !== 'success' ||
    r.transactionHash !== hash ||
    !/^0x[a-f0-9]{64}$/i.test(hash) ||
    r.from.toLowerCase() !== key ||
    r.to?.toLowerCase() !== contract.toLowerCase()
  )
    return
  const order = ['acceptOffer', 'cancelOffer', 'createOffer'].includes(method)
  const loan = [
    'borrowInstant',
    'repayLoan',
    'repayLoanFromVault',
    'repayPartial',
    'repayPartialFromVault',
    'claimAsBorrower',
    'claimAsLender',
  ].includes(method)
  const change: Change | undefined =
    typeof id === 'bigint' && (order || loan) ? { kind: order ? 'order' : 'loan', id } : undefined
  const title = Object.hasOwn(names, method)
    ? names[method] +
      (method === 'gather'
        ? ' · Borrowing #' + String(id)
        : typeof id === 'bigint'
          ? (order ? ' · Order #' : ['sellNow','takeAdvance'].includes(method) ? ' · Position #' : ' · Loan #') + id
          : '')
    : 'Protocol transaction'
  const changes: Change[] =
    (method === 'atomicBorrow' || method === 'repayGroup' || method === 'borrowInstant') && Array.isArray(id)
      ? id.map((id) => ({ kind: method === 'atomicBorrow' ? 'order' : 'loan', id }))
      : []
  if (method === 'borrowInstant') {
    for (const id of orders) changes.push({ kind: 'order', id })
  }
  let terms: Opened[] = []
  const submission = hash
  // A direct acceptance also creates a loan. Never infer IDs from counters.
  if (r.logs?.length) {
    try {
      const opened = parseEventLogs({
        abi: openingEvents,
        eventName:'LoanInitiated',
        logs: r.logs as TransactionReceipt['logs'],
      })
      for (const { address, args } of opened) {
        if (address.toLowerCase() !== contract.toLowerCase()) continue
        if (![args.borrower,args.lender,args.lenderHolder,args.borrowerHolder].some(w=>w.toLowerCase()===key)) continue
        changes.push({ kind: 'loan', id: args.loanId, opening: { block: r.blockNumber, principal: args.principal } })
        if (args.offerId) changes.push({ kind: 'order', id: args.offerId })
      }
      const logs = r.logs as TransactionReceipt['logs']
      const sources = parseEventLogs({abi:openingEvents, eventName:'LoanInitiatedDetails',logs})
      terms = openingTerms(logs, contract, account).map(row=>{
        const match=sources.find(e=>e.address.toLowerCase()===contract.toLowerCase() &&
          e.args.borrower.toLowerCase()===key && e.args.loanId===row.loanId && e.args.lender===row.lender)
        if (!match) return row
        const {sourceKind,sourceRef}=match.args.details
        if (sourceKind===1 && BigInt(sourceRef)>0n && BigInt(sourceRef)<=BigInt(Number.MAX_SAFE_INTEGER))
          changes.push({kind:'order',id:BigInt(sourceRef)})
        return {...row,sourceKind,sourceRef}
      })
    } catch { /* Keep the verified receipt even when a provider omits log fields. */ }
  }
  // SafeAppProvider keeps the chain hash on logs even when the receipt
  // itself is keyed by the Safe proposal. Indexers use the chain hash.
  hash = r.logs?.[0]?.transactionHash ?? hash
  // Only Base Sepolia currently accepts a refresh hint. Other networks ingest on their own schedule.
  if (networkId === 84532 && typeof window !== 'undefined' && /^0x[a-f0-9]{64}$/i.test(hash) &&
      !recent.get(key)?.some(x => x.hash === hash)) {
    void fetch(indexer + '/refresh/' + networkId + '/' + hash, {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(8000),
    }).catch(() => {}) // Scheduled ingestion remains the fallback.
  }
  const rows = [
    { hash, submission, opened: terms, block: r.blockNumber, title, change, changes, at: Date.now() },
    ...(recent.get(key) ?? []).filter((x) => x.hash !== hash),
  ]
  recent.set(key, rows.sort((a, b) => Number(b.block - a.block)).slice(0, 12))
  listeners.forEach((fn) => fn())
}

export function unindexed(rows: Confirmation[] | undefined, events: { hash: string }[], now: number) {
  const hashes = new Set(events.map((e) => e.hash.toLowerCase()))
  return rows?.filter((r) => now - r.at < 30 * 60000 && !hashes.has(r.hash.toLowerCase())) ?? []
}

// Multiple writes can share a block. A late receipt must also invalidate a
// balance read even when the highest confirmed block did not change.
export function receiptRevision(rows: readonly Pick<Confirmation,'block'|'hash'>[] | undefined) {
  return (rows ?? []).map(r=>r.block+'-'+r.hash).join(',')
}
