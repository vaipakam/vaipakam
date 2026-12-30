/**
 * In-app notification center (#1213 / E-11) — the write-side
 * materialization, PR 1.
 *
 * `materializeNotifications` runs on the ingest scan tail, right after
 * `activity_events` is written, and derives per-RECIPIENT inbox rows
 * (table `notifications`, migration 0038) from the loan-lifecycle
 * events already decoded in the scan. The connected app then renders a
 * free wallet-native inbox from a plain `WHERE recipient = ?` read.
 *
 * Design (docs/DesignsAndPlans/InAppNotificationCenterDesign.md):
 *   - One row per (recipient wallet, notification). A both-parties
 *     event materializes two rows.
 *   - Recipients resolve to the CURRENT position-NFT holder
 *     (`*_current_owner`) at materialization time — the design's
 *     ownership discipline (a secondary-market buyer is notified, an
 *     exited seller and a burned/cash-satisfied side are not). See
 *     `recipientFor` for the exact cases this gets right.
 *   - Idempotent: every row carries a deterministic `dedup_key`; a
 *     re-scan / catch-up re-runs `INSERT OR IGNORE` with no duplicates.
 *   - Truncation-free: this is a bounded per-scan derivation (a scan
 *     has a bounded log count), not a capped hint.
 *
 * This PR ships every loan-lifecycle TERMINAL/repay row (matched,
 * partial repay, and each distinct repaid / defaulted / liquidated /
 * internal-match close-out — the contracts emit several of these under
 * their own terminal event with no generic LoanRepaid/LoanDefaulted
 * companion, so each is mapped explicitly). Offer-matched,
 * periodic-interest, secondary-market transfers, the time-based calendar
 * rows (maturity / grace) and the liquid-only HF-band rows are follow-ups
 * — each source event is consciously deferred in
 * `NOTIF_DELIBERATELY_NOT_HANDLED` (the coverage guardrail enforces that
 * every loan/offer state-change event is mapped OR allowlisted).
 */

/** Notification taxonomy — the row's `kind`, distinct from the raw
 *  contract event. The client renders copy + icon from this. The last
 *  three are CRON-derived calendar kinds (#1213 PR 2, see
 *  calendarNotifications.ts) — no source contract event. */
export const NOTIF_KINDS = [
  'loan_matched',
  'partial_repay',
  'loan_repaid',
  'loan_defaulted',
  'internal_matched',
  // #2101 — a loan the REPAIR found already over, where the chain can say
  // THAT it ended but not HOW. On-chain `Settled` means the claims are
  // done; a repayment, a default and a forced sale all reach it. The
  // outcome kinds above each assert a cause, so none of them can carry
  // this without asserting one the pass did not establish (#2190 r6
  // `4007752741`). Silence was the first answer and was wrong for the
  // repo's own reason: an unstated unknown is a defect.
  'loan_ended',
  'maturity_7d',
  'maturity_1d',
  'grace_entered',
  // #2463 follow-up — the grace window CLOSED: on the contract's own
  // clock the loan can now be defaulted (lender close-out). Time-derived
  // like the three above, from the calendar sweep.
  'grace_ended',
  // HF-band crossings (#1213 PR 2b) — produced by apps/keeper's
  // liquidator piggyback (hfBandNotifications.ts), NOT by this Worker;
  // listed here because this array is the taxonomy's source of truth
  // for the shared table's `kind` column.
  'hf_warn',
  'hf_alert',
  'hf_critical',
  // RL-3 claim horizon (#1956 — the ratified pre-expiry safeguard) — addressed
  // to the reward ENTRY'S OWNER, named in the event, not to a loan party: an
  // interaction reward entered its final-notice window, and the removal point
  // at which an unclaimed one returned to the programme.
  'reward_final_notice',
  'reward_expired',
  // #3719 — the platform's own record of a user's terms and of each step
  // that lowers their protection, addressed to the wallet the step belongs
  // to (`@vaipakam/lib/termsAlertNotifications`). The loan-opened terms ride
  // on `loan_matched` above rather than adding a kind.
  'offer_terms',
  'slot_terms',
  'protection_lowered',
  'protection_changed',
  // #4890 — every other step of a protected account's change (requested,
  // replaced, cancelled, removed, completed), named by the one classifier
  // the keeper's chat and push alerts read too.
  'protection_step',
  // #3808 — a protected owner's gather of a loan into a borrowing that
  // carries an exit instruction waits the account's delay. The row is
  // written when it is queued and UPDATED IN PLACE when it joins, is
  // cancelled or is replaced by a later gather ({@link planGatherUpdates}),
  // like the other delayed changes on a protected account: which loan, which
  // borrowing, when it takes effect, and a cancel while it waits.
  'borrowing_gather',
  // #4534 step 3b — a refill rule the owner signed for a borrowing's
  // collateral reserve, each refill it made, and why a due one did not run
  // (`@vaipakam/lib/reserveRefillNotifications`). Addressed to the owner the
  // event names; the rows name a borrowing, not a loan.
  'refill_rule_set',
  'reserve_refilled',
  'refill_skipped',
  // The platform ended the rule; the row says why.
  'refill_rule_ended',
  // #4192 — an open loan's terms. Two outcomes to both sides: extended within
  // the limits each side had set, or changed because both agreed. Two steps
  // to the OTHER side only: this side agreed to new terms and waits for an
  // answer, or took its agreement back. Each row states what happened then;
  // where an agreement stands now is the loan page's to read from the chain.
  'loan_extended',
  'loan_terms_agreed',
  'loan_change_proposed',
  'loan_change_withdrawn',
  // #3640 — the last sale of a loan's collateral opened: its price source has
  // ended and grace is over. To both sides, because the borrower may still
  // repay in full until a buyer pays, and either side may buy.
  'last_sale_started',
  // #3334 — the sale of an overdue loan's NFT collateral started. To both
  // sides: the borrower may still repay in full until a buyer pays.
  'nft_sale_started',
] as const;
export type NotifKind = (typeof NOTIF_KINDS)[number];

/** Which loan parties a notification is FOR. */
type Recipients = 'both' | 'lender' | 'borrower';

interface NotifMapping {
  kind: NotifKind;
  recipients: Recipients;
}

/**
 * Source contract event → notification mapping. The coverage guardrail
 * (`check-notification-coverage.mjs`) requires every
 * `state-change/{loan,offer}-mutation` event to appear here OR in
 * `NOTIF_DELIBERATELY_NOT_HANDLED`.
 */
export const EVENT_NOTIF_MAP: Readonly<Record<string, NotifMapping>> = {
  LoanInitiated: { kind: 'loan_matched', recipients: 'both' },
  // #3808 — a gather waiting the owner's protected delay, to the loan's
  // borrower-position holder, who is the borrowing's owner (a loan joins
  // only a borrowing its holder owns). Updated in place later.
  BorrowingGatherQueued: { kind: 'borrowing_gather', recipients: 'borrower' },
  PartialRepaid: { kind: 'partial_repay', recipients: 'lender' },
  LoanRepaid: { kind: 'loan_repaid', recipients: 'both' },
  LoanDefaulted: { kind: 'loan_defaulted', recipients: 'both' },
  // Swap-to-repay is a DISTINCT repayment path: it flips the position
  // status inline and emits its OWN event WITHOUT a LoanRepaid /
  // PartialRepaid companion (SwapToRepayFacet / SwapToRepayPartialFacet),
  // so it must map
  // directly or those repayments produce no inbox row (Codex #1292 r1).
  SwapToRepayExecuted: { kind: 'loan_repaid', recipients: 'both' },
  SwapToRepayPartialExecuted: { kind: 'partial_repay', recipients: 'lender' },
  // #2876 — a collateral sale closes the loan as a repayment funded by the
  // proceeds (Active -> Repaid) and emits only this event: the lender has a
  // claim to make, and the borrower was paid or has a held remainder.
  PrepayCollateralSaleSettled: { kind: 'loan_repaid', recipients: 'both' },
  // #3334 — the same close, for an NFT bought at the Diamond.
  NftSaleBought: { kind: 'loan_repaid', recipients: 'both' },
  NftSaleStarted: { kind: 'nft_sale_started', recipients: 'both' },
  // #3865 — the dated finish of a loan left in the fallback state
  // terminalizes it to Defaulted and emits ONLY `FallbackFinishedInKind` (no
  // `LoanDefaulted` companion). Both holders now have a claim ready: the
  // lender's part waits in the lender's vault, the borrower's part stays in
  // the borrower's vault. The `loan_defaulted` row reads "A loan defaulted —
  // see what you can claim.", which is that message.
  FallbackFinishedInKind: { kind: 'loan_defaulted', recipients: 'both' },
  // HF-based liquidation is a DISTINCT terminal path from a time-based
  // default: the full-close (RiskFacet.sol:930) and split-terminal
  // (RiskSplitLiquidationFacet.sol:368) both `terminalize`→Defaulted and
  // emit ONLY `HFLiquidationTriggered`; the flash-loan discount close
  // (RiskFacet.sol:1665) emits ONLY `LiquidationDiscounted`. Neither
  // emits a `LoanDefaulted` companion, so without these mappings a real
  // HF liquidation gives both holders no terminal row (Codex #1292 r4).
  //
  // The indexer projects these two events to `loans.status = 'defaulted'`
  // (chainIndexer.ts HF branches, #1293) — they emit no `LoanDefaulted`
  // companion, so before #1293 the loan was stranded 'active' and the
  // terminal-status gate suppressed the row. With the projection in place
  // the gate passes and a real HF liquidation now produces the terminal
  // row. (The gate still protects the PARTIAL InternalMatchExecuted leg,
  // which legitimately stays active.)
  //
  // (The PARTIAL HF liquidation is a separate event, `LoanPartiallyLiquidated`,
  // allowlisted below — the loan stays active there.)
  HFLiquidationTriggered: { kind: 'loan_defaulted', recipients: 'both' },
  LiquidationDiscounted: { kind: 'loan_defaulted', recipients: 'both' },
  // #4537 part E — a basket loan's two closes. Each terminalizes Active →
  // Defaulted and emits only its own event (no LoanDefaulted companion); the
  // indexer projects both to 'defaulted', so the terminal-status gate passes.
  BasketLiquidated: { kind: 'loan_defaulted', recipients: 'both' },
  BasketDefaulted: { kind: 'loan_defaulted', recipients: 'both' },
  // #3640 — the last sale of a loan whose price source has ended. Its
  // purchase terminalizes Active → Defaulted and emits only its own event.
  LastSaleStarted: { kind: 'last_sale_started', recipients: 'both' },
  LastSaleBought: { kind: 'loan_defaulted', recipients: 'both' },
  // #4537 C3b — the holder's swap-to-repay on a basket loan. One event for
  // both forms, told apart by `kind` in {@link NOTIF_ARG_VARIANTS}: this entry
  // is the full form (kind 4: the loan closes Active → Repaid with no
  // LoanRepaid / SwapToRepayExecuted companion; the indexer projects it to
  // 'repaid'); the partial form (kind 5) is a `partial_repay` row to the
  // lender, like SwapToRepayPartialExecuted.
  BasketRepaySettled: { kind: 'loan_repaid', recipients: 'both' },
  // Terminal repayment close-outs that flip the loan to Repaid inline and
  // emit ONLY their own event (dedicated indexer branches, verified: no
  // LoanRepaid companion in PrecloseFacet / RefinanceFacet /
  // LibSwapToRepayIntentSettlement) — Codex #1292 r5. Without these
  // mappings a preclose / offset / refinance / intent-fill full repayment
  // produces no inbox row.
  SwapToRepayIntentFilled: { kind: 'loan_repaid', recipients: 'both' },
  LoanPreclosedDirect: { kind: 'loan_repaid', recipients: 'both' },
  OffsetCompleted: { kind: 'loan_repaid', recipients: 'both' },
  LoanRefinanced: { kind: 'loan_repaid', recipients: 'both' },
  // Internal-match close (RiskMatchLiquidationFacet) — a MULTI-loan event
  // (loanIdA/B/C) that terminalizes each involved leg with no per-leg
  // LoanRepaid/LoanDefaulted companion (Codex #1292 r5). Handled specially
  // in `loanIdsOf` (the triple) — both parties of each closed leg are
  // notified to check the Claim Center, where the exact terminal status
  // and any residual are re-verified on chain. A PARTIAL match only reduces
  // principal/collateral and leaves the leg 'active' (the indexer flips to
  // 'internal_matched' ONLY on a full close); `planNotifications`'s
  // terminal-status gate suppresses the row for those partial legs so a
  // still-open loan can't get a false "closed" row (Codex #1292 r7).
  InternalMatchExecuted: { kind: 'internal_matched', recipients: 'both' },
  // #4192 — new terms on an open loan, told apart by `byAgreement` in
  // {@link NOTIF_ARG_VARIANTS}; one side's step goes to the other side, told
  // apart by `lenderSide` there.
  LoanTermsChanged: { kind: 'loan_terms_agreed', recipients: 'both' },
  LoanChangeAgreed: { kind: 'loan_change_proposed', recipients: 'borrower' },
  LoanChangeWithdrawn: { kind: 'loan_change_withdrawn', recipients: 'borrower' },
};

