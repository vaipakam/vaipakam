import { parseAbi, parseEventLogs, isAddressEqual, type Address, type TransactionReceipt } from 'viem'
import { assets, exact, type SymbolName } from './model.ts'
export const events = parseAbi([
  'event VaultWithdrawRequested(address indexed account,address indexed asset,uint8 kind,uint256 tokenId,uint256 amount,address recipient,bool queued)',
  'event PayoutReleased(address indexed account,uint256 indexed id,address indexed asset,uint256 amount,uint256 delivered,address recipient)',
  'event PayoutPartlyReleased(address indexed account,uint256 indexed id,address indexed asset,uint256 amount,uint256 delivered,uint256 remaining,address recipient)',
  'event PayoutCancelled(address indexed account,uint256 indexed id,address by)',
])
export function outcome(
  { account, coin, amount, id }: { account: Address; coin: SymbolName; amount: bigint; id?: bigint },
  logs: TransactionReceipt['logs'],
  diamond: Address,
) {
  for (const e of parseEventLogs({ abi: events, logs: logs.filter((l) => isAddressEqual(l.address, diamond)) })) {
    if (!isAddressEqual(e.args.account, account)) continue
    if (e.eventName === 'PayoutCancelled') {
      if (id === e.args.id) return 'Payout cancelled by the protocol. Check your vault balance.'
      continue
    }
    if (!isAddressEqual(e.args.asset, assets[coin])) continue
    if (e.eventName === 'VaultWithdrawRequested') {
      if (id !== undefined || e.args.amount !== amount || e.args.kind !== 0 || e.args.tokenId !== 0n) continue
      if (e.args.queued)
        return 'Queued. No tokens have reached your wallet yet. Return to Pending payouts to release them.'
      return 'Withdrawal processed. Destination · ' + e.args.recipient
    }
    if (e.args.id === id)
      return (
        exact(e.args.delivered) +
        ' ' +
        coin +
        ' delivered to ' +
        e.args.recipient +
        (e.eventName === 'PayoutPartlyReleased' ? ' · ' + exact(e.args.remaining) + ' still queued.' : '')
      )
  }
  return 'Transaction confirmed. Verify the outcome in your receipt and refreshed balances.'
}

export const takeEvents = parseAbi([
  'event PayoutQueued(address indexed account,uint256 indexed id,address indexed asset,uint8 kind,uint256 tokenId,uint256 amount,address recipient,uint256 releaseAt)',
  'event PayoutHeldInVault(address indexed account,address indexed asset,uint256 tokenId,uint256 amount)',
  'event Transfer(address indexed from,address indexed to,uint256 value)',
])
export function takeOutcome(
  logs: TransactionReceipt['logs'],
  diamond: Address,
  account: Address,
  vault: Address,
  asset: Address,
  amount: bigint,
) {
  for (const e of parseEventLogs({ abi: takeEvents, logs })) {
    if (e.eventName === 'Transfer') {
      if (isAddressEqual(e.address, asset) && isAddressEqual(e.args.from, vault) && e.args.value === amount)
        return 'Transferred ' + exact(amount) + ' tokens to ' + e.args.to
    } else if (
      isAddressEqual(e.address, diamond) &&
      isAddressEqual(e.args.account, account) &&
      isAddressEqual(e.args.asset, asset) &&
      e.args.amount === amount &&
      e.args.tokenId === 0n
    ) {
      if (e.eventName === 'PayoutHeldInVault') return 'Held in your vault. No wallet payment yet.'
      if (e.args.kind === 0)
        return (
          'Queued payout #' +
          e.args.id +
          ' to ' +
          e.args.recipient +
          ' · Earliest release ' +
          new Date(Number(e.args.releaseAt) * 1000).toLocaleString()
        )
    }
  }
  return 'Confirmed. Delivery could not be verified. Check the receipt and refreshed balances.'
}
