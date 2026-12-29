/**
 * UX-008 — turn the raw indexer event stream into a readable activity
 * feed. The old page leaked camelCase event names ("Nftminted"),
 * exploded each transaction into 3–6 near-duplicate rows, and carried
 * no plain-language description. This module is the pure core:
 *
 *   - ACTIVITY_LABELS maps every known contract event kind to a
 *     plain-language line and a coalescing priority;
 *   - humanizeKind is the fallback for an unmapped kind, handling
 *     ALL-CAPS acronyms (NFT/LTV/VPFI) the naive regex mangled;
 *   - coalesceByTx collapses one on-chain transaction's many events
 *     into ONE representative row (the highest-priority event), with a
 *     count of how many sub-events it hid.
 *
 * Kept framework-free and pure so it is unit-tested directly (the live
 * feed's honesty rules — truncation, participant filter — stay in the
 * page).
 */
import { activityParticipants } from '@vaipakam/lib/activityParticipants';
import type { IndexedActivityEvent } from '../data/indexer';
import { formatTokenAmount, shortAddress } from './format';
import { LoanStatus } from './types';

export type ActivityCategory =
  | 'offer'
  | 'loan-open'
  | 'loan-repay'
  | 'loan-close'
  | 'loan-default'
  | 'loan-modify'
  | 'collateral'
  | 'other';

interface ActivityLabel {
  /** Plain-language line, e.g. "Offer created". */
  label: string;
  category: ActivityCategory;
  /** Higher wins when several events share one transaction — the
   *  user-meaningful outcome should represent the row, not a
   *  book-keeping sub-event (Transfer, *Details). */
  priority: number;
}

/**
 * Known contract event kinds → readable label. Sourced from the
 * indexer's `log.eventName` handlers (apps/indexer/src/chainIndexer.ts).
 * A `*Details` companion event or a raw `Transfer` deliberately gets a
 * LOW priority so it never represents a transaction that also emitted
 * the real action.
 */
