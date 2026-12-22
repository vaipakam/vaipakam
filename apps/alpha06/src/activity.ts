import { exact, names } from './model.ts'
import {networkId, tokens} from './chains.ts'
const titles: Record<string, string> = {
  TermsAccepted: 'Terms accepted',
  VaultDeposited: 'Vault funded',
  VaultWithdrawRequested: 'Vault withdrawal requested',
  VaultOutflow: 'Vault balance updated',
  InstantLoanOpened: 'Instant loan opened',
  InstantSlotSet: 'Instant lending updated',
  IlliquidPairConsentSet: 'Pair consent updated',
  VaultRiskTierSet: 'Risk tier updated',
  OfferCreated: 'Order posted',
  OfferCanceled: 'Order canceled',
  OfferMatched: 'Order matched',
  OfferAccepted: 'Order accepted',
  LoanExtended: 'Loan renewed',
  LoanCuredFromFallback: 'Loan restored from fallback',
  LoanFallbackPending: 'Fallback pending',
  LoanPartiallyLiquidated: 'Loan partially liquidated',
  LoanObligationTransferred: 'Borrower obligation transferred',
  LoanPreclosedDirect: 'Loan closed early',
  LoanSaleCompleted: 'Loan sale completed',
  LoanSold: 'Loan sold',
  LoanSoldToSlot: 'Loan sold to auto-lend',
  LoanSettled: 'Loan settled',
  LoanInterestPaid: 'Interest paid',
  LoanInterestUndelivered: 'Interest delivery pending',
  PaymentCreditedToVault: 'Payment credited to vault',
  InterestPaidFromWallet: 'Interest paid from wallet',
  BorrowerSurplusClaimed: 'Borrower surplus claimed',
  PartialCollateralWithdrawn: 'Collateral withdrawn',
  BasketCollateralAdded: 'Collateral added',
  BasketCollateralWithdrawn: 'Collateral withdrawn',
  CollateralSwapped: 'Collateral converted',
  SettlementLegParked: 'Settlement payment held',
  SettlementLegReleased: 'Settlement payment released',
  OfferModified: 'Order updated',
  OfferClosed: 'Order closed',
  OfferRefundHeld: 'Order refund held',
  OfferRefundCollected: 'Order refund collected',
  LenderIntentSet: 'Auto-lend configured',
  LenderIntentCancelled: 'Auto-lend canceled',
  LendingBalanceAdded: 'Lending balance funded',
  LendingBalanceWithdrawn: 'Lending balance withdrawn',
  RefinancePayoffPermitSet: 'Refinance payoff authorized',
  RefinancePayoffPermitCleared: 'Refinance payoff permission removed',
  AutoExtendBorrowerCapsChanged: 'Borrower renewal limits updated',
  AutoExtendLenderCapsChanged: 'Lender renewal limits updated',
  AutoRefinanceCapsChanged: 'Refinance limits updated',
  LoanInitiated: 'Loan opened',
  LoanDefaulted: 'Loan defaulted',
  FallbackFinishedInKind: 'Default settled in collateral',
  LoanRepaid: 'Loan repaid',
  LoanRefinanced: 'Loan refinanced',
  HFLiquidationTriggered: 'Liquidation triggered',
  LiquidationFallback: 'Fallback started',
  PartialRepaid: 'Partial repayment',
  InterestPaymentBooked: 'Interest payment recorded',
  LenderPaymentHeld: 'Lender payment held',
  HeldRecommittedToIntent: 'Payment returned to Auto-lend',
  IntentMatched: 'Auto-lend matched',
  IntentLoanRolled: 'Loan proceeds returned to Auto-lend',
  CollateralAdded: 'Collateral added',
  BorrowerFundsClaimed: 'Borrower funds claimed',
  LenderFundsClaimed: 'Lender funds claimed',
  BorrowingLoanAdded: 'Loan added to borrowing',
  BorrowingReserveFunded: 'Reserve funded',
  RepaymentLegsFromReserve: 'Repayment from reserve',
  BorrowingReserveWithdrawn: 'Reserve released',
  StandingInstructionsSet: 'Automation updated',
  StandingInstructionsCleared: 'Automation turned off',
  DueRepaymentRun: 'Automatic repayment',
  InterestPaidFromReserve: 'Interest paid from reserve',
  CollateralTopUpRun: 'Automatic collateral top-up',
}
type Event = {
  kind: string
  chainId: number
  loanId: number | null
  offerId: number | null
  blockAt: number
  logIndex: number
  txHash: string
  args?: { instruction?: number | string; lender?: string; owner?: string; lendingAsset?: string; amount?: string; rolledAmount?: string }
}
export type WalletPage = {
  chainId: number
  wallet: string
  events: Event[]
  walletComplete: boolean
  nextBefore: string | null
}
export function personalEvents(page: WalletPage, account: string, chain = networkId) {
  if (
    page.chainId !== chain ||
    page.wallet.toLowerCase() !== account.toLowerCase() ||
    !Array.isArray(page.events) ||
    (page.nextBefore !== null && !/^\d+:\d+$/.test(page.nextBefore))
  )
    throw Error('Invalid wallet history')
  return page.events.flatMap((event) => {
    if (
      event.chainId !== chain ||
      !Number.isSafeInteger(event.logIndex) ||
      !Number.isSafeInteger(event.blockAt) ||
      !/^0x[0-9a-f]{64}$/i.test(event.txHash)
    )
      throw Error('Invalid event')
    let title = Object.hasOwn(titles, event.kind) ? titles[event.kind] : undefined
    if (event.kind === 'StandingInstructionSkipped' || event.kind === 'StandingInstructionAttemptFailed') {
      const kind = Number(event.args?.instruction)
      title =
        (kind === 1 ? 'Automatic top-up' : kind === 2 || kind === 3 ? 'Automatic payment' : 'Automatic action') +
        (event.kind === 'StandingInstructionSkipped' ? ' skipped' : ' failed')
    }
    if (!title) return []
    const subject = event.loanId ? 'Loan #' + event.loanId : event.offerId ? 'Order #' + event.offerId : 'Wallet'
    return [
      {
        kind: event.kind,
        loan: event.loanId,
        args: event.args,
        title,
        subject,
        at: event.blockAt,
        hash: event.txHash,
        key: event.txHash + '-' + event.logIndex,
      },
    ]
  })
}

