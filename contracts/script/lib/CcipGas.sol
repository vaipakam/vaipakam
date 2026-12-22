// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

/**
 * @title CcipGas
 * @notice The gas a CCIP message gives its receiver on the destination
 *         chain, held in one place: `DeployCrosschain` writes
 *         {DEST_GAS_LIMIT} into every reward messenger as its
 *         `destGasLimit` (unless `CCIP_DEST_GAS_LIMIT` overrides it), and
 *         the receive-gas tests check every receive kind against the same
 *         figure, so a receive that grows past it fails a test instead of
 *         failing on a live lane.
 *
 * @dev    CCIP calls the receiver with exactly the message's gas limit,
 *         and a receive that runs out is a failed message the lane does not
 *         retry by itself. One limit serves every kind and both directions
 *         (Base to the mirrors and the mirrors to Base), so it is sized by
 *         the heaviest receive.
 *
 *         How the figure splits, and what pins each part:
 *           - {TRANSPORT_RESERVE}: the destination `CcipMessenger.ccipReceive`
 *             and `VaipakamRewardMessenger.onCrossChainMessage` up to the
 *             Diamond call. Pinned by `VaipakamRewardFlowTest`, which
 *             delivers every kind through the real pair, at exactly this
 *             gas, into a Diamond stand-in that does nothing.
 *           - {diamondBudget}: what is left for the Diamond's own receive,
 *             after the reserve and the 1/64 a call keeps back. Pinned by the
 *             receive-gas tests on real Diamonds, which run each receive at
 *             {diamondBudget} less {HEADROOM_BPS}.
 *
 *         Measured on 2026-12-21: the mirror's broadcast receive was the
 *         heaviest (about 490k gas on Arbitrum Sepolia and BNB testnet with
 *         transport, about 585k in the three-chain test's armed day), and
 *         every reward day 1 to 5 failed on both mirrors under the old
 *         400,000. The figure leaves room above the test's heaviest case.
 */
library CcipGas {
    /// @notice The receiver gas every reward message carries.
    uint256 internal constant DEST_GAS_LIMIT = 1_000_000;

    /// @notice The share of {DEST_GAS_LIMIT} held for the two messenger
    ///         hops before the Diamond is called.
    uint256 internal constant TRANSPORT_RESERVE = 100_000;

    /// @notice The room a Diamond receive must leave under its budget, in
    ///         basis points of the budget, so growth is caught by a test
    ///         well before it reaches the live limit.
    uint256 internal constant HEADROOM_BPS = 2_000;

    /// @notice The most gas the Diamond's own receive can be given under
    ///         `destGasLimit`: the limit less the transport reserve, less the
    ///         1/64 the messenger's call to the Diamond keeps back.
    function diamondBudget(uint256 destGasLimit) internal pure returns (uint256) {
        return ((destGasLimit - TRANSPORT_RESERVE) * 63) / 64;
    }

    /// @notice The gas a receive-gas test gives a Diamond receive: the
    ///         budget under {DEST_GAS_LIMIT} less {HEADROOM_BPS}.
    function diamondTestGas() internal pure returns (uint256) {
        return (diamondBudget(DEST_GAS_LIMIT) * (10_000 - HEADROOM_BPS)) / 10_000;
    }
}
