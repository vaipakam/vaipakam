# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project level instruction

- Currently developing a project called 'Vaipakam' (a Tamil name for 'Bank') which is a 'non-custodial, vault-to-vault lending and borrowing platform (fixed rate and term agreed by lender and borrower, no pool, no middleman), with NFT rental'.
- Follow the coding standards, style conventions and develop code by following best practices approach and with proper nat comments
- Expects the code maintainability easier
- Expects decisions based on architecturally strong Layered & Modular Approach
- GitHub repo for this project is: https://github.com/vaipakam/vaipakam.
- Always look for a better approach and let the user know about it to decide

### Clean architecture and fund transparency outrank effort (user directive 2026-09-09)

**Verbatim intent: always go for the architecturally clean approach and the
most transparent way on funds and operation details — do things accordingly
and appropriately EVEN IF IT TAKES MORE EFFORT AND TIME.**

This is a standing tie-breaker, not a preference. When a cheaper option and a
cleaner one both satisfy the request, the cleaner one is the requirement.

- **Structure over speed.** Take the layered, modular placement even when it
  costs an extra module, an extra seam, or another review round. Where the
  clean version is genuinely outside the change at hand, say so and open an
  issue — never ship the shortcut silently.
- **Funds and lifecycle state get stated, never implied.** Any surface
  touching principal, interest, fees, collateral, claims, or a position's
  status must say what it knows, say what it does not know, and never render
  a figure or an outcome it cannot substantiate. An unstated unknown is a
  defect. This is why the forced-close card names no amount, why the protocol
  console reports an undeterminable age as unknown rather than as an age, and
  why a settlement route the app cannot drive says so instead of offering a
  button that would fail.
- **Operational posture is disclosed.** Where a deployment's own config
  changes what a user sees or may do, the surface says the config exists.
  Hiding a capability behind a flag without telling the reader is the failure
  this rule prevents.
- **Docs vs code divergence resolves toward intent.** `docs/CanonicalSpec/`
  (where a section is canonical) and `docs/FunctionalSpecs/` (everywhere
  else) state what the platform is MEANT to do; when one and the code
  disagree, the code is the candidate bug. Resolving a divergence by rewriting the spec to
  match the implementation requires an explicit recorded human decision —
  see `_CodeVsDocsAudit.md`.
- **Prefer the honest expensive answer to the cheap confident one.** Copy
  admitting an intrinsic race, an unknown timestamp, or an unroutable
  settlement is better product than copy implying a certainty the system does
  not have.

The same principle is recorded for all agents in
[`AGENTS.md`](AGENTS.md) under "Standing principle".

### Root fix first (user directive 2026-12-21)

Before designing or fixing anything, look for the root fix: the one rule,
seam or host every affected path passes through. Check that fixing it there
is right for every downstream path, found from the code. Fix path by path only
when the root cannot take the fix, and say why. Every design card, design doc
and fix carries a "Root check" with those answers. The rule, the four
questions and what a review checks are in [`AGENTS.md`](AGENTS.md) under
"Root fix first". The round-15 root scout in the Codex policy below stays as
the backstop.

## Build & Test Commands

All commands must be run from the `contracts/` directory:

```bash
# Build
forge build

# Run all tests
forge test

# Run a single test file
forge test --match-path test/RepayFacetTest.t.sol

# Run a single test function
forge test --match-test testRepayLoan

# Run tests with verbosity (traces on failure)
forge test -vvv

# Gas snapshots
forge snapshot

# Coverage
forge coverage
```

