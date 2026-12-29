# Treasury Subsystem — Functional Specification (Auditor Copy)

> **To be replaced in part.** The treasury becomes its own contract, apart from the
> platform: [`TreasuryVaultDesign.md`](TreasuryVaultDesign.md) (#3977, approved by the
> owner on 23 December 2026). Once it is built, that document governs; the
> conversion and the payroll described here go.

**Status:** As-built (T-600), branch `feat/t600-treasury-founder-comp`.
**Audience:** Security auditors, the contracts engineer, governance.
**Companion docs:**
- [`TreasuryAndFounderDistribution.md`](TreasuryAndFounderDistribution.md) — design rationale + the rejected per-fee auto-route + the legal analysis (§2, §6, §12).
- [`TreasuryExplainer.md`](TreasuryExplainer.md) — the same subsystem in plain language for users.
- [`../FunctionalSpecs/TokenomicsTechSpec.md`](../FunctionalSpecs/TokenomicsTechSpec.md) §3 / §3a — VPFI allocation + people-pool semantics.

This document is the precise functional surface of the treasury
subsystem. Where it conflicts with prose in `TreasuryAndFounderDistribution.md`
§1–§11 (an evolving design proposal), **this document governs** — it
reflects shipped code.

---

## 1. Scope

The treasury subsystem covers four concerns:

1. **Fee accumulation** — protocol fees land in the Diamond, tracked per-asset.
2. **Conversion** — accumulated fee assets are converted into a governance-set target allocation of ETH / wrapped-BTC / VPFI.
3. **Founder / contributor payroll** — continuous salary streams paid from the treasury.
4. **Genesis vesting** — cliff + linear vesting wallets for token grants.

Facets / contracts: `TreasuryFacet`, `ConfigFacet` (knobs), `PayrollFacet`,
`VaipakamVestingWallet`. Shared storage in `LibVaipakam`.

---

## 2. Fee accumulation (pre-existing)

Fees from interest yield, loan-initiation, liquidation handling, late
fees etc. accrue through `LibFacet.recordTreasuryAccrual(asset, amount)`
into `s.treasuryBalances[asset]`. This is unchanged by T-600 and is the
*only* writer of fee inflows.

**Diamond-as-treasury mode.** `s.treasury` is configurable. When
`s.treasury == address(this)` (the Diamond is its own treasury) fee
tokens physically rest in the Diamond and `treasuryBalances` tracks
them. When `s.treasury` is an external EOA/multisig, fees are forwarded
out and `treasuryBalances` is not populated. **The convert function and
the payroll streams require Diamond-as-treasury mode** — they act only
on funds inside the Diamond.

> **#3569 (2026-11-12):** `s.treasury` is no longer the treasury, and
> `AdminFacet.setTreasury` is removed. The treasury is the `TREASURY`
> endpoint of the vault code; `AdminFacet.getTreasury()` reads the current
> version's. Diamond-as-treasury mode now means **the current vault code
> names the Diamond**, and that is what `convertTreasuryAsset`, payroll
> funding and the backstop seed and withdraw check. `recordTreasuryAccrual`
> counts a fee only when it actually reached the Diamond: a fee drawn from a
> vault goes to the treasury that vault's own code names, so a vault pinned
> to an older version can still pay an older treasury. A fee with no
> treasury set is refused (`TreasuryUnset`). Read `s.treasury == address(this)`
> below (and in §8) with that meaning.

The T-051 chokepoint counter (`protocolTrackedVaultBalance`) keeps
protocol-tracked balances distinct from unsolicited dust; the convert
function reads `treasuryBalances` (clean), never raw `balanceOf`.

---

## 3. `TreasuryFacet.convertTreasuryAsset`

```solidity
function convertTreasuryAsset(
    address tokenIn,
    LibSwap.AdapterCall[][] calldata perTargetCalls,
    uint256[] calldata minOuts
) external nonReentrant whenNotPaused onlyRole(ADMIN_ROLE);
```