export const ACTIVITY_LABELS: Record<string, ActivityLabel> = {
  // Offers
  OfferCreated: { label: 'Offer created', category: 'offer', priority: 50 },
  OfferAccepted: { label: 'Offer accepted', category: 'loan-open', priority: 80 },
  OfferCanceled: { label: 'Offer cancelled', category: 'offer', priority: 60 },
  OfferClosed: { label: 'Offer closed', category: 'offer', priority: 40 },
  OfferModified: { label: 'Offer amended', category: 'offer', priority: 55 },
  OfferMatched: { label: 'Offers matched', category: 'loan-open', priority: 80 },
  OfferConsumedBySale: { label: 'Offer used for a sale', category: 'offer', priority: 45 },
  // Loan lifecycle
  LoanInitiated: { label: 'Loan started', category: 'loan-open', priority: 90 },
  LoanInitiatedDetails: { label: 'Loan started', category: 'loan-open', priority: 10 },
  // #4734 — the term worked out from the request's date, beside LoanInitiated.
  LoanTermFromDueBy: { label: 'Loan term set by the repay-by date', category: 'loan-open', priority: 10 },
  // #4537 — a basket loan's collateral tokens, stated with its LoanInitiated.
  BasketLegsOpened: { label: 'Loan collateral basket set', category: 'loan-open', priority: 10 },
  // #4537 — each basket leg's tier and liquidation line, recorded at opening.
  BasketLegsStamped: { label: 'Basket collateral lines recorded', category: 'loan-open', priority: 10 },
  LoanRepaid: { label: 'Loan repaid', category: 'loan-repay', priority: 90 },
  PartialRepaid: { label: 'Partial repayment', category: 'loan-repay', priority: 70 },
  // The late fee a partial repayment after the due date pays on the
  // principal it retires; a companion of PartialRepaid, so it never
  // represents the transaction on its own.
  PartialRepayLateFee: { label: 'Late fee on a partial repayment', category: 'loan-repay', priority: 20 },
  LoanSettled: { label: 'Loan settled', category: 'loan-close', priority: 85 },
  // Companion breakdown of a settle — low priority so it never
  // represents a tx that also emitted the real LoanSettled.
  LoanSettlementBreakdown: { label: 'Loan settled', category: 'loan-close', priority: 10 },
  LoanDefaulted: { label: 'Loan defaulted', category: 'loan-default', priority: 90 },
  // #3640 — the last sale. A purchase closes the loan as defaulted, and the
  // sale is what happened, so it represents its transaction; the hand-over
  // when nobody bought rides inside the default's row.
  LastSaleStarted: { label: 'Last sale of a loan’s collateral started', category: 'loan-default', priority: 60 },
  LastSaleBought: { label: 'Collateral bought at the last sale', category: 'loan-default', priority: 92 },
  LastResortInKind: { label: 'Collateral handed over, unsold at the last sale', category: 'loan-default', priority: 15 },
  // #4973 — a step its owner signed and another wallet sent: the repayment,
  // top-up or claim it ran represents the transaction.
  SafetyStepRun: { label: 'Signed step run', category: 'loan-modify', priority: 15 },
  SafetyStepNonceCancelled: { label: 'Signed step withdrawn', category: 'loan-modify', priority: 40 },
  // #2374 — the protocol's record of what the loan owed at the default.
  // Book-keeping beside the default itself: it moves no funds, so it carries
  // no value leg (the figure is stated on the claim), and its LOW priority
  // keeps it from ever representing the transaction — even below the
  // unmapped default (20), so `LoanStatusChanged` on a fallback entry still
  // represents the row as it did before this event existed.
  OwedAtDefaultRecorded: { label: 'Amount owed at default recorded', category: 'loan-default', priority: 8 },
  // #2427 — the protocol's record of what internal matching cleared from a
  // loan it closed. Book-keeping beside the match: it moves no funds, so it
  // carries no value leg (the figure is stated on the claim), and the same
  // LOW priority keeps it from ever representing the transaction.
  OwedAtInternalMatchRecorded: { label: 'Amount cleared by internal matching recorded', category: 'loan-close', priority: 8 },
  // #3819 — a match closed a loan in the fallback with its collateral used
  // up and part of the lender's due unpaid; the record above does not cover
  // a fallback loan, so this states the shortfall. Book-keeping beside the
  // match, at the same LOW priority, so it never represents the transaction.
  FallbackShortfallAtInternalMatch: {
    label: 'Amount left unpaid at internal match recorded',
    category: 'loan-close',
    priority: 8,
  },
  // #4192 — new terms on an open loan, by agreement or by an extension. An
  // agreement that makes the change in its own transaction sits below it.
  LoanTermsChanged: { label: 'Loan terms changed', category: 'loan-modify', priority: 75 },
  LoanChangeAgreed: { label: 'New loan terms agreed by one side', category: 'loan-modify', priority: 60 },
  LoanChangeWithdrawn: { label: 'Agreement to new loan terms taken back', category: 'loan-modify', priority: 60 },
  LoanRefinanced: { label: 'Loan refinanced', category: 'loan-modify', priority: 85 },
  // #3042 — the refinance's settlement statement (each leg of the old
  // loan's payoff); low priority so LoanRefinanced represents the tx.
  RefinancePayoffSettled: { label: 'Loan refinanced', category: 'loan-modify', priority: 10 },
  LoanPreclosedDirect: { label: 'Loan closed early', category: 'loan-close', priority: 85 },
  // A claim is the user's OWN final action and must outrank the
  // LoanSettled (85) the same tx emits (Codex #1171 r2): ClaimFacet
  // fires LenderFundsClaimed/BorrowerFundsClaimed then LoanSettled in
  // one transaction, and the indexer inserts every decoded log — so
  // without a higher priority the feed would label the claim "Loan
  // settled" and bury the real action in "+1 more".
  LenderFundsClaimed: { label: 'Funds claimed', category: 'loan-close', priority: 92 },
  BorrowerFundsClaimed: { label: 'Collateral claimed', category: 'loan-close', priority: 92 },
  OffsetCompleted: { label: 'Loan offset', category: 'loan-close', priority: 80 },
  OffsetOfferCreated: { label: 'Offset offer created', category: 'offer', priority: 50 },
  TakeoverOfferPosted: { label: 'Takeover offer posted', category: 'offer', priority: 50 },
  LoanSold: { label: 'Loan sold', category: 'loan-modify', priority: 80 },
  LoanSaleCompleted: { label: 'Loan sale completed', category: 'loan-modify', priority: 82 },
  LoanSaleOfferLinked: { label: 'Loan listed for sale', category: 'loan-modify', priority: 60 },
  LoanObligationTransferred: { label: 'Loan position transferred', category: 'loan-modify', priority: 70 },
  // Swap-to-repay roll: proceeds re-capitalized into the position.
  IntentLoanRolled: { label: 'Loan rolled over', category: 'loan-modify', priority: 75 },
  CollateralAdded: { label: 'Collateral added', category: 'collateral', priority: 75 },
  InternalMatchExecuted: { label: 'Loan matched internally', category: 'loan-open', priority: 82 },
  // #4131 — one leg of that match: the debt it cleared, the matcher fee paid
  // on top and, where the fee is below the rate, why. A companion of the row
  // above, so it ranks low.
  InternalMatchLegSettled: { label: 'Internal match part settled', category: 'loan-close', priority: 9 },
  // Prepay collateral-sale listings (the borrower's parallel-sale exit).
  PrepayListingPosted: { label: 'Collateral listed for sale', category: 'loan-modify', priority: 55 },
  PrepayListingMatched: { label: 'Collateral sale matched', category: 'loan-modify', priority: 78 },
  PrepayListingUpdated: { label: 'Collateral listing updated', category: 'loan-modify', priority: 50 },
  PrepayListingCanceled: { label: 'Collateral listing cancelled', category: 'loan-modify', priority: 45 },
  BuyerPaymentReceived: { label: 'Collateral buyer paid', category: 'loan-close', priority: 70 },
  LockPlatformSideWaiting: { label: 'Vault locked, queued payouts still to be cancelled', category: 'other', priority: 45 },
  NftSaleBought: { label: 'NFT collateral bought', category: 'loan-close', priority: 80 },
  NftSaleOrderNotPosted: { label: 'NFT sale runs without a marketplace order', category: 'loan-modify', priority: 30 },
  NftSaleStarted: { label: 'NFT collateral sale started', category: 'loan-modify', priority: 60 },
  ReadyIdlePeriodChangeCancelled: { label: 'Ready balance idle period change cancelled', category: 'other', priority: 40 },
  ReleasedLotReturned: { label: 'NFT came back to the vault', category: 'other', priority: 50 },
  SafetyPayoutStepRun: { label: 'Signed payout step run', category: 'other', priority: 15 },
  PrepayCollateralSaleSettled: { label: 'Collateral sale settled', category: 'loan-close', priority: 80 },
  // Swap-to-repay
  SwapToRepayExecuted: { label: 'Repaid via collateral swap', category: 'loan-repay', priority: 88 },
  SwapToRepayPartialExecuted: { label: 'Partial repay via swap', category: 'loan-repay', priority: 70 },
  SwapToRepayIntentCommitted: { label: 'Swap-to-repay set up', category: 'loan-repay', priority: 40 },
  SwapToRepayIntentFilled: { label: 'Swap-to-repay filled', category: 'loan-repay', priority: 78 },
  SwapToRepayIntentCancelled: { label: 'Swap-to-repay cancelled', category: 'loan-repay', priority: 40 },
  SwapToRepayIntentForceCancelled: { label: 'Swap-to-repay cancelled', category: 'loan-repay', priority: 40 },
  // #1566 slices 2-3 — custody provenance on the loan's timeline. Low priority:
  // each fires inside the transaction whose own event represents it (the fill,
  // the failed liquidation, a claim, a cure, a match).
  SwapToRepayIntentLotPulled: { label: 'Swap-to-repay collateral taken', category: 'loan-repay', priority: 12 },
  FallbackCustodyMoved: { label: 'Collateral holding updated', category: 'collateral', priority: 12 },
  // #3865 — emitted beside LiquidationFallback at entry: below it, so the
  // failed sale names the row.
  FallbackEndScheduled: { label: 'Settlement date set after a failed sale', category: 'loan-default', priority: 11 },
  FallbackFinishedInKind: { label: 'Settled in kind after a failed sale', category: 'loan-default', priority: 90 },
  // Periodic interest
  PeriodicInterestSettled: { label: 'Interest settled', category: 'loan-repay', priority: 50 },
  PeriodicInterestAutoLiquidated: { label: 'Auto-liquidated for interest', category: 'loan-default', priority: 85 },
  RepayPartialPeriodAdvanced: { label: 'Interest period advanced', category: 'loan-repay', priority: 45 },
  // #2795 — a forced sale sized to the debt: what was sold, what it raised
  // and how it was split (lender first, then the fee, then the borrower).
  ForcedSaleSettled: { label: 'Collateral sold for what was owed', category: 'loan-default', priority: 80 },
  // #2795 — a borrower extra held on an open loan, paid out when the
  // obligation was handed over to a replacement borrower.
  BorrowerHeldExtraPaid: { label: 'Held sale extra paid out', category: 'collateral', priority: 50 },
  // #3629 — every lender payment on an open loan is held for the position;
  // the holder claims it while the loan runs, or Auto-lend re-commits it.
  LenderPaymentHeld: { label: 'Payment held for the lender', category: 'loan-repay', priority: 30 },
  HeldForLenderClaimed: { label: 'Held payment claimed', category: 'loan-modify', priority: 72 },
  HeldRecommittedToIntent: { label: 'Held payment lent again', category: 'loan-modify', priority: 72 },
  // #4736 — a side's collection run by another (VLT-036): the allowance, and
  // the run itself, which sits below the side's own claim row.
  ClaimRunConsentSet: { label: 'Collection allowance changed', category: 'loan-modify', priority: 72 },
  ClaimRunFor: { label: 'Collected for the holder', category: 'loan-modify', priority: 72 },
  // #3334 — a grace-period sale order of a loan's collateral: posted, and
  // ended without a sale (the fill itself is the loan's settlement row).
  GraceSaleOrderPosted: { label: 'Grace-period sale order posted', category: 'loan-modify', priority: 72 },
  GraceSaleOrderEnded: { label: 'Grace-period sale order ended', category: 'loan-modify', priority: 72 },
  // #3669 — a leg or treasury share the token refused, held in the payer's
  // vault under a lien until it can be delivered. The settlement it rides in
  // carries the row's outcome, so these sit below it.
  SettlementLegParked: { label: 'Payment held in the payer’s vault', category: 'loan-repay', priority: 30 },
  SettlementLegReleased: { label: 'Held payment delivered', category: 'loan-repay', priority: 40 },
  TreasuryShareParked: { label: 'Protocol fee held in the vault', category: 'other', priority: 30 },
  TreasuryShareReleased: { label: 'Held protocol fee paid', category: 'other', priority: 40 },
  // #3396 — an open-loan lender payment the token refused, held in the
  // payer's vault under a lien for the lender side until it is delivered;
  // and the one record of every lender leg paid (B3 part 3). The settlement
  // the leg rides in carries the row's outcome, so these sit below it.
  HeldLegParked: { label: 'Lender payment held in the payer’s vault', category: 'loan-repay', priority: 30 },
  HeldLegReleased: { label: 'Held lender payment delivered', category: 'loan-repay', priority: 40 },
  LenderLegPaid: { label: 'Lender payment made', category: 'loan-repay', priority: 20 },
  // #4211 — a repayment or a collateral top-up paid from the payer's own
  // vault; each is emitted beside the ordinary repayment or top-up event,
  // which represents the row.
  RepaymentPaidFromVault: { label: 'Repayment paid from vault', category: 'loan-repay', priority: 15 },
  // #4210 — a repayment paid by selling another token from the holder's own
  // vault; emitted beside the ordinary repayment event, which represents the row.
  RepaidWithVaultAsset: { label: 'Repaid by selling a vault token', category: 'loan-repay', priority: 15 },
  CollateralAddedFromVault: { label: 'Collateral added from vault', category: 'collateral', priority: 15 },
  // A forced sale that failed and was deferred: the fallback opens only after
  // the minimum span, so the sale can be submitted again first.
  ForcedSaleFallbackDeferred: { label: 'Collateral sale failed; it can be tried again', category: 'loan-default', priority: 40 },
  // #3649 — the added initiation fee an extension charges; rides the
  // change of terms (LoanTermsChanged, 75).
  ExtensionFeeCharged: { label: 'Initiation fee paid for the added term', category: 'loan-modify', priority: 15 },
  // #3328 — collection offers. A fill rides the loan's own opening
  // (LoanInitiated, 90), so the plain fill sits below it.
  CollectionOfferCreated: { label: 'Collection offer posted', category: 'offer', priority: 50 },
  CollectionOfferReduced: { label: 'Collection offer reduced', category: 'offer', priority: 55 },
  CollectionOfferFilled: { label: 'Collection offer filled', category: 'loan-open', priority: 70 },
  SignedCollectionOfferFilled: { label: 'Signed collection offer filled', category: 'loan-open', priority: 80 },
  // #3656 — the instant market. One borrow opens a group of loans, each with
  // its own InstantLoanOpened, summed by InstantBorrowed.
  InstantBorrowed: { label: 'Instant borrow', category: 'loan-open', priority: 88 },
  InstantLoanOpened: { label: 'Loan started by an instant borrow', category: 'loan-open', priority: 60 },
  InstantSlotSet: { label: 'Instant market settings updated', category: 'offer', priority: 40 },
  // #4150 — flash lending from Auto-lend slots. FlashLoan reaches the borrowing
  // contract, FlashLoanSource each lender whose balance lent in it.
  FlashConsentSet: { label: 'Flash lending setting updated', category: 'offer', priority: 40 },
  FlashLoan: { label: 'Flash loan taken and repaid', category: 'other', priority: 60 },
  FlashLoanSource: { label: 'Your balance lent in a flash loan', category: 'other', priority: 60 },
  InstantTakenOver: { label: 'Loan taken over by another lender', category: 'loan-modify', priority: 82 },
  CollateralSwapped: { label: 'Collateral swapped for another asset', category: 'collateral', priority: 80 },
  LoanSoldToSlot: { label: 'Loan sold to an Auto-lend buyer', category: 'loan-modify', priority: 82 },
  // #3344 — the account's Ready balance (protected mode).
  ReadyMoved: { label: 'Ready balance updated', category: 'other', priority: 50 },
  ReadyTopUpRequested: { label: 'Ready balance top-up requested', category: 'other', priority: 40 },
  ReadyTopUpCancelled: { label: 'Ready balance top-up cancelled', category: 'other', priority: 40 },
  ReadyIdlePeriodSet: { label: 'Ready balance idle period set', category: 'other', priority: 40 },
  ReadyIdlePeriodChangeRequested: { label: 'Ready balance idle period change requested', category: 'other', priority: 40 },
  ReadyUntilSet: { label: 'Ready balance expiry updated', category: 'other', priority: 30 },
  // #1209 — a lender sale's seller keeps a claim on the interest they earned.
  // Recorded rides the sale (below LoanSold's 80); a payment rides the
  // repayment that funded it; the withdrawal is the seller's own transaction;
  // the close rides the terminal claim that settled it.
  SellerInterestClaimRecorded: { label: 'Seller interest claim recorded', category: 'loan-modify', priority: 70 },
  SellerInterestPaid: { label: 'Seller interest paid', category: 'loan-repay', priority: 60 },
  SellerInterestWithdrawn: { label: 'Seller interest withdrawn', category: 'loan-close', priority: 90 },
  SellerInterestClaimClosed: { label: 'Seller interest claim closed', category: 'loan-close', priority: 50 },
  // Signed offers
  SignedOfferFilled: { label: 'Signed offer filled', category: 'loan-open', priority: 80 },
  SignedOfferMatched: { label: 'Signed offers matched', category: 'loan-open', priority: 80 },
  SignedOfferCancelled: { label: 'Signed offer cancelled', category: 'offer', priority: 55 },
  SignedOfferNonceBurned: { label: 'Signed offer voided', category: 'offer', priority: 30 },
  AcceptNonceVoided: { label: 'Signed acceptance voided', category: 'offer', priority: 30 },
  AdoptionNonceVoided: { label: 'Signed approval to add tokens voided', category: 'other', priority: 30 },
  SignedOfferCancelFloorRaised: { label: 'Older signed offers cancelled', category: 'offer', priority: 30 },
  // VPFI / rewards / vault — surfaced in the wallet's OWN feed (the
  // indexer's pluckActivityRefs attributes these to the acting wallet;
  // apps/indexer/src/chainIndexer.ts). Without explicit labels they
  // rendered humanized English in every locale.
  InteractionRewardsClaimed: { label: 'Rewards claimed', category: 'other', priority: 60 },
  RewardDeliveredToVault: { label: 'Rewards delivered to your vault', category: 'other', priority: 55 },
  VPFIDepositedToVault: { label: 'VPFI added to vault', category: 'other', priority: 60 },
  VaultVpfiDebited: { label: 'VPFI spent from vault', category: 'other', priority: 50 },
  // #3205 part 2 — every movement out of a vault, and a just-in-time
  // allowance settling (what a fill's spender took).
  VaultOutflow: { label: 'Moved out of vault', category: 'other', priority: 50 },
  VaultGrantSettled: { label: 'Vault allowance settled', category: 'other', priority: 45 },
  // #1566 — a forfeited reward entry settled (shown on its owner's feed and
  // its loan's timeline).
  RewardEntryForfeitSettled: { label: 'Rewards forfeited', category: 'other', priority: 50 },
  // #2658 — every other event the indexer files under a loan or offer
  // (#1794 files them from the ABI by one rule, so they reach the wallet's
  // feed through its loan ids). None is hidden: each is something that
  // happened on the chain to the wallet's loan or offer, and the page
  // shows what it knows. Book-keeping and companion events carry a LOW
  // priority (below the unmapped default of 20) so they ride inside the
  // row of the action that emitted them as "+N more" and never represent
  // it; an outcome (a liquidation, a failed sale, a claim) outranks the
  // status edge and the swap attempts its transaction also emits.
  // `LoanStatusChanged` keeps the default priority it had while unmapped.
  // The guard in activityView.test.ts derives the set from the ABI.
  AutoDailyDeducted: { label: 'Daily rental fee paid', category: 'loan-repay', priority: 50 },
  AutoExtendBorrowerCapsChanged: { label: 'Automatic extension limits updated', category: 'loan-modify', priority: 40 },
  TermAfterContinuingSet: { label: 'Term after continuing set', category: 'loan-modify', priority: 40 },
  AutoExtendLenderCapsChanged: { label: 'Automatic extension limits updated', category: 'loan-modify', priority: 40 },
  // Emitted even when the opt-out was already clear (a documented no-op
  // confirmation), so the label states the resulting setting, not a change.
  AutoListOptOutCleared: { label: 'Automatic grace-period listing on', category: 'loan-modify', priority: 40 },
  AutoListOptedOut: { label: 'Automatic grace-period listing off', category: 'loan-modify', priority: 40 },
  AutoRefinanceCapsChanged: { label: 'Automatic refinance limits updated', category: 'loan-modify', priority: 40 },
  // #2814 — the borrower's earmarked top-up for an extension. The draw is
  // the companion of `LoanTermsChanged` in the same transaction, so it rides
  // inside that row (below the default of 20) and states where the charge
  // came from.
  // #3760 — lender cash-out: the advance and "Sell now". The booking from a
  // loan payment and a skipped buyer ride inside their parent rows.
  AdvanceTaken: { label: 'Advance taken', category: 'loan-modify', priority: 60 },
  AdvanceRepaidByHolder: { label: 'Advance repaid', category: 'loan-modify', priority: 50 },
  AdvancePaidFromPosition: { label: 'Advance repaid from a loan payment', category: 'loan-modify', priority: 15 },
  AdvancePaidOut: { label: 'Advance paid out', category: 'loan-modify', priority: 40 },
  AdvancePayoutDeferred: { label: 'Advance payout deferred', category: 'loan-modify', priority: 40 },
  AdvanceClosed: { label: 'Advance closed', category: 'loan-modify', priority: 30 },
  AdvanceShortfallRaised: { label: 'Advance shortfall grew', category: 'loan-modify', priority: 30 },
  AdvanceInKindSplit: { label: 'Collateral split with an advance', category: 'loan-default', priority: 30 },
  AdvanceSlotSet: { label: 'Advance consent updated', category: 'other', priority: 40 },
  BuyingSlotSet: { label: 'Loan-buying consent updated', category: 'other', priority: 40 },
  SwapInSlotSet: { label: 'Collateral-swap consent updated', category: 'other', priority: 40 },
  SaleInstructionSet: { label: 'Sale instruction set', category: 'other', priority: 40 },
  SaleInstructionCleared: { label: 'Sale instruction cleared', category: 'other', priority: 40 },
  AdvancesEnabledSet: { label: 'Advances switched on or off', category: 'other', priority: 20 },
  SellNowFilled: { label: 'Position sold', category: 'loan-modify', priority: 75 },
  SellNowSourceSkipped: { label: 'Buyer skipped', category: 'loan-modify', priority: 15 },
  // #3808 — the reserve is the borrowing's (a group of one owner's loans
  // sharing reserves and standing instructions), and membership moves are
  // recorded as their own rows.
  BorrowingReserveFunded: { label: 'Borrowing reserve funded', category: 'loan-modify', priority: 40 },
  BorrowingReserveWithdrawn: { label: 'Borrowing reserve withdrawn', category: 'loan-modify', priority: 40 },
  BorrowingReserveFundedFromVault: { label: 'Borrowing reserve funded from vault', category: 'loan-modify', priority: 40 },
  // #4534 — the shared top-up: the owner's setting and each move of spare
  // collateral between their own loans (filed under the loan it left).
  SharedTopUpSet: { label: 'Shared top-up set', category: 'loan-modify', priority: 40 },
  SharedTopUpChangeQueued: { label: 'Shared top-up change scheduled', category: 'loan-modify', priority: 40 },
  SharedTopUpCleared: { label: 'Shared top-up turned off', category: 'loan-modify', priority: 40 },
  SharedTopUpMoved: { label: 'Collateral moved between your loans', category: 'collateral', priority: 30 },
  ReserveRefillRuleSet: { label: 'Reserve refill rule set', category: 'loan-modify', priority: 40 },
  ReserveRefillRun: { label: 'Reserve refilled from your vault', category: 'collateral', priority: 30 },
  ReserveRefillSkipped: { label: 'Reserve refill did not run', category: 'collateral', priority: 50 },
  RefillRuleEndedByPlatform: { label: 'Reserve refill rule ended by the platform', category: 'loan-modify', priority: 40 },
  BorrowingOpened: { label: 'Borrowing opened', category: 'loan-modify', priority: 40 },
  // #4132 — a rate auction: opened by the borrower, a lender's bid, each loan
  // its settle opens, and the owner's own money held for it or released.
  RateAuctionOpened: { label: 'Rate auction opened', category: 'offer', priority: 50 },
  AuctionBidPlaced: { label: 'Rate auction bid placed', category: 'offer', priority: 50 },
  RateAuctionLoanOpened: { label: 'Loan opened from a rate auction', category: 'loan-modify', priority: 60 },
  AuctionFundsHeld: { label: 'Held for a rate auction', category: 'offer', priority: 40 },
  AuctionFundsReleased: { label: 'Released from a rate auction', category: 'offer', priority: 40 },
  BorrowingLoanAdded: { label: 'Loan added to a borrowing', category: 'loan-modify', priority: 40 },
  BorrowingLoanDropped: { label: 'Loan left a borrowing', category: 'loan-modify', priority: 40 },
  BorrowingLoanSeparated: { label: 'Loan separated from its borrowing', category: 'loan-modify', priority: 40 },
  BorrowingGatherQueued: { label: 'Loan scheduled to join a borrowing', category: 'loan-modify', priority: 40 },
  BorrowingGatherCancelled: { label: 'Scheduled join to a borrowing cancelled', category: 'loan-modify', priority: 40 },
  ExtendChargeDrawn: { label: 'Extension charge paid', category: 'loan-modify', priority: 15 },
  // #3681 — the loan reserves' runs and the standing instructions; the
  // interest booking and extension fee ride inside their parent rows.
  InterestPaidFromReserve: { label: 'Interest paid from loan reserve', category: 'loan-repay', priority: 30 },
  InterestPaidFromWallet: { label: 'Interest paid', category: 'loan-repay', priority: 30 },
  DueRepaymentRun: { label: 'Repaid from loan reserve', category: 'loan-repay', priority: 30 },
  CollateralTopUpRun: { label: 'Collateral topped up from loan reserve', category: 'collateral', priority: 30 },
  StandingInstructionsSet: { label: 'Standing instructions set', category: 'loan-modify', priority: 40 },
  StandingInstructionsCleared: { label: 'Standing instructions cleared', category: 'loan-modify', priority: 40 },
  StandingInstructionSkipped: { label: 'Standing instruction skipped', category: 'loan-modify', priority: 40 },
  // #3752 — the exit instruction (sell and repay before liquidation). A run
  // leads its transaction's row, over the swap-to-repay event it settles by.
  ExitInstructionSet: { label: 'Exit instruction set', category: 'loan-modify', priority: 40 },
  ExitInstructionChangeQueued: { label: 'Exit instruction change scheduled', category: 'loan-modify', priority: 40 },
  ExitInstructionCleared: { label: 'Exit instruction cleared', category: 'loan-modify', priority: 40 },
  ExitInstructionChangeApplied: { label: 'Scheduled exit instruction change now in force', category: 'loan-modify', priority: 40 },
  ExitInstructionChangeCancelled: { label: 'Scheduled exit instruction change cancelled', category: 'loan-modify', priority: 40 },
  AutoExtendBorrowerCapsChangeQueued: { label: 'Automatic extension limit raise scheduled', category: 'loan-modify', priority: 40 },
  AutoExtendBorrowerCapsChangeApplied: { label: 'Scheduled automatic extension limit raise now in force', category: 'loan-modify', priority: 40 },
  AutoExtendBorrowerCapsChangeCancelled: { label: 'Scheduled automatic extension limit raise cancelled', category: 'loan-modify', priority: 40 },
  ExitInstructionRun: { label: 'Loan closed by exit instruction', category: 'loan-repay', priority: 90 },
  ExitReductionRun: { label: 'Loan reduced by exit instruction', category: 'loan-repay', priority: 75 },
  InterestPaymentBooked: { label: 'Interest payment booked', category: 'loan-repay', priority: 15 },
  // #3681 / #3682 / #3722 / #3246 — reserve legs, Auto-lend settings, fee
  // shares, invitations and recovery moves.
  RepaymentLegsFromReserve: { label: 'Repayment paid from loan reserve', category: 'loan-repay', priority: 15 },
  StandingInstructionAttemptFailed: { label: 'Standing instruction did not go through', category: 'loan-repay', priority: 20 },
  IntentCalmCheckSet: { label: 'Auto-lend price check changed', category: 'loan-modify', priority: 40 },
  LenderIntentIntegratorNamed: { label: 'Auto-lend integrator named', category: 'loan-modify', priority: 40 },
  LenderIntentRateTermsSet: { label: 'Auto-lend rate link set', category: 'loan-modify', priority: 40 },
  RelendReturnsSet: { label: 'Auto-lend setting to lend again what comes back changed', category: 'loan-modify', priority: 40 },
  IntegratorShareSettled: { label: 'Integrator fee share settled', category: 'loan-open', priority: 15 },
  MatcherSliceSettled: { label: 'Matcher fee share settled', category: 'loan-open', priority: 15 },
  ReferralShareSettled: { label: 'Referral fee share settled', category: 'loan-open', priority: 15 },
  InviterBound: { label: 'Invitation accepted', category: 'other', priority: 40 },
  AccountClawedBack: { label: 'Balance moved to the recovery address', category: 'other', priority: 60 },
  RecoveredBalanceSwept: { label: 'Remaining balance moved to the recovery address', category: 'other', priority: 60 },
  // #1558 — the borrower's signed payoff permit on a refinance request. The
  // pull is the companion of `LoanRefinanced` in the same transaction, so it
  // rides inside that row and states where the payoff came from.
  RefinancePayoffPermitSet: { label: 'Refinance payoff permit signed', category: 'loan-modify', priority: 40 },
  RefinancePayoffPermitCleared: { label: 'Refinance payoff permit removed', category: 'loan-modify', priority: 40 },
  RefinancePayoffPulled: { label: 'Refinance payoff paid', category: 'loan-modify', priority: 15 },
  // Paid inside the borrower's claim, before its own event: below the claim
  // (92) so the claim represents the row; its value is still a leg of it.
  BorrowerSurplusClaimed: { label: 'Surplus claimed', category: 'loan-close', priority: 60 },
  CollateralConsolidated: { label: 'Collateral consolidated', category: 'collateral', priority: 30 },
  FeeEntitlementRepriced: { label: 'Fee terms updated', category: 'loan-modify', priority: 8 },
  FeeEntitlementStamped: { label: 'Fee terms recorded', category: 'loan-open', priority: 8 },
  HFLiquidationTriggered: { label: 'Liquidation triggered', category: 'loan-default', priority: 86 },
  IntentMatched: { label: 'Order matched', category: 'loan-open', priority: 78 },
  IntentPriorityFill: { label: 'Priority credit used for a fill', category: 'loan-open', priority: 30 },
  LiquidationDiscounted: { label: 'Liquidated at a discount', category: 'loan-default', priority: 89 },
  LiquidationFallback: { label: 'Collateral sale failed', category: 'loan-default', priority: 84 },
  LiquidationFallbackSplit: { label: 'Collateral split recorded', category: 'loan-default', priority: 12 },
  LoanCuredFromFallback: { label: 'Loan restored by adding collateral', category: 'collateral', priority: 85 },
  LoanFallbackPending: { label: 'Settlement pending after a failed sale', category: 'loan-default', priority: 87 },
  LoanKeeperEnabled: { label: 'Keeper permission updated', category: 'loan-modify', priority: 40 },
  LoanPartiallyLiquidated: { label: 'Loan partly liquidated', category: 'loan-default', priority: 88 },
  // #4537 — a basket loan's sale (a close-out, or a periodic-interest sale
  // that keeps the loan open): one row per leg sold or returned, and the
  // sale's settlement (what it paid, the one reward).
  BasketSaleSettled: { label: 'Basket collateral sale settled', category: 'loan-default', priority: 89 },
  // #4537 C3a — the period a basket loan's interest sale closed.
  BasketPeriodicInterestSettled: { label: 'Interest paid from a basket collateral sale', category: 'loan-repay', priority: 50 },
  BasketLegSold: { label: 'Basket collateral asset sold', category: 'loan-default', priority: 60 },
  BasketLegReturned: { label: 'Basket collateral asset returned to the vault', category: 'loan-default', priority: 60 },
  BasketLiquidated: { label: 'Basket loan liquidated', category: 'loan-default', priority: 90 },
  BasketDefaulted: { label: 'Basket loan defaulted', category: 'loan-default', priority: 90 },
  BasketReduced: { label: 'Basket loan reduced by a liquidation', category: 'loan-default', priority: 88 },
  // #4537 C3b — the holder's own swap-to-repay on a basket loan (full or partial).
  BasketRepaySettled: { label: 'Basket loan repayment from a collateral sale', category: 'loan-repay', priority: 86 },
  // #4537 C3c — the exit instruction ran on a basket loan; its BasketRepaySettled row states the amounts.
  BasketExitRun: { label: 'Basket loan exit instruction ran', category: 'loan-repay', priority: 85 },
  BasketLegMoved: { label: 'Basket collateral moved to the borrowing’s holder', category: 'collateral', priority: 30 },
  // #4537 A4 — the standing top-up on a basket loan (reserve into one leg), and naming that leg.
  BasketCollateralAdded: { label: 'Basket loan collateral added', category: 'collateral', priority: 75 },
  BasketCollateralWithdrawn: { label: 'Basket loan collateral partly withdrawn', category: 'collateral', priority: 75 },
  BasketLegTopUpRun: { label: 'Basket loan leg topped up from reserve', category: 'collateral', priority: 30 },
  ReserveLegSet: { label: 'Reserve leg set for a basket borrowing', category: 'loan-modify', priority: 40 },
  // #4537 C4 — a basket closed out in kind after a leg found no sale route.
  // The split is final; only the lender side's slices stay in the borrower's
  // vault under the lien, owed to the lender's side until their claim. They
  // are never labelled the borrower's collateral.
  BasketInKindSplit: { label: 'Basket loan closed out in kind', category: 'loan-default', priority: 89 },
  BasketLegSplit: { label: 'Basket collateral asset split in kind', category: 'loan-default', priority: 60 },
  BasketTreasuryShareTaken: { label: 'Protocol share of a basket collateral asset taken', category: 'loan-default', priority: 40 },
  BasketSliceHandedOver: { label: "Basket collateral owed to the lender's side handed over", category: 'loan-close', priority: 70 },
  BasketSliceKept: { label: "Basket collateral owed to the lender's side, waiting for their claim", category: 'loan-close', priority: 60 },
  BasketRestHeld: { label: "Basket collateral held for the borrower's side until their claim", category: 'loan-close', priority: 60 },
  BasketRestReleased: { label: "Basket collateral held for the borrower's side claimed", category: 'loan-close', priority: 70 },
  LoanSaleListingTornDown: { label: 'Loan sale listing removed', category: 'loan-modify', priority: 45 },
  LoanStatusChanged: { label: 'Loan status updated', category: 'other', priority: 20 },
  NotificationFeeBilled: { label: 'Notification fee charged', category: 'other', priority: 30 },
  OfferCreatorFullTariffSet: { label: 'Fee choice recorded for the offer', category: 'offer', priority: 12 },
  OfferKeeperEnabled: { label: 'Keeper permission updated', category: 'offer', priority: 40 },
  OfferSaleProceedsCredited: { label: 'Sale proceeds credited to the vault', category: 'offer', priority: 60 },
  OfferEscrowReturned: { label: "Offer's set-aside amount is free in the vault again", category: 'offer', priority: 60 },
  OfferRefundCollected: { label: 'Held offer refund collected', category: 'offer', priority: 60 },
  OfferRefundHeld: { label: 'Offer refund held for the token holder', category: 'offer', priority: 60 },
  OfferFullTariffConsentBy: { label: 'Full-tariff consent given on an offer', category: 'offer', priority: 12 },
  CollateralSaleProceedsSplit: { label: 'Sale proceeds split', category: 'loan-close', priority: 75 },
  ParallelSaleLockReleased: { label: 'Collateral sale listing released', category: 'offer', priority: 45 },
  ParallelSaleReleaseConsolidationDeferred: { label: 'Collateral move deferred', category: 'collateral', priority: 40 },
  PartialCollateralWithdrawn: { label: 'Collateral partly withdrawn', category: 'collateral', priority: 75 },
  PostParallelSaleListing: { label: 'Collateral sale listing posted', category: 'offer', priority: 55 },
  PrepaySaleListingSynced: { label: 'Collateral sale listing rechecked', category: 'loan-modify', priority: 15 },
  PrepaySaleOfferSynced: { label: 'Sale offer rechecked', category: 'offer', priority: 15 },
  SanctionedProceedsLocked: { label: 'Share held in the vault while this wallet is flagged', category: 'loan-close', priority: 30 },
  SwapAdapterAttempted: { label: 'Swap route tried', category: 'other', priority: 6 },
  SwapAdapterSucceeded: { label: 'Swap route used', category: 'other', priority: 6 },
  SwapAllAdaptersFailed: { label: 'Every swap route failed', category: 'loan-default', priority: 14 },
  // Records BOTH directions: a closed loan's owed VPFI entering a vault
  // owner's fee-tier exclusion, and leaving it (cleared, with no owner and a
  // zero amount, when the position NFT returns to the stored party). One
  // static label serves both, so it names the update, not a direction.
  TierExclusionUpdated: { label: 'VPFI discount-tier exclusion updated', category: 'other', priority: 12 },
  VaultRentalUpdated: { label: 'Rental access updated', category: 'loan-modify', priority: 12 },
  // How money was divided, held or moved on inside another step. Most ride in
  // that step's transaction, so they rank below the event that names it; the
  // ones a wallet can start by itself rank as their own row.
  BorrowerShareHeldElsewhere: { label: "Borrower's share held in the lender's vault until it can be moved", category: 'loan-close', priority: 60 },
  BorrowerShareReleased: { label: "Held borrower's share moved to the holder's vault", category: 'loan-close', priority: 70 },
  ClaimPartKept: { label: 'Part of a claim left for later', category: 'loan-close', priority: 60 },
  FailedSaleRecordEnded: { label: 'Record of failed sales ended', category: 'loan-modify', priority: 12 },
  FinalRecoveryDivided: { label: 'Final recovery divided on the lender side', category: 'loan-close', priority: 15 },
  InKindRateRecorded: { label: 'Rate for a settlement in collateral recorded', category: 'loan-default', priority: 10 },
  LenderInterestFeeLowered: { label: "Interest fee lowered by the lender's discount", category: 'loan-close', priority: 12 },
  LenderSalePaymentDivided: { label: 'Payment for a lender position divided', category: 'loan-modify', priority: 15 },
  LoanFeesLoweredAtSale: { label: "Loan's fees lowered at the sale", category: 'loan-modify', priority: 15 },
  PartSaleSettled: { label: 'Part sale of the collateral settled', category: 'loan-default', priority: 87 },
  PositionSideStayed: { label: "A side's assets stayed in the recorded party's vault", category: 'loan-modify', priority: 14 },
  SellerInterestParked: { label: "Seller's interest held until it can be moved", category: 'loan-modify', priority: 30 },
  SellerInterestParkReleased: { label: "Held seller's interest moved to the seller's vault", category: 'loan-modify', priority: 60 },
  SellerSlicePaid: { label: "Seller's part of the collateral set aside", category: 'loan-close', priority: 15 },
  SwapAdapterSkipped: { label: 'Swap route passed over', category: 'other', priority: 6 },
  SwapToRepayIntentEndedByStep: { label: 'Swap-to-repay order ended by another step', category: 'loan-repay', priority: 15 },
  SwapToRepaySettled: { label: 'Repayment from a collateral sale divided', category: 'loan-repay', priority: 14 },
  TreasuryFeeSplit: { label: 'Protocol fee divided', category: 'other', priority: 6 },
  OfferClosedInPause: { label: 'Offer closed while the platform is paused', category: 'offer', priority: 45 },
  OutflowEscapeUncounted: { label: 'Withdrawal paid outside the withdrawal limit', category: 'other', priority: 12 },
  OutflowOwnAddition: { label: 'Withdrawal of a recent own addition', category: 'other', priority: 12 },
  OutflowPastUnitRoom: { label: 'Withdrawal above what the platform limit had left', category: 'other', priority: 12 },
  OutflowReleasedSourceEnded: { label: 'Held withdrawal released without a price', category: 'other', priority: 45 },
  OwnLimitNoted: { label: 'Own withdrawal limit counted by the platform', category: 'other', priority: 12 },
  RecoveryAssetUnread: { label: 'Asset left in the vault because it could not be read', category: 'other', priority: 30 },
  // #2703 — kinds the participants rule (@vaipakam/lib/activityParticipants)
  // admits to a wallet's page because the wallet is a party: its own
  // settings, intents, vault, perks and reward entries. Companions and
  // NFT book-keeping stay low so the action beside them represents the row.
  // The flagged-wallet rows use the in-app wording only (no list or
  // provider named), the same as SanctionedProceedsLocked.
  ApprovalForAll: { label: 'Approval for all position NFTs', category: 'other', priority: 5 },
  NFTMinted: { label: 'Position NFT minted', category: 'other', priority: 5 },
  OfferCreatedDetails: { label: 'Offer created', category: 'offer', priority: 10 },
  // #4537 — a basket offer's collateral tokens, stated with its OfferCreated.
  BasketLegsOffered: { label: 'Offer collateral basket set', category: 'offer', priority: 10 },
  OfferCanceledDetails: { label: 'Offer cancelled', category: 'offer', priority: 10 },
  // #3358 — the maker set, changed or cleared their offer's price-move guard.
  OfferPriceGuardSet: { label: 'Offer price guard updated', category: 'offer', priority: 20 },
  // Created lazily inside a wallet's first offer, accept or deposit, before
  // that action's own event: low, so the action represents the row (#2708 r1).
  UserVaultCreated: { label: 'Vault created', category: 'other', priority: 8 },
  TermsAccepted: { label: 'Terms of use accepted', category: 'other', priority: 40 },
  // #2707 — the wallet's own risk-access choices (RiskAccessFacet names the
  // opting-in account `vault`).
  VaultRiskTierSet: { label: 'Risk level changed', category: 'other', priority: 40 },
  IlliquidPairConsentSet: { label: 'Consent for an illiquid asset pairing updated', category: 'other', priority: 40 },
  MidTierPairAckSet: { label: 'Mid-tier asset pairing confirmed', category: 'other', priority: 40 },
  RiskStrictModeSet: { label: 'Strict mode setting updated', category: 'other', priority: 40 },
  // The depository vault, its payout queue and protected account mode.
  VaultDeposited: { label: 'Added to vault', category: 'other', priority: 60 },
  VaultWithdrawRequested: { label: 'Vault withdrawal requested', category: 'other', priority: 60 },
  UntrackedAdopted: { label: 'Tokens added to vault', category: 'other', priority: 60 },
  UntrackedDisowned: { label: 'Unsolicited tokens disowned', category: 'other', priority: 40 },
  PayoutQueued: { label: 'Payout queued', category: 'other', priority: 55 },
  PayoutReleased: { label: 'Payout released', category: 'other', priority: 60 },
  PayoutPartlyReleased: { label: 'Payout partly released', category: 'other', priority: 60 },
  OutflowMetered: { label: 'Payout counted toward the 24-hour limit', category: 'other', priority: 40 },
  OutflowQueuedByLimit: { label: 'Payout held by the 24-hour limit', category: 'other', priority: 55 },
  PayoutCancelled: { label: 'Payout cancelled', category: 'other', priority: 40 },
  PayoutHeldInVault: { label: 'Payout kept in vault', category: 'other', priority: 55 },
  PaymentCreditedToVault: { label: 'Payment credited to vault', category: 'other', priority: 55 },
  EscapeWithdrawal: { label: 'Withdrawal during protocol pause', category: 'other', priority: 60 },
  PayoutCosigned: { label: 'Payout co-signed', category: 'other', priority: 40 },
  ProtectedModeEnabled: { label: 'Protected mode turned on', category: 'other', priority: 40 },
  ProtectedModeDisabled: { label: 'Protected mode turned off', category: 'other', priority: 40 },
  SettingChangeRequested: { label: 'Protected setting change requested', category: 'other', priority: 40 },
  SettingChangeCancelled: { label: 'Protected setting change cancelled', category: 'other', priority: 40 },
  SettingChangeApplied: { label: 'Protected setting change applied', category: 'other', priority: 40 },
  ProtectedDelaySet: { label: 'Payout delay changed', category: 'other', priority: 40 },
  ProtectNftsSet: { label: 'Position NFT protection changed', category: 'other', priority: 40 },
  CosignRequirementSet: { label: 'Co-signing requirement changed', category: 'other', priority: 40 },
  ProtectionApplied: { label: 'Protected mode settings applied', category: 'other', priority: 40 },
  AllowlistAddRequested: { label: 'Payout address addition requested', category: 'other', priority: 40 },
  AllowlistAddCancelled: { label: 'Payout address addition cancelled', category: 'other', priority: 40 },
  AllowlistAdded: { label: 'Payout address added', category: 'other', priority: 40 },
  AllowlistRemoved: { label: 'Payout address removed', category: 'other', priority: 40 },
  SignerAddRequested: { label: 'Recovery signer invited', category: 'other', priority: 40 },
  SignerAccepted: { label: 'Recovery signer accepted', category: 'other', priority: 40 },
  SignerAddCancelled: { label: 'Recovery signer invitation cancelled', category: 'other', priority: 40 },
  SignerAdded: { label: 'Recovery signer added', category: 'other', priority: 40 },
  SignerRemoveRequested: { label: 'Recovery signer removal requested', category: 'other', priority: 40 },
  SignerRemoveCancelled: { label: 'Recovery signer removal cancelled', category: 'other', priority: 40 },
  SignerRemoved: { label: 'Recovery signer removed', category: 'other', priority: 40 },
  VaultLocked: { label: 'Vault locked', category: 'other', priority: 70 },
  // The account's own withdrawal limit and trusted addresses, by its vault.
  OwnLimitTightened: { label: 'Own withdrawal limit tightened', category: 'other', priority: 40 },
  OwnLimitLoosening: { label: 'Looser withdrawal limit asked for', category: 'other', priority: 40 },
  OwnLimitCancelled: { label: 'Withdrawal limit change cancelled', category: 'other', priority: 40 },
  TrustedAddressNamed: { label: 'Trusted address named', category: 'other', priority: 40 },
  TrustedAddressRemoved: { label: 'Trusted address removed', category: 'other', priority: 40 },
  VaultUnlocked: { label: 'Vault unlocked', category: 'other', priority: 40 },
  ReplacementProposed: { label: 'Wallet replacement proposed', category: 'other', priority: 40 },
  ReplacementApproved: { label: 'Wallet replacement approved', category: 'other', priority: 40 },
  ReplacementScheduled: { label: 'Wallet replacement scheduled', category: 'other', priority: 40 },
  ReplacementCancelled: { label: 'Wallet replacement cancelled', category: 'other', priority: 40 },
  ReplacementDelaySet: { label: 'Wallet replacement wait changed', category: 'other', priority: 40 },
  ReplacementDelayRequested: { label: 'Shorter wallet replacement wait requested', category: 'other', priority: 40 },
  ReplacementDelayLoweringDropped: { label: 'Shorter wallet replacement wait withdrawn', category: 'other', priority: 40 },
  PrimaryReplaced: { label: 'Wallet replaced', category: 'other', priority: 70 },
  // The events a protected account's own vault emits (read by the indexer by
  // topic, emitter-checked). A recovery claim or completed recovery is high so
  // it represents its transaction.
  AccountRecovered: { label: 'Account recovered by its recovery address', category: 'other', priority: 70 },
  DestinationVerified: { label: 'Payout address confirmed', category: 'other', priority: 40 },
  PositionMoveRequested: { label: 'Move of positions to another account requested', category: 'other', priority: 60 },
  PositionMoveCancelled: { label: 'Move of positions cancelled', category: 'other', priority: 40 },
  PositionMoveDropped: { label: 'Move of positions dropped', category: 'other', priority: 40 },
  ProtectionEnabled: { label: 'Account protection turned on', category: 'other', priority: 40 },
  ProtectionDisabled: { label: 'Account protection turned off', category: 'other', priority: 40 },
  ProtectionRoleChanged: { label: 'Account manager or recovery address changed', category: 'other', priority: 40 },
  ProtectionSettingRequested: { label: 'Account protection setting change requested', category: 'other', priority: 40 },
  ProtectionSettingCancelled: { label: 'Account protection setting change cancelled', category: 'other', priority: 40 },
  ProtectionSettingApplied: { label: 'Account protection setting change applied', category: 'other', priority: 40 },
  RecoveryAddressRequested: { label: 'Recovery address change requested', category: 'other', priority: 40 },
  RecoveryAddressCancelled: { label: 'Recovery address change cancelled', category: 'other', priority: 40 },
  RecoveryAddressDropped: { label: 'Recovery address change dropped', category: 'other', priority: 40 },
  RecoveryAddressSet: { label: 'Recovery address set', category: 'other', priority: 40 },
  RecoveryAddressCleared: { label: 'Recovery address removed', category: 'other', priority: 40 },
  RecoveryClaimRequested: { label: 'Recovery claim started', category: 'other', priority: 70 },
  RecoveryClaimEnded: { label: 'Recovery claim ended', category: 'other', priority: 40 },
  RecoveryClaimSettingRequested: { label: 'Recovery claim setting change requested', category: 'other', priority: 40 },
  RecoveryClaimSettingCancelled: { label: 'Recovery claim setting change cancelled', category: 'other', priority: 40 },
  RecoveryClaimSettingChanged: { label: 'Recovery claim setting changed', category: 'other', priority: 40 },
  SignerChangeCancelled: { label: 'Signer change cancelled', category: 'other', priority: 40 },
  AutoOptInOnNewLoanChanged: { label: 'Automatic refinance setting for new loans updated', category: 'other', priority: 40 },
  DefaultAutoRefinanceCapsChanged: { label: 'Default automatic refinance limits updated', category: 'other', priority: 40 },
  KeeperAccessUpdated: { label: 'Keeper access setting updated', category: 'other', priority: 40 },
  KeeperActionsUpdated: { label: 'Keeper permissions updated', category: 'other', priority: 40 },
  KeeperRevoked: { label: 'Keeper removed', category: 'other', priority: 40 },
  VPFIDiscountConsentChanged: { label: 'VPFI fee discount setting updated', category: 'other', priority: 40 },
  NotificationFeeConsentSet: { label: 'Paid notification billing consent updated', category: 'other', priority: 40 },
  LenderIntentSet: { label: 'Standing lending intent set', category: 'offer', priority: 50 },
  LenderIntentCancelled: { label: 'Standing lending intent cancelled', category: 'offer', priority: 50 },
  // #4537 — a basket Auto-lend slot: two or three accepted collateral assets
  // in place of one. Never shown as a pair.
  BasketSlotSet: { label: 'Basket Auto-lend slot set', category: 'offer', priority: 50 },
  BasketSlotCancelled: { label: 'Basket Auto-lend slot cancelled', category: 'offer', priority: 50 },
  LenderIntentPrioritySet: { label: 'Priority routing setting updated', category: 'offer', priority: 30 },
  LendingBalanceAdded: { label: 'Added to Auto-lend balance', category: 'offer', priority: 50 },
  LendingBalanceSet: { label: 'Auto-lend balance updated', category: 'offer', priority: 50 },
  // Above VaultWithdrawRequested and PayoutQueued, which the same step emits:
  // this event names where the money came from and what became of it.
  LendingBalanceWithdrawn: { label: 'Withdrawn from Auto-lend balance', category: 'offer', priority: 61 },
  SlotLedgerSet: { label: 'Amount an Auto-lend slot has lent updated', category: 'offer', priority: 50 },
  LendingBalanceWaitingSince: { label: 'Auto-lend balance waiting time updated', category: 'offer', priority: 50 },
  SlotFillWaitingSince: { label: 'Auto-lend slot lent, with how long its money waited', category: 'offer', priority: 50 },
  PerkPurchased: { label: 'Perk bought with VPFI', category: 'other', priority: 60 },
  PerkCreditConsumed: { label: 'Perk credit used', category: 'other', priority: 12 },
  RewardEntryHorizonStamped: { label: 'Reward claim window started', category: 'other', priority: 30 },
  RewardEntryExpiryArmed: { label: 'Reward entered its final notice period', category: 'other', priority: 40 },
  RewardEntryExpiryBegun: { label: 'Unclaimed reward returning to the rewards programme', category: 'other', priority: 44 },
  RewardEntryExpired: { label: 'Unclaimed reward returned to the rewards programme', category: 'other', priority: 46 },
  // Also emitted for a share set apart for a flagged wallet (its venue is the
  // held balance), beside RewardSanctionsHeldApart: below it, so the row says
  // the reward was set aside, never that it was delivered (#2708 r1).
  StagingDelivered: { label: 'Rewards settled for a day', category: 'other', priority: 45 },
  RewardSanctionsHeldApart: { label: 'Rewards set aside while this wallet is flagged', category: 'other', priority: 50 },
  RewardSanctionsHeldReleased: { label: 'Set-aside rewards ready to claim', category: 'other', priority: 55 },
  StagingClaimantForfeited: { label: 'Rewards forfeited while this wallet is flagged', category: 'other', priority: 50 },
  // Emitted inside the transfer or close that caused it: low, so that action
  // represents the row (#2708 r2).
  RewardEntryRepointRefused: { label: 'Reward entry kept with its earner after a position transfer', category: 'other', priority: 12 },
  RewardEntrySplitAtTransfer: { label: 'Reward entry split at a position transfer', category: 'other', priority: 12 },
  // #3562 — emitted inside the accept, sale or transfer that gave the lender
  // position a holder: low, so that action represents the row.
  LenderEntryStamped: { label: "Lender's discount recorded on taking the position", category: 'other', priority: 12 },
  // Low-priority book-keeping — never represents a transaction alone.
  Transfer: { label: 'Transfer', category: 'other', priority: 5 },
  Approval: { label: 'Approval', category: 'other', priority: 5 },
};

