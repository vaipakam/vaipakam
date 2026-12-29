#!/usr/bin/env bash
#
# exportFrontendAbis.sh — frontend ABI sync.
#
# Runs `forge inspect <Facet> abi --json` for every facet the
# frontend imports, and writes the resulting JSON files into
# `packages/contracts/src/abis/` — the shared @vaipakam/contracts
# bundle every app reads. (This header used to name
# `frontend/src/contracts/abis/`, a path removed with the frontend
# tree; the script has written to the package bundle since Stage 1b.)
# Keeps those ABIs in lockstep with the contract source so the
# stale-ABI-vs-deployed-contract drift that bit us once (Phase 6
# removed `keeperAccessEnabled` from `CreateOfferParams` but the
# frontend kept sending it, causing Base RPCs to wrap the revert as
# "exceeds max transaction gas limit") doesn't recur.
#
# Usage:
#   bash contracts/script/exportFrontendAbis.sh      # from the REPO ROOT
#   bash /abs/path/to/contracts/script/exportFrontendAbis.sh   # from anywhere
#       # The script resolves its own location, so it runs correctly from
#       # any working directory — but a REPO-ROOT-RELATIVE path cannot be
#       # FOUND from contracts/, which fails as
#       # "No such file or directory" while the surrounding shell still
#       # reports success. Prefer the absolute form in scripted use.
#       # defaults to CONTRACTS_PKG_DIR=../packages/contracts (this
#       # monorepo's @vaipakam/contracts package).
#
#   CONTRACTS_PKG_DIR=/abs/path/to/contracts-pkg bash contracts/script/exportFrontendAbis.sh
#
# When to run:
#   - After every contract change that adds/modifies/removes any
#     selector the frontend reads or writes — i.e. essentially every
#     facet edit, since the frontend imports the full surface.
#   - Before pushing a contract change that the frontend depends on.
#
# What it does NOT do:
#   - Doesn't commit anything. The build below is run for you, but
#     the script only WRITES files: review the diff with
#     `git diff packages/contracts/src/abis/` and commit alongside
#     the contract change.
#
# What it DOES do, and what it does NOT claim to fix (#1893):
#   - Runs `forge build --skip test` itself, from `contracts/`, and
#     aborts before touching the bundle if that fails. Since #5225 the
#     ABIs are read from that build instead of one `forge inspect` per
#     facet, so it is also what keeps stale ones out. As it stood then:
#
#     This is a FAIL-FAST + DIAGNOSTICS fix, not a correctness one,
#     and the distinction is worth recording because #1893 originally
#     claimed the latter and was wrong. The claim was that a failed
#     or absent build let this script export STALE artifacts under a
#     `Done.` message. It cannot: `forge inspect` compiles on demand,
#     so on a broken tree it exits non-zero and writes nothing, the
#     loop below sets `fail=1`, and the script exits 1. Verified by
#     appending a syntax error to a shared interface and running
#     `forge inspect` directly — exit 1, zero bytes out.
#
#     What was genuinely wrong is what the operator SEES. Each
#     inspect discards the compiler's stderr (`2>/dev/null`), so a
#     compile error surfaced 74 times as
#     "✗ <Facet> — forge inspect failed (missing artifact? run
#     'forge build' first)" — a hint pointing at the wrong cause,
#     with every actual diagnostic thrown away. Building once, up
#     front, with stderr intact, reports the real error once.
#
#   - Stages every inspect and publishes only if ALL of them
#     succeed, so a stale FACETS entry (a renamed or deleted
#     contract) can no longer leave the bundle MIXED — earlier
#     facets replaced, that one stale, later ones replaced, under a
#     `_source.json` still naming the previous export.
#
#     An earlier revision of this change DESCRIBED that window and
#     then did not close it, while claiming it had. The loop still
#     wrote each file as it went. Staging is the part that actually
#     closes it, and the guarantee is bounded: it removes the
#     partial publish caused by an EXPORT FAILURE, and no individual
#     file can be left truncated. It does NOT make publication
#     atomic as a set — a signal during the publish loop can still
#     mix generations, because shell cannot rename N files as one
#     operation.
#
#     Staging happens in a RUN-UNIQUE directory INSIDE OUT_DIR, and
#     both halves of that are load-bearing. Inside OUT_DIR: a
#     $TMPDIR path is routinely on another filesystem, which
#     downgrades every publish `mv` to copy-and-delete and
#     reintroduces truncation. Run-unique: a shared staging name plus
#     a startup sweep let a second concurrent export delete the
#     first's staged files out from under its publish loop.
#
#     `--skip test` (not a bare `forge build`) is deliberate: the
#     test-inclusive compilation unit trips the viaIR stack ceiling
#     (#601/#603), and `forge inspect` only ever needs `src/`.
#     An already-built tree makes this a no-op, so the deploy
#     scripts that call this after their own build pay nothing.
#   - Doesn't touch `index.ts` (the re-export barrel). If you add a
#     brand-new facet, add it to FACETS below AND wire it into
#     `packages/contracts/src/abis/index.ts` manually, AND name it in
#     `packages/contracts/scripts/diamond-facets.json` — under `facets` if
#     it is cut into the Diamond, `proxy` for the Diamond contract itself
#     (#2399), `standalone` otherwise. The combined
#     Diamond ABI is built from that list (UX3-008), and
#     `pnpm --filter @vaipakam/contracts test` fails on an ABI that is in
#     neither list, so the omission is loud rather than a silently missing
#     surface.
#   - Rebuilds `packages/contracts/src/diamondAbi.json` (the combined,
#     de-duplicated Diamond ABI) after publishing the per-facet files.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACTS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"


