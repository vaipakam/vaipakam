#!/usr/bin/env node
/**
 * check-sanctions-screens.mjs — every sanctions screen in src/ states which
 * rule it asks (PLT-065, VLT-173).
 *
 * Three rules read the sanctions screen. The OPENING rule (`assertMayOpenScreen`,
 * `assertSettingScreen` when a setting widens, and the bool forms
 * `openingScreenBlocks` / `openingScreenRefusal` / the adapter's
 * `_openingBlocked`) refuses a new position, commitment, inflow or purchase
 * while the screen is set and cannot be read. The CLOSING rule
 * (`_assertNotSanctioned`, `isSanctionedAddress`) lets a step through on an
 * outage, so a wallet can always withdraw, collect and close out; the raw
 * `sanctionsStatus` read is the tri-state both are built on. The REMEMBERING
 * rule (`assertRecipientNotBarred`, `isRecipientBarred`) lets a step through on
 * an outage too, except for a wallet confirmed flagged while the screen
 * answered: that wallet stays flagged (PLT-065). It is the rule for whoever
 * sends a step anyone may send, and for whoever is paid a reward for it.
 *
 * A call to an opening-rule or a remembering-rule name needs no listing. Every call to a
 * closing-rule or raw name must be listed below by site (file, contract,
 * function) with its count and the reason that step may pass on an outage, so
 * a new opening step cannot ship on the lenient screen, a strict site turned
 * back to lenient fails, and a listed site that no longer reads fails too.
 *
 * Separately, the confirmed-flagged registry (`sanctionsConfirmedFlagged`, the
 * outage backstop) is read and written only at the sites listed in
 * REGISTRY_SITES: every reader goes through `LibVaipakam.confirmedFlagged`, so
 * a vault whose recovery source is confirmed flagged is treated as flagged too
 * (VLT-173).
 *
 * And a step anyone may send refuses a flagged SENDER wherever the sender
 * picks the sale route (PLT-066): every row of permissionless-steps.json that
 * is not the holder's own step (class "user") and whose signature takes swap
 * routes must screen `msg.sender` in its own body. A step whose sender picks
 * nothing and is paid nothing stays open (PLT-063) and is not asked. Whichever
 * of those rows screens its sender asks the remembering or the opening rule;
 * one that asks the closing rule is listed in LENIENT_SENDERS or refused. And
 * a reward read (of a name in REWARDED) outside a preview never asks the
 * closing rule.
 *
 * CLI: node contracts/script/check-sanctions-screens.mjs [--out <dir>] [--draft]
 *      --draft prints the found lenient sites as ledger rows, to fill reasons.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS_DIR, loadBuild } from './storage-layout-guard.mjs';
import { BUILD_OUT_DIR } from './check-measured-delivery.mjs';
import { walk, enclosingName, lineOf } from './check-loan-terms-writer.mjs';

/** The library that holds both rules; it must be among the compiled sources. */
export const HOME = 'src/libraries/LibVaipakam.sol';

/** Names that ask the opening rule. */
export const STRICT = new Set([
  'assertMayOpenScreen',
  'assertSettingScreen',
  'openingScreenBlocks',
  'openingScreenRefusal',
  '_openingBlocked',
]);

/** Names that pass on an outage (closing rule) or read the raw tri-state. */
export const LENIENT = new Set(['_assertNotSanctioned', 'isSanctionedAddress', 'sanctionsStatus']);

/** The registry the outage backstop reads. */
export const REGISTRY = 'sanctionsConfirmedFlagged';

/**
 * Names that refuse a flagged sender when given `msg.sender`, and still refuse
 * one confirmed flagged earlier while the screen cannot be read.
 */
export const SENDER_SCREENS = new Set(['assertRecipientNotBarred', 'assertMayOpenScreen']);

/**
 * What the code calls whoever is paid a share of somebody else's step: who ran
 * it, the integrator and its payout account, and the wallet that invited.
 */
export const REWARDED = new Set(['keeper', 'matcher', 'integrator', 'payout', 'inviter', 'activeInviter']);

