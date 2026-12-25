# Release Notes — 2026-12-24

Alpha05 gained the most this day. A repayment or a collateral top-up can now be paid from your own vault, a wallet with two borrowings can move value from one to the other, and reviews show a loan's health before and after a step. The app also says that a loan charging interest by time can be repaid any day before its due date, and that what an offer returns goes back to its holder's vault. When the index is rebuilding a network's records, it now says so. Alpha06 gained market filters, a guide grouped by journey and clearer retries when a service can't be read.

Push alerts are not offered yet, and the apps now say exactly that: alerts come by Telegram and in the app. New app and guide text can now ship in English first, with English shown to readers of other languages until it is translated. The indexer, the agent and the mesh watcher each read networks with a key of their own, and a provider whose limit is spent no longer holds up a page. The deployment rehearsal was corrected in several places, so that it follows the same steps a real deployment does.

## Thread — The index says when it is rebuilding (PR #5163)

Two events make the indexer clear a network's rows and read them again from the deployment block: adopting a new deployment, and the reorg guard's rebuild after a block it had already read was replaced. Until that replay reaches the chain's safe head, every list and position status it serves for the network is partial. The cursor's age could not show this, because a replay scans every few seconds, so a reader that judged freshness by age called a half-built index fresh.

The indexer now records, per network, why it is replaying and the safe head its last pass read. The replay starts in the same write that starts the reset, and ends only when a settled pass finds the cursor within one scan pass of the safe head, never while a reset is still pending. After that, ordinary lag is reported as lag in blocks, not as a replay. A pass that could not read a settled head records the head as unknown, so the gap is unknown, never zero, and no replay ends on a guess.

The ingest health route states this per network beside the cursor, and every read of one network's records (offers, signed offers, loans, rates, markets, lender figures, statements, repayment records, activity, claims, notifications, recycling and the public data feed) carries the same statement for its network under one key, added where the router hands those answers back, so a route added later carries it too. If the statement cannot be read, the answer still goes out and says the replay state is unknown. A database without the new columns reads as unknown, never as "not replaying". So does a network whose record is older than the columns, until its index is seen caught up. The new columns live on the existing deployment record in an additive migration.

The connected app reads the statement before the cursor's age. While the index is rebuilding, every market list says the figures are being rebuilt and may be incomplete; a gap beyond the caught-up cut is stated in blocks; the Support drawer calls the index up to date only when the indexer said it is not rebuilding. The new copy is translated into all nine shipped languages.

An offer whose own chain read is still waiting now carries the end time and fill mode its creation event states, and is left out of the closest-match lists until that read is done.

Closes #3733.

_Committed 2026-12-24 02:33 UTC (024bce53a)._
<!-- assembled-fragment: 3733-indexer-replay-disclosure.md sha256=078609a0331b174ae63fbb07e0b3a98b2c9f968e25376a46a51d2eeb16b68b85 -->

## alpha05 — pay from your own vault (PR #5161)

Repaying a loan in full, paying part of it and adding collateral can now be paid from the payer's own vault as well as from the wallet. The review offers the choice only for a token loan whose borrower side the payer holds, and it states what the vault can pay now. Paying from the vault asks for no token approval and takes nothing from the wallet. The review says that no approval caps such a payment: one that confirms later takes what is owed then, as long as the vault can pay it.

A repayment from the vault opens once the borrower side has been held for the withdrawal delay; the review says when it opens, and the wallet stays open meanwhile. A locked account pays only from a wallet. Adding collateral from the vault does not wait for the delay.

The choice is read again just before sending, and the outcome is measured from the protocol's own record of the vault payment. A payment that confirmed after the time the review covered is shown as paid, and the finish card says so. While Confirm checks the review one last time, every choice in it is held, on every screen, so what is sent is what was confirmed.

Advances #4211.

_Committed 2026-12-24 00:44 UTC (60ffe8202)._
<!-- assembled-fragment: 4211-alpha05-pay-from-vault.md sha256=eb786e56d021d5b24e6ad31d467852839f66a2a9b3d0a332c97466f952aa5659 -->

