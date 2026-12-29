// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title IVaipakamErrors
 * @notice Shared custom errors used across multiple Vaipakam Diamond facets.
 * @dev Facets inherit this interface so each error is declared once.
 *      Facet-specific errors remain in their respective contracts.
 */
interface IVaipakamErrors {
    // ─── Cross-Facet ─────────────────────────────────────────────────────────
    // Legacy free-form fallback. New call sites should use the typed errors
    // below. `CrossFacetCallFailed` is kept only for the few remaining
    // niche sites so that existing integrators/tests keep a stable selector
    // while the migration lands; it is not introduced by LibFacet anymore.
    error CrossFacetCallFailed(string reason);

    // ─── Typed Cross-Facet Failures ──────────────────────────────────────────
    // One error per operation category. When an inner call reverts with its
    // own revert data, LibRevert still re-raises that data verbatim — these
    // typed errors only fire as the fallback when the inner call failed
    // without usable revert data, so they identify "which kind of hop went
    // wrong" rather than duplicating the inner reason string.
    error NFTBurnFailed();
    /// @notice #1503 item 12 — the sale-settlement reward migration self-call
    ///         failed WITHOUT returndata (with returndata the inner revert is
    ///         rethrown verbatim instead). Sale settlement is atomic with the
    ///         reward migration because every quote discloses the seller's
    ///         forfeiture and the buyer's residual entry; on a properly-cut
    ///         diamond the transfer body cannot revert, so in practice this
    ///         marks deploy drift (InteractionRewardsFacet unrouted).
    error RewardMigrationFailed();
    error NFTMintFailed();
    error NFTStatusUpdateFailed();
    /// @notice #4325 — the self-call that latches an offer's keepers onto
    ///         its new loan failed without a reason of its own.
    error KeeperLatchFailed();
    /// @notice The self-call that records an opened loan and emits its
    ///         events (`LoanOpenRecordFacet.recordLoanOpened`, #3851) failed
    ///         without a reason.
    error OpenedLoanRecordFailed();
    /// @notice #4537 — the self-call that opens a basket loan's collateral
    ///         (`BasketLoanFacet.openBasketCollateral`) failed without a reason.
    error BasketOpenFailed();
    /// @notice #4537 — offer `offerId` holds a basket of collateral legs, and
    ///         this route opens a loan from a single collateral only. A
    ///         basket offer is accepted through `BasketAcceptFacet`, with the
    ///         acceptor's signed legs.
    error BasketOfferNeedsBasketAccept(uint256 offerId);
    error NFTRenterUpdateFailed();
    error NFTTransferFailed();
    error VaultResolutionFailed();
    /// @notice VLT-034 — `payee` has no vault yet, and a payment never makes
    ///         one for them. `payee` makes it with a step of their own, or
    ///         anyone makes it with `getOrCreateUserVault`.
    error PayeeHasNoVault(address payee);
    error VaultWithdrawFailed();
    error VaultDepositFailed();
    error VaultTransferFailed();
    /// @notice #2440 / #667 — a token move delivered less than was
    ///         requested: the receiving balance rose by `received`, below
    ///         `requested` (a fee-on-transfer, rounding or rebasing token).
    ///         Raised where the protocol would otherwise book the requested
    ///         amount: any wallet-funded payment, every hop of a voluntary
    ///         flow, and a payment to a user's wallet that books a party as
    ///         paid, in any flow (a reading at a wallet is trusted only to
    ///         refuse). A forced close-out crediting the protocol's own
    ///         custody acts on what arrived instead (see {LibDelivery}).
    error TokenDeliveryShort(address token, uint256 requested, uint256 received);
    /// @notice #2624 — an arrival into a vault ({LibVaultArrival}) named a
    ///         vault that is not `owner`'s own, so the asset and the tracked
    ///         holding would have named different accounts. Should be
    ///         impossible: every caller resolves the vault from `owner`.
    error VaultArrivalNotOwnersVault(address owner, address vault);
    /// @notice #2440 — a move out of the protocol's custody (the Diamond, or
    ///         a user's vault) cost that sender `debited`, more than the
    ///         `sent` it was asked to send (a token that charges its sender on
    ///         top of the transfer). The excess would come out of tokens that
    ///         custody holds for someone else, so the move is refused in every
    ///         flow.
    error TokenOverDebit(address token, uint256 sent, uint256 debited);
    /// @dev Stuck-token recovery: caller asked for `requested`, more
    ///      than the `untracked` the vault holds outside its records
    ///      (`max(0, balanceOf(vault, token) - tracked)`). The
    ///      cap is the load-bearing safety property — recovery can
    ///      never reach into protocol-tracked collateral / claims.
    error RecoveryAmountExceedsUnsolicited(uint256 requested, uint256 untracked);
    /// @dev Stuck-token recovery: zero-amount call.
    error RecoveryAmountZero();
    /// @dev Stuck-token recovery: caller-supplied deadline already
    ///      passed.
    error RecoveryDeadlineExpired();
    /// @dev Stuck-token recovery: signature does not recover to
    ///      `msg.sender` for the supplied payload.
    error RecoverySignatureInvalid();
    /// @dev Stuck-token recovery: caller has no vault proxy
    ///      deployed — nothing to recover from.
    error RecoveryUserHasNoVault();
    /// @dev Stuck-token recovery: user declared a source address that
    ///      the sanctions oracle flags. Their vault has been LOCKED
    ///      under the existing sanctioned-address Tier-1 / Tier-2
    ///      semantics; the ban auto-unlocks when the address is
    ///      de-listed from the oracle.
    error VaultBannedDueToSanctionedSource();
    /// @dev Stuck-token recovery: sanctions oracle is currently
    ///      unset OR returned an error. Fail-safe: refuse to execute
    ///      until the oracle is reachable.
    error SanctionsOracleUnavailable();
    /// @notice #3929 — `setSanctionsOracle` was given a non-zero address
    ///         that does not answer a sanctions read (no code, a failed probe,
    ///         or a return that is not one well-formed bool).
    error SanctionsOracleInvalid(address oracle);
    /// @dev Stuck-token recovery: caller's vault is already locked
    ///      under a previously-recorded sanctioned-source ban; the
    ///      ban hasn't lifted (oracle still flags the source).
    error VaultAlreadyBanned();
    error TreasuryTransferFailed();
    error LoanInitiationFailed();
    error OfferCreationFailed();
    error OfferAcceptFailed();
    error LTVCalculationFailed();
    error HealthFactorCalculationFailed();
    error LenderResolutionFailed();
    error UnauthorizedCrossFacetCall();
    /// @notice #1347 — the post-mint Full VPFI tariff cross-facet charge failed
    ///         without a typed reason (the specific opt-in failures —
    ///         disabled / above-auth / vault-short — bubble their own errors).
    error FeeEntitlementChargeFailed();
    /// @notice #1347 — a Full VPFI tariff opt-in was authorized without the
    ///         MANDATORY absolute `maxCStar` ceiling (rev-15 §3). Every Full
    ///         authorization must bound its worst-case tariff.
    error FullTariffMaxCStarRequired();
    /// @notice #1347 — attempted to enable the Full VPFI tariff on a
    ///         non-canonical (mirror) VPFI chain, where an absorbed `C*` would
    ///         strand in a mirror-local recycle bucket the Base reward governor
    ///         cannot fund until the cross-chain mesh is live.
    error FeeEntitlementRequiresCanonicalVpfiChain();

    // ─── Access / Identity ───────────────────────────────────────────────────
    error NotBorrower();
    error NotLender();
    error NotNFTOwner();
    /// @notice #4211 — a repayment or a collateral top-up from the vault was
    ///         asked while the loan's collateral sits in
    ///         `collateralVaultOwner`'s vault, not the caller's (the position
    ///         was not consolidated). The wallet steps stay open.
    error CollateralNotInCallersVault(uint256 loanId, address collateralVaultOwner);
    /// @notice #4211 — a movement out of the vault of loan `loanId`'s
    ///         borrower side (a repayment or renewal paid from the vault, a
    ///         sale or listing of the collateral, any step the platform does
    ///         not force) was asked before the holder had held the side for
    ///         the withdrawal delay in force, counted from the later of the
    ///         loan's opening and the holder's receipt of the side. It opens
    ///         at `opensAt`. A repayment from a wallet, a reserve draw and
    ///         every step the platform forces stay open.
    error BorrowerSideNewlyHeld(uint256 loanId, uint256 opensAt);
    /// @notice #4211 — a movement into the Diamond named no loan (`ref` 0)
    ///         though its reason is not one that concerns no loan. Every loan
    ///         route names its loan; should be impossible.
    error OutflowLoanUnnamed(uint8 class_, uint8 reason);
    /// @notice #4211 — a vault grant named no loan or offer (`ref` 0).
    ///         Should be impossible.
    error GrantLoanUnnamed(uint8 class_);
    /// @notice #594 — a standalone consolidation was attempted on a position in
    ///         an excluded live state (e.g. FallbackPending, a live prepay
    ///         listing, or a live swap-to-repay intent). Eager hooks skip these
    ///         silently; the explicit caller gets this revert.
    error ConsolidationNotAllowed();
    /// @notice #3744 — the caller does not hold the offer's position token
    ///         (or a retired account is involved); see `LibAuth.requireOfferHolder`.
    error NotOfferHolder();
    error InvalidAddress();
    error InvalidAmount();
    /// @notice A governance-tunable parameter setter rejected the
    ///         write because the new value sits outside its
    ///         compiled-in min/max range. The `name` is a short
    ///         bytes32 tag for the parameter (e.g.
    ///         `bytes32("pythCrossCheckMaxDeviationBps")`) so callers
    ///         can disambiguate without parsing reverts. Used as the
    ///         shared "every governance knob is bounded" error —
    ///         even a compromised admin / governance multisig can't
    ///         push a tunable beyond the policy range without a
    ///         contract upgrade.
    error ParameterOutOfRange(bytes32 name, uint256 value, uint256 min, uint256 max);
    /// @notice #2747 — the quote-asset (PAA) list would name no asset other
    ///         than WETH. The tier search never quotes an asset against
    ///         itself, so WETH would have no route and resolve to liquidity
    ///         tier 0: the most conservative liquidation threshold for every
    ///         WETH-collateral loan whatever its market depth, no discounted
    ///         liquidation, and no new WETH-collateral loan at all while
    ///         depth-tiered LTV is on.
    error PaaNeedsNonWethQuote();

    // ─── Loan State ──────────────────────────────────────────────────────────
    error LoanNotActive();
    error InvalidLoanStatus();

    // ─── Risk / Collateral ───────────────────────────────────────────────────
    error HealthFactorTooLow();
    error LTVExceeded();
    /// @notice Depth-tiered LTV (Piece B): the loan's init-LTV exceeds the
    ///         cap for the collateral's effective liquidity tier
    ///         (`min(assetRiskParams.loanInitMaxLtvBps, tierMaxInitLtvBps[
    ///         figureTier])`, {LibLoanFigures}). Only thrown while
    ///         `depthTieredLtvEnabled`.
    error InitLtvAboveTier(uint256 ltv, uint256 tierCapBps);
    /// @notice #4164 (PRC-540) — the step would take the value pledged in
    ///         `asset` past its exposure limit. `roomLeft` is how much more of
    ///         `asset` may be pledged now and `pledging` what the step adds,
    ///         both in the asset's own units.
    error ExposureLimitReached(address asset, uint256 roomLeft, uint256 pledging);
    /// @notice PRC-663 — the loan would take the principal owed in `asset`
    ///         over the open priced loans past its lending limit. `roomLeft`
    ///         is how much more of `asset` may be lent now and `lending` what
    ///         the step adds, both in the asset's own units.
    error LendingLimitReached(address asset, uint256 roomLeft, uint256 lending);
    /// @notice #4399 (PRC-636) — new exposure in `asset` is stopped: its
    ///         pledged total is short (a release once took more than it
    ///         held), so the limit reads it as full until the record is
    ///         corrected by a count or by governance (PRC-637).
    error PledgeRecordShort(address asset);
    /// @notice #4399 (PRC-638) — governance's correction of `asset`'s pledged
    ///         total to `amount` is below `liens`, the total of its live
    ///         collateral liens now.
    error PledgeBelowLiens(address asset, uint256 amount, uint256 liens);
    /// @notice #662 — the illiquid LTV/HF bypass was reached for a leg the
    ///         acceptor's signed `AcceptTerms` did not name as that exact
    ///         illiquid asset. Enforced at the bypass site
    ///         (`LoanFacet._maybeRunInitialRiskGates`) against the same
    ///         liquidity classification that authorises the bypass.
    error IlliquidAssetNotAcknowledged(address leg);
    error IlliquidAsset();
    error NonLiquidAsset();
    /// @notice Risk-math (LTV / HF / volatility-collapse check) called on a
    ///         loan with at least one illiquid leg (no on-chain price feed).
    ///         The on-chain risk math has no defined value for these loans —
    ///         on default the full collateral is transferred in-kind to the
    ///         lender per the consent both parties signed at offer creation.
    ///         Distinct from `NonLiquidAsset`, which is reserved for runtime
    ///         liquidity-state checks (e.g. live pool depth at liquidation
    ///         time) where the asset *was* liquid at loan-init but isn't
    ///         anymore.
    error IlliquidLoanNoRiskMath();
    /// @notice `repayLoan` rejected because the caller is the loan's
    ///         lender or the current owner of the loan's lender-side
    ///         Vaipakam NFT. Repaying your own loan is economically
    ///         degenerate (lender pays themselves principal+interest minus
    ///         the 1% treasury cut, borrower's collateral is released back
    ///         free) and is almost certainly a misclick. Permissionless
    ///         third-party repayment is still supported for everyone else.
    error LenderCannotRepayOwnLoan();
    error InvalidAsset();
    /// @notice Offer create or accept rejected because the
    ///         abnormal-market liquidation-fallback consent was not granted
    ///         by both parties. Mandatory on every offer regardless of
    ///         liquidity classification.
    error RiskAndTermsConsentRequired();
    /// @notice Offer creation rejected because the lending and collateral
    ///         legs reference the same asset contract. Prevents
    ///         self-collateralized positions on a single fungible asset,
    ///         which the ETH-quoted oracle stack no longer special-cases
    ///         via asset classification (the older USDT "always-Illiquid"
    ///         hack is retired).
    error SelfCollateralizedOffer();
    /// @notice A platform position token may not be an offer's lent or
    ///         collateral asset.
    error PositionTokenNotAccepted();

    // ─── Oracle ──────────────────────────────────────────────────────────────
    error UpdateNotAllowed();

    // ─── Liquidation / Default ───────────────────────────────────────────────
    error LiquidationFailed();
    error InsufficientProceeds();