/**
 * #2703 — whether one feed event belongs on a wallet's Activity page: it
 * concerns one of the wallet's loans, or the wallet is one of its
 * participants by the shared rule (`@vaipakam/lib/activityParticipants`:
 * its actor, the one the indexer files the row under, and the further
 * parties the rule lists). Never because the address appears somewhere in
 * the args: that admitted role grants, treasury settings and approved
 * operators, under names nobody had written. `me` is lower-case.
 */
export function isWalletActivity(
  ev: IndexedActivityEvent,
  me: string,
  myLoanIds: ReadonlySet<number>,
): boolean {
  if (ev.loanId !== null && myLoanIds.has(ev.loanId)) return true;
  // The indexer sends args it could not parse as the raw string; such a row
  // names no participant the rule can read.
  const args = typeof ev.args === 'object' && ev.args !== null ? ev.args : {};
  return activityParticipants(ev.kind, args).includes(me);
}

/**
 * Fallback humanizer for a kind absent from ACTIVITY_LABELS — splits
 * camelCase AND keeps ALL-CAPS acronyms (NFT, LTV, VPFI) intact, which
 * the old `([a-z])([A-Z])` + `toLowerCase()` mangled to "Nftminted".
 */
export function humanizeKind(kind: string): string {
  if (!kind) return 'Protocol event';
  const withSpaces = kind
    // boundary between a lowerc/digit and an uppercase: fooBar → foo Bar
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    // boundary between an acronym run and a following Word: NFTMinted → NFT Minted
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .trim();
  // Capitalize the first word; leave the rest as-is so acronyms stay
  // upper ("NFT Minted", not "Nft minted").
  return withSpaces.charAt(0).toUpperCase() + withSpaces.slice(1);
}

