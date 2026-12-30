/**
 * #2703 — which wallets an activity row concerns: the PARTICIPANTS of one
 * decoded event, by an explicit rule.
 *
 * The connected app's Activity page reads the protocol-wide feed and keeps a
 * wallet's rows. It used to keep any row whose args contained the wallet's
 * address as text, so a row was a wallet's because the address appeared
 * somewhere in it: as a role grant, a treasury setting, an approved operator.
 * About two hundred event kinds could reach a page that way, none of them
 * labelled, and nothing said which of them were meant to. This module is the
 * rule that replaced it (owner decision 2026-10-23).
 *
 * THE RULE. An event's participants are the wallets it names as acting in it
 * or as affected by it:
 *   - its actor (`activityActor.ts`, the wallet the indexer files the row
 *     under), and
 *   - the further parties this table lists for its kind.
 * Contracts, assets, the treasury, and addresses an event merely authorizes or
 * configures (a keeper being permitted, an operator being approved) are not
 * participants. The zero address names no wallet and is dropped.
 *
 * EVERY ADDRESS IS CLASSIFIED. The test (`activityParticipants.test.ts`) walks
 * every event in the compiled Diamond ABI that carries an address and requires
 * each address input to be one of: the actor's, a listed party, a name that
 * never denotes a party (`NOT_A_PARTY`, for every event), or a name this kind
 * declares not a party (`LOCAL_NOT_A_PARTY`). An event whose addresses fit
 * none of those is either given parties here or recorded in `EXEMPT` under a
 * group whose reason says why a wallet's page does not show it. So a new event
 * naming a wallet cannot reach, or miss, the page by accident: it fails the
 * test until someone decides.
 *
 * WHAT IT DOES NOT READ. Only top-level inputs. A member of a tuple (a fee
 * leg's recipient, the matcher inside `LoanInitiatedDetails.details`) is not
 * read; each event carrying an address inside a tuple must be named in this
 * table or in `EXEMPT`, so that someone looked at it. The rows a wallet sees
 * because they concern ITS LOANS are a separate leg (the loan filter, by
 * `activityRefs.ts`) and need no party here.
 *
 * WHY IT LIVES IN THE SHARED LIBRARY. Same reason as `activityActor`: the
 * indexer files each row's actor by that rule, the app admits rows by this one
 * (the actor included), and the app's label catalog must name every kind
 * either admits. Keeping it here, as data, lets the app's test read the
 * admitted kinds instead of keeping a copy.
 *
 * Keyed by `Map`, never a plain object, so an event name that happens to be an
 * `Object.prototype` member never reads an inherited value as an entry.
 */