    // ─── Compliance ──────────────────────────────────────────────────────────
    error KYCRequired();
    error CountriesNotCompatible();
    error KeeperAccessRequired();
    /// @notice #1638 — the global keeper pause (`AdminFacet.setKeepersPaused`)
    ///         is on, so a `KEEPER_ROLE` entry point refuses. Raised by
    ///         {LibAuth.requireActiveKeeper}, the one gate every such entry
    ///         point uses.
    error KeepersPaused();
    /// @notice #4325 — governance stopped this keeper address for every
    ///         account (`AdminFacet.stopKeeper`), so it may not act as a
    ///         keeper, and no one may newly approve it.
    error KeeperStopped(address keeper);
    error KeeperAlreadyApproved();
    error KeeperNotApproved();
    error KeeperWhitelistFull();
    /// @notice Phase 6: the supplied keeper-action bitmask is zero or sets
    ///         bits outside `LibVaipakam.KEEPER_ACTION_ALL`.
    error InvalidKeeperActions();

    // ─── VPFI Discount (docs/TokenomicsTechSpec.md) ─────────────────────────
    /// @notice Canonical-chain-only operation attempted on a non-canonical
    ///         VPFI chain (the canonical chain is Base mainnet / Base Sepolia).
    /// @dev #687-A removed the issuer fixed-rate sale; this error now guards
    ///      the remaining canonical-only TreasuryFacet path.
    error NotCanonicalVPFIChain();
    /// @notice VPFI token has not been registered on this diamond yet
    ///         (VPFITokenFacet.setVPFIToken).
    error VPFITokenNotSet();
    /// @notice Interaction reward emissions have not been started by admin
    ///         (InteractionRewardsFacet.setInteractionLaunchTimestamp).
    error InteractionEmissionsNotStarted();
    /// @notice The caller has already claimed through the latest finalized
    ///         day — no new interaction rewards are available yet.
    error NoInteractionRewardsToClaim();
    /// @notice The 69M VPFI interaction rewards cap has been fully paid out.
    error InteractionPoolExhausted();

    /// @notice #1434 P1-b — RETAINED DELIBERATELY though currently unreached.
    ///         r18 moved the mirror's delivered-fresh refusal from a
    ///         whole-sweep revert to a PER-DAY defer inside the settlement
    ///         engine, so nothing raises this today. Kept rather than removed
    ///         because removing it rewrites all 41 facet ABIs for zero runtime
    ///         gain; retirement is tracked as a follow-up.
    /// @param needed    Armed fresh the action would have spent.
    /// @param available Remaining delivered-less-paid allowance.
    error DeliveredFreshShortfall(uint256 needed, uint256 available);

    /// @notice #1566 slice 4 PR A (Codex #2158 r13 P2) — the address offered
    ///         to a custody sweep is not a holder this Diamond CONSTRUCTED.
    ///         Every holder the Diamond creates (the first and every
    ///         successor) is registered at construction; a getter an
    ///         arbitrary contract could imitate is never consulted.
    /// @param holder The address offered.
    error RewardCustodyHolderNotConstructedHere(address holder);
    /// @notice #1566 slice 4 PR A — the custody holder is already bound;
    ///         binding is one-shot and changes only through the paused
    ///         replacement ceremony.
    error RewardCustodyHolderAlreadyBound();
    /// @notice #1566 slice 4 PR A — no custody holder is bound yet.
    error RewardCustodyHolderNotBound();
    /// @notice #1566 slice 4 PR A — the Diamond has no VPFI token configured,
    ///         so the replacement ceremony cannot read or move a custody
    ///         balance; it refuses rather than flip a pointer away from a
    ///         balance it cannot see.
    error RewardCustodyTokenUnset();
    /// @notice #1566 slice 4 PR A — the successor's balance did not grow by
    ///         exactly the amount released from the old holder, so the
    ///         ledger would describe a custody the successor does not hold.
    ///         Growth, not the starting balance: value already sitting at
    ///         the predicted successor address is reported, never refused.
    /// @param expected What was released (the old holder's whole balance at
    ///                 a replacement; the requested amount at a recovery).
    /// @param delta    What the destination's balance actually grew by.
    error RewardCustodyMoveUnverified(uint256 expected, uint256 delta);
    /// @notice #1566 slice 4 PR A (Codex #2158 r12 P2, r15 P2) — after a
    ///         release the SOURCE holder was not debited by exactly what was
    ///         released. Raised by the one measured move every
    ///         holder-to-holder transfer of the configured VPFI goes through:
    ///         the replacement (whose source must end empty) and the
    ///         predecessor recovery. A token that credits the destination
    ///         without debiting the source would otherwise pass the growth
    ///         check and, at a replacement, leave VPFI abandoned at an
    ///         address the Diamond no longer points at (the foreign-token
    ///         sweep refuses the configured VPFI, so nothing could reach it);
    ///         at a recovery, report a move that moved nothing and could be
    ///         repeated against a balance that never leaves.
    /// @param source   The holder released from.
    /// @param expected What was released.
    /// @param debited  What the source's balance actually fell by (zero when
    ///                 it did not fall).
    error RewardCustodySourceNotDebited(address source, uint256 expected, uint256 debited);
    /// @notice #1566 slice 4 PR A (Codex #2158 r17 P2) — after the ERC-721
    ///         release the treasury does not own the token. A non-conforming
    ///         token, or a proxy upgraded into an implementation whose
    ///         transfer returns without moving anything, would otherwise
    ///         leave the NFT stranded in the holder behind a "recovered"
    ///         event.
    /// @param token   The ERC-721 contract.
    /// @param tokenId The token that did not move.
    /// @param owner   Who the token reports as its owner after the release.
    error RewardCustodyErc721NotDelivered(address token, uint256 tokenId, address owner);
    /// @notice #1566 slice 4 PR A (Codex #2158 r23 P2) — the unattributed
    ///         sweep asked for more configured VPFI than the bound holder
    ///         holds beyond what the ledger rows describe. Attributed custody
    ///         is never reachable this way.
    /// @param requested    The amount asked for.
    /// @param unattributed The remainder no row describes (held minus
    ///                     attributed) at the time of the call.
    error RewardCustodyExceedsUnattributed(uint256 requested, uint256 unattributed);
    /// @notice 3b-ii-A2 (Codex #2308 r7, r13) — custody cannot be activated
    ///         while any staging record holds a RESERVATION. A resolving
    ///         record's consumed epoch value rests in the Diamond's balance
    ///         under no attribution until its last page pays it; a reserved
    ///         record's reservations count against that same balance. Settle
    ///         the records or unwind them first — both are permissionless, and
    ///         a resolving record only completes.
    error RewardCustodyActivationBlockedByStagedRecords(uint256 encumbered);
    /// @notice 3b-ii-A2 (Codex #2308 r18) — reward custody cannot be
    ///         activated while any transport-epoch value is STAGED: `staged`
    ///         VPFI rests in the Diamond's balance as the staging earmark from
    ///         a record's first staged page until it is paid or unwound, and
    ///         activation relocates by attribution and has no row to carry it
    ///         into. A record that is merely `Staging` holds no reservation,
    ///         so the reservation count alone did not see it. Resolve or unwind
    ///         the records first; both are permissionless.
    error RewardCustodyActivationBlockedByStagedEarmark(uint256 staged);
    /// @notice NOT a failure: the result of
    ///         {RewardClaimFacet.simulateClaimInteractionRewards}, which runs
    ///         the real claim for a user and then ALWAYS reverts with the
    ///         figures it would have paid, so nothing it did survives and no
    ///         transaction can claim on another's behalf through it (A2-iii,
    ///         preview by execution). Decode it from an `eth_call`'s revert
    ///         data; a different revert is what the claim itself would have
    ///         reverted with.
    error InteractionRewardsSimulation(uint256 paid, uint256 fromDay, uint256 toDay);