/**
 * RL-3 (#1956) — events whose recipient is the reward entry's OWNER, named in
 * the event's `user` argument. They name no loan, so they bypass the
 * loan-party lookup entirely. The claim horizon's ratified safeguard is a
 * FREE pre-expiry notice (this inbox, never only a paid channel, because paid
 * push skips exactly the dormant claimants the sweep would affect):
 * `RewardEntryExpiryArmed` is the contract's last-call signal — the entry
 * accrued its full horizon and now has the notice period left — and
 * `RewardEntryExpiryBegun` is the removal point, after which the owner can no
 * longer claim that entry. The map is defined once, in
 * `@vaipakam/lib/rewardOwnerNotifications`, with the planner below (#3207).
 *
 * #4534 step 3b adds the reserve refill's four events, whose owner is named
 * in `owner`; their map and planner are `@vaipakam/lib/reserveRefillNotifications`.
 */
export const EVENT_OWNER_NOTIF_MAP: Readonly<Record<string, NotifKind>> = {
  ...REWARD_OWNER_NOTIF_MAP,
  ...RESERVE_REFILL_NOTIF_MAP,
};

/**
 * Loan/offer state-change events that deliberately produce NO inbox row
 * in this PR — each with a one-line reason. `PR2:` entries are queued
 * for the follow-up (offer-matched, periodic-interest, richer terminal
 * variants, calendar + HF cron); the rest are internal / companion /
 * transient signals with no user-facing meaning. Consumed by the
 * coverage guardrail so a NEW loan/offer event must be mapped above or
 * allowlisted here — notification drift fails CI the same way indexer
 * drift does.
 */