/** Steps anyone may send whose sender screen is still the closing rule. */
export const LENIENT_SENDERS = [
  {
    step: 'ClaimFacet.runClaim',
    reason: "Pays the holder's own vault, never the sender, and the sender picks nothing. #4980 gives it the one sender check.",
  },
  {
    step: 'LendingBalanceFacet.withdrawLendingBalance',
    reason: "A wallet's own withdrawal. #4980 gives it the one sender check.",
  },
  {
    step: 'ProtocolBroadcastFacet.deliverTierPush',
    reason: 'Sends a committed tier record at the cost of its sender; no value leaves a vault. #4980 gives it the one sender check.',
  },
  {
    step: 'StandingInstructionFacet.withdrawBorrowingReserve',
    reason: "A wallet's own withdrawal. #4980 gives it the one sender check.",
  },
];

/** Parameter types that carry a caller's choice of sale route. */
const ROUTE_TYPE = /\b(LibSwap\.(AdapterCall|SplitCall)|BasketSaleFacet\.LegQuotes)\b/;

/** Sites that may touch the registry directly, with their counts. */
export const REGISTRY_SITES = [
  {
    site: "src/libraries/LibVaipakam.sol:LibVaipakam.assertOwnerOwnListingClear",
    uses: 1,
    reason: "The owner wallet's own marker only, for the steps that pay an account's recovery address (the clawback, the sweep, the escape to it): they pay an address fixed in advance and screened itself (#4379, owner decision 2026-12-09).",
  },
  {
    site: "src/facets/InteractionRewardsLensFacet.sol:InteractionRewardsLensFacet.getRewardSanctionsStatus",
    uses: 1,
    reason: "A view of this address's own raw marker.",
  },
  {
    site: "src/facets/ProfileFacet.sol:ProfileFacet.isSanctionsConfirmedFlagged",
    uses: 1,
    reason: "The raw registry entry of one address (the keeper's refresh reads it); confirmedFlagged answers for an account.",
  },
  {
    site: "src/facets/ProfileFacet.sol:ProfileFacet.refreshSanctionsFlag",
    uses: 2,
    reason: "Writer: sets or clears the address's own marker.",
  },
  {
    site: "src/facets/VaultDepositoryFacet.sol:VaultDepositoryFacet.adoptUntracked",
    uses: 1,
    reason: "Writer: registers a flagged adoption source (VLT-173).",
  },
  {
    site: "src/libraries/LibRewardSanctions.sol:LibRewardSanctions._classify",
    uses: 1,
    reason: "Reward rule: the earner's own marker as evidence.",
  },
  {
    site: "src/libraries/LibRewardSanctions.sol:LibRewardSanctions.observe",
    uses: 1,
    reason: "Writer: the reward observer sets the earner's own marker.",
  },
  {
    site: "src/libraries/LibRewardSanctions.sol:LibRewardSanctions.repointNeedsEarnerRule",
    uses: 2,
    reason: "Reward rule: the earner's and holder's own markers as evidence.",
  },
  {
    site: "src/libraries/LibSanctionedLock.sol:LibSanctionedLock.clearConfirmedFlag",
    uses: 2,
    reason: "Writer: the self-heal of the address's own marker.",
  },
  {
    site: "src/libraries/LibSanctionedLock.sol:LibSanctionedLock.mustFreezeParty",
    uses: 1,
    reason: "Writer: sets the party's own marker on a flagged read.",
  },
  {
    site: "src/libraries/LibSanctionedLock.sol:LibSanctionedLock.recordFrozenClaimant",
    uses: 1,
    reason: "Writer: sets the claimant's own marker.",
  },
  {
    site: "src/libraries/LibServiceCapacity.sol:LibServiceCapacity.screen",
    uses: 4,
    reason: "Read-modify-write of the operator's own marker under a flagged or clean read.",
  },
  {
    site: "src/libraries/LibServiceCapacity.sol:LibServiceCapacity.withdraw",
    uses: 4,
    reason: "Read-modify-write of the operator's own marker under a flagged or clean read.",
  },
  {
    site: "src/libraries/LibVaipakam.sol:LibVaipakam._assertMovePartyNotSanctioned",
    uses: 1,
    reason: "Writer: the move gate heals the party's own marker on a clean read.",
  },
  {
    site: "src/libraries/LibVaipakam.sol:LibVaipakam.confirmedFlagged",
    uses: 2,
    reason: "The one reader: the account itself, or the recovery source its vault is banned for (VLT-173).",
  },
  {
    site: "src/libraries/LibVaipakam.sol:LibVaipakam.syncBuyerSanctionsFlag",
    uses: 2,
    reason: "Writer: sets or clears the buyer's own marker.",
  },
];

