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