    /// @notice #1566 sanctions rule — the reward-delivery venue `venue` is not
    ///         one a caller may name: the held-apart venue (`SanctionsHeld`)
    ///         belongs to the settlement of a confirmed-flagged owner alone.
    error RewardDeliveryNotSelectable(uint8 venue);
    /// @notice 3b-ii-A2 (Codex #2308 r13) — a reward-ROLE change cannot
    ///         straddle a staging reservation: the role decides the delivered
    ///         allowance a reserved record's payout charges, so a transition
    ///         under one would leave a resolving record unable to pay and
    ///         unable to unwind. Settle or unwind the records first.
    error RewardRoleChangeBlockedByStagedRecords(uint256 encumbered);
    /// @notice #1566 slice 4 PR A (Codex #2158 post-cap P2) — the ERC-721
    ///         sweep was asked to recover a token the named holder does not
    ///         own, so there is nothing to recover from it.
    /// @param token   The ERC-721 contract.
    /// @param tokenId The token.
    /// @param owner   Who the token reports as its owner.
    error RewardCustodyErc721NotAtHolder(address token, uint256 tokenId, address owner);
    /// @notice #1566 slice 4 PR A (Codex #2158 post-cap P2) — the native sweep
    ///         was asked to deliver into a Diamond that is its own treasury,
    ///         which has no tracked native balance and no native claim path;
    ///         the currency would be stranded in the raw balance.
    error RewardCustodyNativeToDiamondTreasury();
    /// @notice #1566 slice 4 PR A (Codex #2158 post-cap P2) — an NFT sweep was
    ///         asked to deliver into a Diamond that is its own treasury, which
    ///         has no NFT withdrawal path; the token would be stranded there.
    error RewardCustodyNftToDiamondTreasury();
    /// @notice #1566 slice 4 PR A (Codex #2158 post-cap P1) — a conditional
    ///         unpause found the pause epoch moved since the caller observed
    ///         it: someone else paused or unpaused in between, and this
    ///         unpause must not clear that.
    /// @param expected The transition count the caller expected.
    /// @param live     The current transition count.
    error PauseEpochMoved(uint64 expected, uint64 live);
    /// @notice `AdminFacet.unpauseAssetIfPauseCount` found the asset's pause
    ///         count moved: it was paused again in between, and this unpause
    ///         must not clear that.
    /// @param asset    The asset.
    /// @param expected The pause count the caller expected.
    /// @param live     The current pause count.
    error AssetPauseCountMoved(address asset, uint64 expected, uint64 live);
    /// @notice An unpause was called on a platform that was never opened.
    ///         The first opening is {AdminFacet.launch}, which asks the
    ///         readiness gate.
    error NotLaunched();
    /// @notice #945 (Codex #2686 r9 P1) — {AdminFacet.launch} was called on
    ///         a Diamond that has already been live once. A launch is the
    ///         first unpause only; lifting a later pause is incident
    ///         response, through `unpause` / `unpauseIfPauseEpoch`.
    error AlreadyLaunched();
    /// @notice #945 (Codex #2686 r9 P1) — the call {AdminFacet.launch} was
    ///         asked to make on the launch gate is not
    ///         `ILaunchGate.assertReady` for THIS Diamond, so its success
    ///         would vouch for nothing about it.
    error LaunchGateCallInvalid();
    /// @notice #1566 slice 4 PR A (Codex #2158 r8 P2) — the foreign-token
    ///         sweep was asked to move the configured VPFI token. VPFI in a
    ///         holder IS the custody the attribution ledger describes and
    ///         leaves only through the reward outflows; the sweep is for
    ///         everything else.
    error RewardCustodySweepIsVpfi();
    /// @notice #1566 slice 4 PR A (Codex #2158 r14 P2) — the VPFI recovery
    ///         from a predecessor was pointed at the CURRENTLY bound holder.
    ///         What the bound holder holds IS the custody; only a retired
    ///         predecessor (proven empty when its pointer was retired) can
    ///         carry unattributed VPFI to bring back.
    /// @param holder The address offered, which is the bound holder.
    error RewardCustodyRecoverTargetsBoundHolder(address holder);
    /// @notice #1566 slice 4 PR A — the foreign-token sweep needs a treasury
    ///         to deliver to and none is configured.
    error RewardCustodyTreasuryUnset();
    /// @notice #1566 slice 4 PR B — an attribution row cannot cover the
    ///         debit asked of it. Enforced, never floored: a payout or
    ///         transport a row cannot back is refused whole rather than paid
    ///         from another row's custody (the "no row goes negative"
    ///         invariant).
    /// @param row       The {LibVaipakam.RewardCustodyRow} ordinal.
    /// @param requested The debit asked for.
    /// @param available What the row holds.
    error RewardCustodyRowShort(uint8 row, uint256 requested, uint256 available);
    /// @notice #1566 slice 4 PR B — the activation ceremony has already run
    ///         on this chain (or a bootstrap writer was called after it).
    error RewardCustodyAlreadyActivated();
    /// @notice #1566 slice 4 PR B — the operation needs the holder custody to
    ///         be activated on this chain and it is not.
    error RewardCustodyNotActivated();
    /// @notice #1566 slice 4 PR B — activation was attempted on an
    ///         `Unconfigured` deployment, which has no delivered ledger to
    ///         bind to and keeps the Diamond-custody column forever.
    /// @param role The resolved {LibVaipakam.RewardRole} ordinal.
    error RewardCustodyActivationRequiresConfiguredRole(uint8 role);
    /// @notice #1566 slice 4 PR B (Codex #2186 r4, r5) — activation, or a
    ///         bootstrap write, was attempted on a deployment whose ROUTING
    ///         (every facet with the selectors it serves) is not the one a
    ///         COMPLETE cut recorded under this tree's custody protocol
    ///         version: the custody facet was cut alone, a partial cut — of a
    ///         facet or of a single selector — ran after the record, or the
    ///         record is from an older tree. The reward paths that must read
    ///         the holder may still be stale or unrouted, so custody is not
    ///         switched. Run the complete refresh.
    /// @param stampedVersion  The recorded version (zero: never recorded).
    /// @param requiredVersion This tree's `LibRewardCustody.CUTOVER_VERSION`.
    /// @param stampedRouting  The recorded routing hash.
    /// @param currentRouting  The routing hash now.
    error RewardCustodyActivationRequiresCutover(
        uint32 stampedVersion, uint32 requiredVersion, bytes32 stampedRouting, bytes32 currentRouting
    );
    /// @notice #1566 closure 2 cutover PR 1 — a value-bearing packet arrived
    ///         under an ingress stamp already recorded: the transport
    ///         delivered the same message twice, or two sources collided on
    ///         one id. The second landing is refused whole.
    error IngressPacketReplayed(bytes32 packetHash);
    /// @notice #2204 — a packet-ledger write or read met a kind outside the
    ///         ledger's known set (1 budget, 2 compensation, 3 stranded
    ///         return, 4 ceremony inflow, 5 repatriation return). Refused
    ///         rather than read as any default kind.
    error IngressPacketKindUnknown(uint8 kind);
    /// @notice #1566 closure 2 cutover PR 1 (Codex #2198 r1) — a delivery or
    ///         a compensation arrived for a receipt that has already been
    ///         delivered: a distinct transport message, past the stamp
    ///         guard, naming a reservation the remitter already dispatched
    ///         once. A faulty or compromised remitter; refused whole.
    /// @param receiptKey `keccak256(remitter, remitId)`.
    error IngressReceiptAlreadyDelivered(bytes32 receiptKey);
    /// @notice #1566 closure 2 cutover PR 1 — an R4 return asked the
    ///         holder's `Unclassified` row for more than the stranded record
    ///         holds there.
    /// @param receiptKey `keccak256(remitter, remitId)`.
    /// @param requested  The amount asked from the row.
    /// @param held       What the record holds in the row.
    error RewardCustodyUnclassifiedHeldShort(bytes32 receiptKey, uint256 requested, uint256 held);
    // ─── #1566 closure 2 cutover PR 2 — the legacy reconciliation epoch ────
    /// @notice An entry id was already applied; an operator retry is refused
    ///         rather than consuming a later packet's balance.
    error ReconciliationEntryReplayed(bytes32 entryId);
    /// @notice No packet was recorded under this stamp.
    error ReconciliationPacketUnknown(bytes32 packetHash);
    /// @notice The packet's receipt still carries a live stranded-recovery
    ///         record: its value is reserved for the R4 return and is not
    ///         classifiable.
    error ReconciliationPacketReserved(bytes32 packetHash, uint256 reserved);
    /// @notice #2204 — the packet is of a kind typed in full when it landed
    ///         (a ceremony inflow or a repatriation return): it never holds
    ///         an untyped remainder, so there is nothing to classify.
    error ReconciliationPacketTyped(bytes32 packetHash, uint8 kind);
    /// @notice #1566 closure 2 cutover PR 2 (Codex #2206 r3) — the evidence
    ///         rule: an entry's fresh side would exceed its authenticated
    ///         fresh figure (the packet's transport-attested remainder
    ///         split). Fresh is the
    ///         privileged direction; without evidence, value classifies
    ///         recycled or stays.
    error ReconciliationFreshUnevidenced(bytes32 key, uint256 cumulativeFresh, uint256 authenticated);
    /// @notice The entry asks for more than the packet still holds in the row.
    error ReconciliationExceedsPacketRemainder(bytes32 packetHash, uint256 requested, uint256 remainder);
    /// @notice A row figure cannot cover the exit.
    /// @param figure 0 the row's uncounted figure, 1 the global uncounted
    ///        aggregate.
    error ReconciliationFigureShort(uint8 figure, uint256 requested, uint256 available);
    /// @notice No log entry at this index.
    error ReconciliationEntryUnknown(uint256 index);
    /// @notice A reclassification asks for more than the entry's credit on
    ///         the source side.
    error ReconciliationExceedsCredit(uint256 index, uint256 requested, uint256 credit);
    /// @notice The part of a fresh credit the standing deficit absorbed into
    ///         restitution at credit is not a correction's to move:
    ///         restitution custody moves only through its own dispositions.
    error ReconciliationRestitutionNotMovable(uint256 index, uint256 requested, uint256 movable);
    /// @notice The received side cannot give back what the correction moves.
    error ReconciliationReceivedShort(uint256 requested, uint256 received);
    /// @notice The paid side cannot inherit the debit the correction moves.
    error ReconciliationPaidShort(uint256 requested, uint256 paid);
    /// @notice The recycled consumption cannot give back the debit the
    ///         correction moves.
    error ReconciliationRecycledConsumedShort(uint256 requested, uint256 consumed);
    /// @notice Movable recycled custody is bounded by the UNCOMMITTED bucket.
    error ReconciliationExceedsUncommittedBucket(uint256 requested, uint256 uncommitted);
    /// @notice 3b-ii-A2 (Codex #2308 r11) — a settlement's bucket consumption
    ///         would eat what staging records have reserved: every settlement
    ///         gate reads the bucket's availability, so this names an ungated
    ///         over-consumption rather than stranding a resolving record.
    error RecycleBucketReservedShortfall(uint256 needed, uint256 available);
    /// @notice Spent recycled credit moves to fresh only as far as
    ///         CONSUMPTION (attributed first in queue order) or an inherited
    ///         debit covers it; credit that left by surplus repatriation has
    ///         no fresh-side ledger to inherit it.
    error ReconciliationSpentRecycledNotInheritable(uint256 index, uint256 requested, uint256 inheritable);
    /// @notice #1566 closure 2 cutover PR 2 (Codex #2206 r4) — the mirror
    ///         bound: only spent fresh credit the fresh ledger charged as
    ///         `paid` may move to the recycled side as an inherited debit;
    ///         what a demotion unwound was never paid and has no debit to
    ///         inherit.
    error ReconciliationSpentFreshNotInheritable(uint256 index, uint256 requested, uint256 inheritable);
    /// @notice #1566 closure 2 cutover PR 2 (Codex #2206 r5) — a queue's
    ///         segments and its totals disagree (a walk ran past the last
    ///         segment, or an entry's segments could not give what its
    ///         figures said they held): a defect, refused rather than
    ///         dropping units. `side`: 0 fresh, 1 recycled, 2 absorbed.
    error ReconciliationQueueInconsistent(uint8 side);
    /// @notice #1566 closure 2 cutover PR 2 (Codex #2206 r6) — a correction
    ///         asked while the side's pending takes are not yet written into
    ///         the records; advance the queue first (anyone may).
    error ReconciliationQueueBehind(uint8 side);
    /// @notice A queue side that does not exist (0 fresh, 1 recycled).
    error ReconciliationUnknownSide(uint8 side);
    /// @notice The fresh queue is per era, and only the pre-backfill era
    ///         exists until the transport epochs land: a view asked about any
    ///         other era refuses rather than pairing an empty era-specific
    ///         queue with the global custody figures (Codex #2206 r9).
    error ReconciliationUnknownEra(uint64 era);
    /// @notice #1566 PR C revision — reconciliation entry `index` was made in era `era`, which a role change
    ///         has since retired: its value lives in that era's row, so it is no longer correctable.
    error ReconciliationEntryEraRetired(uint256 index, uint64 era);
    // ─── #1566 transport epochs PR 3a — the day list, the attested split ────
    /// @notice No packet is recorded under this stamp.
    error IngressPacketUnknown(bytes32 packetHash);
    /// @notice #2828 — the packet's day is already stamped: it is recorded
    ///         once, with the record, by the ingress itself, so a packet names
    ///         one day for good.
    error IngressPacketDayAlreadyStamped(bytes32 packetHash);
    /// @notice #2828 — the packet names no day: an epoch is admitted, and a
    ///         part counted toward a day, only for a packet whose ingress
    ///         stamped its day.
    error IngressPacketDayUnnamed(bytes32 packetHash);
    /// @notice The packet's split is already attested. The first attestation
    ///         is the source's record; a differing second one is a faulty
    ///         source, not a correction.
    error IngressPacketAlreadyAttested(bytes32 packetHash);
    /// @notice No reservation was ever issued under this id.
    error RemitReservationUnknown(uint256 remitId);
    /// @notice #1566 transport epochs PR 3b — no batch was admitted under this
    ///         id. Only a budget delivery landing on a deployment
    ///         whose reward custody is activated opens one, at its own
    ///         landing; a compensation, and a budget delivery that landed
    ///         before activation, never hold one.
    error TransportBatchUnknown(bytes32 batchId);
    /// @notice #1566 transport epochs PR 3b — the batch's remainder is already
    ///         parked. Parking is once and for all: the remainder it names is
    ///         what the batch's obligations left, and a second park would
    ///         restate a finished fact.
    error TransportRemainderAlreadyParked(bytes32 batchId);
    /// @notice #1566 transport epochs PR 3b — no remainder is parked for this
    ///         batch, so there is nothing to acknowledge.
    error TransportRemainderNotParked(bytes32 batchId);
    /// @notice #1566 transport epochs PR 3b — this batch's parked remainder is
    ///         already acknowledged, and the acknowledgment is what released
    ///         the batch.
    error TransportRemainderAlreadyAcknowledged(bytes32 batchId);
    /// @notice #1566 transport epochs PR 3b — a classification would take more
    ///         than the batch's PARKED REMAINDER still holds. The remainder is
    ///         what a released batch's obligations left, and classification is
    ///         one of its dispositions (design §5c): stepping it down with each
    ///         classification is what keeps it from reporting value that has
    ///         already left, and the bound falls out of the same arithmetic.
    error TransportRemainderExceeded(bytes32 batchId, uint256 requested, uint256 available);
    /// @notice #1566 transport epochs PR 3b — an old-wire packet whose batch
    ///         has not been released cannot be classified. The only route by
    ///         which what remains of such a packet becomes classifiable is its
    ///         batch's remainder being parked WITH its acknowledgment (design
    ///         §5c): classifying earlier would spend value the batch's own
    ///         listed obligations can still draw.
    error TransportBatchNotReleased(bytes32 packetHash, bytes32 batchId);
    /// @notice #1566 transport epochs PR 3b — the canonical chain refuses to
    ///         build a remittance whose day list exceeds the transport fan-out
    ///         cap. The cap is enforced HERE, at dispatch, because a transport
    ///         payload is immutable once sent: a receive-side refusal would
    ///         retry the same over-cap message forever.
    error TransportDayFanoutExceeded(uint256 dayCount, uint256 cap);
    /// @notice #1566 transport epochs PR 3b-ii-A — a draw asked a day's epochs
    ///         for more than the cursor-visible coverage holds. Unreachable
    ///         from the settle paths, which draw exactly what the day
    ///         primitive priced against the same read in the same
    ///         transaction; kept as the assertion that the two agree.
    error TransportDrawExceedsCoverage(uint256 dayId, uint256 requested, uint256 available);
    /// @dev Linking this batch into this day at its admission would walk back
    ///      past more same-second epochs than one call is allowed to (Codex
    ///      #2276 r7; #2828). The ingress refuses; the transport records the
    ///      message as failed, and its re-execution, in a later second, has
    ///      nothing to walk past.
    error TransportIndexWalkExceeded(bytes32 batchId, uint256 dayId);
    /// @notice #1566 closure 2 cutover PR 2 (Codex #2206 r6) — the unspent
    ///         fresh credit a correction may move with its tokens is bounded
    ///         by the live row net of the outstanding fresh commitments, the
    ///         fresh twin of the uncommitted-bucket bound: what an armed day
    ///         reserved stays in the row for its claims.
    error ReconciliationExceedsUncommittedLive(uint256 requested, uint256 uncommitted);
    /// @notice #1566 slice 4 PR B — the pause epoch the operator established
    ///         the activation figures under is no longer the live one.
    /// @param stated The epoch stated by the caller.
    /// @param live   The current transition count.
    error RewardCustodyActivationStalePauseEpoch(uint64 stated, uint64 live);
    /// @notice #1566 slice 4 PR B — a reconcilable ledger figure is not backed
    ///         by its holder row at activation: the ceremony must fund it
    ///         (custody-only), relocate it (historical inventory) or write it
    ///         down before custody reads switch to the holder.
    /// @param row      The {LibVaipakam.RewardCustodyRow} ordinal.
    /// @param required The ledger figure the row must equal.
    /// @param held     What the row holds.
    error RewardCustodyRowUnbacked(uint8 row, uint256 required, uint256 held);
    /// @notice #1566 slice 4 PR B — the canonical chain's paid-side baseline
    ///         (`received == paid`, which a fresh deploy starts at) does not
    ///         hold at activation.
    error RewardCustodyBaselineNotVerified(uint256 received, uint256 paid);
    /// @notice #1566 slice 4 PR B — the holder's balance cannot be read at
    ///         activation, so the rows cannot be verified against it.
    error RewardCustodyBalanceUnreadable();
    /// @notice #1566 slice 4 PR B — the rows attribute more than the holder
    ///         holds.
    error RewardCustodyUnderHeld(uint256 held, uint256 attributed);
    /// @notice #1566 slice 4 PR B — `fundRewardPool` requires an ACTIVE role
    ///         (`Canonical` or `Mirror`): funding a `Detached` chain would
    ///         credit headroom a zero bound cannot consume and strand the
    ///         allocation across the next transition.
    /// @param role The resolved {LibVaipakam.RewardRole} ordinal.
    error RewardCustodyFundingRequiresActiveRole(uint8 role);
    /// @notice #1566 slice 4 PR B — the funding would push the received
    ///         counter above the interaction pool's lifetime cap; nothing
    ///         above it can ever be paid, so it could only strand.
    error RewardCustodyFundingExceedsCap(uint256 resulting, uint256 cap);
    /// @notice #1566 slice 4 PR B — a bootstrap writer was pointed at a row
    ///         it does not serve (the live-fresh row cannot be relocated from
    ///         the Diamond: an imported `received − paid` is history, not
    ///         money; the pending-surplus, intent, unclassified and
    ///         restitution rows have no bootstrap figure).
    /// @param row The {LibVaipakam.RewardCustodyRow} ordinal.
    error RewardCustodyBootstrapRowNotAllowed(uint8 row);
    /// @notice #1566 slice 4 PR B — a bootstrap writer was called on a
    ///         deployment whose role cannot activate in this slice
    ///         (`Unconfigured` never; `Detached` until PR C): a credit there
    ///         would move funds into the holder, arm the freeze, and leave
    ///         the allocation reachable by nothing.
    /// @param role The resolved {LibVaipakam.RewardRole} ordinal.
    error RewardCustodyBootstrapRequiresActiveRole(uint8 role);
    /// @notice #1566 slice 4 PR B — a bootstrap credit would take a row above
    ///         the ledger figure it backs.
    /// @param row       The {LibVaipakam.RewardCustodyRow} ordinal.
    /// @param requested The credit asked for.
    /// @param room      `figure − row`, what the row may still receive.
    error RewardCustodyBootstrapExceedsLedger(uint8 row, uint256 requested, uint256 room);
    /// @notice #1566 slice 4 PR B (Codex #2186 r3) — a bootstrap release
    ///         asked for more than the row holds ABOVE its ledger figure.
    ///         The release reconciles a row a moved figure left over-backed;
    ///         it never takes a row below its figure.
    /// @param row       The {LibVaipakam.RewardCustodyRow} ordinal.
    /// @param requested The release asked for.
    /// @param excess    `row − figure`, what the row may give back.
    error RewardCustodyBootstrapReleaseExceedsExcess(uint8 row, uint256 requested, uint256 excess);
    /// @notice #1566 slice 4 PR B — a holder-sourced payout named a token
    ///         other than the configured VPFI; the holder's rows describe
    ///         that token only.
    error RewardCustodyPayoutTokenMismatch(address expected, address given);
    /// @notice #1566 slice 4 PR B — a custody entry point that only the
    ///         Diamond itself may reach (a cross-facet self-call from a
    ///         reward path) was called from outside.
    error RewardCustodyOnlyDiamondInternal(address caller);
    /// @notice #1566 slice 4 PR B — a cross-facet custody call failed without
    ///         revert data (the entry point is not routed, or the Diamond's
    ///         fallback refused it).
    error RewardCustodyCallFailed();
    /// @notice A diamond-internal reward-lifecycle hook (InteractionRewardsFacet) reverted with no data.
    error RewardHookCallFailed();
    /// @notice #1566 slice 4 PR B — activation was attempted on a `Detached`
    ///         deployment. Its value-bearing receive ingresses do not yet
    ///         refuse by role (the intended-era gates land with slice 4 PR
    ///         C's era registry), so a delayed packet could relocate custody
    ///         into rows a zero bound can never spend while the freeze
    ///         blocks re-attachment; activation waits for that slice.
    error RewardCustodyActivationDetachedNotSupported();
    /// @notice #1566 slice 4 PR B — a restitution correction claims more of
    ///         the paid side than the ledger holds.
    error RewardCustodyRestitutionCorrectionExceedsPaid(uint256 requested, uint256 paid);
    /// @notice #1566 slice 4 PR B — the VPFI token cannot be rotated while
    ///         the custody holder's rows describe the current token or the
    ///         holder still holds it: every row is denominated in the
    ///         configured token, so a rotation would relabel live custody.
    ///         Drain the rows and the holder (the token-rotation runbook)
    ///         first.
    error RewardCustodyTokenRotationBlocked(uint256 attributed, uint256 heldInOldToken);
    /// @notice #1566 slice 4 PR B — an overage release exceeds the recorded
    ///         overage position.
    error RewardCustodyOverageExceedsRecorded(uint256 requested, uint256 recorded);
    /// @notice #1566 slice 4 PR B — a mirror's authenticated base chain was
    ///         being rebound directly to a different one. Design §5c: a
    ///         source change passes through `Detached` (the old residual
    ///         retires; delayed packets from the old source are not
    ///         attributed to the new one) — never a direct rebinding.
    error RewardBaseChainRebindRequiresDetach(uint32 current, uint32 requested);
    /// @notice #917 — this chain is RETIRED from the reward mesh. Retirement
    ///         is one-way: the two reward-role setters refuse every write,
    ///         so the chain stays Detached and its return destination stays
    ///         the base it detached from.
    error RewardChainIsRetired();
    /// @notice #917 — `retireRewardChain` was called on a chain that is not a
    ///         mirror detached from a recorded base. `role` is the resolved
    ///         reward role; `detachedFrom` and `detachedFromDeployment` are
    ///         the recorded base chain and Base Diamond (zero when none is
    ///         recorded, e.g. a canonical chain that detached, or a mirror
    ///         whose Base deployment was never configured).
    error RewardChainNotRetirable(uint8 role, uint32 detachedFrom, address detachedFromDeployment);
    /// @notice #1566 slice 4 PR B — a mirror's base reward deployment (its
    ///         funding identity) was being rebound directly to a different
    ///         one while the mirror role stands. Same rule as the base chain:
    ///         detach first.
    error RewardBaseDeploymentRebindRequiresDetach(address current, address requested);
    /// @notice #1460 — the claim's FRESH component exceeds the un-earmarked
    ///         VPFI behind it (`balanceOf(diamond) - recycleBucket`), so
    ///         paying it would leave the recycle bucket claiming tokens that
    ///         are no longer there. Raised on ANY shortfall, partial or
    ///         total — `backingRoom` is frequently non-zero. Distinct from
    ///         {InteractionPoolExhausted}: the 69M schedule may have ample
    ///         headroom while the tokens to honour it have not arrived (a
    ///         mirror whose fresh remit is still in flight, or a deployment
    ///         thin on un-earmarked balance). A FUNDING state, not a
    ///         terminal one — the same claim succeeds once backing lands,
    ///         and the two figures below say how much must land first.
    /// @param requiredFresh Combined fresh BACKING this claim requires after
    ///                      the 69M cap has been applied: the claimant's
    ///                      fresh payout plus the fresh share of any forfeit
    ///                      credited to the recycle bucket. Not a payout
    ///                      figure — the forfeit share never leaves Diamond
    ///                      custody, it is re-labelled into the bucket — and
    ///                      not the raw entitlement, which the cap may
    ///                      already have reduced.
    /// @param backingRoom   Un-earmarked balance actually available.
    error InteractionRewardBackingShort(
        uint256 requiredFresh,
        uint256 backingRoom
    );
    /// @notice The caller's next claimable day does not yet have the
    ///         finalized global denominator broadcast into this chain's
    ///         `knownGlobal*InterestNumeraire18` slots. Per docs/TokenomicsTechSpec.md
    ///         §4a the local fallback path is gone — claimers wait for the
    ///         Base aggregator to finalize and broadcast the day.
    /// @param dayId First day on the claim cursor that is missing a global.
    error InteractionDayGlobalNotFinalized(uint256 dayId);
    /// @notice #1944 consequence 1 — the caller's next claimable day is
    ///         priced, on this gate-armed mirror, to owe FRESH value that
    ///         Base has not yet been proven to have delivered here. The claim
    ///         DEFERS, moving no value: it pays once every part Base sends
    ///         for the day has landed here (each budget packet names its day
    ///         on the wire and is counted at its landing, #2828).
    /// @param dayId The first day the walk parked on for want of delivery.
    error InteractionDayAwaitingDelivery(uint256 dayId);
    /// @notice User attempted to withdraw more VPFI than their vault
    ///         currently holds.
    error VPFIVaultBalanceInsufficient();

