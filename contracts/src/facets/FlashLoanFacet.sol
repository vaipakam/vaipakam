// src/facets/FlashLoanFacet.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "../libraries/LibVaipakam.sol";
import {LibTiming} from "../libraries/LibTiming.sol";
import {LibRiskAccess} from "../libraries/LibRiskAccess.sol";
import {LibProtectedAccount} from "../libraries/LibProtectedAccount.sol";
import {LibTerms} from "../libraries/LibTerms.sol";
import {LibFacet} from "../libraries/LibFacet.sol";
import {LibFeeFloor} from "../libraries/LibFeeFloor.sol";
import {LibDelivery} from "../libraries/LibDelivery.sol";
import {LibFillLock} from "../libraries/LibFillLock.sol";
import {LibFlashPlan} from "../libraries/LibFlashPlan.sol";
import {LibDepositoryLedger} from "../libraries/LibDepositoryLedger.sol";
import {LibAccessControl, DiamondAccessControl} from "../libraries/LibAccessControl.sol";
import {DiamondReentrancyGuard} from "../libraries/LibReentrancyGuard.sol";
import {DiamondPausable} from "../libraries/LibPausable.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";
import {EnumerableSet} from "@openzeppelin/contracts/utils/structs/EnumerableSet.sol";

/// @dev The borrower callback of the single-transaction lending standard
///      (ERC-3156), so a receiver written for it needs no change.
interface IFlashBorrower {
    function onFlashLoan(address initiator, address token, uint256 amount, uint256 fee, bytes calldata data)
        external
        returns (bytes32);
}

/// @dev The lending vault's flash entry (`VaipakamVaultImplementation.flashOut`).
interface IVaultFlashOut {
    function flashOut(address asset, uint256 amount, uint256 fee, address receiver) external returns (uint256);
}

/**
 * @title  FlashLoanFacet
 * @author Vaipakam Developer Team
 * @notice Flash lending from lenders' lending balances (#3748,
 *         `docs/DesignsAndPlans/FlashLendingDesign.md`, amended by
 *         `LendingBalanceDesign.md` 3.8). A lender may let its lending
 *         balance in one asset (the un-lent capital behind its Auto-lend
 *         slots in that asset) be lent for a single transaction at a fee it
 *         asks ({setFlashConsent}). A contract borrows with
 *         {flashLoan}: the amount is sent to it, its standard callback runs,
 *         and the amount plus each source's fee is pulled back to each lending
 *         vault on the allowance it gave the Diamond. The money never rests in
 *         the Diamond and nothing lasting changes but the fee.
 * @dev    Two layers. This facet chooses the sources and their consents
 *         (layer 1). Each lending vault judges the outcome itself
 *         (`flashOut`, layer 2): it ends the call holding at least what it
 *         held plus its fee, or the whole loan reverts. The vaults are nested,
 *         each holding its check open around everything after it, through
 *         {flashContinue}.
 *
 *         While a flash loan is open the Diamond's entry lock
 *         ({LibFillLock.FLASH}) admits only self-calls and {flashContinue},
 *         at the fallback, so no entry, view or settlement callback can run
 *         against vaults that are out of balance. The lock and the reentrancy
 *         guard are both held to the end of {flashLoan}.
 *
 *         The fee: the platform takes the yield fee's share (at the rate in
 *         force) through the fee host, from the vault, measured; the rest is
 *         the owner's free balance (the payout rule). No reward, integrator or
 *         inviter share. No slot's capital, no lien and no market-ledger
 *         figure moves.
 */
