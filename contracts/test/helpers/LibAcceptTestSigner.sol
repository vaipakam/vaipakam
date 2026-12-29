// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestSettingsVersion} from "./LibTestSettingsVersion.sol";
import {LibTestTiming} from "./LibTestTiming.sol";

interface IAcceptSignerVaultFactory {
    function getVaultBeacon() external view returns (address);
}

interface IAcceptSignerBeacon {
    function PROXY_INIT_CODE_HASH() external view returns (bytes32);
}
import {LibTestNftSend} from "./LibTestNftSend.sol";
import {Vm} from "forge-std/Vm.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibAcceptTerms} from "../../src/libraries/LibAcceptTerms.sol";
import {OfferAcceptFacet} from "../../src/facets/OfferAcceptFacet.sol";
import {OfferCancelFacet} from "../../src/facets/OfferCancelFacet.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {LoanClockFacet} from "../../src/facets/LoanClockFacet.sol";
import {OracleFacet} from "../../src/facets/OracleFacet.sol";
import {RiskAccessFacet} from "../../src/facets/RiskAccessFacet.sol";

/**
 * @title LibAcceptTestSigner
 * @notice Test-only helper for the #662 anti-phishing accept binding. The four
 *         public accept entries now require an EIP-712-signed `AcceptTerms`
 *         (see `docs/DesignsAndPlans/OfferAcceptTermBindingDesign.md`), so every
 *         test that accepts an offer must build the typed struct from the stored
 *         offer and sign it with the acceptor's key.
 *
 * @dev    A **library**, not a base contract, so it works from ANY test
 *         regardless of whether it inherits `SetupTest` or bare `forge-std/Test`
 *         (OfferFacetTest etc. are `is Test`). It reaches the `vm` cheatcode via
 *         the canonical hevm address, and reads the stored offer + digest +
 *         liquidity through the diamond's external views — so the only thing a
 *         caller supplies is `(diamond, acceptor, acceptorPk, offerId)`.
 *
 *         **Acceptors MUST have a private key.** Create them with
 *         `makeAddrAndKey` (which yields the SAME address as `makeAddr` plus the
 *         key, so existing address assertions are unchanged) and pass that key.
 *
 *         **Nonce = offerId.** The contract's replay ledger is keyed
 *         `(acceptor, nonce)`; an offer is acceptable at most once, so `offerId`
 *         is a collision-free per-acceptor nonce with no counter state (which a
 *         library can't hold). A reverted accept rolls back the nonce mark, so a
 *         revert-then-retry on the same offer still works.
 */
