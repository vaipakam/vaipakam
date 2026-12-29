#!/usr/bin/env node
/**
 * Event-coverage guardrail.
 *
 * The indexer's `loans` / `offers` D1 tables are a projection of
 * on-chain state. For that projection to stay consistent, EVERY
 * contract event tagged `@custom:event-category state-change/loan-mutation`
 * or `state-change/offer-mutation` must either:
 *   (a) have a handler in `apps/indexer/src/chainIndexer.ts` — i.e. a
 *       `log.eventName === 'Foo'` branch in the dispatch — or
 *   (b) be in the explicit `DELIBERATELY_NOT_HANDLED` allowlist below,
 *       with a one-line reason.
 *
 * This script fails (exit 1) if any `state-change/{loan,offer}-mutation`
 * event is neither handled nor allowlisted. It's the enforcement
 * mechanism behind "the indexer is a projection — keep it complete":
 * the alternative (hand-maintained event lists + hand-written handlers)
 * silently drifts — see the May-2026 incident where the indexer's
 * `EVENT_ABI` had wrong arg counts on `LoanRepaid` / `LoanDefaulted`
 * (→ wrong topic0 → never decoded → every loan stuck `active`).
 *
 * Other `state-change/*` categories (vault / nft / treasury / claim /
 * reward) are NOT enforced here — the indexer schema doesn't model
 * those entities. They're still DECODED (the EVENT_ABI is derived from
 * the full compiled Diamond ABI) and recorded into `activity_events`
 * for the audit feed; they just don't drive a typed table.
 *
 * Run: `node apps/indexer/scripts/check-event-coverage.mjs`
 *      (or `pnpm --filter @vaipakam/indexer check-event-coverage`)
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..', '..', '..');
const CONTRACTS_SRC = join(REPO_ROOT, 'contracts', 'src');
const CHAIN_INDEXER = join(REPO_ROOT, 'apps', 'indexer', 'src', 'chainIndexer.ts');

/** State-change events the indexer deliberately does NOT reflect in a
 *  typed table — keep each with a one-line reason. Adding an entry here
 *  is a conscious decision; removing the corresponding contract event
 *  later just makes the allowlist entry dead (harmless). */
