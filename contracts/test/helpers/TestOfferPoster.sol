// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibTestSettingsVersion} from "./LibTestSettingsVersion.sol";
import {Vm, VmSafe} from "forge-std/Vm.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibVaultCommitmentTypes as T} from "../../src/vault/LibVaultCommitmentTypes.sol";
import {OfferCreateFacet} from "../../src/facets/OfferCreateFacet.sol";
import {VaultFactoryFacet} from "../../src/facets/VaultFactoryFacet.sol";
import {VaultCommitments} from "../../src/vault/VaultCommitments.sol";
import {OfferPostCommit} from "../../script/lib/OfferPostCommit.sol";
import {LendingBalanceFacet} from "../../src/facets/LendingBalanceFacet.sol";
import {StandingInstructionFacet} from "../../src/facets/StandingInstructionFacet.sol";
import {StandingInstructionPlanFacet} from "../../src/facets/StandingInstructionPlanFacet.sol";
import {BorrowingFacet} from "../../src/facets/BorrowingFacet.sol";
import {LoanFacet} from "../../src/facets/LoanFacet.sol";
import {LibTestNftSend} from "./LibTestNftSend.sol";

/**
 * @title  TestOfferPoster
 * @notice #3379 Stage B3 part 2c — the tests' stand-in for a wallet that
 *         sends several calls as one: its caller is the offer's creator, and
 *         in ONE call it has the creator authorize its `OfferPost` commitment
 *         on its vault, then post the offer with the call proof. Transient
 *         storage does not survive between a test's top-level calls, so both
 *         steps run inside this one call. Reach it through
 *         {LibTestOfferPost.poster}.
 * @dev    A carry-over refinance request sets aside nothing new, so both
 *         readings of a refinance request are authorized; the one the
 *         Diamond does not rebuild dies with the transaction.
 */
