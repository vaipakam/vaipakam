# Release Notes — 2026-12-18

## Alpha06 launches on Base Sepolia

[Alpha06](https://alpha06.vaipakam.com/#/markets) brings fixed-rate lending and borrowing into one market page per token pair. Browse without connecting a wallet. To place an order or manage a loan, connect a browser wallet on Base Sepolia and use the test tokens mUSDC, mWETH and tLIQ.

The [December 19 update](ReleaseNotes-2026-12-19.md) adds combined claims, withdrawals and collateral deposits.

### Compare orders and choose a date

- Open [Markets](https://alpha06.vaipakam.com/#/markets) to compare posted annual rates (APR) and recent loans. Inside a market, switch between depth, individual orders, loan history and risk. The chart weights opening rates by loan size. It describes past loans, while the order book shows current offers.
- Choose **Lend** or **Borrow** beside the market data. Pick a suggested date such as the next 15th, month-end or quarter-end, or use the UTC calendar. A borrower seeking 30 days can see offers covering at least 30 days. A lender choosing a 30-day limit can see requests up to that length.
- Expand an APR group or visit [Orders](https://alpha06.vaipakam.com/#/orders) to compare the actual amounts, collateral and terms. Taking a posted order directly accepts its full displayed amount and term. Check the estimated maturity before signing. The term starts at funding, so a later match moves the due date.
- Post an order if the available terms do not fit. New standard orders expire after seven days and support partial repayment and interest for the time borrowed. Cancel open orders from Portfolio.

### Connect and review access

Alpha06 checks whether the wallet has accepted the current terms after connection. Users can defer the review. A delegated wallet can acknowledge delegation inside the same review. Reconnecting with current acceptance skips the signature.

The market shows the required risk tier, pair consent and any pending access delay. Where the contract reports an unlock time, the review shows the local date, time zone and estimated wait. The app checks access again before submission. Sliders and exact entry work together for bounded fields such as amounts, rates and loan-to-value ratios.

### Put funds to work with Auto-lend

Set a minimum fixed APR, minimum fill and shared lending balance. A dated rule has a maturity cutoff and optional reinvestment. **No end date** requires a maximum term per loan and explicit consent to continued matching and reinvestment. Borrowers still take fixed-term loans.

For a selected term, the market shows indicative Auto-lend capacity separately from posted orders. Compatible rules share one balance, counted once for that term. Capacity can include your own funds. Funding, price checks and a keeper transaction determine whether a match happens. Reinvestment makes eligible repayments available to lend again. It does not guarantee a new match or timely repayment.

### Manage loans and vault funds

In [Portfolio](https://alpha06.vaipakam.com/#/portfolio), check principal, collateral, health, due dates and repayment estimates. Lenders can review gross interest, unlent balances and amounts returned to Auto-lend separately.

| Goal | What changed |
| --- | --- |
| Pay down a loan | Pay interest only, make an allowed partial repayment or repay in full. Interest-only payments leave principal unchanged. Eligible repayments can use vault funds after the holder delay. The vault debit can change before confirmation. |
| Add collateral | Use wallet tokens or eligible vault funds and review the estimated effect on loan health at current prices. |
| Automate payments and top-ups | Fund dedicated reserves from the wallet. Instructions apply across the borrowing. A collateral reserve helps loan health only when applied. Use **Find unused loan reserves** with the borrowing number to release leftovers to the vault. |
| Renew a loan | Both parties must opt in. Review the lender limits, borrower limits and renewal fee cap. Check deadlines even when automation is enabled. |
| Convert or refinance | Preview full repayment using collateral or available vault tokens through the test adapter. For refinancing, set limits and share the request number. A lender can review it under **Fund a refinance request**. Check any payoff shortfall and remaining approvals. |
| Protect an account | Verify a separate backup wallet, manage withdrawal delays and locks, and review recovery requests. Permanent recovery locks the original account. The recovery inventory covers the three supported test tokens. |
| Collect funds | The current position NFT holder can claim reserved proceeds into the vault. The claim retires that NFT. A separate withdrawal review can prefill the amount from the receipt. Protected payouts may need release later under **Pending payouts**. |

### Follow actions and confirmations

The header bell opens [Needs attention](https://alpha06.vaipakam.com/#/activity/alerts). Its count reflects outstanding actions. A due reminder stays visible until the underlying condition changes. This replaces the earlier unread count and mark-as-read controls. Optional browser notifications require a visible, connected tab.

[My activity](https://alpha06.vaipakam.com/#/activity/mine) groups wallet events by transaction, including other parties’ actions on shared loans. [Market activity](https://alpha06.vaipakam.com/#/activity) shows public loan activity.

After confirmation, Alpha06 refreshes positions and the bell through the wallet provider. Recent receipts appear in the current tab while history catches up. For ten minutes, verified wallet reads can replace affected orders by ID and update existing loan statuses. Orders that fail verification stay hidden. New loan history, historical rates, shared Auto-lend capacity and other wallets still depend on indexing.

### Supporting services

- The Cloudflare Worker serves the app and public market feed. It reuses completed snapshots for 30 seconds per instance.
- Base Sepolia now has a scheduled indexer scan every minute. Other chains and shared maintenance retain their five-minute schedule. Waiting for safe blocks and cached data can still take several minutes.
- The keeper can discover funded Auto-lend assets for hourly price checkpoints before the first match. Alpha06 shows recent checks for matching, collateral top-ups, payments and renewals. A check alone does not confirm execution.

### Verification

Both wallet roles were tested on Base Sepolia. Live tests included keeper matching, collateral additions, interest-only, partial and full wallet payments, refinancing loan #14 into #15, and claiming and withdrawing collateral on loan #18. Vault repayments after the holder delay were tested on a local fork. Conversion previews and simulated backup registration left wallet security settings unchanged.

### Merged changes

- Markets and deployment — [#4687], [#4689], [#4691], [#4692], [#4693]
- Wallet access and timing — [#4694], [#4695], [#4707]
- Portfolio, payments and protection — [#4688], [#4696], [#4697], [#4699], [#4700], [#4708]
- Alerts and activity — [#4701], [#4702], [#4703], [#4704]
- Keeper, indexer and market refresh — [#4690], [#4698], [#4705], [#4706]

[#4687]: https://github.com/vaipakam/vaipakam/pull/4687
[#4688]: https://github.com/vaipakam/vaipakam/pull/4688
[#4689]: https://github.com/vaipakam/vaipakam/pull/4689
[#4690]: https://github.com/vaipakam/vaipakam/pull/4690
[#4691]: https://github.com/vaipakam/vaipakam/pull/4691
[#4692]: https://github.com/vaipakam/vaipakam/pull/4692
[#4693]: https://github.com/vaipakam/vaipakam/pull/4693
[#4694]: https://github.com/vaipakam/vaipakam/pull/4694
[#4695]: https://github.com/vaipakam/vaipakam/pull/4695
[#4696]: https://github.com/vaipakam/vaipakam/pull/4696
[#4697]: https://github.com/vaipakam/vaipakam/pull/4697
[#4698]: https://github.com/vaipakam/vaipakam/pull/4698
[#4699]: https://github.com/vaipakam/vaipakam/pull/4699
[#4700]: https://github.com/vaipakam/vaipakam/pull/4700
[#4701]: https://github.com/vaipakam/vaipakam/pull/4701
[#4702]: https://github.com/vaipakam/vaipakam/pull/4702
[#4703]: https://github.com/vaipakam/vaipakam/pull/4703
[#4704]: https://github.com/vaipakam/vaipakam/pull/4704
[#4705]: https://github.com/vaipakam/vaipakam/pull/4705
[#4706]: https://github.com/vaipakam/vaipakam/pull/4706
[#4707]: https://github.com/vaipakam/vaipakam/pull/4707
[#4708]: https://github.com/vaipakam/vaipakam/pull/4708
