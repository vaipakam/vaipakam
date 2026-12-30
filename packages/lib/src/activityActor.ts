/**
 * The wallet an activity row is filed under, per event (`activity_events.actor`).
 *
 * The loan and offer references come from the event's ABI by one rule
 * (`activityRefs.ts`, #1794), so an event needs an entry here only when it
 * has a meaningful actor. An event with no entry files with a NULL actor and
 * its references intact.
 *
 * Shared (#2658) because two layers read the same answer. The indexer files
 * each row by it; the app's Activity page receives a wallet's rows by it (the
 * `actor` match, beside the loan match), so the app's label catalog must name
 * every kind this table attributes. A kind added here without a label would
 * reach the page under a name generated from the contract's event, in English,
 * in every language. Keeping the table here, as data, lets the app's test read
 * the attributed kinds instead of keeping its own list of them.
 *
 * Keyed by a `Map`, not a plain object, so an event name that happens to be an
 * `Object.prototype` member never reads an inherited function as an entry.
 */

/** Reads the actor from a decoded event's args. */
type ActorRead = (args: Record<string, unknown>) => string | null;

/** The lower-cased string in `name`, or null when it holds anything else.
 *  Args reach this from a stored row as well as from a fresh decode, so a
 *  malformed field must read as no actor, never throw (#2708 r2). */
function str(args: Record<string, unknown>, name: string): string | null {
  const v = args[name];
  return typeof v === 'string' ? v.toLowerCase() : null;
}

/** The actor is the lower-cased address in `name`. */
const arg =
  (name: string): ActorRead =>
  (args) =>
    str(args, name);

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** The vault-emitted kinds filed under the account they name (see the
 *  entry below). Exported for the participant rule and its tests. */
export const VAULT_ACCOUNT_KINDS: readonly string[] = [
  'AccountRecovered',
  'AllowlistAddCancelled',
  'AllowlistAddRequested',
  'AllowlistAdded',
  'AllowlistRemoved',
  'DestinationVerified',
  'PositionMoveCancelled',
  'OwnLimitCancelled',
  'OwnLimitLoosening',
  'OwnLimitTightened',
  'PositionMoveDropped',
  'PositionMoveRequested',
  'PrimaryReplaced',
  'ProtectionDisabled',
  'ProtectionEnabled',
  'ProtectionRoleChanged',
  'ProtectionSettingApplied',
  'ProtectionSettingCancelled',
  'ProtectionSettingRequested',
  'RecoveryAddressCancelled',
  'RecoveryAddressCleared',
  'RecoveryAddressDropped',
  'RecoveryAddressRequested',
  'RecoveryAddressSet',
  'RecoveryClaimEnded',
  'RecoveryClaimRequested',
  'RecoveryClaimSettingCancelled',
  'RecoveryClaimSettingChanged',
  'RecoveryClaimSettingRequested',
  'ReplacementApproved',
  'ReplacementCancelled',
  // #3350 — the account's replacement delay: set, a lowering asked for, and
  // a pending lowering withdrawn.
  'ReplacementDelayLoweringDropped',
  'ReplacementDelayRequested',
  'ReplacementDelaySet',
  'ReplacementProposed',
  'ReplacementScheduled',
  'SignerAccepted',
  'SignerAddRequested',
  'SignerAdded',
  'SignerChangeCancelled',
  'SignerRemoveRequested',
  'SignerRemoved',
  'TrustedAddressNamed',
  'TrustedAddressRemoved',
  'VaultLocked',
  'LockPlatformSideWaiting',
];