## alpha05 — five facts beside the choices they belong to (PR #5171)

A review that adds collateral, takes some back or repays a part now states the
health factor and the loan-to-value after the step beside the figures now. One
bar shows both with the loan's opening limit and its liquidation line. Reviews
that open a loan carry the same bar. A figure that cannot be read is said to be
unknown.

A borrower's review says in one sentence what is repaid in all and by which
date, and when the grace period ends, in the reader's own time zone. The loan's
page says the same, and names the next payment where interest is paid along the
way.

When the rate typed for a new request or offer already meets an offer waiting on
the other side, a line under it names that rate. The form changes nothing.

Each step of the Rate Desk's ladder has a bar for the amount open at it. A pair
has a Prices view with the sources the platform reads for each asset, the latest
price with its time, and whether the pair is calm.

A first visit shows four plain sentences on what the app does. Closing them keeps
them closed in that browser, and the guide carries them too.

Advances #4531. Collateral swap and repayment in another vault asset take the same bar when those screens are built.

_Committed 2026-12-24 06:20 UTC (5d0d43bf8)._
<!-- assembled-fragment: 4531-alpha05-screen-facts.md sha256=bc08896ca11dcbab6eacd8656b01f3aa326a0ce974bec33b5c662e4d32edadd2 -->

## alpha05 — move value between your own borrowings (PR #5181)

A wallet with two borrowings on one network can use spare collateral from one for
the other. Positions links to a short guided form: the loan that gives, the loan
that receives, and the amount. Nothing is filled in for the reader.

Where both loans use the same collateral token, the amount is added to the second
loan. Where they differ, it is sold through the platform's swap routes and repays
the second loan, in part or in full. The owner types how far below the platform's
price the sale may go, and the platform's own limit still holds. If the price rises
during the review, the least the sale may bring rises with it, and the reader sees
the change before confirming. If the price falls, the least is not lowered: accepting
less takes a new review. Both parts go in
one transaction, so either both happen or nothing moves.

The review shows both loans before and after, each with its own loan-to-value bar.
It says that the first loan moves closer to liquidation, and that a sale can be
seen by others before it lands.

A protected account cannot spend collateral it just took back until its own delay
has passed. The screen says so and names the two steps for adding it to the other
loan; the sale has no separate later step in this app, and the screen says that. It
also names the step to
take where the first loan's collateral is the token the second loan owes.

Advances #4533. Moving an unused payment reserve comes with a later change.

_Committed 2026-12-24 08:41 UTC (ae471c257)._
<!-- assembled-fragment: 4533-alpha05-move-between-borrowings.md sha256=36c96789ffc7e749c32721ee70c4650d2b04af26ca6415922a15c40d12f72c12 -->

## alpha05 — repay any day, and what a short term changes (PR #5166)

A loan's term is its last date, not a wait. Where a loan charges interest by
time, the borrower's screens now say so in one sentence: repay any day before
the due date, and pay interest only up to the moment you repay.

The loan's own page tells its borrower what repaying in full costs now, split
into the principal and what comes on top. The figure is the protocol's own,
and one that cannot be read is said to be unread. It shows for as long as the
loan can be repaid in full, also when the loan is in fallback.

One day and three days join the terms offered when posting a request or an
offer, inside the longest term the network allows. Borrow now shows the same
terms beside its days field. No short term is chosen for the reader.

A borrower's review of a term under a week also states what does not shrink
with the term: the grace period, and the late fee in the borrowed asset. It
says that a longer term with interest by time can be repaid on the same day,
and that the initiation fee is set by the full term and is not returned.

Closes #4546.

_Committed 2026-12-24 03:32 UTC (0ac2f27b0)._
<!-- assembled-fragment: 4546-alpha05-repay-any-day.md sha256=d3eca3aa8a069024ba7b4ee930ffef42b56db01ea604e0454aa796a70f6d9684 -->

## alpha05 — an offer's money goes back to your vault (PR #5164)

