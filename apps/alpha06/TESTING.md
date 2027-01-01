# Alpha06 regression guide

Run from apps/alpha06 with the workspace dependencies installed and Node 22.18+ or 24. Keep fast checks independent of the network. For changes that move funds, also rehearse the real contract calls on a disposable fork. Use Base Sepolia for final verification of the current deployment and keeper.

## Before a release

Run `npm run test:release` on the exact candidate commit. It stops at the first failure in offline tests, the production build (including fork test type checking), or the combined Playwright and Anvil run. Record the commit, fork block and final “Fork restored” result. Missing Chromium, Anvil or archive access means the run is incomplete. Allow up to ten minutes for cold archive reads to surface the reserve action and claim badge. Keep the remaining device and live service checks below as a separate sign-off.

For workflow evidence, set `ALPHA06_VERIFIED_FILE` to a new, absent path in a private per-run temporary directory. Only consume it after a zero exit. The full release command writes two lines, `fork=<decimal height>` and `hash=<0x-prefixed block hash>`, after the pinned browser scenarios, rollback, final archive check, layout and wallet checks pass. The destination must be fresh. Without the variable there is no file. Standalone browser, recent and candidate runs never issue this evidence.

GitHub CI runs offline tests and builds on applicable PRs. Keep the heavier fork rehearsal local or on a trusted release runner with read-only archive access. Never supply an archive credential to untrusted PR code.

For each feature, update the relevant row below in the same PR. Cover an expected outcome and a refusal or boundary. Put calculations and state transitions in offline tests, and add a fork scenario for changes to signatures, balances, permissions or contract calls. Verify the resulting positions or balances. Exercise the production UI in scripts/browser.mjs at a matching fork checkpoint. For external services, record the manual checks that remain.

## Fast checks

