## Auto-lend request priority

On alternating passes the keeper prefers requests that the cheapest slot can finish within one borrower wallet. It ranks partial fills leaving a usable remainder ahead of those leaving less than the borrower minimum. Wallet rotation, credit rules, previews and transaction limits remain in effect. Groups over 32 requests retain their original order to bound work.
