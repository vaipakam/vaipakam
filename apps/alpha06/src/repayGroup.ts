import { submitted } from './receiptRecovery.ts'
import { networkId as submissionNetwork } from './chains.ts'
import borrowing from '@vaipakam/contracts/abis/BorrowingFacet.json'
import { encodeFunctionData, isAddressEqual, parseAbi, parseEventLogs, type Abi, type Address } from 'viem'
import { clients, diamond, inspect, sender, type Progress } from './protocol.ts'
import { type Borrowing, sameMembers } from './borrowings.ts'
import { batchAbi } from './claimPlan.ts'
import { routeGas, strictCalls } from './atomicPlan.ts'
import { confirmed } from './confirmations.ts'

export async function groupQuote(group: Borrowing) {
  const { parts, id } = group
  const { account, provider, pair } = parts[0]
  const { guard, client, latest } = clients(provider, account)
  await guard()
  const block = await latest()
  const membership = (await client.readContract({
    address: diamond,
    abi: borrowing as Abi,
    functionName: 'getBorrowing',
    args: [id],
    blockNumber: block.number,
  })) as { owner: Address; countedLoans: bigint[] }
  if (
    !id ||
    parts.length < 2 ||
    !isAddressEqual(account, membership.owner) ||
    !sameMembers(parts, membership.countedLoans)
  )
    throw Error('Borrowing changed. Refresh your portfolio.')
  const quotes = await Promise.all(
    parts.map(async (p) => {
      if (
        p.borrowingId !== id ||
        !p.borrower ||
        p.account !== account ||
        p.provider !== provider ||
        p.pair.id !== pair.id
      )
        throw Error('Check the borrowing members.')
      const q = await inspect(p, 0n, 'Full repayment', 'Wallet', block)
      if (
        q.l.status !== 0 ||
        q.l.principal !== p.principal ||
        q.l.interestRateBps !== BigInt(p.rate) ||
        q.maturity !== p.due
      )
        throw Error('Loan changed. Refresh your portfolio.')
      return q
    }),
  )
  const due = quotes.reduce((s, q) => s + q.due, 0n)
  const cap = quotes.reduce((s, q) => s + q.cap, 0n)
  return {
    group,
    quotes,
    due,
    cap,
    at: block.timestamp,
    token: quotes[0].token,
    allowance: quotes[0].allowance,
    balance: quotes[0].available!,
  }
}
export type GroupQuote = Awaited<ReturnType<typeof groupQuote>>
export async function repayGroup(review: GroupQuote, progress: Progress) {
  const { group, cap, token } = review
  const { account, provider } = group.parts[0]
  const { guard, client, wallet, latest } = clients(provider, account)
  async function check(allowance: bigint) {
    const now = await groupQuote(group)
    if (
      now.at < review.at ||
      now.at > review.at + 600n ||
      now.allowance !== allowance ||
      now.balance < now.due ||
      now.due > cap ||
      now.quotes.some(
        (q, i) => q.due > review.quotes[i].cap || q.l.borrowerTokenId !== review.quotes[i].l.borrowerTokenId,
      )
    )
      throw Error('Quote, funds or approval changed. Review again.')
  }
  if (review.allowance) throw Error('Reset the allowance first.')
  await check(0n)
  await sender(account, provider, progress)('approve', [diamond, cap], token)
  await check(cap)
  const ids = review.quotes.map((q) => q.id)
  const calls = strictCalls(
    ids.map((id) =>
      encodeFunctionData({
        abi: parseAbi(['function repayLoan(uint256 loanId)']),
        functionName: 'repayLoan',
        args: [id],
      }),
    ),
  )
  const tx = { account, address: diamond, abi: batchAbi, functionName: 'multicall', args: [calls] } as const
  const block = await latest()
  const gas = routeGas(await client.estimateContractGas(tx), block.gasLimit)
  const { request, result } = await client.simulateContract({ ...tx, gas })
  if (result.length !== calls.length || result.some((r) => !r.success)) throw Error('Cannot verify all repayments.')
  await guard()
  progress('Confirm repayment of all reviewed parts')
  const hash = await wallet.writeContract(request)
  submitted(submissionNetwork, diamond, account, diamond, hash)
  progress('Waiting for repayment', hash)
  const r = await client.waitForTransactionReceipt({ hash, timeout: 120000 })
  if (
    r.status !== 'success' ||
    r.transactionHash !== hash ||
    !r.to ||
    !isAddressEqual(r.to, diamond) ||
    !isAddressEqual(r.from, account)
  )
    throw Error('Check the wallet receipt.')
  const closed = parseEventLogs({
    abi: parseAbi([
      'event LoanRepaid(uint256 indexed loanId,address indexed repayer,uint256 interestPaid,uint256 lateFeePaid,uint256 outstandingPrincipal,uint256 accruedInterest,uint8 newStatus,uint256 lateFeeFrom)',
    ]),
    logs: r.logs,
  }).filter(
    (e) =>
      isAddressEqual(e.address, diamond) &&
      isAddressEqual(e.args.repayer, account) &&
      e.args.newStatus === 1 &&
      e.args.outstandingPrincipal === 0n,
  )
  if (
    !sameMembers(
      group.parts,
      closed.map((e) => e.args.loanId),
    )
  )
    throw Error('Check settlement in Portfolio.')
  confirmed(account, diamond, hash, r, 'repayGroup', ids)
  return hash
}