When an offer is cancelled, lapses or closes with something left, what it held
becomes free in the vault of whoever holds the offer's position token. alpha05
now says this everywhere: when you post a lending offer, a borrowing request, a
rental request or an NFT for rent, in Your offers, on an offer's own page and in
the offer book. Taking it to a wallet is a separate step, Withdraw, under the
account's own rules.

The four posting screens share one wording, and a check refuses a text that names
a wallet instead.

The Cancel button follows the same rule as the protocol. It is shown to the wallet
that holds the offer's position token. A wallet that posted an offer and has since
sent the token on is told that only the new holder can cancel it. A refinance
request always stays with the wallet that posted it.

The user guide says the same, and that borrowed money arrives in your vault.

Closes #5042.

_Committed 2026-12-24 02:27 UTC (53314534a)._
<!-- assembled-fragment: 5042-alpha05-offer-returns-to-vault.md sha256=37cc28fff05d0fa9d2617abfeea96a654fa89dbc7f0bf49c3391db1e4c4cfaa8 -->

## Thread — The deploy readback accounts for what a recorded contract was made with

After a deploy, the readback compares every contract the run created with the address records. Some contracts are made on the way to a recorded one and had no rule: the one-use step of a same-address deploy, the vault code set with its three parts, and the launch gate with its two companions. The readback reported them as unaccounted for.

It now accepts such a contract only when that can be proven. The first contract a one-use step made must be a recorded one. The vault code set must name the same three parts as the recorded vault code. The launch gate must sit at the address this build gives it, and it names its companions itself. A name alone is never enough, and a read that fails or an answer that differs leaves the contract reported as before.

The deploy's input fingerprint also no longer counts the desktop login session's own socket address. That name only shared an ending with the role addresses, and it made the same settings give one fingerprint in a login shell and another in a service.

_Committed 2026-12-24 14:54 UTC (3cfa356b0)._
<!-- assembled-fragment: DEPLOY-readback-made-with-recorded.md sha256=3a07bf88c22d10b6cc5392afa4b8d3bacab1b9c01faa90fa77493716cdf171ef -->

## Thread — The alert service sends Push notifications itself (PR #5160)

The alert service (`apps/agent`) can now send a keeper alert as a Push notification as well as to the linked Telegram chat. The keeper hands over the alert as data, as before, and may say for each alert that Push is wanted. The service itself reads whether the recipient opted in to Push on that network and in which language, writes the notification from the shared wording and sends it. A request that does not mention Push works exactly as it did.

The two channels run side by side and each answers for every alert, so a problem on one never hides what the other did, and an alert that already arrived is not repeated because of the other channel. A Telegram send now ends within five seconds, as a Push send does, and no send starts late in a request. A channel still waiting for its own records then answers "try again" and sends nothing later, so the keeper has its answer while it still waits for one. When the service itself is not set up to send, with no Telegram token or a missing or malformed Push setting, it answers "try again" and the keeper keeps the alert. With no Push setting at all, Push is off on purpose and the keeper moves on.

The shared Push sender now makes its own single request instead of going through a client library. A send ends within five seconds, follows no redirect and reads nothing of the answer but its status. The request is held in tests to ones recorded from the library, signature included. About fifty packages leave the dependency list with it.

A Push notification can't be answered, so it no longer suggests replying LOCK in any language. It says to lock the vault in the app. The Telegram message keeps the suggestion.

The Push status the apps read before they offer the opt-in now comes from the alert service's own setting. It speaks for what the alert service sends, so while Push is offered the apps go on saying that warnings about a risky loan may not reach it, until the keeper's matching change. The record the keeper publishes about its own sender is no longer read; the table stays until a later step.

> Caveat: the keeper goes on sending its own Push notifications until its matching change is released. The alert service is published first, then the keeper.

_Committed 2026-12-24 00:34 UTC (79c665c98)._
<!-- assembled-fragment: agent-sends-push.md sha256=039f0b9278e0ccaed88341048793793ae9dc948244df8a4a9a4f8fd5446d64f3 -->