    // ─── Cross-Chain Reward Accounting (docs/TokenomicsTechSpec.md §4a) ──────
    /// @notice Aggregator / finalize / broadcast-trigger surface called
    ///         on a non-canonical Diamond (Base is the canonical reward chain).
    error NotCanonicalRewardChain();
    /// @notice Trusted ingress handler invoked by an address other than
    ///         the Diamond's registered `rewardMessenger`.
    error NotAuthorizedRewardMessenger();
    /// @notice `rewardMessenger` has not been configured on this Diamond yet.
    error RewardMessengerNotSet();
    /// @notice Mirror-side Diamond has not been told the canonical
    ///         reward chain's EVM chain id (`baseChainId`) yet.
    error BaseChainIdNotSet();
    /// @notice Day id in the caller's request is not strictly less than
    ///         the current interaction day — only fully-elapsed days can
    ///         be reported or finalized.
    error RewardDayNotElapsed();
    /// @notice Same `(dayId, sourceChainId)` report already received — the
    ///         idempotency key rejects replays to preserve claim determinism.
    error ChainDayAlreadyReported();
    /// @notice A chain report arrived AFTER `dailyGlobalFinalized[dayId]`
    ///         was set. Recorded for audit, not aggregated.
    error ReportAfterFinalization();
    /// @notice `finalizeDay(dayId)` called twice for the same day. The
    ///         first call is authoritative; this preserves downstream
    ///         claim determinism on the broadcast consumers.
    error DayAlreadyFinalized();
    /// @notice `finalizeDay(dayId)` called before every expected mirror
    ///         reported AND before the `rewardGraceSeconds` fallback
    ///         window elapsed.
    error DayNotReadyToFinalize();
    /// @notice #2613 / #2621 — Base's expected-source list is empty or leaves
    ///         Base itself out, and a finalization against either would zero
    ///         real interest for good. `setExpectedSourceChainIds` refuses to
    ///         store such a list, and a permissionless `finalizeDay` refuses
    ///         one stored before that check. The admin `forceFinalizeDay`
    ///         override is not refused by it.
    error ExpectedSourceListUnusable();
    /// @notice `sourceChainId` on an inbound COMMITMENT report is neither in
    ///         the Base aggregator's `expectedSourceChainIds` list nor shown by
    ///         the day's own records to have taken part. (Day reports are not
    ///         refused for this since #2618: an off-list chain's day figures
    ///         are stored and simply not counted.)
    error SourceChainIdNotExpected();
    /// @notice Mirror-side rebroadcast attempted to overwrite a global
    ///         denominator that was already set for the same day with a
    ///         different value.
    error KnownGlobalAlreadySet();

    /// @notice #1222 M3 B2-b — a V2 broadcast packet's embedded destination
    ///         chain id does not match this chain (a delayed delivery after
    ///         a destination-list edit, or a governance replay, must never
    ///         apply another chain's funded figures here).
    error BroadcastDestinationMismatch(uint256 destChainId);

    // ─── #1434 P2-w1 — V3 broadcast + versioned lapse schedule ──────────────

    /// @notice `lapseWindowSeconds` outside the hard-coded `[3 days,
    ///         30 days]` bounds (design §7).
    error LapseWindowOutOfBounds(uint64 lapseWindowSeconds);
    /// @notice `dispatchCutoffGap` outside the hard-coded `[6 hours,
    ///         7 days]` bounds (design §7).
    error DispatchCutoffGapOutOfBounds(uint64 dispatchCutoffGap);
    /// @notice The relational bound `lapseWindowSeconds >= dispatchCutoffGap
    ///         + 48 hours` failed — such a version would place the dispatch
    ///         cutoff at (or before) finalization and forbid every
    ///         compensation for every day frozen under it, unrepairably
    ///         (frozen parameters are permanent). Refused, never stored.
    error LapseScheduleMarginViolated(
        uint64 lapseWindowSeconds, uint64 dispatchCutoffGap
    );
    /// @notice {broadcastGlobalTo}'s destination has no day-scoped
    ///         historical standing for `dayId` (neither included in its
    ///         finalized denominator nor holding a chain-day commitments
    ///         record) — the permissionless heal only re-delivers facts a
    ///         destination already had a stake in.
    error DestinationHasNoDayStanding(uint256 dayId, uint256 destChainId);
    /// @notice A broadcast arrived carrying a zero `finalizedAt`. An honest
    ///         Base never sends one (finalization freezes the clock in the
    ///         same call), so this fails closed as a re-executable CCIP
    ///         message.
    error BroadcastClockMissing(uint256 dayId);
    /// @notice #1944 — a broadcast reached a Diamond whose reward role is
    ///         `role` (`LibVaipakam.RewardRole`: 0 Canonical, 2 Unconfigured),
    ///         which takes none. Only a Mirror (or a Detached former mirror,
    ///         for an in-flight packet) applies one, because the day delivery
    ///         gate binds by role: a day stamped while the chain was not yet a
    ///         mirror could be paid unproven and then re-held once it became
    ///         one. Fails closed as a re-executable CCIP message.
    error BroadcastRoleRefused(uint8 role);
    /// @notice #1944 — a reward broadcast for `dayId` arrived on a chain whose own
    ///         funding record for that day is already stamped with no
    ///         broadcast applied: the chain funded the day itself while it was
    ///         canonical. The record has one writer, so the packet is refused
    ///         and stays a failed, re-executable message (Codex #2879).
    error DayFundedLocally(uint256 dayId);
    /// @notice A V3 broadcast named a different Base deployment than the one
    ///         already recorded for this day (§2h constraint 20 — a delayed
    ///         broadcast from a retired deployment must never install its
    ///         clock, schedule or zeroed marker into the new era).
    error BroadcastEraMismatch(
        uint256 dayId, address recordedEra, address packetEra
    );
    /// @notice A V3 broadcast's `baseDeployment` does not match this
    ///         mirror's configured CURRENT Base deployment — or that
    ///         config is unset (`expected == 0`), in which case the V3
    ///         ingress is deliberately dark (Codex #1632 r1: the per-day
    ///         era record cannot defend the FIRST install, so the ground
    ///         truth must be explicit, and fail-closed while unarmed).
    error BroadcastEraUnauthenticated(
        uint256 dayId, address expected, address packetEra
    );
    /// @notice A re-delivered V3 broadcast disagreed with the day's already-
    ///         installed frozen clock facts (finalizedAt / schedule version /
    ///         inline parameters / zeroed marker).
    error BroadcastClockDivergence(uint256 dayId);
    /// @notice #1434 P2-w2 — a P2 compensation payload's per-side shares
    ///         sum past the delivered amount (malformed payload; both
    ///         shares floor when scaled, so an honest wire can never trip
    ///         this).
    error CompensationSharesExceedDelivery(
        uint256 lenderShare18, uint256 borrowerShare18, uint256 amount
    );
    /// @notice #1434 P2-w2 — the compensation broadcast-arrival hook is
    ///         Diamond-internal (the reporter facet invokes it through the
    ///         Diamond's own fallback); any other caller is rejected.
    error CompensationHookNotSelf(address caller);
    /// @notice #1634 r3 — the R3 dispatch cutoff: a compensation must not
    ///         dispatch within `dispatchCutoffGap` of the day's frozen
    ///         expiry — bridge latency could carry it past expiry, where
    ///         the mirror quarantines it (reason 3) after Base has already
    ///         closed the day and consumed headroom.
    error CompensationDispatchPastCutoff(
        uint256 dayId, uint256 expiry, uint64 dispatchCutoffGap
    );

    // ─── #1434 P2-w3 — the compensation quote (§1.4) ────────────────────────

    /// @notice The quote surfaces only exist for a deliberately-zeroed day
    ///         (the V3 marker — §1.1).
    error CompQuoteDayNotZeroed(uint256 dayId);
    /// @notice R1d (§2.3) — the day's LOCAL interest close has not run;
    ///         zero totals would be ambiguous (unfolded vs genuinely
    ///         zero). `closeDay` is permissionless: anyone can produce the
    ///         missing fact and retry.
    error CompQuoteLocalCloseMissing(uint256 dayId);
    /// @notice The day has lapsed (or short-lapsed) — the compensation
    ///         window is over; the loss was recorded at the lapse.
    error CompQuoteDayLapsed(uint256 dayId);
    /// @notice Accumulation is closed: the quote was already dispatched
    ///         (its inputs are frozen, so there is nothing to
    ///         re-accumulate — re-DISPATCH is the retry lever).
    error CompQuoteAlreadyDispatched(uint256 dayId);

    /// @notice #1656 r11 — the day's lapse loss is recorded EXACT
    ///         (conservation proved), so its completed accumulation may
    ///         not be reset out from under the published record.
    error CompQuoteResetRefusedExactLoss(uint256 dayId);

    // ── #1434 P2-w5 — the R4 stranded return + recovery position ──

    /// @notice The caller is not the configured return-channel receiver.
    error OnlyStrandedReturnReceiver(address caller);

    /// @notice The return names a reservation issued by ANOTHER Base
    ///         deployment (pre-rotation dispatch) — settles via the R6e
    ///         rotation runbook, never here.
    error StrandedReturnWrongEra(address remitter);

    /// @notice No reservation exists under this remitId.
    error StrandedReturnUnknownReservation(uint256 remitId);

    /// @notice The authenticated source chain is not the chain this
    ///         reservation was dispatched to (Codex #1600 r1 P1 — the
    ///         chain binding).
    error StrandedReturnWrongSourceChain(uint32 got, uint32 want);

