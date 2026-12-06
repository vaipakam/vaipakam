# Backstop Liquidity Vault — v0 (treasury-seed) design (#399 / #401 phase v2.5)

> **Retired (owner decision 2026-12-01, #4137).** The backstop, both roles, is removed in the refactor and is not switched on anywhere before it. This document is kept as the record of the design. See `AuditReadinessDesign.md` section 4.3 for the reason and for what covers each case.

**Scope:** treasury-seeded **v0 only** — no external LPs, no slashing / first-loss
accounting (that is v1/v3, deliberately deferred; it is the largest audit
surface). ERC20-on-ERC20. Two roles in one cohesive design, shipped as **two
sequential PRs**:

- **Role A — counterparty-of-last-resort:** auto-fill a still-valid-but-unmatched
  on-chain borrower offer past a dedicated on-chain deadline, within
  governance-curated bounds.
- **Role B — liquidator-of-last-resort:** a **lender-initiated** cash buyout of a
  `FallbackPending` loan (keeper swap failed) — the current lender-NFT owner claims
  cash from the backstop instead of the illiquid collateral, after the existing
  claim-time internal-match + swap-retry resolution fails. The borrower cure window
  stays open until the lender chooses to claim (no grace-elapsed trigger). Closes
  the position without a DEX swap.

**Verdict basis:** [`Research-399-BackstopLiquidityVault.md`](Research-399-BackstopLiquidityVault.md)
(ADOPT-adapted, money-market-insurance-module shape, segregation non-negotiable)
+ [`HybridIntentLayer.md`](HybridIntentLayer.md) §3.4 / §5 (sequenced as v2.5).

**Highest-E1-risk card.** The segregation discipline below is non-negotiable: the
backstop holds **only protocol/treasury capital**, never ordinary user lending
principal.

## 1. Why v0 is treasury-seed-only (no shares, no LPs)

The aggregator adapter (#398) is one-instance-**per-aggregator** + ERC-4626 because
many aggregators would otherwise commingle into one share token (E1). The backstop
v0 has a **single principal — the protocol treasury** — so:

- **No ERC-4626, no shares, no per-asset segregation needed yet.** A single
  `BackstopVault` holds multiple per-asset-pair intents; nothing is commingled
  (it is all protocol capital). Per-asset *slashing* segregation matters only once
  an opt-in LP tranche exists — that is **v1** (separate `StakeToken` vaults, own
  disclosure + audit), out of scope here.
- The v0 backstop is therefore **simpler than the adapter**: a treasury-owned
  lender contract with per-asset intents + governance caps, no share accounting.

## 2. Architecture — a standalone lender contract (reuses the adapter substrate)

The backstop is a **governance-controlled contract that IS a Vaipakam lender** —
the same proven pattern as `AggregatorAdapterImplementation`: it owns a per-user
vault (via the existing factory) and registers `LenderIntent`s. The single
behavioural difference from the adapter is **who funds it (treasury, not a
depositor) and how a fill is triggered (an on-chain-provable unmatched condition,
not keeper/depositor discretion).**

| Layer | Cardinality | Holds | Reuses |
| --- | --- | --- | --- |
| `BackstopAdminFacet` (or fold into `AdminFacet`) | one Diamond facet | seed/withdraw + per-asset caps + posted rate + the **three** kill-switches (`backstopEnabled` master + `backstopFillEnabled` + `backstopAbsorbEnabled`, §6) + the backstop registry; calls the vault's owner-only forwarders | governance pattern (#393 §4) |
| `BackstopVaultImplementation` | one shared logic (UUPS, owner = Diamond) | the code; **`onERC721Received`** (accepts the Diamond's lender-position mint, rejects foreign transfers — `matchIntent` `_safeMint`s the position NFT to the backstop, so without it every Role-A fill reverts, exactly as the adapter needed) | adapter shape (minus ERC-4626) |
| Backstop `ERC1967Proxy` | **one** (single protocol principal) | treasury-seeded capital, transiently; per-asset-pair `LenderIntent`s | `VaultFactoryFacet` (its own vault), `LenderIntentFacet` |
| per-user vault | one for the backstop | the backstop's idle/proceeds custody | already UUPS |
| `LenderIntent` | one per asset-pair | the curated standing-supply bounds | Diamond storage |

Anchors confirmed by scout: `LenderIntentFacet.setLenderIntent` /
`fundLenderIntent` (LenderIntentFacet.sol:181/299), `OfferMatchFacet.matchIntent`
(OfferMatchFacet.sol:359+), `ClaimFacet.claimAsLender`, `FallbackSnapshot`
(LibVaipakam.sol:1687-1695), the `Offer` struct (LibVaipakam.sol:1285+).

## 3. Funding — treasury seed (governance only)

Treasury == Diamond today (`treasuryBalances[asset]`, `LibFacet.getTreasury`),
fees accrue into it (`LibFacet.recordTreasuryAccrual`). The two roles need **two
distinct capital forms** (Codex #629 r2 P1) — Role A originates loans (capital must
be **liened** intent capital), Role B pays cash for collateral (capital must be a
**free, unencumbered** balance the backstop can `safeTransfer`). Seeding therefore
splits into two buckets, both segregated in the backstop's own vault:

**A dedicated treasury-seed primitive is required (Codex #629 r3 P1):** the existing
`fundLenderIntent` pulls tokens from `msg.sender`'s **wallet** via `vaultDepositERC20`,
whereas `treasuryBalances` are Diamond-held **accounting**. So seeding cannot route
through the vanilla fund path. Each seed call must: **debit `treasuryBalances[lend]`
→ transfer the ERC20 into the backstop's vault → `recordVaultDepositERC20` (create
the tracked vault balance) →** then (origination only) lien it.

- **Origination bucket** — `seedBackstopOrigination(lend, coll, amount)`
  (ADMIN/timelock): debit treasury → backstop vault (recorded) → lien as Role-A
  intent capital. (No wallet pull / allowance round-trip.)
- **Absorb-cash bucket** — `seedBackstopAbsorb(lend, amount)` (ADMIN/timelock):
  debit treasury → backstop vault (recorded) as a **free, un-liened** balance tracked
  per asset (`backstopAbsorbCash[lend]`). Role B (`claimAsLenderViaBackstop`) pays
  out of THIS bucket — it must never draw the liened origination capital (that would
  silently weaken Role-A funding/exposure guarantees), and the liened capital has no
  free balance to spend anyway.
- `withdrawBackstopToTreasury(...)` — governance: pulls **idle** origination capital
  (`withdrawLenderIntentCapital`) and/or free absorb cash back to treasury. Capital
  out on loans / warehoused as absorbed collateral returns as it resolves/liquidates.

## 4. Role A — counterparty-of-last-resort (PR 1)

**On-chain-provable trigger (never an off-chain "no match found" claim — that is
unverifiable and gameable; Research-399 §4).** A borrower offer is backstop-eligible
iff ALL hold on-chain:

1. `offer.offerType == Borrower`;
2. `offer.backstopEligibleAfter != 0` (the borrower **opted in** — new field, §4.1);
3. `block.timestamp >= offer.backstopEligibleAfter` (sat unmatched long enough);
4. **`!isOfferExpired(offer)`** — reuse the shared expiry predicate (which treats
   `block.timestamp >= expiresAt` as expired), NOT a separate `<= expiresAt` check.
   A separate boundary would let the backstop gate pass at exactly `expiresAt` while
   the underlying accept/match path rejects it → a guaranteed revert (Codex #629 P3).
5. **an unfilled remainder exists** — `offer.amount + (range) − offer.amountFilled > 0`,
   NOT `amountFilled == 0`. A partial/ranged offer that took a tiny natural fill
   before `backstopEligibleAfter` would otherwise be **permanently** disqualified,
   letting a dust lender grief a borrower who opted into last-resort liquidity
   (Codex #629 P2). The backstop fills the **remaining** unfilled slice. (AON offers
   reduce to the same check — full amount or nothing.)
6. **`!offer.accepted`** — the offer is not terminal (Codex #629 r4 P2). Direct
   accepts leave `amountFilled == 0`, so the remainder check alone would mis-classify
   an already-accepted offer as eligible and only fail later inside
   `matchIntent`/`previewMatch` with `OfferAccepted`. Check the terminal flag in the
   on-chain trigger itself.

### 4.1 New opt-in Offer field `backstopEligibleAfter`

Add `uint64 backstopEligibleAfter` to the `Offer` struct (kept **flat** — no
sub-structing, per the viaIR stack lesson from the encumbrance arc / `reference_viair_stack_too_deep_lever`).
Set at offer creation in `OfferCreateFacet`:
- `0` ⇒ not backstop-eligible (default; the offer is filled only by natural
  counterparties / the open path).
- non-zero ⇒ validated **`backstopEligibleAfter >= block.timestamp + minBackstopDelay`
  AND `backstopEligibleAfter < expiresAt`** (Codex #629 r2/r3 P2). The
  governance `minBackstopDelay` floor is **mandatory in the validation** (not merely
  "in the future") — otherwise `backstopEligibleAfter = block.timestamp + 1` would
  route a borrower to the treasury almost immediately, making the backstop a
  **first-choice** lender rather than an unmatched-after-a-genuine-interval fallback.
  Only the floor's *value* is governance-tunable. `expiresAt` must be set (a GTC
  offer with `expiresAt == 0` cannot be backstop-eligible). Pre-live, so the struct
  change is cheap; ABI + deploy-sanity follow.
- **Intent-fillability terms validated at opt-in (Codex #629 r4 P2):** backstop
  fills route through `matchIntent`, which rejects borrower offers that don't set
  `useFullTermInterest == true` or that set `allowsPartialRepay == true`. So the
  opt-in validation also requires `useFullTermInterest == true && allowsPartialRepay
  == false` — otherwise a borrower could opt an offer into the backstop that can
  *never* be backstop-filled, failing only after the last-resort deadline. Fail at
  creation instead.

### 4.2 Fill path — the backstop intent MUST be self-only

**Load-bearing (Codex #629 P1): the backstop's `LenderIntent` must be registered
`requiresKeeperAuth = true` with NO external keeper approval** — exactly the
adapter's posture. `matchIntent` is **openly callable** for non-keeper-gated intents,
so a normal fillable backstop intent would let **any solver call
`matchIntent(BackstopVault, …)` directly, bypassing `backstopEligibleAfter`,
the unfilled-remainder check, and `backstopEnabled` entirely.** With the self-only
gate, the *only* caller that can invoke `matchIntent` for the backstop is
`BackstopVault.backstopFill` itself (the intent-owner self-branch in
`LibAuth.requireKeeperForPrincipal`). Every backstop fill therefore passes through
the §4 gates.

`BackstopVault.backstopFill(offerId)` — **permissionless to call** (every §4 gate is
an on-chain fact; the self-only intent means the gates can't be skipped): validates
the §4 trigger, then calls `matchIntent` as the intent owner, originating a loan
**backstop-vault → borrower** within:
- **per-asset capacity cap** = the intent `maxExposure` (governance-set, NOT
  self-set as the adapter does);
- **posted backstop rate** = the intent `minRateBps` (governance-set) — the offer's
  rate must clear it, so the backstop's participation is **priced, never free**;
- **LTV ceiling** = the intent `maxInitLtvBps`;
- the existing **HF ≥ 1.5e18 + depth-tiered-LTV gate** inside `initiateLoan`;
- the §5b collateral-quality gates.

(On KYC-enabled deploys the BackstopVault must itself be KYC-provisioned — see §9
PR-1 deploy requirements.)

**`onERC721Received` accepts BOTH transient and final Diamond mints (Codex #629 r6
P1).** A Role-A fill mints the backstop **two** NFTs: `_materializeIntentSlice` →
`OfferCreateFacet` `_safeMint`s a *transient* `OfferCreated` NFT to the backstop,
which `_executeMatch` later burns before minting the actual lender-position NFT. So
the hook must use the adapter's predicate — **accept any Diamond mint
(`msg.sender == diamond && from == address(0)`)**, covering both the transient offer
NFT and the final lender NFT, while still rejecting holder→backstop transfers. A
"lender-position-mint-only" hook would revert at the transient mint and break every fill.

`loan.lender = BackstopVault`; fixed rate snapshotted at init (E2).

### 4.3 Recovering proceeds (Codex #629 P1)

`withdrawBackstopToTreasury` only releases **idle** intent-capital lien — it does
**not** recover a resolved loan's principal/interest, which (like any lender) must
be claimed first. So the backstop needs the adapter's `claimAndCompound`-style path:
- `backstopClaim(loanId, retryCalls)` — keeper/governance. **First gate (Codex #629
  r6 P2): `getLoanDetails(loanId).lender == address(this)`** — only the backstop's
  OWN originated loans (mirrors the adapter's `NotAdapterLoan` guard); a foreign
  lender-position NFT `transferFrom`'d onto the backstop (bypassing the receiver hook)
  must not be claimable + swept to treasury instead of its real lender. Then
  `claimAsLenderWithRetry` as the backstop. The normal claim withdraws lender proceeds
  to **`msg.sender` as a RAW token balance** (ClaimFacet.sol:365-375), NOT the per-user
  vault — so `backstopClaim` measures the raw balance delta (as `claimAndCompound`
  does), then sweeps it to treasury (below). **No auto-roll in v0.**
- **Treasury sweep MUST record `treasuryBalances` (Codex #629 r6 P1).** When treasury
  == Diamond, a plain ERC20 transfer of claimed proceeds / idle-withdraw returns /
  realized-sale cash from the BackstopVault to the Diamond leaves them as **untracked
  raw Diamond balance** — `TreasuryFacet.claimTreasuryFees`/conversion read
  `treasuryBalances`, which only changes via Diamond-side `recordTreasuryAccrual`. So
  the return path is a **Diamond-side sweep-and-record primitive** that transfers AND
  updates `treasuryBalances` atomically (not an adapter-style raw `sweepToPrincipal`).
- A `sweepNFTToPrincipal`-style recovery (→ treasury) for any foreign protocol NFT or
  in-kind residue, mirroring the adapter.

## 5. Role B — liquidator-of-last-resort (PR 2)

When an HF-liquidation's keeper swap fails, the loan goes `FallbackPending` and the
Diamond holds the collateral with a `FallbackSnapshot` split (lender / treasury /
borrower collateral shares + oracle-priced `lenderPrincipalDue`). The borrower
**cure window** stays open: `repayLoan` (RepayFacet.sol:207-211, within grace) and
`addCollateral` (AddCollateralFacet.sol:104-107) can **reactivate** the loan until
the lender claim finalizes, and `LibVaipakam` documents that **the lender claim is
what terminates the state** (not a repay-grace deadline).

**Reframe (Codex #629 P1 ×2): Role B is LENDER-INITIATED, not a permissionless
"grace elapsed" trigger.** A permissionless absorb keyed on the repay grace deadline
would close a loan the borrower could still cure via `addCollateral`, and could pay
the *stale* `loan.lender` rather than the current lender-position NFT owner. Instead,
the backstop is a **standing cash bid** that only the **current lender-NFT owner**
can hit, *through the existing claim path*:

`claimAsLenderViaBackstop(loanId, retryCalls)` — a claim variant where, instead of
receiving the `lenderCollateral` **in kind**, the lender is paid **cash** from the
backstop and the backstop takes that collateral slice.
- **Lender-authorized, KEEPER-executed with an OBJECTIVE retry (Codex #629 r3/r6 P1):**
  the spend must not hinge on caller-controlled "retry failure" — a lender could pass
  an empty or deliberately-reverting `retryCalls` to *force* a buyout even when a live
  DEX route exists. So the cash buyout is **executed by the backstop's designated
  keeper** (the same role that runs liquidations), which supplies a *genuine
  best-effort* `retryCalls`; the lender (current NFT owner) **authorizes** taking the
  cash exit (an on-chain opt-in flag on their FallbackPending claim). The lender always
  retains the normal self-service in-kind claim independently — the keeper buyout is an
  additional cash exit, never worse for the lender (cash at `lenderPrincipalDue` ≥ the
  in-kind value by the §guard). **Belt-and-suspenders:** even if a retry were skipped,
  the backstop is not harmed — it acquires collateral worth ≥ the cash it paid
  (the par guard below) and can run the same swap post-acquisition; the
  internal-match auto-dispatch (calldata-free, objective) always runs regardless.
- **Gate:** loan `FallbackPending`, `FallbackSnapshot.active`, the lender opt-in flag
  set by the current lender-position NFT owner, **and `_assertNotSanctioned`** on both
  the NFT owner and the executing keeper (Codex #629 r3 P1 — the normal claim screens
  before payout). Preserves the cure window: the borrower can cure (`addCollateral`/
  `repayLoan`) until the lender opts in (the lender choosing the cash exit is the
  lender choosing to claim — the existing state-terminating action).
- **Resolution-first, then a BACKSTOP-SPECIFIC failure branch (Codex #629 r2/r3 P1):**
  attempt the claim-time **internal-match auto-dispatch + the keeper's objective swap
  retry** first; if it resolves, done (no backstop capital spent). On failure, do
  **NOT** run the vanilla fallback-distribution path — that immediately credits the
  lender slice **in-kind** to `loan.lender`'s vault and clears `snap.active`, leaving
  nothing for the backstop to buy while the lender keeps the collateral. Instead a
  **backstop-specific resolver** routes `treasuryCollateral`/`borrowerCollateral`
  **normally**, transfers **only the lender slice** to the backstop, and marks the
  lender claim **cash-satisfied**.
- **Lender payout — backstop cash covers ONLY `lenderPrincipalDue` (Codex #629 r4
  P1):** the backstop pays the unresolved fallback principal due from the §3
  **absorb-cash bucket** (never the liened origination capital). Any accumulated
  **`heldForLender`** (principal-asset proceeds from a *prior partial* internal-match
  rescue) is **already deposited/reserved in `loan.lender`'s vault** — it is NOT new
  backstop exposure, so it is released/withdrawn to the current NFT owner through the
  **normal claim mechanics**, not paid again from treasury. Paying it from the
  absorb bucket would overpay treasury, strand the existing reservation, and bypass
  the §5.1 cap (which increments only by `lenderPrincipalDue`). So: backstop cash =
  `lenderPrincipalDue`; `heldForLender` = its existing vault balance, normal release.
- **Explicit share settlement (Codex #629 P1):** the backstop takes **only the
  `lenderCollateral` slice**. `treasuryCollateral` and `borrowerCollateral` route
  through the **normal `ClaimFacet` split unchanged** — they are not swept into the
  backstop. Per-loan traceability + the treasury/borrower entitlements survive.
- **Top-up handling (Codex #629 P1 / encumbrance arc #585/#591):** a `FallbackPending`
  loan that received a borrower `addCollateral` top-up has that top-up liened in the
  **borrower vault** (NOT in the Diamond-held `FallbackSnapshot`). In v0 such a loan
  (detected via `LibVaipakam.hasActiveFallbackTopUp`) is **excluded** from
  `claimAsLenderViaBackstop` and routed to the **normal claim**, whose existing
  release path already folds the borrower-vault top-up back to the borrower before
  close (the encumbrance-arc unwind). The backstop must not finalize such a loan
  itself — that is what would strand/mis-release the lien.
- **Shortfall rule (corrected — Codex #629 r1+r2 P1):** `lenderCollateral` is itself
  the oracle-priced collateral equivalent of `lenderPrincipalDue`, so a `(1 −
  margin)` haircut on that *same slice* would make `cover < lenderPrincipalDue`
  **always** and revert every absorb. There is no surplus collateral in the lender
  slice to haircut against (the surplus, if any, is the borrower's). So v0 takes the
  lender slice **at par**: pay `lenderPrincipalDue`, take `lenderCollateral`; **guard
  `oracleValue(lenderCollateral) >= lenderPrincipalDue`** using the **same
  round-up/dust-tolerant equivalence the fallback snapshot used** (Codex #629 r6 P2 —
  `lenderCollateral` came from the snapshot's integer-division split, so an exact
  `>=` would spuriously reject solvent absorbs off by rounding dust; reuse
  `LibFallback`'s collateral-equivalent math / a 1-wei tolerance so the guard is
  consistent with the protocol's own fair-value split), else **revert**
  `BackstopUndercollateralized` (the underwater / oracle-failure case where the
  lender slice is worth less than the due — the lender uses the normal in-kind claim
  instead). **No per-claim payout haircut in v0.** The backstop's risk buffer is the
  per-asset `backstopAbsorbCap` + the conservative curated-asset set (§5b), not a
  payout discount; it knowingly bears the post-acquisition price risk on warehoused
  collateral, bounded by that cap.
- Finalizes the loan via the lender-claim path's existing terminal transition
  (`FallbackPending` → `Defaulted`/`Settled`), consuming only the lender slice.

### 5.1 Separate absorb-exposure accounting (Codex #629 P1)

Role B spends seeded **cash** to acquire **collateral** — it is **not** a loan
origination, so the intent's `maxExposure`/live-principal counter does not and must
not track it (there is no `intentOrigin` release path for an absorbed third-party
loan). A naive per-call check against the origination cap would let repeated absorbs
**drain all seeded cash**. So v0 adds a dedicated, per-(principal,collateral)
**`backstopAbsorbExposure` counter**:
- **incremented** by `lenderPrincipalDue` (the cash debited from the §3
  **absorb-cash bucket**) on each `claimAsLenderViaBackstop`;
- **capped** by a governance per-asset `backstopAbsorbCap` (distinct from the Role-A
  origination `maxExposure`) — and bounded hard by the absorb-cash bucket balance;
- **released only on REALIZED principal-asset return** (Codex #629 r3 P2) — when the
  warehoused collateral is actually **sold back to cash** (or an explicit governance
  write-off), NOT on a plain collateral transfer to treasury. Merely moving unsold
  collateral to treasury does not replenish the absorb-cash bucket; releasing the
  counter then would let governance reseed + keep absorbing while prior, still-unsold
  collateral risk goes uncounted.

Both roles gated by `backstopEnabled`.

## 5b. Collateral-quality / adverse-selection defense (no human in the loop)

The defining risk of an **automated** counterparty: a malicious borrower posts an
offer backed by **dummy / illiquid / manipulable collateral** and walks away with
the lending asset — there is no human lender to eyeball the collateral. This is
defended in **four layers**, three of which the `matchIntent` substrate already
enforces (verified in code), plus one the backstop adds explicitly:

1. **The collateral asset is the backstop's curated choice, not the borrower's.**
   A `LenderIntent` is keyed `lenderIntent[lender][lendingAsset][collateralAsset]`
   (OfferMatchFacet.sol). `backstopFill` only fills an offer whose
   `collateralAsset` **equals the intent's vetted pair**. A borrower offering an
   arbitrary token has **no matching backstop intent** — nothing to fill. The
   borrower cannot substitute their own collateral asset.

2. **Illiquid / no-oracle / un-listed collateral is refused outright.**
   `matchIntent` derives `reqColl = LibRiskMath.minCollateralForLtvCap(...)` via the
   oracle (`_gatherUsd`). No resolvable price (illiquid / no feed) ⇒ `reqColl == 0`;
   no governance-set LTV (`capBps == 0`, not risk-listed) ⇒ `reqColl ==
   type(uint256).max`; **either reverts `LenderIntentCollateralUnresolvable`.** The
   "value illiquid collateral at $0, both parties **explicitly consent**" path is a
   **human-only** path; the backstop never reaches it — it refuses blind.

3. **Over-collateralization at the oracle price + HF ≥ 1.5e18 at init**, using the
   Phase-7b multi-venue oracle quorum + depth-tiered LTV + the liquidity
   classification ($1M volume + AMM depth) + the volatility-collapse threshold —
   which together defend the "looks liquid but is manipulable" vector.

**What the backstop adds (making the implicit defense first-class + conservative,
the listed-asset money-market posture):**

- **Governance-curated collateral allowlist.** The backstop registers intents
  **only** for vetted (lend, coll) pairs. Curation criteria: blue-chip liquid
  collateral with a robust multi-venue oracle + deep AMM + the existing risk
  params. This is the auto-fill admission gate; an un-curated asset is simply not
  a backstop pair.
- **Conservative LTV ceiling.** Backstop intents use a `maxInitLtvBps` **strictly
  below** a typical human lender's max — no discretion means a wider safety margin.
- **Re-assert liquidity at fill time.** `backstopFill` rejects if
  `checkLiquidity(collateralAsset) != Liquid` even for a once-vetted asset that has
  since lost depth (today the unresolvable-price revert covers the no-oracle case;
  an explicit live `checkLiquidity` gate also auto-refuses a *decayed/delisted*
  asset before originating).
- **Per-asset capacity cap** (the intent `maxExposure`) bounds concentration so no
  single manipulable asset can drain the backstop.

The same first three layers answer the identical question for the #398 aggregator
adapter: an aggregator only ever faces the single vetted collateral asset of its
adapter's pair, and `matchIntent` refuses unresolvable collateral for it too.

## 6. Governance — timelock-asymmetric (#393 §4)

- **Three kill-switches, all default OFF (Codex #629 r4 P2 — split per role):**
  `backstopEnabled` (master pause, both roles), `backstopFillEnabled` (Role A only),
  `backstopAbsorbEnabled` (Role B only). The two role gates let PR 2's much-riskier
  cash-buyout be staged/paused independently of the already-shipped PR 1 auto-fill —
  an absorb incident must not force disabling Role A, and vice-versa. (Same flag
  shape as the existing `lenderIntentEnabled` / range-order flags in `ProtocolConfig`.)
- Per-asset, Role A (origination): capacity cap (= intent `maxExposure`), posted
  min rate (= `minRateBps`), conservative init-LTV ceiling (= `maxInitLtvBps`).
- Per-asset, Role B (absorb): `backstopAbsorbCap` (distinct from the origination
  cap; bounds the §5.1 `backstopAbsorbExposure` counter) + the per-asset
  absorb-cash bucket balance. (No per-claim payout haircut in v0 — see §5; the
  lender slice is taken at par with an `oracleValue >= due` guard.)
- Asymmetric: **raise a cap = timelocked + guardian-revocable; lower a cap / pause =
  instant.** Seed / withdraw = ADMIN/timelock.

**Governance mutations run AS the backstop principal (Codex #629 r4 P1).**
`LenderIntentFacet.setLenderIntent` / `withdrawLenderIntentCapital` key to
`msg.sender`, so a Diamond admin facet calling them directly would mutate the
*admin's* intent, not the backstop's — leaving the backstop intent inactive/stuck.
So `setLenderIntent` (caps/rate — no token movement) and `withdrawLenderIntentCapital`
(idle → treasury) are **owner-only forwarders ON the `BackstopVault`** that call those
functions **as the vault** (exactly how `AggregatorAdapterImplementation` registers
its own intent in `initialize`). The Diamond-side governance surface calls the vault
forwarders (owner = Diamond); it never calls `LenderIntentFacet` for the backstop
principal itself. **Seeding is NOT one of these forwarders (Codex #629 r5 P1):** it
must use the §3 dedicated treasury-seed primitive (debit `treasuryBalances` → transfer
into the vault → `recordVaultDepositERC20` → lien), **never `fundLenderIntent`**,
which would wallet-pull from the BackstopVault (no balance/allowance) instead of
liening the already-recorded vault balance.

## 7. Ethos compliance

- **E1 (no commingling):** treasury-only capital; the backstop's vault is a
  *separate* per-user vault, isolated from every user vault; settles
  backstop→borrower; **no LP pooling at all in v0.**
- **E2 (fixed rate):** backstop-originated loans snapshot a fixed rate at init like
  any other loan; no live re-pricing.
- **Per-loan traceability:** the lender always sees the exact collateral backing
  their loan; on absorb, the backstop takes the custodied collateral and the loan
  closes with the snapshot consumed.

## 8. New vs. reused (minimise surface)

- **NEW:** `BackstopVaultImplementation` (adapter-shaped, no ERC-4626) with
  `onERC721Received` (accept Diamond mint, reject foreign), `backstopFill`,
  `backstopClaim`, `sweepToPrincipal`, and the owner-only intent forwarders; the
  backstop admin/governance surface (seed via the §3 treasury primitive / withdraw +
  origination caps + absorb cap + posted rate + the three kill-switches — **no
  absorb-margin knob**, §5); `Offer.backstopEligibleAfter` + its validation; the
  `claimAsLenderViaBackstop` claim variant in `ClaimFacet` (current-NFT-owner +
  sanctions gate, resolution-first, cash = `lenderPrincipalDue` only, explicit share
  settlement, par-with-`oracleValue>=due`, top-up exclusion); the §5.1
  `backstopAbsorbExposure` counter + cap + its **release-on-realized-cash** path.
- **REUSED:** `VaultFactoryFacet` (vault), `LenderIntentFacet` (intents,
  **self-only** for the backstop), `OfferMatchFacet.matchIntent` (origination via the
  self-branch), `FallbackSnapshot` + the `claimAsLender` ownership/terminal machinery,
  `LibVaipakam.hasActiveFallbackTopUp` (top-up exclusion), the governance pattern,
  treasury balances, deploy-sanity wiring.

## 9. PR split (two sequential PRs)

- **PR 1 — auto-counterparty:** `BackstopVaultImplementation` (self-only intent +
  `onERC721Received` + `backstopFill` + `backstopClaim` + `sweepToPrincipal` +
  owner-only intent forwarders) + provisioning/governance (seed via the §3 treasury
  primitive, origination caps, posted rate, `backstopEnabled` + `backstopFillEnabled`)
  + `Offer.backstopEligibleAfter` field + validation + the `!accepted`/unfilled-
  remainder/expiry trigger + a test that a backstop loan mints and later claims its
  lender NFT + deploy-sanity + ABI. **Deploy requirement (Codex #629 r6 P2):** on a
  KYC-enabled deploy the BackstopVault must be KYC-provisioned (governance grants it a
  tier), else `matchIntent` → `OfferAcceptFacet` applies the threshold to the backstop
  address and large fills revert `KYCRequired`; inert on retail (KYC off). The #627
  analog for the backstop. Codex full security-critical (fund-holding, HIGH).
- **PR 2 — liquidator-of-last-resort:** `backstopAbsorbEnabled` gate + the
  `claimAsLenderViaBackstop(loanId, retryCalls)` claim variant (current-NFT-owner +
  sanctions gate, resolution-first with a backstop-specific failure branch, backstop
  cash = `lenderPrincipalDue` ONLY — `heldForLender` is released by the normal claim
  from its existing vault reservation, not re-paid — par-with-`oracleValue>=due`,
  explicit share settlement, top-up exclusion) + `seedBackstopAbsorb` + the
  `backstopAbsorbExposure` counter/cap + the **realized-cash sale/write-off release
  entry point** that decrements it + tests. Codex full security-critical.
  (No `absorbSafetyMarginBps` — there is no per-claim payout haircut in v0.)

Each role is independently kill-switched (master + per-role gates, §6) and degrades
gracefully (off ⇒ prior phase unaffected).

## 10. Audit scope — HIGH (HybridIntentLayer §6)

Auto-counterparty origination from protocol capital; the on-chain trigger's
gameability (can a solver suppress matches to force a backstop fill? — mitigated:
the borrower opts in via `backstopEligibleAfter` and the backstop fills only its
*own* posted-rate terms, so a forced fill is still at a price the borrower
accepted); the absorb settlement's make-lender-whole correctness + cure-window
preservation; segregation (no user principal touched); governance caps. The v1 LP
tranche + slashing/first-loss accounting are a **separate doc + audit**.

## 11. Resolved decisions + remaining open questions

**Resolved (this design / Codex #629 round-1):**
- **`backstopFill` is permissionless to call, but the intent is self-only** — the
  caller is permissionless (gates are on-chain facts) while `requiresKeeperAuth =
  true` (no keeper grant) ensures only `backstopFill` can drive `matchIntent`,
  closing the open-`matchIntent` bypass.
- **Role B is lender-AUTHORIZED, keeper-executed** via `claimAsLenderViaBackstop`
  (not a permissionless grace trigger) — the current NFT owner opts into the cash
  exit; the backstop keeper executes with an objective retry; preserves the cure
  window + pays the current NFT owner.
- **Lender slice taken at par, guarded** — pay `lenderPrincipalDue`, take
  `lenderCollateral` iff `oracleValue(lenderCollateral) >= lenderPrincipalDue`, else
  revert `BackstopUndercollateralized`. **No per-claim payout haircut** (the lender
  slice already equals the due in value — a haircut would invert and revert every
  absorb); the backstop's buffer is the cap + curated assets.
- **Two seed buckets** — liened origination capital (Role A) vs free absorb cash
  (Role B); Role B never draws the liened bucket.
- **Internal-match-first** — `claimAsLenderViaBackstop` runs the existing claim-time
  internal-match + swap-retry resolution first; backstop cash-buyout only on failure.
- **Separate `backstopAbsorbExposure` counter + cap** for Role B (origination
  `maxExposure` does not track cash-for-collateral absorbs).
- **Topped-up FallbackPending excluded** from the backstop path → normal claim folds
  the borrower-vault top-up.
- **No auto-roll** — v0 recovers proceeds via `backstopClaim` (own-loan guarded;
  proceeds land as a RAW balance) → **Diamond-side sweep-and-record to treasury**
  (updates `treasuryBalances`), never re-funded through intent capital (§4.3).
- **Role B retry is keeper-executed + objective** (not caller-supplied), so a lender
  can't fake a retry-failure to force a buyout; bounded-safe by the par guard + cap.
- **Single backstop vault** with per-asset intents (single principal — nothing to
  segregate among); per-asset segregated vaults arrive with the v1 LP tranche.

**Remaining open questions:**
1. **Posted-rate reference** — v0 uses a governance-set per-asset min rate (intent
   `minRateBps`); a market-derived rate (#392/#400) is a later enhancement (v0 needs
   no oracle for rate).
2. **`minBackstopDelay` floor** — the governance minimum for how long an offer must
   sit before `backstopEligibleAfter` can fire (so the backstop stays a genuine
   fallback, not a fast first-choice); pick a starting value at impl time.
3. **Treasury-budgeted shortfall absorber** — deliberately deferred past v0 (today an
   underwater fallback simply isn't backstop-absorbable; the lender uses the normal
   in-kind claim); revisit with the v1 LP tranche. There is **no per-claim payout
   haircut** in v0 — the backstop takes the lender slice at par with the
   `oracleValue >= due` guard.
