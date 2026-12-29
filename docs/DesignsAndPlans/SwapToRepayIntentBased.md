# T-090 v1.1 — Intent-Based Swap-to-Repay (Design)

**Card:** #389. **Parent umbrella:** #384. **Predecessor:** T-090 v1
(`SwapToRepayFacet` shipped as PRs #390 / #391 / #402 / #405 / #406 / #409
on 2026-06-06/07).

## 1. Problem

T-090 v1 ships `swapToRepayFull` / `swapToRepayPartial` against the
proven Phase 7a 4-DEX failover primitive (`LibSwap.swapWithFailover` →
0x Settler v2 / 1inch v6 / Uniswap V3 / Balancer V2). Atomic in one
block; capped at 3% slippage; matches the "click → done" UX.

The atomic AMM-route works well for small-to-medium swaps in liquid
pairs. It gets uncomfortable in three corners:

1. **Large swaps in middle-liquidity pairs** — the 3% cap is binding,
   but the realized price is 100-300 bps worse than what a solver-based
   protocol could deliver. The borrower either eats the worse price or
   waits for the cap to widen.
2. **Fee-enforced tokens** — USDT-style transfer fees, tokenized stocks
   with notional rebases — get poorly modelled by AMM routes. Solver
   protocols quote the actual delivered amount, not the swap-line
   notional.
3. **MEV exposure** — the AMM swap's calldata is public the moment the
   borrower submits, making them sandwich-bait on illiquid pairs.
   Solver protocols hide intent behind a commit-then-fulfil pattern.

For the borrower categories that hit these corners, paying a 1-2 minute
settlement wait in exchange for solver-guaranteed pricing is the better
trade. That's what v1.1 adds.

## 2. Scope

v1.1 introduces an **intent-based** sibling entry point on the
swap-to-repay surface, NOT a replacement of v1. Both surfaces coexist.
The borrower picks per-transaction:

- **Atomic** (v1) — instant settlement, AMM route via
  `LibSwap.swapWithFailover`, 3% slippage cap. Default for most flows.
- **Best-price intent** (v1.1) — 1-2 minute settlement wait, solver-
  guaranteed execution price (no slippage cap because the solver's
  fillment is the price), MEV-resistant. Right for size + illiquid
  pairs.

Mode is a UX toggle in the dapp. On-chain, the two surfaces use
different entry points and different settlement hooks; they share the
post-swap settlement waterfall (treasury cut + lender vault credit +
borrower surplus to EOA + claim slots + Repaid transition + LIF rebate
+ prepay-listing cleanup + position-NFT flip + reward close).

## 3. Existing primitives the v1.1 path can reuse

- `LibAuth.requireBorrowerNftOwner` — same authority root.
- `LibSettlement.computeRepayment` — same immutable settlement plan.
- `LibEntitlement.{settlementInterest, splitTreasury}` — same waterfall.
- `LibPrepayCleanup.clearActiveListing` — same listing teardown.
- `LibVPFIDiscount.settleBorrowerLifProper` — same LIF settlement.
- `LibInteractionRewards.closeLoan` — same reward close.
- `LibFacet.{getOrCreateVault, getTreasury}` — same vault routing.
- `VaultFactoryFacet.vaultWithdrawERC20` — same collateral pull.

The full settlement waterfall is identical between v1 and v1.1 — only
the swap step differs. The new code is concentrated in the
intent-commit / intent-fulfilment surface, not in the financial logic.

## 4. Intent-backend candidates

Three production-grade intent-settlement protocols are viable for v1.1.
Each has a different model for "the borrower commits, a solver fills,
the protocol settles." All three are mainnet-live with measurable
solver competition.

### 4.1 1inch Fusion (V2)

**Model:** Borrower signs a Fusion order off-chain. Resolvers (1inch's
solver set) compete in a Dutch auction to fill the order at the best
price. On fill, 1inch's `Settlement` contract atomically transfers the
maker asset out of the borrower's wallet and credits the taker asset to
a configurable recipient.

**Integration shape for Vaipakam:** the diamond is the Fusion order
`maker`, `recipient`, AND `postInteraction` target — see §5.1 for
the final architecture. The diamond signs the orderHash via ERC-1271
(no borrower-side off-chain signature needed). On fill, Fusion's
`Settlement` contract transfers the principal to the diamond and
calls `diamond.postInteraction(...)` atomically, which runs the
full settlement waterfall inside the solver's fill tx. (Earlier
revisions of this section described a "vault as maker, diamond as
passive recipient" shape; that was rejected during Codex round-1
review — it left the orderHash → loanId binding unenforceable, the
balance-delta finalize step racy, and the cross-loan substitution
vector open. The final architecture closes all three.)

- **Settlement window:** 1-3 minutes typical; configurable per order.
- **Solver depth:** 30+ resolvers, large overlap with 1inch v6 routes.
- **Failure mode:** if no resolver fills before the auction ends, the
  order expires on Fusion's orderbook (it becomes unfillable). The
  diamond's commit slot does NOT auto-clear — Fusion's expiry is
  external orderbook state that doesn't mutate Vaipakam storage. A
  follow-up `cancelSwapToRepayIntent` (borrower, immediately after
  deadline) or `cancelExpiredIntent` (anyone, after 24h grace) is
  what actually clears the commit, frees the custodial collateral,
  and decrements the aggregate allowance. See §5.5.
