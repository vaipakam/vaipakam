// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {SetupTest} from "./SetupTest.t.sol";
import {VaipakamVaultImplementation} from "../src/VaipakamVaultImplementation.sol";
import {VaultLedger} from "../src/vault/VaultLedger.sol";
import {VaultCommitments} from "../src/vault/VaultCommitments.sol";
import {LibVaultLienTypes as LT} from "../src/vault/LibVaultLienTypes.sol";
import {LibVaultCommitmentTypes as T} from "../src/vault/LibVaultCommitmentTypes.sol";
import {LibVaultLienRows as R} from "../src/vault/LibVaultLienRows.sol";
import {OfferCreateFacet} from "../src/facets/OfferCreateFacet.sol";
import {VaultFactoryFacet} from "../src/facets/VaultFactoryFacet.sol";
import {VaultDepositoryFacet} from "../src/facets/VaultDepositoryFacet.sol";
import {ERC20Mock} from "./mocks/ERC20Mock.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {LibTestProtection} from "./helpers/LibTestProtection.sol";

/**
 * @title  VaultReserveRefillTest
 * @notice #4534 — the owner signs a refill rule for one borrowing's
 *         collateral reserve once (commitment kind 8); the vault then widens
 *         that reserve row from the owner's free balance only within it: the
 *         most per refill, the most per 24 hours for the asset across every
 *         rule, the free balance left above the floor, an hour between
 *         refills of a row and after an unlock, never while locked, and the
 *         rule ends when the owner, the signers or a recovery payment change
 *         what the owner signed under.
 */
