import { type Network, tokens } from './chains.ts'
import { names, type Feed } from './model.ts'
type Counters = {
  chainId: number
  total: number
  erc20ActiveLoans: number
  nftRentalsActive: number
  settled: number
  defaulted: number
  indexer?: { updatedAt: number }
}
export function counters(data: Counters, id: Network) {
  if (
    data.chainId !== id ||
    [data.total, data.erc20ActiveLoans, data.nftRentalsActive, data.settled, data.defaulted].some(
      (n) => !Number.isSafeInteger(n) || n < 0 || n > data.total,
    )
  )
    throw Error('Invalid metrics')
  return data
}
export function amounts(id: Network, feed: Feed) {
  const addresses = tokens(id)
  return names.flatMap((name) => {
    const offered = feed.orders
      .filter((o) => o.lender && o.pair.startsWith(name + '-') && (!o.expiry || o.expiry > Date.now() / 1000))
      .reduce((sum, o) => sum + o.open, 0n)
    const principal = (feed.raw?.loans ?? [])
      .filter(
        (l) =>
          l.status === 'active' &&
          !l.isSaleVehicle &&
          l.assetType === 0 &&
          l.lendingAsset.toLowerCase() === addresses[name].toLowerCase(),
      )
      .reduce((sum, l) => sum + BigInt(l.principal), 0n)
    return offered || principal ? [{ name, principal, offered }] : []
  })
}
