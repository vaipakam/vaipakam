// src/libraries/LibLienDraw.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title  LibLienDraw
 * @notice #4211 (S5) — the proof that a payment out of a vault draws money a
 *         lien had already committed to a loan's lender side: a payment
 *         reserve released for the payment it was set aside for, or a parked
 *         repayment leg released for its delivery. A rental's return (at term
 *         or early) is credited the same way for its lender share: it pays
 *         only the rent owed then and refunds the rest, so it is servicing,
 *         never a holder step. The step that releases the
 *         lien {credit}s the amount for (owner, asset) in transient storage;
 *         the holder-step guard {consume}s it for the outflow that follows in
 *         the same transaction. A draw with no such credit is no draw from a
 *         lien, and the guard treats it as any other holder step.
 * @dev    Transient: a credit never outlives its transaction, so it cannot
 *         be saved up. It names no loan: what it proves is that the amount
 *         was under a lien for a lender side a moment ago, which is all the
 *         exemption rests on.
 */
library LibLienDraw {
    /// @dev keccak256("vaipakam.lienDraw.v1")
    bytes32 private constant SLOT = 0x6e8f19895dfc5d2ff8cda0aa5c975ce928b2cfb8e6423e14e9cae84b300d625e;

    /// @notice Record that `amount` of `asset` in `owner`'s vault just left
    ///         a lien that committed it to a loan's lender side.
    function credit(address owner, address asset, uint256 amount) internal {
        if (amount == 0) return;
        bytes32 k = _key(owner, asset);
        uint256 v;
        assembly ("memory-safe") {
            v := tload(k)
        }
        v += amount;
        assembly ("memory-safe") {
            tstore(k, v)
        }
    }

    /// @notice Take `amount` from the credit for (`owner`, `asset`). Returns
    ///         false, taking nothing, when the credit does not cover it.
    function consume(address owner, address asset, uint256 amount) internal returns (bool) {
        bytes32 k = _key(owner, asset);
        uint256 v;
        assembly ("memory-safe") {
            v := tload(k)
        }
        if (v < amount) return false;
        unchecked {
            v -= amount;
        }
        assembly ("memory-safe") {
            tstore(k, v)
        }
        return true;
    }

    /// @notice The credit open now for (`owner`, `asset`).
    function available(address owner, address asset) internal view returns (uint256 v) {
        bytes32 k = _key(owner, asset);
        assembly ("memory-safe") {
            v := tload(k)
        }
    }

    function _key(address owner, address asset) private pure returns (bytes32) {
        return keccak256(abi.encode(SLOT, owner, asset));
    }
}