import { activityActor, actorAttributedKinds } from './activityActor';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** Kind → the address inputs naming a party besides the actor. */
const PARTIES: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
  // ── A loan's terms, settings and outcomes (the loan's own parties also see
  //    these through the loan filter; listing them here keeps a row on the
  //    page of a party the event names, whatever the loan list says).
  // #3744 — the side holders as the loan opens, who take the principal and
  // pay the opening charges when an offer token moved before the fill.
  ['LoanInitiated', ['lender', 'lenderHolder', 'borrowerHolder']],
  ['LoanInitiatedDetails', ['lender', 'borrower']],
  // #3808 — the borrower's limits are a borrowing's: its owner, and whoever
  // set them for that owner.
  ['AutoExtendBorrowerCapsChanged', ['owner', 'setBy']],
  // #3934 (K3): the due-date plan's term after continuing, set by the owner
  // or its manager.
  ['TermAfterContinuingSet', ['owner', 'setBy']],
  ['AutoExtendLenderCapsChanged', ['lender']],
  ['AutoRefinanceCapsChanged', ['borrower']],
  // #1558 — the borrower's single-use payoff permit on a refinance request;
  // the pull names the borrower who pays, whoever completes the refinance.
  ['RefinancePayoffPermitSet', ['signer']],
  ['RefinancePayoffPermitCleared', ['signer']],
  ['RefinancePayoffPulled', ['payer']],
  // #3669 — a leg or treasury share the token refused stays in the payer's
  // own vault under a lien until it can be delivered; the payer sees it held
  // and released.
  ['SettlementLegParked', ['payer']],
  // #3760 — lender cash-out: the seller sees its sale; the advance's holder
  // and slot owner each see the advance taken, repaid, paid out and closed,
  // and the slot owner sees its own advance consent.
  ['SellNowFilled', ['seller']],
  ['AdvanceTaken', ['holder', 'slotOwner']],
  ['AdvanceRepaidByHolder', ['holder']],
  ['AdvancePaidOut', ['slotOwner']],
  ['AdvancePayoutDeferred', ['slotOwner']],
  ['AdvanceClosed', ['slotOwner']],
  ['AdvanceShortfallRaised', ['slotOwner']],
  ['AdvanceSlotSet', ['owner']],
  ['BuyingSlotSet', ['owner']],
  ['SwapInSlotSet', ['owner']],
  ['SaleInstructionSet', ['holder']],
  ['SaleInstructionCleared', ['holder']],
  ['SettlementLegReleased', ['payer']],
  // #3396 — an open-loan lender payment the token refused waits in the
  // payer's vault; the payer sees it held and released, and each lender leg.
  ['HeldLegParked', ['payer']],
  ['HeldLegReleased', ['payer']],
  ['LenderLegPaid', ['payer']],
  // A former lender's share the token refused waits in `owner`'s vault until
  // it is sent on: both see it held and released.
  ['SellerInterestParked', ['seller', 'owner']],
  ['SellerInterestParkReleased', ['seller', 'owner']],
  // A former lender's part of one asset of a basket shared out in kind.
  ['SellerSlicePaid', ['seller']],
  // The borrower side's money waiting in the lender-side vault, then paid.
  ['BorrowerShareHeldElsewhere', ['vaultOwner']],
  ['BorrowerShareReleased', ['vaultOwner', 'holder']],
  // A closing step that left a side in its recorded party's vault: that
  // party, and the holder it is owed to.
  ['PositionSideStayed', ['stored', 'holder']],
  // #4211 — the payer whose own vault balance paid or topped up.
  ['RepaymentPaidFromVault', ['payer']],
  ['CollateralAddedFromVault', ['payer']],
  // #4210 — the borrower-side holder whose vault token was sold to repay.
  ['RepaidWithVaultAsset', ['holder']],
  ['TreasuryShareParked', ['owner']],
  ['TreasuryShareReleased', ['owner']],
  ['AutoListOptOutCleared', ['clearedBy']],
  ['AutoListOptedOut', ['optedOutBy']],
  ['CollateralAdded', ['borrower']],
  // #4191 — the vault owner, the wallet that called and the consenting lender.
  ['CollateralSwapped', ['vaultOwner', 'actor', 'consentingLender']],
  ['PartialCollateralWithdrawn', ['borrower']],
  // #4537 — the same two steps on a named asset of a basket loan: the holder
  // who paid or received, and whose vault received or held the asset.
  ['BasketCollateralAdded', ['borrower', 'vaultOwner']],
  ['BasketCollateralWithdrawn', ['borrower', 'vaultOwner']],
  // `from` is the side's previous holder, `to` its current one.
  ['CollateralConsolidated', ['from', 'to']],
  ['BorrowerSurplusClaimed', ['claimant']],
  // #3629 — a payment held for an open loan's lender position: the stored
  // lender's vault holds it (custody); the holder later claims it.
  ['LenderPaymentHeld', ['custody']],
  ['HeldForLenderClaimed', ['claimant']],
  // #4736 — a side's collection run by another (VLT-036): the holder paid,
  // whoever made the allowance change, and whoever ran it.
  ['ClaimRunConsentSet', ['holder', 'by']],
  ['ClaimRunFor', ['holder', 'runner']],
  // #3334 — a grace-period sale order: who posted it and the taker it names
  // (the Diamond for an order by anyone), and who ended it.
  ['GraceSaleOrderPosted', ['poster', 'namedTaker']],
  ['GraceSaleOrderEnded', ['by']],
  // A repay-with-collateral order ended by another step, and who took it.
  ['SwapToRepayIntentEndedByStep', ['by']],
  ['LoanPreclosedDirect', ['borrower']],
  ['LoanObligationTransferred', ['originalBorrower', 'newBorrower']],
  ['LoanRefinanced', ['borrower', 'oldLender', 'newLender', 'storedOldLender']],
  ['LoanSaleCompleted', ['originalLender', 'newLender']],
  ['LoanSold', ['originalLender', 'newLender']],
  // What the buyer of a lender position paid, and how it was divided.
  ['LenderSalePaymentDivided', ['seller', 'buyer']],
  ['OffsetOfferCreated', ['borrower']],
  ['TakeoverOfferPosted', ['creator']],
  ['OffsetCompleted', ['borrower']],
  ['LoanFallbackPending', ['lender']],
  ['LoanCuredFromFallback', ['borrower']],
  ['HFLiquidationTriggered', ['liquidator']],
  ['LoanPartiallyLiquidated', ['liquidator']],
  // #4537 — a basket loan's sale (a close-out, or a periodic-interest sale
  // that keeps the loan open): the keeper paid the one reward, and the
  // borrower position holder the borrower's extra is held for.
  ['BasketSaleSettled', ['keeper', 'holder']],
  ['BasketLegReturned', ['to']],
  // #4537 part C2 — who ran the basket liquidation or default (paid the reward).
  ['BasketLiquidated', ['liquidator']],
  ['BasketDefaulted', ['caller']],
  // #4537 C2b — who ran the basket reduce (paid the reward).
  ['BasketReduced', ['liquidator']],
  // A part of the collateral was sold and the loan goes on: the keeper paid.
  ['PartSaleSettled', ['keeper']],
  // #4537 C3b — the borrower position holder who ran their own swap-to-repay
  // on a basket loan (full or partial).
  ['BasketRepaySettled', ['holder']],
  // #4537 part B — a basket leg moved from the stored borrower's vault to
  // the borrower position holder's (following the position, or released to
  // it after the close).
  ['BasketLegMoved', ['from', 'to']],
  // #4537 C4 — the lender position holder whose vault received a lender
  // slice of a basket closed out in kind.
  ['BasketSliceHandedOver', ['to']],
  // #4537 C4 r2 — the flagged borrower position holder a rest is held for,
  // and the holder whose own claim released it.
  ['BasketRestHeld', ['holder']],
  ['BasketRestReleased', ['to']],
  // #4973 — who sent another wallet's signed step and paid its network fee.
  ['SafetyStepRun', ['submitter']],
  // The same for a signed co-signature or cancel of a waiting payout, which
  // also concerns the account whose payout it is.
  ['SafetyPayoutStepRun', ['account', 'submitter']],
  // Who paid the platform for a loan's collateral, in whichever sale.
  ['BuyerPaymentReceived', ['payer']],
  // `recipient` receives the seized collateral, at the liquidator's choice.
  ['LiquidationDiscounted', ['liquidator', 'recipient']],
  ['NotificationFeeBilled', ['payer']],
  // #3649 — an extension's added initiation fee, paid from the vault of the
  // borrower-position holder (`payer`).
  ['ExtensionFeeCharged', ['payer']],
  // The lender-position holder whose own discount lowered the interest fee.
  ['LenderInterestFeeLowered', ['holder']],
  // A rental's lender and its renter (`user`).
  ['VaultRentalUpdated', ['lender', 'user']],
  // The limit-order fill's taker sent the fill the lot left in.
  ['SwapToRepayIntentLotPulled', ['taker']],
  // #3681 — a loan's standing instructions and reserves. A run is filed
  // under the reserve's holder; whoever submitted it (the holder or a
  // keeper) is a party, as is whoever set or cleared the instructions for
  // the position holder they name.
  ['InterestPaidFromReserve', ['caller']],
  ['PartialRepaid', ['payer']],
  ['DueRepaymentRun', ['caller']],
  ['CollateralTopUpRun', ['caller']],
  ['BasketLegTopUpRun', ['caller']],
  ['StandingInstructionSkipped', ['caller']],
  ['StandingInstructionsSet', ['owner', 'setBy']],
  // #4537 A4 — the borrowing's owner and whoever named the reserve leg.
  ['ReserveLegSet', ['owner', 'by']],
  // #3808 — a borrowing (one owner's loans sharing reserves and standing
  // instructions): its owner when it opens, and whoever queued, withdrew or
  // made a change to its membership. The loans each event names also reach
  // their parties through the loan filter.
  ['BorrowingOpened', ['owner']],
  ['BorrowingGatherQueued', ['setBy']],
  ['BorrowingGatherCancelled', ['by']],
  ['BorrowingLoanSeparated', ['by']],
  ['StandingInstructionsCleared', ['owner', 'by']],
  // #4534 — a borrowing's shared top-up: whoever set, queued or cleared it
  // for the owner it names, and each move's owner and the wallet that
  // submitted it (a keeper or the owner). The two loans a move names reach
  // their parties through the loan filter (the loan the collateral left).
  ['SharedTopUpSet', ['owner', 'setBy']],
  ['SharedTopUpChangeQueued', ['owner', 'setBy']],
  ['SharedTopUpCleared', ['owner', 'by']],
  // A move is filed under its owner (the actor); the submitter is a party.
  ['SharedTopUpMoved', ['caller']],
  // #4534 step 3b — a refill, or one that did not run, is filed under the
  // owner whose reserve it is (the actor); whoever sent the walk is a party.
  // `ReserveRefillRuleSet` and `RefillRuleEndedByPlatform` name no one but
  // the owner.
  ['ReserveRefillRun', ['caller']],
  ['ReserveRefillSkipped', ['caller']],
  // #4132 — a rate auction: the borrower who opens it, each lender who bids,
  // the lender of each loan its settle opens, and the owner whose own vault
  // money is held for it or released (a borrower's collateral, a bid's
  // amount). The loans it opens reach their parties through the loan filter.
  ['RateAuctionOpened', ['borrower']],
  ['AuctionBidPlaced', ['bidder']],
  ['RateAuctionLoanOpened', ['bidder']],
  ['AuctionFundsHeld', ['owner']],
  ['AuctionFundsReleased', ['owner']],
  // #3752 — the exit instruction ("sell and repay before liquidation"):
  // whoever set, queued or cleared it for the holder it names, and a run's
  // holder and the wallet that submitted it.
  ['ExitInstructionSet', ['owner', 'setBy']],
  ['ExitInstructionChangeQueued', ['owner', 'setBy']],
  ['ExitInstructionCleared', ['owner', 'by']],
  // #3808 — a waiting exit change: recorded as live once due by the next run
  // or setting, or cancelled by a lock or replacement of the owner's
  // protected vault (by = the Diamond, so only the owner is a party).
  ['ExitInstructionChangeApplied', ['owner']],
  ['ExitInstructionChangeCancelled', ['owner']],
  // A waiting raise of a borrowing's renewal limits (protected delay): who
  // queued it for the owner, then the owner alone when it applies or a lock
  // cancels it (by = the Diamond). The limits tuple's setter is the same
  // wallet as setBy (or a manager already named on the borrowing's rows).
  ['AutoExtendBorrowerCapsChangeQueued', ['owner', 'setBy']],
  ['AutoExtendBorrowerCapsChangeApplied', ['owner']],
  ['AutoExtendBorrowerCapsChangeCancelled', ['owner']],
  ['ExitInstructionRun', ['holder', 'caller']],
  ['ExitReductionRun', ['holder', 'caller']],
  // #4537 C3c — the exit instruction's run on a basket loan: the holder it
  // ran for and whoever ran it (who receives nothing).
  ['BasketExitRun', ['holder', 'caller']],
  // The wallet that paid an extension's fee for the added term.
  ['ExtensionFeeCharged', ['payer']],
  // Settled with the reserve's repayment legs, in the holder's name.
  ['RepaymentLegsFromReserve', ['holder']],
  // #3682 / #3722 — a fee share settled for a loan: the integrator that
  // brought it, and the invited wallet and its inviter.
  ['IntegratorShareSettled', ['integrator']],
  // #4226 — the matcher's slice of a loan's opening fee.
  ['MatcherSliceSettled', ['matcher']],
  ['ReferralShareSettled', ['newUser', 'inviter']],
  // The new wallet's own one-time binding to the wallet that invited it.
  ['InviterBound', ['newUser', 'inviter']],
  // A keeper permitted on a position by its owner.
  ['LoanKeeperEnabled', ['owner']],
  ['OfferKeeperEnabled', ['owner']],
  // #3246 — a protected account's balance moved to its recovery address:
  // the account, the recovery address and whoever submitted it.
  ['AccountClawedBack', ['account', 'recovery', 'by']],
  ['RecoveredBalanceSwept', ['account', 'recovery', 'by']],
  ['RecoveryAssetUnread', ['account']],
  // ── Offers and their sale routes.
  ['OfferCreatedDetails', ['creator']],
  ['OfferCanceledDetails', ['creator']],
  // #3744 — an open offer's rights follow its position token, so the wallet
  // that cancelled or edited it (`by`: the token's holder, or anyone clearing
  // an expired or dead offer) is a party beside the creator (the actor). The
  // escrow returned to the token's holder, the holder collecting a held
  // refund, and the holder's Full-tariff consent each name that holder.
  ['OfferCanceled', ['by']],
  // An offer marked closed while the platform is paused.
  ['OfferClosedInPause', ['holder', 'by']],
  ['OfferModified', ['by']],
  ['OfferEscrowReturned', ['holder']],
  ['OfferRefundHeld', ['holder']],
  ['OfferRefundCollected', ['holder']],
  ['OfferFullTariffConsentBy', ['by']],
  // #3358 — the maker's price-move guard set, changed or cleared on their offer.
  ['OfferPriceGuardSet', ['creator']],
  ['OfferSaleProceedsCredited', ['borrower']],
  ['CollateralSaleProceedsSplit', ['lender', 'borrower']],
  ['PostParallelSaleListing', ['borrower']],
  ['ParallelSaleLockReleased', ['borrower']],
  ['PrepaySaleListingSynced', ['caller']],
  ['PrepaySaleOfferSynced', ['caller']],
  ['PrepayListingMatched', ['bidder']],
  ['SignedOfferFilled', ['signer', 'acceptor']],
  ['SignedOfferMatched', ['signer', 'matcher']],
  ['SignedOfferCancelled', ['signer']],
  ['SignedOfferNonceBurned', ['signer']],
  // #3973 — the account voided one of its own accept-terms or adoption
  // nonces, so a signature it gave can no longer be used.
  ['AcceptNonceVoided', ['account']],
  ['AdoptionNonceVoided', ['account']],
  ['SignedOfferCancelFloorRaised', ['signer']],
  // ── Lender intents.
  ['LenderIntentSet', ['owner']],
  ['LenderIntentRateTermsSet', ['owner']],
  // #3934 (K3): a slot's "lend again what comes back" setting.
  ['RelendReturnsSet', ['owner']],
  // #3811 — the owner's one lending balance per lending asset. A withdrawal
  // names who ran it (`by`): the owner, its controller, or a keeper.
  ['LendingBalanceAdded', ['owner']],
  ['LendingBalanceWithdrawn', ['owner', 'by']],
  ['LendingBalanceSet', ['owner']],
  // #3748 — flash lending on the lending balance: the lender's consent, the
  // borrowing contract's loan, and each lender's part of it.
  ['FlashConsentSet', ['lender']],
  ['FlashLoan', ['receiver']],
  ['FlashLoanSource', ['lender']],
  // A slot's own live principal on the common ledger, stated at each fill,
  // repayment and release of one of its loans.
  ['SlotLedgerSet', ['owner']],
  // #4163 — how long the owner's lending balance has waited, moved by money
  // that arrived; and the time a fill from one of the lender's slots counts
  // as having waited.
  ['LendingBalanceWaitingSince', ['owner']],
  ['SlotFillWaitingSince', ['lender']],
  ['LenderIntentPrioritySet', ['owner']],
  ['LenderIntentCancelled', ['owner']],
  // #4537 — a basket Auto-lend slot: set (terms, link and the two or three
  // assets it accepts) and cancelled.
  ['BasketSlotSet', ['owner']],
  ['BasketSlotCancelled', ['owner']],
  ['IntentCalmCheckSet', ['owner']],
  ['LenderIntentIntegratorNamed', ['owner']],
  ['IntentMatched', ['lender', 'matcher']],
  // Whoever rolled the loan sent that transaction (the owner or a keeper).
  ['IntentLoanRolled', ['roller']],
  // #3629 — held payments of an open intent loan went back behind the
  // owner's intent; the owner's capital changed, the roller sent it.
  ['HeldRecommittedToIntent', ['owner', 'roller']],
  // The solver sent the fill the credit was spent on.
  ['IntentPriorityFill', ['solver']],
  // ── The instant market (#3656).
  ['InstantBorrowed', ['borrower']],
  ['InstantSlotSet', ['owner']],
  ['InstantTakenOver', ['outgoingLender', 'incomingLender']],
  ['LoanSoldToSlot', ['seller', 'buyer']],
  // ── Collection offers (#3328).
  ['CollectionOfferCreated', ['lender']],
  ['SignedCollectionOfferFilled', ['signer', 'borrower']],
  // ── Deferred sales.
  // Whoever submitted the forced sale that failed and was deferred.
  ['ForcedSaleFallbackDeferred', ['caller']],
  // Whoever finished a loan left in the fallback state on its date (#3865);
  // the step pays the caller nothing, it is the actor.
  ['FallbackFinishedInKind', ['caller']],
  // ── A wallet's own settings and consents.
  ['AutoOptInOnNewLoanChanged', ['user']],
  ['DefaultAutoRefinanceCapsChanged', ['user']],
  ['KeeperAccessUpdated', ['user']],
  ['KeeperActionsUpdated', ['user']],
  ['KeeperRevoked', ['user']],
  ['VPFIDiscountConsentChanged', ['user']],
  ['NotificationFeeConsentSet', ['user']],
  ['TermsAccepted', ['user']],
  // #2707 — risk-access choices. RiskAccessFacet keys this state by the
  // ACCOUNT that opted in and names it `vault` (its own vocabulary: the
  // setter is `msg.sender`, the relayed setter the EIP-712 signer), so the
  // input is the wallet itself, not a vault contract. Not to be confused
  // with the `vault` of a vault-contract event, which is classified per
  // kind below.
  ['IlliquidPairConsentSet', ['vault']],
  ['MidTierPairAckSet', ['vault']],
  ['RiskStrictModeSet', ['vault']],
  ['VaultRiskTierSet', ['vault']],
  // ── Vault and position NFTs.
  ['UserVaultCreated', ['user']],
  // The depository vault and its payout queue: each row concerns the vault's
  // owner (`account`). Where a payout or a position transfer goes is the
  // owner's own choice of destination, classified below.
  ['VaultDeposited', ['account']],
  // #3205 part 2 — every movement out of a vault: the vault's owner, and the
  // recipient. A wallet recipient (the owner, an allowlisted address, a
  // liquidator, an incentive payee) is a party. A VAULT recipient (a holder
  // payout, claim custody, a matched leg) names a vault contract, which
  // matches no wallet; attributing it to that vault's owner needs a
  // vault→owner map the indexer does not keep yet (follow-up #3388).
  ['VaultOutflow', ['owner', 'to']],
  // A just-in-time allowance settled: the vault's owner. The spender is a
  // registry adapter or conduit, a contract.
  ['VaultGrantSettled', ['owner']],
  ['VaultWithdrawRequested', ['account']],
  ['UntrackedAdopted', ['account']],
  ['UntrackedDisowned', ['account']],
  ['PayoutQueued', ['account']],
  ['PayoutReleased', ['account']],
  // #3206 — the withdrawal limit let part of a queued payout go.
  ['PayoutPartlyReleased', ['account']],
  // #3206 — a payment to a wallet counted by the account's withdrawal limit,
  // and one the limit made wait (with the time it may be released).
  ['OutflowMetered', ['account']],
  // The account loosened its own limit; the date it counts from.
  ['OwnLimitNoted', ['account']],
  ['OutflowQueuedByLimit', ['account']],
  ['OutflowReleasedSourceEnded', ['account']],
  ['OutflowEscapeUncounted', ['account']],
  ['OutflowOwnAddition', ['account']],
  ['OutflowPastUnitRoom', ['account']],
  ['PayoutCancelled', ['account']],
  ['PayoutHeldInVault', ['account']],
  ['PaymentCreditedToVault', ['account']],
  ['EscapeWithdrawal', ['account']],
  // A co-signature names the signer who gave it.
  ['PayoutCosigned', ['account', 'signer']],
  // Protected account mode: the account's own settings and its lock.
  // #3379 B2 — protected mode is held by each vault. The Diamond keeps only
  // the platform's side (the applied posture, co-sign, NFT protection); the
  // vault's own events (allowlist, signers, lock, replacement) are emitted by
  // the vault, whose ABI is not in the Diamond union. Their parties are
  // classified with the vault events when the indexer reads vault logs (B4).
  ['ProtectionApplied', ['account']],
  ['SettingChangeRequested', ['account']],
  ['SettingChangeCancelled', ['account']],
  ['SettingChangeApplied', ['account']],
  ['ProtectNftsSet', ['account']],
  ['CosignRequirementSet', ['account']],
  // #3344 — the account's Ready balance: moves into and out of it, top-ups
  // from Protected, the idle period and how long an asset's Ready counts.
  ['ReadyMoved', ['account']],
  ['ReadyTopUpRequested', ['account']],
  ['ReadyTopUpCancelled', ['account']],
  ['ReadyIdlePeriodSet', ['account']],
  ['ReadyIdlePeriodChangeRequested', ['account']],
  ['ReadyIdlePeriodChangeCancelled', ['account']],
  ['ReadyUntilSet', ['account']],
  // An NFT lot whose listing had ended came back to its owner's vault.
  ['ReleasedLotReturned', ['owner']],
  ['NFTMinted', ['owner']],
  // The PositionNFT's ERC-721 events, decoded through
  // `POSITION_NFT_INDEXED_EVENTS`.
  ['Approval', ['owner']],
  ['ApprovalForAll', ['owner']],
  // The actor is the recipient (`to`); the sender gave the position up.
  ['Transfer', ['from']],
  // Proceeds owed to `recipient` held instead of paid. Shown only to the
  // recipient, under a label that names no list and no provider.
  ['SanctionedProceedsLocked', ['recipient']],
  // ── Perks and rewards (RL-6: usage rebates, never yield).
  ['PerkPurchased', ['buyer']],
  ['PerkCreditConsumed', ['user']],
  ['RewardEntryHorizonStamped', ['user']],
  ['RewardEntryExpiryArmed', ['user']],
  ['RewardEntryExpiryBegun', ['user']],
  ['RewardEntryExpired', ['user']],
  ['StagingDelivered', ['user']],
  ['StagingClaimantForfeited', ['user']],
  ['RewardSanctionsHeldApart', ['user']],
  ['RewardSanctionsHeldReleased', ['user']],
  // A position transfer that did not move a reward entry intact: the entry
  // stayed with its earner, or was split between earner and holder. Both
  // wallets' reward rights changed, so both are parties (#2708 r2). Labels
  // name the outcome only, never why.
  ['RewardEntryRepointRefused', ['earner', 'holder']],
  ['RewardEntrySplitAtTransfer', ['earner', 'holder']],
  // ── A protected account's own vault (vault-emitted; the account is the
  //    actor). A further party is a wallet that takes or loses the account or
  //    its positions; a wallet acting on the account (`by`, a signer) or an
  //    address being configured is not (LOCAL_NOT_A_PARTY).
  ['AccountRecovered', ['recovery']],
  ['RecoveryClaimRequested', ['recovery']],
  ['PrimaryReplaced', ['previousOwner', 'newOwner']],
  ['ReplacementProposed', ['nominee']],
  ['ReplacementApproved', ['nominee']],
  ['ReplacementScheduled', ['nominee']],
  ['ReplacementCancelled', ['nominee']],
  ['PositionMoveRequested', ['to']],
]);