## Thread — Signed diagnostics requests, legal-hold operators and the active-loans card (PR #5169)

The people who may place, lift or change a legal hold on error-diagnostics records are now a list the owner sets in the agent service's own settings, as wallet addresses. A hold is a record this service keeps, so no network is asked who may change it. With no list set, or a list holding something that is not a wallet address, nobody may change a hold and the service says which of the two it is.

A signed request to erase diagnostics records, to check on an erasure or to change a legal hold works once. Sending the same one again is refused and changes nothing; signing again makes a new one. A legal-hold upload refused for its document can still be corrected and sent with the same signature. The reason for a hold and the note shown to a wallet are each one line of text, up to 300 and 1,000 characters.

The three routes share one limit per caller, like the service's other signed requests.

The active-loans card for Farcaster names every network it could not read, in its text and its picture. It says a wallet has no active loans only when every network Vaipakam is on answered; otherwise it gives the count as a minimum, or no figure when nothing could be read. It also says how many loans gave no Health Factor. The picture shows only the card's own words and the names of Vaipakam's networks.

> Caveat: the owner sets the operator list in the dashboard before the first legal hold can be placed. Each operator is an ordinary wallet with its own key, since a multisig or a timelock cannot sign the request.

_Committed 2026-12-24 03:45 UTC (1a7582c3a)._
<!-- assembled-fragment: agent-signed-diagnostics-requests.md sha256=b9a0bfe89c5ed13cddd575c1e512d811e3f4c78b3018262e47f6abaa7037fd03 -->

## alpha05 — the Alerts page says when push alerts are not offered yet (PR #5160)

When the alert service says push alerts are not offered, the Alerts page says "Push alerts aren't offered yet". It shows no switch and no channel to join. Telegram and the alerts inside the app work as before.

The paid push section then shows no fee and asks for no agreement. A wallet that agreed to a fee earlier still sees that agreement and can withdraw it.

The page follows the service's answer, so push alerts appear again as soon as the service offers them.

_Committed 2026-12-24 00:34 UTC (79c665c98)._
<!-- assembled-fragment: alpha05-push-not-offered.md sha256=71df48590545bf285bf91a441389fac612fd4c800b6f3fa2dad0ae38f9a7b3a6 -->

## Thread — Explain notification availability and retry service checks (PR #4991)

Settings distinguishes disabled setup, missing wallet access and a failed service check. Users can retry the read without signing or changing existing subscriptions. Activation remains off by default.

_Committed 2026-12-24 02:24 UTC (77abd6fa9)._
<!-- assembled-fragment: alpha06-alert-readiness.md sha256=027969e18ae2a76477c1ee07dc43b0368737a2126313f7ea33c96dc2e8948d79 -->

## Thread — Review local contact removals and wallet list changes (PR #4995)

Contacts can be searched by address or nickname and appear in name order. A removal shows the complete address before confirmation. Wallet list imports summarise additions, removals and nickname changes.

_Committed 2026-12-24 02:21 UTC (aac6cc905)._
<!-- assembled-fragment: alpha06-contact-review.md sha256=4285b7f89d152faec7d4af374cc1aa68224a138c0ea482bbae33db4215dffa42 -->

## Thread — Localise settings and market filters across ten languages (PR #4993)

Appearance controls, account settings shortcuts and market filters use the selected display language. Sort keys remain stable across language changes. Transaction explanations remain in English.

_Committed 2026-12-24 00:47 UTC (1531cfe08)._
<!-- assembled-fragment: alpha06-display-language.md sha256=b9e4e9e1371153a09877d3feb7fe403e5665f9c5a47380d4abd26e8984cf4638 -->

## Thread — Organise the guide by journey and preserve searches (PR #4996)

The user guide groups topics by journey and includes a searchable glossary and related articles. Returning from an article retains the search while the guide is open.

_Committed 2026-12-24 02:27 UTC (1a731dc25)._
<!-- assembled-fragment: alpha06-guide-navigation.md sha256=2a5eeada8f348bd6b7c0d8a0eacda9135c4d91c3d47fed4ab628cff7c854f370 -->