/** The readable label for an event kind (mapped or humanized). */
export function labelForKind(kind: string): string {
  return ACTIVITY_LABELS[kind]?.label ?? humanizeKind(kind);
}

/**
 * #2658 (#2702 r2) — a status edge INTO an end state is itself the loan's
 * lifecycle outcome. `LoanStatusChanged` is generic as a kind ("Loan status
 * updated"), but its `to` says what happened, and some transactions carry no
 * other event that does: the last daily rental deduction moves the loan to
 * Repaid and emits only the deduction beside the edge. So the edge is named by
 * its destination, at a priority above the routine steps that can cause it
 * (a deduction, an interest settlement, a retry) and below every event that
 * names an outcome itself (a repayment, a default, a claim, a failed sale),
 * which keep their rows. An edge back to Active (a cure) has its own event
 * and keeps the generic name. Keyed by the LibVaipakam.LoanStatus member name.
 */
export const STATUS_EDGE_LABELS: Record<string, ActivityLabel> = {
  Repaid: { label: 'Loan repaid', category: 'loan-repay', priority: 72 },
  Defaulted: { label: 'Loan defaulted', category: 'loan-default', priority: 72 },
  Settled: { label: 'Loan settled', category: 'loan-close', priority: 72 },
  FallbackPending: { label: 'Settlement pending after a failed sale', category: 'loan-default', priority: 72 },
  InternalMatched: { label: 'Loan closed by internal matching', category: 'loan-close', priority: 72 },
};