const DELIBERATELY_NOT_HANDLED = {
  LoanFeesLoweredAtSale:
    "the fee figures a loan carries, lowered by a sale; the indexer stores none of them (readers take a loan's fees from the contract), so no row changes",
  BasketSlotSet:
    "#4537 — a basket Auto-lend slot's terms, link and accepted assets; folded by autoLendBook.ts (recordAutoLendBook, called from chainIndexer.ts) into auto_lend_slot under the zero collateral key and into basket_slot_assets, not by a branch here",
  BasketSlotCancelled:
    '#4537 — the basket slot\'s end; folded by autoLendBook.ts as BasketSlotSet is (the slot goes inactive and its accepted assets are removed)',
  LenderIntentRateTermsSet:
    "#3635 A / #3713 — a lender intent slot's market link and warnings mask; the indexer models no per-slot settings, and the app reads the slot's link from the contract",
  LoanInterestPaid:
    '#3755 — the per-loan interest a settlement paid; no loans-row field changes yet. The indexer change that records it per loan (and moves the #3751 rate band onto it) removes this entry',
  LoanInterestUndelivered:
    '#3755 — the take-back counterpart of LoanInterestPaid; handled together with it, so this entry goes with that one',
  SwapInSlotSet:
    "#4191 — a lender intent slot's consent to collateral swaps onto its asset; the indexer models no per-slot settings, and the app reads the consent from the contract",
  IntentCalmCheckSet:
    "a lender intent slot's calm-price setting; the indexer models no per-slot settings, and the app reads the slot from the contract",
  BorrowingOpened:
    "#3808 — a borrowing (a group of one owner's loans sharing reserves and standing instructions) opened; the indexer models no borrowing groups, the app reads membership from the contract (borrowingOf / getBorrowing), and no loans-row field changes",
  BorrowingLoanAdded:
    '#3808 — a loan joined a borrowing; membership only, read from the contract as BorrowingOpened is, no loans-row field changes',
  BorrowingLoanDropped:
    "#3808 — a loan stopped counting in a borrowing (closed, its token moved, or added elsewhere); the loan's own state change is the event that caused it, which the indexer handles",
  BorrowingLoanSeparated:
    '#3808 — the owner took a loan out of its borrowing; membership only, no loans-row field changes',
  BorrowingGatherQueued:
    '#3808 — a request to add a loan to a borrowing, waiting its delay; membership only, no loans-row field changes',
  BorrowingGatherCancelled:
    '#3808 — a queued gather withdrawn; membership only, no loans-row field changes',
  StandingInstructionsSet:
    "#3681 — a loan's standing instructions are settings the app reads from the contract; no loans-row field changes",
  ReserveLegSet:
    "#4537 A4 — the owner names which leg of a basket loan the borrowing's collateral reserve tops up; a borrowing setting the app reads from the contract (getBorrowingReserve), no loans-row field changes",
  StandingInstructionsCleared:
    "#3681 — as StandingInstructionsSet: settings only, no loans-row field changes",
  InterestPaidFromReserve:
    '#3681 — interest paid from the payment reserve; a payment that closes the period emits PeriodicInterestSettled in the same transaction, which advances last_period_settled_at',
  InterestPaidFromWallet:
    '#3779 — the interest so far, paid from a wallet; a payment that closes the period emits PeriodicInterestSettled in the same transaction, which advances last_period_settled_at',
  InterestPaymentBooked:
    'the one interest booking shared by the periodic sale, the reserve payment and the internal match (#3819); the period advance it can cause is PeriodicInterestSettled, which the indexer handles',
  RepaymentLegsFromReserve:
    "#3681 — the legs of a repayment drawn from the reserve; the loan's state changes through LoanRepaid in the same transaction, which the indexer handles",
  DueRepaymentRun:
    '#3681 — a due repayment run from the reserve; the repayment itself is RepayFacet.repayLoan, whose LoanRepaid the indexer handles',
  ExitInstructionSet:
    "#3752 — a loan's exit instruction is a setting the app reads from the contract; no loans-row field changes",
  ExitInstructionChangeQueued:
    '#3752 — as ExitInstructionSet: a waiting change to a setting, no loans-row field changes',
  ExitInstructionCleared:
    '#3752 — as ExitInstructionSet: settings only, no loans-row field changes',
  ExitInstructionChangeApplied:
    '#3808 — a due exit-instruction change of a borrowing written as the live settings by an ordinary write (a run or the next setting) while the vault is unlocked, never at a lock; settings only, no loans-row field changes',
  ExitInstructionChangeCancelled:
    '#3808 — a waiting exit-instruction change of a borrowing was cancelled by a protected-vault lock or replacement, due or not; settings only, no loans-row field changes',
  ExitInstructionRun:
    "#3752 — the run record of a close on the holder's instruction; the loan closes through SwapToRepayExecuted in the same transaction, which the indexer handles. Showing the closing as 'repaid by your instruction' is the indexer follow-up of #3752",
  ExitReductionRun:
    "#3752 — the run record of a reduction on the holder's instruction; the loan's principal and collateral change through SwapToRepayPartialExecuted in the same transaction, which the indexer handles",
  BasketExitRun:
    "#4537 C3c — the run record of the exit instruction on a basket loan; the loan closes or is reduced through BasketRepaySettled (kind 6 or 7) in the same transaction, which the indexer handles",
  RepaidWithVaultAsset:
    "#4210 — the record of a repayment paid by selling a token from the holder's vault; the loan closes or its principal falls through LoanRepaid / PartialRepaid in the same transaction, which the indexer handles. Showing the sale (token sold, proceeds, leftover) is the indexer follow-up of #4210",
  LoanChangeAgreed:
    "#4192 — one side's agreement to new terms, which moves nothing and ends without an event (a transfer, a lock, a repayment, its end date). The standing is read from getLoanChange, never from a row; the notice to the other side is notifications.ts's",
  LoanChangeWithdrawn:
    '#4192 — one side took its agreement back; no loans-row field changes, and the notice to the other side is notifications.ts\'s',
  ExtensionFeeCharged:
    '#3649 — the added initiation fee an extension charges; the term and rate the loans row tracks change through LoanTermsChanged in the same transaction, which the indexer already handles. The fee and the term paid for are not loans-row fields today',
  PartialCollateralWithdrawn:
    'TEMPORARY — the handler needs the `newCollateralAmount` field added to the event in commit bd0e4aa, which is not yet on-chain. When the next contracts redeploy lands (+ ABI re-export + indexer redeploy), add a `log.eventName === "PartialCollateralWithdrawn"` branch (UPDATE loans SET collateral_amount = newCollateralAmount) and REMOVE this entry — the deadAllowlist check will flag it if you forget the removal',
  LoanFallbackPending:
    'transient status — the indexer keeps loans.status=active through the fallback episode; the eventual terminal event still applies',
  LoanCuredFromFallback:
    'transient — pairs with LoanFallbackPending; D1 status was never moved off active',
  SwapToRepayIntentLotPulled:
    '#1566 slice 3 — custody provenance for an intent fill: the pre-hook took the committed lot out of the borrower vault inside the fill, and the same call carries it to the taker. The loan closes through SwapToRepayIntentFilled in that transaction, which the indexer already handles, so no loans-row field changes; surfacing the pull itself is deferred',
  FallbackCustodyMoved:
    '#1566 slice 2 — custody provenance for liquidation-fallback collateral held in the borrower vault under a lien: one event per row move (entry, each settlement slice, retry pull and restore, match legs, return to the pledge) with its amount and the amount still held. Loan status still derives from the status events (LoanFallbackPending, LoanCuredFromFallback and the terminal events), so no loans-row field changes; indexer surfacing of the custody trail is deferred',
  HeldRecommittedToIntent:
    '#3629 — held payments of an OPEN intent loan moved back into the owner\'s lending balance (#3811). The loan stays Active with the same principal and collateral, so no loans-row field changes; the balance is read live (getOwnerAssetSlots), and the event is surfaced through activity_events',
  CollectionOfferCreated:
    '#3328 — the parent offer\'s row comes from its OfferCreated; the set (kind, range or list root, exclusions, published ids) and the loan count are read live through getCollectionOffer and surfaced through activity_events. A typed collection table, which the keeper matcher (#3688) and the app need to list sets, is deferred to that work',
  SettlementLegParked:
    '#3669 — custody provenance for a settlement leg the token refused: it waits in the payer\'s vault under a lien for the lender side. The loan still reaches its terminal state through LoanRepaid / LoanDefaulted, which the indexer handles, so no loans-row field changes; the app reads getParkedLenderLeg, and indexer surfacing of the parked row is deferred',
  SettlementLegReleased:
    '#3669 — pairs with SettlementLegParked: the lender claim moved the parked leg to the lender side\'s vault, inside the claim the indexer already records',
  HeldLegParked:
    '#3396 — custody provenance for an open-loan lender payment the token refused: it waits in the payer\'s vault under a lien for the lender side. The payment step (partial repayment, periodic interest, partial liquidation, handover) is recorded by its own event, so no loans-row field changes; the app reads getParkedHeldLeg, and indexer surfacing of the held record is deferred with the parked-leg surfacing',
  HeldLegReleased:
    '#3396 — pairs with HeldLegParked: a permissionless release moved the record into the lender side\'s vault and held store; no loans-row field changes (the held store is read live)',
  LenderLegPaid:
    '#3268 — one event per lender leg that leaves through the settlement seam, naming the loan, the lender position token, the payer, the purpose, the amount and its principal part, and whether it was parked. The payment step itself is recorded by its own event (LoanRepaid, PartialRepaid, the liquidation and default events, the match), which the indexer already handles, so no loans-row field changes; surfacing the per-leg record (with the vault-event ledger) is deferred',
  LoanKeeperEnabled: 'per-loan keeper authorization — not modelled in the indexer schema',
  OfferKeeperEnabled: 'per-offer keeper authorization — not modelled',
  OfferPriceGuardSet:
    'the maker\'s price-move guard (#3358) — read live through getOfferPriceGuard; no offer row column depends on it yet (follow-up: lets the price-checkpoint keeper find guarded pairs)',
  OfferCreatorFullTariffSet:
    'per-offer creator Full VPFI fee-entitlement tariff opt-in (#1347) — a pre-acceptance authorization knob, not an offer-lifecycle state the indexer projects (dark until the fee-entitlement master switch arms)',
  OfferFullTariffConsentBy:
    'the wallet whose Full-tariff consent an offer carries (#3744; zero address = withdrawn) — a pre-acceptance authorization the indexer does not project, read live from the contract (dark until the fee-entitlement master switch arms)',
  OfferCanceledDetails: 'companion to OfferCanceled — extra fields not needed beyond the status flip',
  AutoDailyDeducted: 'NFT-rental daily-fee deduction — surfaced via activity_events, no loans row field for it',
  // NB (#1293): HFLiquidationTriggered + LiquidationDiscounted are now
  // HANDLED in chainIndexer.ts (Active→Defaulted) — they emit no
  // LoanDefaulted companion, so the earlier "arrives via LoanDefaulted"
  // reason was factually wrong and the loan was stranded active. Removed
  // from this allowlist.
  LoanPartiallyLiquidated:
    'partial-liquidation companion event — the loans row KEEPS its Active status with reduced principal/collateral (read via live RPC getLoanDetails), unlike the terminal HFLiquidationTriggered which IS handled (#1293). Schema-side size indexing is a follow-up.',
  AutoListOptOutCleared:
    'T-086 Round-7 (#355) — borrower-side opt-out clear is a UI-facing action signal, not a loans/offers row mutation. The opt-out flag is exposed as a live read via the production getter `NFTPrepayListingFacet.getPrepayListingAutoListOptedOut(uint256)` (Codex round-13 P2 #3 follow-up — added so the indexer / UI can render the live state without optimistic-retry against the auto-list reverts). Round-12 follow-up dropped the AutoListPosted / AutoListRotated events in favor of re-emitting the existing PrepayListingPosted / PrepayListingUpdated (those ARE handled), so this is the only auto-list signal that does not fold into an existing handler.',
  AutoListOptedOut:
    '#3182 — the holder opts the loan out of the grace auto-listing: the same UI-facing setting signal as AutoListOptOutCleared, read live through getPrepayListingAutoListOptedOut; no loans/offers row mutation.',
  PostParallelSaleListing:
    'T-086 Round-8 (#358) §19.5 — UI-facing breadcrumb so the dapp can publish the order JSON to OpenSea + render the "this offer has a live OpenSea listing" banner. Not a loans/offers row mutation — the offer row stays Open (the §19.7e ConsumedBySale terminal flip only fires on actual sale fill). Indexer follow-up: surface the parallel-sale order hash in /offers/{id} via a fresh `getOffer` read-back, sourcing the row mutation from the eventual OfferConsumedBySale / OfferCanceled event instead.',
  ParallelSaleLockReleased:
    'T-086 Round-8 (#358) §19.7f — non-destructive unwind of the parallel-sale binding (offer stays Open). Mirrors the AutoListOptOutCleared rationale: UI-facing signal, no loans/offers row mutation.',
  OfferSaleProceedsCredited:
    'T-086 Round-8 (#358) §19.7 — companion event recording the proceeds amount credited to the borrower\'s vault protocol-tracked balance. UI-facing breadcrumb so the borrower\'s "withdrawable balance" pane can refresh; no loans/offers row field for it directly (the proceeds land in `vaultProtocolTrackedBalance` which the standard `vaultWithdrawERC20` pulls from). Schema-side activity_events surfacing is a follow-up.',
  CollateralSaleProceedsSplit:
    '#2876 — the per-recipient split of a collateral sale\'s proceeds, from EITHER listing type (the loan-keyed prepay listing and the offer-keyed parallel sale both pay one proceeds leg to the Diamond, which settles the loan as a repayment: the lender\'s due into the stored lender\'s vault for the claim, the treasury net of the lender\'s yield-fee discount, the borrower holder\'s remainder to their wallet or held for their claim). Replaces the parallel-sale-only OfferSaleProceedsSplit. The loan-side terminal flip is recorded via `PrepayCollateralSaleSettled` and the LibLifecycle status chain, which are handled; this companion event carries the breakdown for activity_events surfacing.',
  PrepaySaleListingSynced:
    '#1144 (S10 Invariant B) — permissionless sanctions-sync breadcrumb for a LOAN-keyed prepay listing. Its authoritative state effects are handled elsewhere: when a flagged recipient is found the sync cancels the listing via the shared `_cancel`, which co-emits `PrepayListingCanceled` (reason SanctionsSync) — an event the indexer ALREADY handles — and the confirmed-flagged registration is the on-chain fail-closed `sanctionsConfirmedFlagged` registry (read at fill time, not modelled in the indexer schema). The sync event itself is a UI/keeper breadcrumb with no loans-row field.',
  PrepaySaleOfferSynced:
    '#1144 (S10 Invariant B) — offer-keyed twin of PrepaySaleListingSynced. Mirrors the allowlisted `ParallelSaleLockReleased` rationale: the offer row stays Open (the parallel-sale binding is a UI-facing signal, not an offers-row mutation), and the security-authoritative effect is the on-chain `sanctionsConfirmedFlagged` registration consulted fail-closed at fill, not indexed.',
};

