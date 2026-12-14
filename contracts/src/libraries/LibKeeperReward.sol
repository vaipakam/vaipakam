// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/**
 * @title LibKeeperReward — T-087 Sub 3 add-on #474
 *
 * Phase-0 keeper reward payment: a housekeeping facet (sweep, force-
 * resend, periodic interest accrual, mirror cache catchup, etc.)
 * calls `payVpfiReward(keeper, gasUsedEstimate)` at the end of its
 * work. The library computes the ETH-equivalent value of the keeper's
 * gas cost times the configured multiplier, converts to VPFI at the
 * Phase-0 fixed rate (1 VPFI = 0.001 ETH = 1e15 wei), debits the
 * keeper reward budget, and transfers VPFI to the keeper.
 *
 * Phase 0 deliberately uses a FIXED rate, and it is the only rate in
 * the code. A Phase-1 VPFI/ETH TWAP path (with the
 * `cfgKeeperRewardTwapMaxAgeSec` staleness fallback to the fixed rate)
 * is planned and NOT built: that knob is settable and stored, and no
 * reward conversion reads it today.
 *
 * No-revert path: if the kill-switch is off, the budget is exhausted,
 * or the gas is negligible, the function returns 0 without reverting.
 * Housekeeping must continue — the keeper just runs at a loss until
 * the budget refills.
 */
