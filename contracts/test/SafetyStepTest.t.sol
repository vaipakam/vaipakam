// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {BasketLiveLoanBase} from "./helpers/BasketLiveLoanBase.sol";
import {LibTestOfferPost} from "./helpers/TestOfferPoster.sol";
import {LibTestPositionNFT} from "./helpers/LibTestPositionNFT.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {MockSanctionsList} from "./mocks/MockSanctionsList.sol";
import {AddCollateralFacet} from "../src/facets/AddCollateralFacet.sol";
import {AdminFacet} from "../src/facets/AdminFacet.sol";
import {ClaimFacet} from "../src/facets/ClaimFacet.sol";
import {ClaimViewFacet} from "../src/facets/ClaimViewFacet.sol";
import {CollateralLienFacet} from "../src/facets/CollateralLienFacet.sol";
import {LoanFacet} from "../src/facets/LoanFacet.sol";
import {ProfileFacet} from "../src/facets/ProfileFacet.sol";
import {LoanClockFacet} from "../src/facets/LoanClockFacet.sol";
import {RepayFacet} from "../src/facets/RepayFacet.sol";
import {SafetyStepFacet} from "../src/facets/SafetyStepFacet.sol";
import {VaipakamNFTFacet} from "../src/facets/VaipakamNFTFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultRepayFacet} from "../src/facets/VaultRepayFacet.sol";
import {IVaipakamErrors} from "../src/interfaces/IVaipakamErrors.sol";
import {LibHolderStepGuard} from "../src/libraries/LibHolderStepGuard.sol";
import {LibLoanCollateral} from "../src/libraries/LibLoanCollateral.sol";
import {LibOwnSpend} from "../src/libraries/LibOwnSpend.sol";
import {LibPausable} from "../src/libraries/LibPausable.sol";
import {LibProtectedAccount} from "../src/libraries/LibProtectedAccount.sol";
import {DiamondReentrancyGuard, LibReentrancyGuard} from "../src/libraries/LibReentrancyGuard.sol";
import {LibRepaymentPayer} from "../src/libraries/LibRepaymentPayer.sol";
import {LibSafetyStep} from "../src/libraries/LibSafetyStep.sol";
import {LibVaipakam} from "../src/libraries/LibVaipakam.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @dev A guarded entry that names a party, for {LibReentrancyGuard.actFor}'s
///      own rules.
contract ActorHarness is DiamondReentrancyGuard {
    function named(address party) external nonReentrant returns (address actor, bytes4 entry) {
        LibReentrancyGuard.actFor(party);
        return (LibReentrancyGuard.actor(), LibReentrancyGuard.entrySelector());
    }

    function namedTwice(address a, address b) external nonReentrant {
        LibReentrancyGuard.actFor(a);
        LibReentrancyGuard.actFor(b);
    }

    function unguarded(address party) external {
        LibReentrancyGuard.actFor(party);
    }
}