/**
 * Input names that never denote a party, in any event: an asset or token, a
 * protocol contract, the treasury, or an address an event only authorizes.
 */
const NOT_A_PARTY: ReadonlyMap<string, string> = new Map<string, string>([
  ['asset', 'an asset'],
  ['token', 'a token'],
  ['lendingAsset', 'an asset'],
  ['collateralAsset', 'an asset'],
  ['lendAsset', 'an asset'],
  ['collAsset', 'an asset'],
  ['principalAsset', 'an asset'],
  ['payAsset', 'an asset'],
  ['paymentToken', 'a token'],
  ['nftContract', 'an NFT contract'],
  ['adapter', 'a swap or aggregator adapter contract'],
  ['adapters', 'swap adapter contracts'],
  ['executor', "the protocol's sale executor"],
  ['conduit', 'a marketplace conduit contract'],
  ['proxy', "a vault's proxy contract"],
  // NOT `vault`: the name means a vault contract in some events and, in the
  // risk-access events, the opting-in account itself (#2707). It is
  // classified per kind instead: a party there, LOCAL_NOT_A_PARTY or EXEMPT
  // elsewhere.
  ['treasury', 'the treasury'],
]);

const BY_ON_ACCOUNT = 'the wallet that acted on the account (its owner, a signer or its recovery address)';
const SIGNER = 'a signer being added to or removed from the account';
const DESTINATION = "an address on, or going on, the account's payout allowlist";
const RECOVERY_SETTING = "the account's recovery address being set, changed or cleared";