/** Recursively collect every `.sol` file under a directory. */
function walkSol(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) out.push(...walkSol(p));
    else if (entry.endsWith('.sol')) out.push(p);
  }
  return out;
}

// ── 1. Collect `state-change/{loan,offer}-mutation` events ─────────────
// The annotation `/// @custom:event-category state-change/X` sits on the
// line(s) immediately before the `event Foo(...)` declaration. Match the
// annotation, then the nearest following `event <Name>(`. The non-greedy
// `[\s\S]*?` between them tolerates additional natspec lines but stops at
// the first `event`.
const ENFORCED_CATEGORIES = new Set([
  'state-change/loan-mutation',
  'state-change/offer-mutation',
]);
const stateChangeEvents = new Map(); // name -> { file, category }
const ANNOT_RE =
  /@custom:event-category\s+(state-change\/[a-z-]+)[\s\S]*?\n\s*event\s+([A-Za-z0-9_]+)\s*\(/g;
for (const file of walkSol(CONTRACTS_SRC)) {
  const src = readFileSync(file, 'utf8');
  let m;
  while ((m = ANNOT_RE.exec(src)) !== null) {
    const [, category, name] = m;
    if (!ENFORCED_CATEGORIES.has(category)) continue;
    // First declaration wins (same event re-declared across facets is
    // fine — identical signature). Keep the first file we saw it in.
    if (!stateChangeEvents.has(name)) {
      stateChangeEvents.set(name, { file: relative(REPO_ROOT, file), category });
    }
  }
}

// ── 2. Collect handled event names from chainIndexer.ts ────────────────
const indexerSrc = readFileSync(CHAIN_INDEXER, 'utf8');
const handled = new Set();
for (const m of indexerSrc.matchAll(/log\.eventName === '([A-Za-z0-9_]+)'/g)) {
  handled.add(m[1]);
}

// ── 3. Diff ────────────────────────────────────────────────────────────
const missing = [];
const deadAllowlist = [];
for (const [name, info] of stateChangeEvents) {
  if (handled.has(name)) continue;
  if (name in DELIBERATELY_NOT_HANDLED) continue;
  missing.push({ name, ...info });
}
// Flag allowlist entries that no longer correspond to a real contract
// event (or that have since been handled) — keeps the allowlist honest.
for (const name of Object.keys(DELIBERATELY_NOT_HANDLED)) {
  if (!stateChangeEvents.has(name)) {
    deadAllowlist.push(`${name} (no such state-change/{loan,offer}-mutation event)`);
  } else if (handled.has(name)) {
    deadAllowlist.push(`${name} (now handled in chainIndexer.ts — remove from allowlist)`);
  }
}

// ── 3b. The vault-emitted events ───────────────────────────────────────
// A protected account's vault emits its protection and recovery events
// (`VaultProtection`, `VaultOwnLimits`, `VaultReplacement`, `VaultRecovery`);
// the Diamond never does, so the address-filtered scan cannot see them and one
// went dark on main for exactly that reason (keeper #3797 / #4028). The indexer
// reads them in `vaultEventScan.ts`, by topic, against the shared library's
// list of those four contracts' events (`VAULT_PROTECT_EVENTS_ABI`), and keeps
// a log only when its emitter is the vault the factory recorded for the
// account its FIRST indexed topic names. So, for every vault event:
//   - its first input is an indexed `address account`, which the emitter
//     check reads;
// and the scan is still wired: the module decodes against
// `VAULT_PROTECT_EVENTS_ABI` and `chainIndexer.ts` calls it.
const ABIS_DIR = join(REPO_ROOT, 'packages', 'contracts', 'src', 'abis');
const abiEvents = (file) => {
  const raw = JSON.parse(readFileSync(join(ABIS_DIR, file), 'utf8'));
  return (Array.isArray(raw) ? raw : raw.abi).filter((i) => i.type === 'event');
};
const vaultProblems = [];
const protectionEvents = ['VaultProtection', 'VaultOwnLimits', 'VaultReplacement', 'VaultRecovery'].flatMap((n) =>
  abiEvents(`${n}.json`),
);
for (const e of protectionEvents) {
  const first = e.inputs[0];
  if (!first || first.name !== 'account' || first.type !== 'address' || first.indexed !== true) {
    vaultProblems.push(`${e.name}: first input is not an indexed \`address account\`, which the emitter check reads`);
  }
}
const vaultScanSrc = readFileSync(join(REPO_ROOT, 'apps', 'indexer', 'src', 'vaultEventScan.ts'), 'utf8');
if (!/VAULT_EVENTS = VAULT_PROTECT_EVENTS_ABI as/.test(vaultScanSrc)) {
  vaultProblems.push('vaultEventScan.ts no longer derives its events from VAULT_PROTECT_EVENTS_ABI');
}
if (!/await scanVaultEventLogs\(/.test(indexerSrc)) {
  vaultProblems.push('chainIndexer.ts no longer calls scanVaultEventLogs');
}

// ── 4. Report ──────────────────────────────────────────────────────────
let failed = false;
if (vaultProblems.length) {
  failed = true;
  console.error('✗ vault-emitted events the indexer would not read or could not check:\n');
  for (const p of vaultProblems) console.error(`    ${p}`);
  console.error('');
}
if (missing.length) {
  failed = true;
  console.error('✗ state-change/{loan,offer}-mutation events with no chainIndexer.ts handler:\n');
  for (const m of missing) console.error(`    ${m.name}   [${m.category}]   ${m.file}`);
  console.error(
    '\n  Add a `log.eventName === \'<Name>\'` branch in apps/indexer/src/chainIndexer.ts,\n' +
      '  or add the event to DELIBERATELY_NOT_HANDLED in this script with a one-line reason.\n',
  );
}
if (deadAllowlist.length) {
  // Stale allowlist entries are a warning, not a hard failure — they
  // don't break correctness, but cleaning them up keeps signal high.
  console.warn('⚠ DELIBERATELY_NOT_HANDLED has stale entries:\n');
  for (const e of deadAllowlist) console.warn(`    ${e}`);
  console.warn('');
}
if (!failed) {
  console.log(
    `✓ event-coverage OK — ${stateChangeEvents.size} enforced state-change events ` +
      `(${[...stateChangeEvents].filter(([n]) => handled.has(n)).length} handled, ` +
      `${[...stateChangeEvents].filter(([n]) => n in DELIBERATELY_NOT_HANDLED).length} allowlisted); ` +
      `${protectionEvents.length} vault-emitted events read and emitter-checked.`,
  );
}
process.exit(failed ? 1 : 0);
