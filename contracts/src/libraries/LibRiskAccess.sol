// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibSettingsVersion} from "./LibSettingsVersion.sol";
import {LibVaipakam} from "./LibVaipakam.sol";
import {RiskAccessFacet} from "../facets/RiskAccessFacet.sol";
import {LibLoanCollateral} from "./LibLoanCollateral.sol";
import {LibOfferRefund} from "./LibOfferRefund.sol";

/**
 * @title LibRiskAccess
 * @author Vaipakam Developer Team
 * @notice On-chain progressive risk-access gate (#671 — see
 *         `docs/DesignsAndPlans/ProgressiveRiskAccessDesign.md`), one bytecode
 *         blob shared by every gate site:
 *
 *         1. **Classification + gate** — derive each asset's required tier from
 *            on-chain liquidity (NO governance allow-list) and assert the actor's
 *            opted-in tier covers the riskier leg of the pair, plus the per-pair
 *            acknowledgement / consent for the boundary tier.
 *
 *         2. **No relayed grants** — a vault changes its own tier, consent or
 *            acknowledgement only by a direct call from its owner. The relayed
 *            EIP-712 `*BySig` setters were removed while prelive (#3238): nothing
 *            used them, and a signature that could be held and submitted later
 *            was a standing phishing surface.
 *
 * @dev    **The level of an asset (PRC-661)** has one host,
 *         `RiskAccessFacet.assetRiskLevel`: the first level admits an asset
 *         whose effective tier is one of the top two (or was, before a
 *         silence of the keeper alone), the second every other asset with a
 *         price and depth at the floor size, the third the rest. No list and
 *         no name gives an asset a level: a quote asset and the network's own
 *         coin earn theirs like any other.
 *
 *         **Read-time re-lock** — a tier / consent is "effective" only while its
 *         per-user version anchor is ≥ the global `currentRiskTermsVersion` AND its
 *         cooldown has elapsed. A governance bump of `currentRiskTermsVersion`
 *         therefore re-locks every held level with ZERO writes (the gate just reads
 *         stale → falls back to the safest tier), and a phished opt-up can't
 *         transact until the cooldown passes.
 */