// LEDGER-BEGIN
/** Every closing-rule or raw screen read, with why it may pass on an outage. */
export const LENIENT_SITES = [
  {
    site: "src/AggregatorAdapterImplementation.sol:AggregatorAdapterImplementation._openingBlocked",
    uses: 1,
    reason: "The adapter's strict opening read: Unavailable refuses (raw status read by design).",
  },
  {
    site: "src/AggregatorAdapterImplementation.sol:AggregatorAdapterImplementation._screenPrincipalForExit",
    uses: 1,
    reason: "The principal's own withdrawal from the adapter: a withdrawal stays open on an outage.",
  },
  {
    site: "src/AggregatorAdapterImplementation.sol:AggregatorAdapterImplementation._withdrawalsBlocked",
    uses: 1,
    reason: "Withdrawals from the adapter: a withdrawal stays open on an outage.",
  },
  {
    site: "src/facets/AddCollateralFacet.sol:AddCollateralFacet._addCollateral",
    uses: 1,
    reason: "A cure of an open loan, from the wallet or the vault (#4211), which must stay possible on an outage.",
  },
  {
    site: "src/facets/BasketMatchFacet.sol:BasketMatchFacet.previewBasketMatch",
    uses: 1,
    reason: "Preview: reports a flag only; an outage is stated by the entry's own refusal (distinct code: #4293).",
  },
  {
    site: "src/facets/BasketSlotMatchFacet.sol:BasketSlotMatchFacet.previewBasketSlot",
    uses: 1,
    reason: "Preview: reports a flag only; an outage is stated by the entry's own refusal (distinct code: #4293).",
  },
  {
    site: "src/facets/BorrowingFacet.sol:BorrowingFacet.gather",
    uses: 1,
    reason: "Groups an existing loan under standing instructions; every run that opens (extension, refinance) asks the strict screen itself.",
  },
  {
    site: "src/facets/BorrowingFacet.sol:BorrowingFacet.openBorrowing",
    uses: 1,
    reason: "Opens a grouping of an existing loan, no new position; every run that opens asks the strict screen itself.",
  },
  {
    site: "src/facets/ClaimFacet.sol:ClaimFacet._claimAsLenderImpl",
    uses: 1,
    reason: "A collection of what a loan owes.",
  },
  {
    site: "src/facets/ClaimFacet.sol:ClaimFacet._claimAsBorrowerImpl",
    uses: 1,
    reason: "A collection of what a loan owes.",
  },
  {
    site: "src/facets/ClaimFacet.sol:ClaimFacet.runClaim",
    uses: 2,
    reason: "A collection of what a loan owes, run for its holder under the holder's allowance (#4736): the caller and the holder are screened as on the holder's own collection.",
  },
  {
    site: "src/facets/ClaimFacet.sol:ClaimFacet.claimHeldForBorrower",
    uses: 1,
    reason: "A collection of what a loan owes.",
  },
  {
    site: "src/facets/ClaimFacet.sol:ClaimFacet.claimHeldForLender",
    uses: 1,
    reason: "A collection of what a loan owes.",
  },
  {
    site: "src/facets/BasketInKindFacet.sol:BasketInKindFacet.claimBasketSlices",
    uses: 1,
    reason: "A collection of what a loan owes (a basket's lender slices kept for a later claim).",
  },
  {
    site: "src/facets/ClaimViewFacet.sol:ClaimViewFacet.getHeldForLender",
    uses: 1,
    reason: "A view that reports the screen's state, raw by design.",
  },
  {
    site: "src/facets/ExitInstructionSettingsFacet.sol:ExitInstructionSettingsFacet.setExitInstruction",
    uses: 2,
    reason: "The instruction only sells to close or reduce a loan; its runs are close-outs.",
  },
  {
    site: "src/facets/FlashLoanFacet.sol:FlashLoanFacet._screenBlocked",
    uses: 1,
    reason: "Strict per-source read: a source lender is drawn only on a clean read; flagged or unavailable is skipped.",
  },
  {
    site: "src/facets/IntentPreviewFacet.sol:IntentPreviewFacet.previewIntent",
    uses: 2,
    reason: "Preview: reports a flag only; an outage is stated by the entry's own refusal (distinct code: #4293).",
  },
  {
    site: "src/facets/LenderIntentFacet.sol:LenderIntentFacet.setLenderIntentPriority",
    uses: 1,
    reason: "Ordering only, no new commitment.",
  },
  {
    site: "src/facets/LendingBalanceFacet.sol:LendingBalanceFacet.withdrawLendingBalance",
    uses: 1,
    reason: "A wallet's own withdrawal.",
  },
  {
    site: "src/facets/NFTPrepayAutoListFacet.sol:NFTPrepayAutoListFacet.autoListAtFloorOnGrace",
    uses: 1,
    reason: "The position holder, not the sender: whether to list for it. The fill asks the remembering rule again before anything is paid.",
  },
  {
    site: "src/facets/NFTPrepayDutchListingFacet.sol:NFTPrepayDutchListingFacet.postPrepayDutchListing",
    uses: 1,
    reason: "Borrower lists collateral to repay: a close-out.",
  },
  {
    site: "src/facets/NFTPrepayDutchListingFacet.sol:NFTPrepayDutchListingFacet.updatePrepayDutchListing",
    uses: 1,
    reason: "Borrower lists collateral to repay: a close-out.",
  },
  {
    site: "src/facets/NFTPrepayListingAtomicFacet.sol:NFTPrepayListingAtomicFacet._assertEntryGates",
    uses: 1,
    reason: "Borrower lists collateral to repay: a close-out.",
  },
  {
    site: "src/facets/NFTPrepayListingFacet.sol:NFTPrepayListingFacet._syncRecipientFlag",
    uses: 1,
    reason: "Records the recipient's screen state for routing, raw by design.",
  },
  {
    site: "src/facets/NFTPrepayListingFacet.sol:NFTPrepayListingFacet.postPrepayListing",
    uses: 1,
    reason: "Borrower lists collateral to repay: a close-out.",
  },
  {
    site: "src/facets/NFTPrepayListingFacet.sol:NFTPrepayListingFacet.updatePrepayListing",
    uses: 1,
    reason: "Borrower lists collateral to repay: a close-out.",
  },
  {
    site: "src/facets/OfferCancelFacet.sol:OfferCancelFacet.collectOfferRefund",
    uses: 1,
    reason: "A collection of a cancelled offer's refund.",
  },
  {
    site: "src/facets/OfferCancelFacet.sol:OfferCancelFacet.refundOfferEscrow",
    uses: 1,
    reason: "Routing of a cancelled offer's refund, not a refusal.",
  },
  {
    site: "src/facets/MatchPreviewFacet.sol:MatchPreviewFacet.previewMatch",
    uses: 1,
    reason: "Preview: reports a flag only; an outage is stated by the entry's own refusal (distinct code: #4293).",
  },
  {
    site: "src/facets/OfferParallelSaleFacet.sol:OfferParallelSaleFacet._syncRecipientFlag",
    uses: 1,
    reason: "Records the recipient's screen state for routing, raw by design.",
  },
  {
    site: "src/facets/OfferParallelSaleFacet.sol:OfferParallelSaleFacet.postParallelSaleListing",
    uses: 1,
    reason: "A lender's exit listing; the buyer is screened strictly at the fill.",
  },
  {
    site: "src/facets/OfferPreviewFacet.sol:OfferPreviewFacet._previewAcceptCore",
    uses: 3,
    reason: "Preview: reports a flag only; an outage is stated by the entry's own refusal (distinct code: #4293).",
  },
  {
    site: "src/facets/OfferPreviewFacet.sol:OfferPreviewFacet._signedBlock",
    uses: 1,
    reason: "Preview: reports a flag only; an outage is stated by the entry's own refusal (distinct code: #4293).",
  },
  {
    site: "src/facets/OfferPriceGuardFacet.sol:OfferPriceGuardFacet._holderRefusal",
    uses: 1,
    reason: "Preview refusal list: reports a flag only; the entry refuses an outage itself.",
  },
  {
    site: "src/facets/PartialWithdrawalFacet.sol:PartialWithdrawalFacet.partialWithdrawCollateral",
    uses: 1,
    reason: "A wallet's own withdrawal of surplus collateral.",
  },
  {
    site: "src/facets/PayrollFacet.sol:PayrollFacet.withdrawSalary",
    uses: 1,
    reason: "A wallet's own withdrawal.",
  },
  {
    site: "src/facets/PrecloseFacet.sol:PrecloseFacet.precloseDirect",
    uses: 1,
    reason: "A close-out.",
  },
  {
    site: "src/facets/PrecloseFacet.sol:PrecloseFacet.transferObligationViaOffer",
    uses: 2,
    reason: "Screens the EXITING side of a handover (a close-out); the incoming borrower asks the strict screen.",
  },
  {
    site: "src/facets/PrepayListingFacet.sol:PrepayListingFacet.assertOfferFillNotSanctioned",
    uses: 1,
    reason: "The fill of a borrower's repayment listing: a close-out.",
  },
  {
    site: "src/facets/ProfileFacet.sol:ProfileFacet.isSanctionedAddress",
    uses: 1,
    reason: "The public fail-open read for outside readers; stated as such in its NatSpec.",
  },
  {
    site: "src/facets/ProfileFacet.sol:ProfileFacet.refreshSanctionsFlag",
    uses: 1,
    reason: "The marker refresh: writes on a clear read, does nothing on an outage.",
  },
  {
    site: "src/facets/ProfileFacet.sol:ProfileFacet.sanctionsStatus",
    uses: 1,
    reason: "The public tri-state read itself.",
  },
  {
    site: "src/facets/ProtocolBroadcastFacet.sol:ProtocolBroadcastFacet.deliverTierPush",
    uses: 1,
    reason: "Delivers a tier record for existing holdings; no new commitment.",
  },
  {
    site: "src/facets/ReferralFacet.sol:ReferralFacet.bindInviter",
    uses: 1,
    reason: "Records an inviter; no funds or position. Its payouts are routed by their own read.",
  },
  {
    site: "src/facets/SaleExitVerdictFacet.sol:SaleExitVerdictFacet._classify",
    uses: 2,
    reason: "Mirrors the lender-exit entries, which screen fail-open (an exit is a close-out for the seller).",
  },
  {
    site: "src/facets/SellerClaimFacet.sol:SellerClaimFacet.claimAsSeller",
    uses: 1,
    reason: "A collection of what a loan owes.",
  },
  {
    site: "src/facets/StandingInstructionFacet.sol:StandingInstructionFacet.fundBorrowingReserve",
    uses: 1,
    reason: "Funds a reserve that pays an open loan: helps it end.",
  },
  {
    site: "src/facets/StandingInstructionFacet.sol:StandingInstructionFacet.setStandingInstructions",
    uses: 2,
    reason: "Instructions that help a loan end (LegalFacet exception, CLAUDE.md).",
  },
  {
    site: "src/facets/StandingInstructionFacet.sol:StandingInstructionFacet.withdrawBorrowingReserve",
    uses: 1,
    reason: "A wallet's own withdrawal.",
  },
  {
    site: "src/facets/StandingInstructionPlanFacet.sol:StandingInstructionPlanFacet._topUpPlan",
    uses: 1,
    reason: "Plan of a top-up that cures an open loan.",
  },
  {
    site: "src/facets/VaultFactoryFacet.sol:VaultFactoryFacet.getOrCreateUserVault",
    uses: 2,
    reason: "A vault holds what a wallet is owed; every opening step that uses it asks the strict screen.",
  },
  {
    site: "src/facets/VPFIDiscountFacet.sol:VPFIDiscountFacet.pokeMyTier",
    uses: 1,
    reason: "Refreshes a tier record for existing holdings; no new commitment.",
  },
  {
    site: "src/libraries/LibAuth.sol:LibAuth.requireRepaymentPayer",
    uses: 1,
    reason: "The payer of a repayment: a close-out.",
  },
  {
    site: "src/libraries/LibConsolidation.sol:LibConsolidation.consolidateToHolder",
    uses: 2,
    reason: "Moves an open loan's holdings to its holder's vault: a close-out path.",
  },
  {
    site: "src/libraries/LibNotificationFee.sol:LibNotificationFee._requireClearedPayer",
    uses: 1,
    reason: "A paid notice for an open position; raw status read by design.",
  },
  {
    site: "src/libraries/LibOfferMatch.sol:LibOfferMatch.previewIntent",
    uses: 2,
    reason: "Preview: reports a flag only; an outage is stated by the entry's own refusal (distinct code: #4293).",
  },
  {
    site: "src/libraries/LibPrepayListingWiring.sol:LibPrepayListingWiring.assertListingAuthorized",
    uses: 1,
    reason: "Borrower lists collateral to repay: a close-out.",
  },
  {
    site: "src/libraries/LibSanctionedLock.sol:LibSanctionedLock.depositLocked",
    uses: 1,
    reason: "Routing: locks proceeds for a flagged recipient.",
  },
  {
    site: "src/libraries/LibSanctionedLock.sol:LibSanctionedLock.depositLockedFrom",
    uses: 1,
    reason: "Routing: locks proceeds for a flagged recipient.",
  },
  {
    site: "src/libraries/LibSanctionedLock.sol:LibSanctionedLock.depositLockedFromVault",
    uses: 1,
    reason: "Routing: locks proceeds for a flagged recipient.",
  },
  {
    site: "src/libraries/LibSanctionedLock.sol:LibSanctionedLock.end",
    uses: 1,
    reason: "Routing at a lock's end.",
  },
  {
    site: "src/libraries/LibSanctionedLock.sol:LibSanctionedLock.getOrCreateVaultLocked",
    uses: 1,
    reason: "Routing: the vault of a locked recipient.",
  },
  {
    site: "src/libraries/LibSanctionedLock.sol:LibSanctionedLock.mustFreezeParty",
    uses: 1,
    reason: "The freeze rule's own tri-state read.",
  },
  {
    site: "src/libraries/LibSanctionedLock.sol:LibSanctionedLock.recordFrozenClaimant",
    uses: 3,
    reason: "The freeze rule's own tri-state read.",
  },
  {
    site: "src/libraries/LibServiceCapacity.sol:LibServiceCapacity._screenRead",
    uses: 1,
    reason: "The capacity deposit's own tri-state read; an outage refuses there.",
  },
  {
    site: "src/libraries/LibVaipakam.sol:LibVaipakam._assertMovePartyNotSanctioned",
    uses: 1,
    reason: "The fail-closed position-move gate's own read.",
  },
  {
    site: "src/libraries/LibVaipakam.sol:LibVaipakam._assertNotSanctioned",
    uses: 1,
    reason: "The fail-open gate itself.",
  },
  {
    site: "src/libraries/LibVaipakam.sol:LibVaipakam.assertMayOpenScreen",
    uses: 1,
    reason: "The strict gate itself.",
  },
  {
    site: "src/libraries/LibVaipakam.sol:LibVaipakam.assertSettingScreen",
    uses: 1,
    reason: "The setting gate: its narrowing branch is fail-open by rule.",
  },
  {
    site: "src/libraries/LibVaipakam.sol:LibVaipakam.openingScreenBlocks",
    uses: 1,
    reason: "The strict gate's bool twin.",
  },
  {
    site: "src/libraries/LibVaipakam.sol:LibVaipakam.openingScreenRefusal",
    uses: 1,
    reason: "The strict gate's refusal-data twin.",
  },
  {
    site: "src/libraries/LibVaipakam.sol:LibVaipakam.positionMovePartyBlocked",
    uses: 1,
    reason: "The fail-closed position-move gate's own read.",
  },
  {
    site: "src/libraries/LibVaipakam.sol:LibVaipakam.recipientBarredRead",
    uses: 1,
    reason: "The recipient routing rule's own read.",
  },
  {
    site: "src/libraries/LibVaipakam.sol:LibVaipakam.syncBuyerSanctionsFlag",
    uses: 1,
    reason: "The buyer marker refresh's own read.",
  },
  {
    site: "src/libraries/LibVaultWithdraw.sol:LibVaultWithdraw.withdraw",
    uses: 1,
    reason: "A wallet's own withdrawal.",
  },
];
// LEDGER-END