library LibAcceptTestSigner {
    Vm private constant vm =
        Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    /// @notice Build the `AcceptTerms` the contract will accept for `offerId`,
    ///         mirroring `OfferAcceptFacet._bindTermsToOffer`'s role-correct
    ///         endpoint + acknowledged-illiquid selection exactly.
    /// @param linkedLoanId The auto-linked sale/offset target loan id for a
    ///        sale-vehicle / offset accept; 0 for a normal offer.
    function buildTerms(
        address diamond,
        address acceptor,
        uint256 offerId,
        bool consent,
        uint256 linkedLoanId
    ) internal returns (LibAcceptTerms.AcceptTerms memory t) {
        // #3443 — an offer fills only once its terms have stood the minimum
        // age; a live taker arrives later, so the helper moves the chain there
        // before stamping the terms' deadline.
        LibTestTiming.waitOutTermsAge(diamond, offerId);
        LibVaipakam.Offer memory o = OfferCancelFacet(diamond).getOffer(offerId);
        bool isERC20 = o.assetType == LibVaipakam.AssetType.ERC20;
        bool isLender = o.offerType == LibVaipakam.OfferType.Lender;
        t.acceptor = acceptor;
        t.offerCreator = o.creator;
        t.offerKey = keccak256(abi.encode(offerId)); // direct-path offerKey (client-side)
        t.offerType = uint8(o.offerType);
        t.lendingAsset = o.lendingAsset;
        t.collateralAsset = o.collateralAsset;
        t.amount = isERC20 ? (isLender ? o.amountMax : o.amount) : o.amount;
        t.collateralAmount = o.collateralAmount;
        t.interestRateBps = isERC20
            ? (isLender ? o.interestRateBps : o.interestRateBpsMax)
            : o.interestRateBps;
        t.durationDays = o.durationDays;
        t.dueBy = o.dueBy; // #4734
        t.settingsVersion = LibTestSettingsVersion.present(diamond, acceptor); // VLT-752
        t.tokenId = o.tokenId;
        t.collateralTokenId = o.collateralTokenId;
        t.quantity = o.quantity;
        t.collateralQuantity = o.collateralQuantity;
        t.assetType = uint8(o.assetType);
        t.collateralAssetType = uint8(o.collateralAssetType);
        t.prepayAsset = o.prepayAsset;
        t.useFullTermInterest = o.useFullTermInterest;
        t.allowsPartialRepay = o.allowsPartialRepay;
        t.allowsPrepayListing = o.allowsPrepayListing;
        t.allowsParallelSale = o.allowsParallelSale;
        t.refinanceTargetLoanId = o.refinanceTargetLoanId;
        t.linkedLoanId = linkedLoanId;
        t.parallelSaleOrderHash = o.parallelSaleOrderHash;
        t.periodicInterestCadence = uint8(o.periodicInterestCadence);
        t.riskAndTermsConsent = consent;
        t.maxLiqDiscountBps = 10_000; // #4475 — a bound of none
        t.acknowledgedIlliquidLendingAsset = _ack(diamond, o.lendingAsset);
        t.acknowledgedIlliquidCollateralAsset = _ack(diamond, o.collateralAsset);
        t.nonce = offerId; // collision-free per acceptor (offer accepted once)
        t.deadline = block.timestamp + 1 hours;
        // #730 — stamp the live risk-terms HASH the way the apps do. Since #3231
        // the gate no longer reads it (the ack no longer substitutes for a pair
        // consent), but it is still part of the signed AcceptTerms.
        t.riskTermsHash = _currentRiskTermsHash(diamond);
    }

    /// @notice #951 v2 (bind-to-live) — build `AcceptTerms` for a lender-sale
    ///         vehicle accept. A sale-vehicle buyer binds principal / collateral /
    ///         duration / due date against the LIVE linked loan, NOT the offer snapshot (the
    ///         offer's `amount`/`durationDays` are display-only and its
    ///         `collateralAmount` is 0), so this overrides those three fields from
    ///         `s.loans[linkedLoanId]`. This mirrors what the frontend must sign
    ///         for a sale accept. `collateralAmount` is set to the live floor; a
    ///         caller testing the `>=` floor can lower it further before signing.
    function buildSaleTerms(
        address diamond,
        address acceptor,
        uint256 offerId,
        bool consent,
        uint256 linkedLoanId
    ) internal returns (LibAcceptTerms.AcceptTerms memory t) {
        t = buildTerms(diamond, acceptor, offerId, consent, linkedLoanId);
        LibVaipakam.Loan memory loan = LoanFacet(diamond).getLoanDetails(linkedLoanId);
        t.amount = loan.principal;
        t.collateralAmount = loan.collateralAmount;
        t.durationDays = loan.durationDays;
        // The loan's due date by its clock. A Diamond or a loan with no
        // deadline read has had no pause, so its start plus its days is it.
        t.dueBy = uint64(uint256(loan.startTime) + uint256(loan.durationDays) * 1 days);
        try LoanClockFacet(diamond).getLoanDeadlines(linkedLoanId) returns (uint256, uint256, uint256 dueAt, uint256) {
            t.dueBy = uint64(dueAt);
        } catch {}
    }

    /// @notice #1347 — build `AcceptTerms` with the acceptor's per-party Full
    ///         VPFI tariff opt-in set. Layers the Full fields onto {buildTerms}.
    /// @param  maxCStar       Mandatory absolute `C*` ceiling (VPFI 1e18).
    /// @param  allowDowngrade Whether a failed Full opt-in downgrades vs reverts.
    function buildFullTerms(
        address diamond,
        address acceptor,
        uint256 offerId,
        bool consent,
        uint256 maxCStar,
        bool allowDowngrade
    ) internal returns (LibAcceptTerms.AcceptTerms memory t) {
        t = buildTerms(diamond, acceptor, offerId, consent, 0);
        t.acceptorFull = true;
        t.acceptorMaxCStar = maxCStar;
        t.acceptorAllowFullDowngrade = allowDowngrade;
    }

    /// @notice Sign + accept `offerId` with the acceptor opting into Full.
    function signAndAcceptFull(
        address diamond,
        address acceptor,
        uint256 pk,
        uint256 offerId,
        uint256 maxCStar,
        bool allowDowngrade
    ) internal returns (uint256) {
        LibAcceptTerms.AcceptTerms memory t =
            buildFullTerms(diamond, acceptor, offerId, true, maxCStar, allowDowngrade);
        giveStake(diamond, t);
        bytes memory sig = sign(diamond, t, pk);
        return abi.decode(
            LibTestSettingsVersion.send(
                diamond, acceptor, abi.encodeCall(OfferAcceptFacet.acceptOffer, (offerId, t, sig))
            ),
            (uint256)
        );
    }

    /// @dev The diamond's `currentRiskTermsHash`, read DEFENSIVELY: minimal-cut
    ///      tests (e.g. OfferFacetTest) may not route `RiskAccessFacet`, and such
    ///      a diamond can't enable the risk gate anyway, so a missing selector ⇒
    ///      `bytes32(0)` is correct. A `staticcall` (not a typed call) lets the read
    ///      degrade to 0 instead of reverting the whole accept.
    function _currentRiskTermsHash(address diamond)
        private
        view
        returns (bytes32)
    {
        (bool ok, bytes memory ret) = diamond.staticcall(
            abi.encodeWithSelector(
                RiskAccessFacet.getCurrentRiskTermsHash.selector
            )
        );
        return (ok && ret.length >= 32) ? abi.decode(ret, (bytes32)) : bytes32(0);
    }

    /// @notice ECDSA-sign the acceptor's `Accept` commitment to `t` with `pk`
    ///         -> packed `(r,s,v)`, in the domain of the acceptor's vault
    ///         (#3379 B3 part 2c-2: the vault checks it). The vault is the
    ///         acceptor's own when it exists, else the address it will be
    ///         created at (CREATE2 from the Diamond, salted by the owner).
    function sign(address diamond, LibAcceptTerms.AcceptTerms memory t, uint256 pk)
        internal
        view
        returns (bytes memory)
    {
        bytes32 d = LibAcceptTerms.digestFor(t, vaultOf(diamond, t.acceptor));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, d);
        return abi.encodePacked(r, s, v);
    }

    /// @notice An NFT the acceptor of `t` gives (pledged, or rented out) is
    ///         sent to its vault first, as its wallet sends it. A test that
    ///         calls `acceptOffer` itself calls this before.
    function giveStake(address diamond, LibAcceptTerms.AcceptTerms memory t) internal {
        (address asset, uint256 tokenId, uint256 amount) = LibAcceptTerms.stake(t);
        LibTestNftSend.give(
            diamond,
            t.acceptor,
            LibVaipakam.AssetType(t.offerType == 0 ? t.collateralAssetType : t.assetType),
            asset,
            tokenId,
            amount
        );
    }

    /// @notice `owner`'s vault on `diamond`, existing or predicted.
    function vaultOf(address diamond, address owner) internal view returns (address) {
        (bool ok, bytes memory ret) =
            diamond.staticcall(abi.encodeWithSignature("getUserVaultAddress(address)", owner));
        if (ok && ret.length >= 32) {
            address v = abi.decode(ret, (address));
            if (v != address(0)) return v;
        }
        address beacon = IAcceptSignerVaultFactory(diamond).getVaultBeacon();
        bytes32 initHash = IAcceptSignerBeacon(beacon).PROXY_INIT_CODE_HASH();
        return address(
            uint160(
                uint256(
                    keccak256(
                        abi.encodePacked(bytes1(0xff), diamond, bytes32(uint256(uint160(owner))), initHash)
                    )
                )
            )
        );
    }

    /// @notice Sign + accept `offerId` as `acceptor` (consent=true, no link).
    ///         Use this for happy-path accepts. For an `expectRevert` test, call
    ///         {buildTerms} + {sign} FIRST (their diamond view-calls would
    ///         otherwise consume the `expectRevert`), then `vm.expectRevert`,
    ///         `vm.prank`, and the typed `acceptOffer(offerId, t, sig)` directly.
    function signAndAccept(
        address diamond,
        address acceptor,
        uint256 pk,
        uint256 offerId
    ) internal returns (uint256) {
        return signAndAccept(diamond, acceptor, pk, offerId, true, 0);
    }

    /// @notice Sign + accept with explicit consent + linked-loan target (sale /
    ///         offset vehicles), or a deliberately-false consent.
    function signAndAccept(
        address diamond,
        address acceptor,
        uint256 pk,
        uint256 offerId,
        bool consent,
        uint256 linkedLoanId
    ) internal returns (uint256) {
        LibAcceptTerms.AcceptTerms memory t =
            buildTerms(diamond, acceptor, offerId, consent, linkedLoanId);
        giveStake(diamond, t);
        bytes memory sig = sign(diamond, t, pk);
        return abi.decode(
            LibTestSettingsVersion.send(
                diamond, acceptor, abi.encodeCall(OfferAcceptFacet.acceptOffer, (offerId, t, sig))
            ),
            (uint256)
        );
    }

    /// @notice #3682 — sign + accept naming `integrator` in the accept terms.
    function signAndAcceptVia(address diamond, address acceptor, uint256 pk, uint256 offerId, address integrator)
        internal
        returns (uint256)
    {
        LibAcceptTerms.AcceptTerms memory t = buildTerms(diamond, acceptor, offerId, true, 0);
        t.integrator = integrator;
        giveStake(diamond, t);
        bytes memory sig = sign(diamond, t, pk);
        return abi.decode(
            LibTestSettingsVersion.send(
                diamond, acceptor, abi.encodeCall(OfferAcceptFacet.acceptOffer, (offerId, t, sig))
            ),
            (uint256)
        );
    }

    function _ack(address diamond, address leg) private view returns (address) {
        if (leg == address(0)) return address(0);
        return
            OracleFacet(diamond).checkLiquidity(leg) ==
                LibVaipakam.LiquidityStatus.Illiquid
                ? leg
                : address(0);
    }
}