library LibRiskAccess {
    using LibVaipakam for LibVaipakam.Storage;

    /// @notice Full identity of an offer's asset pair for classification +
    ///         consent keying. Carries asset TYPES and TOKEN IDS (Codex #727 r1
    ///         P2) so a per-pair consent is bound to the exact NFT the user
    ///         reviewed, not the whole collection. ERC-20 legs carry tokenId 0.
    struct PairId {
        address lendAsset;
        LibVaipakam.AssetType lendType;
        uint256 lendTokenId;
        address collAsset;
        LibVaipakam.AssetType collType;
        uint256 collTokenId;
        address prepayAsset;
    }

    /// @notice The identity of a pair of two ERC-20s.
    function fungiblePair(address lendAsset, address collAsset) internal pure returns (PairId memory p) {
        p.lendAsset = lendAsset;
        p.lendType = LibVaipakam.AssetType.ERC20;
        p.collAsset = collAsset;
        p.collType = LibVaipakam.AssetType.ERC20;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Classification
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice PRC-661: whether the first level admits `asset`. The instant
    ///         market, an advance and a flash loan take only such assets.
    function _isFirstLevel(address asset) internal view returns (bool) {
        return _assetRequiredLevel(asset) == LibVaipakam.RiskAccessLevel.BlueChipOnly;
    }

    /// @notice The minimum `RiskAccessLevel` a vault must hold to transact a
    ///         single asset leg, from the one host of the rule. A plain call:
    ///         a Diamond that does not route the host refuses every such step.
    function _assetRequiredLevel(address asset)
        internal
        view
        returns (LibVaipakam.RiskAccessLevel)
    {
        return RiskAccessFacet(address(this)).assetRiskLevel(asset);
    }

    /// @notice Per-leg classification — the SINGLE source of truth the gate and
    ///         its previews share. Returns the required level + the
    ///         CLASSIFICATION ASSET that level was derived from.
    /// @dev    Forces any NFT-typed leg to `IlliquidCustom` by AssetType BEFORE
    ///         consulting ERC-20 liquidity (#727 r4) — except a rental's NFT
    ///         LENDING leg, whose risk is the substituted `prepayAsset` (so the
    ///         classification asset for a rental lend leg is the prepay token,
    ///         NOT the rented NFT).
    function _lendLegLevel(PairId memory p)
        private
        view
        returns (LibVaipakam.RiskAccessLevel level, address classAsset)
    {
        if (_isNft(p.lendType)) {
            if (p.prepayAsset != address(0)) {
                return (_assetRequiredLevel(p.prepayAsset), p.prepayAsset); // rental
            }
            return (LibVaipakam.RiskAccessLevel.IlliquidCustom, p.lendAsset); // bare NFT loan
        }
        return (_assetRequiredLevel(p.lendAsset), p.lendAsset);
    }

    function _collLegLevel(PairId memory p)
        private
        view
        returns (LibVaipakam.RiskAccessLevel level, address classAsset)
    {
        // #2949 — a rental (an NFT lending leg) carries no collateral leg, so
        // it adds no requirement: the lowest level, and no classification
        // asset. Its risk is the prepay token, classified on the lend leg.
        if (_isNft(p.lendType)) {
            return (LibVaipakam.RiskAccessLevel.BlueChipOnly, address(0));
        }
        // An NFT collateral is always genuine illiquid collateral.
        if (_isNft(p.collType)) {
            return (LibVaipakam.RiskAccessLevel.IlliquidCustom, p.collAsset);
        }
        return (_assetRequiredLevel(p.collAsset), p.collAsset);
    }

    /// @notice The riskier of the two legs governs the pair's required tier.
    function _pairRequiredLevel(PairId memory p)
        internal
        view
        returns (LibVaipakam.RiskAccessLevel)
    {
        (LibVaipakam.RiskAccessLevel lend,) = _lendLegLevel(p);
        (LibVaipakam.RiskAccessLevel coll,) = _collLegLevel(p);
        return uint8(lend) >= uint8(coll) ? lend : coll;
    }

    /// @notice Stable identity of an asset pair, keying the per-pair ack /
    ///         consent maps. Order-sensitive (lend vs coll are distinct roles)
    ///         and folds in the asset TYPES + TOKEN IDS (Codex #727 r1 P2) so a
    ///         consent to one concrete NFT can't be reused for a different token
    ///         id in the same collection, plus `prepayAsset` so a rental and a
    ///         loan on the same NFT are distinct consents. ERC-20 legs carry
    ///         tokenId 0, so the key is uniform across asset classes.
    function pairKey(PairId memory p) internal pure returns (bytes32) {
        // Canonicalize fields that are meaningless for the leg's asset class
        // (Codex #727 r2 P2) so a junk value can't fork the consent key:
        //  - token ids are zeroed for non-NFT legs;
        //  - `prepayAsset` is a value-bearing (rental) leg ONLY when the LENDING
        //    asset is an NFT, so it's zeroed otherwise (an unused prepay on an
        //    ERC-20 offer must not change the key the user consented to).
        bool lendIsNft = _isNft(p.lendType);
        uint256 lendTokenId = lendIsNft ? p.lendTokenId : 0;
        uint256 collTokenId = _isNft(p.collType) ? p.collTokenId : 0;
        address prepay = lendIsNft ? p.prepayAsset : address(0);
        return keccak256(
            abi.encode(
                p.lendAsset,
                uint8(p.lendType),
                lendTokenId,
                p.collAsset,
                uint8(p.collType),
                collTokenId,
                prepay
            )
        );
    }

    function _isNft(LibVaipakam.AssetType t) private pure returns (bool) {
        return t == LibVaipakam.AssetType.ERC721
            || t == LibVaipakam.AssetType.ERC1155;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Effective (read-time re-locked) tier + consent
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice The actor's currently-effective tier.
    /// @dev    A protocol-managed vault (sale vehicle) reports its raw
    ///         opted-in tier with no freshness/cooldown gate. Otherwise:
    ///          - if the version anchor is STALE (a terms bump re-locked it), the
    ///            tier falls all the way to `BlueChipOnly` — the user must
    ///            re-affirm the new terms (Codex #727 r1);
    ///          - else if the higher tier's cooldown has NOT elapsed, the
    ///            previously-SETTLED tier stays effective (so raising
    ///            Broad->Illiquid never transiently drops the vault below the
    ///            BroadLiquid access it already held — Codex #727 r4 P2);
    ///          - else the held tier is effective.
    function effectiveTier(LibVaipakam.Storage storage s, address actor)
        internal
        view
        returns (LibVaipakam.RiskAccessLevel)
    {
        LibVaipakam.RiskAccessLevel held = s.userRiskAccess[actor];
        if (held == LibVaipakam.RiskAccessLevel.BlueChipOnly) return held;
        if (s.protocolManagedVault[actor]) return held;
        if (s.riskTierVersionAt[actor] < s.currentRiskTermsVersion) {
            return LibVaipakam.RiskAccessLevel.BlueChipOnly; // stale terms
        }
        if (block.timestamp < s.riskTierUnlockAt[actor]) {
            return s.riskTierSettled[actor]; // higher tier still cooling down
        }
        return held;
    }

    /// @notice THE one writer of an account's asset-access level: its owner's
    ///         choice ({RiskAccessFacet}) and the reset a replacement brings
    ///         ({ProtectedAccountFacet.applyProtection}, VLT-412).
    /// @dev    A raise is measured against the level in EFFECT, not the stored
    ///         one (Codex #727 r1 P1): writing a stored but still waiting (or
    ///         stale) level again would otherwise clear its wait. The level in
    ///         effect stays available while a raise waits (Codex #727 r4 P2).
    ///         Every write moves the mutation nonce (#1522), so a checked call
    ///         planned against earlier reads never lands on top of it.
    /// @param atOnce A new vault's first choice (VLT-751): a raise has no wait.
    function writeTier(
        LibVaipakam.Storage storage s,
        address vault,
        LibVaipakam.RiskAccessLevel level,
        bool atOnce
    ) internal {
        LibVaipakam.RiskAccessLevel effective = effectiveTier(s, vault);
        // unchecked: 2^64 writes is unreachable.
        unchecked {
            ++s.riskTierMutation[vault];
        }
        s.userRiskAccess[vault] = level;
        // The level is given for the terms in force now.
        s.riskTierVersionAt[vault] = s.currentRiskTermsVersion;
        uint64 usableFrom = uint64(block.timestamp);
        if (uint8(level) > uint8(effective)) {
            if (!atOnce) usableFrom += s.riskAccessUnlockCooldown;
            s.riskTierSettled[vault] = effective;
        } else {
            s.riskTierSettled[vault] = level;
        }
        s.riskTierUnlockAt[vault] = usableFrom;
        // VLT-752 — a higher level gives the settings a new version when it
        // applies; any write ends one that waited.
        if (uint8(level) > uint8(effective)) {
            LibSettingsVersion.loosensAt(vault, LibSettingsVersion.KEY_RISK_LEVEL, usableFrom);
        } else {
            LibSettingsVersion.withdrawn(vault, LibSettingsVersion.KEY_RISK_LEVEL);
        }
        emit RiskAccessFacet.VaultRiskTierSet(vault, uint8(level), uint8(effective), usableFrom);
    }

    /// @dev A pair grant is effective only while (a) it is set, (b) its version
    ///      anchor is still current (read-time re-lock), AND (c) its arming
    ///      cooldown has elapsed (Codex #727 r1 P1 — no atomic sign-and-use).
    function _illiquidConsentEffective(
        LibVaipakam.Storage storage s,
        address actor,
        bytes32 pk
    ) private view returns (bool) {
        return s.illiquidPairConsent[actor][pk]
            && s.illiquidPairVersionAt[actor][pk] >= s.currentRiskTermsVersion
            && block.timestamp >= s.pairConsentUnlockAt[actor][pk];
    }

    /// @dev #671 phase 2 RD-1 (#728 PR-2d) — is `actor` subject to the strict-mode
    ///      mid-tier per-pair ack requirement RIGHT NOW? True when the flag is on,
    ///      OR (Codex-hardening) when it was recently turned OFF and the disable-
    ///      cooldown has not yet elapsed — so a strict-mode user can't dodge the
    ///      mid-tier ack by disabling strict mode and originating in the same
    ///      cooldown window. With the default zero cooldown, a disable takes effect
    ///      immediately (no lingering requirement).
    function _strictModeEffective(LibVaipakam.Storage storage s, address actor)
        private
        view
        returns (bool)
    {
        if (s.riskStrictMode[actor]) return true;
        // Disable-cooldown linger: the resolved expiry was frozen at disable-time
        // (Codex #733 P2), so a later `riskAccessUnlockCooldown` change can't
        // retroactively lengthen or shorten the window.
        return block.timestamp < s.strictModeStrictUntil[actor];
    }

    /// @dev True iff `actor` holds a FRESH, ARMED explicit mid-tier ack for `pk`.
    ///      "Fresh" = set AND its version anchor still current (a terms bump
    ///      re-locks it, same read-time re-lock as the tier/consent anchors).
    ///      "Armed" = its arming cooldown has elapsed (`block.timestamp >=
    ///      midTierAckUnlockAt`), closing the atomic sign-and-use window exactly
    ///      like the illiquid consent (Codex #733 P1). Reads the EXPLICIT
    ///      (setter-only) map, never a passive auto-stamp — so strict mode can't be
    ///      satisfied accidentally.
    function _midTierAckEffective(
        LibVaipakam.Storage storage s,
        address actor,
        bytes32 pk
    ) private view returns (bool) {
        return s.midTierExplicitAck[actor][pk] != 0
            && s.midTierExplicitAckVersion[actor][pk] >= s.currentRiskTermsVersion
            && block.timestamp >= s.midTierAckUnlockAt[actor][pk];
    }

    /// @notice Read-only view of the strict-mode mid-tier requirement for a pair —
    ///         used by `RiskAccessFacet` view surfaces and the frontend. True iff
    ///         the actor is (effectively) in strict mode for a BroadLiquid pair and
    ///         lacks a fresh explicit ack — i.e. the gate WOULD block this mid-tier
    ///         origination. Returns false for non-mid-tier pairs.
    function midTierStrictBlock(
        LibVaipakam.Storage storage s,
        address actor,
        PairId memory p
    ) internal view returns (bool) {
        if (_pairRequiredLevel(p) != LibVaipakam.RiskAccessLevel.BroadLiquid) {
            return false;
        }
        return strictModeWouldBlock(s, actor, p);
    }

    /// @notice Whether `actor`'s strict mode, as it stands now, would block
    ///         this pair IF the pair required the mid tier: strict mode in
    ///         effect and no fresh, armed acknowledgement for it. Unlike
    ///         {midTierStrictBlock} it does not read the pair's present class,
    ///         so a standing recorded at a commitment (#4132, the rate
    ///         auction) can be tested later against the class the pair has
    ///         then.
    function strictModeWouldBlock(
        LibVaipakam.Storage storage s,
        address actor,
        PairId memory p
    ) internal view returns (bool) {
        return _strictModeEffective(s, actor)
            && !_midTierAckEffective(s, actor, pairKey(p));
    }

    // ─────────────────────────────────────────────────────────────────────────
    // The gate
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Assert `actor`'s effective tier covers this pair, plus the
    ///         per-pair consent the `IlliquidCustom` boundary requires.
    /// @dev    This function does NOT self-guard: it always evaluates the gate.
    ///         The CALLER is responsible for the master kill-switch
    ///         (`cfgRiskAccessGateEnabled()`) and the `saleVehicleCreate`
    ///         exemption — see `OfferCreateFacet`, which skips this call when the
    ///         gate is off or a protocol sale vehicle is mid-create. Reverts
    ///         `RiskTierTooLow` / `IlliquidPairNotConsented` when the actor is
    ///         under-qualified.
    ///
    ///         BroadLiquid (liquid-but-not-blue-chip) pairs are NOT per-pair
    ///         gated: the BroadLiquid tier opt-up is itself the consent, and the
    ///         quantitative LTV/HF check still applies (design RD-1; Codex #727
    ///         r4). Only `IlliquidCustom` needs blocking per-pair consent.
    function assertActorMayTransact(
        LibVaipakam.Storage storage s,
        address actor,
        PairId memory p
    ) internal view {
        assertActorAtLevel(s, actor, p, _pairRequiredLevel(p));
    }

    /// @notice {assertActorMayTransact} for a stated `required` level instead
    ///         of the one the pair asks for now. A bid in a rate auction is
    ///         held to the level the pair asked for when the auction opened,
    ///         or to today's where that is lower (#4132).
    function assertActorAtLevel(
        LibVaipakam.Storage storage s,
        address actor,
        PairId memory p,
        LibVaipakam.RiskAccessLevel required
    ) internal view {
        LibVaipakam.RiskAccessLevel actorTier = effectiveTier(s, actor);
        if (uint8(actorTier) < uint8(required)) {
            revert RiskTierTooLow(actor, uint8(required), uint8(actorTier));
        }
        // Only the illiquid boundary carries a blocking per-pair consent.
        if (required == LibVaipakam.RiskAccessLevel.IlliquidCustom) {
            bytes32 pk = pairKey(p);
            if (!_illiquidConsentEffective(s, actor, pk)) {
                revert IlliquidPairNotConsented(actor, pk);
            }
        } else if (required == LibVaipakam.RiskAccessLevel.BroadLiquid) {
            // RD-1 strict mode (#728 PR-2d): a mid-tier pair is NOT per-pair gated
            // by default (the tier opt-up is the consent), but a vault that opted
            // INTO strict mode must hold a fresh EXPLICIT ack for the mid-tier pair
            // too — this is what makes `setRiskStrictMode` enforce anything. No-op
            // for the vast majority (strict mode default-off).
            if (strictModeWouldBlock(s, actor, p)) {
                revert MidTierPairNotAcknowledged(actor, pairKey(p));
            }
        }
    }

    /// @notice Non-reverting mirror of `assertActorMayTransact` for dry-run
    ///         surfaces (`OfferAcceptFacet.previewAccept`, Codex #729 r3).
    /// @return 0 = OK, 1 = tier too low, 2 = illiquid pair needs standing consent,
    ///         3 = strict-mode mid-tier pair needs a fresh explicit ack (PR-2d).
    /// @dev    Standing consent only, for every party (#3231): nothing signed
    ///         at accept time stands in for the per-pair illiquid consent, so
    ///         the preview and the gate read the same rule and code 2 means the
    ///         party must record a consent and wait out its cooldown first.
    function previewActorBlock(
        LibVaipakam.Storage storage s,
        address actor,
        PairId memory p
    ) internal view returns (uint8) {
        LibVaipakam.RiskAccessLevel required = _pairRequiredLevel(p);
        if (uint8(effectiveTier(s, actor)) < uint8(required)) return 1;
        if (
            required == LibVaipakam.RiskAccessLevel.IlliquidCustom
                && !_illiquidConsentEffective(s, actor, pairKey(p))
        ) {
            return 2;
        }
        // RD-1 strict mode (#728 PR-2d): a strict-mode mid-tier pair lacking a
        // fresh explicit ack would be blocked at origination — surface it so the
        // frontend collects the ack first instead of letting the tx revert.
        if (midTierStrictBlock(s, actor, p)) return 3;
        return 0;
    }

    /// @dev Resolve the gated parties + the pair they are gated against for a
    ///      keeper match — the single source of truth shared by the enforcing
    ///      `RiskPreviewFacet.assertMatchAllowed`, the non-reverting
    ///      `RiskPreviewFacet.previewMatchRiskBlock` and
    ///      `IntentPreviewFacet.previewIntent`. #3843 moved it here from a
    ///      private helper of RiskPreviewFacet when `previewIntent` left that
    ///      facet, so the two facets compile the one rule instead of a copy.
    ///      `actorA` is always gated; `actorB` is gated only when non-zero.
    ///
    ///      NORMAL match: `executeMatch` calls `acceptOfferInternal(borrowerOfferId)`,
    ///      so the resulting loan copies its `tokenId` / `collateralTokenId` /
    ///      `prepayAsset` from the BORROWER offer (the match-time asset check pins
    ///      only the asset contracts + types, not those ids). Both creators are
    ///      therefore gated against the BORROWER offer's pair — the actual loan —
    ///      so the lender consents to the pair it joins, not its own offer's
    ///      possibly-different one. actorA = lender-offer creator, actorB =
    ///      borrower-offer creator.
    ///
    ///      LENDER-SALE vehicle (borrower offer linked via `saleOfferToLoanId`):
    ///      the exiting seller (borrower-offer creator) is EXEMPT — that risk was
    ///      accepted at the original loan — and only the BUYER (the lender-offer
    ///      creator, who acquires the sold lender position) is gated, against the
    ///      LINKED loan's pair. Mirrors `LoanFacet._maybeRunInitialRiskGates`'s
    ///      sale-vehicle branch + the PR-2a sale-buyer treatment. actorA = buyer,
    ///      actorB = address(0).
    /// @dev The lender leg is passed as a CREATOR ADDRESS (not an offer id) so
    ///      this same resolver serves a #625 auto-lend intent slice, which is
    ///      never stored as an offer and so has no id to look up — only its
    ///      `creator` (the intent owner) is needed here. The id-based callers
    ///      pass `s.offers[lenderOfferId].creator`.
    function resolveMatchActors(
        LibVaipakam.Storage storage s,
        address lenderCreator,
        uint256 borrowerOfferId
    )
        internal
        view
        returns (address actorA, address actorB, PairId memory pair)
    {
        uint256 soldLoanId = s.saleOfferToLoanId[borrowerOfferId];
        if (soldLoanId != 0) {
            LibVaipakam.Loan storage sold = s.loans[soldLoanId];
            actorA = lenderCreator; // buyer (incoming lender)
            actorB = address(0); // seller exempt
            pair = PairId({
                lendAsset: sold.principalAsset,
                lendType: sold.assetType,
                lendTokenId: sold.tokenId,
                collAsset: LibLoanCollateral.asset(sold),
                collType: LibLoanCollateral.assetType(sold),
                collTokenId: LibLoanCollateral.tokenId(sold),
                prepayAsset: sold.prepayAsset
            });
            return (actorA, actorB, pair);
        }
        LibVaipakam.Offer storage bo = s.offers[borrowerOfferId];
        actorA = lenderCreator;
        // #3744 — the owner of each side is the holder of its offer's token.
        actorB = LibOfferRefund.holder(bo);
        pair = PairId({
            lendAsset: bo.lendingAsset,
            lendType: bo.assetType,
            lendTokenId: bo.tokenId,
            collAsset: LibLoanCollateral.asset(bo),
            collType: LibLoanCollateral.assetType(bo),
            collTokenId: LibLoanCollateral.tokenId(bo),
            prepayAsset: bo.prepayAsset
        });
    }

    /// @notice Risk-gate revert reasons (carried in the facet ABI).
    error RiskTierTooLow(address actor, uint8 requiredTier, uint8 actorTier);
    error IlliquidPairNotConsented(address actor, bytes32 pairKey);
    /// @notice RD-1 strict mode (#728 PR-2d) — a vault in (effective) strict mode
    ///         originated a MID-TIER pair without a fresh explicit ack.
    error MidTierPairNotAcknowledged(address actor, bytes32 pairKey);
}