export const NOTIF_DELIBERATELY_NOT_HANDLED: Readonly<Record<string, string>> = {
  // ── PR2 — queued for the follow-up ──────────────────────────────
  OfferMatched: 'PR2 — "your offer matched (X of Y)" to both offer creators',
  OfferAccepted: 'PR2 — "your offer was accepted" to the offer creator',
  PeriodicInterestSettled: 'PR2 — periodic-interest settled row to the lender',
  BasketPeriodicInterestSettled: 'PR2 — the basket form of the periodic-interest settled row to the lender (#4537 C3a); queued with PeriodicInterestSettled',
  LoanSettled: 'PR2 — folded into the claim-available row precision pass',
  LoanSaleCompleted: 'PR2 — secondary-market sale completed → new/old lender',
  LoanSold: 'PR2 — secondary-market sale → both sides',
  LastResortInKind: 'nobody bought in the last sale: the same transaction’s LoanDefaulted closes the loan and gives both sides their row (#3640)',
  InstantTakenOver: 'PR2 — an instant-market loan taken over at face value → outgoing and incoming lender, the same rows as LoanSaleCompleted (#3656)',
  LoanSoldToSlot: 'PR2 — a lender position sold to a buying Auto-lend slot at its price → seller and buyer, the same rows as LoanSaleCompleted (#3667 Part B)',
  LoanFeesLoweredAtSale: "a sale lowered fees the loan carries, in both sides' favour; the sale's own event carries the row",
  LoanObligationTransferred: 'PR2 — obligation transfer → both sides',
  PeriodicInterestAutoLiquidated: 'PR2 — periodic-interest auto-liquidation → borrower',
  // ── #3808 borrowings (a group of one owner's loans) ────────────────
  BorrowingOpened: "#3808 — the owner's own grouping of their loans; the app shows it, no inbox row",
  BorrowingLoanAdded:
    "#3808 — membership of the owner's own borrowing, no row of its own; it updates a waiting gather's `borrowing_gather` row: joined when it completes that gather, replaced when it adds the loan to another borrowing (planGatherUpdates)",
  BorrowingLoanDropped: "#3808 — follows the loan's own close or token move, whose event carries the row",
  BorrowingLoanSeparated: "#3808 — the owner's own change to a borrowing; the app shows it, no inbox row",
  BorrowingGatherCancelled:
    "#3808 — no row of its own: it updates the queued gather's `borrowing_gather` row to cancelled (planGatherUpdates)",
  // ── #3681 standing instructions and loan reserves ──────────────────
  StandingInstructionsSet: "#3681 — the owner's own settings change; the app shows them, no inbox row",
  StandingInstructionsCleared: "#3681 — the owner's own settings change; the app shows them, no inbox row",
  CollateralTopUpRun: "PR2 — a top-up from the collateral reserve → borrower; the keeper's #3681 owner alerts carry it meanwhile",
  SharedTopUpMoved:
    "#4534 — the owner's own shared top-up between their loans; the app's borrowing view shows each move, and an inbox row for it follows with PR2's CollateralTopUpRun row",
  BasketLegTopUpRun: "#4537 A4 — the basket form of CollateralTopUpRun (reserve into one leg) → borrower; queued with it, the keeper's #3681 owner alerts carry it meanwhile",
  ReserveLegSet: "#4537 A4 — own action: the owner names the leg a basket borrowing's collateral reserve tops up; the app shows it, no inbox row",
  InterestPaidFromWallet: "#3779 — interest paid from a wallet; the holder's alert for a payment by another address follows with the app work",
  InterestPaidFromReserve: "PR2 — interest paid from the payment reserve → borrower; the keeper's #3681 owner alerts carry it meanwhile",
  DueRepaymentRun: '#3681 — companion of LoanRepaid in the same transaction, which carries the loan_repaid row',
  RepaymentLegsFromReserve: "#3681 — companion of the reserve repayment's LoanRepaid, which carries the row",
  GraceSaleOrderPosted: "#3334 — the open order is kept in grace_sale_orders and shown on the loan's page; an inbox row telling the holder that someone else posted one is a follow-up",
  GraceSaleOrderEnded: "#3334 — ends the order row in grace_sale_orders; the step or fill that ended it carries its own row where it has one",
  RepaidWithVaultAsset: "#4210 — companion of the LoanRepaid or PartialRepaid that RepayFacet emits in the same transaction, which carries the row",
  InterestPaymentBooked:
    'companion of InterestPaidFromReserve, the periodic sale or an internal match (#3819), which carry the user-facing meaning',
  LoanInterestPaid: '#3755 — companion statement of the interest inside a repayment, settlement or sale whose own event carries the row; the lending totals read it',
  LoanInterestUndelivered: '#3755 — companion statement of interest a payment left undelivered; the payment event carries the row and the lending totals read it',
  IntentCalmCheckSet: "a lender intent slot's own setting, changed by its owner; no inbox row",
  LenderIntentRateTermsSet: "no LOAN-PARTY row: the owner's own terms row (`slot_terms`) comes from @vaipakam/lib/termsAlertNotifications (#3719)",
  // ── #3752 exit before liquidation ──────────────────────────────────
  ExitInstructionSet: "#3752 — the owner's own settings change; the app shows them, no inbox row",
  ExitInstructionChangeQueued: "#3752 — the owner's own settings change, waiting its protected delay; the app shows it, no inbox row",
  ExitInstructionCleared: "#3752 — the owner's own settings change; the app shows them, no inbox row",
  ExitInstructionChangeApplied:
    '#3808 — a due exit-instruction change recorded as live by the next run or setting (never at a lock); the queued change itself has no inbox row (#3752), so neither does its end',
  ExitInstructionChangeCancelled:
    "#3808 — a waiting exit-instruction change, due or not, cancelled by a lock or replacement of the owner's protected vault; the queued change has no inbox row (#3752), and the lock's own alerts tell the owner",
  ExitInstructionRun: "PR2 — a loan closed by the exit instruction → borrower; the keeper's owner alerts carry it meanwhile",
  ExitReductionRun: "PR2 — a loan reduced by the exit instruction → borrower; the keeper's owner alerts carry it meanwhile",
  BasketExitRun:
    "#4537 C3c — the run record of the exit instruction on a basket loan; the repaid or part-repaid row comes from BasketRepaySettled (kind 6 or 7) in the same transaction, as for the holder's own swap-to-repay",
  // ── #4537 C4 basket in-kind close-out ─────────────────────────────
  BasketInKindSplit:
    "#4537 C4 — the in-kind split of a basket close-out; the same transaction's BasketLiquidated or BasketDefaulted carries the loan_defaulted row to both parties, which says to see what they can claim",
  BasketSliceHandedOver:
    "#4537 C4 — a lender slice moved to the lender position holder's vault by that holder's own claim (the lender's claim or claimBasketSlices); a party's own step gets no inbox row, and both parties see it on their Activity page",
  BasketRestHeld:
    "#4537 C4 r2 — a flagged borrower holder's rest, held at the in-kind split; the same transaction's BasketLiquidated or BasketDefaulted carries the loan_defaulted row to both parties, which says to see what they can claim",
  BasketRestReleased:
    "#4537 C4 r2 — a held borrower rest released by the borrower position holder's own claimAsBorrower; a party's own step gets no inbox row, and both parties see it on their Activity page",
  // ── General safety nets — the SPECIFIC event carries the notification ─
  // #1782 — emitted by `LibLifecycle.transition` for EVERY status edge, so it
  // fires alongside whichever specific terminal event applies. Mapping it would
  // double-notify every close-out: a repay would produce both the `loan_repaid`
  // row from `LoanRepaid` and a second row from this. Its job is the PROJECTION
  // safety net (a loan must never sit `active` when the chain says otherwise),
  // which is a correctness guarantee about the loans table, not a distinct thing
  // to tell a user. Where a terminal edge currently has NO mapped notification,
  // that gap is tracked on the specific event's own PR2 entry above — closing it
  // there keeps one row per real-world event.
  LoanStatusChanged:
    'safety-net projection event — fires on every edge alongside the specific terminal event that carries the notification; mapping it would double-notify',
  // ── Companion detail events (their primary event IS mapped) ─────
  // #1566 slices 2-3 — custody provenance: each fires inside a transaction whose
  // own event already tells the user what happened (the failed liquidation or
  // default, a claim, a cure, a match, the intent fill).
  FallbackCustodyMoved:
    'custody provenance for vault-held fallback collateral — the liquidation, default, claim, cure or match it rides in carries the notification',
  SwapToRepayIntentLotPulled:
    'custody provenance for an intent fill — the same transaction\'s SwapToRepayIntentFilled carries the notification',
  // #3669 — a leg the token refused, held in the payer's vault under a lien
  // for the lender side. The settlement it rides in (repay, default, sale,
  // claim) carries the notification; both loan parties see the parked and
  // released rows on their Activity page through the loan.
  SettlementLegParked:
    'companion to the settlement it rides in — that event notifies; the parked leg is shown on both parties\' Activity page',
  SettlementLegReleased:
    'companion to the claim or release that moved the parked leg — shown on both parties\' Activity page',
  HeldLegParked:
    'companion to the open-loan payment it rides in (#3396) — that event notifies; the held record is shown on both parties\' Activity page',
  HeldLegReleased:
    'companion to the permissionless release that moved the held record (#3396) — shown on both parties\' Activity page',
  LenderLegPaid:
    'companion to the settlement step it rides in (#3268) — that step\'s own event notifies; the per-leg record (purpose, principal part, parked) is read from the event, not a separate inbox row',
  LoanInitiatedDetails: 'companion to LoanInitiated (mapped) — no separate row; its terms ride on the loan_matched row (#3719)',
  BasketLegsOpened:
    "#4537 — a basket loan's legs, recorded in collateral_legs; companion to the same step's LoanInitiated (mapped), whose row states them",
  // #3649 — the added initiation fee an extension charges the borrower-position
  // holder; it fires inside the extension itself.
  ExtensionFeeCharged:
    'companion to the same transaction\'s LoanTermsChanged, which carries the row (mapped above); the fee is shown on the payer\'s Activity page',
  // ── Internal / companion / transient — no user-facing notification ─
  OfferCreated: 'own action — the creator initiated it; no inbound notification',
  BasketLegsOffered: "#4537 — a basket offer's legs, recorded in collateral_legs; no LOAN-PARTY row: the creator's own terms row (`offer_terms`) states them (@vaipakam/lib/termsAlertNotifications)",
  OfferCreatedDetails: "no LOAN-PARTY row: the creator's own terms row (`offer_terms`) comes from @vaipakam/lib/termsAlertNotifications (#3719)",
  CollectionOfferCreated: 'own action — the lender posted its own collection offer (#3328)',
  CollectionOfferReduced: 'own action — the lender lowered its own collection offer\'s loan count (#3328)',
  CollectionOfferFilled:
    'companion to the same transaction\'s LoanInitiated (mapped, both sides), which tells the lender and the borrower the loan opened (#3328)',
  SignedCollectionOfferFilled:
    'companion to the same transaction\'s LoanInitiated (mapped, both sides), which tells the signer and the borrower the loan opened (#3328)',
  HeldRecommittedToIntent:
    'own action — the intent owner (or its keeper) re-committed held capital to its own intent; the loan keeps running, nothing changes for the borrower',
  OfferModified: "no LOAN-PARTY row: the creator's own terms row (`offer_terms`, edited) comes from @vaipakam/lib/termsAlertNotifications (#3719)",
  OfferCanceled: 'own action — the creator cancelled their own offer',
  OfferClosedInPause: 'own action — the holder, or their manager, closed their own offer while the platform was paused',
  OfferCanceledDetails: 'companion to OfferCanceled — no row',
  OfferClosed: 'bookkeeping status flip — no distinct user meaning',
  OfferConsumedBySale: 'surfaced via the sale terminal rows (PR2), not the consume marker',
  OfferKeeperEnabled: 'per-offer keeper authorization — own config action',
  OfferPriceGuardSet: 'the maker\'s own price-move guard setting (#3358) — own config action, shown on their Activity page',
  OfferCreatorFullTariffSet:
    'per-offer creator Full VPFI tariff opt-in (#1347) — the creator’s own pre-acceptance config action, not a counterparty-facing event (dark until the fee-entitlement master switch arms)',
  OfferFullTariffConsentBy:
    'who an offer’s Full-tariff consent belongs to (#3744) — the holder’s own pre-acceptance config action, not a counterparty-facing event (dark until the fee-entitlement master switch arms)',
  LoanKeeperEnabled: 'per-loan keeper authorization — own config action',
  OffsetOfferCreated: 'own action — offset offer creation',
  TakeoverOfferPosted: 'own action — the creator posted an offer for a named loan\'s handover (#3845)',
  LoanSaleOfferLinked: 'internal linkage breadcrumb — no user meaning',
  BasketCollateralAdded: '#4537 — own action: the borrower added to one asset of their basket collateral',
  BasketCollateralWithdrawn: '#4537 — own action: the borrower released part of one asset of their basket collateral',
  CollateralAdded: 'own action — the borrower topped up their own collateral',
  CollateralSwapped:
    '#4191 — the borrower swapped the whole collateral for an asset the lender agreed to through their slot; a lender inbox row is a follow-up (the lender\'s consent was given beforehand), and the swap is surfaced through activity_events',
  SwapInSlotSet: 'own action — a slot owner\'s consent to collateral swaps onto the slot\'s asset (#4191)',
  BasketSlotSet: "no LOAN-PARTY row: the slot owner's own terms row (`slot_terms`) comes from @vaipakam/lib/termsAlertNotifications (#4537)",
  BasketSlotCancelled: 'own action — a lender cancels a basket Auto-lend slot (#4537)',
  LoanFallbackPending: 'transient — status stays active through the fallback episode',
  LoanCuredFromFallback: 'transient — pairs with LoanFallbackPending',
  BasketReduced:
    '#4537 — the basket reduce leaves the loan ACTIVE with a lower principal and lower legs (NOT terminal), like LoanPartiallyLiquidated',
  BasketLegsStamped: "#4537 — each leg's tier and line at opening, recorded in basket_leg_stamps; companion to the same step's LoanInitiated (mapped)",
  LoanPartiallyLiquidated: 'partial-liquidation companion — loan stays ACTIVE with reduced size (NOT terminal), unlike the mapped terminal HFLiquidationTriggered',
  AutoDailyDeducted: 'NFT-rental daily-fee deduction — high-frequency, not per-event notified',
  AutoListOptOutCleared: 'UI-facing auto-list signal — no loan-state notification',
  AutoListOptedOut: 'UI-facing auto-list signal — no loan-state notification',
  PartialCollateralWithdrawn: 'own action — the borrower withdrew their own excess collateral',
  RepayPartialPeriodAdvanced: 'companion to PartialRepaid (mapped) — no separate row',
  PrepayListingPosted: 'own action — the borrower listed their own collateral for prepay sale',
  PrepayListingUpdated: 'own action — the borrower repriced their own listing',
  PrepayListingCanceled: 'own action — the borrower cancelled their own listing',
  PrepayListingMatched: 'auto-list rotation breadcrumb — no user-state change',
  PrepaySaleListingSynced: 'permissionless sanctions-sync breadcrumb — no user meaning',
  PrepaySaleOfferSynced: 'offer-keyed sanctions-sync breadcrumb — no user meaning',
  OfferSaleProceedsCredited: 'vault-credit breadcrumb — surfaced on the balance pane, not the inbox',
  CollateralSaleProceedsSplit: 'per-recipient split breakdown — terminal loan row covers the user',
  PostParallelSaleListing: 'UI-facing OpenSea listing breadcrumb — no loan-state notification',
  ParallelSaleLockReleased: 'non-destructive unwind — offer stays open, no user meaning',
  SwapToRepayIntentCommitted: 'own action — the borrower committed a swap intent',
  SwapToRepayIntentCancelled: 'own action — the borrower cancelled their swap intent',
  SwapToRepayIntentEndedByStep: 'a standing swap order gave way to another step on the loan, whose own event carries the row',
  SwapToRepayIntentForceCancelled: 'keeper force-cancel — no distinct user-facing state',
};

/** The minimal source-log shape this module needs (structurally
 *  compatible with the ingest's `DecodedLog`). */
export interface NotifSourceLog {
  eventName: string;
  args: Record<string, unknown>;
  blockNumber: bigint;
  logIndex: number;
  /** The transaction, where the reader has it (#4890: a vault role change
   *  restating a specific step in the same transaction is not written). */
  transactionHash?: string | null;
}

const ZERO_ADDR = '0x0000000000000000000000000000000000000000';

