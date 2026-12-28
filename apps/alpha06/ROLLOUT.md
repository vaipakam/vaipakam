# Alpha06 deployment checks

## Market data

The public indexer supplies shared history, pending activity and subscription hints. Use the connected wallet for fresh checks of affected orders, portfolio data, consent, simulation, signatures and submission. Public RPC is suitable for anonymous chain metadata. Never silently send wallet calls to a proxy. No agent or proxy is needed for these journeys. Never put provider credentials in client variables. The production indexer is pinned to https://indexer.vaipakam.com. Set VITE_DEFAULT_CHAIN_ID to 84532 at build time. Other networks need a reviewed deployment, token map, activity and confirmation isolation, transport and tests before selection. Worker runtime variables and build variables are separate.

## Grouping · #4791

Track #4786 and VLT-169. The adopted design supersedes the proposed opening engine. Until the new step is deployed, instant fills use their own borrowing and mixed routes retain the separate reviewed gathering action.

1. Verify chain, deployment epoch and final ABI against the new release. Probe selector support on the current Diamond at a pinned block. Missing or unread capabilities must retain today's review.
2. Build an ordered strict multicall with direct accepts, the instant fill where needed and the transaction-scoped grouping step last. Neither predict IDs nor chain return data. Preserve all per-fill checks, original consent and gas checks. Reject an oversized batch. No automatic fallback after a refusal.
3. Simulate the signed calls together before submission. Explain membership refusal. Confirm openings from the receipt and re-read membership before presenting grouped reminders or repayment.
4. Require successful mixed and direct paths, instant-only without redundant grouping, a rejected member rolling back all fills and a stale deployment test on a disposable fork, then a testnet rehearsal. Keep individual repayment visible.

## Claims · #4792

The read-only claim check inspects capability, switch and side-specific permission. The [28 December protocol update](https://github.com/vaipakam/vaipakam-messages/pull/1#issuecomment-8155997201) confirms #4758 is deployed at revision 9de1b7fb919277488da9e5d75385546f14873fbe on Base Sepolia, Arbitrum Sepolia and BNB testnet. All three switches were off. Keep permission writes gated on separate Anvil evidence with the switch on, owner approval, live switch checks and indexed reconciliation. Track #4739. A disabled switch does not revoke an existing permission. Keeper refusal logs are private. Match ClaimRunFor to the ordinary side claim in the same transaction and count the credit once. Require separate revocable holder consent per side. Verify event, holder, loan, destination vault and resulting credits before removing an action. A scan cannot establish an attempted claim. Show only a verified reason for an actual skip. Test transfers, revocation, already claimed, racing manual recovery, pauses and disabled switches.

## Reserve refill · #4793

Require deployed #4534 and #3379, enabled switch and a valid owner limit record. Keep manual deposits available. The order is existing reserve, eligible free vault funds, then allowed spare collateral. Preview the smallest of the target gap, free balance over the floor, per-action cap, remaining owner/asset rolling budget and vault room. Display expiry, fixed hourly spacing since refill and unlock, and remaining liquidation risk.

Before activation verify invalid rules fail when signed, edits preserve counters, debits and rechecks are atomic, same-block runs share spending, a closed group cannot refill and neither a lock nor a transfer permits stale authority. Test reorganization and an independent shutdown for each automation. Keep both switches off until approved.

Use the deployments file after a fresh deployment, exported ABIs for events, the error catalogue for named refusal codes and both contract getters and the network's `/health/keeper` for switch state. The claim keeper is shipped off. Refill awaits implementation. The private machine report belongs with operators. The platform team owns lease checks and the failover drill. Report external sends as “accepted by provider” only when acknowledged and verify receipt manually with an opted-in test account. No shared price changes.