/** The vault-emitted kinds' non-party inputs (see LOCAL_NOT_A_PARTY). */
const VAULT_LOCAL_NOT_A_PARTY: ReadonlyArray<readonly [string, Readonly<Record<string, string>>]> = [
  ['AccountRecovered', { by: BY_ON_ACCOUNT }],
  ['AllowlistAddCancelled', { destination: DESTINATION, by: BY_ON_ACCOUNT }],
  ['AllowlistAddRequested', { destination: DESTINATION, by: BY_ON_ACCOUNT }],
  ['AllowlistAdded', { destination: DESTINATION }],
  ['AllowlistRemoved', { destination: DESTINATION, by: BY_ON_ACCOUNT }],
  ['DestinationVerified', { destination: DESTINATION }],
  ['OwnLimitCancelled', { by: BY_ON_ACCOUNT }],
  ['OwnLimitLoosening', { by: BY_ON_ACCOUNT }],
  ['OwnLimitTightened', { by: BY_ON_ACCOUNT }],
  ['PositionMoveCancelled', { by: BY_ON_ACCOUNT }],
  ['PositionMoveRequested', { by: BY_ON_ACCOUNT }],
  ['ProtectionEnabled', { by: BY_ON_ACCOUNT }],
  ['ProtectionRoleChanged', { oldAddr: "the account's previous manager or recovery address", newAddr: "the account's new manager or recovery address" }],
  ['ProtectionSettingCancelled', { by: BY_ON_ACCOUNT }],
  ['ProtectionSettingRequested', { by: BY_ON_ACCOUNT }],
  ['RecoveryAddressCancelled', { recovery: RECOVERY_SETTING, by: BY_ON_ACCOUNT }],
  ['RecoveryAddressCleared', { recovery: RECOVERY_SETTING, by: BY_ON_ACCOUNT }],
  ['RecoveryAddressDropped', { recovery: RECOVERY_SETTING }],
  ['RecoveryAddressRequested', { recovery: RECOVERY_SETTING, by: BY_ON_ACCOUNT }],
  ['RecoveryAddressSet', { previous: RECOVERY_SETTING, recovery: RECOVERY_SETTING }],
  ['RecoveryClaimEnded', { by: BY_ON_ACCOUNT }],
  ['RecoveryClaimSettingCancelled', { by: BY_ON_ACCOUNT }],
  ['RecoveryClaimSettingRequested', { by: BY_ON_ACCOUNT }],
  ['ReplacementApproved', { signer: BY_ON_ACCOUNT }],
  ['ReplacementCancelled', { by: BY_ON_ACCOUNT }],
  ['ReplacementProposed', { by: BY_ON_ACCOUNT }],
  ['SignerAccepted', { signer: SIGNER }],
  ['SignerAddRequested', { signer: SIGNER, by: BY_ON_ACCOUNT }],
  ['SignerAdded', { signer: SIGNER }],
  ['SignerChangeCancelled', { signer: SIGNER, by: BY_ON_ACCOUNT }],
  ['SignerRemoveRequested', { signer: SIGNER, by: BY_ON_ACCOUNT }],
  ['SignerRemoved', { signer: SIGNER }],
  ['TrustedAddressNamed', { who: DESTINATION, by: BY_ON_ACCOUNT }],
  ['TrustedAddressRemoved', { who: DESTINATION, by: BY_ON_ACCOUNT }],
  ['VaultLocked', { by: BY_ON_ACCOUNT }],
];