/**
 * The indexer's terminal loan statuses (`loans.status` string values —
 * see `LOAN_STATUS_TO_INDEXER_TERMINAL` in chainIndexer.ts). A terminal
 * KIND of notification (`loan_repaid` / `loan_defaulted` /
 * `internal_matched`) is only materialized when the loan the indexer has
 * PROJECTED is actually in one of these — see the gate in
 * `planNotifications` (Codex #1292 r7).
 */
const TERMINAL_LOAN_STATUSES = new Set([
  'repaid',
  'defaulted',
  'settled',
  'liquidated',
  'internal_matched',
]);

/** The notification kinds that assert a loan has CLOSED — a row deep-links
 *  the recipient to the Claim Center. Gated on the projected loan status so
 *  a still-active loan can't get a false "closed" row (Codex #1292 r7). */
const TERMINAL_NOTIF_KINDS = new Set<NotifKind>([
  'loan_repaid',
  'loan_defaulted',
  'internal_matched',
]);

function isTerminalStatus(status: string | null | undefined): boolean {
  return status != null && TERMINAL_LOAN_STATUSES.has(status);
}

/** A loan's parties + projected state as the recipient resolution and the
 *  materialization gates need them. Exported for the calendar sweep
 *  (calendarNotifications.ts), which resolves recipients the same way. */
export interface LoanParties {
  lender: string | null;
  borrower: string | null;
  lenderCurrentOwner: string | null;
  borrowerCurrentOwner: string | null;
  /** The indexer's projected `loans.status` at the scan's end (see
   *  `isTerminalStatus`). Null for an unknown loan. */
  status: string | null;
  /** True for a lender-sale VEHICLE's temporary bookkeeping loan
   *  (`loans.is_sale_vehicle = 1`) — excluded from a `loan_matched` row. */
  isSaleVehicle: boolean;
}

/**
 * Resolve the notification recipient wallet for a side — the CURRENT
 * position-NFT holder (`*_current_owner`, kept authoritative by the
 * Transfer / sale / accept-seed / claim-burn handlers), falling back to
 * the origination party only for legacy rows without the column.
 *
 * This is the design's ownership discipline (issue #1213): "recipients
 * resolve to the current position-NFT holders at materialization time,
 * NEVER the original loan parties — original-party rows would miss
 * secondary buyers and ping sellers who exited." Concretely it makes
 * three cases correct that the immutable `lender`/`borrower` fields get
 * wrong (all three flagged by Codex #1292 r3):
 *   - a `LoanInitiated` whose offer NFT was transferred BEFORE accept:
 *     `loans.lender` is the origination `offer.creator`, but the matched
 *     position was seeded to `lender_current_owner` — so the loan_matched
 *     row reaches the wallet that actually holds the new position;
 *   - a burned lender NFT: `lender_current_owner` is `0x0` → skipped
 *     here, and the live borrower is notified;
 *   - a secondary-market sale: the current holder, who now owns the
 *     claim, is notified rather than the exited seller.
 *
 * "At materialization time" means the holder as of the scan's end — the
 * intended semantic: a claim follows the NFT, so whoever holds it when
 * the row materializes is who can act on the notification.
 *
 * Returns null for a burned side (0x0), empty, or unknown loan.
 */
export function recipientFor(
  parties: LoanParties | undefined,
  side: 'lender' | 'borrower',
): string | null {
  if (!parties) return null;
  const current =
    side === 'lender' ? parties.lenderCurrentOwner : parties.borrowerCurrentOwner;
  const original = side === 'lender' ? parties.lender : parties.borrower;
  const who = (current ?? original ?? '').toLowerCase();
  if (!who || who === ZERO_ADDR) return null;
  return who;
}

/** Coerce a single arg to a positive loan id (bigint/number). */
function toLoanId(raw: unknown): number | null {
  if (typeof raw === 'bigint') return Number(raw);
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  return null;
}

/**
 * The loan id(s) a notification-worthy event concerns. Almost every event
 * carries a single `loanId`; `InternalMatchExecuted` is a MULTI-loan event
 * (loanIdA/B/C, up to three legs — the third is 0 for a two-way match), so
 * it fans out to one notification per closed leg (Codex #1292 r5).
 */
export function loanIdsOf(
  eventName: string,
  args: Record<string, unknown>,
): number[] {
  if (eventName === 'InternalMatchExecuted') {
    return [args.loanIdA, args.loanIdB, args.loanIdC]
      .map(toLoanId)
      .filter((n): n is number => n != null && n > 0);
  }
  // A few close-out events name the closed loan id differently than the
  // usual `loanId` (Codex #1292 r6): `OffsetCompleted(originalLoanId, …)`
  // and `LoanRefinanced(oldLoanId, newLoanId, …)` — the OLD loan is the
  // one that closed (the new refinanced loan gets its own LoanInitiated →
  // loan_matched row). Reading only `args.loanId` would drop both.
  const raw =
    eventName === 'OffsetCompleted'
      ? args.originalLoanId
      : eventName === 'LoanRefinanced'
        ? args.oldLoanId
        : args.loanId;
  const single = toLoanId(raw);
  return single != null ? [single] : [];
}

export interface NotifRow {
  chainId: number;
  recipient: string;
  kind: NotifKind;
  loanId: number | null;
  /** Source event name; null for a CRON-derived calendar row. */
  eventKind: string | null;
  blockNumber: number;
  logIndex: number;
  createdAt: number;
  dedupKey: string;
  /** Optional render params (JSON) — the `data_json` column. */
  dataJson?: string | null;
}

/**
 * Pure planner (exported for the unit test): turn a scan's logs +
 * per-loan parties into the concrete inbox rows to INSERT. No I/O —
 * `materializeNotifications` does the D1 read that feeds `partiesByLoan`
 * and the writes.
 */

/**
 * Events whose row depends on an argument, not only on the event: the
 * variant returns the row's mapping for this log, or null for no row. Each
 * key is also in {@link EVENT_NOTIF_MAP} (the coverage guardrail reads that
 * map), whose entry is the variant's main form.
 */
export const NOTIF_ARG_VARIANTS: Readonly<
  Record<string, (args: Record<string, unknown>) => NotifMapping | null>
> = {
  BasketRepaySettled: (args) => {
    // The holder's swap-to-repay (4, 5) and the exit instruction's run
    // (6, 7, C3c) settle the same way: a close is a repaid loan, a partial
    // a part repayment (`basketSettlementForm`).
    const form = basketSettlementForm(args.kind);
    if (form === 'close') return EVENT_NOTIF_MAP.BasketRepaySettled;
    if (form === 'partial') return { kind: 'partial_repay', recipients: 'lender' };
    return null;
  },
  LoanTermsChanged: (args) =>
    args.byAgreement === true
      ? EVENT_NOTIF_MAP.LoanTermsChanged
      : { kind: 'loan_extended', recipients: 'both' },
  LoanChangeAgreed: (args) => otherSide('loan_change_proposed', args.lenderSide),
  LoanChangeWithdrawn: (args) => otherSide('loan_change_withdrawn', args.lenderSide),
};

/** A step by one side of a loan, told to the other; no row when the event
 *  does not say which side took it. */
function otherSide(kind: NotifKind, lenderSide: unknown): NotifMapping | null {
  if (typeof lenderSide !== 'boolean') return null;
  return { kind, recipients: lenderSide ? 'borrower' : 'lender' };
}

/** #4192 — the terms a loan-change row states, from its event. */
export function loanChangeData(eventName: string, args: Record<string, unknown>): Record<string, string> | null {
  const names = LOAN_CHANGE_FIELDS[eventName];
  if (names === undefined) return null;
  const out: Record<string, string> = {};
  for (const name of names) {
    const v = decOf(args[name]);
    if (v !== null) out[name] = v;
  }
  return out;
}

const LOAN_CHANGE_FIELDS: Readonly<Record<string, readonly string[]>> = {
  LoanTermsChanged: ['oldRateBps', 'newRateBps', 'oldDurationDays', 'newDurationDays', 'oldStartTime', 'newStartTime'],
  LoanChangeAgreed: ['rateBps', 'addedDays', 'countsFrom', 'until'],
};

/** The loans whose terms a transaction changed, as `tx:loan`. The second
 *  side's agreement makes the change in its own transaction, so that
 *  agreement waits for nobody and the change's row says it all. */
function changedLoansByTx(logs: NotifSourceLog[]): Set<string> {
  const out = new Set<string>();
  for (const log of logs) {
    if (log.eventName !== 'LoanTermsChanged' || !log.transactionHash) continue;
    out.add(`${log.transactionHash}:${toLoanId(log.args.loanId)}`);
  }
  return out;
}

/** The row mapping for one log, or undefined/null for no row. */
function notifMappingOf(log: NotifSourceLog): NotifMapping | null | undefined {
  const variant = NOTIF_ARG_VARIANTS[log.eventName];
  return variant ? variant(log.args) : EVENT_NOTIF_MAP[log.eventName];
}