/**
 * #5003 — what a withdrawal of the Auto-lend balance did with the amount, where
 * it was not paid at once: it waits as a queued payout, or it stayed in the
 * account's own vault. Keyed by the LendingBalanceFacet.LendingWithdrawal
 * member name. A payment (and an outcome this app has no name for) keeps the
 * kind's own label, which says only that the amount left the balance.
 */
export const LENDING_WITHDRAWAL_LABELS: Record<string, ActivityLabel> = {
  Queued: { label: 'Withdrawn from Auto-lend balance, payout queued', category: 'offer', priority: 61 },
  KeptInVault: { label: 'Withdrawn from Auto-lend balance, kept in vault', category: 'offer', priority: 61 },
};

/** LendingBalanceFacet.LendingWithdrawal, by code. */
const LENDING_WITHDRAWAL = ['Paid', 'Queued', 'KeptInVault'];
export interface LabelSource {
  catalog: 'labels' | 'statusEdgeLabels' | 'lendingWithdrawalLabels' | 'vaultMoveLabels';
  key: string;
}

/** An enum argument's code, stored as a number or a numeric string; else NaN. */
function enumArg(ev: IndexedActivityEvent, name: string): number {
  const raw = (ev.args as Record<string, unknown> | null | undefined)?.[name];
  return typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
}

