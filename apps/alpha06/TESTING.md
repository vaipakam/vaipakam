# Alpha06 regression guide

Run from apps/alpha06 with the workspace dependencies installed and Node 22.18+ or 24. Keep fast checks independent of the network. For changes that move funds, also rehearse the real contract calls on a disposable fork. Use Base Sepolia for final verification of the current deployment and keeper.

## Fast checks

| Command | Journeys and expected behaviour | Release reference |
|---|---|---|
| `npm run test:markets` | Pair identity, rate filters, term boundaries, charts, APR depth, partial-fill minimums, compatible routes, fee arithmetic, atomic gas limits, instant eligibility and quote validation, stale order refresh | [Launch](https://github.com/vaipakam/vaipakam/blob/main/docs/ReleaseNotes/ReleaseNotes-2026-12-18.md), [order book](https://github.com/vaipakam/vaipakam/blob/main/docs/ReleaseNotes/unreleased/alpha06-order-book.md), [routing](https://github.com/vaipakam/vaipakam/blob/main/docs/ReleaseNotes/unreleased/alpha06-routing.md), [atomic execution](https://github.com/vaipakam/vaipakam/pull/4714) |
| `npm run test:portfolio` | Loan actions, alerts, receipt ownership, partial and full payment paths, refinancing, vault balances, claims, withdrawal and collateral destinations | [Claim release](https://github.com/vaipakam/vaipakam/blob/main/docs/ReleaseNotes/ReleaseNotes-2026-12-19.md), [activity](https://github.com/vaipakam/vaipakam/pull/4703) |
| `npm run test:access` | Terms, wallet delegation, delays, automation rules, keeper freshness and market worker failures | [Timing](https://github.com/vaipakam/vaipakam/pull/4707), [confirmations](https://github.com/vaipakam/vaipakam/pull/4704) |
| `npm test && npm run build` | Every test file, TypeScript and the production bundle. Run before merge even if a focused command passes. | All releases |

For every regression, add the smallest failing example under tests, then fix it. Add the file to a focused suite in package.json. The full command discovers new test files automatically.

## Deterministic contract rehearsal

Install Foundry Anvil on PATH (tested with 1.7.1). Supply BASE_SEPOLIA_RPC_URL through the process environment using a provider with historical state at block 73702120. Run `npm run test:anvil`. A cold run may take several minutes and consume archive RPC quota. This is an opt-in integration test. It needs no wallet keys, live keeper or indexer.

The runner starts a loopback-only Anvil with no funded default accounts. A local relay limits upstream access to chain reads. Only the local node impersonates the two historical participants. Fail closed unless the chain, client and starting block match. The runner uses the application's protocol functions, with local transactions and a snapshot reset. Never point the impersonation calls at a shared node.

1. Check that mUSDC against mock mWETH is ineligible. Create a 45% loan-to-value rule on the already funded lender balance for canonical WETH. Reuse an existing closing date to stay within the protocol limit.
2. Opt in, advance time past activation, wrap test ETH and reject incompatible amounts, collateral and rate limits.
3. Borrow 100 mUSDC at 5.50% for three days with 0.08 WETH. Verify one receipt, lender exposure and permission revocation without closing the loan.
4. Pay 20 mUSDC, verify lower debt, pay the balance and claim collateral to the borrower wallet. Verify the WETH balance and restore the snapshot.

Keep the pinned block when reproducing a regression. Add a separate fixture when a new deployment changes contracts. A fork cannot establish live indexing, cross-device notifications or ongoing keeper health.

## Browser and deployment checks

| Journey | Checks on desktop and mobile, light and dark |
|---|---|
| Access and protection | Connect each role, defer or accept terms, reconnect, switch wallets, verify delegation and exact unlock times. Exercise recovery and permanent locks only in a disposable setup. |
| Markets | Compare Active and All pairs. Search WETH and mWETH separately. Change end date, select a rate, verify shared capacity is counted once and check history and empty states. |
| Direct orders | Create each side, partially match and verify remainders. Compare separate review with all-or-nothing. Reject the second signature. Verify no debt opens and explain any remaining approval. |
| Auto-lend | Check a funded rule with and without instant permission. Check expiry, a revoked or drained rule, paused network, stale prices and an ineligible pair. No automatic switch to a posted request. |
| Borrowing | Compare the quoted vault and wallet split with the mined receipt. Check both portfolios, partial payment, payoff, reminders, claims and a queued withdrawal. Confirm action counts clear on resolution. |
| Advanced | Preview conversion, refinancing payoff, reserves, payment instructions, top-ups and renewal from both roles. Confirm fees and permission boundaries. Verify recent keeper runs independently. |
| Network failures | Disconnect during review, change chain, reject approval, delay the indexer and replace a transaction. Require a verified receipt before displaying success. |

Record the branch, block, transaction links, observed amounts, remaining allowances and open positions. Never put credentials or authenticated RPC URLs in fixtures or logs.

### Wallet picker regression checks

- Build without a WalletConnect project ID. In a clean browser, open Connect wallet from the header and from an order review. Check the missing pairing notice, wallet setup help and dismissal without losing form inputs.
- Build with an allowed project ID. Check WalletConnect on desktop and a mobile device. Pair on Base Sepolia and dismiss the picker without signing. Verify the active address and disconnect through the account menu.
- With two extensions, select the one that does not own the default injected provider. Check Portfolio reads and review prompts on that provider. Change theme and verify the connection stays active.
- Switch accounts or leave Base Sepolia during review. The old review must disappear. Reject the network switch and verify retry and disconnect remain available. Return to Base Sepolia and verify a fresh read. Disconnect and reload to check that no previous account is displayed.