const calleeName = (expr) => {
  if (!expr || typeof expr !== 'object') return undefined;
  if (expr.nodeType === 'Identifier') return expr.name;
  if (expr.nodeType === 'MemberAccess') return expr.memberName;
  return undefined;
};

/** The screen calls and registry uses in src/, by site. Pure. */
export function screenSites(units, { sourceText = () => undefined } = {}) {
  const strict = new Map();
  const lenient = new Map();
  const registry = new Map();
  const bump = (map, key, label, line) => {
    const s = map.get(key) ?? { count: 0, refs: [] };
    s.count += 1;
    s.refs.push({ label, line });
    map.set(key, s);
  };
  for (const unit of units) {
    const path = unit.absolutePath;
    if (typeof path !== 'string' || !path.startsWith('src/')) continue;
    const text = sourceText(path);
    walk(unit, (node, ancestors) => {
      const key = `${path}:${enclosingName(ancestors)}`;
      if (node.nodeType === 'FunctionCall') {
        const name = calleeName(node.expression);
        if (STRICT.has(name)) bump(strict, key, name, lineOf(node.src, text));
        else if (LENIENT.has(name)) bump(lenient, key, name, lineOf(node.src, text));
      } else if (node.nodeType === 'MemberAccess' && node.memberName === REGISTRY) {
        bump(registry, key, REGISTRY, lineOf(node.src, text));
      }
    });
  }
  return { strict, lenient, registry };
}