# Default workspace layout: monorepo at /work/vaipakam, ABI bundle at
# /work/vaipakam/packages/contracts/src/abis (Stage 1b moved the ABIs
# into the @vaipakam/contracts workspace package so every app shares
# one copy). Override CONTRACTS_PKG_DIR for a bespoke layout.
CONTRACTS_PKG_DIR="${CONTRACTS_PKG_DIR:-$CONTRACTS_DIR/../packages/contracts}"

if [ ! -d "$CONTRACTS_PKG_DIR" ]; then
  echo "Error: contracts package dir not found at: $CONTRACTS_PKG_DIR" >&2
  echo "" >&2
  echo "Override the path:" >&2
  echo "  CONTRACTS_PKG_DIR=/abs/path bash contracts/script/exportFrontendAbis.sh" >&2
  exit 1
fi

CONTRACTS_PKG_DIR="$(cd "$CONTRACTS_PKG_DIR" && pwd)"
OUT_DIR="$CONTRACTS_PKG_DIR/src/abis"

if [ ! -d "$OUT_DIR" ]; then
  echo "Error: ABI output dir not found: $OUT_DIR" >&2
  echo "Expected packages/contracts/src/abis/ to exist." >&2
  exit 1
fi

cd "$CONTRACTS_DIR"

if ! command -v forge >/dev/null 2>&1; then
  echo "Error: forge not in PATH. Install Foundry: https://book.getfoundry.sh/getting-started/installation" >&2
  exit 1
fi

# ── Build once, up front, with diagnostics intact (#1893) ────────────────────
# The ABIs below are read from what this build writes (lib/contract-abi.sh), so
# it must succeed first. A compile error shows once, in full, before anything
# is written, instead of once per facet under a hint naming another cause.
#
# Runs from CONTRACTS_DIR — guaranteed by the `cd` above regardless of the
# caller's working directory, which matters because remappings live in
# `contracts/remappings.txt` and a build from the repo root dies on the
# vendored `@openzeppelin` / `@chainlink` imports.
#
# `--skip test` compiles `src/` + `script/` only. A bare `forge build` compiles
# the test-inclusive unit and can fail on the viaIR whole-unit stack ceiling
# ("Variable size N too deep") even when every file is correct — which would
# turn this step into a new way for a correct tree to fail.
#
# Deliberately NOT overridable: a SKIP_BUILD flag would reintroduce exactly the
# path this exists to remove, and an already-built tree costs nothing anyway.
echo "Building contracts (forge build --skip test) …"
if ! forge build --skip test; then
  echo "" >&2
  echo "Error: forge build failed — see the compiler output above." >&2
  echo "The bundle in $OUT_DIR has NOT been modified." >&2
  exit 1
fi