## Thread — Check offline layouts across eight viewport widths (PR #4990)

The browser regression suite can capture Home, Markets and the user guide with empty market data in both themes. It checks for page errors and horizontal overflow at eight viewport widths without contacting network services.

_Committed 2026-12-24 02:03 UTC (657dbb598)._
<!-- assembled-fragment: alpha06-layout-baseline.md sha256=18861b9bf21a69b6be8b53ed8c42c701da4b386f33d9675043f3852e386c7a41 -->

## Thread — Filter markets by asset and remember recent pairs (PR #4994)

Markets supports separate loan and collateral filters, multi-word searches across networks, symbols and addresses, and a list of recently opened pairs for the current tab. Browser storage failures leave watchlist changes available in the current view with an explanation.

_Committed 2026-12-24 02:36 UTC (e655ca89f)._
<!-- assembled-fragment: alpha06-market-preferences.md sha256=55664d8652a7fe0990c4c50248d1e83ad89e599370c814fed0bfec90e9969158 -->

## Thread — Retry unavailable market networks independently (PR #4997)

Users can retry a failed secondary market feed while retaining other networks. Requests for the same network share pending work. The release browser suite reports offline request counts, script sizes and DOM timing.

_Committed 2026-12-24 02:46 UTC (8493787ae)._
<!-- assembled-fragment: alpha06-network-retry.md sha256=7ef70e162bba67b26b6037894d369cb118737fcb88d63631070655d82c502cba -->

## Thread — Deploy plan reads the reward custody back, and a rehearsal compiles once

The configure phase of a fresh deploy switches on the platform's keeping of reward tokens and writes its record. The generated deploy plan still carried the older separate steps for the same thing, and the contract refuses a second activation, so a rehearsal stopped there. The plan now only reads the result back on every network: the Diamond reports the keeping as active, and the record names that Diamond and its holder. The testnet guide says the same.

A deploy rehearsal keeps its own compile index and names it through an environment variable. The storage-layout check builds the contracts for itself into its own folder, but the compiler let the variable win over the folder the check named, so the check overwrote the rehearsal's index and every later deploy script compiled the contracts again. That took hours in a rehearsal of three networks. The check now sets the variable for its own build. A real deploy never exports it and was not affected.

_Committed 2026-12-24 06:39 UTC (2aecb96bd)._
<!-- assembled-fragment: deploy-rehearsal-custody-and-compile-index.md sha256=5f3479620fc284cc7903baafd08411fba7aad921538f53c7817852eca91e1c53 -->

## Thread — A network key of its own for each service (PR #5165)

The indexer, the agent and the mesh watcher used to read each network through
the same stored address, so their use could not be told apart at the network
provider, and replacing the key of one meant replacing it for all three. Each
now names a stored entry of its own. The apps' read proxy already had its own.

Nothing inside the services changes: only which stored entry each setting
points to. The deploy check already looks up the entry a service's own
configuration names, so it keeps refusing a publish while an entry is missing.

The six new entries (agent and mesh watcher, on each of the three testnets)
have to exist before those two services are published, because the publish is
refused otherwise. The fresh-deploy guide and the deployment runbook list them.
A test holds the rule for every network with a deployment.

> Caveat: networks without a deployment keep one shared entry between the indexer and the agent; each gets its own when that network is deployed.

_Committed 2026-12-24 03:02 UTC (2284b58ea)._
<!-- assembled-fragment: ops-rpc-entry-per-service.md sha256=923761bd9a8bc405d02ae4e253d318cbcad8aff9b5d2cca94edaa834f5329997 -->

## Thread — Push alerts aren't offered yet, and the marker is an emoji (PR #5160)

Alerts reach people by Telegram, which is free, and in the app. Push alerts are not offered for now, and the app says exactly that. It no longer describes push as something this deployment fails to send.

