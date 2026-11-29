// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaultLedgerStorage as L} from "./LibVaultLedgerStorage.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @dev The vault reads it runs on itself, through its own entries.
interface ILedgerVaultSelf {
    function vaultDiamond() external view returns (address);
}

/**
 * @title  VaultLedger
 * @author Vaipakam Developer Team
 * @notice #3379 Stage B3 — the one writer of a vault's balance record
 *         (`LibVaultLedgerStorage`). Every vault delegatecalls this code
 *         through its `ledger` entry, so it writes the calling vault's own
 *         storage; called directly it refuses. Its address is fixed in the
 *         vault code, like `VaultProtection`, so changing these rules is new
 *         vault code through the beacon's delay.
 * @dev    Stateless and not upgradeable. In this first part of B3 every write
 *         comes from the vault's Diamond, which books what it moves in and
 *         out exactly as it booked its own copies before. Later parts move
 *         the bookings into the vault's own steps (its pulls, its outflows,
 *         its receipts), and the liens onto owner-authorized commitments.
 */
contract VaultLedger {
    /// @notice The four figures of the record a write may move.
    uint8 internal constant TRACKED = 0;
    uint8 internal constant LIENED = 1;
    uint8 internal constant HELD = 2;

    /// @dev This contract's own address, to refuse a direct call.
    address internal immutable SELF;

    /// @notice A write reached this code outside a vault's delegatecall.
    error NotDelegateCall();
    /// @notice A write not made by the vault's Diamond.
    error LedgerNotDiamond(address caller);
    /// @notice A figure other than tracked, liened or held.
    error LedgerFigureUnknown(uint8 figure);
    /// @notice A decrease larger than the figure: the bookings upstream have
    ///         drifted, so the write refuses loudly instead of saturating.
    /// @notice An outflow to the owner asked for more than this vault's own
    ///         balance record shows as free.
    error OutflowExceedsFree(address asset, uint256 tokenId, uint256 requested, uint256 free);
    error LedgerUnderflow(uint8 figure, address asset, uint256 tokenId, uint256 requested, uint256 available);

    constructor() {
        SELF = address(this);
    }

    /**
     * @notice Move one figure of this vault's record for one holding.
     * @param figure  0 tracked, 1 liened, 2 held.
     * @param asset   The token.
     * @param tokenId The token id (0 for an ERC-20).
     * @param amount  How much.
     * @param up      True to raise the figure, false to lower it.
     */
    function adjust(uint8 figure, address asset, uint256 tokenId, uint256 amount, bool up) external {
        if (address(this) == SELF) revert NotDelegateCall();
        if (msg.sender != ILedgerVaultSelf(address(this)).vaultDiamond()) revert LedgerNotDiamond(msg.sender);
        if (amount == 0) return;
        L.Layout storage l = L.layout();
        if (figure > HELD) revert LedgerFigureUnknown(figure);
        mapping(address => mapping(uint256 => uint256)) storage m =
            figure == TRACKED ? l.tracked : figure == LIENED ? l.liened : l.held;
        uint256 cur = m[asset][tokenId];
        if (up) {
            m[asset][tokenId] = cur + amount;
        } else {
            if (amount > cur) revert LedgerUnderflow(figure, asset, tokenId, amount, cur);
            m[asset][tokenId] = cur - amount;
        }
    }

    /**
     * @notice This vault's balance record for one holding: what the platform
     *         put in, what liens hold, and what is held for a position. Read
     *         through the vault's `ledger` entry (a static call is enough).
     */
    function figures(address asset, uint256 tokenId)
        external
        view
        returns (uint256 tracked, uint256 liened, uint256 held)
    {
        L.Layout storage l = L.layout();
        return (l.tracked[asset][tokenId], l.liened[asset][tokenId], l.held[asset][tokenId]);
    }

    /**
     * @notice Refuse an outflow to the owner beyond what this vault's own
     *         record shows as free: what the platform put in, less what liens
     *         hold and what is held for positions, and for an ERC-20 no more
     *         than the vault's token balance less those two.
     */
    function requireOwnerFree(bool erc20, address asset, uint256 tokenId, uint256 amount) external view {
        L.Layout storage l = L.layout();
        uint256 free = L.freeOf(l, asset, tokenId);
        if (erc20) {
            uint256 taken = l.liened[asset][tokenId] + l.held[asset][tokenId];
            uint256 bal = IERC20(asset).balanceOf(address(this));
            uint256 room = bal > taken ? bal - taken : 0;
            if (room < free) free = room;
        }
        if (amount > free) revert OutflowExceedsFree(asset, tokenId, amount, free);
    }
}
