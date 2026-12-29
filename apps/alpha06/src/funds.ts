import { submitted } from './receiptRecovery.ts'
import { networkId as submissionNetwork } from './chains.ts'
import { confirmed } from './confirmations.ts'
import { outcome } from './receipt.ts'
import { erc20Abi, parseAbi, isAddressEqual, type Abi, type Address, type EIP1193Provider } from 'viem'
import depository from '@vaipakam/contracts/abis/VaultDepositoryFacet.json'
import payouts from '@vaipakam/contracts/abis/VaultPayoutFacet.json'
import { clients, diamond, type Progress } from './protocol.ts'
import { delivery } from './delivery.ts'
import { assets, names, symbol, matchesPreview, type SymbolName } from './model.ts'

const abi = [
  ...depository,
  ...payouts,
  ...parseAbi([
    'function getTrackedHolding(address,address,uint256) view returns (uint256)',
    'function paused() view returns (bool)',
  ]),
] as Abi
type Row = {
  user: Address
  recipient: Address
  asset: Address
  state: number
  kind: number
  tokenId: bigint
  amount: bigint
  releaseAt: bigint
}
export type Funds = { account: Address; provider: EIP1193Provider; coin: SymbolName; amount: bigint; id?: bigint }

export async function balances(account: Address, provider: EIP1193Provider) {
  const { client, latest, guard } = clients(provider, account)
  await guard()
  const { number: blockNumber, timestamp } = await latest()
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ address: diamond, abi, blockNumber, functionName, args }) as Promise<T>
  const [tokens, ids] = await Promise.all([
    Promise.all(
      names.map(async (coin) => {
        const address = assets[coin]
        const [wallet, tracked, free] = await Promise.all([
          client.readContract({ address, abi: erc20Abi, blockNumber, functionName: 'balanceOf', args: [account] }),
          read<bigint>('getTrackedHolding', account, address, 0n).catch(() => undefined),
          read<bigint>('withdrawableNow', account, 0, address, 0n),
        ])
        return { coin, wallet, free, reserved: tracked !== undefined && tracked >= free ? tracked - free : undefined }
      }),
    ),
    read<bigint[]>('getPendingPayoutIds', account),
  ])
  const rows = await Promise.all(ids.map((id) => read<Row>('getPendingPayout', id)))
  const queue = rows.flatMap((row, i) => {
    const coin = symbol(row.asset)
    return coin && own(row, account) ? [{ id: ids[i], coin, amount: row.amount, releaseAt: row.releaseAt }] : []
  })
  await guard()
  return { tokens, queue, timestamp, provider, other: ids.length - queue.length }
}
function own(row: Row, account: Address) {
  return (
    row.state === 1 &&
    row.kind === 0 &&
    row.tokenId === 0n &&
    isAddressEqual(row.user, account) &&
    isAddressEqual(row.recipient, account)
  )
}
async function check({ account, provider, coin, amount, id }: Funds) {
  const { client, guard, wallet, latest } = clients(provider, account)
  await guard()
  const { number: blockNumber } = await latest()
  const asset = assets[coin]
  if (amount <= 0n || (await client.readContract({ address: diamond, abi, blockNumber, functionName: 'paused' })))
    throw Error('Unavailable')
  const release = id !== undefined
  if (release) {
    const row = (await client.readContract({
      address: diamond,
      abi,
      blockNumber,
      functionName: 'getPendingPayout',
      args: [id],
    })) as Row
    if (!own(row, account) || !isAddressEqual(row.asset, asset) || row.amount !== amount) throw Error('Payout changed')
  }
  const simulate = (least:bigint) => client.simulateContract({
    address: diamond,
    abi,
    account,
    blockNumber,
    functionName: release ? 'releasePayout' : 'withdrawFromVault',
    args: release ? [id] : [account, 0, asset, 0n, amount, account, least],
  })
  const {simulation:{request,result},least} = release ? {simulation:await simulate(amount),least:amount} : await delivery(asset,amount,simulate)
  if (!release && least !== amount && result !== 0n) throw Error('Payout route changed.')
  await guard()
  if (typeof result !== 'bigint' || (release && (result <= 0n || result > amount))) throw Error('Unavailable')
  return { client, wallet, request, expected: release ? result : result === 0n ? least : 0n }
}
export async function estimate(f: Funds) {
  return (await check(f)).expected
}
export async function move(f: Funds, expected: bigint, progress: Progress) {
  const next = await check(f)
  if (f.id === undefined ? expected !== next.expected : !matchesPreview(f.id, f.amount, expected, next.expected)) throw Error('Preview changed')
  progress('Confirm in your wallet')
  const hash = await next.wallet.writeContract(next.request)
  submitted(submissionNetwork, diamond, f.account, diamond, hash)
  progress('Waiting for confirmation', hash)
  const receipt = await next.client.waitForTransactionReceipt({ hash, timeout: 120000 })
  if (receipt.transactionHash !== hash) return 'Wallet transaction replaced. Check the replacement before retrying.'
  confirmed(f.account, diamond, hash, receipt, next.request.functionName)
  if (receipt.status !== 'success') return 'Transaction reverted. Close and refresh your balances.'
  return outcome(f, receipt.logs, diamond)
}
