// src/AggregatorAdapterImplementation.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {ERC4626Upgradeable} from "@openzeppelin/contracts-upgradeable/token/ERC20/extensions/ERC4626Upgradeable.sol";
import {UUPSUpgradeable} from "@openzeppelin/contracts/proxy/utils/UUPSUpgradeable.sol";
import {OwnableUpgradeable} from "@openzeppelin/contracts-upgradeable/access/OwnableUpgradeable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IPositionNFTSource} from "./interfaces/IPositionNFTSource.sol";
import {LibVaipakam} from "./libraries/LibVaipakam.sol";
import {LibHolderClaim, IHolderClaimDiamond} from "./libraries/LibHolderClaim.sol";
import {LibSwap} from "./libraries/LibSwap.sol";
import {LibVaultCommitmentTypes as T} from "./vault/LibVaultCommitmentTypes.sol";

/// @dev The adapter's own vault: it authorizes its commitments there.
interface IAdapterVaultCommit {
    function authorize(bytes32 commitment) external;
}

/**
 * @title  IVaipakamIntentSurface
 * @notice The minimal slice of the Vaipakam Diamond the aggregator adapter
 *         calls / reads. The adapter is an external contract acting as its own
 *         Vaipakam lender, so it talks to the Diamond through this typed
 *         interface rather than cross-facet `address(this).call`.
 */
interface IVaipakamIntentSurface {
    function setLenderIntent(
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 maxExposure,
        uint256 minRateBps,
        uint16 maxInitLtvBps,
        uint32 maxDurationDays,
        uint256 minFillAmount,
        bool requiresKeeperAuth,
        uint64 lendUntil,
        bool acceptsProRata,
        bool riskAndTermsConsent,
        LibVaipakam.IntentRateTerms calldata rate,
        uint64 validUntil
    ) external;

    function cancelLenderIntent(address lendingAsset, address collateralAsset, uint8 slot)
        external;

    function addLendingBalance(
        address lendingAsset,
        uint256 amount,
        uint256 renewCeiling,
        bool renewInterest,
        uint64 renewUntil,
        T.VaultProof calldata proof
    ) external;

    function getOrCreateUserVault(address user) external returns (address);

    function getUserVaultAddress(address user) external view returns (address);

    /// @dev #5003 — `outcome` 0 = paid now, 1 = queued as payout `payoutId`,
    ///      2 = kept free in the vault.
    function withdrawLendingBalance(
        address account,
        address lendingAsset,
        uint256 amount,
        address recipient,
        uint256 leastArrives
    ) external returns (uint8 outcome, uint256 payoutId);

    /// @dev #5003 — how much of a lending balance would be paid at once.
    function lendingBalancePayableNow(address account, address lendingAsset) external view returns (uint256);

    function getLendingBalance(address owner, address lendingAsset) external view returns (uint256);

    function getTrackedHolding(address user, address asset, uint256 tokenId) external view returns (uint256);

    function getLenderIntentLivePrincipal(
        address owner,
        address lendingAsset,
        address collateralAsset,
        uint8 slot
    ) external view returns (uint256);

    function isSanctionedAddress(address who) external view returns (bool);


    function openingSanctionsStatus(address who) external view returns (LibVaipakam.SanctionsRead);

    function claimAsLender(uint256 loanId) external;

    function claimAsLenderWithRetry(
        uint256 loanId,
        uint256 collateralAmount,
        LibSwap.AdapterCall[] calldata retryCalls
    ) external;

    function matchIntent(
        address lender,
        address lendingAsset,
        address collateralAsset,
        uint8 slot,
        uint256 counterpartyOfferId,
        uint256 fillAmount
    ) external returns (uint256 loanId);

    function rollIntentLoan(uint256 loanId) external returns (uint256 setAside);

    function recommitHeldToIntent(uint256 loanId) external returns (uint256 setAside);

    function getLenderIntent(
        address owner,
        address lendingAsset,
        address collateralAsset,
        uint8 slot
    ) external view returns (LibVaipakam.LenderIntent memory);

    function getLoanDetails(uint256 loanId)
        external
        view
        returns (LibVaipakam.Loan memory);

    function getOffer(uint256 offerId)
        external
        view
        returns (LibVaipakam.Offer memory);

    /// @dev Canonical KYC transaction value for a fill (lending + liquid
    ///      collateral, oracle-valued, 1e18) — the same value the accept path
    ///      applies; used to screen the real principal's KYC (#627).
    function calculateTransactionValueNumeraire(
        uint256 offerId,
        uint256 lendingAmount
    ) external view returns (uint256);

    /// @dev True when `user`'s KYC tier permits a transaction of `valueNumeraire`
    ///      (always true while KYC enforcement is disabled — the retail default).
    function meetsKYCRequirement(address user, uint256 valueNumeraire)
        external
        view
        returns (bool);

    /// @dev Pays the caller (`msg.sender`) any finalized interaction rewards
    ///      to an explicit delivery venue (RL-1). `deliverTo` is the
    ///      `LibVaipakam.RewardDelivery` enum (ABI uint8): 2 = Vault (the
    ///      only delivery since the payout rule; the adapter then withdraws
    ///      the credit to itself for {sweepToPrincipal}).
    function claimInteractionRewardsTo(uint8 deliverTo) external;

    function isAssetPaused(address asset) external view returns (bool);

    /// @dev #633 — the Diamond's global delegated-keeper pause flag.
    function keepersPaused() external view returns (bool);
    /// @dev #4325 — governance's per-address keeper stop.
    function isKeeperStopped(address keeper) external view returns (bool);

    function paused() external view returns (bool);

    /// @dev #3734 / #3864 — whether a new position may open: the network is
    ///      open and the Terms standing (for this adapter, its principal's)
    ///      is current.
    function mayOpen(address wallet) external view returns (bool);

    /// @dev #3734 / #3864 — reverts NetworkClosing while the network is
    ///      closing, else TermsNotAccepted naming this adapter's principal.
    function requireMayOpen(address wallet) external view;

    function getAggregatorAdapterVersion(address adapter)
        external
        view
        returns (uint256);

    function mandatoryAggregatorAdapterVersion() external view returns (uint256);
}

