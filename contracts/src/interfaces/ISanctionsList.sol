// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.29;

/**
 * @title ISanctionsList
 * @notice Shape of the on-chain sanctions oracle used by Vaipakam's
 *         compliance gate: a single read that returns true iff the
 *         queried address is flagged.
 *
 * @dev This is the interface Chainalysis's on-chain oracle exposed, but
 *      Chainalysis retired that oracle (last updated 2026-03-18, "no
 *      longer supported or maintained") and it must not be configured:
 *      it still answers, so nothing on-chain shows it is frozen. Mainnets
 *      are meant to use Vaipakam's own `SanctionsList` (OFAC SDN addresses,
 *      optionally OR-composed with RedStone's Sanctions Oracle, #2443);
 *      testnets use the admin's `TestnetSanctionsOverlay`. Both implement
 *      this interface through `ComposedSanctionsList`.
 *
 *      Where no oracle is configured, `sanctionsOracle = address(0)`
 *      disables the check entirely (see `LibVaipakam.isSanctionedAddress`).
 *      That passes every wallet by design — the alternative is blocking every
 *      user on a chain with no source — so a retail deploy must not
 *      route real value while it is zero.
 */
interface ISanctionsList {
    /// @notice Returns true iff `addr` is currently flagged by the
    ///         oracle's sanctions programme data. Pure view, no gas
    ///         impact beyond the surrounding tx.
    function isSanctioned(address addr) external view returns (bool);
}

/**
 * @title  IPlatformSanctionsList
 * @author Vaipakam Developer Team
 * @notice The list a Diamond may be pointed at: it answers for the whole screen
 *         ({ISanctionsList.isSanctioned}, its own record and any second screen
 *         beside it) and for its own record alone.
 * @dev    PLT-067: only an opening step asks the whole screen. Every other step
 *         asks the own record, so a second screen that fails, stalls or answers
 *         wrongly cannot hold back a close-out, a claim or a withdrawal. A
 *         second screen itself needs only {ISanctionsList}.
 */
interface IPlatformSanctionsList is ISanctionsList {
    /// @notice Whether the list's own record flags `who`. Never reads a second
    ///         screen.
    function listedByOwnList(address who) external view returns (bool);
}