contract TestOfferPoster {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    uint256 private nonce;

    function createOffer(address diamond, LibVaipakam.CreateOfferParams memory p, uint64 validUntil)
        external
        returns (uint256 offerId)
    {
        address creator = msg.sender;
        address vault;
        try VaultFactoryFacet(diamond).getOrCreateUserVault(creator) returns (address v) {
            vault = v;
        } catch {
            // No vault can be made (a paused Diamond, a refused caller): the
            // post is refused before any proof is read, so send it unproven
            // and let the Diamond's own refusal surface.
            T.VaultProof memory none;
            vm.prank(creator);
            return OfferCreateFacet(diamond).createOffer(p, validUntil, none);
        }
        LibTestSettingsVersion.name(diamond, creator);
        _giveStake(diamond, creator, p);
        uint256 n = ++nonce;
        uint256 deadline = block.timestamp + 1 days;
        // Built before the prank: the stake rule reads the Diamond (a rental's
        // buffer), and that call would take the prank meant for the vault.
        bytes32 h = OfferPostCommit.commitment(diamond, p, false, n, deadline);
        vm.prank(creator);
        VaultCommitments(vault).authorize(h);
        if (p.refinanceTargetLoanId != 0) {
            h = OfferPostCommit.commitment(diamond, p, true, n, deadline);
            vm.prank(creator);
            VaultCommitments(vault).authorize(h);
        }
        vm.prank(creator);
        offerId = OfferCreateFacet(diamond).createOffer(
            p, validUntil, T.VaultProof({proof: T.PROOF_CALL, nonce: n, deadline: deadline, sig: ""})
        );
    }

    /// @notice #3844 — as {createOffer}, for a takeover offer naming
    ///         `loanId`: the creator authorizes its `TakeoverPost` commitment,
    ///         then posts with the call proof.
    function createTakeoverOffer(
        address diamond,
        uint256 loanId,
        LibVaipakam.CreateOfferParams memory p,
        uint64 validUntil
    ) external returns (uint256 offerId) {
        address creator = msg.sender;
        address vault;
        try VaultFactoryFacet(diamond).getOrCreateUserVault(creator) returns (address v) {
            vault = v;
        } catch {
            // As {createOffer}: no vault, so let the Diamond's refusal surface.
            T.VaultProof memory none;
            vm.prank(creator);
            return OfferCreateFacet(diamond).createTakeoverOffer(loanId, p, validUntil, none);
        }
        LibTestSettingsVersion.name(diamond, creator);
        _giveStake(diamond, creator, p);
        uint256 n = ++nonce;
        uint256 deadline = block.timestamp + 1 days;
        // Built before the prank, as {createOffer}.
        bytes32 h = OfferPostCommit.takeoverCommitment(diamond, loanId, p, n, deadline);
        vm.prank(creator);
        VaultCommitments(vault).authorize(h);
        vm.prank(creator);
        offerId = OfferCreateFacet(diamond).createTakeoverOffer(
            loanId, p, validUntil, T.VaultProof({proof: T.PROOF_CALL, nonce: n, deadline: deadline, sig: ""})
        );
    }

    /// @dev An NFT the post sets aside is sent to the vault first, as its
    ///      creator's wallet sends it.
    function _giveStake(address diamond, address creator, LibVaipakam.CreateOfferParams memory p) private {
        if (p.offerType == LibVaipakam.OfferType.Lender) {
            LibTestNftSend.give(diamond, creator, p.assetType, p.lendingAsset, p.tokenId, p.quantity);
        } else if (p.assetType == LibVaipakam.AssetType.ERC20) {
            LibTestNftSend.give(
                diamond, creator, p.collateralAssetType, p.collateralAsset, p.collateralTokenId, p.collateralQuantity
            );
        }
    }

    /// @notice #3379 B3 part 2c-3a — the caller adds `amount` of `asset` to
    ///         its lending balance under its `LendingBalance` commitment with
    ///         the given renewal terms, authorized on its vault in this call.
    function addLendingBalance(
        address diamond,
        address asset,
        uint256 amount,
        uint256 renewCeiling,
        bool renewInterest,
        uint64 renewUntil
    ) external {
        address owner = msg.sender;
        T.VaultProof memory proof;
        try VaultFactoryFacet(diamond).getOrCreateUserVault(owner) returns (address vault) {
            proof = _authorize(
                owner,
                vault,
                T.KIND_LENDING_BALANCE,
                abi.encode(++nonce, block.timestamp + 1 days, asset, uint256(0), amount, renewCeiling, renewInterest, renewUntil)
            );
        } catch {}
        LibTestSettingsVersion.name(diamond, owner);
        vm.prank(owner);
        LendingBalanceFacet(diamond).addLendingBalance(asset, amount, renewCeiling, renewInterest, renewUntil, proof);
    }

    /// @notice #3379 B3 part 2c-3a — the caller funds a borrowing's reserve
    ///         under its `Reserve` commitment, authorized on its vault in this
    ///         call. The asset is the borrowing's (or the loan's) lending asset
    ///         for kind 0, its collateral asset (a basket's named leg) for kind 1.
    function fundBorrowingReserve(address diamond, uint256 borrowingId, uint256 loanId, uint8 kind, uint256 amount)
        external
        returns (uint256 b)
    {
        address owner = msg.sender;
        T.VaultProof memory proof;
        address asset = _reserveAsset(diamond, borrowingId, loanId, kind);
        try VaultFactoryFacet(diamond).getOrCreateUserVault(owner) returns (address vault) {
            proof = _authorize(
                owner,
                vault,
                T.KIND_RESERVE,
                abi.encode(++nonce, block.timestamp + 1 days, asset, uint256(0), amount, borrowingId, loanId, kind)
            );
        } catch {}
        LibTestSettingsVersion.name(diamond, owner);
        vm.prank(owner);
        b = StandingInstructionFacet(diamond).fundBorrowingReserve(borrowingId, loanId, kind, amount, proof);
    }

    function _authorize(address owner, address vault, uint8 kind, bytes memory terms)
        private
        returns (T.VaultProof memory proof)
    {
        (uint256 n, uint256 deadline,,,) = T.header(terms);
        vm.prank(owner);
        VaultCommitments(vault).authorize(T.structHash(kind, terms));
        proof = T.VaultProof({proof: T.PROOF_CALL, nonce: n, deadline: deadline, sig: ""});
    }

    function _reserveAsset(address diamond, uint256 borrowingId, uint256 loanId, uint8 kind)
        private
        view
        returns (address)
    {
        address lend;
        address coll;
        if (borrowingId != 0) {
            try BorrowingFacet(diamond).getBorrowing(borrowingId) returns (BorrowingFacet.BorrowingView memory v) {
                (lend, coll) = (v.lendingAsset, v.collateralAsset);
            } catch {}
            // #4537 A4 — a basket borrowing's collateral reserve holds the leg
            // its owner named, which the reserve's own view states.
            if (kind == 1 && coll == address(0)) {
                try StandingInstructionPlanFacet(diamond).getBorrowingReserve(borrowingId, msg.sender) returns (
                    StandingInstructionPlanFacet.ReserveView memory r
                ) {
                    coll = r.collateralAsset;
                } catch {}
            }
        } else {
            try LoanFacet(diamond).getLoanDetails(loanId) returns (LibVaipakam.Loan memory l) {
                (lend, coll) = (l.principalAsset, l.collateralAsset);
            } catch {}
        }
        return kind == 0 ? lend : kind == 1 ? coll : address(0);
    }
}

