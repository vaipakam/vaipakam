/**
 * Diamond ABIs for the indexer Worker.
 *
 * Sourced from `@vaipakam/contracts/abis` — the same per-facet
 * JSONs the frontend reads, regenerated post-deploy by
 * `contracts/script/exportFrontendAbis.sh`. Stage 3 PR3 of the
 * Worker split (see `docs/DesignsAndPlans/Stage3WorkerSplitPlan.md`)
 * dropped the local `./abis/` copy that ops/hf-watcher carried in
 * favour of this single source of truth.
 *
 * Why these two facets specifically:
 *
 *   - `OfferCancelFacet` hosts
 *     `getOfferDetails(uint256) returns (LibVaipakam.Offer)`. The
 *     full facet ABI is re-exported (not just the one method)
 *     because viem's `readContract({ abi, functionName })` accepts
 *     any ABI containing the function; trimming would just be one
 *     more thing to forget on a future facet edit.
 *   - `LoanFacet` hosts
 *     `getLoanDetails(uint256) returns (LibVaipakam.Loan)` plus the
 *     loan-list helpers the indexer's catch-up walk relies on.
 *
 * (The wallet-scoped loan/claimable READ routes answer purely from D1 — #749 —
 * so the indexer doesn't need a `getUserPositionLoans` ABI here; the
 * authoritative on-chain verify lives in the FRONTEND, called with the user's
 * own RPC. `ERC721_OWNER_OF_ABI` is still used INDEXER-SIDE — in the cron
 * `refreshOfferDetails` stub-heal — to re-derive a stub offer's current
 * position-NFT holder, a missed-Transfer the stub couldn't match by tokenId.)
 *
 * Event signatures parsed via viem's `parseAbi` in `chainIndexer.ts`
 * stay inline because event routing uses topic-hash matching, not
 * positional decode — adding a new field to an event payload wouldn't
 * silently misalign the way struct returns can. (The historical
 * `Offer` tuple drift bug surfaced in ReleaseNotes-2026-05-05.md was
 * specifically a positional-decode issue; events are immune.)
 */

import {
  BasketFacetABI,
  OfferCancelFacetABI,
  LoanFacetABI,
  MetricsFacetABI,
  OfferBookFacetABI,
  SignedOfferFacetABI,
  VaultFactoryFacetABI,
} from '@vaipakam/contracts/abis';

export const DIAMOND_OFFER_DETAILS_ABI = OfferCancelFacetABI;

export const DIAMOND_LOAN_DETAILS_ABI = LoanFacetABI;

/** #4537 — hosts `getLoanCollateral(uint256)` / `getOfferCollateral(uint256)`,
 *  each answering the collateral kind (Single or Basket) and the basket's
 *  legs, which the collateral-legs lane reads (`collateralLegs.ts`). */
export const DIAMOND_BASKET_ABI = BasketFacetABI;

/** `MetricsFacet.getActiveLoansCount` — the chain's own active-loan
 *  total, read once per reconciliation pass as its cheap gate (#2101). */
export const DIAMOND_METRICS_ABI = MetricsFacetABI;

/** #1131 Rate Desk phase 3 — hosts `signedOfferFilledAmount(bytes32)`, the
 *  cumulative-fill ledger read the SignedOfferMatched handler block-pins for
 *  an idempotent absolute `filled_amount` write (the #760 pattern), and the
 *  ingest-gate views the POST /signed-offers route consults. Full facet ABI
 *  re-exported per the same rationale as the two above. */
export const DIAMOND_SIGNED_OFFER_ABI = SignedOfferFacetABI;

/** Hosts `settingsVersion(address)`: how many loosening changes a wallet's
 *  vault settings have had, which a signed order names. */
export const DIAMOND_VAULT_ABI = VaultFactoryFacetABI;

/** #3242 — hosts `getMinOfferAmount(address)`, the offer-book value floor in
 *  the lending token's own units, which the POST /signed-offers ingest gate
 *  applies to an order's smallest amount. */
export const DIAMOND_OFFER_BOOK_ABI = OfferBookFacetABI;

/** ERC-721 `ownerOf`. #3205: aim it at `positionNftForDiamond(diamond).nft`
 *  (`./positionNft`), the PositionNFT, never at the Diamond. Reverts on a
 *  nonexistent token; the caller catches and falls back. */
export const ERC721_OWNER_OF_ABI = [
  {
    type: 'function',
    name: 'ownerOf',
    stateMutability: 'view',
    inputs: [{ name: 'tokenId', type: 'uint256' }],
    outputs: [{ type: 'address' }],
  },
] as const;