# Every facet / standalone contract the frontend imports an ABI for.
# Mirrors the contents of frontend/src/contracts/abis/ minus the
# index.ts barrel. When you add a facet to the frontend, add it
# here AND wire it into index.ts.
FACETS=(
  "AddCollateralFacet"
  "AdminFacet"
  "ClaimFacet"
  "ConfigFacet"
  "NumeraireConfigFacet"
  "DefaultedFacet"
  "DiamondLoupeFacet"
  "EarlyWithdrawalFacet"
  "EarlyWithdrawalDirectFacet"
  "VaultFactoryFacet"
  "InteractionRewardsFacet"
  "RewardClaimFacet"
  "PerkFacet"
  "RewardHorizonSweepFacet"
  "InteractionRewardsLensFacet"
  "LegalFacet"
  "LoanFacet"
  "MetricsFacet"
  "MetricsDashboardFacet"
  "OfferCancelFacet"
  "OfferCreateFacet"
  # #396 v0.5 — gasless signed off-chain offer book fill surface.
  "SignedOfferFacet"
  # #393 v1 — LenderIntentVault standing-terms surface.
  "LenderIntentFacet"
  # #398 v1.5 — ERC-4626 aggregator adapter factory + the adapter impl (the
  # adapter is a standalone per-aggregator contract, not a facet, but the dapp
  # needs its ABI to interact with adapter instances).
  "AggregatorAdapterFactoryFacet"
  "AggregatorAdapterImplementation"
  # #594 — standalone holder-only consolidation entry points
  # (consolidateCollateralToHolder / consolidatePrincipalToHolder) + the
  # ConsolidationNotAllowed error.
  "ConsolidationFacet"
  # #671 — self-sovereign progressive risk-access setters + EIP-712
  # self-submit + views (the frontend pre-flights the gate + drives the
  # tier opt-up / per-pair consent flows from this surface).
  "RiskAccessFacet"
  # #1104 — RiskPreviewFacet: the read-only risk preview cluster
  # (previewOfferAcceptBlock / previewCreatorBlock / previewIntent /
  # previewMatchRiskBlock / acceptMidTierAckPair) + the two cross-facet gate
  # asserts, split off RiskAccessFacet. The frontend reads the preview views
  # from THIS facet after the split.
  "RiskPreviewFacet"
  # #1212 (E-10 Claim-All) — generic best-effort delegatecall batcher. The
  # frontend reads this ABI to encode the Call[] for the one-click Claim All.
  "MulticallFacet"
  "OfferAcceptFacet"
  "OfferPreviewFacet"
  "OfferMatchFacet"
  "OfferMutateFacet"
  # T-086 Round-8 (#358) — borrow-OR-sell parallel-sale entry +
  # non-destructive unwind. Carved off OfferCreateFacet so solc's
  # viaIR jump-table reservation stays under the "Tag too large" ICE
  # ceiling.
  "OfferParallelSaleFacet"
  "OracleAdminFacet"
  "OracleFacet"
  "PartialWithdrawalFacet"
  "PrecloseFacet"
  # #3410 — the offset route, split off PrecloseFacet for EIP-170.
  "PrecloseOffsetFacet"
  "PrepayListingFacet"
  "NFTPrepayListingFacet"
  "NFTPrepayDutchListingFacet"
  "NFTPrepayListingAtomicFacet"
  "NFTPrepayAutoListFacet"
  "ProfileFacet"
  "FeeEntitlementFacet"
  "RefinanceFacet"
  "RepayFacet"
  "RepayPeriodicFacet"
  "PayrollFacet"
  "RewardReporterFacet"
  "RewardAggregatorFacet"
  "RewardBroadcastFacet"
  "RewardRemittanceFacet"
  "RewardRemittanceLensFacet"
  "RewardRemitDestinationFacet"
  "RewardCompensationDispatchFacet"
  "RewardCommitmentFacet"
  "RewardCustodyFacet"
  "RewardReconciliationFacet"
  "RewardIngressFacet"
  "RewardEpochFacet"
  "RewardEpochViewFacet"
  "RewardStagingFacet"
  "RewardStagingSettleFacet"
  "RewardStagingDomainFacet"
  "RewardClosureFacet"
  "RewardEraFacet"
  "ServiceCapacityFacet"
  "OfferMatchIntentFacet"
  "RepatriationFacet"
  "RiskFacet"
  "RiskMatchLiquidationFacet"
  # #1566 slice 2 -- the liquidation-fallback custody host; the custody census
  # reads getFallbackCustody through it.
  "FallbackCustodyFacet"
  # #2472 -- the swap-attempt host every failover seller self-calls.
  "SwapAttemptFacet"
  # #2440 -- the treasury fee host every fee-charging facet self-calls.
  "TreasuryFeeFacet"
  # #2419 -- the 1e18 valuation host RiskFacet and the offer facets self-call.
  "NumeraireValueFacet"
  # #2769 -- the paid-notification fee host (charge + consent).
  "NotificationFeeFacet"
  # #2795 -- the forced-sale host RepayPeriodicFacet self-calls.
  "ForcedSaleFacet"
  # #1841 -- the sale-exit verdict host both lender-exit entries self-call.
  "SaleExitVerdictFacet"
  # #1209 / #1808 -- the seller-claim host (seller-first payout, claimAsSeller).
  "SellerClaimFacet"
  "LenderRecoveryFacet"
  # #1558 -- the refinance payoff-permit host (attach, remove, size).
  "RefinancePayoffFacet"
  # #2748 -- the rate-model host (model, band, offer-rate clamp).
  "RateModelFacet"
  "RiskSplitLiquidationFacet"
  # The discounted liquidation route, moved off RiskFacet (EIP-170 headroom).
  "RiskDiscountedLiquidationFacet"
  # Protected account mode and the depository vault.
  "ProtectedAccountFacet"
  "VaultPayoutFacet"
  "VaultDepositoryFacet"
  # The offer book's entry step and bounds (#3242).
  "OfferBookFacet"
  # The forced-sale floor rule (#3359).
  "SaleFloorFacet"
  "PriceRecordFacet"
  # The one decision of what a liquidation does to a loan, and the one booking of a part sale.
  "LiquidationFormFacet"
  # The settings of the loan figures, checked as one set.
  "LoanFiguresFacet"
  "VaultOutflowFacet"
  "ForcedSalePreviewFacet"
  # The maker's price-move guard on an offer (#3358).
  "OfferPriceGuardFacet"
  "SignedOfferMatchFacet"
  # The loan clock's disclosure, split off LoanFacet (#3410).
  "LoanClockFacet"
  "MarketLedgerFacet"
  # The instant market (#3656): the borrower entry, one fill, the takeover.
  "InstantMarketFacet"
  "InstantFillFacet"
  "InstantTakeoverFacet"
  # #3328: the signed-offer / intent-slice materialize entries.
  "OfferMaterializeFacet"
  # #3328: NFT collection offers.
  "CollectionOfferFacet"
  # #3344: a protected account's Ready balance.
  "ReadyBalanceFacet"
  "FeeLevelsFacet"
  # A refused settlement leg's park and release (#3669).
  "SettlementLegFacet"
  # #3246 part 2: the clawback to a recovery address.
  "RecoveryClawbackFacet"
  # The new-loan cap host and the collateral-lien entries (#3685).
  "CollateralConcentrationFacet"
  "CollateralLienFacet"
  # Standing instructions and the loan reserve (#3681).
  "StandingInstructionFacet"
  # The claim reads, split off ClaimFacet (EIP-170).
  "ClaimViewFacet"
  # The standing-intent reads, split off LenderIntentFacet (EIP-170).
  "LenderIntentViewFacet"
  "IntegratorFacet"
  "StandingOfferCheckFacet"
  "ReferralFacet"
  "LenderCashOutFacet"
  "PositionWorthFacet"
  # The fallback record's side of an internal match leg (EIP-170 split).
  "FallbackMatchLegFacet"
  "OutflowLimitFacet"
  "OutflowLimitViewFacet"
  # The partial swap-to-repay's settlement (EIP-170 split).
  "SwapToRepaySettleFacet"
  # #4191 — the whole collateral swap on an open loan.
  "CollateralSwapFacet"
  "CollateralSwapCheckFacet"
  # #3268 — the treasury park (split off SettlementLegFacet).
  "TreasuryParkFacet"
  "ConfidenceTierFacet"
  "ConfidenceReadingFacet"
  "LenderAdvanceFacet"
  "LenderAdvanceRuleFacet"
  "LenderSideFacet"
  # #3635 A / #3713 — the rate link and the warning band (bound, band check,
  # link admission); the app previews the band and the linked bound with it.
  "RateLinkFacet"
  # #3843 — the sale reads (saleAdmission, quoteSellerBounds,
  # getSaleListingBounds), split off RiskPreviewFacet (EIP-170).
  "SaleAdmissionFacet"
  # #3843 — the standing-intent fill preview, split off RiskPreviewFacet.
  "IntentPreviewFacet"
  # Sell and repay before liquidation (#3752).
  "ExitInstructionFacet"
  "LendingBalanceFacet"
  # Borrowing A — a borrower's loans on one pair as one record.
  "BorrowingFacet"
  # Borrowing A — the walks' sizing and the exit settings (EIP-170 splits).
  "StandingInstructionPlanFacet"
  "ExitInstructionSettingsFacet"
  # #3902 — split off EarlyWithdrawal and RewardStagingDomain.
  "EarlyWithdrawalSettleFacet"
  "RewardStagingViewFacet"
  # #3748 — flash lending on a lender's lending balance.
  "FlashLoanFacet"
  # #4211 — repayment from the payer's own vault balance.
  "VaultRepayFacet"
  "VaultAssetRepayFacet"
  "SwapToRepayFacet"
  "SwapToRepayPartialFacet"
  "SwapToRepayIntentFacet"
  "IntentDispatchFacet"
  "AutoLifecycleFacet"
  # #3410 — the consent and caps surface, split off AutoLifecycleFacet.
  "AutoLifecycleSettingsFacet"
  # The in-place extension's charge, split off AutoLifecycleFacet (EIP-170).
  "AutoExtendChargeFacet"
  # #4132 — the rate auction.
  "RateAuctionFacet"
  "RateAuctionSettleFacet"
  "GraceSaleFacet"
  "GraceNftSaleFacet"
  "GraceSaleQuoteFacet"
  "LastSaleFacet"
  "LastSaleViewFacet"
  "SafetyStepFacet"
  "LoanTermsFacet"
  "LoanChangeFacet"
  "ClaimPartsFacet"
  "SharedTopUpFacet"
  "ReserveRefillFacet"
  "StandingInstructionStepFacet"
  "EncumbranceMutateFacet"
  "IntentConfigFacet"
  "TreasuryFacet"
  "VaipakamNFTFacet"
  # #2957 — the position NFT's metadata (tokenURI, contractURI and the
  # image / external-URL setters), split off VaipakamNFTFacet.
  "VaipakamNFTMetadataFacet"
  "VPFIDiscountFacet"
  "VPFIDiscountAccumulatorFacet"
  "VPFITokenFacet"
  # T-087 Sub 2.C — mirror-side tier-push receiver. Live on every
  # diamond (canonical Base writes nothing into it; mirrors receive
  # the CCIP-forwarded tier push here).
  "MirrorTierReceiverFacet"
  # T-087 Sub 2.D — protocol-funded mirror broadcast orchestrator.
  # Admin / budget surface + the rollup-driven trigger.
  "ProtocolBroadcastFacet"
  # #2394 (owner decision 2026-10-04) — EVERY facet cut into the Diamond is
  # exported, internal ones included, so the combined Diamond ABI decodes
  # every event and error the Diamond can emit. Leaving these out dropped
  # RewardSweepWalkFacet's reward-expiry events (undecodable by the indexer,
  # whose event ABI is derived from the union), ReceiverFacet's
  # UnexpectedNFTReceipt revert, and the role/ownership events. Listing an
  # internal function in an ABI authorizes nothing. The deploy-sanity suite's
  # ExportedFacetParityTest holds diamond-facets.json's `facets` equal to
  # cutFacetNames(), so a facet cut later cannot be left off silently.
  # DiamondCutFacet is installed by the VaipakamDiamond constructor rather
  # than through cuts[], but it is one of the Diamond's facets
  # (facetAddresses() lists it) and carries the DiamondCut event.
  "DiamondCutFacet"
  "AccessControlFacet"
  "OwnershipFacet"
  "ReceiverFacet"
  "OfferAcceptFeeFacet"
  "OfferAcceptTermsFacet"
  "LoanOpenRecordFacet"
  "CadenceAdmissionFacet"
  "BasketFacet"
  "BasketOfferFacet"
  "BasketLoanFacet"
  "BasketAcceptFacet"
  "BasketSignedOfferFacet"
  "BasketSlotFacet"
  "BasketSaleFacet"
  "BasketLiquidationFacet"
  "BasketReduceFacet"
  "BasketReduceSaleFacet"
  "BasketOpenSaleFacet"
  "BasketOpenStepFacet"
  "BasketHolderStepFacet"
  "BasketExitFacet"
  "BasketExitPlanFacet"
  "BasketInKindFacet"
  "SignedCollectionOfferFacet"
  "MatchPreviewFacet"
  "BasketMatchFacet"
  "BasketSlotMatchFacet"
  "RewardClaimWalkFacet"
  "RewardForfeitWalkFacet"
  "RewardSweepWalkFacet"
  # FlashLoanLiquidationPath.md Phase 3 — standalone reference
  # receiver contract for `RiskDiscountedLiquidationFacet.triggerLiquidationDiscounted`.
  # NOT a diamond facet, so deliberately NOT spread into
  # `DIAMOND_ABI` in the barrel; the keeper bot in `apps/keeper`
  # constructs calls to it directly by named ABI export.
  "FlashLoanLiquidator"
  # #3206 — the standalone withdrawal limit settings the registry names.
  "OutflowLimitConfig"
  # #3361 — the standalone keeper backup runner Chainlink Automation drives.
  # NOT a diamond facet; named ABI export only.
  "KeeperBackupUpkeep"
  # #394 Lever B — standalone dual-factor risk-premium rate model
  # (an `IRateModel` registered via `RateModelFacet.setRateModel`). NOT a
  # diamond facet, so deliberately NOT spread into `DIAMOND_ABI` in the
  # barrel; admin tooling / keeper construct calls (setTierPremiumBps,
  # getTierPremiums, …) to it directly by named ABI export.
  "RiskPremiumRateModel"
  # #2439 — testnet-only sanctions overlay (the admin's test list,
  # optionally layered over another list). NOT a diamond facet; the connected app reads
  # its `sanctionSource` to say which list flagged a wallet.
  "TestnetSanctionsOverlay"
  # #4455: the testnet-only sequencer uptime feed our admin key switches.
  # NOT a diamond facet; testnet scripts and the live drives call it.
  "TestnetSequencerFeed"
  # #2443 — the mainnet sanctions list (Vaipakam's own OFAC SDN record,
  # optionally OR-composed with RedStone's oracle). NOT a diamond facet; the
  # offline OFAC diff tool (packages/contracts/scripts/ofac-sanctions-diff.mjs)
  # encodes its `applyUpdate` from this ABI and reads its enumeration.
  "SanctionsList"
  # #2443 — the bot-proposes, Safe-vetoes delisting timelock (a remover of
  # SanctionsList) and the attestor that carries RedStone's answer over CCIP.
  # NOT diamond facets; the delister bot calls them by named ABI export.
  "SanctionsDelistingTimelock"
  "SanctionsClearanceAttestor"
  # #2443 — the TESTNET stand-in for RedStone's Sanctions Oracle, read by a
  # SanctionsClearanceAttestor on a test network where RedStone has no
  # deployment. NOT a diamond facet; the delister bot asks the oracle it reads
  # `isTestnetStandIn()` so every report names the stand-in as such.
  "TestnetSanctionsOracleStandIn"
  # #2880 — the chain's feed registry: which official Chainlink feed prices
  # which token. NOT a diamond facet (the Diamond reads it through
  # `getFeed`); the feed service proposes and executes its changes and any
  # reader enumerates its entries from this ABI.
  "VaipakamFeedRegistry"
  # #2612 — the CCIP transport adapter (standalone; NOT a diamond facet). The
  # keeper's reward day-close pass reads both ends of a mirror's report
  # channel from it (`channelOf`, `remoteMessengerOf`, `handlerOf`,
  # `channelPeerOf`) before sending a report that cannot be recalled.
  "CcipMessenger"
  # The bounds-checked guard over the VPFI pool's limits (standalone; NOT a
  # diamond facet). Ops alerts read its closed and opened token lanes, and the
  # governance page decodes a queued opening.
  "VpfiPoolRateGovernor"
  # #2612 — the reward messenger (standalone; NOT a diamond facet). The
  # keeper's reward day-close pass prices a mirror's `closeDay` with its
  # `quoteSendChainReport` and reads Base's broadcast destinations from it
  # (`getBroadcastDestinations`); its errors (`InsufficientFee`, …) bubble
  # through `closeDay` and are decoded from this ABI.
  "VaipakamRewardMessenger"
  # #2650 — the governance timelock (standalone; NOT a diamond facet). The
  # Tenderly preset check reads its events from this ABI, and an operator
  # pastes it into Tenderly to decode the timelock's calls; it replaced a
  # hand-captured copy under docs/ops/tenderly-paste/.
  "VaipakamTimelock"
  # #2984 — the mirror's vpfi-return channel sender (standalone; NOT a diamond
  # facet). The keeper's return-transport pass prices each return it sends
  # through the Diamond with its `quoteRepatriationReturn`,
  # `quoteRepatriationCancelAck`, `quoteStrandedReturn` and
  # `quoteRetiredSurplusReturn`.
  "VpfiReturnSender"
  # #2984 — the Base-side vpfi-return channel receiver (standalone; NOT a
  # diamond facet). Before a return leaves a mirror, the keeper's
  # return-transport pass reads `diamond()` from the receiver the Base Diamond
  # names, so a return naming another Base Diamond is never sent into a
  # delivery that Base would refuse.
  "VpfiReturnReceiver"
  # #3204 — the VaultBeacon (standalone; NOT a diamond facet). Every user vault
  # resolves its code through it; the vault page reads versions, pins and
  # pending code changes from it, and the indexer decodes its events.
  "VaultBeacon"
  # #3205 — the PositionNFT (standalone; NOT a diamond facet). The ownership
  # record of every position: the app reads holders, approvals and the holder
  # lock from it, and the indexer decodes its Transfer and lock events.
  "PositionNFT"
  # #3272 — the ProtocolRegistry (standalone; NOT a diamond facet). The
  # delayed endpoints the Diamond and every vault share; the governance page
  # reads its pending changes and the indexer decodes its events.
  "ProtocolRegistry"
  # #3272 — the PriceGuard (standalone; NOT a diamond facet). The one price
  # source the Diamond and every vault read; the governance page reads its
  # pending config changes and the indexer decodes its events.
  "PriceGuard"
  # #4455 — the platform's own sequencer outage record (standalone; NOT a
  # diamond facet). The keeper's sequencer record pass calls its record();
  # the indexer decodes its events.
  "SequencerOutageRecord"
  # #3337 part 1 / #3713 — the RateReference (standalone; NOT a diamond
  # facet). The rate reference per series, its averages, the term average
  # and the band; the rate-curve page and the indexer read it.
  "RateReference"
  # #3337 part 2 — the RateReference's read side (standalone; deployed by the
  # reference, found through its READS()): term average, linked rate, band,
  # unusual state and status.
  "RateReferenceReads"
  # #3379 B2 — the vault code (standalone; NOT a diamond facet). Every user
  # vault runs it; the app reads its protected record and its owner from it
  # and sends protected-mode writes to it (`protect`).
  "VaipakamVaultImplementation"
  # #3379 B2 — the protected-mode rules every vault delegatecalls; the app
  # encodes its calls for `protect` and the indexer decodes its events.
  "VaultProtection"
  # #3246 part 2 — the recovery-address and clawback code VaultProtection
  # delegatecalls; the app encodes those writes for `protect`.
  "VaultRecovery"
  # The replacement of an owner wallet, the token unlock and the position
  # move, split off VaultProtection for contract size.
  "VaultReplacement"
  # The vault's protection reads, answered at the vault's own address.
  "VaultProtectionReads"
  # #4230 — the vault's own line of the withdrawal limit and the record of the
  # platform's manual pauses it reads.
  "VaultLimit"
  "VaultOwnLimits"
  "PauseRecord"
  # #3379 B3 part 2 — the commitments code every vault delegatecalls through
  # its fallback (authorize, revoke); the app calls it at the vault's address
  # and the indexer decodes its events.
  "VaultCommitments"
  # The vault's own records and the lien of a loan as a whole. The Diamond calls
  # them at the vault's address and a refusal comes back unchanged, so their
  # errors reach a wallet.
  "VaultLedger"
  "VaultLoanLiens"
  # The NFT receive hooks every vault delegatecalls through its fallback, with
  # the read of a send that named a commitment, at the vault's address.
  "VaultNftArrival"
  # The listing-locker code every vault delegatecalls through its fallback, and
  # the locker itself: the indexer decodes their events, the app calls
  # `takeOutOfLocker` at the vault's address.
  "VaultListingLockers"
  "ListingEscrow"
  # #2399 — the Diamond PROXY itself. Not a facet: its fallback raises
  # `FunctionDoesNotExist()` for an unrouted selector, the revert a stale ABI
  # produces. Listed under `proxy` in diamond-facets.json, and the combined
  # Diamond ABI takes only its errors and events.
  "VaipakamDiamond"
)