contract FlashLoanFacet is DiamondReentrancyGuard, DiamondPausable, DiamondAccessControl {
    using EnumerableSet for EnumerableSet.Bytes32Set;

    /// @notice The value the borrower's callback must return.
    bytes32 internal constant CALLBACK_SUCCESS = keccak256("ERC3156FlashBorrower.onFlashLoan");
    /// @notice A lender fee's default bounds, and the hard ceiling of the upper
    ///         bound governance may set.
    uint16 internal constant DEFAULT_MIN_FEE_BPS = 1;
    uint16 internal constant DEFAULT_MAX_FEE_BPS = 100;
    uint16 internal constant FEE_BPS_CEILING = 1000;
    /// @notice The sources bound's default and its governance range.
    uint8 internal constant DEFAULT_MAX_SOURCES = 8;
    uint8 internal constant MIN_MAX_SOURCES = 2;
    uint8 internal constant MAX_MAX_SOURCES = 16;

    /// @notice A flash loan completed.
    event FlashLoan(
        address indexed receiver, address indexed asset, uint256 amount, uint256 totalFee, uint256 sourcesUsed
    );
    /// @notice One source's part of a flash loan: what it lent, the fee its
    ///         owner kept and the platform's share.
    event FlashLoanSource(
        address indexed lender, address indexed asset, uint256 amount, uint256 lenderPart, uint256 platformPart
    );
    /// @notice A named source was skipped, with the refusal's selector.
    event FlashSourceSkipped(uint256 indexed sourceIndex, bytes4 reason);
    /// @notice A lender set or changed its flash consent for one asset.
    event FlashConsentSet(address indexed lender, address indexed lendingAsset, bool on, uint16 feeBps);
    event FlashLendingEnabledSet(bool enabled);
    event FlashFeeBoundsSet(uint16 minFeeBps, uint16 maxFeeBps);
    event FlashMaxSourcesSet(uint8 maxSources);
    event FlashAssetOffSet(address indexed asset, bool off);

    /// @notice Flash lending is switched off.
    error FlashLendingDisabled();
    /// @notice The asset may not be flash-lent: not in the top liquidity
    ///         tier, the platform token, or switched off by governance.
    error FlashAssetNotEligible(address asset);
    /// @notice The request is malformed: no amount or no sources.
    error FlashRequestInvalid();
    /// @notice More sources than one flash loan may name.
    error FlashTooManySources(uint256 count, uint256 max);
    /// @notice The list names the lender at `index` a second time.
    error FlashSourceRepeated(uint256 index);
    /// @notice The caller is a named lender (no self-lending).
    error FlashSelfLending(uint256 index);
    /// @notice The receiver (the caller) is not a contract.
    error FlashReceiverNotContract();
    /// @notice The named sources together give less than the amount.
    error FlashShort(uint256 available, uint256 amount);
    /// @notice The callback returned something other than the standard value.
    error FlashCallbackRefused();
    /// @notice `flashContinue` came from a caller the open plan does not
    ///         expect, or no plan is open.
    error FlashContinueRefused();
    /// @notice The fee is outside the governed bounds.
    error FlashFeeOutOfRange(uint16 feeBps, uint16 minFeeBps, uint16 maxFeeBps);
    /// @notice An aggregator adapter may not give the consent: its lending
    ///         balance belongs to an outside principal.
    error FlashAdapterLender();

    // Skip reasons (selectors only; never raised).
    error FlashSkipNoConsent();
    error FlashSkipConsentTooFresh();
    error FlashSkipFeeAboveLimit();
    error FlashSkipOwnerBlocked();
    error FlashSkipNoBalance();

    // ─── Settings ─────────────────────────────────────────────────────────

    /// @notice Turn flash lending on or off. Off stops new flash loans at
    ///         once; there is nothing to wind down.
    function setFlashLendingEnabled(bool enabled) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.storageSlot().flashCfg.enabled = enabled;
        emit FlashLendingEnabledSet(enabled);
    }

    /// @notice Set the bounds of a lender's fee: 1 <= min <= max <= 1,000 bps.
    ///         Existing consents keep the fee they set.
    function setFlashFeeBounds(uint16 minFeeBps, uint16 maxFeeBps)
        external
        onlyRole(LibAccessControl.ADMIN_ROLE)
    {
        if (minFeeBps == 0 || minFeeBps > maxFeeBps || maxFeeBps > FEE_BPS_CEILING) {
            revert IVaipakamErrors.ParameterOutOfRange("flashFeeBps", maxFeeBps, 1, FEE_BPS_CEILING);
        }
        LibVaipakam.FlashLendingConfig storage c = LibVaipakam.storageSlot().flashCfg;
        c.minFeeBps = minFeeBps;
        c.maxFeeBps = maxFeeBps;
        emit FlashFeeBoundsSet(minFeeBps, maxFeeBps);
    }

    /// @notice Set the most sources one flash loan may name (2 to 16).
    function setFlashMaxSources(uint8 maxSources) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        if (maxSources < MIN_MAX_SOURCES || maxSources > MAX_MAX_SOURCES) {
            revert IVaipakamErrors.ParameterOutOfRange(
                "flashMaxSources", maxSources, MIN_MAX_SOURCES, MAX_MAX_SOURCES
            );
        }
        LibVaipakam.storageSlot().flashCfg.maxSources = maxSources;
        emit FlashMaxSourcesSet(maxSources);
    }

    /// @notice Switch one asset off flash lending, or back on. It can only
    ///         remove an asset that is otherwise eligible.
    function setFlashAssetOff(address asset, bool off) external onlyRole(LibAccessControl.ADMIN_ROLE) {
        LibVaipakam.storageSlot().flashAssetOff[asset] = off;
        emit FlashAssetOffSet(asset, off);
    }

    /// @notice Flash lending's settings, defaults resolved.
    function getFlashLendingConfig()
        external
        view
        returns (bool enabled, uint16 minFeeBps, uint16 maxFeeBps, uint8 maxSources)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        (minFeeBps, maxFeeBps) = _feeBounds(s);
        return (s.flashCfg.enabled, minFeeBps, maxFeeBps, _maxSources(s));
    }

    /// @notice Whether `asset` may be flash-lent now: the feature is on, the
    ///         asset is in the top liquidity tier, is not the platform token
    ///         and is not switched off.
    function isFlashEligible(address asset) external view returns (bool) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        return s.flashCfg.enabled && _assetEligible(s, asset);
    }

    // ─── The lender's consent ───────────────────────────────────────────

    /// @notice Give, change or withdraw the caller's consent to lend its
    ///         lending balance in `lendingAsset` for a single transaction, at
    ///         `feeBps` of the amount drawn. One consent per lender and asset;
    ///         it covers the whole balance behind every Auto-lend slot the
    ///         lender has in that asset, active or paused. Callable inside the
    ///         Lend form's batch (`MulticallFacet.multicall` keeps the caller).
    /// @dev    Turning it on needs: flash lending on, the risk and terms
    ///         consent, an unflagged lender who may open commitments and is
    ///         current on the Terms, a flash-eligible asset, a fee inside the
    ///         governed bounds, and a lender that is not an aggregator
    ///         adapter. No slot has to be active and the instant-market
    ///         consents are not needed. Turning it off is always open and
    ///         takes effect at once. A draw waits the slot minimum age from
    ///         this call (#3443). Setting a slot's terms does not clear it.
    ///         It needs no protected-account delay: it cannot make a balance
    ///         leave, because every lending vault ends its own call whole
    ///         plus its fee (`FlashLendingDesign.md` 4.8).
    function setFlashConsent(
        address lendingAsset,
        bool on,
        uint16 feeBps,
        bool riskAndTermsConsent,
        uint64 validUntil
    ) external nonReentrant whenNotPaused {
        LibTiming.requireDeadline(validUntil);
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (on) {
            if (!riskAndTermsConsent) revert IVaipakamErrors.RiskAndTermsConsentRequired();
            if (!s.flashCfg.enabled) revert FlashLendingDisabled();
            _requireNetworkOpen();
            LibVaipakam._assertNotSanctioned(msg.sender);
            LibProtectedAccount.requireCanOpen(msg.sender);
            LibTerms.requireCurrent(msg.sender);
            if (s.isAggregatorAdapter[msg.sender]) revert FlashAdapterLender();
            if (!_assetEligible(s, lendingAsset)) revert FlashAssetNotEligible(lendingAsset);
            (uint16 lo, uint16 hi) = _feeBounds(s);
            if (feeBps < lo || feeBps > hi) revert FlashFeeOutOfRange(feeBps, lo, hi);
        } else {
            feeBps = 0;
        }
        s.flashConsent[msg.sender][lendingAsset] =
            LibVaipakam.FlashConsent({on: on, feeBps: feeBps, setAt: uint64(block.timestamp)});
        emit FlashConsentSet(msg.sender, lendingAsset, on, feeBps);
    }

    /// @notice A lender's flash consent for one asset, and its lending
    ///         balance there now (the most one flash loan could draw from it).
    function getFlashConsent(address lender, address lendingAsset)
        external
        view
        returns (bool on, uint16 feeBps, uint64 setAt, uint256 balance)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.FlashConsent storage c = s.flashConsent[lender][lendingAsset];
        return (c.on, c.feeBps, c.setAt, _lendingBalance(s, lender, lendingAsset));
    }

    // ─── The borrower ─────────────────────────────────────────────────────

    /**
     * @notice Borrow `amount` of `asset` for this transaction from the named
     *         lenders' lending balances, cheapest first. The caller is the receiver: the
     *         amount is sent to it and its `onFlashLoan` is called with the
     *         total fee. It must have approved the Diamond for amount plus
     *         fee, which is pulled back to each lending vault after the
     *         callback.
     * @dev    A lender without a usable consent, asking more than
     *         `maxFeeBps`, blocked, or with no lending balance is skipped and
     *         reported. A lender named twice, the caller named, or lenders that
     *         together give less than `amount`, revert. Each source's fee is
     *         rounded up, so no draw is free. While the loan is out nothing
     *         else may enter the Diamond, so the money cannot be used on the
     *         platform in the same transaction.
     * @return totalFee The fee paid, summed over the sources.
     */
    function flashLoan(
        address asset,
        uint256 amount,
        uint16 maxFeeBps,
        address[] calldata lenders,
        bytes calldata data
    ) external nonReentrant whenNotPaused returns (uint256 totalFee) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        if (!s.flashCfg.enabled) revert FlashLendingDisabled();
        _requireNetworkOpen();
        LibFacet.requireAssetNotPaused(asset);
        LibVaipakam._assertNotSanctioned(msg.sender);
        LibTerms.requireCurrent(msg.sender);
        if (msg.sender.code.length == 0) revert FlashReceiverNotContract();

        (uint256[] memory take, uint256[] memory fees, bytes4[] memory skips, uint256 got) =
            _walk(s, asset, amount, maxFeeBps, lenders, msg.sender);
        if (got < amount) revert FlashShort(got, amount);

        // One vault call per drawn lender: each lender is named once, and a
        // lender's vault is its own.
        LibFillLock.acquire(LibFillLock.FLASH);
        uint256 nV;
        for (uint256 i; i < lenders.length; ++i) {
            if (skips[i] != bytes4(0)) emit FlashSourceSkipped(i, skips[i]);
            if (take[i] == 0) continue;
            totalFee += fees[i];
            ++nV;
        }
        LibFlashPlan.open(asset, msg.sender, amount, totalFee, data);
        address[] memory drawn = new address[](nV);
        uint256 k;
        for (uint256 i; i < lenders.length; ++i) {
            if (take[i] == 0) continue;
            drawn[k++] = lenders[i];
            LibFlashPlan.addVault(s.userVaipakamVaults[lenders[i]], take[i], fees[i]);
        }
        (address v0, uint256 a0, uint256 f0) = LibFlashPlan.vaultAt(0);
        LibFlashPlan.setGained(0, IVaultFlashOut(v0).flashOut(asset, a0, f0, msg.sender));

        _book(asset, drawn);
        LibFlashPlan.close();
        LibFillLock.release(LibFillLock.FLASH);
        emit FlashLoan(msg.sender, asset, amount, totalFee, nV);
    }

    /**
     * @notice The continuation each lending vault calls between its send and
     *         its closing check. Draws the next vault, or, after the last,
     *         calls the borrower's callback and pulls every repayment.
     * @dev    The one entry the flash lock admits from outside. It accepts
     *         only the vault the open plan expects next, once. It takes no
     *         guard: `flashLoan` holds the Diamond's guard throughout.
     */
    function flashContinue() external {
        if (LibFillLock.heldBy() != LibFillLock.FLASH) revert FlashContinueRefused();
        uint256 idx = LibFlashPlan.cursor();
        uint256 n = LibFlashPlan.count();
        if (idx >= n) revert FlashContinueRefused();
        (address expected,,) = LibFlashPlan.vaultAt(idx);
        if (msg.sender != expected) revert FlashContinueRefused();
        LibFlashPlan.setCursor(idx + 1);
        address asset = LibFlashPlan.asset();
        address receiver = LibFlashPlan.receiver();
        if (idx + 1 < n) {
            (address next, uint256 amt, uint256 fee) = LibFlashPlan.vaultAt(idx + 1);
            LibFlashPlan.setGained(idx + 1, IVaultFlashOut(next).flashOut(asset, amt, fee, receiver));
            return;
        }
        (uint256 total, uint256 totalFee) = LibFlashPlan.totals();
        if (
            IFlashBorrower(receiver).onFlashLoan(receiver, asset, total, totalFee, LibFlashPlan.data())
                != CALLBACK_SUCCESS
        ) revert FlashCallbackRefused();
        for (uint256 i; i < n; ++i) {
            (address vault, uint256 amt, uint256 fee) = LibFlashPlan.vaultAt(i);
            LibDelivery.pullExact(asset, receiver, vault, amt + fee);
        }
    }

    // ─── Views ────────────────────────────────────────────────────────────

    /// @notice The fee {flashLoan} would charge for `amount` from `sources`
    ///         now, by the same walk (a repeated lender is refused, a short
    ///         list reverts `FlashShort`). The caller is the one screened for
    ///         self-lending; the borrower's own fee limit is not applied.
    function flashFee(address asset, uint256 amount, address[] calldata lenders)
        external
        view
        returns (uint256 fee)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        (, uint256[] memory fees,, uint256 got) =
            _walk(s, asset, amount, type(uint16).max, lenders, msg.sender);
        if (got < amount) revert FlashShort(got, amount);
        for (uint256 i; i < fees.length; ++i) {
            fee += fees[i];
        }
    }

    /// @notice The most {flashLoan} could lend of `asset` from `sources` now.
    function maxFlashLoan(address asset, address[] calldata lenders) external view returns (uint256 got) {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        (,,, got) = _walk(s, asset, type(uint256).max, type(uint16).max, lenders, msg.sender);
    }

    // ─── Internals ────────────────────────────────────────────────────────

    /// @dev The walk {flashLoan} and both views run: the request's checks,
    ///      the repeated-lender refusal, then each lender in order, skipping a
    ///      refusal (its selector in `skips`), until `amount` is covered. A
    ///      draw is never more than the lender's lending balance, and each
    ///      lender is counted once, so a loan never reaches a balance its
    ///      owner did not offer (free balance, collateral, a reserve).
    function _walk(
        LibVaipakam.Storage storage s,
        address asset,
        uint256 amount,
        uint16 maxFeeBps,
        address[] calldata lenders,
        address caller
    ) private view returns (uint256[] memory take, uint256[] memory fees, bytes4[] memory skips, uint256 got) {
        if (!s.flashCfg.enabled) revert FlashLendingDisabled();
        if (!_assetEligible(s, asset)) revert FlashAssetNotEligible(asset);
        uint256 n = lenders.length;
        if (amount == 0 || n == 0) revert FlashRequestInvalid();
        uint256 cap = _maxSources(s);
        if (n > cap) revert FlashTooManySources(n, cap);
        for (uint256 i; i < n; ++i) {
            if (lenders[i] == caller) revert FlashSelfLending(i);
            for (uint256 j; j < i; ++j) {
                if (lenders[j] == lenders[i]) revert FlashSourceRepeated(i);
            }
        }
        take = new uint256[](n);
        fees = new uint256[](n);
        skips = new bytes4[](n);
        for (uint256 i; i < n && got < amount; ++i) {
            (bytes4 skip, uint256 avail, uint16 feeBps) = _source(s, asset, lenders[i], maxFeeBps);
            if (skip != bytes4(0)) {
                skips[i] = skip;
                continue;
            }
            uint256 want = amount - got;
            uint256 t = avail < want ? avail : want;
            take[i] = t;
            fees[i] = (t * feeBps + 9999) / 10_000;
            got += t;
        }
    }

    /// @dev One lender: consented, aged, within the fee limit, may lend, and
    ///      its lending balance.
    function _source(LibVaipakam.Storage storage s, address asset, address lender, uint16 maxFeeBps)
        private
        view
        returns (bytes4 skip, uint256 avail, uint16 feeBps)
    {
        LibVaipakam.FlashConsent storage c = s.flashConsent[lender][asset];
        if (!c.on) return (FlashSkipNoConsent.selector, 0, 0);
        if (block.timestamp < LibTiming.termsReadyAt(c.setAt)) {
            return (FlashSkipConsentTooFresh.selector, 0, 0);
        }
        feeBps = c.feeBps;
        if (feeBps > maxFeeBps) return (FlashSkipFeeAboveLimit.selector, 0, 0);
        if (
            !s.protocolCfg.lenderIntentEnabled || s.isAggregatorAdapter[lender]
                || LibVaipakam.isSanctionedAddress(lender) || s.userVaipakamVaults[lender] == address(0)
                || !_canOpen(lender) || !_termsCurrent(lender)
        ) return (FlashSkipOwnerBlocked.selector, 0, 0);
        avail = _lendingBalance(s, lender, asset);
        if (avail == 0) return (FlashSkipNoBalance.selector, 0, 0);
    }

    /// @dev The lender's lending balance in `asset`: the un-lent capital
    ///      behind every Auto-lend slot it has in that asset, active or
    ///      paused (`LendingBalanceDesign.md` 3.1). The ONE read of it here;
    ///      #3811 (L1) stores the balance as one figure per lender and asset,
    ///      and this body becomes that read.
    function _lendingBalance(LibVaipakam.Storage storage s, address lender, address asset)
        private
        view
        returns (uint256 total)
    {
        EnumerableSet.Bytes32Set storage keys = s.ownerIntentKeys[lender];
        uint256 n = keys.length();
        for (uint256 i; i < n; ++i) {
            LibVaipakam.IntentKey storage k = s.intentKeyTuple[keys.at(i)];
            if (k.lendingAsset != asset) continue;
            total += s.lenderIntentCapital[lender][asset][k.collateralAsset][k.slot];
        }
    }

    /// @dev The network's closing question, asked by every opening step
    ///      here: a new flash loan and turning a consent on. #3864 adds the
    ///      network closing switch and its one view; this check calls that
    ///      view once it exists. Turning a consent off never asks it.
    // TODO(#3864): refuse here when the network is closing.
    function _requireNetworkOpen() private view {}

    /// @dev Whether `owner` may open commitments (not locked, retired or
    ///      recovered), asked of the rule's one host.
    function _canOpen(address owner) private view returns (bool ok) {
        (ok,) = address(this).staticcall(abi.encodeWithSignature("requireCanOpenFor(address)", owner));
    }

    /// @dev Whether `lender` is current on the Terms, asked of the rule's one
    ///      host. A lender who has not accepted the version in force lends
    ///      nothing new, a flash draw included.
    function _termsCurrent(address lender) private view returns (bool ok) {
        (ok,) = address(this).staticcall(abi.encodeWithSignature("requireCurrentTerms(address)", lender));
    }

    /// @dev After every vault has closed: raise each vault's tracked holding
    ///      by what it measured, collect the platform's share of each
    ///      lender's fee through the fee host, and leave the rest (and any
    ///      surplus) as the lender's free balance.
    function _book(address asset, address[] memory drawn) private {
        uint256 shareBps = LibVaipakam.cfgTreasuryFeeBps();
        for (uint256 k; k < drawn.length; ++k) {
            address lender = drawn[k];
            (, uint256 amt, uint256 fee) = LibFlashPlan.vaultAt(k);
            uint256 gained = LibFlashPlan.gainedAt(k);
            LibVaipakam.recordVaultDeposit(lender, asset, gained);
            uint256 platform = (fee * shareBps) / 10_000;
            emit FlashLoanSource(lender, asset, amt, fee - platform, platform);
            LibFacet.vaultFeeToTreasury(lender, asset, platform, LibFeeFloor.interest(fee, shareBps));
            // The rest of the rise (the lender's part, and any surplus a
            // plain transfer added during the call) is the lender's free
            // balance, under the payout rule. The vault measured `gained`
            // as at least `fee`, so this never underflows.
            LibDepositoryLedger.credit(lender, asset, 0, gained - platform);
        }
    }

    function _assetEligible(LibVaipakam.Storage storage s, address asset) private view returns (bool) {
        return asset != s.vpfiToken && !s.flashAssetOff[asset] && LibRiskAccess._isBlueChip(asset);
    }

    function _feeBounds(LibVaipakam.Storage storage s) private view returns (uint16 lo, uint16 hi) {
        lo = s.flashCfg.minFeeBps == 0 ? DEFAULT_MIN_FEE_BPS : s.flashCfg.minFeeBps;
        hi = s.flashCfg.maxFeeBps == 0 ? DEFAULT_MAX_FEE_BPS : s.flashCfg.maxFeeBps;
    }

    function _maxSources(LibVaipakam.Storage storage s) private view returns (uint8) {
        uint8 m = s.flashCfg.maxSources;
        if (m != 0) return m;
        uint8 f = s.instantCfg.maxFills;
        return f == 0 ? DEFAULT_MAX_SOURCES : f;
    }
}