/**
 * @title  AggregatorAdapterImplementation
 * @author Vaipakam Developer Team
 * @notice #398 / #401 v1.5 — the outward **ERC-4626 lender adapter**. One
 *         instance per aggregator (deployed by `AggregatorAdapterFactoryFacet`
 *         as an `ERC1967Proxy` over this shared UUPS implementation). The
 *         adapter *is itself a Vaipakam lender*: a yield aggregator deposits the
 *         lending asset through the standard ERC-4626 face, and the adapter
 *         routes that capital into its own lending balance in the asset
 *         (`addLendingBalance`, #3811), which its one standing `LenderIntent`
 *         lends from: keepers match (`matchIntent`) and auto-roll
 *         (`rollIntentLoan`) it. Withdrawals pull un-lent capital back
 *         (`withdrawLendingBalance`).
 *
 * @dev    E1 single-principal, enforced at BOTH layers:
 *           - `deposit`/`mint` are restricted to the one `authorizedPrincipal`
 *             (both caller and receiver);
 *           - shares are **non-transferable** (only mint/burn) — otherwise the
 *             principal could transfer ERC-20 shares and re-create
 *             multi-principal exposure on one Vaipakam vault.
 *         The aggregator's retail depositors commingle *inside the aggregator*,
 *         off-Vaipakam. We adopt the ERC-4626 interface, never pooled custody.
 *
 *         NAV (`totalAssets`) is conservative: the idle lending balance (which
 *         already reflects collected + auto-rolled interest) + live principal
 *         marked at FACE minus a per-asset `haircutBps`; accrued-but-unpaid
 *         interest is excluded until a roll realizes it into idle.
 *         `maxWithdraw`/`maxRedeem` are capped to what can be paid in one
 *         transaction ({availableAssets}): capital out on live loans is
 *         illiquid until it repays, and idle capital past the platform's
 *         withdrawal limit waits ({requestWithdrawal}).
 *
 *         UUPS-upgradeable; owner = the Diamond. Routine upgrades are
 *         aggregator-pull (the factory's `upgradeAggregatorAdapter`); a
 *         governance mandate floor can force a critical fix. See
 *         docs/DesignsAndPlans/AggregatorAdapterV15Design.md.
 */