# ── Stage every facet, publish only if ALL of them succeeded (#1893, Codex r1) ─
# The previous shape wrote each file into OUT_DIR as it went and `continue`d past
# a failure, so a FACETS entry naming a renamed or deleted contract left the
# bundle MIXED: earlier facets replaced, that one stale, later ones replaced, and
# `_source.json` never updated because the stamp is written after the loop.
#
# Note this is not the same as the build gate above — the build succeeds fine in
# this scenario. It is specifically a stale FACETS entry.
#
# Staged in a run-unique directory INSIDE OUT_DIR, never in a $TMPDIR
# directory (Codex #1897 r2). A temp dir is very often on a different
# filesystem from a mounted workspace, which turns every publish-time `mv` into
# copy-and-delete — so an interruption or a full disk mid-copy can leave an
# individual JSON TRUNCATED. That would be a worse failure than the mixed
# bundle this staging exists to prevent, and it would be a regression: the
# original `$out.tmp` sat beside its destination, so each replacement was an
# atomic same-filesystem rename.
#
# Staging in OUT_DIR keeps that atomicity by construction and still defers
# every rename until all inspects have succeeded, so both properties hold at
# once.
#
# Scope of the guarantee, stated precisely because an earlier revision of this
# very commit overclaimed it: this removes the partial publish caused by an
# EXPORT FAILURE, which is the reachable case, and no individual file can be
# left truncated. It does NOT make publication atomic as a set — a signal
# during the publish loop below can still mix generations, because shell
# cannot rename N files as one operation.
# RUN-UNIQUE, and inside OUT_DIR (Codex #1897 r3). The previous revision staged
# as `$OUT_DIR/<facet>.json.tmp` and swept `*.json.tmp` at startup — which meant
# a second concurrent export DELETED the first run's staged files. If that lands
# after the first has entered its publish loop, its next `mv` fails, `set -e`
# aborts it, and the bundle is left partially updated under the old stamp: the
# same mixed-generation outcome staging exists to prevent, reached from the
# other direction. The sweep I added to clear debris is what made it reachable.
#
# A subdirectory of OUT_DIR keeps the same filesystem — so publish-time `mv`
# stays an atomic rename rather than the copy-and-delete a $TMPDIR path would
# reintroduce (r2) — while being unique per run, so no export can see or delete
# another's files. Nothing here deletes a path it does not own.
#
# A hard-killed run leaves its `.stage.XXXXXX` behind, since the trap cannot
# fire. That is inert untracked debris rather than a corrupt bundle, and
# sweeping it automatically is exactly what caused this finding, so it stays a
# manual cleanup.
# The trap runs a FUNCTION NAME, never a string with the path interpolated into
# it (Codex #1897 r4). `trap "rm -rf '$STAGE_DIR'" EXIT` embeds the path in
# shell SOURCE, so a `CONTRACTS_PKG_DIR` containing a single quote — which the
# documented arbitrary-absolute-path override permits — either breaks the trap's
# syntax (exit 2, staging left behind, after a `Done.`) or injects commands into
# it. A function name is a fixed token; the path is only ever a quoted variable
# expansion inside the body, so nothing in it is ever parsed as code.
#
# The previous revision silenced SC2064 here to say "expand now, not at trap
# time". That reasoning was about WHEN the value is substituted and missed that
# substituting it at all is the hazard. Reading the variable at trap time is
# both safer and what we actually want.
#
# `--` guards a staging path that starts with a dash; the `-n` guard covers
# `mktemp` failing before STAGE_DIR is ever set, since the trap is armed first.
# Cleared BEFORE the trap is armed (Codex #1897 r5, P1). The `-n` guard below
# was added so arming the trap before `mktemp` would be safe — but
# `${STAGE_DIR:-}` reads an INHERITED export, so if the caller had `STAGE_DIR`
# in the environment and the script died before the assignment (a signal while
# `mktemp` blocks on a slow filesystem, or `mktemp` failing under `set -e`), the
# trap ran `rm -rf` on the CALLER'S directory.
#
# That is the guard creating the hazard it was written to prevent, and it is
# strictly worse than anything this script did before this PR: an arbitrary
# directory deletion, in a script whose documented `CONTRACTS_PKG_DIR` override
# already invites unusual environments. Clearing it first makes the guard mean
# what the comment always claimed — "not created yet" — rather than "whatever
# the environment says".
STAGE_DIR=''
_cleanup_stage() {
  if [ -n "${STAGE_DIR:-}" ]; then
    rm -rf -- "$STAGE_DIR"
  fi
}
trap _cleanup_stage EXIT
STAGE_DIR="$(mktemp -d "$OUT_DIR/.stage.XXXXXX")"

