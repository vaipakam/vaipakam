// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultWithdraw} from "../libraries/LibVaultWithdraw.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibVPFIDiscount} from "../libraries/LibVPFIDiscount.sol";
import {LibTierRecord} from "../libraries/LibTierRecord.sol";
import {DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {LibPermit2, ISignatureTransfer} from "../libraries/LibPermit2.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {VaultFactoryFacet} from "./VaultFactoryFacet.sol";

/**
 * @title VPFIDiscountFacet
 * @author Vaipakam Developer Team
 * @notice VPFI fee-discount surfaces (vault deposits and withdrawals, the
 *         discount consent, tier reads and the one running copy of the
 *         lender's interest-fee discount) — spec in
 *         docs/TokenomicsTechSpec.md.
 * @dev #687-A removed the issuer fixed-rate ETH → VPFI sale (`buyVPFIWithETH`,
 *      the bridged-buy ingress, and the global/per-wallet caps) to reduce the
 *      platform's securities-law surface. What remains is the consumptive
 *      fee-discount utility, with three user-facing surfaces:
 *        1. `depositVPFIToVault(amount)` — explicit wallet → vault move that
 *           stakes VPFI so it can back fee discounts. Users acquire VPFI
 *           through external markets / the CCIP CCT bridge, not the protocol.
 *        2. `withdrawVPFIFromVault(amount)` — counterpart of (1). Unstakes
 *           vault VPFI back to the caller's wallet, respecting the
 *           collateral-encumbrance lien, and checkpoints staking accrual
 *           before the balance change.
 *        3. `setVPFIDiscountConsent(bool)` / `getVPFIDiscountConsent(user)`
 *           — the single platform-level user setting that governs whether
 *           vaulted VPFI may be spent on protocol-fee discounts. This same
 *           flag governs BOTH the borrower Loan Initiation Fee discount
 *           (consumed in OfferFacet._acceptOffer) and the lender Yield
 *           Fee discount. No per-offer or per-call opt-in exists.
 *
 *      Neither discount moves VPFI: the borrower's lowers the opening fee at
 *      acceptance (#1352) and the lender's lowers the interest fee at each
 *      settlement, both in the asset the fee is taken in. The ways to pay
 *      either in VPFI were removed (#1980; owner decision 2026-12-26).
 *
 *      Security: `depositVPFIToVault` / `withdrawVPFIFromVault` are
 *      reentrancy-guarded and pausable. The discount path in OfferFacet
 *      inherits that facet's guards.
 */
contract VPFIDiscountFacet is
    DiamondAccessControl,
    DiamondReentrancyGuard,
    DiamondPausable,
    IVaipakamErrors
{
    using SafeERC20 for IERC20;
    using Address for address payable;

    // ─── Events ──────────────────────────────────────────────────────────────




    /// @notice Emitted when a holder moves VPFI from their wallet into their
    ///         vault — typically after bridging from Base.
    /// @param user             The depositor (and vault owner).
    /// @param amount           VPFI amount moved from wallet to vault.
    /// @param newVaultBalance User's shown vault VPFI after the deposit: the
    ///        smaller of the vault's record and its holding, so VPFI sent in
    ///        outside a platform step is not counted (VLT-114, #4271).
    ///        EventSourcingAudit §3.19 — saves consumers a follow-up
    ///        view-call to render the staking UI.
    /// @custom:event-category state-change/vault-mutation
    event VPFIDepositedToVault(
        address indexed user,
        uint256 amount,
        uint256 newVaultBalance
    );

    /// @notice Emitted when a user toggles the shared platform-level consent
    ///         to use vaulted VPFI for protocol fee discounts. A single
    ///         consent governs both the borrower Loan Initiation Fee
    ///         discount and the lender Yield Fee discount (spec: README
    ///         §"Treasury and Revenue Sharing", TokenomicsTechSpec §6).
    /// @param user    The user whose consent changed.
    /// @param enabled New consent state — true means vault VPFI may be used.
    /// @custom:event-category informational/config
    event VPFIDiscountConsentChanged(address indexed user, bool enabled);

    /// @notice The lender's discount lowered the treasury's interest fee on
    ///         one payment. States a reduction, not a movement: the payment's
    ///         own events carry what was paid to whom.
    /// @param loanId    The loan being settled.
    /// @param holder    The holder of the lender position whose discount it is.
    /// @param asset     The asset the fee is taken in: the lending asset, or
    ///                  for a rental the prepay asset.
    /// @param fullFee   The fee before the discount.
    /// @param loweredBy By how much it was lowered; the holder keeps this
    ///                  amount, and the treasury is paid the rest.
    /// @custom:event-category informational/settlement
    event LenderInterestFeeLowered(
        uint256 indexed loanId,
        address indexed holder,
        address asset,
        uint256 fullFee,
        uint256 loweredBy
    );

    // ─── User entry points ───────────────────────────────────────────────────


    /**
     * @notice Move VPFI from the caller's wallet into the caller's vault.
     * @dev Intended for users who bridged VPFI to a non-canonical chain via
     *      Chainlink CCIP (CCT bridge) and now want to deposit it into their local vault to
     *      qualify for the discount on that chain. Works on every chain,
     *      including the canonical one. Caller must have approved this
     *      diamond for `amount` on the registered VPFI token.
     *
     *      Reverts `VPFITokenNotSet` when the diamond has no VPFI bound,
     *      `InvalidAmount` on zero amount. Emits {VPFIDepositedToVault}.
     * @param amount VPFI wei amount to deposit (18 decimals).
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function depositVPFIToVault(uint256 amount)
        external
        nonReentrant
        whenNotPaused
    {
        // Tier-1 sanctions gate. Don't let a sanctioned wallet
        // accumulate VPFI in their own vault.
        LibVaipakam.assertMayOpenScreen(msg.sender);
        (address vpfi, ) = _prepareDeposit(amount);
        // Route through the protocol's chokepoint so the
        // protocolTrackedVaultBalance counter ticks for the staked
        // VPFI. The chokepoint resolves the user's vault
        // internally — `_prepareDeposit` still creates it (via
        // `getOrCreateUserVault`), but we do not need the address back
        // here. The recorded deposit refreshes the tier record (#1820).
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaultFactoryFacet.vaultDepositERC20.selector,
                msg.sender,
                vpfi,
                amount
            ),
            VaultDepositFailed.selector
        );
        // Staked VPFI is the owner's own deposit: it joins the depository
        // holding, so a replacement controller can withdraw it too.
        LibDepositoryLedger.credit(msg.sender, vpfi, 0, amount);
        emit VPFIDepositedToVault(msg.sender, amount, LibVPFIDiscount.shownVpfiBalance(msg.sender));
    }

    /**
     * @notice Permit2 variant of {depositVPFIToVault} (Phase 8b.1).
     *
     * @dev Pulls VPFI from the caller's wallet to their vault via
     *      Uniswap's Permit2 in a single transaction — no separate
     *      `approve` tx required. The caller signs an EIP-712
     *      `PermitTransferFrom` typed-data payload off-chain (frontend
     *      handles payload + signature construction), then submits the
     *      signature alongside the deposit call here.
     *
     *      Staking + discount-accrual side-effects mirror
     *      {depositVPFIToVault} — both paths share `_prepareDeposit`.
     *
     *      `permit.permitted.token` MUST equal the VPFI token address;
     *      the binding check is enforced by Permit2 itself (the token
     *      is mixed into the EIP-712 digest the user signed). `amount`
     *      MUST be ≤ `permit.permitted.amount`, again enforced inside
     *      Permit2.
     *
     * @param amount    VPFI wei to deposit (18 dec).
     * @param permit    `PermitTransferFrom` struct the user signed.
     * @param signature 65-byte ECDSA signature over the EIP-712 digest.
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function depositVPFIToVaultWithPermit(
        uint256 amount,
        ISignatureTransfer.PermitTransferFrom calldata permit,
        bytes calldata signature
    ) external nonReentrant whenNotPaused {
        // Tier-1 sanctions gate (mirrors `depositVPFIToVault`).
        LibVaipakam.assertMayOpenScreen(msg.sender);
        (address vpfi, address vault) = _prepareDeposit(amount);
        // Bind the Permit2 pull to the registered VPFI token. Without
        // this check a permit signed for a different ERC-20 would be
        // honoured by Permit2 while the record below credits VPFI —
        // the on-chain VPFI balance would not actually move and
        // accounting would drift.
        LibPermit2.pull(msg.sender, vault, vpfi, amount, permit, signature);
        // Permit2 already moved VPFI to the user's vault; record the
        // deposit in the protocolTrackedVaultBalance counter, which
        // refreshes the tier record (#1820) and keeps the stuck-recovery
        // path's cap math consistent.
        LibFacet.crossFacetCall(
            abi.encodeWithSelector(
                VaultFactoryFacet.recordVaultDepositERC20.selector,
                msg.sender,
                vpfi,
                amount
            ),
            VaultDepositFailed.selector
        );
        // Staked VPFI is the owner's own deposit: it joins the depository
        // holding, so a replacement controller can withdraw it too.
        LibDepositoryLedger.credit(msg.sender, vpfi, 0, amount);
        emit VPFIDepositedToVault(msg.sender, amount, LibVPFIDiscount.shownVpfiBalance(msg.sender));
    }

    /// @dev Shared pre-pull setup — validates amount, resolves the VPFI
    ///      token address and the caller's vault. Returns the resolved
    ///      `(vpfi, vault)` so the caller can do the actual transfer
    ///      via whichever path (safeTransferFrom vs Permit2) fits.
    function _prepareDeposit(uint256 amount)
        private
        returns (address vpfi, address vault)
    {
        // Protected account mode: a retired wallet funds nothing; its
        // account is managed by the controller from now on.
        LibProtectedAccount.requireManager(msg.sender);
        if (amount == 0) revert InvalidAmount();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        vpfi = s.vpfiToken;
        if (vpfi == address(0)) revert VPFITokenNotSet();
        vault = LibFacet.vaultOf(msg.sender);
    }

    /**
     * @notice Move VPFI from the caller's vault back to their wallet.
     * @dev The counterpart to {depositVPFIToVault} — lets a staker unstake
     *      by reducing their vault VPFI balance. Staking accrual is
     *      checkpointed BEFORE the balance change so the withdrawn amount
     *      stops earning immediately.
     *
     *      Per spec (docs/TokenomicsTechSpec.md §6) this directly affects
     *      the user's fee-discount tier: withdrawing below a tier threshold
     *      drops the user into a lower tier on subsequent accept / repay
     *      events. Withdrawing while active loans are outstanding is
     *      allowed — the discount is evaluated opportunistically at fee
     *      time and failing the tier check simply reverts to the normal
     *      non-discounted path.
     *
     *      The one Withdraw for the VPFI token (`LibVaultWithdraw`, payout
     *      rule 2026-11-19): bounded by `VaultDepositoryFacet.
     *      withdrawableNow` (VPFI under a lien stays), paid at once to the
     *      caller's own wallet, or queued behind the delay for a protected
     *      account. Reverts `VPFITokenNotSet` when the token is
     *      unregistered, `InvalidAmount` on zero, and
     *      `AmountExceedsFree` beyond the withdrawable figure. Pause-gated
     *      like every withdrawal (a protected account may still queue
     *      while its escape window is open); reentrancy-guarded.
     *
     *      Emits nothing of its own: the vault's one movement event states
     *      a payment, and the queue's event a queued withdrawal, so a
     *      withdrawal that still waits is never stated as paid.
     * @param amount VPFI wei amount to withdraw (18 decimals).
     * @param recipient Who is paid, by the one Withdraw's own rule: your own
     *        wallet, a destination in force of a protected account, or your
     *        recovery address in force during the escape.
     * @param leastArrives The least of `amount` that has to reach the
     *        recipient, by the one Withdraw's own rule: at most `amount`.
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function withdrawVPFIFromVault(uint256 amount, address recipient, uint256 leastArrives)
        external
        nonReentrant
    {
        if (amount == 0) revert InvalidAmount();
        address vpfi = LibVaipakam.storageSlot().vpfiToken;
        if (vpfi == address(0)) revert VPFITokenNotSet();
        // Payout rule (owner decision 2026-11-19, design §4.5): the VPFI
        // exit IS the one Withdraw, for the VPFI token — the same pause
        // rule, manager and sanctions checks, the same bound (free and
        // never liened: VPFI pledged as collateral stays), and the same
        // protected-account queue. The withdraw refreshes the caller's
        // tier record at the write (#1820).
        LibVaultWithdraw.withdraw(msg.sender, LibVaultOutflow.ERC20, vpfi, 0, amount, recipient, leastArrives);
    }

    /**
     * @notice Set the caller's platform-level consent to use vaulted VPFI
     *         for protocol fee discounts. A single consent governs both
     *         the borrower Loan Initiation Fee discount and the lender
     *         Yield Fee discount — no offer-level or loan-level toggle is
     *         needed once this is true.
     * @dev Per spec (docs/TokenomicsTechSpec.md §6, README §"Treasury and
     *      Revenue Sharing"): "the [borrower / lender] must explicitly
     *      consent through a single platform-level user setting... Only
     *      when that platform-level consent is active and sufficient VPFI
     *      is available in vault will the system automatically deduct
     *      the discounted fee amount in VPFI from vault and transfer it
     *      to Treasury."
     *
     *      Pausable + non-reentrant so an operator pause fully disables
     *      new consent changes. Existing consent state is preserved across
     *      pauses.
     *
     *      Emits {VPFIDiscountConsentChanged}.
     * @param enabled True to opt in; false to opt out.
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function setVPFIDiscountConsent(bool enabled)
        external
        nonReentrant
        whenNotPaused
    {
        // T-087 Sub 4 round-4 P1s — the round-3 attempt to also
        // trigger a rollup-broadcast here was reverted:
        //
        //  1. Budget-exhausted revert: with `rewardMessenger` set,
        //     the rollup cascades into `protocolBroadcastTierUpdate`,
        //     which fail-closes when the protocol broadcast budget
        //     can't quote the CCIP fee. That would block a
        //     security-motivated `setVPFIDiscountConsent(false)`
        //     simply because protocol funds were temporarily low.
        //  2. Budget-drain via toggling: the de-dup gate only
        //     suppresses identical re-pushes, so toggling ON/OFF
        //     repeatedly DOES fire fresh broadcasts because the
        //     tier value flips each time. A user could intentionally
        //     drain the protocol broadcast budget by toggling at
        //     no on-chain cost beyond their own gas.
        //
        // The broadcast-facet consent gate (added in round-3)
        // still applies: the NEXT legitimate rollup (deposit /
        // withdraw / `pokeMyTier`) will push the consent-gated
        // (0, 0) and clear mirror caches. The dapp's consent UI
        // should chain a `pokeMyTier()` after `setVPFIDiscountConsent(false)`
        // to give the user an immediate cache clear (user pays
        // their own tx gas; protocol pays one broadcast, exactly
        // the same cost surface as any other balance mutation).
        LibVaipakam.storageSlot().vpfiDiscountConsent[msg.sender] = enabled;
        emit VPFIDiscountConsentChanged(msg.sender, enabled);
    }

    // ─── Public views ────────────────────────────────────────────────────────

    /**
     * @notice Returns `user`'s platform-level VPFI fee-discount consent.
     *         When true, the protocol automatically applies the borrower
     *         and lender discounts whenever the vault holds enough VPFI
     *         and the asset leg is eligible.
     * @param user The address whose consent to read.
     * @return enabled Consent state.
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function getVPFIDiscountConsent(address user)
        external
        view
        returns (bool enabled)
    {
        return LibVaipakam.storageSlot().vpfiDiscountConsent[user];
    }

    /**
     * @notice Resolve the VPFI discount tier `user`'s shown vault VPFI
     *         implies: the smaller of the vault's record and its holding, so
     *         VPFI sent to the vault outside a platform step never raises it
     *         (VLT-114, #4271). Cheap, no oracle dependency. It is not the
     *         tier a fee applies: {getEffectiveDiscount} answers that.
     * @param user Address whose tier to resolve.
     * @return tier        0..4 (0 means no discount).
     * @return vaultBal   `user`'s shown vault VPFI.
     * @return discountBps Discount applied to the normal fee for this tier.
     */
    // forge-lint: disable-next-line(mixed-case-function)
    function getVPFIDiscountTier(address user)
        external
        view
        returns (uint8 tier, uint256 vaultBal, uint256 discountBps)
    {
        vaultBal = LibVPFIDiscount.shownVpfiBalance(user);
        tier = LibVPFIDiscount.tierOf(vaultBal);
        discountBps = LibVPFIDiscount.discountBpsForTier(tier);
    }

    /// @notice T-087 Sub 1.D — the EFFECTIVE tier + BPS the user
    ///         can actually claim at this instant. Returns the
    ///         post-min-history-gate + post-min-tier-over-history-
    ///         clamp values on Base; reads from the cached
    ///         `CachedTier` slot on mirrors. Use this for any UI
    ///         surface that needs to show "what discount applies
    ///         at the moment of a fee charge" — Codex Sub 1.B
    ///         round-3 P2 #2 caught that displaying the raw
    ///         vault-balance tier from {getVPFIDiscountTier}
    ///         during the min-history window let the dapp show
    ///         a tier the user couldn't actually claim. The two
    ///         getters are intentionally separate: {getVPFIDiscountTier}
    ///         answers "what tier does my current stake balance
    ///         imply?", {getEffectiveDiscount} answers "what
    ///         discount applies right now?".
    /// @return effTier  EFFECTIVE_TIER (0-4); the post-gate value.
    /// @return effBps   EFFECTIVE_BPS; the BPS the fee path applies.
    function getEffectiveDiscount(address user)
        external
        view
        returns (uint8 effTier, uint16 effBps)
    {
        // Codex Sub 1.D round-1 P2 — every settlement path
        // ({LibVPFIDiscount.lenderHoldTierDiscountBps}) gates the
        // hold discount on `s.vpfiDiscountConsent[user]` BEFORE
        // calling the accumulator. Mirroring that gate here keeps the
        // dapp's tier / lender-preview surface aligned with what
        // the fee path actually applies — a user who hasn't opted
        // in sees (0, 0) just like the on-chain fee path would.
        if (!LibVaipakam.storageSlot().vpfiDiscountConsent[user]) {
            return (0, 0);
        }
        (effTier, effBps) = LibVPFIDiscount.effectiveTierAndBps(user);
        // #1352 (Codex P2): this getter is documented as "the BPS the fee path
        // applies", and the fee path now clamps every discount to the uniform
        // 50% ceiling (`MAX_FEE_DISCOUNT_BPS`). A tier configured above it
        // (`FeeLevelsFacet.setVpfiDiscountTable` still permits up to 9000) would otherwise
        // let a UI simulate a 90% reduction the accept/settlement path never
        // grants. Clamp so the view matches the applied discount.
        if (effBps > LibVaipakam.MAX_FEE_DISCOUNT_BPS) {
            effBps = uint16(LibVaipakam.MAX_FEE_DISCOUNT_BPS);
        }
    }

    /// @custom:event-category state-change/vpfi-discount
    /// @notice T-087 Sub 4 — emitted when a user (or the protocol on
    ///         their behalf) triggers a balance-mutation-free rollup.
    event TierPoked(address indexed user, uint256 trackedBalance);

    /**
     * @notice T-087 Sub 4 — trigger a balance-mutation-free rollup of
     *         the caller's VPFI-discount accumulator.
     *
     * @dev Use case: time-only EFFECTIVE_TIER activation. Once a
     *      user's stake has aged past `cfgTwaMinStakedDaysEffective`,
     *      their on-chain tier becomes claimable without any balance
     *      mutation needed. `pokeMyTier()` lets them surface that
     *      tier to mirror chains via the protocol-funded broadcast
     *      path (T-087 Sub 2.D) without having to make a tiny
     *      deposit / withdraw round-trip.
     *
     *      The function is fully permissionless: it re-reads the
     *      caller's tracked balance and re-stamps the accumulator at that
     *      same balance. A new tier push is committed when the resolved
     *      tuple (tier, bps, projected expiry, table version) changed, and
     *      also (#1856) when an unchanged non-zero tuple was last committed
     *      `TIER_PUSH_RENEWAL_AGE_SEC` (15 days) ago or more: a mirror
     *      retires a cached tier at its maximum age (60 days by default,
     *      never less than 30), so this is how a holder whose tier never
     *      moves renews it there. Otherwise no push is committed. A lane
     *      already holding what the push says, delivered within that age, is
     *      settled without a message; a lowered tier goes out on the
     *      protocol budget; a raise, a first discount or a renewal goes out
     *      when someone pays for it with `ProtocolBroadcastFacet.deliverTierPush`.
     *
     *      There is NO consent gate here. A consent-off caller's poke
     *      rolls up like any other, and the push commits `(0, 0)`: the
     *      broadcast path applies consent (T-087 Sub 4 round-3 P2 #2), so
     *      the caller's raw tier never reaches a mirror.
     *
     *      Gated by `whenNotPaused` so emergency pause halts pokes
     *      (consistent with the deposit/withdraw paths) and by the Tier-1
     *      sanctions screen on the caller.
     */
    function pokeMyTier() external nonReentrant whenNotPaused {
        // #494 Card B — Tier-1 sanctions gate on the caller. pokeMyTier
        // is a state-mutating entry point that drives a protocol-funded
        // CCIP broadcast; per CLAUDE.md "Retail-deploy policy" every
        // Tier-1 entry-creator path reverts SanctionedAddress for
        // listed callers. The other Sub 4 user-initiated paths
        // (depositVPFIToVault / withdrawVPFIFromVault / setConsent) are
        // already gated; this closes the matching gap on poke.
        LibVaipakam._assertNotSanctioned(msg.sender);
        // The trackedVpfiBalance read is the same one every settlement
        // path uses; for a user with no stake history it returns 0 and
        // the rollup is essentially a no-op at the accumulator level.
        //
        // T-087 Sub 4 round-3 P2 #2 — the round-1 consent-off early
        // return was wrong: it left mirror caches with whatever stale
        // non-zero tier the user previously pushed. The fix moved to
        // `ProtocolBroadcastFacet.protocolBroadcastTierUpdate`, which
        // now zeros out the broadcast tier when consent is off. So
        // consent-off pokes correctly push (0, 0) and clear the
        // cache.
        LibTierRecord.refresh(msg.sender);
        emit TierPoked(msg.sender, LibVPFIDiscount.trackedVpfiBalance(msg.sender));
    }

    /**
     * @notice T-087 Sub 4 round-2 P2 — protocol-tracked VPFI balance
     *         for `user`. This is the balance the discount
     *         accumulator uses. Since #4271 {getVPFIDiscountTier} never
     *         counts VPFI transferred directly into the vault either; it
     *         reads the smaller of this record and the vault's holding. The dapp's tier-display surface
     *         reads this getter when deciding whether to surface
     *         the "min-history pending" promise — using
     *         `getVPFIDiscountTier` instead would mislabel direct-
     *         transfer dust as "will activate automatically", when
     *         in fact `pokeMyTier()` would not activate it because
     *         the accumulator sees zero tracked balance.
     */
    function getTrackedVPFIBalance(address user) external view returns (uint256) {
        return LibVPFIDiscount.trackedVpfiBalance(user);
    }

    /**
     * @notice T-087 Sub 4 round-3 P2 #1 — RAW tier derived from the
     *         protocol-TRACKED balance, mirroring `getVPFIDiscountTier`
     *         but using only the balance the accumulator actually
     *         counts. Direct-transfer vault dust is EXCLUDED — so the
     *         dapp's min-history-pending check can correctly
     *         distinguish "user staked through depositVPFIToVault and
     *         qualifies" from "user has dust + small legitimate stake,
     *         but the tracked tier is still 0".
     */
    function getTrackedVPFIDiscountTier(address user)
        external
        view
        returns (uint8 tier, uint256 trackedBal, uint256 discountBps)
    {
        // #954 (§2.2) — preview the tier from the SAME frozen-adjusted balance
        // the tier record actually reads (`syncTierRecord` →
        // `tierVpfiBalance`), so a stored party holding a transferred
        // position's frozen VPFI surplus doesn't see an inflated tier preview
        // that the stamp would never grant.
        uint256 rawTracked = LibVPFIDiscount.trackedVpfiBalance(user);
        trackedBal = LibVPFIDiscount.tierVpfiBalance(user, rawTracked);
        tier = LibVPFIDiscount.tierOf(trackedBal);
        discountBps = LibVPFIDiscount.discountBpsForTier(tier);
    }


    /// @notice #3459 — the holding rules that decide a fee-discount tier, in
    ///         force on this network, with the bounds each may be set within.
    /// @dev    Each value is the effective one: a setting never written reads
    ///         as its default, exactly as the tier resolution reads it.
    ///         - minStakedDays: the current holding must be at least this
    ///           old (continuous non-zero holding) before any tier applies.
    ///         - windowDays / recentDays / recentWeight: the tier follows the
    ///           average counted balance over the last `windowDays` days of
    ///           the current holding, the last `recentDays` of them counting
    ///           `recentWeight` times.
    ///         - lookbackCapDays: the tier is also held to the lowest tier
    ///           the balance touched over the current holding, looking back
    ///           at most this many days (the day ring buffer).
    ///         The two look-backs are separate rules with separate lengths.
    struct TwaConfig {
        uint8 minStakedDays;
        uint8 windowDays;
        uint8 recentDays;
        uint8 recentWeight;
        uint8 lookbackCapDays;
        uint8 minStakedDaysMin;
        uint8 minStakedDaysMax;
        uint8 windowDaysMin;
        uint8 windowDaysMax;
        uint8 recentDaysMin;
        uint8 recentDaysMax;
        uint8 recentWeightMin;
        uint8 recentWeightMax;
    }

    /// @notice #3459 — read {TwaConfig}: the tier holding rules on this
    ///         network and their setter bounds.
    function getTwaConfig() external view returns (TwaConfig memory c) {
        c.minStakedDays = LibVaipakam.cfgTwaMinStakedDaysEffective();
        c.windowDays = LibVaipakam.cfgTwaWindowDaysEffective();
        c.recentDays = LibVaipakam.cfgTwaRecentDaysEffective();
        c.recentWeight = LibVaipakam.cfgTwaRecentWeightEffective();
        c.lookbackCapDays = LibVaipakam.TWA_RING_DAYS;
        c.minStakedDaysMin = LibVaipakam.TWA_MIN_STAKED_DAYS_MIN;
        c.minStakedDaysMax = LibVaipakam.TWA_MIN_STAKED_DAYS_MAX;
        c.windowDaysMin = LibVaipakam.TWA_WINDOW_DAYS_MIN;
        c.windowDaysMax = LibVaipakam.TWA_WINDOW_DAYS_MAX;
        c.recentDaysMin = LibVaipakam.TWA_RECENT_DAYS_MIN;
        c.recentDaysMax = LibVaipakam.TWA_RECENT_DAYS_MAX;
        c.recentWeightMin = LibVaipakam.TWA_RECENT_WEIGHT_MIN;
        c.recentWeightMax = LibVaipakam.TWA_RECENT_WEIGHT_MAX;
    }

    // ─── The lender's interest fee, for the settlement facets ────────────────

    /**
     * @notice The one running copy of the lender's interest-fee discount
     *         (#1383): how much of the treasury's part of an interest payment
     *         the lender keeps, by {LibVPFIDiscount.resolveLenderYieldFeeFor}.
     * @dev    Only the Diamond itself may call it. Settlement paths reach it
     *         through {LibLenderYieldFeeHost.resolve}, which skips the call
     *         when the lender has nothing to lower. Moves nothing: it states a
     *         reduction in {LenderInterestFeeLowered}, and the payments that
     *         follow keep their own events.
     * @param  loanId         The loan being settled.
     * @param  settlingLender The party being paid: the current holder of the
     *                        lender position.
     * @param  interest       The interest (and late fee) the fee was cut
     *                        from, before the split.
     * @param  treasuryShare  The undiscounted treasury fee.
     * @return lenderExtra       What is added to the lender's part.
     * @return treasuryRemaining What the treasury is paid.
     */
    function resolveLenderYieldFeeFor(
        uint256 loanId,
        address settlingLender,
        uint256 interest,
        uint256 treasuryShare
    ) external returns (uint256 lenderExtra, uint256 treasuryRemaining) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Loan storage loan = LibVaipakam.storageSlot().loans[loanId];
        (lenderExtra, treasuryRemaining) =
            LibVPFIDiscount.resolveLenderYieldFeeFor(loan, settlingLender, interest, treasuryShare);
        if (lenderExtra > 0) {
            emit LenderInterestFeeLowered(
                loanId,
                settlingLender,
                loan.assetType == LibVaipakam.AssetType.ERC20 ? loan.principalAsset : loan.prepayAsset,
                treasuryShare,
                lenderExtra
            );
        }
    }
}