/// @notice Where the tests' poster lives: one fixed address, its code etched
///         on first use (no deployment, so no call that a pending prank or
///         revert expectation would catch).
library LibTestOfferPost {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    address internal constant POSTER = address(uint160(uint256(keccak256("vaipakam.test.offer-poster"))));

    function poster() internal returns (TestOfferPoster) {
        if (POSTER.code.length == 0) {
            vm.etch(POSTER, type(TestOfferPoster).runtimeCode);
            // The poster pranks as the owner. In fork mode forge gives cheatcodes
            // only to the test contract and what it deploys, never to etched code.
            vm.allowCheatcodes(POSTER);
        }
        return TestOfferPoster(POSTER);
    }

    /// @notice A signature proof of `creator`'s `OfferPost` commitment to `p`,
    ///         signed with `pk`, for a test that sends `createOffer` itself
    ///         (a multicall, a gas measure). Creates the creator's vault, whose
    ///         address is the signature's domain.
    function signed(address diamond, address creator, uint256 pk, LibVaipakam.CreateOfferParams memory p)
        internal
        returns (T.VaultProof memory proof)
    {
        address vault = VaultFactoryFacet(diamond).getOrCreateUserVault(creator);
        proof.proof = T.PROOF_SIG;
        proof.nonce = uint256(keccak256(abi.encode(creator, p, gasleft())));
        proof.deadline = block.timestamp + 1 days;
        bytes32 h = OfferPostCommit.commitment(diamond, p, false, proof.nonce, proof.deadline);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, OfferPostCommit.digest(vault, h));
        proof.sig = abi.encodePacked(r, s, v);
    }

    /// @notice As `LendingBalanceFacet.addLendingBalance`, sent by whoever
    ///         the test is pranking now (or the test itself), under that
    ///         owner's `LendingBalance` commitment with no renewal.
    function addLendingBalance(address diamond, address asset, uint256 amount) internal {
        addLendingBalance(diamond, asset, amount, 0, false, 0);
    }

    /// @notice #3379 B3 part 2c-3b — as {addLendingBalance}, with the owner
    ///         signing renewals of what its loans return (principal and
    ///         interest) without a bound or an end date: for a test that rolls
    ///         or re-commits a slot loan's returns.
    function addLendingBalanceRenewing(address diamond, address asset, uint256 amount) internal {
        addLendingBalance(diamond, asset, amount, type(uint256).max, true, type(uint64).max);
    }

    function addLendingBalance(
        address diamond,
        address asset,
        uint256 amount,
        uint256 renewCeiling,
        bool renewInterest,
        uint64 renewUntil
    ) internal {
        TestOfferPoster p = poster();
        (bool recurrent, address owner, address origin) = _asOwner();
        p.addLendingBalance(diamond, asset, amount, renewCeiling, renewInterest, renewUntil);
        if (recurrent) vm.startPrank(owner, origin);
    }

    /// @notice As `StandingInstructionFacet.fundBorrowingReserve`, sent by
    ///         whoever the test is pranking now (or the test itself), under
    ///         that owner's `Reserve` commitment.
    function fundBorrowingReserve(address diamond, uint256 borrowingId, uint256 loanId, uint8 kind, uint256 amount)
        internal
        returns (uint256 b)
    {
        TestOfferPoster p = poster();
        (bool recurrent, address owner, address origin) = _asOwner();
        b = p.fundBorrowingReserve(diamond, borrowingId, loanId, kind, amount);
        if (recurrent) vm.startPrank(owner, origin);
    }

    /// @notice A signature proof, signed with `pk`, of `owner`'s
    ///         `LendingBalance` commitment adding `amount` of `asset` with no
    ///         renewal, for a test that sends the entry itself (a gas measure).
    function signedLendingBalance(address diamond, address owner, uint256 pk, address asset, uint256 amount)
        internal
        returns (T.VaultProof memory proof)
    {
        (uint256 n, uint256 d) = (uint256(keccak256(abi.encode(owner, asset, amount, gasleft()))), block.timestamp + 1 days);
        return _signed(
            diamond, owner, pk, T.KIND_LENDING_BALANCE, abi.encode(n, d, asset, uint256(0), amount, uint256(0), false, uint64(0))
        );
    }

    /// @notice As {signedLendingBalance}, for a `Reserve` commitment.
    function signedReserve(
        address diamond,
        address owner,
        uint256 pk,
        address asset,
        uint256 amount,
        uint256 borrowingId,
        uint256 loanId,
        uint8 kind
    ) internal returns (T.VaultProof memory proof) {
        (uint256 n, uint256 d) = (uint256(keccak256(abi.encode(owner, asset, amount, gasleft()))), block.timestamp + 1 days);
        return _signed(
            diamond, owner, pk, T.KIND_RESERVE, abi.encode(n, d, asset, uint256(0), amount, borrowingId, loanId, kind)
        );
    }

    /// @notice A signed `LoanChange` (#4192): one side's agreement to new terms.
    function signedLoanChange(address diamond, address owner, uint256 pk, bytes memory agreed)
        internal
        returns (T.VaultProof memory proof)
    {
        (uint256 n, uint256 d) = (uint256(keccak256(abi.encode(owner, agreed, gasleft()))), block.timestamp + 1 days);
        bytes memory terms = abi.encodePacked(abi.encode(n, d, address(0), uint256(0), uint256(0)), agreed);
        return _signed(diamond, owner, pk, T.KIND_LOAN_CHANGE, terms);
    }

    /// @notice #4534 step 3b — the owner's `ReserveRefill` commitment, signed,
    ///         for `borrowingId`'s collateral reserve: `rule` is trigger,
    ///         target, floor, most per refill, most per window, end date.
    function signedRefillRule(
        address diamond,
        address owner,
        uint256 pk,
        address asset,
        uint256 borrowingId,
        uint256[6] memory rule
    ) internal returns (T.VaultProof memory proof) {
        (uint256 n, uint256 d) = (uint256(keccak256(abi.encode(owner, borrowingId, rule, gasleft()))), block.timestamp + 1 days);
        return _signed(
            diamond,
            owner,
            pk,
            T.KIND_RESERVE_REFILL,
            abi.encode(
                n, d, uint256(0), uint256(0), uint256(0), borrowingId, asset, rule[0], rule[1], rule[2], rule[3], rule[4], rule[5]
            )
        );
    }

    function _signed(address diamond, address owner, uint256 pk, uint8 kind, bytes memory terms)
        private
        returns (T.VaultProof memory proof)
    {
        address vault = VaultFactoryFacet(diamond).getOrCreateUserVault(owner);
        (uint256 n, uint256 d,,,) = T.header(terms);
        (uint8 v, bytes32 r, bytes32 s_) = vm.sign(pk, OfferPostCommit.digest(vault, T.structHash(kind, terms)));
        proof = T.VaultProof({proof: T.PROOF_SIG, nonce: n, deadline: d, sig: abi.encodePacked(r, s_, v)});
    }

    /// @dev Leave the next call pranked as the owner the test is pranking now
    ///      (a one-call prank stays as it is; a standing one is paused for
    ///      the call and resumed by the caller), or as the test itself.
    function _asOwner() private returns (bool recurrent, address owner, address origin) {
        (VmSafe.CallerMode mode, address sender, address org) = vm.readCallers();
        if (mode == VmSafe.CallerMode.Prank) return (false, sender, org);
        if (mode == VmSafe.CallerMode.RecurrentPrank) {
            vm.stopPrank();
            vm.prank(sender, org);
            return (true, sender, org);
        }
        vm.prank(address(this));
        return (false, address(this), org);
    }
}
