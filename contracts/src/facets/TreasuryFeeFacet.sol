// src/facets/TreasuryFeeFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibOutflowLimiter} from "../libraries/LibOutflowLimiter.sol";
import {OutflowReason} from "../vault/VaultOutflowTypes.sol";
import {LibVaultOutflow} from "../libraries/LibVaultOutflow.sol";
import {LibTreasury} from "../libraries/LibTreasury.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {ITreasuryFeeHost} from "../interfaces/ITreasuryFeeHost.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title TreasuryFeeFacet
 * @author Vaipakam Developer Team
 * @notice The one host of the fee legs into the treasury: a fee drawn from a
 *         payer's wallet, a fee drawn from a user's vault, and a treasury share
 *         the Diamond already holds. Each moves the fee, measures what the
 *         treasury received, and records the accrual (#2440, #1281-011).
 * @dev Part of the Diamond Standard (EIP-2535).
 *
 *      THE RULE (see {LibDelivery}): the protocol books only what arrived.
 *      - From a WALLET the fee is refused by name
 *        ({IVaipakamErrors.TokenDeliveryShort}) unless the treasury received
 *        all of it. The payer is outside the protocol and the protocol does
 *        not support tokens that deliver less than they send, so such a token
 *        is stopped at the door.
 *      - From a VAULT the treasury accrues what reached it and the leg never
 *        refuses. The vault gives up the full amount (its tracked balance
 *        falls by exactly that); no party is booked as paid by this leg, so
 *        the treasury, the protocol's own account, bears a token's transfer
 *        charge, and a close-out is never stopped over it. This is how a fee
 *        switched on mid-loan by an upgradeable token is absorbed.
 *      - From the DIAMOND (a treasury share of proceeds a settlement swapped
 *        or pulled in) the same holds: the treasury accrues what reached it,
 *        and the leg never refuses a short delivery. Before #2440 round 3
 *        twelve settlement sites pushed this share by hand and accrued the
 *        requested figure; they all go through here now. Where the Diamond
 *        IS the treasury (#2623) the share is already where the treasury
 *        keeps it, so nothing moves and the whole share accrues: a
 *        self-transfer would only hand a charging token its fee out of the
 *        Diamond's pooled balance.
 *      - In every case the move is refused when it cost its sender (the
 *        payer aside) more than it sent, since the excess would come out of
 *        tokens held for someone else ({IVaipakamErrors.TokenOverDebit}).
 *
 *      WHY A FACET OF ITS OWN: before #2440 each settlement facet inlined the
 *      transfer and the accrual (the accrual carries the oracle pricing of
 *      the fee-event log). Measuring the transfer pushed PrecloseFacet, which
 *      charges fees at three sites, over the EIP-170 limit. Hosting both legs
 *      here leaves each caller one self-call, the same shape as
 *      {SwapAttemptFacet} (#2472) and {OfferAcceptFeeFacet} (#1835).
 *
 *      WHO CALLS IT: `TreasuryParkFacet`, for every treasury share a
 *      settlement or an extension owes (`LibFacet.treasuryShareOrPark`), and
 *      `LibFacet.vaultFeeToTreasury` for the two fees that are never parked
 *      (OfferAcceptFeeFacet's opening fee, FlashLoanFacet's platform part).
 *      Each entry takes the loan the fee is taken on (0 where there is none),
 *      and hands it to the vault movement and the split's event.
 *      A Diamond that routes any of them must route this facet too, or every
 *      fee they charge reverts `FunctionDoesNotExist` at the self-call (a hard
 *      revert, never a silently skipped fee).
 *
 *      THE SPLIT (#3649 stage 3, #4226, `ShortfallReserveDesign.md` section
 *      8): each leg names what the fee is ({ITreasuryFeeHost.FeeBasis}), and
 *      the split of what ARRIVED runs here, once, by {LibFeeFloor}: an
 *      initiation remainder or an extension's fee at the treasury's part of
 *      the remainder, an interest share at its floor. No reserve is named yet, so both parts go to the treasury;
 *      the split is stated by {ITreasuryFeeHost.TreasuryFeeSplit} and the
 *      reserve's part counted per asset in
 *      `Storage.reservePartHeldByTreasury`, so the amount owed to a reserve
 *      when one is named is on record. A fee the treasury keeps whole
 *      (`FeeKind.Other`) is not split and emits nothing new.
 *
 *      TRUST MODEL: the `address(this)` gate is the whole of it. A wallet pull
 *      spends an allowance the payer granted the Diamond, and a vault leg
 *      moves a user's vault balance, so neither may be reachable from outside
 *      the Diamond. The treasury is read from the vault code (#3569), never
 *      taken from the caller. There is no reentrancy guard of its own: every caller already
 *      holds the Diamond guard and has checked pause, and a token re-entering
 *      these selectors fails the gate.
 */
contract TreasuryFeeFacet is ITreasuryFeeHost, IVaipakamErrors {
    /// @inheritdoc ITreasuryFeeHost
    function collectFeeFromPayer(address payer, address asset, uint256 amount, uint256 loanId, FeeBasis calldata basis)
        external
    {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        if (amount == 0) return;
        address treasury = LibTreasury.current();
        LibDelivery.pullExact(asset, payer, treasury, amount);
        LibFacet.recordTreasuryAccrual(asset, amount, treasury);
        _split(loanId, asset, amount, basis);
    }

    /// @inheritdoc ITreasuryFeeHost
    function collectFeeFromVault(address user, address asset, uint256 amount, uint256 loanId, FeeBasis calldata basis)
        external
        returns (uint256 accrued)
    {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        if (amount == 0) return 0;
        // #3205 part 2 / #3569 — the treasury class: the vault pays the
        // treasury its own code names, and the accrual is recorded there.
        address treasury;
        (accrued, treasury) = LibVaultOutflow.toTreasury(user, asset, amount, loanId, OutflowReason.FEE);
        LibFacet.recordTreasuryAccrual(asset, accrued, treasury);
        _split(loanId, asset, accrued, basis);
    }

    /// @inheritdoc ITreasuryFeeHost
    function collectFeeFromDiamond(address asset, uint256 amount, uint256 loanId, FeeBasis calldata basis)
        external
        returns (uint256 accrued)
    {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        if (amount == 0) return 0;
        address treasury = LibTreasury.current();
        // The Diamond as its own treasury already holds the share (#2623).
        if (treasury == address(this)) {
            accrued = amount;
        } else {
            accrued = LibDelivery.pushMeasured(asset, treasury, amount);
            LibOutflowLimiter.hookPlatformOutflow(asset, amount);
        }
        LibFacet.recordTreasuryAccrual(asset, accrued, treasury);
        _split(loanId, asset, accrued, basis);
    }

    /**
     * @notice The Diamond pays `amount` of its own holding of `token` to `to`:
     *         a caller's bonus, or the treasury's claim. The one host of
     *         `LibDelivery.pushOut`. What leaves the platform is counted in
     *         the room all vaults share (VLT-720); a protected wallet is
     *         credited in its vault instead, and its later withdrawal counts.
     */
    function pushFromDiamond(address token, address to, uint256 amount) external {
        if (msg.sender != address(this)) revert UnauthorizedCrossFacetCall();
        if (LibDelivery.pushOutHosted(token, to, amount)) LibOutflowLimiter.hookPlatformOutflow(token, amount);
    }

    /// @notice The reserve's part of the fees collected in `asset` that the
    ///         treasury holds because no reserve is named yet (#3649 stage 3).
    function getReservePartHeldByTreasury(address asset) external view returns (uint256) {
        return LibVaipakam.storageSlot().reservePartHeldByTreasury[asset];
    }

    /// @dev Split what arrived of a reserve-feeding fee ({LibFeeFloor}), count
    ///      the reserve's part the treasury now holds, and state both parts.
    ///      A fee the treasury keeps whole is not split.
    function _split(uint256 loanId, address asset, uint256 arrived, FeeBasis calldata basis) private {
        if (basis.kind == FeeKind.Other || arrived == 0) return;
        (uint256 treasuryPart, uint256 reservePart) = LibFeeFloor.split(basis, arrived);
        if (reservePart > 0) LibVaipakam.storageSlot().reservePartHeldByTreasury[asset] += reservePart;
        emit TreasuryFeeSplit(loanId, asset, basis.kind, treasuryPart, reservePart);
    }
}