function ledgerProblems(found, listed, what, fix) {
  const problems = [];
  const byKey = new Map(listed.map((e) => [e.site, e]));
  for (const [key, s] of [...found].sort(([a], [b]) => a.localeCompare(b))) {
    const where = s.refs.map((r) => `${r.label}${r.line ? ` @${r.line}` : ''}`).join(', ');
    const e = byKey.get(key);
    const n = e?.uses;
    if (!e) problems.push(`${key}: ${s.count} ${what} not listed (${where}) — ${fix}`);
    else if (n !== s.count) problems.push(`${key}: listed with ${n}, found ${s.count} (${where}) — a changed count is a new read to justify`);
  }
  for (const e of listed) {
    if (!found.has(e.site)) problems.push(`${e.site}: listed, but makes no such read any more — remove the entry`);
    if (!e.reason || !e.reason.trim()) problems.push(`${e.site}: listed without a reason`);
  }
  return problems;
}

/** Problems with the found sites against the ledgers. Pure. */
export function verdict(found, lenientSites = LENIENT_SITES, registrySites = REGISTRY_SITES) {
  return [
    ...ledgerProblems(
      found.lenient,
      lenientSites,
      'lenient screen read(s)',
      'an opening step asks assertMayOpenScreen (a setting: assertSettingScreen); the sender of a step anyone may send, and a reward, ask assertRecipientNotBarred / isRecipientBarred; a step that may pass on an outage is listed with its reason',
    ),
    ...ledgerProblems(
      found.registry,
      registrySites,
      `use(s) of ${REGISTRY}`,
      'read it through LibVaipakam.confirmedFlagged, so a banned vault source counts',
    ),
  ];
}

