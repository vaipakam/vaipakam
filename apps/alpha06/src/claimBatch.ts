import { versionPrefix } from './vaultVersion.ts'
import { submitted } from "./receiptRecovery.ts"
import { networkId } from './chains.ts'
import { erc721Abi, parseAbi, parseEventLogs, isAddressEqual, type Hex } from 'viem'
import deployments from '@vaipakam/contracts/deployments.json'

import { batchAbi, plan, totals, type Destination, type Credit } from './claimPlan.ts'
import { assets, exact } from './model.ts'
import {
  clients,
  vaultVersion,
  diamond,
  portfolioAbi,
  positionCredits,
  type Holding,
  type LiveLoan,
  type Progress,
} from './protocol.ts'
import { confirmed } from './confirmations.ts'
import { claimedFunds } from './receipt.ts'

export async function previewClaims(rows: Holding[], to: Destination) {
  const { calls, credits } = plan(rows, to)
  const { account, provider } = rows[0]
  const { client, guard, latest } = clients(provider, account)
  await guard()
  const { number: blockNumber } = await latest()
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
  const version = typeof to === 'object' ? await vaultVersion(client, account, blockNumber, 'addCollateralFromVault') : 0n
  calls.unshift(...versionPrefix(account, version).map(callData => ({ callData, allowFailure: false })))
  const simulate = (items: typeof calls) =>
    client.simulateContract({
      account,
      address: diamond,
      abi: batchAbi,
      functionName: 'multicall',
      args: [items],
      blockNumber,
    })
  const { request, result } = await simulate(calls)
  if (result.length !== calls.length || result.some((r) => !r.success)) throw Error('Incomplete preview')
  await guard()
  return { request, credits, rows, to, version }
}
export type Review = Awaited<ReturnType<typeof previewClaims>>
export async function submitClaims(review: Review, progress: Progress, onCredit?: (funds: Credit[]) => void) {
  const { rows, to } = review
  const { account, provider } = rows[0]
  const { client, wallet, guard } = clients(provider, account)
  progress('Rechecking all positions…')
  const next = await previewClaims(rows, to)
  if (next.version !== review.version) throw Error('Vault settings changed. Review again.')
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
  const received = rows.map((p) => claimedFunds(r.logs, diamond, account, BigInt(p.id), p.borrower))
  if (received.some((funds) => !funds.length)) return fallback
  if (typeof to !== 'object') {
    if (to === 'wallet') onCredit?.(totals(received.flat()))
    return 'Claim confirmed. Funds are in your vault.'
  }
  if (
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
  return 'Claim confirmed. Added ' + exact(to.amount) + ' ' + to.loan.pair.pledge + ' to loan #' + to.loan.id + '.'
}
