import {network} from './chains.ts'
import type { Hex } from 'viem'
import type { Quote } from './model.ts'

export function atomicOrders(orders: Quote[], lend = false) {
  if (
    orders.length < 2 ||
    orders.length > 3 ||
    new Set(orders.map((o) => o.id)).size !== orders.length ||
    orders.some(
      (o) => o.lender === lend || o.filled || !o.pro || !o.partial || o.pair !== orders[0].pair || o.direct <= 0n || o.collateral <= 0n,
    )
  )
    throw Error('Choose two or three distinct compatible lending offers.')
  return orders.reduce((sum, o) => sum + (lend ? o.direct : o.collateral), 0n)
}

export function strictCalls(data: Hex[]) {
  return data.map((callData) => ({ callData, allowFailure: false }))
}

export function routeGas(estimate: bigint, blockLimit: bigint, chain = Number(network.id)) {
  const ceiling = chain === 421614 ? 32000000n : 16777216n
  const gas = (estimate * 115n + 99n) / 100n
  if (estimate <= 0n || gas > ceiling || gas > blockLimit)
    throw Error('This route needs too much gas. Try fewer loans or review separately.')
  return gas
}

// The rollup data fee and separate approvals are outside eth_estimateGas.
export function executionFee(estimate: bigint, price?: bigint) {
  if (!price) return 'Check network fees in your wallet.'
  const wei = estimate * price
  return 'Estimated execution fee ≈ ' + (Number(wei) / 1e18).toPrecision(4) +
    ' '+network.nativeCurrency.symbol+' · Excludes data and approvals. Check the total in your wallet.'
}