export function planNotifications(
  chainId: number,
  logs: NotifSourceLog[],
  partiesByLoan: Map<number, LoanParties>,
  blockTimestamps: Map<bigint, number>,
  nowSec: number,
): NotifRow[] {
  const rows: NotifRow[] = [];
  const openedDetails = loanCompanionByLoan(logs, 'LoanInitiatedDetails');
  const openedLegs = loanCompanionByLoan(logs, 'BasketLegsOpened');
  const changedInTx = changedLoansByTx(logs);
  for (const log of logs) {
    const mapping = notifMappingOf(log);
    if (!mapping) continue;
    if (
      log.eventName === 'LoanChangeAgreed' &&
      log.transactionHash &&
      changedInTx.has(`${log.transactionHash}:${toLoanId(log.args.loanId)}`)
    )
      continue;
    // #3719 — a loan opening carries its true terms, from the chain's own
    // events, so the platform tells both parties what was opened whichever
    // website opened it.
    let dataJson: string | null = null;
    if (mapping.kind === 'loan_matched' && log.eventName === 'LoanInitiated') {
      const id = toLoanId(log.args.loanId);
      const bag = loanOpenedTermsData(
        log.args,
        id === null ? null : openedDetails.get(id),
        id === null ? null : openedLegs.get(id),
      );
      dataJson = bag === null ? null : JSON.stringify(bag);
    }
    const change = loanChangeData(log.eventName, log.args);
    if (change !== null) dataJson = JSON.stringify(change);
    if (mapping.kind === 'borrowing_gather') dataJson = JSON.stringify(gatherQueuedData(log.args));
    const sides: ('lender' | 'borrower')[] =
      mapping.recipients === 'both'
        ? ['lender', 'borrower']
        : [mapping.recipients];
    const blockNumber = Number(log.blockNumber);
    const createdAt = blockTimestamps.get(log.blockNumber) ?? nowSec;
    // Self-dedup within this event: a wallet on BOTH sides of the same
    // loan yields one dedup_key twice → collapse. The dedup_key includes
    // loanId so a MULTI-loan event (InternalMatchExecuted) can't collide
    // its legs (same block+logIndex, different loan).
    const seen = new Set<string>();
    for (const loanId of loanIdsOf(log.eventName, log.args)) {
      const parties = partiesByLoan.get(loanId);
      // Gate 1 (Codex #1292 r7) — a lender-sale VEHICLE accept emits a
      // normal `LoanInitiated` for a temporary bookkeeping loan that is
      // excluded from every market surface (`is_sale_vehicle = 1`). A
      // `loan_matched` row would deep-link the buyer/seller to that temp
      // loan; the real secondary-market sale is surfaced by the sale
      // terminal rows (PR2, `LoanSaleCompleted` / `LoanSold`), not here.
      if (mapping.kind === 'loan_matched' && parties?.isSaleVehicle) continue;
      // Gate 2 (Codex #1292 r7) — a TERMINAL-kind row asserts the loan
      // CLOSED (it deep-links to the Claim Center), so only materialize it
      // when the indexer has actually PROJECTED the loan to a terminal
      // status. This suppresses a false "closed" row for a PARTIAL
      // `InternalMatchExecuted` leg — the indexer reduces principal/
      // collateral but leaves status 'active' (only a fully-closed leg
      // flips to 'internal_matched').
      // This gate keys off the END-OF-BATCH projected status — materialize
      // runs after every same-batch status flip — so a properly-handled
      // terminal event (LoanRepaid / LoanDefaulted / swap-to-repay /
      // preclose / offset / refinance / HF liquidation #1293)
      // has already flipped D1 to terminal and passes.
      if (
        TERMINAL_NOTIF_KINDS.has(mapping.kind) &&
        !isTerminalStatus(parties?.status)
      )
        continue;
      for (const { recipient, data } of openingRecipients(log, parties, sides, dataJson)) {
      const dedupKey = `${chainId}:${recipient}:${mapping.kind}:${loanId}:${blockNumber}:${log.logIndex}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      rows.push({
        chainId,
        recipient,
        kind: mapping.kind,
        loanId,
        eventKind: log.eventName,
        blockNumber,
        logIndex: log.logIndex,
        createdAt,
        dedupKey,
        dataJson: data,
      });
      }
    }
  }
  return rows;
}

/**
 * Who a row tells, per side, and the bag each one reads.
 *
 * Every row tells the side's current position holder (`recipientFor`). A
 * loan's opening (#3744) names, per side, both the wallet that took the side
 * as the loan opened (`lenderHolder` / `borrowerHolder`) and the loan record's
 * party (`lender` / `borrower`), the wallet whose vault funded the principal
 * or holds the collateral. They differ when an offer's token changed hands
 * before the fill, and then each is told: the holder as the side's holder,
 * the record party with `recordParty` set to its side in the bag, so the bell
 * says what that wallet's vault did and that another wallet holds the side.
 * A wallet that holds the side is never told as a record party only.
 */
export function openingRecipients(
  log: NotifSourceLog,
  parties: LoanParties | undefined,
  sides: readonly ('lender' | 'borrower')[],
  dataJson: string | null,
): { recipient: string; data: string | null }[] {
  const out: { recipient: string; data: string | null }[] = [];
  const holders = new Set<string>();
  const opening = log.eventName === 'LoanInitiated';
  for (const side of sides) {
    const current = recipientFor(parties, side);
    const atOpen = opening ? addrOf(log.args[side === 'lender' ? 'lenderHolder' : 'borrowerHolder']) : null;
    for (const who of [current, atOpen]) {
      if (who === null || who === ZERO_ADDR || holders.has(who)) continue;
      holders.add(who);
      out.push({ recipient: who, data: dataJson });
    }
  }
  if (!opening) return out;
  for (const side of sides) {
    const record = addrOf(log.args[side]);
    if (record === null || record === ZERO_ADDR || holders.has(record)) continue;
    const bag = dataJson === null ? {} : (JSON.parse(dataJson) as Record<string, unknown>);
    out.push({ recipient: record, data: JSON.stringify({ ...bag, recordParty: side }) });
  }
  return out;
}

/** A decimal string for a whole-number event value; null otherwise. */
function decOf(v: unknown): string | null {
  if (typeof v === 'bigint') return v >= 0n ? v.toString() : null;
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return String(v);
  if (typeof v === 'string' && /^[0-9]+$/.test(v)) return v;
  return null;
}

/** A lowercased address; null otherwise. */
function addrOf(v: unknown): string | null {
  return typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v) ? v.toLowerCase() : null;
}

/** #3808 — the bag a queued gather's row starts with. `state` moves on from
 *  `pending` only through {@link planGatherUpdates}. */
export function gatherQueuedData(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { state: 'pending' };
  const borrowingId = decOf(args.borrowingId);
  const effectiveAt = decOf(args.effectiveAt);
  const setBy = addrOf(args.setBy);
  if (borrowingId !== null) out.borrowingId = borrowingId;
  if (effectiveAt !== null) out.effectiveAt = Number(effectiveAt);
  if (setBy !== null) out.setBy = setBy;
  return out;
}

/** What a later event does to a waiting gather's row. */
export interface GatherUpdate {
  chainId: number;
  loanId: number;
  /** The borrowing the waiting row names; null = any (a later gather of the
   *  same loan replaces whatever was waiting). */
  borrowingId: string | null;
  state: 'joined' | 'cancelled' | 'replaced';
  /** Only rows queued strictly before this event change. */
  blockNumber: number;
  logIndex: number;
  closedAt: number;
  /** The wallet that cancelled, when the event names one. */
  by: string | null;
}

/**
 * #3808 — the in-place updates a scan makes to waiting `borrowing_gather`
 * rows, in chain order: `BorrowingLoanAdded` for the waiting pair marks it
 * joined, `BorrowingGatherCancelled` marks it cancelled, and a later
 * `BorrowingGatherQueued` of the same loan marks any earlier waiting row
 * replaced (the contract overwrites the waiting gather without a cancel
 * event). `BorrowingLoanAdded` into ANY other borrowing also marks a waiting
 * row replaced: every add clears the loan's waiting gather
 * (`LibBorrowing.add` → `clearGather`) and emits only the add, so an
 * immediate gather into C ends a gather still waiting for B (#4096 r7).
 * Pure, for the unit test.
 */
export function planGatherUpdates(
  chainId: number,
  logs: NotifSourceLog[],
  blockTimestamps: Map<bigint, number>,
  nowSec: number,
): GatherUpdate[] {
  const out: GatherUpdate[] = [];
  for (const log of logs) {
    const state =
      log.eventName === 'BorrowingLoanAdded'
        ? 'joined'
        : log.eventName === 'BorrowingGatherCancelled'
          ? 'cancelled'
          : log.eventName === 'BorrowingGatherQueued'
            ? 'replaced'
            : null;
    if (state === null) continue;
    const loanId = toLoanId(log.args.loanId);
    if (loanId === null) continue;
    const at = {
      chainId,
      loanId,
      blockNumber: Number(log.blockNumber),
      logIndex: log.logIndex,
      closedAt: blockTimestamps.get(log.blockNumber) ?? nowSec,
    };
    out.push({
      ...at,
      borrowingId: state === 'replaced' ? null : decOf(log.args.borrowingId),
      state,
      by: state === 'cancelled' ? addrOf(log.args.by) : null,
    });
    // An add clears whatever gather was waiting: after the join above has
    // closed a waiting row for this same borrowing, any row still pending
    // for the loan was waiting for another borrowing and is replaced.
    if (state === 'joined') out.push({ ...at, borrowingId: null, state: 'replaced', by: null });
  }
  return out;
}

/**
 * Apply {@link planGatherUpdates}' updates, in order. Each touches only a row
 * still `pending`, queued before the event, so a re-scan or an archive replay
 * changes nothing twice and a replayed queue cannot reopen a closed row (its
 * INSERT is ignored on the dedup key). Returns the rows changed.
 */
export async function applyGatherUpdates(db: D1Database, updates: GatherUpdate[]): Promise<number> {
  if (updates.length === 0) return 0;
  const stmt = db.prepare(
    `UPDATE notifications
        SET data_json = json_set(COALESCE(data_json, '{}'), '$.state', ?, '$.closedAt', ?, '$.closedBy', ?)
      WHERE chain_id = ? AND kind = 'borrowing_gather' AND loan_id = ?
        AND json_extract(data_json, '$.state') = 'pending'
        AND (? IS NULL OR json_extract(data_json, '$.borrowingId') = ?)
        AND (block_number < ? OR (block_number = ? AND log_index < ?))`,
  );
  const results = await db.batch(
    updates.map((u) =>
      stmt.bind(
        u.state,
        u.closedAt,
        u.by,
        u.chainId,
        u.loanId,
        u.borrowingId,
        u.borrowingId,
        u.blockNumber,
        u.blockNumber,
        u.logIndex,
      ),
    ),
  );
  let changed = 0;
  for (const res of results) changed += res.meta?.changes ?? 0;
  return changed;
}

/** #3719 — each loan's `LoanInitiatedDetails` args in a batch, by loan id.
 *  The opening emits it beside `LoanInitiated` in the same transaction. */
function loanCompanionByLoan(logs: NotifSourceLog[], eventName: string): Map<number, Record<string, unknown>> {
  const out = new Map<number, Record<string, unknown>>();
  for (const log of logs) {
    if (log.eventName !== eventName) continue;
    const id = toLoanId(log.args.loanId);
    if (id !== null && !out.has(id)) out.set(id, log.args);
  }
  return out;
}

/** #3719 — the platform's own contracts on a chain (lowercased): an approval
 *  of one of them over a position token lowers nobody's protection. */
function platformAddresses(chainId: number): Set<string> {
  const d = getDeployment(chainId);
  const out = new Set<string>();
  if (d?.diamond) out.add(d.diamond.toLowerCase());
  if (d?.positionNFT) out.add(d.positionNFT.toLowerCase());
  return out;
}

/**
 * Materialize inbox rows for a scan's logs. Returns the number of rows
 * inserted.
 *
 * A failed INSERT propagates (Codex #2489 r3). The scan itself stays
 * fail-open — its caller catches, because the authoritative
 * `activity_events` / `loans` writes already succeeded and a derived row
 * must never wedge the cursor — but the `notified` watermark must not
 * advance over rows that never landed: a one-shot row (a reward's final
 * notice, a loan's close-out) has no later event to re-derive it from in a
 * scan, so swallowing the failure here lost it for good. The watermark's
 * owner replays the gap from the archive instead
 * ({@link replayNotificationsFromArchive}). A failed loan-PARTY lookup
 * propagates the same way (Codex #2489 r8) — AFTER the owner rows are written,
 * which never depend on it: the loan rows it would have planned (a close-out,
 * a default, a match) are one-shot too, so a scan that silently omitted them
 * and let the watermark pass lost them for good. The watermark holds and the
 * archive replays the scan; INSERT OR IGNORE keeps the owner rows single.
 */
export async function materializeNotifications(
  db: D1Database,
  chainId: number,
  logs: NotifSourceLog[],
  blockTimestamps: Map<bigint, number>,
  nowSec: number,
): Promise<number> {
  // Owner-addressed rows (RL-3) need no lookup, so they are planned first and
  // never depend on the loan path below — a failed party lookup must not cost
  // a reward owner their pre-expiry notice.
  const rows = planOwnerNotifications(chainId, logs, blockTimestamps, nowSec);
  // #4534 step 3b — the reserve refill's rows name their owner the same way.
  rows.push(...planReserveRefillNotifications(chainId, logs, blockTimestamps, nowSec));
  // #3719 — the terms and protection rows name their wallet in the event,
  // so they need no lookup either.
  rows.push(
    ...planTermsAlertNotifications(chainId, logs, { platform: platformAddresses(chainId) }, blockTimestamps, nowSec),
  );

  const worthy = logs.filter((l) => l.eventName in EVENT_NOTIF_MAP);
  const loanIds = [
    ...new Set(worthy.flatMap((l) => loanIdsOf(l.eventName, l.args))),
  ];
  let partiesFailed = false;
  if (loanIds.length > 0) {
    const partiesByLoan = await loadLoanParties(db, chainId, loanIds);
    if (partiesByLoan !== null) {
      // The details companions ride along so a loan opening carries its terms.
      const details = logs.filter((l) => LOAN_OPENED_COMPANIONS.has(l.eventName));
      rows.push(...planNotifications(chainId, [...worthy, ...details], partiesByLoan, blockTimestamps, nowSec));
    } else {
      partiesFailed = true;
    }
  }
  const inserted = rows.length === 0 ? 0 : await insertNotificationRows(db, rows);
  // #3808 — after the inserts, so a gather queued and completed in one scan
  // lands and is then closed.
  await applyGatherUpdates(db, planGatherUpdates(chainId, logs, blockTimestamps, nowSec));
  if (partiesFailed) {
    throw new Error(
      `loan-party lookup failed for ${loanIds.length} loan(s): the loan rows were not planned — the notified watermark holds and the archive replays this scan`,
    );
  }
  return inserted;
}

// ─── #2489 r3 — the `notified` watermark means what it says ──────────────────

/** Blocks one archive replay covers at most, so a long gap is drained over
 *  several ticks rather than in one unbounded read. */
export const NOTIFIED_REPLAY_MAX_BLOCKS = 20_000n;

/** What the watermark's owner does on one tick — pure, pinned by the tests.
 *  `prev` is the stored watermark (null: never stamped); `through` the block
 *  the tick is complete to (`scanTo`, or the cursor on a quiet tick);
 *  `scanFrom` the first block THIS tick scanned (null on a quiet tick);
 *  `wroteOk` whether this tick's own insert succeeded. Any block in
 *  `(prev, scanFrom)` — or `(prev, through]` when the insert failed — has
 *  archived events whose rows may be missing, so it is replayed before the
 *  stamp. A never-stamped chain replays no HISTORY (on a restored
 *  environment the archive is whole and the inbox is deliberately empty, and
 *  replaying would re-mint every old row), but it does not get to skip its
 *  own failure either (Codex #2489 r4, r6): a failed insert HOLDS the
 *  watermark below the scan ({@link notifiedFloor}) — the replay starts
 *  there, and when the replay fails too, `holdAt` is what the caller writes
 *  instead, so the failure is on record whether or not a stamp existed. */
export interface NotifiedPlan {
  replayAfter?: bigint;
  replayThrough?: bigint;
  stampTo: bigint;
  /** Write THIS if the replay fails: the stored watermark (or none) sits above
   *  a scan whose rows failed, and must be lowered to just below it. */
  holdAt?: bigint;
}

/**
 * Where a FAILED insert pins the watermark: just below the scan, because
 * nothing from `scanFrom` on is proven — whatever the stored watermark says
 * (a re-scan below it included) and whether or not one exists. Null when the
 * tick proves nothing about the floor (insert ok, or a quiet tick) or the
 * stored watermark already sits at or below it. ONE rule for the head pass
 * ({@link planNotifiedWatermark}) and for a catch-up pass short of the head,
 * which stamps nothing forward but must still remember its failure
 * (Codex #2489 r6): a never-stamped chain's multi-tick catch-up used to lose
 * a mid-way failure entirely, and the head pass then stamped straight
 * through it.
 */
/** The proven-written frontier the replay planner starts from: the HIGHER of
 *  the keeper-facing stamp and the written cursor (null only when neither
 *  exists). Pure, for the unit test. */
export function notifiedFrontier(stamp: bigint | null, written: bigint | null): bigint | null {
  if (stamp === null) return written;
  if (written === null) return stamp;
  return stamp > written ? stamp : written;
}

export function notifiedFloor(prev: bigint | null, scanFrom: bigint | null, wroteOk: boolean): bigint | null {
  if (wroteOk || scanFrom === null) return null;
  const floor = scanFrom - 1n;
  return prev === null || floor < prev ? floor : null;
}

export function planNotifiedWatermark(
  prev: bigint | null,
  through: bigint,
  scanFrom: bigint | null,
  wroteOk: boolean,
  maxBlocks: bigint = NOTIFIED_REPLAY_MAX_BLOCKS,
): NotifiedPlan {
  const hold = notifiedFloor(prev, scanFrom, wroteOk);
  const base = hold ?? prev;
  // Never stamped and nothing failed: no history.
  if (base === null) return { stampTo: through };
  const tail = hold === null ? {} : { holdAt: hold };
  const gapEnd = wroteOk && scanFrom !== null ? scanFrom - 1n : through;
  if (base >= gapEnd) return { stampTo: through, ...tail };
  const replayThrough = base + maxBlocks < gapEnd ? base + maxBlocks : gapEnd;
  return { replayAfter: base, replayThrough, stampTo: replayThrough === gapEnd ? through : replayThrough, ...tail };
}

/** The events beside `LoanInitiated` that the opening row's terms are read
 *  from: the loan's details and, for a basket loan, its assets (#4537). */
const LOAN_OPENED_COMPANIONS: ReadonlySet<string> = new Set(['LoanInitiatedDetails', 'BasketLegsOpened']);

/** The kinds the planners act on — the only archive rows a replay re-plans. */
const REPLAYED_KINDS: ReadonlySet<string> = new Set([
  ...Object.keys(EVENT_NOTIF_MAP),
  ...Object.keys(EVENT_OWNER_NOTIF_MAP),
  // #3719 — the terms and protection rows, and the loan-opened details the
  // `loan_matched` row's terms bag is read from.
  ...TERMS_ALERT_EVENTS,
  // The vault's manager or recovery change: the archive holds it since the
  // vault-event scan writes the emitter-checked rows (vaultEventScan.ts).
  'ProtectionRoleChanged',
  // #4890 — every protection step written as a `protection_step` row: the
  // vault's own (emitter-checked, like the role change) and the Diamond's.
  ...PROTECTION_STEP_ROW_EVENTS,
  ...LOAN_OPENED_COMPANIONS,
  // #3808 — the events that close a waiting gather's row.
  'BorrowingLoanAdded',
  'BorrowingGatherCancelled',
]);

/**
 * `activity_events.args_json` back to the shape the planners read. The
 * archive's one writer (`serializeArgs` in chainIndexer.ts) maps every bigint
 * to its decimal string and nothing else to one — addresses are hex, the rest
 * stay JSON numbers, booleans and strings — so a decimal string is a bigint,
 * exactly. Without this `toLoanId` reads a string id as null and a replay
 * would drop every loan row while reporting success.
 */
export function reviveArchiveArgs(argsJson: string): Record<string, unknown> {
  return JSON.parse(argsJson, (_k, v) => (typeof v === 'string' && /^-?\d+$/.test(v) ? BigInt(v) : v)) as Record<
    string,
    unknown
  >;
}

/**
 * Re-derive the inbox rows for every notification-worthy event the archive
 * holds in `(afterBlock, throughBlock]` and insert them (INSERT OR IGNORE: a
 * row that did land is untouched). The archive is the authoritative record
 * the rows derive from, so this makes the `notified` watermark a promise the
 * indexer keeps rather than a stamp it writes. Throws when the insert fails,
 * so the caller leaves the watermark where it was.
 */
export async function replayNotificationsFromArchive(
  db: D1Database,
  chainId: number,
  afterBlock: bigint,
  throughBlock: bigint,
  nowSec: number,
): Promise<number> {
  const { logs, blockTimestamps } = await archivedLogs(db, chainId, afterBlock, throughBlock);
  if (logs.length === 0) return 0;
  return materializeNotifications(db, chainId, logs, blockTimestamps, nowSec);
}

/** The notification-worthy events the archive holds in
 *  `(afterBlock, throughBlock]`, in chain order, with their blocks' times. */
async function archivedLogs(
  db: D1Database,
  chainId: number,
  afterBlock: bigint,
  throughBlock: bigint,
): Promise<{ logs: NotifSourceLog[]; blockTimestamps: Map<bigint, number> }> {
  const logs: NotifSourceLog[] = [];
  const blockTimestamps = new Map<bigint, number>();
  // A STATIC statement, filtered by kind in code rather than by an
  // interpolated `IN (...)`: the SQL schema guard checks every static
  // statement against the real migrated schema, and this path runs only over an
  // UNPROVEN range (a failed insert, or a pass that could not prove its rows —
  // never a routine catch-up, whose written frontier the planner starts
  // from), so reading the window's
  // other kinds costs nothing that matters.
  const rows = await db
    .prepare(
      `SELECT kind, args_json, block_number, log_index, block_at, tx_hash FROM activity_events
        WHERE chain_id = ? AND block_number > ? AND block_number <= ?
        ORDER BY block_number, log_index`,
    )
    .bind(chainId, Number(afterBlock), Number(throughBlock))
    .all<{
      kind: string;
      args_json: string;
      block_number: number;
      log_index: number;
      block_at: number;
      tx_hash: string | null;
    }>();
  for (const r of rows.results ?? []) {
    if (!REPLAYED_KINDS.has(r.kind)) continue;
    const blockNumber = BigInt(r.block_number);
    logs.push({
      eventName: r.kind,
      args: reviveArchiveArgs(r.args_json),
      blockNumber,
      logIndex: r.log_index,
      transactionHash: r.tx_hash,
    });
    blockTimestamps.set(blockNumber, r.block_at);
  }
  return { logs, blockTimestamps };
}

/**
 * The inbox rows of protection steps that were read late (`vaultEventGaps.ts`):
 * the rows a scan would have written, with the event's own time and key, but
 * placed at `asOfBlock`, the block the inbox is complete to. The app counts a
 * row unread when it stands above the last one seen, so a row placed at its
 * own older block would arrive already read.
 *
 * The steps are planned beside the events the archive already holds for the
 * same blocks, since what one transaction says is read together: a step the
 * platform's own event already told in the same transaction (a protection
 * switched off) is not told a second time.
 */
export async function materializeLateSteps(
  db: D1Database,
  chainId: number,
  logs: readonly NotifSourceLog[],
  blockTimestamps: Map<bigint, number>,
  asOfBlock: bigint,
  nowSec: number,
): Promise<number> {
  if (logs.length === 0) return 0;
  const blocks = logs.map((l) => Number(l.blockNumber));
  const archived = await archivedLogs(db, chainId, BigInt(Math.min(...blocks)) - 1n, BigInt(Math.max(...blocks)));
  const switchOff = (l: NotifSourceLog) => `${String(l.transactionHash).toLowerCase()}:${String(l.args.account).toLowerCase()}`;
  const told = new Set(
    archived.logs.filter((l) => l.eventName === 'ProtectionApplied' && l.args.enabled === false && l.transactionHash).map(switchOff),
  );
  const late = logs.filter((l) => !(l.eventName === 'ProtectionDisabled' && told.has(switchOff(l))));
  const position = (block: bigint | number, logIndex: number) => `${block}:${logIndex}`;
  const own = new Set(late.map((l) => position(l.blockNumber, l.logIndex)));
  const context = archived.logs.filter((l) => !own.has(position(l.blockNumber, l.logIndex)));
  const rows = planTermsAlertNotifications(
    chainId,
    [...context, ...late].sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex),
    { platform: platformAddresses(chainId) },
    blockTimestamps,
    nowSec,
  )
    .filter((r) => own.has(position(r.blockNumber, r.logIndex)))
    .map((r) => ({ ...r, blockNumber: Number(asOfBlock), logIndex: DERIVED_LOG_INDEX }));
  return rows.length === 0 ? 0 : insertNotificationRows(db, rows);
}

/**
 * Pure planner for the OWNER-addressed rows (RL-3, exported for the unit
 * test): one row per source event, to the lowercased `user` the event names.
 * It lives in `@vaipakam/lib/rewardOwnerNotifications` (#3207) because the
 * connected app's e2e indexer stub derives the bell's reward rows from the
 * local chain's real logs with the same rule, so the Anvil drive that proves
 * the claim-horizon safeguard tests THIS planner rather than a copy of it.
 * See that module for the dedup and `data_json` rules.
 */
export function planOwnerNotifications(
  chainId: number,
  logs: NotifSourceLog[],
  blockTimestamps: Map<bigint, number>,
  nowSec: number,
): NotifRow[] {
  return planSharedOwnerNotifications(chainId, logs, blockTimestamps, nowSec);
}

/**
 * Both sides of each loan, for deciding who an inbox row is FOR.
 *
 * Factored out of `materializeNotifications` when the reconciliation pass
 * needed the same lookup (#2190 r2 `4006071734`). It carries a hard-won
 * detail worth not copying: D1 caps a statement at 100 bound parameters, so
 * a catch-up touching >99 distinct loans would blow the limit, throw, and —
 * fail-open — skip those rows forever, with the cursor already advanced
 * (Codex #1292 r1).
 *
 * That cap now lives in `@vaipakam/lib/d1Binds` rather than as a local `90`
 * here (#2234). This comment is where the repository's knowledge of it was
 * written down, and it stayed local knowledge: two other files copied the
 * number and two more never learned it at all. The chunker subtracts this
 * statement's own fixed binds, so the width follows the `WHERE` clause
 * instead of a reader having to check that it still does.
 *
 * Returns `null` when the lookup itself failed, which callers treat as "write
 * nothing this pass" rather than "this loan has no parties".
 */
async function loadLoanParties(
  db: D1Database,
  chainId: number,
  loanIds: number[],
): Promise<Map<number, LoanParties> | null> {
  const partiesByLoan = new Map<number, LoanParties>();
  try {
    for (const c of chunkD1InList(loanIds, { before: [chainId] })) {
      const res = await db
        .prepare(
          `SELECT loan_id, lender, borrower, lender_current_owner, borrower_current_owner,
                  status, is_sale_vehicle
             FROM loans
            WHERE chain_id = ? AND loan_id IN (${c.placeholders})`,
        )
        .bind(...c.binds)
        .all<{
          loan_id: number;
          lender: string | null;
          borrower: string | null;
          lender_current_owner: string | null;
          borrower_current_owner: string | null;
          status: string | null;
          is_sale_vehicle: number | null;
        }>();
      for (const r of res.results ?? []) {
        partiesByLoan.set(r.loan_id, {
          lender: r.lender,
          borrower: r.borrower,
          lenderCurrentOwner: r.lender_current_owner,
          borrowerCurrentOwner: r.borrower_current_owner,
          status: r.status,
          isSaleVehicle: (r.is_sale_vehicle ?? 0) === 1,
        });
      }
    }
  } catch (err) {
    console.error('[notifications] party lookup failed', redactedError(err));
    return null;
  }
  return partiesByLoan;
}

/**
 * The row status a repair writes → the inbox kind both holders get.
 *
 * ONLY WHERE THE OUTCOME IS SUBSTANTIATED (#2190 r4 `4007360351`). A first
 * version mapped `settled` and `internal_matched` to `loan_repaid`, whose
 * copy tells the holder the loan was fully repaid. For an internal match
 * that is simply the wrong label when the right one already exists; for
 * `settled` it is an unsupported financial claim, because on-chain
 * `Settled` says the claims are done and NOT how the loan ended — a
 * repair, default or forced sale all reach it.
 *
 * `settled` therefore maps to `loan_ended`, which asserts only that the
 * loan is over. An earlier revision mapped it to NOTHING, reasoning that
 * inventing a kind was a wording decision rather than a reconciliation
 * change. Review was right that this is the wrong trade (#2190 r6
 * `4007752741`): the repo's own rule is that an unstated unknown is a
 * defect, and both holders knowing their position ended — with the pass
 * declining to say how — beats them knowing nothing because the pass could
 * not say everything.
 *
 * A status with no mapping at all still writes nothing and is logged, so a
 * future enum member cannot quietly acquire a guessed outcome.
 */
const RECONCILED_STATUS_NOTIF_KIND: Readonly<Record<string, NotifKind>> = {
  repaid: 'loan_repaid',
  defaulted: 'loan_defaulted',
  internal_matched: 'internal_matched',
  // Says only that it ended. See `loan_ended` in NOTIF_KINDS.
  settled: 'loan_ended',
};

/**
 * The `log_index` for ANY row derived from D1 state rather than from a log.
 *
 * A sentinel ABOVE any real per-block log index. The feed and the client's
 * read-state cursor both order by `(block_number, log_index, id)`, and a
 * real log in the same head block can carry a log index above zero — so a
 * derived row placed at 0, or at -1, sorts OLDER than an already-seen event
 * row in that block and is silently treated as already read. Blocks hold
 * nowhere near a million logs, so this keeps a head-stamped derived row
 * strictly newest within its block.
 *
 * This lives here rather than beside one of its users because it has now
 * been needed twice. The calendar sweep found it first (Codex #1298 r2) and
 * the #2101 repair reintroduced the identical defect with `-1` (#2190 r5
 * `4007500676`) — a per-caller constant is a rule each new derived-row
 * writer has to rediscover, and one of them already failed to.
 */
export const DERIVED_LOG_INDEX = 1_000_000;

/** Marks a row derived by the #2101 repair rather than by an event.
 *
 *  Re-exported from `@vaipakam/lib`, where the DEFINITION lives so the app
 *  that renders the provenance and the Worker that writes it cannot drift
 *  apart — a rename here with a literal on the reading side fails silently,
 *  the row rendering as a plain announcement (#2190 r5 `4007500682`). */
export { NOTIF_EVENT_KIND_RECONCILED as RECONCILED_EVENT_KIND } from '@vaipakam/lib/notificationProvenance';
import { NOTIF_EVENT_KIND_RECONCILED } from '@vaipakam/lib/notificationProvenance';
import {
  REWARD_OWNER_NOTIF_MAP,
  planOwnerNotifications as planSharedOwnerNotifications,
} from '@vaipakam/lib/rewardOwnerNotifications';
import { RESERVE_REFILL_NOTIF_MAP, planReserveRefillNotifications } from '@vaipakam/lib/reserveRefillNotifications';
import {
  PROTECTION_STEP_ROW_EVENTS,
  TERMS_ALERT_EVENTS,
  loanOpenedTermsData,
  planTermsAlertNotifications,
} from '@vaipakam/lib/termsAlertNotifications';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { chunkD1InList } from '@vaipakam/lib/d1Binds';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { basketSettlementForm } from '@vaipakam/lib/basketSettlementKind';

/**
 * Inbox rows for terminals the repair found rather than an event announced
 * (#2190 r2 `4006071734`).
 *
 * Without this the holders of a ghost position get NO terminal row at all:
 * the event was missed for good, so `materializeNotifications` never sees
 * it, and the repair corrects the position while the inbox stays silent
 * forever. The promise the notification surface makes is a terminal outcome
 * for both holders, and a correction is the only chance left to keep it.
 *
 * WHAT THESE ROWS DO NOT CLAIM. The repair cannot know WHEN the loan ended —
 * it reads the state at a safe head and has no way back to the block the
 * terminal actually landed in — so nothing here is dated to the ending.
 * `created_at` is the moment the platform found out, which is true, and is
 * the same meaning the cron-derived calendar rows already carry.
 * `event_kind` says `Reconciled` rather than naming an event nobody saw, and
 * `log_index` is -1 because there is no log. The block recorded is the safe
 * head the state was observed at, which also sorts the row as current in the
 * chain-ordered feed — correct here, since the news is now: a two-month-old
 * default buried two months back in the feed would be no notification at all.
 *
 * PLANNED, NOT WRITTEN, and that is the fix for #2190 r4 `4007360360`. An
 * earlier version wrote these rows AFTER the repair had committed, so a
 * failed insert — or an isolate that died in between — left the position
 * corrected and the inbox permanently silent: the row is no longer live, so
 * no later pass can rediscover the repair and try again. The caller now
 * commits these statements in the SAME transaction as the repair, which is
 * the same answer round 3 reached for the side tables and for the same
 * reason.
 */
export async function planReconciledNotifications(
  db: D1Database,
  chainId: number,
  repaired: ReadonlyArray<{ loanId: number; to: string }>,
  observedBlock: number,
  nowSec: number,
  /** Chain-verified current holders, when the caller resolved them. A side
   *  given as `null` is NOT substantiated and gets no row — see
   *  `resolveCurrentHolders`. Omitted entirely, the stored columns are used,
   *  which is right for a caller that has no reason to distrust them. */
  verifiedHolders?: { lender: string | null; borrower: string | null },
): Promise<NotifRow[]> {
  if (repaired.length === 0) return [];
  const partiesByLoan = await loadLoanParties(
    db,
    chainId,
    repaired.map((r) => r.loanId),
  );
  if (partiesByLoan === null) {
    // THROWS rather than returning an empty plan (#2190 r6 `4007588172`).
    // A transient D1 failure and "this loan has no recipients" are opposite
    // facts, and collapsing them let the repair commit while the rows it
    // owes were dropped — after which the loan leaves the live set and
    // nothing retries. The caller's per-row catch leaves the row untouched
    // and the rotation returns to it, which is the outcome a failed lookup
    // should have.
    throw new Error(`[notifications] party lookup failed for chain ${chainId}`);
  }

  const rows: NotifRow[] = [];
  /** Repaired loans whose outcome this pass cannot label honestly. */
  const unlabelled: number[] = [];
  for (const { loanId, to } of repaired) {
    const kind = RECONCILED_STATUS_NOTIF_KIND[to];
    if (!kind) {
      unlabelled.push(loanId);
      continue;
    }
    const parties = partiesByLoan.get(loanId);
    // A sale-vehicle loan is bookkeeping, not a position anyone holds —
    // the same exclusion the event path applies.
    if (parties?.isSaleVehicle) continue;
    const seen = new Set<string>();
    for (const side of ['lender', 'borrower'] as const) {
      // A verified holder REPLACES the stored one, and a verified `null`
      // withholds the notice rather than falling back to it: the fallback
      // is the stale column the verification exists to distrust.
      const recipient = verifiedHolders
        ? verifiedHolders[side]
        : recipientFor(parties, side);
      if (!recipient) continue;
      // The KEY keeps its own fixed `-1:-1` tail and does NOT follow the
      // stored ordering position: it must be stable per (recipient, kind,
      // loan) so a re-run at a different head cannot duplicate the row,
      // which is a separate concern from where the row sorts in the feed.
      const dedupKey = `${chainId}:${recipient}:${kind}:${loanId}:-1:-1`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      rows.push({
        chainId,
        recipient,
        kind,
        loanId,
        eventKind: NOTIF_EVENT_KIND_RECONCILED,
        blockNumber: observedBlock,
        // NOT -1. See `DERIVED_LOG_INDEX`: at the same block as an event the
        // holder has already seen, a lower index sorts OLDER and the client
        // treats this notice as already read — silently defeating the one
        // thing it exists to do.
        logIndex: DERIVED_LOG_INDEX,
        createdAt: nowSec,
        dedupKey,
      });
    }
  }
  if (unlabelled.length > 0) {
    console.warn(
      `[notifications] chain ${chainId}: repaired loan(s) ${unlabelled.join(', ')} ` +
        `reached a status with no inbox mapping — no row written rather than a ` +
        `guessed outcome`,
    );
  }
  return rows;
}

/** The INSERT for one planned inbox row, for a caller that must commit it
 *  inside a transaction of its own. `INSERT OR IGNORE`, like the batched
 *  writer, so a replay writes nothing twice. */
export function notificationInsertStatement(
  db: D1Database,
  r: NotifRow,
  /** When given, the row is inserted ONLY if the loan carries exactly this
   *  terminal fingerprint — see `repairFingerprint` on why a repair's notice
   *  must self-gate inside its own transaction. */
  onlyIfRepaired?: RepairFingerprint,
): D1PreparedStatement {
  const binds = [
    r.chainId,
    r.recipient,
    r.kind,
    r.loanId,
    r.eventKind,
    r.blockNumber,
    r.logIndex,
    r.createdAt,
    r.dedupKey,
  ];
  // BOTH forms written out in full rather than sharing an interpolated
  // column list: `sqlSchemaGuard` can only check a statement it can read as
  // a static string, and its own note says to make a new statement static
  // rather than raise the skip pin. The duplication is the price of staying
  // inside the guard, and the guard is what proves these columns exist.
  if (!onlyIfRepaired) {
    return db
      .prepare(
        `INSERT OR IGNORE INTO notifications
           (chain_id, recipient, kind, loan_id, event_kind,
            block_number, log_index, created_at, dedup_key)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(...binds);
  }
  return db
    .prepare(
      `INSERT OR IGNORE INTO notifications
         (chain_id, recipient, kind, loan_id, event_kind,
          block_number, log_index, created_at, dedup_key)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
        WHERE EXISTS (
          SELECT 1 FROM loans
           WHERE chain_id = ? AND loan_id = ?
             AND status = ? AND terminal_by_repair = 1 AND updated_at = ?
        )`,
    )
    .bind(
      ...binds,
      onlyIfRepaired.chainId,
      onlyIfRepaired.loanId,
      onlyIfRepaired.status,
      onlyIfRepaired.updatedAt,
    );
}

/**
 * The exact shape a repair's own compare-and-set leaves on the loan row.
 *
 * A repair's notice must NOT be written when the CAS matched nothing
 * (#2190 r6 `4007588180`): another ingest writer may have terminalized the
 * row between selection and the batch — the very race the CAS exists for —
 * and the holders would then get a "we found this by checking" notice for a
 * correction this pass did not make, probably beside the event path's own
 * more specific one.
 *
 * The side-table DELETES stay unconditional, and the difference is not
 * inconsistency: what licenses a delete is the loan being closed, which is
 * true whoever closed it, while what licenses this notice is THIS pass
 * having been the one to discover it.
 *
 * D1 offers no "did the previous statement in this batch match" primitive,
 * and splitting the batch would give back the atomicity round 3 established.
 * So the insert self-gates on what the CAS writes: the status, this pass's
 * own `updated_at` second, and `terminal_by_repair = 1` — an EXPLICIT marker
 * only the repair's UPDATE sets, and every other terminal writer clears
 * (#2476 r12, migration 0060). Earlier revisions inferred the repair from
 * the row's shape — a NULL `terminal_at`, then a NULL `terminal_block` too —
 * and each inference was broken by a legitimate writer producing the same
 * shape (an event whose block time could not be read; the ledger heal
 * settling with its provenance unconfirmed). A marker only the repair writes
 * cannot be imitated that way. The residual is stated: a repair's own row,
 * rewritten by the repair of another pass in the same second, would match —
 * and that notice would still be a repair's.
 */
export interface RepairFingerprint {
  chainId: number;
  loanId: number;
  status: string;
  /** The repair's own `updated_at`. It replaced the terminal block and time
   *  when those stopped being written at all — a repair cannot know when a
   *  loan ended, so it now records NULL there rather than the moment it
   *  looked (#2190 r6 `4005830713`). `updated_at` is still this pass's own
   *  second, which is what the gate needs. */
  updatedAt: number;
}

/**
 * Set-based idempotent INSERT of planned inbox rows — shared by the
 * event materializer above and the cron calendar sweep
 * (calendarNotifications.ts). Throws on a D1 failure; callers wrap in
 * their own fail-open try/catch. Returns the number of rows actually
 * inserted (INSERT OR IGNORE re-runs count 0).
 *
 * ONE STATEMENT PER CHUNK, NOT ONE PER ROW (#2479 r2 `4267041957`). D1
 * counts every statement inside a `batch()` against its per-invocation
 * query ceiling (50 on the free tier — see `subrequestBudget.ts`), so a
 * statement per recipient row let one busy tick (a backlog of two-sided
 * grace rows, a catch-up scan) submit thousands of queries and have the
 * whole batch refused before any dedup key landed — retried, and refused,
 * on every later tick. Each chunk is instead a single
 * `INSERT … SELECT FROM json_each(?)` over a JSON array of row tuples: one
 * bound parameter, one query, whatever the row count. The chunk bounds
 * the size of that one parameter, not the statement count.
 *
 * All chunks go in one `batch()`, so the write is one subrequest and is
 * all-or-nothing, which INSERT OR IGNORE makes safe to retry.
 */
export async function insertNotificationRows(
  db: D1Database,
  rows: NotifRow[],
): Promise<number> {
  if (rows.length === 0) return 0;
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO notifications
       (chain_id, recipient, kind, loan_id, event_kind,
        block_number, log_index, created_at, dedup_key, data_json)
     SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'),
            json_extract(value, '$[2]'), json_extract(value, '$[3]'),
            json_extract(value, '$[4]'), json_extract(value, '$[5]'),
            json_extract(value, '$[6]'), json_extract(value, '$[7]'),
            json_extract(value, '$[8]'), json_extract(value, '$[9]')
       FROM json_each(?)`,
  );
  // ~200 bytes a row (more with RL-3's `data_json`, the tenth element — a
  // JSON string or null, which `json_extract` returns as TEXT or NULL), so
  // 500 rows keep each bound JSON parameter well inside D1's 2 MB value
  // ceiling. 4,000 rows is 8 queries.
  const INSERT_CHUNK = 500;
  const batch = [];
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const tuples = rows.slice(i, i + INSERT_CHUNK).map((r) => [
      r.chainId,
      r.recipient,
      r.kind,
      r.loanId,
      r.eventKind,
      r.blockNumber,
      r.logIndex,
      r.createdAt,
      r.dedupKey,
      r.dataJson ?? null,
    ]);
    batch.push(stmt.bind(JSON.stringify(tuples)));
  }
  const results = await db.batch(batch);
  let inserted = 0;
  for (const res of results) inserted += res.meta?.changes ?? 0;
  return inserted;
}