// A single transaction can open a loan, fill an order and settle an old loan.
// Group after joining cursor pages because a page boundary can split the receipt.
export function transactions(entries: ReturnType<typeof personalEvents>) {
  type Entry = (typeof entries)[number]
  const groups = new Map<string, Entry[]>()
  const seen = new Set<string>()
  for (const entry of entries) {
    if (seen.has(entry.key)) continue
    seen.add(entry.key)
    const rows = groups.get(entry.hash)
    if (rows) rows.push(entry)
    else groups.set(entry.hash, [entry])
  }
  return [...groups.values()].map((events) => {
    const primary = events.reduce((best, event) => (priority(event.kind) < priority(best.kind) ? event : best))
    return { ...primary, events }
  })
}

// Keep the outcome ahead of companion logs irrespective of their log order.
const headlineOrder = [
  'FallbackFinishedInKind',
  'LoanDefaulted',
  'HFLiquidationTriggered',
  'LoanPartiallyLiquidated',
  'LoanCuredFromFallback',
  'LiquidationFallback',
  'LoanFallbackPending',
  'StandingInstructionAttemptFailed',
  'LoanRefinanced',
  'LoanExtended',
  'LoanPreclosedDirect',
  'LoanSaleCompleted',
  'LoanSoldToSlot',
  'LoanSold',
  'LoanObligationTransferred',
  'DueRepaymentRun',
  'LoanRepaid',
  'PartialRepaid',
  'OfferMatched',
  'InstantLoanOpened',
  'LoanInitiated',
  'OfferAccepted',
  'StandingInstructionSkipped',
  'CollateralTopUpRun',
  'InterestPaidFromReserve',
  'InterestPaidFromWallet',
  'BorrowerFundsClaimed',
  'LenderFundsClaimed',
  'OfferCanceled',
  'OfferCreated',
  'LenderIntentCancelled',
  'LenderIntentSet',
]
function priority(kind: string) {
  const rank = headlineOrder.indexOf(kind)
  return rank === -1 ? headlineOrder.length : rank
}

// A held-payment event omits the lending token. Resolve it only from a
// matching loan in this wallet's loaded history, including earlier pages.
export function reinvestments(entries: ReturnType<typeof personalEvents>, account: string, chain = networkId) {
  const contracts = tokens(chain)
  const events = transactions(entries).flatMap(t => t.events)
  const assets = new Map<number, string>()
  const owned = (value: unknown) => typeof value === 'string' && value.toLowerCase() === account.toLowerCase()
  for (const e of events) {
    if (e.loan && e.kind === 'IntentMatched' && owned(e.args?.lender) && typeof e.args?.lendingAsset === 'string')
      assets.set(e.loan, e.args.lendingAsset)
  }
  return events.flatMap(e => {
    if (!e.loan || !owned(e.args?.owner)) return []
    const roll = e.kind === 'IntentLoanRolled'
    if (!roll && e.kind !== 'HeldRecommittedToIntent') return []
    const token = roll ? e.args?.lendingAsset : assets.get(e.loan)
    const unit = typeof token === 'string' && names.find(name => contracts[name].toLowerCase() === token.toLowerCase())
    const value = roll ? e.args?.rolledAmount : e.args?.amount
    const amount = unit && typeof value === 'string' && /^\d{1,78}$/.test(value) ? exact(BigInt(value))+' '+unit : undefined
    return [{...e, amount}]
  })
}
