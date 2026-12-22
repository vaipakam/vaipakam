# Phase 5 · Open one borrowing across multiple lenders

**Functional proposal for protocol review.** No deployment or permission change. The [December decisions](Alpha06BorrowingAndVaultAutomation.md) govern term calculation and reminders. [Phase 6](Alpha06BoundedAutomation.md) is independent.

## What the borrower needs

A borrower asks for 112 tokens. A direct lender offers 12 at 5% and an eligible instant Auto-lend rule supplies 100 at 5.50%. The weighted annual rate is about 5.45% before fees. Alpha06 can already open both loans atomically on a supported route. Adding the direct loan to the borrowing is a separate wallet action. If the borrower leaves, reminders and repayment can remain separate. A native grouped opening would remove this gap and could avoid repeated work in large transactions.

## Review and consent

1. Show the amount requested, amount received after fees, interest for the term, estimated network fee, total collateral and earliest due time. Separate the network fee from repayment. Each source shows its identity, principal, rate, fee, collateral, term, repayment options and whether early repayment reduces interest.
2. Offer grouping explicitly. Explain that protection and reserves are shared, the earliest due time controls reminders, and individual repayment remains available. Create a fresh borrowing. Never inherit settings or funds from a prior borrowing without separate approval.
3. Bind the review to network, deployment, borrower, asset pair, exact principal, ordered sources and allocations, maximum fees and collateral, rate limits, term, grouping choice, nonce and expiry. A changed allocation requires a new review. Keep token approvals and any required acceptance signatures distinct from final execution.

## Execution contract

- Allow only immediately executable sources. Exclude keeper-dependent liquidity. Check ownership, expiry, outstanding amount, minimum fill and remainder, consent, tier, pair limits, price history, exposure and available collateral at execution. For a shared lender balance apply each draw before testing the next. Reject duplicate source identifiers.
- Respect the lender's allowed duration. With a supported due-by date, use whole remaining days at execution and reject less than one day or any maturity beyond the deadline. Until supported, retain the current term rules.
- Reject unsupported group members, incompatible settings and groups exceeding 16 loans or a smaller measured network limit. Reuse shared reads only where earlier fills cannot change their result. Keep independent loan IDs and position ownership.
- Commit all loan openings and membership together. A failure leaves no new loans, consumed offers, transferred collateral or partial group from this call. Prior approvals and network costs can remain. Never retry as separate transactions automatically.
- Emit each standard loan opening and authoritative membership events. Reconcile the receipt with on-chain membership, deduplicate by network and loan ID, then reconcile with indexed events after finality. If verification is incomplete, show the hash and a refresh action. Do not invite repeat submission.

## Release checks

Benchmark direct, instant and mixed routes at increasing sizes with real balances and allowances. One observed mixed two-part execution used 12,683,389 gas. That is a sample, never a fixed limit. Simulate the exact request with current state, allow 15% headroom and respect the lower of network and wallet caps. Reject oversize routes before submission. Offer a smaller reviewed route or the existing separate grouping step.

Require tests for a last-leg failure, stale price, shared balance exhaustion, revoked consent, changed term, replay, rounding, expiry and membership failure. After success verify one reminder, individual partial repayment, repayment of remaining parts together and independent claims. Gate by deployment capability and an initially disabled switch. If disabled, keep existing positions manageable and explain any extra grouping action.
