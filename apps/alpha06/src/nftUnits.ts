import type { Address } from 'viem'

export type NftHolding = {
  id: number
  rent: boolean
  borrower: boolean
  status: number
  contract: Address
  itemId: bigint
  standard: number
  positionToken: bigint
}

export type NftDetail = {
  id: bigint
  status: number
  borrowerTokenId: bigint
  lenderTokenId: bigint
  assetType: number
  principalAsset: Address
  tokenId: bigint
  quantity: bigint
  collateralAssetType: number
  collateralAsset: Address
  collateralTokenId: bigint
  collateralQuantity: bigint
}

// getLoansBatch omits quantities. Match the role, asset and token before using
// a same-block detail. Never substitute the opening event or a failed read.
export function currentUnits(row: NftHolding, detail?: NftDetail) {
  if (row.standard === 1) return 1n
  if (
    row.standard !== 2 ||
    !detail ||
    detail.id !== BigInt(row.id) ||
    detail.status !== row.status ||
    (row.borrower ? detail.borrowerTokenId : detail.lenderTokenId) !== row.positionToken ||
    (row.rent ? detail.assetType : detail.collateralAssetType) !== 2 ||
    (row.rent ? detail.principalAsset : detail.collateralAsset)?.toLowerCase() !== row.contract.toLowerCase() ||
    (row.rent ? detail.tokenId : detail.collateralTokenId) !== row.itemId
  )
    return
  const value = row.rent ? detail.quantity : detail.collateralQuantity
  if (typeof value === 'bigint' && value > 0n && value < 2n ** 256n) return value
}

export async function visibleUnits(
  rows: NftHolding[],
  fetch: (ids: bigint[]) => Promise<(NftDetail | undefined)[]>,
) {
  const ids = [...new Set(rows.filter((row) => row.standard === 2).map((row) => BigInt(row.id)))]
  const details = ids.length ? await fetch(ids).catch(() => []) : []
  return rows.map((row) => currentUnits(row, details[ids.indexOf(BigInt(row.id))]))
}
