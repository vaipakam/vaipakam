// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ISwapAdapter} from "../interfaces/ISwapAdapter.sol";
import {VaultOutflowTypes} from "./VaultOutflowTypes.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";

/// @dev The vault read this code runs on itself, through its own entry.
interface IOutsideCallsVaultSelf {
    function vaultDiamond() external view returns (address);
}

/// @dev #3748 — the Diamond's continuation a lending vault calls between its
///      send and its closing check.
interface IFlashContinue {
    function flashContinue() external;
}

/**
 * @title  VaultOutsideCalls
 * @author Vaipakam Developer Team
 * @notice The bodies of the two vault steps that hand an outside contract
 *         this vault's money for one call and judge the step by its outcome:
 *         a swap out through an adapter (#3431) and a flash loan (#3748).
 *         Each measures the vault's own balances before and after, so a
 *         faulty or hostile adapter, receiver or caller gains nothing.
 *         Every vault delegatecalls this code through its `swapOut` and
 *         `flashOut` entries, which hold the Diamond gate, the destination
 *         rule and the vault's exclusion (no open grant, no swap, no flash
 *         while one runs); called directly it refuses.
 * @dev    Stateless and not upgradeable. Its address is fixed in the vault
 *         code like `VaultLedger`, so changing these rules is new vault code
 *         through the beacon's delay. It lives apart from the vault code for
 *         EIP-170 room. Each function has its vault entry's own signature,
 *         so the vault forwards its calldata unchanged. The errors and
 *         events are declared byte-identical on the vault code, where they
 *         are logged.
 */
contract VaultOutsideCalls {
    using SafeERC20 for IERC20;

    /// @dev This contract's own address, to refuse a direct call.
    address internal immutable SELF;

    /// @notice The body ran outside a vault's delegatecall.
    error NotDelegateCall();
    /// @notice The swap's inputs or its measured outcome were refused.
    error SwapOutcomeRefused();
    /// @notice The flash call's receiver, delivery or closing balance was
    ///         refused.
    error FlashOutcomeRefused();

    /// @notice #3431 — a swap out of this vault, as the vault measured it.
    event VaultSwapOut(
        address indexed assetIn,
        address indexed assetOut,
        address indexed to,
        address adapter,
        uint256 spent,
        uint256 received,
        uint256 ref
    );
    /// @notice #3748 — this vault lent `amount` of `asset` to `receiver` for
    ///         one transaction and ended it `gained` richer.
    event VaultFlashOut(address indexed asset, address indexed receiver, uint256 amount, uint256 fee, uint256 gained);

    constructor() {
        SELF = address(this);
    }

    /**
     * @notice #3431 — sell at most `w.maxIn` of one ERC-20 through an adapter
     *         on the fixed swap interface, in one call, judged by its result.
     * @dev    Refuses an adapter that is not a contract, this vault, the
     *         Diamond or either asset. Measures this vault's input balance and
     *         the recipient's output balance around the call, so the adapter
     *         can take no more than `maxIn` and must deliver at least
     *         `minOut`; the allowance is opened and closed inside the call.
     *         The recipient was checked by the vault entry.
     * @return spent    What the adapter took of `assetIn`.
     * @return received What the recipient's `assetOut` balance rose by.
     */
    function swapOut(VaultOutflowTypes.SwapOut calldata w) external returns (uint256 spent, uint256 received) {
        if (address(this) == SELF) revert NotDelegateCall();
        address adapter = w.adapter;
        if (
            w.maxIn == 0 || w.assetIn == w.assetOut || adapter.code.length == 0 || adapter == address(this)
                || adapter == IOutsideCallsVaultSelf(address(this)).vaultDiamond() || adapter == w.assetIn
                || adapter == w.assetOut
        ) revert SwapOutcomeRefused();
        address to = w.to;
        IERC20 tokenIn = IERC20(w.assetIn);
        uint256 inBefore = tokenIn.balanceOf(address(this));
        uint256 outBefore = IERC20(w.assetOut).balanceOf(to);
        tokenIn.forceApprove(adapter, w.maxIn);
        ISwapAdapter(adapter).execute(w.assetIn, w.assetOut, w.maxIn, w.minOut, to, w.adapterData);
        tokenIn.forceApprove(adapter, 0);
        uint256 inAfter = tokenIn.balanceOf(address(this));
        uint256 outAfter = IERC20(w.assetOut).balanceOf(to);
        if (inAfter > inBefore || outAfter < outBefore) revert SwapOutcomeRefused();
        spent = inBefore - inAfter;
        received = outAfter - outBefore;
        if (spent == 0 || spent > w.maxIn || received < w.minOut) revert SwapOutcomeRefused();
        emit VaultSwapOut(w.assetIn, w.assetOut, to, adapter, spent, received, w.ref);
    }

    /**
     * @notice #3748 — lend `amount` of `asset` to `receiver`, run the
     *         Diamond's `flashContinue()`, then require this vault to hold at
     *         least its opening balance plus `fee`. A `fee` of zero (#4150)
     *         still requires the whole amount back: the vault ends holding at
     *         least what it held.
     * @dev    The receiver must be a contract and not this vault, the Diamond
     *         or the asset, and must see its balance rise by the whole
     *         `amount` (a token that takes a fee on transfer fails here). The
     *         continuation is always this vault's own Diamond, never an
     *         address a caller supplies.
     * @return gained What this vault's balance rose by over the call (at
     *         least `fee`; zero on a free draw repaid exactly).
     */
    function flashOut(address asset, uint256 amount, uint256 fee, address receiver)
        external
        returns (uint256 gained)
    {
        if (address(this) == SELF) revert NotDelegateCall();
        address diamond = IOutsideCallsVaultSelf(address(this)).vaultDiamond();
        if (
            amount == 0 || receiver.code.length == 0 || receiver == address(this) || receiver == diamond
                || receiver == asset
        ) revert FlashOutcomeRefused();
        IERC20 token = IERC20(asset);
        uint256 before = token.balanceOf(address(this));
        // The one measured push (#2440): it refuses a move that cost this
        // vault more than `amount`, and the receiver must see the whole
        // `amount` arrive (a token that takes a fee on transfer fails here).
        // It reads no Diamond storage, so it is safe in the vault's context.
        if (LibDelivery.pushMeasured(asset, receiver, amount) < amount) revert FlashOutcomeRefused();
        IFlashContinue(diamond).flashContinue();
        uint256 afterBal = token.balanceOf(address(this));
        if (afterBal < before + fee) revert FlashOutcomeRefused();
        gained = afterBal - before;
        emit VaultFlashOut(asset, receiver, amount, fee, gained);
    }
}
