// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {VaultDepositoryFacet} from "../../src/facets/VaultDepositoryFacet.sol";
import {ClaimFacet} from "../../src/facets/ClaimFacet.sol";
import {OfferCancelFacet} from "../../src/facets/OfferCancelFacet.sol";
import {LendingBalanceFacet} from "../../src/facets/LendingBalanceFacet.sol";
import {LegalFacet} from "../../src/facets/LegalFacet.sol";

/**
 * @title NetworkWindDown
 * @notice What the daily launch check reads about a network's wind-down
 *         (#3858 part 2; design: docs/DesignsAndPlans/NetworkWindDownDesign.md).
 *
 * @dev A network is Open, Closing or Closed (design section 3), and each fact
 *      has one source (section 9):
 *        - Closing is the chain's fact: the closing switch. Nothing off-chain
 *          records it.
 *        - Closed is recorded in the network's `addresses.json` as
 *          `"networkState": "closed"`, in a reviewed commit made after the
 *          Closed test passes on the chain, and the bundle carries it. An
 *          absent key, or `"open"`, is an open record. Any other value is
 *          refused.
 *      The check never decides a state by itself; it compares the record with
 *      the chain, and a closed record the chain contradicts fails by name.
 *
 *      The closing switch is `LegalFacet.getNetworkClosing` (#3864). A
 *      Diamond that does not route it (one deployed before the switch) reads
 *      `NotRouted`: it cannot be closing, so an open record agrees with it and
 *      a closed record never does. A routed switch whose read fails is
 *      `Unknown`, which is never a pass.
 */