contract AggregatorAdapterImplementation is
    ERC4626Upgradeable,
    OwnableUpgradeable,
    UUPSUpgradeable
{
    using SafeERC20 for IERC20;

    /// @dev BPS denominator (matches `LibVaipakam.BASIS_POINTS`).
    uint16 internal constant BASIS_POINTS = 10_000;
    /// @dev Upper bound on the NAV haircut — a live-principal mark can be
    ///      discounted by at most 50%; a higher haircut would understate NAV
    ///      so severely it signals a misconfig.
    uint16 internal constant MAX_HAIRCUT_BPS = 5_000;

    /// @notice The Vaipakam Diamond (this adapter's `owner` + intent surface).
    address public diamond;
    /// @notice The single authorized aggregator — the only address that may
    ///         deposit/mint and the only permitted share holder.
    address public authorizedPrincipal;
    /// @notice The intent's collateral asset (the ERC-4626 `asset()` is the
    ///         lending asset). One adapter = one (lendingAsset, collateralAsset)
    ///         pair.
    address public collateralAsset;
    /// @notice Per-asset NAV haircut applied to live (outstanding) principal in
    ///         `totalAssets`. Governance-settable (owner = Diamond).
    uint16 public haircutBps;
    /// @notice The designated keeper that drives matching + auto-roll — but ONLY
    ///         through this adapter's `matchLoan` / `rollLoan` forwarders, never
    ///         the Diamond directly (the intent is keeper-gated and the adapter
    ///         grants no Diamond-level keeper authority). Routing through the
    ///         adapter is what lets every value-moving path screen the REAL
    ///         principal (#626 round-2 P1).
    address public keeper;
    /// @dev How many commitments this adapter has made for its own vault: the
    ///      part of each one's number that keeps it from repeating.
    uint256 private _commitCount;

    /// @notice Raised on a share transfer between non-zero holders (shares are
    ///         non-transferable to preserve the E1 single-principal property).
    error SharesNonTransferable();
    /// @notice Raised when a caller other than the authorized aggregator tries
    ///         to deposit/mint, or when the receiver isn't the principal.
    error NotAuthorizedPrincipal();
    /// @notice Raised when `haircutBps` is set above `MAX_HAIRCUT_BPS`.
    error HaircutTooHigh();
    /// @notice Raised on a zero-address constructor/init argument.
    error ZeroAddress();
    /// @notice Raised when the authorized principal is sanctioned and tries to
    ///         deposit new capital (Tier-1 — funding screens the REAL principal,
    ///         not the always-clean adapter address).
    error PrincipalSanctioned();
    /// @notice Raised when a withdraw/redeem caller, owner, or receiver isn't
    ///         the authorized principal (no approved-spender exit).
    error WithdrawNotPrincipal();
    /// @notice #5003 — part of the withdrawal would wait in the platform's
    ///         payout queue, so it cannot be paid in this transaction:
    ///         {requestWithdrawal} queues it.
    error WithdrawalWaits();
    /// @notice Raised when a match/roll forwarder caller is neither the
    ///         designated keeper nor the authorized principal.
    error NotKeeperOrPrincipal();
    /// @notice #633 — the Diamond's global delegated-keeper pause is active, so the
    ///         adapter's keeper cannot drive match/roll/claim through the adapter.
    error KeepersGloballyPaused();
    /// @notice #4325 — governance stopped this adapter's keeper address for
    ///         every account; the principal may name a new one ({setKeeper}).
    error KeeperStopped(address keeper);
    /// @notice Raised when the adapter is below a mandated upgrade floor and a
    ///         new deposit is attempted (upgrade-or-halt; exit stays open).
    error AdapterUpgradeRequired();
    /// @notice Raised when `initialize` is called by anyone other than the
    ///         Diamond (the factory deploy path) — blocks rogue adapter proxies.
    error NotDiamond();
    /// @notice Raised when `claimAndCompound` targets a loan this adapter is not
    ///         the lender-of-record on (a foreign position NFT dumped on it).
    error NotAdapterLoan();

    /// @notice Raised when `matchLoan`'s counterparty offer was posted by the
    ///         adapter's own principal — a self-trade the protocol forbids
    ///         (#626 round-9 P2).
    error SelfTrade();

    /// @notice Raised when the real principal's KYC tier doesn't permit a fill of
    ///         this value (#627). Inert on retail (KYC enforcement off → the
    ///         Diamond's `meetsKYCRequirement` short-circuits true).
    error PrincipalNotKYCd();

    /// @notice Raised when {sweepNFTToPrincipal} targets a Vaipakam protocol NFT
    ///         (the position-NFT facet) — the adapter's own lender position must
    ///         stay put, so protocol NFTs are never sweepable (#626 round-9 P2).
    error CannotSweepProtocolNFT();

    /// @notice #5003 — the principal took `assets` out of the lending balance:
    ///         on this contract now (`payoutId` 0), or waiting as the
    ///         platform's queued payout `payoutId`.
    event WithdrawalRequested(uint256 assets, uint256 payoutId);
    /// @notice The governance haircut was updated.
    event HaircutBpsSet(uint16 oldBps, uint16 newBps);
    /// @notice The principal wound the standing intent down (cancel + keeper off).
    event IntentWoundDown(address indexed principal);
    /// @notice #4325 — the principal named a new keeper for this adapter.
    event KeeperSet(address indexed previousKeeper, address indexed newKeeper);
    /// @notice A resolved-but-non-rollable loan's proceeds were claimed back into
    ///         the adapter and added back to the lending balance (re-entering idle/NAV).
    event LoanClaimedAndCompounded(uint256 indexed loanId, uint256 amount);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /**
     * @notice Initialize a freshly-deployed adapter proxy.
     * @dev Called once by the factory immediately after proxy deployment. Sets
     *      the Diamond as owner, records the principal + pair + haircut, and —
     *      acting as itself against the Diamond — registers the standing intent
     *      (keeper-gated) and authorizes the designated keeper for fills +
     *      auto-roll. The aggregator funds via {deposit} afterward.
     * @param diamondAddress     The Vaipakam Diamond.
     * @param principal          The single authorized aggregator.
     * @param lendingAsset       ERC-4626 underlying = the asset lent.
     * @param collateralAsset_   The collateral the intent accepts.
     * @param haircutBps_        Initial NAV haircut on live principal.
     * @param keeper_            The designated keeper authorized to fill +
     *                           auto-roll this adapter's intent.
     * @param name_              ERC-20 share name.
     * @param symbol_            ERC-20 share symbol.
     * @param intentMaxExposure  Intent bound: max live principal at once.
     * @param intentMinRateBps   Intent bound: APR floor.
     * @param intentMaxInitLtvBps Intent bound: init-LTV ceiling.
     * @param intentMaxDurationDays Intent bound: longest term.
     * @param intentMinFillAmount Intent bound: smallest slice.
     */
    function initialize(
        address diamondAddress,
        address principal,
        address lendingAsset,
        address collateralAsset_,
        uint16 haircutBps_,
        address keeper_,
        string memory name_,
        string memory symbol_,
        uint256 intentMaxExposure,
        uint256 intentMinRateBps,
        uint16 intentMaxInitLtvBps,
        uint32 intentMaxDurationDays,
        uint256 intentMinFillAmount
    ) external initializer {
        // #626 round-4 P2 — only the Diamond (the factory deploy path) may
        // initialize an adapter. The factory deploys the proxy from the Diamond's
        // context and calls `initialize` in the same transaction (after
        // registering the adapter, #3734), so `msg.sender == diamondAddress`. A rogue proxy over the shared impl
        // (msg.sender = attacker ≠ the real Diamond) is rejected.
        if (msg.sender != diamondAddress) revert NotDiamond();
        if (
            diamondAddress == address(0) ||
            principal == address(0) ||
            lendingAsset == address(0) ||
            collateralAsset_ == address(0)
        ) revert ZeroAddress();
        if (haircutBps_ > MAX_HAIRCUT_BPS) revert HaircutTooHigh();

        __ERC4626_init(IERC20(lendingAsset));
        __ERC20_init(name_, symbol_);
        __Ownable_init(diamondAddress); // Diamond owns the adapter (UUPS auth)

        diamond = diamondAddress;
        authorizedPrincipal = principal;
        collateralAsset = collateralAsset_;
        haircutBps = haircutBps_;
        _assignKeeper(keeper_);

        // Register the standing intent as ourselves, KEEPER-GATED. We grant NO
        // Diamond-level keeper authority: matching + auto-roll run ONLY through
        // this adapter's `matchLoan` / `rollLoan` forwarders (which call the
        // Diamond as the intent owner — the self-branch of the keeper gate — and
        // screen the real principal first). Keeper-gating the intent means no
        // external solver can fill it on the Diamond directly, so every
        // value-moving path passes through the principal screen (#626 round-2 P1).
        IVaipakamIntentSurface(diamondAddress).setLenderIntent(
            lendingAsset,
            collateralAsset_,
            LibVaipakam.PROTOCOL_INTENT_SLOT, // #3626 — a protocol-run intent uses slot 0 only
            intentMaxExposure,
            intentMinRateBps,
            intentMaxInitLtvBps,
            intentMaxDurationDays,
            intentMinFillAmount,
            true, // requiresKeeperAuth — only the owner (this adapter) may fill
            0, // lendUntil — none: a protocol-run intent lends without an end date (#3618)
            false, // acceptsProRata — full-term only, the committed-interest deal (#3619)
            true, // riskAndTermsConsent
            // #3635 A / #3713 — no market link; the floor is set by
            // governance (or the adapter's principal at setup), which already
            // chose it, so it carries the band acknowledgement. The
            // warnings mask still states where it sits.
            LibVaipakam.IntentRateTerms({linkKind: 0, linkMarginBps: 0, rateFarFromAverageAcknowledged: true}),
            uint64(block.timestamp) // validUntil — in-transaction, no queue to wait in (#3412)
        );
    }

    // ─── NAV (conservative-haircut mark) ────────────────────────────────────

    /// @inheritdoc ERC4626Upgradeable
    /// @dev One rule: everything the adapter owns in its lending asset.
    ///      - `held`: the adapter's tracked vault holding of the asset. That is
    ///        its lending balance (idle), every payment held for its lender
    ///        position on an open loan (partial repayments, periodic interest,
    ///        rental days, sale proceeds) until it is re-committed, and the
    ///        lender claim of a repaid or closed loan until it is rolled or
    ///        claimed. All of it is realized money, counted at face. The
    ///        adapter only ever holds the lender positions its own slot opens
    ///        (the Diamond refuses a position token moved to an adapter), so
    ///        nothing in that vault is owed to anyone else.
    ///      - `raw`: the asset sitting on this contract itself (a claim whose
    ///        re-fund was skipped, a wind-down, a kickback).
    ///      - live principal of the slot's open loans, marked at face less
    ///        `haircutBps`. A loan leaves live principal when it leaves the
    ///        active set (repaid, defaulted, liquidated, closed), and whatever
    ///        that close-out pays the adapter in the lending asset reaches its
    ///        vault in the same step, so the value moves from the marked part
    ///        to the realized part with no gap and is never counted twice.
    ///      What it does NOT count: interest accrued but not yet paid (it
    ///      enters at face when paid), and a close-out paid in the collateral
    ///      asset (an in-kind default), which has no price in this asset here;
    ///      the principal can sweep that collateral with {sweepToPrincipal}.
    ///      So a repayment raises NAV by the interest it pays plus the haircut
    ///      on the principal it returns, and the later roll or claim changes
    ///      nothing.
    ///      A liquid loan whose forced sale falls back (FallbackPending) is a
    ///      stated exception: it stays in the active set, so its principal
    ///      stays in live at face less the haircut, while the collateral waits
    ///      in the borrower's vault. What a later retry sale recovers in the
    ///      lending asset reaches the adapter's vault only at that claim. NAV
    ///      therefore does not track the fallback's real worth meanwhile, and
    ///      moves by the difference when the claim settles (down if the
    ///      recovery is short of the marked principal, up if it is more).
    ///      Every term is one read; no loop over loans.
    function totalAssets() public view override returns (uint256) {
        IVaipakamIntentSurface d = IVaipakamIntentSurface(diamond);
        address lend = asset();
        uint256 held = d.getTrackedHolding(address(this), lend, 0);
        uint256 raw = IERC20(lend).balanceOf(address(this));
        uint256 live = d.getLenderIntentLivePrincipal(
            address(this),
            lend,
            collateralAsset,
            LibVaipakam.PROTOCOL_INTENT_SLOT
        );
        uint256 riskAdjustedLive =
            (live * (BASIS_POINTS - haircutBps)) / BASIS_POINTS;
        return held + raw + riskAdjustedLive;
    }

    /// @notice Idle (un-lent) capital: the adapter's lending
    ///         balance in its asset (#3811), which only its one slot lends.
    function idleAssets() public view returns (uint256) {
        return IVaipakamIntentSurface(diamond).getLendingBalance(address(this), asset());
    }

    /// @notice #5003 — what a withdrawal could pay in one transaction now:
    ///         the asset already on this contract, plus the part of the idle
    ///         balance the platform pays at once. The platform's withdrawal
    ///         limit can make a larger amount wait: {requestWithdrawal} queues
    ///         it, and once it is released it is on this contract.
    function availableAssets() public view returns (uint256) {
        uint256 raw = IERC20(asset()).balanceOf(address(this));
        try IVaipakamIntentSurface(diamond).lendingBalancePayableNow(address(this), asset()) returns (uint256 now_) {
            return raw + now_;
        } catch {
            // A limit the platform cannot read pays nothing from the balance.
            return raw;
        }
    }

    /// @inheritdoc ERC4626Upgradeable
    /// @dev Capped to {availableAssets} — capital out on live loans is
    ///      illiquid until it repays + rolls back to idle, and idle capital
    ///      past the platform's withdrawal limit waits.
    function maxWithdraw(address owner)
        public
        view
        override
        returns (uint256)
    {
        // #626 round-5/6 P2 — mirror the conditions under which `_withdraw`
        // reverts (the sanctioned principal's funds-out screen here; a pause
        // and the withdrawal limit in {availableAssets}), so routers don't
        // read a non-zero availability that would then revert.
        if (_withdrawalsBlocked()) return 0;
        uint256 byShares = super.maxWithdraw(owner);
        uint256 available = availableAssets();
        return byShares < available ? byShares : available;
    }

    /// @inheritdoc ERC4626Upgradeable
    function maxRedeem(address owner) public view override returns (uint256) {
        if (_withdrawalsBlocked()) return 0;
        uint256 byShares = super.maxRedeem(owner);
        uint256 availableShares = convertToShares(availableAssets()); // rounds down
        return byShares < availableShares ? byShares : availableShares;
    }

    /// @inheritdoc ERC4626Upgradeable
    /// @dev #626 Codex P2 — advertise 0 for any receiver other than the
    ///      principal, AND 0 whenever a deposit would revert because funding the
    ///      intent isn't currently possible (wound down, asset paused, or below
    ///      a mandated upgrade floor) — ERC-4626 routers read this before
    ///      depositing.
    function maxDeposit(address receiver)
        public
        view
        override
        returns (uint256)
    {
        if (receiver != authorizedPrincipal || !_fundingOpen()) return 0;
        return super.maxDeposit(receiver);
    }

    /// @inheritdoc ERC4626Upgradeable
    function maxMint(address receiver) public view override returns (uint256) {
        if (receiver != authorizedPrincipal || !_fundingOpen()) return 0;
        return super.maxMint(receiver);
    }

    // ─── Deposit / withdraw — route through the intent layer ────────────────

    /// @dev Gate to the single authorized principal, then pull + mint via OZ,
    ///      then deploy the pulled assets into the standing intent.
    /// @inheritdoc ERC4626Upgradeable
    /// @dev #3734 / #3864 — a deposit is new lending: while the network is
    ///      closing it is refused with the Diamond's `NetworkClosing(since)`,
    ///      and while the principal is not current on the Terms with
    ///      `TermsNotAccepted(principal, version)`, ahead of the limit check
    ///      (whose `maxDeposit` is 0 then, as the standard requires).
    function deposit(uint256 assets, address receiver) public override returns (uint256) {
        _requireMayOpenForNewLending();
        return super.deposit(assets, receiver);
    }

    /// @inheritdoc ERC4626Upgradeable
    /// @dev #3734 — as {deposit}.
    function mint(uint256 shares, address receiver) public override returns (uint256) {
        _requireMayOpenForNewLending();
        return super.mint(shares, receiver);
    }

    function _deposit(
        address caller,
        address receiver,
        uint256 assets,
        uint256 shares
    ) internal override {
        if (caller != authorizedPrincipal || receiver != authorizedPrincipal) {
            revert NotAuthorizedPrincipal();
        }
        // #626 round-1 P1 — Tier-1 sanctions screen on the REAL principal. The
        // Diamond's `addLendingBalance` gate only sees `msg.sender == this`
        // (always clean), so a sanctioned aggregator could otherwise fund new
        // capital through its clean adapter. (Withdraw stays open — Tier-2.)
        _screenPrincipal();
        // #626 round-2 P1 — enforce the mandatory upgrade floor on new deposits
        // (upgrade-or-halt). `addLendingBalance` doesn't know the adapter version,
        // so check it here; the asset-pause case is enforced downstream by
        // `addLendingBalance` itself, and `maxDeposit` advertises 0 while the
        // adapter's slot is wound down.
        _requireUpToDate();
        // OZ: safeTransferFrom(caller -> this, assets) + _mint(receiver, shares).
        super._deposit(caller, receiver, assets, shares);
        // Deploy the just-pulled assets into the adapter's lending balance
        // (Diamond pulls this -> our vault, liens it as idle capital).
        _addToBalance(asset(), assets);
    }

    /// @dev Add `amount` held by this adapter to its lending balance (#3811).
    ///      The Diamond takes any free balance already in the adapter's vault
    ///      first and pulls only the rest; whatever that left here is added in
    ///      a second call (the vault's free balance is spent by then, so it is
    ///      pulled), so every token the adapter holds for NAV ends up in the
    ///      balance. The allowance is cleared after.
    function _addToBalance(address lend, uint256 amount) private {
        IVaipakamIntentSurface d = IVaipakamIntentSurface(diamond);
        uint256 before = IERC20(lend).balanceOf(address(this));
        IERC20(lend).forceApprove(diamond, amount);
        _addCommitted(d, lend, amount, false);
        uint256 pulled = before - IERC20(lend).balanceOf(address(this));
        if (pulled < amount) {
            uint256 left = amount - pulled;
            IERC20(lend).forceApprove(diamond, left);
            _addCommitted(d, lend, left, false);
        }
        IERC20(lend).forceApprove(diamond, 0);
    }

    /// @dev #3379 B3 part 2c-3a — add `amount` of `lend` to the adapter's
    ///      lending balance under the adapter's own `LendingBalance`
    ///      commitment: the adapter owns its vault, so it authorizes the
    ///      commitment there and sends the add with the call proof, in this
    ///      transaction. Renewals open without bound or end date: the adapter's
    ///      own keeper or principal runs its rolls and re-commits
    ///      (`rollLoan`, `recommitHeld`), and the vault renews only what a
    ///      loan its balance funded returned. `tolerant`: a refused add (or no vault yet) leaves the
    ///      tokens here, sweepable, instead of reverting; an authorization
    ///      left unused names only this one-off commitment and ends with the
    ///      transaction.
    function _addCommitted(IVaipakamIntentSurface d, address lend, uint256 amount, bool tolerant) private {
        address v = tolerant ? d.getUserVaultAddress(address(this)) : d.getOrCreateUserVault(address(this));
        if (v == address(0)) return;
        // The count never repeats, so two equal adds never share a commitment.
        uint256 nonce = uint256(keccak256(abi.encode(block.number, lend, amount, ++_commitCount)));
        IAdapterVaultCommit(v).authorize(
            T.structHash(
                T.KIND_LENDING_BALANCE,
                abi.encode(nonce, block.timestamp, lend, uint256(0), amount, type(uint256).max, true, type(uint64).max)
            )
        );
        T.VaultProof memory proof =
            T.VaultProof({proof: T.PROOF_CALL, nonce: nonce, deadline: block.timestamp, sig: ""});
        if (!tolerant) {
            d.addLendingBalance(lend, amount, type(uint256).max, true, type(uint64).max, proof);
            return;
        }
        try d.addLendingBalance(lend, amount, type(uint256).max, true, type(uint64).max, proof) {} catch {}
    }

    /// @notice #5003 — Principal-only: take `assets` of the idle balance out
    ///         of the lending balance to this contract, waiting in the
    ///         platform's payout queue where the withdrawal limit asks for it.
    ///         No share is burned and NAV is unchanged: the amount counts
    ///         while it waits in the adapter's vault and once it is here. When
    ///         it is released (anyone may release a payout past its time) it
    ///         is part of {availableAssets}, and {withdraw} or {redeem} pays
    ///         it out. It is no longer lent meanwhile.
    /// @return payoutId The queued payout's id, 0 when it arrived at once.
    function requestWithdrawal(uint256 assets) external returns (uint256 payoutId) {
        if (msg.sender != authorizedPrincipal) revert NotAuthorizedPrincipal();
        _screenPrincipalForExit();
        // No least is asked for: what arrives is counted by this contract's
        // own balance, and a waiting payout it could not lower or cancel would
        // be stuck if the token came to charge on transfer.
        (, payoutId) = IVaipakamIntentSurface(diamond).withdrawLendingBalance(address(this), asset(), assets, address(this), 0);
        emit WithdrawalRequested(assets, payoutId);
    }

    /// @dev Pay from the asset already on this contract first, then pull the
    ///      rest of the un-lent capital back from the intent (Diamond ->
    ///      this), then burn + transfer to the receiver via OZ. `maxWithdraw`
    ///      already bounds `assets` to what is paid at once, so the pull
    ///      covers the transfer; one that would wait reverts whole.
    function _withdraw(
        address caller,
        address receiver,
        address owner,
        uint256 assets,
        uint256 shares
    ) internal override {
        // #626 Codex P2 — the share token is non-transferable, but ERC-4626
        // `withdraw`/`redeem` would still let an ERC-20-APPROVED spender pull
        // idle assets to an arbitrary receiver, re-creating multi-principal
        // exposure. Require all three roles to be the principal.
        if (
            caller != authorizedPrincipal ||
            owner != authorizedPrincipal ||
            receiver != authorizedPrincipal
        ) {
            revert WithdrawNotPrincipal();
        }
        // #626 round-3 P1 — funds-OUT to a sanctioned principal is a Tier-1
        // violation (same as `claimAsLender`). The Diamond-side
        // `withdrawLendingBalance` gate only sees the clean adapter, so
        // screen the REAL principal here. Funds stay locked (not released to an
        // OFAC-listed wallet) until the screen clears.
        _screenPrincipalForExit();
        // The adapter is its balance's own account, so it withdraws its own
        // capital (`account` = this adapter, which manages itself).
        uint256 raw = IERC20(asset()).balanceOf(address(this));
        if (assets > raw) {
            // The receiver is paid exactly `assets`, so all of the rest has
            // to arrive.
            (uint8 outcome,) = IVaipakamIntentSurface(diamond).withdrawLendingBalance(
                address(this), asset(), assets - raw, address(this), assets - raw
            );
            if (outcome != 0) revert WithdrawalWaits();
        }
        super._withdraw(caller, receiver, owner, assets, shares);
    }

    // ─── E1 — non-transferable shares ───────────────────────────────────────

    /// @dev Permit only mint (`from == 0`) and burn (`to == 0`). Any
    ///      holder→holder transfer reverts — the share layer must stay
    ///      single-principal (gating deposits alone is insufficient).
    function _update(
        address from,
        address to,
        uint256 value
    ) internal override {
        if (from != address(0) && to != address(0)) {
            revert SharesNonTransferable();
        }
        super._update(from, to, value);
    }

    // ─── Keeper-driven matching + auto-roll (screened forwarders) ───────────

    /// @dev Caller must be the designated keeper or the principal.
    function _onlyKeeperOrPrincipal() private view {
        if (msg.sender == authorizedPrincipal) return; // principal always allowed
        if (msg.sender != keeper) revert NotKeeperOrPrincipal();
        // #633 — the delegated KEEPER path honours the Diamond's global keeper
        // pause (the adapter's keeper is authorized on the adapter, not via the
        // Diamond's per-loan keeper system, so it would otherwise bypass it). The
        // principal acting for itself is never gated by the keeper pause.
        if (IVaipakamIntentSurface(diamond).keepersPaused()) {
            revert KeepersGloballyPaused();
        }
        // #4325 — the adapter's keeper is stored here, not in the Diamond's
        // delegation records, so it asks the Diamond's stop list itself.
        if (IVaipakamIntentSurface(diamond).isKeeperStopped(msg.sender)) {
            revert KeeperStopped(msg.sender);
        }
    }

    /// @notice #4325 — the principal names the keeper that drives this
    ///         adapter's matching and auto-roll, for example after
    ///         governance stopped the old one. Only the principal; the new
    ///         keeper gains no power beyond this adapter's forwarders, and a
    ///         stopped address is refused.
    function setKeeper(address newKeeper) external {
        if (msg.sender != authorizedPrincipal) revert NotAuthorizedPrincipal();
        address previous = keeper;
        _assignKeeper(newKeeper);
        emit KeeperSet(previous, newKeeper);
    }

    /// @dev The one rule for who may be the keeper, at set-up and on a later
    ///      change: a real address that governance has not stopped. A stop that
    ///      comes later is asked at every step the keeper sends
    ///      ({_onlyKeeperOrPrincipal}).
    function _assignKeeper(address newKeeper) private {
        if (newKeeper == address(0)) revert ZeroAddress();
        if (IVaipakamIntentSurface(diamond).isKeeperStopped(newKeeper)) revert KeeperStopped(newKeeper);
        keeper = newKeeper;
    }

    /// @dev Tier-1 screen on the REAL aggregator. Routing match/roll through the
    ///      adapter (which knows the principal) is the only way to screen it —
    ///      the Diamond only ever sees `msg.sender == adapter` (always clean).
    function _screenPrincipal() private view {
        if (_openingBlocked(authorizedPrincipal)) revert PrincipalSanctioned();
    }

    /// @dev The screen for the principal's own withdrawal and sweeps: a flagged
    ///      principal is refused, and while the list cannot be read only one
    ///      confirmed flagged earlier is (PLT-065: a wallet's own withdrawal
    ///      stays open).
    function _screenPrincipalForExit() private view {
        if (IVaipakamIntentSurface(diamond).isSanctionedAddress(authorizedPrincipal)) {
            revert PrincipalSanctioned();
        }
    }

    /// @dev PLT-065 — the Diamond's strict OPENING screen, read through its
    ///      external view: refused when the screen is set and `who` is
    ///      flagged OR the screen cannot be read. An unset screen passes. Used
    ///      on every row that lends anew (fund, match, roll, re-fund); the
    ///      withdrawal row asks {_screenPrincipalForExit}, so an outage never traps
    ///      the principal's capital.
    function _openingBlocked(address who) private view returns (bool) {
        return IVaipakamIntentSurface(diamond).openingSanctionsStatus(who) != LibVaipakam.SanctionsRead.Clean;
    }

    /// @notice Keeper/principal: fill this adapter's intent against an on-chain
    ///         borrower offer. Routed through the adapter (calling `matchIntent`
    ///         as the intent owner, the keeper-gate self-branch) so the REAL
    ///         principal is sanctions-screened before new lending — closing the
    ///         clean-adapter bypass (#626 round-2 P1).
    function matchLoan(uint256 counterpartyOfferId, uint256 fillAmount)
        external
        returns (uint256 loanId)
    {
        _onlyKeeperOrPrincipal();
        _screenCaller(); // #626 round-6 P2 — screen the keeper, not just the principal
        _screenPrincipal();
        _requireUpToDate();
        // #626 round-9 P2 — preserve the protocol's self-trade guard. The Diamond
        // sees `lender == adapter` and only knows `borrower == offer.creator`, so
        // its `lender == borrower` check can't fire when the adapter's own
        // principal posted the borrower offer. Screen it here: a principal lending
        // (via the adapter) to itself is the self-loan / reward-denominator
        // pollution the self-trade ADR closed.
        if (
            IVaipakamIntentSurface(diamond)
                .getOffer(counterpartyOfferId)
                .creator == authorizedPrincipal
        ) revert SelfTrade();
        // #627 — screen the REAL principal's KYC. The match path resolves the
        // lender as this (clean) adapter, so the Diamond's threshold KYC check in
        // OfferAcceptFacet is applied to the adapter, not the aggregator that
        // controls the capital. Screen the principal here at the EXACT accept-path
        // valuation. Inert on retail (KYC enforcement off → always true); the
        // industrial fork's downgraded/insufficient aggregator is blocked just as
        // a direct lender address would be.
        uint256 kycValue = IVaipakamIntentSurface(diamond)
            .calculateTransactionValueNumeraire(counterpartyOfferId, fillAmount);
        if (
            !IVaipakamIntentSurface(diamond).meetsKYCRequirement(
                authorizedPrincipal,
                kycValue
            )
        ) revert PrincipalNotKYCd();
        address lend = asset();
        // #626 round-6 P2 — `matchIntent` records `msg.sender` (this adapter) as
        // `loan.matcher`, so a matcher LIF kickback paid in the LENDING asset would
        // land raw on the adapter, outside `totalAssets()`. Capture the delta and
        // re-lien it into idle so it re-enters NAV. (The kickback is paid in VPFI
        // today — `LibVPFIDiscount`, a non-underlying token — so this delta is
        // normally 0 and that VPFI is recovered via {sweepToPrincipal}; the delta
        // capture makes the adapter robust if a same-asset kickback path is ever
        // added.)
        uint256 before = IERC20(lend).balanceOf(address(this));
        loanId = IVaipakamIntentSurface(diamond).matchIntent(
            address(this),
            lend,
            collateralAsset,
            LibVaipakam.PROTOCOL_INTENT_SLOT,
            counterpartyOfferId,
            fillAmount
        );
        uint256 kickback = IERC20(lend).balanceOf(address(this)) - before;
        if (kickback > 0) _addToBalance(lend, kickback);
    }

    /// @notice Keeper/principal: auto-roll a repaid adapter loan (re-lien its
    ///         proceeds into the intent). Same principal-screen as `matchLoan` —
    ///         re-committing proceeds is new lending, so a sanctioned aggregator
    ///         cannot keep compounding through the clean adapter.
    /// @return setAside What went into the lending balance (the Diamond's
    ///         figure); the rest stays free in the adapter's vault.
    function rollLoan(uint256 loanId) external returns (uint256 setAside) {
        _onlyKeeperOrPrincipal();
        _screenCaller(); // #626 round-6 P2 — screen the keeper, not just the principal
        _screenPrincipal();
        _requireUpToDate();
        return IVaipakamIntentSurface(diamond).rollIntentLoan(loanId);
    }

    /// @notice Keeper/principal: re-commit what is held for an OPEN adapter
    ///         loan (an interest payment, rental days, sale proceeds) back into
    ///         the intent, so it can be lent again before the loan ends. The
    ///         loan runs on. Same gates as {rollLoan}: re-committing is new
    ///         lending. Moves nothing out of the adapter's vault, so NAV is
    ///         unchanged (the held part is counted at face before and after).
    /// @return setAside What went into the lending balance, as {rollLoan}.
    function recommitHeld(uint256 loanId) external returns (uint256 setAside) {
        _onlyKeeperOrPrincipal();
        _screenCaller();
        _screenPrincipal();
        _requireUpToDate();
        return IVaipakamIntentSurface(diamond).recommitHeldToIntent(loanId);
    }

    // ─── Principal wind-down + recovery (#626 Codex P1/P2) ──────────────────

    /// @notice Principal-only: wind the standing intent down by cancelling it.
    ///         An inactive intent blocks both `matchLoan` (matchIntent rejects
    ///         inactive) and `rollLoan` (rollIntentLoan rejects a cancelled
    ///         intent), so no keeper can re-deploy returned capital while the
    ///         aggregator exits. The intent is keyed to the adapter, so this
    ///         gated forwarder is the only way for the principal to cancel it.
    ///         Idle capital is withdrawn as live loans mature.
    function windDownIntent() external {
        if (msg.sender != authorizedPrincipal) revert NotAuthorizedPrincipal();
        IVaipakamIntentSurface(diamond).cancelLenderIntent(
            asset(),
            collateralAsset,
            LibVaipakam.PROTOCOL_INTENT_SLOT
        );
        emit IntentWoundDown(authorizedPrincipal);
    }

    /// @notice Keeper/principal: claim a RESOLVED-but-non-rollable adapter loan's
    ///         proceeds back into the adapter and best-effort re-fund them into
    ///         the intent so they re-enter idle (and thus NAV + redeemable value).
    /// @dev    #626 rounds 1-3. `rollIntentLoan` only handles clean repaid loans;
    ///         a default / fallback / paused-asset / cancelled-intent loan settles
    ///         via the normal lender claim, whose proceeds are owed to the
    ///         lender-NFT owner — this adapter.
    ///         - round-3 P1: gated to keeper/principal (NOT permissionless) and
    ///           takes `retryCalls` → uses `claimAsLenderWithRetry`. A
    ///           `FallbackPending` loan with an EMPTY retry list finalizes the
    ///           fallback distribution, forfeiting a viable swap-retry recovery;
    ///           letting the keeper supply retry calls (and barring randoms from
    ///           force-finalizing) preserves it. `collateralAmount` is the amount
    ///           those routes were quoted for (`previewForcedSale`, kind
    ///           `FallbackRetry`). A call with routes sells or
    ///           reverts whole. Pass 0 and an empty array to take the
    ///           collateral, or for a clean Repaid/Defaulted claim.
    ///         - round-3 P2 + round-1/2: the re-fund is gated by the SAME checks
    ///           as `rollLoan` (real-principal sanctions + mandatory-floor) AND
    ///           best-effort (`try`/`catch` for wound-down / paused). If any
    ///           gate is closed the proceeds stay in the adapter, recoverable by
    ///           the principal via {sweepToPrincipal}. The claim itself ALWAYS
    ///           executes (recovery is never blocked).
    function claimAndCompound(
        uint256 loanId,
        uint256 collateralAmount,
        LibSwap.AdapterCall[] calldata retryCalls
    ) external {
        _onlyKeeperOrPrincipal();
        // #626 round-4 P2 — only this adapter's OWN intent loans may be claimed
        // here (the adapter is their lender-of-record). A foreign lender-position
        // NFT transferred onto the adapter must not let its proceeds be absorbed
        // into this aggregator's intent/NAV.
        if (
            IVaipakamIntentSurface(diamond).getLoanDetails(loanId).lender !=
            address(this)
        ) revert NotAdapterLoan();
        address lend = asset();
        // #3205 part 2 — the claim pays this adapter's Vaipakam vault as free
        // money; the one holder-claim rule withdraws exactly that credit here
        // (the lending asset, and in-kind collateral, which then sits in the
        // adapter for {sweepToPrincipal}) and measures what arrived.
        uint256 recovered = LibHolderClaim.claimAsLender(diamond, loanId, collateralAmount, retryCalls).principal;
        if (recovered > 0) {
            // Re-commit is new lending — apply the SAME gates as `rollLoan`
            // (real-principal sanctions + mandatory-floor + #626 round-7 P2: the
            // CALLER, since the Diamond only sees the clean adapter, mirroring
            // `_screenCaller()` on match/roll). If any is closed, or the intent is
            // wound down / asset paused, skip the re-fund and leave the proceeds
            // sweepable by the principal. The CLAIM itself always ran above —
            // recovery is never blocked (Tier-2 close-out).
            bool gatesOpen = !_openingBlocked(authorizedPrincipal) &&
                !_openingBlocked(msg.sender) &&
                !_belowMandatoryFloor() &&
                // #3734 / #3864 — the re-fund is new lending, so it needs the
                // network open and the principal current on the Terms; the
                // claim itself never does.
                IVaipakamIntentSurface(diamond).mayOpen(address(this));
            // The adapter's slot must still be active: a wound-down adapter
            // keeps its proceeds here for {sweepToPrincipal}.
            // The claim just moved the vault's free balance here, so the
            // add pulls it all back from this adapter; anything left stays
            // sweepable.
            if (gatesOpen && _fundingOpen()) {
                IERC20(lend).forceApprove(diamond, recovered);
                _addCommitted(IVaipakamIntentSurface(diamond), lend, recovered, true);
                IERC20(lend).forceApprove(diamond, 0); // clear approval
            }
        }
        emit LoanClaimedAndCompounded(loanId, recovered);
    }

    /// @notice Principal-only: sweep any raw `token` balance sitting in the
    ///         adapter (not in the intent) to the principal — including
    ///         COLLATERAL-token proceeds from an in-kind default claim (#626
    ///         round-2 P2), and lending-asset proceeds that couldn't be re-funded
    ///         during a wind-down. A lending-asset balance here IS counted in
    ///         `totalAssets`, so sweeping it lowers NAV by exactly what the
    ///         principal receives, with no shares burned. The adapter is
    ///         single-principal (it owns 100% of the non-transferable shares),
    ///         so no other shareholder is affected; an aggregator that sweeps
    ///         must account for the swept amount itself. A collateral-asset
    ///         balance is not counted, so sweeping it leaves NAV unchanged.
    function sweepToPrincipal(address token) external {
        if (msg.sender != authorizedPrincipal) revert NotAuthorizedPrincipal();
        // #626 round-3 P1 — funds-OUT to the principal: screen it (Tier-1). The
        // recovered value reached the adapter as the clean claimant, so the
        // Diamond's funds-out gate never saw the real principal; block release
        // to an OFAC-listed wallet here.
        _screenPrincipalForExit();
        uint256 bal = IERC20(token).balanceOf(address(this));
        if (bal > 0) IERC20(token).safeTransfer(authorizedPrincipal, bal);
    }

    /// @notice Principal-only: recover a FOREIGN ERC721 that landed on the adapter
    ///         via a non-safe `transferFrom`. A safe transfer here is refused:
    ///         the adapter answers no receiver question, and its own lender
    ///         positions are minted to it without one.
    /// @dev    #626 round-9 P2 — the adapter is ERC20-on-ERC20 with no NFT use, so
    ///         any ERC721 here is unwanted. Vaipakam PROTOCOL NFTs (the position-
    ///         NFT facet, `nft == diamond`) are NOT sweepable: the adapter's own
    ///         lender-position NFT is the claim it settles via {claimAndCompound}
    ///         and must stay put. Every other (non-protocol) NFT is returned to
    ///         the principal. Screened (Tier-1 funds/asset-out to the principal).
    function sweepNFTToPrincipal(address nft, uint256 tokenId) external {
        if (msg.sender != authorizedPrincipal) revert NotAuthorizedPrincipal();
        if (_isPositionNFT(nft)) revert CannotSweepProtocolNFT();
        _screenPrincipalForExit();
        // #626 round-10 P3 — plain `transferFrom`, not `safeTransferFrom`: the
        // principal may be an aggregator CONTRACT without `onERC721Received`, and
        // a safe transfer would revert and strand the very NFT we're recovering.
        // The destination is the principal's own explicitly-requested address, so
        // the safe-transfer acceptance check buys nothing here.
        IERC721(nft).transferFrom(address(this), authorizedPrincipal, tokenId);
    }

    /// @notice Keeper/principal: claim the adapter's finalized interaction
    ///         rewards. Loans opened through the adapter set `loan.lender ==
    ///         adapter`, so lender-side VPFI emissions accrue under the adapter;
    ///         `claimInteractionRewards` pays `msg.sender`, so only the adapter
    ///         (as the lender-of-record) can collect them.
    /// @dev    #626 round-9 P3 — the claimed VPFI lands raw on the adapter and is
    ///         forwarded to the principal via {sweepToPrincipal} (the principal's
    ///         earned yield; not part of the underlying-denominated NAV).
    ///         A reward is always paid into the claimant's vault (payout
    ///         rule, 2026-11-19), so the adapter withdraws exactly what the
    ///         claim credited to itself, where {sweepToPrincipal} reaches it.
    function claimInteractionRewards() external {
        _onlyKeeperOrPrincipal();
        IHolderClaimDiamond d = IHolderClaimDiamond(diamond);
        address vpfi = d.getVPFIToken();
        uint256 before = d.getDepositoryHolding(address(this), vpfi, 0);
        IVaipakamIntentSurface(diamond).claimInteractionRewardsTo(
            uint8(LibVaipakam.RewardDelivery.Vault)
        );
        LibHolderClaim.withdrawCredit(d, uint8(LibVaipakam.AssetType.ERC20), vpfi, 0, before);
    }

    /// @dev #3205 — a Vaipakam position NFT: the PositionNFT core the Diamond
    ///      records (the core mints, and is the token contract), or the
    ///      Diamond itself (kept so a pre-#3205 reading cannot slip through).
    function _isPositionNFT(address nft) private view returns (bool) {
        return nft == diamond || nft == IPositionNFTSource(diamond).positionNFT();
    }

    // ─── Governance ─────────────────────────────────────────────────────────

    /// @notice Update the NAV haircut on live principal. owner = Diamond, so
    ///         this is governance-gated (called via a Diamond facet).
    function setHaircutBps(uint16 newBps) external onlyOwner {
        if (newBps > MAX_HAIRCUT_BPS) revert HaircutTooHigh();
        uint16 old = haircutBps;
        haircutBps = newBps;
        emit HaircutBpsSet(old, newBps);
    }

    // ─── UUPS ───────────────────────────────────────────────────────────────

    /// @dev owner = Diamond; the factory's `upgradeAggregatorAdapter` triggers
    ///      the UUPS `upgradeToAndCall` through the Diamond (the owner).
    function _authorizeUpgrade(address) internal override onlyOwner {}

    // ─── helpers ────────────────────────────────────────────────────────────

    /// @dev True when a NEW deposit would fund the intent: at/above any
    ///      mandatory-upgrade floor, intent active, and neither asset paused.
    ///      Used by `maxDeposit`/`maxMint` to advertise 0 when a deposit can't
    ///      succeed.
    function _fundingOpen() private view returns (bool) {
        if (_belowMandatoryFloor()) return false;
        IVaipakamIntentSurface d = IVaipakamIntentSurface(diamond);
        // #626 round-5 P2 — a global Diamond pause makes `addLendingBalance`
        // (`whenNotPaused`) revert, so advertise 0 during an incident pause.
        if (d.paused()) return false;
        // #626 round-4 P2 — a sanctioned principal can't deposit (`_deposit`
        // reverts), so advertise 0.
        if (_openingBlocked(authorizedPrincipal)) return false;
        // #3734 / #3864 — funding is new lending: the network must be open
        // and the principal current on the Terms.
        if (!d.mayOpen(address(this))) return false;
        if (!d.getLenderIntent(address(this), asset(), collateralAsset, LibVaipakam.PROTOCOL_INTENT_SLOT).active) {
            return false;
        }
        if (d.isAssetPaused(asset()) || d.isAssetPaused(collateralAsset)) {
            return false;
        }
        return true;
    }

    /// @dev #3734 / #3864 — refuse new lending while the network is closing
    ///      (NetworkClosing), else while the principal is not current on the
    ///      Terms (naming the principal). A pause or a version below the
    ///      mandatory floor keeps its own refusal, so it is left to the usual
    ///      path.
    function _requireMayOpenForNewLending() private view {
        IVaipakamIntentSurface d = IVaipakamIntentSurface(diamond);
        if (_belowMandatoryFloor() || d.paused()) return;
        d.requireMayOpen(address(this));
    }

    /// @dev True when a mandatory upgrade floor is set and this adapter is below
    ///      it. New activity (deposit / match / roll) halts until migrated;
    ///      exit + recovery (withdraw / claim / sweep / wind-down) stay open.
    function _belowMandatoryFloor() private view returns (bool) {
        IVaipakamIntentSurface d = IVaipakamIntentSurface(diamond);
        uint256 floor = d.mandatoryAggregatorAdapterVersion();
        return floor > 0 && d.getAggregatorAdapterVersion(address(this)) < floor;
    }

    /// @dev Revert if below a mandated upgrade floor (upgrade-or-halt).
    function _requireUpToDate() private view {
        if (_belowMandatoryFloor()) revert AdapterUpgradeRequired();
    }

    /// @dev True when every withdraw/redeem would revert, so
    ///      `maxWithdraw`/`maxRedeem` advertise 0 (#626 round-5/6 P2): the
    ///      principal is flagged (`_withdraw` runs the funds-out screen). A
    ///      pause is not one: what is on this contract still leaves, and
    ///      {availableAssets} counts none of the lending balance until the
    ///      escape opens.
    function _withdrawalsBlocked() private view returns (bool) {
        return IVaipakamIntentSurface(diamond).isSanctionedAddress(authorizedPrincipal);
    }

    /// @dev Tier-1 screen on the CALLER of a new-lending forwarder (#626 round-6
    ///      P2). The keeper-callable forwarders call `matchIntent`/`rollIntentLoan`
    ///      as the adapter, so the Diamond's own `msg.sender` sanctions gate only
    ///      ever sees the clean adapter — never the external keeper. Screen the
    ///      keeper here so a keeper that becomes sanctioned cannot originate new
    ///      adapter loans (a direct `matchIntent` call would reject it).
    function _screenCaller() private view {
        if (_openingBlocked(msg.sender)) revert PrincipalSanctioned();
    }
}