const isMsgSender = (e) =>
  e?.nodeType === 'MemberAccess' &&
  e.memberName === 'sender' &&
  e.expression?.nodeType === 'Identifier' &&
  e.expression.name === 'msg';

/**
 * Steps anyone may send, with a sale route of the sender's choice, that do not
 * screen the sender in their own body. Pure.
 * @param steps the rows of permissionless-steps.json, by `Contract.fn(types)`
 */
export function unscreenedRouteSenders(units, steps) {
  const asked = Object.entries(steps)
    .filter(([sig, row]) => row.class !== 'user' && ROUTE_TYPE.test(sig))
    .map(([sig]) => sig.slice(0, sig.indexOf('(')));
  const screened = new Set();
  for (const unit of units) {
    walk(unit, (node, ancestors) => {
      if (
        node.nodeType === 'FunctionCall' &&
        SENDER_SCREENS.has(calleeName(node.expression)) &&
        isMsgSender(node.arguments?.[0])
      ) {
        screened.add(enclosingName(ancestors));
      }
    });
  }
  const problems = asked
    .filter((fn) => !screened.has(fn))
    .map((fn) => `${fn}: anyone may send it and the sender picks the sale route, but it does not refuse a flagged msg.sender by a rule that remembers a confirmed flag (PLT-065, PLT-066)`);
  if (!asked.length) problems.push('no step anyone may send takes a sale route — the sender rule would check nothing');
  return { problems, count: asked.length };
}

