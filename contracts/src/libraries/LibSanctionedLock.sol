// src/libraries/LibSanctionedLock.sol
// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.29;

import {LibVaipakam} from "./LibVaipakam.sol";
import {LibFacet} from "./LibFacet.sol";
import {LibVaultOutflow} from "./LibVaultOutflow.sol";
import {OutflowReason, VaultOutflowTypes} from "../vault/VaultOutflowTypes.sol";
import {LibDelivery} from "./LibDelivery.sol";
import {LibVaultArrival} from "./LibVaultArrival.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {LibPositionNFT} from "./LibPositionNFT.sol";
import {VaultFactoryFacet} from "../facets/VaultFactoryFacet.sol";
import {IVaipakamErrors} from "../interfaces/IVaipakamErrors.sol";

/**
 * @title  LibSanctionedLock
 * @author Vaipakam Developer Team
 * @notice #821 — wraps a wind-down close-out's deposit into a sanctioned
 *         recipient's OWN vault so the close-out completes (the unflagged
 *         counterparty is made whole) while the flagged party's share stays
 *         LOCKED until the sanction clears.
 *
 * @dev    Usage at each close-out deposit site (`repayLoan`, `triggerDefault`,
 *         HF-liquidation, `cancelOffer` refund, …):
 *
 *           LibSanctionedLock.begin(s, recipient);
 *           <existing deposit into `recipient`'s vault>;   // screen now exempt
 *           LibSanctionedLock.end(s);
 *           LibSanctionedLock.noteLocked(recipient, loanId, asset, arrived);
 *
 *         `begin` pins the receive-side `getOrCreateUserVault` exemption to the
 *         EXACT recipient (so a reentrant transfer can't resolve a different
 *         flagged wallet's vault, and a new vault is never minted for a flagged
 *         wallet — see `VaultFactoryFacet.getOrCreateUserVault`). `end` clears
 *         the pin. `noteLocked` emits `SanctionedProceedsLocked`, only when the
 *         recipient is flagged, once the money rests in the recipient's vault
 *         and with what arrived there; a share left waiting in another vault
 *         has that parking's own event and none of these.
 *
 *         The LOCK itself is enforced elsewhere and needs no new storage: the
 *         deposit is protocol-tracked (so `adoptUntracked` cannot take it)
 *         and `claimAsLender` / `claimAsBorrower` screen the stored vault owner,
 *         so nothing leaves the vault while the owner is flagged.
 *
 *         Setting the pin is unconditional (cheap, and harmless for a clean
 *         recipient — its passing screen is simply skipped); the event only
 *         fires for a genuinely sanctioned recipient.
 */
