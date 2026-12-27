import { parse, type AssetOrder } from './model.ts'
import { validNumber } from './rental.ts'

// LibEntitlement.fullTermInterest. The principal covers the complete pledge,
// including every unit of an ERC-1155 order. Fees are separate from repayment.
export function termLoan(principal: bigint, days: number, rate: number) {
  if (
    principal <= 0n ||
    principal >= 2n ** 128n ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > 365 ||
    !Number.isInteger(rate) ||
    rate < 0 ||
    rate > 10000
  )
    return
  const interest = (principal * BigInt(rate * days)) / 3650000n
  return { principal, interest, total: principal + interest }
}

export function loanDraft(amount: string, days: string, apr: string) {
  // parse returns zero for malformed input. Only an explicit zero is a valid zero APR.
  if (!/^\d{1,3}$/.test(days) || !/^\d{1,3}(\.\d{1,2})?$/.test(apr)) return
  const rate = Number(parse(apr, 2))
  const quote = termLoan(parse(amount), Number(days), rate)
  if (quote) return { ...quote, rate }
}

// ERC-721 moves one token. Keep the raw order field for exact term comparison and signing.
export function nftUnits(standard: number, stored: bigint) {
  return standard === 1 ? 1n : stored
}

// knownItem checks the network, assets, order state and collection standard first.
export function fixedNftLoan(o: AssetOrder) {
  return (
    Number.isSafeInteger(o.offerId) &&
    o.offerId > 0 &&
    /^0x[0-9a-f]{40}$/i.test(o.creator) &&
    validNumber(o.amount) &&
    o.amount === o.amountMax &&
    o.amountFilled === '0' &&
    o.interestRateBps === o.interestRateBpsMax &&
    !!termLoan(BigInt(o.amount), o.durationDays, o.interestRateBps) &&
    o.dueBy === 0 &&
    o.collateralLegs == null &&
    o.collateralAmount === '0' &&
    validNumber(o.collateralTokenId) &&
    validNumber(o.collateralQuantity) &&
    (o.collateralAssetType === 1 || (o.collateralAssetType === 2 && BigInt(o.collateralQuantity) > 0n))
  )
}

// LibCloseoutFreeze.borrowerSideOpen for a single collateral asset. A returned
// NFT counts at zero cash, and a surplus has its own collection flag.
export function borrowerPayout(claimed: boolean, kind: number, amount: bigint, paid: boolean, extra: bigint) {
  const surplus = paid ? 0n : extra
  return { surplus, empty: (claimed || (!kind && amount === 0n)) && surplus === 0n }
}