library LibKeeperReward {
    using SafeERC20 for IERC20;

    /// @dev Phase 0 fixed rate: 1 VPFI (in 18-dec base units) costs
    ///      0.001 ETH = 1e15 wei. So `vpfiUnits = weiAmount * 1e18 /
    ///      RATE`. This is the KEEPER-SPECIFIC anchor. It used to be
    ///      described as matching `cfgVpfiBuyRate` "for parity with the
    ///      buy flow", but that surface was removed in the #687-A legal
    ///      excision and there is nothing left to be in parity with
    ///      (#1641). The constant stays because keeper gas reimbursement
    ///      still needs a wei→VPFI conversion.
    ///
    ///      Two OTHER anchors express the same 1 VPFI = 0.001 ETH
    ///      relationship for different features, and none of the three
    ///      reads the others — changing one does NOT move the rest:
    ///        - `LibVaipakam.VPFI_PER_ETH_FIXED_PHASE1` — the documented
    ///          Phase-1 peg, dormant since Recycling M1 (#1346). Like this
    ///          one, a compile-time constant.
    ///        - `VPFIDiscountFacet.setVPFIDiscountRate` — the fee-discount
    ///          quote's price anchor, and NOT a constant: it is a
    ///          governance-settable runtime slot with no built-in value.
    ///          Storage starts at zero, which `LibVPFIDiscount` reads as
    ///          "discount disabled" rather than as any rate, and nothing in
    ///          the code puts 1e15 there — `ConfigureVPFIBuy` requires an
    ///          explicit `VPFI_BUY_WEI_PER_VPFI` and `DeployTestnetVPFI`
    ///          defaults to `1e12`. 1e15 is nonetheless the DOCUMENTED
    ///          value for Base Sepolia: `docs/ops/BaseSepoliaDeploy.md` §4
    ///          instructs the operator to configure exactly that (Codex
    ///          #1653 r4 P2).
    ///
    ///          Read that as the runbook's value, NOT as the deployed
    ///          state (Codex #1653 r6 P2). Nothing here verifies the
    ///          transaction ran, and nothing prevents a later governance
    ///          write, so what the slot actually holds on any chain is a
    ///          question only an on-chain read answers. That is precisely
    ///          why it is the one of the three that can silently diverge:
    ///          the other two are compile-time constants and cannot.
    ///      Named here rather than left implicit so an audit or a repeg
    ///      that starts from this constant sees the other two (Codex
    ///      #1653 r1 P2).
    uint256 internal constant FIXED_VPFI_PER_ETH_RATE_WEI = 1e15;
    /// @dev Codex round-1 P1 — VPFI scaling factor (18 decimals). The
    ///      conversion `(wei * VPFI_DECIMALS_SCALE) / RATE` produces
    ///      raw VPFI base units (1e18 per VPFI).
    uint256 internal constant VPFI_DECIMALS_SCALE = 1e18;
    /// @dev Default multiplier: 2x gas (20000 bps). uint32 because
    ///      the 100000-bps upper bound exceeds uint16 max.
    uint32 internal constant DEFAULT_KEEPER_REWARD_MULT_BPS = 20_000;
    /// @dev Lower bound: 1x (10000 bps) — keeper at least breaks even on gas.
    uint32 internal constant MIN_KEEPER_REWARD_MULT_BPS = 10_000;
    /// @dev Upper bound: 10x (100000 bps) — anti-fat-finger.
    uint32 internal constant MAX_KEEPER_REWARD_MULT_BPS = 100_000;
    /// @dev Default cash-out spread: 5% (500 bps).
    uint16 internal constant DEFAULT_CASH_OUT_SPREAD_BPS = 500;
    /// @dev Lower bound: 1% (100 bps).
    uint16 internal constant MIN_CASH_OUT_SPREAD_BPS = 100;
    /// @dev Upper bound: 20% (2000 bps).
    uint16 internal constant MAX_CASH_OUT_SPREAD_BPS = 2_000;
    /// @dev Basis points denominator.
    uint16 internal constant BPS_DENOM = 10_000;
    /// @dev Codex round-2 P2 #3 — TWAP max-age range. Lower bound
    ///      ensures observations aren't stale-fresh; upper bound
    ///      prevents an admin typo (`type(uint32).max`) from
    ///      silently making Phase-1 TWAP pricing accept years-old
    ///      observations.
    uint32 internal constant MIN_TWAP_MAX_AGE_SEC = 600;     // 10 min
    uint32 internal constant MAX_TWAP_MAX_AGE_SEC = 86_400;  // 24 h

    /// @dev #4350 — the priority fee per gas a reward is sized at, at most,
    ///      above the block's base fee. Default 2 gwei; the setter bounds a
    ///      chain's own value to [0.001 gwei, 100 gwei]. On a chain whose base
    ///      fee is zero (BNB Chain) this carries the chain's normal price.
    uint256 internal constant DEFAULT_MAX_TIP_WEI = 2 gwei;
    uint256 internal constant MIN_MAX_TIP_WEI = 0.001 gwei;
    uint256 internal constant MAX_MAX_TIP_WEI = 100 gwei;
    /// @dev #4350 — the most VPFI one reward pays. Default 50 VPFI
    ///      (0.05 ETH at the fixed rate); setter bounds [1, 10,000] VPFI.
    uint256 internal constant DEFAULT_MAX_PER_CALL_VPFI = 50e18;
    uint256 internal constant MIN_MAX_PER_CALL_VPFI = 1e18;
    uint256 internal constant MAX_MAX_PER_CALL_VPFI = 10_000e18;

    /// @custom:event-category state-change/keeper-reward
    /// @dev #4350 — `gasPrice` is the price the reward was sized at
    ///      (min(tx.gasprice, block.basefee + the tip ceiling)), and
    ///      `perCallCeilingHit` says the reward was clipped to the per-call
    ///      ceiling.
    event KeeperRewardPaid(
        address indexed keeper,
        bytes32 indexed actionKind,
        uint256 gasUsed,
        uint256 ethEquivalent,
        uint256 vpfiPaid,
        uint256 gasPrice,
        bool perCallCeilingHit
    );
    /// @custom:event-category informational/keeper-reward
    event KeeperRewardSkipped(
        address indexed keeper,
        bytes32 indexed actionKind,
        string reason
    );

    /**
     * @dev Pay the keeper a VPFI reward for `gasUsed` at {sizingGasPrice}
     *      (never the caller's own bid above the base fee plus the tip
     *      ceiling, #4350), clipped to the per-call ceiling.
     *      Returns the VPFI amount paid (zero if skipped). Never
     *      reverts — housekeeping must complete regardless.
     *
     *      `actionKind` is a discriminator (e.g.,
     *      `keccak256("sweep")`) the indexer uses to attribute
     *      reward spend by housekeeping category.
     */
    function payVpfiReward(
        address keeper,
        bytes32 actionKind,
        uint256 gasUsed
    ) internal returns (uint256 vpfiPaid) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();

        if (!s.cfgKeeperRewardEnabled) {
            emit KeeperRewardSkipped(keeper, actionKind, "disabled");
            return 0;
        }
        if (gasUsed == 0 || tx.gasprice == 0) {
            emit KeeperRewardSkipped(keeper, actionKind, "no-gas");
            return 0;
        }
        // #494 Card C — soft sanctions gate. The library's no-revert
        // contract is load-bearing for housekeeping (the rollup / sweep
        // / accrual / catchup call must complete regardless of the
        // reward outcome), so a sanctioned keeper is SKIPPED rather
        // than reverted. The housekeeping work still lands; the
        // sanctioned address just gets no payout. Mirrors the
        // existing "soft skip" pattern used for the other
        // preconditions in this function.
        //
        // #1566 — the screen is `isRecipientBarred`, not the fail-open
        // `isSanctionedAddress`: a keeper carrying a committed flag (the #1123
        // marker, set by an authoritative Flagged read while the oracle was
        // up) is skipped during an oracle outage too, instead of being paid
        // the moment the oracle stops answering. Still a view
        // that never reverts, so the no-revert contract above holds.
        if (LibVaipakam.isRecipientBarred(keeper)) {
            emit KeeperRewardSkipped(keeper, actionKind, "sanctioned-keeper");
            return 0;
        }
        if (s.vpfiToken == address(0)) {
            emit KeeperRewardSkipped(keeper, actionKind, "no-vpfi-token");
            return 0;
        }
        // Codex round-2 P2 #2 — reject non-contract VPFI address.
        // setVPFIToken does NOT enforce `code.length > 0`, so an
        // admin typo can set vpfiToken to an EOA. The low-level
        // transfer call below would succeed with empty return data
        // and our code would think the transfer worked — burning
        // the budget without paying anything.
        if (s.vpfiToken.code.length == 0) {
            emit KeeperRewardSkipped(keeper, actionKind, "vpfi-not-contract");
            return 0;
        }

        uint32 multBps = s.cfgKeeperRewardMultBps == 0
            ? DEFAULT_KEEPER_REWARD_MULT_BPS
            : s.cfgKeeperRewardMultBps;
        // ETH-equivalent value of the gas cost, then bumped by the
        // multiplier (e.g., 2x). The multiplier is bounded to
        // [1x, 10x] by the setter, so no risk of catastrophic overpay.
        // #4350 — the price the reward is sized at: never above the block's
        // base fee plus the governed tip ceiling, so the caller's own bid
        // cannot set the reward's size.
        uint256 gasPrice = sizingGasPrice();
        uint256 ethEquivalent = (gasUsed * gasPrice * uint256(multBps)) / uint256(BPS_DENOM);
        // Codex round-1 P1 — scale by 1e18 so VPFI ends up in raw
        // 18-decimal units. Without the scale, a 0.012-ETH gas cost
        // (1.2e16 wei) divided by 1e15 = 12 raw units instead of the
        // intended 12e18 (12 VPFI tokens).
        uint256 vpfiAmount = (ethEquivalent * VPFI_DECIMALS_SCALE) / FIXED_VPFI_PER_ETH_RATE_WEI;
        if (vpfiAmount == 0) {
            emit KeeperRewardSkipped(keeper, actionKind, "below-min-vpfi");
            return 0;
        }
        // #4350 — the per-call ceiling: a larger reward is clipped, and the
        // event says so.
        bool ceilingHit;
        {
            uint256 ceiling = maxPerCallVpfi();
            if (vpfiAmount > ceiling) {
                vpfiAmount = ceiling;
                ceilingHit = true;
            }
        }

        // Bound payout by available budget. If budget < computed reward,
        // pay what we can (partial). Housekeeping continues regardless.
        uint256 budget = s.keeperRewardBudget;
        if (budget == 0) {
            emit KeeperRewardSkipped(keeper, actionKind, "budget-empty");
            return 0;
        }
        if (vpfiAmount > budget) {
            vpfiAmount = budget;
        }

        s.keeperRewardBudget = budget - vpfiAmount;

        // Codex round-1..4 P2 — defensive transfer with balance-
        // delta as the authoritative success signal. The library is
        // documented as never reverting; safeTransfer could bubble a
        // revert; high-level balanceOf could revert on malformed
        // tokens; abi.decode of return data could revert on quirky
        // proxies; short truthy returns could falsely register as
        // failure. The simplest robust approach: snapshot keeper's
        // balance via LOW-LEVEL staticcall, attempt the transfer via
        // LOW-LEVEL call, snapshot again, success ⇔ balance moved by
        // ≥ vpfiAmount. We don't decode the boolean return at all —
        // the balance-delta is the only signal that survives all the
        // failure modes Codex enumerated.
        // Codex round-7 P2 — snapshot BOTH the keeper's balance
        // (so we can emit `Paid` with what the keeper actually
        // received) AND the diamond's balance (so we can debit
        // the budget by what the diamond actually LOST, which is
        // what matters for accounting integrity). A fee-on-transfer
        // token can take the entire transfer as a fee, leaving the
        // keeper at zero while still draining the diamond — that
        // case is handled correctly because we now key the debit
        // off the diamond's loss, not the keeper's gain.
        uint256 keeperBalanceBefore = _safeBalanceOf(s.vpfiToken, keeper);
        uint256 diamondBalanceBefore = _safeBalanceOf(s.vpfiToken, address(this));
        // Codex round-6 P2 #3 — fire-and-check transfer with bounded
        // return data (retSize=0; we ignore the return). A hostile
        // token returning oversized data can't OOG us.
        bool ok = _safeTransfer(s.vpfiToken, keeper, vpfiAmount);
        uint256 keeperBalanceAfter = _safeBalanceOf(s.vpfiToken, keeper);
        uint256 diamondBalanceAfter = _safeBalanceOf(s.vpfiToken, address(this));
        // Codex round-5 P2 #1 — overflow-safe deltas via comparison-
        // only arithmetic. A hostile token returning near-max-
        // uint256 from balanceOf could otherwise overflow an add.
        uint256 keeperGot = 0;
        if (keeperBalanceAfter > keeperBalanceBefore) {
            unchecked { keeperGot = keeperBalanceAfter - keeperBalanceBefore; }
        }
        uint256 diamondLost = 0;
        if (diamondBalanceBefore > diamondBalanceAfter) {
            unchecked { diamondLost = diamondBalanceBefore - diamondBalanceAfter; }
        }
        // If diamond LOST nothing, nothing really happened — restore.
        // (Covers transfer reverted, malformed token returning silently,
        // or zero-amount transfer.)
        if (!ok || diamondLost == 0) {
            s.keeperRewardBudget = budget; // nothing left; restore
            emit KeeperRewardSkipped(keeper, actionKind, "transfer-failed");
            return 0;
        }
        // Codex round-7 P2 — Debit by diamondLost (the actual
        // accounting truth), not by `vpfiAmount` or `keeperGot`.
        // Handles: standard tokens (lost == amount), fee-on-transfer
        // (lost == amount, keeperGot < amount), 100%-fee burn
        // (lost == amount, keeperGot == 0). In every case the
        // budget tracks the diamond's actual VPFI outflow.
        unchecked {
            s.keeperRewardBudget = budget - (
                diamondLost > vpfiAmount ? vpfiAmount : diamondLost
            );
        }
        // Treat keeperGot == 0 as a paid (the diamond paid) but
        // emit Skipped to surface the pathological 100%-fee case
        // for the operator's dashboards. The budget IS debited above.
        if (keeperGot == 0) {
            emit KeeperRewardSkipped(keeper, actionKind, "keeper-received-zero");
            return 0;
        }

        // Emit Paid with `keeperGot` (what the keeper actually
        // received). Budget was already debited by `diamondLost`
        // above, so the diamond-side accounting is in sync with
        // on-chain reality regardless of token quirks.
        emit KeeperRewardPaid(keeper, actionKind, gasUsed, ethEquivalent, keeperGot, gasPrice, ceilingHit);
        return keeperGot;
    }

    /// @notice #4350 — the gas price a reward is sized at:
    ///         min(tx.gasprice, block.basefee + the tip ceiling). The base
    ///         fee is the chain's, not the caller's; the ceiling is governed
    ///         per chain ({LibVaipakam.Storage.cfgKeeperRewardMaxTipWei}).
    function sizingGasPrice() internal view returns (uint256) {
        uint256 tip = LibVaipakam.storageSlot().cfgKeeperRewardMaxTipWei;
        if (tip == 0) tip = DEFAULT_MAX_TIP_WEI;
        uint256 cap = block.basefee + tip;
        return tx.gasprice < cap ? tx.gasprice : cap;
    }

    /// @notice #4350 — the most VPFI one reward pays.
    function maxPerCallVpfi() internal view returns (uint256) {
        uint256 v = LibVaipakam.storageSlot().cfgKeeperRewardMaxPerCallVpfi;
        return v == 0 ? DEFAULT_MAX_PER_CALL_VPFI : v;
    }

    /// @dev Codex round-4..6 — low-level balanceOf that never
    ///      reverts AND bounds returndata to 32 bytes.
    ///
    ///      Build calldata in Solidity (canonical
    ///      `abi.encodeWithSelector(...)`) so the selector + arg
    ///      packing is guaranteed correct regardless of compiler
    ///      bytes4-on-stack convention. Only the staticcall + the
    ///      return-data read use assembly, for the bounded retSize.
    function _safeBalanceOf(address token, address who)
        private
        view
        returns (uint256 bal)
    {
        bytes memory data = abi.encodeWithSelector(IERC20.balanceOf.selector, who);
        assembly {
            // staticcall with returnSize=32 — caps the copy
            // regardless of the callee's actual returndatasize().
            // Write the (at most 32 bytes) return to scratch slot 0.
            let ok := staticcall(
                gas(),
                token,
                add(data, 32),   // skip the 32-byte length prefix
                mload(data),     // the actual data length
                0,
                32
            )
            if and(ok, gt(returndatasize(), 31)) {
                bal := mload(0)
            }
        }
    }

    /// @dev Codex round-6 P2 #3 — low-level transfer with returndata
    ///      copy disabled (retSize=0). A hostile token returning
    ///      oversized data can't OOG the housekeeping path. We don't
    ///      read the return — the balance-delta in the caller is
    ///      the authoritative success signal.
    function _safeTransfer(address token, address to, uint256 amount)
        private
        returns (bool ok)
    {
        bytes memory data = abi.encodeWithSelector(IERC20.transfer.selector, to, amount);
        assembly {
            ok := call(
                gas(),
                token,
                0,               // no ETH
                add(data, 32),
                mload(data),
                0,
                0                // returnSize=0 — don't copy returndata
            )
        }
    }
}
