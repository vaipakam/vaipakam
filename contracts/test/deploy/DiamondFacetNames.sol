// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  DiamondFacetNames
 * @notice Single source of truth for the set of facets cut into the
 *         Vaipakam Diamond — consumed by every test in the `test/deploy/`
 *         deploy-sanity suite so the suite's facet lists cannot drift
 *         apart from one another.
 *
 * @dev    Mirrors the `cuts[]` array of `script/DeployDiamond.s.sol`.
 *         When a facet is added to or removed from the Diamond, update
 *         `cutFacetNames()` here — and only here — and both the EIP-170
 *         size guardrail and the selector-coverage guardrail pick the
 *         change up. Keeping the list in one place is deliberate: a
 *         per-test hand-list would let a facet escape one guardrail
 *         while still passing the other.
 *
 *         `DiamondCutFacet` is intentionally NOT in this list: it is
 *         installed by the `VaipakamDiamond` constructor, not via a
 *         `_get*Selectors()` cut list. `FacetSizeLimitTest` size-checks
 *         it as an explicit extra; `SelectorCoverageTest` does not
 *         selector-check it (it has no hand-maintained cut list that
 *         could drift).
 */
abstract contract DiamondFacetNames {
    /// @dev The 42 facets cut into the Diamond by `DeployDiamond.run()`.
    ///      (37 → 38 in T-086 step 5 with `PrepayListingFacet`;
    ///      38 → 39 in T-086 step 6 with `NFTPrepayListingFacet`;
    ///      39 → 40 in T-086 Round-5 Block B with
    ///      `NFTPrepayDutchListingFacet`;
    ///      40 → 41 in T-086 Round-6 / Block D (#345) with
    ///      `NFTPrepayListingAtomicFacet`;
    ///      41 → 42 in T-086 Round-7 (#355) with
    ///      `NFTPrepayAutoListFacet`;
    ///      49 → 50 in T-087 Sub 3.B with `IntentDispatchFacet`;
    ///      54 → 55 in #393 v1 with `LenderIntentFacet`;
    ///      55 → 56 in #398 v1.5 with `AggregatorAdapterFactoryFacet`;
    ///      56 → 57 in #399 v2.5 with `BackstopFacet`;
    ///      57 → 58 in #633 with `RiskSplitLiquidationFacet` (split-route
    ///      HF liquidator carved out of `RiskFacet` for EIP-170 headroom);
    ///      58 → 59 in #394 with `NumeraireConfigFacet` (numeraire / PAD /
    ///      periodic-interest config carved out of `ConfigFacet` for
    ///      EIP-170 headroom, Codex #647);
    ///      59 → 60 in #671 with `RiskAccessFacet` (self-sovereign
    ///      progressive risk-access setters + EIP-712 self-submit +
    ///      views; dedicated facet keeps the verify path off
    ///      ProfileFacet and within EIP-170);
    ///      60 → 61 in #1104 with `RiskPreviewFacet` (the read-only preview
    ///      cluster + the two cross-facet gate asserts split off
    ///      `RiskAccessFacet` for EIP-170 header room);
    ///      72 → 73 in #1780 with `EarlyWithdrawalDirectFacet` (the direct
    ///      lender-exit route split off `EarlyWithdrawalFacet`, which had 30
    ///      bytes of EIP-170 headroom left — less than one cross-facet
    ///      call);
    ///      73 → 74 in #1434 with `RewardHorizonSweepFacet` (the
    ///      permissionless claim-horizon sweep — expiry shares the
    ///      ShareOfPool day engine, and neither reward facet had the
    ///      EIP-170 headroom to carry the ~12.8 KB it costs);
    ///      74 → 75 in #1835 with `OfferAcceptFeeFacet` (the borrower-LIF
    ///      charge + net delivery split off `OfferAcceptFacet`, which had
    ///      164 bytes of EIP-170 headroom left — again less than one
    ///      cross-facet call, the same condition as #1780 above).)
    ///      75 → 76 in #1204 with `PerkFacet` (the spend-gated perk
    ///      channel: a fund-moving purchase entry point with its own
    ///      storage and admin surface, so its own facet rather than growth
    ///      on a host whose concern it does not share).
    ///      76 → 77 in #1569 with `RewardBroadcastFacet` (the broadcast
    ///      cluster split off `RewardAggregatorFacet`, which had 32 bytes
    ///      of EIP-170 headroom — far less than one cross-facet call, the
    ///      same condition as #1780 at 30 and #1835 at 164).
    ///      87 → 88 in #2416 with `SwapToRepayPartialFacet` (the partial
    ///      swap-to-repay route split off `SwapToRepayFacet`, which had 73
    ///      bytes of EIP-170 headroom — less than the refinance-request
    ///      guard #2407 has to add to that route).
    ///      88 → 93 with the #1566 build stack's five: `RewardStagingDomainFacet`,
    ///      `RewardClosureFacet`, `RewardEraFacet`, `ServiceCapacityFacet` and
    ///      `OfferMatchIntentFacet`.
    ///      93 → 94 with `FallbackCustodyFacet` (#1566 slice 2 — the fallback
    ///      entry, retry swap and disposal hosted once).
    ///      94 → 95 with `SwapAttemptFacet` (#2472 — each failover swap
    ///      attempt in a frame of its own, so a partial fill unwinds alone).
    ///      95 → 96 with `TreasuryFeeFacet` (#2440 — every fee drawn from a
    ///      payer's wallet or a user's vault into the treasury, measured and
    ///      accrued once).
    ///      96 → 97 with `NumeraireValueFacet` (#2419 — the one 1e18
    ///      valuation rule, self-called by RiskFacet and the LibRiskMath
    ///      inliners).
    ///      97 → 98 with `NotificationFeeFacet` (#2769 — the paid-notification
    ///      charge and the wallet's consent to it, moved off LoanFacet and
    ///      ProfileFacet).
    ///      98 → 99 with `ForcedSaleFacet` (#2795 — the one forced-sale rule:
    ///      sized to the debt, lender first; self-called by RepayPeriodicFacet).
    ///      99 → 100 with `RateModelFacet` (#2748 — the reference-rate model,
    ///      its band and the offer-rate clamp, moved off AdminFacet and
    ///      OfferCreateFacet).
    ///      100 → 101 with `VaipakamNFTMetadataFacet` (#2957 — the position
    ///      NFT's tokenURI, contractURI and their configuration, moved off
    ///      VaipakamNFTFacet).
    ///      101 → 102 with `RewardRemitDestinationFacet` (#2963 — what Base
    ///      does when a remit destination leaves its expected-source list).
    ///      102 → 103 with `SaleExitVerdictFacet` (#1841 — the one classifier
    ///      of a lender sale exit, self-called by both sale facets).
    ///      103 → 104 with `SellerClaimFacet` (#1209 / #1808 — the seller-claim
    ///      host every interest payout and ClaimFacet self-call).
    ///      104 → 105 with `RefinancePayoffFacet` (#1558 — the borrower's
    ///      payoff permit on a refinance request, which RefinanceFacet uses).
    ///      105 → 106 with `RiskDiscountedLiquidationFacet` (the discounted
    ///      liquidation route, moved whole off RiskFacet for EIP-170 headroom).
    ///      106 → 109 with `ProtectedAccountFacet`, `VaultPayoutFacet` and
    ///      `VaultDepositoryFacet` (protected account mode and the depository
    ///      vault).
    ///      109 → 110 with `OfferBookFacet` (#3242 — the offer book's entry
    ///      step and its bounds, split off OfferCreateFacet for EIP-170).
    ///      110 → 111 with `SaleFloorFacet` (#3359 — the forced-sale floor
    ///      rule both forced sellers self-call, and its hourly checkpoints).
    ///      111 → 112 with `VaultOutflowFacet` (#3205 part 2 — the one vault
    ///      outflow policy host).
    ///      112 → 113 with `ForcedSalePreviewFacet` (#3205 part 2 — the
    ///      forced-sale previews, split off ForcedSaleFacet).
    ///      113 → 114 with `OfferPriceGuardFacet` (#3358 — the maker's
    ///      price-move guard on an offer).
    ///      114 → 115 with `SignedOfferMatchFacet` (#3443 — the signed-offer
    ///      keeper-matcher, split off OfferMatchFacet).
    ///      115 → 117 with `AutoLifecycleSettingsFacet` and
    ///      `PrecloseOffsetFacet` (#3410 prep — split off AutoLifecycleFacet
    ///      and PrecloseFacet for EIP-170).
    ///      117 → 118 with `LoanClockFacet` (#3410 — the loan clock's
    ///      disclosure, split off LoanFacet).
    ///      118 → 119 with `MarketLedgerFacet` (instant market §8 — the
    ///      common ledger).
    ///      119 → 121 with `InstantMarketFacet` and `InstantFillFacet` (#3656
    ///      — the instant borrow and its one-fill executor).
    ///      121 → 122 with `InstantTakeoverFacet` (#3656 §7 — the takeover
    ///      at face value).
    ///      122 → 123 with `OfferMaterializeFacet` (#3328 — the signed-offer
    ///      and intent-slice materialize entries, split off `OfferCreateFacet`).
    ///      123 → 124 with `CollectionOfferFacet` (#3328 — NFT collection offers).
    ///      124 → 125 with `ReadyBalanceFacet` (#3344 — a protected account's
    ///      Ready balance).
    ///      125 → 126 with `FeeLevelsFacet` (#3649 — the initiation fee's
    ///      term schedule).
    ///      126 → 127 with `SettlementLegFacet` (#3669 — a settlement leg the
    ///      token refuses parks in the payer's vault under a lien).
    ///      127 → 128 with `RecoveryClawbackFacet` (#3246 part 2 — the
    ///      clawback to a protected account's recovery address).
    ///      128 → 129 with `CollateralConcentrationFacet` (#3685 — the
    ///      new-loan init-LTV cap host and collateral concentration).
    ///      129 → 130 with `CollateralLienFacet` (#3685 — the collateral-lien
    ///      entries, split off EncumbranceMutateFacet).
    ///      130 → 131 with `StandingInstructionFacet` (#3681).
    ///      131 → 132 with `ClaimViewFacet` (the claim reads, split off
    ///      ClaimFacet along its read / write seam for EIP-170).
    ///      132 → 133 with `LenderIntentViewFacet` (the standing-intent
    ///      reads, split off LenderIntentFacet the same way).
    ///      133 → 136 with `IntegratorFacet` (#3682), `StandingOfferCheckFacet`
    ///      (#3720) and `ReferralFacet` (#3722).
    ///      136 → 137 with `RateLinkFacet` (#3635 A, #3713).
    ///      137 → 139 with `SaleAdmissionFacet` (the sale reads, split off
    ///      RiskPreviewFacet) and `BackstopAbsorbFacet` (backstop Role B
    ///      governance, split off BackstopFacet), #3843, both for EIP-170.
    ///      139 → 140 with `IntentPreviewFacet` (the standing-intent fill
    ///      preview, split off RiskPreviewFacet in #3843 for EIP-170).
    ///      140 → 141 with `ExitInstructionFacet` (#3752).
    ///      141 → 142 with `LendingBalanceFacet` (#3811, a lender's one
    ///      lending balance per lending asset).
    ///      142 → 143 with `BorrowingFacet` (Borrowing A).
    ///      143 → 145 with `StandingInstructionPlanFacet` and
    ///      `ExitInstructionSettingsFacet` (Borrowing A, EIP-170 splits).
    ///      145 → 147 with #3902's splits: `EarlyWithdrawalSettleFacet` and
    ///      `RewardStagingViewFacet` (EIP-170).
    ///      147 → 152 with `AutoExtendChargeFacet` (the in-place
    ///      extension's charge, split off AutoLifecycleFacet for EIP-170),
    ///      `LenderCashOutFacet`, `LenderAdvanceFacet` and `LenderSideFacet`
    ///      (#3760) and `PositionWorthFacet` (#3667 part D).
    ///      152 → 153 with `FallbackMatchLegFacet` (the fallback record's
    ///      side of an internal match leg, split off
    ///      RiskMatchLiquidationFacet for EIP-170).
    ///      153 → 154 with `FlashLoanFacet` (#3748, flash lending on a
    ///      lender's lending balance).
    ///      154 → 155 with `OfferAcceptTermsFacet` (the accept-terms check,
    ///      split off OfferAcceptFacet for EIP-170, #3851).
    ///      155 → 156 with `OutflowLimitFacet` (#3206, the withdrawal limit).
    ///      156 → 157 with `SwapToRepaySettleFacet` (the partial
    ///      swap-to-repay's settlement, split off SwapToRepayPartialFacet
    ///      for EIP-170).
    ///      153 → 155 with `CollateralSwapFacet` and
    ///      `CollateralSwapCheckFacet` (#4191).
    ///      159 → 160 with `TreasuryParkFacet` (the treasury park, split
    ///      off SettlementLegFacet, #3268).
    ///      160 → 161 with `VaultRepayFacet` (#4211, repayment from the
    ///      payer's own vault balance).
    ///      161 → 160: `BackstopAbsorbFacet` removed with the backstop's
    ///      absorb route (#4137).
    ///      160 → 159: `BackstopFacet` removed with the platform's own
    ///      lending vault (#4137).
    ///      159 → 160 with `VaultAssetRepayFacet` (#4210, repayment by
    ///      selling a token from the holder's own vault).
    ///      160 → 161 with `ConfidenceTierFacet` (#4083 — the on-chain
    ///      confidence tier).
    ///      161 → 162 with `LoanOpenRecordFacet` (the loan's opening record,
    ///      split off LoanFacet for EIP-170, #3851).
    ///      162 → 163 with `CadenceAdmissionFacet` (the cadence rule's
    ///      hosts, split off OfferPreviewFacet for EIP-170, #4475).
    ///      163 → 164 with `ConfidenceReadingFacet` (#4083 — one pool's part
    ///      in a reading, split off `ConfidenceTierFacet` for EIP-170).
    ///      164 → 166 with `RateAuctionFacet` and `RateAuctionSettleFacet`
    ///      (#4132, the rate auction).
    ///      168 → 169 with `BasketFacet` (the basket switch and the
    ///      collateral views, #4537).
    ///      169 → 170 with `BasketOfferFacet` (posting a basket offer,
    ///      #4537 A3).
    ///      170 → 172 with `BasketLoanFacet` (opening a basket loan's
    ///      collateral) and `BasketAcceptFacet` (accepting a basket offer),
    ///      #4537 A3b.
    ///      172 → 173 with `BasketSignedOfferFacet` (accepting a lender's
    ///      signed basket offer, #4537 A3c).
    ///      173 → 174 with `BasketSlotFacet` (a lender's basket Auto-lend
    ///      slot, #4537 A3d).
    ///      174 → 175 with `BasketSaleFacet` (the basket close-out sale,
    ///      #4537 part C); 175 → 176 with `BasketLiquidationFacet` (the
    ///      basket liquidation entry and default, #4537 part C2).
    ///      176 → 177 with `BasketReduceFacet` (the reducing form's booking and
    ///      preview, #4537 part C2b).
    ///      177 → 178 with `BasketMatchFacet` (matching two basket offers,
    ///      #4537 A3b-2); 178 → 179 with `BasketSlotMatchFacet` (filling a
    ///      borrower's basket offer from a basket slot, #4537 A3d-2).
    ///      179 → 181 with `BasketOpenSaleFacet` and `BasketOpenStepFacet`
    ///      (the basket steps that leave the loan open, #4537 part C3).
    ///      181 → 182 with `BasketHolderStepFacet` (the basket steps the
    ///      holder chooses, #4537 part C3b). 182 → 184 with `BasketExitFacet`
    ///      and `BasketExitPlanFacet` (the exit instruction on a basket,
    ///      #4537 part C3c). 184 → 185 with `BasketInKindFacet` (the in-kind
    ///      split of a basket close-out, #4537 part C4). 185 → 186 with
    ///      `SignedCollectionOfferFacet` (the signed collection offer's fill,
    ///      split off CollectionOfferFacet, #4734). 186 → 187 with
    ///      `MatchPreviewFacet` (the offer-to-offer match preview, split off
    ///      OfferMatchFacet, #4734). 190 → 191 with `BasketReduceSaleFacet`
    ///      (the basket liquidation's reducing sale, split off
    ///      BasketSaleFacet, #4537). 190 → 191 with `LastSaleFacet` (the last
    ///      sale of a loan whose price source ended, #3640).
    ///      191 → 192 with `LastSaleViewFacet` (every question about a loan's last resort (#3640)).
    ///      192 → 193 with `SafetyStepFacet` (the signed safety steps, #4973).
    ///      193 → 194 with `LoanTermsFacet` (the one step that gives an open loan new terms (#4192)).
    ///      194 → 195 with `LoanChangeFacet` (a change of an open loan's terms both sides agree to (#4192)).
    ///      195 → 196 with `ReserveRefillFacet` (the refill of a collateral reserve, #4534).
    ///      196 → 197 with `ClaimPartsFacet` (a loan side's money: what is held for the borrower side, and either side's claim paid part by part).
    ///      197 → 198 with `LenderAdvanceRuleFacet` (an advance's one admission rule).
    ///      198 → 199 with `OutflowLimitViewFacet` (the withdrawal limit's reads, split off OutflowLimitFacet).
    ///      199 → 200 with `PriceRecordFacet` (the hourly price checkpoints and the day record).
    ///      200 → 201 with `LoanFiguresFacet` (the settings of the loan figures, checked as one set).
    ///      201 → 202 with `LiquidationFormFacet` (the one decision of what a liquidation does to a loan, and the one booking of a part sale).
    ///      202 → 203 with `LenderRecoveryFacet` (what a loan's lender side recovered, divided between the holder and the past sellers, split off SellerClaimFacet (EIP-170)).
    ///      203 → 204 with `GraceNftSaleFacet` (the purchase of an overdue loan's NFT at the Diamond, #3334).
    function cutFacetNames() internal pure returns (string[204] memory) {
        return [
            "AccessControlFacet",
            "AddCollateralFacet",
            "AdminFacet",
            "ClaimFacet",
            "ConfigFacet",
            "NumeraireConfigFacet",
            "DefaultedFacet",
            "DiamondLoupeFacet",
            "EarlyWithdrawalFacet",
            "EarlyWithdrawalDirectFacet",
            "VaultFactoryFacet",
            "IntentConfigFacet",
            "InteractionRewardsFacet",
            "RewardClaimFacet",
            "RewardHorizonSweepFacet",
            "PerkFacet",
            "RewardBroadcastFacet",
            "InteractionRewardsLensFacet",
            "LegalFacet",
            "LoanFacet",
            // #3851 — the loan's opening record, split off LoanFacet.
            "LoanOpenRecordFacet",
            // #4475 — the cadence rule's hosts, split off OfferPreviewFacet.
            "CadenceAdmissionFacet",
            // #4537 — basket loans: the switch and the collateral reads.
            "BasketFacet",
            "BasketOfferFacet",
            "BasketLoanFacet",
            "BasketAcceptFacet",
            "BasketSignedOfferFacet",
            "BasketSlotFacet",
            "BasketSaleFacet",
            "BasketLiquidationFacet",
            "BasketReduceFacet",
            // #4537 — the reducing sale, split off BasketSaleFacet.
            "BasketReduceSaleFacet",
            "BasketMatchFacet",
            "BasketSlotMatchFacet",
            "BasketOpenSaleFacet",
            "BasketOpenStepFacet",
            "BasketHolderStepFacet",
            "BasketExitFacet",
            "BasketExitPlanFacet",
            "BasketInKindFacet",
            "SignedCollectionOfferFacet",
            "MatchPreviewFacet",
            "MetricsDashboardFacet",
            "MetricsFacet",
            "OfferAcceptFacet",
            // #1835 — the borrower-LIF charge + net delivery, split off
            // OfferAcceptFacet for EIP-170 headroom.
            "OfferAcceptFeeFacet",
            // #3851 — the accept-terms check, split off OfferAcceptFacet.
            "OfferAcceptTermsFacet",
            "OfferPreviewFacet",
            "OfferCancelFacet",
            "OfferCreateFacet",
            "OfferMatchFacet",
            // #193 — in-place offer modification entry points
            // (setOfferAmount / setOfferRate / setOfferCollateral +
            // combined modifyOffer). Carved out into its own facet
            // mirroring the OfferCancel / OfferMatch precedent.
            "OfferMutateFacet",
            // T-086 Round-8 (#358) — borrow-OR-sell parallel-sale
            // entry points (postParallelSaleListing +
            // releaseParallelSaleLock). Carved off OfferCreateFacet so
            // solc's viaIR jump-table reservation stays under the
            // "Tag too large" ICE ceiling.
            "OfferParallelSaleFacet",
            "OracleAdminFacet",
            "OracleFacet",
            "OwnershipFacet",
            "PartialWithdrawalFacet",
            "PayrollFacet",
            "PrecloseFacet",
            "PrepayListingFacet",
            "NFTPrepayListingFacet",
            // T-086 Round-5 Block B (#309) — Dutch-decay entry points
            // live on a sibling facet so the combined facet bytecode
            // stays within solc's jump-table reservation budget. See
            // {NFTPrepayDutchListingFacet.sol} natspec for the split
            // rationale.
            "NFTPrepayDutchListingFacet",
            // T-086 Round-6 / Block D (#345) — atomic match-rotation
            // via Seaport `matchAdvancedOrders`. Lives on its own
            // sibling facet for the same EIP-170 budget reasons + so
            // the new bidder-bytes verification + matchOrders surface
            // is a focused audit pass. See
            // {NFTPrepayListingAtomicFacet.sol} contract-level
            // natspec for the §17 design-doc track.
            "NFTPrepayListingAtomicFacet",
            // T-086 Round-7 (#355) — permissionless
            // `autoListAtFloorOnGrace` entry point. Lives on its own
            // facet so {LibAutoList}'s B-cond gate math + the Case A
            // (fresh post) and Case B (rotation) orchestration stay
            // within EIP-170 alongside the existing
            // `NFTPrepayListingFacet` borrower-driven flow. See
            // {NFTPrepayAutoListFacet.sol} natspec + design doc §18.
            "NFTPrepayAutoListFacet",
            "ProfileFacet",
            "RefinanceFacet",
            "RepayFacet",
            "RepayPeriodicFacet",
            "RepatriationFacet",
            "RewardAggregatorFacet",
            "RewardReporterFacet",
            "RewardRemittanceFacet",
            // #1434 P2-w4 — the remittance read surface (lens split).
            "RewardRemittanceLensFacet",
            // #2963 — a remit destination taken off Base's list.
            "RewardRemitDestinationFacet",
            "RewardCompensationDispatchFacet",
            "RewardCommitmentFacet",
            // #1566 slice 4 PR A — custody lifecycle + paid-side rebase.
            "RewardCustodyFacet",
            // #1566 closure 2 cutover PR 2 — the legacy reconciliation epoch.
            "RewardReconciliationFacet",
            // #1566 transport epochs PR 3a — the mirror-side ingress half of the remittance facet.
            "RewardIngressFacet",
            // #1566 transport epochs PR 3b — the transport epochs' ledger.
            "RewardEpochFacet",
            // 3b-ii-A (Codex #2276 r2) — the epochs' engine-inlining reads.
            "RewardEpochViewFacet",
            // 3b-ii-A2 (#2305) — the claim's entry walk, hosted; the staging machinery's home.
            "RewardStagingFacet",
            // 3b-ii-A2 (#2305) — the settle walks' hosts, one per walk.
            "RewardClaimWalkFacet",
            "RewardSweepWalkFacet",
            "RewardForfeitWalkFacet",
            // 3b-ii-A2 (#2305) — the staging record's settlement half.
            "RewardStagingSettleFacet",
            // 3b-ii-A2-ii (#2305) — the multi-chunk claim domain's lifecycle entries.
            "RewardStagingDomainFacet",
            // 3b-ii-B (#1566) — the per-day closure proof.
            "RewardClosureFacet",
            // slice 4 PR C-1 (#1566) — the custody era registry.
            "RewardEraFacet",
            // #1219 (S-4) — service capacity deposits.
            "ServiceCapacityFacet",
            // #1219 (S-4) — the standing-intent fill, split out of OfferMatchFacet (EIP-170).
            "OfferMatchIntentFacet",
            // #1566 slice 2 - the fallback-custody host (entry, retry swap, disposal).
            "FallbackCustodyFacet",
            // #2472 - the swap-attempt host every failover seller self-calls.
            "SwapAttemptFacet",
            // #2440 - the treasury fee host every fee-charging facet self-calls.
            "TreasuryFeeFacet",
            // #2419 - the 1e18 valuation host RiskFacet and the offer facets self-call.
            "NumeraireValueFacet",
            // #2769 - the paid-notification fee host (charge + consent).
            "NotificationFeeFacet",
            // #2795 - the forced-sale host (sizing, sale, lender-first split).
            "ForcedSaleFacet",
            // #2748 - the rate model, its band and the offer-rate clamp.
            "RateModelFacet",
            // #2957 - the position NFT's public metadata.
            "VaipakamNFTMetadataFacet",
            // #1841 - the sale-exit verdict both sale facets self-call.
            "SaleExitVerdictFacet",
            // #1209 / #1808 - the seller-claim host.
            "SellerClaimFacet",
            // #1558 - the refinance payoff-permit host.
            "RefinancePayoffFacet",
            "RiskFacet",
            "RiskMatchLiquidationFacet",
            "RiskSplitLiquidationFacet",
            // The discounted liquidation route, moved off RiskFacet (EIP-170).
            "RiskDiscountedLiquidationFacet",
            // Protected account mode and the depository vault.
            "ProtectedAccountFacet",
            "VaultPayoutFacet",
            "VaultDepositoryFacet",
            // The offer book's entry step and bounds (#3242).
            "OfferBookFacet",
            // The forced-sale floor rule (#3359).
            "SaleFloorFacet",
            "PriceRecordFacet",
            "LiquidationFormFacet",
            "LoanFiguresFacet",
            // The one vault outflow policy host (#3205 part 2).
            "VaultOutflowFacet",
            // The forced-sale previews (#3205 part 2, split off ForcedSaleFacet).
            "ForcedSalePreviewFacet",
            // The maker's price-move guard (#3358).
            "OfferPriceGuardFacet",
            // The signed-offer keeper-matcher (#3443, split off OfferMatchFacet).
            "SignedOfferMatchFacet",
            // The auto-lifecycle consent and caps surface (#3410, split off
            // AutoLifecycleFacet).
            "AutoLifecycleSettingsFacet",
            // The borrower's offset route (#3410, split off PrecloseFacet).
            "PrecloseOffsetFacet",
            // The loan clock's disclosure (#3410, split off LoanFacet).
            "LoanClockFacet",
            // The instant market's common ledger (§8).
            "MarketLedgerFacet",
            // The instant market (#3656): borrower entry, and one fill.
            "InstantMarketFacet",
            "InstantFillFacet",
            "InstantTakeoverFacet",
            // Signed-offer and intent-slice materialization (#3328).
            "OfferMaterializeFacet",
            // NFT collection offers (#3328).
            "CollectionOfferFacet",
            // A protected account's Ready balance (#3344).
            "ReadyBalanceFacet",
            // The initiation fee's term schedule (#3649).
            "FeeLevelsFacet",
            // A refused settlement leg's park and release (#3669).
            "SettlementLegFacet",
            // The clawback to a recovery address (#3246 part 2).
            "RecoveryClawbackFacet",
            // The new-loan cap host and collateral concentration (#3685).
            "CollateralConcentrationFacet",
            // The collateral-lien entries (#3685, split off EncumbranceMutateFacet).
            "CollateralLienFacet",
            // Standing instructions and the loan reserve (#3681).
            "StandingInstructionFacet",
            // The claim reads, split off ClaimFacet (EIP-170).
            "ClaimViewFacet",
            // The standing-intent reads, split off LenderIntentFacet (EIP-170).
            "LenderIntentViewFacet",
            // The integrator registry and the share's delivery (#3682).
            "IntegratorFacet",
            // The check of one standing offer a borrow preview points to (#3720).
            "StandingOfferCheckFacet",
            // The referral share: binding, settings, quote, payment (#3722).
            "ReferralFacet",
            // Sell and repay before liquidation (#3752).
            "ExitInstructionFacet",
            // A lender's one lending balance per lending asset (#3811).
            "LendingBalanceFacet",
            // A borrower's loans on one pair as one record (Borrowing A).
            "BorrowingFacet",
            // The walks' sizing and the exit settings (Borrowing A splits).
            "StandingInstructionPlanFacet",
            "ExitInstructionSettingsFacet",
            // #3902 — split off near-full facets (EIP-170).
            "EarlyWithdrawalSettleFacet",
            "RewardStagingViewFacet",
            // The in-place extension's charge (EIP-170 split).
            "AutoExtendChargeFacet",
            "LenderCashOutFacet",
            "LenderAdvanceFacet",
            // #3760 — its admission rule, split off (EIP-170).
            "LenderAdvanceRuleFacet",
            "LenderSideFacet",
            // The one public read of a position's worth (#3667 part D).
            "PositionWorthFacet",
            // The fallback record's side of an internal match leg (EIP-170
            // split off RiskMatchLiquidationFacet).
            "FallbackMatchLegFacet",
            // Flash lending on a lender's lending balance (#3748).
            "FlashLoanFacet",
            // The whole collateral swap on an open loan (#4191).
            "CollateralSwapFacet",
            "CollateralSwapCheckFacet",
            // Repayment from the payer's own vault balance (#4211).
            "VaultRepayFacet",
            // #4132 — the rate auction.
            "RateAuctionFacet",
            "RateAuctionSettleFacet",
            // Repayment by selling a token from the holder's own vault (#4210).
            "VaultAssetRepayFacet",
            // The on-chain confidence tier (#4083).
            "ConfidenceTierFacet",
            // One pool's part in a reading, split off ConfidenceTierFacet.
            "ConfidenceReadingFacet",
            "SwapToRepayFacet",
            "SwapToRepayPartialFacet",
            // The partial swap-to-repay's settlement (EIP-170 split off
            // SwapToRepayPartialFacet).
            "SwapToRepaySettleFacet",
            // #3268 — the treasury park, split off SettlementLegFacet.
            "TreasuryParkFacet",
            "SwapToRepayIntentFacet",
            "TreasuryFacet",
            "VaipakamNFTFacet",
            "VPFIDiscountFacet",
            // T-087 Sub 1.B — single-home facet for the heavy
            // ring-buffer + lifecycle math the new VPFI discount
            // accumulator depends on. Carved off `LibVPFIDiscount` so
            // settlement facets (Repay / Preclose / Refinance) stay
            // under EIP-170 instead of inlining ~2 kB per consumer.
            "VPFIDiscountAccumulatorFacet",
            "VPFITokenFacet",
            // T-087 Sub 2.C — mirror-side Diamond ingress for the
            // cross-chain tier push. The Diamond's `userTierCache` +
            // `currentTierTableVersion` writers live here; the
            // `VaipakamRewardMessenger` contract's inbound handler
            // forwards `MSG_TYPE_TIER_UPDATED` / `MSG_TYPE_VERSION_BUMPED`
            // into this facet.
            "MirrorTierReceiverFacet",
            // T-087 Sub 2.D — protocol-funded mirror broadcast
            // orchestrator. Reached only via the accumulator's
            // post-rollup cross-facet call (gated to
            // `msg.sender == address(this)`); the budget +
            // destination-count admin surface is also here.
            "ProtocolBroadcastFacet",
            // T-087 Sub 3.B — owns the three 1inch LOP v4 callbacks
            // (preInteraction / postInteraction / isValidSignature)
            // and dispatches by `s.orderHashKind[orderHash]` into
            // LibSwapToRepayIntentSettlement OR LibTreasuryBuyback.
            "IntentDispatchFacet",
            // T-092 Phase 1 (#499) — consent surface for auto-lend /
            // auto-refinance / auto-extend. Phase 1 ships just the
            // setters + readers + the LoanFacet.initiateLoan hook
            // that auto-populates per-loan refinance caps when the
            // borrower has `autoOptInOnNewLoan` enabled. Phase 2/3
            // follow-ups (#500/#501) wire the caps into the refinance
            // completion (since #3042 only the atomic accept route,
            // `refinanceLoanFromAccept` / `refinanceLoanFromMatch`) and
            // add the `extendLoanInPlace` executor.
            "AutoLifecycleFacet",
            // #407 PR 2 (2026-06-12) — thin cross-facet entry for
            // the encumbrance sub-ledger's mutate surface. Created
            // so each loan-lifecycle terminal can call
            // `releaseCollateralLien(loanId)` via crossFacetCall
            // (~50B per site) instead of inlining ~150B from the
            // direct `LibEncumbrance.releaseCollateralLien(...)`.
            // Unlocks release wiring at `RepayFacet.repayLoan` and
            // the other terminals that were blocked by EIP-170 in
            // #407 PR 1. See `EncumbranceMutateFacet.sol` natspec. #1132 (S10
            // central enforcement) added the `terminalize` / `terminalizeFromAny`
            // terminal-transition + both-holder frozen-claimant register host to
            // this same mutate facet (not a separate facet), so no new facet-name
            // entry is needed — the two new selectors ride this facet's cut list.
            "EncumbranceMutateFacet",
            // #396 v0.5 — gasless signed off-chain offer book. A creator
            // signs offer terms once off-chain; a counterparty fills on
            // chain here, materializing the signed offer into a normal
            // on-chain offer (OfferCreateFacet.createSignedOffer{Vault,
            // Wallet}) and immediately accepting it. See
            // `SignedOfferFacet.sol` natspec.
            "SignedOfferFacet",
            // #393 v1 — LenderIntentVault standing-terms surface. A lender
            // registers set-and-forget lending bounds for an ERC-20 pair; a
            // permissioned solver fills concrete offers within them via
            // OfferMatchIntentFacet.matchIntent. See `LenderIntentFacet.sol` natspec.
            "LenderIntentFacet",
            // #398 v1.5 — provisions + version-manages the per-aggregator
            // ERC-4626 lender adapters (HybridIntentLayer L3).
            "AggregatorAdapterFactoryFacet",
            // #594 — gated+pinned ERC-721/1155 receiver hooks on the Diamond so
            // it can transiently hold an NFT for the leg-1→leg-2 hop of a
            // consolidation vault→vault move (design D-6).
            "ReceiverFacet",
            // #594 — standalone holder-only entry points to consolidate a
            // transferred loan position into the current NFT holder's vault.
            "ConsolidationFacet",
            // #671 — self-sovereign progressive risk-access. Per-vault tier
            // opt-up (direct + EIP-712 self-submit) + per-pair consent / ack
            // setters + the admin levers (terms-version bump, opt-up cooldown,
            // protocol-managed-vault exemptions) + views. Dedicated facet keeps
            // the EIP-712 verify path off ProfileFacet and within EIP-170.
            "RiskAccessFacet",
            // #1104 — RiskPreviewFacet: the read-only risk preview cluster
            // (previewOfferAcceptBlock / previewCreatorBlock / previewIntent /
            // previewMatchRiskBlock / acceptMidTierAckPair) + the two
            // cross-facet gate asserts (assertMatchAllowed /
            // assertObligationTransferAllowed), split off RiskAccessFacet so
            // both facets keep EIP-170 header room.
            "RiskPreviewFacet",
            // #1212 (E-10 Claim-All) — generic best-effort delegatecall
            // batcher. `multicall(Call[])` runs each item via
            // `address(this).delegatecall` so msg.sender (and thus every
            // batched claim's auth) is preserved, and each item enters+exits
            // the shared reentrancy guard in its own frame. Stateless facet;
            // the on-chain substance behind the one-click Claim All flow.
            "MulticallFacet",
            // #1347 (M2 PR-5a/5b) — Full VPFI tariff surface: prices the
            // per-loan `C*` (LIF·year), charges each opting-in party's tariff
            // from their vault into the recycle bucket, and stamps the
            // per-loan fee-entitlement record PR-5c / PR-6 read. Its own facet
            // for a fresh viaIR stack frame off the at-budget accept path and
            // to keep the Full-tariff bytecode off the large OfferAcceptFacet.
            "FeeEntitlementFacet",
            // #3635 A / #3713 — the rate link and the warning band.
            "RateLinkFacet",
            // #3843 — the sale reads, split off RiskPreviewFacet (EIP-170).
            "SaleAdmissionFacet",
            // #3843 — the standing-intent fill preview, split off RiskPreviewFacet.
            "IntentPreviewFacet",
            // #3206 — the withdrawal limit's host.
            "OutflowLimitFacet",
            // Its reads, split off it (EIP-170).
            "OutflowLimitViewFacet",
            // #3334 — the grace-period sale on the limit-order route.
            "GraceSaleFacet",
            "GraceSaleQuoteFacet",
            // #3334 — the grace-period sale of a loan's NFT collateral.
            "GraceNftSaleFacet",
            // #3640 — the last sale of a loan whose price source ended.
            "LastSaleViewFacet",
            "ClaimPartsFacet",
            "LastSaleFacet",
            // #4973 — the signed safety steps.
            "LoanChangeFacet",
            "LoanTermsFacet",
            "SafetyStepFacet",
            // #4534 — the shared top-up.
            "SharedTopUpFacet",
            // #4534 step 3b — the reserve refill.
            "ReserveRefillFacet",
            // The standing instructions' per-loan steps, split off
            // StandingInstructionFacet (EIP-170).
            "StandingInstructionStepFacet",
            // The final recovery's division, split off SellerClaimFacet (EIP-170).
            "LenderRecoveryFacet"
        ];
    }
}
