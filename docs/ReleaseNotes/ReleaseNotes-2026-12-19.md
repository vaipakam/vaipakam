# Release Notes — 2026-12-19

## Alpha06 — Claim and choose where funds go

The [December 18 launch](ReleaseNotes-2026-12-18.md) introduced separate claim and withdrawal reviews. Today’s [Alpha06 Portfolio update](https://github.com/vaipakam/vaipakam/pull/4709) lets the current position NFT holder combine steps in one Base Sepolia transaction.

Open a repaid position in [Portfolio](https://alpha06.vaipakam.com/#/portfolio) or follow a claim reminder from [Needs attention](https://alpha06.vaipakam.com/#/activity/alerts). When several eligible positions are ready, **Claim multiple positions** lets you select up to eight at a time.

| Choice | Where the funds go |
| --- | --- |
| Keep in vault | The claim releases funds into your vault. You can withdraw later. |
| Withdraw | The transaction requests only the newly released, withdrawable amount for each token. Existing vault funds stay in place. |
| Queue withdrawal | When protection or withdrawal limits require a delay, the review shows an estimated release time. The receipt gives the confirmed queue details. Return to **Pending payouts** to release eligible funds. |
| Add collateral | Choose another active borrowing that uses the same collateral token. The transaction pledges a fixed amount from your available vault balance. If the claim delivers less, the pledge can use existing funds. Pledged collateral can be liquidated. |

Alpha06 checks ownership and simulates the selected steps again before signing. If a step reverts, the whole batch reverts. A successful claim retires the corresponding position NFT. Individual vault claims remain available for positions that cannot use a combined action.

### Read balances without double-counting

[Your funds](https://alpha06.vaipakam.com/#/portfolio/funds) separates wallet tokens, available vault funds, reserved vault funds and estimated unclaimed amounts on repaid loans. **Unclaimed amounts can overlap reserves.** Adding the two can overstate your balance.

Ordinary claims still require the holder’s authorization. Eligible Auto-lend reinvestment remains a separate process. Adding collateral once does not fund the dedicated reserve for automatic top-ups.

### Verification

The production build and 68 Alpha06 tests passed. Browser checks replayed both sides of loan #18 against historical Base Sepolia blocks. Read-only simulations covered immediate withdrawals, a two-day protection delay, claiming loans #9 and #10 together, and claiming #9 while adding collateral to #10. These simulations did not broadcast transactions or change wallet settings.