library LibSanctionedLock {
    using SafeERC20 for IERC20;

    /// @notice A wind-down close-out deposited a sanctioned recipient's share
    ///         into their own vault, where it stays locked behind the Tier-1
    ///         claim gate until the sanction clears.
    /// @param loanId    The loan (or, for an offer-cancel refund, the offer id
    ///                  cast to uint256) whose close-out parked the proceeds.
    /// @param recipient The sanctioned vault owner whose share is locked.
    /// @param asset     The ERC-20 asset parked.
    /// @param amount    The amount parked.
    event SanctionedProceedsLocked(
        uint256 indexed loanId,
        address indexed recipient,
        address asset,
        uint256 amount
    );

    /// @dev Pin the receive-side vault-screen exemption to `recipient` for the
    ///      duration of the following close-out deposit.
    function begin(LibVaipakam.Storage storage s, address recipient) internal {
        s.sanctionedDepositExemptUser = recipient;
    }

    /// @dev Arm the FROM-side move-out exemption (`consolidationMoveFromUser`)
    ///      for `payer` around a wind-down vault WITHDRAWAL (Codex #832 P1). The
    ///      in-kind / vault-to-vault default, liquidation and internal-match
    ///      settlements pull the paying borrower's collateral OUT of their vault
    ///      via `VaultFactoryFacet.vaultWithdraw*`, which resolves that vault
    ///      through the Tier-1-gated `getOrCreateUserVault`. A borrower flagged
    ///      AFTER loan-init would otherwise brick the forced close-out here. The
    ///      payer is LOSING custody (asset pushed to the already-screened
    ///      recipient), so the receive-side gate must not apply; their vault
    ///      already exists, so no proxy is minted for a flagged wallet. Pinned to
    ///      the exact `payer` so a reentrant transfer can't resolve a DIFFERENT
    ///      flagged vault — the same window `LibConsolidation` opens around its
    ///      move-out. `endMoveOut` clears it; always pair them.
    function beginMoveOut(LibVaipakam.Storage storage s, address payer) internal {
        s.consolidationMoveFromUser = payer;
    }

    /// @dev Clear the from-side move-out exemption armed by `beginMoveOut`.
    function endMoveOut(LibVaipakam.Storage storage s) internal {
        s.consolidationMoveFromUser = address(0);
    }


    /// @dev #2440 — outcome 2 of {LibDelivery} for a FORCED close-out: moves
    ///      `amount` of `payer`'s `asset` out of their vault into the Diamond
    ///      (under the move-out exemption) and returns what arrived, never
    ///      more than `amount`. The vault always sends `amount`, but a token
    ///      that delivers less than it sends makes the arrival smaller. Every
    ///      forced close-out that pulls into the Diamond to sell or forward
    ///      spends only the returned figure, so a shortfall reduces that
    ///      loan's own sale, payout or fallback split and is never drawn from
    ///      the Diamond's other balance, which other ledgers own. The
    ///      close-out never stalls on it.
    function pullToDiamond(
        LibVaipakam.Storage storage s,
        address payer,
        address asset,
        uint256 amount,
        uint256 loanId,
        uint8 reason
    ) internal returns (uint256 received) {
        s.consolidationMoveFromUser = payer;
        received = LibVaultOutflow.toDiamondERC20(payer, asset, amount, loanId, reason);
        s.consolidationMoveFromUser = address(0);
    }

    /// @dev {pullToDiamond} for a step that must take the whole amount: refused
    ///      unless all of it arrives at the Diamond. The one way a payment
    ///      that stays open to a listed payer leaves that payer's vault: a
    ///      repayment, an interest payment, and a payment held in a former
    ///      owner's vault that follows the position. The exemption covers this
    ///      one move by this one `payer` and is closed when it returns; who may
    ///      ask for the step, and when, stays with the caller and the outflow
    ///      policy.
    function pullToDiamondExact(
        LibVaipakam.Storage storage s,
        address payer,
        address asset,
        uint256 amount,
        uint256 loanId,
        uint8 reason
    ) internal {
        LibDelivery.requireFull(asset, amount, pullToDiamond(s, payer, asset, amount, loanId, reason));
    }

    /// @dev Clear the pin.
    function end(LibVaipakam.Storage storage s) internal {
        s.sanctionedDepositExemptUser = address(0);
    }

    /// @dev The one emitter of the lock event: `arrived` of `asset` now rests
    ///      in the vault of `recipient`, who is flagged. Called after the
    ///      move, never for a share that was left waiting elsewhere.
    ///      `loanId` is the loan (or, for an offer-cancel refund, the offer id
    ///      cast to uint256). An ERC-721 may state zero, so there is no
    ///      zero-amount gate here (Codex #832 P3).
    function noteLocked(address recipient, uint256 loanId, address asset, uint256 arrived) internal {
        if (LibVaipakam.isSanctionedAddress(recipient)) {
            emit SanctionedProceedsLocked(loanId, recipient, asset, arrived);
        }
    }

    /// @dev Resolve `owner`'s vault behind the receive-side exemption, for a
    ///      close-out that moves a share there vault to vault or in kind: a
    ///      flagged `owner`'s EXISTING vault resolves instead of blocking the
    ///      close-out. The caller moves the share and then states it with
    ///      {noteLocked}. The lock is enforced by the claim-side stored-owner
    ///      screen (see `ClaimFacet`).
    function resolveVault(LibVaipakam.Storage storage s, address owner) internal returns (address vault) {
        s.sanctionedDepositExemptUser = owner;
        vault = LibFacet.vaultOf(owner);
        s.sanctionedDepositExemptUser = address(0);
    }

    /// @dev Single-call ERC-20 close-out deposit for the common case where a
    ///      wind-down settlement holds the share in the Diamond and pushes it
    ///      to a loan party's vault: resolves `owner`'s vault behind the pinned
    ///      receive-side exemption (so a flagged `owner` doesn't brick the
    ///      close-out), `safeTransfer`s `amount` of `asset` from the Diamond
    ///      into that vault, ticks the protocol-tracked balance, and emits the
    ///      lock event when `owner` is flagged. Folds the
    ///      `resolveVault` + `safeTransfer` + `recordVaultDeposit`
    ///      trio into one shared subroutine so each call site stays a single
    ///      `CALL` (keeps the close-out facets under the EIP-170 size limit) —
    ///      use this where the share is a plain ERC-20 sitting in the Diamond;
    ///      use `resolveVault` directly when the move is in-kind /
    ///      vault-to-vault / NFT and the caller needs the vault address.
    ///      A zero `amount` is a no-op (no vault is force-created, nothing is
    ///      transferred, no event) — matching the prior `if (amount > 0)` guards.
    ///      #2440 — outcome 2 of {LibDelivery} (a FORCED flow): records and
    ///      returns what the vault actually received
    ///      ({LibDelivery.pushMeasured}), never more than `amount`. A caller
    ///      that writes a ledger beside the credit (a claim, a lien, a custody
    ///      row) writes the returned figure, so the ledger never names tokens
    ///      the vault does not hold. A VOLUNTARY flow uses
    ///      {depositLockedInFull} instead.
    function depositLocked(
        LibVaipakam.Storage storage s,
        address owner,
        uint256 loanId,
        address asset,
        uint256 amount
    ) internal returns (uint256 credited) {
        if (amount == 0) return 0;
        credited = LibVaultArrival.heldMeasuredReceiving(owner, asset, amount);
        noteLocked(owner, loanId, asset, credited);
    }

    /// @dev #2440 — {depositLocked} for a VOLUNTARY flow (outcome 1 of
    ///      {LibDelivery}: a repayment, a swap-to-repay, a sale): the party
    ///      credited is booked as paid in full, so the deposit is refused
    ///      unless the vault received all of `amount`. The Diamond's own push
    ///      is measured here even when the hop into the Diamond was measured
    ///      already, because a token can charge one hop and not the other.
    function depositLockedInFull(
        LibVaipakam.Storage storage s,
        address owner,
        uint256 loanId,
        address asset,
        uint256 amount
    ) internal {
        LibDelivery.requireFull(asset, amount, depositLocked(s, owner, loanId, asset, amount));
    }

    /// @dev Cross-PAYER variant of {depositLocked}: parks a close-out payoff that
    ///      a THIRD-PARTY `payer` funds (via `IERC20.approve(diamond,≥amount)`)
    ///      into `owner`'s vault behind the receive-side exemption — the chokepoint
    ///      shape where the Diamond stays out of the funds path but the
    ///      protocol-tracked balance still ticks under `owner`. Resolves `owner`'s
    ///      EXISTING vault under the pin (so a flagged `owner` doesn't brick the
    ///      close-out), `safeTransferFrom`s `payer → vault`, ticks the counter, and
    ///      emits the lock event when `owner` is flagged. Mirror of
    ///      `VaultFactoryFacet.vaultDepositERC20From` + the `begin`/`end` window,
    ///      folded into one subroutine so an EIP-170-tight close-out facet can park
    ///      a lender payoff in a single cross-facet CALL (see
    ///      `SettlementLegFacet.payLenderPayoffOrPark`, #3396). Zero `amount` is a
    ///      no-op.
    function depositLockedFrom(
        LibVaipakam.Storage storage s,
        address payer,
        address owner,
        uint256 loanId,
        address asset,
        uint256 amount
    ) internal {
        if (amount == 0) return;
        // #1281-011 — a wallet-funded payoff: refused unless it arrived in full.
        LibVaultArrival.heldPulledExactReceiving(payer, owner, asset, amount);
        noteLocked(owner, loanId, asset, amount);
    }

    /// @dev Vault-to-vault variant of {depositLocked}: moves `amount` of `asset`
    ///      OUT of `fromUser`'s vault INTO `owner`'s vault, both behind the
    ///      relevant sanctions exemptions, and ticks `owner`'s protocol-tracked
    ///      balance. Used to PARK an ACTIVE-loan inline lender share whose funds
    ///      sit in a loan party's vault (the NFT-rental prepay pool) into the
    ///      stored `loan.lender`'s always-existing vault when the current holder
    ///      is frozen (#998 S10 Class B). `fromUser` LOSES custody, so the
    ///      from-side move-out exemption is armed (a borrower flagged after init
    ///      must still be serviceable — Tier-2 stays open); `owner` RECEIVES, so
    ///      the receive-side exemption is pinned around the vault resolution (a
    ///      flagged `owner`'s EXISTING vault resolves without minting a new proxy).
    ///      Emits the lock event when `owner` is flagged. Zero `amount` is a no-op.
    ///      #2440 — `fromUser`'s vault sends `amount`, and `owner`'s vault is
    ///      credited with, and the call returns, what actually arrived
    ///      (measured by the withdraw), so a ledger written beside it never
    ///      names tokens `owner`'s vault lacks. A forced caller books the
    ///      returned figure; a voluntary one refuses a short return
    ///      ({LibDelivery.requireFull}).
    ///      #4211 — `reason` is the caller's: the holder-step guard judges the
    ///      move by it (a rental's daily fee or a default's transfer is a
    ///      forced step; a repayment of the holder's choosing waits).
    function depositLockedFromVault(
        address fromUser,
        address owner,
        uint256 loanId,
        address asset,
        uint256 amount,
        uint8 reason
    ) internal returns (uint256 credited) {
        if (amount == 0) return 0;
        // #4211 — storage read here, not passed in: one stack slot fewer in
        // the callers' inlined frames.
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        // Receive side: resolve `owner`'s EXISTING vault behind the pin.
        s.sanctionedDepositExemptUser = owner;
        LibFacet.vaultOf(owner);
        s.sanctionedDepositExemptUser = address(0);
        // From side: withdraw `fromUser`'s prepay into `owner`'s vault behind the
        // move-out exemption (so a flagged `fromUser` doesn't brick the service).
        // #3205 part 2 — through the one policy, under the class `owner` has
        // on this loan: the stored lender or borrower holds it as claim
        // custody, a recorded seller as its seller claim. Anyone else is refused by the policy.
        s.consolidationMoveFromUser = fromUser;
        (VaultOutflowTypes.OutflowClass c, uint256 sideToken) = _custodyClassFor(owner, loanId);
        credited = LibVaultOutflow.toCustodyClass(
            fromUser,
            asset,
            amount,
            c,
            owner,
            loanId,
            sideToken,
            reason
        );
        s.consolidationMoveFromUser = address(0);
        // `owner`'s tracked balance was ticked by the policy, the one place
        // both sides of a vault move are booked (#3205 part 2).
        noteLocked(owner, loanId, asset, credited);
    }

    /// @dev The class `owner` receives under on `loanId`, and the side token
    ///      it names: the stored lender or borrower as claim custody, anyone
    ///      else as a recorded seller.
    ///      Its own frame so {depositLockedFromVault} stays within the stack.
    function _custodyClassFor(address owner, uint256 loanId)
        private
        view
        returns (VaultOutflowTypes.OutflowClass c, uint256 sideToken)
    {
        LibVaipakam.Storage storage s = LibVaipakam.storageSlot();
        LibVaipakam.Loan storage loan = s.loans[loanId];
        c = VaultOutflowTypes.OutflowClass.SellerClaim;
        if (owner == loan.lender) {
            c = VaultOutflowTypes.OutflowClass.ClaimCustody;
            sideToken = loan.lenderTokenId;
        } else if (owner == loan.borrower) {
            c = VaultOutflowTypes.OutflowClass.ClaimCustody;
            sideToken = loan.borrowerTokenId;
        }
    }

    // ─── #998 S10 (#1006) — frozen-claimant marker (fail-closed release) ──────

    /// @notice Record the FROZEN-CLAIMANT marker for a sanctioned-locked-proceeds
    ///         park. Call at a receive-side close-out freeze with the INTENDED
    ///         economic recipient — the CURRENT position-NFT holder the payout is
    ///         for — and the side (`lenderSide` selects the lender vs borrower
    ///         mapping).
    /// @dev    Records the address ONLY when it is affirmatively sanctions-flagged.
    ///         A park during an oracle outage (the predicate fails OPEN ⇒ false)
    ///         records nothing, so ordinary / unconfirmed parks stay fail-open at
    ///         claim time — an oracle blip must never freeze an honest claimant.
    ///         The recorded address (NOT the credited vault owner, NOT the eventual
    ///         `msg.sender`) is what the release gate re-checks FAIL-CLOSED, which
    ///         is what keeps a confirmed freeze from lifting during an oracle
    ///         outage AND closes the transfer-during-outage laundering hole (the
    ///         funds unlock only once the RECORDED party is proven de-listed,
    ///         regardless of who holds the position NFT at claim time). Keyed to
    ///         the current holder — not the `owner` the funds are parked into —
    ///         because a transferred position can be held by a flagged party while
    ///         the stored (credited) party is clean.
    /// @notice Registry-aware FREEZE decision (Codex #1122-rework r1 P1). Returns
    ///         true when `who`'s close-out proceeds must be PARKED (frozen), not
    ///         paid out. It decides as {LibVaipakam.isRecipientBarred}
    ///         does, and also keeps the registry (below). It is FAIL-CLOSED
    ///         on a PRIOR confirmed flag: a wallet already in
    ///         `sanctionsConfirmedFlagged` stays frozen even while the oracle is
    ///         unreachable, so a close-out that lands during an outage can't hand a
    ///         previously-confirmed-flagged holder their payout.
    /// @dev    Mirrors the #1123 movement-gate tri-state exactly, and MAINTAINS the
    ///         registry as a side effect (Codex #1122-rework r4) so the decision
    ///         sites that pay-or-park directly — with no later claim gate to
    ///         self-heal — keep the registry honest:
    ///           - oracle UNSET → false (screening regime disabled);
    ///           - Flagged (oracle up) → REGISTER + true (fresh confirmation);
    ///           - Clean (oracle up) → CLEAR the stale registry bit + false (never
    ///             freeze a de-listed party, and don't leave it wrongly blocked from
    ///             moving another open position during a later outage);
    ///           - Unavailable (oracle set but reverts) → the registry: freeze IFF
    ///             `who` was previously confirmed. An address NEVER confirmed stays
    ///             fail-open during an outage — an oracle blip can't freeze an
    ///             honest claimant.
    ///         Non-`view` because of the register/clear self-heal; its callers
    ///         are state-changing.
    function mustFreezeParty(LibVaipakam.Storage storage s, address who)
        internal
        returns (bool)
    {
        if (who == address(0)) return false;
        if (s.sanctionsOracle == address(0)) return false; // regime disabled
        LibVaipakam.SanctionsRead st = LibVaipakam.sanctionsStatus(who);
        if (st == LibVaipakam.SanctionsRead.Flagged) {
            s.sanctionsConfirmedFlagged[who] = true;
            return true;
        }
        if (st == LibVaipakam.SanctionsRead.Clean) {
            clearConfirmedFlag(s, who); // authoritative de-list self-heals
            return false;
        }
        // Unavailable: fail-closed on a prior authoritative confirmation only.
        return LibVaipakam.confirmedFlagged(who);
    }

    function recordFrozenClaimant(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        bool lenderSide,
        address intendedClaimant
    ) internal {
        if (intendedClaimant == address(0)) return;
        if (s.sanctionsOracle == address(0)) return; // screening regime disabled

        LibVaipakam.SanctionsRead st = LibVaipakam.sanctionsStatus(intendedClaimant);
        if (st == LibVaipakam.SanctionsRead.Clean) {
            // P2 (Codex #1122-rework r2) — an authoritative CLEAN read self-heals a
            // stale registry bit, matching the #1123 movement gate / refresh, so a
            // de-listed wallet isn't left wrongly blocked from moving another open
            // position during a later outage. Never freeze a de-listed party.
            clearConfirmedFlag(s, intendedClaimant);
            // Codex #1122-rework r4+r6 P2 — clear a stale PER-LOAN marker on this
            // side when its recorded party is authoritatively de-listed, so the
            // central claim gate doesn't fail-close on a marker for a party already
            // proven clean. That party is either THIS now-clean holder, OR a
            // DIFFERENT recorded party (an earlier partial-match/fallback episode,
            // or a clean position migration A→B) that ALSO now reads Clean. A marker
            // for a party still Flagged / unverifiable (outage) must stick.
            address existingClean = lenderSide
                ? s.sanctionsLockedLenderClaimant[loanId]
                : s.sanctionsLockedBorrowerClaimant[loanId];
            if (
                existingClean != address(0) &&
                (existingClean == intendedClaimant ||
                    LibVaipakam.sanctionsStatus(existingClean) ==
                    LibVaipakam.SanctionsRead.Clean)
            ) {
                if (existingClean != intendedClaimant) {
                    clearConfirmedFlag(s, existingClean);
                }
                if (lenderSide) {
                    delete s.sanctionsLockedLenderClaimant[loanId];
                } else {
                    delete s.sanctionsLockedBorrowerClaimant[loanId];
                }
            }
            return;
        }
        // FAIL-CLOSED freeze (Codex #1122-rework r1 P1): a fresh authoritative flag
        // OR a prior confirmation during an outage (Unavailable + registered). A
        // never-confirmed wallet during an outage stays fail-open — an oracle blip
        // can't freeze an honest claimant.
        bool freeze = st == LibVaipakam.SanctionsRead.Flagged
            ? true
            : LibVaipakam.confirmedFlagged(intendedClaimant);
        if (!freeze) return;
        // #1123 registry population — enrol this closing holder so the fail-closed
        // position-movement gate can bar them from shuffling a still-open position
        // during a later outage (the close-out population #1123 left to S10, same
        // holder). Idempotent; cleared only by an authoritative de-list.
        s.sanctionsConfirmedFlagged[intendedClaimant] = true;

        // Per-loan marker, FIRST-WRITE-WINS with one exception (Codex r2 P1 #4).
        // First-write-wins stops a multi-flagged-holder outage chain from
        // overwriting the earliest confirmed freeze (which would let the release
        // gate need only the NEWER holder de-listed). BUT a marker whose recorded
        // party is now authoritatively CLEAN is moot: if claimant A was frozen,
        // then de-listed, transferred the still-open position (allowed once clean)
        // to B, and B is later confirmed flagged, the marker MUST move to B — else
        // the release gate checks A (clean), clears, and B slips through. So
        // overwrite when the slot is empty, already this party, OR its recorded
        // party reads authoritatively Clean (its freeze no longer applies).
        address existing = lenderSide
            ? s.sanctionsLockedLenderClaimant[loanId]
            : s.sanctionsLockedBorrowerClaimant[loanId];
        if (existing != address(0) && existing != intendedClaimant) {
            if (LibVaipakam.sanctionsStatus(existing) != LibVaipakam.SanctionsRead.Clean) {
                return; // existing still flagged / unverifiable during outage — keep it
            }
            clearConfirmedFlag(s, existing); // superseded, now-clean party self-heals too
        }
        if (lenderSide) {
            s.sanctionsLockedLenderClaimant[loanId] = intendedClaimant;
        } else {
            s.sanctionsLockedBorrowerClaimant[loanId] = intendedClaimant;
        }
    }

    /// @notice Self-heal a `sanctionsConfirmedFlagged` registry entry — delete it
    ///         only when set (avoids a redundant SSTORE on the common
    ///         clean-and-unregistered path). Call ONLY with an address just proven
    ///         AUTHORITATIVELY clean (an oracle-reachable clean read or a passed
    ///         fail-closed release gate), matching the #1123 movement-gate /
    ///         `refreshSanctionsFlag` self-heal so a de-listed wallet isn't left
    ///         wrongly blocked from moving another open position during an outage.
    function clearConfirmedFlag(LibVaipakam.Storage storage s, address who) internal {
        if (s.sanctionsConfirmedFlagged[who]) {
            delete s.sanctionsConfirmedFlagged[who];
        }
    }

    /// @notice Convenience wrapper for the common receive-side park: resolve the
    ///         CURRENT position-NFT holder for `lenderSide` (the intended economic
    ///         claimant) and record it as the frozen claimant iff flagged.
    /// @dev    Reads the current position-NFT owner straight from Diamond storage
    ///         via `LibERC721._ownerOfRaw` — a plain SLOAD, NOT an external
    ///         `ownerOf` staticcall, which keeps the inlined cost at each of the
    ///         many EIP-170-tight park sites (RiskFacet / DefaultedFacet /
    ///         PrecloseFacet et al.) to a storage read. The raw read returns
    ///         `address(0)` for a burned / never-minted token, so a position with
    ///         no live holder records nothing (there is no distinct downstream
    ///         claimant to freeze) without needing a try/catch. Delegates the flag
    ///         test + the affirmative-only write to `recordFrozenClaimant`, so an
    ///         oracle-outage park still stays fail-open (no marker). Use this at the
    ///         standard park sites where the payout is owed to the position holder;
    ///         pass the address directly to `recordFrozenClaimant` at sites that
    ///         have already resolved the intended recipient (e.g. a surplus paid to
    ///         a passed `currentHolder`).
    function recordFrozenClaimantForLoan(
        LibVaipakam.Storage storage s,
        LibVaipakam.Loan storage loan,
        bool lenderSide
    ) internal {
        uint256 tokenId = lenderSide ? loan.lenderTokenId : loan.borrowerTokenId;
        recordFrozenClaimant(s, loan.id, lenderSide, LibPositionNFT.holderOrZero(tokenId));
    }

    /// @notice The recorded frozen claimant for a `(loanId, side)`, or
    ///         `address(0)` when that side's proceeds were not locked behind a
    ///         confirmed flag (the common case).
    function frozenClaimant(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        bool lenderSide
    ) internal view returns (address) {
        return lenderSide
            ? s.sanctionsLockedLenderClaimant[loanId]
            : s.sanctionsLockedBorrowerClaimant[loanId];
    }

    /// @notice Clear the frozen-claimant marker for a `(loanId, side)` after a
    ///         successful clean release (the fail-closed screen passed ⇒ the
    ///         oracle is up and the recorded claimant is de-listed), so the slot
    ///         doesn't leak and a later re-lock stays possible. Clears only the
    ///         side being released.
    function clearFrozenClaimant(
        LibVaipakam.Storage storage s,
        uint256 loanId,
        bool lenderSide
    ) internal {
        if (lenderSide) {
            delete s.sanctionsLockedLenderClaimant[loanId];
        } else {
            delete s.sanctionsLockedBorrowerClaimant[loanId];
        }
    }

    /**
     * @notice A loan side's position leaves `from`. A record that names
     *         `from` ends with it when `from` has read clean since the freeze,
     *         so the next holder is asked about itself alone (PLT-064).
     * @dev    The record and `sanctionsConfirmedFlagged` are always written
     *         together and only a clean read of the list takes the flag away,
     *         so "recorded, no longer flagged" is that proof. Call it after
     *         the step's own move gate, whose clean read clears the flag. With
     *         no list set nothing was read, so the record stays.
     * @param  loanId     The loan.
     * @param  lenderSide Which side's position moves.
     * @param  from       The wallet the position leaves.
     */
    function releaseMarkOnMove(LibVaipakam.Storage storage s, uint256 loanId, bool lenderSide, address from)
        internal
    {
        if (from == address(0) || frozenClaimant(s, loanId, lenderSide) != from) return;
        if (s.sanctionsOracle == address(0) || LibVaipakam.confirmedFlagged(from)) return;
        clearFrozenClaimant(s, loanId, lenderSide);
    }

    /**
     * @notice The wallet recorded as a loan side's claimant, if any, must read
     *         clean now (refused while the screen cannot answer); its record
     *         and its confirmed flag are then cleared. The one check every
     *         claim of either side passes before anything is paid.
     */
    function requireClaimantClean(LibVaipakam.Storage storage s, uint256 loanId, bool lenderSide) internal {
        address frozen = frozenClaimant(s, loanId, lenderSide);
        if (frozen == address(0)) return;
        LibVaipakam.assertNotSanctionedFailClosed(frozen);
        clearConfirmedFlag(s, frozen);
        clearFrozenClaimant(s, loanId, lenderSide);
    }
}