/** The end state a `LoanStatusChanged` moved the loan into, by member name,
 *  when it is one {@link STATUS_EDGE_LABELS} names; otherwise null. */
function statusEdgeOf(ev: IndexedActivityEvent): string | null {
  if (ev.kind !== 'LoanStatusChanged') return null;
  const code = enumArg(ev, 'to');
  const name = Object.keys(LoanStatus).find((k) => LoanStatus[k as keyof typeof LoanStatus] === code);
  return name !== undefined && Object.hasOwn(STATUS_EDGE_LABELS, name) ? name : null;
}

/** Labels for a `VaultOutflow` that is not a move out of the vault. Priority
 *  and category are those of the event's own entry: only the words differ. */
export const VAULT_MOVE_LABELS: Record<string, ActivityLabel> = {
  inside: { ...ACTIVITY_LABELS.VaultOutflow, label: 'Released inside your vault' },
  unknown: { ...ACTIVITY_LABELS.VaultOutflow, label: 'Vault movement' },
};

/** Which of {@link VAULT_MOVE_LABELS} names a vault movement, or null when the
 *  event is another kind or the money did leave the vault. The event's name
 *  alone does not say: `VaultOutflow` also records a release to the vault
 *  itself, so its `to` is compared with its `vault`. */
function vaultMoveOf(ev: IndexedActivityEvent): string | null {
  if (ev.kind !== 'VaultOutflow') return null;
  const { vault, to } = (typeof ev.args === 'object' && ev.args !== null ? ev.args : {}) as Record<string, unknown>;
  if (typeof vault !== 'string' || typeof to !== 'string' || vault === '' || to === '') return 'unknown';
  return vault.toLowerCase() === to.toLowerCase() ? 'inside' : null;
}

