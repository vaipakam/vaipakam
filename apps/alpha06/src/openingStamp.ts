import type { Address } from 'viem'

// A loan on priced collateral records two figures when it opens and keeps
// them: the loan to value at which it can be liquidated, and the largest
// discount a discounted liquidation may use. Market depth can move both
// between the review and the transaction, so the borrower signs the figures
// the review showed as limits. A worse record means the loan does not open.
export type Stamp = { line: number; discount: number }
type Party = { lend: boolean; pair: { collectible?: unknown } }

// A lender sets no limit: the borrower on the other side signs theirs.
// Rentals and NFT collateral record neither figure. A zero discount limit
// would accept no discount at all, so "no limit" is the whole range.
export const noBound = { minLiquidationLtvBps: 0, maxLiqDiscountBps: 10000 }
export const bindsStamp = ({ lend, pair }: Party) => !lend && !pair.collectible

function checked(stamp?: Stamp): Stamp {
  if (!stamp || !Number.isInteger(stamp.line) || stamp.line <= 0 || stamp.line > 10000 ||
      !Number.isInteger(stamp.discount) || stamp.discount < 0 || stamp.discount > 10000)
    throw Error('Liquidation terms unavailable. Review again.')
  return stamp
}
export function signedBound(party: Party, stamp?: Stamp) {
  if (!bindsStamp(party)) return noBound
  const { line, discount } = checked(stamp)
  return { minLiquidationLtvBps: line, maxLiqDiscountBps: discount }
}
export async function readStamp(
  read: (functionName: string, ...args: unknown[]) => Promise<unknown>,
  collateral: Address,
  lending: Address,
): Promise<Stamp> {
  const [line, discount] = (await read('getOpeningStamp', collateral, lending)) as [number, number]
  return checked({ line, discount })
}
const pct = (bps: number) => (bps / 100).toFixed(2) + '%'
export function stampText({ line, discount }: Stamp) {
  if (!line) return 'Liquidation terms unavailable. Review again.'
  return (
    'Minimum liquidation threshold · ' +
    pct(line) +
    ' loan to value' +
    (discount ? ', with a discount of up to ' + pct(discount) : ', with the discounted route closed') +
    '. These are your limits. The loan cannot open with a lower threshold or a larger discount. Liquidation can occur below health 1.'
  )
}
