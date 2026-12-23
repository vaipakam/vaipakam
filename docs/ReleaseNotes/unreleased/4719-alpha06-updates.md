## Alpha06 — Confirmed activity and network updates (PR #4953)

On Base Sepolia a recent, successful transaction with a protocol event can request an earlier index scan. The service verifies the chain, block and receipt, limits requests and suppresses repeats. Market subscriptions can signal changes to the other wallet, with polling when the connection is unavailable (#4780, #4790, #4794).

Portfolio and recent loans check the affected records after a counterparty transaction. A loan being checked can show a pending status while the shared index catches up. Activity reconciles the immediate receipt with the indexed vault movement (#4801, #4812, #4885).

The keeper can continue recording prices for eligible active rules when a temporary balance shortfall prevents a fill. Alpha06 shows which completed hourly records are missing and lets the lender recheck the rule. Filling still depends on eligibility and available funds (#4779, #4856).

Wallet history includes terms changes and protected-account events. The scan time describes the network. Notification settings explain local history, browser permission and signed chat preferences within Alpha06. The external preference controls depend on testnet access and configuration (#4719, #4892, #4893).
