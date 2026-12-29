import { parseAbi, parseEventLogs, isAddressEqual, type Address, type TransactionReceipt } from 'viem'
import { localTime } from './waitTime.ts'
import { assets, exact, symbol, type SymbolName } from './model.ts'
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
      if (e.args.queued) {
        const queue = parseEventLogs({ abi: takeEvents, logs, eventName: 'PayoutQueued' }).find(
          (q) =>
            isAddressEqual(q.address, diamond) &&
            isAddressEqual(q.args.account, account) &&
            isAddressEqual(q.args.asset, assets[coin]) &&
            q.args.kind === 0 &&
            q.args.tokenId === 0n &&
            q.args.amount === amount &&
            isAddressEqual(q.args.recipient, e.args.recipient),
        )
        return (
          (queue
            ? 'Queued payout #' + queue.args.id + ' · Earliest release ' + localTime(queue.args.releaseAt) + '.'
            : 'Queued.') + ' No tokens have reached your wallet yet. Return to Pending payouts to release them.'
        )
      }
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
  'event LendingBalanceWithdrawn(address indexed owner,address indexed lendingAsset,address indexed by,uint256 amount,uint256 newBalance,uint8 outcome,uint256 payoutId)',
  'event PayoutQueued(address indexed account,uint256 indexed id,address indexed asset,uint8 kind,uint256 tokenId,uint256 amount,address recipient,uint256 releaseAt,uint256 lastDate,uint256 leastArrives)',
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
  const entries = parseEventLogs({ abi: takeEvents, logs })
  const withdrawal = entries.find(e => e.eventName === 'LendingBalanceWithdrawn' && isAddressEqual(e.address,diamond) &&
    isAddressEqual(e.args.owner,account) && isAddressEqual(e.args.lendingAsset,asset) && e.args.amount === amount)
  const result = withdrawal?.eventName === 'LendingBalanceWithdrawn' ? withdrawal.args : undefined
  if (result?.outcome === 2) return 'Held in your vault. No wallet payment yet.'
  for (const e of entries) {
    if (e.eventName === 'LendingBalanceWithdrawn') continue
    if (e.eventName === 'Transfer') {
      if ((result && result.outcome !== 0) || !isAddressEqual(e.args.to,account)) continue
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
      if (e.args.kind === 0 && (!result || (result.outcome===1 && result.payoutId === e.args.id)))
        return (
          'Queued payout #' +
          e.args.id +
          ' to ' +
          e.args.recipient +
          ' · Earliest release ' +
          localTime(e.args.releaseAt)
        )
    }
  }
  return 'Confirmed. Delivery could not be verified. Check the receipt and refreshed balances.'
}

const loanEvents = parseAbi([
  'event Transfer(address indexed from,address indexed to,uint256 value)',
  'event RepaymentPaidFromVault(uint256 indexed loanId,address indexed payer,address asset,uint256 amount,uint256 treasuryShare,bool fullRepayment,bool treasuryParked,bool lenderParked)',
  'event CollateralAddedFromVault(uint256 indexed loanId,address indexed payer,uint256 amount)',
])
export function loanOutcome(
  logs: TransactionReceipt['logs'],
  diamond: Address,
  account: Address,
  loan: bigint,
  coin: SymbolName,
  source: 'Wallet' | 'Vault',
) {
  let amount = 0n,
    parked = false
  for (const e of parseEventLogs({ abi: loanEvents, logs })) {
    if (e.eventName === 'Transfer') {
      if (source === 'Wallet' && isAddressEqual(e.address, assets[coin]) && isAddressEqual(e.args.from, account))
        amount += e.args.value
      continue
    }
    if (
      source !== 'Vault' ||
      !isAddressEqual(e.address, diamond) ||
      e.args.loanId !== loan ||
      !isAddressEqual(e.args.payer, account)
    )
      continue
    if (e.eventName === 'RepaymentPaidFromVault') {
      if (!isAddressEqual(e.args.asset, assets[coin])) continue
      parked ||= e.args.lenderParked || e.args.treasuryParked
    }
    amount += e.args.amount
  }
  return (
    (amount ? source + ' debit · ' + exact(amount) + ' ' + coin + '.' : 'Debit unavailable. Check the receipt.') +
    (parked ? ' Some funds remain reserved in the vault for delivery.' : '')
  )
}

export const claimEvents = parseAbi([
  'event LenderFundsClaimed(uint256 indexed loanId,address indexed claimant,address asset,uint256 amount,bool newBothClaimed)',
  'event BorrowerFundsClaimed(uint256 indexed loanId,address indexed claimant,address asset,uint256 amount,bool newBothClaimed)',
  'event BorrowerSurplusClaimed(uint256 indexed loanId,address indexed claimant,address asset,uint256 amount)',
])

// A withdrawal shortcut can only propose an amount evidenced by this
// position's receipt. Never substitute the user's whole vault balance.
export function claimedFunds(
  logs: TransactionReceipt['logs'],
  diamond: Address,
  account: Address,
  id: bigint,
  borrower: boolean,
) {
  const amounts = new Map<SymbolName, bigint>()
  for (const e of parseEventLogs({ abi: claimEvents, logs })) {
    if (
      !isAddressEqual(e.address, diamond) ||
      e.args.loanId !== id ||
      !isAddressEqual(e.args.claimant, account) ||
      !e.args.amount
    )
      continue
    if (borrower ? e.eventName === 'LenderFundsClaimed' : e.eventName !== 'LenderFundsClaimed') continue
    const coin = symbol(e.args.asset)
    if (coin) amounts.set(coin, (amounts.get(coin) ?? 0n) + e.args.amount)
  }
  return [...amounts].map(([coin, amount]) => ({ coin, amount }))
}