/// @dev A contract wallet that accepts the one digest it approved.
contract ApprovingWallet {
    mapping(bytes32 => bool) public approved;

    function approve(bytes32 digest) external {
        approved[digest] = true;
    }

    function isValidSignature(bytes32 digest, bytes calldata) external view returns (bytes4) {
        return approved[digest] ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

/// @title  SafetyStepTest
/// @notice #4973 — signed safety steps: a holder signs a repayment, a top-up
///         or a claim, and any wallet sends it. After a signed step every
///         record reads as if the signer had sent the ordinary step.
contract SafetyStepTest is SetupTest {
    address internal constant SENDER = address(0x5E4DE4);

    SafetyStepFacet internal step;
    uint256 internal loanId;

    function setUp() public {
        setupHelper();
        mockOraclePrice(mockERC20, 1_000 * 1e8, 8);
        mockOraclePrice(mockCollateralERC20, 1_000 * 1e8, 8);
        step = SafetyStepFacet(address(diamond));
        ClaimFacet(address(diamond)).setClaimRunEnabled(true);
        loanId = _open();
        // Past the wait of a newly held position; it has its own test below.
        vm.warp(vm.getBlockTimestamp() + 1 days);
    }

    // ─── Helpers ──────────────────────────────────────────────────────

    function _open() internal returns (uint256) {
        LibVaipakam.CreateOfferParams memory p;
        p.offerType = LibVaipakam.OfferType.Lender;
        p.lendingAsset = mockERC20;
        p.amount = 1000 ether;
        p.amountMax = 1000 ether;
        p.interestRateBps = 1200;
        p.interestRateBpsMax = 1200;
        p.collateralAsset = mockCollateralERC20;
        p.collateralAmount = 5000 ether;
        p.collateralAmountMax = 5000 ether;
        p.durationDays = 90;
        p.creatorRiskAndTermsConsent = true;
        p.prepayAsset = mockERC20;
        p.allowsPartialRepay = true;
        p.fillMode = LibVaipakam.FillMode.Partial;
        p.maxLiqDiscountBps = 10_000;
        vm.prank(lender);
        uint256 offerId = LibTestOfferPost.poster().createOffer(address(diamond), p, type(uint64).max);
        return _signAndAcceptOffer(borrower, borrowerPk, offerId);
    }

    function _loan() internal view returns (LibVaipakam.Loan memory) {
        return LoanFacet(address(diamond)).getLoanDetails(loanId);
    }

    function _own(address who, address asset) internal view returns (uint256) {
        return VaultDepositoryFacet(address(diamond)).getDepositoryHolding(who, asset, 0);
    }

    function _fund(address who, address asset, uint256 amount) internal {
        ERC20Mock(asset).mint(who, amount);
        vm.startPrank(who);
        IERC20(asset).approve(address(diamond), amount);
        VaultDepositoryFacet(address(diamond)).depositToVault(uint8(LibVaipakam.AssetType.ERC20), asset, 0, amount);
        vm.stopPrank();
    }

    function _due() internal view returns (uint256) {
        return RepayFacet(address(diamond)).calculateRepaymentAmount(loanId);
    }

    function _soon() internal view returns (uint256) {
        return vm.getBlockTimestamp() + 1 hours;
    }

    function _sig(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _repay(uint256 part, uint256 maxTotal) internal view returns (LibSafetyStep.SafetyRepay memory) {
        return LibSafetyStep.SafetyRepay(borrower, loanId, mockERC20, part, maxTotal, 7, _soon());
    }

    function _topUp(uint256 amount) internal view returns (LibSafetyStep.SafetyAddCollateral memory) {
        return LibSafetyStep.SafetyAddCollateral(borrower, loanId, mockCollateralERC20, amount, 7, _soon());
    }

    function _claim(address signer, uint8 side) internal view returns (LibSafetyStep.SafetyClaim memory) {
        uint256 token = side == 1 ? _loan().borrowerTokenId : _loan().lenderTokenId;
        uint256 moved = LibTestPositionNFT.core(address(diamond)).transferCount(token);
        return LibSafetyStep.SafetyClaim(signer, loanId, side, moved, 7, _soon());
    }

    function _run(LibSafetyStep.SafetyRepay memory m, uint256 pk) internal {
        bytes memory sig = _sig(pk, step.hashSafetyRepay(m));
        vm.prank(SENDER);
        step.runSafetyRepay(m, sig);
    }

    function _run(LibSafetyStep.SafetyAddCollateral memory m, uint256 pk) internal {
        bytes memory sig = _sig(pk, step.hashSafetyAddCollateral(m));
        vm.prank(SENDER);
        step.runSafetyAddCollateral(m, sig);
    }

    function _run(LibSafetyStep.SafetyClaim memory m, uint256 pk) internal {
        bytes memory sig = _sig(pk, step.hashSafetyClaim(m));
        vm.prank(SENDER);
        step.runSafetyClaim(m, sig);
    }

    /// @dev The run and the preview refuse `m` with the same error.
    function _refused(LibSafetyStep.SafetyRepay memory m, uint256 pk, bytes memory err) internal {
        assertEq(step.previewSafetyRepay(m).refusal, err, "preview");
        bytes memory sig = _sig(pk, step.hashSafetyRepay(m));
        vm.prank(SENDER);
        vm.expectRevert(err);
        step.runSafetyRepay(m, sig);
    }

    function _refused(LibSafetyStep.SafetyAddCollateral memory m, uint256 pk, bytes memory err) internal {
        assertEq(step.previewSafetyAddCollateral(m).refusal, err, "preview");
        bytes memory sig = _sig(pk, step.hashSafetyAddCollateral(m));
        vm.prank(SENDER);
        vm.expectRevert(err);
        step.runSafetyAddCollateral(m, sig);
    }

    function _refused(LibSafetyStep.SafetyClaim memory m, uint256 pk, bytes memory err) internal {
        assertEq(step.previewSafetyClaim(m, SENDER).refusal, err, "preview");
        bytes memory sig = _sig(pk, step.hashSafetyClaim(m));
        vm.prank(SENDER);
        vm.expectRevert(err);
        step.runSafetyClaim(m, sig);
    }

    /// @dev Everything a step may move or mark, in one hash: the loan, both
    ///      vaults, both wallets, the treasury, the claims, the lien and both
    ///      tokens' waits.
    function _state() internal view returns (bytes32) {
        LibVaipakam.Loan memory l = _loan();
        ClaimViewFacet c = ClaimViewFacet(address(diamond));
        bytes memory money;
        address[2] memory assets = [mockERC20, mockCollateralERC20];
        for (uint256 i; i < 2; ++i) {
            money = abi.encode(
                money,
                _own(lender, assets[i]),
                _own(borrower, assets[i]),
                IERC20(assets[i]).balanceOf(VaultFactoryFacet(address(diamond)).getUserVaultAddress(lender)),
                IERC20(assets[i]).balanceOf(VaultFactoryFacet(address(diamond)).getUserVaultAddress(borrower)),
                IERC20(assets[i]).balanceOf(AdminFacet(address(diamond)).getTreasury()),
                IERC20(assets[i]).balanceOf(lender),
                IERC20(assets[i]).balanceOf(borrower),
                IERC20(assets[i]).balanceOf(SENDER)
            );
        }
        (address la, uint256 lb, bool lc) = c.getClaimableAmount(loanId, true);
        (address ba, uint256 bb, bool bc) = c.getClaimableAmount(loanId, false);
        return keccak256(
            abi.encode(
                l,
                money,
                la,
                lb,
                lc,
                ba,
                bb,
                bc,
                _wait(l.lenderTokenId),
                _wait(l.borrowerTokenId)
            )
        );
    }

    function _wait(uint256 token) internal view returns (uint256) {
        (uint256 n, uint64 atBlock, uint64 readyAt) = VaipakamNFTFacet(address(diamond)).positionState(token);
        return uint256(keccak256(abi.encode(n, atBlock, readyAt)));
    }

    // ─── A signed step reads as the signer's own ──────────────────────

    function test_repayInFull_readsAsTheSignersOwn() public {
        _fund(borrower, mockERC20, 3000 ether);
        uint256 snap = vm.snapshotState();
        vm.prank(borrower);
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
        bytes32 direct = _state();
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid));
        vm.revertToState(snap);

        vm.expectEmit(true, true, true, true, address(diamond));
        emit SafetyStepFacet.SafetyStepRun(borrower, loanId, 0, 7, SENDER);
        _run(_repay(0, _due()), borrowerPk);
        assertEq(_state(), direct);
    }

    function test_repayInPart_readsAsTheSignersOwn() public {
        _fund(borrower, mockERC20, 3000 ether);
        uint256 snap = vm.snapshotState();
        vm.prank(borrower);
        VaultRepayFacet(address(diamond)).repayPartialFromVault(loanId, 400 ether);
        bytes32 direct = _state();
        vm.revertToState(snap);

        SafetyStepFacet.SafetyPreview memory p = step.previewSafetyRepay(_repay(400 ether, 3000 ether));
        assertEq(p.refusal.length, 0);
        uint256 own = _own(borrower, mockERC20);
        _run(_repay(400 ether, p.total), borrowerPk);
        assertEq(own - _own(borrower, mockERC20), p.total, "took what the preview said");
        assertEq(_state(), direct);
    }

    function test_topUp_readsAsTheSignersOwn() public {
        _fund(borrower, mockCollateralERC20, 100 ether);
        uint256 snap = vm.snapshotState();
        vm.prank(borrower);
        AddCollateralFacet(address(diamond)).addCollateralFromVault(loanId, 100 ether);
        bytes32 direct = _state();
        vm.revertToState(snap);

        assertEq(step.previewSafetyAddCollateral(_topUp(100 ether)).refusal.length, 0);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit AddCollateralFacet.CollateralAddedFromVault(loanId, borrower, 100 ether);
        _run(_topUp(100 ether), borrowerPk);
        assertEq(_state(), direct);
    }

    /// The signed claim, the claim run on an allowance and the holder's own
    /// claim, for each side.
    function test_claim_readsAsTheHoldersOwn_eitherWay() public {
        _repayFromWallet();
        for (uint8 side; side < 2; ++side) {
            (address holder, uint256 pk) = side == 1 ? (borrower, borrowerPk) : (lender, lenderPk);
            uint256 snap = vm.snapshotState();
            vm.prank(holder);
            if (side == 1) ClaimFacet(address(diamond)).claimAsBorrower(loanId);
            else ClaimFacet(address(diamond)).claimAsLender(loanId);
            bytes32 direct = _state();
            vm.revertToState(snap);

            snap = vm.snapshotState();
            vm.prank(holder);
            ClaimFacet(address(diamond)).setClaimRunConsent(loanId, side == 1, true);
            vm.prank(SENDER);
            ClaimFacet(address(diamond)).runClaim(loanId, side == 1);
            assertEq(_state(), direct, "on an allowance");
            vm.revertToState(snap);

            assertEq(step.previewSafetyClaim(_claim(holder, side), SENDER).refusal.length, 0);
            vm.expectEmit(true, true, true, true, address(diamond));
            emit ClaimFacet.ClaimRunFor(loanId, side == 1, holder, SENDER);
            _run(_claim(holder, side), pk);
            assertEq(_state(), direct, "signed");
        }
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Settled));
    }

    function _repayFromWallet() internal {
        ERC20Mock(mockERC20).mint(borrower, 3000 ether);
        vm.startPrank(borrower);
        IERC20(mockERC20).approve(address(diamond), type(uint256).max);
        RepayFacet(address(diamond)).repayLoan(loanId);
        vm.stopPrank();
    }

    /// A signed claim uses up an allowance left for its side.
    function test_claim_usesUpTheAllowance() public {
        vm.prank(lender);
        ClaimFacet(address(diamond)).setClaimRunConsent(loanId, false, true);
        _repayFromWallet();
        _run(_claim(lender, 0), lenderPk);
        (address h,) = ClaimFacet(address(diamond)).getClaimRunConsent(loanId, false);
        assertEq(h, address(0));
    }

    /// VLT-034 — a signed claim is somebody else's step, so it makes no vault
    /// for a holder without one: the run and the preview refuse by name and
    /// the claim stays. The sender makes the vault first, by the public step.
    function test_vlt034_claim_holderWithoutAVault_refusedByName() public {
        (address holder, uint256 pk) = makeAddrAndKey("tokenOnlyLender");
        LibTestPositionNFT.move(address(diamond), _loan().lenderTokenId, holder);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        _repayFromWallet();
        LibSafetyStep.SafetyClaim memory m = _claim(holder, 0);
        _refused(m, pk, abi.encodeWithSelector(IVaipakamErrors.PayeeHasNoVault.selector, holder));

        vm.prank(SENDER);
        address v = VaultFactoryFacet(address(diamond)).getOrCreateUserVault(holder);
        assertEq(step.previewSafetyClaim(m, SENDER).refusal.length, 0);
        _run(m, pk);
        assertGt(IERC20(mockERC20).balanceOf(v), 1000 ether, "paid into it");
    }

    // ─── The message's own checks ─────────────────────────────────────

    function test_message_onceOnly_inTime_andTheSignersOwn() public {
        _fund(borrower, mockCollateralERC20, 100 ether);
        LibSafetyStep.SafetyAddCollateral memory m = _topUp(10 ether);

        // Another key's signature; no preview can know it.
        bytes memory other = _sig(lenderPk, step.hashSafetyAddCollateral(m));
        vm.expectRevert(abi.encodeWithSelector(SafetyStepFacet.SafetyStepBadSignature.selector, borrower));
        step.runSafetyAddCollateral(m, other);
        // A signature over another amount.
        bytes memory own = _sig(borrowerPk, step.hashSafetyAddCollateral(m));
        m.amount += 1;
        vm.expectRevert(abi.encodeWithSelector(SafetyStepFacet.SafetyStepBadSignature.selector, borrower));
        step.runSafetyAddCollateral(m, own);
        m.amount -= 1;
        assertFalse(step.isSafetyStepNonceUsed(borrower, 7), "a refused message uses nothing up");

        _run(m, borrowerPk);
        assertTrue(step.isSafetyStepNonceUsed(borrower, 7));
        bytes memory used = abi.encodeWithSelector(SafetyStepFacet.SafetyStepNonceUsed.selector, borrower, 7);
        _refused(m, borrowerPk, used);
        // One nonce space for the three steps.
        _refused(_repay(0, 1), borrowerPk, used);
        _refused(_claim(borrower, 1), borrowerPk, used);

        m.nonce = 8;
        m.deadline = vm.getBlockTimestamp();
        uint256 snap = vm.snapshotState();
        _run(m, borrowerPk);
        vm.revertToState(snap);
        vm.warp(m.deadline + 1);
        _refused(
            m,
            borrowerPk,
            abi.encodeWithSelector(SafetyStepFacet.SafetyStepExpired.selector, m.deadline, m.deadline + 1)
        );
    }

    function test_cancelledNonce_neverRuns() public {
        _fund(borrower, mockCollateralERC20, 100 ether);
        vm.expectEmit(true, true, true, true, address(diamond));
        emit SafetyStepFacet.SafetyStepNonceCancelled(borrower, 7);
        vm.prank(borrower);
        step.cancelSafetyStepNonce(7);
        bytes memory used = abi.encodeWithSelector(SafetyStepFacet.SafetyStepNonceUsed.selector, borrower, 7);
        _refused(_topUp(1 ether), borrowerPk, used);
        vm.prank(borrower);
        vm.expectRevert(used);
        step.cancelSafetyStepNonce(7);
        // Another wallet's nonce of the same number is its own.
        assertFalse(step.isSafetyStepNonceUsed(lender, 7));
    }

    /// The digest is `packages/lib/src/safetyStep.ts`'s: these type strings
    /// are the ones its test pins.
    function test_digest_isTheTypedMessage() public view {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Vaipakam SafetyStep"),
                keccak256("1"),
                block.chainid,
                address(diamond)
            )
        );
        assertEq(step.safetyStepDomainSeparator(), domain);
        LibSafetyStep.SafetyRepay memory r = _repay(3, 9);
        assertEq(
            step.hashSafetyRepay(r),
            _typed(
                domain,
                abi.encode(
                    keccak256(
                        "SafetyRepay(address signer,uint256 loanId,address asset,uint256 principalAmount,uint256 maxTotal,uint256 nonce,uint256 deadline)"
                    ),
                    r
                )
            )
        );
        LibSafetyStep.SafetyAddCollateral memory a = _topUp(3);
        assertEq(
            step.hashSafetyAddCollateral(a),
            _typed(
                domain,
                abi.encode(
                    keccak256(
                        "SafetyAddCollateral(address signer,uint256 loanId,address asset,uint256 amount,uint256 nonce,uint256 deadline)"
                    ),
                    a
                )
            )
        );
        LibSafetyStep.SafetyClaim memory c = _claim(lender, 0);
        assertEq(
            step.hashSafetyClaim(c),
            _typed(
                domain,
                abi.encode(
                    keccak256(
                        "SafetyClaim(address signer,uint256 loanId,uint8 side,uint256 transferCount,uint256 nonce,uint256 deadline)"
                    ),
                    c
                )
            )
        );
    }

    function _typed(bytes32 domain, bytes memory encoded) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", domain, keccak256(encoded)));
    }

    // ─── Who and what ─────────────────────────────────────────────────

    function test_signerIsNotTheHolder_refused() public {
        LibSafetyStep.SafetyRepay memory r = _repay(0, 1);
        r.signer = lender;
        _refused(r, lenderPk, _notHolder(lender, 1));
        LibSafetyStep.SafetyAddCollateral memory a = _topUp(1);
        a.signer = lender;
        _refused(a, lenderPk, _notHolder(lender, 1));
        _refused(_claim(lender, 1), lenderPk, _notHolder(lender, 1));
        LibSafetyStep.SafetyClaim memory c = _claim(lender, 0);
        c.side = 2;
        _refused(c, lenderPk, _notHolder(lender, 2));
        // A loan that does not exist.
        a = _topUp(1);
        a.loanId = 99;
        bytes memory err =
            abi.encodeWithSelector(SafetyStepFacet.SafetyStepNotHolder.selector, borrower, uint256(99), uint8(1));
        _refused(a, borrowerPk, err);
    }

    function _notHolder(address signer, uint8 side) internal view returns (bytes memory) {
        return abi.encodeWithSelector(SafetyStepFacet.SafetyStepNotHolder.selector, signer, loanId, side);
    }

    function test_anotherAsset_refused() public {
        LibSafetyStep.SafetyRepay memory r = _repay(0, 1);
        r.asset = mockCollateralERC20;
        _refused(r, borrowerPk, _mismatch(mockERC20, mockCollateralERC20));
        LibSafetyStep.SafetyAddCollateral memory a = _topUp(1);
        a.asset = mockERC20;
        _refused(a, borrowerPk, _mismatch(mockCollateralERC20, mockERC20));
    }

    function _mismatch(address expected, address signed) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(SafetyStepFacet.SafetyStepAssetMismatch.selector, expected, signed);
    }

    /// After the grace period a signed repayment meets the same answer as the
    /// signer's own: in part it is refused, in full it closes the loan
    /// (row 68).
    function test_repay_pastGrace_asTheSignersOwn() public {
        _fund(borrower, mockERC20, 5000 ether);
        (,,, uint256 graceEnd) = LoanClockFacet(address(diamond)).getLoanDeadlines(loanId);
        vm.warp(graceEnd + 1);
        bytes memory err = abi.encodeWithSelector(RepayFacet.RepaymentPastGracePeriod.selector);
        _refused(_repay(100 ether, 5000 ether), borrowerPk, err);
        _run(_repay(0, 5000 ether), borrowerPk);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid));
    }

    function test_ceiling_toTheUnit() public {
        _fund(borrower, mockERC20, 3000 ether);
        uint256 due = _due();
        _refused(
            _repay(0, due - 1),
            borrowerPk,
            abi.encodeWithSelector(LibRepaymentPayer.SafetyStepAboveCeiling.selector, due, due - 1)
        );
        uint256 part = step.previewSafetyRepay(_repay(400 ether, type(uint256).max)).total;
        _refused(
            _repay(400 ether, part - 1),
            borrowerPk,
            abi.encodeWithSelector(LibRepaymentPayer.SafetyStepAboveCeiling.selector, part, part - 1)
        );
        _run(_repay(0, due), borrowerPk);
        assertEq(uint8(_loan().status), uint8(LibVaipakam.LoanStatus.Repaid));
        // The ceiling is gone with the call: an ordinary repayment has none.
        loanId = _open();
        vm.warp(vm.getBlockTimestamp() + 1 days);
        _fund(borrower, mockERC20, 3000 ether);
        vm.prank(borrower);
        VaultRepayFacet(address(diamond)).repayLoanFromVault(loanId);
    }

    function test_shortBalance_refused() public {
        uint256 own = _own(borrower, mockERC20);
        uint256 due = _due();
        assertLt(own, due);
        _refused(
            _repay(0, due),
            borrowerPk,
            abi.encodeWithSelector(LibOwnSpend.VaultOwnBalanceShort.selector, borrower, mockERC20, own, due)
        );
        own = _own(borrower, mockCollateralERC20);
        _refused(
            _topUp(own + 1),
            borrowerPk,
            abi.encodeWithSelector(
                LibOwnSpend.VaultOwnBalanceShort.selector, borrower, mockCollateralERC20, own, own + 1
            )
        );
    }

    /// Inside the wait of a newly held position the repayment is refused, and
    /// the preview says when it opens.
    function test_repay_newlyHeld_waits() public {
        loanId = _open();
        _fund(borrower, mockERC20, 3000 ether);
        uint256 opensAt = vm.getBlockTimestamp() + 24 hours;
        LibSafetyStep.SafetyRepay memory m = _repay(0, 3000 ether);
        m.deadline = opensAt;
        assertEq(step.previewSafetyRepay(m).opensAt, opensAt);
        _refused(m, borrowerPk, abi.encodeWithSelector(IVaipakamErrors.BorrowerSideNewlyHeld.selector, loanId, opensAt));
        vm.warp(opensAt);
        _run(m, borrowerPk);
    }

    /// A locked account signs neither a repayment nor a top-up, and a wallet
    /// that was replaced signs neither, whoever sends them.
    function test_lockedOrReplacedSigner_refused() public {
        _fund(borrower, mockERC20, 3000 ether);
        _fund(borrower, mockCollateralERC20, 100 ether);
        uint256 snap = vm.snapshotState();
        vm.prank(borrower);
        LibTestPositionNFT.core(address(diamond)).lock();
        bytes memory held = abi.encodeWithSelector(LibProtectedAccount.PositionNftsLocked.selector, borrower);
        _refused(_repay(0, 3000 ether), borrowerPk, held);
        _refused(_topUp(10 ether), borrowerPk, held);
        vm.revertToState(snap);

        (address nominee, uint256 nomineePk) = makeAddrAndKey("safety-nominee");
        _replace(borrower, nominee);
        _refused(_repay(0, 3000 ether), borrowerPk, _notHolder(borrower, 1));
        _refused(_topUp(10 ether), borrowerPk, _notHolder(borrower, 1));
        LibSafetyStep.SafetyAddCollateral memory a = _topUp(10 ether);
        a.signer = nominee;
        _refused(a, nomineePk, _notHolder(nominee, 1));
    }

    /// A replaced account's claim is signed by the wallet that manages it now.
    function test_claim_signedByTheManager() public {
        (address nominee, uint256 nomineePk) = makeAddrAndKey("safety-nominee");
        _replace(lender, nominee);
        _repayFromWallet();
        _refused(_claim(lender, 0), lenderPk, _notHolder(lender, 0));
        _run(_claim(nominee, 0), nomineePk);
        (,, bool claimed) = ClaimViewFacet(address(diamond)).getClaimableAmount(loanId, true);
        assertTrue(claimed);
    }

    function _replace(address account, address nominee) internal {
        LibTestProtection.enable(address(diamond), account, 2 days);
        LibTestProtection.propose(address(diamond), account, account, nominee);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        LibTestProtection.completeReplacement(address(diamond), account);
    }

    /// The signer of a top-up is screened, and so are the sender, the holder
    /// and the manager of a claim; the sender of a repayment or a top-up
    /// chooses nothing and is not.
    function test_screens() public {
        MockSanctionsList list = new MockSanctionsList();
        ProfileFacet(address(diamond)).setSanctionsOracle(address(list));
        _fund(borrower, mockERC20, 3000 ether);
        _fund(borrower, mockCollateralERC20, 100 ether);
        list.setFlagged(SENDER, true);
        uint256 snap = vm.snapshotState();
        _run(_topUp(10 ether), borrowerPk);
        vm.revertToState(snap);
        _run(_repay(0, 3000 ether), borrowerPk);
        _refused(_claim(lender, 0), lenderPk, abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, SENDER));
        list.setFlagged(SENDER, false);
        list.setFlagged(lender, true);
        _refused(_claim(lender, 0), lenderPk, abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, lender));

        loanId = _open2(list);
        list.setFlagged(borrower, true);
        _refused(
            _topUp2(10 ether), borrowerPk, abi.encodeWithSelector(LibVaipakam.SanctionedAddress.selector, borrower)
        );
    }

    function _open2(MockSanctionsList list) internal returns (uint256) {
        list.setFlagged(lender, false);
        vm.prank(borrower);
        IERC20(mockCollateralERC20).approve(address(diamond), type(uint256).max);
        return _open();
    }

    function _topUp2(uint256 amount) internal view returns (LibSafetyStep.SafetyAddCollateral memory m) {
        m = _topUp(amount);
        m.nonce = 9;
    }

    // ─── Claims: when ─────────────────────────────────────────────────

    function test_claim_onlyARepaidLoan_switchOn_notPaused() public {
        bytes memory no = abi.encodeWithSelector(ClaimFacet.ClaimRunNotAllowed.selector, loanId, false);
        _refused(_claim(lender, 0), lenderPk, no);
        _repayFromWallet();
        ClaimFacet(address(diamond)).setClaimRunEnabled(false);
        _refused(_claim(lender, 0), lenderPk, no);
        ClaimFacet(address(diamond)).setClaimRunEnabled(true);
        AdminFacet(address(diamond)).pause();
        _refused(_claim(lender, 0), lenderPk, abi.encodeWithSelector(LibPausable.EnforcedPause.selector));
        AdminFacet(address(diamond)).unpause();
        _run(_claim(lender, 0), lenderPk);
    }

    /// A position that moved away and back does not bring the message back.
    function test_claim_positionMovedAndBack_refused() public {
        LibSafetyStep.SafetyClaim memory m = _claim(lender, 0);
        m.deadline = type(uint256).max;
        uint256 token = _loan().lenderTokenId;
        LibTestPositionNFT.move(address(diamond), token, address(0xFA11));
        LibTestPositionNFT.move(address(diamond), token, lender);
        _repayFromWallet();
        _refused(
            m,
            lenderPk,
            abi.encodeWithSelector(
                SafetyStepFacet.SafetyStepPositionMoved.selector, m.transferCount, m.transferCount + 2
            )
        );
    }

    /// A pause leaves the repayment and the top-up open, as the ordinary ones.
    function test_repayAndTopUp_openInAPause() public {
        _fund(borrower, mockERC20, 3000 ether);
        _fund(borrower, mockCollateralERC20, 100 ether);
        AdminFacet(address(diamond)).pause();
        _run(_topUp(10 ether), borrowerPk);
        LibSafetyStep.SafetyRepay memory m = _repay(0, 3000 ether);
        m.nonce = 8;
        _run(m, borrowerPk);
    }

    /// A contract wallet signs by its own check.
    function test_contractWallet_signs() public {
        ApprovingWallet w = new ApprovingWallet();
        VaultFactoryFacet(address(diamond)).getOrCreateUserVault(address(w));
        LibTestPositionNFT.move(address(diamond), _loan().lenderTokenId, address(w));
        _repayFromWallet();
        LibSafetyStep.SafetyClaim memory m = _claim(address(w), 0);
        vm.expectRevert(abi.encodeWithSelector(SafetyStepFacet.SafetyStepBadSignature.selector, address(w)));
        step.runSafetyClaim(m, "");
        w.approve(step.hashSafetyClaim(m));
        vm.prank(SENDER);
        step.runSafetyClaim(m, "");
    }

    // ─── The hosts and the named party ────────────────────────────────

    function test_hosts_answerOnlyTheDiamond() public {
        bytes4 no = IVaipakamErrors.UnauthorizedCrossFacetCall.selector;
        vm.startPrank(borrower);
        vm.expectRevert(no);
        VaultRepayFacet(address(diamond)).repayFromVaultFor(loanId, borrower, 0, type(uint256).max);
        vm.expectRevert(no);
        AddCollateralFacet(address(diamond)).addCollateralFromVaultFor(borrower, loanId, mockCollateralERC20, 1);
        vm.expectRevert(no);
        ClaimFacet(address(diamond)).runSignedClaim(loanId, true, borrower, borrower);
        vm.stopPrank();
    }

    function test_actFor_onceInAGuardedStep_keepsTheEntry() public {
        ActorHarness h = new ActorHarness();
        (address actor, bytes4 entry) = h.named(borrower);
        assertEq(actor, borrower);
        assertEq(entry, ActorHarness.named.selector);
        // The caller itself is a party like any other.
        (actor, entry) = h.named(address(this));
        assertEq(actor, address(this));
        assertEq(entry, ActorHarness.named.selector);
        vm.expectRevert(abi.encodeWithSelector(LibReentrancyGuard.ActorNotNameable.selector, address(0)));
        h.named(address(0));
        vm.expectRevert(abi.encodeWithSelector(LibReentrancyGuard.ActorNotNameable.selector, lender));
        h.namedTwice(borrower, lender);
        vm.expectRevert(abi.encodeWithSelector(LibReentrancyGuard.ActorNotNameable.selector, address(this)));
        h.namedTwice(address(this), address(this));
        vm.expectRevert(abi.encodeWithSelector(LibReentrancyGuard.ActorNotNameable.selector, borrower));
        h.unguarded(borrower);
    }
}