| Command | Journeys and expected behaviour | Release reference |
|---|---|---|
| `npm run test:markets` | Pair identity, rate filters, term boundaries, charts, APR depth, partial-fill minimums, compatible routes, fee arithmetic, atomic gas limits, instant eligibility and quote validation, stale order refresh | [Launch](https://github.com/vaipakam/vaipakam/blob/main/docs/ReleaseNotes/ReleaseNotes-2026-12-18.md), [order book](https://github.com/vaipakam/vaipakam/blob/main/docs/ReleaseNotes/unreleased/alpha06-order-book.md), [routing](https://github.com/vaipakam/vaipakam/blob/main/docs/ReleaseNotes/unreleased/alpha06-routing.md), [atomic execution](https://github.com/vaipakam/vaipakam/pull/4714) |
| `npm run test:portfolio` | Loan actions, alerts, receipt ownership, partial and full payment paths, refinancing, vault balances, claims, withdrawal and collateral destinations | [Claim release](https://github.com/vaipakam/vaipakam/blob/main/docs/ReleaseNotes/ReleaseNotes-2026-12-19.md), [activity](https://github.com/vaipakam/vaipakam/pull/4703) |
| `npm run test:access` | Terms, wallet delegation, delays, automation rules, keeper freshness and market worker failures | [Timing](https://github.com/vaipakam/vaipakam/pull/4707), [confirmations](https://github.com/vaipakam/vaipakam/pull/4704) |
| `npm test && npm run build` | Every test file, TypeScript and the production bundle. Run before merge even if a focused command passes. | All releases |

For every regression, add the smallest failing example under tests, then fix it. Add the file to a focused suite in package.json. The full command discovers new test files automatically.

## Reusing fork reads

| Command | State | Scope |
|---|---|---|
| `npm run test:cache` | Simulated clock and archive | Offline cache policy, invalidation and isolation |
| `npm run test:recent` | Base Sepolia finalized block, refreshed on the first run at or after six hours | Read-only local smoke check of protocol and token code and token decimals |
| `npm run test:anvil` | Base Sepolia block 77639678 | Pinned transaction scenarios |
| `npm run test:release` | Same pinned block | Full release workflow including Playwright |

The recent check is on demand. No background polling runs. The six hours start when the runner selects a finalized block. A changed block hash or a backwards clock causes a new selection. If the endpoint cannot provide a recent finalized block, investigate the provider instead of substituting latest state. Historical browser scenarios depend on specific positions and balances and stay pinned. When deliberately changing that fixture, review the height and hash together with the rehearsal assertions and release workflow.

Each invocation starts a clean local chain with a temporary home and fresh test accounts. The relay stores only successful, exact-height code, balance, nonce and storage reads after rechecking the chain and block. Anvil 1.8 requests that specify only the verified block hash reuse the same entries as exact block numbers. Other selectors bypass reuse. Cache keys include the network, height, hash, method and parameters. Replies reuse the caller's current request ID. Credentials, signatures, mutable tags, local writes, snapshots and transaction receipts are never saved. The two counters report individual requests and hits, not billable units. A working archive is still required for identity checks and uncached data.

By default the private cache is under `~/.cache/vaipakam/alpha06`. On restricted machines set `ALPHA06_FORK_CACHE_DIR` to a persistent writable directory outside the checkout, for example `/workspace/scratch/alpha06-fork-cache` in Cloud. Use only a trusted private directory. Never commit, publish or restore this database from an untrusted build. Fresh hosted runners do not share it. To force a cold run, select a new empty directory. Discard an unreadable database only after all runners have exited. A new recent selection drops older recent entries but retains the pinned block.

## Deterministic contract rehearsal

Install Foundry Anvil on PATH (tested with 1.10.1). Supply BASE_SEPOLIA_RPC_URL through the process environment using a provider with historical state at block 77639678. Run `npm run test:anvil`. A cold run may take several minutes and consume archive RPC quota. This is an opt-in integration test. It needs no wallet keys, live keeper or indexer.

The runner starts a loopback-only Anvil. Allow up to ten minutes per local RPC call on a cold fork. Individual upstream reads retain their 30-second deadline. Three temporary accounts sign the direct trading and recovery flows. The instant scenario uses two historical wallets and a mock feed owner impersonated locally. The archive relay only forwards chain reads. The application runs without its live indexer. Never send the impersonation calls to a shared node.

| Fork journey | What must happen |
|---|---|
| Atomic borrowing | Two different lenders offer 100 mUSDC each at 5% and 5.5%. Check both signed legs in a single receipt, each order ID, principal, collateral and APR in Portfolio. |
| Refinancing | Enable a rate cap, post a five-day request, sign the single-use payoff and fund it from the other lender. Check that the original closes and the replacement keeps principal and collateral at 4.5%. |
| Protected withdrawal | Sign and register a recovery proof. Enable the minimum delay and queue 10 mUSDC. The wallet stays unchanged until release. Early and repeated releases must fail. |
| Instant borrowing | Restore the initial block. Reject mock mWETH and incompatible quotes. Create a 45% LTV rule against canonical WETH, opt in and borrow 100 mUSDC for three days at 5.5%. Check lender exposure and revoke instant access. |
| Collateral top-up | Reserve one wei of WETH, set a 1.4 trigger and 1.6 target and fund the calculated shortfall from the wallet. Confirm zero gap and check no action when healthy. Drop the local ETH price by 30%, run the instruction and reconcile the reserve debit against added collateral. Restore the branch before repayment. |
| Reinvestment and repayment | Enable reinvestment. Repay 20 mUSDC and then the remainder. Call the keeper's roll function from a non-owner account. Verify returned principal in the lending balance, claim WETH to the borrower wallet and restore the fork. |

Keep the pinned block when reproducing a regression. Add a separate fixture when a new deployment changes contracts. A fork cannot establish live indexing, cross-device notifications or ongoing keeper health.

## Playwright on Anvil

From this directory install Chromium once with `pnpm exec playwright install chromium`. The runner also accepts CHROMIUM_PATH or a system installation at /usr/bin/chromium. Use the same Anvil and archive setup as above. Run `npm run test:browser` for the production build and combined rehearsal, or `npm run test:release` to include offline regressions.

Each browser journey starts in a fresh Chromium profile on a snapshot of the same fork. Playwright serves an isolated copy of dist at a test origin, fixes the UI clock to fork time and injects a wallet for one account. The wallet sends signatures, simulations and writes to Anvil. Only the runner can advance blocks. The market endpoint uses local fixtures including offers read from the fork. External requests are blocked. This lets us test missing index data and pending updates without a live service. The runner checks successful receipts, reads the resulting configuration, loan or balance back from the browser branch in scripts/verify.ts, checks for uncaught page errors and restores the snapshot even on failure.

| Browser journey | Checks |
|---|---|
| welcome | Retry a failed feed, search, watch a market, switch theme, open mobile help, defer and accept terms, select Browser Wallet through ConnectKit, clear the account menu when the wallet disconnects, reconnect, then verify a silent refresh of the selected account with the same wallet authorization, wrong-network recovery and a disconnected reload. |
| post, request | Reject an approval and retry a one-time offer. Check wallet refresh. Wait for market access. Fail the funding-window read and verify that confirmation stays unavailable and no transaction is sent. Recheck against the fork, verify the exact next UTC midnight in review, post a Due date request with Funding today only and verify the exclusive UTC cutoff and term on chain and cancel after the delay. |
| atomic | Filter orders, open market tabs, refresh wallet orders, compare separate review with a 5.25% combined route and verify both loan IDs. |
| createRule, rules, instant, returns | Reject 366 days, create a continuous rule, enable instant lending, reject a low APR cap on mobile, borrow at 5.5% and enable reinvestment. |
| positions, lender | Check approvals, recovery setup screen, invalid reserve lookup, conversion and refinance screens, collateral protection, lender renewal, alerts and local confirmations with the indexer offline. |
| reserves, limits | Reject excess deposits, fund and release a payment reserve, require an end date and confirm a refinance limit. |
| backup, recovery | Reject the same account and an invalid proof. Sign as a backup, then register a valid proof from the fork setup as the owner. |
| refinance | Reject an unknown request and fund the real replacement loan. |
| repay, payoff, claim | Explore interest and collateral controls, pay part or all from the wallet, check activity and claim through the alert into the vault, then review a separate withdrawal. |
| vault, release | Reject excess funds, queue a protected payout and confirm delivery after the delay. |

To extend the suite, add a named visit in the fork rehearsal when its prerequisites are ready. Keep selectors tied to visible labels and scope them to the relevant order or loan. Assert an observable result after confirmation and check the expected write count. Add a branch check in scripts/verify.ts for the resulting chain state. Use a separate visit for mutually exclusive outcomes. No browser step should prepare state for a later one.

## Alert save outcomes

### Alert preference languages
Run `npm run test:channels` with an optional `ALPHA06_CHANNEL_SHOTS` directory. In each language, verify warning, alert and critical values in the review and immediate receipt. The intercepted request must keep identical English signing fields and exact values. Verify disabled outflows, refusals, mixed immediate and waiting changes, and missing start times. No live alert is sent.


- Run `npm run test:access` and `npm run test:channels` with an existing directory in `ALPHA06_CHANNEL_SHOTS`. Check the protection delay notice before signing. A mixed save lists pending parts (including prior requests) separately from applied parts. Verify UTC time or an unknown start, a partially changed set of health levels, and the unchanged immediate-save path. A 503 protection-unknown response must retain the draft and confirm nothing changed. A malformed waiting list must never show a completed save.

The signed settings route distinguishes a named refusal from an unanswered request. Previously Alpha06 labeled nearly every failure unconfirmed. The same signature can be recorded as used before the settings write, so a repeat cannot confirm the original result. Only an explicit success clears the form. Unknown errors, conflicting responses and lost acknowledgments keep the draft. The server's free-form reason is never displayed.

- Run `npm run test:channels` for light and dark at phone and desktop widths. The isolated signer uses intercepted requests only. Verify focus, help and edit retention, an unsupported network, a repeated request, malformed and contradictory acknowledgments, success, then a network change before submission.
- The offline cases in `tests/channels.test.ts` pin the documented response pairs to `handlePutThresholds`, `refusal` and the request limits. These checks do not establish active sending or delivery.

## Live alert checks

Run npm run test:channels. A failed readiness check hides setup. Retry within Settings without signing. Simulated opt-in, status, link, phrase and unlink must pass at both widths in both themes. Malformed codes remain hidden. A valid 24-character testnet code with a null URL opens only @VaipakamBot, as does a matching service URL. The link expires and stays out of browser storage. Other destinations, including support, are refused. This does not verify live delivery.


Compare the bell to Needs attention on both sides. Grant browser permission in an isolated profile, verify one generic notification for outstanding actions and none for an empty inbox. Compare My activity receipt blocks to the wallet RPC, including a terms-only wallet. Check /health/ingest and /keeper/steps on the indexer. Only a recent owner alert ledger scan indicates coverage. Browser notifications, subscription and actual remote delivery are separate checks.

## Additional device and deployment checks

After building, run `npm run test:layout` with Playwright Chromium (or CHROMIUM_PATH). Set LAYOUT_OUTPUT to a new directory for screenshots. The offline empty feed must render Home, Markets and the guide at eight widths from 320 to 1920 in both themes without page errors or horizontal overflow.


Repeat critical flows with real wallet prompts, both themes and target devices. The browser harness does not run a wallet extension, real price service, keeper, notification delivery or production indexer.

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

**Root check.** The previous startup graph loaded the entire ConnectKit menu even for browsing. Only the menu is optional. Wagmi discovery, explicit selection, restoration, the Safe host restriction and the account and chain guards must start independently. Keep the same connector factories, transports and branding. Delaying the whole provider would change extension discovery and reconnection. Mounting a new provider around a draft would reset the form.

- After building, run `npm run test:startup`. The production graph must include the selection guard at startup and keep ConnectKit outside it. Compare gzipped bytes for the same build configuration. Count the extra picker download separately. Safe and Coinbase libraries remain on demand. No size warning threshold is raised.
- Run `npm run test:wallet-modes` with `ALPHA06_SCREENSHOTS` set to a temporary folder. In addition to network switches, the built app exercises the menu at 390 and 1366 pixels in both themes. Opening and dismissing the menu leaves the search field intact. Restoring the selected wallet does not open the menu or request accounts again. A mismatched address stays disconnected. Test a stalled download with Escape and navigation, a failed request with an untouched draft and the local disconnect action when the account menu fails. The isolated Safe frame tests use a simulated host, with and without storage.
- For a slow request, the header shows loading and a cancel control. Tap the × or press Escape before the menu arrives. The same page and edits must remain. Reopening must be explicit and no account, switch or signing request may fire from dismissal. After 15 seconds the menu request expires. A late response cannot open the menu. This limit applies only to the script download. It does not time out a pending wallet action.

- With two injected providers, announce the second after the page loads. In Tamil on mobile and Spanish on desktop only the chosen provider may receive an access prompt. Reloading must restore that same account with no new prompt.
- Test the wallet menu in each display language with no pairing ID. Alpha06 owns the pairing notice, connection states, network switch, refusal and pending-request text. ConnectKit supplies its menu in English, Spanish, French, Chinese, Japanese and Arabic. Other languages use its English menu. No wallet names, account addresses, chain IDs or provider requests are translated. Check both the successful switch and the declined switch. A pending wallet request after selection is separate from a loading menu. Reloading discards edits and cannot retract an external wallet request.
- Build without a WalletConnect project ID. In a clean browser, open Connect wallet from the header and from an order review. Check the missing pairing notice, wallet setup help and dismissal without losing form inputs.
- Build with an allowed project ID. Check WalletConnect on desktop and a mobile device. Pair on Base Sepolia and dismiss the picker without signing. Verify the active address and disconnect through the account menu.
- With two extensions, select the one that does not own the default injected provider. Check Portfolio reads and review prompts on that provider. Change theme and reload. Verify the selected account returns without a prompt. Test late wallet discovery, a stalled provider and a late response after choosing another wallet. Lock or revoke access and reload. No other wallet should connect.
- Switch accounts or leave Base Sepolia during review. The old review must disappear. Reject the network switch and verify retry and disconnect remain available. Return to Base Sepolia and verify a fresh read. Disconnect and reload to check that no previous account is displayed.
- Start with two authorized extensions. Before choosing one, emit connect and account events from either extension. Stay disconnected. After choosing one, ignore the other extension's events but follow changes from the chosen wallet. Repeat after disconnect, including an extension announced after page load.
- Add the Alpha06 origin as a custom Safe app. Verify the manifest and icon load and the official frame connects its Base Sepolia account without a phone prompt. Select the address and disconnect from the Safe wallet dialog. Verify the portfolio closes and a later event or reload cannot silently reconnect. Outside a Safe session the regular ConnectKit menu remains available.
- In a Safe frame with storage blocked, verify the browser storage guidance appears before wallet initialization. With storage available, Connect wallet must request the host Safe account directly without showing a phone QR code. An unrelated parent must never supply a Safe account.

### Safe receipts

- An opening receipt encoded with the exported event, including where the loan came from (`sourceKind`, `sourceRef`), must decode to the right coin, days and rate (`tests/openings.test.ts`).
- The access suite checks indexed and legacy Safe execution events, wrong Safe or proposal, failed execution, reverted outer calls, direct injected receipts and activity reconciliation by chain hash.
- The fork suite runs a disposable single-owner Safe 1.4.1 approval through the app sender. It checks the executed token allowance and receipt participants, then restores the snapshot. The provider emulates Safe Apps hash mapping. Live multisig coordination still needs an actual Safe.

## Release approval

The existing workspace CI runs the offline suite and production build. Alpha06 checks also compares the PR head to its merge base. UI or service changes must include TESTING.md and a changed or new regression case. Reviewers must check that the test actually exercises the changed journey. A file check cannot determine relevance.

For a release, run **Actions → Alpha06 checks → Run workflow** on main. Configure the alpha06-release environment for protected main only and provide its read-only BASE_SEPOLIA_RPC_URL secret. Record the green commit from the workflow summary. Promote only that commit. Run again after any change. PR jobs never need archive secrets. Cloudflare automatic builds run independently, so use manual promotion for production to enforce this process.

Date discovery checks grouped direct amounts, expiry and self exclusion in planning.test.ts. Check the UTC countdown, an expired borrower draft, funding shortfall and keyboard focus return in review.

Claims tests cover payout totals, unavailable estimates, collected positions and account-local destination preferences. Verify a protected queue and a separate review for remaining positions beyond eight.

Reserve scenarios exercise empty, partial, full and disabled protection in rules.test.ts. Check the automation action clears after funding in actions.test.ts. Review deposits separately from free vault collateral.

### Release candidate checks

- Verify grouping by UTC maturity and saved calendar events with different times on the same day. Compare each entry against its loan. Calendar files are snapshots.
- Test the reserve history filter with a multi-event receipt and load another page. Verify that a settled lender sees the estimated amount before reviewing a claim.
- The browser rehearsal checks the cutoff and the individual claim estimate, including the destination control. The release workflow publishes a verification record only after a successful main-branch rehearsal. Confirm its commit against the proposed deployment. A test-site build alone does not qualify for promotion.

On a disposable fork advance past the cutoff. Verify dated requests remain cancellation-only. For legacy expired fixed requests check that renewal starts a disabled draft with only the unfilled amount. Verify the shared reserve shortfall prefill moves no tokens. A 10% price illustration must omit unavailable or sentinel health readings.
Change the batch selection after remembering Withdraw. Verify that the destination and checkbox match a freshly opened batch. Without storage, changing positions resets to the vault and clears collateral inputs.

### Order recovery and settlement

- Check both sides against the live opening bounds before approval. Reject insufficient collateral without submitting a transaction. For an unavailable amount, suggest only a smaller offer within all other limits. Review the exact offer separately or retain the original request.
- Verify numbered wallet prompts, single-step vault payments and held lender payouts after partial repayment. Reject mismatched tokens or already collected payments. Clear all claim selections and verify the count and checked rows reset.
- Close an unfinished wallet picker. If the connector is still waiting, cancel and reload. Verify no connection or signature is restored for a canceled attempt. For a completed connection, resume a selected order only on the original page after terms verification and recheck it before signing.

### Header branding

The welcome journey checks that the Vaipakam markets link loads the correct wordmark in both themes and switches to the matching shield when the wallet controls leave less than 120 pixels, including at a fixed viewport width. A broken image or the wrong theme fails the check. The wallet manifest keeps its existing public icon path.

Check the bell, help and theme icon centers on desktop and mobile, including a wallet with an active claim badge. The count must not displace the bell.

### Mobile market and portfolio controls

Check the calendar in each theme, including the month boundary, disabled past dates, and the selected UTC day. Cancel APR grouping without changing the interval, then select a new interval. On mobile, confirm both lookup headings retain rounded top corners when opened and the keeper status rows fit with inset spacing. Check all six loan history fields at phone widths without horizontal scrolling.

The browser suite checks populated market history at 320 and 390 pixels in opposite themes. It verifies that each row shows six fields, older loans retain unknown opening terms, and neither the cells nor their container overflow.

### Borrowing repayments

On the fork, gather two direct loans under one borrowing. Check that cancel submits nothing, only one reminder appears and both loan statuses change after one approval and one strict repayment. Keep different borrowings separate. Incomplete membership must preserve individual loan controls. Wait for the last active card to disappear and verify that the repayment confirmation stays open until dismissed. Verify that missing payoff data is never shown as zero.

### Direct routing

Check all single and two-order matches even beyond 512 offers. For triples compare the 512 lowest estimated costs per unit. Exercise term-dependent fees, duplicate amounts, tight collateral and ties. Confirm the total is exact or show a refusal, never a silent partial amount.

### Protocol integration gates

Keep new permissions off until a reviewed deployment and fork coverage exist. In addition to the routing and group checks above, require these scenarios before enabling each integration.

| Journey | Expected success | Boundary or refusal |
| --- | --- | --- |
| Due by | Fund on two UTC days and recompute each whole-day term | Refuse a fill with less than one eligible day or after funding closes |
| Flexible lender | Fill a shorter term at the signed minimum rate | Refuse a lower rate, an excessive term or missing consent |
| Claim to vault | Opt in independently for each side, settle to the current eligible holder's vault after full repayment | Reject partial payoff, ownership change, revocation, duplicate or arbitrary destination |
| Reserve refill | Apply the smallest permitted transfer from free funds and verify reserve increase | Enforce cooldown, rolling budget, owner floor, expiry, recovery lock and competing vault commitments |

### Grouped alert details

In Alerts, verify that one borrowing reminder lists both loan numbers and their combined principal. Review opens only the earliest part. Follow the Portfolio link to manage the entire borrowing. Check 11 units at 4.90% plus 13 at 5.10% shows 5.01% weighted APR as in the route preview. An ungrouped loan must keep its own reminder.

### Assisted funding regression

- Compare complete costs before breaking ties by Auto-lend. Reject missing collateral, a guarded, immature, below-minimum or exhausted posted offer, a stale mixed order with a valid alternative, a repeated source, skipped fills and an APR above the cap. Check that a shorter pro-rata order competes with a slot on the fork. Pair one signed direct acceptance with one instant slot. Verify both loans from the same receipt, plus the order refresh. On the mixed receipt, group both loans in a separate transaction, check shared portfolio membership and My activity history and reject a second grouping. Two independent instant calls exceeded the Base Sepolia transaction ceiling on the historical fork. Revert the isolated branch before continuing the single-slot journey.
- On Portfolio check one estimate per verified borrowing. A zero wallet cannot prefill funds. A smaller wallet can only prepare a partial deposit with the residual shown. Verify the exact target deposit on the fork, then test the price drop independently of the manual funding step.
- Keep the individual repayment controls, the earliest reminder listing every part and the separate grouped repayment regression. An atomic purchase alone does not prove that loans share a borrowing.

- Reconcile recent openings against the public feed. Check both mixed parts before indexing and one row per ID afterwards. Refresh hints must fail closed on old, unverified or rate-limited receipts.
- Compare a cheaper split against a slightly more expensive single loan under each routing preference. Never exceed the APR cap. Verify the signed execution estimate separates rollup data charges and refuses routes over the gas limit.
- Check the optional grouping guide on the mixed receipt. Closing without grouping must leave both loans individually manageable. Check grouped collateral, shortfall and independent payment controls.
- Check automatic protection with missing keeper telemetry and a simulated price drop on Anvil. Verify collateral and reserve deltas. A network scan alone never proves a top-up.
- When an instant slot is refused for missing hourly prices, direct users to compatible alternatives. Other refusals must not advertise a checkpoint issue.

## Live market updates

After building, run `npm run test:recovery` for an offline browser report of script bytes, DOM timing and requests. Simulate a failed secondary network. Retry that network alone and check that successful networks stay visible. Duplicate polling must share pending reads and changing selection must cancel queued reads.


Run `npm run test:markets` and `npm run test:access`. Verify a Base Sepolia change requests a fresh snapshot and an unrelated or malformed frame does nothing. In a browser check refresh after hiding and reopening the tab and continued polling without push.

## Operator verification

On the primary run `node scripts/keeper-report.mjs primary` from apps/alpha06. On the stopped standby use `node scripts/keeper-report.mjs standby`. The standalone file can also run from the deployment directory. Compare source and built-from hashes between machines, update service result and time, timer status and expected service state. A reused build may predate its source. The role is the operator's expectation. Verify lease ownership separately before a coordinated failover. Never start a second sender to test readiness.

The report covers the last 2,000 service messages within 24 hours. Missing journal access or missing observations mean unknown. An execution report can include a no-op. Verify the transaction receipt and actual movement separately. Activity → Alerts → Test browser alert requires a notification click to confirm local delivery. External keeper delivery needs an opted-in test recipient and independent acknowledgement. A successful provider request alone cannot prove delivery.

For provisional activity verify that duplicate logs appear once, rolled-back logs disappear on the next snapshot and stale windows do not create offers. Confirm that shared changes never supply approval or settlement data. The claim journey checks manual recovery while automatic claims are unavailable. Test disabled, unknown and missing permission separately.

## Two wallets with no page reload

Open Orders sorted by newest in a borrower tab and Markets and Portfolio in independent lender tabs. Record the transaction receipt time, WebSocket invalidation and first visible order, opening, reduced principal and repayment. Compare the provisional update to the eventual indexed row. An unchanged refresh must preserve a verified order. A new fill must hide it until verified. Check recipient-only portfolio refresh, duplicate logs, a lagging wallet, and polling when push fails. Use isolated test wallets and verify settlement and allowances afterwards.

While the index still shows an active loan after repayment, replace the pending window. The affected history row shows Updating… during verification and Unverified on a failed or missing wallet result. Other rows retain their status.

## Private offers and contacts

Search by address and by nickname. Removing a contact shows the full wallet address. Keep contact cancels. A stale removal after a rename in a second tab must fail.


Run `npm run test:markets` for contacts and signed list boundaries, then `npm run test:release` for the private loan. On the isolated fork verify the vault shortfall deposit, mobile contact entry, invalid address, zero-transaction signature, wrong wallet, cancellation, acceptance, replay refusal and both positions. Check the public offer book receives no signed link payload.

On Base Sepolia, use dedicated test wallets. From Lend choose a private offer. Compare loan size, collateral, fee limits, recipient and acceptance expiry with the signature. Copy the link to the intended wallet and verify a different wallet cannot proceed. Check the settled balance and approvals after repayment. Check cancellation on a separate disposable offer only. Export a signed file, preview it in the other wallet and confirm its origin. Reject tampering, a duplicate version, duplicate addresses and more than 256 entries. Never include live signatures or links in test output.

Contract-wallet coverage uses a controlled ERC-1271 response. Require the correct magic value on Base Sepolia, reject a negative answer and surface wrong-network or unavailable verification separately. Never send wallet list contents to a verification service.

With two tabs on the same wallet, edit a contact while an offer signature is pending. Both the edit and the signed link must survive. A conflicting rename must prompt a recheck.

Refuse a protected Ready limit below principal for either side before approvals. Interrupt the wallet immediately after signing, retain the payload, then verify and cancel it after reconnection.

## Deployment and publication readiness

- Run the market suite for directory identity, domain isolation, renames, older versions, canonical address hashing, deployment changes and irreversible withdrawal rules. V1 backups retain the original signature until the owner signs an update.
- The private offer browser scenario signs and renames a list, cancels a private offer before signing its replacement and verifies both records. On the isolated fork, cancellation must leave no new position. Compare Ready funds and remaining amounts at the same block. If Ready cannot be read, never display zero as a substitute.
- With two test wallets verify signed file export, import, owner identity and reuse of an existing link. On a deployment change only earlier offer links should be removed. Unknown records and newer links in an older tab must survive. A wallet outage must never cause deletion.
- Scheduled listing and wider access remain unavailable. Before enabling, exercise the approved publication and withdrawal messages, a replay, a cancellation race and release-time checks. Never record status hashes, signatures, links or contact files in logs.

## Discovery, networks and NFT positions

Filter both assets, search by network and symbol, then star a pair. Verify network-specific recent links and the storage failure notice. Search for a missing pair and clear filters.


- Run test:markets and test:access for deployment selection, watch and order identity, filter boundaries, wrong-network holder data, counters, cache separation and language fallback.
- The welcome browser journey visits Home, changes direction and checks the rental and NFT collateral entry points. Confirm a negative token ID blocks review. Check translations and header sizing on a phone in both themes.
- On the isolated archive fork scripts/items.ts uses disposable signers for risk delays, ownership refusal, changed terms, posting, funding, returning a rental, paying an NFT-backed loan and claiming both sides. Confirm terminal state, withdrawal from the vault, wallet ownership and fork restoration. For a protected wallet, review the queued token number, wait for release, then verify ownership. Check that an expired listing remains cancellable and that any unusual APR needs separate confirmation.
- Live smoke checks use both test roles on Base Sepolia. Separately check the other testnet feeds, a rejected network switch, missing network data and isolated storage. A fork run cannot establish live keeper or notification delivery. Never use live prices to force test cases.
- Transfer an open NFT position and verify the new holder can still cancel after expiry. Compare recorded closing payments, held proceeds and surplus with the claim view. A failed read must block confirmation. Include a 78-digit token ID and reject overflow.
- Check the language cookie across subdomains, the delayed transition between holder roles, and the original rental buffer after a configuration change.
- Compare the estimated rental refund with the subsequent borrower claim on the fork, including the minimum charge for an immediate return.

## Market access

- Run test:access for tier transitions, stale terms, Strict mode expiry and variable cooldowns.
- The isolated fork raises and lowers a tier, refuses stale and duplicate changes, checks Strict mode through its delayed disable, and revokes NFT consent. The mobile browser opens Portfolio → Account protection → Market access, backs out without a transaction, then enables Strict mode and checks the receipt state before rollback.
- With a connected wallet verify network, account, enforcement and saved permissions. Failed reads must not present default choices. Refresh after a waiting period. Keep live permissions unchanged during smoke checks.

## Order discovery and both sides of NFT orders

- Offline tests check bounded network reads, the compact directory response, supported collection identity and refusal of unsupported listings.
- Browser checks open settings, change appearance, use the network filter and start a rate order. Exercise all four NFT entry points and check the approval gate.
- Fork scenarios post and take NFT collateral and rental orders with each side as maker. Verify repayment or return, claims and final ownership after withdrawal.
- On desktop and narrow mobile, check both wallet roles in both themes. Search networks, exclude the connected chain and verify order entry stays on a selected network even when that feed is unavailable. Compare an empty pair with a missing snapshot. Confirm collection and token id before signing. Use read-only live checks separately from disposable fork transactions.

## Independent token checks

Run npm run test:access for fee and impersonation flags, wrong network, wallet read failure, changed bytecode, provider outage, cached refusals and exact contract listing matches. The browser rehearsal injects a selling restriction during market discovery. The remaining fork journeys exercise configured tokens without external coverage. In both themes on phone and desktop, expand Token risks, verify both contract links, status and fallback, then check the access tier remains separate. A simulated report tests the UI and does not establish live provider coverage.

After a fresh testnet deployment, read the code and decimals of the three test tokens and the wrapped asset on each network and replace the recorded fingerprints in src/tokenChecks.ts. `npm test` fails while a current token has no fingerprint or a retired one still has one. A matching fingerprint identifies the test token. It is no contract audit and does not show that the services follow the new deployment. Two networks can have their test tokens at the same addresses, as Arbitrum Sepolia and BNB testnet do since wave 10: compare a pair across networks only between two whose tokens differ, and always read the network's number with the address.

A null counterfeit match must allow a completed report to clear a previous refusal. Missing critical sell checks remain unknown. During Auto-lend review, change an advisory inside the browsing cache window. Assert no transaction is sent and require a new review with the updated warning before proceeding.

### Shared wallet lists

Run `npm run test:markets` for the file marker, raw deflate links, 1, 3 and 256 entries, signed names, invalid input, stale and concurrent versions, local nicknames and independent reissue.

The private offer journey in `npm run test:release` imports a file, opens a newer link and checks the review on desktop and mobile in light and dark themes. It saves the revision, rejects replay, checks that a local nickname survives and signs two versions on the fork. These tests use disposable accounts and locally generated examples.

The market tests use an independent copy of the official version 1 wallet-list fixtures (#4833) at `tests/fixtures/sharedList.v1.json`. They verify each signed file and link against its digest and wallet hash, exercise each refusal through both readers and check the three revision decisions. Keep this version fixed. Add future versions separately using protocol-team test vectors.

### Testnet readiness

The dashboard, network readiness check, recent Anvil smoke test and fresh local deployment use the same seven Wave 9 selectors. Earlier readiness checks only inspected flags and token metadata. These can match even when the deployment cannot route a Wave 9 call. Run `node --experimental-strip-types --test tests/readinessView.test.ts` for a complete set, a missing route, an unreadable route and an ambiguous or missing ABI entry. Only a zero facet means missing. Unknown reads stay unknown and do not count as registered.

Each network is checked at one block. `npm run test:readiness` must exit nonzero for a missing or unknown selector. The dashboard keeps partial results and labels them. `npm run test:fresh` must show 7/7 before both disposable wallets exercise the local deployment. A recent fork also needs all seven routes. Registration alone cannot establish the deployed implementation, feature settings, keeper state, indexing or alert delivery. Keep the pinned historical regression separate.


Run `npm run test:readiness` with BASE_SEPOLIA_RPC_URL, ARB_SEPOLIA_RPC_URL and BNB_TESTNET_RPC_URL in the process environment. Missing endpoints use the chain's public RPC. Optional LENDER_ADDRESS and BORROWER_ADDRESS enable balance, terms and effective risk checks. This read-only check verifies the RPC chain, pause state, token identities, decimals, liquidity status and matching switches. A matching code hash does not establish token safety. Never put RPC credentials or test signing keys in Vite variables.

### Additional test markets

`scripts/testMarkets.mjs` describes the reproducible mock order matrix for networks 97 and 421614. The market tests check counts, distinct item IDs, sides and non-crossing rates. This is input data only. Running the tests never submits an order or uses a signing key. Live orders can expire, be taken, or change independently of this matrix.

The atomic browser journey opens the comparison on the pair page and checks both network-specific destinations. Comparison reads the public directory on demand. Opening a destination starts a separate draft.

### Recent multi-network browser checks

Build once with `npm run build`. Set the public test addresses in `LENDER_ADDRESS` and `BORROWER_ADDRESS`, and supply the selected network's archive endpoint as for readiness. No wallet keys are needed.

```sh
npm run test:recent -- --chain=421614 --visuals
npm run test:recent -- --chain=97 --visuals
```

Omit `--visuals` for a quick deployment and decimals check. The default remains Base Sepolia. The pinned transaction suite is Base Sepolia only. An unsupported network, wrong endpoint or mismatched block must fail. Each network caches read-only state separately. Recent tests reuse the selected finalized block for six hours and recheck its identity. Finality can lag the latest transaction. To deliberately refresh after finalization, use a fresh temporary directory for `ALPHA06_FORK_CACHE_DIR`. These settings never affect live wallet reads.

The browser wallet forwards only reads to local Anvil. If the selected block predates terms acceptance the test chooses Browse for now. It exercises both accounts at 375 and 1280 pixels in light and dark, including network comparison, market tabs, token orders, NFT collateral and rental forms, personal activity, alerts, Portfolio, Auto-lend, the Base-only private entry and Settings. It checks for page errors and horizontal overflow. The default directory uses deterministic orders for both networks, including an own-order exclusion. Set `ALPHA06_MARKET_FILE` to a saved public market response for the selected chain to inspect real order rows. This file and the fork are independent snapshots. Third-party requests and WebSockets are blocked. These checks do not verify a keeper send or an indexer refresh.

Optionally set `ALPHA06_SCREENSHOTS` to a private output directory outside the repository. Screenshots can contain balances and wallet addresses. Review navigation overlap and wrapping before release. Check live reinvestment coverage separately with `/keeper/steps`. A recent roll scan applies only to that network and deployment. Off and unverified must remain distinct, and a scan never guarantees a particular loan will reinvest.

On small screens the selected market network badge must remain visible above Compare. Both network destinations must retain their own name and arrow even with long APR text.

Check an immediate direct take in the block where terms were set. A refusal for fresh terms must identify the affected order even later in a route. Show the unlock time if the chain supplies it. A new preview is still required. The additional network samples use the observed 100 mUSDC Auto-lend minimum. Check the live minimum before submitting.

At the Auto-lend date limit, try a fifth distinct end date across pairs sharing one lending token. Review stays unavailable until choosing a compatible existing UTC date or explicitly selecting No end date. At the total slot limit neither option adds a rule. Missing limit reads leave contract simulation authoritative.

The pinned rehearsal now creates 16 rules through Auto-lend on a disposable snapshot. It checks the fifth closing date refusal across pairs, reuses one date successfully, checks the asset slot refusal with a third pair, rereads state after each refusal and restores the snapshot.

### Auto-lend price records

The rules journey rechecks the lending balance before editing a rule. Offline cases cover missing records on one or both assets, midnight UTC, unusable data and failed reads. On a live network, compare a waiting rule with the previous two complete UTC hours, then recheck after the hour changes. Only a passing protocol check clears the wait. Verify an actual keeper fill separately.

### Guide, language and reviews

Check all ten locales in Settings and market filters. Changing the language must retain the sort value. Check Arabic direction and English fallback for unknown labels.


Run `npm run test:portfolio` for link coverage, terminology, owner-specific returns and refusal freshness. Browser branches verify a draft survives guide use without a transaction, disabled consent and transfer destinations. The multi-network visual suite opens brief help, expands the guide, checks Escape and focus restoration, searches with and without results and visits Insights in both themes at phone and desktop widths. Check actual headings for clipping and ensure fees and warnings remain outside help.

For the live lifecycle use a dedicated testnet rule, record initial available funds and confirm an independent match. Verify partial repayment, held return, full repayment and roll from receipts. Without adding lender funds, request more than the available balance before the roll. Verify a second match. Compare My activity with the receipts and check the missing-token fallback when the opening event is outside the loaded pages. A fork cannot verify the live service.

Combined borrowing reviews identify every lender, amount, fixed APR and term. The atomic and mixed browser cases check those fields separately on both confirmed loans. Compare opening event signatures with the exported ABI. A missing companion event must leave the affected terms unavailable. Check the individual positions again after reload.

### Network navigation and funding window

Verify network labels at desktop and phone widths in both themes. Check Only, multi-selection, zero selections, persistence across Markets and Orders and network-specific destinations in Portfolio and Activity. Changing discovery scope must never request a wallet switch or reuse another deployment's order number.

The request journey injects an unavailable funding-window read. Each Recheck must advance the review, display a result or refusal, and fetch the actual fork value before confirmation. A bounded read retry must never repeat a signature or transaction.

### Two-sided order book

Run the order book tests with `npm run test:markets`. Direct totals start at the lowest lend APR and highest borrow APR. The first twelve levels from the centre stay visible when more levels are added. Check missing, equal and overlapping direct rates. Grouping, linked estimates and the user's orders must not change the exact direct gap.

The recent visual suite tests both side filters, gap help, excluded wallet orders, row expansion, APR selection and grouped ranges. With live data, verify each side separately. Selecting a single APR populates a new order. A range expands for exact selection. Neither action should request a wallet signature.

### Portfolio navigation and recent loans

Run `npm run test:release` for the wallet mismatch, order renewal, refinance lookup, reserve lookup, claims and vault journeys. With a wallet on a different chain, browsing must leave its network unchanged. The header opens network options and disconnect remains available. Signing still requires verification on the selected chain.

Run the recent fork visuals on 97 and 421614 in both themes. Check Positions, Orders, Vault, Auto-lend, History and Networks at 375 and 1280 pixels. Verify direct links, back navigation and preservation of the section when opening another network. Check Markets with one and several networks selected. Recent loans are ordered by opening time, each row links to its own network, and identical loan numbers on different networks stay distinct. Missing opening values show as unknown.

### Wallet network permissions

Run `npm run test:access` and `npm run build && npm run test:wallet-modes`. For both single-network and multichain providers, browsing and connecting must leave the active chain unchanged. From another network, a market must show an explicit switch action. Declining leaves the current chain unchanged. Retry must verify the selected network and account. Do not request another signing session or submit through an inactive network. The release suite also exercises atomic borrowing on the selected network using Anvil. Verify physical wallet prompts and mobile handoff separately.

### Account pages

Check Positions, Orders, Vault, Auto-lend, History, Networks and all three Activity tabs at 375 and 1280 pixels, in both themes with each role. Filter positions and orders down to zero, clear, and verify that actions still refer to the right loan or order. Unknown balances remain visible when zero balances are hidden. Check the selected asset before reviewing Auto-lend changes.

In Market activity check descending opening times and network-specific links. In My activity check independent pagination, receipt destinations, reserve-only searches, network mismatch rejection and refresh failures. The selected wallet network must stay unchanged throughout filtering. Check current actions separately from indexed deadlines. The visual suite exercises the network picker independently of the Markets preference. Run the release suite for fork-backed transactions and wallet switching.

### Vault activity and contextual help

From the guide, search for pay back, open a glossary definition and its matching article, follow a related link and return to results. Check an unknown search and direct links.


For each test network, check Portfolio → Vault and My activity at 375 and 1280 pixels. A confirmed addition updates the available balance and shows one “Vault funded” receipt in this tab. Filter out the network and restore it. Once indexed, the same hash must appear once, including after reload. Only Base Sepolia accepts an explicit index refresh hint. Record the receipt and index timestamps separately. Use the local fork for repeat runs.

In Settings check all three appearance choices and change language in both directions. Open the Explore markets info icon. The brief keeps the page readable, “How it works” opens the matching guide article, and Escape returns focus.

### Context help, vault totals and account notices

At desktop and mobile widths in both themes, open info buttons on a page, in a card and inside a withdrawal draft. Check the definition, How it works, topic link, Escape, restored focus and unchanged inputs. Help must never sign. Vault total equals the requested-withdrawal amount available plus unavailable funds, excluding wallet holdings. Keep the estimated claims separate even if the amounts match. Verify missing amounts stay unavailable.

Test the signed-in network with a recovery-address change, a stale or wrong-network response and an empty sample. The history and 24-hour dot are independent from the open action count. Open Coverage and privacy in Settings and the bell. Check the local guide and the unavailable state. No other application, signature or message is required. Read-only fixtures exercise presentation. Check live indexing separately.

### Notification preferences and position reviews

- Run `npm run test:channels` for an isolated enabled build at desktop and phone widths. A disposable signer and intercepted service routes cover access refusal, browser permission, link, check, test, phrase with its marker and removal. Verify a due-only update omits all other fields, invalid health levels block review, a superseded save preserves edits, and a signed default outflow choice sends null. When outflow sending is off, a successful save must say “saved, not sending yet”. Use ALPHA06_CHANNEL_SHOTS with an existing directory to capture the preference editor and review. No live subscriptions or messages are created. Use the standard visual suite for the disabled build on both themes.
- Leave VITE_ALERT_PREFERENCES unset until #4891 is deployed. Verify browser preflight and service responses from the Alpha06 testnet origin for each preference path. Only then build with VITE_ALERT_PREFERENCES=true and VITE_AGENT_ORIGIN=https://agent.vaipakam.com. Verify a private test chat separately. Browser settings are device-local. Turning off the build flag does not revoke service subscriptions.
- Run `npm run test:markets` for target rounding and missing bounds and `npm run test:portfolio` for effective grace boundaries and notification scope. In Set rate check both sides, change either amount and verify the previous block quote disappears. Check Manage on each side against the effective clock and held payments. See [Position management](docs/PositionManagement.md).

### Manage a position

Run `npm run test:portfolio` for holder input, listing windows and exact deadline boundaries. On a pinned Base Sepolia fork the browser suite opens two direct loans, checks lender access, requires explicit listing consent, verifies the resulting listing on chain, and checks a separate sale transfers the position to the buyer while the loan stays active. Separate snapshots visit grace and the first second after grace, submit default settlement and check the loan state. Advance only the local fork. Set ALPHA06_SCREENSHOTS to an existing private directory to capture both roles at 375 and 1280 pixels. Keep early sale, advance and fallback outcomes separate from an eligibility read.

Within isolated Anvil snapshots the suite also exercises listing cancellation after a block change, extension consent from both sides, post-grace collateral, and the fallback wait, retry, claim and in-kind outcomes. It checks restored balances and ownership, rejected actions and final loan states. The fallback fixture replaces only the local mock adapter with a reverting stub. The advance fixture uses the fork administrator to turn on advances and set a smaller slot minimum for a 100 mUSDC position, checks the advance, partial repayment and capped payoff against the seller’s vault, then restores the snapshot. These fixtures do not establish live availability.

### Buyers, standing sales and NFT positions

Run `npm run test:portfolio` for source count, duplicate sources, timing limits and expiry boundaries. Run `npm run test:release` for these isolated Base Sepolia fork journeys.

- Fund two buy offers from distinct wallets. Discover and select both, verify the first buyer holds the whole loan and the other order remains. Cancel the first before submission in a separate snapshot and check the second buyer receives the position without weakening the minimum.
- Verify permission starts off, requires consent and rejects a borrower. Check immediate permission, scheduled replacement, expiry and clearing. On a funded buying slot, verify refusal before consent, execution for exactly 98.5% after consent, transfer of the position, and that the new holder has no active instruction. No service is assumed to execute a permission.
- Check both roles in NFT collateral and rental dialogs at desktop and mobile widths in both themes. Verify early return, approval, payoff, both claims and withdrawal. Advance only the isolated clock to check daily rent, repeated deduction refusal, post-grace repayment refusal and both types of default. Screenshots use ALPHA06_SCREENSHOTS.

### Wave 9 compatibility (#4933)

Run these commands from Alpha06 with the repository's pinned package manager and the same Foundry release as the protocol fixture (1.8.6). Install the workspace with the frozen lockfile first.

- `node scripts/contractAudit.mjs 58e372f92` inventories protocol names in source and scripts and compares input signatures, outputs, tuple field names, indexed event fields and mutability. Supply the prior release revision when comparing a new release. This is a literal scan. Review dynamically assembled names and typed messages separately.
- `npm run test:wave9` retains the CI command name and compares the Wave 10 call and event examples against the shared ABI and signing builders.
- `npm run test:fresh` builds a disposable chain from source, publishes the known terms hash locally, enables local lending switches and connects two disposable wallets. The browser uses a temporary build with a local deployment alias. It checks lending and borrowing reviews, liquidation disclosures and order receipts at desktop and phone widths in both themes, including instant borrowing after two local hourly checkpoints. The transaction checks cover acceptance, both positions, a reserve, private cancellation and fill, lending balance funding, instant borrowing, source references and resulting slot exposure. Screenshots go to ALPHA06_CAPTURE_DIR (default /tmp). Use a TMPDIR outside any Git or Foundry project. The fixture uses mWETH since its WETH runtime differs from the pinned public deployment.
- After switching the disposable Anvil chain from 31337 to 84532, use local dispatch for each fixture account. Verify the sender and active chain before submitting a transaction, refuse a mismatched request chain and retain wallet signatures for typed data.
- `npm test` and `npm run build` cover the broader suite and both TypeScript projects. The older fixed-block fork remains historical. Its deployed contracts cannot consume Wave 9 messages. Re-pin the fork and re-run release checks after fresh deployment.

The new chain starts without indexed records. Public market responses and wallet feeds require the correct network and Diamond with no pending reset. Test reset, stale deployment, duplicated chain, and missing health data. Direct offers with unresolved or changing due-by terms and basket collateral stay outside single-asset execution. A stale or missing liquidation bound stops borrowing. Health equal to one is outside the below-one liquidation condition.

Wave 9 signs NO_RENEWAL for every addition to a lending balance. Check that no ceiling, interest or end date control appears and Reinvest remains specific to each rule. Verify omission counts per network and wallet for dated orders, unknown dates and multiple collateral assets. Expired requests can only start a replacement draft when the term is verified as fixed.

Do not publish until the final event definitions, fresh addresses, token identities, indexer, alerts and keeper have been verified per testnet. Local execution cannot establish live service readiness.

### Opening LTV and loan health

- Run `npm run test:markets` for price scales, directional rounding, the conditional order minimum, unavailable bounds, over-cap inputs including fractions of one basis point, price scenarios and partial-payment limits.
- Run `npm run test:fresh` with the Wave 9 contracts. Check both wallets at 1366 and 390 pixels in light and dark themes. The opening cap must appear before an amount is entered. Switch the fixed amount and edit LTV or health using the keyboard. An over-cap entry stays visible. Returning the slider to the cap must edit only the unfixed field. Check the price scenarios, per-fill health and the actual transaction confirmations. In Portfolio, set targets for extra collateral and a partial payment, review the payment and confirm it on the disposable chain.
- For network checks, browse without a wallet and with a wallet on a different chain. Missing prices must leave manual entry available without an estimate. Compare the block and thresholds with the selected deployment. In Auto-lend only the rule limit changes. In refinancing the principal and collateral remain fixed.

### Managing one loan

- Run `npm run test:portfolio` for stage boundaries, partial charges including a late fee, unknown and exceeded release limits, search and contextual help.
- Run `npm run test:fresh` for lender and borrower dialogs on the disposable deployment. Each scenario starts at its own snapshot. Check both themes at 390 and 1366 pixels. Verify the listing quote, open and close help, return from review, confirm the rate survives while consent clears, and submit a listing. Check the partial debit and confirm repayment. Reject an oversized collateral release and submit an eligible release. Move only the local clock to grace and beyond, check both roles and ensure ordinary repayment closes.
- Provider discovery depends on funded slots and the advance switch. Verify missing pages are reported as incomplete, changed amounts invalidate results, and each source gets a fresh review. See docs/LoanManagementPreviews.md for limits on available data.
- Sale regression: open manual entry once, verify the number field is visible, refuse an invalid number without a transaction, then complete a discovered sale.
- Before reverting each release snapshot, verify pledged collateral fell by 0.001 mWETH, free collateral in the borrower vault rose by that amount and principal stayed unchanged.

### Loan actions and settlement

- Run the portfolio tests for the full payoff boundary, missing or invalid totals, first refusal, stale permissions, unavailable funding and excessive fee.
- Run the fresh deployment suite using the local lender, borrower and independent buyer. Verify payment and renewal shortcuts, keyboard focus, light and dark modes, invalid manual buyer input and a wallet rejection with no transaction. Returning to the listing must retain editable amounts and clear consent.
- Verify the two completed price records before testing a funded sale. Check transfer of holder rights and the seller vault credit. Check the advance switch off, then on with slot consent on the disposable chain. Verify the listing restriction and partial and capped payoff. Verify renewal changes the due time and preserves principal.
- Move only the isolated chain to grace and beyond. Disable the local test adapter inside a snapshot. Check borrower refusal, in-kind completion, direct claim and retry, including the lender vault credit. Restore snapshots and keep subsequent block numbers above the recorded receipt height. External indexing, keeper operation and production notification delivery are outside this suite.
- Check scheduled interest refusal even for fully paid periods, catalogue selectors for renewal, collateral-denominated and principal-denominated claims, unknown claims and empty claims.

### Separate withdrawals after a claim

- Run the portfolio tests and check both claim modes encode only the selected claim calls. A collateral addition remains an explicit atomic choice.
- On fresh Anvil, verify borrower collateral release estimates in the review, including an unavailable reading in the calculation tests. In both themes at 390 and 1366 pixels, confirm a lender claim, review the credited amount and reject the wallet withdrawal. Check the retired position, vault credit, unchanged wallet and single submitted transaction.
- With a protected vault, verify a refused withdrawal leaves the claim intact. With the restriction removed on the isolated fixture, verify the withdrawal has a different transaction hash and moves the credited amount once.
- For long decimal credits, verify that the withdrawal label and amount fit inside the button on both the single and batch claim screens.

### Combined Wave 9 rehearsal

Run npm run test:fresh with ALPHA06_CAPTURE_DIR set to an empty directory. Require 52 completed cases across both themes at 390 and 1366 pixels. The lender also reviews a separate withdrawal after claiming. Both roles must cover grace and post-grace. Each case counts only after restoring the local snapshot. A missing role or a repeated run fails the check. Use temporary local accounts only.

### Disposable Anvil state

Run `npm run test:anvil-state` for independent node directories, a failed fixture, a missing launcher and a replaced directory. Run `npm run test:fresh` and then `npm run test:services` serially from Alpha06. These package commands put a POSIX launcher on the child process path. Each node receives its own `--cache-path` under a private run directory in the system temporary folder. Use an isolated temporary folder outside any Git checkout and set `ALPHA06_CAPTURE_DIR` outside the disposable state. A successful suite waits for node shutdown and prints `Removed disposable Anvil state`. The runner prints its private state path before launching the suite. A failed or interrupted suite retains that directory. The interruption test sends SIGTERM only to a disposable child and verifies that the printed directory still exists. Inspect retained directories only after their nodes stop.

The cleanup covers only that run. Shared fork reads, pre-existing archives, the keeper fixture, other nodes and screenshot reports stay separate. The pinned fork suite already has a private home. Direct invocation of a shared harness outside the package scripts does not use the launcher.

### Deployment dashboard

Run npm run --silent dashboard > /tmp/alpha06.html. Each network uses a separate block for contract reads. Verify the address and block time, seven selectors, feature switches, previous two hourly records, index agreement and recent network scans. Missing evidence is Unknown. The dashboard cannot determine contract version from selectors or replace a test transaction and manual notification check.

### Interrupted transactions

Activity → My activity → Submitted in this tab. Reload after submission. Check the original receipt on the matching wallet and chain. A rejection before submission saves nothing. Missing, mismatched or replaced receipts must stay unverified. Clearing this tab's list must not affect the wallet or remove existing duplicate-submission guards. No automatic signing or retry.

### Receipt consistency

Confirm two transactions in the same block. The balance view and first Activity page must refresh again even with the same leading block. Rechecking a confirmed platform receipt after reload must update local views without duplicating the indexed row. Other networks and older paginated results stay separate.

### Initial page cost

After npm run build, run npm run test:panels. Check that the market, order creator and alert settings modules have separate chunks. Load Home with a clean cache, then visit Markets and open Settings. The header stays usable while the route loads.

### Keyboard and reduced motion

Run npm run test:keyboard after building. Check the skip button with Tab and Enter, the home help focus ring clear of the first card after Escape, Settings with Escape and focus return, the dialog close target, and guide width in both themes and viewport sizes.

### Conditional translations

Check all vault authorization and extension refusals in English and nine translations. No translation changes the selector, the input to a review, or a transaction. Wallet-supplied strings without an exact catalogue match stay unchanged. Check receipt status and amounts in right-to-left mode.

### Funding by term

Run npm run test:markets and npm run test:date-sources after building. Check the seven-day comparison at 390 and 1366 pixels, light and dark. Verify that Choose date opens the UTC calendar even without orders. Select a day and reopen it with Edit date. Verify that Escape returns focus without clearing the amount and that the help topic opens without a wallet. The same order must count once per term. Own, expired and cross-network rows are excluded. A stale or mismatched read cannot certify a lender's permission. A direct take still uses the posted term. Posted amounts can change before a fill.

### Release evidence

Run npm run rehearse in a clean Alpha06 checkout after installing the locked workspace dependencies and Foundry. Use ALPHA06_REPORT_DIR outside the checkout for persistent evidence. Open index.html in the new folder. The default rehearsal uses local accounts, mocked services and Anvil. ALPHA06_NETWORK_REPORT=1 adds an optional read-only testnet snapshot. A passing local report cannot authorise deployment. Missing checkpoints, a changed checkout or a failed command prevent a passing report.

### Missing liquidation threshold

A zero or missing threshold for pledged ERC-20 collateral stops review before signing, even if the discount is zero. Recheck the bounds during construction. A positive threshold with zero discount remains valid. NFT collateral and rental exceptions are unchanged.

### Private offer language

Run `npm run test:advanced-languages` for the private editor, expiry picker and empty-amount validation across languages, sizes and themes. The provider rejects wallet calls. The dictionary test distinguishes removing a browser copy from cancelling an offer.

### Due by orders

Run npm run test:markets for deadline validation, remaining whole days on an unchanged snapshot, expiry and unknown data. Portfolio uses one ownership block for open and expired requests. A dated or unverified request cannot seed a replacement.

In a fresh Anvil deployment, post a Due by request through the browser. Confirm the cutoff, exact approved amount and positive liquidation line. At the last permitted second before expiry a fill still needs a whole day. An expiry inside the waiting period blocks review. Funding today only shortens the cutoff while retaining the same deadline. Existing fixed orders retain their original day count.

### Public Due by orders

Run npm test for datedOrder and openings. Check rollover, missing dates, expiry equality, unsupported roles, offer age, and receipt association against exported event definitions. Run npm run test:date-sources for the read-only calendar comparison.

Run npm run test:fresh with a new ALPHA06_CAPTURE_DIR. In freshBorrow inspect the UTC deadline, last funding time and estimated maturity before posting. In the separate cross-day scenario, post a four-day request, read it back from the borrower's vault inventory, advance Anvil and refuse the stale four-day review. In freshDated the lender must see three days in Orders, review, sign and confirm a loan with the actual scheduled maturity from the same receipt. Capture the book, review and receipt at 390 and 1366 in both themes. Revert each browser snapshot, cross another term boundary inside the lender signature prompt and verify only the token approval was sent. Then expire the original request and verify cancellation from the borrower's inventory. This tests local contracts with controlled feed data. Verify public indexing and live deployment support separately.

The dated order tests resolve maxOfferDurationDays by name from the exported ConfigFacet ABI. An appended limit must leave the date check unchanged. Missing names, incomplete responses and incorrectly typed values must leave the limit unavailable and stop review before signing.
### Auto-lend rule language
Run `npm test` and `npm run test:advanced-languages`. In the rule fixture, missing opening limits and the unavailable minimum must remain separate, and review must stay disabled. Open the date picker and verify UTC, month navigation, and seven weekday headings. Set `LOCALE_OUTPUT` for screenshots in all display languages.

### Language review

After the production build, run `npm run test:languages` with Chromium available. Set `CHROMIUM_PATH` for a system installation and `LOCALE_OUTPUT` to save screenshots and visible text outside the repository. Each of the ten locales runs at 375 and 1280 pixels in both light and dark modes. The public and wallet passes use an empty market snapshot and an offline wallet that cannot sign. This checks navigation, failure states and visible controls, without verifying live balances or transaction text. Check the screenshots for correct lending and borrowing roles, the distinction between renting and renting out, wrapped controls, and Arabic reading direction. Detailed transaction content and guide articles remain in English.

For wallet views, check unavailable actions, pending and failed network reads, and the alert preferences loading message. The selected language should distinguish an unavailable response from a pending check. Wallet addresses and signed content stay unchanged.

### Reserve and renewal conditions
Run `npm test` and `npm run test:advanced-languages`. Verify the distinct reserve shortfall, invalid lead time, protocol switch and fee-limit states. Verify renewal caps use UTC and an unrepresentable offer deadline shows a dash. Check both themes and sizes with `LOCALE_OUTPUT`. The local fixture must start with automatic payments off and refuse a lead over 86,400 seconds.

### Transaction language

Run `npm run test:transaction-languages` with Chromium installed. Set `CHROMIUM_PATH` to select a local executable and `LOCALE_OUTPUT` to save the review screenshots. The offline fixture renders the order review with a deterministic preparation result, checks the source amount, numeric rows, overflow and initial consent, and checks that acceptance enables the button. It never submits. Cover both sides in every language at 375 and 1280 pixels in light and dark mode. Check that each movement explanation has translations and unknown messages pass through unchanged. The screenshots cover standard order reviews only. Keep signed content and wallet errors verbatim.

Test each language at 375 and 1280 in both themes for fixed-term reviews, borrower Due by requests and lender fills. Compare all four UTC timestamp rows, token amounts, the initially unchecked consent and the enabled state after agreement. A translated review leaves the signed terms unchanged.
### Lender permissions and fallback
Run `npm test` and `npm run test:advanced-languages`. In the instruction fixture a delay past maturity must be refused. Consent starts off and changing the price clears it. Check the current 50% amount and the separate lender, borrower and protocol shares in the settlement fixture. Use `LOCALE_OUTPUT` for screenshots.

### Advanced transaction language

Run `npm run test:advanced-languages` in Alpha06 with Chromium available. Use `CHROMIUM_PATH` for a local executable and `LOCALE_OUTPUT` for screenshots. Local in-memory fixtures exercise lender and borrower limits, partial fills, scheduled funding, refinancing, separate and atomic opening, mixed routing, private offers from either side, withdrawal queues and releases, and adding or reclaiming lending funds. All ten languages run in light and dark themes at 375 and 1280 pixels. Check that unsupported external calls stay blocked, an unusual rate still requires a second acknowledgement, figures match English and every screen fits horizontally. The test stops before submission. Continue running the fork suite for execution checks.

Review translations of a whole-collection permission separately from a single NFT permission. When changing reserve instructions verify the trigger and target, source and destination, automatic spending, and the effect of a release. Compare partial payments and spending limits against their actual reviewed token amounts. Tests must fail for missing values or omitted placeholders.

Check that collateral release shows the vault destination and lower health separately from releasing a reserve. The reserve review must retain its separate signature notice. Mixed lender reviews show the opening health of each loan and keep the per-loan amounts intact. A claim with later withdrawal preserves the confirmed claim if withdrawal is refused.

## Local services and release verification

Use the full workspace install, Node 24, Foundry and an isolated temporary directory outside any Git checkout. Run fixture deployments serially in a checkout. The browser rehearsal uses loopback port 8548 so an interactive sandbox on 8547 can stay open. The keeper harness uses 8645 and 8646 by default.

1. Run `npm run rehearse` for the browser, transaction and offline checks. This deploys the current sources locally. It needs no provider or testnet wallet. Browser fixtures can simulate services.
2. Run `npm run test:services` for a local periodic-interest loan. The real indexer processes Anvil events into a temporary database. Alpha06 decodes the opening receipt. The agent reads the same database with two local subscriptions and a simulated Telegram endpoint. Expect no early reminder, one message per party within the reminder window, and no repeat on a second scan. The keeper must wait through the payment grace period, settle once and advance the indexed checkpoint. The loan must still be in term. This exercises individual service passes, with local clocks and storage, without Cloudflare scheduling or external delivery.
3. Run `npm run rehearse:services` from a clean commit for both stages and the combined HTML and JSON report. Leave KEEPER_E2E_REUSE_FIXTURE unset. Keep the harness state directory private and out of reports.
4. Run `npm run --silent dashboard > /tmp/alpha06-networks.html` separately for live read-only checks. These reads use network quota. Unknown results or missing deployment routes leave the affected journeys unverified. After deployment confirmation and authorization, record each network's transaction and indexed block, keeper action and receipt, service acceptance and independent notification receipt separately. Local results alone cannot certify a deployment.

### Network read failures

#### Read-only recovery
Run `npm run test:markets` and `npm run test:date-sources`. Disconnect the public endpoint. Check a complete testnet proxy snapshot from chain check to amount bounds at one block. A wrong chain, unavailable protocol value or denied wallet read must not switch signing providers. The first wallet activity page retries a temporary failure once after a fresh ingest check. Cancel during the wait, and verify replay, cursor pages and rate limits do not automatically retry.

Use `npm run test:recovery` after building. Capture a single unavailable network with `RECOVERY_OUTPUT` set. On mobile and desktop its retry belongs in the same row below the market controls. Other networks keep their results and receive no extra requests. The offline welcome journey also exercises the current network's separate refresh path. A failed refresh with an older snapshot must keep the freshness notice.

For My activity, the same test refreshes an empty Base Sepolia history into a Terms receipt. At 320, 390 and 1366 pixels in both themes, the help button stays beside Wallet activity and the controls align with the receipt icon. Open reinvestment history by keyboard, filter to an empty reserve history and clear the filter to recover the receipt. These are simulated index responses.

### Display controls and position explanations
Run `npm test` for the control dictionary across all display languages. After `npm run build`, run `npm run test:keyboard` with `ALPHA06_CAPTURE_DIR` set to a temporary folder. Verify the home status inset, open market sort picker in supporting browsers, Escape without selection changes and stable sort values through language changes. For a borrowing position check both themes at phone and desktop widths. Expand collateral release and verify that help stays beside the explanation, the exact token limit wraps, and the payment source and review control remain reachable.

### Instant borrowing and permission details
Run `npm run test:advanced-languages` to check instant borrowing and the disabled instant lending setting at both widths and in both themes. The fixture substitutes local permission and availability reads. Verify the 3600-second delay and 10 mUSDC exposure limit without enabling anything.

### Refinancing and conversion in every language
Run `npm run test:advanced-languages` with an optional `LOCALE_OUTPUT` directory. The read-only fixtures show conversion during a wait, a missing quote, the vault asset menu, new term limits and a request with insufficient wallet funds. Check the rate, UTC deadlines, request number and amounts in both themes at both widths. The review button must remain disabled when funds fall short. The advanced text tests verify that liquidation bounds and the closed discount route remain distinct.

### Compound field focus and scrollbars
Run the keyboard suite on the production build with both color schemes. A focused market search input has one outline across the field and wrapper combined. Check the same behavior in the collateral release amount. Tab to any adjacent button and check its own indicator. Open the sort picker and dismiss with Escape. Scroll the settings and position dialogs. Forced colors keep the system scrollbar and a visible focus indicator.

### Fixed-rate market discovery

Run `npm run test:markets`, `npm run build` and `npm run test:date-sources`. Set `ALPHA06_CAPTURE_DIR` for screenshots. The clock-controlled market uses an indexed fixture on both sides at 390 and 1366 pixels in light and dark. Compare the time-based postings at 6, 7 and 10 days. Verify the ticket and the book agree, unknown Auto-lend is separate, full-term consent stays unchecked, and changes preserve draft fields and keyboard focus. Check Due date with and without Funding today only, direct search and one-time lending. At midnight a dated request moves while a fixed request retains its duration. Test range and full-size counts separately, including missing minima, APR boundaries, self orders, duplicates and unrelated networks.

In the fresh local Anvil run, the comparison uses a controlled feed with a locally created offer. Verify neither role requests a wallet write during comparison and that the date field receives focus on return. Actual post, accept and confirmation checks remain separate from discovery. These local checks say nothing about live service readiness.

For a single posted term check the adjacent day on either side, within 1–365 days. The fresh borrower fixture serves a separate simulated 25-token three-day Auto-lend estimate alongside a confirmed 100-token offer. The two-day query deliberately returns the three-day estimate. Verify it is refused and the time-based offer is still shown, then restore the original term without wallet writes.

### Market timing and help

- The guide tests cover the separate due date and funding cutoff, topic links, translated search, and the English fallback. Borrower and lender comparisons use separate explanations. The order list filters exact durations, while Find matches uses a minimum or maximum.
- Run `ALPHA06_ALL_LANGUAGES=1 ALPHA06_CAPTURE_DIR=/tmp/market-help npm run test:date-sources` after creating the capture directory and building. The controlled index covers English and nine translations in light and dark at 390 and 1366 pixels. Check focus return, the nested calendar, consecutive timing changes, stable guide links, right-to-left text, unknown estimates and UTC rollover. The default run covers English and Arabic.
- Fresh Anvil checks the lender and borrower help before review and asserts that reading the guide preserves the amount and date without requesting wallet writes. The controlled index and local deployment cannot confirm live availability.

### Localized cutoff and partial fills

Run `npm run build` and `ALPHA06_ALL_LANGUAGES=1 npm run test:date-sources` with Chromium. Set `ALPHA06_CAPTURE_DIR` to keep screenshots. The market fixture uses a fixed UTC clock. Test touch at 390 px in Asia/Kolkata and mouse at 1366 px in UTC, each with both themes. Select a due date. Verify funding ends one day earlier at 23:59:59 UTC. Toggle Funding today only and check the next UTC midnight in both time zones. Verify the form preserves the amount across help and cutoff changes, and unknown partial fills have no premature full-fill description. Check the Orders term menu opens on supporting Chromium versions and keeps the selected filter. These cases use intercepted reads and simulated input, separate from on-chain tests.

`npm test` covers inclusive and exclusive timing boundaries, unit formatting and the distinct localized explanations for full fills, partial fills and invalid minimums. The fresh Anvil rehearsal exercises the form with a connected lender and borrower. It cannot establish current testnet availability.

### Loan to value and health in the chosen language

After building, run `ALPHA06_ALL_LANGUAGES=1 npm run test:date-sources`. In the risk panel an unavailable read shows Retry. The test then serves a synthetic snapshot at block 291 through the configured contract interfaces. A loan of 15 against 0.01 collateral at 2,000 exceeds the 70% opening cap. Changing collateral to 0.015 puts it below the cap. Check local labels, the two slider names, price scenarios, and guide without changing either draft amount. No external RPC is used. In `npm test`, the discovery and guide cases keep pending, unknown, refused, at-cap and above-cap labels distinct and the LTV topic searchable. The fresh Anvil rehearsal separately exercises the adjustments for both roles with current contracts.

The long Tamil LTV retry label must fit the ticket at 390 px before opening help. A wider layout can shift the touch target for the guide button below the visible viewport. Assert the ticket and document widths before opening the brief, then activate the actual guide button without forcing it.

For the price scenarios, verify that the translated headings fit, each price change has a row header and the 30% price decline shows LTV 71.42% and health 1.12 for the synthetic quote. Keep the two draft metrics separate from the three opening limits. Verify the same structure against a real local deployment in the browser rehearsal.

The all-language run additionally resizes the Tamil borrowing form to 320 × 640 and 360 × 740. Date shortcuts must wrap within the form. Both help actions must remain visible and at least 44 px high. Verify dismissal by touch before returning to the standard viewport and continuing with the same draft.

### Localized guide and contextual help

After a build, run `npm run test:guide`. Set `ALPHA06_ALL_LANGUAGES=1` for all ten languages and `ALPHA06_CAPTURE_DIR` for viewport screenshots. The suite uses local production assets and synthetic empty market data. It checks 65 topics per language, including the eight shared market explanations. Search by a translated title or glossary definition and by an English alias. A missing topic must leave search available. An unmatched query must have no results. Opening help by keyboard, following the explanation and closing it must return focus to the initiating icon.

At 390 and 1366 pixels in each theme, check the glossary definitions below their terms, right-to-left navigation, wrapping of long titles, the end of the Telegram article and access to related topics. A language chunk failure keeps the English source article labelled as English. This exercise never requests a signature.

Run `npm run test:channels` to compare the Telegram instructions with intercepted requests. Retry service check only reads availability and must leave the signing log empty. Check status signs the private chat status request. No live messages are sent.

### Direct matches and combined routes

Run `npm run test:markets` and, after a build, `npm run test:match-screens`. The browser fixture covers both roles, three routing preferences, an unmatched amount with a smaller offer, unavailable alternatives and clearing the search. Set `ALPHA06_ALL_LANGUAGES=1` and `ALPHA06_CAPTURE_DIR` to check all languages and capture desktop and touch screenshots in each theme. A reason counts only the first difference for each order on the other side of the pair. A smaller order can still be part of a complete combination. Missing market data or fees must not be described as an empty market or a zero cost. The separate on-chain scenarios cover review and execution.

The borrowing help shares the visible comparison labels, preference explanations and three-loan search cap with the match screen. Search each preference in the guide. In the market, open the linked explanation while there are zero individual results. Check that the smaller offer is explained, and Escape returns focus without clearing the requested amount.

### Zoom and large text

After building, run `npm run test:reflow`. Chromium checks a 1280 × 1024 window's equivalent CSS viewports at 200% and 400% zoom and separately doubles computed text sizes on desktop and touch mobile. This tests layout, not OS magnification. The guide, glossary, order differences, nearby dates and timing help must fit the requested width even when Chromium expands the layout viewport. Verify help actions are reachable, Escape restores focus and a scrollable explanation can exceed its container vertically. Both themes run in English, Tamil and Arabic. Set `ALPHA06_ALL_LANGUAGES=1` for all ten and `ALPHA06_CAPTURE_DIR` for screenshots. The market book is a local fixture.

## NFT rental market and settlement

- `npm run test:markets` checks bounded token IDs, positive whole quantities, fixed terms, exact daily arithmetic, unsupported ranges, previous deductions, late charges and the interface ID used by the vault.
- After `npm run build`, run `npm run test:rental-screens`. The offline market checks cover both sides, exact search, empty results, daily and full-term prices on both opposite orders without APR, multi-unit pricing, a 366-day refusal, help preserving the draft and immutable orders. Chromium runs at 1366 and 390 pixels in light and dark across all ten display languages. A 320-pixel Tamil case also checks that filters wrap and a 78-digit token ID remains visible.
- `npm run test:rentals` deploys the current contracts to an isolated local Anvil. It uses disposable wallets for owner listings and renter requests, checks both acceptances, collection user, daily debit, early return, default after grace, separate claims and final NFT ownership. The market feed for browser acceptance is a fixture. Contract reads, approvals, signatures and receipts use Anvil. The run asserts both holder views, action contrast and role restrictions. A snapshot isolates each browser case. Run local deployments serially.
- Set `ALPHA06_CAPTURE_DIR` to an existing directory for PNG evidence. The tests do not establish live keeper, notification or indexer operation.

## NFT loan market and settlement

- Run `npm run test:markets` for single-fill orders, invalid and zero APR, dated and ranged refusals, exact integer interest and ERC-1155 quantities.
- After building, run `npm run test:collateral-screens` and `npm run test:rental-screens`. Verify side filters, token search, locked quantities, both opposite orders and inline help preserving input. Compare ten languages at 1366 and 390 pixels in both themes. At 320 pixels check Tamil labels and the full 78-digit token ID. The loan summary shows no estimate for 366 days or invalid APR. The rental summary still uses daily rent.
- Run `npm run test:collateral` on a fresh local Anvil. Disposable wallets create and accept both order directions. Refuse an incorrect holder, excess units and changed terms. Inspect interest, permission and payment separately. During grace check combined charges. After grace verify refusal of repayment, default and a lender claim to the vault. Check that the borrower sees no claim action for an empty default payout and the lender can still claim an NFT at zero cash. On a separate branch of the chain, repay, claim both sides and verify ERC-721 ownership and all four ERC-1155 units after withdrawal.
- The role and screen matrix checks both themes and widths under separate snapshots. Set `ALPHA06_CAPTURE_DIR` to an existing directory for PNGs. Local runs use a fixture market feed. They do not establish public indexing or automation. Run Anvil deployments serially.

### NFT quantity compatibility and Portfolio

- Run `npm run test:markets`. Check ERC-721 stored quantities of zero, one, two and the largest uint256. Refuse malformed or missing fields, overflow and ERC-1155 zero. Single-token rows trigger no detail read. Duplicate loan IDs share a read. A missing, failed, mismatched or invalid result leaves only the affected quantities unavailable.
- Run `npm run test:collateral-screens` after building. The two ERC-721 book rows show one NFT with different stored quantities. The ERC-1155 row shows four units. Verify both themes and sizes in all languages.
- In `npm run test:collateral`, use a separate fixture maker for noncanonical orders. Confirm that normal Alpha06 parameters still use one. Refuse a stale value of one, then accept the exact stored zero or two with the other wallet. Check the explanation before signing, the loan value, claims and the eventual single-token withdrawal. At each terminal state compare both sides with getClaimPendingBatch at the review block, including a lender NFT claim and no borrower payout after default.
- In both `npm run test:collateral` and `npm run test:rentals`, check the four-unit ERC-1155 list entry and detail from both wallets, desktop and mobile, light and dark. Inspect the single-unit row before opening Manage. Those read-only checks must not submit a transaction. The fixture feed and local deployment do not verify public services.

### Startup and transaction language

Run `npm run test:startup` to walk the production import graph from the storage check and the main app. The transaction, advanced and repayment catalogues must still be present and reachable through the relevant screens, with none required just to open the app. The byte counts describe the JavaScript graph, excluding CSS and requests specific to a page or wallet. The release browser suite runs this check. The guide test verifies that all three timing labels match the transaction controls in every language. After building, use `npm run test:guide` and the fresh Anvil scenarios to exercise both help and transaction views.

## Claim records in wallet activity

Run the action tests and the network recovery browser fixtures. Check borrower and lender roles, conflicting loan IDs, mismatched blocks, earlier and later logs, and duplicate cursor pages. One receipt can contain several events. A permission record is historical. A release describes funds already in the vault. A run alone must not imply any amount or a second deposit. Check both themes at 320, 390 and 1366 pixels. The manager and holder may see different records after wallet recovery. Use the receipt to verify details.

## Vault protection

Permanent recovery uses the literal confirmation word RECOVER in every language. In the protection browser matrix, verify the irreversible lock, cancelled payouts and pending changes, and continuing debts in both the form and review. Verify exact vault, owner, destination and token amounts, including Arabic direction. A missing amount snapshot must prevent review. Later releases use the existing recovery address.

### Recovery setup and backup roles

Set ALPHA06_CAPTURE_DIR to an empty screenshot folder and run `npm run test:protection` with Chromium. The deterministic role snapshots cover the owner, backup signer, pending address, signer list, withdrawal delay, claims, recovery window and permanent recovery in ten languages at both widths and themes. Verify the 30-minute proof expiry, original account, invalid address, separate waiting periods, unknown alert coverage, left-to-right proof and address fields, and unchanged RECOVER confirmation. These simulated snapshots do not authorize or submit real wallet changes.

### Recovery clock and permissions
Run `npm run test:protection`. Verify the backup address, permission and waiting period separately. For the active claimant the execution window includes both endpoints, as in LibVaultProtectionStorage.claimOpen. One second later execution is unavailable. Inspect the three UTC timestamps in every language, theme and viewport. A preview cannot guarantee block inclusion.


Run `npm run test:protection` with optional ALPHA06_CAPTURE_DIR for desktop and mobile screenshots in both themes. Verify no backup proof when a change is pending, no claim before the wait or after the final eligible second, no recovery review on missing balances, and no submission on invalid day counts. Compare active and pending addresses, UTC times and the separate lost-wallet permission. Check the permanent recovery destination and current token amounts before confirmation. Changing wallet must discard previous inputs.

The source-based Anvil rehearsal locks a disposable lender vault, verifies the refused payout leaves its claim intact, requests unlock and applies it at the recorded block time. The fork journey covers original and backup wallet proof exchange, delay and queued withdrawal. Keep fork, local and live service results separate.

### Indexer replay after a deployment or reorganisation

Run the Wave 9, market and worker tests and the built browser recovery test. A matching address and a completed reset still require an explicit negative replay flag per network. Test a replaying, unknown or missing status and a replay starting during pagination. Neither partial pages nor unknown amounts should populate the market cache. In Markets the other two networks must remain visible and a new complete read must succeed after recovery. Live indexer readiness does not establish keeper availability.

## Private access and automatic claim rollout evidence

In the private offer screen tests check the English expiry options from “1 hour” to “168 hours” and preserve their numeric values in all languages. Run the contacts suite against the shared OpenZeppelin fixtures for 1, 2, 3 and 256 addresses. Check named-wallet exclusion, invalid selections and directory edits after review. A missing proof and the empty proof of a single member have different meanings.

On the pinned Anvil fork, compare the 55 fields in the named offer against the shared wire definition. Reject the retired domain. Compare all seven schedules against signedTakerVerdict using a named wallet, a listed wallet and an outsider. Vary the schedule around one pinned timestamp, checking one second before, at and after each transition. Reject a proof copied from another listed wallet. This exercises eligibility only. Keep signing for lists and staged publication off until competing fills, full settlement, publication privacy, withdrawal and a separate testnet timeline are verified.

After repayment and reinvestment, isolate the claim switch in a disposable snapshot. Verify side consent, disabled execution, revocation while off, reactivation without consent, a single run by another wallet and a refused replay. Match the earlier claim event to the run by loan, side and transaction. Verify one increase in withdrawable funds and unchanged token balances in the vault and wallet. Restore the snapshot and run manual claim and withdrawal. These scenarios are local and cannot establish public keeper operation.

## Local fixture clock

Run `node --experimental-strip-types --test tests/rehearsal.test.ts` and `npm run test:fresh` with the CI Foundry version. The 1,024 setup blocks must advance height with no time difference between the first and last new block. Reject a short batch or the one-second-per-block default before deploying. The small confirmation batches explicitly use one-second intervals. Keep the intentional advances for maturity and grace. Repeat the shared setup with `test:rentals` and `test:collateral`.

### Delegated wallet Terms
Simulate unequal confirmed and pending counts. Verify that no send occurs. Refresh read-only, check both counts again, then allow a separate explicit click. A matching delegate address alone never shows a vendor name. The Base Sepolia MetaMask EIP-7702 label also requires matching runtime code. Never use the label as consent.

Run `npm run test:access` and after building run `npm run test:terms-screens` with optional LOCALE_OUTPUT. With a delegated test wallet, verify that declining the wallet request shows a reason and retains both checks only after re-reading the same provider, account, delegation and supported Terms. Change delegation before retrying and verify both checks clear without submission. Verify pending, rejected and receipt states, scrolling and both themes on small screens. No automatic retry of a wallet request.

### Cancellation and repayment feedback
Run `npm run test:portfolio`. Simulate cancellation at a pinned block. Only a named cooldown from that simulation can show a timer. A zero countdown still needs rechecking. Test a previously filled order without a delay. On a newly held loan, check the vault wait and the account lock separately. Neither hint applies to adding collateral. Repay from the wallet and compare remaining approval with the ERC-20 allowance after mining. A refused allowance read must not show zero. No automatic reset or withdrawal.

For Terms on Base Sepolia, compare the recognized MetaMask runtime and an unknown delegate at 390 and 1366 pixels in both themes. Check that the name wraps separately above the warning, the full address remains readable, and no contract name appears for an unknown runtime. Repeat after a count mismatch with both checkboxes selected. Use a simulated wallet and never send a transaction for this check.

### Wallet and network counts during Terms acceptance

For Terms requests with a wallet ID and no receipt, verify that both themes show the network, account, full ID and correct explorer target. Do not present the old count comparison or signing controls while awaiting confirmation. A wallet-returned ID alone does not confirm broadcast.

Run the access tests and built Terms screens across all locales and both themes. Use the isolated browser provider. For 2 confirmed and 3 including pending, verify no request on the first click, on a timer or during recheck. Compare against a chain-verified Vaipakam RPC. Pending activity on both sources, changed confirmed counts, a larger discrepancy, missing data or a wrong network must keep wallet numbering unavailable. With a 2/2 comparison and explicit acknowledgement, verify the Terms request omits the nonce, a wallet decline can be retried, and a changed delegate clears consent. Check disconnect and the account explorer link. Never use an actual user account.

The fresh Anvil rehearsal intercepts the secondary read against the same local node. Only the injected wallet pending read is advanced by one. For both roles and all four viewport/theme combinations verify a single acceptance, a successful receipt, current Terms and rollback. Normal access setup keeps its nonce checks.

Seed a saved Terms hash that neither receipt nor transaction lookup can find. Verify current Terms clear it, and unsigned Terms require explicit reference removal and a new review. Removing does not send or cancel anything. Reject removal on a transport failure, a different saved hash or a non-Terms access action. Keep the wallet activity and gas warning visible.


### Wave 9 fork evaluation (#5259)

Use Foundry 1.10.1, Chromium and the same read-only Base Sepolia archive setup as the pinned test. Run `npm run test:fork-candidate`. It builds Alpha06, checks finality and identity for block 77639678 (`0x9052c428be85f740f728b587bda14dc8a1698736933f2b401dfcb0d37f1443dc`) and starts a disposable Anvil fork. The archive relay permits reads only. The archive must pass deployment, token, wallet, Terms and pair eligibility checks. Only on the disposable fork, use the protocol to checkpoint prices for two completed hours before each relevant scenario. Use separate local lender and borrower signers to isolate vault balances and sign typed approvals, accept Terms, mint test funds, deposit and verify 100 mUSDC. Identify the newly created rule by asset and slot and check its exact horizon. These are local test conditions. They do not establish live funding or historical price availability.

The browser rehearsal requires all 39 named stages, verified receipts, state checks and rollback to the archived height and hash. Evaluation mode cannot produce release evidence. Only the complete pinned release run can write the optional verification file.

### Confirmed Terms on the pair page

In `npm run test:fresh`, check both roles in both themes at phone and desktop widths. Only confirmed acceptance with an explorer receipt shows the dismissible notice. Keep the account and punctuation together. Verify the receipt hash, a gap above Check recent orders and no overflow. Keyboard focus must preserve the receipt beyond 12 seconds. With focus and pointer away, verify the notice disappears. Closing it must send no additional transaction. Pending acceptance and failures retain their own controls.

In `npm run test:recovery`, hover over the network comparison and token risk controls in both themes and at both widths. The highlight follows the inside radius of the panel. Open and close each disclosure with Enter and check that the focus outline stays visible.

## Account controls review

Run `npm run test:protection` with ALPHA06_CAPTURE_DIR to inspect the access review at both widths in both themes. Verify the full vault address, access change, delay, enforcement status, risks and cost. Confirm that tapping the consent text enables confirmation and Back clears consent. The Anvil marketAccess scenario checks Strict mode before and after the wallet transaction.

### Rental access during welcome (#5259)

Run `npm run test:layout` with optional LAYOUT_OUTPUT after building. Without a wallet extension, the rental editor must hide the access button for -1 and show it for token ID 0 while screening is pending and after a failed report. Check both themes at phone and desktop widths. Limited coverage must remain visible. The fork welcome scenario also returns from Arabic to English and enters 0 from the keyboard without prompting the wallet. A failure logs only form states and counts. Set ALPHA06_SCREENSHOTS to a private directory to capture the disconnected form.

### Market access connection and retry

Run `npm run test:protection` with ALPHA06_CAPTURE_DIR. In each language check the network, return button and one access refresh control. Without a provider the user should see the reconnection instruction and refresh must be disabled. With a mismatched network, retry by keyboard. Verify that only network and account reads occur, no level can be changed, and returning to Account controls restores its normal refresh. The pinned marketAccess journey checks the connected Strict mode review and resulting change separately.

### Automatic claim permission in Portfolio

Run the claim plan tests and the release browser claim journey. Check both themes at 375 and 1280 pixels. Open the contextual help with Enter and dismiss with Escape. Viewing permission must send no transaction. With automation unavailable, review and confirm a manual claim to the vault and stop at the separate withdrawal review. A matching active holder can see permission only. Missing reads or a conflicting active holder must leave permission unverified. Check that all languages distinguish these states. A local run cannot establish keeper delivery.

Run `node --experimental-strip-types scripts/repaymentScreens.mjs` with optional `LOCALE_OUTPUT` for the offline matrix. The five automatic permission states include both borrower and lender examples. Check the localized status, keyboard help and both buttons at 375 and 1280 pixels. Long labels must wrap without clipping, including Tamil withdrawal options. These fixtures supply read results and cannot verify a live permission.

### Lender due dates

See [Due date](docs/DueDate.md). Run the pinned browser release rehearsal with ALPHA06_SCREENSHOTS set. Check 1366 and 390 in both themes. For One-time, verify the last possible full-term maturity at the exclusive funding cutoff. Refuse an expired or too-short window. Confirm that the offer carries duration, zero borrower deadline and next UTC midnight expiry. The original allowance rejection must remain retryable.

In datedRule, pick a date three days away. Reject a four-day override. Clear it, review, change a risk report and verify that a new preview is required. Read back three days, end of the chosen UTC date, and reinvestment off. In createRule, explicitly select No end date, reject 366 days and confirm a three-day rule with a zero deadline. Verify existing date shortcuts reuse the selected lending token's UTC date slots. Revert each isolated browser branch.

The controlled date comparison also verifies the one-time cutoff at both widths and in both themes. Local receipts cannot establish production matching or repayment timing.

While editing a dated rule on desktop, keep the market column visible alongside the date. Long books scroll normally to their last row. On mobile the book remains in document flow below the form.

### Notification privacy and availability

Run the channel browser test with ALPHA06_CHANNEL_SHOTS. Open and close Coverage and privacy by keyboard in all ten languages and both themes. Verify localized copy wraps on phone and desktop, the phrase warning is also searchable in the Telegram guide, preferences remain unchanged and no signature is requested by the disclosure. Exercise the unavailable and retry states before saving. Use only intercepted service calls.

For posted token orders, compare the APR shown before review with the encoded bounds.
The two-wallet rehearsal checks 5%–100% for the lender and 0%–6% for the borrower.
Capture both at 390 and 1366 pixels in each theme. Check the interest guide for
midpoint rounding and verify that the lender keeps control of collateral.

When scrolling to the APR on either posted order, keep the order book visible
beside it on desktop. At mobile widths it must remain in normal document flow.

### Lender LTV preferences and order comparisons

Use both posted sides on the pinned fork. At 390 and 1366 pixels in both themes
check keyboard selection, amount changes, switching back to a fixed pledge and
manual override. A price refresh ends the selection. Never reuse a selection in a
new market or in Auto-lend. Check that a rule choice edits only its ceiling.
Exercise missing prices and the minimum amount in the controlled browser suite.
The indexed comparison counts posted counterparties once by term/model, size
and APR. Missing limits stay unchecked. These counts cannot confirm execution.

## Wave 10 integration

Target the Wave 10 integration branch until the protocol team clears the new deployment. Keep the existing site on its matching contract generation. Never use a real wallet or a Wave 9 fork as evidence for a Wave 10 write.

| Journey | Expected result | Refusal or boundary |
| --- | --- | --- |
| Compare a loan and an Auto-lend rule | Use both assets for opening figures and stamp, then cap the fee before rounding | Unknown quote prevents a new commitment. A missing refinance nonce status cannot authorize a wallet debit |
| Accept an order or share a private offer | Bind the vault settings version in the signature, then verify the opening events | Old private links lack the version. A changed version requires another review |
| Move tokens from a vault or lending balance | Simulate full delivery. Show a separate minimum only after an exact token and amount match | Reject zero, unrelated or changed delivery quotes. A queued or held withdrawal is not a wallet credit |
| Post or accept an NFT order | Verify the recorded vault and code before sending the exact token and quantity, then review the order separately | A missing vault requires its own creation step. Refuse an unverified destination or protected transfer without an order-bound proof |
| Apply a protection change | Show both bounds. Apply one eligible change with its own review and refresh | Before readiness and after lapse no apply action is available. An unanswered recovery balance stays unknown |
| Check reserve and settlement | Ask the close-out preview at the review block and keep refused plans unavailable | Never describe a failed swap retry as an automatic in-kind claim |

Run `npm test`, `npm run test:wave9` (the existing CI entry point now consumes the Wave 10 fixtures), `npm run test:protection`, and `npm run build`. Use the local source harness for `test:fresh`, `test:rentals` and `test:collateral` with disposable wallets. Verify the release fork separately after deployment clearance.

For a vault with a nonzero settings version, check one instant fill, a grouped route and a lender advance. A version change stops the review. The refreshed batch names the owner once before any fill and checks every fill result. For a protected withdrawal verify the simulated destination, delay, co-signature and recovery address before sending. For a protected NFT verify the transfer binds the exact order and quantity. Reject the second transaction and check that the NFT remains in the vault.

In a claim batch that adds collateral, bind the same settings version to the batch and stop before sending if it changes. Claims to the vault alone remain available.

With unrelated protection reads refused, verify that an unlocked owner can still review and send the emergency lock. Refuse a changed vault or owner. A missing change window shows Unknown and disables application for that change alone. Check partial ERC-1155 wallet funding with and without protection. Reject any address that differs from the locally predicted vault. For queued transfers, check the full-arrival warning before confirming and require actual receipt evidence after release.

Use the independent protocol fixture from vaipakam-messages at bb24840aa26ed416f418765ce4be858d681be64e. Compare the selectors and exact NFT transfer bytes at settings versions zero and seven. Deployment readiness requires all fifteen Wave 10 selectors at the same block.

### Follow-ups before mainnet

- Verify the deployment record supplies a vault proxy init-code hash for each enabled network. Confirm a missing hash blocks mainnet sends.

### Protected NFT order continuity

Run the local collateral journey with protection enabled. Reject the order after transfer and advance six minutes. Verify one NFT transfer, identical order bytes on retry and no further use after success. Exercise both a posted request and acceptance. Check that an ambiguous wallet error, an expired review or insufficient remaining time cannot authorize a new transfer through retry.

Cancel a never-filled private offer. The amount consumed must remain zero while the ended order is unavailable for filling. A failed fallback retry must leave the split and the balance unchanged. Exercise NFT wallet sends in place of blanket NFT approvals in each browser direction.

On the follow-up branch for #5324, compare every acceptance code against the contract enum. Check the temporary terms delay at 20, the six specific refusals at 50–55 and the unknown code at 56. Release only with matching deployments.

Handover • In the fresh two-holder loan, a third disposable account posts a named request. Check that a normal offer fails, a missing allowance is distinguished, and an eligible request passes a read-only simulation with an isolated test allowance. Verify no wallet writes and no lender control. Roll back before repayment. Test changes in amount, collection, ID, quantity, unsupported collateral and ERC-721 separately.

Rental review checks previewAccept for the exact taker on listings and requests. Test daily price, refusal and unavailable responses. Repeat before submitting and after any protected transfer. Rehearse both directions on local Anvil including ERC-1155 units.
### Minimum fill visibility

In a posting ticket expand the amount and APR summary with Enter. Check the
smaller subset against the same pair, timestamp and opposite orders. With
a full amount of 28 and qualifying sizes 10 and 20, expect two smaller
orders and a largest balance of 20. Change the amount to 10. Both disappear
from that subset without changing APR. Confirm that missing minimum data,
self orders, duplicates and rates outside the limit never inflate the subset.
Check lender and borrower directions, a one-unit minimum change and the
smallest sufficient pledge near the opening health cap in npm test.
Run scripts/dateSources.mjs after building for keyboard, touch, RTL, enlarged
text and both themes. Check both wallet roles in the local Anvil posting
journeys. No live indexing, keeper execution or language sign-off is implied.
### Shared Auto-lend funds

Run tests/channels.test.ts and the freshFunding stage of the Anvil rehearsal.
Make two competing rules against 100 mUSDC. Expect one 100 balance and two
individual 100 limits. Verify that the second wallet sees zero and no rule
rows. Expand by keyboard, open help, return and refresh without a wallet
transaction on desktop and mobile in both themes. Revert the extra rule before
the instant borrowing journey. Missing, over-budget and sub-minimum positive
figures must display as unknown. A protocol zero remains zero.

Protected NFT retry • Set browser time 30 minutes ahead of Anvil. Decline the second prompt. Verify the vault reservation, network fees and movement help remain visible. Opening help sends nothing. Renew consent and confirm only the original order. Reject expired orders using the chain timestamp.

Home quick start • Pick a loan and collateral pair, choose a UTC date and enter limits. With both wallets on local Anvil, open and close the post controls, inspect the matching row, then open its ordinary loan review with zero writes. Exercise both viewports in both themes. Check amount, deadline, own order, expired, APR, collateral and ten-row limits in routing tests.

On Home, verify the heading help focus outline clears the quick form after Escape and the NFT rentals shortcut opens its market.

### Home to Orders amount filters
Use both fresh Home roles with the same local contract fixture. At 1366 and 390 pixels in both themes, activate Advanced filters with Enter. Verify the selected network, counterparty side, pair and direct amount. Borrow starts with equal endpoints and Lend with an upper bound. An inverted range must show a warning and no results. Correct it, return to Home and open review without sending. Check that the address bar contains no entered amounts or wallet information. Run the routing tests for exact token units, unequal assets, match-only rows, stale dates and offer constraints. Starting in Orders, choose a loan asset before setting either endpoint. Changing assets must clear both bounds. Clearing all filters restores the full list.

Check lender rounding near the LTV cap with unequal feed scales. The computed pledge must cover both the target LTV and required health. Removing one base unit must violate at least one bound.

## Home dated Auto-lend

On Home → Lend, enter an amount, minimum APR and due date. Connect and choose a maximum LTV.
Check the automatic minimum in review. With a 100 token floor, 250 permits a 100 token loan and 95 is blocked. Review only the gap in shared funds, then review the
dated rule separately. An amount below the floor, missing LTV or insufficient time after the
matching delay must block confirmation. Check the lending balance and rules after each
transaction. A dated rule starts with reinvestment off. Matching orders remain separate
one-time choices. Home → Borrow retains the direct request review.

Run `pnpm test:markets` for the date and risk boundaries. The fresh journey creates
a four-day rule and takes a three-day loan after separate instant permission.
Verify both themes at mobile and desktop widths. A local match does not verify keeper uptime.

Check that Orders fields and Clear filters have equal heights. After successful Home rule creation, follow the receipt link to Portfolio. Pending, replaced and reverted transactions must not show this success shortcut.

### Inline Auto-lend approval reset

Run the fresh Anvil journey for both wallets at both widths and in both themes. Start with a
250 or 750 mUSDC Vaipakam approval and a 500 mUSDC wallet contribution. Check that the reset
shows the token, network, spender and amounts. Verify separate consent at every step, exact
approve calldata for zero then 500, final allowance zero and lending balance 500. Check that
the Home draft remains ready for rule review. The routing tests exercise zero and exact
allowances, including a fully vault-funded addition. A refusal or changed allowance must
never advance funding. Local tests cannot establish external matching service availability.

### Home borrower Auto-lend estimates

Run the routing tests and the fresh Anvil journey. With instant fills still off, use the funded
100 mUSDC rule at 5.50% for a three-day Due by request. Verify the borrower sees one
candidate and the owner sees none. Lower the maximum to 5.49% and restore it. Refresh the
book and open help by keyboard without signing or changing the draft. Capture both wallets
at 390 and 1366 pixels in both themes. Verify no sums across shared slots. Check disabled,
expired and stale reads separately from a successful empty scan. Indexed direct offers
keep their own review buttons. Only a posted request can receive a standing-rule match.

Check the estimated amount against the requested amount. Two lenders requiring at least
60 each cannot jointly fill 100. Flexible fills of 40 and 60 can reach 100. Exclude
direct orders, hide the estimate when no rules match and cap it at the request.

### Home reinvestment consent

Run the fresh approval journey with both disposable wallets at both viewport sizes in
each theme. Verify the option starts unchecked. Select it and create a dated rule.
Read getRelendReturns before the second review and confirm both flags are false.
Opening the review must send nothing. Check the new risk acknowledgement, confirm
the separate transaction and verify both flags are true on the new slot. Closing
after creation must leave reinvestment off. An unverified or changed rule must not
advance to the second review. Do not infer keeper activity from this permission.

For funding eligibility run the routing matrix with the risk gate on and off.
A locked lender or one without current terms must be excluded in both modes.
Pair access is mandatory only when the gate is on.
Check that a pause blocks even old rules until the first block at or after getSlotReadyAt.

### Home Auto-lend limits and one-time offers
In test:fresh, use both wallets at 390 and 1366 px in light and dark. A 500 mUSDC cap shows a 125 mUSDC minimum before funding and in rule review. Check the maximum lent at once and the notice about lending other funds after repayment. Reinvestment must start unchecked and require separate confirmation. Check that the keyboard link opens the same pair on Lend with One-time selected without submitting, and is absent on Borrow. Keep the separate shared funding and borrower estimate tests. The full matrix covers 128 cases.

### Fully vault-funded Auto-lend additions
On both Anvil wallets, at 390 and 1366 px in light and dark, add 500 mUSDC from spendable vault funds with a 250 or 750 mUSDC allowance. Check that the review warns about the existing permission and possible wallet shortfall if funds change before execution. Require consent. Verify one protocol transaction, no token approval or reset, unchanged wallet balance and allowance, and a 500 mUSDC lending balance. Keep the positive shortfall reset scenarios and fresh allowance checks.

### Home pair selection
Run test:keyboard after building. At 390 and 1366 px in each theme, open the picker, try an unknown token, search a directional pair with mixed case, use Down and Enter, then reopen and dismiss with Escape. Check focus returns and the order of the two assets is preserved. Without market data, show no numeric counts. In test:fresh both wallet roles search by symbol, select a pair, dismiss a reopened picker with an amount entered, then verify matches, advanced filters and transaction review. The picker itself never signs.

## Disposable market preview

Run `pnpm test:anvil-state` for the local-only build adapter and refusal on missing isolation points.
Run `pnpm preview:anvil --fresh --check` with ports 8545 and 4317 free. This exercises both sides of the
order book, checks the ten Auto-lend rules against five shared balances, builds the app and
checks the HTTP feed before stopping. With the preview running, a second launch must refuse
the occupied port and leave the first market intact. Verify the Anvil label, the Connect wallet picker and the Orders list on desktop and mobile. Cancel the picker and check that no account connects. Reopen and select Anvil · Account 7.
Public indexer, extension and keeper
behaviour require separate testing.

Run `pnpm preview:anvil` again. Confirm that compilation and seeding are skipped.
Accept a lending offer in the local wallet and wait for the final save. Restart without
flags to confirm 30 orders, then restart with `--resume` and check the accepted offer
is gone and the original loan still exists via getLoanDetails. Refuse a session after
changing the deployment. The cache tests cover corrupt files and preservation of a
previous valid snapshot after a failed save.
### Combined direct loans

Run the routing tests and test:fresh. The freshCombination cases create two confirmed offers or requests in an isolated snapshot. Use 200 mUSDC, three days and two parts of 100 at 5% and 6%. On Home a 5.5% limit must remove the combination for either side. Restore the matching limit, clear the lender term and APR in Markets, then compare the 5.50% weighted APR and both principals on Home and Markets. Check separate request review for lenders and all-or-nothing review for borrowers without sending. Capture both themes at 390 and 1366 px. The index responses use local on-chain orders. The fixture does not establish keeper execution order.

### Lending budgets, smaller fills and multiple rules

Run pnpm test, pnpm build, pnpm test:fresh and pnpm test:joint from apps/alpha06. The latter two require the isolated Foundry setup and Chromium. Use 390 and 1366 px with light and dark themes. No public accounts or RPCs are needed.

* With two 100 mUSDC requests, enter a 200 limit on Home and Markets. Opening or dismissing review must leave 200. Confirm the 100 loan, verify 100 remains and make sure the user can edit that amount. Only a successful direct loan uses the draft. Approval and access changes leave it intact.
* For 1,000 mUSDC, start with one exact request. Opt into matching and then smaller loans. Verify a minimum of 125 when the network floor is 100. Disable partial fills and verify the smaller choice disappears. In Markets the minimum stays editable. A direct acceptance can close a request at the minimum. The projection is indicative, counts a shared balance once and may use another eligible slot to cover more principal.
* The Node journey alone enables a strict lender batch. A deliberately repeated second acceptance must revert the whole transaction, preserve the exact aggregate allowance and emit no logs. Submit the original signed pair, verify the same first signature still works, both IDs differ and allowance is consumed. No browser build enables this feature.
* The separate joint test uses a local node on port 8551 presenting chain ID 421614. Give one lender two eligible slots of 100 both at 6.5%. One shared deposit of 100 must fail a request for 200. Add another 100 and reject a 6% ceiling. With a 6.5% ceiling verify 6.5% weighted APR, two loans and a single borrowing. Confirm the deposit was spent once. The ordinary fresh run uses port 8548 presenting 84532 to retain the one-fill checks.

### Funding comparisons and fee-based minimums

Run pnpm test, pnpm build, pnpm test:fresh and pnpm test:joint. On Home and Markets, compare one 200 mUSDC order against two 100 orders. Switching choices must update the reviewed legs without wallet writes. Lenders compare weighted APRs and still confirm each loan separately. Borrowers compare estimated interest plus opening fees, excluding gas. Verify both wallets at 390 and 1366 in both themes.

For a flexible 1,000 request, enter an estimated network fee of 0.20 in mUSDC. The 125 preset remains until applying the 200 suggestion. A fee of 1, invalid input or a binding full-amount floor must not produce a partial suggestion. No fee conversion, gas prediction or permission is implied.

The joint fixture includes a third slot covering 200 at 7%. With a 7% cap compare it to two 6.5% fills backed by one deposit. Switching routes clears consent and updates the loan count. Keep the 6% refusal, exact total and actual joint execution at 6.5%.

For native instant quotes, check that the lender split warning appears before signature. Replay receipt vectors for a 50/50 preview becoming 39/61 or one full loan, including a reported skipped source. Require a single consistent borrowing, distinct loan IDs, a valid source sequence, exact principal, rounded collateral and no rate above the common ceiling. Invalid totals or source indices must fail. Verify the confirmation uses actual receipt values.

### Instant borrowing recovery

In the fresh route comparison, check both roles at desktop and mobile widths in light and dark themes. With direct options visible, simulate an unresolved instant hash saved by a second tab. Recheck must show the receipt link and pending notice without direct options, consent or a wallet write. Clear the fixture record and verify direct options return. Exercise the real local joint fill separately. Also verify malformed receipts, unrelated wallets and stale clear attempts in the instant unit tests.

Run the direct fork journey and the fresh Anvil combination journey. At the last wallet prompt for both direct and atomic borrowing, simulate an instant submission in another tab. Assert refusal before a Diamond send, unchanged loan identities, and successful fresh review and borrowing against the original orders after clearing the fixture hash. Token approval alone can precede the refusal.

### Direct combinations on a crowded book

Run tests/routing.test.ts. With 600 offers of 1 followed by 11 and 18,
check the exact 30 route. Refuse it under a tighter aggregate collateral
budget or lower APR cap. Three identical amounts can still come from three
distinct orders. Keep the existing complete single and pair searches.
Run test:match-screens for both themes and screen sizes.

Draft LTV • In the risk preview, compare the percentage, slider announcement and cap band for pledges one base unit apart at the 70% cap. Expect 70.01% above it and 70.00% at it. Check the simulated 30% price fall at 71.43%. Open LTV help and keep both amounts unchanged.
