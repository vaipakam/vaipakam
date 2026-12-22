# Release Notes — 2026-12-15

No contract changes today. The work was in alpha05, the indexer, the website and tooling.

**alpha05.**
- The borrower's request and the lender's one-time offer become a five-step wizard, one decision per step.
- Home becomes the dashboard: what needs you first, then your money at a glance.
- Each Auto-lend balance gets a facts panel saying what its waiting money is doing.
- The loan page says whether the automatic runners for standing and exit instructions are on, off or not known, and how short a reserve is. Each step stays open to anyone.

**Indexer.** A new public read reports whether each keeper pass is on, as the keeper last reported it. The apps use it for the runner lines above.

**Website.** Loans under a week now show 6 hours of grace in every language. The site also ships its own copy of the 17 position NFT pictures.

**Tooling.** Parts of a batch wave no longer run CI on their own. Translations and the daily release-notes fold can now run as workflows. They start once the owner adds the API key.

## Indexer, agent and app — the site states 6 hours of grace for loans under a week

The owner set the grace for loans shorter than 7 days to 6 hours in place of 1 hour, as a setting at every fresh deploy and at launch (the compiled default stays 1 hour and is used only where no schedule is set). The site's FAQ grace table now reads 6 hours in all ten languages, and the whitepaper says the same: its grace table is labelled as the compiled defaults with a line that the launch schedule gives 6 hours to the first row, and the time-based default section names 6 hours.

The connected app had one grace label helper that read only the compiled default and had no caller. It is removed, so every grace label the app shows comes from the network's configured rows first, with the compiled default only when the network has none.

This advances #4423 (its site and app copy part). It lands with the testnet fresh deploy, where the setting is applied.

_Committed 2026-12-15 16:31 UTC (54abb27da)._
<!-- assembled-fragment: 4423-grace-six-hours-copy.md sha256=d66400b37b8c503fb1d5452fc7985ee40babe185acc2a62b4d3828c55f33f3ca -->

## alpha05 — the request and offer form becomes a step wizard (PR #4553)

The borrower's own request and the lender's one-time offer were one long
form. They are now a wizard of five steps, one decision each: the amount,
the collateral, the term, the rate, and the other choices. A review and the
signature follow as the last two stages, and nothing is signed before the
review. Basic and Advanced walk the same steps; Advanced shows more fields
inside a step, and offers a "Show on one page" switch that is off until the
reader turns it on and is remembered on that device.

Next shows the problems of the step being left and moves on only when the
step is complete. Back keeps every value, and every step can be opened from
the step list. Asking for the review on an incomplete form opens the first
step that still has a problem, so an error is never left on a step out of
sight. A change of wallet or network clears the flow and says so.

The form no longer chooses a term for the reader: the term step starts
empty and asks for one. Amount, rate and collateral were already never
filled in.

The rule is recorded as RB-WIZARD in the app's design note. The request and
offer form is the first flow built this way; the other multi-decision flows
follow in later changes.

Advances #4520

_Committed 2026-12-15 02:27 UTC (90799970b)._
<!-- assembled-fragment: 4520-alpha05-step-wizard.md sha256=a7092c845990105dd10c80c200063cfe2e57237ba9e28064b36015d1bc9ca013 -->

## alpha05 — Home becomes the dashboard: your money at a glance

Home now opens with what needs the user, then "Your money at a glance": four
totals, each one figure in the protocol's unit of account as of a stated
block and time. Free in your vault is what may be withdrawn now; Lent out is
the principal still owed on the lender positions the wallet holds; Borrowed
is what is owed now, interest to date included, from the protocol's own
repayment amount; Ready to claim is the same total the Claims page leads with.

Every asset is valued by the protocol's own rule at one block, debt rounded
up and assets rounded down. An asset with no price is never counted as zero:
the figure says how many it left out and lists them; a figure whose every
asset is unpriced reads "No price", and one any part of which could not be
read reads "Not read". Each figure links to the page where it is acted on:
Vault, Positions narrowed to lending or borrowing, or Claims. Vault, Claims
and Home now read through the same shared hooks, so the three cannot
disagree. Advanced adds the per-asset amounts behind each total.

Home's loan list now shows the five most urgent loans with a link to the
rest on Positions. Charts, percentages, rankings and nudges stay off Home.