    /// @notice Wrong token, zero actual, or actual above declared.
    error StrandedReturnDeliveryInvalid();

    /// @notice #1660 r1 — the named reservation is not a COMPENSATION
    ///         dispatch (single-day, fresh-only, per-side declared): an
    ///         ordinary batch reservation's recycled component never
    ///         charged the lifetime cap, so crediting its total would
    ///         mint uncharged re-dispatch capacity (a 69M bypass).
    error StrandedReturnNotCompensation(uint256 remitId);

    /// @notice #1660 r2 — the reported day is not the reservation's own
    ///         single day: settlement and loss evidence must bind to the
    ///         authoritative obligation, never a wire-supplied one.
    error StrandedReturnWrongDay(uint256 got, uint256 want);

    /// @notice #1660 r3 - the receipt was CONSUMED (consumed ack or its
    ///         forced equivalent): its value backs mirror claims, so a
    ///         return against it would reuse the dispatch cap lineage.
    error StrandedReturnConsumedReceipt(uint256 remitId);

    /// @notice #1660 r4 - the return arrived before the receipt's ack:
    ///         positive NON-consumption evidence (an Acked-non-consumed
    ///         or Released reservation) is required before any credit,
    ///         because out-of-order transport could otherwise land a
    ///         faulty mirror's return ahead of its consumed attestation.
    ///         Re-executable once the permissionless ack lands.
    error StrandedReturnAwaitingAck(uint256 remitId, uint8 status);

    /// @notice #1660 r6 - the ack wire's classification word is zero (an
    ///         unassigned value) or out of range, refused re-executably
    ///         rather than misread.
    error RemitAckClassificationInvalid(uint8 classification);

    // -- #1434 P2-w6 - the recovery ceremony + R6e rotation --

    /// @notice Ceremony records apply to RELEASED reservations only.
    error CeremonyReservationNotReleased(uint256 remitId);

    /// @notice recovered + terminal loss would pass the reservation's
    ///         dispatched total - over-recording refused.
    error CeremonyExceedsStranded(uint256 remitId, uint256 sum, uint256 total);

    /// @notice The Diamond does not hold the value the ceremony claims
    ///         arrived - a books-only recovery must roll back here.
    error CeremonyInflowNotBacked(uint256 remitId, uint256 bal, uint256 need);

    /// @notice #1662 r1 — a ceremony component exceeds the reservation's
    ///         own dispatched provenance split (fresh vs recycled).
    error CeremonyProvenanceExceeded(
        uint256 remitId,
        uint256 component,
        uint256 bound
    );

    /// @notice #1662 r2 — an uncharged re-dispatch exceeds the NAMED
    ///         source receipt's own unspent recovery credit.
    error RecoveryReceiptCreditInsufficient(
        uint256 sourceRemitId,
        uint256 requested,
        uint256 unspent
    );

    /// @notice #1662 r2 — the imported tuple names the gate SENTINEL as
    ///         its old-era remit id (the operator read the retiring
    ///         deployment's visible gate instead of its imported record).
    error ImportedTupleIsSentinel();

    /// @notice #1662 r5 — this tuple was already imported once. One
    ///         parcel, one import: the gate returns to zero at settlement,
    ///         so a replay would mint a second attribution.
    error ImportedTupleAlreadySeen(uint32 dstChainId, uint256 oldRemitId);

    /// @notice Imported tuple names zero or THIS deployment (an own-era
    ///         reservation needs no import).
    error ImportedTupleInvalid(address oldRemitter);

    /// @notice No imported marker stands for this chain.
    error ImportedMarkerMissing(uint32 dstChainId);

    /// @notice A from-recovery dispatch exceeds the recovery position
    ///         balance (recovered − redispatched).
    error RecoveryPositionInsufficient(uint256 requested, uint256 available);
    /// @notice The side's conservation sum does not equal the day's folded
    ///         side total — the accumulation has not covered every entry.
    error CompQuoteIncomplete(
        uint256 dayId, uint8 side, uint256 conservation18, uint256 total18
    );
    /// @notice A quote arrived for a day Base has not finalized.
    error CompQuoteDayNotFinalized(uint256 dayId);
    /// @notice A quote arrived for a chain-day that was never zeroed out of
    ///         the denominator (and holds no prior quote record).
    error CompQuoteDayNotIneligible(uint256 dayId, uint32 chainId);
    /// @notice A re-quote arrived AFTER the day was funded — the funded
    ///         amount was bounded by the quote standing at dispatch, which
    ///         is the receipt-bound obligation supplements top up against.
    error CompQuoteDayAlreadyFunded(uint256 dayId, uint32 chainId);
    /// @notice #1434 P2-w3 — a manual compensation needs a STANDING quote:
    ///         the sizing evidence is the mirror's authenticated
    ///         counterfactual share, never operator judgment alone.
    error CompensationNotQuoted(uint256 dayId, uint32 chainId);
    /// @notice #1434 P2-w3 — the per-side amounts exceed the standing
    ///         quote (each side separately — an aggregate bound would
    ///         admit overfunding one side while shorting the other).
    error CompensationExceedsQuote(
        uint256 lenderAmount18,
        uint256 borrowerAmount18,
        uint256 quotedLender18,
        uint256 quotedBorrower18
    );
    /// @notice #1434 P2-w3 (#1636 r1) — the quote surface needs the day's
    ///         frozen pool stamp (the Δq numerator); pricing without it
    ///         would quote (0,0) and wrongly resolve a demand-carrying day
    ///         to zero.
    error CompQuoteDayPoolStampMissing(uint256 dayId);
    /// @notice #1434 P2-w3 (#1636 r1) — a re-delivered quote's sending
    ///         Diamond diverges from the era the standing quote is bound
    ///         to; a stale-era wire must not overwrite newer evidence.
    error CompQuoteEraMismatch(
        uint256 dayId,
        uint32 chainId,
        address boundEra,
        address arrivedEra
    );
    /// @notice #1434 P2-w3 (#1636 r2) — the quote ingress is FAIL-CLOSED
    ///         until the operator registers the sending chain's current
    ///         mirror Diamond: without a configured ground truth, a
    ///         delayed retired-era wire could be the FIRST arrival and
    ///         bind (or zero-clear) the day unchallenged.
    error CompQuoteMirrorEraUnset(uint32 chainId);
    /// @notice #1434 P2-w3 (#1636 r4) — a resolved-zero standing quote is
    ///         TERMINAL and refuses the era-rotation clear: its (0,0)
    ///         ingress already retired the day's manual-funding anchor,
    ///         deleting the record would strand the chain-day outside
    ///         every admission path, and a re-quote under ANY era is
    ///         deterministically (0,0) again — there is nothing to
    ///         restate.
    error CompQuoteResolvedZeroFinal(uint256 dayId, uint32 chainId);
    // ─── #1434 P2-w4 — lapse terminals + R6 gate + supplemental ─────────────
    /// @notice The full-lapse terminal needs a deliberately-zeroed day.
    error LapseDayNotZeroed(uint256 dayId);
    /// @notice A compensated day never takes the FULL lapse — its exits
    ///         are the supplemental top-up or the short-lapse terminal.
    error LapseDayCompensated(uint256 dayId);
    /// @notice R1d — no lapse before the day's local interest close ran
    ///         (a lapse without a fold would retire unfolded demand).
    error LapseDayLocalCloseMissing(uint256 dayId);
    /// @notice The day has no frozen clock, or froze under version 0
    ///         (pre-schedule) — not lapse-eligible; healable by re-broadcast.
    error LapseDayClockMissing(uint256 dayId);
    /// @notice The day's frozen expiry has not passed.
    error LapseDayNotExpired(uint256 dayId, uint256 expiry);
    /// @notice The day already reached a terminal (lapsed, short-lapsed,
    ///         or resolved-zero) — terminals are monotone.
    error LapseDayAlreadyTerminal(uint256 dayId);
    /// @notice The short-lapse terminal needs a CONFIRMED compensation.
    error ShortLapseNotCompensated(uint256 dayId);
    /// @notice The pools cover the standing per-side quotes — nothing is
    ///         short; the day prices at full Δq already.
    error ShortLapseNotShort(uint256 dayId);
    /// @notice §2.5's bounded deadline (min(lastQualifying + window,
    ///         first + 3×window)) has not passed.
    error ShortLapseDeadlineNotReached(uint256 dayId, uint256 deadline);
    /// @notice R6 — one compensation reservation in flight per chain; the
    ///         standing one must settle (ACK / return / recovery) first.
    error CompensationGateHeld(uint32 chainId, uint256 outstandingRemitId);
    /// @notice A supplemental tops up a day a manual remit already CLOSED.
    error SupplementalDayNotClosed(uint256 dayId, uint32 chainId);
    /// @notice The closing reservation must be ACKED (value consumed) —
    ///         for a dead reservation, release is the tool.
    error SupplementalReservationNotAcked(uint256 remitId, uint8 status);
    /// @notice #1434 P2-w4 — the short-compensated terminal measures the
    ///         shortfall against the day's COMPLETED quote, and this mirror
    ///         has sent none for the day. Every honest compensation is
    ///         quoted first, so this is a fail-closed check.
    error ShortLapseQuoteMissing(uint256 dayId);
    /// @notice #1434 P2-w4 — the supplemental's bound reads the per-side
    ///         funded record that every manual compensation dispatch
    ///         stamps. A day closed by any other remit has none, so it is
    ///         not a compensation day to top up.
    error SupplementalFundedRecordMissing(uint256 dayId, uint32 chainId);

    // ─── Per-Asset Pause ────────────────────────────────────────────────────
    /// @notice Creation path touched an asset that has been paused by
    ///         governance. Exit paths (repay / liquidate / claim / withdraw)
    ///         remain open for existing positions; only NEW exposure through
    ///         this asset is blocked.
    /// @param asset The paused asset that triggered the revert.
    error AssetPaused(address asset);

    // ─── Permit2 ────────────────────────────────────────────────────────────
    /// @notice Permit2 path rejected because the signed `permit.permitted.token`
    ///         does not match the protocol-expected asset for the action.
    ///         Defends against a frontend bug or malicious frontend tricking
    ///         the user into signing a permit for the wrong ERC-20: without
    ///         this check Permit2 would faithfully pull the signed token,
    ///         while the protocol would record state as if the expected
    ///         asset had been funded.
    /// @param expected The asset the protocol entry point expected.
    /// @param signed   The asset the user signed over in the Permit2 digest.
    error Permit2TokenMismatch(address expected, address signed);

    // ─── T-034 — Periodic Interest Payment ──────────────────────────────────
    /// @notice Master kill-switch is off — cadence != None blocked at
    ///         `createOffer`, and `settlePeriodicInterest` (PR2) is
    ///         entirely closed. See LibVaipakam.ProtocolConfig
    ///         `periodicInterestEnabled`.
    error PeriodicInterestDisabled();

    /// @notice Filter 1 / Filter 2 violation at `createOffer`. The
    ///         lender picked a cadence whose interval is ≥ duration
    ///         (Filter 1 — interval not strictly less than duration),
    ///         OR whose duration / threshold combination is outside
    ///         the matrix in
    ///         docs/DesignsAndPlans/PeriodicInterestPaymentDesign.md §3.
    /// @param cadence The cadence value the lender chose.
    /// @param duration The loan duration in days.
    /// @param principalNumeraire The principal value in numeraire-units
    ///        (1e18-scaled), as resolved at create time via the
    ///        configured `numeraireOracle` (or USD direct when unset).
    /// @param threshold The current
    ///        `minPrincipalForFinerCadence` value in numeraire-units.
    error CadenceNotAllowed(
        uint8 cadence,
        uint256 duration,
        uint256 principalNumeraire,
        uint256 threshold
    );

    /// @notice Filter 0 violation at `createOffer`. Either the lending
    ///         asset OR the collateral asset is illiquid AND the
    ///         lender tried to set a cadence other than `None`.
    ///         Periodic settlement is only meaningful when both sides
    ///         can be auto-liquidated; illiquid loans must run on the
    ///         terminal-only path. See design doc §3.0.
    /// @param principalLiquidity 0 = Liquid, 1 = Illiquid.
    /// @param collateralLiquidity 0 = Liquid, 1 = Illiquid.
    /// @param cadence The cadence value the lender chose.
    error CadenceNotAllowedForIlliquid(
        uint8 principalLiquidity,
        uint8 collateralLiquidity,
        uint8 cadence
    );

    /// @notice `settlePeriodicInterest` was called before the period's
    ///         grace window expired. Settler must wait until
    ///         `lastPeriodicInterestSettledAt + intervalDays(cadence) +
    ///         the period's grace` before retrying.
    /// @param loanId Loan identifier.
    /// @param dueAt Period boundary (inclusive of grace).
    /// @param graceEndsAt Earliest timestamp at which settle is allowed.
    error PeriodicSettleNotDue(uint256 loanId, uint256 dueAt, uint256 graceEndsAt);

    /// @notice `settlePeriodicInterest` cannot operate on this loan —
    ///         either the cadence is None (terminal-only repayment) or
    ///         the loan isn't in `Active` status.
    error PeriodicSettleNotApplicable(uint256 loanId);

    /// @notice The current period's own grace would end on or after the
    ///         loan's due date, so its interest has no sale of its own: it is
    ///         paid with the loan.
    /// @param loanId    Loan identifier.
    /// @param shortfall What the period is short, in the lending asset.
    error PeriodicInterestDueWithLoan(uint256 loanId, uint256 shortfall);

    /// @notice Auto-liquidate path required a swap, but the settler
    ///         provided an empty `adapterCalls` list. Settle reverts
    ///         rather than emitting a soft-fail event because the
    ///         shortfall cannot be covered without selling collateral.
    error PeriodicSettleSwapPathRequired(uint256 loanId, uint256 shortfall);

    /// @notice Auto-liquidate path attempted but every adapter in the
    ///         supplied try-list reverted or was refused under the delivery
    ///         rule (#2472: sold less than offered, or delivered less than
    ///         reported), each attempt unwound. Period is still due —
    ///         settler must retry with a fresh quote / different venues.
    error PeriodicSettleSwapFailed(uint256 loanId);

    /// @notice A refinance reached the old loan while its current
    ///         periodic-interest period is overdue past its grace
    ///         window (the accept reverts). Someone must first run `settlePeriodicInterest`
    ///         on the old loan so the original lender is made whole
    ///         BEFORE the refinance overwrites the loan's state.
    /// @param oldLoanId The loan being refinanced.
    /// @param graceEndsAt Timestamp from which a settler call would be
    ///        accepted on the old loan (i.e. the moment the refinance
    ///        gate first failed).
    error RefinanceRequiresPeriodSettle(uint256 oldLoanId, uint256 graceEndsAt);

    // ─── T-048 — Predominantly Available Denominator (PAD) ─────────────

