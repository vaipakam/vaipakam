import type { Network } from './chains.ts'
import { indexer } from './network.ts'
import type { Loan, Entry } from './model.ts'
type Clock = { available: boolean; maturity?: number; pauseInForce?: boolean }
export function effectiveDate(clock?: Clock) {
  if (
    !clock?.available ||
    !clock.maturity ||
    !Number.isSafeInteger(clock.maturity) ||
    clock.maturity < 0 ||
    clock.maturity > 8640000000000
  )
    return
  return clock.maturity * 1000
}
export async function heldLoans(owner: string, id: Network, signal: AbortSignal) {
  const address = owner.toLowerCase()
  if (!/^0x[a-f0-9]{40}$/.test(address)) throw Error('Invalid wallet')
  const loans: (Loan & Entry & { deadlines?: Clock })[] = []
  let before = Number.MAX_SAFE_INTEGER
  for (let page = 0; page < 20; page++) {
    const response = await fetch(
      indexer +
        '/loans/by-current-holder/' +
        address +
        '?chainId=' +
        id +
        '&limit=200' +
        (page ? '&before=' + before : ''),
      { signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' },
    )
    if (!response.ok) throw Error('Positions unavailable')
    const data = await response.json()
    if (data.chainId !== id || data.address !== address || !Array.isArray(data.loans))
      throw Error('Wrong network or wallet')
    for (const row of data.loans) {
      if (
        row.chainId !== id ||
        !Number.isSafeInteger(row.loanId) ||
        row.loanId >= before ||
        ![row.lenderCurrentOwner, row.borrowerCurrentOwner].some((a) => a?.toLowerCase() === address)
      )
        throw Error('Unverified position')
      before = row.loanId
      loans.push(row)
    }
    if (data.nextBefore == null) return loans
    if (!data.loans.length || data.nextBefore !== before) throw Error('Incomplete response')
  }
  throw Error('Too many positions')
}