# shellcheck source=lib/contract-abi.sh
source "$SCRIPT_DIR/lib/contract-abi.sh"

echo "Exporting ABIs to $OUT_DIR"
fail=0
for facet in "${FACETS[@]}"; do
  # stderr is NOT discarded (#1893). It used to be, which turned every
  # failure into the same "run 'forge build' first" hint with the real
  # diagnostic thrown away. The build above has already succeeded by the
  # time we get here, so a failure now means the NAME is wrong — a contract
  # renamed or deleted while its entry stayed in FACETS — and forge says so.
  if ! contract_abi "$facet" > "$STAGE_DIR/$facet.json"; then
    echo "  ✗ $facet — no compiled ABI (renamed or removed? check the FACETS list)" >&2
    rm -f "$STAGE_DIR/$facet.json"
    fail=1
    # Deliberately `continue` rather than `break`: one run should name EVERY
    # bad entry, not just the first. Nothing has been published yet, so there
    # is no cost to finishing the sweep.
    continue
  fi
  echo "  ✓ $facet"
done

if [ "$fail" -ne 0 ]; then
  echo "" >&2
  echo "One or more facets failed to export — NOTHING was published." >&2
  echo "The bundle in $OUT_DIR is unchanged. Fix the FACETS entries named above and re-run." >&2
  exit 1