    /// @notice The price guard's refusal when its numeraire is not the PAD
    ///         and it cannot compute the PAD/numeraire rate: neither the
    ///         direct rate feed nor both ETH legs are set (#3272: raised by
    ///         the guard, carried here so a forwarded revert decodes from
    ///         the Diamond's ABI). Recovered only by the guard's own delayed
    ///         config change.
    error PadNumeraireRateUnavailable();

    /// @notice Reverted when the operator sets
    ///         `padNumeraireRateFeed` but the feed read returns a
    ///         non-positive answer or is stale beyond the
    ///         secondary-oracle staleness budget. Operator must point
    ///         at a fresh feed or clear the slot to fall back to the
    ///         derived rate.
    error PadNumeraireRateFeedStale();

    /// @notice T-090 v1.1 (#389) — every voluntary-close,
    ///         collateral-mutating, and lender-protection entry point
    ///         that touches `loan.borrower`'s vault MUST revert with
    ///         this error while an intent-based swap-to-repay commit
    ///         is live for the loan. The borrower committed their
    ///         collateral to a Fusion order; the diamond holds it
    ///         custodially and the loan's standard vault-pull paths
    ///         would either revert (vault empty) or orphan the
    ///         custodial slot (loan flips state but custody stays).
    ///
    ///         Caller resolutions:
    ///           • Voluntary callers (RepayFacet, PrecloseFacet,
    ///             RefinanceFacet, v1 SwapToRepayFacet,
    ///             AddCollateralFacet, PartialWithdrawalFacet) — wait
    ///             for the borrower's `cancelSwapToRepayIntent` or
    ///             the 24h `cancelExpiredIntent`. No lender-
    ///             protection urgency justifies overriding the
    ///             borrower's committed window.
    ///           • Lender-protection callers (RiskFacet's 4 HF-
    ///             liquidation entry points, RiskMatchLiquidationFacet
    ///             internal-match, RepayFacet's
    ///             `_autoLiquidatePeriodShortfall`,
    ///             `DefaultedFacet.triggerDefault`) — only revert
    ///             when the loan is still healthy enough to honour
    ///             the borrower's window. When the loan is already
    ///             liquidatable / defaultable on time grounds, the
    ///             entry point force-cancels the intent (returns
    ///             collateral, clears state, emits
    ///             `SwapToRepayIntentForceCancelled`) and proceeds.
    ///
    ///         See `docs/DesignsAndPlans/SwapToRepayIntentBased.md`
    ///         §5.8 for the block-vs-force-cancel matrix.
    error IntentPending(uint256 loanId);

    /// @notice #569 decision D-2 (2026-06-13) — VPFI may not be used as
    ///         the prepay asset for an NFT-rental offer. Prepaid
    ///         rent sits in the renter's vault under the loan's rent lien,
    ///         and it must never count toward a holding tier. Enforced at BOTH
    ///         offer-create (`OfferCreateFacet._createOfferSetup`) AND
    ///         offer-accept (`OfferAcceptFacet._acceptOffer`) — the
    ///         accept-time check closes the window where an offer was
    ///         created before `vpfiToken` was configured (Codex #572 P1).
    ///         See `docs/DesignsAndPlans/EncumbranceLifecycleMap.md` §2.
    error VpfiNotAllowedAsRentalPrepay();

    /// @notice #1351 (M2 PR-2) — a post-`D*` reward day reached claim/sweep with
    ///         no explicit `dayCapMode` stamp. FAIL CLOSED: such a day is NOT a
    ///         legacy day. Finalize retires the ETH-ratio threshold on armed
    ///         days (`dayCapThreshold18 = max`), so silently treating a
    ///         mode-less armed day as `LegacyEthRatio` would price it with a
    ///         DISABLED cap — i.e. pay it uncapped.
    error DayCapModeUnsetPostCutover(uint256 dayId);

    /// @notice #1351 (M2 PR-2) — an entry handed to `processUserSideDay` broke
    ///         the transfer-set contract: it belongs to another user, sits on
    ///         the other side, or does not cover the day being priced. The
    ///         primitive keys the `(user, side, day)` budget off the FIRST
    ///         entry, so a mismatched set would charge the wrong ceiling and
    ///         pay slices the claimant never earned.
    error RewardEntrySetMismatch(uint256 entryId);

    // ─── #1222 M3 B2-d1 — mirror→Base commitment report ─────────────────────

    /// @notice The commitment report is a MIRROR-only surface: it computes this
    ///         chain's day-D claimable-liability and ships it to the canonical
    ///         (Base) reward chain. Reverts on Base (canonical) and on a
    ///         single-chain deploy (no baseChainId).
    error CommitmentReportOnlyMirror();

    /// @notice A commitment batch/report targeted a day that is not armed
    ///         (`governorCommitArmedFromDay == 0 || dayId < it`) — the
    ///         commitment gate is inert on unarmed days, so there is nothing to
    ///         report.
    error CommitmentDayNotArmed(uint256 dayId);

    /// @notice A commitment batch reached a day whose per-chain funding stamp
    ///         has not arrived yet (the Base→mirror broadcast is pending), so
    ///         the per-side pool — and thus the liability — cannot be priced.
    ///         The report must wait for the broadcast (delays, never zeroes).
    error CommitmentStampNotArrived(uint256 dayId);

    /// @notice The mirror's day-`dayId` local interest close has not run yet
    ///         (`chainReportSentAt[dayId] == 0`) — the demand-conservation
    ///         totals the report's completeness is proven against are not
    ///         final, so a quiet-LOOKING day must not ship the once-only
    ///         report (Codex #1425 r1: a Base grace/force-finalize stamps the
    ///         mirror even when its own close never ran).
    error CommitmentDayNotLocallyClosed(uint256 dayId);

    /// @notice A commitment batch's entry ids were not STRICTLY INCREASING
    ///         (within the batch and versus the stored per-(day, side)
    ///         cursor) — the monotonic ordering is the dedup that guarantees
    ///         each entry is accumulated exactly once. `entryId` is the
    ///         offending id.
    error CommitmentEntriesNotAscending(uint256 entryId);

    /// @notice An entry handed to a commitment batch is not on the claimed
    ///         `side` or does not cover the reported day — the
    ///         mirror recomputes each unit's contribution from its OWN storage,
    ///         so a mismatched entry (the keeper cannot inflate) is rejected.
    error CommitmentEntryMismatch(uint256 entryId);

    /// @notice `sendCommitmentReport` was called for a day whose per-side
    ///         commitments are not both COMPLETE (the demand-conservation proof
    ///         has not been satisfied on one or both sides).
    error CommitmentDayNotComplete(uint256 dayId);

    /// @notice A commitment batch or send targeted a day whose report was
    ///         already dispatched to Base (whole-day idempotency).
    error CommitmentReportAlreadySent(uint256 dayId);

    // ─── #1222 M3 B2-d2 — delivered-backing remit ledger ────────────────────

    /// @notice The referenced remit reservation does not exist or is not in
    ///         the state the operation requires (ack-finalize and release
    ///         both require a PENDING reservation).
    error RemitReservationNotPending(uint256 remitId);

    /// @notice A remit ack arrived from a chain other than the reservation's
    ///         destination — a mirror must only ack remittances addressed to
    ///         it (`expected` is the reservation's destination chain).
    error RemitAckChainMismatch(uint256 remitId, uint32 expected, uint32 got);

    /// @notice `sendRemitAck` was called for a `remitId` this mirror holds no
    ///         receipt record for (never delivered here, or a legacy pre-d2
    ///         delivery that carried no remitId).
    error ReceivedRemitNotFound(uint256 remitId);

    /// @notice A mirror-only remit surface (the ack path) was called on the
    ///         canonical chain or a single-chain deploy.
    error OnlyMirrorRewardChain();

    /// @notice A remit receipt's recorded source chain no longer matches the
    ///         configured base chain (owner base rotation): remit ids are
    ///         per-deployment, so acking a stale receipt toward the NEW base
    ///         could finalize an unrelated same-numbered reservation there.
    ///         The old deployment's reservation resolves through its own
    ///         operator valves.
    error ReceivedRemitStale(uint256 remitId, uint32 recordedSrcChainId);

    /// @notice A remit ack's echoed source-sender is not THIS deployment:
    ///         the receipt it was computed from belongs to a different
    ///         (pre-rotation) canonical deployment whose remit numbering is
    ///         unrelated — finalizing on it would mark a reservation
    ///         delivered that never was.
    error RemitAckSenderMismatch(uint256 remitId, address srcSender);

    /// @notice `releaseRemitReservation` was called before the reservation
    ///         aged past the reconciliation timeout (plan §M3: the operator
    ///         terminal runs only AFTER a timeout — a merely-delayed CCIP
    ///         message must not have its days re-opened while it can still
    ///         execute). `earliest` is the first allowed timestamp.
    error RemitReleaseTooEarly(uint256 remitId, uint256 earliest);

    /// @notice #1222 M3 B2-d5 — an arriving remit declared a RECYCLED share
    ///         larger than the VPFI actually delivered. The recycled share is
    ///         a COMPONENT of the delivery, so it can never exceed it; a
    ///         payload claiming otherwise would relocate custody the Diamond
    ///         never received and over-back the mirror's recycle bucket.
    ///         The receiver already scales the declared share to what landed,
    ///         so this is the Diamond's own independent bound on a
    ///         malformed or hostile ingress.
    error RecycledShareExceedsDelivery(uint256 recycledShare, uint256 amount);

    /// @notice #1434 P1-a — an arriving remit declared a FRESH share larger
    ///         than the part of the delivery the recycled share left over.
    ///         Twin of {RecycledShareExceedsDelivery}, and bounded against
    ///         the REMAINDER rather than against the delivery: two shares can
    ///         each be no larger than `amount` and still sum past it, which
    ///         would let one delivery be counted as both relocated recycled
    ///         custody and armed fresh funding.
    /// @param freshShare  The declared fresh component.
    /// @param freshRoom   `amount − recycledShare`, all that was left for it.
    error FreshShareExceedsDelivery(uint256 freshShare, uint256 freshRoom);

    /// @notice #1222 M3 B2-d3 — `setExpectedSourceChainIds` was given the
    ///         same chain id twice. The per-chain funding resolution treats
    ///         each entry independently, so a duplicate would double-count
    ///         that chain's demand target, self-fund its availability twice
    ///         (breaking SS7 #6's `sat(consumed − released) ≤ reported`),
    ///         and clobber the shared
    ///         per-(day, chain) funding stamp.
    error DuplicateExpectedChainId(uint32 chainId);

    /// @notice The manual-budget path requires the `(dayId, chainId)` still
    ///         marked remit-ineligible — the un-cleared flag is the on-chain
    ///         evidence the day was finalized with this chain ZEROED out of
    ///         the denominator (run the manual remit BEFORE any
    ///         `reconcileCommitmentRemitEligibility` clear).
    error RemitDayNotManualEligible(uint256 dayId, uint32 chainId);

    /// @notice The (chain, day) was already funded or terminally closed by a
    ///         remit batch — a day funds at most once (a RELEASED
    ///         reservation re-opens its days).
    error RemitDayAlreadyClosed(uint256 dayId, uint32 chainId);

    /// @notice #918 — the (chain, day) has an ordinary remit ledger: at least
    ///         one part of its slice was sent, so it is not a manual
    ///         compensation day. (Unreachable on an honest path — the
    ///         ordinary planner never acts on a remit-ineligible day — and
    ///         refused by name rather than relied on.)
    error RemitDayPartlySent(uint256 dayId, uint32 chainId);

    /// @notice #918 — a remittance reservation names more than one FUNDED day,
    ///         so its part cannot be attributed to a day on release. The send
    ///         funds at most `LibRewardCustody.TRANSPORT_DAY_FANOUT_CAP` (one)
    ///         day, so no such reservation exists; raising the cap must give
    ///         the reservation a per-day split first.
    error RemitReleaseFanoutUnsupported(uint256 remitId, uint256 fundedDays);

    /// @notice #2963 — the (chain, day) is ABANDONED: Base took the chain off
    ///         its expected-source list after this day, and a day below that
    ///         removal's bound is never sent to the chain again, by any path.
    error RemitDayAbandoned(uint256 dayId, uint32 chainId);

    /// @notice #2963 — the chain cannot be put back on Base's expected-source
    ///         list yet: its last removal's release is unfinished (the walk has
    ///         released every day before `releaseCursor`, of the days before
    ///         `abandonedBefore`). Finish it with
    ///         `RewardRemitDestinationFacet.continueRemitDestinationRelease` once the
    ///         remaining days are finalized.
    error RemitDestinationReleasePending(
        uint32 chainId, uint256 releaseCursor, uint256 abandonedBefore
    );

    /// @notice #2963 — nothing to walk: the chain's release is already done.
    error RemitDestinationReleaseDone(uint32 chainId);

    /// @notice #2963 — the expected-source list change hook is a Diamond
    ///         self-call only (from `setExpectedSourceChainIds`).
    error RemitDestinationOnlyDiamondInternal(address caller);

    /// @notice #2963 — the expected-source list change's release self-call
    ///         failed WITHOUT returndata (with returndata the inner revert is
    ///         rethrown verbatim). On a properly cut Diamond it marks deploy
    ///         drift: the host facet unrouted.
    error RemitDestinationReleaseFailed();