/**
 * Closing-rule reads where the remembering rule belongs: the sender of a step
 * anyone may send, and whoever is paid a reward for it. Pure.
 * @param steps the rows of permissionless-steps.json, by `Contract.fn(types)`
 */
export function forgetfulReads(units, steps, listed = LENIENT_SENDERS) {
  const open = new Set(
    Object.entries(steps)
      .filter(([, row]) => row.class !== 'user')
      .map(([sig]) => sig.slice(0, sig.indexOf('('))),
  );
  const allowed = new Set(listed.map((e) => e.step));
  const used = new Set();
  const problems = [];
  for (const unit of units) {
    if (typeof unit.absolutePath !== 'string' || !unit.absolutePath.startsWith('src/')) continue;
    walk(unit, (node, ancestors) => {
      if (node.nodeType !== 'FunctionCall') return;
      const name = calleeName(node.expression);
      if (name !== '_assertNotSanctioned' && name !== 'isSanctionedAddress') return;
      const fn = enclosingName(ancestors);
      const who = node.arguments?.[0];
      const paid = calleeName(who?.nodeType === 'FunctionCall' ? who.expression : who);
      if (isMsgSender(who)) {
        if (!open.has(fn)) return;
        if (allowed.has(fn)) used.add(fn);
        else problems.push(`${fn}: anyone may send it, but ${name}(msg.sender) forgets a confirmed flag while the screen cannot be read — ask assertRecipientNotBarred (PLT-065)`);
      } else if (REWARDED.has(paid) && !/\.preview/.test(fn)) {
        problems.push(`${fn}: ${name}(${paid}) decides a reward and forgets a confirmed flag while the screen cannot be read — ask isRecipientBarred (PLT-063, PLT-065)`);
      }
    });
  }
  for (const e of listed) {
    if (!used.has(e.step)) problems.push(`${e.step}: listed in LENIENT_SENDERS, but asks no closing rule of its sender any more — remove the entry`);
    if (!e.reason || !e.reason.trim()) problems.push(`${e.step}: listed in LENIENT_SENDERS without a reason`);
  }
  return problems;
}