fi

# #4443 — write the shared errors and events once. Every facet inherits the
# platform's whole error and event list, so a whole `forge inspect` ABI per
# facet repeated that list about 160 times (86% of the bundle's bytes). The
# split rewrites each staged FACET file to its own entries (functions, and a
# constructor, receive or fallback where it has one) and writes the shared
# list to `_shared.json`; the package composes `XFacetABI` from the two, so
# callers see the same whole ABI. Standalone contracts and the proxy keep
# their whole ABI. Every step below reads the split form.
if ! node "$CONTRACTS_PKG_DIR/scripts/build-diamond-abi.mjs" --split --abi-dir "$STAGE_DIR"; then
  echo "" >&2
  echo "The facet ABIs could not be split — NOTHING was published." >&2
  exit 1
fi

# UX3-008 — build the combined Diamond ABI from the STAGED facets, before
# anything is published (#2392 r1). The generator also refuses an ABI file the
# manifest does not classify (or a manifest name with no file), so a facet
# added to FACETS but not to diamond-facets.json fails HERE rather than
# shipping a union that silently lacks it. The staged name starts with `_` so
# the classification check does not count it as a facet.
if ! node "$CONTRACTS_PKG_DIR/scripts/build-diamond-abi.mjs" \
     --abi-dir "$STAGE_DIR" --out "$STAGE_DIR/_diamondAbi.json"; then
  echo "" >&2
  echo "The combined Diamond ABI could not be built — NOTHING was published." >&2
  echo "Fix packages/contracts/scripts/diamond-facets.json (named above) and re-run." >&2
  exit 1
