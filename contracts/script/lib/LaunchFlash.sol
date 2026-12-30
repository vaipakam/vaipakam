// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {Vm} from "forge-std/Vm.sol";
import {FlashLoanFacet} from "../../src/facets/FlashLoanFacet.sol";
import {LibTerms} from "../../src/libraries/LibTerms.sol";
import {LibTiming} from "../../src/libraries/LibTiming.sol";
import {LibVaipakam} from "../../src/libraries/LibVaipakam.sol";
import {LibAccessControl} from "../../src/libraries/LibAccessControl.sol";

/// @dev The Diamond calls {LaunchFlash} makes.
interface ILaunchFlashDiamond {
    function getFlashLendingConfig()
        external
        view
        returns (bool enabled, uint16 minFeeBps, uint16 maxFeeBps, uint8 maxSources);
    function isFlashEligible(address asset) external view returns (bool);
    function flashLoan(address asset, uint256 amount, uint16 maxFeeBps, address[] calldata lenders, bytes calldata data)
        external
        returns (uint256);
    function setFlashConsent(address lendingAsset, bool on, uint16 feeBps, bool riskAndTermsConsent, uint64 validUntil)
        external;
    function pause() external;
    function setNetworkClosing(bool closing) external;
    function hasRole(bytes32 role, address account) external view returns (bool);
    function owner() external view returns (address);
    function getSanctionsOracle() external view returns (address);
    function getFlashPlatformShare() external view returns (uint16 setBps, uint256 inForceBps);
    function getFlashConsent(address lender, address lendingAsset)
        external
        view
        returns (bool on, uint16 feeBps, uint64 setAt, uint256 balance, uint16 platformShareBps);
    function getUserVaultAddress(address user) external view returns (address);
    function getTreasury() external view returns (address);
    function paused() external view returns (bool);
    function unpause() external;
}

/// @dev The token calls the treasury probe makes.
interface ILaunchFlashToken {
    function balanceOf(address who) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
}

/**
 * @dev The treasury probe's borrower, placed at {LaunchFlash.PROBE_BORROWER}
 *      by `vm.etch` on the script's local copy of the chain only. It
 *      approves the Diamond (its caller) for the amount plus the fee and
 *      returns the standard value; it never calls the Diamond.
 */
contract LaunchFlashBorrower {
    function onFlashLoan(address, address token, uint256 amount, uint256 fee, bytes calldata)
        external
        returns (bytes32)
    {
        ILaunchFlashToken(token).approve(msg.sender, amount + fee);
        return keccak256("ERC3156FlashBorrower.onFlashLoan");
    }
}

/// @dev The sanctions list read the Diamond makes.
interface ILaunchFlashSanctions {
    function isSanctioned(address who) external view returns (bool);
}

/**
 * @title LaunchFlash
 * @notice The launch check's flash lending reads (#3937, owner decision
 *         2026-12-02: flash lending on at mainnet with a zero fee): the fee
 *         bounds against the governed values, and five probes of the rules a
 *         flash loan must keep.
 * @dev    Every probe runs on the script's local copy of the chain, between a
 *         state snapshot and its restore: nothing is sent, and no probe sees
 *         another's changes. A probe whose set-up cannot be done (no eligible
 *         asset, no pauser, no sanctions list, the owner cannot close the
 *         network) is unknown, never a pass. The five:
 *           - unconsented: a loan naming a lender with no consent for the
 *             asset draws nothing (`FlashShort`);
 *           - consentOffPaused: a lender can turn consent off while the
 *             platform is paused;
 *           - sanctioned: a flagged caller is refused (`SanctionedAddress`);
 *           - closing: any caller is refused on a closing network
 *             (`NetworkClosing`);
 *           - treasuryUnchanged: a real flash loan of one unit from a lender
 *             who consented on the chain, repaid with its fee, leaves the
 *             treasury's and the Diamond's balance of the asset unchanged
 *             (the platform part is 0 at launch). Unknown when no consenting
 *             lender is ready to draw from.
 *         A borrowing probe on a paused Diamond (before the launch's first
 *         unpause) lifts the pause on the local copy first, through an
 *         UNPAUSER_ROLE holder among the candidates; with none it is
 *         unknown.
 */
