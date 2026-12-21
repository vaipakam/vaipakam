// Deterministic mock amounts, never transaction authorizations. Keep both sides
// separated by APR so new requests can be inspected before an intentional fill.
import { parseEther } from 'viem'
export function testMarkets(chainId) {
  if (![97, 421614].includes(chainId)) throw Error('Expected an additional testnet')
  const series = (count, build) => Array.from({ length: count }, (_, i) => build(i))
  const terms = [2, 3, 7, 14, 21, 30, 45, 60, 90, 180]
  const direct = [true, false].flatMap((lend) =>
    series(10, (i) => {
      const amount = parseEther(String(20 + 5 * i))
      return {
        lend,
        amount,
        minimum: i % 2 === 0 ? parseEther('10') : undefined,
        days: terms[i],
        rate: (lend ? 550 : 250) + i * 20,
        pledge: i % 2 ? 'tLIQ' : 'mWETH',
        collateral: amount / BigInt(i % 2 ? 600 : 900),
      }
    }),
  )
  const rules = series(5, (i) => ({
    rate: 600 + 50 * i,
    days: terms[Math.min(i + 3, 6)],
    pledge: i === 4 ? 'tLIQ' : 'mWETH',
    cap: parseEther('150'),
    min: parseEther('100'),
    ltv: 4500,
    continuous: false,
  }))
  const items = series(12, (i) => ({
    token: BigInt(chainId) * 1000000n + 60100n + BigInt(i),
    cashMaker: i % 2 === 0,
    rent: i >= 6,
    quantity: 1n,
    amount: parseEther(i >= 6 ? '2' : '25'),
    days: 2 + (Math.floor(i / 2) % 3),
    rate: i >= 6 ? 0 : 500 + 10 * i,
  }))
  return { direct, rules, items }
}
