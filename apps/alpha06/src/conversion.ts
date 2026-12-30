import { parse } from './model.ts'
import type { Address } from 'viem'
export const permit2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3'
export type Payoff = readonly [Address, bigint, bigint, bigint, bigint, Address, bigint, bigint, bigint, boolean, boolean]
export function readyPermit(p: Payoff, owner: Address, now: bigint) {
  return (
    p[1] > 0n && (p[3] === 0n || (p[5].toLowerCase() === owner.toLowerCase() && p[10] && !p[9] && p[6] >= p[3] && p[8] > now))
  )
}
export function requestWindow(days: string, limit: bigint, now: bigint, grace: bigint) {
  const n = parse(days, 0)
  if (!n || n > 365n) return
  const expires = [limit - n * 86400n, now + 2n * 86400n, grace].reduce((a, b) => (a < b ? a : b))
  if (expires <= now + 600n) return
  return expires
}
export function saleLimit(sale: bigint, total: bigint) {
  const cap = (sale * 101n + 99n) / 100n
  return cap > total ? total : cap
}
export const permitTypes = {
  PermitWitnessTransferFrom: [
    { name: 'permitted', type: 'TokenPermissions' },
    { name: 'spender', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
    { name: 'witness', type: 'RefinancePayoff' },
  ],
  TokenPermissions: [
    { name: 'token', type: 'address' },
    { name: 'amount', type: 'uint256' },
  ],
  RefinancePayoff: [
    { name: 'loanId', type: 'uint256' },
    { name: 'offerId', type: 'uint256' },
  ],
} as const

// A cancellation deletes the offer but can leave the loan's request pointer behind.
export function currentRequest<T extends { id: bigint }>(
  pointer: bigint,
  live: boolean,
  stored: T | undefined,
  nonblocking = false,
) {
  if (!live && (!stored?.id || nonblocking)) return { offerId: 0n, offer: undefined }
  if (!pointer || stored?.id !== pointer) throw Error('Request changed')
  return { offerId: pointer, offer: stored }
}
