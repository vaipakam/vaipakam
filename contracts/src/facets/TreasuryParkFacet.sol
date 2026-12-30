// src/facets/TreasuryParkFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibRevert} from "../libraries/LibRevert.sol";
import {LibEncumbrance} from "../libraries/LibEncumbrance.sol";
import {LibSanctionedLock} from "../libraries/LibSanctionedLock.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {LibLegAttempt} from "../libraries/LibLegAttempt.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {ITreasuryFeeHost} from "../interfaces/ITreasuryFeeHost.sol";
import {ITreasuryParkHost} from "../interfaces/ITreasuryParkHost.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";

/**
 * @title  TreasuryParkFacet
 * @author Vaipakam Developer Team
 * @notice The treasury's share of a settlement or an open-loan payment when
 *         the token refuses the move to the treasury (#3669, #3396): the share
 *         waits in its owner's vault, or in the lender's when the token
 *         refuses that one too, under a lien for the treasury, the step
 *         completes, and anyone moves it to the treasury once the token
 *         allows it. Split off `SettlementLegFacet` (#3268) so that facet
 *         keeps only the lender side's legs, whose proofs the vaults will
 *         check; the treasury's share is not part of a lien's end. Selectors,
 *         events and errors are unchanged.
 * @dev    The attempt rule is `SettlementLegFacet`'s own ({LibLegAttempt}).
 *         {treasuryShareOrPark} is `address(this)`-gated; every caller holds
 *         the Diamond guard. {releaseParkedTreasury} is permissionless: the
 *         destination is fixed.
 */