**Compiler:** Solidity 0.8.29 with `viaIR = true`, optimizer at 200 runs, EVM target `prague` pinned in every profile (#2973: unpinned, the target followed whichever forge built it). Raise the pin only once every deploy chain runs the newer fork. Fuzz: 1000 runs, invariant: 100 runs.

## Architecture

This is a **non-custodial, vault-to-vault lending platform** using the **EIP-2535 Diamond Standard** (multi-facet proxy).

### Diamond Pattern

`VaipakamDiamond.sol` is the single entry point. All calls hit its `fallback()`, which routes to the correct facet by function selector. All facets share storage through `LibVaipakam.sol` at position `keccak256("vaipakam.storage")`.

Cross-facet calls use `address(this).call(abi.encodeWithSelector(...))` — this goes through the Diamond's fallback and routes to the target facet.

### Per-User Vault

`VaipakamVaultImplementation.sol` is a UUPS upgradeable implementation. `VaultFactoryFacet` deploys one `ERC1967Proxy` per user (clone factory pattern). Each user's assets (ERC20/ERC721/ERC1155) are held in their own isolated vault — no commingling.

### Core Facets & Loan Lifecycle

| Facet                  | Role                                                                        |
| ---------------------- | --------------------------------------------------------------------------- |
| **OfferCreateFacet**   | Create lending & borrowing offers (cancellation → OfferCancelFacet, range-matching → OfferMatchFacet) |
| **OfferAcceptFacet**   | Accept an offer → initiate the loan. **`chargeBorrowerLifAndDeliver` is NOT here** — #1835 moved it to `OfferAcceptFeeFacet` below, so a grep of this facet for the LIF charge comes back empty |
| **OfferAcceptFeeFacet** | The borrower-LIF charge + net-principal delivery `_acceptOffer` reaches via `crossFacetCall`. Split out of `OfferAcceptFacet` in #1835, which had reached 24,412 bytes — 164 under EIP-170, less than one cross-facet call, so every queued accept-path change was undeployable (the #1780 condition again). The seam was ALREADY a Diamond boundary: the charge has been `external` + `address(this)`-gated since it was written, run behind a self-call so its stack depth stays out of `_acceptOffer`'s at-budget viaIR frame. Selector unchanged by the move. **The two must be refreshed together** — one behaviour across a self-call, so refreshing either alone runs half the accept on pre-split code |
| **OfferAcceptTermsFacet** | The accept-terms check (#662): `verifyAndBindAccept`, the `address(this)`-gated self-call that has the acceptor's vault check its `Accept` commitment to exactly these terms (EIP-712 in the vault's own domain, `LibAcceptTerms.commitmentTerms`), consumes its nonce, binds every loan-affecting field against the stored offer and injects the acknowledgements the accept reads. Split off `OfferAcceptFacet` in #3851 as a pure move, to make room for the offer travelling as a value. The direct accepts (`acceptOffer`, `acceptOfferWithPermit`), `SignedOfferFacet` and `CollectionOfferFacet` all self-call it. Its four errors (`OfferTermsMismatch`, `AcceptSignatureInvalid`, `AcceptorMismatch`, `AcceptNonceUsed`) are declared in `IVaipakamErrors`, selectors unchanged. **`verifyAndBindAccept` is NOT on OfferAcceptFacet any more.** **Refreshed together with OfferAcceptFacet, SignedOfferFacet and CollectionOfferFacet**: an accept refreshed without the host reverts `FunctionDoesNotExist` before any value moves. `RefreshAllFacetsInPlace` and `ReplaceStaleFacets` carry it; hand-built test Diamonds add it with `LibTestAcceptTermsCut.withAcceptTermsHost` |
| **LoanFacet**          | Initiate loans, enforce HF >= 1.5 and LTV constraints                       |
| **LoanOpenRecordFacet** | The loan's opening record (#3851): `recordLoanOpened`, the `address(this)`-gated self-call `LoanFacet.initiateLoan` makes for every loan it announces (never for a lender-sale vehicle). It emits `LoanInitiated` and `LoanInitiatedDetails` (still declared on `LoanFacet` and emitted by name, so `LoanFacetABI` keeps them), records the rate warnings and the integrator's loan, and states the health factor the opening gate computed (handed over in `LibCarried.OpenRecord`, never priced again). It records and emits only: no guard of its own, no value moves, no loan term written. It also hosts `recordOpeningFees(loanId, paysOpeningFee)`, a second Diamond-only self-call `LoanFacet` makes while it copies the offer: the one write of the fee figures a loan is held to (`LibLoanFees.recordAtOpening`), which only a sale of the loan may lower. Split off `LoanFacet` when same-call loan creation left it 17 bytes of EIP-170 room. **The two events are NOT emitted from LoanFacet's code any more.** **Refreshed together with LoanFacet**: a LoanFacet refreshed without the host reverts `FunctionDoesNotExist` on every loan it opens (a hard revert, never an unannounced loan). `RefreshAllFacetsInPlace` and `RedeployFacets` carry it; hand-built test Diamonds add it with `LibTestLoanOpenRecordCut.withLoanOpenRecordHost` |
| **BasketLoanFacet** / **BasketAcceptFacet** | Basket loans (#4537 A3b). `BasketAcceptFacet.acceptBasketOffer` has the acceptor's vault check its `BasketAccept` commitment (the single accept's terms plus the collateral legs, same vault domain and nonce space, through `OfferAcceptTermsFacet.verifyAndBindBasketAccept`), stages exactly the signed legs (`LibBasketStage`, transient) and runs the ordinary accept (`OfferAcceptFacet.acceptStoredInternal`). `OfferAcceptTermsFacet.requireOfferAcceptable` (asked by every accept) refuses a basket offer by name unless legs are staged (`BasketOfferNeedsBasketAccept`), so every other accept route refuses it. Three Diamond-only steps on `BasketLoanFacet`: `basketTransactionValue` (the accept's identity-check value: principal plus every staged leg), `takeBasketCollateralIn` (the accept's pull or release in place of a single collateral's) and `openBasketCollateral` (`LoanFacet.initiateLoan`'s basket branch, keyed on the stored offer's leg record: the legs, each admitted again, the opening caps, the leg record's one writer, exposure room and cadence per leg, the one lien, the basket's opening verdict). `BasketLegsOpened` (declared on `BasketLoanFacet`, emitted by `LoanOpenRecordFacet`) is the basket loan's collateral statement; `LoanInitiated` names collateral 0 for a basket. **Refreshed together with OfferAcceptFacet, OfferAcceptTermsFacet, LoanFacet and LoanOpenRecordFacet** |
| **BasketSignedOfferFacet** | A lender's signed basket offer (#4537 A3c). Its own EIP-712 type, `SignedBasketOffer(SignedOffer offer,CollateralLeg[] legs)` (`LibBasketSignedOffer`, the signed-offer domain), so a single signed offer never fills as a basket nor the reverse. `acceptSignedBasketOffer` runs the signed offer's fill checks (`LibSignedOffer.vetFailure`) keyed by the basket order hash, verifies the lender's signature, marks the order filled, materializes it from the lender's vault through the Diamond-only `BasketOfferFacet.createSignedBasketOfferVault` and fills it through `LibBasketFill` (the one basket fill, shared with `BasketAcceptFacet`) with the acceptance keyed by the order hash. Lender, vault-backed, alone and without the Full tariff only. `cancelSignedBasketOffer` is the signer's on-chain cancel. **Refreshed together with BasketOfferFacet, BasketAcceptFacet, OfferAcceptFacet, OfferAcceptTermsFacet, BasketLoanFacet, LoanFacet and LoanOpenRecordFacet** |
| **BasketSlotFacet** | A lender's basket Auto-lend slot (#4537 A3d): `setBasketSlot` / `cancelBasketSlot` / `getBasketSlot`. Two or three accepted assets, each with the lender's own cap (1 to 10,000 bps, `BasketFacet.requireBasketLegsAdmitted`), in place of one collateral asset and `maxInitLtvBps` (always zero). Keyed (owner, lendingAsset, `address(0)`, slot) in the shared slot lists, so it shares the lending balance, slot and closing-day limits, floor, keeper feed and ledger (`MarketLedgerFacet.syncSlot`; the (lendingAsset, 0) row is the owner's BASKET slots, never a pair). Terms in `Storage.basketIntent`, assets in `basketIntentLegs`. **Every walk reads a slot's terms through `LibVaipakam.intentAt`**, and every entry taking a slot's collateral from its caller refuses the basket key by name first (`LibBasketSlot.requirePairKey`, `BasketNotSupported(route)`); `check-intent-reads.mjs` (predeploy 1d2c) holds both. No fill yet (A3d-2). **Refreshed together with LenderIntentFacet, LenderIntentViewFacet, MarketLedgerFacet, BasketFacet and every facet carrying the refusal** |
| **BasketOpenStepFacet** / **BasketOpenSaleFacet** | The sale steps that leave a basket loan open (#4537 C3). `BasketOpenStepFacet.settleBasketPeriodicInterest(loanId, LegQuotes)` is the basket twin of `RepayPeriodicFacet.settlePeriodicInterest`: the same preconditions (`LibPeriodicInterest.requireSettleDue`), a covered period only closes, a short one sells the legs to the shortfall through the Diamond-only `BasketOpenSaleFacet.sellBasketPeriodic`, which sells each leg in the chain's order through `LibBasketLegSale` (the one leg sale, shared with `BasketSaleFacet`), refuses the whole step by name when a leg sale would lower the basket's health (`BasketLegLowersHealth`) and books the proceeds through the single-asset periodic booking (`LibForcedSaleBook.bookPeriodic`). `previewBasketPeriodic` gives the keeper the plan and names that refusal. Every basket sale reads its floor from `SaleFloorFacet.basketLegFloorBps` (each leg's own pair and calm test, the stricter of its recorded and live tier, the 110% cushion on the whole basket through A2's valuation). **Refreshed together with BasketSaleFacet, SaleFloorFacet, BasketFacet, ForcedSaleFacet and RepayPeriodicFacet** |
| **BasketHolderStepFacet** | The steps a basket loan's holder chooses (#4537 C3b): `swapToRepayBasketFull(loanId, LegQuotes, validUntil)` and `swapToRepayBasketPartial(loanId, repayAmount, LegQuotes, validUntil)`, the basket twins of `SwapToRepayFacet.swapToRepayFull` and `SwapToRepayPartialFacet.swapToRepayPartial` (the same gates), and `previewSwapToRepayBasket`. Each sells the legs through the Diamond-only `BasketOpenSaleFacet.sellBasketForHolder` (chain's leg order, the swap-to-repay cap per leg, `HOLDER_SALE`, the per-leg health check when the loan stays open, unsold legs in kind through `LibBasketLegSale.returnInKind` when it closes) and settles through the ONE swap-to-repay settlement on `SwapToRepaySettleFacet`: `settleFullSwapProceeds` (the full route's whole waterfall and close, **moved there off `SwapToRepayFacet`, which now self-calls it**) and `settleBasketPartialProceeds` (the partial booking shared with `settlePartialSwapProceeds`, then the basket health check). One `BasketRepaySettled` states the division. **Refreshed together with BasketOpenSaleFacet, SwapToRepaySettleFacet and SwapToRepayFacet** (a SwapToRepayFacet without the settle host reverts `FunctionDoesNotExist` on every full swap-to-repay) |
| **BasketExitFacet** / **BasketExitPlanFacet** | The exit instruction on a basket loan (#4537 C3c). `BasketExitFacet.runBasketExit(loanId, LegQuotes, validUntil)` and `runBasketReduce(...)` are the basket twins of `ExitInstructionFacet.runExit` / `runReduce` (which refuse a basket by name): anyone may run them once the basket's health factor is under the instruction's level. The plan is ONE read, `BasketExitPlanFacet.planBasketExit` (skips with the shared reasons, the worst calm reading over the legs, the need), which the runs self-call and `previewBasketExit` reports. The close sells to need through `BasketOpenSaleFacet.sellBasketForHolder` (unsold legs in kind) and settles through `SwapToRepaySettleFacet.settleFullSwapProceeds`; the reduce sells to the instruction's target, never escalates, and refuses by name (`BasketExitTargetUnreachable`, `BasketLegLowersHealth`) when the target cannot be reached. Shared sell/settle steps live in `LibBasketHolderStep` (also used by BasketHolderStepFacet). Split in two for EIP-170 along the decide / act seam. A basket loan's borrowing is keyed on (lending asset, zero address) (`LibLoanCollateral.pairKeyAsset`). **Refreshed together with ExitInstructionFacet, BasketOpenSaleFacet, SwapToRepaySettleFacet and BasketHolderStepFacet** |
| **BasketReduceFacet** / **BasketReduceSaleFacet** | The part sale of a basket loan (#4537). `BasketReduceFacet.previewBasketReduce` states the form (`LiquidationFormFacet.liquidationForm`, asked before anything is sold), the plan of the part sale and the plan of a close; `BasketLiquidationFacet.triggerBasketLiquidation` runs the form it names. The part sale's leg sales are `BasketReduceSaleFacet.reduceBasket` (Diamond-only) and the booking is `LiquidationFormFacet.bookPartSale`, the one every part sale uses. A part sale never goes on to a close: one that misses the loan's target is undone. **Refreshed together with LiquidationFormFacet, BasketSaleFacet and BasketLiquidationFacet**: a caller without its host reverts `FunctionDoesNotExist` |
| **BasketInKindFacet** | A basket close-out with a leg no route would buy (#4537 C4). Each leg's sale is one attempt in its own frame (`BasketSaleFacet.sellBasketLeg`): when every route fails, or the token refuses to leave the vault, it is undone whole, so the leg never left its lien, nothing more is sold, and `BasketSaleFacet` books what the earlier legs raised as usual. The rest of every closing sale goes through ONE Diamond-only host, `settleBasketRest`: every leg's rest returned in kind when the debt was covered, otherwise the in-kind split of the rest of the debt (`LibFallback.fallbackDues` less what was paid) leg by leg (`LibBasketInKind`, each leg priced once by the #666 rule: unpriced to the borrower, distrusted refuses by name `BasketLegPriceDistrusted`). Each leg's treasury share leaves through `TreasuryParkFacet` (parked if refused), the borrower's rest is released to the borrower position holder, and only the lender's slices stay in the leg record under the lien (`Storage.basketSplitInKind`); the loan ends Defaulted. `ClaimFacet`'s lender claim self-calls `handOverLenderSlices`; a slice whose token refuses stays recorded and the lender token is kept for `claimBasketSlices`. `previewBasketInKind` and `basketSlicesRecorded` are the reads. **Refreshed together with BasketSaleFacet, BasketLiquidationFacet, ClaimFacet and TreasuryParkFacet** |
| **GraceSaleFacet**     | The grace-period sale orders, and the ONE host of the rule for a live order on a loan's collateral (`LibLiveOrder`): `endOrderForStep` (Diamond-only) takes the order down or refuses the arriving step (`IntentPending`), and `orderStopsStep` is the same question for previews. Every repayment, interest, collateral, extension, refinance, exit and terms step asks it; `LibVaipakam.assertNoLiveIntentCommit` is gone. **Refreshed together with every facet that inlines `LibLiveOrder`**: one refreshed without the host reverts `FunctionDoesNotExist` while an order is live. The lender's close-outs keep their own rule (`SwapToRepayIntentFacet.forceCancelIntentFor`) |
| **RepayFacet**         | Full/partial repayment, NFT daily deductions, late fees                     |
| **DefaultedFacet**     | Time-based defaults (grace period expired)                                  |
| **RiskFacet**          | LTV/Health Factor calculation, HF-based liquidation via 0x swap             |
| **RiskDiscountedLiquidationFacet** | The discounted HF liquidation route, `triggerLiquidationDiscounted` (the liquidator pays the whole debt and receives the collateral at a per-tier discount). Moved whole off `RiskFacet` because RiskFacet had reached the EIP-170 ceiling; the selector, the `LiquidationDiscounted` event and the route's errors are unchanged. **`triggerLiquidationDiscounted` is NOT on RiskFacet any more**, so a grep of RiskFacet for it comes back empty. **The two must be refreshed together** — `RedeployFacets` carries both |
| **FallbackCustodyFacet** | The ONE host of the liquidation-fallback custody flows (#1566 slice 2, #2141), split out in #1566 step S2a. When every swap adapter the caller listed is tried and fails (an empty or all-disabled try-list reverts `NoEnabledSwapRoute` instead, #1005), RiskFacet's HF liquidation and DefaultedFacet's time-based default both self-call `enterFallback`; before S2a each carried its own copy of `_fullCollateralTransferFallback` — one producer written out twice, in two facets close to EIP-170 (RiskFacet had about 67 bytes of headroom). ClaimFacet self-calls `retryFallbackSwap` (the retry swap and its soft-fail adapter loop) and `disposeFallbackCustody` (the in-kind split of the fallback snapshot); the `retryAttempted` stamp and `ClaimRetryExecuted` stay in ClaimFacet, and since #3760 the retry *distribution* is here too (`distributeRetryProceeds`, self-called by ClaimFacet after a committed retry; moved for EIP-170 room). The four mutators are `address(this)`-gated and carry no `nonReentrant` of their own, because every caller already holds the Diamond guard. `LiquidationFallback` / `LiquidationFallbackSplit` are re-declared here byte-identical, so their topic hashes are unchanged. **From S2b the custody is vault-held**: a failed sale is undone, so `enterFallback` finds the collateral in `loan.borrower`'s vault under the loan's collateral lien and takes custody of it there (no token moves, so a token that refuses every transfer cannot stop a loan from ending; `FallbackCollateralMissing` when the vault or the lien does not cover it all), and the per-loan row `fallbackVaultCustody` (written only through `LibFallbackCustody`, one `FallbackCustodyMoved` event per row move) records how much of that vault balance is the episode's custody. `getFallbackCustody` reports that row as `vaultHeld`; `legacyDiamondHeld` is non-zero only for a pre-S2b Diamond-held row, which every consumer refuses with `FallbackCustodyNotVaultHeld` (owner decision O1 = A: fresh deploys only, no migration). **The dated end (#3865)**: `enterFallback` records the entry time and the wait in force (`LibFallbackEnd`, 30 days by default, bounded 14 to 90 by the ADMIN-gated `setFallbackEndWaitDays`) and emits `FallbackEndScheduled`; the date is computed only by `LibLoanClock.fallbackEnd` (entry + wait + paused time since entry, moved past a sequencer outage window like `graceEnd`). After it, the PUBLIC `finishFallbackInKind` (the facet's one public mutator: it takes the Diamond guard and the pause check itself, and never asks the opening rule, so it runs on a closing network) applies the split as it stands, as the lender's claim without a route does, terminalizes to Defaulted and pays no wallet; its lender slice goes through `SettlementLegFacet.moveFallbackSliceOrPark`, which parks a refused slice. `getFallbackEnd` reports the date (zero unless FallbackPending under a live snapshot). **Refreshed together with its family** — see "Refresh-together families" below this table |
| **OracleFacet**        | v3-style concentrated-liquidity AMM liquidity checks and the price reads. **Since #3272 part 2 every price read forwards to the standalone `PriceGuard`** (`src/oracle/PriceGuard.sol`), found through the protocol registry's `PRICE_GUARD` pointer: the Chainlink, Pyth, secondary-quorum and sequencer code and all their settings live on the guard, changed only through its own delayed changes, so a grep of the Diamond for a pricing setter comes back empty. The numeraire is fixed with the guard; there is no `setNumeraire` |
| **VaultFactoryFacet** | Per-user vault proxy deployment. `getOrCreateUserVault` is the one place a vault is made (#4302): called by a platform step it makes one only for the wallet that sent the step, and refuses anyone else without a vault by name (`PayeeHasNoVault`). Never add a second way to make a vault; `check-vault-creation.mjs` (predeploy step 1d5a) refuses it |
| **VaipakamNFTFacet**   | Mint/update/burn position NFTs (ERC721, on-chain metadata)                  |
| **VaipakamNFTMetadataFacet** | The position NFT's on-chain metadata: `tokenURI`, `contractURI` and the image / external-URL setters. Split off `VaipakamNFTFacet` in #2957, which had reached 24 bytes under EIP-170. **`tokenURI` is NOT on VaipakamNFTFacet any more.** Refreshed together with PositionWorthFacet, whose position summary it renders (#4537 moved `getNFTPositionSummary` there from MetricsFacet); `RedeployFacets` refuses a Diamond that still routes `tokenURI` to the token facet (`PredatesNftMetadataSplit`) |
| **RewardRemitDestinationFacet** | What Base does when a remit destination leaves its expected-source list (#2963): `onExpectedSourceListChange`, the `address(this)`-gated hook `RewardAggregatorFacet.setExpectedSourceChainIds` self-calls BEFORE it rewrites the list, and the permissionless `continueRemitDestinationRelease`. A removal abandons the chain's days through the removal day and releases the pool room Base held for them; a re-listing is refused until that release is complete. Its own facet because `RewardRemittanceFacet` had about 1.1 KB of EIP-170 headroom. **Refreshed together with RewardAggregatorFacet and RewardRemittanceFacet** (the setter calls the hook; the planner refuses an abandoned day) |
| **ProfileFacet**       | User country (sanctions), KYC verification                                  |
| **AdminFacet**         | Treasury, 0x proxy, allowance target config                                 |
| **OfferBookFacet** | The step where a new offer enters the book (#3242): `openOfferOnBook`, the `address(this)`-gated self-call every `OfferCreateFacet` creation ends with, applies the two book bounds (the $10 value floor on a liquid priced principal, the per-wallet open-offer cap), records the offer in the active index and emits `OfferCreated` + `OfferCreatedDetails` (still `OfferCreateFacet`'s declarations, emitted by name, so topic hashes are unchanged). Also `requireOfferValueAdmitted` (OfferMutateFacet's amount re-check) and `getOfferBookBounds(wallet)`. Split off `OfferCreateFacet`, which had about 100 bytes of EIP-170 headroom. **`OfferCreatedDetails` is no longer emitted from OfferCreateFacet's code.** Refreshed together with OfferCreateFacet and OfferMutateFacet |
| **CadenceAdmissionFacet** | The cadence rule's one runtime host (#4475): `requireCadenceAdmitted` (offer creation and the amount change self-call it) and `requireOriginationCadenceAdmitted` (loan creation and the origination previews), both Diamond-only. Moved whole off `OfferPreviewFacet` when the opening-stamp bound left that facet over EIP-170; selectors unchanged. **They are NOT on OfferPreviewFacet any more.** Refreshed together with OfferPreviewFacet, OfferCreateFacet, OfferMutateFacet, LoanFacet and OfferPriceGuardFacet. Also the one host of the loan's asset question (#5018): `requireOpeningAssets`, which `LoanFacet.initiateLoan` self-calls once for every loan and the origination previews ask: no asset of the loan is paused, and each asset's liquidity standing now equals the one each party's own record or signature states (`LibOpeningAssets`; the maker's record travels in the offer value). A LoanFacet refreshed without it reverts `FunctionDoesNotExist` on every loan |
| **OfferMaterializeFacet** | Turns an offer agreed off the book into a normal on-chain offer at the moment it fills (#3328): `createSignedOfferVault` / `createSignedOfferWallet`, the Diamond-only entries the signed-offer accept and match (`SignedOfferFacet`, `SignedOfferMatchFacet`) and the standing-intent slice (`LibIntentFill`) self-call. Split off `OfferCreateFacet` along the "how the creator's assets arrive" seam: what an offer IS (validation, record, position token, book entry) is `LibOfferCreate`, inlined in both facets, so there is one creation rule. **The materialize entries are NOT on OfferCreateFacet any more.** Refreshed together with OfferCreateFacet (one rule, two hosts) and with the facets that self-call it |
| **CollectionOfferFacet** | NFT collection offers (#3328): one lender offer against a set of tokens (whole collection, id range, or a Merkle-listed set) for several loans. `createCollectionOffer` posts a PARENT offer (an all-or-nothing lender offer whose principal lien reserves every loan; the set lives in `s.collectionOffer`) through the Diamond-only `OfferCreateFacet.createCollectionParent`. Each fill draws a one-token lender SLICE from the parent (`OfferMaterializeFacet.createCollectionSlice`) and runs it through the ordinary accept (`fillCollectionOffer`, via `verifyAndBindAccept` + `acceptOfferInternal`) or the ordinary match core (`matchCollectionOffer`, via the Diamond-only `OfferMatchFacet.matchCoreInternal`), so every origination check applies per fill. Also `reduceCollectionLoans` (released principal to the lender's wallet) and the governed limits. The parent itself is refused by every ordinary route (`CollectionParentNotFillable`: accept and its preview, match and its preview, edit, direct loan sale). **Refreshed together with OfferCreateFacet, OfferMaterializeFacet, OfferAcceptFacet, OfferMatchFacet and every facet that carries the parent refusal** |
| **SaleFloorFacet** | The one rule for a forced sale's slippage floor (#3359): `saleFloorBps` returns the per-tier figure (2.5% / 3.5% / 4.5% by OracleFacet's `getCloseOutLiquidityTier`) when the pair is calm against both of the last two hourly checkpoints and the collateral covers 110% of the debt, else the full `cfgMaxLiquidationSlippageBps`. ForcedSaleFacet (sizing and minimum output, reported as `ForcedSalePlan.floorBps`) and the grace-sale order (`LibGraceSale`) self-call it. Also the bounded settings. **The hourly checkpoint writer `checkpointHourlyPrices` and its reads are NOT here any more**: they are on `PriceRecordFacet` below. Its own facet because ForcedSaleFacet had about 300 bytes of EIP-170 headroom. **Refreshed together with ForcedSaleFacet, RiskFacet and OracleFacet**; `RedeployFacets` refuses a Diamond that does not already route `saleFloorBps` (`PredatesSaleFloorRule`) |
| **PriceRecordFacet** | The platform's own record of prices (PRC-664, PRC-665), written by one call anyone may make, `checkpointHourlyPrices`: the hourly checkpoint the calm test reads (`LibPairCalm`; only the last four hours are kept) and the running UTC day's lowest and highest price, closed by the next price after it into a packed ring of finished days (`LibPriceDays`; the last 90 count). The reads close a finished day in memory by the same rule, so nobody has to write for a read to be right. `priceSwing(asset)` answers the highest tier that record allows a new loan to read, `getFinishedPriceDays` and `getRunningPriceDay` the record itself, `setPriceSwingSteps` the three bounded steps. Recording is `onlyBetweenSteps`: inside a running guarded step it records nothing, since a close-out may price from one source alone there. **Refreshed together with SaleFloorFacet, OfferPriceGuardFacet and every facet that inlines `LibPairCalm`**: the checkpoint row changed shape (it names its hour), so a reader on older code reads another hour's price. Reaches a chain by fresh deploy |
| **LastSaleFacet** | The last resort of a loan priced at opening whose collateral or lending asset has a price source that ended (#3640): `startLastSale`, `buyAtLastSale`, both open to anyone. **Every question is on `LastSaleViewFacet`, not here**: this facet acts only on its answers. Whether a source has ended is the price guard's record alone (`IPriceSilence.silenceRecord`, kept by `PriceGuardRules`), asked again in every step through the one place `LastSaleViewFacet._record`; any further reason to hold the last resort joins there. The price is set only in `LibLastSale`: `shapeOf` fixes its shape when the sale starts (from the principal the loan opened with and what it owes then) and `priceAt` reads it. The guard counts an asset as ended after a source's silence of 30 days, or after 180 days without any price it vouches for, whatever the reason (a record with a `source` of zero). A basket is one lot: `lastResortInKind` is asked by `BasketLiquidationFacet.triggerBasketDefault` before it sells. An unsold sale ends in the ordinary default: `LibDefaultRoute` asks `lastResortInKind` and `DefaultedFacet` self-calls `recordLastResortInKind`. `LenderAdvanceFacet` gives no advance while a record stands. **Refreshed together with DefaultedFacet, LenderSideFacet, BasketLiquidationFacet, BasketInKindFacet, BasketReduceFacet and LenderAdvanceFacet**, and only beside a price guard that keeps the record |
| **LastSaleViewFacet** | Every question about a loan's last resort (#3640), answered once: `lastSale` (the app's view), `lastSaleStart` and `lastSalePrice` (what `LastSaleFacet` starts and sells on), `lastResortInKind` (the default's), `lastResortRecord` (the lender advance's) `closesWithoutPrice` (the basket split's), `waitsForPrice` (whether a repayment stays open past the grace end, asked by `LibRepayWindow`, the one rule both repayments and their previews use) and `repaymentWindow` (the same in words, for the apps). It changes nothing. Its own facet because the question inlined into its askers put three of them over EIP-170. **Refreshed together with LastSaleFacet and its family**: an asker refreshed onto a Diamond that does not route it reverts `FunctionDoesNotExist` |
| **SafetyStepFacet** | Signed safety steps (#4201, #4973): `runSafetyRepay`, `runSafetyAddCollateral` and `runSafetyClaim` run a step its holder signed, sent by anyone who pays the network fee. `runSafetyCosignPayout` and `runSafetyCancelPayout` do the same for an account's signer on one waiting payout; the platform's relayer refuses those two by name. The messages are `LibSafetyStep` (off-chain twin `packages/lib/src/safetyStep.ts`). This facet checks the message only; each step is the ordinary one, reached through one `address(this)`-gated entry that takes the acting party: `VaultRepayFacet.repayFromVaultFor` (with the signer's ceiling in `LibRepaymentPayer`), `AddCollateralFacet.addCollateralFromVaultFor`, `ClaimFacet.runSignedClaim` (the body `runClaim` shares), `VaultPayoutFacet.cosignPayoutFor` and `cancelPayoutFor` (the bodies of `cosignPayout` and `cancelPayout`). The party a guarded step acts for is named through `LibReentrancyGuard.actFor`, whose callers are a closed list in `check-holder-step-reasons.mjs`. **Refreshed together with VaultRepayFacet, AddCollateralFacet, ClaimFacet and VaultPayoutFacet** |
| **MarketLedgerFacet** | The instant market's common ledger (§8): `getMarketLedger` / `getPairLedger` (Declared, Lent, Lent from Auto-lend slots, Lent through the instant market, per lending asset and per pair), the permissionless `rollDeclaredLedger`, and `syncDeclared`, the `address(this)`-gated Declared host that `LenderIntentFacet.setLenderIntent` / `cancelLenderIntent` self-call. Its own facet because `LenderIntentFacet` had no EIP-170 room. Lent is written inline from `LibMetricsHooks`, `LibInterestLedger` and `matchIntent`, never through this facet. **Refreshed together with LenderIntentFacet**: a slot writer refreshed onto a Diamond that does not route `syncDeclared` reverts every set and cancel |
| **InstantMarketFacet** / **InstantFillFacet** | The instant market (#3656): `borrowInstant` (a borrower fills from several Auto-lend slots and lender offers in one transaction, each fill its own loan at its source's own price, a refusing source skipped and reported, reverting only below the stated least), the slot owner's instant-market consents (`setInstantSlot`, cleared by `LenderIntentFacet.setLenderIntent`), the master switch and fill bound, and the group label. `InstantFillFacet.fillInstant` is the `address(this)`-gated one-fill executor `borrowInstant` calls per source; it runs the match core through `OfferMatchFacet.matchCoreInternal` (matcher `address(0)` so no match share is paid; it inlined the core until #3635 A pushed it over EIP-170, and `OfferMatchIntentFacet.matchIntent` moved to the same host then). A slot fill runs the one slot rule in `LibIntentFill`, shared with `OfferMatchIntentFacet.matchIntent`. **The two must be refreshed together**, and with OfferMatchIntentFacet, OfferMatchFacet (the hosted match core: a fill refreshed without `matchCoreInternal(uint256,uint256,uint256,address)` reverts `FunctionDoesNotExist`) and OfferAcceptFeeFacet (the no-matcher fee split) |
| **InstantTakeoverFacet** | The instant market's takeover at face value (#3656 §7): `takeoverInstant` hands an instant-market loan with interest by time from its lender to another lender's Auto-lend slot that gave the takeover consent. The slot must admit the loan as if it were opened now (rate, lifecycle terms, term, loan-to-value, health factor, exposure room). Its capital pays exactly the principal outstanding into the outgoing holder's vault, the position moves on the same loan record (`LibLoan.migrateLenderPosition`, so the outgoing holder's earned interest becomes a seller claim) and the borrower signs nothing. Its opening checks are the direct sale's (`SaleExitVerdictFacet.requireSaleExitOpen`, route Direct). It is its own facet because the position move reaches libraries whose inline assembly withholds the memory guard that `borrowInstant`'s frame needs. #3667 Part B: the same body is the sale of any ERC-20 loan with interest by time to a slot that BUYS existing loans (`sellToSlot`, consent `LenderCashOutFacet.setBuyingSlot`), at the price of `LibSlotSale` (par, or par less the slot's missed interest; never above par) in place of face value; anyone else may run either sale only under the holder's own per-loan sale instruction (`LenderCashOutFacet.setSaleInstruction`, `LibSaleInstruction`, #3790 K2): FaceValue to a consenting takeover slot, or AtPrice at EXACTLY the holder's price (never above par, and only to a slot whose own rule price is at least that). There is no keeper approval on either route any more. Its two previews, `previewTakeover` and `previewSellToSlot`, are on LenderCashOutFacet since the #3760 batch merge (EIP-170 room); they run this facet's `requireTakeoverAdmissible` / `requireSellToSlotAdmissible`. About 230 bytes of EIP-170 headroom. **Refreshed together with SaleExitVerdictFacet, LenderIntentFacet, InstantMarketFacet and LenderCashOutFacet** |
| **CollateralConcentrationFacet** | The ONE host of a new loan's figures and of the two per-asset limits: `newLoanFigures(collateral, lendingAsset)` (cap, line, health floor, tiers and concentration level, by the rule in `LibLoanFigures`; the lower of the two assets counts, and `LibPriceDays.swing` bounds the tier the figures read) is what loan creation, the previews, the offer bounds, the offer book, the basket admission and the rate auction self-call; `openingFigures(loanId)` is the same read for a loan being opened, which also admits it under the exposure limit and the lending limit (`requireLendingRoom`, `getLending`). The per-asset collateral view is `getConcentration`, the per-loan record `loanConcentrationAtInit`. The loan tier is recorded (`loanOpeningRecord`) and drives the health floor, the sale floor and the discount; the figure tier drives only the cap and the line. **No cap, line or limit is computed inline anywhere**; read it here |
| **LoanFiguresFacet** | The settings behind those figures (moved off ConfigFacet for EIP-170 room): tier caps, ceilings, liquidation lines, `setCapLimits`, `setLendingLimit`, `setClosingFigures`, and the reads `getLoanFigureSettings` / `getTierLiquidationLtvBps`. Every setter ends in one soundness check over all of them, so no change of one setting can break the margin of another. **The tier setters and `getTierLiquidationLtvBps` are NOT on ConfigFacet any more** |
| **LiquidationFormFacet** | The ONE decision of how a liquidation ends a loan: `liquidationForm(loanId)` answers None, BringBack (with the part of the debt to repay) or Close, with the reason, for one collateral asset and for a basket. Every liquidation route, the match and the previews ask it (`LibLiquidationForm.read`); no caller chooses. Also hosts `bookPartSale`, the `address(this)`-gated booking of every part sale (order: interest, late fee, principal; event `PartSaleSettled`; undone below the loan's target). `RiskFacet.triggerPartialLiquidation` and its settings are gone. **Refreshed together with RiskFacet, RiskSplitLiquidationFacet, RiskDiscountedLiquidationFacet, RiskMatchLiquidationFacet, ForcedSaleFacet, ForcedSalePreviewFacet and the basket liquidation facets** |
| **CollateralLienFacet** | The four collateral-lien entries (`releaseCollateralLien`, `decrementCollateralLien`, `incrementCollateralLien`, `recreateCollateralLien`), split off `EncumbranceMutateFacet` in #3685 when the per-asset pledged total joined every lien change and that facet went over EIP-170. **They are NOT on EncumbranceMutateFacet any more.** LibEncumbrance stays the one writer of liens and of the pledged total. Since #3379 B3 it also hosts `rekeyCollateralLienOnRefinance` (RefinanceFacet self-calls it), `reserveFinalClaim` (every write of a final lender claim, through `LibLenderSide`, reserves what the row names in the lender's vault, in any ERC-20) and `setRentLien` (`LibRentLien`: a rental's prepaid rent and buffer are liened in the renter's vault from the opening, fall with each rent payment, and what is left waits for the renter position's holder). `getLoanReservations(loanId)` reads all of them. The rule they keep: a vault's free balance is never more than what its owner put in or was paid (`getDepositoryHolding`). **Refresh with every facet that writes a lender claim or a rental's prepayment**: one refreshed without these routes reverts `FunctionDoesNotExist`; reaches a chain by fresh deploy. Since #2624 it also hosts `returnCollateralAndRelien`, which both swap-to-repay facets self-call to return a partial fill's unspent collateral to the borrower's vault and re-lien it (both facets sit at EIP-170), so **refresh SwapToRepayFacet and SwapToRepayPartialFacet with it too** |
| **NotificationFeeFacet** | The paid-notification fee: `markNotifBilled` (`NOTIF_BILLER_ROLE`) and the wallet's own consent to it (`setNotificationFeeConsent` / `getNotificationFeeConsent`). Split off `LoanFacet` and `ProfileFacet` in #2769, when screening the payer pushed `LoanFacet` over EIP-170. **`markNotifBilled` is NOT on LoanFacet any more** |
| **AutoExtendChargeFacet** | What an in-place extension (`AutoLifecycleFacet.extendLoanInPlace`) charges and where it goes: the closing window's interest and any late fee (lender side after seller claims, treasury share through the fee host) and the initiation fee for the added term, all drawn from the borrower-position holder's payment reserve first, then their other free balance. One `address(this)`-gated entry, `chargeExtension`, which the extension self-calls before it rewrites the row. Split off AutoLifecycleFacet when that facet passed EIP-170, along its decide / pay seam. **`ExtendChargeDrawn`, `ExtensionFeeCharged` and `ExtensionFeeAboveCap` are declared here now** (byte-identical, so topic hashes and the selector are unchanged), and no token moves in AutoLifecycleFacet's own code. **The two must be refreshed together**: an extension refreshed without the host reverts `FunctionDoesNotExist` |
| **StandingInstructionFacet** | The borrower's standing instructions on a loan (#3681): the two per-loan reserves (`fundLoanReserve` / `withdrawLoanReserve`, kind 0 = the payment reserve, which the auto-extension also draws, kind 1 = the collateral reserve), `setStandingInstructions` / `clearStandingInstructions`, and the three permissionless executors `runCollateralTopUp`, `runInterestPayment` and `runDueRepayment`, each of which emits `StandingInstructionSkipped` with a reason instead of reverting when a run cannot go ahead. **`fundExtendReserve` / `withdrawExtendReserve` are NOT on AutoLifecycleFacet any more.** A reserve is the holder's own vault balance under a per-loan lien, never collateral. The interest payment books through `RepayPeriodicFacet.bookInterestPayment` (`LibInterestPayment`), the same booking the periodic forced sale uses, and the due repayment binds the holder (transient, `LibStandingInstructions.bindReserveRepayer`) and self-calls the ordinary `RepayFacet.repayLoan`, which self-calls back `payRepaymentFromReserve` here for the reserve-paid legs. A hand repayment's legs go the same way, to `SettlementLegFacet.payRepaymentLegs`: RepayFacet sizes the legs and moves none itself (it has no EIP-170 room); a due-date plan (auto-extend or auto-refinance) and repay-at-due are mutually exclusive |
| **StandingInstructionStepFacet** | The standing instructions' per-loan steps: `topUpLoan`, `payInterestFromReserve` and `payRepaymentFromReserve`, all `address(this)`-gated. Split off `StandingInstructionFacet` when wave 9's basket top-up and wave 10's shared top-up together took it over EIP-170. **They are NOT on StandingInstructionFacet any more**; their events and errors are still declared there and used by name, so topics and app ABIs are unchanged. **Refreshed together with StandingInstructionFacet and RepayFacet** (the reserve-paid repayment calls `payRepaymentFromReserve`): a caller refreshed without the host reverts `FunctionDoesNotExist` on every step |
| **ExitInstructionFacet** | The fourth standing instruction, "sell and repay before liquidation" (#3752): `setExitInstruction` / `clearExitInstruction` (form close or reduce, level, tolerance, target, the holder's fast-market switch; on a protected account a loosening change waits the delay), the permissionless `runExit` / `runReduce` and `previewExit`. The sale and settlement are the manual swap-to-repay routes' own bodies, reached through their `address(this)`-gated `swapToRepayFullByInstruction` / `swapToRepayPartialByInstruction` with the holder's tolerance in place of the cap; the calm gate is `LibPairCalm` with the forced-sale floor's bound. Skips use `StandingInstructionSkipped` (instruction 4) with the shared reasons in `LibStandingInstructions`. Its own facet: it is about 20 KB and `StandingInstructionFacet` has about 5 KB of EIP-170 room. **Refreshed together with SwapToRepayFacet, SwapToRepayPartialFacet, SwapToRepaySettleFacet and StandingInstructionFacet** |
| **VaultRepayFacet** / **VaultAssetRepayFacet** | Repayment paid from the borrower-side holder's own vault (#4211, #4210). `VaultRepayFacet.repayLoanFromVault` / `repayPartialFromVault` pay in the lending asset from the holder's own free balance (`LibOwnSpend`); `VaultAssetRepayFacet.repayWithVaultAsset` sells exactly a stated amount of another vault token (a holder sale, `OutflowReason.HOLDER_SALE`, so the #4211 wait and lock apply) and its measured proceeds pay. Both bind the payer and source (`LibRepaymentPayer`: FROM_VAULT, FROM_SALE) and self-call the ordinary `RepayFacet.repayLoan` / `repayPartial`, which self-calls back the source's leg host (`payRepaymentFromVault` / `payPartialFromVault`, `payRepaymentFromSale` / `payPartialFromSale`). The sale's legs draw only from that step's proceeds (a transient budget), and the step refuses unless the Diamond's balance of the lending asset ends where it began. **Refreshed together with RepayFacet**: a RepayFacet without the host reverts `FunctionDoesNotExist` on that source, and a host without the RepayFacet branch never receives the binding |
| **ClaimPartsFacet** | One rule for money owed to a loan's side: a payout a token refuses stops nothing else, stays on record under a lien in a vault that can hold it, and that side's holder collects it. `holdBorrowerShare` (reached through `LibCloseoutFreeze.holdBorrowerShare`) puts what a sale, a collateral repayment or a fallback's retried sale leaves for the borrower side into the stored borrower's vault, or into the stored lender's when the token refuses that one (a row in `borrowerSharesElsewhere`, `BorrowerShareHeldElsewhere`, `BorrowerShareReleased`); it refuses only when both do. `payClaimParts` pays a terminal claim's parts: each part is one attempt that releases its lien, clears its record and pays the holder's vault, a refused part stays as it was (`ClaimPartKept`), and the position token and the loan stay open until the last part is out, so **a claim can run more than once and `claimed` on a row says only that the row was paid**; whether a side is finished is `LibCloseoutFreeze.lenderSideDone` / `borrowerSideOpen`. `getClaimParts(loanId, lenderSide)` lists what is still unpaid. `ClaimFacet` runs the claim: the screens, the authority check, the fallback resolution, what comes before the holder (a waiting leg, past sellers, an advance), a basket's slices and rests, and the close of the position (`closeLenderSideIfDone` for `BasketInKindFacet`). **Refreshed together with ClaimFacet, EncumbranceMutateFacet, SettlementLegFacet and every facet that calls `holdBorrowerShare`** |
| **LenderRecoveryFacet** | What a loan's lender side recovered at its end, divided between the holder and the past sellers: `resolveSellerClaims` (ClaimFacet, BasketInKindFacet and `SellerClaimFacet.claimAsSeller` self-call it), `takeFromLatePayment` (`LenderSideFacet.bookHeldRelease`), `principalSetAside` (`SettlementLegFacet`, for each payment it leaves in the payer's vault) and the two reads `getSellersShareOfLenderClaim` / `getSellersShareOfBasketSlices`. Each part is divided once, when it has arrived. Split off `SellerClaimFacet` along its divide / pay seam (EIP-170): the shares are paid through `SellerClaimFacet.payRecoveryShare`. **`resolveSellerClaims` and the two reads are NOT on SellerClaimFacet any more.** **Refreshed together with SellerClaimFacet, SettlementLegFacet, LenderSideFacet, ClaimFacet and BasketInKindFacet** |
| **ClaimViewFacet** | The claim reads: `getClaimable`, `getClaimableAmount`, `getBorrowerSurplusClaim`, `getFallbackSnapshot`, `getOwedAtDefault` and `getOwedAtInternalMatch`. Split off `ClaimFacet` along its read / write seam when ClaimFacet went over EIP-170. **These reads are NOT on ClaimFacet any more**, so an app or keeper that reads them through `ClaimFacetABI` must use `ClaimViewFacetABI` or the combined Diamond ABI. Selectors and return shapes are unchanged. **Refreshed together with ClaimFacet**; `RedeployFacets` repoints the six selectors. Hand-built test Diamonds add it with `LibTestClaimViewCut.withClaimView` |
| **LenderIntentViewFacet** | The standing-intent reads: `getLenderIntent`, `getLenderIntentLivePrincipal`, `getLenderIntentCapital`, `getLenderIntentPriority` and the three paginated feeds `getActiveLenderIntents`, `getRollableIntentLoans` and `getLenderIntentsByOwner`. Split off `LenderIntentFacet` along its read / write seam when LenderIntentFacet went over EIP-170. **These reads are NOT on LenderIntentFacet any more**: an app or keeper reading them through `LenderIntentFacetABI` must use `LenderIntentViewFacetABI` or the combined Diamond ABI. The kill-switch and fill-floor getters stay with their setters on LenderIntentFacet. Selectors and return shapes are unchanged. **Refreshed together with LenderIntentFacet** |
| **ConfidenceReadingFacet** | The pools' part in a reading of an asset's confidence tier (#4083): `readPools`, the Diamond-only entry `OracleFacet.readConfidenceTier` self-calls once with every pool its tier search found, through `IConfidencePoolReader`. It reads the pools under one TOTAL read bound per reading (and one bound per pool): first the pool that cleared the highest size in the asset's last recorded keeper reading, then the rest by quote-token worth at the guard price, and it skips only exactly (a pool whose quote balance is below the least a sale must be paid fails that size unwalked). Reaching the total bound never fails a size: an uncleared size stays undecided and the pools not reached are named. The walk stops once every tested size is cleared, so a steady reading walks one pool; every pool found still has its price band checked from the one read of its state, so a material pool off the band refuses the reading however early the sizes were decided. Pool returns are read by word position with range checks (`LibPriceGuard.venueWord` / `readSlot0`), never `abi.decode`d. It tests a sale and a purchase of every size (a purchase is a sale of the quote token the other way through the same walk; each direction has its own best pool, its own lead and its own share of the total bound), and a size counts only when both do. It writes nothing. Split off `ConfidenceTierFacet` when the walk bound took that facet over EIP-170. **The pool reading is NOT on ConfidenceTierFacet any more.** **Refreshed together with ConfidenceTierFacet and OracleFacet**: a reading with no host reverts `FunctionDoesNotExist` |
| **LenderCashOutFacet** | The lender's one door for cash from a loan they made (#3760): `cashOptions(tokenId, caller, amount)` answers for the three choices (sell now, the listing, the advance) with every refusal and the route already open on the position; `sellNow` tries up to `MAX_SELL_NOW_SOURCES` (8) buyers in the seller's order through each route's own entry (`InstantTakeoverFacet.takeoverInstantFor`, `EarlyWithdrawalDirectFacet.sellLoanViaBuyOfferFor`), skipping and reporting a refusing one, reverting only below the seller's least; `previewSellNow` runs the same fills and unwinds them. Also hosts the buying slot's consent (`setBuyingSlot`, #3667 Part B) and the holder's per-loan sale instruction (`setSaleInstruction` / `clearSaleInstruction` / `getSaleInstruction`, #3790 K2), which lapses on any change of holder, any lock of the holder's positions or vault (it records the holder's lock generation, `ProtectedAccountFacet.lockGenerationOf`: the PositionNFT holder-lock epoch plus the protected vault's lock count), any sale or takeover, and its end time (at most 90 days out); a `BuyingSlot` source runs `InstantTakeoverFacet.sellToSlotFor`. **Refreshed together with InstantTakeoverFacet, EarlyWithdrawalDirectFacet and SaleExitVerdictFacet** |
| **LenderAdvanceFacet** | The advance against a lender position (#3760): `takeAdvance` (an Auto-lend slot whose owner turned on `setAdvanceSlot` pays the holder part of the outstanding principal at the slot's rate), and the ADMIN switch `setAdvancesEnabled` (ships off). Top-tier pairs only. It OPENS the record (`s.advances`, keyed by loan); every later booking and payout is `LenderSideFacet`'s |
| **LenderAdvanceRuleFacet** | The advance's one admission rule and its reads (#3760): `advanceRefusals`, `previewAdvance` and `requireAdvanceOpen`, the read `takeAdvance` opens from. Split off `LenderAdvanceFacet` for EIP-170 room, so **the previews are NOT on LenderAdvanceFacet any more**; the errors, events and figures stay declared there. **Refreshed together with LenderAdvanceFacet**: an opening step without this host reverts `FunctionDoesNotExist` |
| **LenderSideFacet** | The runtime host of `LibLenderSide`, the ONE writer of `heldForLender` and `lenderClaims` (#3760): `bookArrival`, `bookFinal` and `settleAtTake` are `address(this)`-gated self-calls that apply the advance's order of payment (advance interest, advance, holder) when an advance is open; `bookHeldArrival` and `paySellersFirstOpen` (#3396) are the open-loan lender payment's two bookings (the held store with the holder's interest record, and open seller claims first), self-called by `SettlementLegFacet` for a delivered payment and for a released held record alike; the held booking pays any seller claim still open (one a sale opened while the payment was parked, Codex #4405 r1) out of the interest that arrived, through `SellerClaimFacet.paySellersFromVault`, before the holder's part, so **refresh SettlementLegFacet and SellerClaimFacet with this facet**; `payAdvance` (anyone, keeper-backed) moves what was set aside to the slot owner; `repayAdvance` is the holder's own repayment; `getAdvance` the read. `check-lender-side-writer.mjs`, pre-deploy step 1d5, refuses a write to either store outside the library and this host. **Every facet that adds to or takes from either store self-calls it while an advance is open, so refresh it with them**; reaches a chain by fresh deploy |
| **PositionWorthFacet** | The one public read of a position token's worth (#3667 part D): `positionWorth(tokenId)` gives the loan's figures from the reads its settlement uses (the repayment amount, the risk reads, the loan clock, the claim rows, an open advance and what it is owed), each one it cannot read reported as unknown, and every reason the token cannot move now as the transfer check's own refusal. A view; holds nothing. MetricsFacet's position summary and the metadata state an open advance the same way Also hosts `getNFTPositionSummary` (#4537), so **that read is NOT on MetricsFacet any more**: an app that reads it through `MetricsFacetABI` must use `PositionWorthFacetABI` or the combined Diamond ABI. For a basket both reads leave the single collateral fields empty and list the legs in `collateralLegs` |
| **SaleAdmissionFacet** | The sale reads: `saleAdmission` (whether a loan may admit a new lender by sale, as a code plus the two figures), `quoteSellerBounds` (the seller bounds a listing made now would record) and `getSaleListingBounds` (the bounds a standing listing did record). Split off `RiskPreviewFacet` in #3843 when that facet reached the EIP-170 ceiling; a pure move, selectors and return shapes unchanged. **These reads are NOT on RiskPreviewFacet any more**: an app or keeper reading them through `RiskPreviewFacetABI` must use `SaleAdmissionFacetABI` or the combined Diamond ABI. `LibSaleSolvency` self-calls `saleAdmission` from every facet that inlines it (`SaleExitVerdictFacet`, which both early-withdrawal entries self-call, `OfferAcceptFacet` and `OfferPreviewFacet`). **Refreshed together with RiskPreviewFacet and those sale hosts**; `RedeployFacets` and `ReplaceStaleFacets` cut it, partitioned by live routing, so on an older Diamond its three selectors move off RiskPreviewFacet by Replace |
| **IntentPreviewFacet** | The standing-intent fill preview, `previewIntent`: whether a `matchIntent` fill would succeed now and, if not, the first reason it would revert (intent guards, the shared match core, the risk-access gate, the accept-time gates, the origination refusal and the capacity charge, in the live order). Split off `RiskPreviewFacet` in #3843 when that facet reached the EIP-170 ceiling; a pure move, selector `0x51e43cd9`, arguments and result unchanged. **`previewIntent` is NOT on RiskPreviewFacet any more**: an app or keeper reading it through `RiskPreviewFacetABI` must use `IntentPreviewFacetABI` or the combined Diamond ABI. It inlines the shared match core (`LibOfferMatch`), which self-calls `RiskPreviewFacet.initRiskBounds`, and the match-actor rule it shares with RiskPreviewFacet's match gate and match preview is one library function, `LibRiskAccess.resolveMatchActors`. **Refreshed together with RiskPreviewFacet and the match-core hosts**; `RedeployFacets` and `ReplaceStaleFacets` cut it, partitioned by live routing, so on an older Diamond the selector moves off RiskPreviewFacet by Replace |
| **EarlyWithdrawalSettleFacet** | The listed lender sale's settlement: `completeLoanSaleInternal`, the `address(this)`-gated entry `OfferAcceptFacet`'s auto-link self-calls after a buyer accepts the sale offer. Split off `EarlyWithdrawalFacet` in #3902 (EIP-170 room); selector unchanged, and `LoanSaleCompleted`, `SaleNotLinked` and `SaleOfferNotAccepted` are declared here byte-identical. The external `completeLoanSale` recovery entry and its keeper action are gone (#3790 K2): the accept is the only completion. **Refreshed together with the lender-exit family** (see "Refresh-together families"); `RedeployFacets` moves the selector to it by Replace |
| **RewardStagingViewFacet** | The reward staging reads: `getStagingDomain`, `getLegacySliceDomain`, `getTransportBatchWindow`, `isTransportBatchPriorityUsed`, `getStagingEncumberedCount`, `getStagingRecord` (with its `StagingRecordView` struct) and the three paged record reads. Split off `RewardStagingDomainFacet` along its read / write seam in #3902 (EIP-170 room); a pure move, selectors and return shapes unchanged. **These reads are NOT on RewardStagingDomainFacet any more**: the keeper's reward staging upkeep and sanctions-hold passes read them through `RewardStagingViewFacetABI`. **Refreshed together with RewardStagingDomainFacet** |

**Refresh-together families (#1566 slices 2–3, #2472, #2440).** Each facet set
below carries one behaviour across a self-call or a fill, so refreshing a subset
runs half of it on old code:

- **FallbackCustodyFacet + RiskFacet + DefaultedFacet + ClaimFacet +
  AddCollateralFacet + RepayFacet + RiskMatchLiquidationFacet +
  FallbackMatchLegFacet.** The match facet self-calls
  `FallbackMatchLegFacet.settleMatchLeg` for every leg on a FallbackPending
  loan (the fallback record's side of the leg, split off for EIP-170), so a
  match facet refreshed without it reverts `FunctionDoesNotExist` there;
  `RedeployFacets` refuses a Diamond that does not route it
  (`PredatesFallbackMatchLegHost`). From S2a, Risk,
  Defaulted and Claim self-call selectors only FallbackCustodyFacet carries, so a
  caller refreshed without the host reverts `FunctionDoesNotExist` on every
  fallback entry, retry and in-kind claim (a hard revert, not a split Diamond).
  From S2b the producer leaves the collateral in the borrower's vault under a
  lien, and every consumer of the fallback row must read that same source: the
  cure (AddCollateralFacet), the repay cure (RepayFacet), the match legs
  (RiskMatchLiquidationFacet) and the claim paths (ClaimFacet). A
  consumer left on pre-S2b code pays the snapshot out of whatever else the
  Diamond holds, or reverts. The set is written down whole now so nobody
  refreshes a subset across the S2b boundary. The curated `RedeployFacets` script
  carries neither AddCollateralFacet nor RepayFacet, so it cannot refresh this
  family whole.
  From S2b it therefore refuses any target Diamond that does not already route
  `disposeFallbackCustody(uint256)` (S2b's entry, re-signed by #4137), so it can never be the
  refresh that crosses the custody boundary.
  From #3865 the dated finish self-calls SettlementLegFacet's
  `moveFallbackSliceOrPark` / `fallbackSliceMove`, so that facet joins the set:
  a FallbackCustodyFacet refreshed without it reverts `FunctionDoesNotExist` on
  the finish only (`RedeployFacets` does not carry SettlementLegFacet).
- **SwapToRepayIntentFacet + IntentDispatchFacet — binding since #1566 slice 3
  (S3b).** The lot leaves the borrower's vault inside the fill's pre-hook
  (IntentDispatchFacet) instead of at commit (SwapToRepayIntentFacet). A new
  commit with an old hook would let the limit-order fill draw the lot from
  whatever else the Diamond holds; an old commit with a new hook refuses every
  fill. Neither facet is in `RedeployFacets`. The fill lock the pre-hook takes
  is enforced in `VaipakamDiamond.fallback` (the Diamond contract itself), so
  slice 3 also needs a new Diamond — another reason it reaches a chain only by
  fresh deploy.

- **SwapAttemptFacet + every facet that sells through the swap failover
  (#2472).** RiskFacet, DefaultedFacet, ForcedSaleFacet, TreasuryFacet,
  SwapToRepayFacet, SwapToRepayPartialFacet and FallbackCustodyFacet run each
  adapter attempt through a self-call to `swapAttempt`, so an attempt that sells
  less than it was offered (or delivers less than it reported) unwinds alone and
  the next route is tried (owner decision 2026-10-20, lender first). A seller
  refreshed without the host is not a split Diamond: `LibSwap.attempt` reverts
  `SwapAttemptHostMissing` rather than reading every attempt as a failed route
  and sending a liquidation into the in-kind fallback. `RefreshAllFacetsInPlace`
  and `RedeployFacets` both carry the host. This family is ordinary in-place
  refresh material; the fresh-deploy rule below is about the #1566 slices only.

- **TreasuryFeeFacet + every facet that moves anything into the treasury
  (#2440).** Each fee drawn from a payer's wallet or a user's vault goes
  through a self-call to `collectFeeFromPayer` / `collectFeeFromVault`, and
  each treasury share the Diamond already holds from a settlement goes through
  `collectFeeFromDiamond` (`LibFacet.transferToTreasury`). The host measures
  what the treasury received and records the accrual once (a wallet fee is
  refused unless it all arrived; a vault fee or a held share is accrued as it
  arrived). The family is every facet whose code reaches those helpers,
  directly or through an inlined library: AutoExtendChargeFacet (the in-place extension's charge), ClaimFacet,
  DefaultedFacet, EarlyWithdrawalFacet, EarlyWithdrawalDirectFacet,
  IntentDispatchFacet (the intent settlement), OfferAcceptFeeFacet,
  ForcedSaleFacet, PrecloseFacet, PrecloseOffsetFacet, PrepayListingFacet,
  RefinanceFacet, RepayFacet,
  RepayPeriodicFacet, RiskFacet, RiskDiscountedLiquidationFacet (the discounted
  liquidation's treasury cut on interest), SwapToRepayFacet and
  SwapToRepaySettleFacet (the partial route's settlement).
  Find it again with a grep for those three helpers, not from this list.
  RiskMatchLiquidationFacet and RiskSplitLiquidationFacet left the family
  with #1980: they reached the host only through the VPFI LIF forfeit
  (`forfeitBorrowerLif`), which #1980 removed. A caller refreshed without the host reverts `FunctionDoesNotExist` on
  every fee or share it moves (a hard revert, never a skipped fee).
  `RefreshAllFacetsInPlace`, `RedeployFacets` and `ReplaceStaleFacets` all
  carry the host; ordinary in-place refresh material.

- **ForcedSaleFacet + every facet that sells through it (#2795, #2796).**
  Every forced sale runs through one self-call, `sellToNeed`: the
  periodic-interest settlement (RepayPeriodicFacet), the Health-Factor
  liquidation on the single route (RiskFacet) and the split route
  (RiskSplitLiquidationFacet), and the liquid time-based default
  (DefaultedFacet). The host checks the caller's quote against
  `previewForcedSale`, sells, and books the sale (the periodic kind keeps
  the loan open; the terminal kinds write the lender and borrower claim
  rows). The extra a sale holds for the borrower follows the borrower
  position: consolidation moves it (every facet inlining `LibConsolidation`)
  and an obligation handover pays it to the exiting holder (PrecloseFacet,
  through `ClaimPartsFacet.payHeldBorrowerShares`). A seller refreshed
  without the host reverts `FunctionDoesNotExist` on every forced sale (a
  hard revert, never the old waterfall). `RefreshAllFacetsInPlace` and
  `RedeployFacets` both carry the host and all four sellers. The two
  terminal kinds bring the collateral out through
  `ConsolidationFacet.pullForSaleOrRefused`, as a basket leg's sale does: a
  token that refuses to leave the vault is a failed sale
  (`ForcedSaleRoutesFailed`), so ConsolidationFacet is refreshed with them.
  It reaches a chain by fresh deploy. The borrower's
  wallet payment is a self-call to `ForcedSaleFacet.payBorrowerWallet`, made
  through `LibCloseoutFreeze.payOrHoldBorrowerExtra` by the periodic sale and
  by the collateral sale's settlement (PrepayListingFacet, #2876). A Diamond
  that does not route it HOLDS every such payment for the borrower claim
  instead of paying it (never lost, but a silent change of route), so
  refresh PrepayListingFacet with ForcedSaleFacet too.

- **ForcedSalePreviewFacet + ForcedSaleFacet (#3205 part 2).** The
  forced-sale previews (`previewForcedSale`, `previewDiscountedLiquidation`)
  moved off ForcedSaleFacet along its read / write seam, because it had
  reached 11 bytes under EIP-170. **`previewForcedSale` is NOT on
  ForcedSaleFacet any more.** Both size through the one rule in
  `LibForcedSalePlan`, and `sellToNeed` refuses a quote outside it, so
  refreshing one without the other shows keepers a plan the sale no longer
  enforces (a silent divergence, not a revert). `RefreshAllFacetsInPlace` and
  `RedeployFacets` carry both.

- **The one-source prices: LibCloseOutRead's two lists.** While the
  cross-check source's announced silence is open, only two kinds of step may
  rest on the primary price alone: the close-outs (`closeOut`) and the
  borrower's own protection (`ownProtection`: the exit instruction and the
  collateral top-up). The price reads tell them by the outermost guarded
  entry, so a view called on its own gets the ordinary answer and refuses.
  Anything that asks "what would a close-out do now" (the keeper, an app's
  position health, the flash-loan receiver, the top-up walk's plan) reads
  `ForcedSalePreviewFacet.previewAsCloseOut`, simulated, never the ordinary
  view. A screen that prepares an ordinary step keeps the ordinary view. An
  entry joins a list only together with its `closeOutPrice` mark in
  `permissionless-steps.json`, which `check-permissionless-steps.mjs`
  compares both ways; a step that saves a price carries `savesPrice: true`
  and must be `nonReentrant`. **Refresh ForcedSalePreviewFacet,
  OracleFacet, both exit facets, BasketExitPlanFacet and the two
  standing-instruction facets together**: the list is inlined in OracleFacet
  and `topUpLoan`'s signature is on it.

- **VaultOutflowFacet + every facet that moves anything out of a vault
  (#3205 part 2).** Every withdrawal, claim, fee, payout and grant reaches the
  vault through a self-call to the one policy host (`LibVaultOutflow`), and
  the vault's old withdraw and approve entries are gone. A caller refreshed
  without the host reverts `FunctionDoesNotExist` on every movement (a hard
  revert, never an unchecked one). It is a fresh-deploy change:
  `RedeployFacets` refuses a Diamond that does not route
  `vaultOutflowArgs` (`PredatesVaultOutflowPolicy`).

- **OfferPreviewFacet + SaleAdmissionFacet (#4537).** The accept preview asks
  everything about a listed loan through one read,
  `SaleAdmissionFacet.previewListedLoan`. A preview refreshed without it
  reverts `FunctionDoesNotExist` for every sale listing (a hard revert).
  `RefreshAllFacetsInPlace` and `ReplaceStaleFacets` carry both.

- **OfferPreviewFacet + the match core's hosts (#3326).** The shared match
  core (`LibOfferMatch`, inlined in OfferMatchFacet, OfferMatchIntentFacet,
  SignedOfferMatchFacet and IntentPreviewFacet — RiskPreviewFacet until #3843
  moved `previewIntent`, the function that inlines it, off that facet) asks
  `RiskPreviewFacet.initRiskBounds` for the loan-initiation risk bounds: the
  collateral floor for an amount and the largest amount a collateral backs.
  Each host used to inline its own copy, and all four sat near EIP-170. A match
  host refreshed onto a Diamond that does not route `initRiskBounds` reverts
  `FunctionDoesNotExist` on every match and match preview (a hard revert, not a
  split Diamond). The host was OfferPreviewFacet until #3328 moved it to
  RiskPreviewFacet (OfferPreviewFacet had reached EIP-170).
  **`initRiskBounds` is NOT on OfferPreviewFacet any more.** `RedeployFacets`
  refreshes RiskPreviewFacet with the match hosts, so it carries the host
  itself and needs no refusal for it. It carries IntentPreviewFacet too
  (`_intentPreviewCuts`), and so does `ReplaceStaleFacets`, so the selector
  `previewIntent` moves with the refresh instead of staying on the old
  RiskPreviewFacet build.

- **SignedOfferFacet + SignedOfferMatchFacet (#3443 follow-up).** The
  keeper match of a signed offer runs its signed-offer half (the fill and
  slice rules, the maker's signature, the fill ledger and the slice's
  materialization) through one self-call, `takeSignedMatchSlice`, and keeps
  only the match. Split because the match facet had passed EIP-170 by 342
  bytes. A match facet refreshed without the host reverts
  `FunctionDoesNotExist` on every signed match (a hard revert, never an
  unchecked slice). Reaches a chain by fresh deploy or
  `RefreshAllFacetsInPlace`.

- **RateAuctionSettleFacet + RateAuctionFacet, and LenderIntentViewFacet +
  LenderIntentFacet + BasketSlotFacet: the admission rules.** Whether a party
  may commit to a rate auction is two rules on one host:
  `RateAuctionSettleFacet.requireAuctionOpener` for the open and
  `requireAuctionBidder` for a bid and an improvement, which
  `RateAuctionFacet` and its previews self-call. A bid asks no market reading
  (#5078): each loan is tested when it opens, and `previewAuctionLoan` says
  what stands in its way now. The bid's pair level is
  `RiskAccessFacet.requireActorAtOpenedLevel`; the settle names the bids it
  fills, and a refusal that is not the bid's own is stated by
  `RateAuctionBidNotOpened` and leaves the bid in its place. What a slot may name is one
  rule, `LenderIntentViewFacet.requireSlotAdmitted`, which the pair-slot and
  basket-slot setters self-call. A caller refreshed without its host reverts
  `FunctionDoesNotExist` on that step (a hard revert, never an unchecked
  one). Money set aside for an auction also asks
  `RateAuctionSettleFacet.requireMayFundAuction` (the opening sanctions
  screen, the account lock, the closing switch), alone when a borrower adds
  collateral and inside the two admission rules otherwise; `_draw` is the one
  funding step and every caller asks first. Reaches a chain by fresh
  deploy or `RefreshAllFacetsInPlace`.

- **SaleAdmissionFacet + RiskPreviewFacet + the sale hosts (#1649, #3843).**
  `saleAdmission` moved off RiskPreviewFacet with the two listing reads.
  `LibSaleSolvency`, inlined in SaleExitVerdictFacet (so both
  early-withdrawal entries, EarlyWithdrawalFacet and
  EarlyWithdrawalDirectFacet, reach it), OfferAcceptFacet and
  OfferPreviewFacet, self-calls it. A sale host refreshed onto a Diamond that
  does not route it reverts `FunctionDoesNotExist` on every sale (a hard
  revert, never an unchecked sale). `RefreshAllFacetsInPlace`,
  `RedeployFacets` and `ReplaceStaleFacets` carry it beside RiskPreviewFacet;
  find the callers again with a grep for `LibSaleSolvency.`, not from this
  list. `rehearse-partial-refresh.sh` checks its selectors in
  `SALE_ADMISSION_SELECTORS`, beside `RISK_PREVIEW_SELECTORS`.

- **SaleExitVerdictFacet + EarlyWithdrawalFacet + EarlyWithdrawalDirectFacet
  + EarlyWithdrawalSettleFacet (#1841, #3902).** The listed sale's settlement
  moved to EarlyWithdrawalSettleFacet in #3902; `OfferAcceptFacet`'s auto-link
  self-calls its `completeLoanSaleInternal`, so a listing refreshed without it
  completes sales on the pre-split code (the curated `RedeployFacets` moves it
  by Replace). Both lender-exit entries run their opening checks through one
  self-call, `requireSaleExitOpen`, and carry no copy of those checks. An entry
  refreshed without the host reverts `FunctionDoesNotExist` on every sale (a
  hard revert, never an unchecked sale); a host refreshed without the entries
  leaves the old entries running their own checks beside a verdict that may
  disagree with them. `RefreshAllFacetsInPlace` and `RedeployFacets` both carry
  all three.

- **EncumbranceMutateFacet + RepayFacet + PrecloseFacet + PrecloseOffsetFacet
  (#4537).** A repayment that ends a loan gives its collateral back through one
  self-call, `returnBorrowerCollateral`: a claim row for one collateral, every
  leg in kind to the borrower position holder's vault for a basket. A closing
  facet refreshed without the host reverts `FunctionDoesNotExist` on every full
  repayment (a hard revert). The obligation handover's return to the exiting
  borrower (lien, collateral, held extra) runs there too,
  `returnHandedOverCollateral`. Reaches a chain by fresh deploy. An entry whose
  code can refuse a basket needs a row in `contracts/basket-steps.json`
  (`check-basket-steps.mjs`, pre-deploy step 1f1).
  Every pause check of a loan's assets reads all its collateral
  (`LibFacet.requireLoanAssetsNotPaused`), and one leg is named and found only
  through `LibLoanCollateral.requireLeg`.

- **The lender's sale of a basket loan (#4537).** A direct sale fills a
  lender's basket offer; a listing is a borrower basket offer naming the
  loan's assets with no amount and no lien
  (`BasketOfferFacet.createBasketSaleOffer`, Diamond-only, called by
  `EarlyWithdrawalFacet`), bought through `BasketAcceptFacet.acceptBasketOffer`.
  Both hold the buyer's terms to the loan's legs through `LibBasketSaleTerms`,
  and `SaleAdmissionFacet` answers its codes for a basket leg by leg. A sale's
  risk access is `RiskAccessFacet.requireActorMayTakePosition` (one pair per
  asset) and its KYC value `NumeraireValueFacet.getLiquidLoanValue`; LoanFacet,
  EarlyWithdrawalDirectFacet and the facets inlining `LibCompliance` self-call
  them, so a caller refreshed without its host reverts `FunctionDoesNotExist`.

- **SellerClaimFacet + every facet that pays interest to the lender side, both
  sale facets and ClaimFacet (#1209, #1808).** A sale turns the seller's earned
  and unpaid interest into a seller claim (`LibInterestLedger.recordSale`,
  inside `LibLoan.migrateLenderPosition`). Every interest payout then reaches
  `LibInterestLedger.paySellersFirst`, which self-calls
  `SellerClaimFacet.paySellersFirst` while a claim is open; the holder's
  terminal claim (ClaimFacet) splits through
  `LenderRecoveryFacet.resolveSellerClaims`. Find the payers again with
  a grep for `paySellersFirst`, `holderPaid` and `LibInterestLedger.set`, not
  from this list. A payer refreshed without the host reverts
  `FunctionDoesNotExist` on the first payout of a sold loan. The ledger opens
  lazily at the loan's start, so a loan opened under older code would read as
  unpaid since it began: `RefreshAllFacetsInPlace` and
  `RefreshChangedFacetsInPlace` refuse the crossing while any ERC-20 loan is
  Active or FallbackPending (`OpenLoanAcrossInterestLedger`) and need the
  manual pause, and `RedeployFacets` / `ReplaceStaleFacets` refuse a Diamond
  that does not already route `getInterestLedger` (`PredatesInterestLedger`).
  Cross it by fresh deploy. Never assign `loan.principal` or
  `loan.interestRateBps` outside `LibInterestLedger` (origination in LoanFacet
  aside); `contracts/script/check-loan-terms-writer.mjs`, pre-deploy step 1d,
  holds it.

- **VaultFactoryFacet + every facet that withdraws from a vault (#2440).**
  `vaultWithdrawERC20` now returns what the recipient received, and every
  caller compiled against it decodes that return, including the plain
  high-level calls that ignore it. A caller refreshed onto a Diamond whose
  VaultFactoryFacet predates #2440 reverts on every vault withdrawal, because
  the old route returns no data (a hard revert, never a misread amount). The
  set is effectively every facet that moves ERC-20s out of a vault, so refresh
  VaultFactoryFacet in the same cut as any of them. All three refresh scripts
  carry it.

- **OracleFacet + every facet that prices a fallback split (#666).**
  `LibFallback.tryOracleRate` reads `getAssetPriceStatus`, a selector only
  OracleFacet carries, to tell a missing price from a distrusted one. Both
  refuse the close-out of a loan priced at opening (#5020); only a loan opened
  without a price goes to the lender in kind on a missing one. It is inlined into
  FallbackCustodyFacet (the fallback entry), RiskDiscountedLiquidationFacet
  (the discounted liquidation, moved off RiskFacet, which no longer reaches
  it), and DefaultedFacet and
  ForcedSaleFacet through `LibDefaultRoute` (the time-based default's route
  rule, which the default acts on and the sale preview reads, #2419 / #2796);
  find the set again with a grep for `tryOracleRate`, `LibDefaultRoute`,
  `collateralEquivalent`, `principalEquivalent` and
  `computeFallbackEntitlements`, not from this list. Any of them refreshed onto
  a Diamond whose OracleFacet predates #666 reverts `FunctionDoesNotExist` on
  that path (a hard revert, never a misread price). `RefreshAllFacetsInPlace`
  carries all five and `UpgradeOracleFacet` adds the selector; `RedeployFacets`
  carries the four consumers but not OracleFacet, so it refuses such a Diamond
  (`PredatesOraclePriceStatus`) and the oracle is refreshed first.

- **NumeraireValueFacet + every facet that values an amount in the numeraire
  (#2419).** `RiskFacet` (LTV, health factor, the collapse test and the liquidator KYC value) and the facets
  whose code reaches `LibRiskMath` (today `OfferBookFacet`,
  `OfferMatchFacet`, `OfferMatchIntentFacet`, `OfferMutateFacet`,
  `RiskPreviewFacet` and `IntentPreviewFacet`, which took the match core with
  `previewIntent` in #3843) value through a self-call to `getNumeraireValue` /
  `getAmountForNumeraireValue`, the one 1e18 rule in `LibNumeraireValue`.
  Every KYC comparison values through it too: `getLiquidNumeraireValue` (an
  illiquid asset is worth 0) from `DefaultedFacet` and `OfferAcceptFacet`,
  and from `LoanFacet`, `PrecloseFacet` and `EarlyWithdrawalDirectFacet`
  through `LibCompliance`; `getNumeraireValue` from
  `RiskSplitLiquidationFacet`'s liquidator check.
  Find the set again from the compiled runtime bytecode, not from this list
  or from imports: search for `c85e9b37`, `563622af` and `0d7bd547` (the
  optimizer pushes `getLiquidNumeraireValue`'s `1af7aa8e` shifted right by
  its trailing zero bit, so the raw selector does not appear), and note that
  importing a library that reaches the rule does not put it in a facet.
  `PartialWithdrawalFacet` inlines the same library and needs no host. A
  consumer refreshed without the host reverts `FunctionDoesNotExist` on every
  health-factor read or KYC comparison — every liquidation, every borrow and
  every default (a hard revert, never a misread value). All three refresh
  scripts carry the host, but only `RefreshAllFacetsInPlace` carries the whole
  behaviour: the oracle's liquidity probe and pair LTV preview
  and the offer bounds move with it. So `RedeployFacets` and
  `ReplaceStaleFacets` refuse a Diamond that does not already route
  `getLiquidNumeraireValue` (`PredatesNumeraireValueRule`); the #2419 crossing
  is the all-facets refresh or a fresh deploy. Values were whole numeraire units before #2419.

- **VaultFactoryFacet + the vault implementation + every facet that sets a
  renter (#902).** Every rental step writes the renter through one route,
  `vaultSetRentalUser(loanId, renter, expires)`, which reads the loan and
  writes an ERC-1155 rental as its own vault row keyed by the loan
  (`setRental1155`, on the vault IMPLEMENTATION). The writers are
  OfferAcceptFacet (origination, right after `initiateLoan` returns the loan
  id), RepayPeriodicFacet, RepayFacet, PrecloseFacet, PrecloseOffsetFacet and
  DefaultedFacet. The retired `vaultSetNFTUser` /
  `vaultSetNFTUser1155` routes are gone, so a writer refreshed without the
  route reverts `FunctionDoesNotExist`. The route upgrades a lender vault
  stamped below `currentVaultVersion` to the current template before it
  writes, so no lender has to upgrade first, but the TEMPLATE itself must
  already be the #902 implementation: with an older template every ERC-1155
  rental step reverts. `RedeployFacets` carries neither RepayFacet nor the
  vault implementation and refuses a Diamond that does not already route
  `vaultSetRentalUser`; cross it by fresh deploy, or by
  `UpgradeVaultImplementation` and `RefreshAllFacetsInPlace` in one paused
  window. A pre-#902 vault keys an ERC-1155 rental by renter, which the
  per-rental writes never find, so both in-place refreshes
  (`RefreshAllFacetsInPlace`, `RefreshChangedFacetsInPlace`) refuse to cross
  the boundary while any ERC-1155 loan is open — read from every loan id,
  not the metrics active list, which can miss a live legacy loan
  (`OpenErc1155RentalAcrossPerRentalRows`); close those rentals first, or
  fresh-deploy. That check is taken before the run's own pause, so it holds
  only if no accept can land after it: the crossing runs only under the
  operator's manual pause, already in force
  (`PerRentalRowsCrossingNeedsManualPause` otherwise).

- **CadenceAdmissionFacet + OfferPreviewFacet + OfferCreateFacet +
  OfferMutateFacet — the cadence admission rule (#3009).** Whether an offer
  may carry a periodic-interest cadence is decided by one library,
  `LibCadenceAdmission`, whose one runtime copy is
  `CadenceAdmissionFacet.requireCadenceAdmitted` (on OfferPreviewFacet until
  #4475 moved both cadence hosts off it for EIP-170 room, selectors
  unchanged). Creation and the amount re-check on mutation self-call it, and
  OfferPreviewFacet's `previewCadenceAdmission` collects its refusals. A creator or mutator refreshed without the host reverts
  `FunctionDoesNotExist` on every create (or amount change) a sale vehicle
  does not exempt: a hard revert, never a second rule. A host refreshed
  without them leaves the old copies in the callers, which can answer the
  multi-year question differently from the preview. `RefreshAllFacetsInPlace`
  carries all three; `ReplaceStaleFacets` carries creation and the preview but
  not OfferMutateFacet, so it cannot refresh this family whole.

- **OfferBookFacet + OfferCreateFacet + OfferMutateFacet — the offer-book
  bounds (#3242).** Every creation ends in a self-call to
  `OfferBookFacet.openOfferOnBook`, which applies the value floor and the
  open-offer cap, indexes the offer and emits the creation events; an amount
  change self-calls `requireOfferValueAdmitted`. A creator or mutator
  refreshed without the host reverts `FunctionDoesNotExist` on every create
  or amount change (a hard revert, never an unindexed offer).
  The open count comes down in every facet that takes an offer off the
  book (each inlines `LibMetricsHooks`), so the crossing is a fresh deploy or
  `RefreshAllFacetsInPlace`: `ReplaceStaleFacets` carries the host but
  refuses a Diamond that does not already route `getOfferBookBounds`
  (`PredatesOfferBook`). It does not carry OfferMutateFacet, so after the
  crossing an amount change it leaves stale stays floor-free. The count
  starts with the build that introduced it: on a Diamond refreshed in place,
  offers opened before the refresh are not counted.

- **OfferPriceGuardFacet + LoanFacet + OfferBookFacet + OfferPreviewFacet +
  OfferMatchFacet + IntentPreviewFacet (RiskPreviewFacet until #3843 moved
  `previewIntent` off it) + EarlyWithdrawalDirectFacet + PrecloseFacet — the
  maker's price-move guard (#3358).** Every step that
  fills an offer runs `LibOfferPriceGuard.requireClear`, which self-calls
  `requireOfferPriceGuardsClear` for a guarded offer: loan creation (both
  makers' offers in a match), the direct loan sale (the buyer's offer) and
  the obligation handover (the incoming borrower's offer). The offer book records a guard armed before posting,
  and the accept, match and standing-intent previews ask the same entry
  (the match preview and `IntentPreviewFacet.previewIntent` through
  `OfferPriceGuardFacet.previewOriginationRefusal`, which #3734 moved off
  OfferPreviewFacet for EIP-170 room and which also reports a Terms refusal). An unguarded fill
  makes no self-call, so a Diamond without the host fills unguarded offers
  as before, but a guarded offer's fill reverts `FunctionDoesNotExist` there
  (a hard revert, never an unchecked fill). The calm rule is
  `LibPairCalm`, shared with `SaleFloorFacet`; it reads the hourly
  checkpoints `PriceRecordFacet` writes. Reaches a chain by fresh
  deploy or `RefreshAllFacetsInPlace`.

- **ReadyBalanceFacet + OfferMaterializeFacet + InstantFillFacet +
  AutoExtendChargeFacet + LenderSideFacet + VaultDepositoryFacet + the vault
  template — the protected Ready balance (#3344).** The four spend sites (a
  vault-backed signed offer, the instant-market borrower's vault collateral,
  the auto-extension charge beyond the reserve, a holder's own repayment of an
  advance, #3760) self-call `spendReady`, and the
  depository withdraw reads `readySpendable` to keep Ready out of a wallet. A
  spend site refreshed without the host reverts `FunctionDoesNotExist` for
  every account (a hard revert, never an unchecked spend). Intent and instant
  slices materialize through `createCommittedSliceVault`, which draws neither
  the depository ledger nor Ready. Reaches a chain by fresh deploy.

- **Every facet that reads a loan deadline (#668 / #935, owner decision
  D2).** A loan's due date and grace end are read only through
  `LibLoanClock`, which adds the paused time since the loan started (from the
  pause-interval log in `LibPausable`). The readers are the repay, default,
  liquidation, preclose, refinance, early-withdrawal, swap-to-repay, prepay
  listing, auto-lifecycle and offer facets, and every library that prices a
  late fee; find them again with a grep for `LibLoanClock`, not from this
  list. A subset refreshed alone would run some paths on the old clock, so a
  loan could be defaultable on one facet while repayable without a late fee
  on another (a silent divergence, not a revert). Cross it by fresh deploy or
  `RefreshAllFacetsInPlace`; `RedeployFacets` and `ReplaceStaleFacets` refuse
  a Diamond that does not already route `getLoanDeadlines`
  (`PredatesLoanClock`; the selector is on `LoanClockFacet` since #3410). The
  sequencer-outage clock (#3410) crossed the same family again — every grace
  end and late fee now also reads the latest L2 sequencer outage through the
  price guard — and the two scripts also refuse a Diamond that does not route
  `LoanClockFacet.getSequencerOutageWindow` (`PredatesSequencerOutageClock`).
  Never compute `startTime + durationDays * 1 days`, or a maturity plus a grace
  period, as a deadline in new code; read `LibLoanClock`.

- **CadenceAdmissionFacet + every facet that admits a periodic-interest
  cadence (#3009, #3025, #4475).** The cadence rule lives once, in
  `LibCadenceAdmission`, and is reached through CadenceAdmissionFacet (split
  off OfferPreviewFacet in #4475; **`requireCadenceAdmitted` and
  `requireOriginationCadenceAdmitted` are NOT on OfferPreviewFacet any
  more**): OfferCreateFacet, OfferMutateFacet and
  OfferAcceptFacet self-call `requireCadenceAdmitted` when an offer is posted
  or changed, and LoanFacet self-calls `requireOriginationCadenceAdmitted` for
  every loan it opens from an offer (the lender-sale vehicle excepted), which
  previewAccept and OfferMatchFacet's previewMatch ask too. A caller refreshed
  without the host reverts `FunctionDoesNotExist` on every offer post or loan
  creation (a hard revert, never an unchecked cadence). `RefreshAllFacetsInPlace`
  and `ReplaceStaleFacets` carry the host; `RedeployFacets` carries LoanFacet
  and OfferMatchFacet but not the host, so it refuses a Diamond that does not
  already route `requireOriginationCadenceAdmitted`
  (`PredatesCadenceAdmissionHost`).

- **Every facet that writes a tracked VPFI balance or holds the reentrancy
  guard + the tier accumulator + ProtocolBroadcastFacet (#1820).** A user's
  tier record is refreshed inside `LibVaipakam.recordVaultDeposit` /
  `recordVaultWithdraw` and the frozen-owed writes (`LibTierExclusion`,
  `LibCloseoutFreeze`), through `LibTierRecord.refresh`, a self-call to
  `syncTierRecord`; the push is queued while the guard or the fill lock is
  held and flushed by the guard's release (`flushTierPushes`). That puts the
  change in effectively every facet. A writer refreshed onto a Diamond with
  no `syncTierRecord` route records NOTHING (the refresh tolerates a missing
  accumulator so minimal test Diamonds work: a silent gap, not a revert),
  and one left on old code still calls the retired restamp entries, which
  the all-facets refresh removes. Cross it by fresh deploy or
  `RefreshAllFacetsInPlace`;
  `RedeployFacets` and `ReplaceStaleFacets` refuse a Diamond that does not
  already route `syncTierRecord` (`PredatesTierRecordSeam`). Never add a
  per-facet tier stamp in new code; write the balance through the two
  writers.

- **LoanOpenRecordFacet + LoanFacet (#3851).** Every loan LoanFacet opens
  (the lender-sale vehicle aside) ends in a self-call to
  `LoanOpenRecordFacet.recordLoanOpened`, which emits `LoanInitiated` and
  `LoanInitiatedDetails` and records the integrator's loan. A LoanFacet
  refreshed without the host reverts `FunctionDoesNotExist` on every loan it
  opens (a hard revert, never an unannounced loan); a host refreshed without
  the new LoanFacet is never called, and the old LoanFacet keeps emitting the
  old events itself. `RefreshAllFacetsInPlace` and `RedeployFacets` carry both.

- **RefinancePayoffFacet + RefinanceFacet + OfferAcceptFeeFacet (#1558,
  #3042).** The borrower attaches the payoff permit through the first; the
  second's settlement spends it (`LibRefinancePayoff.pull`) on every refinance
  route, for the wallet's share only, because the third parks the new lender's
  net principal (`LibRefinanceNetting`) and the settlement pays the old lender
  from it. An accept facet without the park delivers the principal to the
  wallet while the new settlement refuses for a missing park
  (`RefinanceNetPrincipalMissing`); a new park under an old settlement strands
  the principal. The curated refreshes refuse a Diamond that still routes the
  retired `refinanceLoan(uint256,uint256)` (`RefinanceRecordRollout`). A `RefinanceFacet`
  refreshed without the host refuses every refinance (`RefinancePayoffPermitMissing`:
  nothing can attach a permit), and a host without the new settlement stores
  permits nothing reads while the old code pulls on an allowance. Both are in
  `RefreshAllFacetsInPlace` and `RedeployFacets`; `RedeployFacets` refuses a
  Diamond that does not already route `setRefinancePayoffPermit`
  (`PredatesRefinancePayoffPermit`), so the crossing is the all-facets refresh
  or a fresh deploy. The app keeps the old approval route only where the
  Diamond lacks the route, a temporary bridge #3074 removes after the
  all-waves fresh deploy.

- **RepayPeriodicFacet + ForcedSaleFacet + StandingInstructionFacet + RepayFacet
  + AutoLifecycleFacet + AutoExtendChargeFacet + AutoLifecycleSettingsFacet —
  interest booking and the
  loan reserves (#3681).** Mid-loan interest is booked in ONE place,
  `LibInterestPayment`, reached through `RepayPeriodicFacet.bookInterestPayment`:
  the periodic forced sale and the reserve's interest payment both self-call it,
  and it takes the treasury share (lender first on a short recovery) through the
  fee host. Each caller advances the period its own way, once. The due repayment
  binds the holder and self-calls `RepayFacet.repayLoan`, and the auto-extension draws the
  same payment reserve (`LibEncumbrance.unlienLoanReserve`). A seller or executor
  refreshed without the host reverts `FunctionDoesNotExist` (a hard revert, never
  an unbooked payment). Cross it by fresh deploy or `RefreshAllFacetsInPlace`.

- **The collateral pledged total (#3685).** Every collateral lien change
  moves `collateralPledged[asset]` inside `LibEncumbrance`, which is inlined
  in many facets (find them with a grep for `CollateralLien(`), and the four
  lien entries live on `CollateralLienFacet`. Loan creation, the previews and
  the offer book read their cap from `CollateralConcentrationFacet`. A lien a
  pre-#3685 Diamond created is not in the total, so releasing it afterwards
  underflows and reverts. Cross it by fresh deploy:
  `RefreshAllFacetsInPlace` / `RefreshChangedFacetsInPlace` refuse the
  crossing while any ERC-20 loan is open (`OpenLoanAcrossCollateralPledge`)
  and need the manual pause, and `RedeployFacets` / `ReplaceStaleFacets`
  refuse a Diamond that does not already route `newLoanFigures`
  (`PredatesCollateralConcentration`).

- **LegalFacet + every facet that opens a position (#3734, #3864).** The
  opening rule lives once, in `LibTerms`, as ONE question with two parts:
  the network is open (the closing switch, `LegalFacet.setNetworkClosing`,
  is off; refusal `NetworkClosing(since)`), then the wallet is current on the Terms (`TermsNotAccepted`). Its
  one runtime host is `LegalFacet.requireMayOpen`: LoanFacet (both
  parties), the two position migrations in `LibLoan` (every facet inlining
  them), OfferBookFacet (posting; a sale listing asks the closing part
  only), LenderIntentFacet (set and fund) and AutoLifecycleFacet (the
  in-place extension) self-call it, and the previews ask `openingBlocker`,
  which reports the closing state first. **Two named exceptions ask one
  part alone:** StandingInstructionFacet's `setStandingInstructions` asks
  `requireCurrentTerms` (the Terms part only: its runs help a loan end, so
  a closing network leaves it open), and LenderIntentFacet's
  `recommitHeldToIntent` / `rollIntentLoan` ask
  `LibTerms.requireNetworkOpen` (the closing part only, inlined; they never
  asked the Terms), as does `RateAuctionSettleFacet.requireMayFundAuction`
  (a borrower adding auction collateral is bound by its opening already).
  **`requireCurrentTerms` is no longer the opening
  host and `termsBlocker` is gone** (renamed `openingBlocker`, with the
  closing state as its first return). A caller refreshed
  without the host reverts `FunctionDoesNotExist` on every opening step (a
  hard revert, never an unchecked position); a hand-built test Diamond adds
  it with `LibTestTermsCut.withTermsHost`. A loan's `startTime` and
  `durationDays` may be written only by the three steps that ask the rule
  (origination, the in-place extension, the obligation handover);
  `check-loan-start-term-writer.mjs`, pre-deploy step 1d4, refuses any other
  write. Reaches a chain by fresh deploy.

- **RiskAccessFacet + LegalFacet + RiskPreviewFacet + LoanFacet + every
  host inlining `LibOfferCreate` + RateAuctionSettleFacet — a rate auction's
  committed party (#4132 AUC-064, AUC-065).** A party of a rate auction's
  loan is held to the Terms version and the risk standing it had when it
  committed (the open, the bid), and to nothing else: sanctions, pause, the
  closing switch, the price guard, LTV, health factor, cadence and the
  concentration cap are all asked at the settle as they stand then. The
  exception is keyed to the commitment, not the wallet: the settle binds
  (auction, bid) in transient storage around that one loan's parts and match
  (`LibRateAuction.bindSettle`), so it never outlives the call, never applies
  after the end time or to a withdrawn bid, and the same wallet's ordinary
  steps elsewhere ask afresh. It lives in two hosts: the risk part in
  `RiskAccessFacet.requireActorMayTransact`, which offer creation
  (`LibOfferCreate`, inlined in OfferCreateFacet and OfferMaterializeFacet),
  loan creation (LoanFacet) and the match gate
  (`RiskPreviewFacet.assertMatchAllowed`) all self-call instead of inlining
  `LibRiskAccess`; the Terms part in `LegalFacet.requireMayOpen`. A caller
  refreshed without the host still runs the live check inline and refuses
  every auction loan whose party changed its standing; a host refreshed
  without the callers is never asked. The previews (`previewAccept`,
  `previewMatch` and their risk mirrors) need no copy: the binding exists
  only inside the settle, which no preview reaches, so outside it they and
  the live check agree by construction. Reaches a chain by fresh deploy or
  `RefreshAllFacetsInPlace`.

- **OfferParallelSaleFacet + PrepayListingFacet + LoanFacet +
  EncumbranceMutateFacet + PrecloseFacet + CollateralListingExecutor — a
  listing posted on an offer.** `LibOfferListing` is the one rule: the listing
  belongs to one position token at one transfer count (the offer's token, then
  the loan's borrower token), recorded as that token's `OfferSaleListing`
  route. The executor's fill hooks, the fill's grant, the settlement and the
  views ask it; `LoanFacet` self-calls
  `OfferParallelSaleFacet.bindOfferListingToLoan` when an offer with a listing
  becomes a loan, a consolidation of the borrower side self-calls
  `endOfferListingUnlessLive`, and a handover passes the incoming offer to
  `returnHandedOverCollateral(loanId, incomingOfferId)`, which ends the
  listings on both sides. Loan creation refreshed without the host reverts
  `FunctionDoesNotExist` for an offer with a listing; the executor is its own
  UUPS contract and refuses every offer fill on a Diamond without
  `requireOfferListingLive`. A listing also ends when its holder's account
  lock generation changes, read through `LibProtectedAccount.lockGeneration`,
  and once a loan exists its fill asks the holder step guard. A listing fill
  runs inside another guarded action only for the loan `LibListingFill` marks,
  which `NFTPrepayListingAtomicFacet` sets around its own match: refresh it
  with PrepayListingFacet. Reaches a chain by fresh deploy. A new route that
  opens a listing or moves the collateral of an open loan asks
  `LibOfferListing`; it never reads the recorded order hash alone.

- **The position state guard (#3710).** Every value-out marks the loan's
  position tokens through `LibPositionNFT` (a per-token state number, a wait
  before the token may move, an ERC-4906 refresh the core emits), and only
  from the seams: the outflow policy (every class naming a loan but
  Consolidation), `LibLoanCollateral` (the one writer of
  `loan.collateralAmount`; `check-loan-collateral-writer.mjs`, pre-deploy step
  1d2, refuses any other write), the loan-terms writer, `LibHeldForLender.take`,
  `retire` and the offer-token marks. The offer-token mark runs once, on
  `VaipakamNFTFacet.markOfferPositions` (an `address(this)`-gated self-call
  host), so the match core does not compile it into its four hosts. Never
  place a mark by hand on a route.
  The holder's own move (the caller of the guarded action, recorded in
  transient storage by `LibReentrancyGuard`, holds the paid token) takes the
  long wait. A collateral withdrawal releases into the borrower token
  holder's vault through the `PositionHolder` class: the policy reads the
  payee from the token. Nothing a loan or an open offer owes a party is paid
  to a wallet (owner decision 2026-11-19); only the owner's own withdrawal
  reaches one. The core, the vault
  implementation, `VaultOutflowFacet`, `VaipakamNFTFacet` and every facet
  inlining those libraries change together, so it reaches a chain by fresh
  deploy. `check-raw-payouts.mjs` (step 1d3) refuses a token or native
  transfer in facets or libraries outside the policy and `LibDelivery` unless
  listed with its reason.

- **MarketLedgerFacet + LenderIntentFacet + OfferMatchIntentFacet +
  InstantFillFacet + InstantTakeoverFacet + every facet that
  inlines `LibMarketLedger.syncLoan` (#3656, #3714).** The market ledger's
  slot figures (Declared, Available and each slot's live principal) are
  written only by MarketLedgerFacet. A slot write (set, cancel, fund,
  withdraw, recommit) self-calls `syncSlot`; a fill
  (`LibIntentFill.recordSlotLoan`) self-calls `onSlotFilled`; a release or
  roll self-calls `onSlotReleased`; and every principal move of a slot-held
  loan reaches `syncLoan`, which self-calls `onSlotLoanPrincipal`. That last
  set is effectively every repay, default, claim, liquidation, sale and
  consolidation facet, through `LibInterestLedger` and `LibMetricsHooks`. A
  caller refreshed onto a Diamond that does not route the host reverts
  `FunctionDoesNotExist` on that step (a hard revert, including on the
  repay of a slot-held loan). An old caller beside a new host, or the
  reverse, leaves live principal and Available out of step with the open
  loans (a silent divergence, not a revert). The ledger's storage is new,
  so this is a fresh-deploy crossing. Find the members with a grep for
  `MarketLedgerFacet.`, `LibMarketLedger.syncLoan`, `recordSlotLoan`,
  `LibMetricsHooks` and `LibInterestLedger`, not from this list. The host
  never blocks a close-out for a ledger reason: a loan with no slot origin is
  treated as held by no slot, and every subtraction saturates. Only the
  opening path (`onSlotFilled`) refuses a missing origin.

**In-place refreshes run on local forks only (2026-12-22).** A live network,
main or test, takes new contract code by a fresh deploy. Every script that
changes deployed code in place opens with
`InPlaceChange.requireLocal("<script>")` (`contracts/script/lib/InPlaceChange.sol`),
which allows chain 31337 or a node carrying the local-node marker and refuses
the rest, with no override; `redeploy-testnet-inplace.sh` asks the same in
shell. `check-in-place-change.mjs` (predeploy step 1g1) refuses a new script
that skips it. So the families above bind local forks, rehearsals and test
Diamonds.

How the #1566 slices reach a chain is settled (owner, 2026-10-07, decision O1 = A): **every
chain that runs slices 2–3 gets a fresh deploy.** Nothing is upgraded in place
across this boundary and no pre-slice row is migrated; slices 2–3 make a
consumer that finds such a row fail closed instead. So these notes bind test
Diamonds, rehearsals and any refresh between the S2a, S2b and S3 steps of the
build; they do not license an in-place upgrade of a live chain. The step plan and
the decisions are recorded under slice 2 of
[`docs/DesignsAndPlans/Vpfi1566CanonicalDeliveredBoundDesign.md`](docs/DesignsAndPlans/Vpfi1566CanonicalDeliveredBoundDesign.md).

**Early-exit / settlement facets — all LIVE, none a placeholder** (#1657). An
earlier version of this table called these "Placeholder facets (Phase 2)". They
are not, and had not been for some time: each is cut into the Diamond by
`DeployDiamond.s.sol` (the test-side `DiamondFacetNames.cutFacetNames()`
mirrors that `cuts[]` array and is what the deploy-sanity suite checks against
— update the script when adding a facet, not only the mirror), each moves
funds, and several
carry invariants **this document states elsewhere**: the retail-deploy section
lists Preclose and Refinance among the Tier-1 entry points that revert for
sanctioned callers. When the retired line was written it contradicted its own
document in a second place as well — the VPFI-LIF settle/forfeit rules then
named both as proper-settlement terminal paths. #1980 removed those rules with
the path they governed.

"Placeholder" reads as *do not expect behaviour here*, which is the opposite of
true on a settlement path, and it cost real time in #1503.

| Facet                      | Role                                                                        |
| -------------------------- | --------------------------------------------------------------------------- |
| **PrecloseFacet**          | Borrower early close-out: `precloseDirect` and obligation handover to a replacement borrower (`transferObligationViaOffer`). **The offset route is NOT here** — #3410 moved it to `PrecloseOffsetFacet` below, so a grep of this facet for `offsetWithNewOffer` comes back empty. The steps both facets take (who may act, the payment asset, the lender yield-fee discount, the renter reset, the position marking) live once in `LibPreclose` |
| **PrecloseOffsetFacet**    | Borrower early close-out, OFFSET route: `offsetWithNewOffer` → completion. Completion has TWO entries: `completeOffset` (external) and `completeOffsetInternal` — the `address(this)`-gated cross-facet entry `_acceptOffer`'s auto-link block invokes when a third party accepts the offset offer, skipping the outer `nonReentrant` because the accept already holds the diamond guard. Don't assume a manual second step. Split out of `PrecloseFacet` in #3410, which had run out of EIP-170 room. Same storage, same Diamond, same selectors; only the runtime bytecode is separate. **The two must be refreshed together** — `RedeployFacets` and `RefreshAllFacetsInPlace` carry both |
| **RefinanceFacet**         | Move a borrower onto better terms — `refinanceLoanFromAccept` and `refinanceLoanFromMatch`, both `address(this)`-gated: the refinance completes INSIDE the accept or match of the borrower's refinance-tagged offer, and since #3042 there is no standalone `refinanceLoan` (and no `KEEPER_ACTION_REFINANCE`). The new lender's net principal pays the old lender vault-to-vault (`LibRefinanceNetting` carries it from `OfferAcceptFeeFacet`, so the two are one behaviour across a self-call); the holder's wallet pays only the rest of the due plus the treasury cut, in one pull through the request's payoff permit (`RefinancePayoffFacet`, #1558), stated by `RefinancePayoffSettled`. NOT an in-place edit: the replacement loan is a **separate record** (`s.offerIdToLoanId[borrowerOfferId]` → a new `loanId`) created by the same accept, and the old loan is terminalized **Active → Repaid**. So a completed refinance leaves **two loan records and FOUR position NFTs**: every loan carries both a `lenderTokenId` and a `borrowerTokenId`, and the old pair is *status-updated* to `LoanRepaid` — **not burned** — so `ownerOf` still resolves and the old borrower NFT stays a redeemable receipt on the original position. Load-bearing for indexer state and the terminal-path invariants: an indexer that assumes one NFT per loan, or that a terminal loan's NFTs are gone, is wrong on both counts |
| **RefinancePayoffFacet**   | The refinance payoff permit (#1558): `setRefinancePayoffPermit` / `clearRefinancePayoffPermit` (the request's creator attaches or removes an exact-amount, single-use Permit2 witness permit bound to `RefinancePayoff(loanId, offerId)`) and the sizing view `getRefinancePayoff(loanId, offerId, by)`. The PULL is not here: `RefinanceFacet`'s settlement spends the permit through `LibRefinancePayoff.pull`, once, for the wallet's share of the payoff (since #3042 the new lender's net principal pays the rest vault-to-vault), and the view reports that share as `walletShareNow` / `walletShareBy`. Split out because `RefinanceFacet` sits close to EIP-170. **The two must be refreshed together** (see "Refresh-together families"). There is no standing payoff allowance to the Diamond any more; the wallet approves Permit2, which moves nothing without the signature. Design: `docs/DesignsAndPlans/RefinancePayoffPermitDesign.md` |
| **EarlyWithdrawalFacet**   | Lender exit, LISTED route only: `createLoanSaleOffer` (carries a MANDATORY finite expiry) → completion. Only the holder may list (#3790 K2). **The completion is NOT here** — #3902 moved it to `EarlyWithdrawalSettleFacet`, whose one entry, `completeLoanSaleInternal`, `_acceptOffer` self-calls in the buyer's accept transaction, so an accept never stands without its completion. **There is no external `completeLoanSale` any more** (#3790 K2; `RedeployFacets` removes the retired selector). **`sellLoanViaBuyOffer` is NOT here** — #1780 moved it to `EarlyWithdrawalDirectFacet` below, so a grep of this facet for the direct sale comes back empty |
| **EarlyWithdrawalDirectFacet** | Lender exit, DIRECT route: `sellLoanViaBuyOffer` — instant sale into a standing lender ("buy") offer in one transaction. Split out of `EarlyWithdrawalFacet` in #1780, which had reached 30 bytes under EIP-170 — less than one cross-facet call, so every queued fix to either route was undeployable. Same storage, same Diamond, same call surface for callers; only the runtime bytecode is separate. **The two must be refreshed together** — the redeploy scripts carry both, and refreshing one alone leaves the other on pre-split code. Both are sale hosts that reach `SaleAdmissionFacet.saleAdmission` (on RiskPreviewFacet until #3843) through `LibSaleSolvency`, by way of `SaleExitVerdictFacet`, so a curated refresh script touching either must also route that selector (#1649) |
| **SaleExitVerdictFacet** | The ONE rule for whether a lender may exit by sale now (#1841): `saleExitVerdict(loanId, caller)` returns, per route (direct sale, listing), every refusal as the ABI-encoded custom error the entry raises plus the earliest time it can lift (`reopensAt`, 0 = needs a decision or never). Both entries open with a self-call to `requireSaleExitOpen`, which reverts with the first refusal, so the app's exit chooser and the entries cannot drift. It covers the loan- and caller-level checks only, not the buy offer a direct sale consumes, the listing's inputs or a keeper's capacity. **Refreshed together with both early-withdrawal facets** (see the family below) |
| **LoanChangeFacet** / **LoanTermsFacet** | Changing an open loan by agreement (#4192): both sides agree to another rate, a later due date, or both, and the loan stays the same record with the same start. `LoanChangeFacet` records each side's agreement (`agreeLoanChange`, `withdrawLoanChange`, `runLoanChange`, `getLoanChange`, `previewLoanChange`), proven to the side's own vault as kind `LoanChange`; an agreement ends when a position moves, at its own end, or when it is replaced (`LibLoanConsent`). `LoanTermsFacet.changeTerms` (Diamond-only) is the ONE host that changes an open loan's rate or end: it settles interest and late fee to now and the opening fee for the days added, emits `LoanTermsChanged`, and the automatic extension (`AutoLifecycleFacet`, `AutoExtendChargeFacet`) goes through it too. `check-loan-start-term-writer.mjs` holds the writers. **Refreshed together with AutoLifecycleFacet, AutoExtendChargeFacet and the vault implementation** (the vault checks the new commitment kind) |
| **SwapToRepayFacet** / **SwapToRepayPartialFacet** | Borrower swap-to-repay: collateral swapped into the principal asset and applied to the loan in one transaction. `SwapToRepayFacet` hosts the FULL close-out (`swapToRepayFull`) and its sizing preview (`previewSwapToRepayFull`). `swapToRepayPartial` is **NOT here** — #2416 moved it to `SwapToRepayPartialFacet`, so a grep of the first facet for the partial route comes back empty. Split because `SwapToRepayFacet` had reached 73 bytes under EIP-170, less than any guard costs, so every queued change to either route was undeployable (the #1780 / #1835 condition again). Same storage, same Diamond, same selector and call surface; only the runtime bytecode is separate. **The two must be refreshed together** — `RefreshAllFacetsInPlace` carries both, and refreshing one alone leaves the other route on pre-split code |
| **SwapToRepaySettleFacet** | The partial swap-to-repay's settlement, split off `SwapToRepayPartialFacet` along its sell / settle seam (EIP-170 room): `settlePartialSwapProceeds`, the `address(this)`-gated self-call (no `nonReentrant`; the caller holds the guard) the partial route makes once the sale's proceeds are on the Diamond. It books them by `LibPartialSwapPlan.plan` (inlined only here and in the preview), resolves the lender yield-fee discount, takes the treasury share through the fee host, holds the lender side's part and any borrower surplus, reduces principal and collateral, restarts accrual, closes covered periods, runs the post-sale health factor and loan-to-value checks and emits `SwapToRepayPartialExecuted` / `PartialRepayLateFee` (byte-identical, topics unchanged). No token crosses the hop. Also hosts `previewSwapToRepayPartial` (#3186). **`previewSwapToRepayPartial` is NOT on SwapToRepayFacet any more, and `partialSwapPlan` is gone.** **Refreshed together with SwapToRepayPartialFacet, ExitInstructionFacet and SwapToRepayFacet**, and with the treasury fee, seller-claim and lender-side hosts and the loan clock readers it reaches: a partial facet refreshed without it reverts `FunctionDoesNotExist` on every partial repayment |
| **PartialWithdrawalFacet** | Release surplus collateral while a loan is open — `calculateMaxWithdrawable`, `partialWithdrawCollateral` |
| **TreasuryFacet**          | Treasury operations (45 functions — claims, buyback intents, remittance absorption, asset conversion, the reward and keeper budgets). It deploys nothing into external yield venues: the productive treasury reserve was retired while prelive (#962 #963 #486 #487). Custody is **deployment-mode dependent**: `LibFacet.recordTreasuryAccrual` only credits `treasuryBalances` for a fee that actually reached the Diamond, and the Diamond-as-treasury operations need the CURRENT vault code's `TREASURY` to name the Diamond (#3569: the vault code is the only treasury), so on the documented mainnet topology (`TREASURY_ADDRESS` = an external multisig) fees leave immediately and the claim / conversion paths have nothing at the Diamond to act on. Those paths are for Diamond-as-treasury deployments |

Two of them do carry a genuine *future-scope* note in their own headers, which
is what the retired line probably grew out of: TreasuryFacet's "expand for
Phase 2 (governance distributions, reserves)" and PartialWithdrawalFacet's
"expand for Phase 2 (multi-collateral, governance-configurable threshold)".
Those describe work not yet done **on top of** shipped behaviour — they do not
make either facet a stub. Note also that "Phase 2" appears inside several
facets as *task* numbering (`T-092 Phase 2a`, `#671 phase 2`); that is
unrelated to delivery status.

### Liquid vs Illiquid Assets

- **Liquid**: Has Chainlink feed + v3/v2-style concentrated-liquidity AMM pool that passes the **slippage-at-floor** liquidity probe (a $5k trade at ≤2% slippage — NOT a "$1M volume" test, which was retired with the dead `MIN_LIQUIDITY_PAD`) → LTV/HF checks apply, adapter swap (0x/1inch via `LibSwap`) on liquidation
- **Illiquid**: NFTs or tokens without oracle → valued at $0, full collateral transfer on default, both parties must explicitly consent

### Two Liquidation Paths

1. **HF-based** (RiskFacet): HF < 1e18 → permissionless 0x swap, liquidator gets bonus
2. **Time-based** (DefaultedFacet): Grace period expired → liquid assets get swapped, illiquid get transferred directly to lender

Both end in the same fallback when every swap adapter fails: each self-calls
`FallbackCustodyFacet.enterFallback`, the one producer of the `FallbackPending`
snapshot (#1566 S2a).

### Key Constants (LibVaipakam.sol)

- `MIN_HEALTH_FACTOR = 1.5e18` — minimum HF at loan initiation
- `TREASURY_FEE_BPS = 1000` — the platform's share of interest, 10%. Resolved
  **per loan** from `treasuryFeeBps`, recorded at the opening with the loan's
  other fee figures (`LibLoanFees`): a later change never re-prices an open
  loan, and only a sale of the loan may lower a figure. Every fee setting is on
  `FeeLevelsFacet` with its bounds (`LibFeeLevels`); a rise is announced and
  waits 30 days (1 hour on a test network), a cut applies at once
- `LOAN_INITIATION_FEE_BPS = 20` — 0.2% of ERC-20 principal, charged once
  at accept (also the #1352 freeze; was `10` = 0.1%). Since #1352 it is
  charged in the **lending asset**, not VPFI — see "VPFI Fee Discounts"
  below
- `MAX_FEE_DISCOUNT_BPS = 5000` — the uniform 50% clamp on any party's
  effective fee discount, which binds well below the 90% setter cap of the
  discount table (`LibFeeLevels.MAX_DISCOUNT_BPS`)
- `KYC_TIER0_THRESHOLD_NUMERAIRE = 1_000e18` / `KYC_TIER1_THRESHOLD_NUMERAIRE = 10_000e18` — two-tier KYC thresholds ($1k / $10k, numeraire-denominated). Enforcement is **dormant on the retail deploy** (see "Retail-deploy policy" below); there is no single `KYC_THRESHOLD_USD = 2000e18` constant (that value is stale)
- `RENTAL_BUFFER_BPS = 500` — 5% buffer on NFT rental prepayment
- `VOLATILITY_LTV_THRESHOLD_BPS = 11000` — 110% LTV collapse threshold

### Dependencies

- **OpenZeppelin Contracts Upgradeable** — UUPS, AccessControl, Pausable, ERC20/721/1155
- **Diamond-3** — IDiamondCut, IDiamondLoupe, IERC173
- **Chainlink** — Price feeds, Feed Registry
- Remappings in `contracts/remappings.txt`

## Test Structure

Tests are in `contracts/test/`. `HelperTest.sol` provides base utilities. `SetupTest.t.sol` provides shared setup (users, mocks, diamond deployment). Test files inherit from these.

Mock contracts in `contracts/test/mocks/`: `ERC20Mock`, `ERC4907Mock`, `ZeroExProxyMock`.

**Transient storage does not survive between a test's top-level calls on
forge ≥ 1.8** (measured: a two-call `tstore`/`tload` probe passes on 1.7.1 and
fails on 1.8.3). A test that drives one on-chain TRANSACTION as several calls
from the test body — a 1inch pre-interaction then post-interaction, two claims
"in the same transaction" against a per-transaction budget — passed only while
forge kept the whole test in one transient context. Drive such a flow inside
ONE call instead: `test/helpers/LibOneTxBuybackFill.sol` does it for a buyback
fill, and `RewardTransportEpochDrawTest._claimTwiceInOneTx` for a batched
claim. CI's `cifast` lane does not run the top-level suites, so this shows up
only in the full pre-deploy regression — it was found there, as 16 failures.

**A test that builds its OWN Diamond from a hand-picked facet list goes stale
when a facet is split.** `MeshThreeChainE2ETest` carried the reward facets but
not the hosts #2308 moved their walks onto, so a claim reverted
`FunctionDoesNotExist` mid-flow. When you split a facet or host a walk on a new
one, grep the tests for `_buildCuts` / their own `FacetCut[]` lists, not only
`HelperTest` and `SetupTest`.

**Change a test Diamond's treasury with `LibTestVaultBeacon.setTreasury(diamond,
treasury)`** (#3431, #3569). There is no `AdminFacet.setTreasury` any more:
the treasury is the vault code's immutable `TREASURY`, and `getTreasury()`
reads the current vault code's. The helper etches new vault code naming the
new treasury, so it needs the beacon installed first
(`LibTestVaultBeacon.install`) and refuses otherwise. The
`check-test-treasury-sync.sh` guard and its CI job are retired with the
setter.

**Stub the vault withdrawal with `MockVaultWithdraw.deliversAll(diamond)`,
never with a selector-wide `abi.encode(true)` mock** (#2440).
`vaultWithdrawERC20` returns what the recipient received, and the protocol
books that figure, so `abi.encode(true)` now reads as ONE WEI delivered: a
voluntary flow refuses `TokenDeliveryShort` and a forced one books one wei,
often with the test still green. The helper (`test/helpers/MockVaultWithdraw.sol`)
answers "everything asked for arrived, nothing moved", and it is switched by a
`vm.mockCall`, so `vm.clearMockedCalls()` turns it off and a later
`vm.mockCall` / `vm.mockCallRevert` on `vaultWithdrawERC20` still wins. Do not
swap it for `vm.mockFunction`: that outranks both, survives
`clearMockedCalls`, and hides the call from `vm.expectCall`. An exact-argument
mock of the route must return the amount it stands for, not `true`.

## Deploy-sanity suite + `predeploy-check.sh`

`contracts/test/deploy/` holds the **deploy-sanity suite** — static
guardrails that catch deploy-breaking mistakes during a normal
`forge test` run instead of at `--broadcast` time:

- **`FacetSizeLimitTest`** (Issue #66) — every facet's runtime bytecode
  is within the EIP-170 24,576-byte limit.
- **`SelectorCoverageTest`** (Issue #71) — every external/public
  function compiled into a facet is cut into the Diamond by
  `DeployDiamond.s.sol`, and no two facet functions collide on a 4-byte
  selector.
- **`DiamondFacetNames.sol`** — the single shared list of cut facets
  both tests consume, so the suite's facet set cannot drift apart.

`contracts/script/predeploy-check.sh` is the **pre-deploy gate**: it runs
`forge build`, the deploy-sanity suite (or the full regression with
`--full`), lints the deploy shell scripts, and checks every committed
per-facet ABI matches `forge inspect`. It is wired as preflight step
`[1b]` inside `deploy-{chain,testnet,mainnet}.sh` (the mainnet script
passes `--full`), so a deploy cannot proceed past a failing check; it is
also runnable standalone (`bash script/predeploy-check.sh`).

`--full` **delegates to `run-regression.sh`** (#1620) — it does not carry
its own regression command. There is exactly one chunking implementation,
`contracts/script/lib/forge-chunks.sh`, which `run-regression.sh` and the
non-full deploy-sanity step both use (#2712); if the viaIR ceiling or the
runner's memory moves again, that file and the two chunk-size knobs are the
only places to fix, and both the mainnet preflight and the release-track
`mainnet-gate.yml` inherit the fix. Don't re-inline a `forge test` call
here: an un-chunked pass trips the ceiling as a COMPILE failure, which this
gate reports with the same "regression failed" wording as a red test — a
green-looking suite that never ran is the failure mode this delegation
exists to prevent.

**In CI this check is split across jobs** (`ci.yml`): `contracts-build` saves
the forge cache, then `contracts-checks` (every step but 2, via
`--without-deploy-suites`, plus the scenarios and the deploy smoke) and one
`contracts-deploy-suite` job per chunk of `--list-deploy-chunks` run from it.
The required `contracts-fast` passes only when all of them passed.

**When you add a facet**, it must be registered in several places. This note
listed two until #1793; the omissions are where #1780's new facet actually went
missing. Paths are repo-root-relative.

**ALWAYS required** — skip one of these and the facet is absent from a deploy
path or a guardrail:

| Place | What it drives |
| --- | --- |
| `contracts/script/DeployDiamond.s.sol` | `cuts[]`, `_get<Facet>Selectors()`, **and a `Deployments.writeFacet(...)` line** |
| `contracts/script/RefreshAllFacetsInPlace.s.sol` | `_deployItems()`'s `items[]` **and** `EXPECTED_FACETS` |
| `contracts/test/deploy/DiamondFacetNames.sol` | `cutFacetNames()` — ground truth for the whole deploy-sanity suite |
| `contracts/test/deploy/SelectorCoverageTest.t.sol` | `_populateRoutedSet()` |
| `contracts/test/HelperTest.sol` | the test-side Diamond build |
| `contracts/test/SetupTest.t.sol` | shared test setup |
| `packages/contracts/src/deployments.ts` | a field on the `Deployment` type — mandatory as soon as `DeployDiamond` writes the new key |
| `contracts/script/exportFrontendAbis.sh` (`FACETS=(...)`) | the facet's exported ABI JSON. **Every** Diamond facet is exported, internal ones included (#2394) |
| `packages/contracts/src/abis/index.ts` | the re-export barrel — the export script does **not** touch it |
| `packages/contracts/scripts/diamond-facets.json` | `facets` — the combined Diamond ABI is built from it. `contracts/test/deploy/ExportedFacetParityTest` fails unless it equals `cutFacetNames()` plus `DiamondCutFacet`, so an omission is a red deploy-sanity check. More in "Frontend ABI sync" **below** |

**In those scripts, deploy the facet from its artifact, never with `new`**
(#2718): `XFacet(ArtifactDeploy.deploy(type(XFacet).name))`, from
`contracts/script/lib/ArtifactDeploy.sol`. The same holds for every contract
the Diamond build and refresh scripts create (`DeployDiamond`,
`RefreshAllFacetsInPlace`, `RedeployFacets`, `ReplaceStaleFacets`,
`UpgradeOracleFacet`, `MigrateRiskTermsCommitReveal`,
`SlippageCensusPreDeploy`), and for every facet a TEST deploys —
`SetupTest`, `InvariantBase` and the suites (#2789). A `new` compiles the
facet's whole creation code into the contract that says it, and so into
every test contract that constructs or inherits it, where viaIR optimizes it
again per contract; one suite and its probe cost 470 s of solc on a warm
cache. The deliberate exception is `RefreshChangedFacetsTest`, which compares
refreshed code against a fresh `new` as an independent check that the
artifact is this tree's build. Proxies too: a test deploys an
`ERC1967Proxy` or `TransparentUpgradeableProxy` through
`ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(impl, data))`, and
`check-test-proxy-deploy.mjs` (predeploy step 1g3) refuses a `new` of one,
outside the few files it exempts with a reason,
under `test/` (#4314). Pass `type(X).name`,
never a string literal: it forces the import, and the import is what makes
Foundry rebuild X's artifact before the run. The deployed code, sender and
address are the ones `new` would have produced.

**Conditional** — required only when the stated condition holds, so *not*
registering these can be correct:

| Place | Condition |
| --- | --- |
| `contracts/script/RedeployFacets.s.sol` | only if the facet belongs to one of that script's curated refresh families — it is a *curated* partial refresh, not an all-facets one |
| `contracts/script/lib/FacetSelectors.sol` **+ a matching case in `contracts/test/deploy/RedeploySelectorParityTest.t.sol`** | only when the facet ALREADY HAS a getter in `FacetSelectors` — that is the condition, not "the curated scripts cut it", which is true of far more facets than the library covers (`ReplaceStaleFacets` cuts `ConfigFacet`, `OfferAcceptFacet` and others through `DeployDiamond`'s inherited getters, and those need nothing here). A brand-new facet needs a getter only if you are adding it to a curated script's set. These are ONE step, not a step and its guard: the parity test enumerates each facet BY HAND, so adding a getter without adding its case compiles happily and leaves that selector list entirely unpinned. The same list must also be updated when a covered facet gains, loses or renames an external FUNCTION — see "When you add a function to a facet" below |

The export registrations used to sit in this conditional table ("only if an
app actually consumes the facet's ABI", with `ReceiverFacet` recorded as
deliberately excluded). **That rule is retired (owner decision 2026-10-04,
#2394)** and the three rows are in the ALWAYS table above: a facet carries
its events and errors as well as its functions, and leaving an "internal"
facet out had dropped `RewardSweepWalkFacet`'s reward-expiry events (which
the indexer, deriving its event ABI from the union, could not decode),
`ReceiverFacet`'s `UnexpectedNFTReceipt` revert, and the role/ownership
events from the combined Diamond ABI. Listing an internal function in an ABI
authorizes nothing. Do not reintroduce an exclusion list.

**Two of these do not fail loudly, so do not rely on a red check:**

- **`RefreshAllFacetsInPlace`'s guard compares against itself.**
  `require(items.length == EXPECTED_FACETS, "...facet count drift vs
  DeployDiamond")` says "vs DeployDiamond" but checks the script's own
  constant — omit the facet from both lines and it passes, and the refresh then
  leaves that facet on stale bytecode.
  `contracts/test/deploy/RefreshScriptFacetParityTest` (#1793) is what makes
  this loud: it cross-checks the count against `cutFacetNames()`, asserts every
  `items[]` slot is actually populated (allocation is sized from the constant,
  so a forgotten assignment leaves a zero slot that every length check
  accepts), and compares the refresh's **selector set** against the Diamond the
  deploy script actually builds — so a same-count *swap* of one facet for
  another cannot pass either.
- **`DeployDiamond`'s `writeFacet` omission is invisible to `predeploy-check`.**
  Step 4b validates that every key *written* to the deployment artifact is typed
  on `Deployment`; it is structurally blind to a key never written, so the gate
  reports success. #1793 assumed one facet was in that state; building a check
  for it found **thirteen** — all already typed on `Deployment`, because
  `RefreshAllFacetsInPlace` writes all 73 keys through `items[i].key`, so only a
  never-refreshed chain was missing them. Those thirteen writes are now in the
  deploy script.

  **The guard now exists, and it is in the DEPLOY rather than in a check over
  the scripts** (#1800). `DeployDiamond` Step 7b reads back the artifact it just
  wrote and requires every address `facetAddresses()` reports — plus
  `diamondCutFacet`, which the constructor installs outside that enumeration —
  to appear under some `.facets.*` key. Forgetting a `writeFacet` now fails the
  deploy instead of passing silently.

  A step-4c that read the deploy scripts as TEXT was written and withdrawn
  first: review found thirteen distinct ways to get a registration past it, and
  each fix opened the next. Proving "this registration executes, under this
  identity, on every chain" is a question about scope, control flow and
  aliasing, and a shell parser reading lines of Solidity cannot answer it — it
  was reaching a green verdict it had not earned, which on a pre-deploy gate is
  worse than no gate.

  **A TEST could not close it either, and that is the part worth remembering.**
  The first version of #1800 asserted the same property from a test that
  deployed across a matrix of chain ids. Review found the matrix incomplete
  twice running — first that it covered only chain 31337, then that it listed a
  retired chain while omitting an active one and never exercised the production
  admin≠deployer topology. Both were correct, and both were the same seam: a
  write can be guarded on chain id, on admin≠deployer, on the treasury, on
  `block.number`, on any env var, so a matrix only ever covers what somebody
  enumerated. Inside the deploy there is no matrix to be incomplete, because the
  conditions under test ARE the conditions in effect.

  Two properties of that guard are load-bearing and easy to undo by accident.
  It **snapshots the artifact before the writes and restores it before
  reverting** — filesystem cheatcode effects survive a revert, and a
  `--broadcast` run executes the whole body in its pre-send simulation, so
  failing after mutating the canonical file would leave the inventory's source
  of truth describing a Diamond that was never deployed. And its **call site is
  covered by a probe**, because deleting the call left the entire deploy-artifact
  suite green: every test there reads the artifact independently and asserts the
  same property, so nothing depended on the deploy doing it.

  The refresh-key-identity check (`RefreshScriptFacetParityTest` documents it as
  out of its own scope) is still outstanding.

  Note also that this class of omission is an inconvenience rather than a lost
  address — the implementation stays recoverable on-chain via
  `DiamondLoupeFacet.facetAddress(bytes4)` / `facetAddresses()` from any known
  selector, and from broadcast logs.

**When you add a function to a facet**: add its selector to the matching
`_get<Facet>Selectors()` in `DeployDiamond.s.sol` (and `HelperTest.sol`) —
`SelectorCoverageTest` fails otherwise.

**When that function is one anyone may call** (state-changing, no caller
gate), it also needs a row in `contracts/permissionless-steps.json` (#2984):
the keeper pass and flag that back it, or why none is owed, or a recorded gap
with its issue. `check-permissionless-steps.mjs` (predeploy step 1e) reads the
caller gates from the AST and refuses an open function with no row. The same
holds for a standalone contract in `diamond-facets.json`'s `standalone` list.
A keeper PR that adds or retires a pass updates the rows it backs; the
keeper's typecheck runs the ledger's keeper half.

There is a **third** registration site, and only for some facets, which is why
it is easy to miss: `contracts/script/lib/FacetSelectors.sol` carries the FULL
external surface of the facets the curated redeploy scripts cut — the library's
getters are the list, so read them there rather than trusting a copy here.
Adding an external function to any of those facets means adding
its selector there too. `RedeploySelectorParityTest` pins each list to the
compiled ABI's `methodIdentifiers` **exactly** — same size, nothing missing,
nothing extra — so the omission fails the deploy-sanity suite rather than
passing silently. Facets outside that set need nothing here.

**Deleting or renaming a function needs more than deleting the line.** Dropping
a selector from the library turns the parity test green and simultaneously makes
the curated script blind to that selector — so its OLD route stays live on the
stale implementation, which is the split Diamond again by the opposite door. A
retired selector needs an explicit `FacetCutAction.Remove` leg, the way
`RedeployFacets` handles the retired `uint8` keeper signatures via
`_legacyProfileRemovedSelectors()`. The library update is necessary and not
sufficient.

**The all-facets refresh is the exception, and does not need that leg**
(#2313). `RefreshAllFacetsInPlace` derives what to remove from the loupe: after
its cuts and migrations it removes every routed selector outside the deploy's
selector set (`_sweepStaleRoutes`), before the reward-custody cutover stamp
records the routing. It used to remove retirements from hand-kept lists, one
block per incident, and Base Sepolia carried eleven unlisted ones — older
accept entry points and reward ingress hooks — through a complete refresh.
Two consequences follow:
- A retired signature needs no Remove block in that script. Add one only when
  a migration reads the still-routed selector as its completion marker.
  (M1's tariff reset was the last such case; #3272 part 2 deleted it, since
  the refresh refuses every Diamond that predates the price guard and none
  of those still routes M1's selector.)
- `items[]` being complete is now load-bearing in BOTH directions. A facet
  missing from it would have its live selectors classified stale and removed,
  not merely left on old bytecode. `RefreshScriptFacetParityTest`'s
  selector-set equality is what holds it, so treat a red parity test as a
  deploy blocker.

The CURATED scripts above cut subsets by design and cannot use the same rule,
so they keep their explicit legs.

**`RiskPreviewFacet` has a FOURTH copy of its surface**, and it is a shell
array: `contracts/script/rehearse-partial-refresh.sh` hard-codes
`RISK_PREVIEW_SELECTORS` (and, since #3843, `SALE_ADMISSION_SELECTORS` and
`INTENT_PREVIEW_SELECTORS` for the sale reads and the standing-intent preview
split off it), and `assert_risk_preview_routed` iterates only those arrays. Its own comment claims it is "the same set the refresh scripts cut",
which is true only for as long as somebody keeps it so. Add the new selector
there too, or the rehearsal reports that *all* selectors share one host while
never having looked at the one you just added — a passing check that has stopped
checking the thing you changed.

(One exception, and it is in the test rather than the rule: `vaipakamNFT` is
pinned to the facet's ROUTED surface, which is its compiled ABI minus
`supportsInterface(bytes4)` — that selector is compiled into the facet but cut
to `DiamondLoupeFacet` instead.)

Why the list exists at all (findings #778 / #779): a `Replace` diamondCut must
carry a facet's WHOLE routed surface, because an ALREADY-ROUTED selector left
out of the cut stays pointed at the OLD implementation — a split Diamond running
two versions of one facet. The curated scripts used to hand-list partial subsets
and drift.

**A newly ADDED function fails differently, and the distinction matters when you
are reading a revert.** Its selector was never routed, so omitting it cannot
strand it on old bytecode; it stays unrouted and calls revert
`FunctionDoesNotExist` through the Diamond fallback. It also cannot go in a
`Replace` at all — `Replace` requires an existing route — which is why the
production scripts partition each list by live routing and put unrouted
selectors in an `Add` cut. Reserve "split Diamond" for the stale-selector case;
the new-function case is a hard revert, not a silent divergence.

**Which script reads which list is uneven, and worth knowing before trusting a
green parity test.** `RedeployFacets.s.sol` reads most of them;
`UpgradeOracleFacet.s.sol` reads `oracle`. But `offerPreview` has **no script
consumer at all** — it is read only by tests — and `ReplaceStaleFacets.s.sol`
does not import this library at all. Its Oracle, VaultFactory, RiskPreview,
SaleAdmission and OfferPreview cuts use `_getOracleSelectors()`,
`_getVaultFactorySelectors()`, `_getRiskPreviewFacetSelectors()`,
`_getSaleAdmissionSelectors()` and `_getOfferPreviewSelectors()` inherited
from `DeployDiamond`, while their parity cases check the separate
`FacetSelectors` getters.

So for those five facets, updating `FacetSelectors` satisfies the parity test
while the `ReplaceStaleFacets` cut is still driven by `DeployDiamond`'s own
lists. **Update both, and do not read a green parity test as proof that a
`ReplaceStaleFacets` cut is complete.** `grep` for the getter to see who
actually consumes it rather than assuming the library is the single source
everywhere — it is for some of these facets and not for all.

The deploy-*integration* test that Issue #72 asked for **already exists** and
runs in the deploy-sanity suite:
`contracts/test/deploy/DeployDiamondIntegrationTest.t.sol` invokes the real
`DeployDiamond.runWith(...)` and loupe-asserts the built Diamond, including
per-selector ownership. This note previously said it was "tracked as Issue #72",
which presented a shipped CI guard as a coverage gap and pointed contributors at
duplicate work.

## Storage-layout guard (#1274 / #2092)

Every layout that survives an in-place upgrade — the Diamond's namespaced
storage structs, the 13 UUPS implementations and the OpenZeppelin namespaces
they use — is listed in `contracts/storage-layout/roots.json` and recorded,
from the compiler's own `storageLayout`, in
`contracts/storage-layout/layout.golden.json`. Everything the guard checks
about the SOURCE (storage pointers, position constants, enum members, value
types, which contracts are UUPS) it reads from the compiler's AST, never
from the text. It builds its own artifacts (src/ under the `quick` profile,
both outputs requested on the command line, into `out-storage-layout/`), so
its inputs are current by construction and foundry.toml carries neither
output: setting `ast = true` there changes CI's forge cache key and put the
whole cold deploy-sanity compile in the job (#2600, which lost its runner
twice). It still refuses any artifact not compiled from the files as they are
on disk.
`predeploy-check.sh` step 1b refuses a tree whose golden file is stale or
whose roots are incomplete; CI also compares it against the base commit's
golden file and refuses any change that removes a line (a field moved,
removed, retyped, renamed or inserted mid-layout, an enum reordered, a stride
or a namespace position changed). The rule and its reasons are in
[`docs/DesignsAndPlans/StorageLayoutGuardDesign.md`](docs/DesignsAndPlans/StorageLayoutGuardDesign.md).

**When you change storage**:

```bash
node contracts/script/storage-layout-guard.mjs write   # builds src/, then writes; commit the golden file with the change
```

- **New field → append it at the TAIL of its struct.** An inline struct in
  the middle of `Storage` (e.g. `protocolCfg`) cannot grow in place; put the
  new field at the tail of `Storage` instead. A mapping value struct may grow.
- **Rename → declare it** in `contracts/storage-layout/renames.json`, anchored
  on the field's old line. A rename is permanent and honoured everywhere. A
  field given a new MEANING is a break, never a rename.
- **Deliberate break → acknowledge it** in
  `contracts/storage-layout/breaks.ack.json` against the base file's sha256
  (the guard prints it). That records that no chain may be upgraded in place
  across the change; such a chain gets a fresh deploy. Never add an
  acknowledgement to get a red check green, and list exactly the lines the
  change removes (a line still present is refused). Only the merge check reads
  acknowledgements (CI sets `STORAGE_LAYOUT_HONOUR_ACKS=1`, which passes
  `--honour-acks`); never set it for a comparison against a deployed chain.
- **New namespaced struct or UUPS contract → add a root** (and, for a
  namespace, a probe in `src/storage-layout/StorageLayoutProbes.sol`). The
  guard refuses the tree until you do. Every view of one namespace must be
  the probed struct; a `.slot :=` file that defines no namespace (a generic
  accessor taking the slot as a parameter) is listed under
  `pointerExemptions` with its reason; that passes only its pointers whose
  slot is a parameter, never another pointer in the same file.
- **Facets declare no state variables.** The guard refuses one that does.

**Each chain carries its own record** (#2092 item 1):
`contracts/deployments/<slug>/storage-layout.json`, the golden ledger as it
stood when code last reached that chain, plus `storage-layout.anchor.json`,
which binds it to every code location the record governs: the Diamond, its
diamondCut facet and the rest of the facet list, the
vault and adapter templates, and every UUPS proxy the chain reaches (found from
`addresses.json` and the Diamond's satellites, never listed by hand), and the
runtime code hash at each of them, since an address alone does not identify
the code there. Commit the
two together; a refresh from a checkout whose pair is out of date is refused.
`DeployDiamond` writes them, `DeployVPFIToken` and `DeployCrosschain` check and
rewrite them (the proxies they add are governed code), and
every in-place script (`RefreshAllFacetsInPlace`, `RefreshChangedFacetsInPlace`,
`RedeployFacets`, `ReplaceStaleFacets`, `UpgradeOracleFacet`,
`MigrateRiskTermsCommitReveal`, `UpgradeVaultImplementation`) runs
`check --base <record>` before its first transaction, refuses on failure, on a
missing record or on an anchor the live chain no longer matches, and rewrites
the pair afterwards. They call the guard
through `vm.tryFfi`, so **run them with `--ffi`** (the wrappers do); a run
without it is refused before anything is sent. The calls sit in each script's
`runWith` body so `--sig` cannot skip them; the library skips itself under
`forge test` and for a redirected artifact root. **Never `forge script
--resume` one of these scripts**: resume sends the saved plan without running
the script, so neither check runs. After one stops part-way, confirm from its
broadcast journal that the chain runs only that partial change, re-anchor with
`AnchorStorageLayoutRecord.s.sol` from the same commit, and run it again. Do
not enable ffi or a `storage-layout/` read in `foundry.toml` (#2603). A new script that changes
deployed code in place opens with `InPlaceChange.requireLocal` and calls `StorageLayoutRecord.requireAppendOnly` and
`record` the same way.

## Conventions

- Interest rates and fees use **basis points** (BPS, 1/10000)
- Health factor and numeraire (USD) values are scaled to **1e18**, through
  the one rule in `LibNumeraireValue` (#2419): debt legs round up,
  collateral legs and threshold comparisons round down
- Facets use `ReentrancyGuard` and `Pausable` from OpenZeppelin
- Token operations use `SafeERC20`
- Custom errors (not require strings) for gas efficiency
- Events use indexed parameters for filtering

## Keeper-bot ABI sync (Phase 9.A)

The public reference keeper bot lives in a sibling repo
(`vaipakam-keeper-bot`). It reads a narrow Diamond surface — the
facets listed in `FACETS=(...)` in `contracts/script/exportAbis.sh`,
each commented with the selectors the bot uses — via per-facet ABI
JSONs checked into `keeper-bot/src/abis/`. Since keeper-bot#14 it
also compiles against **typed** copies of those JSONs,
`src/abis/typed/*.ts`, generated by the bot's own
`scripts/gen-typed-abis.mjs`.

**When you change ANY of those selectors** (rename, add/remove
parameters, change return shape), run — from a **clean** checkout
of the monorepo commit being synced:

```bash
cd contracts && forge build --skip test && cd ..   # build before inspecting
KEEPER_BOT_DIR=../vaipakam-keeper-bot \
  bash contracts/script/exportAbis.sh
```

The script writes the regenerated JSONs into the keeper-bot
checkout, then runs the bot's typed-ABI generator (it skips that
step with a printed note on a bot checkout that predates #14). Then
`cd` to that repo, review `git diff src/abis/` (JSON and typed
modules), run `npm run typecheck`, and commit `src/abis` there with
a message like `"Sync ABIs with vaipakam@<commit-hash>"`. The
bot's CI runs `npm run check:abis`, which fails a sync whose typed
modules were not regenerated.

**The bot's revert names come from the whole Diamond, not from its
facets.** The export also writes `src/abis/DiamondErrors.json`, every
error in the combined Diamond ABI (`packages/contracts/src/diamondAbi.json`),
and the bot's generator appends that set to each facet ABI. A cross-facet
call passes the callee's revert straight through, so the errors the exported
facets happen to declare are not enough. When #3387 moved
`previewForcedSale` off ForcedSaleFacet, that union lost
`ForcedSaleQuoteOutOfRange` and the swap failures. The export also removes a
facet JSON (and its typed module) that `FACETS` no longer names, so a moved
facet never leaves the bot compiling against a stale copy.

**A failed bot typecheck after a sync is a real break, not noise.**
Every Diamond call in the bot is typed by its facet's ABI, so the
typecheck fails exactly where the bot calls a function whose name,
arguments or result changed (#12 was such a break, caught only by
review before #14). Fix the bot's call in the same sync.

**Why the checkout must be clean.** The script writes
`src/abis/_source.json` with the upstream commit hash so a bot
release can be correlated with a contracts state. If the tree had
uncommitted edits (or HEAD moved during the run), the stamp reads
`(dirty)` and the export cannot be reproduced from that commit; the
script warns when this happens. Re-run from a clean checkout before
committing (keeper-bot#12 r1).

**How the pre-deploy gate reports this repo (#1564).** `predeploy-check.sh`
step 4 compares the bot's committed ABIs with the compiled ones and splits
the difference (`contracts/script/lib/abi-drift.sh`): a changed function
(selector, arguments, result, mutability) is a ⚠ warning, because the bot's
calls may no longer match; a changed error or event list alone is a · note,
because only revert and event decoding degrade. Every facet carries the whole
shared error list, so that note appears after most contract PRs; it still
means "sync before the next bot release", it just no longer hides the
warning that means "the bot's calls are wrong".

Skipping this sync ships a public bot whose ABI doesn't match
deployed reality — the bot will revert in production with
opaque "function selector not found" failures. Treat this sync
the same way you'd treat a frontend ABI bump: part of the same
PR as the contract change.

## Frontend ABI sync

The frontend imports per-facet ABI JSONs from
`packages/contracts/src/abis/`. Unlike the keeper-bot, the frontend
imports the **full** Diamond surface — every facet the Diamond has,
internal ones included (#2394; see the `FACETS=(...)` list in
`contracts/script/exportFrontendAbis.sh`), so essentially every facet
edit needs a re-export.

**When you change ANY facet selector** (rename, add/remove
parameters, change struct shape, etc.), run:

```bash
bash contracts/script/exportFrontendAbis.sh   # runs its own --skip test build
```

The script regenerates every JSON via `forge inspect <Facet> abi
--json`, writes `_source.json` with the facet list it exported (no
commit or timestamp since #2343: git records the commit that changed the
bundle), and prints the typecheck command. Run that next:

```bash
cd frontend && node_modules/.bin/tsc -b --noEmit
```

Review the diff (`git diff packages/contracts/src/abis/`) and
commit alongside the contract change with a message like
`"Sync frontend ABIs with contracts@<hash>"`.

**Why this matters — failure mode is non-obvious**: if the
deployed contract drops a struct field but the frontend ABI keeps
it, the encoded calldata is one word too long. Base-Sepolia public
RPCs (publicnode, sepolia.base.org) wrap the resulting revert
during `eth_estimateGas` as the generic `"exceeds max transaction
gas limit"` — there's no hint that the real cause is an ABI
mismatch. Phase 6 hit exactly this when `keeperAccessEnabled` was
removed from `CreateOfferParams` server-side but stayed in the
frontend's `OfferFacet.json`. The sync script exists so the next
person doesn't lose an hour to that.

**Adding a new facet to the frontend**: append the contract name
to the `FACETS=(...)` array in
`contracts/script/exportFrontendAbis.sh` AND wire it into the
re-export barrel `packages/contracts/src/abis/index.ts` (the
script does NOT touch the barrel) AND name it in
`packages/contracts/scripts/diamond-facets.json` — under `facets` if
it is cut into the Diamond, `standalone` otherwise. (`proxy` is a third
class with one member, `VaipakamDiamond` itself — see below.)

**A facet's file holds its own functions only** (#4443). The export splits
every facet's errors and events out into `src/abis/_shared.json`, written
once, and the package composes `XFacetABI` as the facet's own entries
followed by that list, one generated module per facet in
`src/abis/facet/<Facet>.ts` (`build-diamond-abi.mjs --facet-modules`, which
the export runs). So a script reading a facet's JSON directly sees no errors
or events: read it with `readComposedAbi`, or import `XFacetABI`. A new facet
still needs its line in the barrel. Standalone contracts and the proxy keep
their whole ABI. Predeploy step 4 checks the split both ways.

**The combined Diamond ABI is a generated file** (UX3-008).
`DIAMOND_ABI` / `DIAMOND_ABI_VIEM` read `packages/contracts/src/diamondAbi.json`,
which `exportFrontendAbis.sh` rebuilds after every export from the
`facets` list, with exact duplicate entries removed. It is no longer a
spread of every facet in the barrel: each facet repeats the shared errors
and events, and the spread shipped 2.8 MB to every connected session where
the union is 0.65 MB. `pnpm --filter @vaipakam/contracts test` fails when
the union is stale, when an ABI file is in neither list, or when the union
lost any facet entry — so a facet added to `FACETS` but not to the
manifest fails CI instead of silently missing from the Diamond ABI. The
export applies the same check itself: it builds the union from its STAGED
facets before publishing anything, so a manifest omission stops the export
with nothing written, and the facets, union and `_source.json` land
together. Do not
hand-edit `diamondAbi.json`; run
`node packages/contracts/scripts/build-diamond-abi.mjs`.

**The union also carries the Diamond PROXY's own errors and events**
(#2399). `VaipakamDiamond` is not a facet, but its fallback reverts
`FunctionDoesNotExist()` for a selector no facet hosts — the revert a stale
ABI or a partial refresh produces. The manifest lists it under `proxy`, and
the generator takes only its errors and events (not its constructor,
`fallback` or `receive`). `ExportedFacetParityTest` pins that entry to the
compiled contract's name, and the package test fails if any error or event
it declares is missing from the union.

**Consequence for error detection: viem now DECODES that revert.** The
decoded message reads `FunctionDoesNotExist()` and does not contain the
selector `0xa9ad62f8`, so a matcher that looks for the selector in message
TEXT stops recognising it. Detect it from the error's structure instead —
the connected app's `isFunctionDoesNotExistRevert` reads the revert data viem
keeps on `ContractFunctionRevertedError.raw`, decoded or not — and treat any
text match as a fallback for non-viem errors only.

## Error catalogue (#3916)

Every error the shipped contracts can raise has one row in
`packages/contracts/src/errorCatalogue.json` (name, selector, values, and
where written, the plain message, who can act on it and whether it is
internal), read through `@vaipakam/contracts/error-catalogue`. The shared
decoder (`packages/lib/src/decodeContractError.ts`) reads it; there is no
hand-kept selector or message table any more. Which entry functions can raise
each error is `packages/contracts/src/errorRaisers.json`, derived from the
compiler's AST by `contracts/script/error-raisers.mjs` (internal calls,
self-calls through the Diamond, and calls to the platform's own contracts;
presence, not path feasibility).

- **Add or change an error** → the ABI export rebuilds both files. Write its
  meaning in `packages/contracts/errors/meanings.json` (keyed by name, or by
  full signature when the name has several). The export, the package test
  and the pre-deploy gate (step 1f, raisers) refuse a stale catalogue, a
  meaning for an error that no longer exists, and a rise in the count of
  errors without a meaning (`maxErrorsWithoutEntry`, which may only fall).
- **Internal** (`"internal": true`) means "should be impossible": the apps
  show the platform-fault copy, never the error as something the user did.
- **App copy is keyed** by the error name, or by its full signature when two
  errors share a name, so a translation never crosses meanings.

**Explaining a transaction** (#3917): `EXPLAIN_RPC_URL=<node> pnpm --filter
@vaipakam/lib explain-tx --chain <id> --tx <hash>` (or an unsent attempt:
`--from --to --data --block [--value]`; `--json <path>` writes the data). It
prints each function entered by depth with its arguments, the events (marking
those a failed call undid), where it stopped with the catalogue's meaning, and
the gas per step. The trace is the node's own, else a local anvil copy rebuilt
from the parent block with the block's earlier transactions applied, compared
with the receipt; a mismatch is headed "approximate replay". The code that ran
is read from the trace's delegate-call addresses, never from a route lookup.
The explainer itself is the pure `@vaipakam/lib/txExplainer`; the endpoint is
read from the environment and never printed.

## Worker ABI consumption (Stage 3 split)

The Stage 3 source-tree refactor (see
`docs/DesignsAndPlans/Stage3WorkerSplitPlan.md`) split the historical
`ops/hf-watcher` monolith into three focused Cloudflare Workers under
`apps/{keeper,indexer,agent}`. All three Workers read per-facet ABIs
directly from `@vaipakam/contracts/abis` — the same single-source-of-
truth bundle the frontend reads. There is no Worker-specific ABI
export step any more; the historical
`contracts/script/exportWatcherAbis.sh` was deleted alongside
`ops/hf-watcher` itself.

When you add a new facet that any of the Workers needs to read:

1. Add the facet to the `FACETS=(...)` array in
   `contracts/script/exportFrontendAbis.sh`.
2. Wire it into the re-export barrel
   `packages/contracts/src/abis/index.ts`, and name it in
   `packages/contracts/scripts/diamond-facets.json` (see "Frontend ABI
   sync" above — the combined Diamond ABI is built from that list).
3. Import it in the Worker that needs it (e.g.
   `apps/indexer/src/diamondAbi.ts` for indexer-side reads).

The Workers all use the same `@vaipakam/contracts/abis` import
shape, so a single `pnpm --filter @vaipakam/{keeper,indexer,agent}
exec tsc -p . --noEmit` cycle catches any mismatch.

The historical "Watcher offer-decode drift" incident
([ReleaseNotes-2026-05-05.md](docs/ReleaseNotes/ReleaseNotes-2026-05-05.md))
where hand-typed `as const` tuples silently shifted field
positions can't recur — the Solidity compiler is the single source
of truth for every Worker's read-decode shape, and event routing
uses topic-hash matching (positional decode is never used for
events).

**Indexer event-coverage guardrail.** `apps/indexer`'s `EVENT_ABI` is
DERIVED from the compiled `DIAMOND_ABI_VIEM` (never hand-typed) so the
decode surface can't drift. On top of that,
`apps/indexer/scripts/check-event-coverage.mjs` (wired into
`pnpm --filter @vaipakam/indexer typecheck` and exposed as
`pnpm --filter @vaipakam/indexer check-event-coverage`) fails CI if any
contract event tagged `@custom:event-category state-change/loan-mutation`
or `state-change/offer-mutation` lacks a `log.eventName === '...'`
handler in `chainIndexer.ts` AND isn't in the script's
`DELIBERATELY_NOT_HANDLED` allowlist (each entry carries a one-line
reason). So when you add a new loan/offer state-change event to the
contracts, you must either handle it in the indexer or consciously
allowlist it — the May-2026 "every loan stuck active" bug (the indexer
missing the preclose/offset/refinance terminal events, plus drifted
arg counts on `LoanRepaid`/`LoanDefaulted`) can't recur silently.

## Cloudflare D1 schema discipline

The three plain Workers (`apps/indexer`, `apps/keeper`, `apps/agent`)
all bind to **one shared D1 database** — `vaipakam-warm`
(database_id `e5e927cf-56c3-42c7-9820-179a235cc84f`), the **staging**
database the Cloudflare staging deploy uses (see
[`docs/DesignsAndPlans/CloudflareStagingDeployPlan.md`](docs/DesignsAndPlans/CloudflareStagingDeployPlan.md)
§3 for the staging-vs-primary split). The schema is **owned by
`apps/indexer/migrations/`** — that's the single source of truth for
every table the live db holds. `apps/agent` intentionally has no
`migrations/` directory of its own; it reads and writes a subset of the
shared tables via the same binding (see the per-Worker READMEs for the
exact write/read split).

**`apps/keeper` also owns a PRIVATE database** (#2450) —
`vaipakam-keeper-db` (database_id `f809ca7a-bc4a-4b17-b5bd-f36c3a3e9095`,
binding `KEEPER_DB`, alongside its shared `DB`), with its own
`apps/keeper/migrations/`, for keeper-only operational state: its scan
cursors, completion markers, remit-ack log, HF-band edge state, its own
redeploy epoch and the retired cutover's record. Separate by trust boundary, like
`ops/mesh-watcher` below: the indexer and agent have no binding through
which to write the keeper's completion records. Apply with
`wrangler d1 migrations apply vaipakam-keeper-db --remote` from inside
`apps/keeper/` (or `pnpm --filter @vaipakam/keeper run migrate`). **The
keeper's `deploy` applies these itself** (`apps/keeper/scripts/deploy-keeper.mjs`
— one applier per database: the keeper is the private one's only writer),
verifies them in the database, and then hands the shared schema to
`deploy-shared-d1.mjs verify` exactly as before; keep a keeper migration
additive like any other (the old keeper is still serving when it lands).
The one-time move of the live rows (#2450) ran on 2026-10-18 and is
RETIRED (#2560): shared migration `0064` drops the five old shared copies,
the copy script and its checks are gone, and the deploy and the machine now
check only that the private migrations are applied. The cutover's record
(`keeper_cutover`, `keeper_cutover_row`) stays in the private database as
history; nothing reads it. The one-runner lease is what keeps a second
keeper out. The keeper runs only on the
always-on machine (`docs/ops/KeeperMachine.md`); the Worker's `scheduled`
handler declines every invocation.

**Rule**: a table any other Worker, the app or the nightly backup reads
stays in the SHARED database, and every schema change to it — even for a
table only `keeper` or `agent` writes — lands as a new file under
`apps/indexer/migrations/NNNN_<slug>.sql`. Only state nothing outside the
keeper reads goes in `apps/keeper/migrations/`. Apply the shared schema with
`wrangler d1 migrations apply vaipakam-warm --remote` from inside
`apps/indexer/`. Never `wrangler d1 execute --command "CREATE TABLE..."`
directly on a deployed db: that diverges the migrations record from
the live schema and breaks fresh-environment bootstrap. Five of the
keeper-private tables were first created by shared migrations `0041`,
`0043` and `0044`, which are applied — never edit or renumber them; `0064`
drops those shared copies again (#2560), and that drop-only form is the one
thing `apps/keeper/test/keeperPrivateD1.test.ts` lets a later shared
migration do to a keeper-private table.

**Migrations apply BEFORE code ships, ONE applier, and every migration is
additive** (#2214 / #2409). Only the indexer — the schema's owner — APPLIES
migrations: its `deploy` (`apps/indexer/scripts/deploy-shared-d1.mjs apply`)
applies non-interactively, VERIFIES in the database that every migration in
`packages/lib/src/sharedD1Migrations.json` is recorded, then publishes. The
keeper's and agent's `deploy` (`… verify`) only READ the record once, warn by
name about any migration still pending, and publish anyway (#3115) — three
appliers raced on one merge and left partial releases. They never wait:
Workers Builds runs one build at a time on this account, so a waiting keeper
or agent build held the only slot while the indexer build that would apply
the migrations sat queued behind it, and timed out. The schema gate below,
not the deploy order, is what keeps their scheduled work off an older schema. The
wrapper refuses arguments (dry runs: `pnpm run deploy:dry`, which never
touches the database). **Migrations land while the old Workers are still
serving, so each one must be compatible with the deployed code** — additive
(expand/contract); a dropped/renamed column or a tightened constraint needs a
coordinated two-step release. `apps/indexer/scripts/check-migration-additivity.mjs`
(in the indexer's `typecheck`, #2412) enforces this over both migration
directories, reading the SQL through a lexer: a `DROP TABLE`, `DROP COLUMN`,
`RENAME` or a `NOT NULL` column without a default fails unless the file is
listed in its `CONTRACT_STEPS` as the second step of such a release. Workers Builds also auto-deploys on merge with a
dashboard command the repo cannot pin, so every scheduled runner of the shared
database carries one schema gate (`@vaipakam/lib/d1SchemaGate`, #2410): the
indexer's cron and chain passes, the agent's cron and the keeper machine's
tick decline, by name, until EVERY migration in the build is recorded, and
resume by itself once it is (the keeper Worker's `scheduled` handler declines
every invocation anyway). **A new migration must be listed in
`packages/lib/src/sharedD1Migrations.json`** — `check-schema-gate.mjs` in the
indexer's `typecheck` fails otherwise. The gate covers SCHEDULED work only: every HTTP
handler — reads and the POST writes (signed offers and the chain-event
webhook), and every agent route — must tolerate the previous
schema.

**A fresh Diamond on a chain is a new indexer EPOCH, and the indexer owns
it** (#1566, Codex #2545 r1). `indexer_deployment` records, per chain, the
Diamond and deploy block the indexer has adopted; `src/deploymentEpoch.ts`
compares the bundle's Diamond with that row at the top of every pass and, on
a change, resets the chain's chain-scoped rows — every table carrying
`chain_id`, discovered from the schema, minus the user-owned tables
`src/diamondEpochKeep.json` names — atomically with its own completion mark,
so the cursor reseeds from the new deploy block. The deploy scripts no
longer purge D1 themselves; the record of a retired Diamond IS the
committed `contracts/deployments/archive-manifest.json` (written by every
`--fresh` redeploy BEFORE the artifact moves); the indexer's deploy
(`deploy-shared-d1.mjs apply`) derives the retired Diamonds from the manifest
and the live bundle and SEEDS them between the migration apply and the
publish, so a deploy from a clean checkout seeds what the repository records,
and the indexer's next pass does the rest. The seed statement and the
derivation live in ONE place, `apps/indexer/scripts/lib/retiredDeploymentSeed.mjs`. A record a pass wrote
on its own resets nothing and is marked `adopted_blind`; a later seed may
replace it, never an epoch earned by a reset. `/health/ingest` states the
adopted Diamond per chain (and a chain with a deployment but no cursor).

**`NNNN` must be unique** — enforced by
`apps/indexer/scripts/check-migration-prefixes.mjs` (wired into
`pnpm --filter @vaipakam/indexer typecheck`). D1 keys its applied record
on the FILENAME, so two files sharing a number both apply and nothing
looks wrong; what breaks is REPLAY ORDER on a fresh environment, which
sorts lexicographically by slug and need not match the order production
experienced. One historical collision (`0011`) is grandfathered in the
script with its reasoning — **do not renumber an already-applied
migration**, since that changes its `d1_migrations` key and re-runs it.

`ops/mesh-watcher` uses a **separate** D1 (`vaipakam-mesh-alerts-db`,
schema in `ops/mesh-watcher/migrations/`) for trust-boundary reasons —
its internal ops alerts must not co-locate with user-facing data. Don't
fold those tables into `vaipakam-warm`. (The retired `ops/lz-watcher`
followed the same rule with `vaipakam-lz-alerts-db`; both the Worker and
its source tree were removed in #1440, and the database is an operator
deletion gated on one clean nightly backup.)

## Deployments sync (Stage 3 split — single target)

Every consumer in the monorepo — apps/{defi,www} for the React
surfaces, apps/{keeper,indexer,agent} for the Cloudflare Workers —
imports the consolidated `deployments.json` from
`@vaipakam/contracts/deployments`. One typed lookup
(`getDeployment(chainId)`), one provenance stamp, one source of
truth.

(Pre-Stage-3 the export script also wrote a duplicate copy into
`ops/hf-watcher/src/deployments.json`. After the Stage 3 Worker
split that dual-write target is gone — every Worker reads the
shared `@vaipakam/contracts` bundle directly.)

The merge step folds every per-chain
`contracts/deployments/<chain-slug>/addresses.json` (the canonical
artifact each deploy script writes) into the single object keyed
by `chainId`.

**When to run the sync** — after every contract deploy / redeploy on
any chain, or when a new `contracts/deployments/<slug>/` directory
appears:

```bash
bash contracts/script/exportFrontendDeployments.sh
pnpm --filter @vaipakam/app exec tsc -b --noEmit
pnpm --filter @vaipakam/keeper exec tsc -p . --noEmit
pnpm --filter @vaipakam/indexer exec tsc -p . --noEmit
pnpm --filter @vaipakam/agent exec tsc -p . --noEmit
```

Each typecheck confirms the matching consumer still sees a
well-shaped `Deployment` for every chain it consults.

The typed loader lives in
[`packages/contracts/src/deployments.ts`](packages/contracts/src/deployments.ts).
Review the diff with
`git diff packages/contracts/src/deployments.json` and commit
alongside the contracts change.

**What still lives operator-side** — items that are NOT deployment
artifacts and stay in their respective env / config:

- Frontend `.env.local`: `VITE_RPC_PROXY_ORIGIN` (the read-only RPC
  proxy, `apps/rpc-proxy`, #1724), or, on a testnet build without it,
  per-chain RPC URLs. A `VITE_*` value ships in the bundle, so a
  provider key there is public: a proxied build refuses per-chain URLs
  and a mainnet build refuses to build without the proxy. Then the
  WalletConnect project ID, default chain ID, log-chunk tuning,
  feature flags, push channel address, plus `VITE_INDEXER_ORIGIN`
  - `VITE_AGENT_ORIGIN` (the two Worker URLs the connected app
    reads).
- apps/agent `wrangler.jsonc:vars`: `FRONTEND_ORIGIN`,
  `TG_BOT_USERNAME`, `DIAG_*` knobs.
- apps/agent Cloudflare secrets (set via `wrangler secret put`):
  `RPC_*` URLs (carry API keys), `TG_BOT_TOKEN`,
  `PUSH_CHANNEL_PK`, aggregator API keys, `KEEPER_PRIVATE_KEY`.
- apps/keeper Cloudflare secrets: `KEEPER_PRIVATE_KEY` +
  `KEEPER_ENABLED`, `REWARD_REMIT_ENABLED`, `REWARD_REMIT_ACK_ENABLED`, `REWARD_COMMIT_ENABLED`,
  `REWARD_SANCTIONS_KEEPER_ENABLED`,
  `REWARD_HORIZON_HEARTBEAT_ENABLED`, `REWARD_DAY_CLOSE_ENABLED`,
  `REWARD_CLOSE_OUT_ENABLED`, `REWARD_ZEROED_DAY_ENABLED`, `REWARD_DELIVERY_CONFLICT_ENABLED`, `REWARD_RETURN_TRANSPORT_ENABLED`, `REWARD_REMAINDER_RETURN_ENABLED`, `REWARD_ENTRY_SETTLE_ENABLED`, `PROTOCOL_UPKEEP_ENABLED`, `PREPAY_SALE_SANCTIONS_SYNC_ENABLED`, `TIER_PUSH_RETRY_ENABLED`, `TIER_EXCLUSION_REFRESH_ENABLED`, `REWARD_INDEX_COMPACT_ENABLED`, `SANCTIONS_FLAG_REFRESH_ENABLED`, `PLEDGE_SHORT_ALERT_ENABLED`, `PLEDGE_COUNT_ENABLED`, `CLAIM_RUN_ENABLED`, `PREPAY_AUTO_LIST_ENABLED`, `GRACE_SALE_ENABLED`, `PROTECTED_ACCOUNT_ENABLED`, `PROTECTED_LOCK_ENABLED`, `PROTECTED_ALERTS_ENABLED`, `STANDIN_REFRESH_ENABLED`, `POSITION_UPKEEP_ENABLED`, `EXPIRED_TEARDOWN_ENABLED`, `VAULT_BEACON_UPKEEP_ENABLED`, `PRICE_CHECKPOINT_ENABLED`, `RATE_RECORD_ENABLED`, `RATE_REFERENCE_UPDATE_ENABLED`, `SEQUENCER_RECORD_ENABLED`, `CROSS_CHECK_READING_ENABLED`, `EXIT_RUNNER_ENABLED`, `STANDING_TOPUP_ENABLED`, `STANDING_PAYMENTS_ENABLED`, `FALLBACK_END_ENABLED`, `FALLBACK_FINISH_ENABLED`, `PARKED_RELEASE_ENABLED`, `PRICE_SILENCE_ENABLED`, `PAUSE_RECORD_ENABLED`, `PRICE_DAY_FILL_ENABLED`, `AUTOMATION_NOTICE_ENABLED`, `TERMS_ALERT_ENABLED`, `ASSET_RANKINGS_ENABLED`, `MARKET_DATA_COINGECKO_ENABLED`, `MARKET_DATA_COINPAPRIKA_ENABLED`, `MARKET_DATA_DEFILLAMA_ENABLED` (with their keys `COINGECKO_API_KEY`, `COINPAPRIKA_API_KEY`, `DEFILLAMA_API_KEY`, machine env file only, #4077), `LIQUIDITY_TIER_ENABLED`, `LIQUIDITY_TIER_ALERT_ENABLED`, `KEEPER_FEE_BALANCE_ALERT_ENABLED`, `SANCTIONS_FRESHNESS_ALERT_ENABLED`, `PRICE_CHANGE_DUE_ALERT_ENABLED`, `REWARD_STAGING_UPKEEP_ENABLED`, `REWARD_STAGING_UNWIND_ENABLED`, `GRACE_DEFAULT_ENABLED`, `GRACE_SETTLE_IN_KIND_ENABLED`, `PERIODIC_SETTLE_ENABLED`, `HELD_RECOMMIT_ENABLED`, `BASKET_MATCH_ENABLED`, `BASKET_SERVICING_ENABLED`, `BASKET_SLOT_FILL_ENABLED`, `MATCH_BUNDLE_ENABLED`, `AUTO_EXTEND_ENABLED`, `SENDER_POOL_ENABLED` with `KEEPER_SENDER_KEYS` (the #4783 sender pool: HF liquidations sent from extra wallets funded with gas, one per loan, each receiving the incentive for the loans it sends; machine env file only), `OPS_STATUS_ENABLED` (#4795, read-only: each machine's private status row and the lease holder's ops alerts on a standby or updater) and `STANDBY_READINESS_ENABLED` (#4795, the standby's own readiness check, `--readiness` on its own timer; never claims the lease or signs), `RPC_*`,
  `KEEPER_AGENT_TOKEN` (the agent's keeper routes, with the plain var
  `AGENT_ORIGIN`; the keeper holds no user bot token since #1722),
  `TG_OPS_BOT_TOKEN` + `TG_OPS_CHAT_ID` (operator alerts — see "Two
  Telegram bots" below), `PUSH_CHANNEL_PK`, `ZEROEX_API_KEY`,
  `ONEINCH_API_KEY`. Every arming flag is `secret_text`, not an
  entry in `wrangler.jsonc`'s `vars`. At the 2026-07-30 readback the two
  `REWARD_*` flags then existing were **absent** on the live Worker,
  which left THREE scheduled passes dark — `rewardBudgetRemit` and
  `remitAck` then both gated on `REWARD_REMIT_ENABLED` (`remitAck` has its
  own `REWARD_REMIT_ACK_ENABLED` since #3100), `commitmentReport` on
  `REWARD_COMMIT_ENABLED`; `rewardSanctionsHold` (#2450) gates on
  `REWARD_SANCTIONS_KEEPER_ENABLED`, `rewardHorizonHeartbeat` (#2517) on
  `REWARD_HORIZON_HEARTBEAT_ENABLED` (its #2984 entry close-out step also
  on `REWARD_ENTRY_SETTLE_ENABLED`), `rewardDayClose` (#2612) on
  `REWARD_DAY_CLOSE_ENABLED`, `rewardCloseOut` (#2984) on
  `REWARD_CLOSE_OUT_ENABLED`, `rewardZeroedDay` (#2984) on
  `REWARD_ZEROED_DAY_ENABLED`, `rewardDeliveryConflict` (#2961) on
  `REWARD_DELIVERY_CONFLICT_ENABLED`, `rewardReturnTransport` (#2984) on
  `REWARD_RETURN_TRANSPORT_ENABLED` (its #3360 closed-day remainder return
  step also on `REWARD_REMAINDER_RETURN_ENABLED`), `protocolUpkeep` (#2984) on
  `PROTOCOL_UPKEEP_ENABLED` (its prepay-sale sanctions sync step also on
  `PREPAY_SALE_SANCTIONS_SYNC_ENABLED`, its tier-push retry step on
  `TIER_PUSH_RETRY_ENABLED`, and its #3097 steps on
  `TIER_EXCLUSION_REFRESH_ENABLED`, `REWARD_INDEX_COMPACT_ENABLED` and
  `SANCTIONS_FLAG_REFRESH_ENABLED`, and its #4399 pledge record step's alert
  and count on `PLEDGE_SHORT_ALERT_ENABLED` and `PLEDGE_COUNT_ENABLED`, and its
  #4738 collection run, `runClaim` for a repaid loan's side its holder allowed
  anyone to run, on `CLAIM_RUN_ENABLED`),
  `prepayAutoList` (#2984) on
  `PREPAY_AUTO_LIST_ENABLED`, `graceSale` (#3334, the grace-period sale
  order of ERC-20 collateral, `postGraceSaleByAnyone`) on
  `GRACE_SALE_ENABLED`, `protectedAccount` (#3088) on
  `PROTECTED_ACCOUNT_ENABLED` (its Telegram LOCK step also on
  `PROTECTED_LOCK_ENABLED`, its owner alerts on `PROTECTED_ALERTS_ENABLED`),
  `sanctionsStandInRefresh` (#3113, testnets only) on
  `STANDIN_REFRESH_ENABLED`, `termsAnnouncementAlert` (#3734, read-only:
  tells committed wallets of an announced Terms version) on
  `TERMS_ALERT_ENABLED`, `positionUpkeep` (#3097) on
  `POSITION_UPKEEP_ENABLED`,
  `expiredTeardown` (#3097) on `EXPIRED_TEARDOWN_ENABLED`,
  `vaultBeaconUpkeep` (#3282) on `VAULT_BEACON_UPKEEP_ENABLED`,
  `priceCheckpoint` (#3384, the hourly price checkpoints the #3359
  forced-sale floor reads) on `PRICE_CHECKPOINT_ENABLED` (its #3683 rate
  record step also on `RATE_RECORD_ENABLED`),
  `rateReferenceUpdate` (#3337, `RateReference.update` for each asset whose
  series would pass its interval before the next run) on
  `RATE_REFERENCE_UPDATE_ENABLED`,
  `exitRunner` (#3752, a borrower's exit instruction: `runExit` or
  `runReduce` once `previewExit` says the run is due with no skip) on
  `EXIT_RUNNER_ENABLED`,
  `standingInstructions` (#3681, Borrowing A: a borrower's standing
  instructions over a borrowing, the top-up walk `runCollateralTopUp` on
  `STANDING_TOPUP_ENABLED` and the one payment walk `runPayments` on
  `STANDING_PAYMENTS_ENABLED`, each sent only when the borrowing's own plan
  moves something),
  `fallbackEnd` (#3865, the dated end of a loan left in the fallback state:
  holder notices on `FALLBACK_END_ENABLED`, the permissionless
  `finishFallbackInKind` sends also on `FALLBACK_FINISH_ENABLED`),
  `parkedRelease` (#3396, the permissionless release of each payment a
  token refused, held, seller or treasury, once its simulation succeeds) on
  `PARKED_RELEASE_ENABLED`,
  the pre-grace watcher's "automatic step has not run" notices (#4425,
  read-only: told once when the repayment steps open with a continuation
  pending, and once at the due date with nothing run) on
  `AUTOMATION_NOTICE_ENABLED`,
  `assetRankings` (#3446, off-chain only: the daily market-cap rankings
  the app's asset trust tiers read) on `ASSET_RANKINGS_ENABLED`,
  `liquidityConfidence`'s `holdTier` sends (#4083: the tier is proven on
  chain by `ConfidenceTierFacet`; the keeper's hold can only lower it) on
  `LIQUIDITY_TIER_ENABLED`, and its permissionless `recordReading` /
  `callStep` sends on `CONFIDENCE_READING_ENABLED`, and its read-only ops
  alert (#4075: a confidence cap change on chain, or a hold or release that
  has not landed for longer than the pass needs) on
  `LIQUIDITY_TIER_ALERT_ENABLED`,
  `keeperFeeBalance` (#3365, read-only: an ops alert when the keeper
  wallet cannot pay for its liquidation reserve) on
  `KEEPER_FEE_BALANCE_ALERT_ENABLED`,
  `sanctionsFreshness` (#4319, read-only: an ops alert when a network's own
  sanctions list is built from an OFAC publication more than 9 days old, or
  has left one part applied for more than a day) on
  `SANCTIONS_FRESHNESS_ALERT_ENABLED`,
  `priceChangeDue` (read-only: an ops alert, once a day per change, when a
  change of the price-feed registry or the price guard is due and nobody
  carried it out) on `PRICE_CHANGE_DUE_ALERT_ENABLED`,
  `rewardStagingUpkeep` (#3097) on `REWARD_STAGING_UPKEEP_ENABLED` (its
  unwind step, which releases a stuck staging record's holdings back to
  where they came from, also on `REWARD_STAGING_UNWIND_ENABLED`),
  `graceDefault` (#2483) on
  `GRACE_DEFAULT_ENABLED` (its settlement in kind, a loan no venue would buy, also on
  `GRACE_SETTLE_IN_KIND_ENABLED`), `periodicSettle` on
  `PERIODIC_SETTLE_ENABLED` and the matcher's held-payment re-commit step
  (#3629, `recommitHeldToIntent`) on `HELD_RECOMMIT_ENABLED`, its basket
  match step (#4537 part D, `matchBasketOffers`) on `BASKET_MATCH_ENABLED`, its
  basket slot fill step (#4537 A3d-2, `matchBasketSlot`) on
  `BASKET_SLOT_FILL_ENABLED`, its
  bundled send (#4540, several matches to one `multicall`) on `MATCH_BUNDLE_ENABLED`, and
  `autoLifecycle`, the open loan extension (#3934 K3), on
  `AUTO_EXTEND_ENABLED`, all added after it. The basket form of the
  liquidation, default, interest and exit steps (#4537 D2) needs
  `BASKET_SERVICING_ENABLED` beside each pass's own flag. `rewardDayClose` makes the
  daily `closeDay` / `finalizeDay` / `broadcastGlobal` calls and pays their
  CCIP fees from the keeper key; it ships unset too. `graceDefault` submits
  `triggerDefault` for past-grace loans; it ships unset, so that pass is
  dark until an owner arms it. `periodicSettle` submits
  `settlePeriodicInterest` for periods past grace, quoting exactly the
  collateral `previewForcedSale` sizes; it ships unset too. All are
  provisioned the same way when
  armed. Their `*_LOOKBACK_DAYS` /
  `*_LANE_CAP` knobs are plain vars, not secrets.
- apps/indexer Cloudflare secrets: `RPC_*` only (no signing keys).
- ops/* Cloudflare secrets: use `TG_OPS_BOT_TOKEN` (NOT
  `TG_BOT_TOKEN`) — see "Two Telegram bots" below.

**Dashboard-managed vars survive a deploy — declared, not remembered.**
Every Worker carrying operator-tuned vars (`apps/{agent,keeper,indexer}`,
`ops/mesh-watcher`; `ops/offchain-data-warm` carried one until #1463) sets
`"keep_vars": true` in its own `wrangler.jsonc`. Wrangler otherwise treats the config as the source of truth
and DELETES any var absent from it on deploy — which for the keeper is
`HF_SCALE` / the `LIQ_*` thresholds / `SPLIT_*`, and for the
agent `RECIPIENT_VALIDATING_TOKENS` / `OPENSEA_OFFERS_MAX_PAGES`. It reads the
same field for `deploy` and for `versions upload`, so the declaration covers
every route, and `apps/keeper/test/workerKeepVars.test.ts` pins it.

Do NOT go back to requiring `--keep-vars` per call site: that predicate is
unbounded (package scripts, manifest aliases, Makefile variables, sourced
helpers, shell functions and aliases, matrix expressions, reusable-workflow
inputs, Windows shims, `eval`, marketplace actions), and #1995 spent 242 review
findings demonstrating it. The flag is still correct where it appears.

**The tree-wide scanner that enforced it is RETIRED** —
`apps/keeper/scripts/check-deploy-invocations.mjs` and its fixtures are
deleted, and so is the `keeper deploy guard (--keep-vars, tree-wide)` CI job.
#1995 kept it as defence in depth on top of the declaration; what that bought
was seventeen open issues (#2104, #2106, #2108, #2110, #2112–#2119,
#2121–#2124, #2126), each a different parsing edge of the same unbounded
predicate and five of them false reports on a correct tree, with no issue
naming a real file in this repo.
`apps/keeper/scripts/check-keep-vars.mjs` — structural, unconditional in CI —
is now the whole implemented defence, and it asserts the declaration on
**EVERY wrangler config in the tracked tree**, at any depth and in any
directory, whatever Worker it names and whether or not that Worker has vars
today. `apps/app` and `apps/www` therefore declare it too.

That unconditionality is itself a #1995-pattern fix, and the second one in this
PR. A first attempt scoped the rule — configs whose `name` matched a
var-carrying Worker and which carried a `compatibility_date`, under `apps/` or
`ops/` — and review returned **six P1s in one round**, each a different way a
deploy reaches a protected Worker through an excluded config: `--name`
overrides the stored name, `--compatibility-date` supplies the missing date,
`--env staging` merges an `env.staging.name`, `--config` reaches any path, a
sixth Worker is in no list. Answering those needs wrangler's CLI-and-config
merge semantics — the same unbounded inference, moved from shell text into
JSON. **Do not reintroduce a scoping predicate here.** A config is identified
by wrangler's own filename convention (`wrangler*.json`/`.jsonc`/`.toml`),
which is a test on a string. A named environment is NOT separately
required to declare it — `keep_vars` is top-level-only, wrangler rejects it
inside an `env.<name>` block, and the top-level value is what a `--env` deploy
reads (an intermediate revision required it there and was wrong). A **Pages**
config is exempt, keyed on `pages_build_output_dir`: wrangler refuses
`keep_vars` outright for Pages, so requiring it would leave no version of the
file that satisfies both. A TOML config is refused with an instruction rather
than parsed. Directories are skipped by exact path where the name is ambiguous
(`contracts/lib` is vendored, `packages/lib` is ours) and by basename only for
unambiguously generated ones. A config is ALSO identified by **content** — a
top-level string `compatibility_date`, the field wrangler requires of a Worker
and that no manifest, tsconfig, lockfile or ABI in this tree carries. That
second identification closes the **outside-the-`wrangler*`-convention** gap
(owner decision 2026-09-20): `--config` accepts any path, so a deployable
config checked in as `configs/agent-staging.jsonc` is reachable, and the
retired scanner did cover it. Anything either test finds goes through the one
requirement pass, and the remedy is the same — declare the key. **Do not key
content discovery on `name`, or on `name` + `main`**: that is what reddened the
committed tree on `ops/mesh-watcher/package.json`, and the whole reason this
works is that the discriminator is a field no manifest has.

Two residues are stated in the script's header rather than implied. A config
**generated or rewritten at deploy time** — a genuine reduction against the
scanner, which fell back to judging the command when it could not read the
selected file, and the one gap still open. And a non-conventionally-named
config that is **TOML**, or that also **omits `compatibility_date`** and takes
the date from `--compatibility-date`. The TOML one is a deliberate trade: the
JSON test is a shape test on a parsed object, while TOML would need either the
grammar this check refuses to carry or a raw substring that reports a file
merely mentioning the field in a comment — buying one narrow case with a new
false-report class. **Do not rebuild the command scanner**; if the generated-
config gap has to close, it needs an owner decision first.

**The trade:** a deploy can no longer REMOVE a var. Deleting one is a
deliberate dashboard action.

**Two Telegram bots — by audience, never share tokens**:

- `TG_BOT_TOKEN` — user-facing bot. Held by `apps/agent` ONLY (#1722):
  the link handshake, periodic-interest pre-notify, and every keeper alert
  (HF bands, pre-grace warnings, LOCK answers, protected-vault alerts),
  which the keeper posts to the agent's `/keeper/*` routes as typed data
  with `KEEPER_AGENT_TOKEN` and the agent renders and sends. The
  wallet-to-chat links live in the agent's own Durable Object, which no
  other Worker can bind, so the keeper never sees a chat id.
- `TG_OPS_BOT_TOKEN` — ops-internal bot. Used by `ops/mesh-watcher`
  (VPFI recycling-mesh ledger invariants) + `ops/offchain-data-warm`
  (nightly backup outcomes + weekly healthcheck verdicts) + `apps/keeper`'s
  reward passes (the #2450 sanctions-hold observer's and the #2517 horizon
  heartbeat's operator alerts). Posts to a
  single operator chat (`TG_OPS_CHAT_ID`). The retired `ops/lz-watcher`
  used it too before #1440 removed that Worker and its source.

Splitting bounds the blast radius of a token leak. A user-bot
compromise can't spoof ops alerts (the operator acts on detection
signals from those — backup failure, lane drift); an ops-bot
compromise can't reach the user-alert channels. When adding a new
Worker, pick the matching token based on **who reads the alert**,
not on convenience.

**Omit-keys policy for chain shape variance**: canonical-VPFI chains
(Base / Base Sepolia) carry `vpfiOftAdapter` (the lock/release CCT
TokenPool — legacy "Oft" name, CCIP CCT post-T-068); mirror chains
(Sepolia, Arb Sepolia, etc.) carry `vpfiMirror` (burn/mint). Each
chain's stanza in the consolidated JSON only includes the keys that
apply to it — there are NO `0x0000…0000` sentinels for "doesn't apply
on this chain". Mixing zero-address sentinels into address slots is a
real DeFi bug class (`address(0)` already means real things in
Solidity: the ETH sentinel, default-treasury, burn). The TS
`Deployment` type marks non-universal fields as optional and consumers
narrow on the `isCanonicalVPFI` / `isCanonicalReward` booleans before
reading scoped fields. (The former `vpfiBuyReceiver` / `vpfiBuyAdapter`
keys and the `vpfiBuyPaymentToken` native-gas `0x0000…0000` sentinel
were **removed** with the #687-A fixed-rate-buy excision — they no
longer appear in any chain stanza; see the "VpfiBuyAdapter — REMOVED"
note below.)

## Cross-Chain Security Policy (CCIP)

Vaipakam's cross-chain layer runs on **Chainlink CCIP** — T-068 migrated
it off LayerZero. CCIP's security is operated by Chainlink (a committing
DON, an executing DON, and an independent **Risk Management Network** with
a separate codebase + operators that re-verifies every message) and is
uniform for every integrator. There is **no DVN fleet to select or
configure** and no insecure default — the LayerZero "1-required /
0-optional DVN" footgun (the shape the April 2026 ~$292M Kelp bridge
exploit rode) does not exist here.

The cross-chain code lives in `contracts/src/crosschain/`:
- `ICrossChainMessenger` — the provider-agnostic port; domain contracts
  depend only on this, never on a CCIP library.
- `CcipMessenger` — the single CCIP-aware adapter.
- `VPFIMirrorToken` + the stock CCIP `LockReleaseTokenPool` /
  `BurnMintTokenPool` — VPFI as a Cross-Chain Token (CCT).
- `VaipakamRewardMessenger` — cross-chain reward accounting.
- `RewardRemittanceReceiver` / `BuybackRemittanceReceiver` — the
  reward-budget and buyback remittance receive paths (the two
  cross-chain receivers that actually ship in `crosschain/`).

  > The `VpfiBuyAdapter` / `VpfiBuyReceiver` fixed-rate cross-chain buy
  > flow was **removed** in the #687-A legal-surface excision — it is no
  > longer in the tree. There is no protocol VPFI purchase surface. See
  > [`docs/DesignsAndPlans/VPFISecuritiesFeatureExcision.md`](docs/DesignsAndPlans/VPFISecuritiesFeatureExcision.md)
  > and TokenomicsTechSpec §8.

**Mainnet-deploy gates** — before routing real value:

1. CCIP lanes enabled and each `CcipMessenger`'s registry configured —
   chainId↔CCIP-selector, remote messengers, channel peers.
2. Per-lane CCIP **rate limits** set on every VPFI TokenPool via
   `VpfiPoolRateGovernor` (the bounds-checked `rateLimitAdmin`). Starting
   values: capacity 50,000 VPFI, refill ≈5.8 VPFI/s. The governor refuses
   to disable a lane's limit and range-bounds every value (ET-008).
3. The CCT admin (CCIP `TokenAdminRegistry`) and every cross-chain
   contract's owner = the admin multisig → governance timelock.

**Pause lever**: every cross-chain contract carries `GuardianPausable` —
guardian-or-owner `pause()`, owner-only `unpause()`, on both the send and
receive paths. Since #937 the canonical `VPFIToken` does too; its guardian is
wired by `ConfigureCcip._setGuardians` while ADMIN still owns the token, and
the handover gate refuses a canonical chain whose token guardian is not the
Pauser Safe. A paused inbound reverts; CCIP records it as a failed
message, manually re-executable once unpaused, so nothing is lost.

**Chain scope (Phase 1)**: Ethereum, Base, Polygon, Arbitrum, Optimism and
BNB Chain. BNB Chain joined the mainnet set by owner decision on 2026-11-30;
it was testnet tier only before, and the FunctionalSpecs
(`ProjectDetailsREADME.md`, `TokenomicsTechSpec.md` §10) still say so until
the owner's list of specification lines is applied. It adds no contract
code: it is a mirror network for VPFI (Base stays canonical) and a full
lending network, and it has no sequencer, so the sequencer rules do not
apply there. Its launch rows are #4116. zk-rollup chains and Solana are out
of scope.

Full detail in
[`docs/DesignsAndPlans/LayerZeroToChainlinkCcipMigration.md`](docs/DesignsAndPlans/LayerZeroToChainlinkCcipMigration.md).

## VpfiBuyAdapter — REMOVED (#687-A legal-surface excision)

The cross-chain fixed-rate VPFI buy flow (`VpfiBuyAdapter` /
`VpfiBuyReceiver`, the per-chain native-gas-vs-WETH payment-token modes,
the `_assertPaymentTokenSane` deploy-time enforcement, and the
`*_VPFI_BUY_PAYMENT_TOKEN` operator config) was **removed** in the #687-A
legal-surface excision and is no longer in the tree. There is no protocol
VPFI purchase surface. Do not reason about a "fixed-rate buy" — that is
exactly the securities-shaped surface the excision removed for legal
reasons.

- Design record: [`docs/DesignsAndPlans/VPFISecuritiesFeatureExcision.md`](docs/DesignsAndPlans/VPFISecuritiesFeatureExcision.md)
- Spec: `docs/FunctionalSpecs/TokenomicsTechSpec.md` §8 (supersede banner)
- What remains cross-chain: the CCIP messenger, the VPFI CCT mirror token
  + `LockReleaseTokenPool`/`BurnMintTokenPool`, `VaipakamRewardMessenger`,
  and the `RewardRemittanceReceiver` / `BuybackRemittanceReceiver`
  remittance receivers (see the Cross-Chain Security Policy section above).

## VPFI Fee Discounts — Time-Weighted Tier (Phase 5)

> **Borrower LIF — the current rule, and the only one.** The borrower
> Loan Initiation Fee (0.2% of ERC-20 principal, #1352) is charged in the
> **lending asset** at acceptance. The borrower's hold-tier discount reduces
> that fee directly at acceptance (HoldOnly), with the tier pinned then.
> Where the per-party Full tariff is enabled, the party's `C*` is charged
> in VPFI into Diamond custody and credited to `RecycleSource.FullTariff`.
> **The VPFI peg-custody borrower path is REMOVED (#1980)** — no up-front
> VPFI collection, no `vpfiHeld` custody for the life of the loan, no
> rebate at settlement, no VPFI rebate in `claimAsBorrower`, and nothing
> VPFI-related forfeited on default or liquidation. No loan could reach it
> after #1352, the platform is pre-live and every chain is deployed fresh,
> so no loan was ever grandfathered onto it. `tryApplyBorrowerLif`,
> `settleBorrowerLifProper`, `forfeitBorrowerLif`,
> `creditBorrowerLifRebateToVault`, `borrowerHoldTierDiscountBps`, the
> `getBorrowerLifRebate` view, the `BorrowerLifRebateClaimed` /
> `VPFIDiscountApplied` events, the position summary's `vpfiHeld` /
> `vpfiRebatePending` fields and the close-out freeze's LIF-rebate claim
> lane are gone. The `borrowerLifRebate` mapping keeps its storage slot
> under a retired name, and the `RecycleSource` members `BorrowerLifForfeit`
> / `BorrowerLifTreasuryShare` stay in the append-only enum with nothing
> producing them. **Do not rebuild the path, and do not reuse that slot or
> those enum members for anything else.** The LENDER half (yield-fee
> discount) is unaffected and current.

Both sides of the VPFI fee discount (lender yield-fee + borrower Loan
Initiation Fee) are **not** a point-in-time tier lookup — but the
time-weighting is in the **TIER**, not in a per-loan average.
**There is no averaging over a loan's own window; T-087 Sub 1.B
removed it** (#1981, owner decision 2026-08-31: the code is the
intended behaviour, the docs were stale). The lender discount reduces
the yield-fee treasury haircut at settlement; the borrower discount
reduces the lending-asset LIF at acceptance (see the borrower banner
above). There is no borrower rebate.

**What actually resolves a discount —
`VPFIDiscountAccumulatorFacet.effectiveTierAndBps`**, three gates, all
of which must pass:

1. **Minimum staked duration.** Zero tier until the CURRENT stake has
   been held `cfgTwaMinStakedDaysEffective()` days (`setTwaMinStakedDays`,
   bounded **2–14**, default **3**). `_maintainStakerLifecycle` stamps
   `currentStakeStartSec` only on a **zero→positive** transition and
   clears it only on **positive→zero**, so this is CONTINUOUS NON-ZERO
   TENURE — a top-up by an existing holder does not restart the clock,
   and therefore this gate does NOT block a top-up before settlement.
   Step 3 is what does. Do not describe this gate as tenure of the
   current *balance* (#1981 r1 P2).
2. **Recency-weighted TWA** (`_computeTwa` over `s.dayBalances.dayClose`)
   → `rawTier`. The window is `cfgTwaWindowDaysEffective()`
   (`setTwaWindowDays`, bounded **14–30**, default **30** — the upper
   bound IS the ring buffer's 30 slots), and the last
   `cfgTwaRecentDaysEffective()` days (default 7) carry
   `cfgTwaRecentWeightEffective()`× weight (default 3, bounded 1–10).
   **The scan floor is raised to `currentStakeStartDayId`**, so
   pre-stake days never dilute a new staker's average.
3. **Min-tier-over-history clamp** (`_computeRingBufferMinTier`, over
   each day's `dayMin`, so a same-day dip counts) →
   `effTier = min(rawTier, minOverHistory)`. Note it uses a DIFFERENT
   knob and the OPPOSITE floor rule from step 2: the window is
   `minDays`, but it is WIDENED down to `currentStakeStartDayId` when
   the stake is older, then floored at `today - 29`. So in practice it
   scans the whole life of the current stake, capped at 30 days.

**Three things not to write about this**, each learned by writing them
and being caught (#1981 rounds 1–4):

1. **Not "30 days" as a fixed figure.** It is the DEFAULT and the CAP of
   step 2's window, not the rule; step 3's is a different knob again.
   The first pass said it flatly across twenty locale files.
2. **Not "your current balance"** for either the gate or the window
   floor. Both key on the CURRENT CONTINUOUS NON-ZERO HOLDING. Adding to
   an existing holding moves neither, which is *why* a top-up does not
   lift a tier — the opposite of what "current balance" implies.
3. **Never let step 3 borrow step 2's window.** They read as one idea in
   English — both recent, both 30 days at the default — so any sentence
   that describes the average and then says "in it", "in that window" or
   "in the same period" silently claims the wrong rule. Write them as two
   look-backs every time, even when it costs a clause. This was corrected
   in one surface and immediately rewritten into another **three times**
   over four review rounds, including into the live marketing copy.

Against the brief-top-up vector this is STRICTER than the loan-window
average it replaced: an average can be pulled up by a late spike, a
minimum cannot, and `dayMin` captures a same-day dip that a
close-of-day read would miss. So the anti-gaming claim the old wording
made is still true — via a different mechanism.

**It is not uniformly stricter, and do not write that it is** (#1981
r1 P2). Step 3's history is capped at 30 days, so a long loan's early
low-tier period rolls out of it, where a loan-lifetime average kept it
for the whole term. On a 100-day loan with 70 low-tier days then 30
high-tier days, the current rule can resolve the high tier and the
removed one could not. Stronger defence, shorter memory.

**The lender's discount is the LOWER of entry and settlement** (#3562,
owner decision 2026-11-11, replacing the settlement-only rule of #1981).
The three gates above give the tier at one moment, and the minimum holding
period is only 3 days by default, so reading only the settlement moment let
a lender stake shortly before a long loan settled and take the discount on
all of its interest. Now every way a loan's lender token gets a holder
(minted for a loan, an offer's token becoming a loan's, a sale's migration,
a plain transfer) records that holder's standing in
`Storage.lenderEntryDiscount`, and the fee path takes the lower of that and
the standing at settlement. A plain transfer splits no interest, so it records
the LOWER of the existing figure and the receiver's standing (`carryLower`):
without that, a self-transfer re-anchored a late stake and defeated the rule.
A token a sale has retired stamps nothing. Three things to keep:

- **One writer, one path to it.** `VPFIDiscountAccumulatorFacet.stampLenderEntry`
  is the only writer, and `VaipakamNFTFacet._stampLenderEntry` is the only
  caller (from `mintNFT`, `updateNFTStatus` and `checkPositionTransfer`). A
  new way for a lender position to change hands must pass through one of
  those, or its holder gets no hold discount at all (an entry that names
  someone else reads as none).
- **The read lives beside the writer.** `LibVPFIDiscount.lenderHoldTierDiscountBps`
  staticcalls `lenderHoldDiscountBps`; it does not inline the tier read.
  Settlement facets near EIP-170 inline that library, so the rule stays in
  the accumulator facet, and `lenderHoldDiscountView` serves the app.
- **VaipakamNFTFacet and VPFIDiscountAccumulatorFacet refresh together.**
  Every lender-token mint and transfer self-calls `stampLenderEntry` and
  bubbles a failure, so an NFT facet refreshed without the accumulator's
  selector reverts every loan origination and lender-token move.

**`rollupUserDiscount` is NOT vestigial — its consumer moved.** The
rollup writes `dayBalances` (`dayClose` + `dayMin`), `lastUpdateDayId`
and `currentStakeStartSec`, which is exactly what the three gates
above read. Keep calling it at mutation sites with the
**post-mutation** balance (pre-Phase-5 code stamped pre-mutation,
which let a user keep a high-tier stamp after dropping to tier 0 —
gaming vector); read-only snapshots pass the live balance.

**What is DEAD, and must not be relied on** (#1981 r3 — this list said
"still populated" / "still written" until then, which is wrong and
worse than vague: it invites a reader to treat these as a live
compatibility or analytics surface):

- `lenderDiscountAccAtInit` / `borrowerDiscountAccAtInit` — the slots
  are retained in the `Loan` layout but **nothing assigns them**.
  `_snapshotLenderDiscount` / `_snapshotBorrowerDiscount` only call
  `rollupUserDiscount`; a repo-wide search finds no write. Every loan
  opened since T-087 Sub 1.B carries **zero** here.
- `cumulativeDiscountBpsSeconds` — likewise **never written**.
  `_rollupCore` updates the lifecycle fields, the day ring buffer and
  the projected expiry, and nothing else. `VPFIDiscountFacet`'s getter
  returns a FROZEN pre-T-087 value, not a running total; an indexer
  plotting it is plotting stale data.

An earlier version of this section said "don't bypass"
`borrowerDiscountAccAtInit` — that invariant no longer exists.

**Naming caveat**: `LibVPFIDiscount.lenderHoldTierDiscountBps` (and its
borrower twin, `borrowerHoldTierDiscountBps`, which #1980 removed with the
rebate it sized) were called `lenderTimeWeightedDiscountBps`
/ `borrowerTimeWeightedDiscountBps` until #1981. The old names claimed
a per-loan averaging they had not performed since T-087 Sub 1.B, and
are the likeliest reason this whole section went stale — a reader
checking the name instead of the body would have concluded the docs
were right.

**Mainnet invariants — the borrower LIF set is RETIRED (#1980).** This
section used to require every proper-close terminal path to call
`settleBorrowerLifProper`, every default / liquidation path to call
`forfeitBorrowerLif`, and the Diamond to hold the custody VPFI until
terminal. Those functions and that custody no longer exist, so there is
nothing to preserve. The one rule that replaces them: **no path may take
borrower VPFI into custody for the LIF, and no path may pay a borrower
LIF rebate.** (The `borrowerDiscountAccAtInit` snapshot invariant, which
#1981 had already retired and which sat in the same list, is gone with it —
see the DEAD list above; do not restore it without also restoring the
loan-window averaging T-087 Sub 1.B removed.)

Full detail — **current** — in
[`docs/FunctionalSpecs/TokenomicsTechSpec.md`](docs/FunctionalSpecs/TokenomicsTechSpec.md)
§6a–§6b.

The Phase 5 section of
[`docs/ReleaseNotes/ReleaseNotes-2026-04-23-to-24.md`](docs/ReleaseNotes/ReleaseNotes-2026-04-23-to-24.md)
is **HISTORY, not current behaviour**, and was cited here as "full detail"
until #2140 — which is how a reader could have rebuilt retired funds
handling from it. It is the record of the peg-custody path, which #1980
removed, and describes nothing that can happen on any deployment. It
states three things in the present tense that are no longer true: the
**full LIF charged up front in VPFI** (#1352 moved the charge to the lending asset and
the rate to 0.2%), a **time-weighted average over the loan's own window**
(T-087 Sub 1.B removed loan-window averaging — the weighting is in the TIER),
and a refinance **starting a fresh window "with its own snapshot"** (nothing
writes those anchors; see the DEAD list above). A release note is a dated
changelog and is never re-edited, so it cannot be corrected in place — the
label is the fix, and the same caution applies to every other release note
this document points at.

## VPFI rewards/recycling copy rules — release-gate checklist (RL-6)

Every PR that adds or changes a **user-facing recycling/rewards surface**
(app copy, docs, notifications, marketing) must pass the four-item
checklist in
[`docs/DesignsAndPlans/VPFITokenomicsRedesignResearch.md`](docs/DesignsAndPlans/VPFITokenomicsRedesignResearch.md)
§A.4 before merge: rewards are **usage rebates / fee discounts /
program longevity** (never yield, APY, income, deflation, scarcity, or
price); sized by the **user's own activity** (never pro-rata-to-holding,
never a cash-equivalent **revenue share**, never a promised rate);
**no market touch / published price / purchase surface** implied; and
the flow presented as **deterministic bookkeeping over fees already
received** (no operator-discretion framing). Vault-
delivered rewards (RL-1) are "rewards land in your vault, ready to use" —
never auto-staking or compounding. Issuer representations are the
dominant factor under release 33-11412, so this checklist is part of the
release gate, not optional style guidance.

## Retail-deploy policy — sanctions ON; KYC / country-pair OFF

The retail Vaipakam deploy is permissionless for KYC and country-pair
trade restrictions, but **does** screen wallets against an on-chain
sanctions oracle (an `ISanctionsList`; on mainnets, Vaipakam's own `SanctionsList`,
#2443). Don't conflate the three —
sanctions screening protects the protocol from OFAC-listed addresses;
KYC and country gating are the industrial-fork knobs that stay dormant.

**Sanctions oracle — REQUIRED on retail post-deploy:**

> **Source decided (#2443, owner decision 2026-10-17); updater open.**
> Chainalysis retired its on-chain Sanctions Oracle (last updated 2026-03-18,
> "no longer supported or maintained"). Its contracts still answer, so a
> Diamond pointed at it screens against a frozen list with nothing on-chain to
> say so. Do NOT configure it anywhere — the offline diff tool may READ its
> logs once for a human-review cross-check, nothing more. The mainnet source is
> **`contracts/src/compliance/SanctionsList.sol`**: Vaipakam's own on-chain
> record of OFAC SDN EVM digital-currency addresses, applied under
> split roles (owner = admin, Ownable2Step; an automated ADDER may only list;
> a delisting is the multisig REMOVER's, directly, or a delister bot's
> PROPOSAL through `SanctionsDelistingTimelock`, which the Safe may veto and
> which executes only while RedStone clears the address — owner decisions
> 2026-10-18) with each
> update's source SHA-256, publication date and time recorded on-chain,
> OR-composed with RedStone's Sanctions Oracle where RedStone has deployed it
> (an immutable constructor input, empty by default — never hard-coded). The
> update is computed offline by
> `packages/contracts/scripts/ofac-sanctions-diff.mjs`, and applied unattended
> by the two sanctions services in `ops/sanctions/` — the adder lists, the
> delister proposes delistings — each with its own key, units and memory cap
> beside the keeper, from one release, on testnets against a rehearsal list the
> Diamond does not screen. **The mainnet adder host is still open**, so the
> services and
> `ConfigureSanctionsOracle.s.sol` all refuse every mainnet; testnets screen
> against the admin's `TestnetSanctionsOverlay` alone (#2439). Both lists share
> `ComposedSanctionsList` — the OR rule and "a secondary revert propagates for
> an address the own record does not flag" live there once. Keep it that way:
> swallowing the revert in a list would silently turn the Diamond's
> fail-closed screens fail-open.

`ProfileFacet.setSanctionsOracle(<SanctionsList>)` MUST be
called on the retail deploy once its adder host is decided and the list is
deployed and populated. While
unset (`address(0)`), `LibVaipakam.isSanctionedAddress(...)` returns
`false` for every address (intentional fail-open during the deploy
window). Once set, the Tier-1 entry points
(`createOffer`, `acceptOffer`, `getOrCreateUserVault`, VPFI
deposit/buy/withdraw, `triggerLiquidation`, EarlyWithdrawal,
PrecloseFacet, RefinanceFacet, ClaimFacet) revert
`SanctionedAddress(who)` for flagged callers, while Tier-2 close-out
paths (`repayLoan`, and a default someone unflagged sends) stay open
so the unflagged counterparty can be made whole. A step anyone may send
refuses a flagged SENDER, a party to the loan or not, wherever the sender
picks the sale route (PLT-066): the liquidations, the periodic settlements,
both defaults and the four exit runs. A step whose sender picks nothing and
is paid nothing stays open (PLT-063: `runPayments`,
`finishFallbackInKind`). Never screen the holder there: a flagged party must
not hold back someone else's call. Every such sender,
and everyone paid a share of somebody else's step (the keeper or matcher, the
integrator and its payout account, the inviter), is read by the rule that
REMEMBERS a confirmed flag while the list cannot be read:
`assertRecipientNotBarred` to refuse, `isRecipientBarred` to pay nothing.
`_assertNotSanctioned` and `isSanctionedAddress` forget it, so they are only
for a party closing its own position; `check-sanctions-screens.mjs` refuses
them in either role. When adding a new state-creating or fund-receiving facet
method, decide Tier-1 or Tier-2 and gate accordingly.

**Two runtime knobs that must never be flipped on the retail deploy:**

1. `AdminFacet.setKYCEnforcement(true)` — flips
   `s.kycEnforcementEnabled`. While `false` (the post-deploy default),
   `ProfileFacet.meetsKYCRequirement` and `isKYCVerified` short-circuit
   to `true` so OfferFacet / LibCompliance / RiskFacet / DefaultedFacet
   call sites never block.
2. `LibVaipakam.canTradeBetween(...)` — pure-true on retail; consults
   no storage. **Do not** replace it with the gated implementation.
   The default-DENY gated branch lives separately as
   `LibVaipakam._canTradeBetweenStorageGated(...)` (storage-driven, used
   only by the industrial fork and exercised in `CountryPairGatedTest`).
   The two helpers coexist on purpose so the industrial fork can flip
   pair-based restrictions on without a storage migration. The
   symmetric `setTradeAllowance` setter is shared — its writes populate
   the gated mapping, but retail's `canTradeBetween` ignores it
   entirely.

**Don't:**

- Add `setKYCEnforcement(true)` to any retail deploy or post-deploy
  script.
- Change `canTradeBetween` to consult the `allowedTrades` mapping.
  Switch the call sites that need gating to
  `_canTradeBetweenStorageGated` directly instead.
- Mention KYC, identity verification, or country gating on the website
  / whitepaper / overview / user guide / marketing copy. The retail
  product is KYC-free and country-pair-free end-state, not
  "permissionless for now."
- Put detailed sanctions wording in publicly visible copy. ToS keeps
  ONE defensive bullet under "Prohibited use." The full message
  ("flagged by the oracle / new positions blocked / close-outs stay
  open / why it is flagged and whom to contact") is shown ONLY when a
  flagged wallet connects (in-app `SanctionsBanner`) and in contract
  revert messages — never on marketing surfaces. The banner's recourse
  names no provider: it says which list flagged the wallet, or that its
  declared recovery sender did (#2439).

**Why the OFF gates are still in the code:** the industrial-user
variant is a separate deploy on a separate fork that re-uses the
same contracts with KYC + country-pair flipped on. Don't delete the
gates from the source; just don't enable them on the retail deploy.
See [`docs/DesignsAndPlans/Roadmap.md`](docs/DesignsAndPlans/Roadmap.md) for the
fork plan.

The positive-flow fixture
(`script/positive-flows/PositiveFlowsBase.sol`) calls
`updateKYCTier(...)` / `setTradeAllowance(...)` defensively but those
calls are no-ops while enforcement is off and trade-pair checks are
unconditional. They can stay.

## graphify

This project has a graphify knowledge graph at graphify-out/.

Rules:

- Before answering architecture or codebase questions, read graphify-out/GRAPH_REPORT.md for god nodes and community structure
- If graphify-out/wiki/index.md exists, navigate it instead of reading raw files
- For cross-module "how does X relate to Y" questions, prefer `graphify query "<question>"`, `graphify path "<A>" "<B>"`, or `graphify explain "<concept>"` over grep — these traverse the graph's EXTRACTED + INFERRED edges instead of scanning files
- After modifying code files in this session, run `graphify update .` to keep the graph current (AST-only, no API cost)

## Executing forge

- Run forge build, forge script and forge test as plain `forge` commands. **No `nice` / `ionice` prefix** (owner decision 2026-11-10): the owner's machine raises the priority of every running solc process automatically, so the prefix is redundant, and `nice -n -10` fails without privileges anyway. This replaces the earlier rule that required the prefix.

### Live testnet review is part of definition-of-done (user directive 2026-07-05)

Every user-facing change merged to a deployed surface (`apps/*`) gets a
LIVE review on the deployed testnet site **after the production deploy**.
Review the deployment you just made — that phrase is the rule, and it is
why there is no fixed target. `app.vaipakam.com` IS now bound and serves
`vaipakam-app`, so it is a valid target; but a deploy publishes to the
`workers.dev` URL first and the custom domain can lag or sit on an older
version, so confirm the two serve the same build before reviewing the
domain (compare the `/assets/index-*.js` hash — both hosts return an
identical 200 SPA shell for every path, so a status code proves nothing).
Otherwise review the `workers.dev` URL `pnpm run deploy` prints. Do not
review `alpha02.vaipakam.com` as a stand-in — it serves the frozen
`vaipakam-alpha02` Worker, not the `vaipakam-app` one the deploy
publishes, so a green review there says nothing about what shipped.
**A deploy that never happens is no longer silent** (#2242): every package
`deploy` script records the commit it was built from on the Worker version
(`packages/lib/bin/wrangler-deploy.mjs`), and the hourly
`.github/workflows/deploy-lag.yml` compares each Worker's live deployment with
`main`, opening a "Workers behind main" issue once a merged change has waited
six hours. Deploy through the package script, never a bare `wrangler deploy`:
an unstamped deployment can only be placed by its upload time, and the check
marks it INFERRED. A Worker whose lag is deliberate goes in that workflow's
`DEPLOY_LAG_HELD` with its reason, in a reviewed commit.
Then — drive the actual
feature end-to-end with the dev test wallets (the scratchpad Playwright
driver), and confirm the observable behaviour, not just preview builds,
typecheck, or CI. Contract-consuming changes additionally verify against
the live Base Sepolia Diamond (fallback paths proven by blocking the
other source where applicable). Exception: behaviours with no production
trigger (e.g. deliberate-crash fallbacks) may be verified on a preview
build, with the exception stated in the PR.

### Connected-app verification coverage — matrix + tiers (user directive 2026-07-06)

Every behaviour-changing PR to `apps/app` updates
[`apps/app/e2e/COVERAGE.md`](apps/app/e2e/COVERAGE.md) in the
same diff — the same per-PR discipline as release-note fragments and
functional specs. Two tiers:

- **CI-Anvil (default)**: a Playwright spec under `apps/app/e2e/tests/`,
  run automatically on every PR by the `fork-tier scenarios` job —
  against the repository's CURRENT contracts deployed from source onto a
  local Anvil (#2334), not a fork of the live testnet; the job name is
  historical.
- **Live-only** (stated reason required — deployed Worker, Telegram,
  third-party API, real build env): a committed driver under
  `apps/app/e2e/live/`, run post-deploy per the live-review DoD and
  as a batch via `e2e/live/run-live-batch.mjs` before testnet releases.

A matrix row is a SUMMARY (#2143, owner decision 2026-10-28): each cell
holds a sentence or two, at most 600 characters, and the reasoning, round
history and refusals go in the row's section of
[`apps/app/e2e/COVERAGE-NOTES.md`](apps/app/e2e/COVERAGE-NOTES.md), linked
from the cell. The rule exists because the per-PR discipline only ever
appends, and cells had grown past 60,000 characters; the app's typecheck
enforces it (`scripts/check-coverage-matrix.ts`), so extend a row's notes
section rather than its cell.

The non-blocking `app-coverage-drift` workflow warns on merges that
change `apps/app/src/` without touching the e2e surface. Never park
live-review tooling in the session scratchpad — commit the drive with
the PR (or its follow-up) so the next regression doesn't rebuild it.

### Per-PR verification is TARGETED — full regression is a pre-deploy gate only

This is a standing workflow rule (do not run the full regression as a per-PR
gate):

- **Per change / per PR:** run only the **targeted** tests for the change —
  the new/edited `*.t.sol` + the directly-touched facets' suites + the
  deploy-sanity suite (`test/deploy/*`) when selectors/sizes change — via
  `forge test --match-path ...`. For the inner loop use
  `FOUNDRY_PROFILE=quick forge build`.
- **For the ABI re-export build, use `forge build --skip test`** — NOT a bare
  `forge build`. The bare build compiles the test-inclusive whole unit and
  trips the viaIR stack ceiling (the `BUILD FAILED` / "Variable size … too
  deep" #601/#603 issue); `--skip test` compiles `src/`+`script/` only, which
  is all `forge inspect` / the ABI export needs.
- **The full regression (`run-regression.sh`) runs ONLY before a testnet
  deployment — and ONLY in batches** (chunked `--match-path` globs, e.g.
  `test/[A-M]*.t.sol` then `test/[N-Z]*.t.sol` + the subdirs), never one
  monolithic run. It is never a per-PR gate. (User directive 2026-06-19,
  reaffirmed same day.)

### Three `foundry.toml` profiles (Issue #185 + #296)

Three profiles live in `contracts/foundry.toml`:

- **`default`** — full coverage. Compiles `src/` + `test/` + `script/`,
  viaIR + optimizer (runs=200). Used by operator-local full-regression
  runs (via `bash script/run-regression.sh` — NOT the bare
  `forge test --no-match-path "test/invariants/*"`, which is non-sparse and
  can trip the viaIR whole-unit stack ceiling; see the "Local full regression"
  subsection below) and every mainnet-deploy path. Cold compile: 14-19 min, ~17.7 GB RSS
  on this codebase as of 2026-05-27 (over the 16 GB ubuntu-latest CI
  ceiling — NOT used by any GitHub Actions job for that reason).
- **`cifast`** — narrow scope for the per-PR-push CI lane. Compiles
  `src/` + `script/` + `test/deploy/**` + `test/scenarios/**` +
  `test/mocks/**` + `test/SetupTest.t.sol` + `test/HelperTest.sol` only.
  Same `viaIR + optimizer=200` settings as default. Used by
  `ci.yml`'s contracts-fast + slither jobs (build-docs runs its
  `forge doc --build` under `quick` instead — #1493).
  Skips the 94 non-positive top-level test files + invariants + fork
  tests — those run locally at end-of-step under the default profile.
  **Measured cold on CI (2026-10-23): about 63 min for the
  contracts-fast job, with solc peaking under 10 GB of the runner's
  16 GB.** The peak comes in the deploy-sanity compile, which
  `predeploy-check.sh` runs in chunks of 16 suites (#2712). Run as one
  `forge test` it peaked at 14.7 GB (15.8 GB for the whole runner,
  #2603), which left no headroom. Chunking costs time, because each chunk
  re-pays the codegen of the deploy scripts its tests instantiate: step 2
  went from 22 to 29–38 minutes, and the job's timeout is 90 (#2718 tracks
  the repeated codegen). The
  old "~5 min, ~3.2 GB" figure is history. That compile also depends on the Foundry
  version. From v1.8.4, `forge test` stopped reusing the `forge build --skip
  test` artifacts (469 files recompiled instead of 33, and the runner died),
  because it rewrites tests and scripts before compiling them.
  `dynamic_test_linking = false` in `foundry.toml` turns that off: on v1.10.1
  one deploy test after a build then compiles 2 files instead of 129. Keep it
  off. Since v1.10.1 the build itself runs four compilers side by side and
  peaks at about 15 GB on the 16 GB runner (measured 2026-12-26, 16 to 23
  min cold). **There is one Foundry pin for every job**, the release
  gate included: the `version` default in
  `.github/actions/setup-foundry/action.yml` (v1.10.1, #5225). A bump is a
  reviewed commit there, never `stable` (owner decision 2026-10-28, #1984);
  it moves `contracts/gas-suite/budgets.json` (figures retaken on the new
  version) and `docs/ops/TestnetFreshDeployGuide.md` with it, and the PR
  shows how many files the deploy-suite jobs compile. The docs jobs alone
  stay on v1.7.1 for `forge doc --build`. Scripts need v1.10.1 or later:
  the deploy runs `forge script --no-compile`.
- **`quick`** — fast inner-loop iteration. Compiles `src/` + `lib/`
  only (skips project `test/` and `script/`); viaIR + optimizer still
  ON (some src/ facets, e.g. `VaultFactoryFacet.sol:631`,
  structurally need viaIR to compile). Cold compile: ~44 s, ~677 MB
  RSS. Warm-cache + incremental: <1 s.

**When to use which:**

- Iterating on a contract change, want to know "does it compile?":
  `FOUNDRY_PROFILE=quick forge build` — ~44 s cold, <1 s warm.
- Running operator-local full regression: `bash script/run-regression.sh`
  (sparse compile — the bare `forge test --no-match-path "test/invariants/*"`
  can trip the viaIR ceiling; see "Local full regression" below). Scripts /
  predeploy-check / gas-snapshot diff: `forge build` / `forge script` —
  default profile.
- Running the invariant suite specifically (separate pass; full-
  regression command above excludes it): `forge test --match-path
  "test/invariants/*"` — default profile.
- Pre-PR sanity check (compile + targeted tests): default profile.
- CI (`ci.yml` + Slither): runs under `cifast`. The Build docs job's
  `forge doc --build` runs under `quick` instead (#1493): forge doc
  performs its own solc pass over the active profile's source glob
  (it never reuses `out/`), and cifast's per-file test-skip
  enumeration lets newly added test suites drift back into that
  compile — quick's `test/**`/`script/**` globs can't. The
  `mainnet-gate.yml` workflow runs `predeploy-check.sh --full`
  under the default profile on `ubuntu-latest` and shares the
  16 GB ceiling — see ADR-0011 for the pre-release-track caveat.

**Do NOT use `FOUNDRY_PROFILE=quick` with `forge test`** — tests need
viaIR + optimizer parity with src/ to faithfully reproduce production
bytecode, AND the quick profile's `test/**` skip would empty test
discovery.

No priority prefix is needed for either profile (see "Executing forge").

### Local full regression — run it via `run-regression.sh` (sparse compile)

This codebase sits near the **viaIR whole-unit stack ceiling**. The bare
`forge test --no-match-path "test/invariants/*"` is **non-sparse**: it compiles
`src` + ALL `test` + ALL `script` in one `solc` unit, and the standalone deploy
scripts under `script/*.s.sol` push it over the edge — failing with
`Error: Variable size is N too deep in the stack` even when every test is
correct (a compilation-unit-size limit, not a code bug; see Issue #601 and the
#603 release note). CI sidesteps it via the narrower `cifast` lane. Run the full
**local** regression through the helper instead:

```bash
# from contracts/ (all build/test commands run there, per the top of this doc):
bash script/run-regression.sh              # full suite minus invariants
bash script/run-regression.sh --invariants # + the invariant suites
```

It runs the suite in **compile-bounded CHUNKS**, forcing
`FOUNDRY_PROFILE=default`. A single sparse `forge test --match-path
'test/*.t.sol'` pass used to be enough — matched files + their dependency
closure only, leaving out the standalone scripts no test imports — but ordinary
feature growth (#591) re-crossed the ceiling for even that, so the script now
splits the run so each `forge test` invocation stays under it:

- **Top-level suites** — `find test -maxdepth 1` enumerates them, and they run
  `CHUNK_SIZE` at a time (default 13) as brace globs of exact stems
  (`test/{A,B,…}.t.sol`). Brace globs of stems, not a `test/*.t.sol` glob:
  globset's `*` crosses `/`, so that pattern would recurse into the subdirs
  and defeat the split.
- **Subdirectory suites** — one pass per `SUBDIRS` entry (`scenarios deploy
  fork seaport token`), chunked `SUBDIR_CHUNK_SIZE` at a time (default 3;
  `fork` alone crossed the ceiling in a single glob by 2026-07-13).
- **`fork` files self-gate** on the RPCs each one names: a file is kept when
  any `FORK_URL_*` variable written in it is set, and dropped when all of them
  are unset, so a no-URL pre-deploy gate stays green. Today that is
  `FORK_URL_BASE_SEPOLIA` for the Seaport and Base Sepolia live-fork sources,
  `FORK_URL_MAINNET` for the mainnet-fork ones, and either Base or Arbitrum
  Sepolia for the multi-chain priority-routing proof, whose cells skip
  individually. A fork file that names no `FORK_URL_*` variable fails the run
  (#2589).

Foundry caches `src/` across invocations, so only the first chunk pays the full
src compile; the rest add just their own test files. Same total compile, in
ceiling-safe units. If a chunk ever trips, tune down with `CHUNK_SIZE=N` /
`SUBDIR_CHUNK_SIZE=N` rather than editing the script. Deploy logic still
compiles where it matters (DeployDiamond.s.sol is pulled in as a dependency of
`test/deploy/DeployDiamondIntegrationTest`); standalone scripts'
compile-correctness is covered separately by `forge build` / predeploy-check.

**Cannot miss a suite — but `SUBDIRS` IS a list to keep in sync.** Chunk
membership is derived from `find`, so a newly added `*.t.sol` in an
already-covered location is picked up automatically. A new *subdirectory* is
not: add it to `SUBDIRS`. An exhaustiveness guard cross-checks every
non-invariant test file against the covered set and **aborts the run** if one
is uncovered, so the failure is loud rather than a silently skipped suite — but
it fails the regression, so fix it by adding the subdir.

`predeploy-check.sh --full` delegates here (#1620), so the mainnet preflight and
the release-track `mainnet-gate.yml` inherit all of the above — including the
exhaustiveness guard.

**The release-track gate runs it SHARDED** (#2770). The script builds its chunk
list (the plan) before running anything; `--shard i/N` runs every Nth chunk of
it, so N parallel runners each carry a share and no compile unit grows, which
is why sharding costs no memory. `mainnet-gate.yml` runs
`predeploy-check.sh --full --shard i/N --manifest …` once per matrix entry, and
its `mainnet-gate-full` job passes only when every shard succeeded **and**
`run-regression.sh --verify-shards` accepts their manifests: one plan digest,
shards 1..N once each, every chunk run once and passed. A green shard is not a
green regression; do not read one as a deploy verdict. Local runs and
`deploy-mainnet.sh` stay unsharded. `contracts/script/run-regression.test.sh`
(stub forge, seconds) tests the plan and the verifier, and runs unconditionally
in `ci.yml`.

The principled cause-fix that keeps each unit small is to return **lean DTOs**
from paginated / array views (the #603 `OfferSummary`/`LoanSummary` pattern) —
never an array of a 40+-field struct, whose ABI coder inflates peak stack.
Chunking bounds the symptom; lean DTOs are what stop the ceiling being
re-crossed.

### `1 too deep in the stack` is often NOT a full frame — read solc's last line

**Before treating a `Variable expr_… is N too deep in the stack` error as a
frame-size problem, check whether the output ends with "No memoryguard was
present."** If it does, the frame is a red herring and the real cause is
somewhere else in the same contract.

viaIR rescues a deep frame with a **stack-to-memory mover**, which solc emits
only behind a `memoryguard` — and it withholds that guard from the **whole
contract** when an unannotated inline-assembly block in it is one solc cannot
treat as safe by itself. **TWO shapes do that, and the second has no memory
opcode in it at all:** a block that accesses memory, and a block that assigns a
computed pointer to a Solidity memory-reference variable. So a single such
`assembly { … }` without `("memory-safe")` un-rescues every frame in that
contract, and solc reports the frame that overflowed rather than the block that
caused it. (The `x.slot := position` storage-pointer idiom is neither shape and
is not a blocker — see below. Whether an in-scope block is ACTUALLY memory-safe
is the spec's call, not this document's.) The two can be far apart: in #2253 the
block was in a `catch` inside a library, and the named frame was
`DeployDiamond.runWith`, which neither contains nor calls it.

Verified by single-variable experiment on that PR — deleting only the two words
`("memory-safe")` reproduces the error; restoring them compiles, nothing else
changed. **Five revisions were spent moving a call around before anyone read
solc's last line**, and the intermediate diagnoses (the call site is too deep,
an `internal` hook leaves a subclass no budget, the compilation unit is too big)
were all plausible and all wrong.

Two practical consequences:

- **Annotate a new inline-assembly block `("memory-safe")` when it IS — and
  only then.** (Either shape above puts it in scope: a memory access, or an
  exported pointer.) The annotation licenses the mover to relocate stack slots into
  memory, so a block that steps outside Solidity's memory model invites
  corruption or optimizer-dependent behaviour — a far worse failure than a
  build error. It is an audit, not a find-and-replace. A block of NEITHER
  shape above — the `x.slot := position` storage-pointer idiom — needs nothing;
  see the measurement below. ("Touches no memory" is the wrong test, and it is
  the one this section kept reaching for: a block with no memory opcode in it
  still qualifies if it exports a computed pointer.)

  **What counts as memory-safe is SOLIDITY'S SPECIFICATION, and this document
  deliberately does not restate it.** Read it in the Solidity docs under
  Assembly → Memory Safety, and audit the block against that text. This
  paragraph used to carry a prose summary of the rule, rewritten in four
  successive review rounds; **two of those revisions were P1 defects that would
  have blessed an unsafe annotation** — one treated the bound for a pointer the
  block EXPORTS as the same bound that governs what it may TOUCH, which makes
  `b := 0x00` (scratch space, not valid past the block) read as compliant. A
  wrong summary here is worse than no summary: the failure it licenses is
  silent memory corruption in a fund-moving contract, not a build error, and
  every wrong version looked reasonable. The rule is compiler-defined and
  belongs where it is normative.

  What this document can say is repo-specific and verified:

  - **`("memory-safe")` is an AUDIT, not a find-and-replace.** The annotation
    licenses the mover to relocate stack slots into memory, so an incorrect
    one invites optimizer-dependent corruption — a far worse failure than the
    build error you were trying to fix.
  - **It cuts both ways.** Withholding the annotation from a block that is in
    fact memory-safe leaves the guard down for the WHOLE contract, which is the
    stack failure this section exists to diagnose. Neither direction is the
    safe default; the spec decides.
  - **A worked example, as an example and not as the rule.** The rethrow
    `Deployments.finalizeArtifact` carried from #2253 until #2347 was
    annotated because `err` was a `bytes memory` the block already held and
    `add(err, 0x20)` / `mload(err)` stayed inside it. Read-only-ness was NOT
    what qualified it (#2253 r7) — once the mover is on, an arbitrary read
    can observe the slots it spilled. (#2347 removed the block with the
    self-call it rethrew for; the reasoning is kept because it is the
    worked example.)
  - **A block need not contain a memory opcode to require the audit.**
    Assigning a computed pointer to a Solidity memory-reference variable is
    enough. The `x.slot := position` storage-pointer idiom is the one shape
    this document does claim is outside it, and that claim is measured rather
    than argued — see the three-point comparison below.
- **Retrofitting an existing bare block is a TRADE, and it can be expensive.**
  Turning the guard on lets solc emit the stack-to-memory mover, and the mover
  *is code*. MEASURED (#2268): a sweep of 24 blocks took `OfferCreateFacet`
  from 21,720 to 33,026 bytes (+52%, over EIP-170 by 8,450) and
  `OfferAcceptFacet` from 22,042 to 26,381 (over by 1,805). Both had been
  comfortably under. 51 contracts changed size; a few shrank.

  The cost lands hardest where the benefit is greatest — the facets most
  likely to hit the stack ceiling are the big ones, which are the ones with no
  room (`OfferAcceptFacet` shipped 164 bytes clear; #1835/#1780 exist because
  of that squeeze). **So do not sweep.** Retrofit a contract when it actually
  needs the guard, and check its headroom in the same change. #2260 tracks the
  remaining blocks.

  **That is an owner decision (2026-09-23), not a working preference**, and it
  settles the three questions #2260 had been holding open. Two sessions stopped
  at them rather than guess, so they are recorded here in full:

  - **Annotate on demand, never preemptively.** A bare block in a contract that
    compiles today is LATENT, not a defect. The annotation goes in when that
    contract actually needs the guard, and the change states the headroom it
    spent.
  - **Never annotate a widely-inlined `internal` library helper on its own
    merits.** Inlining puts its cost in every caller, so annotating one is a
    de-facto GLOBAL switch — it moves only as part of a decision about the
    facets that inline it, never as a local cleanup.
  - **Facet-splitting is OUT of scope.** Guaranteeing "no contract is ever
    caught without a guard" would need the big facets split first, and that is
    architecture — #1835 and #1780 were each forced by this same squeeze.
    Folding it into a cleanup issue would bury a design decision inside a
    chore.

  **A block of neither shape needs no annotation** — that is the
  storage-pointer idiom (`x.slot := position`), and naming the idiom is the
  claim; "touches no memory" is not, since an exported pointer needs no memory
  opcode. Solidity does not require the annotation for
  assembly that cannot affect memory safety; that is the compiler's rule, not
  an inference from this repo (established in #2260 r4 review).

  **The measurement corroborates it decisively, and an earlier revision of this
  paragraph under-sold that while correcting a different overclaim.** The
  argument is a THREE-point comparison, not a two-point one, and the third
  point is what carries it. On `OfferCreateFacet`: bare = 21,720; all 24
  annotated = 33,026; 18 annotated with the 6 storage-pointer blocks left bare
  = **33,026**. The guard is contract-wide — one unannotated blocker and solc
  emits no mover anywhere in the contract — so if the bare blocks IN THIS
  CONTRACT'S compilation unit were blockers, the third build would have landed
  near 21,720. It landed on the annotated figure exactly. Two-point equality
  would indeed prove nothing; equality against a third point that differs by
  52% is a different argument.

  **The conclusion reaches only the blocks in that unit, and not all six are.**
  `GuardianPausable._getGuardianStorage` belongs to the standalone cross-chain
  hierarchy and is absent from `OfferCreateFacet`'s 125 compilation sources —
  checked, not assumed — so leaving it bare could not have affected this
  artifact either way, and this measurement says nothing about it. The claim
  is: the storage-pointer blocks reachable from the facets measured did not
  withhold the guard. Extending it to every such block in the tree needs a
  representative contract compiled for each, which has not been done.

  **Do not work out which blocks gate a contract by reading.** The context is
  transitive through inheritance, modifiers and libraries.
  `OfferMatchFacet`'s blocker count was called ONE, THREE, FIVE and TWO across
  four review rounds; every count came from careful reading and none of the
  read ones was right. Compile the contract both ways and compare instead —
  reading the resulting sizes as evidence, not as proof: a size change says
  code generation changed, while no change says only that, since a contract
  whose stack already fits needs no spill code either way.

- **Verify with the deploy-sanity suite, not with a clean compile.** EIP-170 is
  enforced by `FacetSizeLimitTest`, not by solc — `forge build --skip test`
  reported "Compiler run successful" on the #2268 sweep while two facets sat
  over the limit. For anything that moves bytecode size, which includes adding
  or removing an annotation:

  ```bash
  FOUNDRY_PROFILE=default forge test --match-path "test/deploy/*" -vv
  # or through the gate:
  FOUNDRY_PROFILE=default bash script/predeploy-check.sh
  ```

  `FOUNDRY_PROFILE=default` is **correctness**: an inner loop leaves `quick`
  exported, quick skips `test/**`, and discovery then empties and the run goes
  green having executed nothing. `-vv` is also correctness-adjacent: the HEADROOM figures live in
  `test_ReportFacetsNearSizeLimit`, which always passes by design, and Foundry
  hides logs from passing tests below `-vv`.

  Two limits on what a green suite proves. It stops at the FIRST violation, so
  its message understates the damage — it named one facet when #2268 had put
  two over. And it iterates `cutFacetNames()` plus `DiamondCutFacet`, and
  the one non-facet it names is `LaunchGate` with the companion it creates
  (`test_LaunchGateUnderSizeLimits`, added after the gate went over
  unnoticed, #2975). Any other **non-facet deployable**
  (`VaipakamVaultImplementation`, the `crosschain/` contracts) is not
  size-checked by it at all. For a change touching one of those — measure it
  yourself, with these two steps, **in this order**:

  ```bash
  # 1. REBUILD. `--match-path "test/deploy/*"` compiles only that sparse
  #    closure, and a standalone cross-chain deployable is outside it
  #    (VPFIMirrorToken and VpfiPoolRateGovernor come in via
  #    DeployCrosschain.s.sol, which no deploy test imports). Skip this and
  #    step 2 reads a STALE artifact from an earlier build and approves a
  #    contract that is now oversized.
  FOUNDRY_PROFILE=default forge build --skip test

  # 2. EXTRACT `.deployedBytecode.object` and convert hex chars to bytes.
  jq -r '.deployedBytecode.object | (length - 2) / 2' \
    out/<Name>.sol/<Name>.json
  ```

  **`.deployedBytecode` is an OBJECT, not a hex string** — `{object,
  sourceMap, linkReferences, immutableReferences}` — so `.deployedBytecode |
  length` returns **4**, which is under 24,576 for every contract that will
  ever exist. That is not a wrong number, it is a check that always passes.
  And `.object` is hex text: two characters per byte plus the `0x`, so its
  raw length overstates by ~2×. (Verified on `VPFIMirrorToken`: naive `length`
  = 4, `.object` length = 12,294 chars, actual = **6,146 bytes**.)

  Then compare **against 24,576 — the absolute EIP-170 ceiling — and not only
  against the pre-change build.** The before/after delta tells you the change
  moved size and by how much; it does not tell you whether the result deploys,
  and a contract that crosses the ceiling does so on some particular change
  whose delta looks no different from a harmless one. Both readings: the
  ceiling for deployability, the delta for headroom spent. The suite is not a
  substitute here.
- **An annotation under `test/` needs a THIRD command — neither of the two
  above compiles it.** `forge build --skip test` excludes `test/` by
  definition, and `--match-path "test/deploy/*"` compiles only the matched
  files and their dependency closure (the same sparseness the "Local full
  regression" section relies on), so a block in, say,
  `test/SignedOfferBook.t.sol` is compiled by neither. Both advertised checks
  then pass **without the changed block ever reaching solc** — green on a
  change they did not look at. Match the file you actually touched:

  ```bash
  FOUNDRY_PROFILE=default forge test --match-path "test/SignedOfferBook.t.sol"
  # or, when the block is in a widely-inherited helper and you want the
  # whole closure compiled, the chunked regression:
  bash script/run-regression.sh
  ```

  This is the same trap in a second form: a probe or helper under `test/` that
  inherits a script and carries an unannotated block fails only in the test
  build, which is the failure mode that cost #2253 those five revisions.

**Scope of what is actually left** (#2260, re-measured). `src/` carries 25 bare
blocks, but **6 are the `x.slot := position` storage-pointer idiom and need
nothing**. The real remainder is **19**, all of them in scope — 18
bulk-annotation candidates plus the `VaipakamDiamond` fallback, whose
`calldatacopy(0, 0, …)` clobbers memory from offset 0 and wants its own
verification rather than a bulk annotation — plus 9 under `test/`. They are LATENT, not broken: those contracts compile today, and
#2268 showed a blanket sweep is not the remedy.

**Both figures were bounds, and a re-count settled them — for THIS TREE, on a
stated date.** Everything below is a measurement, not a rule: the rules are
the two shapes above, and nothing here amends them. They were first counted
when this section's test was "touches memory", which makes them counts of
blocks with a memory opcode — so a block exporting a computed pointer without
one would have been filed under the 6 rather than the 18, and 18 was recorded
as a lower bound and 6 as an upper bound. The re-count (#2260 — parsing each
block's body with comments stripped and string literals blanked, at `main`
`a941c7873` and re-verified at `58ef57fb0`; the counts are identical at both,
though line numbers moved) closes both directions **as of those commits**:

- **The 6 are exempt because each body is ONLY the storage-pointer
  assignment** — not because it contains one. That distinction is the whole
  claim: a block that assigns `.slot` *and* does an `mstore` is in scope like
  any other, so "contains `.slot :=`" is not a classifier and must never be
  used as one. Each of these six was checked as assignment-only, the body
  matching `<var>.slot := <name>` and nothing else: `LibAccessControl`,
  `LibERC721`, `LibPausable`, `LibReentrancyGuard`, `LibVaipakam` and
  `GuardianPausable`. **No facet carries the idiom at all.** A seventh such
  block added tomorrow gets its own check; it does not inherit this one.
- **19 `src/` blocks are in scope, and the 18 is that 19 minus the fallback.**
  Every non-idiom `src/` block carries a memory opcode, so the first shape
  catches all 19 and the second adds nothing here. `VaipakamDiamond`'s
  fallback is the nineteenth and carries memory opcodes like the rest — it is
  held out for its own verification, not because it is out of scope. So 18 is
  exact as *the bulk-treatment remainder*, and **19** is the number of `src/`
  blocks that can suppress the memory guard. Do not read 18 as the latter.

Two things the re-count turned up that a line-based `grep` gets wrong. The
count of bare blocks is **34** (25 `src/` + 9 `test/` + 0 `script/`), not 36 —
a raw grep also counts a fully commented-out block in `RiskFacet.sol:1807` and
a natspec quotation in `DeployDiamondVerificationProbes.sol:20`.

And the storage-pointer idiom is **not the only member of the neither-shape
class**, which is worth knowing because the rule above introduces the class by
naming that idiom. `SignedOfferBook.t.sol:742` reads with `calldataload` and
assigns `bytes32`/`uint8` locals: it accesses no memory and exports no pointer
to a memory-reference variable, so under the criterion above it **needs no
annotation** — the same conclusion the idiom gets, reached by the same rule
rather than by a second exception. What is measured for the idiom and not for
this block is the compile-both-ways evidence; the classification stands on the
criterion either way.

## Task tracking — @vaipakam-labs GitHub Project is the live tracker

The single live tracker for in-flight and queued work is the GitHub
Project [`@vaipakam-labs`](https://github.com/users/vaipakam/projects/1).
Always treat it as the source of truth. The dated
`docs/internal/PendingTasks-yyyy-mm-dd.md` pattern is **retired**;
`docs/internal/PendingTasks-2026-05-14.md` is frozen as the last one in
that series and exists only as a historical breadcrumb. Like everything
under `docs/internal/`, it is private since #2764: the folder is
git-ignored and lives on the owner's machine and in the private project
files, so a fresh clone does not have it. Public procedure documents
live in `docs/procedures/`.

**Where each kind of artifact lives:**

| Artifact | Home | Why |
| --- | --- | --- |
| Active / queued work, prioritization, sprint assignment | `@vaipakam-labs` Project (Issues + Drafts) | One curated board; status / priority / size / module / iteration fields drive the cadence. |
| User's free-form thoughts and scratch notes | `docs/internal/RoughNotes.md` (private, git-ignored folder) | Owned by the user, not by me. I do not edit it. |
| User-facing follow-up list of ideas the user has tossed in | [`docs/ToDo.md`](docs/ToDo.md) | Open ET-### items are promoted to Project Issues; closed ones stay ticked for audit history. |
| Shipped work + functional narrative | `docs/ReleaseNotes/ReleaseNotes-yyyy-mm-dd.md` | Append per release per [`feedback_doc_convention.md`](/home/pranav/.claude/projects/-home-pranav-Codes-Vaipakam-vaipakam/memory/feedback_doc_convention.md). |
| Spec / design exploration | `docs/DesignsAndPlans/*.md` | Lives alongside the code; referenced from the Project card. |

**Project conventions (UI fields + labels both reinforce intent):**

- Labels are standardized in [`.github/LABELS.md`](.github/LABELS.md) —
  read it before applying any label. The doc names: default GitHub
  labels (`bug`, `enhancement`, `documentation`, `good first issue`,
  `help wanted`, `question`, `duplicate`, `invalid`, `wontfix`) and
  Vaipakam-specific labels (`security`, `audit`, `chore`, `refactor`,
  `infra`, `perf`, `testnet-rehearsal`, `mainnet-rollout`).
- Pick one primary type label per Issue: `bug` / `enhancement` /
  `documentation` / `chore` / `refactor` / `infra` / `perf`. Add
  `security` / `audit` / `testnet-rehearsal` / `mainnet-rollout` as
  cross-cutting overlays.
- The `thread:*`, `priority:p1`..`p5` and `stage:*` labels are the
  source of truth for the `Thread`, `Priority` and `Stage` ISSUE fields
  (defined for the repository's owner; the values live on the issue and
  the board views group by them): `.github/workflows/board-label-sync.yml`
  mirrors them hourly and on every label change with the workflow's own
  token, so set the label, never the field. The same job fills the DATE
  issue fields `Start Date` (when work began) and `Target Date` (the close
  day; never invented for an open item) on every issue and pull request, by
  the rules in `.github/LABELS.md`. The project's other fields
  (`Module`, `Size`, `Estimate`, `Iteration`) are still set by hand.
- Issue Templates ([`.github/ISSUE_TEMPLATE/bug.yml`](.github/ISSUE_TEMPLATE/bug.yml)
  + [`.github/ISSUE_TEMPLATE/feature_request.yml`](.github/ISSUE_TEMPLATE/feature_request.yml))
  auto-apply the primary label and auto-assign `Raja4Shekar`. Blank
  issues are disabled via [`.github/ISSUE_TEMPLATE/config.yml`](.github/ISSUE_TEMPLATE/config.yml);
  security disclosures route to the IncidentRunbook, not public
  Issues.
- New Issues land on the Project automatically via the
  [`actions/add-to-project@v1.0.2`](.github/workflows/add-to-project.yml)
  workflow in each repo, using the `ADD_TO_PROJECT_PAT` secret. This
  is the multi-repo workaround for GitHub Projects' one-repo-per-UI-rule
  Auto-add limitation (per https://github.com/orgs/community/discussions/47803);
  the in-app Auto-add workflow stays disabled.

**Rules of engagement for me (the agent):**

1. When picking up new work, scan `@vaipakam-labs` first via
   `gh project item-list 1 --owner vaipakam --format json` (or the
   linked URL) before reading the legacy `PendingTasks-2026-05-14.md`
   /  `ToDo.md` files. Treat those files as read-only history except
   for ticking closed ET-### checkboxes when sweeping.
2. When the user surfaces a new idea, promote it to a Project Issue
   within the same session (or, at most, on the next pickup) using
   the appropriate Issue Template. Do not bury new ideas inside
   `RoughNotes.md` — that file is the user's, not mine.
3. When closing work, link the closing commit / PR to the Project
   Issue and let the Action close + move the card. Mirror the
   closure into `docs/ReleaseNotes/ReleaseNotes-yyyy-mm-dd.md` for
   the functional narrative — per the doc convention, no code in
   release notes.
4. When applying labels, pick from `.github/LABELS.md` exclusively.
   If a needed label is missing from that doc, add it there first
   (with a one-line "use for" entry), then apply.

## Codex PR-review policy (user directive 2026-07-05)

Codex **is normally auto-invoked** on PR open, and **usually** on a push to
a PR. A trigger comment is an ADDITIONAL way to start a review, and the
remedy when one does not start. Apply this loop on every PR:

> **Corrected 2026-09-23 (#2292, refined in #2304 review).** This paragraph
> said Codex is "NOT auto-invoked on PR open or on pushes to a PR… ONLY
> when its trigger words appear". The first clause is false and the second
> is false: #2300 was reviewed **12 seconds** after opening and #2301 **13
> seconds**, neither carrying a trigger phrase anywhere, and a later push to
> #2301 started a review whose trigger column read `New commits`.
>
> **BUT DO NOT READ THAT AS "EVERY PUSH".** Codex's own list of triggers —
> *"Open a pull request for review · Mark a draft as ready · Comment
> '<at>codex review'"* — does not mention pushes at all, and #2304's push at
> 00:40:38Z produced no review for the following ten minutes. Both are
> observations; the rule behind them is not documented anywhere we control.
> So:
>
> **After a fix push, wait for the review to appear rather than triggering
> immediately** — a duplicate trigger costs a second review of the same
> commit, which spends a round against the cap and produces a second set of
> threads carrying identical findings. **If no review has started after a
> few minutes, post a trigger comment.** That is not a fallback for a rare
> case; it is the documented remedy, and it worked on #2304 — a manual
> request at 00:50:56Z started a review whose trigger column read `Manual
> request` — the third value observed, alongside `PR opened` and `New
> commits`. Three observed, not three that exist; the set is not
> documented anywhere we control.
>
> **The trigger string has a REQUIRED shape**, defined in
> [`AGENTS.md`](AGENTS.md): `<at>codex review <mode> [<profile>]`, where
> `<mode>` is one of `normal`, `adversarial`, `full`, `full
> security-critical`. An earlier revision of this paragraph wrote
> "`<at>codex security review`" for a security pass, which is **not** that
> shape — the canonical form is `<at>codex review full security-critical`.
> That wrong example came from paraphrasing Codex's own blurb instead of
> reading this repository's spec, which is the general lesson: `AGENTS.md`
> defines the command surface, not this file and not the bot's summary.
>
> **Why this file writes the phrase as `<at>codex`.** #2304 opened with a
> description naming the phrase three times and received an agent *task* —
> a report of edits to `CLAUDE.md`, the PR template and
> `ProjectProcedures.md`, and a commit `212d028` — instead of a review.
> **Nothing landed**: that commit does not exist, no pull request was
> created, the branch never moved. **The cause is UNKNOWN.** Opening the PR
> was already an automatic trigger, so the quotation need not have caused
> anything; and removing the phrase did not then produce a review, which is
> evidence against the simple explanation. The `<at>` spelling is kept as a
> cheap precaution in a document that has no need of a live token — it is
> **not** a remedy, and no rule here forbids the literal elsewhere.
> `.github/pull_request_template.md` injects it into every generated PR
> body and is deliberately left alone: changing it on an unknown mechanism
> would be a guess dressed as a fix.
>
> **Counting rounds: read the trigger column, do not infer it.** The review
> summary comment carries a table whose last column names what started each
> run — `PR opened`, `New commits`, or a comment — alongside the commit and
> the timestamps. That is the round marker. Do NOT count rounds by
> clustering inline-comment timestamps: on #2290 that split one round into
> two and produced a reported count of 13 where the truth was 12, and
> tightening the clustering window is choosing a threshold rather than
> reading what actually happened.

> **Round caps — user directive 2026-09-13, verbatim:** "if the PR is docs
> only don't go beyond 10 rounds, merge them after 10 rounds if there are
> no P1 findings; if its code related, then don't go beyond 30 rounds,
> take a step back and see if you can fix the issue at the root rather
> than patching them in every path." These caps are written INTO the two
> bullets below rather than beside them. **BOTH numbers this directive
> names are now SUPERSEDED**, by separate later decisions: the docs **10**
> by **5** (2026-09-22, in the docs bullet below), and the coding **30**
> by **15** (2026-09-20, in the next paragraph). The quote is kept verbatim
> because it is the record of what was asked on that date — read the two
> bullets, not this quote, for the live numbers.
>
> **Round 15 — the MANDATORY root scout — user directive 2026-09-20,
> verbatim:** "if the PR codex finding rounds go beyond 15 rounds, then
> recheck (scout) the code if the issues could be arrested in the root
> rather than patching them up in every path." — followed the same
> morning, when a separate 30-round stop had been kept alongside it, by:
> **"replace 28 or 30 with 15."**
>
> **15 is the trigger AND the stop — one number.** This supersedes both
> the 30-round outer bound of 2026-09-11/13 and the 28-round scout
> trigger of 2026-09-17 (itself lowered from 30 the same day). The
> history is recorded so an operator who remembers an older number knows
> which one is live. The earlier shape — a trigger sitting a few rounds
> inside a later stop — is gone: at round 15 the loop STOPS, the root
> scout is mandatory, and the PR merges then only if no P1/P2 stands in
> the latest round. There is no later cap to land a restructured fix
> against; the scout at 15 is what decides whether the PR merges or is
> re-cut.
>
> What the scout is, precisely: a re-examination of the CODE the findings
> keep landing on — asking whether one shared rule, one boundary, one
> deletion removes the whole class — **not** another re-read of the
> findings, which is what a loop that has reached round 15 has been doing
> for 15 rounds already.
>
> Two things this does NOT license. It is not permission to loop toward
> 15: the escalate-to-owner signal after **10 rounds since the last
> surface change** still fires, and fires earlier, so a loop should
> rarely reach this trigger without the owner already knowing. And the
> root-fix duty does not WAIT for 15 — the same-seam-three-rounds-running
> signal below fires whatever the round number, and every recorded
> precedent (#1995, #2066 at round 6, #2149 at round 13, #2232 at round 1)
> was caught short of it. Round 15 is the backstop for a loop that slipped
> past all of them, not the point at which root-cause thinking begins.

- **Docs-only PRs**: loop to convergence, and **never past round 5**; at
  round 5 merge if **no P1 finding stands** (user directive 2026-09-22,
  verbatim: "if the PR is docs only then you may merge it after 5 rounds
  of codex findings"). Merge earlier the moment a round converges (zero
  P1/P2) — most docs PRs still end at round 1 or 2, and #2283 ended at 2.
  **5 supersedes the 10 of 2026-09-13**, which had superseded a 2026-08-07
  "merge after 2 rounds" gate, which had itself superseded a 2026-07-10
  "up to 5 rounds" directive. The number has now returned to 5 by a
  separate decision rather than by reverting one — the history is recorded
  only so an operator who remembers an older number knows which one is
  live. Two rounds is still not a gate to stop at: a docs PR with findings
  keeps looping up to the cap. The cap bounds ROUNDS, not diligence —
  every finding still gets the accept-fix / refute / defer triage gate.
  Skipping Codex entirely remains OK for trivial mechanical edits — say
  so in the thread.
- **Coding PRs**: keep triggering rounds until findings **converge**, and
  **never past round 15** (user directive 2026-09-20, replacing the 30 of
  2026-09-13 and the 28 of 2026-09-17). **At round 15 a fresh scout of the
  code for a root arrest is MANDATORY**, and the PR merges at 15 only if
  no P1/P2 stands in the latest round — see the banner above for what
  that scout is and what it does not license. Two earlier
  signals still fire inside that ceiling: escalate to the owner rather
  than grinding past 10 rounds after the last SURFACE CHANGE in the code
  (only a substantive code change resets that count; replies, thread
  resolutions and comment-only / docs-only tweaks do NOT — amended
  2026-07-05, superseding the earlier "after the last diff push"
  wording), and **when successive rounds keep finding the same seam —
  the same helper, the same class of input — the next step is a ROOT fix**
  (one shared rule, one tokeniser, one module boundary) rather than
  another per-path patch. Record the root fix in the PR as such. A loop
  that has patched the same seam three rounds running is the signal,
  whatever the round number. The recorded precedents are **#1995** (242
  findings enumerating one unbounded predicate, replaced by a bounded
  declaration), **#2066** (a declaration heuristic deleted after six
  rounds of edges) and **#2149** (thirty findings across rounds 2–13,
  every one an edge of a speculative branch nothing had ever observed on
  that path; deleting the branch at round 13 is what reached a clean
  round 21). A fix push usually re-triggers the review by itself (#2292) —
  wait for it rather than posting a trigger comment, which would start a
  second review of the same commit. If none has appeared after a few
  minutes, trigger explicitly; that happened on #2304.
- **Converged, operationally** (amendment 2026-07-05b): a round with
  ZERO P1/P2 findings (Codex's own severity badges). A P3-only round
  counts as clean — fix or defer P3s at the agent's judgment without
  restarting the loop.
- **Triage gate — every finding gets exactly one of** (2026-07-05b):
  1. *Accept + fix* in the PR (minimal, at the root where one exists —
     see the next bullet; no opportunistic refactors mid-loop; a root
     fix is not opportunistic, and a real refactor legitimately resets
     the surface-change window).
  2. *Refute with evidence* in the thread (quote the code/behaviour
     that disproves it), then resolve.
  3. *Defer to a follow-up issue* — reply "Deferred to #NNN", open the
     issue (it lands on the @vaipakam-labs board via the auto-add
     workflow), resolve the thread. Only accepted fixes may grow the
     PR diff; deferral exists precisely so the diff stops feeding the
     next round.
- **Root fix first, for every finding, from round 1** (user directive
  2026-12-21, verbatim: "all builder threads while fixing on any codex
  review findings from github, ask them to first check for root fix (if
  available), rather than looking to patch at every path. also see fixing
  the root, would be fine or not with respect to its all downstream paths.
  if such root fix solution is not available or not possible, then you may
  look for fixes in the paths."). Before accepting a finding as a fix:
  1. Ask whether it is one instance of a class: search the diff and the
     code it reaches for the same helper, seam or shape of input.
  2. Fix the class at its shared rule, with one test at the root that
     covers the class.
  3. Before pushing, check every caller and consumer of that rule. A path
     the root fix would change wrongly keeps its own handling, and the
     reply says so.
  4. Patch the path alone only when there is no root, or the root is out
     of the PR's reach, and say why.
  5. Every reply on a finding names which it was: "Root fix: <rule>,
     covers <paths>" or "Path fix: <reason>".
  6. A root fix larger than the PR goes into this PR when the class
     touches funds or security. Otherwise fix this instance, open an issue
     for the root (the triage gate's deferral), and say so in the reply.
  The round-15 scout above stays as the backstop. The rule for designs and
  reviews is in [`AGENTS.md`](AGENTS.md) under "Root fix first".
- **High-risk PRs** (contracts, fund-moving paths): run an
  independent adversarial self-review BEFORE Codex round 1 so the
  loop starts from a cleaner base. Not required for app/test-infra
  PRs.
- Merge gate: **coding PRs** only after a converged round AND green CI,
  never past round 15, and at round 15 only after the root scout the
  2026-09-20 directive requires, with no P1/P2 standing; **docs-only PRs** after a
  converged round, or at the round-5
  cap with no P1 standing, AND green CI. All review
  conversations must be resolved before merge (repo rule) in both cases —
  and on a repo whose ruleset sets `required_review_thread_resolution`,
  that is not just convention: unresolved threads hold the PR at
  `mergeable_state: blocked` with every check green and no indication
  why, which cost real time on #2223.
- **Own security review before EVERY merge** (user directive
  2026-10-14): whoever merges runs their own security review of the PR's
  full diff on its FINAL head, after the last Codex round. The lenses are
  fund movement and accounting, access control and authorization,
  reentrancy and external calls, upgrade and storage safety, and off-chain
  trust and secrets. Post the verdict on the PR before merging. A
  P1/P2-grade finding blocks the merge until it is fixed (that push gets its
  usual Codex round). A docs-only PR gets a light pass: no secrets, no false
  security claims. This is separate from the high-risk PR's adversarial
  review BEFORE Codex round 1.

## Release notes — per-PR fragments

Release notes use a **fragment** model so they merge atomically with the
work and never lag behind a merge.

- **Every behaviour-changing PR carries its own fragment** in its diff:
  a file `docs/ReleaseNotes/unreleased/<TASK-ID>-<slug>.md`, written in
  plain English (no code), describing what changed and why in at most
  about six short paragraphs. Reasoning that needs more room goes in a
  design doc the fragment links, and `Closes #<n>` is written only when
  the PR closes an issue (owner decision 2026-10-28, #1799). Copy
  `docs/ReleaseNotes/unreleased/_TEMPLATE.md` as the starting point.
  This is part of the PR — not a post-merge step.
- **Every PR names each issue it finishes with a `Closes #<n>` line in
  its body, batch PRs included** (owner decision 2026-11-19). A batch
  that writes "n/a" leaves its finished cards open: #3743 left about 30.
  An issue only partly delivered gets "Advances #<n>" plus a comment on
  the issue stating what remains and which area owns it.
- **After the day's PRs merge**, fold the fragments into the dated file:
  `bash docs/ReleaseNotes/assemble.sh` (defaults to today UTC; pass a
  `YYYY-MM-DD` to override). It concatenates every pending fragment into
  `docs/ReleaseNotes/ReleaseNotes-<date>.md`, removes **the ones it
  consumed**, and prints the commit steps. Review, add an intro paragraph,
  commit. It does NOT clear the whole backlog — fragments belonging to
  other UTC days are named and left pending for their own run.
  **The date is the fragment's UTC merge day, not the local one** — at
  `+05:30` a merge after 18:30 UTC reads as tomorrow locally, which has
  misfiled fragments twice. A run therefore takes only the fragments
  belonging to its day and names the ones it held back; clear a
  multi-day backlog by running it once per day. `--allow-mixed-dates`
  takes everything when folding is deliberate, an uncommitted fragment
  is always taken (it has no day yet), and in a shallow clone only the
  fragments whose add-commit resolves to the boundary itself are refused,
  by name — one added after the boundary has a real add-commit and is
  dated normally, so CI's shallow checkouts are fine and the override is
  not the answer to them. **The assembler is
  [`assemble.py`](docs/ReleaseNotes/assemble.py) and needs Python 3.10+**
  (#1877); `assemble.sh` is a thin entry point that picks an interpreter and
  passes the arguments through, and it uses no Bash-4 feature, so stock macOS
  Bash 3.2 runs it. `docs/ReleaseNotes/assemble.test.sh` covers all of it and
  DOES still want Bash 4 — a contributor requirement, not an operator one —
  run it after touching the assembler.
- **A fragment carries no date or time** (owner decision 2026-10-27). Git
  is the one record of when a change landed: the assembler files a
  fragment under the UTC day of the commit that added it, and writes that
  commit's time and sha as the last line of the folded section
  (`_Committed <YYYY-MM-DD HH:MM> UTC (<sha>)._`), from the same query, so
  the filing and the note cannot disagree. On `main` that commit is the
  squash merge. A section it could not date says so and why. Preview a
  backlog with `bash docs/ReleaseNotes/assemble.sh --list`, which is
  read-only and prints each fragment's commit time, its day and one
  command per day.
- A non-blocking CI check (`.github/workflows/release-notes-drift.yml`)
  warns in the Actions tab if a merge to `main` changed `contracts/src/`
  or `apps/` but added no `docs/ReleaseNotes/` entry.

This is the structural half of the post-merge definition-of-done: every
merge → release notes + tick the related `docs/ToDo.md` entry + the
`@vaipakam-labs` card moves to Done (automatic, via `Closes #<issue>` in
the PR body). Never batch the release-notes update.

## Specification — the canonical folder and the functional specs

The platform's intended behaviour is stated in two places while the move
between them runs, and **neither is ever sourced from the code**: a
specification derived from the code can only confirm "the code does what the
code does" and locks real bugs in. The code is the thing *under test*.

- **`docs/CanonicalSpec/`** states intent one numbered statement at a time
  (`VLT-001` and the like), each with a permanent id, its tests and its record.
  Where a section there is **canonical** (owner-approved; the folder's README
  lists the status of every domain), it is the statement of intent for what
  it covers, and wins over `docs/FunctionalSpecs/`. Design:
  [`docs/DesignsAndPlans/CanonicalSpecDesign.md`](docs/DesignsAndPlans/CanonicalSpecDesign.md),
  section 15 for these rules.
- **`docs/FunctionalSpecs/`** stays in force for everything no canonical
  section covers, until every domain is canonical; its README lists the
  sections the canonical folder has replaced. Then its files move to
  `docs/OlderDocs/`.

The rules (owner decision, CanonicalSpecDesign §15):

- **Builders edit neither folder.** A line found out of date in
  `docs/FunctionalSpecs/` goes on the owner's list of specification lines,
  which the design thread keeps.
- **A design that changes behaviour a canonical section covers brings its
  statement changes to the owner with the design**, as text: this statement
  changed to read so, this one dropped, this one new. The folder changes only
  after the owner's approval, and only by the thread that keeps it (the
  design thread), in a docs pull request of its own whose record carries the
  approval. No other pull request edits it.
- **A pull request that changes behaviour names the statements it
  implements**, by id, in its description's "Statements" section — or says
  "No behaviour change", or "No canonical section covers this change" with
  the domain the author looked in named on the same line (a code such as
  `OFR`), so a reviewer can check it. Ids 900 to 999 are reserved: public
  text (a description, a comment, a review) never carries one, nor says what
  such a statement covers. The drift check in `.github/workflows/release-notes-drift.yml` reads the merged
  pull request's description and warns (non-blocking) when none of the three
  is there, when the not-covered answer names no domain, when it carries a
  reserved id, or when an id names no statement in the folder
  (`.github/scripts/statement-ids.mjs`).
- **Divergences resolve toward intent.** Where the code and a statement
  disagree, the code is the candidate bug;
  `docs/procedures/FunctionalSpecsCodeVsDocsAudit.md` records the divergences
  against the functional specs. Code-observed behaviour enters either folder
  **only** through a recorded owner decision.
- **The wording rules bind the canonical folder**: it is public, so its
  product words and refused words are in `docs/CanonicalSpec/wording.json`,
  and the folder check enforces them.

The release-note fragment stays the *changelog* ("PR #N changed X"); the
statements are the *intended-behaviour* view. Release notes, design docs
(`docs/DesignsAndPlans/`) and the specification stay separate on purpose.

## Dependabot — off-chain only

Dependency-update automation is scoped on purpose (see `.github/dependabot.yml`):

- **Covered** — `github-actions` (CI action versions) and `npm` (the
  pnpm workspace: `apps/*` + `packages/*` — viem, wagmi, React, wrangler,
  transitive deps). Weekly, grouped, `infra`-labelled.
- **Deliberately NOT covered** — the on-chain Solidity dependencies
  under `contracts/lib/` (forge-std, openzeppelin-contracts-upgradeable,
  chainlink-local, diamond-3-hardhat). They are git submodules pinned to
  an AUDITED commit set; bumping one changes audited bytecode, so it must
  be a deliberate, reviewed, re-audited decision — never an automated PR.
  No `gitsubmodule` ecosystem is configured, precisely so Dependabot
  leaves the contract dependency set frozen.

Every `uses:` in `.github/workflows/` is pinned to a full commit SHA
(with a trailing `# vX` comment that Dependabot reads to offer bumps) —
a moved tag can't silently change CI behaviour.

Dependabot PRs are **never auto-merged** — each goes through the same
review + CI + Codex review as any other change; a Dependabot PR touching
anything the keeper / agent signing path depends on gets full scrutiny.