/** Input names that are not a party in THIS kind, with the reason. */
const LOCAL_NOT_A_PARTY: ReadonlyMap<string, Readonly<Record<string, string>>> = new Map<
  string,
  Readonly<Record<string, string>>
>([
  // The owner's declared source of an adopted asset is a statement about
  // where it came from, not a wallet acting in the row.
  ['Approval', { approved: 'the address approved for one position NFT' }],
  ['ApprovalForAll', { operator: 'the operator approved for every position NFT' }],
  // #3682 — the integrator an offer or intent names is configured, not acting.
  ['OfferModified', { integrator: 'the integrator the offer names' }],
  // #3640 — a loan's last sale: the assets sold, and the price source that
  // stopped answering.
  ['LastSaleStarted', { silentAsset: 'an asset', source: 'the price source that ended', lotAssets: 'the collateral assets on sale' }],
  ['LastSaleBought', { lotAssets: 'the collateral assets sold' }],
  ['NftSaleBought', { collection: 'an NFT contract' }],
  ['LastResortInKind', { silentAsset: 'an asset', lotAsset: 'an asset' }],
  // #4537 — a basket offer's collateral assets, stated beside OfferCreated.
  ['BasketLegsOffered', { assets: "the basket's collateral assets" }],
  // #4537 — a basket loan's collateral assets, stated beside LoanInitiated.
  ['BasketLegsOpened', { assets: "the basket's collateral assets" }],
  // #4537 — the assets a basket Auto-lend slot accepts as collateral.
  ['BasketSlotSet', { assets: 'the collateral assets the basket slot accepts' }],
  // #4537 C4 — the leg no sale route would buy, which sent the basket to its
  // in-kind close-out.
  ['BasketInKindSplit', { failedAsset: 'the collateral asset no sale route would buy' }],
  ['LenderIntentIntegratorNamed', { integrator: 'the integrator the owner named' }],
  ['RateAuctionTerms', { integrator: 'the integrator the borrower named for the auction' }],
  ['UntrackedAdopted', { declaredSource: 'the address the owner declared sent the asset' }],
  // #3808 — a waiting exit change cancelled at a lock is always cancelled by
  // the Diamond itself, never a wallet acting in the row.
  ['ExitInstructionChangeCancelled', { by: 'the Diamond, which cancels the change at a protected-vault lock' }],
  ['AutoExtendBorrowerCapsChangeCancelled', { by: 'the Diamond, which cancels the raise at a protected-vault lock' }],
  // Payout destinations are the owner's own wallet or
  // an address on the owner's allowlist: the owner's choice, not a party.
  ['VaultWithdrawRequested', { recipient: "the owner's wallet or an allowlisted address" }],
  ['PayoutQueued', { recipient: "the owner's wallet or an allowlisted address" }],
  ['PayoutReleased', { recipient: "the owner's wallet or an allowlisted address" }],
  ['PayoutPartlyReleased', { recipient: "the owner's wallet or an allowlisted address" }],
  ['PayoutCancelled', { by: 'the wallet that cancelled (the owner or one of its signers, acting on the account)' }],
  ['SettingChangeCancelled', { by: 'the wallet that cancelled (the owner or one of its signers, acting on the account)' }],
  ['ReadyTopUpCancelled', { by: 'the wallet that cancelled (the owner or one of its signers, acting on the account)' }],
  ['ReadyIdlePeriodChangeCancelled', { by: 'the wallet that cancelled (the owner or one of its signers, acting on the account)' }],
  // A keeper being permitted or refused is configured, not acting.
  ['KeeperActionsUpdated', { keeper: 'the keeper being permitted' }],
  ['KeeperRevoked', { keeper: 'the keeper being refused' }],
  ['LoanKeeperEnabled', { keeper: 'the keeper being permitted on the loan' }],
  ['OfferKeeperEnabled', { keeper: 'the keeper being permitted on the offer' }],
  ['SwapToRepayIntentForceCancelled', { source: 'the Diamond itself' }],
  // #4191 — the collateral sold and bought.
  ['CollateralSwapped', { oldAsset: 'an asset', newAsset: 'an asset' }],
  ['OutflowReleasedSourceEnded', { source: 'the ended price source, or zero for a record of the asset itself' }],
  ['BorrowerShareHeldElsewhere', { borrowerVault: "the borrower's vault contract, which the token refused" }],
  ['OwnLimitNoted', { who: "a trusted address on the account's payout list" }],
  ['PauseNotRecorded', { record: 'the pause record contract' }],
  ['PriceDayFilled', { feed: 'the price feed the answers are from', ethFeed: 'the ETH price feed they are multiplied by' }],
  ['PriceDayRestarted', { guard: 'the price guard the price was read from' }],
  ['HourlyPriceCheckpointed', { guard: 'the price guard the price was read from' }],
  // An NFT lot its token kept in an ended listing's locker. The event names
  // the vault; its way home (ReleasedLotReturned) names the owner.
  ['ReleasedLotAway', { vault: "the owner's own vault contract" }],
  ['VaultOutflow', { vault: "the owner's own vault contract; the owner is a party" }],
  ['VaultGrantSettled', {
    vault: "the owner's own vault contract; the owner is a party",
    spender: 'a registry swap adapter or marketplace conduit contract',
  }],
  ['SwapToRepayIntentLotPulled', { vault: "the borrower's vault contract; the borrower is the row's actor" }],
  // #4537 — the vault contract a basket leg was sold from; the loan's own
  // parties see the row through the loan filter, and BasketSaleSettled names
  // the holder.
  ['BasketLegSold', { vault: 'the borrower-side vault contract the leg was sold from' }],
  [
    'VaultVpfiDebited',
    { recipient: "where the VPFI went (a wallet, the treasury or a fill's taker); the row is the vault owner's" },
  ],
  // The vault-emitted events: who acted on the account, and the addresses a
  // setting names. The account (actor) is the wallet whose settings change.
  ...VAULT_LOCAL_NOT_A_PARTY,
]);

