import type { Hex } from 'viem'
import type { Quote } from './model.ts'

export function atomicOrders(orders: Quote[]) {
  if (
    orders.length < 2 ||
    orders.length > 3 ||
    new Set(orders.map((o) => o.id)).size !== orders.length ||
    orders.some(
      (o) => !o.lender || !o.pro || !o.partial || o.pair !== orders[0].pair || o.direct <= 0n || o.collateral <= 0n,
    )
  )
    throw Error('Choose two or three distinct compatible lending offers.')
  return orders.reduce((sum, o) => sum + o.collateral, 0n)
}

export function strictCalls(data: Hex[]) {
  return data.map((callData) => ({ callData, allowFailure: false }))
}

export function routeGas(estimate: bigint, blockLimit: bigint) {
  const gas = (estimate * 115n + 99n) / 100n
  if (estimate <= 0n || gas > 16777216n || gas > blockLimit)
    throw Error('This route needs too much gas. Try fewer loans or review separately.')
  return gas
}