contract TreasuryParkFacet is ITreasuryParkHost, IVaipakamErrors, DiamondReentrancyGuard, DiamondPausable {
    /// @notice A treasury share the token refused was left in `owner`'s
    ///         vault under a lien for the treasury (`owner` is whose vault
    ///         holds it: the one it came from, or the loan's lender). `loanId`
    ///         is the loan it was taken on (0 where there is none) and `kind`
    ///         what the fee is.
    /// @custom:event-category state-change/treasury
    event TreasuryShareParked(
        address indexed owner,
        address indexed asset,
        uint256 indexed loanId,
        ITreasuryFeeHost.FeeKind kind,
        uint256 amount
    );
    /// @notice `owner`'s parked treasury shares in `asset` left for the
    ///         treasury; `accrued` is what reached it.
    /// @custom:event-category state-change/treasury
    event TreasuryShareReleased(address indexed owner, address indexed asset, uint256 amount, uint256 accrued);

    /// @notice Nothing is parked for the treasury from `owner` in `asset`.
    error NoParkedTreasuryShare(address owner, address asset);
    /// @notice `asset` refuses the treasury and both vaults the treasury's
    ///         share could wait in, so the step cannot settle.
    error TreasuryShareRefused(address asset, address firstVault, address secondVault);

    /// @notice Where a treasury share comes from: a payer's wallet (their
    ///         allowance to the Diamond), a user's vault, or proceeds the
    ///         Diamond holds from a settlement.
    uint8 internal constant FROM_WALLET = 0;
    uint8 internal constant FROM_VAULT = 1;

    /**
     * @notice Move a settlement's or payment's treasury share through
     *         `TreasuryFeeFacet`, or, when the token refuses the move to the
     *         treasury, leave it in a vault under a lien for the treasury.
     *         `source` names where the share is (0: `owner`'s wallet; 1:
     *         `owner`'s vault; 2: the Diamond, from proceeds of `owner`'s).
     *         It waits in `owner`'s own vault; when the token refuses that
     *         vault too, in the vault of `loanId`'s stored lender. When both
     *         are refused the step refuses, naming them. `basis` names the
     *         share for the treasury floor split (#3649 stage 3): applied as
     *         it arrives, or, when parked, fixed now as the share's floor so
     *         its release splits the same way.
     * @param  loanId  The loan the share was taken on, named by the movement,
     *                 the split and the parking; 0 only where there is none,
     *                 and then there is no second vault to wait in.
     * @return accrued What reached the treasury now (0 when parked).
     * @return parked  Whether the share was parked.
     */
    function treasuryShareOrPark(
        uint8 source,
        address owner,
        uint256 loanId,
        address asset,
        uint256 amount,
        ITreasuryFeeHost.FeeBasis calldata basis
    ) external returns (uint256 accrued, bool parked) {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        if (amount == 0) return (0, false);
        bytes memory call_ = source == FROM_WALLET
            ? abi.encodeCall(ITreasuryFeeHost.collectFeeFromPayer, (owner, asset, amount, loanId, basis))
            : source == FROM_VAULT
                ? abi.encodeCall(ITreasuryFeeHost.collectFeeFromVault, (owner, asset, amount, loanId, basis))
                : abi.encodeCall(ITreasuryFeeHost.collectFeeFromDiamond, (asset, amount, loanId, basis));
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // A share leaving `owner`'s vault is owed to the treasury already, and
        // the owner is only the paying side: the move is open to a listed
        // owner (#821), here for every caller. A caller that holds the same
        // exemption open around more than this leg finds it as it left it.
        address outer = s.consolidationMoveFromUser;
        if (source == FROM_VAULT) LibSanctionedLock.beginMoveOut(s, owner);
        (bool ok, bytes memory ret) = LibLegAttempt.attempt(call_);
        s.consolidationMoveFromUser = outer;
        if (ok) return (source == FROM_WALLET ? amount : abi.decode(ret, (uint256)), false);

        address heldBy = owner;
        uint256 held = amount;
        if (source == FROM_VAULT) {
            // The share is already in `owner`'s vault; it stays there, when
            // the vault's free balance covers it (the one classifier).
            LibLegAttempt.requireTokenRefusedInVault(owner, asset, amount, ret, TreasuryTransferFailed.selector);
        } else {
            if (!_stillAt(source, owner, asset, amount)) {
                LibRevert.bubbleOnFailureTyped(false, ret, TreasuryTransferFailed.selector);
            }
            (heldBy, held) = _parkInFirst(source, owner, loanId, asset, amount);
        }
        LibEncumbrance.encumberParkedLeg(heldBy, asset, held);
        s.parkedTreasury[heldBy][asset] += held;
        s.parkedTreasuryFloor[heldBy][asset] += LibFeeFloor.treasuryPartOf(basis, held);
        emit TreasuryShareParked(heldBy, asset, loanId, basis.kind, held);
        return (0, true);
    }

    /// @notice One attempt of a parking: `amount` from `payer`'s wallet or
    ///         from the Diamond into `vaultOwner`'s vault. Self-call only.
    /// @return credited What that vault received.
    function moveTreasuryShare(uint8 source, address payer, address vaultOwner, address asset, uint256 amount)
        external
        returns (uint256 credited)
    {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (source != FROM_WALLET) return LibSanctionedLock.depositLocked(s, vaultOwner, 0, asset, amount);
        // A payment from a wallet is refused unless it all arrived.
        LibSanctionedLock.depositLockedFrom(s, payer, vaultOwner, 0, asset, amount);
        return amount;
    }

    /// @dev Whether the whole share is still where it started and can be
    ///      moved from there, so a failed attempt was the token's refusal.
    function _stillAt(uint8 source, address owner, address asset, uint256 amount) private view returns (bool) {
        if (source != FROM_WALLET) return IERC20(asset).balanceOf(address(this)) >= amount;
        return IERC20(asset).balanceOf(owner) >= amount
            && IERC20(asset).allowance(owner, address(this)) >= amount;
    }

    /// @dev The first of `owner`'s vault and `loanId`'s stored lender's that
    ///      the token lets the share into.
    function _parkInFirst(uint8 source, address owner, uint256 loanId, address asset, uint256 amount)
        private
        returns (address heldBy, uint256 held)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        address second = loanId == 0 ? address(0) : s.loans[loanId].lender;
        heldBy = owner;
        (bool ok, bytes memory ret) = _tryPark(source, owner, owner, asset, amount);
        if (!ok && second != address(0) && second != owner) {
            heldBy = second;
            (ok, ret) = _tryPark(source, owner, second, asset, amount);
            if (!ok) {
                revert TreasuryShareRefused(asset, s.userVaipakamVaults[owner], s.userVaipakamVaults[second]);
            }
        }
        if (!ok) LibRevert.bubbleOnFailureTyped(false, ret, TreasuryTransferFailed.selector);
        held = abi.decode(ret, (uint256));
    }

    /// @dev A refusal is the token's own only while the whole share is still
    ///      where it started; anything else surfaces.
    function _tryPark(uint8 source, address payer, address vaultOwner, address asset, uint256 amount)
        private
        returns (bool ok, bytes memory ret)
    {
        (ok, ret) = LibLegAttempt.attempt(
            abi.encodeCall(this.moveTreasuryShare, (source, payer, vaultOwner, asset, amount))
        );
        if (!ok) LibLegAttempt.requireRefused(_stillAt(source, payer, asset, amount), ret);
    }

    /**
     * @notice Move every treasury share parked in `owner`'s vault in `asset`
     *         to the treasury the vault code names, and accrue what arrived.
     *         Permissionless: the destination is fixed, and the call only
     *         completes a payment the protocol already owes. Reverts with the
     *         token's own error while it still refuses, leaving the row.
     */
    function releaseParkedTreasury(address owner, address asset)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 accrued)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        uint256 amount = s.parkedTreasury[owner][asset];
        if (amount == 0) revert NoParkedTreasuryShare(owner, asset);
        uint256 floor = s.parkedTreasuryFloor[owner][asset];
        delete s.parkedTreasury[owner][asset];
        delete s.parkedTreasuryFloor[owner][asset];
        LibEncumbrance.releaseParkedLeg(owner, asset, amount);
        LibSanctionedLock.beginMoveOut(s, owner);
        // A share the treasury keeps whole parked a floor equal to itself;
        // only a reserve-feeding share leaves a part above its floor. The row
        // may hold shares of several loans, each named when it was parked, so
        // the release names none.
        ITreasuryFeeHost.FeeBasis memory basis = floor >= amount ? LibFeeFloor.other() : LibFeeFloor.released(floor);
        accrued = abi.decode(
            LibFacet.crossFacetCallReturn(
                abi.encodeCall(ITreasuryFeeHost.collectFeeFromVault, (owner, asset, amount, 0, basis)),
                TreasuryTransferFailed.selector
            ),
            (uint256)
        );
        LibSanctionedLock.endMoveOut(s);
        emit TreasuryShareReleased(owner, asset, amount, accrued);
    }

    /// @notice The treasury shares parked in `owner`'s vault in `asset`,
    ///         and the treasury's part of them (the floors fixed when they
    ///         were parked). The rest is the reserve's part (#3649 stage 3),
    ///         split when the shares are released.
    function getParkedTreasury(address owner, address asset)
        external
        view
        returns (uint256 amount, uint256 treasuryFloor)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return (s.parkedTreasury[owner][asset], s.parkedTreasuryFloor[owner][asset]);
    }
}
