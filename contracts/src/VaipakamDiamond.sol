// src/VaipakamDiamond.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {IDiamondCut} from "@diamond-3/interfaces/IDiamondCut.sol";
 // For ownership
import {LibDiamond} from "@diamond-3/libraries/LibDiamond.sol";
import {LibPausable} from "./libraries/LibPausable.sol";
import {LibFillLock} from "./libraries/LibFillLock.sol";
import {LibNativeIn} from "./libraries/LibNativeIn.sol";
import {IPostInteraction} from "@1inch/limit-order-protocol/contracts/interfaces/IPostInteraction.sol";

/// @dev The one entry a flash loan admits from outside while it is open (#3748, FlashLoanFacet).
interface IFlashContinueEntry {
    function flashContinue() external;
}

/**
 * @title VaipakamDiamond
 * @author Vaipakam Developer Team
 * @notice This is the central proxy contract for the Vaipakam platform using the Diamond Standard (EIP-2535).
 * @dev Acts as the entry point for all calls, delegating to facets based on function selectors.
 *      Supports modular upgrades via diamondCut.
 *      Constructor initializes ownership and adds the DiamondCutFacet.
 *      Fallback handles delegation to facets; reverts if function not found. It first enforces the
 *      fill-state lock (#1566 slice 3, {LibFillLock}): mid-fill, only self-calls and the LOP
 *      post-hook get through.
 *      Receive allows ETH reception.
 *      No additional storage or logic; all in libraries/facets.
 *      Custom errors via LibDiamond.
 *      Deploy with owner (deployer/multi-sig) and DiamondCutFacet address.
 */
contract VaipakamDiamond {
    error FunctionDoesNotExist();
    /// @notice #3970 (PLT-100) — a plain transfer of the network's coin that no step asked for:
    ///         `from` sent `amount`, and nothing was taken.
    error NativeCoinRefused(address from, uint256 amount);
    /// @notice The constructor was given no owner: nobody could ever add a
    ///         facet or open the platform.
    error ZeroOwner();
    /// @notice The cut facet has no code: every cut would succeed and do
    ///         nothing.
    error CutFacetHasNoCode(address facet);

    /**
     * @notice Constructs the VaipakamDiamond proxy.
     * @dev Sets the contract owner and installs the DiamondCutFacet the way every other facet is
     *      installed later, so the loupe lists it and the DiamondCut event names it.
     *      Requires the DiamondCutFacet to be pre-deployed.
     *
     *      `diamondCut` is listed like every other facet's functions. The cut function itself
     *      refuses to move or drop its own route ({DiamondCutFacet.CutRouteChanged}): whatever a
     *      later cut gets wrong, the way to repair it stays. A repaired cut function can still be
     *      added under a new name.
     * @param contractOwner The initial owner address (e.g., deployer or multi-sig).
     * @param diamondCutFacet The address of the deployed DiamondCutFacet.
     */

    constructor(address contractOwner, address diamondCutFacet) {
        if (contractOwner == address(0)) revert ZeroOwner();
        if (diamondCutFacet.code.length == 0) revert CutFacetHasNoCode(diamondCutFacet);
        LibDiamond.setContractOwner(contractOwner);

        bytes4[] memory selectors = new bytes4[](1);
        selectors[0] = IDiamondCut.diamondCut.selector;
        IDiamondCut.FacetCut[] memory cut = new IDiamondCut.FacetCut[](1);
        cut[0] = IDiamondCut.FacetCut({
            facetAddress: diamondCutFacet,
            action: IDiamondCut.FacetCutAction.Add,
            functionSelectors: selectors
        });
        LibDiamond.diamondCut(cut, address(0), "");

        // Born paused. The half-cut window between `diamondCut 1/2` and
        // `diamondCut 2/2` leaves half-2 selectors unmapped — today
        // calls to those selectors clean-revert via {FunctionDoesNotExist},
        // but a future fallback that swallowed revert reasons would
        // turn that into a foot-gun. Defence in depth: protocol stays
        // frozen through the whole deploy. The deploy itself never
        // unpauses (#945): the first unpause is the launch step
        // (`Launch.s.sol`), after every launch requirement has been read
        // off the chain, and on production it is a Timelock operation.
        // This pause is the Diamond's birth pause epoch (one transition),
        // which the launch step reads as "never unpaused".
        LibPausable.pause();
    }

    /**
     * @dev Fallback function to delegate calls to the appropriate facet.
     *      Looks up the facet for msg.sig and delegates if found.
     *      Reverts if no facet supports the selector.
     */
    fallback() external payable {
        // #1566 slice 3 -- the fill-state lock ({LibFillLock}). While a 1inch fill of a Vaipakam order
        // is between its pre-hook and its post-hook, only the Diamond's own self-calls and that
        // post-hook may enter. Every other entry -- mutators, views, multicall, whatever the selector
        // -- is refused here, before the selector lookup, so no facet has to remember to check
        // (owner decision O5 = (i), 2026-10-07). Cost: one TLOAD on every call.
        //
        // #3748 -- the flash-loan entry lock shares the slot, holding {LibFillLock.FLASH}. While a
        // flash loan is open only self-calls and `flashContinue` (which accepts only the vault the
        // plan expects next) may enter: no view, no settlement callback, no limit-order hook. The two
        // locks exclude each other because each is opened only through {LibFillLock.acquire}.
        bytes32 fillLock = LibFillLock.heldBy();
        if (fillLock != bytes32(0) && msg.sender != address(this)) {
            if (fillLock == LibFillLock.FLASH) {
                if (msg.sig != IFlashContinueEntry.flashContinue.selector) {
                    revert LibFillLock.FlashLoanInProgress();
                }
            } else if (msg.sig != IPostInteraction.postInteraction.selector) {
                revert LibFillLock.FillInProgress(fillLock);
            }
        }
        LibDiamond.DiamondStorage storage ds = LibDiamond.diamondStorage();
        address facet = ds.selectorToFacetAndPosition[msg.sig].facetAddress;
        if (facet == address(0)) {
            revert FunctionDoesNotExist();
        }
        assembly {
            calldatacopy(0, 0, calldatasize())
            let result := delegatecall(gas(), facet, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            switch result
            case 0 {
                revert(0, returndatasize())
            }
            default {
                return(0, returndatasize())
            }
        }
    }

    /**
     * @notice A plain transfer of the network's coin (no calldata). Refused unless a step is
     *         expecting coin from this sender now (#3970, PLT-100; `LibNativeIn`). A payable
     *         entry takes coin with its call through the fallback, and is not affected.
     *         One rule whatever the amount, zero included.
     * @dev    The balance can still rise by force (a `selfdestruct`, a block reward), which no
     *         contract can refuse. No accounting reads the raw balance: the one read, the tier
     *         push's fee cost, compares its own call's before and after and saturates at zero.
     */
    receive() external payable {
        if (msg.sender != LibNativeIn.expected()) {
            revert NativeCoinRefused(msg.sender, msg.value);
        }
    }
}
