# Alpha06 assisted borrowing and settlement

This design uses existing Base Sepolia permissions. The app prepares decisions. Only the connected user authorizes new orders, claims and reserve deposits. The [separate automation proposal](VaultAutomationPermissions.md) remains outside this release.

## 1. Find funding for a date

A borrower needs to know whether a target is realistic before locking collateral. Compare direct lender orders by whole days from funding, using the same pair, early payment terms, APR limit and wallet exclusions as the book. Show posted amounts and nearby dates separately from executable quotes. A smaller order may cover only part of the need. Never silently change the date. Auto-lend estimates stay separate. Keep one book per pair.

Show the UTC funding cutoff, its local equivalent and remaining time. An expired request can lead to a fresh draft for its unfilled amount. Recalculate the term for the selected date. A draft cannot cancel the original or reuse locked collateral. Require fresh collateral, rate and review. Expiry alone may not release funds. Show proceeds and total estimated debt before a vault-wide permission change. Each fill has its own exact deadline, which can move with protocol pauses.

## 2. Collect proceeds

After settlement, show verified ordinary token payouts by asset before historical earnings. A lender or borrower can review a batch of up to eight eligible positions. Show exclusions, preserve individual review and refresh after confirmation. Save only an explicit destination preference locally for that account. Never restore an approval, a collateral target or a transaction. Protected withdrawals can queue. The existing action alert remains until settlement is collected. Check the current position holder before execution.

## 3. Protect a borrowing

A funded reserve can run out. Compare the shared collateral reserve once per borrowing against a clearly labelled target. Show the amount missing and prepare a wallet deposit for review. Explain when funds may be spent immediately and when the keeper last reported. Free vault funds, unclaimed proceeds and wallet balances cannot be counted as reserved. A scenario estimate cannot guarantee protection against liquidation. Keep payments separate. Use existing indexed history for actual movements and live reads for available balances.

## 4. Verify a release

Require fast regression cases for each changed journey. Rehearse the release commit with disposable fork wallets and browser tests before promotion. Record the commit and fail closed on missing prerequisites. Separately check both test roles against live Base Sepolia for wallet-specific data, keeper freshness and alert visibility. Never send live signing keys to the browser or CI.

## Acceptance

- Check a nearby date, expired cutoff, self-order, partial remainder and a changed wallet. Opening a draft moves no funds.
- Compare lender and borrower credits, unrelated assets, an unavailable estimate, an oversized selection and a protected wallet.
- Check empty, short and full reserves, shared loans and insufficient wallet funds. A refill requires explicit confirmation.
- Verify keyboard return from review, narrow layouts, offline calculations and a failed release check. Keep the existing connection experience.