/** The label entry and catalog key one event is named by. */
function labelOf(ev: IndexedActivityEvent): { meta: ActivityLabel | undefined; source: LabelSource } {
  const edge = statusEdgeOf(ev);
  if (edge !== null) {
    return { meta: STATUS_EDGE_LABELS[edge], source: { catalog: 'statusEdgeLabels', key: edge } };
  }
  if (ev.kind === 'LendingBalanceWithdrawn') {
    const outcome = LENDING_WITHDRAWAL[enumArg(ev, 'outcome')];
    if (outcome !== undefined && Object.hasOwn(LENDING_WITHDRAWAL_LABELS, outcome)) {
      return {
        meta: LENDING_WITHDRAWAL_LABELS[outcome],
        source: { catalog: 'lendingWithdrawalLabels', key: outcome },
      };
    }
  }
  const move = vaultMoveOf(ev);
  if (move !== null) {
    return { meta: VAULT_MOVE_LABELS[move], source: { catalog: 'vaultMoveLabels', key: move } };
  }
  return {
    meta: Object.hasOwn(ACTIVITY_LABELS, ev.kind) ? ACTIVITY_LABELS[ev.kind] : undefined,
    source: { catalog: 'labels', key: ev.kind },
  };
}

/** One coalesced feed row — a single transaction's representative
 *  event plus how many sub-events it stood in for. */
export interface ActivityRowView {
  /** Stable key (representative event's tx + logIndex). */
  key: string;
  event: IndexedActivityEvent;
  label: string;
  /** Where {@link label}'s translation lives. */
  labelSource: LabelSource;
  category: ActivityCategory;
  /** Extra events in the same transaction that this row subsumes. */
  hiddenCount: number;
  /** The representative plus every event of the same transaction that names
   *  its loan or offer — the action's own legs, which {@link rowValue} reads
   *  (#2383 r1). A neighbouring loan or offer in a multicall is not one. */
  related: IndexedActivityEvent[];
}

const DEFAULT_PRIORITY = 20;

function priorityOf(ev: IndexedActivityEvent): number {
  return labelOf(ev).meta?.priority ?? DEFAULT_PRIORITY;
}

/**
 * Collapse events sharing one transaction into a single representative
 * row. Input order is preserved for the OUTPUT (rows sorted by the
 * representative event, newest first) and the representative is the
 * highest-priority event in the group (ties broken by lowest logIndex —
 * the earliest emitted). Events with no txHash each stand alone.
 */
export function coalesceByTx(events: IndexedActivityEvent[]): ActivityRowView[] {
  const groups = new Map<string, IndexedActivityEvent[]>();
  for (const ev of events) {
    // Fall back to a per-event key when txHash is missing so such
    // events are never merged together.
    const key = ev.txHash ? ev.txHash : `${ev.blockNumber}:${ev.logIndex}:${ev.kind}`;
    const bucket = groups.get(key);
    if (bucket) bucket.push(ev);
    else groups.set(key, [ev]);
  }

  const rows: ActivityRowView[] = [];
  for (const bucket of groups.values()) {
    let rep = bucket[0];
    for (const ev of bucket) {
      const better =
        priorityOf(ev) > priorityOf(rep) ||
        (priorityOf(ev) === priorityOf(rep) && ev.logIndex < rep.logIndex);
      if (better) rep = ev;
    }
    const { meta, source } = labelOf(rep);
    rows.push({
      key: `${rep.txHash || rep.blockNumber}-${rep.logIndex}`,
      event: rep,
      label: meta?.label ?? humanizeKind(rep.kind),
      labelSource: source,
      category: meta?.category ?? 'other',
      hiddenCount: bucket.length - 1,
      related: bucket.filter(
        (ev) =>
          ev === rep ||
          (rep.loanId !== null && ev.loanId === rep.loanId) ||
          (rep.offerId !== null && ev.offerId === rep.offerId),
      ),
    });
  }

  // Newest first: higher block, then higher logIndex.
  rows.sort(
    (a, b) =>
      b.event.blockNumber - a.event.blockNumber ||
      b.event.logIndex - a.event.logIndex,
  );
  return rows;
}