Advances #4521. The amount out per lending setting and the export link
(#4103) come in a later change. The rule is RB-GLANCE in
docs/DesignsAndPlans/Alpha05AppDesign.md.

_Committed 2026-12-15 04:45 UTC (ee5c10b0a)._
<!-- assembled-fragment: 4521-alpha05-home-money-glance.md sha256=042c4db2dd8c61f2a3b4b61ad79587a48dca4efcce5131553077c6a5a5f79bf7 -->

## alpha05 — what waiting money is doing (PR #4568)

The Auto-lend section on Positions now carries one facts panel per lending
balance. Each panel states the balance and the average time its money has
waited (the protocol's weighted average of arrival times, said as an average,
not as the arrival of its oldest part); whether single-transaction lending
(flash loans) can draw from it, with the owner's fee and the fees it has
received to date and over the last 30 days; and that holding at an outside
venue is not available on this network. Where it is known that nothing draws
from the balance, the panel says the balance receives nothing while it waits
for a borrower.

The panel states facts only. It projects nothing, ranks nothing, recommends
nothing and pre-selects nothing. A figure the app cannot read is stated as
unknown, and a single-transaction consent the network or the asset does not
let take draws is named as such rather than shown as on.

The owner can turn single-transaction lending on, change its fee, or turn it
off from the panel. Each goes through the usual review: the one
`setFlashConsent` call, dry-run from the wallet before and again right before
signing, with a fee the owner types inside the network's bounds (none is
pre-filled), the Risk and Terms consent (never pre-ticked), and the outcome
measured from the transaction's own log.

The fees received come from a new index read,
`GET /statements/{address}/flash-fees?chainId=`, which sums the wallet's own
"Flash loan fee received" statement rows per lending asset. Its 30-day figure
is counted back from the time the index has read the chain to, and it states
none when the index gives no such time. It refuses a history it cannot read
whole rather than state a short sum. The answer's shape, its sum rule and its
parser are one shared module in `@vaipakam/lib`.

Closes #4547

