import deployments from '@vaipakam/contracts/deployments.json' with { type: 'json' }
import { tokens, type Network } from './chains.ts'
import type { AssetOrder } from './model.ts'
export function supportedCollections(id: Network) {
  const m = deployments[id].testnetMocks
  return [m.rentalNft, m.rentalNft2, m.multiToken].map((address, i) => ({
    address,
    name: ['Rental NFT', 'Art NFT', 'Multi-token'][i],
    standard: i === 2 ? 2 : 1,
  }))
}
// Only match the selected deployment's contracts. A symbol or collection name is never an identity.
export function knownItem(id: Network, o: AssetOrder, rent: boolean) {
  if (
    o.chainId !== id ||
    ![0, 1].includes(o.offerType) ||
    o.status !== 'active' ||
    o.makerTerms?.state !== 'current' ||
    o.isSaleVehicle ||
    o.isOffsetVehicle ||
    o.refinanceTargetLoanId ||
    o.takeoverLoanId ||
    (o.expiresAt && o.expiresAt <= Date.now() / 1000) ||
    !/^\d+$/.test(o.amount) ||
    o.allowsPartialRepay ||
    o.useFullTermInterest
  )
    return
  const coin = rent ? o.prepayAsset : o.lendingAsset
  if ((rent ? o.collateralAssetType : o.assetType) !== 0 || coin?.toLowerCase() !== tokens(id).mUSDC.toLowerCase())
    return
  const address = rent ? o.lendingAsset : o.collateralAsset
  return supportedCollections(id).find(
    (c) =>
      c.standard === (rent ? o.assetType : o.collateralAssetType) && c.address.toLowerCase() === address?.toLowerCase(),
  )
}

export async function limited<T>(items: readonly T[], signal: AbortSignal, task: (value: T) => Promise<void>) {
  let next = 0
  async function worker() {
    while (!signal.aborted && next < items.length) await task(items[next++])
  }
  await Promise.all(Array.from({ length: Math.min(items.length, 3) }, worker))
}

// The same loan number can occur on each deployment. Keep the origin with the row.
export function recentLoans<T extends { startTime: number; loanId: number }>(
  books: { id: Network; feed: { loans: T[] } }[],
) {
  return books.flatMap(({ id, feed }) =>
    feed.loans.map((loan) => ({ ...loan, origin: id })),
  ).sort((a, b) =>
    (b.startTime || 0) - (a.startTime || 0) || a.origin - b.origin || b.loanId - a.loanId,
  )
}
