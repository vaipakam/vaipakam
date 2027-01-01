import type { Address } from 'viem'

type Pledge = {
  collateralAssetType: number
  collateralAsset: Address
  collateralAmount: bigint
  collateralTokenId: bigint
  collateralQuantity: bigint
}

// A preliminary filter for a single pledge. The protocol simulation also
// checks baskets, loan status, ownership, timing, permissions and payments.
export function coversHandover(loan: Pledge, request: Pledge) {
  if (
    !loan.collateralAsset ||
    loan.collateralAssetType !== request.collateralAssetType ||
    loan.collateralAsset.toLowerCase() !== request.collateralAsset?.toLowerCase()
  )
    return false
  switch (loan.collateralAssetType) {
    case 0:
      return loan.collateralAmount >= 0n && request.collateralAmount >= loan.collateralAmount
    case 2:
      return (
        loan.collateralTokenId >= 0n &&
        loan.collateralTokenId === request.collateralTokenId &&
        loan.collateralQuantity > 0n &&
        request.collateralQuantity >= loan.collateralQuantity
      )
    default:
      return false
  }
}
