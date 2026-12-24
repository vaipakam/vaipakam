import { supportedDate } from './datedOrder.ts'
import { indexed } from './indexAgreement.ts'
import type { Network } from './chains.ts'
import { indexer } from './network.ts'
import type { Loan, Entry, AssetOrder } from './model.ts'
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
type Position = Loan & Entry & { deadlines?: Clock }
export const heldLoans = (owner: string, id: Network, signal: AbortSignal) => held<Position>('loans', owner, id, signal)
export const heldOrders = (owner: string, id: Network, signal: AbortSignal) =>
  held<AssetOrder>('offers', owner, id, signal)
async function held<T>(kind: 'loans' | 'offers', owner: string, id: Network, signal: AbortSignal) {
  const address = owner.toLowerCase()
  if (!/^0x[a-f0-9]{40}$/.test(address)) throw Error('Invalid wallet')
  const rows: T[] = []
  let hidden = 0
  let before = Number.MAX_SAFE_INTEGER
  for (let page = 0; page < 20; page++) {
    const response = await indexed(id,
      indexer +
        '/' +
        kind +
        '/by-current-holder/' +
        address +
        '?chainId=' +
        id +
        '&limit=200' +
        (page ? '&before=' + before : ''),
      { signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' },
    )
    if (!response.ok) throw Error('Positions unavailable')
    const data = await response.json()
    if (data.chainId !== id || data.address !== address || !Array.isArray(data[kind]))
      throw Error('Wrong network or wallet')
    for (const row of data[kind]) {
      const key = kind === 'offers' ? row.offerId : row.loanId
      if (
        row.chainId !== id ||
        !Number.isSafeInteger(key) ||
        key >= before ||
        (kind === 'offers'
          ? row.status !== 'active'
          : ![row.lenderCurrentOwner, row.borrowerCurrentOwner].some((a) => a?.toLowerCase() === address))
      )
        throw Error('Unverified position')
      before = key
      if (row.collateralLegs != null || (kind === 'offers' && !supportedDate(row))) {
        hidden++
        continue
      }
      rows.push(row)
    }
    if (data.nextBefore == null) return { rows, hidden }
    if (!data[kind].length || data.nextBefore !== before) throw Error('Incomplete response')
  }
  throw Error('Too many positions')
}

export function omission(count: number, kind: 'order' | 'position') {
  if (!count) return ''
  return count + ' ' + kind + (count === 1 ? ' is' : 's are') + ' not shown here.'
}