Converts the accumulated treasury balance of one input asset (or one
tranche of it, where a per-token cap is set — #3414)
across the **configured target allocation** — the governance-set
`s.treasuryConvertTargets` list of `(asset, bps)` entries (§4). One
`tokenIn` per call — a keeper loops off-chain; each call is atomic and
independently auditable. `perTargetCalls[i]` / `minOuts[i]` align
positionally with target `i`, so both arrays must have exactly the
configured target count.

**Control flow (in order):**

1. `s.treasury == address(this)` else revert `TreasuryNotDiamond`.
2. `tokenIn != address(0)` else revert `InvalidAddress`.
3. `balance = s.treasuryBalances[tokenIn]`; `balance != 0` else revert `ZeroAmount`.
4. Eligibility gate (`_eligibleForConversion`) else revert `ConversionNotEligible` — see §3.1.
5. `n = s.treasuryConvertTargets.length`; `n != 0` else revert `TreasuryConvertNoTargets`. `perTargetCalls.length == n` and `minOuts.length == n` else revert `TreasuryConvertArityMismatch(provided, n)`.
6. **Tranche (#3414)**: `amountIn = balance`, or `cfgTreasuryConvertMaxTranche[tokenIn]` when that cap is non-zero and smaller (`setTreasuryConvertMaxTranche`, ADMIN_ROLE).
7. **CEI**: `treasuryBalances[tokenIn] = balance − amountIn` and `treasuryLastConversionAt = block.timestamp` are written *before* any external swap.
8. For each target `i`: `amount = (i == n−1) ? amountIn − allocated : amountIn·targets[i].bps/10000`. The **final entry absorbs** integer-division rounding, so the legs always sum back to exactly `amountIn`. Settle via `_convertLeg` (§3.2).
9. Emit `TreasuryConverted(tokenIn, amountIn, n)`.

### 3.1 Eligibility gate

A conversion is eligible when **either** leg holds:
- **Time leg** — `block.timestamp − treasuryLastConversionAt ≥ maxIntervalDays·1 days`. A never-converted treasury (`treasuryLastConversionAt == 0`) trivially satisfies this — the first conversion is always allowed.
- **Value leg** — the numeraire value of `balance` ≥ `treasuryConvertUsdThreshold`. Best-effort: priced via `OracleFacet.tryGetAssetPrice` (never reverts); an unpriceable asset leaves only the time leg in force.

Purpose: stops dust-sized griefing conversions and treasury stagnation.

### 3.2 `_convertLeg` (private)

For each (tokenIn → tokenOut, amount) leg:
- `amount == 0` → no-op.
- `tokenIn == tokenOut` → **skip the swap**; credit `amount` straight back to `treasuryBalances[tokenOut]` (the slice already *is* the target — no self-swap).
- otherwise → derive the floor (#3414): `oracleOut` = the oracle value of `amount` in `tokenOut` (`LibFallback.tryOracleRate`, the reader a liquidation prices its swap with; unpriced → revert `TreasuryConvertUnpriced(tokenIn, tokenOut)`, distrusted → the oracle's divergence error), `floorBps = SaleFloorFacet.swapFloorBps(tokenIn, tokenOut).bps`, `minOut = max(oracleOut·(10000 − floorBps)/10000, minOuts[i])` — the caller can only raise it. Then `LibSwap.swapWithFailover(0, tokenIn, tokenOut, amount, minOut, address(this), calls)` and emit `TreasuryConvertLeg(tokenIn, tokenOut, amount, outAmount, oracleOut, floorBps, minOut)`. The `loanId` argument is the sentinel **`0`** — loan ids are 1-based, so `0` marks a treasury conversion in the swap-event stream. On soft-failure (`success == false`, every adapter exhausted) → revert `TreasuryConvertSwapFailed(tokenOut)`; because step 7 already zeroed the input balance, the whole-call revert rolls that back — **funds are never lost**. On success, credit `outAmount` to `treasuryBalances[tokenOut]`.

`recipient` is always `address(this)` — converted output stays inside
the Diamond, re-credited to `treasuryBalances`. Distribution out of the
treasury (buyback / staker boost / operating budget) is a *separate*
governance action, not part of this function.

### 3.3 Errors / events

Errors: `TreasuryNotDiamond`, `ZeroAmount`, `ConversionNotEligible`,
`TreasuryConvertNoTargets`, `TreasuryConvertArityMismatch(provided, expected)`,
`TreasuryConvertSwapFailed(tokenOut)`, `InvalidAddress`.
Event: `TreasuryConverted(tokenIn, amountIn, targetCount)`.

---

## 4. Configuration (`ConfigFacet`)

All `onlyRole(ADMIN_ROLE)` (Timelock post-handover).

### 4.1 Target allocation — `setTreasuryConvertTargets`

```solidity
function setTreasuryConvertTargets(LibVaipakam.TreasuryConvertTarget[] calldata targets)
    external onlyRole(ADMIN_ROLE);   // TreasuryConvertTarget { address asset; uint16 bps; }
```

The convert target allocation is a **fully governance-configurable
list** of `(asset, bps)` entries — there is no hardcoded ETH/wBTC/VPFI
set and no compile-time default (asset addresses are per-chain). This
**single atomic setter expresses add / remove / reweight** — the caller
passes the complete desired list each time. Validated on **every**
write, so the sum-to-10000 invariant can never be transiently broken:

- 1 .. `MAX_TREASURY_CONVERT_TARGETS` (8) entries — else `InvalidTreasuryConvertTargets("empty"|"too-many")`.
- no zero `asset` — else `…("zero-asset")`.
- no duplicate `asset` — else `…("duplicate-asset")`.
- the `bps` of all entries sum to exactly `10000` — else `…("bps-not-10000")`.

List **order matters** — the final entry absorbs `convertTreasuryAsset`'s
rounding dust. A fresh deploy has an empty list ⇒ `convertTreasuryAsset`
reverts `TreasuryConvertNoTargets` until governance configures it.
Recommended first list: `[(WETH, 4000), (wBTC, 3000), (VPFI, 3000)]`.

**Since #3414 every swapped leg needs an oracle price on both sides**, so
a target the protocol cannot price (VPFI, which has no protocol price
source by design) is reachable only by its own input — a VPFI balance is
credited straight back to the VPFI target with no swap. Converting any
OTHER input against a list that names VPFI reverts
`TreasuryConvertUnpriced(tokenIn, VPFI)`: buying VPFI goes through the
buyback auction path (`commitBuybackIntentValidated`), never through a
floorless swap. A list meant for non-VPFI inputs therefore names priced
assets only, for example `[(WETH, 5000), (wBTC, 5000)]`.

### 4.2 Eligibility thresholds — `setTreasuryConvertThresholds`

`setTreasuryConvertThresholds(uint256 usdThreshold, uint32 maxIntervalDays)`
— stored on `ProtocolConfig`; a stored `0` resolves to the library
default (`10_000e18` / `30`) via the `cfg*` getters. Any other value outside
`100e18` to `10_000_000e18`, or outside 1 to 365 days, reverts
`ParameterOutOfRange` (#5058). Both setters and the view are on
`TreasuryFacet`, beside the conversion they govern.

### 4.3 View

`getTreasuryConvertConfig()` returns
`(TreasuryConvertTarget[] targets, usdThreshold, maxIntervalDays, lastConversionAt)`.
Events: `TreasuryConvertTargetsSet(count)`, `TreasuryConvertThresholdsSet`.

---

## 5. `PayrollFacet` — founder / contributor salary streams

A salary stream pays a beneficiary a continuous per-second amount out of
treasury funds. It is the on-chain mechanism for **Layer 2** of the
founder-income model (§12 of `TreasuryAndFounderDistribution.md`).

### 5.1 Data model — `PayrollStream`

```
beneficiary, asset, ratePerSecond, funded, withdrawn,
accruedAtAnchor, lastRateChangeAt, paused, exists
```
`s.payrollStreams[id]`; `s.payrollStreamCount` is the 1-based id source
(id 0 is the "no stream" sentinel).

### 5.2 Accrual math

```
accrued      = accruedAtAnchor + (paused ? 0 : (now − lastRateChangeAt)·ratePerSecond)
withdrawable = min(accrued, funded) − withdrawn
```

`_settleAccrual` folds the live window into `accruedAtAnchor` and
re-stamps `lastRateChangeAt` — invoked before every rate change / pause
toggle so a change is **never retroactive**.

### 5.3 Surface

| Function | Access | Notes |
| --- | --- | --- |
| `createPayrollStream(beneficiary, asset, rate) → id` | ADMIN_ROLE | `beneficiary`/`asset` non-zero. |
| `fundPayrollStream(streamId, amount)` | ADMIN_ROLE | Debits `treasuryBalances[asset]` into `funded`. Reverts `PayrollTreasuryInsufficient` if short, `PayrollTreasuryNotDiamond` if not Diamond-as-treasury. **The only `funded` writer.** |
| `setPayrollRate(streamId, newRate)` | ADMIN_ROLE | Settles accrual at the old rate first. |
| `setPayrollStreamPaused(streamId, bool)` | ADMIN_ROLE | Paused window does not accrue. |
| `withdrawSalary(streamId)` | beneficiary only | `nonReentrant`, CEI, Tier-1 sanctions-gated. No timelock delay — earned wages. |
| `getPayrollStream` / `getWithdrawableSalary` / `getPayrollStreamCount` | view | — |

### 5.4 The load-bearing invariant (audit focus)

**`withdrawable` is clamped to `funded`.** A stream pays out only what
governance has *deliberately* deposited via `fundPayrollStream`. There
is **no code path** — none — from a fee accrual or from
`convertTreasuryAsset` into `funded` / `ratePerSecond`. This is the
structural property that makes the salary *compensation for services*
rather than a securities-style automatic revenue share (see
`TreasuryAndFounderDistribution.md` §2A, §12.3). Regression test:
`test_treasuryAccrual_doesNotFundStream`.

Errors: `PayrollStreamNotFound`, `NotPayrollBeneficiary`,
`NothingToWithdraw`, `ZeroFundAmount`, `PayrollTreasuryInsufficient`,
`PayrollTreasuryNotDiamond`. Events: `PayrollStreamCreated`,
`PayrollStreamFunded`, `PayrollRateSet`, `SalaryWithdrawn`,
`PayrollStreamPauseSet`.

---

## 6. `VaipakamVestingWallet` — genesis vesting

A concrete cliff + linear vesting wallet (a thin wrapper making OZ's
`abstract VestingWalletCliff` deployable). One instance per grantee
(founder, developer/team hire, early contributor, the ecosystem pool).

`constructor(beneficiary, startTimestamp, durationSeconds, cliffSeconds)`.
Nothing releasable before `start + cliff`; linear thereafter.
`release(token)` is permissionless and always pays the beneficiary.
Non-upgradeable by design — no admin key can alter a schedule after
grant. Funded once by `TreasuryFacet.mintVPFI(walletAddress, amount)`.

---

## 7. Access control & phasing

- **Phase 1** — ADMIN_ROLE (the deployer/admin EOA) triggers convert + payroll-admin functions.
- **Phase 2** — those move behind the 48h `VaipakamTimelock`. `withdrawSalary` stays beneficiary-callable with no delay.
- **Phase 3** — governance-proposal-driven, optionally public post-delay execution.

---

## 8. Invariants for the auditor to confirm

1. `convertTreasuryAsset` is inert (`TreasuryNotDiamond`) unless `s.treasury == address(this)`.
2. After a conversion, `treasuryBalances[tokenIn]` is 0 and the per-target credited amounts sum back to exactly the converted balance — the final target entry absorbs rounding.
3. A swap soft-failure reverts the whole call; no partial state, no lost funds.
4. `withdrawSalary` can never pay more than `funded − withdrawn`; `withdrawn` is monotone.
5. No code path links `recordTreasuryAccrual` / `convertTreasuryAsset` → `fundPayrollStream` / `setPayrollRate`.
6. `setPayrollRate` / pause are non-retroactive (accrual settled at the prior rate).
7. New `ProtocolConfig` fields + `PayrollStream` mapping are storage-appended (prelive; layout is repacked under EC-006 before mainnet).

---

## 9. Out of scope / pre-TGE legal gate

The contract code is built and test-covered. The genesis *actions* —
`mintVPFI` into vesting wallets, `createPayrollStream` with a real
beneficiary/rate, the first real `fundPayrollStream` — are gated on a
securities-lawyer sign-off (`TreasuryAndFounderDistribution.md` §6).
`DeployFounderVesting.s.sol` enforces this: it deploys an *empty*
vesting wallet unless `CONFIRM_TGE_FUNDING=YES` is set.

Test coverage: `contracts/test/TreasuryConvertAndPayroll.t.sol`
(19 cases). Full suite green at implementation time:
1979 passed / 0 failed / 5 skipped.