/** Why a group of events never reaches a wallet's Activity page. */
export const EXEMPT_GROUPS = {
  admin:
    'Protocol administration and configuration, set by governance or a protocol role. No position or wallet setting changes.',
  treasury:
    "Treasury and protocol-owned funds (buybacks, payroll, the reward pool, VPFI supply). The wallets named are protocol accounts or recipients of the protocol's own funds.",
  vaultBookkeeping:
    "A vault's own bookkeeping (a signing nonce retired). Nothing about the account's settings, ownership or holdings changes.",
  crossChain:
    'Accounting between deployments (reward budgets, compensation, repatriation, ingress packets). The addresses named are deployments, remitters and messengers.',
  serviceOperator:
    "A service operator's own accounting (capacity deposits, arming fees, keeper rewards, day-closure walks, the auto-pause watcher). Not a lending position's activity.",
  screening:
    "Sanctions screening evidence, and the KYC and country records the retail deploy leaves dormant. A flagged wallet is told by the app's banner, never by a feed row; the funds consequences that are the wallet's own are rows (see PARTIES).",
  rewardInternal:
    "Reward bookkeeping that restates or prepares another row's outcome: index compaction, the claim window moving on, tier caches and broadcasts, a delivery record being opened, a payout's accounting companion.",
} as const;