- **Integration cost:** moderate. Need to build the order off-chain
  (1inch SDK), commit to the diamond, observe fill via event, run the
  settlement waterfall in the same tx as the fill (via a callback the
  diamond exposes to 1inch's Settlement).
- **Trust assumptions:** 1inch's resolver set; the Fusion contracts are
  audited and have been mainnet-live since 2023.

### 4.2 CoWSwap (CoW Protocol)

**Model:** Borrower signs a CoW order off-chain. CoW's solver auction
batches orders across users and finds coincidence-of-wants matches
(borrower's collateral could be swapped against another user wanting
the inverse, no AMM hop needed). On fill, CoW's `GPv2Settlement`
contract executes the batch.

**Integration shape:** very similar to Fusion — order built off-chain,
`recipient` is the diamond, fill happens in CoW's settlement contract.
Key difference: CoW orders are *batched*; the solver round happens
every ~30 seconds.

- **Settlement window:** 30 seconds to 5 minutes; predictable batch
  cadence rather than a continuous Dutch auction.
- **Solver depth:** 30+ solvers; better for stable-pair swaps where
  CoW matches dominate; comparable to Fusion for general AMM-backed
  pairs.
- **Failure mode:** if no solver matches within a few batches, the
  order's `validTo` deadline expires; same cancel-and-retry pattern as
  Fusion.
- **Integration cost:** moderate. CoW SDK + `GPv2Settlement` recipient
  pattern. CoW also has a partner program with rebates on fees, which
  could offset Vaipakam's treasury cut.
- **Trust assumptions:** CoW's solver set; CoW contracts audited and
  mainnet-live since 2022.

### 4.3 UniswapX

**Model:** Borrower signs a Permit2-style order. Fillers compete in a
Dutch auction. The reactor contract executes the fill, calling an
optional `IReactorCallback.reactorCallback` on the borrower-specified
callback target during the fill. This callback is where Vaipakam would
run the settlement waterfall.

**Integration shape:** the diamond becomes the `output recipient` AND
optionally the callback target. The borrower's collateral is pulled via
Permit2; the diamond's callback receives the principal and runs the
waterfall before the reactor's solvency check.

- **Settlement window:** typically 30 seconds to 2 minutes.
- **Solver depth:** Uniswap's fillers; growing but smaller than Fusion's
  set as of late 2025.
- **Failure mode:** no-fill → order expires by deadline. Same recovery
  pattern.
- **Integration cost:** higher. The reactor callback pattern means
  Vaipakam writes a `IReactorCallback`-compatible facet that handles
  edge cases (callback runs *during* the reactor's fill, in a
  reentrancy-locked context the diamond must coordinate with).
- **Trust assumptions:** Uniswap's Permit2 + reactor; audited by
  Cantina, mainnet-live since 2023.

### 4.4 Recommendation

**Default pick: 1inch Fusion** for v1.1. Three reasons:

1. Vaipakam already integrates 1inch v6 in the atomic path
   (`OneInchAggregatorAdapter`). The team's familiarity with the 1inch
   API surface + the existing quote-proxy worker (`apps/agent/src/
   quoteProxy.ts → /quote/1inch`) flatten the integration ramp.
2. Fusion's solver set is the deepest of the three for the generic
   ERC-20 ↔ ERC-20 pairs Vaipakam loans use.
3. Fusion's `LimitOrderProtocol` natively supports the
   `postInteraction` callback the diamond needs to run the
   settlement waterfall atomically with the fill (see §5.1).
   Combined with diamond-as-maker + ERC-1271 binding, this gives
   single-tx settlement without writing a separate `IReactorCallback`
   interface like UniswapX would require — the audit surface stays
   contained to one Fusion-defined hook signature.

(An earlier revision of this section recommended Fusion because the
diamond could be a passive recipient with a separate finalize step.
That was rejected during Codex round-1 review — passive-receive left
the orderHash → loanId binding unenforceable + a fill-vs-finalize race
window open. The final architecture uses Fusion's postInteraction
hook, which is still Fusion-native + still simpler than UniswapX's
custom callback, just not passive.)

The doc treats Fusion as the default and Sub 1's contracts as
Fusion-shaped. CoWSwap and UniswapX stay viable as v1.2 or later if
Fusion underperforms in production.

## 5. On-chain shape (Fusion default)

### 5.1 New facet: `SwapToRepayIntentFacet`

Lives at `contracts/src/facets/`. The facet uses Fusion's native
**postInteraction hook** so the swap fill, the principal delivery,
and the full settlement waterfall all execute atomically inside the
solver's fill transaction — there is no separate finalize step,
no idle window between fill and waterfall, no fill-vs-cancel race.

Eligibility (mirrors v1's `SwapToRepayFacet` gating exactly):

- Caller of `commit`: current borrower-position-NFT owner. NFT
  authority gates every borrower-facing surface across Vaipakam.
- Loan shape: ERC20-on-ERC20 only. **NFT-collateral loans are out
  of scope** — those are handled by T-086 prepay-listing (Seaport
  flow), not by swap-to-repay v1 or v1.1.
- Both legs Liquid (Chainlink feed + v3-style AMM pool + $1M volume).
  **Illiquid ERC20 collateral is rejected at commit** with
  `UnsupportedLoanShape` — Fusion solvers can't price illiquid assets
  reliably. Illiquid ERC20 loans fall back to the existing illiquid
  paths (HF-liquidation transfers collateral in-kind to the lender;
  time-default same; direct-repay with the borrower paying
  principal-asset out of pocket).
- Lender-self-repay guard: caller ≠ current lender-NFT holder AND
  caller ≠ `loan.lender`.
- Active status only, not past `endTime + gracePeriod`.

Phase 1 surface — three external entry points:

- **`commitSwapToRepayIntent(uint256 loanId, FusionOrderParams calldata params)`** —
  Borrower-NFT-owner-only. The `params` struct carries every
  *structurally-fixed* field the borrower controls — deadline,
  takerAmount, salt, extension references — but NOT `makerAmount`,
  which is finalized by the diamond after the collateral withdraw
  resolves the fee-on-transfer delta (Codex round-5 P1 #1). Sequence
  (note: collateral withdraw moved EARLIER, before the orderHash is
  finalized):
  1. Verify all eligibility gates above.
  2. Verify `params.maker == address(this)`, `params.recipient ==
     address(this)`, `params.makerAsset == loan.collateralAsset`,
     `params.takerAsset == loan.principalAsset`, `params.deadline >=
     block.timestamp + cfgIntentMinAuctionSeconds`, `params.deadline
     <= block.timestamp + cfgIntentMaxAuctionSeconds`, **AND
     `params.deadline <= loan.endTime + gracePeriod` (Codex round-5
     P2 #5 — cap intent deadline at the default boundary so the
     loan can never be settled-as-Repaid via intent fill after the
     time-default window has closed)**.

     **Fusion-binding checks (Codex round-8 P1 #1 + P1 #4 + P1 #5)** —
     `params.makerTraits` is the source of truth for hooks +
     expiry in 1inch LOP v4; `params.deadline` alone isn't enforced
     by Fusion. Required `makerTraits` bits:
     - `makerTraits.hasExtension()` must be SET; and the low 160
       bits of `params.salt` must equal
       `uint160(uint256(keccak256(params.extension)))`. v4's protocol
       only accepts the extension bytes when both conditions hold;
       otherwise the extension is silently ignored.
     - `makerTraits.hasPreInteractionCall()` must be SET. Without it
       Fusion never calls `preInteraction`, leaving the transient
       baseline at zero and `actualDelivered` artificially huge in
       postInteraction. The extension bytes must encode the
       diamond's address as the preInteraction target.
     - `makerTraits.hasPostInteractionCall()` must be SET. Same logic
       — the extension bytes must encode the diamond's address as the
       postInteraction target.
     - `makerTraits.expiration()` (the lo-40 expiry slot in
       `makerTraits`) must equal `params.deadline`. Fusion's
       protocol checks `block.timestamp <= makerTraits.expiration()`
       on fill; the borrower-supplied `params.deadline` is only the
       Vaipakam-side gate. Mismatch would let a fill land past our
       `params.deadline` even though Fusion happily accepts.
     - `makerTraits.usePermit2()` must be CLEAR (Codex round-10 P2 #3
       — the diamond approves Fusion's `LimitOrderProtocol` directly
       in step 10 via standard ERC20 allowance; if `usePermit2` is
       set, Fusion would try to pull the maker asset through
       Permit2 instead, and the fill becomes unexecutable because
       the diamond never authorized a Permit2 transfer).
     - `makerTraits.allowPartialFills()` must be CLEAR (Codex
       round-10 P2 #4 — a first partial fill would settle the loan
       atomically (clearing `orderHashToLoanId` + `intentCommits`)
       while 1inch's protocol still tracks a nonzero remaining
       amount. Subsequent resolver attempts against that remaining
       slice skip the ERC-1271 check in v4 (cached) and only fail
       inside `postInteraction` — borrower's collateral is gone but
       Fusion still has a "live" partial). Atomic single-fill is
       safer; partial-fill support is a v1.2 design effort.
     - `makerTraits.allowMultipleFills()` must be CLEAR (same
       reason — round-10 P2 #4; multi-fill would let the same
       cleared-from-storage order be re-filled even after the
       loan is Repaid).
     Revert `IntentMakerTraitsMismatch(reason)` for any of these.

     Revert `IntentOrderFieldsMismatch(field)` on any mismatch above.
     Note: `makerAmount` is NOT validated here — it's finalized at
     step 9 after the collateral withdraw measures the actual
     received amount.
  3. (DEFERRED to step 9) — orderHash computation moves to *after*
     the collateral withdraw resolves the fee-on-transfer / rebasing
     delta. The borrower-controlled fields are now validated; the
     final orderHash will be computed once the diamond knows the
     actual maker amount it can offer Fusion.
  4. **Pre-commit HF gate** (Codex round-2 P1 #2 first half): compute
     the loan's live health factor via `RiskFacet.calculateHealthFactor`.
     Revert `IntentBlockedHFTooLow(currentHF, minHF)` if HF <
     `cfgIntentMinCommitHF` (default 1.2e18 = 120%). This blocks
     an already-stressed borrower from using intent as a stall
     tactic during a collateral price drop; lender exposure is
     bounded because borrowers near liquidation can't enter the
     intent surface at all.
  5. No-double-commit guard: revert `IntentAlreadyCommitted(loanId)`
     if `s.intentCommits[loanId].orderHash != 0`.
  6. **OrderHash uniqueness** (Codex round-2 P1 #6): revert
     `IntentOrderHashAlreadyInUse(orderHash)` if
     `s.orderHashToLoanId[orderHash] != 0`. Prevents a second loan
     from clobbering the first's reverse-index mapping.
  7. minOutput floor: compute `floor = lenderLeg + treasuryLeg +
     calculateLateFee(loan, block.timestamp)` (Codex round-10 P1
     #5 — see §5.1 postInteraction step 4 for the rationale on
     why `getPrepayContext` alone underprices the floor).
     `lenderLeg + treasuryLeg` from
     `IVaipakamPrepayContext.getPrepayContext(loanId, block.timestamp)`,
     `calculateLateFee` from `LibVaipakam`.
     **Floor is denominated in the loan's PRINCIPAL asset** — it's
     the amount that needs to come back from the swap to cover the
     debt (Codex round-3 P1 #1). Compared against
     **`params.takerAmount` (principal side)**, NOT a collateral-side
     amount:
     ```
     required = floor × (10_000 + cfgIntentMinOutputBufferBps) / 10_000
     if (params.takerAmount < required) revert IntentMinOutputBelowFloor(params.takerAmount, required);
     ```
     This is unit-safe across any collateral/principal pair with
     mismatched prices or decimals — the comparison is principal-
     vs-principal.
     **#2322 — this `required` is now the input to the lot, not the
     final gate.** The lot (`makerAmount`) is exactly the least
     collateral whose slippage-capped oracle value covers `required`
     (`LibSaleSizing.sizeSale` (renamed from `LibSwapToRepaySizing` in #2795), shared with the direct close),
     and the gate is `params.takerAmount >= floor(lot)` — the lot's OWN
     slippage-capped value, which is always `>= required` and exceeds it
     when collateral granularity makes the smallest covering lot worth
     more. Clients should read both figures from
     `previewSwapToRepayIntentLot(loanId) -> (lot, minTakerAmount)`
     rather than recompute `required`. The preview reverts
     `IntentSurfaceDisabled` while `cfgIntentSwapToRepayEnabled` is off,
     as the commit does, so a disabled deployment never gets a quote. The
     commit and the preview also ask the holder-step rule the fill's grant
     is held to (`LibHolderStepGuard`, asked in `LibIntentCommit.register`,
     the one writer of an order): while the borrower side is newly held or
     its account is locked no order is posted, so an order that stands can
     be filled when posted. A grace-period order by anyone is a forced
     close and never waits. The original text said "the floor
     check has no opinion on `makerAmount`"; since #2322 the two are
     linked through the lot.
  8. Pull the **lot** — the debt-sized amount step 7 computed (#2322),
     never the whole `loan.collateralAmount` — from the borrower's vault
     into the diamond's custodial slot via
     `VaultFactoryFacet.vaultWithdrawERC20`, after decrementing the loan's
     collateral lien by that same lot (the chokepoint guard would otherwise
     refuse to move liened collateral). The rest of the collateral never
     leaves the vault and stays liened for the whole auction, and the
     borrower position NFT is locked (`LockReason.SwapToRepayIntent`) so
     the holder whose vault keeps that remainder cannot change before
     settlement. **Use balance-delta accounting**:
     ```
     decrementCollateralLien(loanId, lot);
     before = collateralToken.balanceOf(address(this));
     vaultWithdrawERC20(loan.borrower, collateralToken, lot);
     received = collateralToken.balanceOf(address(this)) - before;
     ```
     **Reject fee-on-transfer / rebasing collateral at this point**
     (Codex round-6 P1 #4 + P1 #2): revert
     `IntentCollateralFeeOnTransferUnsupported(received, lot)`
     if `received != lot`. Two reasons this rejection is the right call:
     1. If `received < lot`, cancel would only return `received` to the
        vault, leaving the loan Active with a `loan.collateralAmount`
        that liquidation / time-default / partial-withdraw would try to
        draw from a vault that no longer holds it. Every downstream
        invariant breaks.
     2. If we updated `loan.collateralAmount` down to match at commit
        time, repeated commit-cancel cycles on the same loan would drain
        the collateral via fee accrual, forcing the borrower's HF into
        liquidation territory by their own actions. Borrower-controlled
        foot-gun.
     v1.1 motivates fee-on-transfer support on the **PRINCIPAL**
     side (Fusion delivers actual amounts, not notional); the
     collateral side is rejected here. Future v1.2 can revisit if
     fee-on-transfer collateral demand emerges. Borrowers with
     fee-on-transfer collateral still have the atomic v1
     `swapToRepayFull` path available.

     After the rejection check passes, `custodialCollateral =
     received`, which equals the lot. Every downstream reference to
     `custodialCollateral` (the order's `makerAmount`, cancel's return
     and lien restore, the fill residual, the aggregate allowance) means
     the lot — NOT `loan.collateralAmount`, which still counts the
     remainder in the vault. (Before #2322 the whole collateral was
     pulled, so the two were equal and this text said so.)

  9. **Construct and register the final Fusion order** (Codex round-5
     P1 #1). Build the full order struct with `makerAmount =
     custodialCollateral` (the actual received amount, NOT
     `loan.collateralAmount`):
     ```
     finalOrder = FusionOrder({
       maker: address(this),
       recipient: address(this),
       makerAsset: loan.collateralAsset,
       makerAmount: custodialCollateral,     // ← actual, not requested
       takerAsset: loan.principalAsset,
       takerAmount: params.takerAmount,
       deadline: params.deadline,
       salt: params.salt,
       makerTraits: params.makerTraits,      // Codex round-11 P1 #5
       extension: params.extension,
     });
     orderHash = fusion.hashOrder(finalOrder);  // canonical Fusion hash
     ```
     Register `orderHash` in `intentCommits[loanId].orderHash` AND
     `orderHashToLoanId[orderHash] = loanId`. This is the hash the
     diamond's ERC-1271 blesses. Without this step, the diamond
     would advertise a maker amount it doesn't hold — fee-on-transfer
     fills would revert mid-execution or Fusion would refuse to
     accept the order. The reverse-index uniqueness check from
     round-2 P1 #6 still applies: revert
     `IntentOrderHashAlreadyInUse(orderHash)` if the slot is
     non-zero.

  10. Aggregate-allowance management (Codex round-2 P2 #7): per-token
     `s.intentAggregateAllowance[token]` counter tracks the sum of
     all live custodial collaterals per collateral token. Add
     `custodialCollateral` (NOT `loan.collateralAmount`) to the
     aggregate and reapprove Fusion's `LimitOrderProtocol` (per Codex round-7 P1 #1 — Fusion is
built on the 1inch Limit Order Protocol, not the 0x Settler model;
the maker's allowance recipient is the `LimitOrderProtocol` contract
address itself, NOT a separate `ALLOWANCE_TARGET` like 0x v2 uses) to the new
     aggregate (zero-then-set for USDT). On fill / cancel, subtract
     consumed amount + remaining custodial from the aggregate and
     reapprove to the new lower aggregate. This serializes correctly
     across multiple concurrent intents on the same collateral token
     — no allowance can be reduced below the sum of outstanding
     maker amounts.
  11. Record `intentCommits[loanId]` with all the §5.2 storage
     fields:
     ```
     s.intentCommits[loanId] = SwapToRepayIntentCommit({
       orderHash:           orderHash,
       deadline:            params.deadline,
       makerAmount:         custodialCollateral,
       takerAmount:         params.takerAmount,
       salt:                params.salt,
       makerTraits:         params.makerTraits,
       extensionHash:       keccak256(params.extension),
       custodialCollateral: custodialCollateral,
       committedByForRecord: msg.sender,
       lopAtCommit:         s.cfgFusionLimitOrderProtocol  // Codex round-11 P1 #2
     });
     s.orderHashToLoanId[orderHash] = loanId;
     s.intentExtensionBytes[keccak256(params.extension)] = params.extension;
     ```
     **Increment the live-commit counter** (Codex round-11 P1 #2):
     `s.intentLiveCommitCount += 1`. The setter
     `setFusionLimitOrderProtocol` reads this for the
     "rotation-while-commits-live" block (§5.6). Decremented in
     postInteraction step 8 (fill) + both cancel paths (§5.5) +
     every force-cancel path (§5.8 layer 2).

     Emit `SwapToRepayIntentCommitted(loanId, orderHash, takerAmount,
     custodialCollateral)`.

- **`postInteraction(...)`** — *Called by Fusion's `LimitOrderProtocol`
  during the fill transaction*, NOT externally callable by users.
  Marked `nonReentrant` against the diamond's standard reentrancy
  guard (Codex round-2 P1 #9 — without it a callback-capable token
  or malicious recipient could reenter the diamond mid-settlement).
  Sequence:
  1. **Reverse-index lookup first** (Codex round-11 P1 #7 — the
     round-10 step ordering had this swapped; step 1 read
     `intentCommits[loanId].lopAtCommit` but `loanId` was only
     derived in step 2, so step 1 would have read `loanId == 0`'s
     empty slot and rejected every legitimate fill). Derive
     `loanId = s.orderHashToLoanId[orderHash]`. Revert
     `IntentNotRegistered(orderHash)` if zero.
  2. **Authorized-caller check** (Codex round-2 P1 #5 + round-10
     P1 #6): revert
     `IntentPostInteractionUnauthorized(msg.sender)` unless
     `msg.sender == s.intentCommits[loanId].lopAtCommit` (the
     LOP address the commit was pinned to — NOT
     `s.cfgFusionLimitOrderProtocol` which might have rotated).
     The protocol address is recorded as a top-level slot in
     `LibVaipakam.Storage` (NOT inside `ProtocolConfig` — Codex
     round-8 P1 #8; nested-struct append would shift slots after
     `protocolCfg` and corrupt deployed state) at deploy
     and admin-rotatable via `ConfigFacet.setFusionLimitOrderProtocol`.
     Without this check any external caller could supply
     attacker-chosen `consumed`/`delivered` and trick the diamond
     into settling the wrong loan against unrelated principal-token
     balance.
  3. **Measure actual principal received via transient-storage
     baseline** (Codex round-5 P1 #2 + round-6 P1 #3). For
     fee-on-transfer or rebasing principal tokens, Fusion's
     `delivered` argument is the protocol/order amount, NOT proof
     the diamond's principal balance grew by that much.

     **The baseline comes from Fusion's `preInteraction` hook**, NOT
     ERC-1271's `isValidSignature` (Codex round-7 P1 #6). The 1inch
     `LimitOrderProtocol` calls `isValidSignature(orderHash, sig)`
     via **staticcall** for contract-order signature verification —
     `tstore` inside would revert / return invalid and every Fusion
     fill for the diamond maker would become unfillable. ERC-1271
     therefore stays pure (only does the orderHash binding check
     against `orderHashToLoanId` and returns the magic value).

     Fusion's `preInteraction(...)` hook is the right place: it's a
     normal CALL (not staticcall), runs BEFORE the maker→taker token
     transfer, and Fusion's protocol exposes it via the
     `IPreInteraction` interface the diamond implements. The
     diamond's `preInteraction` writes the principal-balance baseline
     to transient storage keyed by orderHash, with the same
     `msg.sender == cfgFusionLimitOrderProtocol` auth check
     `postInteraction` uses:
     ```
     // preInteraction (Fusion calls via CALL, pre-transfer):
     uint256 loanId = s.orderHashToLoanId[orderHash];
     if (loanId == 0 || s.intentCommits[loanId].orderHash != orderHash)
       revert IntentPreInteractionUnknownOrder(orderHash);
     // Codex round-11 P2 #6 — check against the PINNED LOP for this
     // commit, not the global config (same rationale as the
     // postInteraction auth check at round-10 P1 #6):
     if (msg.sender != s.intentCommits[loanId].lopAtCommit)
       revert IntentPreInteractionUnauthorized(msg.sender);
     address principal = s.loans[loanId].principalAsset;
     uint256 baseline = IERC20(principal).balanceOf(address(this));
     assembly { tstore(orderHash, baseline) }
     ```
     Then `postInteraction` (called AFTER the transfer) reads the
     baseline back and computes the actual delta:
     ```
     assembly { baseline := tload(orderHash) }
     actualDelivered = principalToken.balanceOf(address(this)) - baseline;
     // Clear the slot so a future reuse can't read stale baseline:
     assembly { tstore(orderHash, 0) }
     ```
     Transient storage is the right primitive: per-tx-scoped (the
     fill tx is the only tx that uses the slot), free at tx-end
     (no permanent storage growth), and safe against re-entrancy
     within the same tx. Sub 1 should use the EIP-1153 mnemonic if
     Solidity gains a syntactic wrapper for it; otherwise inline
     assembly per the snippet above. Use `actualDelivered` (NOT
     Fusion's `delivered` arg) for the floor check and the
     waterfall.

     **Outgoing-transfer fee scope (Codex round-7 P1 #3 + round-8
     P1 #6).** If the principal token also charges a fee on the
     diamond → lender vault / treasury transfers later in the
     waterfall, the lender's vault credit will be smaller than
     `lenderLeg` from `getPrepayContext`. This is **identical to
     v1's behaviour** — `swapToRepayFull` and `RepayFacet.repayLoan`
     use the same `safeTransfer` calls and have the same exposure.

     **Round-7's claim that the upstream "Liquid leg" gate
     (`OracleFacet._checkLiquidity`) filters fee-on-transfer
     principal was wrong (round-8 P1 #6)** — the Liquid check only
     verifies fresh oracle pricing + AMM floor-size slippage; it
     doesn't do a transfer round-trip / symmetry probe. A
     fee-on-transfer principal token CAN pass Liquid today.

     > **Superseded by #4572.** The token lists below are removed: they
     > conflicted with the no-asset-gating rule (PLT-123), and the route
     > measures every amount it moves (the lot at the fill's pre-hook, the
     > proceeds at its post-hook against the floor, each payout leg), with
     > fee-on-transfer and rebasing tokens tested through commit, fill and
     > settlement. The paragraph is kept as the record of the old design.

     v1.1 closes this with a **token allowlist** the admin maintains:
     `cfgIntentAllowedPrincipalTokens[token] => bool` (and the
     mirrored `cfgIntentAllowedCollateralTokens[token]` — both
     legs need explicit allow). Commit (§5.1 step 1 eligibility
     gate) reverts `IntentTokenNotAllowed(token)` for any token
     whose allowlist slot is false. Default-OFF on every token at
     deploy; admin adds tokens post-deploy after operator-side
     verification of non-fee-on-transfer + non-rebasing behaviour
     (deploy ops includes a `cast send`-style transfer round-trip
     probe to confirm before adding). The pattern is the same
     "explicit-allow, audited-additions" model `cfgAllowedAggregators`
     uses for the Phase 7a adapter set.

     The token allowlist also obsoletes the round-6 P1 #4
     "reject fee-on-transfer collateral via balance-delta probe at
     commit" — that fix becomes a defense-in-depth backup; the
     allowlist is the primary gate.
  4. **Live floor re-check** (Codex round-2 P1 #8 + round-10 P1 #5).
     *#2740: the sale legs are now the full-repayment split, late fee
     included, so the floor below is `LibCollateralSettlement.liveFloor`
     and the fill checks it once, in the settlement waterfall that pays
     out. The separate re-check described here was retired.*
     recompute the live floor including late fees, since
     `IVaipakamPrepayContext.getPrepayContext` currently uses
     `LibCollateralSettlement.principalPlusAccruedInterest` plus
     `treasuryAndPrecloseFee` and does **NOT** add
     `LibVaipakam.calculateLateFee`. For intents committed before
     `endTime` but filled after, the late fee is non-zero in
     `LibSettlement.computeRepayment`'s actual settlement math, but
     would be missing from `getPrepayContext`'s output. The floor
     check must add it explicitly:
     ```
     PrepayContext pctx = IVaipakamPrepayContext(this).getPrepayContext(loanId, block.timestamp);
     uint256 lateFee = LibVaipakam.calculateLateFee(loan, block.timestamp);
     uint256 liveFloor = pctx.lenderLeg + pctx.treasuryLeg + lateFee;
     ```
     Revert `IntentDeliveredBelowLiveFloor(actualDelivered,
     liveFloor)` if `actualDelivered < liveFloor`. Fusion's
     contract reverts the fill on our revert, the borrower's
     collateral stays in custody, and the borrower can cancel +
     retry with a higher committed takerAmount. The same
     `+lateFee` augmentation applies to the COMMIT-time floor
     check (§5.1 step 7) so a borrower can't commit a takerAmount
     that wouldn't cover the late fee.
  5. **Residual: vault-deposit AND claim-record, both required**
     (Codex round-8 P1 #3 corrected by round-10 P1 #2). The
     round-8 fix went too far in the OTHER direction — it removed
     the vault deposit AND relied on the canonical waterfall's
     claim-record. But `ClaimFacet.claimAsBorrower` pays ERC20
     borrower claims by WITHDRAWING `claim.amount` FROM
     `loan.borrower`'s vault. After step 8 of commit moved the
     custodial amount into diamond custody (the debt-sized lot since
     #2322 — the rest of the collateral never left the vault — and the
     whole `loan.collateralAmount` before it) and the swap consumed
     only `consumed`, the fill residual is in DIAMOND custody — NOT the
     vault. Recording a claim without the underlying
     tokens in the vault would make `claimAsBorrower` revert at
     withdraw time.

     So the residual handling is two atomic operations:
     (a) **Deposit residual to the vault — two on-chain operations**
         (Codex round-11 P1 #1 — `LibVaipakam.recordVaultDeposit`
         at `LibVaipakam.sol:4997-5003` ONLY updates the
         protocol-tracked-balance counter; it does NOT move tokens.
         The existing vault-credit pattern in `LibPrepayCleanup` etc.
         calls `safeTransfer` first, then `recordVaultDeposit`).
         The hook does:
         ```
         IERC20(loan.collateralAsset).safeTransfer(
           VaultFactoryFacet(this).vaultOf(loan.borrower),
           residual
         );
         LibVaipakam.recordVaultDeposit(
           loan.borrower,
           loan.collateralAsset,
           residual
         );
         ```
         First call moves the tokens from diamond → vault address;
         second updates the protocol-tracked-balance counter so
         `ClaimFacet.claimAsBorrower`'s withdraw-from-vault math
         lines up.
     (b) **Let the canonical waterfall record the claim** by
         passing `actualCollateralConsumed = consumed`. The
         waterfall's existing `claim = loan.collateralAmount -
         consumed` then matches the deposit from step (a).
     Both are needed together; either alone breaks the invariant.

     **Surplus principal** (delivery above lender + treasury)
     still routes to the **current borrower-NFT-owner's EOA** —
     mirrors v1's borrower-friendly pattern; principal-side
     surplus doesn't suffer from the same vault-deposit issue
     because the EOA holds tokens directly, not via a vault.
  6. Run the canonical settlement waterfall using the same Lib calls
     as v1's `swapToRepayFull`, **with `actualCollateralConsumed =
     consumed`** (the real Fusion-consumed amount; Codex round-8 P1
     #3 supersedes the round-4 P1 #4 "= loan.collateralAmount"
     override). The waterfall's existing claim-record branch handles
     residual cleanly: `claim = loan.collateralAmount - consumed`
     lands in the borrower's claim slot, withdrawable via
     `claimAsBorrower`. The round-4 "double-credit" concern doesn't
     apply now that step 5 no longer pre-credits the residual.
     That claim is exactly what the vault holds for the loan: the part
     of the collateral the commit never took plus the fill residual.
     So the collateral lien is **topped up to cover it** — by
     `claim − (amount still liened)`, never by the whole claim, since
     the never-taken remainder stayed liened throughout (#2322) — and
     a zero claim tombstones the lien row. The borrower-position lock
     taken at commit is released here.
  7. Decrement the per-token aggregate allowance by
     `(custodialCollateral)` from `s.intentAggregateAllowance[token]`
     (custodial slot fully consumed for this loan — step 5 vault-
     credited any unconsumed portion, step 6 settled the rest).
     Reapprove Fusion's `LimitOrderProtocol` (per Codex round-7 P1 #1 — Fusion is
built on the 1inch Limit Order Protocol, not the 0x Settler model;
the maker's allowance recipient is the `LimitOrderProtocol` contract
address itself, NOT a separate `ALLOWANCE_TARGET` like 0x v2 uses) to the new lower aggregate.
  8. Clear `intentCommits[loanId]` and `orderHashToLoanId[orderHash]`.
  9. Emit `SwapToRepayIntentFilled(loanId, orderHash, consumed,
     delivered, residualRefunded)`.
  All atomic in one tx — fill + waterfall + cleanup.

- **`cancelSwapToRepayIntent(uint256 loanId)`** — Current
  borrower-NFT-owner only (Codex round-1 P2 #6 — authority follows
  the NFT, never freezes to the commit-time holder). Callable any
  time after `commit.deadline`. **Pre-check (round-1 P1 #4):** if
  the orderHash is no longer fillable per Fusion (i.e. the order
  filled while the user was reading the page), revert
  `IntentAlreadyFilled` so the user can't accidentally clear a commit
  whose principal already landed. Cancels Fusion-side via the
  protocol's `cancelOrder(orderHash)` (idempotent / no-op if already
  expired), returns the custodial collateral to **`loan.borrower`'s
  vault** (the commit-time borrower-of-record, where RiskFacet,
  DefaultedFacet, and RepayFacet recovery paths look for it — see
  §5.5 for the full authority-vs-return-target rationale) via the
  internal direct-credit pattern (§5.3), clears the commit slot.
  Emits `SwapToRepayIntentCancelled`.

- **`cancelExpiredIntent(uint256 loanId)`** — Permissionless safety
  net. Callable after `commit.deadline + cfgIntentCancelGraceSeconds`
  (default 24h). Same already-filled pre-check; collateral always
  returns to **`loan.borrower`'s vault** (never the caller's
  wallet — no incentive abuse). Emits
  `SwapToRepayIntentCancelled` with `cancelledBy = msg.sender` for
  observability. Bypasses the §5.6 admin-flag check IFF a commit
  exists, so a chain-toggle-off can't strand custodial collateral.

### 5.2 Storage

Append-only to `LibVaipakam`:

```
struct SwapToRepayIntentCommit {
    // ── Fusion-order projection (Codex round-7 P1 #4 — enough for ──
    //    getIntentCommit to reconstruct the full canonical order +
    //    for cancelOrder calls that need the order struct, not just
    //    the hash):
    bytes32 orderHash;            // Fusion order hash — primary key for ERC-1271 + postInteraction lookup
    uint64  deadline;
    uint256 makerAmount;          // == custodialCollateral after step 8 invariant guard == the debt-sized LOT (#2322; was == loan.collateralAmount post-round-6)
    uint256 takerAmount;          // §5.4 floor enforced at commit + postInteraction
    uint256 salt;                 // borrower-supplied; must round-trip
    uint256 makerTraits;          // Fusion's packed traits bitfield (allowPartialFills, allowMultipleFills, etc.)
    bytes32 extensionHash;        // pre-image of the extension/postInteraction call data; full bytes in a separate slot:
    // (the extension bytes themselves live in a separate `mapping(bytes32 extensionHash => bytes)` so this struct stays cheap)

    // ── Vaipakam-side bookkeeping:
    uint256 custodialCollateral;  // == makerAmount after fee-on-transfer rejection; tracked separately for the round-2 P2 #7 aggregate counter
    address committedByForRecord; // commit-time borrower-NFT holder, for activity surfacing only
    address lopAtCommit;          // Codex round-10 P1 #6 — pinned Fusion LimitOrderProtocol at commit time. Cancel / force-cancel / postInteraction all read THIS, not s.cfgFusionLimitOrderProtocol. Without it, a config rotation would orphan posted orders + leave allowance live on the old LOP.
}
mapping(uint256 loanId => SwapToRepayIntentCommit) intentCommits;
mapping(bytes32 orderHash => uint256 loanId) orderHashToLoanId; // reverse index for postInteraction + preInteraction lookup
mapping(bytes32 extensionHash => bytes) intentExtensionBytes;    // separate slot keeps the commit struct cheap
```

The `getIntentCommit(loanId) view returns (FusionOrderRead memory)`
projection function returns:
```
struct FusionOrderRead {
    address maker;              // == address(this), always
    address recipient;          // == address(this), always
    address makerAsset;         // loan.collateralAsset
    address takerAsset;         // loan.principalAsset
    uint256 makerAmount;
    uint256 takerAmount;
    uint64  deadline;
    uint256 salt;
    uint256 makerTraits;
    bytes   extension;          // pulled from intentExtensionBytes by extensionHash
}
```
The dapp calls this AFTER `commitSwapToRepayIntent` lands, and gets
the canonical Fusion order struct ready to post to 1inch Fusion's
resolver-pickup endpoint. Same orderHash that ERC-1271 will bless +
that postInteraction will look up.

The reverse index is load-bearing: when Fusion calls
`diamond.isValidSignature(orderHash, sig)` during the fill or
`diamond.postInteraction(...)` after the swap, the diamond has only
the orderHash — it needs the loanId to look up the commit. The
forward map `intentCommits` is keyed by loanId for the
borrower-facing surfaces (`commit`, `cancel`).

The `committedByForRecord` field is *not* used for authority decisions
— it's a fixed record of who initiated the commit so activity
indexing can attribute the row consistently even if the borrower NFT
transfers mid-auction. Cancel authority always follows the **current**
borrower-NFT holder (Codex round-1 P2 #6).

### 5.3 Settlement waterfall — atomic inside postInteraction

The settlement waterfall is identical to v1 `swapToRepayFull` and runs
inside the postInteraction hook (in the same transaction as the
Fusion fill). Reuses every Lib call from §3 verbatim:
`LibSettlement.computeRepayment`, `LibEntitlement.{settlementInterest,
splitTreasury}`, `LibPrepayCleanup.clearActiveListing`,
`LibVPFIDiscount.settleBorrowerLifProper`,
`LibInteractionRewards.closeLoan`, `LibFacet.{getTreasury,
recordTreasuryAccrual}`.

Custodial → vault return paths use **direct diamond → vault transfer
followed by `LibVaipakam.recordVaultDeposit`** (the internal helper
that updates the protocol-tracked-balance counter without pulling
fresh tokens from a wallet). Critically, this is NOT the public
`VaultFactoryFacet.vaultDepositERC20` path — that one pulls from
the caller via allowance and would either revert here (no allowance)
or charge the borrower twice (Codex round-1 P1 #3). The
diamond-held-tokens → vault pattern is the same one
`LibPrepayCleanup` uses on prepay-listing teardown.

The financial logic doesn't need to know whether the principal
arrived via an AMM swap or a Fusion fill — postInteraction passes the
exact delivered amount, the waterfall runs the same splits, and any
favourable-quote surplus principal lands in the current
borrower-NFT-owner's wallet (matching v1's borrower-friendly surplus
routing).

### 5.4 minOutput floor — reuse the NFT auction prepay formula

v1 enforces slippage via `cfgMaxSwapToRepaySlippageBps` (admin-tunable,
default 3%) on the swap it executes. v1.1 does not EXECUTE against a
slippage cap — the order is a fixed-price limit order, so its
`takingAmount` is the exact price and there is no execution slippage to
bound. Since #2322 it USES that same cap to size and price the lot: the
lot is the least collateral whose value at the oracle less the cap covers
the debt floor plus buffer below, and the least `takerAmount` a commit
accepts is that lot's own value at the oracle less the cap. So the cap is
the protection against giving collateral away cheaply, not a bound on
fill slippage; removing it would let the lot be sized and priced with no
worst case at all. (Originally: "v1.1 doesn't use a slippage cap at
all", which was true before #2322.) The borrower still can't pick the
floor freely: it must cover the full debt obligation plus a safety
buffer.

The canonical formula already exists for the NFT auction prepay-listing
flow (T-086 §17.5-bis), at
`contracts/src/facets/NFTPrepayListingAtomicFacet.sol:267-295`:

```
floor    = lenderLeg + treasuryLeg              // full settlement entitlement
minOut   = floor × (10_000 + bufferBps) / 10_000
```

Where `(lenderLeg, treasuryLeg)` come from
`IVaipakamPrepayContext.getPrepayContext(loanId, timestamp)` — the
context computes:

- `lenderLeg` = principal + interest (full-term snapshot if the loan
  was created with `useFullTermInterest = true`, pro-rata otherwise) +
  any accrued late-fee leg.
- `treasuryLeg` = the protocol's cut on the interest leg per the
  current `cfgTreasuryFeeBps`.

**v1.1 reuses this verbatim.** Two changes vs the NFT path:

1. A new admin knob `cfgIntentMinOutputBufferBps` (default 200 bps =
   2%) separate from `cfgPrepayListingBufferBps` (currently 500 bps =
   5%). The NFT-auction buffer absorbs resale-volatility risk and
   stale-listing risk; the intent buffer only absorbs the gap between
   commit and fill (max ~5 minutes) plus solver-side rounding. 2% is
   ample for that window.
2. The buffer-not-configured guard from
   `PrepayListingBufferNotConfigured` becomes
   `IntentMinOutputBufferNotConfigured`; the
   `cfgIntentMinOutputBufferBps` admin knob must be set by deploy
   bootstrap before the surface can be enabled (§5.6 below).

`commitSwapToRepayIntent` enforces the floor at commit time:

```
PrepayContext pctx = IVaipakamPrepayContext(this).getPrepayContext(loanId, block.timestamp);
// Codex round-11 P1 #3 — must add lateFee; getPrepayContext omits it.
uint256 lateFee = LibVaipakam.calculateLateFee(s.loans[loanId], block.timestamp);
uint256 floor   = pctx.lenderLeg + pctx.treasuryLeg + lateFee;
uint256 minOut  = (floor * (10_000 + s.cfgIntentMinOutputBufferBps)) / 10_000;
// #2322 — size the lot to minOut, then gate on the LOT's own floor:
(uint256 lot, uint256 minTaker) = sizeSale(collateral, principal, minOut, loan.collateralAmount);
if (params.takerAmount < minTaker) revert IntentMinOutputBelowFloor(params.takerAmount, minTaker);
```

(Superseded: the original gate was `params.takerAmount < minOut`, which
let a coarse lot worth far more than `minOut` sell below its worst case.)

The `postInteraction` hook re-asserts the floor (against the *live*
recomputed `lenderLeg + treasuryLeg` at fill time, see §5.1
postInteraction step 3) — so even if the solver overdelivers (better
than the committed `minOutput`), the assertion stays correct, and
any favourable surplus flows to the borrower's EOA via the same waterfall
v1 uses.

### 5.5 Cancel paths — borrower button + permissionless safety net

Two cancel surfaces. The current borrower-NFT-owner has full control
of their own collateral the moment the auction ends; the
permissionless safety net only exists for AFK / wallet-dead scenarios.

**Cancel authority follows the current borrower-NFT owner**, not the
commit-time owner (Codex round-1 P2 #6). If the borrower NFT
transfers mid-auction, the new holder gets cancel rights immediately
on deadline — consistent with Vaipakam's protocol-wide convention
that authority + claim rights travel with the NFT.

**Already-filled pre-check.** Both cancel paths first call Fusion's
`LimitOrderProtocol.rawRemainingInvalidatorForOrder(diamond,
orderHash)` (Codex round-8 P1 #2 — the `raw` variant; the
non-`raw` `remainingInvalidatorForOrder` REVERTS on never-filled
orders because the remaining-invalidator slot is still zero,
which would make both cancel paths revert on the *common*
no-fill-then-cancel case). The raw variant returns 0 for never-
filled, `~0` for fully-filled, and a partial value for partial.
If fully filled, the cancel reverts with `IntentAlreadyFilled` —
the principal has already arrived and postInteraction either ran
or is the next step; clearing the commit here would either lose
the principal in storage or let the borrower walk away with both
collateral and principal (Codex round-1 P1 #4).

- **`cancelSwapToRepayIntent(uint256 loanId)`** — current
  borrower-NFT owner only (authority gate). Callable any time after
  `commit.deadline`. Already-filled pre-check; cancels Fusion-side
  via `cancelOrder(orderHash)`; transfers the custodial collateral
  directly to the **`loan.borrower` vault** (the commit-time
  borrower-of-record, NOT the current NFT owner's vault — Codex
  round-2 P1 #3) via `LibVaipakam.recordVaultDeposit`; decrements
  the per-token aggregate allowance (§5.1 step 9); clears
  `intentCommits[loanId]` and `orderHashToLoanId[orderHash]`. The
  dapp's intent panel surfaces this as an enabled "Cancel & return
  collateral" button the moment the auction expires un-filled. The
  borrower can immediately commit a fresh intent, fall back to
  atomic v1, or walk away. *Why authority is "current NFT owner" but
  return target is "commit-time borrower vault":* claim rights for
  initiating the action travel with the NFT, but the cancelled
  collateral must land where the recovery paths (`RiskFacet`,
  `DefaultedFacet`) look for it — both withdraw from
  `loan.borrower`'s vault.
- **`cancelExpiredIntent(uint256 loanId)`** — permissionless.
  Callable after `commit.deadline + cfgIntentCancelGraceSeconds`
  (default 24h). Same already-filled pre-check, same return target
  (`loan.borrower`'s vault), same aggregate-allowance + cleanup
  pattern. Exists only so a borrower-AFK / dead-wallet scenario
  can't strand collateral indefinitely.

**No-double-commit guard.** `commitSwapToRepayIntent` reverts with
`IntentAlreadyCommitted(loanId)` if `s.intentCommits[loanId]` is
non-zero. Without this guard, a fresh commit could overwrite a live
commit's storage slot while the first auction is still running, and
collateral pulled by the first commit would be stranded. The current
borrower-NFT-owner must cancel the existing commit before placing a
new one.

### 5.6 Admin enable flag — `cfgIntentSwapToRepayEnabled`

The v1.1 surface ships on every chain but is **default-OFF**. An admin
flag controls per-chain rollout:

- Storage: append the full v1.1 config surface to the **top-level
  `LibVaipakam.Storage` struct, NOT the nested `ProtocolConfig`**
  sub-struct (Codex round-7 P1 #5). Appending to `ProtocolConfig`
  is not storage-safe: `LibVaipakam.Storage` already has
  `ProtocolConfig protocolCfg` followed by `borrowerLifRebate` and
  swap-adapter state; growing the nested struct shifts every
  subsequent slot on upgrade. Top-level append is the canonical
  Diamond storage-extension pattern Vaipakam uses elsewhere.

  The v1.1 config surface (Codex round-9 P2 — round-8 added the
  token allowlists but didn't specify their storage / setter
  signature; without these, no token can be enabled post-deploy
  and the intent surface stays permanently inert):
  ```
  // Scalar flags + knobs (appended to top-level Storage):
  bool    cfgIntentSwapToRepayEnabled;     // §5.6 master switch
  uint256 cfgIntentMinCommitHF;             // §5.1 step 4 — HF_SCALE-scaled (default 1.2e18 = 120%). Codex round-10 P1 #1 — earlier draft stored 12000 in a uint16 "BPS" slot but `RiskFacet.calculateHealthFactor` returns HF_SCALE-scaled values (1e18); a uint16 BPS comparison would never trigger for stressed loans. Store + compare in HF_SCALE space.
  uint16  cfgIntentMinOutputBufferBps;     // §5.4 (default 200 = 2%)
  uint32  cfgIntentMinAuctionSeconds;       // §5.1 step 2 (default 60)
  uint32  cfgIntentMaxAuctionSeconds;       // §5.1 step 2 (default 600)
  uint32  cfgIntentCancelGraceSeconds;     // §5.5 (default 86400 = 24h)
  address cfgFusionLimitOrderProtocol;     // §5.1 postInteraction auth + cancel target

  // Per-token allowlists (Codex round-8 P1 #6):
  mapping(address token => bool allowed) cfgIntentAllowedPrincipalTokens;
  mapping(address token => bool allowed) cfgIntentAllowedCollateralTokens;

  // Aggregate-allowance bookkeeping (Codex round-2 P2 #7):
  mapping(address token => uint256 aggregate) intentAggregateAllowance;

  // Commit projection + reverse-index + extension storage (§5.2):
  mapping(uint256 loanId => SwapToRepayIntentCommit) intentCommits;
  mapping(bytes32 orderHash => uint256 loanId) orderHashToLoanId;
  mapping(bytes32 extensionHash => bytes extension) intentExtensionBytes;
  ```

  `ConfigFacet` exposes the matching setter/getter pairs (Codex
  round-9 P2):
  ```
  // Scalar setters (all ADMIN_ROLE pre-handover, timelock
  // post-handover; each emits a config-set event for audit /
  // indexer surfacing):
  function setIntentSwapToRepayEnabled(bool enabled) external;
  function setIntentMinCommitHF(uint256 hfScaleValue) external;
  function setIntentMinOutputBufferBps(uint16 bps) external;
  function setIntentAuctionSecondsBounds(uint32 min, uint32 max) external;
  function setIntentCancelGraceSeconds(uint32 sec) external;
  function setFusionLimitOrderProtocol(address fusion) external;
  // Codex round-10 P1 #6 — `setFusionLimitOrderProtocol` reverts
  // with `IntentLOPRotationWhileCommitsLive` if any
  // `intentCommits[loanId].orderHash != 0` slot is live. Sub 1
  // tracks `s.intentLiveCommitCount` (incremented on commit,
  // decremented on fill/cancel/force-cancel) so this is an O(1)
  // check, not an O(n) scan. The fork to also pin `lopAtCommit`
  // into the commit struct (so each commit remembers its LOP
  // address even across a future-allowed rotation) is in §5.2 +
  // §5.5 + §5.8 — every cancel / force-cancel / postInteraction
  // call site reads `commit.lopAtCommit`, NOT
  // `s.cfgFusionLimitOrderProtocol`. Without this, rotating the
  // protocol address would leave already-posted orders
  // un-cancellable (the cancel goes to the new contract; the old
  // contract still has the order live + allowance live).

  // Allowlist setters (admin curates per-token after operator-
  // side transfer round-trip probes confirm symmetric behaviour):
  function setIntentAllowedPrincipalToken(address token, bool allowed) external;
  function setIntentAllowedCollateralToken(address token, bool allowed) external;

  // Getters (the matching read functions exposed via DiamondLoupe
  // for keeper / indexer / dapp consumption):
  function getIntentSwapToRepayEnabled() external view returns (bool);
  // ...etc for each setter
  function getIntentAllowedPrincipalToken(address token) external view returns (bool);
  function getIntentAllowedCollateralToken(address token) external view returns (bool);
  ```

  Initial rollout: `setIntentSwapToRepayEnabled(false)` on every
  chain at deploy; admin enables per-chain after operator
  verification of the Fusion LOP protocol address +
  per-token round-trip probes complete (deploy runbook bullet
  for §8.5).
- Setter: `ConfigFacet.setIntentSwapToRepayEnabled(bool)`. ADMIN_ROLE
  pre-handover; timelock post-handover. Emits
  `IntentSwapToRepayEnabledSet(bool)` for audit / indexer surfacing.
- Getter: `getIntentSwapToRepayEnabled() returns (bool)`.
- Enforcement: `commitSwapToRepayIntent` checks the flag and reverts
  with `IntentSurfaceDisabled()` when false. `postInteraction` doesn't
  need the flag check because it can only be reached via a live
  commit — and no fresh commits exist while the flag is off.
  `cancelSwapToRepayIntent` AND `cancelExpiredIntent` skip the flag
  check IFF there's an existing commit slot for that loan; otherwise
  a borrower whose chain had the flag toggled off *after* they
  committed would be unable to recover their custodial collateral.

Initial rollout (per §8.5): **Base + Arbitrum first** (deepest Fusion
solver depth among the chains Vaipakam supports), Sepolia for QA.
Other chains stay OFF until governance toggles them on.

### 5.7 MEV-resistance — design notes for auditors

The intent-based path is intentionally MEV-resistant across every
surface. Recording the analysis here so a future auditor doesn't need
to re-derive it:

1. **The swap itself.** Fusion's whole architecture is MEV-resistant
   by design — resolvers compete in an off-chain Dutch auction; the
   winning resolver internalizes execution to their private mempool /
   book. The swap calldata never sits in the public mempool waiting
   to be sandwiched. This is a primary feature of intent-based
   protocols, not a property of Vaipakam's integration.
2. **`postInteraction` front-running.** The hook is not externally
   callable — `msg.sender` must be `cfgFusionLimitOrderProtocol`
   (§5.1 postInteraction step 1). No public-mempool front-run vector
   exists for the settlement step.
3. **Steal-the-principal-during-fill.** The principal lands at the
   diamond inside Fusion's fill transaction and the same tx's
   `postInteraction` routes it exclusively via the loan struct's
   immutable lender / borrower addresses. There is no idle window
   where the principal sits at the diamond unattributed — the
   settlement is atomic with the fill. Custodial accounting is keyed
   by `loanId` + `orderHash`; there's no "claim someone else's
   intent" surface.
4. **Replay.** `postInteraction` clears `intentCommits[loanId]` AND
   `orderHashToLoanId[orderHash]` atomically; the orderHash is
   recorded as filled in Fusion's `LimitOrderProtocol` too (Fusion's
   own anti-replay). The same Fusion order can't be filled twice;
   the same Vaipakam loan can't be settled twice via the same
   intent.
5. **Cross-loan substitution.** The commit binds an `orderHash` to a
   `loanId` via the storage reverse-index (§5.2). The binding is
   enforced *during the fill itself* via the diamond's ERC-1271
   `isValidSignature(orderHash, sig)` — the diamond returns the
   ERC-1271 magic value if and only if `orderHashToLoanId[orderHash]`
   is non-zero AND `s.intentCommits[loanId].orderHash == orderHash`.
   Fusion's `LimitOrderProtocol` rejects fills with an invalid
   signature, so an attacker can't forge a fill that credits loan B's
   commit with the proceeds of a swap they meant to give to loan A.
6. **No fill-vs-finalize race or window** — the postInteraction hook
   runs the settlement waterfall atomically with the Fusion fill in
   the same transaction. There's no idle period where the principal
   sits at the diamond unattributed; the moment Fusion's contract
   transfers the principal in, the same tx settles the loan, clears
   the commit, and emits `SwapToRepayIntentFilled`.

### 5.8 Liquidation / default interaction

A committed intent leaves the loan Active while moving the auction
lot — part of the pledged collateral, since #2322 — out of the borrower
vault into diamond custody. During the 1-3 minute fill window plus the
24h cancel-grace window, the existing HF-liquidation
(`RiskFacet.triggerLiquidation`) and time-default
(`DefaultedFacet.triggerDefault`) paths would otherwise expect to
withdraw `loan.collateralAmount` from `loan.borrower`'s vault — and find
the lot missing from it (Codex round-1 P1 #5).

The v1.1 facet handles this with a **two-layer defence** (Codex
round-2 P1 #2): a pre-commit HF gate that keeps already-stressed
borrowers out of the surface entirely, plus a liquidation-side
force-cancel path that handles the residual case where HF degrades
during a live commit.

**Layer 1 — pre-commit HF gate (§5.1 step 4).** `commitSwapToRepayIntent`
rejects with `IntentBlockedHFTooLow` when current HF <
`cfgIntentMinCommitHF` (default 1.2e18 = 120%). Borrowers near
liquidation can't enter intent at all. This handles the typical
"stall during a collateral price drop" attack at commit time.

**Layer 2 — liquidation force-cancel.** For the residual case where
HF degrades during a live commit (collateral price falls mid-auction
after a healthy commit landed), every HF-liquidation entry point —
`RiskFacet.{triggerLiquidation, triggerLiquidationSplit,
triggerPartialLiquidation, triggerLiquidationDiscounted}` plus the
internal `RepayFacet._autoLiquidatePeriodShortfall` — gets the same
internal force-cancel path (Codex round-5 P1 #4 — the original
round-2 spec only mentioned `triggerLiquidation`, which would leave
the other four entry points reverting with `IntentPending` indefinitely
while collateral sits in custody):

- `triggerLiquidation(loanId, ...)` checks
  `s.intentCommits[loanId].orderHash`. If non-zero AND current HF <
  `HF_LIQUIDATION_THRESHOLD` (== `HF_SCALE` == 1.0e18; Codex
round-11 P1 #4 — the round-7 wording `HF_LIQUIDATION_THRESHOLD /
HF_SCALE` was ambiguous, parses as Solidity division to `1` which
would let insolvent loans through. Both constants equal 1e18, so
"either name is fine" was the intent — sticking with the
`HF_LIQUIDATION_THRESHOLD` name for liquidation comparisons), the
actual
liquidation threshold per `LibVaipakam.sol:68-69`; NOT
`MIN_HEALTH_FACTOR` which is 1.5e18 — that's the loan-init / top-up
threshold, not the liquidation threshold),
  the facet:
  1. Calls Fusion's `cancelOrder(orderHash)` to invalidate the
     intent on the Fusion side (any in-flight fill against it now
     reverts on the protocol layer).
  2. Returns custodial collateral to `loan.borrower`'s vault via
     the same direct-credit pattern §5.3 uses.
  3. Decrements the per-token aggregate allowance.
  4. Clears `intentCommits[loanId]` + `orderHashToLoanId[orderHash]`.
  5. Emits `SwapToRepayIntentForceCancelled(loanId,
     reason=hfBelowLiquidationThreshold)`.
  6. Proceeds with the standard HF-liquidation flow.
- If a commit exists but HF >= `HF_LIQUIDATION_THRESHOLD`,
  liquidation still reverts with `IntentPending(loanId)` — the
  borrower's intent is healthy enough to deserve the 5-min + 24h
  window.

**`DefaultedFacet.triggerDefault` force-cancel** (Codex round-3 P1 #8).
A borrower committing shortly before `endTime + gracePeriod` would
otherwise gain an extra ~24h delay against default: the intent's
`commit.deadline + cancelGrace` lives 24h past Fusion's 5min
deadline, which extends past `endTime + gracePeriod` if the commit
landed close to maturity. Same force-cancel pattern as
`triggerLiquidation`:

- `triggerDefault(loanId, ...)` checks `s.intentCommits[loanId].orderHash`.
- If non-zero AND `block.timestamp >= loan.endTime + gracePeriod`
  (the loan is already defaultable on time-grounds), the facet
  force-cancels: calls Fusion's `cancelOrder`, returns custodial
  collateral to `loan.borrower`'s vault, decrements aggregate
  allowance, clears commit slots, emits
  `SwapToRepayIntentForceCancelled(loanId, reason=timeDefaultDue)`,
  then proceeds with the standard `triggerDefault` flow.
- If commit exists but loan is NOT yet defaultable (commit landed
  while still inside grace), `triggerDefault` reverts with
  `IntentPending(loanId)` — same as `triggerLiquidation`'s healthy
  path. The default caller can retry after grace.

**Every loan-state-mutating path** (Codex round-3 P1 #7 + round-4
P1 #3 + round-5 P1 #3 + round-5 P1 #4). Vaipakam has several
external paths besides `repayLoan` that touch the borrower's vault
or mutate `loan.collateralAmount` under the assumption that the
collateral is at rest in `loan.borrower`'s vault. Every one must
block while custody is live, otherwise the loan flips Repaid /
addCollateral grows the claim from a wrong baseline / liquidation
finds an empty vault. The full list the v1.1 facet must guard:

**Voluntary Active → Repaid paths (block with `IntentPending`; no
force-cancel — these are voluntary, no lender-protection urgency):**

- `RepayFacet.repayLoan(loanId)` and `RepayFacet.repayPartial(loanId,
  amount)` — third-party-callable on Active ERC20 loans.
- `PrecloseFacet.precloseDirect(loanId)` — borrower pays out of
  pocket; records a borrower collateral claim and transitions to
  Repaid.
- `PrecloseFacet.offsetWithNewOffer(...)`,
  `PrecloseFacet.completeOffset(...)`, and
  `PrecloseFacet.completeOffsetInternal(...)` (Codex round-7 P1 #2 —
  the actual offset entry points; my earlier draft used the
  non-existent `precloseOffset` shorthand). The
  `_completeOffsetImpl` internal records a borrower claim for
  `loan.collateralAmount` while assuming the collateral remains in
  `loan.borrower`'s vault. All three external entry points block
  with `IntentPending`.
- `PrecloseFacet.transferObligationViaOffer(...)` (Codex round-6
  P1 #5) — withdraws the current borrower's collateral, rewrites
  `loan.borrower`, `loan.collateralAmount`, `startTime`, and the
  borrower NFT. If an intent is pending, the loan baseline changes
  underneath the still-valid Fusion order; the orderHash binds a
  loanId snapshot that no longer matches.
- `RefinanceFacet.refinanceLoan(...)` — withdraws old collateral
  from `loan.borrower`'s vault before transitioning the old loan to
  Repaid.
- `SwapToRepayFacet.swapToRepayFull(loanId, ...)` and
  `SwapToRepayPartialFacet.swapToRepayPartial(loanId, ...)` — on
  `SwapToRepayFacet` until #2416 split it out — (Codex round-6
  P1 #1) — v1's atomic swap-to-repay sibling surface. Both withdraw
  from `loan.borrower`'s vault and transition the loan. If a
  borrower has same-token collateral remaining elsewhere (or the
  diamond does — e.g., from a concurrent fill) and they commit an
  intent then call atomic v1, the atomic path settles the loan
  Repaid while the intent's custodial collateral orphans. Block at
  v1's entry points with the same `IntentPending` revert.

**Collateral-mutating paths (block with `IntentPending` — round-5
P1 #3):**

- `AddCollateralFacet.addCollateral(loanId, amount)` — would
  mutate `loan.collateralAmount` while the diamond is still
  custodying the pre-mutation amount. The Fusion order's
  `makerAmount = custodialCollateral` would then describe a stale
  baseline, and postInteraction's `actualCollateralConsumed =
  loan.collateralAmount` (round-4 P1 #4 fix) would compare against
  a *new* `loan.collateralAmount` and double-count the top-up.
- `PartialWithdrawalFacet.partialWithdrawCollateral(loanId, amount)`
  — would reduce `loan.collateralAmount` mid-auction; same
  baseline-drift problem.

**HF-liquidation paths (block-then-force-cancel; see §5.8 layer 2):**

All four entry points in `RiskFacet` AND the internal periodic-
interest auto-liquidation in `RepayFacet`:

- `RiskFacet.triggerLiquidation(loanId, ...)` (full liquidation)
- `RiskFacet.triggerLiquidationSplit(loanId, ...)` (split liquidation)
- `RiskFacet.triggerPartialLiquidation(loanId, ...)` (partial)
- `RiskFacet.triggerLiquidationDiscounted(loanId, ...)` (discounted /
  flash-loan path)
- `RiskMatchLiquidationFacet.triggerInternalMatchLiquidation(loanId, ...)`
  (Codex round-6 P1 #6) — when `internalMatchEnabled` is on, the
  two-way/three-way internal-match liquidation withdraws collateral
  from `loan.borrower`'s vault and decrements `principal` /
  `collateralAmount`. Same force-cancel pattern.
- `RepayFacet._autoLiquidatePeriodShortfall(loanId, ...)` (internal,
  called from periodic-interest-checkpoint shortfall flow)

Each implements the same layered policy as the §5.8 base case:
- If commit non-zero AND HF < `HF_LIQUIDATION_THRESHOLD`,
  force-cancel (call Fusion's `cancelOrder`, return collateral to
  `loan.borrower`'s vault, decrement aggregate allowance, clear
  commit slots, emit `SwapToRepayIntentForceCancelled(loanId,
  reason=hfBelowLiquidationThreshold, source=<facetName>)`), then
  proceed with the liquidation flow.
- If commit non-zero AND HF >= `HF_LIQUIDATION_THRESHOLD`, revert
  `IntentPending(loanId)`.

For the periodic-interest auto-liquidation path
(`_autoLiquidatePeriodShortfall`), the trigger is the borrower
missing a periodic-interest checkpoint, not HF crossing 1.0. But
the same force-cancel pattern applies — if HF is below the
liquidation threshold OR the period grace has run, force-cancel
first. The lender-protection urgency is the same.

**Time-default path** — covered separately in the `DefaultedFacet`
section below; that path uses `endTime + gracePeriod` as the
trigger, not HF.

**Why HF-1.0 threshold for force-cancel and not HF-1.5 (the
MIN_HEALTH_FACTOR at loan init)?** Force-cancel is a lender-protection
escape hatch — it should fire only when liquidation is otherwise
needed (HF < 1.0). For loans that are still solvent (HF >= 1.0) but
the borrower committed an unfillable intent to stall, the borrower
is the one waiting; their stall hurts them, not the lender. The
intent expires in 5 minutes; the cancel-grace closes in 24h.

> **#2322 (2026-09-25) — the custodial amount is the debt-sized LOT, not
> `loan.collateralAmount`.** Everything below that equates
> `custodialCollateral` with `loan.collateralAmount` (the step-8 pull, the
> round-6 received-equals-requested guard, `makerAmount`) now reads "the
> lot": the commit pulls only the least collateral whose slippage-capped
> oracle value covers the commit's minimum output (the debt floor plus the
> buffer — the DEBT, not the taker amount, which is the borrower's price
> for the lot on this fixed-price order), and decrements the
> lien by that lot alone, so the rest of the collateral stays in the vault
> and stays liened through the auction. The claim formula below is
> unchanged — `claim = loan.collateralAmount - consumed` — and is still
> exactly what the vault holds: the part never taken plus the fill
> residual. What changed with it is the post-fill lien: it is topped up to
> cover that claim (by the difference from what is still liened), because
> re-liening the whole claim on top of the never-unliened part would count
> that part twice. And `internalMatchableCollateral` answers 0 while a
> commit is live, so the loan is never drawn into an internal match — with
> the remainder still liened, a match could otherwise draw on it. Finally,
> the borrower position NFT is locked (`LockReason.SwapToRepayIntent`) for
> the life of the commit and released at every teardown and at the fill:
> the remainder stays in the vault of the holder the commit consolidated
> to, borrower-side consolidation is skipped while the intent is live and
> is a no-op once the loan is Repaid, so without the lock a mid-auction
> transfer would leave the remainder (and any VPFI tier credit on it)
> anchored to a departed holder. This satisfies
> `CollateralConsolidationToHolder.md`'s "consolidate the borrower side
> after the collateral is restored" by keeping the holder fixed rather
> than re-anchoring after the fact.

### 5.9 Partial fills + residual custodial collateral

Fusion orders typically fill the full maker amount, but partial
fills and solver rounding can leave a small residual of the
custodial collateral unconsumed. The diamond's postInteraction hook
receives `consumed` and `delivered` amounts from Fusion directly —
no balance-delta inference needed.

- If `consumed == custodialCollateral`, the swap consumed
  everything; the residual is zero.
- If `consumed < custodialCollateral`, the difference
  (`residual = custodialCollateral - consumed`) is the unspent
  collateral. **Two atomic operations handle it** (Codex round-10
  P1 #2 — see §5.1 step 5 for the full rationale):
  1. **Vault-deposit the residual** via
     `LibVaipakam.recordVaultDeposit` (the diamond-internal helper,
     NOT the public `vaultDepositERC20`); updates
     `protocolTrackedVaultBalance[loan.collateralAsset]` AND moves
     the tokens into `loan.borrower`'s vault.
  2. **Record the borrower claim** via the canonical waterfall's
     `claim = loan.collateralAmount - consumed` branch (passing
     `actualCollateralConsumed = consumed`).
  Both together: vault now holds `residual`, claim slot records
  `residual` against `loan.borrower`. `ClaimFacet.claimAsBorrower`
  withdraws `claim.amount` from the vault and the math balances.

This closes Codex round-1 P1 #7 + round-8 P1 #3 together —
there's no residual-stranding path on successful fills, AND no
double-credit (the round-4 fix kept the residual in *only* the
claim slot, not also in the vault). The exact accounting
(`consumed`, `delivered`, `residual`) is emitted as part of
`SwapToRepayIntentFilled` so the indexer can surface the breakdown
on Loan Details + Activity.

Note: the §5.4 floor formula already bakes in the principle that
the borrower's committed minOutput must cover the full debt. So
even when the swap consumes less than the full custodial
collateral (because the solver found a route that needed less to
hit `minOutput`), the lender still gets paid in full. The residual
is genuinely "savings" the borrower keeps.

## 6. Off-chain shape

### 6.1 Intent builder service

The diamond is the Fusion order maker, so the borrower never signs an
off-chain Fusion order — Vaipakam never touches the borrower's
signature (intentional simplification + safety property). The
borrower's only signature is on the `commitSwapToRepayIntent` tx
itself, just like every other Vaipakam loan-action surface.

The dapp:
1. Computes the orderHash for a fully-specified Fusion order
   (maker = diamond, recipient = diamond, deadline, makerAsset,
   takerAsset, makerAmount, takerAmount, salt, …) — deterministic
   off-chain hash, no signature required.
2. Submits the orderHash plus the structured order fields as part of
   the `commit` struct to the diamond.
3. After the on-chain commit lands (the diamond is now the registered
   maker of `orderHash` via §5.2's reverse-index + ERC-1271), the
   dapp posts the full order to 1inch Fusion via `apps/agent`.

The `apps/agent` new endpoint: `POST /intent/fusion/post`. It accepts
the orderHash + structured order + the v1.1 facet's commit-tx hash
(for provenance), and forwards to 1inch Fusion's resolver-pickup
endpoint. The API key for 1inch stays Vaipakam-side; the dapp never
touches it directly. Telemetry on the agent worker captures
fill-rate + resolver-set health for governance tuning.

No off-chain signature handling on the dapp side. No 1inch SDK
client-side dependency. The signing surface for Fusion is
entirely on-chain (the diamond's ERC-1271 implementation) — which
means the audit boundary is the diamond's signature-validation
function and the on-chain reverse-index, both inside
`SwapToRepayIntentFacet` + `LibVaipakam`.

### 6.2 Dapp flow

The Loan Details swap-to-repay panel grows a mode toggle (atomic vs
best-price intent). On the intent path:

1. Borrower picks `takerAmount` — the order's PRICE for the lot.
   The dapp reads `previewSwapToRepayIntentLot(loanId)` for the lot
   and `minTakerAmount` (the lot's own worst-case value, #2322) and
   defaults to that minimum plus a small UX buffer; the borrower may
   ask more to price the lot higher. (Originally: "default = the §5.4
   floor + a small UX buffer" — superseded, since the minimum is the
   lot's floor, which can exceed the §5.4 floor.)
2. Borrower submits one transaction:
   `commitSwapToRepayIntent(loanId, params)`. The diamond rejects
   fee-on-transfer / rebasing collateral (§5.1 step 8 invariant
   guard); so for the supported case `custodialCollateral == lot`
   always holds — the debt-sized lot, NOT `loan.collateralAmount`
   (#2322: the rest stays in the vault, liened, and the borrower
   position is locked for the auction). The diamond constructs the
   final Fusion order from `params` + the now-known `makerAmount =
   custodialCollateral`, computes the canonical orderHash, registers
   it in storage, approves Fusion's `LimitOrderProtocol` (per Codex round-7 P1 #1 — Fusion is
built on the 1inch Limit Order Protocol, not the 0x Settler model;
the maker's allowance recipient is the `LimitOrderProtocol` contract
address itself, NOT a separate `ALLOWANCE_TARGET` like 0x v2 uses). The borrower's
   *only* signature is on this on-chain transaction — there's no
   off-chain order signature (the diamond signs via ERC-1271
   inside the fill).
3. **Dapp reads back the registered orderHash + full order struct**
   (via a `getIntentCommit(loanId)` view returning the deterministic
   shape the diamond just built). Posts the full order to 1inch
   Fusion via `apps/agent`. Because the diamond rejected
   fee-on-transfer collateral at commit, the orderHash the dapp
   reads matches the one Fusion's resolvers will see on the fill —
   no off-chain-vs-on-chain hash drift (Codex round-6 P1 #2).
4. Dapp polls Fusion's API for fill status — purely informational;
   no diamond-side action needed when the fill lands. The fill
   transaction itself (submitted by the winning solver) runs the
   diamond's `postInteraction`, which settles the loan atomically.
   The dapp observes via the `SwapToRepayIntentFilled` event.
5. If the auction expires without fill, the dapp surfaces a
   "Cancel & return collateral" button that calls
   `cancelSwapToRepayIntent`. The button is gated on
   `now >= commit.deadline AND !alreadyFilled` (the dapp pre-checks
   the second condition via Fusion's API to avoid wasted gas).

### 6.3 Indexer

Three new event handlers in `apps/indexer/src/chainIndexer.ts`:
- `SwapToRepayIntentCommitted` — record the intent in a new
  `swap_to_repay_intents` D1 table. Loan stays Active in `loans`
  table. Reserved-collateral surfacing: the borrower's vault row
  shows the custodial slot separately so the dapp can render
  "collateral in pending swap-to-repay" distinctly from "available
  collateral".
- `SwapToRepayIntentFilled` — same terminal-close treatment as
  `SwapToRepayExecuted` from v1 (flip loan to Repaid in `loans`;
  clear any prepay-listing; record the principal-received + residual-
  refunded breakdown for activity surfacing). Delete the
  corresponding `swap_to_repay_intents` row.
- `SwapToRepayIntentCancelled` — delete the `swap_to_repay_intents`
  row; loan stays Active. The `cancelledBy` field on the event
  distinguishes borrower-initiated (the regular `cancel`) from
  permissionless-poke (the `cancelExpired` path) for activity feed
  attribution.
- `SwapToRepayIntentForceCancelled` (Codex round-3 P2 #6) — delete
  the `swap_to_repay_intents` row. The loan flips to Defaulted (if
  `reason == timeDefaultDue` or HF-based liquidation actually
  succeeded) or stays Active (if force-cancel ran but liquidation
  reverted downstream). The `reason` enum field
  (`hfBelowLiquidationThreshold`, `timeDefaultDue`) drives the
  activity-feed copy: "intent force-cancelled by liquidation" vs
  "intent force-cancelled by time default". This event is emitted
  by `triggerLiquidation` (§5.8 layer 2) and `triggerDefault` (§5.8
  force-cancel) inside the same tx as the recovery action — the
  indexer can attribute the row by the bundling tx hash.

`apps/indexer/scripts/check-event-coverage.mjs` will fail until
these four events are handled (or allowlisted). Adding the typed
table is preferred over allowlisting since intent state IS
user-facing projection (the dapp needs to render "you have a
pending intent fill").

## 7. Sub-card breakdown

Same shape as T-090 v1's four-sub split:

- **Sub 1 contracts** — `SwapToRepayIntentFacet` + storage extension +
  events + Fusion-recipient pattern + producer artifacts. ~3 days.
- **Sub 2 indexer + D1 migration** — event handlers + new
  `swap_to_repay_intents` table + event-coverage allowlist update.
  ~1 day.
- **Sub 3 frontend + agent worker** — mode-toggle UI on Loan Details
  panel, intent-build hook, `apps/agent` `/intent/fusion/post`
  endpoint, fill-polling, Activity / Timeline labels + breakdown for
  the three new event kinds. ~3 days.
- **Sub 4 docs** — functional spec + Advanced User Guide + release
  notes fragment. ~0.5 days.

Sub 1 ships independently. Subs 2-4 are sequenced behind it because the
new events / ABIs come out of Sub 1.

## 8. Decisions closed (resolved 2026-06-07, expanded 2026-06-07 post-Codex)

All five original checkpoints have explicit picks AND the Codex
round-1 architectural findings on PR #412 are folded in (the design
moved from "passive recipient + separate finalize" to "diamond as
maker + Fusion postInteraction hook + ERC-1271 binding" to close
all 7 issues atomically; see §5.1, §5.2, §5.3, §5.5, §5.7, §5.8,
§5.9). Sub 1 can start.

1. **Intent backend: 1inch Fusion** — confirmed. CoWSwap and UniswapX
   stay viable as v1.2+ if Fusion underperforms in production.
2. **Min-output floor: reused from NFT auction prepay-listing.**
   `floor = lenderLeg + treasuryLeg`; `minOutput ≥ floor × (1 +
   cfgIntentMinOutputBufferBps)`, default 200 bps (2%). Borrower
   does NOT pick freely — the floor must cover the full debt
   obligation (principal + interest leg + treasury cut) plus the 2%
   buffer for the commit-to-fill window. Reuses
   `IVaipakamPrepayContext.getPrepayContext(...)` verbatim; same
   pattern as `NFTPrepayListingAtomicFacet:267-295`. See §5.4.
3. **Cancel surface: borrower button at deadline + permissionless
   safety net after 24h.** Two paths:
   - `cancelSwapToRepayIntent` — borrower-NFT-owner only, callable
     immediately after `commit.deadline` (~5 min Fusion auction end).
     The dapp surfaces this as the "Cancel & return collateral" button
     the moment the auction expires un-filled.
   - `cancelExpiredIntent` — permissionless, callable after
     `commit.deadline + 24h`. Borrower-AFK safety net only; collateral
     always returns to the borrower's vault. See §5.5.
4. **Recipient pattern + Fusion postInteraction hook** — confirmed.
   *Decision revised after Codex round-1.* Initial design was
   passive-receive + a separate permissionless finalize call, but
   that left 7 architectural gaps (fill-vs-finalize race; no
   fill-proof; default/liquidation unaware of pending commits;
   partial-fill residuals stranded; cancel after fill;
   `vaultDepositERC20` return path broken; cross-loan substitution
   via balance delta). All seven close at once by having the
   diamond participate atomically in the fill via Fusion's native
   `postInteraction` hook: diamond is the order maker AND the
   recipient AND the post-interaction callback target. The hook
   runs the full settlement waterfall inside the solver's fill tx;
   no idle window; no separate finalize. The diamond signs the
   orderHash via ERC-1271 (the only "signature" Fusion needs).
   §5.1 captures the three external entry points (commit, two
   cancels); §5.3 captures the atomic-fill settlement; §5.7 captures
   the MEV-resistance analysis with the ERC-1271 binding closing
   cross-loan substitution.
5. **Chain scope: ship on every chain but admin-flag default-OFF.**
   New `cfgIntentSwapToRepayEnabled` per-chain boolean; admin enables
   per chain via `ConfigFacet.setIntentSwapToRepayEnabled(bool)`
   (pre-handover ADMIN_ROLE, post-handover timelock). All three entry
   points reject with `IntentSurfaceDisabled()` while OFF. Initial
   rollout: Base + Arbitrum first (deepest Fusion solver depth);
   Sepolia for QA. Other chains stay OFF until governance toggles.
   The flag check is bypassed only for the two cancel paths on a
   pre-existing commit, so a chain-toggle-off can't strand any
   borrower's custodial collateral. See §5.6.

## 9. Out of scope for v1.1 (deferred to v1.2+)

- Multi-source intent comparison (Fusion + CoW + UniswapX side-by-side
  with auto-routing to the best-priced backend).
- NFT-collateral intent-based settlement (T-086 prepay-listing covers
  a different version of this; intent-based NFT settlement is its own
  design effort).
- Cross-chain intent settlement (CCIP-mediated; out of scope for the
  v1.1 surface).
- Solver-set comparison telemetry for governance tuning.

## 10. References

- Existing T-090 v1 design doc: `docs/DesignsAndPlans/SwapToRepay.md`.
- T-090 v1 release notes: `docs/ReleaseNotes/ReleaseNotes-2026-06-07.md`.
- T-090 v1 functional spec entries: `docs/FunctionalSpecs/WebsiteReadme.md`
  (search for "swap-to-repay").
- 1inch Fusion docs: https://docs.1inch.io/docs/fusion-swap/introduction
- CoWSwap protocol docs: https://docs.cow.fi/
- UniswapX protocol docs: https://docs.uniswap.org/contracts/uniswapx/overview

## 11. Sub-card index + round-12 follow-ups deferred to Sub 1

This doc went through 11 rounds of adversarial Codex review across 4
push days. By round 12 the iteration was past diminishing returns —
remaining findings are precise 1inch LOP v4 source-code details (exact
`Order` struct field order, `cancelOrder(MakerTraits, bytes32)`
signature, bit-invalidator nonce reservation) that are best caught at
Sub 1 implementation time when the actual `lib/1inch-lop` interfaces
are imported and `forge build` runs against the real ABI.

The 7 round-12 findings explicitly tagged for Sub 1 resolution:

1. **(P1)** Cancel path needs `safeTransfer` before
   `recordVaultDeposit` (same root cause as round-11 P1 #1 but on the
   cancel path rather than the residual path).
2. **(P1)** Residual `safeTransfer`-then-`recordVaultDeposit`
   sequence still inconsistently described across §5.5 and §5.9;
   Sub 1 lands a single canonical helper.
3. **(P1)** Hash via the canonical 1inch LOP v4 `Order` struct shape
   (`receiver`, `makingAmount`, `takingAmount`, `makerTraits`; no
   separate `deadline`/`extension` fields in the hash preimage —
   those live inside `makerTraits` + the extension reference).
4. **(P1)** `LimitOrderProtocol.cancelOrder` is
   `(MakerTraits makerTraits, bytes32 orderHash)`, not just
   `bytes32`. Cancel + force-cancel call sites must pass
   `commit.makerTraits` from storage.
5. **(P2)** Remove the residual claim that `lenderLeg` includes the
   late fee from `getPrepayContext` — `getPrepayContext` doesn't
   add it; both floor sites (§5.1 step 7 + postInteraction step 4)
   already augment with `+ calculateLateFee` explicitly.
6. **(P1)** `commitSwapToRepayIntent` external entry point declared
   `nonReentrant` in the implementation.
7. **(P2)** Reserve a unique 1inch LOP v4 bit-invalidator nonce per
   live intent. With `allowPartialFills`/`allowMultipleFills` both
   clear (round-10 P2 #4), the protocol uses the bit-invalidator
   path; the maker's `nonceOrEpoch` slot per-bit invalidates one
   nonce on fill/cancel. Sub 1 manages a `nonce` counter and bit
   allocation so two concurrent intents never collide on the same
   nonce bit.

### Sub-card index (filed 2026-06-07)

The implementation work splits into four PRs following the T-090 v1
shape:

- **Sub 1 (#416)** — `SwapToRepayIntentFacet` + storage + ConfigFacet
  wiring + IntentPending guards on the 13 voluntary-close /
  collateral-mutating entry points + force-cancel pattern on the 7
  HF + time-default entry points + producer artifacts + tests.
  Resolves the 7 round-12 follow-ups above.
- **Sub 2 (#417)** — Indexer event handlers for the 4 new events +
  `swap_to_repay_intents` D1 table + event-coverage script update.
- **Sub 3 (#418)** — Loan Details mode toggle + intent flow +
  `apps/agent` `/intent/fusion/post` endpoint.
- **Sub 4 (#419)** — Functional spec + Advanced User Guide section +
  release-notes fragment.

Sub 1 ships independently. Subs 2-4 unblock once Sub 1's events,
ABIs, and behaviour are stable.