contract VaultReserveRefillTest is SetupTest {
    uint256 internal constant B = 41;
    uint256 internal constant B2 = 42;
    uint256 internal constant DEPOSIT = 1_000 ether;
    uint256 internal constant RESERVE = 10 ether;
    uint256 internal constant PER = 50 ether;
    uint256 internal constant WINDOW = 120 ether;
    uint256 internal constant FLOOR = 100 ether;

    uint256 internal nonce;

    function setUp() public {
        setupHelper();
        ERC20Mock(mockERC20).mint(lender, DEPOSIT);
        vm.prank(lender);
        ERC20(mockERC20).approve(address(diamond), DEPOSIT);
        vm.prank(lender);
        VaultDepositoryFacet(address(diamond)).depositToVault(0, mockERC20, 0, DEPOSIT);
    }

    // ─── Helpers ─────────────────────────────────────────────────────

    function _vault() internal returns (VaipakamVaultImplementation) {
        return VaipakamVaultImplementation(VaultFactoryFacet(address(diamond)).getOrCreateUserVault(lender));
    }

    function _key(uint256 b) internal pure returns (bytes32) {
        return LT.key(LT.RESERVE, LT.reserveRef(b, LT.REFILL_RESERVE_KIND));
    }

    /// @dev The owner authorizes `terms` and the Diamond uses them, in one
    ///      call (the authorization is transient).
    function open(uint8 kind, bytes calldata terms, uint8 class_, uint256 ref) external {
        VaipakamVaultImplementation v = _vault();
        vm.prank(lender);
        VaultCommitments(address(v)).authorize(T.structHash(kind, terms));
        vm.prank(address(diamond));
        VaultCommitments(address(v)).openCommitted(kind, terms, class_, ref, T.PROOF_CALL, "");
    }

    function _reserve(uint256 b) internal {
        bytes memory terms = abi.encode(
            ++nonce, block.timestamp + 1 days, mockERC20, uint256(0), RESERVE, b, uint256(0), LT.REFILL_RESERVE_KIND
        );
        this.open(T.KIND_RESERVE, terms, LT.RESERVE, LT.reserveRef(b, LT.REFILL_RESERVE_KIND));
    }

    function _ruleTerms(uint256 b, uint256 trigger, uint256 target, uint256 per, uint256 window, uint64 endsAt)
        internal
        returns (bytes memory)
    {
        return abi.encode(
            ++nonce,
            block.timestamp + 1 days,
            address(0),
            uint256(0),
            uint256(0),
            b,
            mockERC20,
            trigger,
            target,
            FLOOR,
            per,
            window,
            endsAt
        );
    }

    function _rule(uint256 b) internal {
        this.open(
            T.KIND_RESERVE_REFILL,
            _ruleTerms(b, 1.2e18, 1.5e18, PER, WINDOW, uint64(block.timestamp + 30 days)),
            LT.RESERVE,
            LT.reserveRef(b, LT.REFILL_RESERVE_KIND)
        );
    }

    function _refill(uint256 b, uint256 amount) internal {
        VaipakamVaultImplementation v = _vault();
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.refillReserve, (b, amount)));
    }

    function _expectRefused(uint256 b, uint256 amount, uint8 reason) internal {
        VaipakamVaultImplementation v = _vault();
        vm.expectRevert(abi.encodeWithSelector(R.RefillRefused.selector, _key(b), reason));
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.refillReserve, (b, amount)));
    }

    function _room(uint256 b) internal returns (LT.RefillRoom memory) {
        return abi.decode(_vault().ledger(abi.encodeCall(VaultLedger.refillRoomOf, (b))), (LT.RefillRoom));
    }

    function _row(uint256 b) internal returns (uint256) {
        return abi.decode(
            _vault().ledger(abi.encodeCall(VaultLedger.lienOf, (LT.RESERVE, LT.reserveRef(b, LT.REFILL_RESERVE_KIND)))),
            (LT.Lien)
        ).amount;
    }

    function _rowAmount(uint256 b) internal returns (uint256) {
        return abi.decode(
            _vault().ledger(abi.encodeCall(VaultLedger.lienOf, (LT.RESERVE, LT.reserveRef(b, LT.REFILL_RESERVE_KIND)))),
            (LT.Lien)
        ).amount;
    }

    function _ready(uint256 b) internal {
        _reserve(b);
        _rule(b);
    }

    // ─── Recording the rule ──────────────────────────────────────────

    function test_rule_recordedWithItsBoundsAndARoomRead() public {
        _ready(B);
        LT.RefillRoom memory r = _room(B);
        assertEq(r.rule.asset, mockERC20);
        assertEq(r.rule.maxPerRefill, PER);
        assertEq(r.rule.maxPerWindow, WINDOW);
        assertEq(r.rule.floor, FLOOR);
        assertEq(r.rule.owner, lender, "stamped with the owner wallet");
        assertEq(r.reason, 0);
        assertEq(r.room, PER, "the most per refill binds first");
        assertEq(r.windowLeft, WINDOW);
        assertEq(r.aboveFloor, DEPOSIT - RESERVE - FLOOR);
        assertEq(r.rowAmount, RESERVE);
        assertEq(r.window, 24 hours);
        assertEq(r.spacing, 1 hours);
    }

    function test_rule_setsNothingAside() public {
        _reserve(B);
        _rule(B);
        assertEq(_row(B), RESERVE, "the rule moves nothing");
    }

    function test_rule_refusedWhenTheTriggerIsNotBelowTheTarget() public {
        _reserve(B);
        bytes memory terms = _ruleTerms(B, 1.5e18, 1.5e18, PER, WINDOW, uint64(block.timestamp + 1 days));
        vm.expectRevert(abi.encodeWithSelector(R.RefillRuleRefused.selector, _key(B), uint8(2)));
        this.open(T.KIND_RESERVE_REFILL, terms, LT.RESERVE, LT.reserveRef(B, LT.REFILL_RESERVE_KIND));
    }

    function test_rule_refusedWithAZeroLimit() public {
        _reserve(B);
        bytes memory terms = _ruleTerms(B, 1.2e18, 1.5e18, PER, 0, uint64(block.timestamp + 1 days));
        vm.expectRevert(abi.encodeWithSelector(R.RefillRuleRefused.selector, _key(B), uint8(3)));
        this.open(T.KIND_RESERVE_REFILL, terms, LT.RESERVE, LT.reserveRef(B, LT.REFILL_RESERVE_KIND));
    }

    function test_rule_refusedWithAnEndAlreadyPassed() public {
        _reserve(B);
        bytes memory terms = _ruleTerms(B, 1.2e18, 1.5e18, PER, WINDOW, uint64(block.timestamp));
        vm.expectRevert(abi.encodeWithSelector(R.RefillRuleRefused.selector, _key(B), uint8(4)));
        this.open(T.KIND_RESERVE_REFILL, terms, LT.RESERVE, LT.reserveRef(B, LT.REFILL_RESERVE_KIND));
    }

    function test_rule_refusedWhenItSetsSomethingAside() public {
        _reserve(B);
        bytes memory terms = abi.encode(
            ++nonce, block.timestamp + 1 days, mockERC20, uint256(0), uint256(1), B, mockERC20,
            uint256(1.2e18), uint256(1.5e18), FLOOR, PER, WINDOW, uint64(block.timestamp + 1 days)
        );
        vm.expectRevert(
            abi.encodeWithSelector(T.CommitmentTermsMalformed.selector, T.KIND_RESERVE_REFILL, terms.length)
        );
        this.open(T.KIND_RESERVE_REFILL, terms, LT.RESERVE, LT.reserveRef(B, LT.REFILL_RESERVE_KIND));
    }

    function test_rule_cannotBePointedAtAnotherBorrowing() public {
        _reserve(B2);
        bytes memory terms = _ruleTerms(B, 1.2e18, 1.5e18, PER, WINDOW, uint64(block.timestamp + 1 days));
        bytes32 h = T.structHash(T.KIND_RESERVE_REFILL, terms);
        vm.expectRevert(
            abi.encodeWithSelector(
                VaultCommitments.CommitmentRefMismatch.selector,
                h,
                LT.reserveRef(B2, LT.REFILL_RESERVE_KIND),
                LT.reserveRef(B, LT.REFILL_RESERVE_KIND)
            )
        );
        this.open(T.KIND_RESERVE_REFILL, terms, LT.RESERVE, LT.reserveRef(B2, LT.REFILL_RESERVE_KIND));
    }

    // ─── Refills within the rule ─────────────────────────────────────

    function test_refill_widensTheRowAndStatesIt() public {
        _ready(B);
        bytes32 commitment = _room(B).rule.commitment;
        VaipakamVaultImplementation v = _vault();
        vm.expectEmit(true, true, true, true, address(v));
        emit R.ReserveRefilled(
            _key(B), commitment, mockERC20, 30 ether, RESERVE + 30 ether, WINDOW - 30 ether, DEPOSIT - RESERVE - 30 ether
        );
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.refillReserve, (B, 30 ether)));
        assertEq(_row(B), RESERVE + 30 ether);
    }

    function test_refill_refusedAboveTheMostPerRefillOrNothing() public {
        _ready(B);
        _expectRefused(B, PER + 1, 8);
        _expectRefused(B, 0, 8);
    }

    function test_refill_waitsAnHourBetweenRefillsOfARow() public {
        _ready(B);
        _refill(B, 10 ether);
        _expectRefused(B, 10 ether, 7);
        assertEq(_room(B).nextAt, block.timestamp + 1 hours);
        vm.warp(block.timestamp + 1 hours);
        _refill(B, 10 ether);
        assertEq(_row(B), RESERVE + 20 ether);
    }

    function test_refill_windowCountsEveryRowOfTheAsset() public {
        _ready(B);
        _ready(B2);
        _refill(B, PER);
        _refill(B2, PER);
        vm.warp(block.timestamp + 1 hours);
        // 100 of 120 counted for the asset across both rows.
        _expectRefused(B, 21 ether, 9);
        _refill(B, 20 ether);
        assertEq(_room(B2).windowLeft, 0);
        // The window clears once the counted hours pass out of it.
        vm.warp(block.timestamp + 25 hours);
        assertEq(_room(B2).windowLeft, WINDOW);
        _refill(B2, PER);
    }

    function test_refill_neverTakesTheFreeBalanceBelowTheFloor() public {
        _ready(B);
        // Leave 120 free: a refill of 21 would leave 99, under the floor.
        uint256 take = DEPOSIT - RESERVE - FLOOR - 20 ether;
        vm.prank(lender);
        VaultDepositoryFacet(address(diamond)).withdrawFromVault(lender, 0, mockERC20, 0, take, lender, take);
        _expectRefused(B, 21 ether, 10);
        assertEq(_room(B).room, 20 ether, "the room stops at the floor");
        _refill(B, 20 ether);
    }

    /// @dev A rule with no reserve row under it refills into a new row.
    function test_refill_opensTheRowWhenNoneStands() public {
        _rule(B);
        _refill(B, 1 ether);
        assertEq(_rowAmount(B), 1 ether, "the refill opened the reserve row");
    }

    /// @dev A reserve drawn to nothing (its row deleted at zero) is still
    ///      refilled under the rule.
    function test_refill_reserveDrawnToNothingRefillsAgain() public {
        _ready(B);
        VaipakamVaultImplementation v = _vault();
        vm.prank(address(diamond));
        v.ledger(
            abi.encodeCall(
                VaultLedger.lienAdjust,
                (LT.RESERVE, LT.reserveRef(B, LT.REFILL_RESERVE_KIND), mockERC20, 0, RESERVE, false)
            )
        );
        assertEq(_rowAmount(B), 0, "the reserve is drawn to nothing");
        _refill(B, 1 ether);
        assertEq(_rowAmount(B), 1 ether, "and refilled");
    }

    /// @dev A reserve row standing in another asset than the rule's refuses.
    function test_refill_refusedForARowInAnotherAsset() public {
        _rule(B);
        ERC20Mock(mockCollateralERC20).mint(lender, 1 ether);
        vm.prank(lender);
        ERC20(mockCollateralERC20).approve(address(diamond), 1 ether);
        vm.prank(lender);
        VaultDepositoryFacet(address(diamond)).depositToVault(0, mockCollateralERC20, 0, 1 ether);
        VaipakamVaultImplementation v = _vault();
        vm.prank(address(diamond));
        v.ledger(
            abi.encodeCall(
                VaultLedger.lienAdjust,
                (LT.RESERVE, LT.reserveRef(B, LT.REFILL_RESERVE_KIND), mockCollateralERC20, 0, 1 ether, true)
            )
        );
        _expectRefused(B, 1 ether, 11);
    }

    // ─── Endings ─────────────────────────────────────────────────────

    function test_end_byTheOwnerOrTheDiamond_onlyThem() public {
        _ready(B);
        VaipakamVaultImplementation v = _vault();
        vm.expectRevert(abi.encodeWithSelector(VaultLedger.RefillEndNotAllowed.selector, borrower));
        vm.prank(borrower);
        v.ledger(abi.encodeCall(VaultLedger.endRefillRule, (B)));

        bytes32 commitment = _room(B).rule.commitment;
        vm.expectEmit(true, true, false, true, address(v));
        emit R.RefillRuleEnded(_key(B), commitment, 1);
        vm.prank(lender);
        v.ledger(abi.encodeCall(VaultLedger.endRefillRule, (B)));
        _expectRefused(B, 1 ether, 1);

        _ready(B2);
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.endRefillRule, (B2)));
        _expectRefused(B2, 1 ether, 1);
    }

    function test_end_pastItsEndDate() public {
        _ready(B);
        vm.warp(block.timestamp + 30 days + 1);
        _expectRefused(B, 1 ether, 2);
    }

    function test_end_aPaymentToTheRecoveryAddress() public {
        _ready(B);
        VaipakamVaultImplementation v = _vault();
        vm.prank(address(diamond));
        v.ledger(abi.encodeCall(VaultLedger.noteRecoveryOut, ()));
        _expectRefused(B, 1 ether, 5);
    }

    function test_end_aSignerChange() public {
        LibTestProtection.enable(address(diamond), lender, 2 days);
        _ready(B);
        _refill(B, 1 ether);
        LibTestProtection.addSigner(address(diamond), lender, lender, makeAddr("refillSigner"), 2 days);
        _expectRefused(B, 1 ether, 5);
    }

    function test_noteRecoveryOut_onlyTheDiamond() public {
        VaipakamVaultImplementation v = _vault();
        vm.expectRevert(abi.encodeWithSelector(VaultLedger.LedgerNotDiamond.selector, lender));
        vm.prank(lender);
        v.ledger(abi.encodeCall(VaultLedger.noteRecoveryOut, ()));
    }

    // ─── Lock and unlock ─────────────────────────────────────────────

    function test_refill_refusedWhileLocked_andAnHourAfterTheUnlock() public {
        LibTestProtection.enable(address(diamond), lender, 2 days);
        _ready(B);
        LibTestProtection.lock(address(diamond), lender, lender);
        _expectRefused(B, 1 ether, 3);
        LibTestProtection.requestUnlock(address(diamond), lender, lender);
        vm.warp(block.timestamp + 3 days);
        LibTestProtection.applySettings(address(diamond), lender);
        _expectRefused(B, 1 ether, 6);
        vm.warp(block.timestamp + 1 hours);
        _refill(B, 1 ether);
    }

    // ─── Only the Diamond refills ────────────────────────────────────

    function test_refill_onlyTheDiamond() public {
        _ready(B);
        VaipakamVaultImplementation v = _vault();
        vm.expectRevert(abi.encodeWithSelector(VaultLedger.LedgerNotDiamond.selector, lender));
        vm.prank(lender);
        v.ledger(abi.encodeCall(VaultLedger.refillReserve, (B, 1 ether)));
    }

    function test_kindAndTypeString() public pure {
        assertEq(T.KIND_RESERVE_REFILL, 8);
        assertEq(
            T.RESERVE_REFILL_TYPEHASH,
            keccak256(
                "ReserveRefill(uint256 nonce,uint256 deadline,address setAsideAsset,uint256 setAsideTokenId,uint256 setAsideAmount,uint256 borrowingId,address asset,uint256 triggerHf,uint256 targetHf,uint256 floor,uint256 maxPerRefill,uint256 maxPerWindow,uint64 endsAt)"
            )
        );
    }
}
