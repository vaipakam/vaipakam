// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @dev The vault read this code runs on itself, through its own entry.
interface IFlashVaultSelf {
    function vaultDiamond() external view returns (address);
}

/// @dev #3748 — the Diamond's continuation a lending vault calls between its
///      send and its closing check.
interface IFlashContinue {
    function flashContinue() external;
}

/**
 * @title  VaultFlash
 * @author Vaipakam Developer Team
 * @notice #3748 — the body of a vault's flash loan: lend one ERC-20 for the
 *         rest of one call and end it holding at least what the vault held
 *         plus the fee, or revert. Every vault delegatecalls this code
 *         through its `flashOut` entry, which holds the Diamond gate and the
 *         vault's own exclusion (no open grant, no swap, no second flash);
 *         called directly it refuses. Its address is fixed in the vault code
 *         like `VaultLedger`, so changing this rule is new vault code
 *         through the beacon's delay. It lives apart from the vault code
 *         only for EIP-170 room.
 * @dev    Stateless and not upgradeable. The vault measures its own balance
 *         before and after, so a faulty or hostile caller gains nothing. Its
 *         one function has the vault entry's own signature, so the vault
 *         forwards its calldata unchanged.
 */
contract VaultFlash {
    using SafeERC20 for IERC20;

    /// @dev This contract's own address, to refuse a direct call.
    address internal immutable SELF;

    /// @notice The body ran outside a vault's delegatecall.
    error NotDelegateCall();
    /// @notice The flash call's receiver, delivery or closing balance was
    ///         refused. Declared byte-identical on the vault code.
    error FlashOutcomeRefused();

    /// @notice This vault lent `amount` of `asset` to `receiver` for one
    ///         transaction and ended it `gained` richer. Declared
    ///         byte-identical on the vault code, which is where it is logged.
    event VaultFlashOut(address indexed asset, address indexed receiver, uint256 amount, uint256 fee, uint256 gained);

    constructor() {
        SELF = address(this);
    }

    /**
     * @notice Lend `amount` of `asset` to `receiver`, run the Diamond's
     *         `flashContinue()`, then require this vault to hold at least
     *         its opening balance plus `fee`.
     * @dev    The receiver must be a contract and not this vault, the
     *         Diamond or the asset, and must see its balance rise by the
     *         whole `amount` (a token that takes a fee on transfer fails
     *         here). The continuation is always this vault's own Diamond,
     *         never an address a caller supplies.
     * @return gained What this vault's balance rose by over the call (at
     *         least `fee`).
     */
    function flashOut(address asset, uint256 amount, uint256 fee, address receiver)
        external
        returns (uint256 gained)
    {
        if (address(this) == SELF) revert NotDelegateCall();
        address diamond = IFlashVaultSelf(address(this)).vaultDiamond();
        if (
            amount == 0 || fee == 0 || receiver.code.length == 0 || receiver == address(this) || receiver == diamond
                || receiver == asset
        ) revert FlashOutcomeRefused();
        IERC20 token = IERC20(asset);
        uint256 before = token.balanceOf(address(this));
        uint256 receiverBefore = token.balanceOf(receiver);
        token.safeTransfer(receiver, amount);
        if (token.balanceOf(receiver) < receiverBefore + amount) revert FlashOutcomeRefused();
        IFlashContinue(diamond).flashContinue();
        uint256 afterBal = token.balanceOf(address(this));
        if (afterBal < before + fee) revert FlashOutcomeRefused();
        gained = afterBal - before;
        emit VaultFlashOut(asset, receiver, amount, fee, gained);
    }
}
