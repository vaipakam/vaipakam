import {networkId} from './chains.ts'
import { encodeFunctionData, parseAbi } from 'viem'
import { assets, symbol, type SymbolName } from './model.ts'
import type { Holding } from './protocol.ts'

export type Credit = { coin: SymbolName; amount: bigint }
export type ClaimRow = Pick<Holding, 'id' | 'borrower' | 'status' | 'pending' | 'credits'>
export type Destination = 'vault' | 'wallet' | { loan: Holding; amount: bigint }
export const batchAbi = parseAbi([
  'function multicall((bytes callData,bool allowFailure)[] calls) returns ((bool success,bytes returnData)[])',
  'function claimAsLender(uint256 loanId)',
  'function claimAsBorrower(uint256 loanId)',
  'function withdrawCredited(uint8 kind,address asset,uint256 tokenId) returns (uint256 amount,uint256 queuedId)',
  'function addCollateralFromVault(uint256 loanId,uint256 amount)',
])
export function creditsFor(
  [asset, amount, claimed, kind, , , held, rental]: [string, bigint, boolean, number, bigint, bigint, bigint, boolean],
  surplus?: [string, bigint, boolean],
  lenderCoin?: SymbolName,
) {
  if (kind || rental) return undefined
  // getClaimable reports the holder's closing amount separately from earlier payments.
  // Only combine verified, unclaimed principal-token payouts for standard token loans.
  if (held) {
    if (claimed || !lenderCoin || surplus || symbol(asset) !== lenderCoin) return undefined
    amount += held
  }
  const rows: Credit[] = []
  if (!claimed && amount) {
    const coin = symbol(asset)
    if (!coin) return undefined
    rows.push({ coin, amount })
  }
  if (surplus && !surplus[2] && surplus[1]) {
    const coin = symbol(surplus[0])
    if (!coin) return undefined
    rows.push({ coin, amount: surplus[1] })
  }
  return rows
}
export const keyOf = (p: ClaimRow) => p.id + (p.borrower ? 'B' : 'L')
export const eligible = (p: ClaimRow) => p.status === 1 && p.pending && !!p.credits?.length
export function totals(rows: Credit[]) {
  const sums = new Map<SymbolName, bigint>()
  for (const { coin, amount } of rows) sums.set(coin, (sums.get(coin) ?? 0n) + amount)
  return [...sums].map(([coin, amount]) => ({ coin, amount }))
}
// Bound gas and the number of wallet RPC reads per review.
export const maxBatch = 8
export function plan(rows: ClaimRow[], to: Destination) {
  if (
    !rows.length ||
    rows.length > maxBatch ||
    new Set(rows.map(keyOf)).size !== rows.length ||
    rows.some((p) => !eligible(p) || !Number.isSafeInteger(p.id))
  )
    throw Error('Check positions')
  const credits = totals(rows.flatMap((p) => p.credits!))
  const calls = rows.map((p) =>
    encodeFunctionData({
      abi: batchAbi,
      functionName: p.borrower ? 'claimAsBorrower' : 'claimAsLender',
      args: [BigInt(p.id)],
    }),
  )
  if (to === 'wallet') {
    for (const { coin } of credits)
      calls.push(encodeFunctionData({ abi: batchAbi, functionName: 'withdrawCredited', args: [0, assets[coin], 0n] }))
  } else if (to !== 'vault') {
    const { loan, amount } = to
    const max = credits.find((c) => c.coin === loan.pair.pledge)?.amount ?? 0n
    if (
      !loan.borrower ||
      loan.status !== 0 ||
      !Number.isSafeInteger(loan.id) ||
      rows.some((p) => p.id === loan.id) ||
      amount <= 0n ||
      amount > max
    )
      throw Error('Check collateral')
    calls.push(
      encodeFunctionData({ abi: batchAbi, functionName: 'addCollateralFromVault', args: [BigInt(loan.id), amount] }),
    )
  }
  return { credits, calls: calls.map((callData, index) => ({ callData, allowFailure: to === 'wallet' && index >= rows.length })) }
}

export function payoutSummary(rows: ClaimRow[]) {
  const ready = rows.filter(eligible)
  return {
    count: ready.length,
    amounts: totals(ready.flatMap((row) => row.credits!)),
    missing: rows.filter((row) => row.pending && !eligible(row)).length,
  }
}

export function preference(
  account: string,
  fallback: 'vault' | 'wallet',
  save?: 'vault' | 'wallet' | 'forget',
): { mode: 'wallet' | 'vault'; remember: boolean } {
  const key = 'alpha06.claim.' + networkId + '.' + account.toLowerCase()
  try {
    if (save === 'forget') localStorage.removeItem(key)
    else if (save) localStorage.setItem(key, save)
    const saved = localStorage.getItem(key)
    if (saved === 'vault' || saved === 'wallet') return { mode: saved, remember: true }
  } catch {
    /* Storage can be disabled. Reviews still work. */
  }
  return { mode: fallback, remember: false }
}

// Omit a refused or zero withdrawal from the transaction the user reviews.
// Required claims and collateral steps must still succeed as a unit.
export function reviewedCalls(calls: ReturnType<typeof plan>['calls'], results: readonly {success:boolean}[], amounts: bigint[]) {
  const required = calls.length - amounts.length
  if (required < 1 || results.length !== calls.length ||
      calls.some((call,i)=>call.allowFailure !== (i>=required) || (!call.allowFailure && !results[i].success)))
    throw Error('Incomplete preview')
  return calls.filter((call,i)=>!call.allowFailure || (results[i].success && amounts[i-required]>0n))
}
