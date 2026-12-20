# Phase 6 · Optional claims and reserve refills

**Functional proposal for protocol review.** Follow [vault permissions](VaultAutomationPermissions.md) and the [December decisions](Alpha06BorrowingAndVaultAutomation.md). These controls remain off pending separate protocol review, deployment and end-to-end tests. Draft #4722 stays on hold. Neither permission depends on [grouped opening](Alpha06GroupedOrigination.md).

## Two independent choices

| User need | Permission | Boundary |
|---|---|---|
| Release proceeds after full repayment without revisiting the app | Claim to vault, per loan and side (#4736) | Only the entitled holder's vault |
| Keep shared collateral protection funded when its reserve runs low | Refill from free vault funds, per borrowing and asset (#4534, after #3379) | Only the owner's matching reserve within signed limits |

A claim can free a balance that a separate refill rule may later use. Explain this when both are active. Neither action permits wallet withdrawal, a transfer to the caller or a change in loan terms. Manual claim, manual funding and normal protected withdrawal queues remain available.

## Claim after repayment

Show the owner, position, side, eligible proceeds and destination. Record a revocable choice for that ownership period. Verify the current entitlement including supported vault custody, full repayment, ordinary claim eligibility, vault restrictions and unused proceeds at execution. Skip disputed, held, unsupported, partially repaid or already collected amounts. Fail closed on unknown ownership. A transfer invalidates the old authority even if the token later returns. Apply the standard claim accounting once. Follow VLT-036 and VLT-046 in the [vault specification](../CanonicalSpec/vault.md).

Settlement must still succeed if an automatic claim cannot run. Show **Available to claim** until a confirmed claim releases the funds. Report the reason for a skipped claim. A holder can revoke before execution. A completed claim stays in the vault.

## Refill a shared reserve

Use the existing top-up walk. Spend existing reserve first. When protection still needs funds, check the refill rule before any permitted draw of spare collateral from other loans. A refill funds the reserve. Only the normal protection rules can move reserve into at-risk collateral.

Require an active borrowing, a valid owner-signed vault limit row, enabled protection and a separate enabled rule. Bind all limits, network, platform, vault, owner, borrowing, asset, nonce and expiry. Accept a positive trigger below target, minimum free balance, per-refill cap, rolling 24-hour budget shared across all of the owner's groups for that asset. Enforce the fixed one-hour spacing (PRM-132, VLT-047 and VLT-167) after both the last group refill and the last account unlock. A lock suspends refills. Under VLT-168, a change of loan holder, owner wallet or signer, a clawback or an escape withdrawal ends the rule. Reject invalid ranges. Revocation and expiry stop new movements. Editing or recreating a rule must never reset prior spending or cooldown.

When reserve is below trigger, refill by the smallest of the target gap, free balance above the minimum, per-refill cap, unused rolling budget and remaining vault allowance. Floor each at zero. Exclude reserved, queued, encumbered and unclaimed funds. Recheck limits and debit all counters atomically with the move. Serialize competing draws against the same balance. Block a shared draw from other loans while a positive refill is due. The caller receives nothing and chooses no amount or recipient. A zero move consumes no budget. Respect pauses and vault protections.

For example, reserve 2, trigger 3, target 8 and free balance 9 with 5 kept available give room for 4. A cap of 3 and remaining daily budget of 2 allow a refill of 2 if the vault limit permits. The reserve reaches 4 before any further top-up. Show the remaining gap and next eligible check. Never promise protection from liquidation.

## Rollout and acceptance

Use independent switches and capability checks. Before activation show a preview, planned source, limits and manual alternatives. Display active, paused, expired, revoked and blocked states, last confirmed move, amount, reason and next eligible time. Reconcile receipts with indexed events by chain, transaction and log index. A keeper scan alone proves no payment. On delay or failure show a manual action and recheck state before signing.

Test each side alone and together, ownership transfer, revocation racing a keeper, duplicate execution, manual claim first, chain reorganization, protected vault, concurrent borrowings, budget rollover across two groups, just before and at one hour after a refill or unlock, expiry, exhausted limits, repayment during refill and both switches off. Verify that claims remain possible after closure, closed borrowings cannot refill, unused reserve can be released and neither action bypasses a withdrawal delay.
