import { submitted } from './receiptRecovery.ts'
import { networkId as submissionNetwork } from './chains.ts'
import { parseAbi, parseEventLogs, isAddressEqual, type Address, type Hex, type EIP1193Provider } from 'viem'
import { batchAbi } from './claimPlan.ts'
import { atomicOrders, strictCalls, routeGas, executionFee } from './atomicPlan.ts'
import { confirmed } from './confirmations.ts'
import { routeStep, summarize } from './routing.ts'
import { fees } from './model.ts'
import {
  clients,
  diamond,
  prepare,
  sender,
  signAcceptance,
  acceptanceData,
  type Trade,
  type Progress,
} from './protocol.ts'

export async function previewAtomic(trade: Trade, account: Address, provider: EIP1193Provider) {
  const orders = trade.route?.orders ?? []
  const stake = atomicOrders(orders)
  const { pair } = trade
  if (!trade.route?.atomic || orders[0].pair !== pair.id) throw Error('Check the selected market.')
  const legs = await Promise.all(
    orders.map(async (o, i) => {
      const step = routeStep(pair, orders, i)
      // The first review checks aggregate room and projected concentration in execution order.
      if (i) delete step.route
      const { review: r, offer } = await prepare(step, account, provider)
      if (!offer || r.stop || r.setup) throw Error(r.stop || 'Complete market access before borrowing.')
      return {
        r,
        offer,
        o,
        fee: fees(o.direct, o.days, r.fee),
        interest: (o.direct * BigInt(o.days * o.rate)) / 3650000n,
      }
    }),
  )
  if (legs.some(({r}) => !r.stamp || r.stamp.line !== legs[0].r.stamp?.line || r.stamp.discount !== legs[0].r.stamp?.discount))
    throw Error('Liquidation limits changed. Review the loans again.')
  const { allowance, token } = legs[0].r
  if (legs.some(({ r }) => r.token !== token || r.allowance !== allowance || r.balance < stake))
    throw Error('Check your combined collateral balance and allowance.')
  const totals = summarize(orders.map((o) => ({ ...o, principal: o.direct })))
  const digest = JSON.stringify(
    legs.map(({ r }) => [r.digest, r.gate, r.version, r.risk, r.ltv, r.cap, r.warning]),
    (_, v) => (typeof v === 'bigint' ? String(v) : v),
  )
  return {
    trade,
    account,
    provider,
    legs,
    token,
    allowance,
    stake,
    digest,
    ...totals,
    fee: legs.reduce((n, l) => n + l.fee, 0n),
    interest: legs.reduce((n, l) => n + l.interest, 0n),
  }
}
export type Batch = Awaited<ReturnType<typeof previewAtomic>>
export async function borrowAtomic(plan: Batch, progress: Progress, ack: boolean) {
  const { account, provider, trade, legs, stake, token, allowance } = plan
  const { client, wallet, guard, latest } = clients(provider, account)
  const deadline = legs[0].r.time + 600n
  const check = async (expected: bigint) => {
    await guard()
    const live = await previewAtomic(trade, account, provider)
    if (live.digest !== plan.digest || live.allowance !== expected || live.legs.some((l) => l.r.time >= deadline))
      throw Error('Terms, eligibility or approval changed. Review again.')
  }
  if (legs.some((l) => l.r.band.outside) && !ack) throw Error('Confirm the unusual rates first.')
  await check(allowance)
  if (allowance === 0n) {
    await sender(account, provider, progress)('approve', [diamond, stake], token)
    await check(stake)
  } else if (allowance !== stake) throw Error('Reset the existing allowance first.')
  const data: Hex[] = []
  for (const { r, offer, o } of legs) {
    const args = await signAcceptance(r, offer, deadline, () =>
      progress('Sign loan ' + (data.length + 1) + ' of ' + legs.length + ' · Order #' + o.id),
    )
    data.push(acceptanceData(args))
  }
  progress('Checking all loans together…')
  await check(stake)
  const calls = strictCalls(data)
  const tx = { account, address: diamond, abi: batchAbi, functionName: 'multicall', args: [calls] } as const
  const block = await latest()
  const estimate = await client.estimateContractGas(tx).catch(() => {
    throw Error('The complete route could not be estimated. Refresh offers or review separately.')
  })
  const price = await client.getGasPrice().catch(() => undefined)
  const gas = routeGas(estimate, block.gasLimit)
  const { result, request } = await client.simulateContract({ ...tx, gas })
  if (result.length !== calls.length || result.some((r) => !r.success))
    throw Error('The complete route could not be verified.')
  await guard()
  progress('Confirm all loans in one transaction. ' + executionFee(estimate, price))
  const hash = await wallet.writeContract(request)
  submitted(submissionNetwork, diamond, account, diamond, hash)
  progress('Waiting for all loans', hash)
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: 120000 })
  if (
    receipt.transactionHash !== hash ||
    !receipt.to ||
    !isAddressEqual(receipt.to, diamond) ||
    !isAddressEqual(receipt.from, account)
  )
    throw Error('Transaction replaced. Check the wallet receipt before retrying.')
  if (receipt.status !== 'success') throw Error('The batch reverted. No loans opened in this transaction.')
  const events = parseEventLogs({
    abi: parseAbi([
      'event OfferAccepted(uint256 indexed offerId,address indexed acceptor,uint256 loanId,uint256 matchAmount,uint256 newAmountFilled,bool newAccepted)',
    ]),
    logs: receipt.logs,
  }).filter((e) => isAddressEqual(e.address, diamond) && isAddressEqual(e.args.acceptor, account))
  const ids = legs.map((l) => BigInt(l.o.id))
  const loans = ids.map((id) => events.find((e) => e.args.offerId === id)?.args.loanId)
  if (loans.some((id) => !id) || new Set(loans).size !== ids.length)
    throw Error('Transaction mined. Check Portfolio before retrying. Loan IDs could not be verified.')
  confirmed(account, diamond, hash, receipt, 'atomicBorrow', ids)
  return loans
}
