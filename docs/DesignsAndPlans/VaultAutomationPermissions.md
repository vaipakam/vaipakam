# Vault automation permissions

**Decision requested · Protocol review on hold**

> **Decisions 2026-12-20.** Where the text below differs, these decisions and the cards they name govern.
>
> - **Due dates stay on whole days.** There is no common repayment timestamp across funding days. (Owner.)
> - **One reminder per borrowing**, listing its loans, and **Repay all parts** as one step in the app through the existing multicall. A borrowing holds at most 16 loans, so one step always covers it. (Owner.)
> - **The draft [#4722](https://github.com/vaipakam/vaipakam/issues/4722) is rebuilt in parts, then closed.** It stays a reference only. (Owner.)
> - **Claim to vault after full repayment** is its own, separately revocable permission, built under [#4736](https://github.com/vaipakam/vaipakam/issues/4736). Its rules are vault statements VLT-036 and VLT-046 in the [canonical specification](../CanonicalSpec/vault.md).
> - **Refill a collateral reserve is not a second feature.** It is folded into [#4534](https://github.com/vaipakam/vaipakam/issues/4534), whose bridge already funds a borrowing's reserve from the owner's free vault balance: the refill is that same movement, run under the owner's bounded rule. Its bound is an owner-signed reserve row in the vault ([#3379](https://github.com/vaipakam/vaipakam/issues/3379)), so it lands after that work, behind its own switch that ships off. Inside the top-up walk it comes after the existing reserve and before any draw from other loans' spare collateral. (Design review.)

### Alpha06 manual reserve funding · 20 December

For [#4746](https://github.com/vaipakam/vaipakam/issues/4746), give the borrower one estimate per shared borrowing. At unchanged debt, model one simultaneous top-up for every active loan at its trigger. Round each collateral increment up to the smallest token unit before summing. Subtract the shared collateral reserve once and floor the missing amount at zero. For example, two loans requiring 0.02 each with 0.03 already reserved need 0.01 more.

Show the target, reserved balance and gap together. If membership or pricing inputs for the estimate are unavailable, withhold the suggestion. Show the wallet balance separately. Prepare only a reviewed collateral deposit, clearly distinguish a partial contribution, and leave payment reserves, unclaimed funds and free vault balances untouched. Check the snapshot again before sending. Existing rules can spend a deposit immediately. Refresh the observed balance afterwards.

This manual step grants no standing permission. Automatic refill remains subject to the separate limits and deployment controls above. After a loan closes, check remaining shared obligations before releasing unused reserves.

Should a position holder be able to authorize someone else to collect a repayment into their vault? Separately, should a borrower be able to reserve more of their own available collateral automatically? **Each requires its own opt-in and its own review.** Either can be declined without changing the other.

This note describes the [held draft #4722](https://github.com/vaipakam/vaipakam/pull/4722) at [b4865abb7](https://github.com/vaipakam/vaipakam/tree/b4865abb743ed26a313bd802d1689a9965424afe) for review. Neither permission is available on the deployed contracts through this work. The existing protocol specification remains in force.

## Why a website setting is insufficient

The current holder can claim manually, and a borrower can fund a reserve and authorize its use for top-ups. A reminder can bring the user back to sign. When the user is offline, the website cannot sign for them. Giving a background service control of a wallet would grant far more power than either task needs.

The proposal lets the user sign a narrow permission once. A keeper is a service that watches for the right conditions and pays gas to submit a transaction. **Anyone can submit the same action.** The contract must enforce every restriction even if the caller is malicious, the website is closed or the keeper is disabled. The caller cannot choose a recipient, asset, arbitrary call or refill amount.

| Action | What changes | What stays unchanged |
|---|---|---|
| Repay in full | The loan settles and eligible amounts become claimable. | Settlement can finish even if collection is delayed. |
| Claim | The position entitlement is settled into the entitled vault. The claimed position NFT is retired. | No wallet withdrawal or automatic reinvestment follows from this permission. |
| Refill | Available vault funds become reserved for one borrowing. | The pledged amount and loan health stay the same. |
| Top up | The existing top-up instruction moves eligible reserves into pledged collateral. | Its own trigger and limits still apply. |
| Withdraw | A separate request sends eligible vault funds to the wallet. | Protection, waiting periods and pending withdrawal rules still apply. |

[The broader product design](Alpha06BorrowingAndVaultAutomation.md) also covers maturity dates. The held changes do not introduce a common repayment timestamp or alter loan pricing.

## 1. Claim to vault after full repayment

### What the holder authorizes

A lender can collect eligible repayment proceeds. A borrower can recover eligible collateral. Each authorizes **one side of one loan** independently. A borrowing split across three loans may need three permissions. The draft has no blanket consent for future positions or fixed time expiry.

1. The holder reviews the loan number, side, asset and destination vault. They can enable the permission while the loan is active or after it is fully repaid and still unclaimed. Enabling requires current terms and a successful screening check.
2. While the loan is active, a partial payment cannot trigger automatic collection. After full repayment, show **Repaid · Claim pending** until a successful claim is confirmed. The holder can still claim manually.
3. A caller submits the loan number and side. The contract checks the entitlement again, consumes the permission and runs the existing claim process for the holder. If the transaction fails, all changes roll back. A competing manual claim and automatic claim can settle the same entitlement only once.
4. Show the actual credited amount from settlement. Check how much is available to spend separately. A holder can revoke an unused grant, including after repayment or during a protocol pause. Revocation cannot undo a claim already settled.

**Example.** A borrower has 0.40 WETH of collateral remaining at payoff. Only the borrower opted in. After collection, that 0.40 WETH is released for the borrower in the vault, subject to applicable balance controls. The borrower's wallet receives nothing. The lender still collects separately. If the borrower had already used some collateral for repayment, show the remainder actually returned.

### Who qualifies

- Both assets must be ordinary fungible tokens. The relevant position NFT must be live and held directly by the account recorded for that side. The account must manage itself and have a vault. A position NFT held by a separate vault address does **not** qualify in this draft.
- A transfer invalidates the old consent even if the NFT later returns. Changing the vault or passing through a new account lock also invalidates the recorded authorization. Recheck ownership, manager, lock, retirement, frozen claims and prior collection before acting.
- Exclude the lender side of Auto-lend loans so collection cannot compete with reinvestment. Keep defaults, unresolved settlements and nonstandard assets on their existing paths. The caller cannot supply a sale or swap route.
- A pause blocks activation and execution. The draft checks both caller and owner at execution and refuses the action if sanctions checks cannot be completed. A displayed permission alone does not prove execution will succeed.

## 2. Refill a collateral reserve

### Why a top-up can stop

A borrowing can group several loans. A top-up may protect one of them and use up the group's reserve. A later price fall can leave the group without enough collateral, even when the vault holds more of the same token. A separate refill permission lets the borrower decide how much else may be set aside. A low-balance reminder remains the lower-commitment alternative.

The owner chooses a borrowing with active top-up instructions and at least one counted loan. The borrowing fixes the collateral token. The owner needs an existing usable vault, current terms, successful screening and a qualifying liquidity check. Show all amounts in units of that token.

| Setting | Meaning |
|---|---|
| Refill below | Act only when the reserve is strictly below this positive balance. Equality does not trigger a refill. |
| Target | Stop at this balance. It must be at least the trigger. |
| Maximum per refill | Limit a single move to this positive amount. |
| Keep available | Leave at least this much spendable after a refill. Other user actions can still reduce it. |
| Rolling 24-hour maximum | Limit total refills across this owner's borrowings in the same token. Must cover the per-refill maximum. |
| Expiry | Stop at the specified future time. Show UTC and local time. |

The floor and rolling maximum must agree across all outstanding permissions for the same owner and token. Different tokens have separate budgets. For a protected account, only the portion available for immediate use under its Ready balance rules qualifies. Never count an unclaimed repayment, pledged collateral, an existing reserve or funds already committed elsewhere as a second source. No external wallet debit or token conversion is authorized.

### Worked example

A reserve has 0.03 WETH. Its trigger is 0.05 and its target is 0.10. The vault has 0.09 spendable and the borrower wants to keep 0.04 available. The single refill limit is 0.04. Of a shared 0.10 rolling limit, another borrowing has already used 0.07.

| Constraint | WETH |
|---|---:|
| Gap to target | 0.07 |
| Spendable above the floor | 0.05 |
| Maximum per refill | 0.04 |
| Remaining shared allowance | 0.03 |
| **Amount moved, the smallest of the four** | **0.03** |

Afterward the reserve holds **0.06 WETH** and **0.06 WETH** remains spendable. The combined balance remains 0.12. The reserve is still 0.04 below target but already above the trigger. No further refill is due. A second borrowing cannot consume the same allowance. Each earlier spend stops counting exactly 24 hours after it occurred.

### Execution and cancellation

- Give an immediately actionable top-up first use of existing reserves. Recheck every counted loan's active status and health reading before a refill. A pause, unavailable health data, failed liquidity check, expired permission, changed borrowing settings, changed vault, account lock or retirement can prevent execution.
- Recalculate the amount at execution. Record the budget use, debit spendable funds and reserve the same amount together. Failure leaves all three unchanged. A separate top-up must reassess loan health. Prices can move faster than either operation.
- Allow one successful refill per borrowing per hour and at most 24 recorded refills per owner and token in a rolling day. Whichever valid transaction settles first gets the available allowance. A displayed next time is the earliest possible retry, never a guarantee.
- The account manager can revoke the permission. Existing reserves stay reserved until used or separately released. Revocation and re-enabling preserve recent spending and the cooldown. Even an expired rule must be removed before replacement. Outstanding rules keep the shared settings in place until revoked.

## 3. How both permissions interact

A closed loan may leave a borrower with claimable WETH while a second borrowing needs WETH. A refill cannot take the claim directly. First the claim must settle. Then the vault must show spendable funds above the floor. Only then can the second borrowing's refill permission set funds aside. A separate top-up can subsequently pledge them. Each step can succeed while the next remains blocked.

**Disclosure before consent.** A later refill can use newly available funds from any eligible source, including a recent claim. Users who want to keep those returns available should raise the floor or revoke the refill permission before collection. If a withdrawal or another borrowing competes for the same funds, refresh the preview after the first settlement.

## 4. Review and operational evidence

| Proposed capability | Review points in the held branch |
|---|---|
| Per-side collection | ClaimFacet exposes autoClaimState, setAutoClaim and runAutoClaim. LibAutoClaim records the holder and ownership period by loan and side. |
| Reserve funding | StandingInstructionPlanFacet exposes previewRefill. StandingInstructionFacet exposes setRefill, revokeRefill and runRefill. LibRefill records the borrowing rule and the shared spending history. |
| Upgrade safety | The draft registers separate auto-claim and refill storage layouts. Existing records must remain unchanged and new permissions must start empty. |
| Status and history | AutoClaimChanged and RefillChanged describe settings. Confirm collection from the existing settlement events and a refill from ReserveRefilled. A disabled setting alone cannot distinguish revocation from successful collection. |

The proposed keeper scans recorded events for candidates, then checks current state and simulates execution. It considers urgent instructions before refills and claims. With many users, a scan can defer work to later passes. Show the last confirmed state and offer a manual path when readings are stale. Never equate a successful scan with a successful payment.

The proposed keeper switches `AUTO_CLAIM_ENABLED` and `RESERVE_REFILL_ENABLED` are independent. Leave both off pending separate protocol review. Stopping a keeper does not revoke existing on-chain permissions. A future rollout needs verified contract support on every enabled network, event indexing, independent monitoring and a tested way to stop execution while keeping revocation available.

### Questions to resolve before approval

1. Should a recognized vault holding the NFT qualify? Specify proof of ownership and recovery behavior before extending direct custody support.
2. Should a manager change invalidate a refill even without a vault change or lock? The draft binds refills to the vault, lock count and instruction version. Review delegated management independently from the stricter claim rule.
3. Should expired rules release shared settings automatically? Decide how borrowers with closed groups can clear stale rules without resetting spending history.
4. Should users be able to exclude future claim proceeds from refill eligibility? A balance floor protects a quantity, without tracking where funds came from.
5. How should competing borrowings share a scarce budget? Consider per-borrowing allocations if first execution can starve a more urgent loan.

### Acceptance checks

- Verify manual repayment, collection, funding and withdrawal with both permissions off and the keeper offline.
- Exercise borrower-only and lender-only grants, partial repayment, full payoff, a transfer out and back, vault custody, failed screening, pause, recovery, competing claims and revocation immediately before execution.
- Test equality at the trigger, insufficient Ready funds, stale prices, pending withdrawals, two simultaneous borrowings, the last permitted spend, the exact hour and day boundaries, expiry and re-enabling.
- Reconcile the user's balances and the shared budget after every success and failure. Confirm the caller cannot redirect funds. Verify protected withdrawal timing is unchanged.

The draft passed focused contract tests and a disposable fork rehearsal of delegated collection, duplicate refusal, refill accounting and revocation. The revised layout passed the local append-only check. These checks do not establish live availability or replace independent protocol review.