export type ExemptGroup = keyof typeof EXEMPT_GROUPS;

const EXEMPT: ReadonlyMap<string, ExemptGroup> = new Map<string, ExemptGroup>([
  // vaultBookkeeping (vault-emitted)
  ['NonceBurned', 'vaultBookkeeping'],
  // admin
  ...(
    [
      'AdapterImplementationUpgraded',
      'AdapterOperatorBound',
      'AdminTransferred',
      'AggregatorAdapterCreated',
      'AllowanceTargetSet',
      'BaseRewardDeploymentSet',
      // #4537 — the basket switch, naming who turned it on or off.
      'BasketsEnabledSet',
      // #4537 — the weakest leg's share of the basket limit, naming who set it.
      'BasketWeakestLegShareSet',
      // #4829 — the lowest tier a basket asset may have, naming who set it.
      'BasketLowestTierSet',
      'BuybackRemittanceReceiverSet',
      'CollateralListingExecutorUpdated',
      'CrossChainMessengerSet',
      'DiamondCut',
      'EmergencyRoleRevoked',
      'FusionLimitOrderProtocolSet',
      // #4226 — the opening fee's settings, each naming who changed it.
      'IntegratorDefaultRateSet',
      'LifMatcherFeeBpsSet',
      'ReferralPeriodSet',
      'InviterShareSet',
      'TreasuryFeeSplitSet',
      'LaunchedThroughGate',
      'MirrorRewardDeploymentSet',
      'OwnershipTransferred',
      'PancakeswapV3FactorySet',
      'Paused',
      'PeerProtocolAddressesSet',
      // An admin exempting an account from the risk-access gate.
      'ProtocolManagedVaultSet',
      // #3272 part 2 — the protocol registry the Diamond finds its price
      // guard through, recorded once at deploy.
      'ProtocolRegistrySet',
      // #3682 — the integrator register, kept by governance (a pause role
      // may suspend). The integrator's own fee share is a row (PARTIES).
      'IntegratorContractsDeclared',
      'IntegratorRemoved',
      'IntegratorRestored',
      'IntegratorSet',
      'IntegratorSuspended',
      // #4325 — a keeper stopped or released for every account by the admin
      // or the pauser. The keeper is configured, not acting; `by` is a role.
      'KeeperStopSet',
      // #3824 — the feature switches: `by` is the role that stopped or
      // started a feature for everyone.
      'AggregatorAdaptersPausedSet',
      'AutoExtendEnabledSet',
      'AutoRefinanceEnabledSet',
      'KeepersPausedSet',
      'PeerLtvReadsPausedSet',
      'SwapAdapterDisabledSet',
      'RateModelSet',
      'RepatriationEndpointsSet',
      'RepatriationTokenAdminRegistrySet',
      'RewardChainRetired',
      'RewardRemittanceKeeperUpdated',
      'RewardRemittanceReceiverUpdated',
      'RoleGranted',
      'RoleRevoked',
      'RoyaltyUpdated',
      'SanctionsOracleSet',
      // #4534 — the protocol switch for the shared top-up.
      'SharedTopUpEnabledSet',
      // #4534 step 3b — the protocol switch for the reserve refill.
      'ReserveRefillEnabledSet',
      'ServiceCapacityEscrowBound',
      'SushiswapV3FactorySet',
      'TierReferenceAssetsSet',
      'UniswapV3FactorySet',
      'Unpaused',
      // #3204 — the VaultBeacon new vaults point at, set once at deploy.
      'VaultBeaconSet',
      // #3205 — the PositionNFT core the Diamond mints through, set once at deploy.
      'PositionNFTSet',
      'VPFITokenRotated',
      'VPFITokenSet',
      'ZeroExProxySet',
    ] as const
  ).map((k) => [k, 'admin'] as const),
  // treasury
  ...(
    [
      'BroadcastBudgetToppedUp',
      'BroadcastBudgetWithdrawn',
      'BuybackDestTokenSet',
      'PayrollStreamCreated',
      'RewardPoolFunded',
      'SalaryWithdrawn',
      'TreasuryConverted',
      // One leg of a treasury conversion and the floor it was held to (#3414).
      'TreasuryConvertLeg',
      'TreasuryFeesClaimed',
      'VPFIMinted',
    ] as const
  ).map((k) => [k, 'treasury'] as const),
  // crossChain
  ...(
    [
      'ClosedDayRemainderReturnedByKeeper',
      'CompensationConfirmed',
      'CompensationCredited',
      'CompensationDemoted',
      'CompensationQuarantined',
      'DayClockInstalled',
      'ImportedOutstandingCleared',
      'IngressPacketRecorded',
      'IngressPacketSplitAttested',
      'OutstandingCompensationImported',
      'RemitRouteRecorded',
      'RepatriationCancelAckDispatched',
      'RepatriationExecuted',
      'RepatriationInstructionRecorded',
      'RepatriationInstructionTombstoned',
      'RewardCustodyERC1155Swept',
      'RewardCustodyERC721Swept',
      'RewardCustodyForeignTokenSwept',
      'RewardCustodyHolderBound',
      'RewardCustodyHolderReplaced',
      'RewardCustodyNativeSwept',
      'RewardCustodyPredecessorVpfiRecovered',
      'RewardCustodyRowDebited',
      'RewardCustodyUnattributedVpfiSwept',
      'RewardCustodyUnclassifiedReleased',
      'StrandedReturnDispatched',
    ] as const
  ).map((k) => [k, 'crossChain'] as const),
  // serviceOperator
  ...(
    [
      'ArmingFeePaid',
      'AutoPaused',
      'AssetAutoPaused',
      'CapacityBucketReset',
      'CapacityDepositArmed',
      'CapacityDepositEpochArchived',
      'CapacityDepositMigrated',
      'CapacityDepositParkReleased',
      'CapacityDepositParked',
      'CapacityDepositPosted',
      'CapacityDepositRaised',
      'CapacityDepositWithdrawn',
      'CapacityFreeTierSpent',
      'CapacitySpent',
      'ClosureWalkStarted',
      // #4083 — a liquidity reading of an asset's pools and the step it earns,
      // recorded by anyone; protocol risk state, not a wallet's position.
      'ConfidenceReadingRecorded',
      'ConfidenceReadingRefused',
      'ConfidenceStepHeld',
      'DayObligationsClosed',
      'KeeperRewardPaid',
      'KeeperRewardSkipped',
    ] as const
  ).map((k) => [k, 'serviceOperator'] as const),
  // screening
  ...(
    [
      'KYCStatusUpdated',
      'KYCTierUpdated',
      'RewardSanctionsEvidenceCleared',
      'RewardSanctionsEvidenceRecorded',
      'RewardSanctionsWindowRecorded',
      'SanctionsFlagRefreshed',
      'ServiceCapacitySanctionsMarkerHealed',
      'ServiceCapacitySanctionsRefused',
      'UserCountrySet',
      'VaultBannedFromAdoption',
    ] as const
  ).map((k) => [k, 'screening'] as const),
  // rewardInternal
  ...(
    [
      // #3562 — the lender's fee-discount standing recorded as they take a
      // lender position. It prepares the settlement's discount, whose outcome
      // is the lender's own row (LenderInterestFeeLowered). It still files
      // under its loan (it carries loanId), so the loan's activity labels it;
      // it is not a wallet participant row.
      'LenderEntryStamped',
      'MirrorTierCacheWritten',
      'ProtocolTierBroadcastSent',
      'ProtocolTierBroadcastSkipped',
      'RewardClaimWindowAdvanced',
      'RewardEntryIndexCompacted',
      'StagingDomainOpened',
      'StagingPaid',
      'StagingRecordOpened',
      'TierPoked',
      'TierPushCommitted',
      'TierPushDeferred',
      'TierPushLaneSettled',
    ] as const
  ).map((k) => [k, 'rewardInternal'] as const),
]);