/// @title  SafetyStepBasketTest
/// @notice #4973 — a signed top-up names one of a basket's assets.
contract SafetyStepBasketTest is BasketLiveLoanBase {
    function test_topUp_eachOfTheBasketsAssets_andNoOther() public {
        SafetyStepFacet step = SafetyStepFacet(address(diamond));
        address[2] memory assets = [tokA, tokB];
        for (uint256 i; i < 2; ++i) {
            ERC20Mock(assets[i]).mint(borrower, 10 ether);
            vm.startPrank(borrower);
            IERC20(assets[i]).approve(address(diamond), 10 ether);
            VaultDepositoryFacet(address(diamond)).depositToVault(
                uint8(LibVaipakam.AssetType.ERC20), assets[i], 0, 10 ether
            );
            vm.stopPrank();
            _send(step, assets[i], i, "");
        }
        (,,, uint256[3] memory liened) = CollateralLienFacet(address(diamond)).getBasketLien(LOAN);
        assertEq(_legs()[0].amount, PLEDGED_A + 10 ether);
        assertEq(_legs()[1].amount, PLEDGED_B + 10 ether);
        assertEq(liened[0], PLEDGED_A + 10 ether);
        assertEq(liened[1], PLEDGED_B + 10 ether);
        _send(
            step, mockERC20, 2, abi.encodeWithSelector(LibLoanCollateral.BasketLegNotFound.selector, LOAN, mockERC20)
        );
    }

    function _send(SafetyStepFacet step, address asset, uint256 nonce, bytes memory err) internal {
        LibSafetyStep.SafetyAddCollateral memory m = LibSafetyStep.SafetyAddCollateral(
            borrower, LOAN, asset, 10 ether, nonce, vm.getBlockTimestamp() + 1 hours
        );
        assertEq(step.previewSafetyAddCollateral(m).refusal, err, "preview");
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(borrowerPk, step.hashSafetyAddCollateral(m));
        if (err.length != 0) vm.expectRevert(err);
        step.runSafetyAddCollateral(m, abi.encodePacked(r, s, v));
    }
}
