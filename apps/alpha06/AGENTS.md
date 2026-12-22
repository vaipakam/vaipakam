# Alpha06 regression coverage

For each new or changed user journey, update [TESTING.md](TESTING.md) and the regression cases in the same PR. Include a successful outcome and a refusal or boundary. For bug fixes, reproduce the failure before the fix when feasible.

- Use offline tests for calculations, validation and UI state. Include new files in the focused package scripts.
- For changes to transactions, permissions or balances, extend the fork scenarios under scripts using the app's transaction functions. Assert the final state and preserve the isolation checks. Use disposable fork accounts for signatures.
- Record browser and live service checks separately. A local fork cannot confirm an external keeper run, production indexing or notification delivery.
- Run the affected tests while developing. Before release, run `npm run test:release` from this directory and report any coverage that could not run.

## Product language and consent

Follow [Platform principles](docs/PlatformPrinciples.md) and [Terminology](docs/Terminology.md) for every user-facing change, including translated text, refusals, receipts and notifications. Keep advice, comparisons and promotional claims out of the interface. Keep required notices intact. Review the actual transaction and the active network before describing any permission, fee, limit or movement.
Update the matching help topic, contextual link and regression cases in the same change. Read-only help must preserve drafts and must never request a signature. Verify keyboard access, small screens, both themes and missing-data states. See [transaction reviews](docs/TransactionTransparency.md) and [automation](docs/AutomationPresentation.md).
