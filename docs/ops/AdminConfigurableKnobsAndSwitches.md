# Protocol-Configurable Knobs and Switches

Functional reference for every governance-tunable parameter in the
Vaipakam Diamond. Audience: protocol auditors, governance signers, ops.

This document is **prose-only** — no Solidity, no selector signatures,
no addresses. The intent is to surface the policy each knob enforces,
the operational range it can move within, and what would happen if a
compromised admin or governance multisig pushed it to either extreme.
For the on-chain wiring, cross-reference `contracts/src/facets/*` and
the constants in `contracts/src/libraries/LibVaipakam.sol`.

---

## How range guards protect the protocol

Every governance-tunable numeric parameter on the Diamond is bounded
by a compiled-in `[min, max]` window, apart from the few named under
[Settings with no fixed range](#settings-with-no-fixed-range). The setter rejects any write
outside the window with a structured `ParameterOutOfRange(name, value,
min, max)` revert. The point of the guard is **defense against admin
or governance compromise** — even if a multisig is taken over, the
attacker cannot push the parameter to a degenerate value (zero
on a load-bearing constant, infinity on a freshness budget, etc.)
without first deploying a contract upgrade. Upgrades themselves go
through a separate timelocked path with its own multisig requirement.

The guards are **policy-encoded, not pure validation**. Each window is
chosen so the values inside it are credible operational settings;
values outside represent either operator error (typo, pasting wrong
denomination) or hostile intent. Either case warrants a hard revert
rather than acceptance.

A knob defaulting to "library default" (often signalled by a stored
`0`) is fine and intended. The fallback values live alongside the
range constants in the library; reading the `getX()` view always
returns the _effective_ value (default OR stored, whichever applies).

---

## Fees and protocol economics

### When a fee change applies

Every fee is set on `FeeLevelsFacet` and follows one rule
(`LibFeeLevels`):

- A change that can make any payer pay more is a **rise**. It is
  announced (`FeeRiseAnnounced`, with its date) and applies **30 days
  later**, by itself. A mixed change (one part up, another down) is a
  rise and waits whole.
- Any other change is a **cut** and applies at once
  (`FeeLevelChanged`). A cut made while a rise waits withdraws the rise
  (`FeeRiseDropped`). Announcing another rise starts the 30 days again.
- The wait comes on top of the timelock, whichever route carries the
  call. A cut goes the ordinary way, never the urgent one.
- Before the Diamond is first opened nothing waits, so the launch
  settings apply as they are written. A test network waits one hour.

`getFeeLevels()` reads every fee: what is in force, its bounds, and what
waits with its date. `getAssetRewardCap(asset)` reads one asset's own
limit on the caller's reward.

| Fee | Setter | Default | Bounds |
| --- | --- | --- | --- |
| Opening fee: first-period rate, first period, yearly rate, limit per year | `setLoanInitiationFee` | 0.2%, 30 days, 0.8%, 1.2% | 0.3%, 7 to 90 days, 1.2%, 1.8% |
| Platform's share of interest | `setTreasuryFeeBps` | 10% | twice the interest floor to 15% |
| Handling fee of a forced sale | `setLiquidationHandlingFeeBps` | 2% | 3% |
| Caller's reward: base, most | `setCallerReward` | 6%, 3% | 10%, 4% |
| One asset's own limit on that reward | `setAssetRewardCapBps` | none | the most in force |
| In-kind close-out: lender's extra, platform's part | `setFallbackSplit` | 3%, 2% | 5%, 3% |
| Internal match fee, each side | `setInternalMatchFeeBps` | 1.5% | 3% |
| Paid notifications | `setNotificationFee` | 0.5 VPFI | 0.1 to 5 VPFI |
| VPFI discount table: four discounts, four starts | `setVpfiDiscountTable` | see below | 90% per tier |
| Invited borrower's reduction | `setInvitedReductionBps` | 10% | 30% |
| Platform's part of a flash loan's fee | `setFlashPlatformShareBps` | 0% | the interest share in force |

**A loan keeps the fees it opened with.** They are written on the loan
when it opens (`LibLoanFees`), and no setting changes them afterwards.
One event lowers them: when the lender's side is **sold**, each figure
becomes the lower of the loan's own and the one in force
(`LoanFeesLoweredAtSale`). `saleFees(loanId)` reads both.

### Treasury fee on lender interest

Default 10% of accrued lender interest goes to treasury (the #3649 fee
levels, owner decision 2026-11-17), at most 15%. The least is twice the
interest floor of the treasury's split, so that the floor is always
covered.

### Loan-initiation fee

Charged once when the offer is accepted, at a rate set by the loan's
agreed term (#4226, replacing the #3649 rule). Four settings, set
together through one knob,
`FeeLevelsFacet.setLoanInitiationFee(firstPeriodBps, firstPeriodDays,
yearlyBps, yearlyLimitBps)` (`ADMIN_ROLE`, so the Timelock after
handover). `getLoanInitiationFee` reads the four in force and their
limits; an announced rise is in `getFeeLevels()`. Until the first write the defaults apply:

- first-period rate — default 0.2% of principal, bounded 0% – 0.3%;
- first period — default 30 days, bounded 7 – 90;
- yearly rate — default 0.8%, bounded 0% – 1.2%;
- limit per year of term — default 1.2%, bounded 0% – 1.8%.

Zero is a valid rate. A term up to the first period
pays the first-period rate by the day (rate × term ÷ first period); a
longer term pays the first-period rate plus the yearly rate by the day
for each day past the first period (yearly rate × days past ÷ 365).
A fee that would come out above the limit per year of term, by the day,
is the limit instead. There is no step at the boundary, and the amount is
rounded down. At the widest settings the fee at the longest term the
platform admits (`MAX_OFFER_DURATION_DAYS_CEIL`, 4,385 days) is about
21.6%, inside the 50% fee ceiling.

A loan stamps its rate at origination, so a write re-prices no open
loan. The one later charge is an **extension**: it pays the fee at
the new total term less the fee already paid for, on the principal
outstanding, under the settings in force at the extension (after the
borrower's hold-tier discount; `quoteExtensionFee` reads it). A
signed order's initiation-fee cap is compared with the rate at its
term rounded up, so a rise can make a standing
signed order unfillable until the fee comes back down.

**It is charged in the LENDING ASSET, not in VPFI.** #1352 moved the
fee into the lending asset, and #1980 removed the old peg-held
borrower path from the code: no loan puts any VPFI into a borrower-LIF
holding, and no loan earns a settlement rebate. That is NOT the
broader claim that no VPFI moves at origination: a loan whose party
opts into the **Full tariff** does hand that party's non-refundable
`C*` into the Diamond, credited to the recycle bucket. Different
holder, different counter, no rebate. The borrower's
time-weighted VPFI hold tier is applied as a **direct reduction of
the lending-asset fee at acceptance** (the "HoldOnly" path), pinned
at origination so a post-hoc top-up cannot game it. Two conditions
narrow it: the borrower must have given platform consent, and the
lending asset must be liquid — an illiquid loan pays the full fee.

The discount **cannot take the fee to zero.** It is clamped at 50%
(`MAX_FEE_DISCOUNT_BPS`), so half the gross fee is the effective
floor no matter how much VPFI is held or which tariff is opted into.

There is no older lifecycle still running. The platform is pre-live
and every chain is deployed fresh, so no loan was ever opened on the
peg-held path; the up-front VPFI charge, the rebate at proper
close and the forfeit on default are gone from the code (#1980).
No knob turns them back on.

### Slices of the opening fee (#4226)

The fee the borrower is charged, `C` (after the holder's discount and
the invited reduction), is divided in fixed slices. No slice depends on
another, and each is a rate of `C`, rounded down:

| Slice | Default | Range | Knob |
|---|---|---|---|
| Matcher (a third party that made the fill) | 20% | 0 – 30% | `FeeLevelsFacet.setLifMatcherFeeBps` (`LifMatcherFeeBpsSet`) |
| Named integrator (an entry's own rate stays inside it) | 20% | 0 – 30% | `IntegratorFacet.setIntegratorDefaultRate` (`IntegratorDefaultRateSet`) |
| Inviter, during the referral period | 10% | 0 – 30% | `ReferralFacet.setInviterShareBps` (`InviterShareSet`) |
| Invited borrower's reduction (not a slice: what is not charged) | 10% | 0 – 30% | `FeeLevelsFacet.setInvitedReductionBps` (a smaller reduction is a rise) |
| Referral period | 180 days | 30 – 365 days | `ReferralFacet.setReferralPeriodDays` (`ReferralPeriodSet`) |
| Treasury's part of the remainder (the reserve takes the rest) | 50% | 25 – 75% | `FeeLevelsFacet.setTreasuryFeeSplit` (`TreasuryFeeSplitSet`, with the interest floor) |

The matcher, integrator and inviter slices together are **at most
50%**, and every one of the three setters refuses a value that would
break it (`SlicesAboveLimit`), so the remainder is never under half of
`C`. Zero is a valid value for each slice: every setting carries an
explicit set mark, so zero no longer means "use the default". Each
setter emits the caller and the old and new values, and
`FeeLevelsFacet.getFeeSettings` returns every value in force with its
limits. A change applies to loans opened afterwards; a loan's fee is
fixed when it opens.

A slice that has no payee, is refused or cannot be delivered stays in
the remainder, and the loan opens either way. Nothing is paid to a
party to the loan or to a flagged wallet, so **a direct accept pays no
matcher slice** (its caller is the borrower or the lender); only a
third party's `matchOffers` does. The matcher slice is paid from the
lender's vault to the matcher's wallet in one isolated step and stated
by `MatcherSliceSettled` (amount and whether it was delivered). An
extension's added fee carries no slices: it is split between the
treasury and the reserve like a remainder.

Worked example, $10,000 for 30 days through a third-party match naming
an integrator: not invited, charged $20: matcher $4, integrator $4,
treasury $6, reserve $6. Invited, charged $18: matcher $3.60,
integrator $3.60, inviter $1.80, treasury $4.50, reserve $4.50.

All of these are charged in the lending asset. The `OfferMatched`
event's `lifMatcherFee` field is an estimate at the list fee; the slice
actually paid is `MatcherSliceSettled`'s, and is lower on a discounted
or invited fill.

### VPFI tier discount thresholds + tier discount BPS

(4 values
each, set together with `FeeLevelsFacet.setVpfiDiscountTable`; a start is
a whole number of millionths of a VPFI). A smaller discount or a later
start is a rise and waits. Configures the time-weighted VPFI staking tier system that
discounts the loan-initiation fee. Thresholds must be strictly
monotonic; discount BPS each ≤ `MAX_DISCOUNT_BPS` (90%) and
non-decreasing across tiers. Setter rejects non-monotone or
above-cap writes.

The per-tier ceiling is **not** the ceiling that actually binds. A
borrower's effective discount is the tier value plus, where the
per-party Full tariff is enabled and confirmed for that loan, a flat
+10-point bonus — and the sum is then clamped to 50%
(`MAX_FEE_DISCOUNT_BPS`) before it is applied. So configuring a
90%-BPS tier does not create a 90% discount; it creates a discount
that clamps to half. The same clamp bounds the lender-side interest-fee
discount.

The accumulator that produces the time-weighted value re-stamps at
the **post-mutation** vault balance on every change, so an unstake
takes effect immediately across every open loan's average rather
than at the next balance change.

### Handling fee and caller's reward of a forced sale; the most slippage

The handling fee (`setLiquidationHandlingFeeBps`) and the caller's reward
(`setCallerReward`: the base the slippage is taken from, and the most it
pays) are fees and follow the rule at the top of this section. One
asset's own lower limit on the reward is `setAssetRewardCapBps`. A loan
uses the figures it recorded when it opened, for every asset it pledged
the lowest limit among them.

The most slippage a forced sale may take is no fee. It is set with
`ConfigFacet.setMaxLiquidationSlippageBps` and applies at once.

### How a liquidation ends a loan: part sale or full close

(`LoanFiguresFacet.setClosingFigures(closingLineBps, closingTargetBps,
verySmallDebt)`, `ADMIN_ROLE`; read with `getLoanFigureSettings`.) The
contract decides, before anything is sold, whether a liquidation sells part
of the collateral and leaves the loan open or closes it whole. No caller
chooses. `LiquidationFormFacet.liquidationForm(loanId)` shows the decision and
its reason. `0` restores a default.

- **Closing line** (default `9_500` = health 0.95, range 0.92 to 0.98). At or
  above it and under a health of 1, a part sale brings the loan back. Below
  it, the loan is closed whole.
- **Target of a part sale** (default `10_500` = health 1.05, range 1.02 to
  1.20). A part sale that would end below it is undone.
- **Very small debt** (whole units of the numeraire; default 1,000, on
  Ethereum 5,000; range 100 to 10,000). A loan this small, or one a part sale
  would leave this small, is closed whole.

A loan records its closing line and target when it opens, so a change binds
new loans only. The setter refuses figures under which a loan at its closing
line could hold too little to pay what it owes (`ClosingLineTooLow`).

### Liquidation lines, starting caps and the lending limit

(`LoanFiguresFacet`, `ADMIN_ROLE`. Each `0` restores its default. A loan
records its line and its cap when it opens.)

| Setter | What it sets | Range | Default |
|---|---|---|---|
| `setTierLiquidationLtvBps(t1, t2, t3)` | liquidation line per tier, not falling with depth | 65-80% / 75-85% / 80-88% | 75% / 80% / 85% |
| `setTierLtvParams(...)` | most a tier's starting cap may ever be, and what is taken off other platforms' figure | ceiling up to 75%, haircut up to 10 points | 55% / 69% / 75% |
| `setCapLimits(margin, leastCap)` | how far a cap lies under its tier's line; the least cap of a loan with no tier | 5-30 points; 10-40% | 10 points; 20% |
| `setLendingLimit(limitX100)` | most principal open priced loans may owe in one asset, as a multiple of its proven size | 1x to 20x, never above the exposure limit | 5x |

No cap may stand above its tier's line less the margin: a setter that would
bring that about is refused (`CapAboveLineLessMargin`).

### Loan-admission HF floor (#394)

(`RiskFacet.setMinHealthFactor(uint256)` / `getMinHealthFactor()`,
`RISK_ADMIN_ROLE`.) The minimum Health Factor a **new** loan must clear at
admission where its two assets do not both have a depth tier. Defaults to `1.5e18`
(the `MIN_HEALTH_FACTOR` library default) when the on-chain override is unset
(`0`); range-bounded `[1.2e18, 2.0e18]`. This is the protocol's per-deploy
risk-appetite dial — tighten it in a volatile regime, loosen it for a
proven-safe book — **without a contract redeploy**.

Three properties keep it safe:

- **Prospective only.** Each loan snapshots the floor it was admitted under
  (`Loan.minHealthFactorAtInit`) plus the effective init-LTV cap
  (`Loan.initLtvCapBpsAtInit`); every post-admission check (collateral
  withdrawal, fallback-cure, refinance)
  reads that snapshot, so a retune never retroactively loosens *or* tightens
  an open position's buffer.

  **Two steps deliberately do NOT read it.** `RepayFacet.repayPartial`
  reads no price and no health factor at all: it lowers the debt and leaves
  the collateral where it is. The partial swap-to-repay path sells
  collateral, so it enforces a direction: a sale that would leave a lower
  health factor reverts `PartialSwapWorsensHealthFactor`, with no comparison
  against `minHealthFactorAtInit`. So a borrower already below their
  admission floor may repay in part while staying under that floor. Do not
  read the snapshot as a floor every post-admission action re-asserts.
- **Branch-aware.** The dial moves only the non-tiered admission floor. A loan
  with a tier keeps its `1.0` not-born-liquidatable floor, and the
  liquidation trigger (`HF < 1.0`) is untouched in both regimes — so because
  the dial is bounded `≥ 1.2`, no retune can make an open loan liquidatable.
- **Discoverable.** Surfaced in the protocol console catalogue (Risk
  Parameters) so governance can view / propose / track it via the operator
  surface; the dApp's HF gauges colour each open loan against its snapshot.

It does **not** change how any loan is priced — only the admission gate.

### Quote-time interest-rate model (#400)

(`RateModelFacet.setRateModel(address)` / `getRateModel()`.) The active
`IRateModel` — a pluggable, view-only quote function used for **rate
guidance + automated/delegated pricing**, NOT to override human-typed offer
rates. **Default `address(0)` = the IDENTITY model: the user-supplied rate
stands, today's behaviour, zero-config.** Vaipakam's market rate is set by the
human order book (price discovery); registering a model never rewrites a
manually-created offer — it is consulted only by the dApp (as a suggestion)
and by automated flows (auto-lend / auto-roll / keeper-posted intents, #393;
risk premiums, #394) that price the offers they post on a user's behalf.

- **Enable-slow / disable-fast asymmetry.** REGISTERING / changing a model
  (`setRateModel`, non-zero, risk-increasing) is ADMIN → governance **timelock**
  after handover. DISABLING it (`disableRateModel()` → identity) is the fast
  risk-decreasing path: callable by **WATCHER_ROLE** (the constrained
  fast-incident key, like `autoPause`) *or* ADMIN, so a misbehaving model is
  killed instantly without waiting on the enable-side timelock. `setRateModel`
  rejects `address(0)` (`UseDisableRateModel`) — disabling always goes through
  the fast path. A non-zero model must be a contract (`RateModelNotContract`
  on an EOA).
- **On-chain rate band (anti-rate-setting guarantee, #2748).**
  `setRateModelBand(uint16 maxPointsBps, uint16 relativeBps, uint16 minPointsBps)`
  (ADMIN_ROLE, one call, one `RateModelBandSet` event) with the getters
  `getRateModelMaxDeviationBps()`, `getRateModelRelativeDeviationBps()` and
  `getRateModelMinDeviationBps()`, each returning the EFFECTIVE value. The
  resolver **clamps** the model's output to `reference ± halfWidth` (the low
  edge floored at 0), where

  `halfWidth = max(floor, min(cap, reference × share / 10,000))`

  — the tighter of a points cap and a share of the market rate, never
  narrower than a points floor. Two of the three knobs are **percentage
  points of APR** and one is a **share of the reference rate**; they are not
  interchangeable:

  | Knob | Unit | Default | Range |
  | --- | --- | --- | --- |
  | `maxPointsBps` (cap) | APR basis points (± points) | `500` (± 5 points) | `[50, 2500]` (± 0.5 to ± 25 points) |
  | `relativeBps` (share) | basis points OF the reference | `5000` (± 50% of the reference) | `[500, 10000]` (± 5% to ± 100%) |
  | `minPointsBps` (floor) | APR basis points (± points) | `100` (± 1 point) | `[10, 500]` (± 0.1 to ± 5 points) |

  Worked examples at the defaults: a 1% market allows 0%–2% (the floor
  binds), a 4% market 2%–6% (the share binds), a 12% market 7%–17% (the cap
  binds), and a 0% market 0%–1% (the floor binds). Why both a cap and a
  share: a points-only band is loose on a low rate (± 5 points around 1%
  lets a quote double or vanish) and a share-only band collapses to nothing
  near 0% and widens without limit on a high rate. The floor keeps a usable
  band when the market rate is near zero.

  Each argument accepts **`0` as an explicit reset** to that knob's library
  default — the setter range-checks only nonzero values. That is the
  supported rollback: to undo a retune, write `0` rather than re-typing a
  default. The setter also refuses a band whose effective floor exceeds its
  effective cap (`InvalidRateModelDeviation`), and the resolver bounds the
  effective floor by the effective cap in any case, so a cap kept from the
  retired single-knob setter (as low as 50) is never widened by the floor's
  100 default after an in-place refresh. `getRateModelMinDeviationBps()`
  reports that bounded floor. A registered model — even a
  buggy or adversarial one — can therefore only nudge the rate around the
  market anchor, never drive an automated offer far off-market
  (instant-loss-fill if too low, idle capital if too high). This is enforced
  in the resolver (`RateModelFacet.quoteOfferRateBps`), which also caps
  the result at `MAX_INTEREST_BPS`.

  **The resolver is a DORMANT opt-in quote, not a substrate every offer
  passes through — read this before registering a model.** A rate a human
  types is binding and is never transformed; the manual create path does
  not call the model at all. The quote exists for dApp guidance and for
  automated pricing (#393 auto-lend / auto-roll / keeper-posted intents,
  #394 risk premiums), and those callers are expected to pass the quote
  result in as the offer rate *themselves*. Today there is no such
  caller: outside its own definition, `quoteOfferRateBps` is invoked
  only by `RateModelTest`. So registering a model and tightening the
  rate band currently constrains nothing in production — the clamp
  binds whoever calls the quote, and nobody does yet.
- **E2-safe.** A model only ever sets the value written into a *new* offer; a
  matched / live loan's rate is snapshotted immutably at init and never
  re-priced.
- **Consumers still market-anchor.** The clamp bounds deviation from whatever
  reference is supplied, so automated callers (#393/#394) must still pass the
  **live cleared-market rate** as the reference (the clamp then bounds drift
  from the real market). The registry itself never auto-posts.

### Swap-to-Repay max slippage (T-090)

(`setMaxSwapToRepaySlippageBps` / `getMaxSwapToRepaySlippageBps`)

Caps the slippage a borrower-initiated swap-to-repay transaction
may realize. Sibling to `maxLiquidationSlippageBps` with a tighter
default (300 bps / 3% vs. 600 bps / 6%) because the borrower picks
the moment and is not on an adversarial clock. Bounded by the same
protocol-wide `MAX_SLIPPAGE_BPS` ceiling (2500 bps / 25%) as the
liquidation knob. Storage-zero fallback returns the 300-bps default
until governance explicitly tunes, so no post-deploy operator action
is required on a fresh deploy.

### Risk config — volatility-LTV threshold + rental buffer

`volatilityLtvThresholdBps` must be > `BASIS_POINTS` (i.e. > 100%) —
it's a "collapse the position when LTV exceeds this" guard, must be
above the normal liquidation threshold to be meaningful. `rentalBufferBps`
≤ `MAX_FEE_BPS`.

### Loan-default grace buckets

(`setGraceBuckets` / `clearGraceBuckets` / `getGraceBuckets` /
`getEffectiveGraceSeconds` / `getGraceSlotBounds` — T-044)

The window between a loan's `endTime` and the moment the loan
becomes default-able is duration-tiered. A change applies to loans
opened after it: each schedule has a number, a loan records the one
in force when it opened, and `getGraceSchedule(number)` reads its rows. Short loans get short grace;
long loans get longer grace. The schedule is a **fixed 6-slot
positional table** — admin can edit the values inside each slot but
cannot add or remove rows.

Default schedule (also the compile-time fallback when no override is
configured):

| Slot | Bucket label | Default `maxDurationDays` | Default `graceSeconds` |
| ---- | ------------ | ------------------------- | ---------------------- |
| 0    | < 7 days     | 7                         | 1 hour                 |
| 1    | < 30 days    | 30                        | 1 day                  |
| 2    | < 90 days    | 90                        | 3 days                 |
| 3    | < 180 days   | 180                       | 1 week                 |
| 4    | < 365 days   | 365                       | 2 weeks                |
| 5    | catch-all    | 0 (marker)                | 30 days                |

Per-slot bounds (the admin console exposes these via `getGraceSlotBounds`
and renders them inline next to each editable row):

| Slot | `maxDurationDays` window | `graceSeconds` window |
| ---- | ------------------------ | --------------------- |
| 0    | [1, 14]                  | [1 hour, 5 days]      |
| 1    | [7, 60]                  | [1 hour, 15 days]     |
| 2    | [30, 180]                | [1 day, 30 days]      |
| 3    | [90, 270]                | [3 days, 45 days]     |
| 4    | [180, 540]               | [7 days, 60 days]     |
| 5    | (must be 0)              | [14 days, 90 days]    |

Plus two absolute global bounds applied to every slot as a defence-
in-depth check:

- `GRACE_SECONDS_MIN = 1 hour` — below this, TZ tolerance / RPC lag
  could fire false defaults.
- `GRACE_SECONDS_MAX = 90 days` — above this, the lender's
  principal is effectively locked indefinitely past the loan
  end-date.

Setter validation:

- The schedule must contain exactly 6 entries.
- For slots 0-4: `maxDurationDays` lies inside the slot's window
  AND is strictly greater than the previous slot's value
  (monotonic). `graceSeconds` lies inside the slot's window AND
  inside the global floor / ceiling.
- For slot 5: `maxDurationDays == 0` (catch-all marker enforced).
  `graceSeconds` lies inside the slot's window.
- Any violation reverts with `ParameterOutOfRange` (per-slot
  bounds) or `GraceBucketsInvalid` (shape errors —
  `wrong-count` / `catchall-not-zero` / `not-monotonic`).

`clearGraceBuckets` puts the defaults above in force again for
loans opened from then on; open loans keep their own schedule. Useful as an
emergency rollback if a bad schedule was pushed by mistake.

### Per-asset risk parameters

(`RiskFacet.updateRiskParams(asset, loanInitMaxLtvBps, liqBonusBps)`,
`RISK_ADMIN_ROLE`). Both values are **optional tightenings** (#2696). An
asset nobody has configured still backs liquid loans: its new borrowing
is bounded by the loan-admission health-factor floor against its tier
liquidation threshold and, where depth-tiered LTV is on, by its tier's
maximum initiation LTV. `OracleFacet.getAssetRiskProfile` says whether a
ceiling is set; `ConfigFacet.getAssetRiskParams` reports the raw values.

- `loanInitMaxLtvBps` — the per-asset initiation-LTV ceiling: range
  **[10%, 100%]**. When set, the effective cap is the lower of it and
  the tier cap. It cannot be set to zero (the 10% floor stops a
  compromised admin from disabling borrowing on an asset), so a ceiling,
  once set, can be loosened to 100% but not cleared.
- `liqBonusBps` — the per-asset liquidator-incentive cap: ≤
  `cfgMaxLiquidatorIncentiveBps()` (chain-level cap). Zero means no
  per-asset cap beyond the chain-level one.

Two knobs this setter used to take are retired: the per-asset
liquidation threshold (#999 — thresholds are per tier, set with
`setTierLiquidationLtvBps`) and the per-asset reserve factor (#2696 —
no fee path ever read it; the interest treasury cut is the per-loan
treasury fee fixed at initiation).

### Notification fee (per loan-side)

Per-loan-side notification tariff billed at the first paid-tier
notification. **Recycling M1 (#1346): a flat native-VPFI quantity** —
the stored value IS the VPFI wei amount billed, not a numeraire figure
converted through an oracle. Range:
0.1 to 5
VPFI. Zero means "use library default" (0.5 VPFI). Setter:
`setNotificationFee(uint256)` (VPFI wei). Governance-tunable so a
market shift in Push Protocol fees can be passed through without
redeploy.

> **Recycling M1 (#1346).** The tariff is no longer numeraire-denominated
> and no longer converted through `OracleFacet.getAssetPrice(WETH)` ×
> `VPFI_PER_ETH_FIXED_PHASE1` — the launch-era conversion class (§14.2)
> is forbidden, so a flat native-VPFI tariff replaces it. Consequently
> the tariff has **no numeraire linkage**, and is tuned only via
> `setNotificationFee`. The billed tariff moves to the Diamond and
> credits the recycle bucket (`RecycleSource.NotificationFee`) — the
> first live non-forfeit absorption class (governor §4.1 Layer 0) — never
> routed to treasury.

## Order matching and durations

### Max offer duration days

Range: `[MIN_OFFER_DURATION_DAYS_FLOOR,
MAX_OFFER_DURATION_DAYS_CEIL]` (currently 1 to 365). Zero means use
library default.

### Auto-pause duration seconds

Range: `[MIN_AUTO_PAUSE_SECONDS,
MAX_AUTO_PAUSE_SECONDS]` (currently bounded so a misfire can't
disable the safety net or set an indefinite freeze ceiling). Zero
means use library default.

### Auto-pause cooldown seconds

The gap that must pass after an auto-pause window that froze a live
protocol before the watcher may open the next one, so a watcher key
cannot keep the protocol frozen by chaining windows back to back.
Range **[1 hour, 7 days]**, default **24 hours**; zero means use the
default. Set by the admin role, which is the Timelock after handover,
and it applies at once, including to a cooldown already running. A
window the watcher records while the manual pause is in force neither
waits for a cooldown nor starts one. `autoPauseAvailableAt()` reports
when the next window may open.

### Timed asset pauses per cooldown (`setAssetAutoPauseCeiling`)

How many timed pauses of single assets the watcher may open in one auto-pause
cooldown period (above), all assets together. Range **[1, 10]**, default
**3**; zero means use the default. Set by the admin role, which is the
Timelock after handover. Past the ceiling the watcher's call is refused; the
pause wallet can still pause any asset. One asset's own next window also
waits a full cooldown after its last one's stated end. A window opened under
that asset's standing pause, or under the manual pause of the platform, takes
no place. The last place of a period is kept for a price signal: a pause for
fast withdrawals may use one place fewer, so at **1** only a price signal can
pause an asset. `assetAutoPauseLimits(asset)` reports the ceiling in force and how many
places are used.

## Oracle stack

**Every setting in this section is a price-guard entry, not a Diamond
setting (#3272).** The Diamond holds no pricing configuration: every price
it reads comes from the chain's `PriceGuard`, a standalone, non-upgradeable
contract it finds through the protocol registry it records once, at deploy.
Each setting below is one `PriceGuard.Kind` entry, changed in two steps:

- the guard's owner (the admin, then the Timelock after the handover)
  proposes it with `proposeChange(kind, subject, value)`;
- anyone applies it with `executeChange(kind, subject)` once the guard's
  delay has passed: 7 to 14 days on a production chain (7 by default),
  zero allowed on a testnet, where a change applies at once. It can be
  applied for 14 days from then; after that it has lapsed, reads as no
  pending change, and is proposed again.

A change of the guard's owner ends every change still waiting, a source
removal included. So before the handover to the Timelock, apply or cancel
everything that waits: `waitingChanges()` must read 0. A change that lapsed
counts there until it is cancelled or proposed again.

The guardian (the Pauser Safe) may cancel a pending change. A secondary
source can be stopped in two ways (#3537). The guardian or the owner may
**mute** a source at once: a muted source stops approving prices but still refuses a
price it contradicts, so a mute can only refuse more prices. Use it against
a source that is approving a wrong price. **Removing** a source also drops
its refusals, so only the owner proposes a removal, and it waits a fixed 48
hours after that on every chain, testnets included. The source is muted from
the proposal on, anyone may execute the removal once the wait ends, for 14
days (after that the removal has lapsed and the source stays muted), and the
owner or the guardian may cancel it first. Use it for a source that is broken and
refusing good prices. Turning a muted or removed source back on waits the
guard's own delay. The guard is not upgradeable, so a chain deployed before
#3537 keeps the older single lever, an instant stop that also drops the
source's refusals, until its next fresh deploy; on such a chain treat that
stop as a loosening, not a containment step. Each
bound below is the guard's, checked when a change is proposed and again
when it is executed (`InvalidChange`), and an address entry must name a
contract (`NotAContract`). `ConfigureOracle` proposes a chain's wiring
through `PriceGuardConfig`. The protocol console reads every entry from the
guard; the guard announces each change with its own `ConfigSet` event.

### Price guard address, owner, guardian and delay

The guard the Diamond prices through is the protocol registry's
`PRICE_GUARD` pointer (`getPriceGuard`), and the registry is recorded on the
Diamond once (`initializeProtocolRegistry`, which also records the guard's
numeraire). Pointing the registry at another guard is the registry's own
delayed change, which for this pointer waits at least seven days, the
guard's own floor, or the registry's delay if that is longer (#3540). The
minimum is a constant in the registry with no testnet exception. A registry
deployed before #3540 waits only its general delay (three days or more)
until the next fresh deploy. And the Diamond refuses to price through a guard whose
numeraire differs from the one it recorded (`PriceGuardNumeraireMismatch`).
The guard's owner is `Ownable2Step` and cannot renounce; its guardian and
delay are its own settings. A raised delay applies at once; a lowered one
waits the current delay, and a change keeps the delay in force when it was
proposed.

### Secondary-oracle max deviation BPS

(Tellor / API3 / DIA quorum
agreement window vs Chainlink primary). Range **[1%, 20%]**. Tighter
than 1% would fail-close on legitimate cross-oracle drift in fast
markets and DoS the protocol; looser than 20% effectively disables
the divergence check (a 20%+ drift between independent oracles is
already "one of them is compromised" no matter how charitable the
variance assumption). Default is 5%.

### Secondary-oracle max staleness seconds

Range **[1 min, 29 h]**.
The 29h ceiling sits 5 hours above the 24h heartbeat that some
stablecoin price feeds (USDC, USDT) publish on — tightening below
24h would soft-skip those legitimate-but-slow feeds on every update.
Default is 1 hour.

### Pyth oracle address

(T-033 cross-check oracle, single feed per
chain — ETH/<numeraire>; entry `PythOracle`). Address-only; no numeric
range.
Zero disables the cross-check gate globally — the protocol falls
back to Chainlink-only on the WETH/numeraire leg.

> **Naming note (Generalizing Numeraire — B1)**: This Pyth oracle implements the
> cross-oracle DIVERGENCE check between Chainlink and Pyth on the
> protocol's ETH-base reference. Distinct from T-034's "numeraire"
> concept (the protocol's reference currency). The slot was renamed
> from `pythNumeraireFeedId` → `pythCrossCheckFeedId` to remove the
> overload.

### Pyth cross-check feed id (pythCrossCheckFeedId)

Single 32-byte Pyth price feed identifier — Pyth's ETH/<numeraire>
peg ID for cross-validating the Chainlink ETH/<numeraire> reading.
Zero disables at the feed-id layer (same soft-skip semantics as a
zero `pythOracle`). Entry `PythFeedId`. The numeraire never rotates
(see "Numeraire, fixed at deploy" below), so the id changes only to
replace a feed.

### Pyth max staleness seconds

Range **[1 min, 1 h]**. Tighter and a
transient mempool jam soft-skips Pyth too often; looser and a
stale-but-manipulated reading could drive the divergence outcome.
Default is 5 minutes.

### Pyth cross-check max deviation BPS (pythCrossCheckMaxDeviationBps)

Range **[1%, 20%]**. Tolerated divergence between Chainlink
ETH/<numeraire> and Pyth ETH/<numeraire> before the price view
fails-closed with `OracleCrossCheckDivergence`. Same 1%-20% window as
the secondary-oracle deviation. Default is 5%.

### Pyth confidence max BPS

(`conf / price` ceiling). Range **[0.5%,
5%]**. Tighter and Pyth gets soft-skipped too often during fast
markets; looser and the "Pyth said X" claim becomes too uncertain to
be a useful cross-check. Default is 1%.

### Per-asset Chainlink feed override

(staleness + minimum valid
answer). Per-feed override of the chain's default feed-staleness
budget. Useful for a feed that the operator knows publishes at a
different cadence than the chain default. Two entries keyed by the
feed, `FeedMaxStaleness` and `FeedMinAnswer`, each its own change; a
non-zero value replaces the chain default for that feed. A staleness
budget may only tighten the default, never extend it.

### Stable-token feed override

Per-symbol reference feed for a stable peg (entry `StableRef`, keyed by a
symbol of 1 to 10 characters; zero removes it). At most 3 are held
(`MAX_STABLE_REFS`), so a peg read stays inside its gas bound (#4003).
Address-only.

Adding a 4th peg is two steps, not one. First remove a peg you no longer
need (set its entry to zero). The removed symbol keeps its place while any
version a read may still be answered at can read its feed, so the slot frees
only once that removal is at or below the guard's floor, that is, after the
floor wait has passed. Only then does the new symbol's change take a slot;
a change that lands before then is refused with `TooManyStableRefs`.

### Sequencer uptime feed

Address of the chain's L2 sequencer
uptime feed (Arbitrum, Optimism; entry `SequencerFeed`). Zero means "no
sequencer-down guard" — appropriate on L1s but a misconfig on L2s.
Address-only.
While set, price reads are held back while the sequencer is down and
for a fixed one-hour grace period after it comes back up
(`SEQUENCER_GRACE_PERIOD`, a compile-time constant).

Since #3410 (PR #3551) the same feed also moves loan deadlines. A loan's
grace end that falls inside an outage, or inside the hour after it, moves to
the end of that hour, so no loan can be defaulted, charged a late fee for
that time, or auto-listed until then. Repayment stays open throughout. A
periodic-interest settlement and a swap to repay need a price, so they wait
for the same hour. The platform keeps its own record of every outage
(`SequencerOutageRecord`, #4455), so an earlier outage, and one the previous
feed told of, still count. A feed change is refused while rounds of the
outgoing feed are not recorded yet; the steps are in
[`docs/ops/GovernanceRunbook.md`](https://github.com/vaipakam/vaipakam/blob/main/docs/ops/GovernanceRunbook.md#changing-the-sequencer-feed-base-arbitrum-op-mainnet).
This raises the cost of a wrong address: a feed
reporting the sequencer down holds every default as well as every price,
and a missing feed on an L2 lets defaults land on borrowers who could not
send a transaction. The guard is not upgradeable, so this reaches a chain at
its next fresh deploy.

### Feed registry / numeraire, anchor and ETH keys / WETH / ETH-numeraire feed / Uniswap V3 factory

The address-only wiring of the chain's oracle stack. The feed registry
(`FeedRegistry`) and the ETH/<numeraire> feed (`EthNumeraireFeed`) refuse
zero, since without either nothing is priced; WETH (`Weth`) may be zero,
which prices no WETH.

The feed registry is the chain's own `VaipakamFeedRegistry` on every chain
(#2880), never Chainlink's (which exists on Ethereum mainnet only). The keys
it is asked under (the numeraire's, the pricing anchor's and ETH's) are not
entries at all: they are the guard's identity, fixed when it is built from
that registry's own constants, and the deploy records the registry the
guard reads. Which feed prices which token is not a guard entry either: it
lives in the registry, where each change waits a delay (7 days by default on
a production chain, 7 to 14 allowed; 0 allowed on a testnet) that the Pauser
Safe can veto.

The Uniswap V3 factory is the one Diamond setting here
(`OracleAdminFacet.setUniswapV3Factory`): it drives the liquidity probe,
not the price.

## Reward subsystem (cross-chain interest aggregation)

### Reward grace seconds

(T-031 Layer 4a-adjacent — different lane,
same governance pattern). After day `D` closes, this is how long
`finalizeDay(D)` may be called even if not every expected mirror has
reported. Range **[5 min, 30 days]**. The 5min floor prevents a
transient outage from being confused with real grace; the 30-day
ceiling prevents the window from being set to "indefinite" (defeats
the purpose). Default is 4 hours.

### Zeroed-day lapse schedule (`setLapseSchedule`)

Canonical (Base) only; it reaches every mirror inside the day broadcast.
Two values: the **lapse window**, how long after a day finalizes a
zeroed or short-compensated day lapses (range **[3 days, 30 days]**),
and the **dispatch-cutoff gap**, how long before that lapse a manual
compensation must be dispatched (range **[6 hours, 7 days]**). The
window must exceed the gap by at least 48 hours. Each change creates a
new append-only version; a day keeps the version in force when it
finalized, so a change never moves an already-finalized day's lapse.
The deploy's configure step sets **7 days / 24 hours** unless the
operator overrides them (`REWARD_LAPSE_WINDOW_SECONDS`,
`REWARD_DISPATCH_CUTOFF_GAP_SECONDS`), and the launch readiness check
refuses to open a canonical chain with no schedule, because a day
finalized under none never lapses (#2909).

### Reward messenger / base chain id / canonical reward chain flag

Address + integer + bool fields configuring the cross-chain
reward reporter, all setter-accepts-and-emits with no numeric range:

- **`rewardMessenger`** — the only address permitted to call the trusted
  ingress handlers (aggregator receive on Base, broadcast receive on
  mirrors). Pre-T-068 this slot held a LayerZero OApp and was named
  `rewardOApp`; the rename is layout-preserving, but the selector and
  error names changed, so a consumer reading the old ABI fails loudly
  rather than silently.
- **`baseChainId`** — the plain EVM chain id of the canonical reward
  chain. **Expect `8453` everywhere on mainnet, Base included** — the
  deploy exports it unconditionally ("whether this chain is the
  canonical itself or a mirror") and `ConfigureRewardReporter` writes
  it, so an audit reading `8453` on Base is reading a correctly
  configured Diamond, not drift. (Three contract comments said "zero on
  Base" until #1641 corrected them — the struct field, its setter, and a
  guard in `RewardAggregatorFacet` that cited the wording as its reason
  for reading `block.chainid`. That guard is still right, for a stronger
  reason: `baseChainId` is admin-settable, so a check reading it to
  answer "am I the canonical chain?" could be turned off by a governance
  write. The canonical MARKER is `isCanonicalRewardChain`, set
  explicitly — but do not read that as this field being irrelevant:
  the reward role is resolved by `LibVaipakam.rewardRole` over FOUR
  states — `Canonical`, `Mirror`, `Unconfigured`, `Detached` (#1566
  closure 3) — and **zero here means two different things depending on
  whether it was ever WRITTEN**:
  - a zero that was **never written** (a deployment nobody configured)
    resolves `Unconfigured` and keeps canonical / single-chain semantics —
    the reward paths run unbounded from the schedule, exactly as before;
  - an **explicit `setBaseChainId(0)`** stamps `rewardRoleConfigured` and
    resolves `Detached`: the delivered-fresh bound is ZERO, so payouts
    funded from delivered-fresh budget stop — and only those: schedule
    rewards paid before arming are not consulted against the bound, and
    recycled-funded legs still settle (Codex #2070 r20). It is not a payout
    kill-switch; pausing the reward facets is. **That is the MIRROR's detach
    procedure.** A CANONICAL chain is not detached by zeroing its base —
    `Canonical` dominates a base, so `setBaseChainId(0)` on a canonical chain
    leaves it `Canonical` (Codex #2070 r22/r23). Detaching a canonical chain
    takes BOTH writes, in this order: `setBaseChainId(0)` first (still
    `Canonical` — the flag dominates, so no mirror window opens), then
    `setIsCanonicalRewardChain(false)`, which resolves `Detached` with the
    base already zero. The reverse order resolves `Mirror` in between and
    leaves delivered-fresh payouts enabled until the base is cleared; a
    canonical deployment normally stores its own base, so the flag alone
    never detaches it. Either procedure retires the delivered residual on the
    way out. Do not call `setBaseChainId(0)` "to
    reset" a chain — a chain you mean to leave unconfigured needs no call at
    all. Note that
    `setIsCanonicalRewardChain(false)` on a never-configured chain is a
    no-op and does NOT stamp the role (an idempotent false→false write must
    not turn `Unconfigured` into `Detached`); only enabling the flag, or
    demoting a chain that was canonical, stamps it.
  `ConfigureRewardReporter` refuses a zero base on a mirror for this
  reason, and the in-place refresh requires `REWARD_ROLE_EXPECTED_<PREFIX>`
  per chain so a Diamond detached under the old setters (field
  zero-initialised) is backfilled to `Detached` rather than read as the
  permissive `Unconfigured`. Read the resolved role back with
  `getRewardRole()` — the two raw fields cannot tell these cases apart.)
  **Retirement (#917) is a one-way switch on top of `Detached`.**
  `RewardReporterFacet.retireRewardChain()` (ADMIN) works only on a
  chain that detached as a MIRROR with its Base deployment set, so it
  has a recorded base chain and Diamond to return to. It freezes both role setters for good, and opens the permissionless
  `RepatriationFacet.sendRetiredSurplusReturn`, which sends the
  `PendingSurplus` row to that base. Read the state with
  `getRewardChainRetirement()`. The steps are in the Deployment
  Runbook, "Retiring a detached mirror".
  Note this
  is a chain id, NOT a CCIP chain
  selector: since T-068 the reward flow identifies chains by
  `block.chainid` and leaves selector translation to the messenger. The
  old per-chain endpoint-id slot survives only as
  `localEidLegacyDoNotUse`, never read or written.
- **`isCanonicalRewardChain`** — gates aggregator ingress, finalize and
  the broadcast trigger. Admin-settable so the flag does not depend on
  which chain the Diamond happens to be deployed to.

### Interaction-rewards launch timestamp

One-time-set; further
writes revert. Range: must be > 0 (cannot un-set). Effectively a
deploy-day knob.

### Interaction-rewards cap (VPFI per ETH)

Range **[1, 1,000,000]**
whole-VPFI-per-whole-ETH (NOT 1e18-scaled). Two intentional
sentinels: `0` resets to library default at read time;
`type(uint256).max` is the emergency "disable cap" knob. The bounded
window applies only to non-sentinel values. The sentinels are
preserved as documented escape paths but are themselves a
governance-trust point — a compromised admin flipping to the
disable-cap sentinel is something the policy explicitly tolerates as
an emergency lever.

## VPFI recycling governor, fee-entitlement tariff, and reward distribution limits

Added over the 2026-07-14 → 2026-08-12 cycle (#1217, #1305, #1306,
#1347, #1351, #1353, #1567, #1568). These are the knobs that size the
recycled reward budget, price the opt-in fee entitlement that funds it,
and bound what a single participant can take out of a day. Three of
them ship **dark** and one ships **dormant** — read each sentinel
carefully, because this group deliberately does **not** share one
convention.

**Sentinel conventions differ on purpose.** `setRecycleMarginBps`,
`setTariffKPerLifYear` and
`setRewardHaircutBps` treat a stored `0` as **reset-to-library-default**.
`setRewardClaimHorizonDays`, `setRecycleSurplusMultiple` and
`setChainKeeperAllocateBps` treat `0` as **dark — feature off**. `setUserSideShareCapBps` **rejects** `0`
outright, so a stored zero there always means "never configured". An
operator who assumes one convention across the group will either arm a
feature they meant to leave off or leave one off they meant to arm.

### Spend-gated perk configuration (`perkPriceVpfi`, `perkDurationSeconds`)

Price and shape of each consumable perk a user may buy with VPFI from their
own vault. Both are set together, per perk, by an admin.

A price of **zero means the perk is NOT FOR SALE** — dark, and the deploy
default, so the whole channel ships closed and each perk is armed
individually. A duration of **zero selects a COUNTED perk** — the buyer
accumulates redeemable units instead of a time window — so zero carries a
different meaning in each of the two fields, and neither is a reset
sentinel.

**A perk's kind is frozen at its first sale.** Price stays adjustable
afterwards and the perk stays withdrawable, but duration does not change:
entitlements live as per-holder records nothing can walk, so switching a
sold perk between timed and counted would strand its holders on a basis the
perk no longer reads. A different meaning takes a new perk identifier.

Purchases bind the terms the buyer stated — a ceiling on the total charge
and the exact entitlement being bought — so a re-price between signing and
settlement fails the purchase rather than silently charging more. Withdrawing
a perk from sale stops further purchases and leaves entitlements already
bought untouched.

**Perk 1 — priority routing for lender intents — has its own rules** (#2550,
#2559). It is the first perk with an effect: a lender-intent fill that the
filling solver's service capacity would refuse goes through on one of the
intent owner's credits instead.

- **Counted only.** Its duration must be zero whenever it is priced; a timed
  configuration with a price is refused by name, before anything can be sold.
  Disarming (price zero) is accepted at any duration, so a chain that configured
  or sold perk 1 as a timed perk before #2550 can still take a stale price down.
  Such a chain's perk 1 stays timed (the mode is frozen once sold) and can never
  be sold again.
- **Never sold while it cannot deliver.** A purchase is refused unless the perk
  is configured counted, the Solver service-capacity curve is set **and** both
  lender-intent switches (`partialFillEnabled`, `lenderIntentEnabled`) are on. The check is made at the
  purchase, so turning any of them off later stops sales at once.
- **Arming sequence — all required, per chain, before a non-zero price:**
  1. the facet change that adds this effect deployed on that chain;
  2. the Solver capacity curve set there (service capacity, #1219);
  3. **the keeper updated** so it keeps scanning past capacity refusals for
     credit-backed intents — without that the perk's benefit is never delivered,
     even though the on-chain gate would let it be sold;
  4. the effect verified on a fork of that chain: set the price, buy a credit,
     exhaust a solver, and confirm a flagged fill succeeds and spends exactly
     one credit while an unflagged one is refused.

  Only then set the price, as the last step. The on-chain gate covers the
  first two; the keeper and the fork check are the operator's to confirm.
- **The price write is the arming.** The first priced, counted
  `setPerkConfig(1, price, 0)` made by this version arms the effect once
  (`PriorityRoutingPerkArmed`). Until then, a price or credits for perk 1 left
  over from before #2550 do nothing: nothing sells and no credit carries a fill.
  If units of perk 1 were ever sold before the effect existed, the arming write
  is refused (`PerkPriorityLegacyUnitsSold`) and perk 1 cannot be used for
  priority routing on that deployment.
- **Reading the state.** `getPriorityRoutingStatus()` returns whether any
  protocol-wide condition would refuse a purchase, then each condition on its
  own: the protocol is not paused, a VPFI token is set, a price is set (zero
  means disarmed), the effect is armed, the counted shape, the Solver curve and
  both intent switches. A refused purchase can be traced to the one condition
  that is missing, and a paused or disarmed perk never reads as for sale. Checks
  that depend on the buyer (sanctions, vault balance, the terms they bind) are
  not part of it.

**This setter stays callable while the protocol is PAUSED**, deliberately —
a pause is when withdrawing an armed offer is most wanted, and gating the
setter behind it would remove that lever.

It can also ARM during a pause. Purchases are blocked while the pause holds,
but a price written during one persists and the perk is for sale the instant
the pause lifts, with no second action required. Treat an arming write made
during containment as a scheduled arming and re-check it before unpausing.

### Per-chain keeper allocation (`chainKeeperAllocateBps`)

The share of a mirror chain's own REPORTED DAY INFLOW that the canonical
chain instructs it to earmark for that chain's keeper-incentive register.
The chain's locally-funded commit is the CAP rather than the base: the
earmark is bounded by whatever room that commit leaves in the chain's
availability, but it is not a percentage of it. An operator estimating the
figure from claim demand will get it wrong, most visibly on a low-demand
day. (It does not require claim demand either: since #2047 the earmark
resolves on EVERY armed day, so a day with attributed inflow and no claim
demand still earmarks — only a day with no attributed inflow earmarks
nothing.) Default **0**, which is **dark** — it
instructs nothing, and it is what every chain ships with, so each
destination is armed deliberately and individually. Range **[0, 50%]**,
the same ceiling the local register weight carries, so that neither
allocation surface can earmark more than half a bucket.

Settable only on the canonical chain and only by an admin. That
restriction is the substance of the arrangement rather than a
formality: a mirror must not be able to grant itself keeper budget, so
the instruction travels outbound and a receiving chain reads one it
was sent but never sets one.

**The canonical chain is not a valid destination** and is refused
outright. It is never a "local" funder in the mesh split — its own
slice is drawn from the pool the global ledger already governs — so a
value stored against its own identifier could never produce an
allocation, and storing it would report an armed configuration that
cannot move a single unit. The canonical chain's own keeper share is
the LOCAL recycle register weight instead.

Each day freezes the figure in force when that day was finalized, so a
change affects later days only; re-sending an already-settled day with
a different figure is refused by the receiving chain. The earmark is a
second claim on that chain's pool rather than a deduction from the
commitment — bounded by whatever room the commitment leaves — and it is
netted out of the availability the canonical chain sees, so the same
value can never be instructed twice. The resulting live figure is
readable per chain, and the mesh watcher re-derives availability from
it and raises an alert if its answer disagrees with the chain's.

An allocation cannot be armed for a chain until that chain's daily
attribution ceiling (below) is set.

### Per-chain daily attribution ceiling (`chainDailyAttributionCap`)

The most recycled credit the canonical chain attributes to one mirror
for one day (#2047). The mirror supplies both figures the attribution is
built from, so without a ceiling a mirror holding unattributed headroom
could label all of it as one day's credit and pull its keeper earmark
forward. The ceiling bounds each day's attribution. What it trims is
carried by the canonical chain as a backlog and attributed on later days
at no more than the ceiling, so an honest chain's large day loses
nothing; only its pace is bounded. Default **0**, which means no ceiling:
the earlier attribution rule exactly. A ceiling far above a chain's daily
figures changes nothing.

Settable only on the canonical chain and only by an admin, per mirror.
It cannot return to 0 while that chain's keeper allocation is armed, so
the earmark is never armed uncapped from here on.

**On an upgraded Diamond, two ordering steps:**

- **A chain armed before the ceiling existed.** The setter's "no
  allocation without a ceiling" rule applies to new arming only. A chain
  whose keeper allocation was already non-zero before the upgrade keeps
  running with no ceiling until one is set. Set a ceiling for every such
  chain before the next day finalizes.
- **Credit attributed before the ceiling.** A day's attribution is fixed
  when its report arrives, but its earmark is sized when the day
  finalizes. Set the ceiling, then let one day finalize before arming a
  chain's allocation, so no day attributed without a ceiling feeds an
  earmark. The chain's availability still bounds any such earmark.

### Platform recycling margin (`recycleMarginBps`)

The edge the governor retains from absorption before sizing the
coupled reward budget. Default **5%**; range **[1 bp, 25%]**, with `0`
as the reset sentinel — so a literal 0% margin is expressed as `1`,
not `0`. The ceiling exists because the margin is taken off the top of
what funds user rewards: at 25% a compromised admin degrades the
programme's payout rate but cannot starve it.

### Absorption tariff coefficient (`tariffKPerLifYear`)

A quantity schedule, never a fee-value conversion — the distinction
matters legally as well as economically (see the rewards copy rules in
the tokenomics redesign research doc).

- **`tariffKPerLifYear`** — the live coefficient `K` in the Full
  tariff's `C* = base LIF × term-years × K`. Default **5**, range
  **[0.1, 50]**.

The older ETH·day schedule (`recycleTariffKPer1e18EthDay`) was never
wired into absorption and is removed (#1956): no setter, no event, and
`getRecycleConfig()` returns the margin alone. Its storage slot stays,
retired, because the layout is append-only. A refresh removes the old
setter's route (`RefreshAllFacetsInPlace` sweeps routes the new build no
longer carries).

### Full VPFI tariff kill switch (`feeEntitlementEnabled`)

Master switch for the per-party Full fee-entitlement tariff (#1347).
**Ships dark (`false`)**: every Full opt-in fails closed and no `C*`
is charged.

Two ordering constraints, both enforced or reasoned rather than
optional:

- **Enabling reverts on a mirror (non-canonical VPFI) chain.** A `C*`
  absorbed on a mirror credits only that chain's local recycle bucket,
  which the Base governor cannot count or fund from — the user's
  tariff would be stranded outside the recycling flow it exists to fund.
- **Do not enable before the loan-side reward cap and the lender-side
  settlement sweep are live on the deployment.** Enabling earlier lets
  a Full loan pay `C*` for a discount the settlement paths would not
  yet honour, and arms an uncapped loan-side reward. The loan-side cap
  (#1353) and the settlement sweep across the repayment paths (#1354,
  #1383) are live, and so are the recovery paths and refinance (#1947):
  default, liquidation, discounted and split liquidation and the part sale
  of a liquidation all ask for the discount of the lender position's
  current holder. The collateral prepay-SALE terminals are not among them:
  their treasury leg is an ADDITIVE consideration item funded from the sale
  price, so there is no lender discount to deliver. Automated tests cover
  the source behaviour. What no automated check can establish is that a
  PARTICULAR deployed Diamond routes that bytecode. The setter checks only
  the chain role, so
  the deployment side of this precondition is a manual readback.

Disabling is always allowed, from any chain role.

### Loan-side reward-cap haircut (`rewardHaircutBps`)

The `m_reward` haircut in the loan-side reward ceiling
`½ × C* × (BPS − m_reward)`. Default **2%**; range **[0, 20%]** — but
`0` is the reset sentinel, so the 2% default is the effective floor and
a literal 0% haircut is **not reachable** through this knob. Priced
from the value stamped at each loan's open, so a change affects only
loans originated afterwards.

### Per-user daily share cap (`userSideShareCapBps`)

The share of one day's side-half that a single participant may take on
a single side (#1351). Default **20%**; range **[0.5%, 50%]** — bounded
on **both** sides, unlike most knobs here, and deliberately: a
near-zero cap throttles every honest claimant on a thin day, while an
unbounded one defeats the anti-concentration purpose (at 100% one user
could take an entire side-half). `0` is rejected. Applies to days
finalized **after** the write.

### Allocation-register keeper weight (`recycleRegisterKeeperBps`)

RL-4's carve of the recycled residual into a keeper-gas budget.
Default **0 — dormant**, meaning the whole residual stays in the
bucket, which is the ratified behaviour; range **[0, 50%]**. The
reserve weight is the implicit complement, so the two always sum to
100%. Deliberately **not** a gauge: users never vote reward direction.

### Reward claim horizon (`rewardClaimHorizonDays`)

RL-3's post-claimability horizon `H`. **`0` (deploy default) is dark**
— no clock accrues and nothing expires. Range **[180, 1095] days**, so
a horizon can neither be sprung on dormant claimants nor stretched into
an unbounded liability tail.

Three properties an operator must understand before touching it:

- The clock accrues only while an entry is genuinely **claim-executable**
  — time during which a claimant could not have claimed does not count
  against them.
- Removal requires `H` **plus** a further 90-day notice period. The
  notice is served **in addition to** `H`, never inside it.
- **Every non-zero (re)configuration advances a strictly-monotonic
  epoch**, which caps every entry's accrual back to the threshold and
  forces the full 90-day notice to be re-earned — on a lengthening, a
  shortening, or a dark reset alike. There is no retune that reaps a
  dormant claimant without a fresh notice under the new rules.

### Per-chain surplus flag multiple (`recycleSurplusMultiple`)

#1567's operator signal: a mirror chain is flagged once its recycled
availability exceeds `N ×` its trailing 30-day average daily recycled
budget. **`0` is dark, not reset-to-default** — there is no safe
universal `N`, and a flag firing before an operator has chosen a
threshold is noise that teaches people to ignore it. Range **[0, 365]**.

Two scope facts: the setter is **canonical-only** as well as
ADMIN_ROLE-gated (on a mirror it would return success and emit while
changing nothing observable — a false confirmation to governance
automation, which is worse than a revert), and **the flag is on
mirrors only**. The canonical chain's own recycled position is reported
by the composition and backing reads instead. **The flag moves
nothing**; disposition of a flagged surplus is the separate,
deliberately-gated repatriation path (#1568).

### Governor commitment arming (`governorCommitArmedFromDay`)

The `D*` cutover that switches the governor from recording day stamps
to reserving against them and consuming at claim. **One-shot and
future-only**: it reverts if already armed, and reverts on a day at or
before today, so no already-finalized day can flip semantics
retroactively. Canonical-only; mirrors receive `D*` in-band with every
subsequent broadcast, so there is **no per-chain admin step** — do not
plan a mirror-side arming ceremony that does not exist.

### Expected source chain ids (`expectedSourceChainIds`)

The full list of chain ids the Base aggregator expects daily reports
from — **including Base's own**, because Base is a source too.
Canonical-only. The setter **overwrites** the previous list and
**rejects duplicates** (a repeated id double-counts that chain's demand
and self-funds its availability twice).

Operational hazard worth stating in the runbook rather than the code:
dropping a chain id mid-flight for a day already in progress causes
that day to finalize with a lower denominator. Treat this list as a
topology change to be made between days, not during one.

**Dropping a chain also ends Base's remittances to it (#2963).** Every
remit day of the dropped chain up to and including today is abandoned:
never sent to it again, by any path, and its users lose those days. The
same write releases the pool room Base held for them and names each
day's figures in `RemitAbandonedDayReleased`. The release walks days in
order and stops at the first unfinalized one, so it usually finishes
later through the permissionless
`RewardRemitDestinationFacet.continueRemitDestinationRelease`. Until it is
done, the setter refuses to list the chain again
(`RemitDestinationReleasePending`); listed again, it is paid only from
the day after the removal. Progress:
`RewardRemittanceLensFacet.getRemitDestinationRelease(chainId)`.

### Repatriation endpoints (`repatriationEndpoints`, `repatriationTokenAdminRegistry`)

Address wiring for the #1568 Mode-A planned-surplus repatriation
transport. Address-shaped, no numeric range. They are what makes a
flagged surplus actionable; until they are set the surplus flag is
purely advisory.

## Range orders and the matching kill-switch

Ranged offers are always on. The two range master flags
(`rangeAmountEnabled`, `rangeRateEnabled`) and the borrower-side
`rangeCollateralEnabled` flag were retired in #2812 (owner decision
2026-10-25): nothing read them, so they gated nothing, and their
setters and getters are gone. Their storage slots are kept, unused.

### Matching kill-switch (`partialFillEnabled`)

The governance lever over matching. Defaults `false` post-deploy; the
deploy scripts turn it on.

- **While off:** the three matchers, `matchOffers`, `matchSignedOffer`
  and `matchIntent`, revert `FunctionDisabled(3)`, and an accepted offer
  is single-fill. The previews say so without reverting:
  `OfferMatchFacet.previewMatch` returns `MatchError.MatcherDisabled`,
  and `IntentPreviewFacet.previewIntent` returns
  `IntentError.MatcherDisabled`. Before #2812, `previewMatch` did not
  check the switch and could return `Ok` for a match that would revert.
  An integration should read `getPartialFillEnabled` (or the preview's
  code) before it submits a match.
- **While on:** a ranged offer can be filled across several matches.
  Whether it is on or off, an offer nobody has filled yet cannot be
  cancelled in the first 5 seconds after it is created (unless it has
  expired), so it cannot be posted and cancelled in one transaction.
- **Getter:** `ConfigFacet.getPartialFillEnabled() -> bool`
  (also a field of `getProtocolConfigBundle`).
- **Setter:** `ConfigFacet.setPartialFillEnabled(bool)` (`ADMIN_ROLE`;
  timelocked post-handover) → emits `PartialFillEnabledSet`.
- No range bound (bool).

### Standing-intent fill switch (`lenderIntentEnabled`)

Master kill-switch for the standing lending-intent fill path
(`matchIntent`). Defaults `false` post-deploy: lenders can register
intents, but no intent fill executes until governance turns it on. Same
ship-off / governance-on / break-glass-off pattern as the matching
kill-switch above. No range bound (bool).

- **Getter:** `LenderIntentFacet.isLenderIntentEnabled() -> bool`
- **Setter:** `LenderIntentFacet.setLenderIntentEnabled(bool)`
  (`ADMIN_ROLE`; timelocked post-handover) → emits
  `LenderIntentEnabledSet`.
- **The one Auto-lend switch.** The older `cfgAutoLendEnabled` flag,
  which only refused new opt-ins to a retired marker, was removed with
  that marker (#3691). To stop intent fills in an incident, flip THIS
  switch off.

### Standing-intent admission floor (`minIntentFillNumeraire`)

The least a standing intent's smallest fill (`minFillAmount`) must be
worth, in the active numeraire, for `setLenderIntent` to admit it
(#2760). The same check also requires both of the intent's assets to be
priced by the shared value rule, so an unpriced or zero-priced leg is
refused. It binds every intent, each aggregator adapter's included.

- **Default:** `100e18` (100 numeraire units). Zero restores it.
- **Range:** `[1e18, 1_000_000e18]`.
- **Getter:** `LenderIntentFacet.getMinIntentFillNumeraire() -> uint256`
  (the effective value: the default while none is set).
- **Setter:** `LenderIntentFacet.setMinIntentFillNumeraire(uint256)`
  (`ADMIN_ROLE`; timelocked post-handover) → emits
  `MinIntentFillNumeraireSet(effective)`.
- **Applied when an intent is set, not afterwards.** Raising the floor,
  or a price move, does not evict an admitted intent; setting it again
  re-applies the rule.
- **Also the least capital a listed intent commits.** The keeper feed
  lists an intent only once its capital covers one smallest fill.
- **One numeraire for life.** The numeraire is fixed at deploy (#3272),
  so the value's unit never changes under it.

### Offer-book bounds (`minOfferValueNumeraire`, `maxOpenOffersPerWallet`)

Two bounds that keep the offer book from being flooded with offers too
small to be worth a keeper's work (#3242, owner decision 2026-11-07).
Both apply when an offer is created; the floor also applies when an
offer's amount changes. Offers that come from an existing loan (a sale or
offset offer the protocol creates for a position, and a refinance offer)
are exempt from both. A signed offer is held to the floor when it is
filled, and never counts against the cap, since it is filled the moment
it exists.

**Value floor (`minOfferValueNumeraire`).** The least an offer's
principal must be worth, in the active numeraire. It binds only a
principal the protocol values: a liquid ERC-20 with a price. An NFT, an
illiquid token and a liquid token whose price cannot be read at that
moment are never refused for their value. Every partial fill is bounded
by it too, because a fill is never smaller than the offer's amount.

- **Default:** `10e18` (10 numeraire units, the same on every chain).
  Zero restores it.
- **Range:** `[1e18, 1_000_000e18]`.
- **Getter:** `NumeraireConfigFacet.getMinOfferValueNumeraire() -> uint256`
  (the effective value: the default while none is set).
- **Setter:** `NumeraireConfigFacet.setMinOfferValueNumeraire(uint256)`
  (`ADMIN_ROLE`; timelocked post-handover) → emits
  `MinOfferValueNumeraireSet(effective)`.
- **Applied when an offer is created or its amount changes, not
  afterwards.** Raising the floor, or a price move, closes no offer
  already open.
- **One numeraire for life.** The numeraire is fixed at deploy (#3272),
  so the value's unit never changes under it.

**Open-offer cap (`maxOpenOffersPerWallet`).** The most offers one
wallet may have open at once, every offer type counted. An expired offer
stays open until it is cancelled, so it counts until then.

- **Default:** `25`. Zero restores it.
- **Range:** `[5, 1000]`.
- **Getter:** `ConfigFacet.getMaxOpenOffersPerWallet() -> uint256`.
- **Setter:** `ConfigFacet.setMaxOpenOffersPerWallet(uint256)`
  (`ADMIN_ROLE`; timelocked post-handover) → emits
  `MaxOpenOffersPerWalletSet(effective)`.
- **Lowering it closes no open offer.** A wallet above a new, lower cap
  keeps its offers and cannot post another until it is back under.
- **A wallet's standing:** `OfferBookFacet.getOfferBookBounds(wallet)`
  returns the floor, the cap and how many offers the wallet has open.
- **Counted from the fresh deploy.** The count starts with the build that
  introduced it, so on a Diamond refreshed in place, offers opened before
  the refresh are not counted.

## Liquidator-buys-at-discount path (FlashLoanLiquidationPath.md)

The optional Aave-V3 / Compound-V3 / Morpho-Blue-style liquidation
path: liquidator pays the full outstanding debt in the principal
asset, protocol seizes the borrower's collateral at a per-tier
discount and delivers it to a liquidator-supplied recipient (typically
funded via a same-tx flash-loan from Aave V3 `flashLoanSimple` or
Balancer V2 `flashLoan`). See
[`docs/ops/FlashLoanLiquidatorRollout.md`](https://github.com/vaipakam/vaipakam/blob/main/docs/ops/FlashLoanLiquidatorRollout.md) for
the per-chain operational rollout.

### Master kill-switch — `discountPathEnabled`

`ProtocolConfig.discountPathEnabled` (bool, default `false`).
`RiskFacet.triggerLiquidationDiscounted` reverts
`DiscountPathDisabled` immediately while the flag is off, so a fresh
deploy never exposes the path before the per-chain audit + risk-
committee sign-off. Independent of `depthTieredLtvEnabled` —
governance can flip each one per chain (e.g. enable the discount
path on Base while autonomous-LTV still bakes on Polygon).
ADMIN_ROLE pre-handover; TimelockController-gated (the 7-day standard wait) post-handover.
Setter: `ConfigFacet.setDiscountPathEnabled(bool)`.

### Per-tier liquidator discount (BPS)

Three values, set atomically via
`ConfigFacet.setTierLiqDiscountBps(tier1Bps, tier2Bps, tier3Bps)`.
Each tier slot in storage is `0 ⇒ TIER{N}_LIQ_DISCOUNT_DEFAULT_BPS`
(library constant). Defaults: T1 770 (7.7%) / T2 600 (6.0%) /
T3 500 (5.0%) — thinner tier carries wider discount because
liquidator slippage risk is higher on thin order books, so the
incentive to attract competing liquidators must be larger.

Per-tier bounds enforced at the setter:

| Tier | Floor (BPS) | Ceiling (BPS) | Library default |
|---|---|---|---|
| Tier 1 (thinnest) | 300 (3.0%) | 1500 (15.0%) | 770 (7.7%) |
| Tier 2 | 300 (3.0%) | 1000 (10.0%) | 600 (6.0%) |
| Tier 3 (deepest) | 200 (2.0%) | 800 (8.0%) | 500 (5.0%) |

Cross-tier monotonic invariant `T1 ≥ T2 ≥ T3` enforced atomically
across all three slots, including the subtle zero-fallback path
(passing `0` for a tier falls through to its library default, which
participates in the monotonic check against the other two tiers'
effective values). A hostile-governance attack cannot push the
discount to a degenerate value (0% would starve the liquidator
market; 50% would gut borrower surplus) — the per-tier ceilings
bound the worst case at 15% / 10% / 8%.

The 1% kickback / matcher-fee story (Range Orders LIF) is
unrelated to this discount; the discount is paid to the liquidator
in collateral at settle time, not from any treasury or LIF pool.

## Periodic Interest Payment (T-034)

The Periodic Interest Payment mechanic lets a lender opt their loans
into mandatory mid-loan interest checkpoints. The borrower must pay
each period's accrued interest by the period close; if they miss the
period beyond the grace window, anyone can call a permissionless
settler that sells just enough collateral to cover the shortfall (or
just-stamps the period when the borrower paid in time). Multi-year
loans (`durationDays > 365`) carry a mandatory annual floor — even
small-principal multi-year loans must settle interest yearly.

The feature ships dormant on every fresh deploy. Three governance
levers control its visibility and behavior; each is bounded the same
way every other knob in this document is.

### Periodic interest enabled flag (periodicInterestEnabled)

Master kill-switch for the entire mechanic. Default `false`
post-deploy. While off:

- `OfferFacet.createOffer` rejects any cadence other than `None`
  with `PeriodicInterestDisabled`.
- `RepayFacet.settlePeriodicInterest` reverts wholesale.
- `RepayFacet.repayPartial` skips the interest-first checkpoint
  accounting fold — today's allocation behavior is preserved.
- The frontend hides every cadence-related UI surface
  (CreateOffer dropdown, AcceptOffer acknowledgement callout,
  LoanDetails countdown card).

Governance flips this on once the rest of the protocol is ready to
honor cadence-bearing loans on-chain. Boolean — no range.

### Numeraire, fixed at deploy

The protocol's reference currency is part of the price guard's identity:
the registry key it is quoted in and its lowercase symbol (`usd` on the
retail deploy), set when the guard is built and recorded on the Diamond,
once, with the protocol registry (#3272). Nothing rotates it. There is no
numeraire setter, no swap switch, and the Diamond refuses a guard in another
numeraire (`PriceGuardNumeraireMismatch`). Moving a deployment to another
reference currency is a fresh deployment.

Every value denominated in it (`minPrincipalForFinerCadence`, the offer
value floor and the standing-intent floor) is tuned on
its own setter, within the one numeraire. The feeds that quote it are guard
entries (`EthNumeraireFeed`, `PythFeedId`, above).

> **History.** Before #3272 part 2 the Diamond carried the numeraire in its
> own storage and rotated it with an atomic `setNumeraire` behind a
> `numeraireSwapEnabled` switch. Both are retired; no deployment carries
> them.

### Predominantly Available Denominator (PAD)

Anchor for **primary pricing** when the numeraire is not USD. The PAD is
the guard's `PAD_DENOMINATOR` identity, fixed when the guard is built; left
unset it is the numeraire, which is the retail case. The guard queries
`asset/PAD` in the feed registry and converts to the numeraire only when the
PAD differs from it.

**Why PAD-first instead of asset/<numeraire>-first**: Chainlink's
feed-rating metadata (🟢 verified / 🟡 monitored / 🔴 specialized)
is **off-chain**. A direct asset/<numeraire> Chainlink feed for
non-USD pairs is rare AND frequently 🟡-rated when it exists,
with looser deviation thresholds and slower heartbeats than the
🟢 USD equivalents. Routing all pricing through PAD biases toward
verified-rated feeds **structurally**, without requiring operators
to manually curate per-asset feed quality.

**Entries, read only while the PAD differs from the numeraire**:

- **`EthPadFeed`** — ETH/<PAD>. Prices WETH and anchors the ETH pivot.
  Zero means the ETH/<numeraire> feed is used.
- **`PadNumeraireRateFeed`** — a direct PAD/<numeraire> rate (e.g.
  USD/EUR). Zero means the rate is derived as `ETH/<numeraire> ÷
  ETH/PAD`.
- **`AssetDirectFeed`** (keyed by asset) — an asset/<numeraire> feed an
  operator has verified, which skips the pivot for that asset. Refused on a
  retail guard, where nothing would read it.

**Errors**: `PadNumeraireRateUnavailable` (no rate path reachable),
`NoPriceFeed` (the asset has neither a PAD-quoted feed nor an ETH-quoted
one).

### Min principal for finer cadence (minPrincipalForFinerCadence)

Principal threshold above which the lender can opt into finer-than-
mandatory cadences (Monthly / Quarterly / SemiAnnual on any duration;
finer-than-Annual on multi-year). Stored in numeraire-units
(1e18-scaled). Default $100,000 (USD-as-numeraire).

> **Range bounds.** Values outside `[1_000e18,
10_000_000e18]` revert `ParameterOutOfRange`. Floor stops a
> "everyone qualifies" misconfig that would burden small borrowers
> with monthly settlements; ceiling caps the worst-case "nobody
> qualifies" misfire that would silently disable finer cadences for
> the entire deploy.

### Pre-notify lead time in days (preNotifyDays)

Single shared knob: how many days before each periodic-interest
checkpoint AND each loan-maturity deadline the off-chain agent
(`apps/agent`) fires push notifications to subscribers. Default 3 days.

> **Range bounds.** Values outside `[1, 14]` revert
> `ParameterOutOfRange`. Floor (1) ensures at least a day's notice;
> ceiling (14) prevents desensitizing alert spam.

When governance changes this value, the next watcher tick picks it
up automatically (no Worker redeploy needed) — both the maturity
pre-notify lane (HF watcher's existing surface) and the periodic-
interest pre-notify lane (T-034) read from the same `getPreNotifyDays()`
view.

## Range Orders match constraints

### Range-orders cancel cooldown

Compile-time constant
(`MIN_OFFER_CANCEL_DELAY = 5 min`); not governance-tunable at
runtime. Documented here for completeness — would require a
contract upgrade to change.

---

## Treasury and adapters

### Treasury address

**Not a Diamond setting any more (#3569, owner decision 2026-11-12).**
The treasury lives in exactly one place: the `TREASURY` endpoint fixed
into the vault code (the vault implementation the `VaultBeacon` serves,
#3431). There is no `AdminFacet.setTreasury`, no `TreasurySet` event and
no treasury pointer in the protocol registry. `AdminFacet.getTreasury()`
reads the `TREASURY` of the CURRENT vault code (zero when no beacon is
installed).

The treasury is the destination for all interest-fee flows and for the
treasury's part of the opening fee's remainder (the reserve's part is
counted as held by the treasury until a reserve is named). The matcher,
integrator and inviter slices, the invited reduction and the VPFI tier
discount (a direct reduction of the fee charged, not a rebate) never
reach it; see the opening-fee sections above.

**How it is set.** `DeployDiamond` builds the vault code with
`TREASURY_ADDRESS`, refuses a zero treasury, and after the beacon is set
checks that `getTreasury()` reads that address back. A fee with no
treasury (vault code naming zero) is refused by name (`TreasuryUnset`),
never sent to address zero.

**How it moves, and who can move it.** Only by new vault code: register
an implementation built with the new treasury on the `VaultBeacon`
(`registerVersion`), propose it as current (`proposeCurrentVersion`),
wait `MIN_CODE_DELAY` (7 days), then `executeCurrentVersion`. Registering
and proposing are the beacon owner's (the Timelock after handover);
anyone may execute once the delay has passed, and the Pauser Safe can
cancel the proposal during the wait.

**The emergency path moves it at once.** While the Diamond is paused, the
beacon's guardian (the Pauser Safe) can call
`guardianRevokeVersion(currentId, successorId)`, which revokes the current
version and makes `successorId` current in the same transaction, with no
proposal and no wait. The successor must already be registered, and
registering is the owner's, so the guardian can only switch to code the
owner put in the registry; but if that code names a different treasury,
the treasury moves immediately. So every registered, unrevoked version is
a treasury the guardian can switch to: read `TREASURY()` on each one, and
revoke a version whose treasury you would not accept. These are the only
two ways. Steps and consequences: `UpgradeSafety.md`, "Moving the treasury
(#3569)".

**Where each fee goes.** A fee the Diamond moves itself (a payer's
wallet pull, a share the Diamond already holds) goes to the CURRENT vault
code's treasury. A fee drawn from a vault goes to the treasury that
VAULT'S OWN code names: a vault whose owner pinned an older version keeps
paying that version's treasury until the owner unpins, or until that
version is revoked (a non-current version is revoked with successor 0;
its pinned vaults then run the current code). The Diamond counts a fee in
`treasuryBalances` only when it actually reached the Diamond, and the
Diamond-as-treasury operations (treasury convert, payroll funding)
require the current vault code to name the
Diamond.

Misconfig surfaces as fees going to the wrong wallet — no on-chain bound
stops this beyond the non-zero check. Operators must sanity-check the
address built into the vault code against the published treasury
multisig before it becomes current.

### 0x proxy / Pancakeswap V3 factory / Sushiswap V3 factory

Address-
only configs. Zero disables that adapter; non-zero enables it.

## Reward + cross-chain pairs

### Reward messenger address mapping

Address-only; non-zero enforced; zero disables that
specific cross-chain lane.

### CCIP messenger registry (chain selectors, remote messengers, channel peers)

Four owner-set maps on each chain's `CcipMessenger`, all
address-or-identifier only, no numeric ranges. All four are required:
a lane with a selector and a peer but no registered channel is not
half-configured, it is unusable, because `sendMessage` and
`quoteMessageFee` reject a caller absent from the channel map and
inbound delivery rejects a missing handler as `UnknownChannel`.

- **chain id ↔ CCIP chain selector** (`setChainSelector`) — the
  translation point the design mandates: domain contracts pass a plain
  EVM chain id and only the adapter knows the selector. Kept one-to-one
  in both directions; rebinding a selector already bound to a different
  chain id reverts. A zero selector means unconfigured, not "default".
- **remote messenger per chain** (`setRemoteMessenger`) — outbound, the
  CCIP message receiver; inbound, the allowlisted sender. Zero means no
  peer.
- **channel registration** (`registerChannel`) — binds a channelId to
  the local domain contract that handles its inbound messages, in both
  directions. Without it that contract cannot send and cannot receive.
  A registered handler can be cleared only while its channel is closed or
  the messenger is paused (`HandlerChangeWhileOpen`).
- **channel peer per (channel, remote chain)** (`setChannelPeer`) — the
  counterpart domain contract on the remote chain, passed to the local
  handler as the inbound `sourceSender`.

  **This is now an authentication input, not routing metadata.** A
  message carries the identity of the contract that sent it, and the
  messenger compares that identity against this entry before dispatching
  to the local handler; a mismatch is refused. It is no longer the case
  that a peer set to the wrong non-zero address goes uncaught — but the
  consequence has moved rather than disappeared, because a wrong peer
  now silently *stops* a lane instead of silently mis-labelling it. The
  older layer of protection still holds underneath: the source messenger
  is allowlisted per chain (`setRemoteMessenger`) and the router applies
  its own sender check.

  Individual handlers still need not compare the argument themselves —
  `VaipakamRewardMessenger`, `RewardRemittanceReceiver`,
  `BuybackRemittanceReceiver` and `VpfiReturnReceiver` do not — and that
  is now correct rather than a gap, because the check has been done for
  them one layer up.

  Do not generalise about what they bind INSTEAD; it differs per
  receiver, and for one of them per wire generation. `RewardRemittanceReceiver`
  binds a `remitter` (the sending deployment's own address) but only on
  the newer payload shapes — the legacy two-field shape is still accepted
  for delayed and replayed deliveries and carries none.
  `VpfiReturnReceiver` binds an `issuingBase`, which answers a different
  question: the receiving side accepts it only if it equals itself.
  `BuybackRemittanceReceiver` binds nothing — its payload is a declared
  token cross-checked against the delivered one, which proves the
  delivery is self-consistent and says nothing about who sent it.

**All four of these settings refuse to be re-pointed in place.** An
assignment that conflicts with a live value reverts; re-stating a value
a setting already holds is accepted and inert, so a redeploy script that
reasserts its own configuration is safe to re-run. A genuine change is
two transactions — clear the setting to its zero value, then assign the
new one — which puts two entries in the event log and makes a re-point
distinguishable from a first-time assignment.

Do not read the uniformity as belt-and-braces. The intuition that a
mis-set selector or channel registration announces itself by failing to
deliver is not dependable: a channel pointed at a wrong but otherwise
compatible recipient delivers its messages and tokens successfully. A
remote address also cannot be declared as the peer of two channels on
the same chain, mirroring the existing one-handler-one-channel rule.

**All four need a drain, not just the two with their own sections
below** (Codex #1680 r5 P1). The chain selector and the remote messenger
are described here with the same clear-then-assign sequence, and they
have the same in-flight exposure: a message already dispatched stays
keyed to the OLD selector and the OLD sending messenger, so once the
replacement is installed it is refused — `UnconfiguredSelector` when the
inbound selector no longer maps to a chain id, `UnauthorizedSourceMessenger`
when the sender is no longer the allowlisted one. Quiesce the lane before
changing either.

If a message was already stranded that way, it is recoverable by the same
rollback shape as the peer: restore the previous selector or messenger
value, manually re-execute the failed message through CCIP, then redo the
change with the drain. Neither setting carries an epoch or a revocation
that would block restoring an old value. Say so rather than let an
operator conclude a delivery is lost.

**Rotating a channel peer requires draining the lane first.** Because a
message carries the originator that sent it, any message the old peer
had already dispatched is refused once the new peer is installed. The
order is: stop the old contract sending, let what is in flight arrive or
be abandoned as a deliberate decision, then clear and assign.

A message stranded by a rotation done without the drain **is
recoverable** — an earlier revision of this section said it was not, and
that was wrong. There is no epoch and no revocation on the peer setting,
and clearing releases the reverse index entry, so the old address can be
re-installed. The recovery is: clear the new peer, re-assign the old
address, manually re-execute the stranded message through CCIP, then
repeat the rotation with the drain. State this plainly to operators,
because someone who believes a delivery is unrecoverable may write off
one that isn't. Drain regardless: the recovery holds a live lane's trust
anchor pointed backwards for its duration.

**Rotating a channel's local handler needs the same drain, and has no
equivalent recovery.** `_ccipReceive` resolves `handlerOf[channelId]` at
delivery time and the envelope names no intended handler, so a message
dispatched while the old handler was registered is forwarded — with its
tokens — to the replacement if it lands after the re-registration.
The messenger can't tell; on the wire it is a valid message for that channel.
This gap cannot be closed the way the peer's was: the originator works
because it is a fact the sender knows about ITSELF, whereas the
destination's handler is remote state the sender cannot know, and a
per-channel epoch would face the same problem across two chains. So the
order is: close the channel on the networks that send here
(`closeChannel`), let what is on its way land on the old handler, close
the channel here, clear the handler, register the new one, then open the
channel everywhere. The contract refuses a change of handler while the
channel is open; it can't check that the deliveries have landed.

**Upgrading the messenger's code.** The new code's router and message
version are compared with the present ones, and different ones are taken
only while the messenger is paused (`UpgradeNeedsPause`). Another router
would refuse every delivery, and another message version what the other
networks still send, so such a change is made on every network during one
stop.

### Closing one lane or one channel

`CcipMessenger.closeLane(chainId)` stops everything to and from one other
network, `closeChannel(channelId)` stops one purpose on every network, and
`VpfiPoolRateGovernor.closeLane(selector)` stops VPFI moving to and from
one network through the token pool. The guardian (the Pauser Safe) or the
owner closes, with no wait. Only the owner (the timelock) opens, and names
the count of the closing it ends (`laneClosing`, `channelClosing`), so an
opening decided for one closing never ends a later one. A closed lane or
channel refuses sends before a token or a fee is taken; CCIP keeps refused
deliveries, and they can be run again once open. A closed token lane also
refuses new rate limits until it is opened. The steps are in the
operations file `docs/ops/GovernanceRunbook.md`, "Shutting one network
off".

A misconfigured selector, remote messenger or channel registration
surfaces as an undelivered or rejected message. Note that CCIP's transport security is operated by
Chainlink — a committing DON, an executing DON, and an independent Risk
Management Network — and is uniform for every integrator. There is no
verifier fleet to select or configure here, so there is no insecure
default to get wrong.

## Pause levers

Every facet that reads protocol state has a `pause()` /
`unpause()` lever (timelock + multisig). Pausing reverts every
guarded entrypoint immediately; unpausing is owner-only (delibrately
not auto-recoverable from a pauser-multisig). The 46-min pause
precedent in the April 2026 cross-chain incident blocked ~$200M of
follow-up drain.

## Sanctions oracle

### Sanctions oracle address

`ProfileFacet.setSanctionsOracle(address)`, held by the Diamond owner
(the admin multisig, then the timelock), sets the on-chain list the
Diamond screens wallets against. A flagged wallet is refused at the
entry points that open a position, move value to it or claim (offers,
accepts, vault creation, VPFI moves, liquidation calls, early exits,
preclose, refinance and claims); repayment, default and time-based
liquidation stay open so the other party can be made whole. While
it is unset, no wallet is screened. How the list is kept is described in
the operations file `docs/ops/SanctionsListOperations.md`, which is not
published here.

---

## T-092 auto-lifecycle kill switches

Two admin master flags gating the auto-refinance / auto-extend
surface (the third, `cfgAutoLendEnabled`, was removed in #3691). Both
default `false` on a fresh deploy.
Each is an independent break-glass — flipping one off only stops
the matching keeper-driven path; the per-user consent storage stays
intact and users can still revoke their own opt-ins. Storage lives
on `ProtocolConfig`, setters + getters on `AdminFacet`. Read in the
dapp via the Protocol Console (`/admin`) under the **Auto-Lifecycle
Kill Switches** category.

### `cfgAutoRefinanceEnabled`

Master flag for the AUTOMATED refinance completion route (#2349 /
PR #2355 — the scope below replaced an earlier "blocks every tagged
accept" behaviour; #3042 retired the keeper route, so the matcher is
the only automated route left).

- **Getter:** `AdminFacet.getAutoRefinanceEnabled() -> bool`
- **Setter:** `AdminFacet.setAutoRefinanceEnabled(bool)`. The pause
  wallet may turn it off at once; only the admin turns it on (see "Who may
  stop and start").
- **What `false` blocks** (reverts `AutoRefinanceDisabled`):
  - the **range-order matcher** filling a refinance-tagged borrower
    offer — `matchOffers` / `matchIntent` refuse the pair at admission
    (`RefinanceTaggedOfferNotMatchable`, via
    `LibAutoRefinanceCheck.matchAdmissible`), and
    `RefinanceFacet.refinanceLoanFromMatch` re-checks at execution.
- **What `false` does NOT block:**
  - a **lender directly accepting** the holder's refinance-tagged
    offer (`acceptOffer` → `RefinanceFacet.refinanceLoanFromAccept`).
    That is the spec's standard refinance process and not automation,
    so it completes whatever the switch says.
- **Incident implication:** flipping this off stops the matcher from
  completing refinances. It does NOT stop lenders from
  accepting open refinance requests directly. To halt ALL refinance
  completions, use the protocol pause (every refinance entry is
  `whenNotPaused`) — not this flag.
- **When to flip on:** once governance has confirmed the cap-check
  surface (Phase 2b: `LibAutoRefinanceCheck.validate` at both
  offer-create AND offer-accept) is operationally sound and the
  keeper-bot is enforcing the per-loan
  `autoRefinanceCaps[loanId]` correctly.
- **When to flip off:** if a real-world scenario surfaces where
  a keeper routes a borrower into worse refinance terms despite
  the cap check (the Phase 2b round-3 P1 + P2 surface should
  catch every misuse pattern audited to date; this is the
  break-glass for unforeseen cases).

#### T-092-H atomic accept-and-refinance (PR #553, 2026-06-11)

Accepting a refinance-tagged Borrower offer (`offer.refinanceTargetLoanId != 0`)
now chains into `RefinanceFacet.refinanceLoanFromAccept` inside
the SAME transaction. Both `OfferAcceptFacet._acceptOffer` (direct
accept + `matchOffers` with `partialFillEnabled` off) and
`OfferMatchFacet.matchOffers`' dust-close branch (when
`partialFillEnabled` is on) carry the chain hook.

**Operational implication:** the old multi-tx race window between
accept and refinance is closed. A borrower whose wallet held the
new principal between transactions is no longer exposed to
intermediate spends / MEV front-runs / approval revocations. The
chain reverts the WHOLE tx when the refinance fails — both loans
roll back atomically.

**Kill-switch interaction (since #2349 / PR #2355):** the atomic chain
has two entries that state their route. A **direct lender accept**
chains into `refinanceLoanFromAccept`, which the switch does NOT gate:
it completes with the flag off, and still runs the holder sanctions
screen, the tagged-offer requirement and every cap / lien check. A
**matcher fill** (the dust-close branch, or `_acceptOffer` running
under `matchOverride` with partial-fill off) chains into
`refinanceLoanFromMatch`, which the switch DOES gate — and admission
refuses the pair first. Before #2349 both routes shared one entry that
inferred "keeper" from `msg.sender`, which is the Diamond on every
atomic route, so a flag-off deployment reverted every direct lender
accept.

**Error surface:** the chain bubbles inner revert payloads
verbatim (no synthetic wrapper). The dapp's `autoLifecycleErrors.ts`
decoder already handles every typed inner error
(`RefinanceCapsRequired`, `SanctionedAddress`, etc.). Codex
review on PR #542 caught the wrapper-error misdesign in the first
attempt; PR #553 (the design-doc-first re-attempt under
[`docs/DesignsAndPlans/T092AtomicAcceptAndRefinance.md`](https://github.com/vaipakam/vaipakam/blob/main/docs/DesignsAndPlans/T092AtomicAcceptAndRefinance.md))
shipped without further findings.

**Reentrancy:** `refinanceLoanFromAccept` is `onlyDiamondInternal`
(`msg.sender == address(this)`) gated + has NO `nonReentrant`
modifier — the outer `acceptOffer` / `matchOffers` `nonReentrant`
lock covers the whole atomic tx. External EOAs cannot call the
inner entry directly.

### `cfgAutoExtendEnabled`

Master flag for the in-place loan extension.

- **Getter:** `AdminFacet.getAutoExtendEnabled() -> bool`
- **Setter:** `AdminFacet.setAutoExtendEnabled(bool)`. The pause wallet
  may turn it off at once; only the admin turns it on (see "Who may stop and
  start").
- **What `false` blocks:** every automated extension. Since #3934 (K3)
  `AutoLifecycleFacet.extendLoanInPlace(loanId)` is open to anyone, with
  the rate and term set by rule; a run by anyone other than the
  borrower-position holder (or its manager) reverts `AutoExtendDisabled`
  while this is `false`. It does NOT block the holder extending directly,
  or funding the payment reserve (#3175, owner decision 2026-11-05).
- **This flag is the open extension's only stop.** The global keeper
  pause (`keepersPaused`, below) does not reach it: no keeper approval is
  read, so pausing keepers leaves the open extension running. To stop
  automated extensions, flip this flag.
- **When to flip on:** once governance has rehearsed an extend on
  a testnet loan and validated the rule (the rate inside both sides'
  limits, the term after continuing cut to the earlier latest date) and
  the `LibInteractionRewards` schedule refresh.
- **When to flip off:** to stop runaway or misbehaving automated
  extensions. Existing loans keep their terms, and the next automated
  extension simply does not happen; a borrower can still extend
  directly. If the extension itself (its interest-accrual or fee
  treatment) misbehaves, this flag does not stop the holder's own run:
  use the global pause, which stops every extension.

### Independence from per-user consent

The two flags are independent of each other and of the per-user
consents. Each emits a `Set` event carrying the new value, how many times
it has been stopped and who set it (`event AutoExtendEnabledSet(bool
enabled, uint64 stops, address indexed by)`), so the flip history is
reconstructible from the logs. A consumer can filter by who acted, not by
value. (A third flag, `cfgAutoLendEnabled`,
was removed in #3691; Auto-lend is governed by the standing-intent
switch above.)

### Recommended operational mode

`(false, false)` on a fresh deploy. After audit + testnet
rehearsal, flip in sequence:
1. `cfgAutoExtendEnabled` first — the safest path because both
   sides explicitly consent per-loan + the cap intersection logic
   has the smallest attack surface.
2. `cfgAutoRefinanceEnabled` second — the cap-check surface is
   larger (Phase 2b's binding-by-loan-id + assetType + amount-range
   + collateral + prepay matching), but the per-loan opt-in still
   constrains it.

Each flip is reversible at zero cost beyond gas.

---

## #633 — Feature kill switches (aggregators / keepers / swap venues / peer data)

Four admin break-glass levers that pause an individual platform feature
without disabling unrelated machinery. Setters + events live on
`AdminFacet`; storage is on `ProtocolConfig` (the three booleans) plus a
per-adapter mapping. Admin-settable now; moves to the governance timelock
after handover.

> ⚠️ **PAUSE semantics — opposite polarity to the `*Enabled` flags above.**
> These default `false` meaning **active / not paused** (the gated
> features — aggregators, keepers, swap venues, peer reads — are *already
> live*, so a default-off flag would have silently disabled working
> behaviour and broken tests). Flipping one to **`true` PAUSES** the
> feature. Do not pattern-match these onto the `cfgAuto*Enabled` /
> `discountPathEnabled` flags, where `false` = off and `true` = on. Here
> `true` = paused.

### Who may stop and start

The four switches here and the two `cfgAuto*Enabled` flags share one rule
(#3824):

- **Stop:** the pause wallet (`PAUSER_ROLE`) or the admin, at once.
- **Start:** the admin only. After the handover that is the Timelock, with
  the standard wait of 7 days. A feature that never ran starts only this way.
- **Restart** of a feature that ran before:
  `AdminFacet.restartFeature(feature, subject, stops)`, admin only. It names
  the stop it ends by its count, so a restart decided for an earlier stop
  does nothing after a later one. It is on the Timelock's fixed restart list
  and waits 48 hours.
- **Read:** `AdminFacet.featureStopState(feature, subject)` gives whether a
  restart is possible and the count to name. `subject` is the adapter for the
  swap-venue switch and zero for every other one. `feature` is, in order:
  0 keepers, 1 swap venue, 2 external aggregators, 3 peer-protocol reads,
  4 automatic extension, 5 automatic refinance.

A stop reaches new use only. Repaying, adding collateral, claiming and
withdrawing read none of these switches.

### `keepersPaused` — global keeper pause

- **Getter:** `AdminFacet.keepersPaused() -> bool`
- **Setter:** `AdminFacet.setKeepersPaused(bool value)` → emits
  `KeepersPausedSet`.
- **What `true` blocks:** every keeper authority the Diamond grants
  (#1638, owner decision D13 2026-10-16: "a pause flag that does not
  pause is a disclosure defect").
  - **Delegated keepers:** the `LibAuth.requireKeeperFor` /
    `requireKeeperForPrincipal` gates (after the owner/principal
    short-circuit), and the aggregator adapter's keeper path
    (`AggregatorAdapterImplementation`, reverts `KeepersGloballyPaused`).
  - **Every `KEEPER_ROLE` entry**, through the one gate
    `LibAuth.requireActiveKeeper` (reverts `KeepersPaused`): the confidence-tier
    hold (`ConfidenceTierFacet.holdTier`) and the reward commitment report
    (`RewardCommitmentFacet.submitCommitmentBatch`).
  - **The reward remittance keeper** (`rewardRemittanceKeeper`, the
    optional EOA beside ADMIN on `RewardRemittanceFacet`'s remit entry),
    which reverts `KeepersPaused`.
- **What `true` does NOT block:** position owners acting on their own
  positions, ordinary **permissionless** liquidation, and ADMIN's own
  reward remittance. Nor the steps open to anyone since #3934
  (K3): the in-place extension (stopped only by `cfgAutoExtendEnabled`)
  and an Auto-lend slot's roll and held-payment re-commit while the
  slot's "lend again what comes back" setting is on (the owner turns it
  off). Nothing a refused keeper call would have done is
  lost: a refused commitment batch or remit batch moved no cursor and no
  funds, so the keeper resends it after the unpause. While paused, the
  commitment report and the keeper's remittances wait, so rewards reach
  mirror chains later; ADMIN can remit by hand if that delay matters.
- **What it does not replace.** The pause stops what a keeper key can do;
  it does not take the key's role away. On a key compromise, also revoke
  `KEEPER_ROLE` from the compromised address (and clear or replace
  `rewardRemittanceKeeper`), so unpausing later does not hand the key
  back its powers.
- **When to flip on:** a keeper-key compromise or a misbehaving bot fleet
  (mass mis-priced auto-actions). It is the broad incident lever; the
  per-user keeper revoke is the narrow one.

### `aggregatorAdaptersPaused` — external aggregator pause

- **Getter:** `AdminFacet.aggregatorAdaptersPaused() → bool` (#1637).
  Read it after the setter to confirm the switch took effect.
- **Setter:** `AdminFacet.setAggregatorAdaptersPaused(bool value)` → emits
  `AggregatorAdaptersPausedSet`.
- **What `true` blocks:** onboarding a new aggregator
  (`AggregatorAdapterFactoryFacet.createAggregatorAdapter`) **and** filling
  an existing aggregator's standing lending intent
  (`OfferMatchFacet.matchIntent` when the lender is a registered aggregator
  adapter). Ordinary user lending intents are unaffected.
- **When to flip on:** a Yearn-style external aggregator integration is
  found compromised or mispricing, and the protocol wants to stop routing
  fills to it without unwinding ordinary intents.

### `peerLtvReadsPaused` — peer-protocol data-read pause

- **Getter:** `AdminFacet.peerLtvReadsPaused() → bool` (#1637). Read it
  after the setter to confirm the switch took effect.
- **Setter:** `AdminFacet.setPeerLtvReadsPaused(bool value)` → emits
  `PeerLtvReadsPausedSet`. The setter also **invalidates the tier-LTV
  cache** (zeroes `tierLtvCache[t].lastRefreshedAt` for every tier) when
  the pause ends, so an unpause can't re-trust a reading from before it.
- **What `true` blocks:** the optional reads of peer lending protocols used
  to refine the depth-tiered collateral limits. While paused, a
  tier's limit is the lower of `cfgTierMaxInitLtvBps` and the last reading
  recorded, however old. So pausing never raises a limit, and a compromised
  external data source cannot raise one either.

  **The first of those two is the governance-set cap only where governance
  has set one.** `cfgTier{1,2,3}MaxInitLtvBps` treat a stored `0` as "use the
  library default" (50% / 60% / 65%), so on a fresh or partly-configured
  deployment it is the library value, not an operator decision. Before relying on this switch as a containment measure,
  verify each tier cap is a nonzero override.
- **When to flip on:** a peer protocol's on-chain LTV reads look
  manipulated or unreliable.

### `swapAdapterDisabled[adapter]` — per-venue swap pause

- **Getter:** `AdminFacet.isSwapAdapterDisabled(address adapter) -> bool`
- **Setter:** `AdminFacet.setSwapAdapterDisabled(address adapter, bool disabled)`
  → emits `SwapAdapterDisabledSet`. The setter rejects an unregistered
  adapter (`SwapAdapterNotRegistered`) — you can only pause a venue that
  is actually in the `swapAdapters` registry.
- **What `disabled = true` blocks:** liquidation routing through that one
  venue, on **both** routes — the single-route failover path
  (`LibSwap.swapWithFailover` and `ClaimFacet._attemptRetrySwap`) **skips**
  it and fails over to the remaining venues, and the multi-route split path
  (`LibSwap.swapWithSplit`, called by `RiskSplitLiquidationFacet.triggerLiquidationSplit`)
  **reverts `SwapVenuePaused`** rather than routing a leg through it (split
  legs carry no per-leg slippage floor, so the pause must be enforced
  on-chain, not left to the off-chain keeper). The venue stays registered,
  so re-activating is a single `disabled = false` flip with no reshuffle.
- **When to flip on:** a DEX/aggregator venue is compromised or temporarily
  illiquid and you want it sidelined instantly.
- **Before you do:** `AdminFacet.swapVenuesOn()` says how many venues are on.
  With the best venue off, a large sale may fail on the others and end in
  kind sooner. A venue stop gives borrowers no extra time. Stopping the last
  venue is one decision with the platform pause (Incident Runbook §3.7).

Each flip is reversible at zero cost beyond gas. None of these levers
touches user funds or per-user consent state.

---

## Switches and bundles the Protocol Console reads (#3606)

Each of these is read through the shared settings reader
(`@vaipakam/lib/protocolKnobs`), so the indexer's snapshot and the
Console's direct read name them the same way. Every value below is the
effective one: a field left at `0` reads as its default.

### Depth-tiered loan-to-value (`depthTieredLtvEnabled` and its bundle)

Read together through `getDepthTierConfigBundle`.

- **`depthTieredLtvEnabled`** — master switch. Default **off**: a new loan
  is admitted on the health-factor floor alone. Switching it on is refused
  while WETH is the only quote asset, because every WETH-collateral loan
  would then resolve to tier 0 and be refused (#2747). Turn it on per chain
  only after that chain's slippage census.
- **`liquiditySlippageBps`** — the slippage a test trade of each size must
  stay within to count toward a tier. Default **2%**; range **[0.25%,
  10%]**; `0` resets to the default.
- **`twapWindowSec`, `twapConsistencyBps`** (`setTwapGuard`) — the window
  the average price is taken over and how far the spot price may sit from
  it. Defaults **30 minutes** and **3%**; ranges **[5 minutes, 1 day]** and
  **[0.5%, 10%]**; `0` resets either to its default.
- **Trade sizes** (`setLiquidityTierSizes`: the floor and tiers 1 to 3) —
  in PAD × 1e6 units. Defaults **5,000 / 50,000 / 500,000 / 5,000,000
  PAD**. The effective values must rise from the floor to tier 3, and each
  must be within **[1,000, 100,000,000 PAD]**; `0` resets a field.
- **Default starting loan-to-value per tier** (`setTierMaxInitLtvBps`) —
  defaults **50% / 60% / 65%**, rising from tier 1 to 3, each at most
  **75%**. Used while no usable reading from other platforms exists
  (#3547); the tier's own ceiling (`setTierLtvParams`) bounds the result.

### Internal-match liquidation (`internalMatchEnabled` and its tunables)

Read together through `getInternalMatchConfigBundle`.

- **`internalMatchEnabled`** — master switch. Default **off**. Turn it on
  per chain once matcher automation runs there.
- **`internalMatchIncentivePerLegBps`** — the matcher's fee per leg, the
  real rate. Default **1.5%**; range **[0, 3%]**, and `0` is a fee of zero
  rather than a reset (#4131). `internalMatchIncentiveSet` says whether the
  rate was set or is the default.

### Progressive risk-access gate (`riskAccessGateEnabled`)

Master switch for the #671 risk-access tiers. Default **off**: every gate
site (create, accept, match, refinance, obligation transfer) skips the
check. While on, a wallet's chosen tier must cover the less liquid asset of
the pair. Turn it on per chain only after that chain's liquidity census.

### Service capacity switch (`serviceCapacityEnabled`)

The switch for service capacity posts (#1219). Default **off**: posting is
refused, while withdrawals and the free tier stay open. Turning it on is a
later decision, gated on VPFI being widely enough held.

### Keeper reward switch (`keeperRewardEnabled`)

Off stops every keeper reward payout, from the keeper reward budget, and
changes nothing else.

### Basket loans (`basketsEnabled`)

The switch for loans that carry two or three ERC-20 collateral legs
(#4537). Default **off**.

- **Getter:** `BasketFacet.basketsEnabled() -> bool`
- **Setter:** `BasketFacet.setBasketsEnabled(bool)`. Turning it on is
  `ADMIN_ROLE` only, so on a handed-over chain it waits the timelock
  delay. Turning it off is `ADMIN_ROLE` or `PAUSER_ROLE` and takes
  effect at once. Emits `BasketsEnabledSet(enabled, by)`.
- **What `false` blocks:** new basket offers and new basket loans.
- **What `false` does NOT block:** the steps on a basket loan already
  open. The switch is read only when an offer or a loan is opened, so
  turning it off closes no step on an open loan.
- **When it may be on:** only once the Diamond carries every step of an
  open basket loan, which `basketRoutesCarried()` states with one bit for
  each: full and partial repayment, adding collateral by hand, partial
  withdrawal, preclose, the lender's direct and listed sale, payments from
  the reserve, and the public reads. A Diamond without that read counts
  as carrying none. Until all nine are set the switch
  stays off on every network, and the launch check
  (`basket-loans-complete`) reports a network where it is on.

### Lowest tier allowed in a basket (`basketLowestTier`)

The lowest liquidity tier an asset may have to be named in a basket
(#4829, VLT-179, PRM-133), from 1 (thinnest) to 3 (deepest). Unset reads
**3**. Launch values (`basket-lowest-tier` in
`contracts/script/launch/launch-settings.json`): **3** on every production
chain (no write at deploy), **1** on test networks (written by the deploy).

- **Getter:** `BasketFacet.getBasketLowestTier() -> uint8`
- **Setter:** `BasketFacet.setBasketLowestTier(uint8 tier)`. Widening (a
  thinner tier, a lower number) is `ADMIN_ROLE` only, so on a handed-over
  chain it waits the timelock delay. Narrowing, or setting the same value,
  is `ADMIN_ROLE` or `PAUSER_ROLE` and takes effect at once. 0 and anything
  above 3 are refused (`BasketLowestTierOutOfRange`). Emits
  `BasketLowestTierSet(previous, tier, by)` on every call.
- **What it blocks:** naming an asset whose effective tier is below the
  setting in a new basket offer, a basket slot, and every basket fill
  (`BasketLegTierBelowLowest(asset, tier, lowest)`). An asset that has
  earned no tier (0) is below every setting. A narrowing refuses a later
  fill of an offer or slot posted before it.
- **What it does NOT block:** the steps on a basket loan already open: the
  setting is read when an offer, a slot or a loan is opened, never after.
  A leg whose tier falls after opening stays. Which steps an open basket
  loan has is stated by `basketRoutesCarried()` (see `basketsEnabled`).

### Collateral sale listing (`prepayListingEnabled`, `prepayListingBufferBps`)

- **`prepayListingEnabled`** — whether a borrower may post or update a
  listing that sells an NFT held as collateral to repay the loan. Cancels
  and the clean-up of expired listings stay open either way. Turn it on per
  chain only once the listing can actually fill there.
- **`prepayListingBufferBps`** — the margin a listing's price must clear
  above the amount owed, so interest added before a buyer fills it is still
  covered. Range **[0, 10%]**. Unset (`0`) refuses every new listing until
  it is set; the design default is **2%**.

### Collection run by another (`claimRunEnabled`)

Whether a side's holder may allow, for one side of one repaid loan, that
anyone run that side's collection into the holder's own vault (#4736,
VLT-036). Set by ADMIN with `setClaimRunEnabled`; off at every fresh deploy.
Off refuses granting an allowance and refuses every run; withdrawing an
allowance and the holder's own collection stay open either way.

### Repay-with-collateral order: lowest health factor (`setIntentMinCommitHF`)

The lowest health factor at which a borrower may place a
repay-with-collateral order. It protects the lender: a loan already close to
its liquidation line cannot wait on an order. Default **1.2**; range
**[1.0, 2.0]**; `0` resets to the default. Below 1.0 a loan that can already
be liquidated could be held on an order; far above 2.0 healthy borrowers
could no longer use the feature.

### Treasury conversion: when it may run (`setTreasuryConvertThresholds`)

A fee token held by the treasury may be converted once its value reaches the
threshold or the longest wait since the last conversion has passed, whichever
comes first. Read through `getTreasuryConvertConfig`.

- **Value** — default **10,000** units of the pricing currency; range
  **[100, 10,000,000]**; `0` resets to the default.
- **Longest wait** — default **30 days**; range **[1, 365 days]**; `0`
  resets to the default.

### Settings with no fixed range

These have no coded range, each for a stated reason. They change only by
ADMIN, which the Timelock holds after the handover, so every change waits in
public first.

- **Most of a token converted in one call**
  (`setTreasuryConvertMaxTranche`) — in the token's own units, which differ
  by token, so no one number fits. `0` means no limit: the whole balance.
  Each conversion is still held to the oracle price less the allowed
  slippage, whatever its size.
- **Most of a token in one buyback order** (`setBuybackMaxTranche`) — in the
  token's own units, for the same reason. `0` means no limit.
- **Wait before anyone may cancel an unfilled repay-with-collateral order**
  (`setIntentCancelGraceSeconds`) — `0` resets to the default. Its limit
  comes with #5021.

## Operational policy summary

- **Default new chain bring-up**: every numeric knob defaults to a
  reasonable library value. Governance does NOT need to write each
  knob at deploy time; the only mandatory writes are the
  chain-specific addresses (oracles, the CCIP messenger registry, and
  the sanctions oracle on retail). The treasury is not a write: it is
  fixed into the vault code at deploy (#3569).
- **Dark and dormant knobs are not "unconfigured"**: the Full tariff
  switch, the reward claim horizon, and the surplus-flag multiple all
  ship off, and the allocation register ships dormant. A bring-up
  checklist that treats "not written" as "needs writing" will arm
  three features nobody decided to arm. Leave them until there is a
  decision, and record the decision.
- **Governance handover** (DeploymentRunbook §6): post-deploy, every
  tunable transitions from EOA-controllable to multisig-via-timelock
  controllable. Range guards apply equally to both before and after
  handover — they're compiled into the contract, not gated by who
  is calling.
- **Range-guard upgrades**: changing a min/max bound requires a
  contract upgrade through the standard `diamondCut` ceremony. This
  is intentional friction — bounds should be policy decisions
  visible in source, not a runtime knob a single multisig can
  silently widen.
- **Auditor hint**: when reviewing a setter, check three things:
  (1) does it accept the value as-is, or does it run a range check
  via `ParameterOutOfRange`? (2) does the bound's policy rationale
  appear next to the constant declaration in `LibVaipakam.sol`?
  (3) is the bound tight enough that a compromised admin can't push
  to a degenerate setting? The setter range audit document
  (`docs/ReleaseNotes/ReleaseNotes-2026-05-02.md` T-033 section)
  records the most recent pass; future audits should re-run the
  same exercise for any newly-added tunable.

---

## When to revisit this document

- Whenever a new governance-tunable parameter is added.
- Whenever a range bound is widened or tightened (even by
  one BPS).
- Whenever a sentinel value is added to a setter (e.g. the
  interaction-rewards "disable cap" pattern).
- Whenever a flag is converted from off-by-default to on-by-default
  (or vice versa) in the post-init sequence.

For any of those changes, update the relevant section above and
cross-reference the change in the appropriate dated release-notes
file.