fi

# #3916 — the error catalogue, from the STAGED interfaces, before anything is
# published. Its "raised by" half needs the compiler's AST, so this builds src/
# once more with `--ast` (quick profile, about five minutes cold); its other
# half is the staged ABIs plus the hand-written errors/meanings.json. A new
# error with no meaning, a stale meaning, or a meaning file whose count of
# errors without a meaning is out of date stops the export here, with nothing
# written, the same way an unclassified facet does.
if ! node "$CONTRACTS_DIR/script/error-raisers.mjs" --build \
     --abi-dir "$STAGE_DIR" --write "$STAGE_DIR/_errorRaisers.json"; then
  echo "" >&2
  echo "The error raisers could not be derived — NOTHING was published." >&2
  exit 1
fi
if ! node "$CONTRACTS_PKG_DIR/scripts/build-error-catalogue.mjs" \
     --abi-dir "$STAGE_DIR" --raisers "$STAGE_DIR/_errorRaisers.json" \
     --out "$STAGE_DIR/_errorCatalogue.json"; then
  echo "" >&2
  echo "The error catalogue could not be built — NOTHING was published." >&2
  echo "Fix packages/contracts/errors/meanings.json (named above) and re-run." >&2
  exit 1
fi

# Every inspect succeeded and the union is built; publish the complete set.
# Same filesystem, so each rename is atomic and no reader can observe a
# half-written file. Facets, shared list, union and facet list land together.
for facet in "${FACETS[@]}"; do
  mv "$STAGE_DIR/$facet.json" "$OUT_DIR/$facet.json"