export function main(argv = process.argv.slice(2)) {
  let outDir = BUILD_OUT_DIR;
  let draft = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outDir = argv[++i];
    else if (argv[i] === '--draft') draft = true;
    else {
      console.error(`check-sanctions-screens: unknown argument ${argv[i]}`);
      return 2;
    }
  }
  let build;
  try {
    build = loadBuild(outDir);
  } catch (e) {
    console.error(`  ✗ cannot read ${outDir}: ${e.message} — run check-measured-delivery.mjs first, or pass --out`);
    return 1;
  }
  if (build.problems.length) {
    for (const p of build.problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  const units = [...build.units.values()];
  if (!units.some((u) => u.absolutePath === HOME)) {
    console.error(`  ✗ ${HOME} is not among the compiled sources — the check would see nothing`);
    return 1;
  }
  const found = screenSites(units, {
    sourceText: (p) => {
      try {
        return readFileSync(join(CONTRACTS_DIR, p));
      } catch {
        return undefined;
      }
    },
  });
  if (draft) {
    for (const [k, s] of [...found.lenient].sort(([a], [b]) => a.localeCompare(b))) {
      console.log(JSON.stringify({ site: k, uses: s.count, names: s.refs.map((r) => `${r.label}@${r.line}`).join(' ') }));
    }
    for (const [k, s] of [...found.registry].sort(([a], [b]) => a.localeCompare(b))) {
      console.log('REGISTRY ' + JSON.stringify({ site: k, uses: s.count }));
    }
    return 0;
  }
  const { steps } = JSON.parse(readFileSync(join(CONTRACTS_DIR, 'permissionless-steps.json'), 'utf8'));
  const senders = unscreenedRouteSenders(units, steps);
  const problems = [...verdict(found), ...senders.problems, ...forgetfulReads(units, steps)];
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  const strictTotal = [...found.strict.values()].reduce((n, s) => n + s.count, 0);
  console.log(
    `  ✓ every sanctions screen states its rule (${strictTotal} opening-rule reads; ${found.lenient.size} listed lenient sites; registry read through confirmedFlagged; ${senders.count} route-picking steps refuse a flagged sender)`,
  );
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}