    /// @notice #1780 — the lender-sale errors are shared by BOTH early-
    ///         withdrawal routes. The direct route ({EarlyWithdrawalDirectFacet})
    ///         and the listed route ({EarlyWithdrawalFacet}) were one facet
    ///         until the EIP-170 split, and each of these three is raised on
    ///         both sides; they live here so the split does not duplicate a
    ///         declaration, which is exactly what this interface exists to
    ///         prevent.
    /// @notice The buy offer or sale offer cannot serve as a sale vehicle for
    ///         this loan — wrong asset, wrong term, already spoken for, or not
    ///         in a fillable state.
    error InvalidSaleOffer();
    /// @notice The rate difference between the live loan and the sale vehicle
    ///         would cost the exiting lender more than the principal itself.
    error RateShortfallTooHigh();
    /// @notice #1503 item 4 — completing this sale would pay the exiting lender
    ///         less than the floor they recorded when they listed.
    /// @dev    Raised when the settlement cost has grown past what the seller
    ///         authorised. Ordinary accrual across the listing window CANNOT
    ///         trip this: the floor is derived at BOTH ends of the listing
    ///         window — whichever is worse for the seller, plus truncation
    ///         slack — so the whole window is inside it. What trips it is a step change
    ///         the seller never reviewed — a principal movement, or interest
    ///         parked rather than delivered, either of which disqualifies the
    ///         paid-through mark and re-opens the forfeiture window earlier.
    ///
    ///         The remedy is to cancel and relist at the new economics, NOT to
    ///         relax the bound: the larger cost is real, and the seller has
    ///         simply not agreed to it.
    /// @param minSellerNet The floor recorded on the listing.
    /// @param actual       What completion would actually pay the seller.
    error SaleBelowSellerFloor(uint256 minSellerNet, uint256 actual);
    /// @notice #1503 item 4 — completing this sale would hand the buyer more
    ///         held-for-lender balance than there was when the seller listed.
    /// @dev    That balance is money already set aside for the lender which
    ///         transfers with the position, so a park between listing and
    ///         acceptance silently enlarges what the seller gives up. Unlike
    ///         the forfeiture it does not grow with time, so the recorded value
    ///         is simply the balance at listing.
    /// @param maxHeld The ceiling recorded on the listing.
    /// @param actual  The balance that would transfer now.
    error SaleAboveHeldCeiling(uint256 maxHeld, uint256 actual);
    /// @notice #1810 — the listing would record a seller floor BELOW the quote
    ///         the seller reviewed, so state moved against them between quote
    ///         and listing (a partial repayment is enough — it disqualifies
    ///         the paid-through mark and widens the forfeiture).
    /// @dev    Raised only by `createLoanSaleOffer`. Adverse drift only —
    ///         a floor above the reviewed one passes.
    /// @param recorded The floor the listing would record now.
    /// @param reviewed The floor the seller was quoted.
    error ListingFloorBelowReviewed(uint256 recorded, uint256 reviewed);
    /// @notice #1810 — the listing would record a held-transfer ceiling ABOVE
    ///         the quote the seller reviewed (interest parked into
    ///         held-for-lender between quote and listing enlarges what
    ///         transfers with the position).
    /// @param recorded The ceiling the listing would record now.
    /// @param reviewed The ceiling the seller was quoted.
    error ListingHeldAboveReviewed(uint256 recorded, uint256 reviewed);
    /// @notice #951 (Codex #959) — a loan already has a live sale listing. Only
    ///         one listing per loan at a time: `loanToSaleOfferId` is cleared on
    ///         cancel (OfferCancelFacet) and on completion, so a re-list after
    ///         either is allowed; a second concurrent listing would overwrite the
    ///         forward link and strand the reverse link, splitting accept/cancel
    ///         authority across two offers.
    error SaleOfferAlreadyExists();
    /// @notice #1835 — the sale listing's behavioural terms disagree with the
    ///         live loan it sells, so the listing describes a position that is
    ///         not the one on offer.
    /// @dev    Raised at ACCEPT, by `OfferAcceptFacet._acceptOffer`'s sale
    ///         branch, comparing the VEHICLE against the LOAN. That pairing is
    ///         the point: the accept-time signature checks compare the buyer's
    ///         terms against the vehicle, so a vehicle that disagrees with its
    ///         loan passes all of them — the buyer signed honestly and it is the
    ///         listing that is wrong.
    ///
    ///         ORDERED LAST AMONG EVERY REFUSAL THAT MOVES NO VALUE, and that
    ///         is the invariant to preserve rather than the line number. It runs
    ///         after the sale branch's expiry / non-Active / maturity / solvency
    ///         gates, after sanctions, asset-pause, country, risk-consent and
    ///         KYC, and after the self-trade check — the next statement begins
    ///         moving funds. It is deliberately NOT in `_bindTermsToOffer` with
    ///         the other term checks, which runs before all of them.
    ///
    ///         THE RULE: staleness is the lowest-priority refusal there is, so
    ///         it speaks only when nothing else has. This error tells the seller
    ///         to relist, and every gate above refuses that remedy —
    ///         `_boundListingExpiry` will not relist a matured loan,
    ///         `createLoanSaleOffer` re-runs the same solvency guard, and
    ///         `OfferCreateFacet` refuses a sanctioned creator or a paused
    ///         asset, while a terminal loan cannot be relisted at all.
    ///         Answering "relist" in any of those states is advice that cannot
    ///         be taken, and it hides the reason that can be acted on.
    ///
    ///         A new refusal belongs ABOVE this one unless it is genuinely less
    ///         actionable than "your listing is out of date". Moving this back
    ///         up reintroduces the misclassifications — which arrived as FIVE
    ///         separate review findings on #1891 (status, expiry, maturity,
    ///         solvency, sanctions/pause), each fixed by moving the check behind
    ///         the one gate that finding named while the next stayed ahead of
    ///         it. `previewAccept` mirrors this position for the same reason,
    ///         with ONE deliberate difference (#1891 F14): there this check sits
    ///         ABOVE the `SaleSelfBuy` classifier, because self-buy is the one
    ///         refusal where relisting IS an available remedy — the seller can
    ///         relist correctly, the new listing simply still cannot be bought
    ///         by the linked loan's own borrower. The accept needs no
    ///         counterpart move: its borrower-vs-buyer check already lives
    ///         downstream in `LoanFacet.initiateLoan`, so the two paths report
    ///         the same first failure.
    ///
    ///         Deliberately parameterless, and deliberately NOT
    ///         `OfferTermsMismatch`: the buyer cannot cure this by re-signing,
    ///         so the actionable answer is "this listing is stale, the seller
    ///         must relist", which is a different instruction from "your terms
    ///         don't match". Only pre-#1779 listings can reach it — after that
    ///         change the builder mirrors these terms, so a fresh listing
    ///         satisfies the invariant by construction.
    error SaleListingTermsStale();

    /// @notice #1204 — a perk purchase reached the charge with no VPFI token
    ///         configured on this deployment. Distinct from a perk that is
    ///         simply not for sale: this one says the CHAIN is not set up,
    ///         which is an operator condition rather than a governance one.
    error PerkVpfiTokenNotSet();
    /// @notice #2550 — the priority-routing perk's credit could not be consumed (the perk facet is not routed, or ran out of gas).
    error PerkCreditConsumeFailed();
    /// @notice #2550 — the priority-routing perk is COUNTED only (one credit = one fill): a timed configuration is refused before anything can be sold.
    error PerkPriorityMustBeCounted(uint32 durationSeconds);
    /// @notice #2550 — the priority-routing perk cannot be delivered right now (Solver capacity dark, or intent matching off), so it is not sold.
    error PerkNotDeliverable(uint256 perkId);
    /// @notice #2559 (Codex #2563 r5) — perk 1 was sold (`unitsSold`) before it had the priority-routing effect, so it cannot be armed for that effect: those credits were bought for something else.
    error PerkPriorityLegacyUnitsSold(uint256 unitsSold);
    /// @notice #2550 — priority routing is a perk for users; a protocol-run intent owner (an aggregator adapter) cannot opt in.
    error LenderIntentPriorityProtocolOwner(address owner);

    // ─── #1566 closure 2 — the delivered-headroom chokepoints ───────────────

    /// @notice A FRESH reward outflow exceeds the delivered headroom still
    ///         unspent on this chain. Raised at the chokepoint BEFORE the
    ///         transfer (the claim's delivery, the reward-absorption credit),
    ///         so the whole operation rolls back.
    error DeliveredFreshBoundExceeded(uint256 fresh, uint256 remaining);

    /// @notice A non-reward inflow was credited to the recycle bucket without
    ///         the VPFI having verifiably ARRIVED: the Diamond's balance rose
    ///         by less than the amount between the caller's snapshot and the
    ///         credit. The tag is derived from the operation, never chosen.
    error RecycleInflowUnverified(uint8 source, uint256 expected, uint256 delta);

    // ───────── 3b-ii-A2 (#2305) — staging ─────────
    /// @notice No staging record stands under this key.
    error StagingRecordUnknown(bytes32 key);
    /// @notice The record is not in a phase this operation may act on.
    error StagingPhaseInvalid(bytes32 key, uint8 phase);
    /// @notice The caller's entry set or operation differs from the record's commitment.
    error StagingCommitmentMismatch(bytes32 key, bytes32 expected, bytes32 given);
    /// @notice A batch with standing staging references cannot be parked or retired.
    error TransportBatchReferenced(bytes32 batchId, uint256 references);
    /// @notice The record's deadline has not passed and the caller is not its claimant.
    error StagingNotExpired(bytes32 key, uint64 deadline);
    /// @notice The day cannot be covered as priced — staged transport plus what
    ///         the live sources can bear falls short — so nothing is reserved.
    error StagingNotCovered(bytes32 key);
    /// @notice A hold may not be taken out of the live fresh row (its era
    ///         queue records every debit as spend); fresh is reserved by count.
    error RewardCustodyHoldSourceInvalid(uint8 row);
    /// @notice Only the record's claimant may set its delivery venue, and only
    ///         before the record is reserved.
    error StagingVenueNotSettable(bytes32 key);
    /// @notice The record's day still has epochs no preparation has scanned;
    ///         nothing is reserved from the live sources ahead of them.
    error StagingScanIncomplete(bytes32 key);
    /// @notice A delivery that may only reach the claimant's vault found none
    ///         to credit; the record stays resolving until one can accept it.
    error RewardCustodyVaultDeliveryFailed(address user);
    /// @notice The fresh this settlement would pay fits the lifetime pool but
    ///         not what is left after standing staging reservations: a
    ///         deferral, retryable once a reservation resolves or unwinds —
    ///         never a truncation, which only the lifetime cap may cause.
    error InteractionPoolReservedShortfall(uint256 needed, uint256 available);
    /// @notice The record passed more pending epochs — untyped, or not yet
    ///         whole — than it tracks; it can only be unwound, and the day
    ///         stays draw-only for them.
    error StagingPendingOverflow(bytes32 key);
    /// @notice The record under `key` never found `batchId` contested, so it
    ///         may not register for the batch's priority window (A2-ii).
    error StagingNotWaiting(bytes32 key, bytes32 batchId);
    /// @notice The obligation under `key` already took its one priority
    ///         reservation on `batchId` — non-renewable (A2-ii).
    error StagingPriorityUsed(bytes32 key, bytes32 batchId);
    /// @notice No registration window is open on `batchId` (A2-ii).
    error TransportBatchWindowNotOpen(bytes32 batchId);
    /// @notice The record under `key` belongs to domain `domainKey`: its
    ///         reservation, resolution and unwind go through the domain (A2-ii).
    error StagingRecordInDomain(bytes32 key, bytes32 domainKey);
    /// @notice A domain's per-record entry was reached for a record no domain holds (A2-ii).
    error StagingRecordNotInDomain(bytes32 key);

    // ── 3b-ii-B: the per-day closure proof ──
    /// @notice The day has not elapsed on this chain's clock: no closure can be proven for it.
    error ClosureDayNotElapsed(uint256 dayId);
    /// @notice The interest fold has not reached the day on at least one side (#2277): catch it up first.
    error ClosureFrontierShort(uint256 dayId, uint256 lenderFrontier, uint256 borrowerFrontier);
    /// @notice The day is already proven closed.
    error ClosureDayAlreadyClosed(uint256 dayId);
    /// @notice No walk under this key (never started, or not this caller's).
    error ClosureWalkUnknown(bytes32 key);
    /// @notice Entry ids must strictly ascend past the walk's side cursor.
    error ClosureEntriesNotAscending(uint256 entryId);
    /// @notice The entry is not of this side or does not cover the day.
    error ClosureEntryNotCovering(uint256 dayId, uint256 entryId);
    /// @notice The entry still stands on the day: not settled past it, or a staging record / legacy domain holds it.
    error ClosureEntryOpen(uint256 dayId, uint256 entryId);
    /// @notice The visited entries' per-day sum exceeds the day's folded side total: the day's records disagree.
    error ClosureConservationExceeded(uint256 dayId, uint8 side, uint256 sum, uint256 total);
    /// @notice The batch's day is not yet proven closed: its remainder cannot be parked (3b-ii-B).
    error TransportDayNotClosed(bytes32 batchId, uint256 dayId);
    /// @notice A budget delivery needs a split that accounts for the whole delivery: held as its own epoch (3d-1)
    ///         and, since #2910, on the typed-ledger path before activation too.
    error TransportSplitNotWhole(bytes32 packetHash, uint256 fresh, uint256 recycled, uint256 amount);
    /// @notice The domain under `domainKey` is not in the phase this entry
    ///         needs (A2-ii).
    error StagingDomainPhaseInvalid(bytes32 domainKey, uint8 phase);
    /// @notice The domain's extent is not fully prepared: `preparedThrough`
    ///         has not reached `lastDay` (A2-ii).
    error StagingDomainNotPrepared(bytes32 domainKey, uint64 preparedThrough, uint64 lastDay);
    /// @notice The domain's deadline has not passed and the caller is not its
    ///         claimant (A2-ii).
    error StagingDomainNotExpired(bytes32 domainKey, uint64 deadline);
    /// @notice A new domain may not be committed for the claimant-side while
    ///         the standing one still has live records (A2-ii).
    error StagingDomainStanding(bytes32 domainKey, uint8 phase);
    /// @notice Only the claimant may do this to the record or domain under `key`.
    error StagingNotClaimant(bytes32 key, address caller);
    /// @notice Entry `entryId` has no legacy slice listed by any epoch, or its
    ///         slice domain is not in the phase this entry needs (A2-ii (c)).
    error LegacySliceNotPending(uint256 entryId);
    /// @notice The reward this settlement would pay a loan side fits the
    ///         side's lifetime cap but not what is left of it after standing
    ///         staging reservations: a deferral, retryable once a reservation
    ///         resolves or unwinds — never a trim, which only the lifetime
    ///         cap may cause (3b-ii-A2; Codex #2308 r4).
    error LoanSideReservedShortfall(uint256 loanId, uint8 side, uint256 needed, uint256 available);
    /// @notice Era `era` is not in the custody era registry: above the live era (slice 4 PR C-1).
    error CustodyEraUnknown(uint64 era);
    /// @notice Era `era` is the live era: it cannot be finalized while open.
    error CustodyEraLive(uint64 era);
    /// @notice Era `era` is not final: `daysClosed` of its `span` days are proven closed, and staging records still
    ///         hold `stagedFresh` of its row.
    error CustodyEraNotTerminal(uint64 era, uint256 daysClosed, uint256 span, uint256 stagedFresh);
    /// @notice Era `era` was already finalized.
    error CustodyEraAlreadyFinalized(uint64 era);
    /// @notice The pending-surplus drain needs an ACTIVE role (Canonical or Mirror); the chain's role is `role`.
    error CustodyPendingSurplusNeedsActiveRole(uint8 role);
    /// @notice Era `era`'s row can fund `room`, less than `amount` (PR C-2).
    error CustodyEraRoomShort(uint64 era, uint256 amount, uint256 room);