/** One thing a row moved or offered, from the indexer's normalized fields. */
export type ValueLeg =
  | { kind: 'token'; asset: string; amount: bigint; amountMax: bigint | null }
  | { kind: 'nft'; asset: string; tokenId: string; erc1155: boolean; quantity: bigint | null };

const DIGITS = /^\d+$/;

/**
 * #2383 — the value one event carries, from the fields the INDEXER normalized.
 * Nothing is reconstructed from `args` (#2378 tried and was withdrawn): an
 * event without a value, or with one the indexer could not establish, has none.
 */
export function valueLeg(ev: IndexedActivityEvent): ValueLeg | null {
  const asset = ev.asset ?? null;
  if (!asset) return null;
  if (ev.assetType === 0 && ev.amount != null && DIGITS.test(ev.amount)) {
    const amountMax = ev.amountMax != null && DIGITS.test(ev.amountMax) ? BigInt(ev.amountMax) : null;
    return { kind: 'token', asset, amount: BigInt(ev.amount), amountMax };
  }
  if ((ev.assetType === 1 || ev.assetType === 2) && ev.tokenId != null) {
    const erc1155 = ev.assetType === 2;
    const quantity =
      erc1155 && ev.quantity != null && DIGITS.test(ev.quantity) && BigInt(ev.quantity) > 0n
        ? BigInt(ev.quantity)
        : null;
    return { kind: 'nft', asset, tokenId: ev.tokenId, erc1155, quantity };
  }
  return null;
}

/**
 * Which value an event states, so that one transaction's companions are not
 * counted twice: an offer's create/cancel pair (and an amendment) states the
 * offer's terms once; a loan start, its details companion and the accept or
 * match that made it state one fill. Every claim lane is its own value — a
 * borrower claim can pay residual collateral AND a frozen principal surplus,
 * in different assets, in one transaction (#2383 r1).
 */
const VALUE_GROUP: Record<string, string> = {
  OfferCreated: 'offer',
  OfferCreatedDetails: 'offer',
  BasketLegsOffered: 'offer',
  OfferCanceled: 'offer',
  OfferCanceledDetails: 'offer',
  OfferModified: 'offer',
  LoanInitiated: 'fill',
  LoanInitiatedDetails: 'fill',
  BasketLegsOpened: 'fill',
  OfferAccepted: 'fill',
  OfferMatched: 'fill',
  LenderFundsClaimed: 'lender-claim',
  BorrowerFundsClaimed: 'borrower-claim',
  BorrowerSurplusClaimed: 'borrower-surplus',
  CollateralAdded: 'collateral-added',
  BasketCollateralAdded: 'collateral-added',
  BasketCollateralWithdrawn: 'collateral-withdrawn',
  CollateralSaleProceedsSplit: 'sale-proceeds',
};

/** Everything a row can say about value. */
export interface RowValue {
  /** Each distinct value the transaction moved for the row's loan or offer. */
  legs: ValueLeg[];
  /** The same action moved or offered something the indexer did not state
   *  (a value it could not establish, or a row recorded before values
   *  were). */
  unstated: boolean;
  /** A lender claim also pays out any funds held for the lender from earlier
   *  top-ups, and its event names only the claim's own amount. */
  mayIncludeHeldForLender: boolean;
}

/**
 * #2383 r1 — the row's value across EVERY event of its action, not only the
 * representative's: a claim that paid two assets states both, and an amount
 * the indexer could not state is said to exist rather than dropped.
 */
export function rowValue(row: Pick<ActivityRowView, 'related'>): RowValue {
  const byGroup = new Map<string, ValueLeg | null>();
  const ordered = [...row.related].sort((a, b) => a.logIndex - b.logIndex);
  let mayIncludeHeldForLender = false;
  for (const ev of ordered) {
    const group = VALUE_GROUP[ev.kind];
    if (!group) continue;
    if (ev.kind === 'LenderFundsClaimed') mayIncludeHeldForLender = true;
    if (byGroup.get(group)) continue; // already established by a companion
    byGroup.set(group, valueLeg(ev));
  }
  const legs = [...byGroup.values()].filter((l): l is ValueLeg => l !== null);
  return { legs, unstated: legs.length < byGroup.size, mayIncludeHeldForLender };
}

/** One party's part of a collateral sale's proceeds, as the viewer's own. */
export interface SaleShare {
  role: 'lender' | 'borrower';
  leg: Extract<ValueLeg, { kind: 'token' }>;
  /** Held for the party's claim rather than paid to their wallet. Since
   *  #3629 every part is: no sale pays a wallet. */
  held: boolean;
}

/**
 * #2876 — the viewer's own part of a collateral sale's proceeds. The split
 * event names each party and the amount owed to them, both held for that
 * party's claim (#3629: no sale pays a wallet), so this reads those named
 * fields of that one event and nothing else. A part is stated only when the indexer
 * established the proceeds as an ERC-20 amount (`assetType` 0 on the same
 * event), so an amount is never shown in units the row could not name. A zero
 * part is not a share.
 */
export function saleProceedsShares(
  row: Pick<ActivityRowView, 'related'>,
  me: string | undefined,
): SaleShare[] {
  if (!me) return [];
  const self = me.toLowerCase();
  const out: SaleShare[] = [];
  for (const ev of row.related) {
    if (ev.kind !== 'CollateralSaleProceedsSplit' || ev.assetType !== 0 || !ev.asset) continue;
    if (typeof ev.args !== 'object' || ev.args === null) continue;
    const a = ev.args;
    const asset = ev.asset;
    const part = (who: unknown, amount: unknown, role: SaleShare['role'], held: boolean) => {
      if (typeof who !== 'string' || who.toLowerCase() !== self) return;
      if (typeof amount !== 'string' || !DIGITS.test(amount) || BigInt(amount) === 0n) return;
      out.push({ role, leg: { kind: 'token', asset, amount: BigInt(amount), amountMax: null }, held });
    };
    part(a.lender, a.lenderAmount, 'lender', true);
    part(a.borrower, a.borrowerAmount, 'borrower', true);
  }
  return out;
}

/** The other wallet's vault a basket collateral move went into or came from. */
export interface OtherVault {
  move: 'added' | 'withdrawn';
  owner: string;
}

/**
 * #4537 — a basket loan's collateral normally sits in its holder's own vault,
 * and then the row needs no more words. When the events name another wallet's
 * vault as the one that received the asset, or held it, the row says whose.
 */
export function otherVaults(row: Pick<ActivityRowView, 'related'>): OtherVault[] {
  const out: OtherVault[] = [];
  for (const ev of row.related) {
    const move = ev.kind === 'BasketCollateralAdded' ? 'added' : ev.kind === 'BasketCollateralWithdrawn' ? 'withdrawn' : null;
    if (move === null || typeof ev.args !== 'object' || ev.args === null) continue;
    const { borrower, vaultOwner } = ev.args as Record<string, unknown>;
    if (typeof borrower !== 'string' || typeof vaultOwner !== 'string') continue;
    if (borrower.toLowerCase() === vaultOwner.toLowerCase()) continue;
    if (!out.some((o) => o.move === move && o.owner === vaultOwner)) out.push({ move, owner: vaultOwner });
  }
  return out;
}

/** What is known about an ERC-20 leg's token while it renders. */
export type LegMeta =
  | { status: 'ready'; decimals: number; symbol: string }
  | { status: 'loading' }
  | { status: 'unreadable' };

/** The locale's words for the states a leg can be in. */
export interface LegLabels {
  loading: (token: string) => string;
  unreadable: (amount: string, token: string) => string;
  quantityUnknown: string;
}

/**
 * One leg as text. A token always carries its contract's short address beside
 * the symbol — a symbol is whatever the token says it is, and two contracts can
 * both call themselves "USDC". Until the token's details load, or when they
 * cannot be read, the leg SAYS so: a known amount is never silently dropped,
 * and base units are never shown as if they were a token amount.
 */
export function legText(leg: ValueLeg, meta: LegMeta, labels: LegLabels): string {
  const token = shortAddress(leg.asset);
  if (leg.kind === 'nft') {
    const nft = `NFT ${token} #${leg.tokenId}`;
    if (!leg.erc1155) return nft;
    return leg.quantity !== null ? `${leg.quantity} × ${nft}` : `${nft} (${labels.quantityUnknown})`;
  }
  const range = leg.amountMax !== null && leg.amountMax > leg.amount;
  if (meta.status === 'loading') return labels.loading(token);
  if (meta.status === 'unreadable') {
    const raw = range ? `${leg.amount}–${leg.amountMax}` : `${leg.amount}`;
    return labels.unreadable(raw, token);
  }
  const n = (v: bigint) => formatTokenAmount(v, meta.decimals);
  const amount = range ? `${n(leg.amount)}–${n(leg.amountMax as bigint)}` : n(leg.amount);
  return `${amount} ${meta.symbol} (${token})`;
}