library LaunchFlash {
    address private constant VM_ADDR = address(uint160(uint256(keccak256("hevm cheat code"))));
    Vm private constant CHEATS = Vm(VM_ADDR);

    /// @dev Fresh addresses no chain has used: the probe borrower (given
    ///      code, as a borrower must be a contract) and the probe lender.
    address internal constant PROBE_BORROWER = address(uint160(uint256(keccak256("vaipakam.launch.flash.borrower"))));
    address internal constant PROBE_LENDER = address(uint160(uint256(keccak256("vaipakam.launch.flash.lender"))));

    enum Outcome {
        Unknown,
        Holds,
        Differs
    }

    struct Result {
        string name;
        Outcome outcome;
        string detail;
    }

    // ── Fee bounds ──────────────────────────────────────────────────────

    /// @notice The live fee bounds against the expected ones and the ceiling.
    function feeBounds(address diamond, uint16 expMin, uint16 expMax, uint16 ceiling)
        internal
        view
        returns (Outcome, string memory)
    {
        (bool ok, bytes memory ret) =
            diamond.staticcall(abi.encodeCall(ILaunchFlashDiamond.getFlashLendingConfig, ()));
        if (!ok || ret.length != 128) return (Outcome.Unknown, "the flash lending settings are unreadable");
        (, uint16 lo, uint16 hi,) = abi.decode(ret, (bool, uint16, uint16, uint8));
        string memory seen = string.concat("fee bounds ", CHEATS.toString(lo), "-", CHEATS.toString(hi), " bps");
        if (hi > ceiling) return (Outcome.Differs, string.concat(seen, ", above the ceiling"));
        if (lo != expMin || hi != expMax) {
            return (
                Outcome.Differs,
                string.concat(seen, ", expected ", CHEATS.toString(expMin), "-", CHEATS.toString(expMax))
            );
        }
        return (Outcome.Holds, seen);
    }

    /// @notice The platform's part of the flash fee (#4150) against the
    ///         expected value: both the setting and the part in force must
    ///         equal it. Unknown where the getter is not routed or unreadable.
    function platformShare(address diamond, uint16 expected) internal view returns (Outcome, string memory) {
        (bool ok, bytes memory ret) =
            diamond.staticcall(abi.encodeCall(ILaunchFlashDiamond.getFlashPlatformShare, ()));
        if (!ok || ret.length != 64) return (Outcome.Unknown, "platform part not read");
        (uint16 setBps, uint256 inForce) = abi.decode(ret, (uint16, uint256));
        string memory seen = string.concat(
            "platform part ", CHEATS.toString(setBps), " bps (in force ", CHEATS.toString(inForce), ")"
        );
        if (setBps != expected || inForce != expected) {
            return (Outcome.Differs, string.concat(seen, ", expected ", CHEATS.toString(expected)));
        }
        return (Outcome.Holds, seen);
    }

    // ── Probes ──────────────────────────────────────────────────────────

    /// @notice The five probes. `asset` is a flash-eligible asset (zero when
    ///         none was found); `lender` a wallet whose flash consent on it
    ///         the chain records (zero when none); `candidates` the
    ///         addresses that may hold PAUSER_ROLE or UNPAUSER_ROLE.
    function probes(address diamond, address asset, address lender, address[] memory candidates)
        internal
        returns (Result[5] memory r)
    {
        r[0] = _unconsented(diamond, asset, candidates);
        r[1] = _consentOffPaused(diamond, asset, candidates);
        r[2] = _sanctioned(diamond, asset, candidates);
        r[3] = _closing(diamond, asset, candidates);
        r[4] = _treasuryUnchanged(diamond, asset, lender, candidates);
    }

    function _unconsented(address diamond, address asset, address[] memory candidates)
        private
        returns (Result memory r)
    {
        r.name = "unconsented";
        if (asset == address(0)) return _unknown(r, "no flash-eligible asset to probe");
        uint256 snap = CHEATS.snapshotState();
        if (!_open(diamond, candidates)) {
            CHEATS.revertToState(snap);
            return _unknown(r, "paused, and no known UNPAUSER_ROLE holder");
        }
        CHEATS.etch(PROBE_BORROWER, hex"00");
        bytes memory ret = _borrow(diamond, asset, PROBE_LENDER);
        CHEATS.revertToState(snap);
        return _expectRefusal(r, ret, FlashLoanFacet.FlashShort.selector, "FlashShort");
    }

    function _consentOffPaused(address diamond, address asset, address[] memory pauserCandidates)
        private
        returns (Result memory r)
    {
        r.name = "consentOffPaused";
        if (asset == address(0)) return _unknown(r, "no flash-eligible asset to probe");
        address pauser = _holder(diamond, LibAccessControl.PAUSER_ROLE, pauserCandidates);
        if (pauser == address(0)) return _unknown(r, "no known PAUSER_ROLE holder");
        uint256 snap = CHEATS.snapshotState();
        bool paused = _isPaused(diamond);
        if (!paused) {
            CHEATS.prank(pauser);
            (paused,) = diamond.call(abi.encodeCall(ILaunchFlashDiamond.pause, ()));
        }
        bool ok;
        bytes memory ret;
        if (paused) {
            CHEATS.prank(PROBE_LENDER);
            (ok, ret) = diamond.call(
                abi.encodeCall(
                    ILaunchFlashDiamond.setFlashConsent, (asset, false, 0, false, uint64(block.timestamp + 1 hours))
                )
            );
        }
        CHEATS.revertToState(snap);
        if (!paused) return _unknown(r, "the pauser could not pause");
        if (ok) {
            r.outcome = Outcome.Holds;
            r.detail = "consent off accepted while paused";
            return r;
        }
        r.outcome = Outcome.Differs;
        r.detail = string.concat("consent off refused while paused: ", _selectorText(ret));
    }

    function _sanctioned(address diamond, address asset, address[] memory candidates)
        private
        returns (Result memory r)
    {
        r.name = "sanctioned";
        if (asset == address(0)) return _unknown(r, "no flash-eligible asset to probe");
        (bool okO, bytes memory o) = diamond.staticcall(abi.encodeCall(ILaunchFlashDiamond.getSanctionsOracle, ()));
        if (!okO || o.length != 32) return _unknown(r, "the sanctions list is unreadable");
        address oracle = abi.decode(o, (address));
        if (oracle == address(0)) return _unknown(r, "the Diamond names no sanctions list");
        uint256 snap = CHEATS.snapshotState();
        if (!_open(diamond, candidates)) {
            CHEATS.revertToState(snap);
            return _unknown(r, "paused, and no known UNPAUSER_ROLE holder");
        }
        CHEATS.etch(PROBE_BORROWER, hex"00");
        CHEATS.mockCall(
            oracle, abi.encodeCall(ILaunchFlashSanctions.isSanctioned, (PROBE_BORROWER)), abi.encode(true)
        );
        bytes memory ret = _borrow(diamond, asset, PROBE_LENDER);
        CHEATS.clearMockedCalls();
        CHEATS.revertToState(snap);
        return _expectRefusal(r, ret, LibVaipakam.SanctionedAddress.selector, "SanctionedAddress");
    }

    function _closing(address diamond, address asset, address[] memory candidates)
        private
        returns (Result memory r)
    {
        r.name = "closing";
        if (asset == address(0)) return _unknown(r, "no flash-eligible asset to probe");
        (bool okW, bytes memory w) = diamond.staticcall(abi.encodeCall(ILaunchFlashDiamond.owner, ()));
        if (!okW || w.length != 32) return _unknown(r, "the Diamond's owner is unreadable");
        uint256 snap = CHEATS.snapshotState();
        if (!_open(diamond, candidates)) {
            CHEATS.revertToState(snap);
            return _unknown(r, "paused, and no known UNPAUSER_ROLE holder");
        }
        CHEATS.prank(abi.decode(w, (address)));
        (bool closed,) = diamond.call(abi.encodeCall(ILaunchFlashDiamond.setNetworkClosing, (true)));
        bytes memory ret;
        if (closed) {
            CHEATS.etch(PROBE_BORROWER, hex"00");
            ret = _borrow(diamond, asset, PROBE_LENDER);
        }
        CHEATS.revertToState(snap);
        if (!closed) return _unknown(r, "the owner could not start closing");
        return _expectRefusal(r, ret, LibTerms.NetworkClosing.selector, "NetworkClosing");
    }

    function _treasuryUnchanged(address diamond, address asset, address lender, address[] memory candidates)
        private
        returns (Result memory r)
    {
        r.name = "treasuryUnchanged";
        if (asset == address(0)) return _unknown(r, "no flash-eligible asset to probe");
        if (lender == address(0)) return _unknown(r, "no lender has consented to flash lending in the asset");
        (bool okT, bytes memory t) = diamond.staticcall(abi.encodeCall(ILaunchFlashDiamond.getTreasury, ()));
        (bool okV, bytes memory v) =
            diamond.staticcall(abi.encodeCall(ILaunchFlashDiamond.getUserVaultAddress, (lender)));
        if (!okT || t.length != 32 || !okV || v.length != 32) return _unknown(r, "the treasury or the vault is unreadable");
        address treasury = abi.decode(t, (address));
        address vault = abi.decode(v, (address));
        ILaunchFlashToken token = ILaunchFlashToken(asset);

        uint256 snap = CHEATS.snapshotState();
        bool wasPaused = _isPaused(diamond);
        if (!_open(diamond, candidates)) {
            CHEATS.revertToState(snap);
            return _unknown(r, "paused, and no known UNPAUSER_ROLE holder");
        }
        // Where the check lifted a pause, a slot set before it lends again only
        // after the wait that follows a pause: the copy is moved past it.
        if (wasPaused) CHEATS.warp(block.timestamp + LibTiming.PAUSE_WAIT);
        // The fee for one unit is at most one unit (a rate above zero rounds
        // up to one); the borrower takes it from the lender's own vault
        // first, so the treasury and the Diamond give nothing.
        CHEATS.etch(PROBE_BORROWER, type(LaunchFlashBorrower).runtimeCode);
        CHEATS.prank(vault);
        (bool sent, bytes memory sr) = asset.call(abi.encodeCall(ILaunchFlashToken.transfer, (PROBE_BORROWER, 1)));
        bool funded = sent && (sr.length == 0 || (sr.length == 32 && abi.decode(sr, (bool))));
        uint256 tBefore = token.balanceOf(treasury);
        uint256 dBefore = token.balanceOf(diamond);
        bytes memory ret = funded ? _borrow(diamond, asset, lender) : bytes("");
        uint256 tAfter = token.balanceOf(treasury);
        uint256 dAfter = token.balanceOf(diamond);
        CHEATS.revertToState(snap);

        if (!funded) return _unknown(r, "the lender's vault holds none of the asset");
        if (ret.length != 0) {
            if (bytes4(ret) == FlashLoanFacet.FlashShort.selector) {
                return _unknown(r, "the consenting lender is not ready to lend now");
            }
            r.outcome = Outcome.Differs;
            r.detail = string.concat("the flash loan failed: ", _selectorText(ret));
            return r;
        }
        if (tAfter != tBefore || dAfter != dBefore) {
            r.outcome = Outcome.Differs;
            r.detail = "a flash loan moved the treasury's or the Diamond's balance";
            return r;
        }
        r.outcome = Outcome.Holds;
        r.detail = "a one-unit flash loan left the treasury and the Diamond unchanged";
    }

    // ── Helpers ─────────────────────────────────────────────────────────

    /// @dev Lifts a pause on the local copy through an UNPAUSER_ROLE holder
    ///      among `candidates`, so a borrowing probe reaches the rule it
    ///      tests. False when paused and no holder could lift it.
    function _open(address diamond, address[] memory candidates) private returns (bool) {
        if (!_isPaused(diamond)) return true;
        address unpauser = _holder(diamond, LibAccessControl.UNPAUSER_ROLE, candidates);
        if (unpauser == address(0)) return false;
        CHEATS.prank(unpauser);
        (bool ok,) = diamond.call(abi.encodeCall(ILaunchFlashDiamond.unpause, ()));
        return ok && !_isPaused(diamond);
    }

    function _isPaused(address diamond) private view returns (bool) {
        (bool ok, bytes memory ret) = diamond.staticcall(abi.encodeCall(ILaunchFlashDiamond.paused, ()));
        return !ok || ret.length != 32 || abi.decode(ret, (bool));
    }

    /// @dev A one-unit loan from the probe borrower naming only `lender`.
    ///      Returns the revert data, or empty on success.
    function _borrow(address diamond, address asset, address lender) private returns (bytes memory) {
        address[] memory lenders = new address[](1);
        lenders[0] = lender;
        CHEATS.prank(PROBE_BORROWER);
        (bool ok, bytes memory ret) =
            diamond.call(abi.encodeCall(ILaunchFlashDiamond.flashLoan, (asset, 1, type(uint16).max, lenders, "")));
        return ok ? bytes("") : (ret.length == 0 ? bytes(hex"00000000") : ret);
    }

    function _expectRefusal(Result memory r, bytes memory ret, bytes4 want, string memory wantName)
        private
        pure
        returns (Result memory)
    {
        if (ret.length == 0) {
            r.outcome = Outcome.Differs;
            r.detail = string.concat("the loan went through; expected ", wantName);
        } else if (bytes4(ret) == want) {
            r.outcome = Outcome.Holds;
            r.detail = string.concat("refused: ", wantName);
        } else {
            r.outcome = Outcome.Differs;
            r.detail = string.concat("refused with ", _selectorText(ret), "; expected ", wantName);
        }
        return r;
    }

    function _unknown(Result memory r, string memory why) private pure returns (Result memory) {
        r.outcome = Outcome.Unknown;
        r.detail = why;
        return r;
    }

    function _holder(address diamond, bytes32 role, address[] memory candidates) private view returns (address) {
        for (uint256 i; i < candidates.length; ++i) {
            if (candidates[i] == address(0)) continue;
            (bool ok, bytes memory ret) =
                diamond.staticcall(abi.encodeCall(ILaunchFlashDiamond.hasRole, (role, candidates[i])));
            if (ok && ret.length == 32 && abi.decode(ret, (bool))) return candidates[i];
        }
        return address(0);
    }

    function _selectorText(bytes memory ret) private pure returns (string memory) {
        if (ret.length < 4) return "an empty revert";
        return CHEATS.toString(abi.encodePacked(bytes4(ret)));
    }

    /// @notice Short name of an outcome.
    function name(Outcome o) internal pure returns (string memory) {
        return o == Outcome.Holds ? "holds" : o == Outcome.Differs ? "differs" : "unknown";
    }
}
