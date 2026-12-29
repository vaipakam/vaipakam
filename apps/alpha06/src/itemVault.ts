import { isAddressEqual, type Address, type Abi, type EIP1193Provider } from 'viem'
import depository from '@vaipakam/contracts/abis/VaultDepositoryFacet.json'
import payouts from '@vaipakam/contracts/abis/VaultPayoutFacet.json'
import { clients, diamond, sender, type Progress } from './protocol.ts'
import { collectible } from './collectibles.ts'

const abi = [...depository, ...payouts] as Abi
type Pending = {
  user: Address
  recipient: Address
  asset: Address
  state: number
  kind: number
  tokenId: bigint
  amount: bigint
  releaseAt: bigint
}
export async function itemBalance(account: Address, provider: EIP1193Provider, asset: Address, token: bigint) {
  const kind = collectible(asset, token, false).collectible!.standard
  const { client, latest, guard } = clients(provider, account)
  await guard()
  const { number: blockNumber, timestamp } = await latest()
  const read = <T>(functionName: string, ...args: unknown[]) =>
    client.readContract({ address: diamond, abi, blockNumber, functionName, args }) as Promise<T>
  const [free, ids] = await Promise.all([
    read<bigint>('withdrawableNow', account, kind, asset, token),
    read<bigint[]>('getPendingPayoutIds', account),
  ])
  const rows = await Promise.all(ids.map((id) => read<Pending>('getPendingPayout', id)))
  const pending = rows.flatMap((r, i) =>
    r.state === 1 &&
    r.kind === kind &&
    isAddressEqual(r.asset, asset) &&
    r.tokenId === token &&
    isAddressEqual(r.user, account) &&
    isAddressEqual(r.recipient, account)
      ? [{ id: ids[i], amount: r.amount, releaseAt: r.releaseAt }]
      : [],
  )
  await guard()
  return { account, provider, asset, token, kind, free, pending, timestamp }
}
export type ItemBalance = Awaited<ReturnType<typeof itemBalance>>
export async function withdrawItem(review: ItemBalance, progress: Progress, id?: bigint) {
  const { account, provider, asset, token, free, kind } = review
  const fresh = await itemBalance(account, provider, asset, token)
  const send = sender(account, provider, progress, false, undefined, abi)
  if (id !== undefined) {
    const row = fresh.pending.find((r) => r.id === id)
    if (!row || row.amount !== review.pending.find((r) => r.id === id)?.amount || row.releaseAt > fresh.timestamp)
      throw Error()
    return send('releasePayout', [id])
  }
  if (free <= 0n || fresh.free !== free) throw Error()
  return send('withdrawFromVault', [account, kind, asset, token, free, account, free])
}