done
mv "$STAGE_DIR/_shared.json" "$OUT_DIR/_shared.json"
mv "$STAGE_DIR/_diamondAbi.json" "$CONTRACTS_PKG_DIR/src/diamondAbi.json"
mv "$STAGE_DIR/_errorRaisers.json" "$CONTRACTS_PKG_DIR/src/errorRaisers.json"
mv "$STAGE_DIR/_errorCatalogue.json" "$CONTRACTS_PKG_DIR/src/errorCatalogue.json"

# #4443 — one composed module per facet (`src/abis/facet/<Facet>.ts`), so a
# facet added or removed above gets its module written or deleted. A new
# facet still needs its line in the barrel, src/abis/index.ts.
if ! node "$CONTRACTS_PKG_DIR/scripts/build-diamond-abi.mjs" --facet-modules; then
  echo "The facet modules could not be written; the ABIs are published." >&2
  exit 1
fi

# #3951 — the preview gap list, from the same AST build the raisers just read
# and the catalogue just published. It also refuses a function comment that
# states something wrong (a statement, refusal, preview or event that does
# not exist); the ABIs above are already published either way.
if ! node "$CONTRACTS_DIR/script/check-function-comments.mjs" --write; then
  echo "" >&2
  echo "A function comment states something wrong (named above). The ABIs are published;" >&2
  echo "fix the comment and re-run the export, or node contracts/script/check-function-comments.mjs --write." >&2
  exit 1
fi

# The sidecar records the facet list this export ran with, and nothing
# else (#2343). It used to carry the exporting commit and a timestamp. Both
# changed on every export, so every ABI-touching merge conflicted every open
# branch that had also re-exported, on provenance and never on substance; and
# the commit was the pre-commit HEAD, so it lagged the change it described
# (#1642). Git records both facts exactly: the commit that last changed the
# bundle is `git log -1 -- packages/contracts/src/abis`.
cat > "$OUT_DIR/_source.json" <<EOF
{
  "facets": [$(printf '"%s",' "${FACETS[@]}" | sed 's/,$//')]
}
EOF
echo "  facet list -> $OUT_DIR/_source.json"
echo "  combined Diamond ABI -> $CONTRACTS_PKG_DIR/src/diamondAbi.json"
echo "  error catalogue -> $CONTRACTS_PKG_DIR/src/errorCatalogue.json (+ errorRaisers.json)"

# #4096 — alpha05 types the structs it builds from typed copies of the
# facets it calls with a struct (functions only). Regenerate them from the
# ABIs just published, so a struct change shows as a compile error in the
# app's own code rather than as a stale-module refusal in its typecheck.
ALPHA05_TYPED_GEN="$CONTRACTS_PKG_DIR/../../apps/alpha05/scripts/gen-typed-abis.mjs"
if [ -f "$ALPHA05_TYPED_GEN" ]; then
  node "$ALPHA05_TYPED_GEN"
  echo "  alpha05 typed ABI modules -> apps/alpha05/src/shared/abi/typed/"
fi

echo ""
echo "Done. Next steps:"
echo "  git diff packages/contracts/src/abis/   # review the change"
echo "  pnpm --filter @vaipakam/app exec tsc -b --noEmit   # confirm consumers still typecheck"
echo "  (cd apps/alpha05 && npm run -s typecheck)          # alpha05 structs against the new ABIs"
echo "  git commit -am 'Sync ABIs with contracts@$(git -C "$CONTRACTS_DIR" rev-parse --short HEAD 2>/dev/null || echo '<commit>')'"
