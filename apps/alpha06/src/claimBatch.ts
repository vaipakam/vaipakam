import { submitted } from './receiptRecovery.ts'
import { routeGas } from './atomicPlan.ts'
import {networkId} from './chains.ts'
import {
  erc721Abi,
  parseAbi,
  parseEventLogs,
  decodeFunctionResult,
  encodeFunctionData,
  isAddressEqual,
  type Abi,
  type Hex,
} from 'viem'
import payouts from '@vaipakam/contracts/abis/VaultPayoutFacet.json'
import deployments from '@vaipakam/contracts/deployments.json'

import { batchAbi, plan, reviewedCalls, type Destination } from './claimPlan.ts'
import { assets, exact } from './model.ts'
import {
  clients,
  diamond,
  portfolioAbi,
  positionCredits,
  type Holding,
  type LiveLoan,
  type Progress,
} from './protocol.ts'
import { confirmed } from './confirmations.ts'
import { claimedFunds, outcome } from './receipt.ts'

export async function previewClaims(rows: Holding[], to: Destination) {
  const { calls, credits } = plan(rows, to)
  const { account, provider } = rows[0]
  const { client, guard, latest } = clients(provider, account)
  await guard()
  const { number: blockNumber, timestamp, gasLimit } = await latest()
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ address: diamond, abi: portfolioAbi, blockNumber, functionName, args }) as Promise<T>
  const positions = typeof to === 'object' ? [...rows, to.loan] : rows
  await Promise.all(
    positions.map(async (p) => {
      if (provider !== p.provider || !isAddressEqual(account, p.account)) throw Error('Wallet changed')
      const id = BigInt(p.id)
      const l = await read<LiveLoan>('getLoanDetails', id)
      if (
        l.id !== id ||
        l.status !== p.status ||
        l.assetType ||
        l.collateralAssetType ||
        !isAddressEqual(l.principalAsset, assets[p.pair.coin]) ||
        !isAddressEqual(l.collateralAsset, assets[p.pair.pledge])
      )
        throw Error('Position changed')
      const holder = await client.readContract({
        address: deployments[networkId].positionNFT as Hex,
        abi: erc721Abi,
        functionName: 'ownerOf',
        args: [p.borrower ? l.borrowerTokenId : l.lenderTokenId],
        blockNumber,
      })
      if (!isAddressEqual(holder, account)) throw Error('Position sold')
      if (l.status === 1) {
        const now = await positionCredits(read, p)
        if (
          !now ||
          now.length !== p.credits?.length ||
          now.some((c, i) => c.coin !== p.credits![i].coin || c.amount !== p.credits![i].amount)
        )
          throw Error('Claim changed')
      }
    }),
  )
  const simulate = (items: typeof calls, gas?: bigint) =>
    client.simulateContract({
      account,
      address: diamond,
      abi: batchAbi,
      functionName: 'multicall',
      args: [items],
      gas,
      blockNumber,
    })
  // Use the full permitted budget for discovery. A provider default may
  // otherwise allow the claims while starving the later withdrawals.
  const budget = gasLimit < 16777216n ? gasLimit : 16777216n
  const original = await simulate(calls, to === 'wallet' ? budget : undefined)
  const {result} = original
  if (result.length !== calls.length || result.some((r, i) => !r.success && !calls[i].allowFailure)) throw Error('Incomplete preview')
  const transfers =
    to !== 'wallet'
      ? []
      : credits.map(({ coin }, i) => {
          if (!result[rows.length+i].success) {
            // Empty failure data can be gas exhaustion, not a known refusal.
            if (result[rows.length+i].returnData.length < 10) throw Error('Incomplete preview')
            return {coin, amount:0n, id:0n, wait:0n}
          }
          const [amount, id] = decodeFunctionResult({
            abi: batchAbi,
            functionName: 'withdrawCredited',
            data: result[rows.length + i].returnData,
          })
          if ((!amount && id) || amount > credits[i].amount) throw Error('Check vault')
          return { coin, amount, id, wait: 0n }
        })
  const kept = reviewedCalls(calls, result, transfers.map(t=>t.amount))
  // An optional subcall can run out of gas while the outer call succeeds.
  // Estimate the full path strictly, then simulate and send the optional form.
  let gas: bigint | undefined
  if (kept.some(call => call.allowFailure)) {
    const estimate = await client.estimateContractGas({
      account, address: diamond, abi: batchAbi, functionName: 'multicall',
      args: [kept.map(({callData}) => ({callData, allowFailure: false}))],
    })
    gas = routeGas(estimate, gasLimit)
  }
  const {request, result: final} = !gas && kept.length === calls.length ? original : await simulate(kept, gas)
  const expected=result.filter((_,i)=>kept.includes(calls[i]))
  if(final.length!==kept.length || final.some((r,i)=>!r.success || r.returnData!==expected[i].returnData))
    throw Error('Withdrawal preview changed')
  // Read hypothetical queue rows within the simulation only. This captures
  // both protection and any longer outflow limit without guessing a delay.
  const queued = transfers.filter((t) => t.id)
  if (queued.length) {
    const extra = queued.map((t) => ({
      callData: encodeFunctionData({ abi: payouts as Abi, functionName: 'getPendingPayout', args: [t.id] }),
      allowFailure: false,
    }))
    const replay = await simulate([...kept, ...extra], budget)
    queued.forEach((t, i) => {
      const q = decodeFunctionResult({
        abi: payouts as Abi,
        functionName: 'getPendingPayout',
        data: replay.result[kept.length + i].returnData,
      }) as { amount: bigint; user: Hex; asset: Hex; recipient: Hex; releaseAt: bigint }
      if (
        !isAddressEqual(q.user, account) ||
        !isAddressEqual(q.asset, assets[t.coin]) ||
        !isAddressEqual(q.recipient, account) ||
        q.amount !== t.amount ||
        q.releaseAt < timestamp
      )
        throw Error('Check queue')
      t.wait = q.releaseAt - timestamp
    })
  }
  await guard()
  return { request, transfers, credits, rows, to, timestamp }
}
export type Review = Awaited<ReturnType<typeof previewClaims>>
export async function submitClaims(review: Review, progress: Progress) {
  const { rows, to } = review
  const { account, provider } = rows[0]
  const { client, wallet, guard } = clients(provider, account)
  progress('Rechecking all positions…')
  const next = await previewClaims(rows, to)
  if (
    next.transfers.length !== review.transfers.length || next.transfers.some((t, i) => {
      const old = review.transfers[i]
      return old.coin !== t.coin || old.amount !== t.amount || !!old.id !== !!t.id || old.wait !== t.wait
    })
  )
    throw Error('Preview changed')
  await guard()
  progress('Confirm in your wallet')
  const hash = await wallet.writeContract(next.request)
  submitted(networkId, diamond, account, diamond, hash)
  progress('Waiting for confirmation…', hash)
  const r = await client.waitForTransactionReceipt({ hash, timeout: 120000 })
  if (
    r.transactionHash !== hash ||
    r.status !== 'success' ||
    !r.to ||
    !isAddressEqual(r.to, diamond) ||
    !isAddressEqual(r.from, account)
  )
    throw Error('Check receipt')
  confirmed(account, diamond, hash, r, 'claimBatch')
  const fallback = 'Transaction confirmed. Check the receipt and refreshed balances for the outcome.'
  if (rows.some((p) => !claimedFunds(r.logs, diamond, account, BigInt(p.id), p.borrower).length)) return fallback
  if (to === 'vault') return 'Claimed to your vault.'
  if (
    typeof to === 'object' &&
    !parseEventLogs({
      abi: parseAbi(['event CollateralAddedFromVault(uint256 indexed loanId,address indexed payer,uint256 amount)']),
      logs: r.logs,
    }).some(
      (e) =>
        isAddressEqual(e.address, diamond) &&
        isAddressEqual(e.args.payer, account) &&
        e.args.loanId === BigInt(to.loan.id) &&
        e.args.amount === to.amount,
    )
  )
    return fallback
  if (to !== 'wallet')
    return 'Claim confirmed. Added ' + exact(to.amount) + ' ' + to.loan.pair.pledge + ' to loan #' + to.loan.id + '.'
  return (
    'Claim confirmed. ' +
    next.transfers.map((t) => t.coin + ' · ' + (t.amount ? outcome({ ...t, account, id: undefined }, r.logs, diamond) : 'No withdrawal requested. Funds remain in your vault.')).join(' ')
  )
}
