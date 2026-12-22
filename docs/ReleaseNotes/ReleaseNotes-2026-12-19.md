# Release Notes — 2026-12-19

No contract changes today. The work was in alpha06 and the keeper.

**alpha06.**
- The current holder of a repaid position can claim and choose where its funds go in one transaction, for up to eight positions at a time.
- Lenders can let borrowers fill from an Auto-lend rule instantly, and borrowers can check an instant rate under Best match.
- The pair page shows an order book grouped by annual rate, with minimum and maximum rates and partial matching on one-time orders.
- Best match can combine up to three direct offers, with the cost of each loan shown.

**Keeper.** On alternate passes, Auto-lend prefers requests the cheapest slot can finish within one borrower's wallet.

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

## Alpha06 · Instant Auto-lend

The [mUSDC / WETH market](https://alpha06.vaipakam.com/#/markets/mUSDC-WETH) supports canonical Base Sepolia wrapped ETH. The separate mock mWETH token has a different address and balance.

- Lenders can enable or disable instant fills on an eligible open, pro-rata Auto-lend rule. A borrower can use the rule at its effective minimum rate after the consent delay. Editing rule terms clears instant permissions. Existing loans continue when permission is disabled.
- Borrowers can choose **Check instant rate** under **Borrow → Best match**. The quote looks for a single consenting rule covering the entire principal within the APR limit. A five-minute quote does not reserve funds. The application rechecks the rate and collateral, then simulates the full transaction. No keeper is required.
- The full entered collateral is pledged, starting with available vault funds. Check the wallet approval and the actual split on the receipt. Proceeds arrive in the vault after fees. Repay and claim through Portfolio.
- Direct orders still support **Review all or nothing** where gas and terms permit. Choosing separate confirmations can leave earlier loans open.

Search covers up to 256 funded balances and 48 candidate rules. Eligibility and network limits can change. The app does not combine shared Auto-lend estimates with direct liquidity. See the [regression guide](../../apps/alpha06/TESTING.md).

_Committed 2026-12-19 07:36 UTC (c4152148a)._
<!-- assembled-fragment: alpha06-instant.md sha256=091f00fb198ee3fec72b02d4847c87b77a76a991558683afda793514c0f306c7 -->

## Alpha06 market order book

The pair page groups compatible orders by annual rate. Direct totals exclude Auto-lend estimates, which depend on shared funds and keeper matching. Users can review individual orders, copy rates into the ticket and manage pair positions and orders.

One-time orders support minimum lender rates and maximum borrower rates. Where enabled, partial matching defaults to a quarter of the order or the protocol minimum, whichever is higher. Each fill opens a separate loan. A direct lender can close a larger borrower request at its minimum. One-time terms start at funding, so scheduled repayment can move beyond the selected date.

_Committed 2026-12-19 03:42 UTC (90106022d)._
<!-- assembled-fragment: alpha06-order-book.md sha256=e83e0bb6a3af1843124ba80a664317faaaac89be734119df7dacd2ecb22b737b -->

## Alpha06 combined direct borrowing

Best match compares direct offers and exact combinations of up to three offers. It shows principal-weighted APR, pledged collateral, fees and interest for each loan. Combinations are bounded to the first 80 eligible offers by APR. Shared Auto-lend estimates remain outside direct routes.

Borrowers confirm each loan separately. Later loans can fail without reversing earlier ones. The market groups active borrowing by pair with individual repayment controls. A wallet refresh supplements the index with a bounded sample of active orders.

_Committed 2026-12-19 04:13 UTC (af44637d3)._
<!-- assembled-fragment: alpha06-routing.md sha256=75de82e268ba53345baa8780e10ab246622761f3a90ca26c9b2e3791da427fb9 -->

## Auto-lend request priority

On alternating passes the keeper prefers requests that the cheapest slot can finish within one borrower wallet. It ranks partial fills leaving a usable remainder ahead of those leaving less than the borrower minimum. Wallet rotation, credit rules, previews and transaction limits remain in effect. Groups over 32 requests retain their original order to bound work.

_Committed 2026-12-19 03:54 UTC (f51c3afa8)._
<!-- assembled-fragment: keeper-completions.md sha256=7d847d31287e4c84770425e35a5f60779a3deb4481a4b08e882455fb5739a900 -->