const ACTIVITY_ACTOR: ReadonlyMap<string, ActorRead> = new Map<string, ActorRead>([
  ['OfferCreated', arg('creator')],
  ['OfferAccepted', arg('acceptor')],
  // The row's offer is the LENDER offer (#600) — see `intendedAlias` in
  // activityRefsPolicy.json. The actor is the matcher.
  ['OfferMatched', arg('matcher')],
  ['OfferCanceled', arg('creator')],
  // T-086 Round-8 (#358) §19.7 + Codex round-19 P2 #3 — Scenario A
  // terminal. The event carries (offerId, executor); `executor` is
  // the protocol's Seaport-conformant executor singleton (never a
  // real user), so it is never the actor. The BORROWER (= offer
  // creator) is who needs to see this row. We rely on the
  // `recordActivityEvents` enrichment pass having put the `creator`
  // field into `args` (looked up from the `offers` table) before this
  // mapper runs. When that lookup found nothing (an offer created in
  // the same batch), the row is filed with no actor rather than under
  // the executor contract (#2708 r1): its offer reference still files
  // it on the offer's timeline.
  ['OfferConsumedBySale', arg('creator')],
  // #193 / Codex round-2 P2 — denormalize the actor (= creator;
  // OfferMutateFacet's access gate guarantees msg.sender ==
  // offer.creator) + offerId so per-offer and per-wallet
  // activity filters surface modify events alongside the other
  // offer-mutation rows. Without this mapping the event lands
  // in activity_events with NULL refs and falls out of the
  // dashboard's offer-timeline + wallet-history queries.
  ['OfferModified', arg('creator')],
  ['LoanInitiated', arg('borrower')],
  ['LoanRepaid', arg('repayer')],
  // T-092 Phase 3 (#503) Codex round-4 P2 — `caller` is the
  // address that changed the loan's terms: whoever ran an extension
  // (the keeper, or the borrower-NFT owner directly), or the side that
  // completed a change both agreed (#4192). Indexed on-chain so
  // `pluckActivityRefs` can return it as the activity actor.
  // Without this, `?actor=...` filters would miss direct
  // borrower self-extensions because `DecodedLog` doesn't store
  // `msg.sender`.
  ['LoanTermsChanged', arg('caller')],
  ['LoanChangeAgreed', arg('by')],
  ['LoanChangeWithdrawn', arg('by')],
  // #3640 — the wallet that paid in a loan's last sale and took the
  // collateral. Who started the sale is not in its event.
  ['LastSaleBought', arg('buyer')],
  // The sale of an overdue loan's NFT collateral: who started it, and who
  // paid for the NFT and received it.
  ['NftSaleStarted', arg('by')],
  ['NftSaleBought', arg('buyer')],
  // #4973 — a safety step is its signer's own, whoever sent it.
  ['SafetyStepRun', arg('signer')],
  ['SafetyStepNonceCancelled', arg('signer')],
  ['SafetyPayoutStepRun', arg('signer')],
  // T-090 Sub 2 — `borrower` is `msg.sender` (current borrower-NFT
  // owner), the load-bearing authority root for the swap-to-repay
  // surface (see SwapToRepayFacet round-3 P2 #1).
  ['SwapToRepayExecuted', arg('borrower')],
  ['SwapToRepayPartialExecuted', arg('borrower')],
  // T-090 v1.1 (#389) Sub 2 (#417) — borrower-attributed events.
  ['SwapToRepayIntentCommitted', arg('committedBy')],
  ['SwapToRepayIntentCancelled', arg('cancelledBy')],
  // `Filled` attributed to the borrower who originated the
  // commit, NOT the Fusion solver who actually submitted the
  // fill tx (Codex round-1 PR #421 P2 — the Activity feed's
  // close-out row must reach the connected borrower, otherwise
  // they lose visibility of their own successful repay). The
  // `committedBy` field on `args` is stashed by the indexer
  // dispatcher BEFORE the row delete that releases it — see the
  // `SwapToRepayIntentFilled` branch in `processLoanLogs`.
  ['SwapToRepayIntentFilled', arg('committedBy')],
  // #1566 slice 3 — the fill's pre-hook took the committed lot out of the
  // borrower's vault, inside the fill. Actor = the borrower whose vault it
  // left; the fill's own `SwapToRepayIntentFilled` represents the transaction.
  ['SwapToRepayIntentLotPulled', arg('borrower')],
  // #1566 slice 2 — one row per move of a loan's vault-held fallback
  // custody (entry, each settlement slice, a retry's pull and restore, a
  // match leg, the return to the pledge). Actor = the counterparty the move
  // names; the action that moved it (liquidation, claim, cure, match)
  // represents the transaction.
  ['FallbackCustodyMoved', arg('counterparty')],
  // #393 v1-d.2 auto-roll. When the borrower hasn't claimed yet the loan
  // stays Repaid, so this is the only signal the lender side closed (the
  // proceeds were re-liened into the owner's intent capital and the lender
  // NFT burned). Actor = the intent owner whose loan rolled, so it surfaces
  // on `/activity?actor=<wallet>`.
  ['IntentLoanRolled', arg('owner')],
  // Leg A is the row's loan (see `intendedAlias` in
  // activityRefsPolicy.json). Actor is the matcher (msg.sender of the
  // entry-point call).
  ['InternalMatchExecuted', arg('matcher')],
  // #4131 — one leg of that match, naming the fee it paid the matcher (or
  // why none): the matcher is its actor too. Filed under the leg's loan.
  ['InternalMatchLegSettled', arg('matcher')],
  ['LenderFundsClaimed', arg('claimant')],
  ['BorrowerFundsClaimed', arg('claimant')],
  // T-034 PR2 — settler / advancer is the meaningful actor.
  ['PeriodicInterestSettled', arg('settler')],
  ['PeriodicInterestAutoLiquidated', arg('settler')],
  // #4537 C3a — a basket loan's periodic-interest sale: the settler ran it
  // (and received the reward); the loan stays open.
  ['BasketPeriodicInterestSettled', arg('settler')],
  // #2795 — the forced-sale breakdown is filed under whoever submitted the
  // sale (and received the bonus); a held extra paid on a handover under
  // the exiting holder it was paid to.
  ['ForcedSaleSettled', arg('keeper')],
  ['BorrowerHeldExtraPaid', arg('to')],
  // #1209 — the seller of a lender position keeps a claim on the interest
  // they earned. Every step of that claim is filed under the seller, who is
  // no longer a party to the loan, so the Claims page can find the loans
  // they hold a claim on (`/activity?actor=<seller>&kind=…`) and their feed
  // shows each payment.
  ['SellerInterestClaimRecorded', arg('seller')],
  ['SellerInterestPaid', arg('seller')],
  ['SellerInterestWithdrawn', arg('seller')],
  ['SellerInterestClaimClosed', arg('seller')],
  // #2814 / #3681 / #3808 — a borrowing's reserve (the payment reserve an
  // extension draws first, or the collateral reserve) is its depositor's own
  // money, and they may no longer own the borrowing (its loans moved on or
  // ended). Every step of it is filed under them, so the Claims page can find
  // the borrowings they hold a reserve on (`/activity?actor=…&kind=…`).
  ['BorrowingReserveFunded', arg('holder')],
  // The same funding drawn from the holder's own vault in place of a wallet.
  ['BorrowingReserveFundedFromVault', arg('holder')],
  ['BorrowingReserveWithdrawn', arg('holder')],
  // #4534 — a shared top-up move is the owner's own collateral moving between
  // two of their loans: filed under the owner, not under whoever submitted
  // it (a keeper or the owner; the caller is a party).
  ['SharedTopUpMoved', arg('owner')],
  // #4534 step 3b — a refill sets the owner's own vault balance aside in
  // their own reserve: filed under the owner, whoever sent the walk.
  ['ReserveRefillRuleSet', arg('owner')],
  ['ReserveRefillRun', arg('owner')],
  ['ReserveRefillSkipped', arg('owner')],
  ['RefillRuleEndedByPlatform', arg('owner')],
  // #3681 — each run of a standing instruction draws the holder's reserve:
  // filed under that holder, not under whoever ran it (the caller is a party).
  ['InterestPaidFromReserve', arg('holder')],
  // #3779 — a wallet payment is filed under whoever paid it.
  ['InterestPaidFromWallet', arg('payer')],
  ['DueRepaymentRun', arg('holder')],
  ['CollateralTopUpRun', arg('holder')],
  // #4537 A4 — the basket form: the reserve's holder, as CollateralTopUpRun.
  ['BasketLegTopUpRun', arg('holder')],
  ['ExtendChargeDrawn', arg('holder')],
  ['RepayPartialPeriodAdvanced', arg('advancedBy')],
  ['VPFIDepositedToVault', arg('user')],
  // RL-2 (#1303) — reward loop-closure events: actor = the wallet whose
  // claim / vault the VPFI moved through, so the Activity feed's
  // per-wallet filter surfaces them (the ledger itself lives in the
  // dedicated reward_* tables, not args_json).
  ['InteractionRewardsClaimed', arg('user')],
  ['RewardDeliveredToVault', arg('user')],
  ['VaultVpfiDebited', arg('user')],
  // #1566 — one settled chunk of a forfeited reward entry (the loan sweep or
  // the flagged-owner sweep). Actor = the entry's owner; loan = the loan it
  // accrued on, so the forfeit shows on that loan's timeline.
  ['RewardEntryForfeitSettled', arg('user')],
  // Position-NFT lifecycle. The "actor" for activity-feed filter
  // purposes is the recipient (`to`) — that's the wallet that
  // gained ownership and most likely cares to see the event in
  // their feed. The sender (`from`) appears in args_json; a
  // future enhancement could surface a second row per Transfer
  // keyed on `from` if the per-wallet feed needs to show
  // "outgoing" transfers explicitly.
  ['Transfer', arg('to')],
  // T-086 step 12 — prepay-listing events. The on-chain payloads
  // use slightly different field names: Posted carries `lister`,
  // Updated carries `lister`, Canceled carries `caller`. The loan_id is
  // present on all of them. Codex P2 round-2 on PR #304.
  // `PrepayCollateralSaleSettled` carries only `executor`, the protocol's
  // sale executor contract (its `msg.sender`), so it has no actor (#2708
  // r1); the loan reference files it on the loan's timeline.
  ['PrepayListingPosted', arg('lister')],
  ['PrepayListingUpdated', arg('lister')],
  ['PrepayListingCanceled', arg('caller')],
  // T-086 Round-6 / Block D (#345) — atomic match-rotation event.
  // The borrower (msg.sender) clicked Match; `matcher` is the
  // canonical actor for activity-feed purposes.
  ['PrepayListingMatched', arg('matcher')],
  // #2550 / #2559 — a fill the solver's capacity would have refused went
  // through on the intent owner's priority-routing credit. The row belongs on
  // the loan the fill opened and on the owner's feed, whose credit it spent.
  ['IntentPriorityFill', arg('owner')],
  // #2342 — a closed loan's owed VPFI entering or leaving a vault owner's
  // fee-tier exclusion. The row belongs on the loan's timeline, and on
  // the vault owner's feed while it charges them. `vaultOwner` is the zero
  // address when the side stops excluding anything, which names no wallet,
  // so the actor is left NULL rather than filed under 0x0.
  [
    'TierExclusionUpdated',
    (args) => {
      const owner = str(args, 'vaultOwner');
      return owner && owner !== ZERO_ADDRESS ? owner : null;
    },
  ],
  // The events a protected account's own VAULT emits (VaultProtection /
  // VaultRecovery; read by topic, emitter-checked, vaultEventScan.ts). Each
  // names the account as its first indexed topic, and the row is that
  // account's whoever acted in it (`by`, a signer, the recovery address):
  // the account owner is the wallet whose settings or ownership it changes.
  // `NonceBurned` has no entry: it is the vault's own bookkeeping.
  ...VAULT_ACCOUNT_KINDS.map((k) => [k, arg('account')] as [string, ActorRead]),
  // No entry, so no actor, by design for: a status edge (`LoanStatusChanged`),
  // a settlement or default record (`LoanSettled`, `LoanDefaulted`,
  // `OwedAt*Recorded`, …) and a system-triggered cancel
  // (`SwapToRepayIntentForceCancelled`, whose `source` is the Diamond). Each
  // is a consequence of the call that produced it, whose own row carries
  // the actor. Their loan references are still filed (`activityRefs.ts`).
  // An actor is always a participant (`activityParticipants.ts`), so no
  // entry here may read an address that rule classes as never a party (a
  // protocol contract, an asset, the treasury); its test enforces that.
]);

/** The wallet one decoded event is filed under, or null for none. */
export function activityActor(eventName: string, args: Record<string, unknown>): string | null {
  // A Map lookup on a decoded event name: only the readers listed above can
  // come back, and anything else names no actor.
  const read = ACTIVITY_ACTOR.get(eventName);
  return typeof read === 'function' ? read(args) : null;
}

/** Every event kind filed under a wallet as its actor. */
export function actorAttributedKinds(): ReadonlySet<string> {
  return new Set(ACTIVITY_ACTOR.keys());
}
