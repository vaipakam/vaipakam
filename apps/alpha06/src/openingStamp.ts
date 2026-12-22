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

export function signedBound(party: Party, stamp?: Stamp) {
  if (!bindsStamp(party)) return noBound
  if (!stamp) throw Error('Liquidation terms unavailable. Review again.')
  return { minLiquidationLtvBps: stamp.line, maxLiqDiscountBps: stamp.discount }
}
export async function readStamp(
  read: (functionName: string, ...args: unknown[]) => Promise<unknown>,
  collateral: Address,
): Promise<Stamp> {
  const [line, discount] = (await read('getOpeningStamp', collateral)) as [number, number]
  return { line: Number(line), discount: Number(discount) }
}
const pct = (bps: number) => (bps / 100).toFixed(2) + '%'
export function stampRows({ line, discount }: Stamp): [string, string][] {
  return [
    ['Can be liquidated at', pct(line) + ' loan to value or higher'],
    ['Largest liquidation discount', discount ? pct(discount) : 'None'],
  ]
}
export const stampNote =
  'You sign these liquidation limits. If market depth would record worse ones when the loan opens, it does not open.'
export function stampText({ line, discount }: Stamp) {
  return (
    'The new loan can be liquidated from ' +
    pct(line) +
    ' loan to value' +
    (discount ? ', with a discount of up to ' + pct(discount) : ', with no liquidation discount') +
    '. You sign both as limits. A worse record means it does not open.'
  )
}