One setting decides it. While it is off, nothing is sent on push by any of our services, a new push choice is refused, and nobody is charged for one. A push choice made earlier is kept, and the app says that nothing is sent on it for now. Anyone who has not linked Telegram is told that alerts reach them only in the app until they do.

A wallet that once agreed to pay for push alerts still sees that agreement and can withdraw it at any time. The fee itself is no longer advertised, and there is no button to agree.

The alert service also no longer needs the push signing key while push is off, so it can be published where that key does not exist. Turning push on later is one reviewed change that brings back both.

The site and the user guides say the same, in every language. On the alerts card, "Pick a picture" now reads "Pick an emoji", which is what the list shows.

> Caveat: someone who chose push and never linked Telegram gets no alert outside the app until they link it.

_Committed 2026-12-24 00:34 UTC (79c665c98)._
<!-- assembled-fragment: push-alerts-not-offered-yet.md sha256=9e3b0439fb2d4d917d641b4d22d6ed3883eb0790890e9b880719ab8f4ed17951 -->

## Thread — A deploy rehearsal's last step exports as a real deploy does

A rehearsal's last plan step exports the contract interfaces and the deployment records into the rehearsal's own copy of the shared contracts package. Three gaps stopped it there, none of them in a real deploy, which exports in place. The copy left out the package's installed dependencies and its error meanings; both deploy scripts now make the copy through one shared helper that takes the whole package and links the dependencies. And the records export looked for the launch list and the network gas table beside the rehearsal's records; reviewed files are now always read from the repository, and only the records come from the rehearsal. A real deploy exports the same files as before.

_Committed 2026-12-24 08:36 UTC (6b74dddcb)._
<!-- assembled-fragment: rehearsal-package-copy.md sha256=d6a4ac272c77c80eb4f1cf8dfe77e054eea4e46e094a1030d8de07fb993fe598 -->

## Thread — A provider's spent limit never holds a page to the RPC proxy (PR #5168)

The connected apps read a network through our read-only proxy and, when it can't answer, through the network's public endpoint. When the provider behind the proxy refuses a call with an HTTP error, the proxy answers with one too, and the app moves on.

A provider may instead refuse inside an ordinary answer, with an error code of its own. The apps move on from those as well, except for the few codes that mean a transaction was rejected or a user refused to sign. The proxy forwards reads only, so such a code can only mean that the read wasn't served. The proxy now passes it on as a failed read, and the app tries the public endpoint.

A contract's own refusal is unchanged: it is a real answer and is shown as one.

_Committed 2026-12-24 03:21 UTC (d65b97ffd)._
<!-- assembled-fragment: rpc-proxy-limit-answers.md sha256=a5edcfde2dcd41920e14e3a1c790368cf4f92890f65f63334ae813bc28fd9752 -->

## Thread — New app and guide text ships in English first (PR #5174)

Adding or changing text in the main app, the site or the user guides no longer needs the other languages in the same change. Until a text is translated, readers of the other languages see it in English, never an empty place or a key name.

One rule covers every surface: a text that is not translated yet is simply absent from that language's file, and the English is shown in its place. The app already fell back string by string. The user guides now do the same section by section, on the site, in its search, in the published copies and in the app's help sheets.

When an English text changes, its old translations are taken out by a command, so nobody reads a translation of something the English no longer says. A check refuses a guide or site change where that command was not run. The other checks still refuse a translation that is present and wrong: a text the English no longer has, a lost placeholder, a damaged marker, an empty value.

Twenty-seven guide sections and one app sentence had changed in English without their translations following. They now show the English in the other nine languages.

What is waiting for translation is listed in the summary of the checks on every change, and one command prints the list. The same command can refuse any gap; that is the gate to run before mainnet.

> Caveat: a small correction to an English text also takes its translations out, until they are made again.

_Committed 2026-12-24 08:56 UTC (f8a969ff0)._
<!-- assembled-fragment: translate-after-merge.md sha256=2f41b3b15849710a7f640dc4fd965f393c0b4f9952b58bafc7459c4b4aea3a67 -->