> Caveat: the outside-venue line says "not available on this network" on every network until the outside-venue holding (#4168, #4170) is built; that change updates the line.

_Committed 2026-12-15 02:39 UTC (bcb0a0c21)._
<!-- assembled-fragment: 4547-what-waiting-money-is-doing.md sha256=a27c3b060fdcdeb0376f30430e25ad2eb00d2cdbca59f37af3220891fe2ece1a -->

## Infra — wave and basket parts run no CI (PR #4577)

A piece of work bound for a wave now runs no CI while it is a draft PR into its wave or basket branch. Codex still reviews each part, and the builder still compiles and runs the touched typechecks and targeted tests locally. The wave's own PR into main runs the whole graph, and a merge to main runs it again. This is the owner's decision of 15 December, taken to stop spending runner time twice on the same code.

The main graph and the app unit tests now run on pushes to main only, no longer on every `claude/` branch. The app, alpha05, keeper and protocol end-to-end workflows and the proofs workflow run only for PRs into main. The small path-triggered checks (release-note drift, board fixtures, the backup ledger, deploy lag, ingest health, launch check, review findings and the served build) likewise run only for PRs into main. The main graph and every end-to-end and proofs workflow can still be started by hand on any branch, for a mid-wave check.

A part's ready line now means Codex has converged on it, not that CI is green. A failure the part introduced shows up on the wave PR, where it is fixed before that PR merges.

_Committed 2026-12-15 04:26 UTC (1f2644d63)._
<!-- assembled-fragment: 4577-ci-wave-parts-no-ci.md sha256=4fb1cee6fd23505ea5c4c12c796268c20bd77b2e8cfb05c4bcd4a79e66430d2a -->

## alpha05 — the keeper's own report of which runners are on (PR #4595)

alpha05's capability service now reads the keeper's posture from the indexer's keeper health route, for the network the reader is on. The loan page's runner lines (standing instructions, exit instructions), the Auto-lend matcher line, the periodic settle line on posting and the protected-account payout queue all read it, so each can now say "on" or "off" with the time the keeper reported, where before every one said "not known".

Only the keeper's own report says a pass is off. A pass with no report, an answer for another network, an answer of the wrong shape, a value the app does not recognise, or a read that fails (no indexer configured, the route not deployed yet, a 503) all leave the pass "not known", and the keeper status as a service reads unknown. A pass reported twice with two different postures is "not known". A failed read clears the last answer instead of showing it as current.

The posture is read every two minutes, apart from the ten-minute read of the Diamond's routed functions, so a pass switched off shows within a few minutes. The indexer itself turns a report the keeper has not refreshed in time into "not known", so a stopped keeper is never repeated as "on". Each origin the build names is tried in order.

The route is merged but goes live with the next indexer deploy, and the keeper's writer of the posture rows is still to land, so until both are out every pass keeps reading "not known", as before.

Advances #4582.

_Committed 2026-12-15 09:19 UTC (ff863304d)._
<!-- assembled-fragment: 4582-alpha05-keeper-posture-read.md sha256=b2ab11b09fdae1286fe763c21543a73bf48a7e652ff012922e43ad6506701ea5 -->

## alpha05 — is the runner on, and how short a reserve is (PR #4583)

A borrower's loan page in alpha05 now says whether the platform's automatic runner for standing instructions is switched on, switched off, or not known on this network. It does the same for exit instructions. The answer comes from the capability service's keeper report, the same source the other runner lines in the app use, and the page shows when that report was made. Every line also says that each step stays open to anyone, so nobody reads "on" as a promise that the step will run.

A new facts section, "Standing instructions on this borrowing", shows the owner's payment reserve and collateral reserve. Beside each one it shows what the protocol's own plan would pay or move from that reserve now. Every step the plan skips now is listed with its reason, and called still owed rather than "nothing due". For a repayment, the section shows how much the reserve is short, using the figure the protocol gives. For an empty reserve the protocol gives no figure, so the section says the reserve is empty and states no amount. It also says that the protocol sizes payments and top-ups only once they can run, which is why later amounts are not shown. When the payment reserve holds less than an interest payment, the plan pays what the reserve holds and the rest stays owed, and the section says that too.

A recorded skip in the result of a step the borrower sends now gives the shortfall amount when the reserve is short.

Until the keeper's health report is connected to the capability service, every runner line reads "not known", which is the honest default.

Closes #4582

_Committed 2026-12-15 06:11 UTC (b8ecebb9e)._
<!-- assembled-fragment: 4582-alpha05-runner-and-reserve-shortfall.md sha256=dcc1ae8133dc0fb0b082e8c1396fd8b38239f13343a4ede64e8473008db2328e -->

## Indexer: whether each keeper pass is on (#4584)

The indexer has a new public read, `GET /health/keeper?chainId=N`. For one network, it states whether each automatic keeper pass is on, as the keeper machine last reported it. The connected apps can then say whether, for example, the standing-instruction runner or the exit runner is active, rather than leaving it unstated.

Each row gives the pass's name, whether it is on, off or not known, when the keeper reported it, and the keeper build. If the keeper has not refreshed a row within 15 minutes, or three of the pass's own intervals if that is longer, the row reads "not known" rather than "on". A pass the keeper has not reported is not listed, and callers treat it as not known, never as off. Only the keeper's own report says a pass is off.

The read shows posture only: no keys, wallets, addresses or figures. It reads the shared `keeper_pass_posture` table, which the keeper writes. Until that table exists, the read answers that the posture cannot be read.

_Committed 2026-12-15 05:27 UTC (0e69f9cd2)._
<!-- assembled-fragment: 4584-keeper-health-route.md sha256=2f04899d3b3a2dc785b5b82577426b016058679515b65890edf49adf83b63de5 -->

## Tooling — translations and the daily release-notes fold run as workflows

Two chores that were done by hand now run as GitHub workflows that call the Claude API. Both open a pull request for a person to review; neither merges anything by itself.

The Translations workflow runs when the English app strings, the English site strings or the English user guides change on main, and on demand. It translates only what changed since the last complete run, plus anything still missing, into each of the other languages, using a cheaper model through the Message Batches API at half price. A committed record names the English version each translation was made from, so a reworded English sentence is retranslated even when its key stays the same. Guides are translated section by section, cut at their anchors. Every reply is checked before it is written: placeholders, anchors, link targets, heading levels and the repository's own wording rules must all hold. A language whose reply fails is left as it was and the record is not advanced, so the next run tries again.

The Release notes fold workflow runs once a day. It folds each completed UTC day's fragments into that day's dated file with the existing assembler, then writes the day's opening summary with the API from the day's own sections, held to the same wording check. A day whose summary fails is still folded, and the pull request says that its summary is missing.

Every request is priced before it is sent, and one whose worst case would take the run past its spend cap is refused. Each run's summary shows what was actually spent, request by request. The cap defaults to 5 US dollars per run and can be changed with the repository variable CLAUDE_JOBS_BUDGET_USD. The key is read from the secret ANTHROPIC_API_KEY in the main-only environment, and is never printed.

CI can now be dispatched with a "compare with main" switch, so the bot's pull requests get the same change-scoped checks as any other pull request.

Closes #4590

> Caveat: neither workflow sends a request until the owner adds the secret ANTHROPIC_API_KEY to the main-only environment and allows GitHub Actions to open pull requests.

_Committed 2026-12-15 07:27 UTC (c8b4bf8b1)._
<!-- assembled-fragment: 4590-claude-api-translations-release-notes.md sha256=598345bcc62eceaf2e1a3030d41c084176c8be2346268078880dafed0dac4068 -->

## Website — our own copy of the position NFT pictures

The 17 approved position NFT pictures now ship with the website under its
`nft` folder: the collection picture, the default picture for each side, and
one picture per side and status (offer open, active, repaid, defaulted,
liquidated, closed, settlement pending). Each is 1000 by 1000 and shows the
side and status only, with no amount, id or link.

They are the website's own copy. The contract's picture links will point at
the IPFS copies of the same files, set during deploy, so wallets and
marketplaces do not depend on the website. The existing default picture and
its cache rule are unchanged.

_Committed 2026-12-15 04:24 UTC (047cb525b)._
<!-- assembled-fragment: www-position-nft-pictures.md sha256=0c99d7c150a36f428b5dbcb0fa7cfc310c8c630416676d5ff076f241ca89dc1a -->
