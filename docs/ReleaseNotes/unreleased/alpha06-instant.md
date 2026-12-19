## Alpha06 · Instant Auto-lend

The [mUSDC / WETH market](https://alpha06.vaipakam.com/#/markets/mUSDC-WETH) supports canonical Base Sepolia wrapped ETH. The separate mock mWETH token has a different address and balance.

- Lenders can enable or disable instant fills on an eligible open, pro-rata Auto-lend rule. A borrower can use the rule at its effective minimum rate after the consent delay. Editing rule terms clears instant permissions. Existing loans continue when permission is disabled.
- Borrowers can choose **Check instant rate** under **Borrow → Best match**. The quote looks for a single consenting rule covering the entire principal within the APR limit. A five-minute quote does not reserve funds. The application rechecks the rate and collateral, then simulates the full transaction. No keeper is required.
- The full entered collateral is pledged, starting with available vault funds. Check the wallet approval and the actual split on the receipt. Proceeds arrive in the vault after fees. Repay and claim through Portfolio.
- Direct orders still support **Review all or nothing** where gas and terms permit. Choosing separate confirmations can leave earlier loans open.

Search covers up to 256 funded balances and 48 candidate rules. Eligibility and network limits can change. The app does not combine shared Auto-lend estimates with direct liquidity. See the [regression guide](../../../apps/alpha06/TESTING.md).