/** A lower-cased 20-byte hex address other than zero. */
function isWalletAddress(a: string): boolean {
  return /^0x[0-9a-f]{40}$/.test(a) && a !== ZERO_ADDRESS;
}

function readAddress(args: Record<string, unknown>, name: string): string | null {
  const v = args[name];
  if (typeof v !== 'string') return null;
  const a = v.toLowerCase();
  return isWalletAddress(a) ? a : null;
}

/**
 * The wallets one decoded event concerns, lower-cased and de-duplicated: its
 * actor and its listed parties. Empty for an exempt or unknown kind.
 */
export function activityParticipants(eventName: string, args: Record<string, unknown>): string[] {
  const out = new Set<string>();
  const actor = activityActor(eventName, args);
  if (actor !== null && isWalletAddress(actor)) out.add(actor);
  for (const name of PARTIES.get(eventName) ?? []) {
    const a = readAddress(args, name);
    if (a) out.add(a);
  }
  return [...out];
}

/** Every event kind that can name a participant: the actor-attributed kinds
 *  and the kinds with listed parties. The app's label catalog must name each. */
export function participantKinds(): ReadonlySet<string> {
  return new Set([...actorAttributedKinds(), ...PARTIES.keys()]);
}

/** The classification tables, for the completeness test. Not for runtime use. */
export const PARTICIPANT_RULE_FOR_TEST = {
  PARTIES,
  NOT_A_PARTY,
  LOCAL_NOT_A_PARTY,
  EXEMPT,
} as const;