library NetworkWindDown {
    address private constant VM_ADDR = address(uint160(uint256(keccak256("hevm cheat code"))));
    Vm private constant CHEATS = Vm(VM_ADDR);

    /// @notice The state the deployment record carries.
    enum Recorded {
        Open,
        Closed
    }

    /// @notice What the chain says about the closing switch.
    enum Switch {
        NotRouted,
        Unknown,
        Off,
        On
    }

    /// @notice What the check reports for a network with the switch on: how
    ///         much is still open, and the earliest day it can be Closed.
    struct Facts {
        bool loansRead;
        uint256 loans; // Active or in the fallback state
        bool offersRead;
        uint256 offers; // still on the book (they do not block Closed)
        uint256 earliestClosed; // latest grace end among the dated loans; 0 when none
        uint256 undated; // open loans with no readable grace end (the fallback state has no dated end)
    }

    /// @notice The page size for reading the open loans.
    uint256 internal constant PAGE = 200;

    /// @notice The record's state. Reverts on a value outside the closed set.
    function recorded(string memory json) internal view returns (Recorded) {
        if (!CHEATS.keyExistsJson(json, ".networkState")) return Recorded.Open;
        string memory v = CHEATS.parseJsonString(json, ".networkState");
        if (_eq(v, "open")) return Recorded.Open;
        if (_eq(v, "closed")) return Recorded.Closed;
        revert(string.concat("NetworkWindDown: addresses.json networkState '", v, "' is neither open nor closed"));
    }

    /// @notice The closing switch on `diamond`, with the reason behind an
    ///         answer that is not On or Off.
    function closingSwitch(address diamond) internal view returns (Switch s, string memory why) {
        bytes4 sel = LegalFacet.getNetworkClosing.selector;
        (bool ok, bytes memory ret) = diamond.staticcall(abi.encodeWithSignature("facetAddress(bytes4)", sel));
        if (!ok || ret.length != 32) return (Switch.Unknown, "the Diamond's loupe (facetAddress) cannot be read");
        if (abi.decode(ret, (address)) == address(0)) {
            return (Switch.NotRouted, "the Diamond does not route the closing switch (deployed before #3864)");
        }
        (ok, ret) = diamond.staticcall(abi.encodeWithSelector(sel));
        if (!ok || ret.length != 64) return (Switch.Unknown, "the closing switch (getNetworkClosing) cannot be read");
        (bool closing,) = abi.decode(ret, (bool, uint64));
        return (closing ? Switch.On : Switch.Off, "");
    }

    /// @notice Open loans and offers, and the earliest Closed day (design
    ///         section 5): the latest grace end among the open loans, read
    ///         through the loan clock. It is an earliest day, never a promise.
    function facts(address diamond) internal view returns (Facts memory f) {
        (bool ok, bytes memory ret) = diamond.staticcall(abi.encodeWithSignature("getActiveLoansCount()"));
        if (ok && ret.length == 32) {
            f.loansRead = true;
            f.loans = abi.decode(ret, (uint256));
        }
        (ok, ret) = diamond.staticcall(abi.encodeWithSignature("getActiveOffersCount()"));
        if (ok && ret.length == 32) {
            f.offersRead = true;
            f.offers = abi.decode(ret, (uint256));
        }
        if (!f.loansRead) return f;
        uint256 seen;
        for (uint256 offset; offset < f.loans; offset += PAGE) {
            (ok, ret) =
                diamond.staticcall(abi.encodeWithSignature("getActiveLoansPaginated(uint256,uint256)", offset, PAGE));
            if (!ok) break;
            uint256[] memory ids = abi.decode(ret, (uint256[]));
            if (ids.length == 0) break;
            for (uint256 i; i < ids.length; ++i) {
                ++seen;
                (bool got, bytes memory d) =
                    diamond.staticcall(abi.encodeWithSignature("getLoanDeadlines(uint256)", ids[i]));
                if (!got || d.length != 128) {
                    ++f.undated;
                    continue;
                }
                (,,, uint256 graceEnd) = abi.decode(d, (uint256, uint256, uint256, uint256));
                if (graceEnd > f.earliestClosed) f.earliestClosed = graceEnd;
            }
        }
        // A loan the list did not return (a page that failed, or the list
        // moving between pages) has no date either.
        if (seen < f.loans) f.undated += f.loans - seen;
    }

    /// @notice The exit paths that must stay routed with no end date (design
    ///         section 7): withdrawing, claiming, cancelling an offer and
    ///         taking money out of a lending balance (#3811). Returns the ones the
    ///         Diamond does not route.
    function unroutedExits(address diamond) internal view returns (string[] memory missing) {
        // Selectors are taken from the facets themselves, so a signature
        // change fails the build here instead of reading as "not routed".
        bytes4[5] memory sels = [
            VaultDepositoryFacet.withdrawFromVault.selector,
            ClaimFacet.claimAsLender.selector,
            ClaimFacet.claimAsBorrower.selector,
            OfferCancelFacet.cancelOffer.selector,
            LendingBalanceFacet.withdrawLendingBalance.selector
        ];
        string[5] memory names =
            ["withdrawFromVault", "claimAsLender", "claimAsBorrower", "cancelOffer", "withdrawLendingBalance"];
        string[] memory buf = new string[](sels.length);
        uint256 n;
        for (uint256 i; i < sels.length; ++i) {
            (bool ok, bytes memory ret) = diamond.staticcall(abi.encodeWithSignature("facetAddress(bytes4)", sels[i]));
            if (!ok || ret.length != 32 || abi.decode(ret, (address)) == address(0)) buf[n++] = names[i];
        }
        missing = new string[](n);
        for (uint256 i; i < n; ++i) {
            missing[i] = buf[i];
        }
    }

    /// @notice A UTC timestamp as `YYYY-MM-DD` (civil-from-days, H. Hinnant).
    function isoDay(uint256 ts) internal pure returns (string memory) {
        int256 z = int256(ts / 1 days) + 719_468;
        int256 era = z / 146_097;
        int256 doe = z - era * 146_097;
        int256 yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
        int256 doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        int256 mp = (5 * doy + 2) / 153;
        int256 d = doy - (153 * mp + 2) / 5 + 1;
        int256 m = mp < 10 ? mp + 3 : mp - 9;
        int256 y = yoe + era * 400 + (m <= 2 ? int256(1) : int256(0));
        return string.concat(CHEATS.toString(uint256(y)), "-", _two(uint256(m)), "-", _two(uint256(d)));
    }

    function _two(uint256 v) private pure returns (string memory) {
        return v < 10 ? string.concat("0", CHEATS.toString(v)) : CHEATS.toString(v);
    }

    function _eq(string memory a, string memory b) private pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }
}