    // ── #1219 (S-4) — service capacity deposits ──
    /// @notice The service capacity deposit channel is dark: posting is refused (withdrawals stand).
    error ServiceCapacityDisabled();
    /// @notice `adapter` is not a registered aggregator adapter: only an adapter's fills are bound to an operator.
    error ServiceCapacityNotAnAdapter(address adapter);
    /// @notice The capacity spend is reachable only by the Diamond's own self-call; `caller` is not the Diamond.
    error ServiceCapacityOnlyDiamondInternal(address caller);
    /// @notice A zero-principal post must arm something: nothing deposited is above the armed balance and under the knee.
    error ServiceCapacityNothingToArm(uint8 role, address operator);
    /// @notice `role` is not a capacity role.
    error ServiceCapacityRoleUnknown(uint8 role);
    /// @notice The deposit escrow holder is not bound yet.
    error ServiceCapacityEscrowNotBound();
    /// @notice The deposit escrow holder is already bound.
    error ServiceCapacityEscrowAlreadyBound();
    /// @notice The deposit `(role, operator)` holds `have`, less than the `want` asked.
    error ServiceCapacityInsufficient(uint8 role, address operator, uint256 have, uint256 want);
    /// @notice A token move of `expected` changed the destination's balance by `moved`.
    error ServiceCapacityMoveUnverified(uint256 expected, uint256 moved);
    /// @notice The configured sanctions oracle was unavailable for `party`: every deposit mutation defers (fail-closed) and persists nothing.
    error ServiceCapacitySanctionsUnavailable(address party);
    /// @notice A curve parameter violates a floor: every figure positive and `freeTier >= classCost` (one free action, always).
    error ServiceCapacityCurveInvalid(uint8 role);
    /// @notice `actor`'s bucket for `role` holds `have` (units x 1e18), less than the `cost` of this action: admission refused.
    error ServiceCapacityExhausted(uint8 role, address actor, uint256 cost, uint256 have);
    /// @notice The capacity spend self-call failed without revert data (the capacity facet is not routed, or ran out of gas).
    error ServiceCapacityCallFailed();
    /// @notice Arming is dark for `role`: no positive arming fee rate is set, or the role's curve is unset — posting is refused (withdrawals stand).
    error ServiceCapacityArmingDark(uint8 role);
    /// @notice #1219 — a positive arming fee `rate` outside the fixed bounds [`min`, `max`] (0.5%–10% of the newly armed principal; 0 is the dark switch).
    error ServiceCapacityArmingFeeOutOfBounds(uint256 rate, uint256 min, uint256 max);
    /// @notice RETIRED by #1219's fixed bounds — never thrown by this version. Declared
    ///         only so the rolling ABI still decodes reverts from a facet not yet
    ///         refreshed in place, whose setters throw it (Codex #2556 r8). Delete once
    ///         every live deployment runs the fixed-bounds facet.
    error ServiceCapacityArmingFeeBelowFloor(uint256 rate, uint256 floor);
    /// @notice RETIRED by #1219's fixed bounds — never thrown by this version; kept for
    ///         the rolling ABI exactly as {ServiceCapacityArmingFeeBelowFloor} is.
    error ServiceCapacityArmingFeeAboveCap(uint256 value, uint256 cap);
    /// @notice RETIRED with the floor setter by #1219's fixed bounds — never thrown by
    ///         this version; the old `setArmingFeeFloor` stays routed on an
    ///         un-refreshed facet (until the refresh's stale-route sweep removes
    ///         it) and throws this, so the rolling ABI keeps it (Codex #2556 r9).
    error ServiceCapacityArmingFloorNotRaised(uint256 current, uint256 proposed);
    /// @notice #2459 r6 — the VPFI token cannot rotate while `held` of provisional compensation awaits its
    ///         day's broadcast: the hold is in the old token and its record names no asset.
    error RewardTokenRotationBlockedByProvisional(uint256 held);
    /// @notice A term the payer bound moved between the quote and the post: `which` names it (0 fee, 1 capacity after, 2 rotation epoch, 3 curve epoch), `bound` what they bound, `actual` what stands.
    error ServiceCapacityTermsMoved(uint8 which, uint256 bound, uint256 actual);
    /// @notice `operator` still holds principal for `role` in RETIRED rotation epoch `epoch`: drain it before posting under the new token.
    error ServiceCapacityOldEpochBalanceStands(uint8 role, address operator, uint64 epoch);
    /// @notice Rotation `epoch` is not archived: it is the live one, or never existed.
    error ServiceCapacityEpochNotArchived(uint64 epoch);

    /// @notice #2407 — a live refinance request (`offerId`, a refinance-tagged
    ///         borrower offer) targets `loanId`. Raised by the borrower actions
    ///         that would change the loan underneath the request — a partial
    ///         repayment (direct or by swap), an early close, an obligation
    ///         handover, an offset and a collateral withdrawal — and by a second
    ///         request for the same loan. Cancel the request first. Full
    ///         repayment and forced closes are not refused.
    error RefinanceRequestOpen(uint256 loanId, uint256 offerId);

    /// @notice #2407 — `loanId`'s recorded refinance request (`offerId`) has
    ///         expired but was never cancelled, and its creator still holds the
    ///         borrower position. Raised when that holder posts a new request:
    ///         the record is the only way to find the old request from the
    ///         loan, and a fresh-pledge request keeps its collateral locked until
    ///         cancelled, so the old one must be cancelled first rather than
    ///         dropped from view.
    error RefinanceRequestNotCancelled(uint256 loanId, uint256 offerId);

    /// @notice #2407 — `offerId` is refinance-tagged for `loanId` but is not
    ///         the loan's recorded request, so it cannot complete a refinance.
    ///         Only the recorded request is guarded against changes to the loan
    ///         underneath it, so only it may be accepted. A request posted
    ///         before the record existed, or one displaced from it, stays
    ///         unacceptable — cancel it (and post a new one if still wanted).
    error RefinanceRequestNotRecorded(uint256 loanId, uint256 offerId);

    /// @notice #3744 — refinance request `offerId`'s own position token has
    ///         moved since the request was posted (away, or away and back),
    ///         so the request no longer stands and can never be taken. Its
    ///         creator cancels it to release a fresh pledge; the loan's
    ///         holder may post a new request in its place.
    error RefinanceRequestTokenMoved(uint256 loanId, uint256 offerId);

    /// @notice #2407 — `loanId` has a live offset (`offsetOfferId`, the
    ///         borrower's early-close offset offer), so a refinance request for
    ///         it is refused: completing the offset closes the loan and would
    ///         leave the request unfillable. Cancel the offset first. (The
    ///         reverse order is refused too — an offset is not opened while a
    ///         live refinance request targets the loan.)
    error RefinanceBlockedByOffset(uint256 loanId, uint256 offsetOfferId);

    /// @notice #2407 — `offerId` is not a standing refinance request for
    ///         `loanId`: it no longer exists (cancelled), was already taken,
    ///         targets another loan, or has expired. Raised by
    ///         `RefinanceFacet.checkRefinanceRequest`.
    error RefinanceRequestNotLive(uint256 loanId, uint256 offerId);
    // ── #2047 — keeper allocation: the per-day attribution ceiling ──
    /// @notice `chainId`'s keeper allocation cannot be armed while its per-day attribution cap is zero: the earmark's numerator is bounded first.
    error KeeperAllocateNeedsAttributionCap(uint32 chainId);
    /// @notice `chainId`'s attribution cap cannot return to zero while its keeper allocation (`bps`) is armed.
    error AttributionCapUnderLiveKeeperBps(uint32 chainId, uint16 bps);
    /// @notice #2045 — a per-day attribution ceiling above the protocol
    ///         ceiling (the VPFI hard supply cap), which bounds every day anyway.
    error AttributionCapAboveCeiling(uint32 chainId, uint256 cap, uint256 ceiling);

    // ─── #2961 — skipping a day whose delivery parts disagreed ───
    /// @notice Day `dayId`'s delivery parts did not disagree on its whole: there is nothing to skip.
    error DayDeliveryNotConflicted(uint256 dayId);
    /// @notice Day `dayId` opened (its parts reached the whole) before any conflict: it pays normally.
    error DayDeliveryAlreadyOpen(uint256 dayId);
    /// @notice Day `dayId` was already skipped.
    error DayDeliveryAlreadySkipped(uint256 dayId);
    /// @notice Day `dayId` may be skipped only from `readyAt` (one day after its first conflicting part).
    error DayDeliverySkipTooEarly(uint256 dayId, uint256 readyAt);
    /// @notice Day `dayId`'s broadcast has not stamped its funding record here yet; a skip before it would be
    ///         undone by the stamp.
    error DayDeliverySkipAwaitsBroadcast(uint256 dayId);
    /// @notice Side `side` (0 lender, 1 borrower) of day `dayId` is not held by the delivery gate but carries a
    ///         recycled half, so its claims may already have paid from the day; the skip would misstate them.
    error DayDeliverySkipSideNotHeld(uint256 dayId, uint8 side);
    /// @notice Day `dayId` has not been skipped, so its landed value is not free to recycle.
    error DayDeliveryNotSkipped(uint256 dayId);
    /// @notice #3328 — `offerId` is a collection offer. It fills only through
    ///         `CollectionOfferFacet` (`fillCollectionOffer` /
    ///         `matchCollectionOffer`), one token at a time; it cannot be
    ///         accepted, matched, edited or sold into directly.
    error CollectionParentNotFillable(uint256 offerId);
    /// @notice #903 — a Base-to-mirror reward message (a tier push, a tier
    ///         table version bump or a day broadcast) arrived from a chain
    ///         that is not the Base this deployment takes reward facts
    ///         from. `expected` is that chain (0 when the deployment has
    ///         none: canonical, never configured, or detached with no
    ///         recorded origin), so every such message is refused there.
    ///         Raised only by `LibVaipakam.requireRewardBaseSource`.
    error WrongSourceChain(uint256 got, uint32 expected);
    /// @notice #3752 — a loan carrying both the collateral top-up and the
    ///         exit instruction for one holder needs the exit's level below
    ///         the top-up's trigger by the governed margin, so the top-up
    ///         acts first.
    error ExitLevelNotBelowTopUp(uint64 exitLevelHf, uint64 topUpTriggerHf);
    /// @notice #3844 — `offerId` was posted to take over a loan's obligation
    ///         (`OfferCreateFacet.createTakeoverOffer`). Only that loan's
    ///         obligation handover consumes it; it cannot be accepted or
    ///         matched into a new loan.
    error TakeoverOfferNotFillable(uint256 offerId);
    /// @notice #3844 — an obligation handover of `loanId` named `offerId`,
    ///         which was not posted to take over that loan (an ordinary
    ///         borrow request, or one posted for another loan). The incoming
    ///         borrower agrees to a handover only by posting an offer that
    ///         names the loan.
    error TakeoverOfferNotForLoan(uint256 loanId, uint256 offerId);
    /// @notice #3744 — an obligation handover named a takeover offer whose
    ///         position token has moved: `holder` holds it, and `creator`
    ///         posted the offer and holds the collateral behind it. The
    ///         handover would take the borrower side for the creator while
    ///         consuming the holder's token, so it is refused and moves
    ///         nothing; the holder keeps the token and may still cancel the
    ///         offer and collect what it holds.
    error HandoverOfferTokenMoved(uint256 offerId, address holder, address creator);

    /// @notice A position may not come to an aggregator adapter except by its
    ///         own slot's fill: no transfer of a position token into one, and
    ///         no sale or takeover with one as the incoming lender. The
    ///         adapter's share price counts everything its vault holds in the
    ///         lending asset, which is right only while every position it
    ///         holds is one its slot opened.
    error PositionToAggregatorAdapter(address adapter);

    // ─── The accept-terms check (#662) ─────────────────────────────────
    // Raised by `OfferAcceptTermsFacet` (split off `OfferAcceptFacet` for
    // EIP-170 room). Declared here, not on the facet, so every facet's ABI,
    // and so the accept facet's, still decodes them.

    /// @notice A field of the signed `AcceptTerms` did not equal the stored
    ///         offer's value (or its role-correct endpoint). `field` is a 1-based
    ///         index identifying the first diverging field, so the frontend can
    ///         point the acceptor at exactly what drifted between what they
    ///         signed and what the chain holds. A `uint8` (not a `bytes32` tag)
    ///         to keep the accept facet under the EIP-170 size limit when it was
    ///         declared there. Legend:
    ///         1 offerKey · 2 offerCreator · 3 offerType · 4 lendingAsset ·
    ///         5 collateralAsset · 6 amount · 7 collateralAmount ·
    ///         8 interestRateBps · 9 durationDays · 10 tokenId ·
    ///         11 collateralTokenId · 12 quantity · 13 collateralQuantity ·
    ///         14 assetType · 15 collateralAssetType · 16 prepayAsset ·
    ///         17 useFullTermInterest · 18 allowsPartialRepay ·
    ///         19 allowsPrepayListing · 20 allowsParallelSale ·
    ///         21 refinanceTargetLoanId · 22 parallelSaleOrderHash ·
    ///         23 periodicInterestCadence · 24 linkedLoanId · 25 dueBy.
    error OfferTermsMismatch(uint8 field);

    /// @notice The buyer of a listed loan signs the loan's due date
    ///         (`AcceptTerms.dueBy`), and the loan is due on another day now:
    ///         read it again and sign the date it has.
    /// @param  loanId      The listed loan.
    /// @param  signedDueAt The date the buyer signed.
    /// @param  dueAt       The loan's due date now.
    error SaleLoanDueDateDiffers(uint256 loanId, uint256 signedDueAt, uint256 dueAt);
    /// @notice `terms.acceptor` was not the account whose funds move on this
    ///         accept (the direct caller, or the resolved signed-offer
    ///         acceptor) — the digest is bound to one account by design.
    ///         Parameterless to keep the facet under EIP-170 (the caller holds
    ///         both addresses); same rationale for the two below.
    error AcceptorMismatch();
    /// @notice `terms.nonce` was already consumed by `terms.acceptor` — a
    ///         captured acceptance signature cannot be replayed.
    error AcceptNonceUsed();

    /// @notice #3396 — the lender side's terminal claim waits while `count`
    ///         open-loan records parked on `loanId` are not yet released:
    ///         the claim's amount is the sum of every arrival, so it pays
    ///         only once each record has reached the held store. Release each
    ///         with {SettlementLegFacet.releaseParkedHeldLeg}. Raised by the
    ///         one final-claim step ({LibLenderSide.markFinalClaimed}), so
    ///         every terminal of the lender side waits alike. The position's
    ///         sale, takeover and advance ask it too: what waits belongs to
    ///         the holder, who receives it before the position changes hands
    ///         or is lent against.
    error HeldLenderLegsParked(uint256 loanId, uint256 count);
    /// @notice #3396 — a parked leg's lien would take `owner`'s liened figure
    ///         in `asset` (`liened` now, plus `amount`) above what the vault
    ///         holds (`holding`). Every park checks the free balance first, so
    ///         this marks a sizing fault; the step is refused and moves nothing.
    error ParkedLegOverLiened(address owner, address asset, uint256 amount, uint256 liened, uint256 holding);

    /// @notice A tier's reference list names `asset` twice; each reference
    ///         asset counts once.
    error DuplicateTierReferenceAsset(uint8 tier, address asset);
}
