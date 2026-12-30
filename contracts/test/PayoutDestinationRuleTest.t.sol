// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibLegAttempt} from "../src/libraries/LibLegAttempt.sol";
import {SetupTest} from "./SetupTest.t.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {OfferCancelFacet} from "../src/facets/OfferCancelFacet.sol";
import {OfferMutateFacet} from "../src/facets/OfferMutateFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultOutflowFacet} from "../src/facets/VaultOutflowFacet.sol";
import {VaultPayoutFacet} from "../src/facets/VaultPayoutFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {MulticallFacet} from "../src/facets/MulticallFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {VaultOutflowTypes, OutflowReason} from "../src/vault/VaultOutflowTypes.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {FeeOnTransferERC20Mock} from "./mocks/FeeOnTransferERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {LibTestGuard} from "./helpers/LibTestGuard.sol";
import {LibBatchCredit} from "../src/libraries/LibBatchCredit.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";

/// @title PayoutDestinationRuleTest
/// @notice The payout rule (owner decision 2026-11-19,
///         PayoutDestinationRuleDesign.md) and #3744: what an open offer
///         returns goes to the vault of the holder of the offer's position
///         token as free balance, never to a wallet; the rights to cancel and
///         edit follow that holder; a step someone else triggers is never
///         blocked by a holder who cannot be paid. And the own-balance
///         release never credits more than the vault holds unencumbered.
contract PayoutDestinationRuleTest is SetupTest {
    uint256 internal constant PRINCIPAL = 1000 ether;
    address internal newHolder;
    address internal stranger;

    function setUp() public {
        setupHelper();
        newHolder = makeAddr("offerNewHolder");
        stranger = makeAddr("offerStranger");
        deal(mockERC20, lender, 1_000_000 ether);
        deal(mockERC20, newHolder, 1_000_000 ether);
        vm.prank(lender);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
        vm.prank(newHolder);
        ERC20Mock(mockERC20).approve(address(diamond), type(uint256).max);
    }

    // ─── Helpers ────────────────────────────────────────────────────────

    function _params(uint64 expiresAt) internal view returns (LibVaipakam.CreateOfferParams memory) {
        return LibVaipakam.CreateOfferParams({
            integrator: address(0),
            lifecycleFlex: 0,
            offerType: LibVaipakam.OfferType.Lender,
            lendingAsset: mockERC20,
            amount: PRINCIPAL,
            interestRateBps: 500,
            collateralAsset: mockCollateralERC20,
            collateralAmount: 5000 ether,
            durationDays: 30,
            assetType: LibVaipakam.AssetType.ERC20,
            tokenId: 0,
            quantity: 0,
            creatorRiskAndTermsConsent: true,
            prepayAsset: address(0),
            collateralAssetType: LibVaipakam.AssetType.ERC20,
            collateralTokenId: 0,
            collateralQuantity: 0,
            allowsPartialRepay: false,
            allowsPrepayListing: false,
            allowsParallelSale: false,
            amountMax: PRINCIPAL,
            interestRateBpsMax: 500,
            collateralAmountMax: 5000 ether,
            periodicInterestCadence: LibVaipakam.PeriodicInterestCadence.None,
            expiresAt: expiresAt,
            fillMode: LibVaipakam.FillMode.Partial,
            refinanceTargetLoanId: 0,
            useFullTermInterest: false,
            linkKind: 0,
            linkMarginBps: 0,
            rateFarFromAverageAcknowledged: false,
            minLiquidationLtvBps: 0,
            maxLiqDiscountBps: 10_000,
            dueBy: 0
        });
    }

    function _createLenderOffer(uint64 expiresAt) internal returns (uint256 offerId) {
        vm.prank(lender);
        offerId = LibTestOfferPost.poster().createOffer(address(diamond), _params(expiresAt), type(uint64).max);
    }

    function _token(uint256 offerId) internal view returns (uint256) {
        return OfferCancelFacet(address(diamond)).getOffer(offerId).positionTokenId;
    }

    function _free(address who) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, mockERC20, 0);
    }

    function _wallet(address who) internal view returns (uint256) {
        return ERC20Mock(mockERC20).balanceOf(who);
    }

    function _pastCooldown() internal {
        vm.warp(block.timestamp + LibVaipakam.MIN_OFFER_CANCEL_DELAY + 1);
    }

    // ─── Cancel ─────────────────────────────────────────────────────────

    /// @dev The creator still holds the token: the escrow becomes free in its
    ///      own vault; nothing moves and the wallet is untouched.
    /// @custom:spec PLT-001 functional
    function test_cancel_byCreator_releasesIntoItsOwnFreeBalance() public {
        uint256 offerId = _createLenderOffer(0);
        _pastCooldown();
        uint256 wallet0 = _wallet(lender);
        uint256 free0 = _free(lender);
        vm.prank(lender);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        assertEq(_wallet(lender), wallet0, "wallet untouched");
        assertEq(_free(lender) - free0, PRINCIPAL, "free in the creator's vault");
    }

    /// @dev #3744 — after the offer's token moved, its new holder cancels and
    ///      is credited; the creator may no longer cancel and gets nothing.
    function test_cancel_afterTransfer_paysTheHoldersVault() public {
        uint256 offerId = _createLenderOffer(0);
        LibTestPositionNFT.move(address(diamond), _token(offerId), newHolder);
        _pastCooldown();

        vm.prank(lender);
        vm.expectRevert(
            abi.encodeWithSelector(OfferCancelFacet.NotCreatorOrNotExpired.selector, newHolder, uint64(0))
        );
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);

        uint256 creatorFree0 = _free(lender);
        uint256 creatorWallet0 = _wallet(lender);
        uint256 holderWallet0 = _wallet(newHolder);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit OfferCancelFacet.OfferEscrowReturned(offerId, _token(offerId), newHolder, mockERC20, 0, PRINCIPAL, PRINCIPAL);
        vm.prank(newHolder);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        assertEq(_free(newHolder), PRINCIPAL, "free in the holder's vault");
        assertEq(_free(lender), creatorFree0, "creator credited nothing");
        assertEq(_wallet(lender), creatorWallet0, "creator wallet untouched");
        assertEq(_wallet(newHolder), holderWallet0, "holder wallet untouched");
    }

    /// @dev Charges 1% on every transfer into `newHolder`'s vault, and says
    ///      what arrives of `PRINCIPAL`.
    function _holderVaultReceivesShort() internal returns (uint256 arrived) {
        address vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(newHolder);
        vm.etch(mockERC20, address(new FeeOnTransferERC20Mock("FoT", "FOT", 18)).code);
        FeeOnTransferERC20Mock(mockERC20).setFeeBps(100);
        FeeOnTransferERC20Mock(mockERC20).setChargedReceiver(vault);
        arrived = PRINCIPAL - (PRINCIPAL * 100) / 10_000;
    }

    /// @dev A return of the holder's own money pays what arrives, on the
    ///      holder's own cancel and on a stranger's clearing alike, and the
    ///      event says both figures.
    function test_refund_shortToken_statesBothFigures() public {
        uint64 deadline = uint64(block.timestamp + 2 hours);
        uint256 offerId = _createLenderOffer(deadline);
        uint256 token = _token(offerId);
        LibTestPositionNFT.move(address(diamond), token, newHolder);
        uint256 arrived = _holderVaultReceivesShort();
        vm.warp(uint256(deadline) + 1);

        address[2] memory callers = [newHolder, stranger];
        for (uint256 i; i < callers.length; ++i) {
            uint256 snap = vm.snapshotState();
            vm.expectEmit(true, true, true, true, address(diamond));
            emit OfferCancelFacet.OfferEscrowReturned(offerId, token, newHolder, mockERC20, 0, PRINCIPAL, arrived);
            vm.prank(callers[i]);
            OfferCancelFacet(address(diamond)).cancelOffer(offerId);
            assertEq(_free(newHolder), arrived, "free balance rose by what arrived");
            assertEq(
                OfferCancelFacet(address(diamond)).getOfferRefundHeld(token, mockERC20, 0), 0, "nothing waits"
            );
            vm.revertToState(snap);
        }
    }

    /// @dev The same for a refund that waited: the whole hold is given up, the
    ///      event says what was held and what arrived.
    function test_collectedRefund_shortToken_statesBothFigures() public {
        uint64 deadline = uint64(block.timestamp + 2 hours);
        uint256 offerId = _createLenderOffer(deadline);
        uint256 token = _token(offerId);
        LibTestPositionNFT.move(address(diamond), token, newHolder);
        uint256 arrived = _holderVaultReceivesShort();
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(newHolder, true);
        vm.warp(uint256(deadline) + 1);
        vm.prank(stranger);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        m.setFlagged(newHolder, false);

        vm.expectEmit(true, true, true, true, address(diamond));
        emit OfferCancelFacet.OfferRefundCollected(token, newHolder, mockERC20, 0, PRINCIPAL, arrived);
        vm.prank(newHolder);
        OfferCancelFacet(address(diamond)).collectOfferRefund(token, 0, mockERC20, 0);
        assertEq(_free(newHolder), arrived, "free balance rose by what arrived");
        assertEq(OfferCancelFacet(address(diamond)).getOfferRefundHeld(token, mockERC20, 0), 0, "nothing left held");
    }

    /// @dev #3744 — anyone may clear an expired offer, and the escrow goes to
    ///      the holder's vault, never to the cleaner.
    /// @custom:spec PLT-001 functional
    function test_expiredCleanup_afterTransfer_paysTheHolder() public {
        uint64 deadline = uint64(block.timestamp + 2 hours);
        uint256 offerId = _createLenderOffer(deadline);
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(newHolder);
        LibTestPositionNFT.move(address(diamond), _token(offerId), newHolder);
        vm.warp(uint256(deadline) + 1);
        vm.prank(stranger);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        assertEq(_free(newHolder), PRINCIPAL, "the holder is credited");
        assertEq(_wallet(stranger), 0, "nothing to the cleaner");
    }

    /// @dev #3744 — a holder who cannot be paid (a flagged wallet with no
    ///      vault) never blocks a step someone else triggers: the escrow stays
    ///      in the creator's vault, held for the token, out of the creator's
    ///      reach, and the token's holder collects it once it reads clean.
    function test_expiredCleanup_unpayableHolder_holdsForTheToken_thenCollects() public {
        uint64 deadline = uint64(block.timestamp + 2 hours);
        uint256 offerId = _createLenderOffer(deadline);
        uint256 token = _token(offerId);
        LibTestPositionNFT.move(address(diamond), token, newHolder);

        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(newHolder, true);

        vm.warp(uint256(deadline) + 1);
        uint256 creatorFree0 = _free(lender);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit OfferCancelFacet.OfferRefundHeld(offerId, token, newHolder, mockERC20, 0, PRINCIPAL);
        vm.prank(stranger);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        assertEq(
            OfferCancelFacet(address(diamond)).getOfferRefundHeld(token, mockERC20, 0), PRINCIPAL, "held for the token"
        );
        assertEq(_free(lender), creatorFree0, "not the creator's free balance");
        assertEq(
            VaultDepositoryFacet(address(diamond)).freeHolding(lender, 0, mockERC20, 0), 0, "out of the creator's reach"
        );

        // While flagged, the holder cannot collect.
        vm.prank(newHolder);
        vm.expectRevert();
        OfferCancelFacet(address(diamond)).collectOfferRefund(token, 0, mockERC20, 0);

        m.setFlagged(newHolder, false);
        // A stranger cannot collect it either.
        vm.prank(stranger);
        vm.expectRevert(IVaipakamErrors.NotNFTOwner.selector);
        OfferCancelFacet(address(diamond)).collectOfferRefund(token, 0, mockERC20, 0);

        (uint256 stateBefore,,) = VaipakamNFTFacet(address(diamond)).positionState(token);
        vm.expectEmit(true, true, false, true, address(diamond));
        emit OfferCancelFacet.OfferRefundCollected(token, newHolder, mockERC20, 0, PRINCIPAL, PRINCIPAL);
        vm.prank(newHolder);
        OfferCancelFacet(address(diamond)).collectOfferRefund(token, 0, mockERC20, 0);
        assertEq(_free(newHolder), PRINCIPAL, "collected into the holder's free balance");
        // The collection takes value out of the token, offer gone or not: its
        // state number moves, so a price agreed for the old state fails.
        (uint256 stateAfter,, uint64 readyAt) = VaipakamNFTFacet(address(diamond)).positionState(token);
        assertEq(stateAfter, stateBefore + 1, "the collection marks the token");
        (uint32 ownMoveWait,,) = VaipakamNFTFacet(address(diamond)).positionOwnMoveWaitSec();
        (uint32 cooldown,,) = VaipakamNFTFacet(address(diamond)).positionTransferCooldownSec();
        assertEq(
            readyAt,
            vm.getBlockTimestamp() + ownMoveWait,
            "and starts the wait of the holder's own move, though its offer is gone"
        );
        assertGt(ownMoveWait, cooldown, "the longer of the two");
        assertEq(OfferCancelFacet(address(diamond)).getOfferRefundHeld(token, mockERC20, 0), 0, "nothing left held");

        vm.prank(newHolder);
        vm.expectRevert(
            abi.encodeWithSelector(OfferCancelFacet.NothingHeldForOfferToken.selector, token, mockERC20, uint256(0))
        );
        OfferCancelFacet(address(diamond)).collectOfferRefund(token, 0, mockERC20, 0);
    }

    /// @dev A token that refuses the holder's vault never blocks a step someone
    ///      else triggers: the escrow is held for the token.
    function test_expiredCleanup_tokenRefusesTheHolder_holdsForTheToken() public {
        uint64 deadline = uint64(block.timestamp + 2 hours);
        uint256 offerId = _createLenderOffer(deadline);
        uint256 token = _token(offerId);
        LibTestPositionNFT.move(address(diamond), token, newHolder);
        address vault = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(newHolder);
        vm.mockCallRevert(mockERC20, abi.encodeWithSelector(IERC20.transfer.selector, vault), "refused");
        vm.warp(uint256(deadline) + 1);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit OfferCancelFacet.OfferRefundHeld(offerId, token, newHolder, mockERC20, 0, PRINCIPAL);
        vm.prank(stranger);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        assertEq(
            OfferCancelFacet(address(diamond)).getOfferRefundHeld(token, mockERC20, 0), PRINCIPAL, "held for the token"
        );

        vm.clearMockedCalls();
        vm.prank(newHolder);
        OfferCancelFacet(address(diamond)).collectOfferRefund(token, 0, mockERC20, 0);
        assertEq(_free(newHolder), PRINCIPAL, "collected once the token takes it");
    }

    /// @dev A cleanup sent with too little gas for the payout reverts: the
    ///      escrow is never held because gas was withheld.
    function test_expiredCleanup_shortOfGas_reverts() public {
        uint64 deadline = uint64(block.timestamp + 2 hours);
        uint256 offerId = _createLenderOffer(deadline);
        LibTestPositionNFT.move(address(diamond), _token(offerId), newHolder);
        vm.warp(uint256(deadline) + 1);
        vm.prank(stranger);
        vm.expectRevert(LibLegAttempt.SettlementAttemptOutOfGas.selector);
        OfferCancelFacet(address(diamond)).cancelOffer{gas: 1_500_000}(offerId);
    }

    /// @dev The refund asks the closing rule for who may be paid: a wallet
    ///      confirmed flagged stays barred while the list can't be read.
    function test_expiredCleanup_confirmedFlagWhileListUnreadable_holds() public {
        uint64 deadline = uint64(block.timestamp + 2 hours);
        uint256 offerId = _createLenderOffer(deadline);
        uint256 token = _token(offerId);
        LibTestPositionNFT.move(address(diamond), token, newHolder);
        MockSanctionsList m = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(m));
        m.setFlagged(newHolder, true);
        ProfileFacet(address(diamond)).refreshSanctionsFlag(newHolder);
        m.setRevertOnRead(true);
        vm.warp(uint256(deadline) + 1);
        vm.prank(stranger);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        assertEq(
            OfferCancelFacet(address(diamond)).getOfferRefundHeld(token, mockERC20, 0), PRINCIPAL, "held for the token"
        );
    }

    /// @dev #3744 — the refund entry is the Diamond's own: an outside
    ///      caller, the creator included, is refused by name.
    function test_refundEntry_refusesAnOutsideCaller() public {
        uint256 offerId = _createLenderOffer(0);
        vm.prank(lender);
        vm.expectRevert(OfferCancelFacet.OfferRefundOnlyDiamond.selector);
        OfferCancelFacet(address(diamond)).refundOfferEscrow(offerId, 0, mockERC20, 0, PRINCIPAL, true);
        vm.prank(stranger);
        vm.expectRevert(OfferCancelFacet.OfferRefundOnlyDiamond.selector);
        OfferCancelFacet(address(diamond)).refundOfferEscrow(offerId, 0, mockERC20, 0, PRINCIPAL, false);
    }

    /// @dev Test 2 / 4 — a protected creator's cancel queues nothing and uses
    ///      no payout room: the escrow is free in its vault.
    function test_cancel_protectedCreator_queuesNothing() public {
        uint256 offerId = _createLenderOffer(0);
        LibTestProtection.enableWithNfts(address(diamond), lender, 2 days);
        _pastCooldown();
        uint256 free0 = _free(lender);
        vm.prank(lender);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        assertEq(VaultPayoutFacet(address(diamond)).getPendingPayoutIds(lender).length, 0, "nothing queued");
        assertEq(_free(lender) - free0, PRINCIPAL, "free in the vault");
    }

    // ─── Edit ───────────────────────────────────────────────────────────

    /// @dev #3744 — the holder edits the offer; a size-down's released part
    ///      goes to its vault, and the creator may no longer edit.
    /// @custom:spec PLT-001 functional
    function test_sizeDown_afterTransfer_paysTheHolder() public {
        uint256 offerId = _createLenderOffer(0);
        LibTestPositionNFT.move(address(diamond), _token(offerId), newHolder);

        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.NotOfferHolder.selector);
        OfferMutateFacet(address(diamond)).setOfferAmount(offerId, 600 ether, 600 ether, type(uint64).max);

        uint256 holderWallet0 = _wallet(newHolder);
        vm.prank(newHolder);
        OfferMutateFacet(address(diamond)).setOfferAmount(offerId, 600 ether, 600 ether, type(uint64).max);
        assertEq(_free(newHolder), 400 ether, "released part free in the holder's vault");
        assertEq(_wallet(newHolder), holderWallet0, "holder wallet untouched");
    }

    /// @dev #3744 — a raise pulls from the creator's wallet into the
    ///      creator's vault, so only the creator, still holding the token,
    ///      may raise: a holder that is not the creator is refused, and so is
    ///      the creator once the token moved. A later cancel returns the whole
    ///      escrow to the holder's vault.
    function test_sizeUp_afterTransfer_isRefused_andCancelPaysTheHolder() public {
        uint256 offerId = _createLenderOffer(0);
        LibTestPositionNFT.move(address(diamond), _token(offerId), newHolder);
        vm.prank(newHolder);
        vm.expectRevert(OfferMutateFacet.OfferSetAsideRaiseByCreatorOnly.selector);
        OfferMutateFacet(address(diamond)).setOfferAmount(offerId, 1500 ether, 1500 ether, type(uint64).max);
        vm.prank(lender);
        vm.expectRevert(IVaipakamErrors.NotOfferHolder.selector);
        OfferMutateFacet(address(diamond)).setOfferAmount(offerId, 1500 ether, 1500 ether, type(uint64).max);
        _pastCooldown();
        vm.prank(newHolder);
        OfferCancelFacet(address(diamond)).cancelOffer(offerId);
        assertEq(_free(newHolder), PRINCIPAL, "the whole escrow to the holder's vault");
    }

    // ─── The own-balance release ────────────────────────────────────────

    /// @dev Test 16 — a release against a vault that does not hold the amount
    ///      unencumbered is refused, and a release never lifts the free-balance
    ///      ledger above what the vault holds unencumbered.
    function test_ownRelease_isBoundedByTheUnencumberedBalance() public {
        // 1000 under the offer's lien in the lender's vault: nothing free.
        _createLenderOffer(0);
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultOutflowFacet.WithdrawWouldUnderflowLien.selector, lender, mockERC20, uint256(0), uint256(1), uint256(0)
            )
        );
        VaultOutflowFacet(address(diamond)).vaultOutflowArgs(
            lender, 0, mockERC20, 0, 1, address(0), uint8(VaultOutflowTypes.OutflowClass.OwnRelease), 0, 0, OutflowReason.WITHDRAW
        );
        LibTestGuard.release(address(diamond));

        // 100 deposited free (credited); a release of those same 100 tokens
        // credits nothing more: the ledger never exceeds the vault's free part.
        vm.prank(lender);
        VaultDepositoryFacet(address(diamond)).depositToVault(0, mockERC20, 0, 100 ether);
        assertEq(_free(lender), 100 ether);
        LibTestGuard.hold(address(diamond));
        vm.prank(address(diamond));
        VaultOutflowFacet(address(diamond)).vaultOutflowArgs(
            lender, 0, mockERC20, 0, 100 ether, address(0), uint8(VaultOutflowTypes.OutflowClass.OwnRelease), 0, 0, OutflowReason.WITHDRAW
        );
        LibTestGuard.release(address(diamond));
        assertEq(_free(lender), 100 ether, "no unbacked credit");
    }

    // ─── "And withdraw" (§4.4) ──────────────────────────────────────────

    function _cancelAndWithdraw(uint256 offerId) internal returns (MulticallFacet.Result[] memory r) {
        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](2);
        calls[0] = MulticallFacet.Call({
            callData: abi.encodeCall(OfferCancelFacet.cancelOffer, (offerId)),
            allowFailure: false
        });
        calls[1] = MulticallFacet.Call({
            callData: abi.encodeCall(VaultDepositoryFacet.withdrawCredited, (uint8(0), mockERC20, uint256(0), lender, type(uint256).max)),
            allowFailure: false
        });
        vm.prank(lender);
        r = MulticallFacet(address(diamond)).multicall(calls);
    }

    /// @dev Tests 7 / 8 — a cancel and its withdraw in one transaction: the
    ///      batch withdraws exactly what the cancel released and leaves the
    ///      free balance the account already had where it was.
    function test_andWithdraw_withdrawsOnlyWhatTheBatchCredited() public {
        uint256 offerId = _createLenderOffer(0);
        vm.prank(lender);
        VaultDepositoryFacet(address(diamond)).depositToVault(0, mockERC20, 0, 100 ether);
        _pastCooldown();
        uint256 wallet0 = _wallet(lender);
        MulticallFacet.Result[] memory r = _cancelAndWithdraw(offerId);
        (uint256 amount, uint256 queuedId) = abi.decode(r[1].returnData, (uint256, uint256));
        assertEq(amount, PRINCIPAL, "the batch figure");
        assertEq(queuedId, 0);
        assertEq(_wallet(lender) - wallet0, PRINCIPAL, "paid to the wallet");
        assertEq(_free(lender), 100 ether, "earlier free balance stays");
    }

    /// @dev Codex #3805 — a free-balance ledger already at or above the
    ///      vault's free part (a spend the depository did not debit) caps the
    ///      ledger increment of a release, but the batch's "and withdraw"
    ///      figure still counts the whole release, so the batch withdraws it.
    function test_andWithdraw_staleLedger_stillWithdrawsTheWholeRelease() public {
        uint256 offerId = _createLenderOffer(0);
        vm.prank(lender);
        VaultDepositoryFacet(address(diamond)).depositToVault(0, mockERC20, 0, 100 ether);
        // The 100 leave the vault without the depository ledger falling.
        address vault = VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender);
        deal(mockERC20, vault, ERC20Mock(mockERC20).balanceOf(vault) - 100 ether);
        assertEq(_free(lender), 100 ether, "ledger now above the free part");
        _pastCooldown();
        uint256 wallet0 = _wallet(lender);
        MulticallFacet.Result[] memory r = _cancelAndWithdraw(offerId);
        (uint256 amount,) = abi.decode(r[1].returnData, (uint256, uint256));
        assertEq(amount, PRINCIPAL, "the whole release");
        assertEq(_wallet(lender) - wallet0, PRINCIPAL, "paid to the wallet");
    }

    /// @dev Test 9 — outside a batch the figure is zero: nothing moves.
    function test_andWithdraw_outsideABatch_movesNothing() public {
        vm.prank(lender);
        VaultDepositoryFacet(address(diamond)).depositToVault(0, mockERC20, 0, 100 ether);
        uint256 wallet0 = _wallet(lender);
        vm.prank(lender);
        (uint256 amount,) = VaultDepositoryFacet(address(diamond)).withdrawCredited(0, mockERC20, 0, lender, type(uint256).max);
        assertEq(amount, 0);
        assertEq(_wallet(lender), wallet0);
        assertEq(_free(lender), 100 ether);
    }

    /// @dev Test 10 — a second withdrawCredited in the same batch finds the
    ///      figure spent by the first one.
    function test_andWithdraw_twiceInABatch_paysOnce() public {
        uint256 offerId = _createLenderOffer(0);
        _pastCooldown();
        MulticallFacet.Call[] memory calls = new MulticallFacet.Call[](3);
        calls[0] = MulticallFacet.Call({
            callData: abi.encodeCall(OfferCancelFacet.cancelOffer, (offerId)),
            allowFailure: false
        });
        bytes memory w = abi.encodeCall(VaultDepositoryFacet.withdrawCredited, (uint8(0), mockERC20, uint256(0), lender, type(uint256).max));
        calls[1] = MulticallFacet.Call({callData: w, allowFailure: false});
        calls[2] = MulticallFacet.Call({callData: w, allowFailure: false});
        uint256 wallet0 = _wallet(lender);
        vm.prank(lender);
        MulticallFacet.Result[] memory r = MulticallFacet(address(diamond)).multicall(calls);
        (uint256 second,) = abi.decode(r[2].returnData, (uint256, uint256));
        assertEq(second, 0, "figure spent");
        assertEq(_wallet(lender) - wallet0, PRINCIPAL);
    }

    /// @dev Test 11 — a protected account's "and withdraw" is the ordinary
    ///      Withdraw: it queues behind the delay instead of paying at once.
    function test_andWithdraw_protectedAccount_queues() public {
        uint256 offerId = _createLenderOffer(0);
        LibTestProtection.enableWithNfts(address(diamond), lender, 2 days);
        _pastCooldown();
        uint256 wallet0 = _wallet(lender);
        MulticallFacet.Result[] memory r = _cancelAndWithdraw(offerId);
        (uint256 amount, uint256 queuedId) = abi.decode(r[1].returnData, (uint256, uint256));
        assertEq(amount, PRINCIPAL);
        assertTrue(queuedId != 0, "queued");
        assertEq(_wallet(lender), wallet0, "nothing paid yet");
    }

    /// @dev The "and withdraw" figure's batch does not nest: a second open
    ///      inside an open batch is refused by name, and a closed batch
    ///      opens again.
    function test_batchCredit_doesNotNest() public {
        BatchCreditHarness h = new BatchCreditHarness();
        vm.expectRevert(LibBatchCredit.BatchAlreadyOpen.selector);
        h.openTwice(lender);
        assertTrue(h.openCloseOpen(lender), "a closed batch opens again");
    }
}

/// @dev Drives {LibBatchCredit} inside one call, where its transient slots
///      live.
contract BatchCreditHarness {
    function openTwice(address who) external {
        LibBatchCredit.open(who);
        LibBatchCredit.open(who);
    }

    function openCloseOpen(address who) external returns (bool) {
        LibBatchCredit.open(who);
        LibBatchCredit.close();
        LibBatchCredit.open(who);
        bool ok = LibBatchCredit.owner() == who;
        LibBatchCredit.close();
        return ok;
    }
}
