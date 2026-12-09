# Release Notes — 2026-12-08

This day is mostly off-chain work for owners and anyone checking a position. Protected vaults get more controls. An owner can change the vault's change delay. Alerts now go out when money leaves a vault, when a wallet's delegation changes and when the vault code changes. The owner can see the vault's code version and keep it, and the protection screens say what the waiting period does not cover. Grace ends are read from the chain. Auto-lend can lend again what a running loan has already paid.

Anyone can now look up a position without a wallet, by link or by wallet address. A position token shows its network and number beside its id, and the website's "NFT verifier" is renamed "Look up a position". The rate curve's reference half is filled from the rate reference, the Protocol Console reads the switches it was missing, and the keeper gains a confidence-tier alert and partial liquidation between the due date and the grace end. The site adds a page on how the platform treats any token and a word check with a claim ledger. The old app host can now be retired.

## alpha05: change your vault's change delay, and the guardian's emergency path (#3281)

The vault code section on the Vault page now lets the owner set their own
change delay, the wait every later version change they ask for must pass. A
longer delay takes effect in the same transaction. A shorter one waits the
delay it replaces, then anyone may apply it; until then the section shows it
with its time, offers to apply it once due, and offers to keep the current
delay instead. Switching protected mode on, a lock or a new controller cancels
a shorter delay still waiting, and the review says so.

Every change is signed by the owner and sent to the vault code registry. The
finish card reads the registry back at the transaction's block, because a
withdrawn shorter delay leaves no event of its own.

The section also names the guardian's withdrawal of a version as the emergency
path: it is open only while the protocol is paused, and the section shows who
the guardian is, or says it could not be read.

_Committed 2026-12-08 07:14 UTC (6c1c9b47f)._
<!-- assembled-fragment: 3281-alpha05-vault-change-delay.md sha256=a546757c42038d60df76f7fce195b0e661e732e9b071842c1ead3fbe188e58ec -->

## alpha05 — your vault's code version, and keeping it (PR #4338)

The Vault page gains a section on the vault's code version. It states which version the vault runs, whether it follows the platform's current version or keeps one the owner chose, the vault's own change delay, and any request of the owner's still waiting. It reads the platform's code registry directly, so a proposed change to the vault code is stated as what it does to this vault: the vault moves to the new version, stays on the version it keeps, or falls back to the current version because its kept version is being withdrawn.

From the section the owner can keep the version the vault runs now in one tap, move a kept version to the current one, follow the current version again, cancel a request still waiting, or apply one whose delay has passed. Each signed choice reads the registry's signing details and the vault's signing count just before the wallet signs, runs the protocol's dry run, and only then sends. The finish card reads the registry's own events, so a request that waits a delay, a request cancelled and a request that lapsed because its version was withdrawn are each said plainly.

With protected mode on and no version kept, the section says keeping one is open. The home page shows a banner only when the owner has something to look at: a proposed change that would move their vault, a newer version while they keep an older one, or a request of theirs that is due. Every fact the app cannot read is said to be unread, never shown as none.

This advances #3422. The alerts on every channel when a version is proposed or withdrawn (the indexer table and the agent's fan-out) belong to the indexer and agent and are not in this change.

_Committed 2026-12-08 04:32 UTC (b6d19687d)._
<!-- assembled-fragment: 3422-alpha05-vault-code-version.md sha256=548705d99bba3eb4652effca9d4978ff69ffc8866009b57b6d6d5774b12eff67 -->

## Agent — owner alerts for a change to the vault code (PR #4348)

Closes #3422. Every vault runs the code its registry (the vault beacon) resolves for it: the platform's current version, unless the owner set the vault to stay on one. A new current version, or the withdrawal of a version, is proposed first and waits the registry's code delay, during which it can be cancelled. In an emergency, while the platform is paused, the guardian can withdraw a version at once. The agent now tells each vault owner of such a change before it reaches their vault, on the channels they use: their linked Telegram chat, led by their alert phrase, and Push when they opted in.

It reads the registry's events from the indexer's event history, which already stores every event of the platform's contracts in the same pass as its block, and only from blocks the indexer has finished. From them it keeps its own record of each change (migration 0149). A proposed new current version goes to every owner with alert settings and a vault on that network, saying what their vault runs now and either that it is set to stay on a version, so the change does not reach it, or that it will run the new one, with the one step that keeps the version it runs (a signature that waits the vault's own pin delay). A proposed withdrawal goes only to owners whose vault runs that version now, saying what it runs afterwards. From 48 hours before a new current version can take effect, a reminder goes to protected accounts whose vault is not set to stay on a version and has no pin change waiting. A cancelled proposal is announced to the owners the proposal reached, and a guardian's withdrawal to the owners whose vault ran it. Protected accounts are told first. A figure the agent could not read is said to be unknown, never guessed.

Nothing is announced about a proposal already past its date, or a cancellation or guardian step more than seven days old, so a first run or a new Diamond does not replay old news. An owner who turned vault alerts off, or has no alert settings on the network, is told nothing. Each owner is told once per message: a Telegram send refused for now is tried again on a later tick, up to five times, without repeating Push, which is tried once.

The pass ships off. It runs only while the dashboard var `VAULT_CODE_ALERTS_ENABLED` is set to "true", in an invocation of its own four minutes after the agent's main five-minute tick, with one budget for every network. At four owners per network per tick, one network reaches about 1,100 owners a day, so a seven-day proposal reaches about 8,000.

> Caveat: the alert wording is English only for now, like the other owner alerts.
> Caveat: the links go to the app's vault page (`/vault#vault-code`) on the agent's first configured origin. The code version section with the keep step is built in alpha05 (#4338); an origin without it shows the vault page only.
> Caveat: the operator chat's alert on every registry proposal (the mesh watcher's governance alerts, #3237) is not part of this change.

_Committed 2026-12-08 08:29 UTC (61d0f50d4)._
<!-- assembled-fragment: 3422-vault-code-change-alerts.md sha256=4c951cb3653d51bdae858abae899b2d50df692a9f1a473178a0d34d9f3f628d1 -->

## alpha05 — Say when outflow alerts are saved but not sent yet

The alert service now says, for each optional setting it keeps, whether it actually sends those alerts yet (#4340). The alpha05 alerts card reads that answer. When the service keeps the vault outflow choice but does not send yet, the card says no alerts go out yet, and says the choice was saved only when this browser saved one. When the service does not say either way, the card says that is unknown rather than implying alerts are flowing.

An answer of the wrong shape is not read as an answer, so the choice is not offered on it.

Advances #3434.

_Committed 2026-12-08 04:30 UTC (72dea6a27)._
<!-- assembled-fragment: 3434-alpha05-outflow-alerts-sending.md sha256=602e8a98ae6abca34384775685e8634ddb5994569e1b1cfdba2b272e252e2784 -->

## Indexer, agent and app — owner alerts for vault outflows and wallet delegations (PR #4340)

The agent can now tell an owner each time money leaves their vault. It reads the movements the indexer stores (only those the Diamond emitted): each `VaultOutflow`, and each `VaultGrantSettled` that took something, which is how a swap-to-repay lot or a listed item leaves the vault through a one-transaction allowance. For those, the message names the spender the allowance named and says that the chain's record does not show where the spender sent it. It groups them by owner and transaction, and sends one message per owner per transaction: what left, where it went, of what kind, for which loan or offer, and the transaction. It goes to the owner's linked Telegram chat, led by their alert phrase, and to Push when they opted in. It says nothing about whether a movement was expected.

Who is told is the owner's choice, stored with their alert settings: on, off, or the default. The default is on while the account is protected on that network and off otherwise. When protection cannot be read, the default sends. An owner with no alert settings on a network is not told. The app already sends and signs this choice; the agent now stores it (migration 0148) and offers it through `GET /thresholds/fields`, which also says whether the pass that acts on it is switched on. While it is off, the app shows the choice as saved but not sent yet, so it never presents a choice that sends nothing as working.

The agent also watches each wallet that keeps alert settings for an EIP-7702 delegation: since that upgrade, one signature can make a wallet run a contract's code, and that contract can then take any step the wallet can, including every step on its vault. When the delegate changes, the owner is told the contract it is delegated to, the one before, and what that means. A wallet first seen already delegated is told too. An owner who turned vault alerts off is not.

Both passes ship off. Each runs only while its dashboard var is set to "true" (`VAULT_OUTFLOW_ALERTS_ENABLED`, `DELEGATION_WATCH_ENABLED`). Each runs in an invocation of its own, two and three minutes after the agent's main five-minute tick, so neither takes the reminder pass's allowance, and each charges every step to one budget for that invocation before it runs it: whatever it cannot afford is left exactly as it was for the next one. Within that: about 40 stored movements and 5 owners per network per tick (a transaction with more owners is finished over the next ticks, each owner told once), and 20 wallets per network per tick for the delegation read, in one batched request after the endpoint has shown it serves that network. The pass reads only blocks the indexer has finished storing, so a transaction is never announced from part of its rows. A movement older than six hours is never announced, so a first run, a new Diamond or an indexer catch-up does not replay old news. Each channel goes on its own: a Telegram send refused for now is tried again on the next tick without repeating what already went, and Push is tried once per alert.

Closes #3434. The app warning before signatures, when the connected wallet is delegated, is split out to #4339.

> Caveat: the alert wording is English only for now, like the pre-grace warning.
> Caveat: the six-hour bound means a movement the indexer stores more than six hours late is never announced.

_Committed 2026-12-08 06:07 UTC (36adf2aee)._
<!-- assembled-fragment: 3434-owner-outflow-and-delegation-alerts.md sha256=5d704ef267af7cb57c7444fdf1ba68cd37fc81d42c4cab98868796a0b8a00e74 -->

## alpha05 — Grace ends read from the chain, and the term rows say they can move

After #3410, a grace end that falls in a network outage window moves later on-chain. This change audited alpha05 for #3525. Every grace end and "can be defaulted" verdict it shows already comes from the protocol's published loan deadlines, and none is worked out by adding the grace period to a due date.

Some review and receipt rows state only the grace term: offers, requests, the interest schedule and rentals. Those rows now add that a pause or a network outage can move the end later.

Advances #3525. The connected app, keeper and indexer parts of that card stay with their owners.

_Committed 2026-12-08 05:37 UTC (b6e277a23)._
<!-- assembled-fragment: 3525-alpha05-outage-aware-grace.md sha256=ade78e38e94941e7a23419d9cc8edaed89ac9511047505318cf3a19469153564 -->

## Indexer, agent and app — Telegram link status read from the alert service

The alert service (the agent Worker) has a new owner-only read, `POST /telegram/status`. For one wallet on one network it says whether a Telegram chat is linked and since when. It also says whether a removal or a chat change is waiting under protected mode, and when that takes effect. While the chat being removed has not yet received the notice, it says the wait has not started. The answer comes from the agent's Telegram state object, which is the one record alerts are sent from. It never names the chat.

The read is signed like every other alert request. The wallet signs a free message with its own headline, which names the wallet, the network, the time and the request key. The agent accepts each signed read once, and its age window is the same as for the other alert requests. The read is signed because whether a wallet has Telegram alerts is personal. An open read would also tell anyone when a protected owner's chat is about to change. A state object that cannot be read answers "status unavailable", never "not linked".

The connected app's Alerts card now states the link from this read. A "Check link status" button signs the read. The card then says the chat is linked, not linked, or that a removal or chat change is waiting until a stated time. Before any read, this browser's own record is shown only as unconfirmed ("this browser linked Telegram here earlier; check with the alert service"). After a read, the record follows the answer.

If the service cannot be reached or cannot answer, the card says the status is not known and shows nothing in its place. A test alert that reaches the chat still reads as linked at once, since the service found the chat to send it. That is the only optimistic state left.

The alpha05 alert channels page does the same. Its Telegram card has a check button and states the service's answer, with any waiting removal or chat change and its time. A failed read says the status is not known. The browser's own line appears only before a read or after a failed one, labelled as only what this browser did. A status answer also replaces what an earlier unlink answer said was held on that network.

Closes #3573

_Committed 2026-12-08 13:46 UTC (17ba96734)._
<!-- assembled-fragment: 3573-telegram-link-status.md sha256=3339ed1d1c598bff9f8be57fa61b72629c5f0dca7237ca506cfa2e80d6ba774b -->

## Thread — Protocol Console reads the remaining switches and bundles

The shared settings reader now publishes the switches and bundles the
Protocol Console still listed as not read: the risk-access gate, service
capacity posts, the keeper reward, collateral-sale listings and their
price margin, the full fee tariff, the depth-tiered loan-to-value bundle,
the internal-match liquidation bundle, the fee discount's VPFI price and
ETH price token, the recycling margin, the reward claim horizon, the lapse
schedule version in force and the reward reporter's configuration. Each
names the events that announce its change, so the indexer's snapshot
refreshes on them, and the Console reads them the same way from the
snapshot or straight from the chain.

The full tariff is shown as it acts: on only while its switch is on and
the network is the main VPFI network, which is what the protocol's own
getter answers. The claim horizon reads as off at zero, its deploy
default. The fee-discount price source is a value rather than an on or
off switch, so its switch row points to the settings list.

Both Consoles show them. The connected app's console has new rows and
two new sections (loan-to-value by market depth, and the VPFI fee tariff
and rewards), and the knob reference gained headings for the settings it
did not yet document. The alpha05 Console reads the switches it named as
not read and lists the rest under settings. What stays unread is said so:
tier-push spacing, the expected source chains (a list), each lapse
schedule version's window and gap (read by version), the reward custody
cutover and the discounted-liquidation switch (no read), the fixed
constants and keeper posture.

The indexer needs a redeploy to publish the new values in its snapshot.
Until then both Consoles see an incomplete snapshot and read the chain,
and say why.

Closes #3606. Advances #3180.

_Committed 2026-12-08 09:04 UTC (8a419ecc1)._
<!-- assembled-fragment: 3606-console-remaining-switches.md sha256=3c79c5cccccd90caf2643b145e27000fc82ad024344bdf9ba2cdda88639a81dc -->

## alpha05: lend again what a running Auto-lend loan already paid (#3631)

A loan made from your Auto-lend slot can pay part of what it owes before it ends: a part repayment, a rental day, or a sale made for a missed interest period. The platform holds that amount in your vault for the loan's claim. The loan page now offers to move it into your lending balance in that token, so your Auto-lend slots can lend it again while the loan runs. That balance is shared by all your Auto-lend slots lending the token, so any of them may lend it on its own terms, not only the slot the loan came from.

The app cannot read which slot a loan came from, so it asks the protocol's own dry run. The step is offered only when that dry run passes. A loan that is not one of your Auto-lend loans shows nothing new, and any other refusal (the slot's window has ended, the token is paused, an advance is open) is said in the protocol's words. The review states the amount held now and that the step moves everything held when it runs, says nothing leaves your vault, and notes that a keeper you let roll your Auto-lend loans may take the same step only where its operator has turned it on, which the app cannot see. A check that could not be read is said, with a way to try again. The result is read from the step's own record.

_Committed 2026-12-08 07:18 UTC (ff708ec07)._
<!-- assembled-fragment: 3631-alpha05-lend-again-held.md sha256=3a8a74c5a84489381d64b78901ae22d4193ad4659c7625a27f897d846fe43768 -->

## alpha05 — The term average beside the rate, and a second confirmation far from it

The offer and request form now shows, beside the rate, the rate reference's average for the lending asset and the chosen term. It is an average of what others' rates have been, not a guide or an expected rate. The line says how it is built: the 24-hour average and the long average, with the weight each carries for this term. When the reference is holding its last value, is out of date, reads an unusual market, has no average yet, or keeps no series for the asset, the line says so and shows no figure.

Before a posting is sent, the review asks the protocol where the rate stands against the average for its term. Inside the band, one line says so. Far above or far below, the review names the 24-hour, 30-day and 90-day averages, says what that side gives up, and asks for a second confirmation. Only after it does the sent offer carry the acknowledgement the protocol needs; the band never blocks a rate. If the band moved between the read and the dry run, the review reads the protocol's own refusal and asks the same question.

Advances #3715. The quartile band from the indexer, the choice to link a rate to the average, and the acknowledgement on edit, accept, Auto-lend and instant borrowing remain open on that card.

_Committed 2026-12-08 08:05 UTC (652881649)._
<!-- assembled-fragment: 3715-alpha05-term-average.md sha256=35825a8baa6db3d3df704a9b2ef0df6dfb20fd877672e220c1b8116121462c58 -->

## Indexer, agent and app — a position token's transfer approval on the loan page

The position token accepts an approval for one token at a time, and the approved address can move that position at once, with the collateral or the repayments it carries. The in-app inbox already records each approval as it is given. The loan page now also shows it while it stands: for each position token the connected wallet holds that carries a transfer approval, the page states the approved address in full, what that address can do, and when the approval ends (when the holder removes it, when the token moves, or when the holder locks their position NFTs). A "Remove approval" button clears it in one step, which asks the wallet to approve no one on that token.

The page reads the approval in force from the position token itself, so an approval given before the holder's latest lock, which the token no longer honours, is not shown. When the read fails, the page says it could not tell rather than showing no approval. A token the wallet does not hold is not read.

Advances #3721 (the app part; alpha05's row is that app's own).

_Committed 2026-12-08 03:47 UTC (15184f287)._
<!-- assembled-fragment: 3721-position-approval-on-loan-page.md sha256=3e0faa9f7ba30f01bdf277c51c15cea03e5ce59f1b98b1bb036c6fb5d74dda17 -->

## alpha05 — Observed rates reads the outside source from the chain

The Observed rates page in alpha05 now shows the outside rate source's average for each term, read from the chain when the page opens instead of from the index. Until now that half only said "not published", because the index still writes it that way.

For each term the page draws one line through the terms that have a figure. Below the line, each term has a row with its average, the 24-hour average, the longer average and the weight that blends them. A term the reference holds, finds stale or marks unusual is named in words, as is an asset with no rate series. Such a term shows no figure and leaves a gap in the line. A network that names no reference, or a failed read, says so and shows no figure.

This half no longer depends on the index, so it still shows on a build that has no index. The platform's own loans and the daily history are still read from the index, unchanged.

Advances #3751.

> Caveat: the index still writes the outside source's half and its daily history as not published. Filling them is the index's part of #3751.

_Committed 2026-12-08 09:23 UTC (56ab4370a)._
<!-- assembled-fragment: 3751-alpha05-rate-curve.md sha256=984e3e4749c68d01c29d4205641dc83a06d576d9a170d57447db97c7a9d564cb -->

## Indexer — the rate curve's reference half is filled from the rate reference (PR #4353)

The public rate curve has two halves, labelled apart: the outside-source term
average and the platform's own repaid-loan rates. Until now the index wrote
the first half as "not published" on every row. The hourly rate-curve pass now
reads the rate reference itself: it finds the reference from the Diamond, lists
the assets the reference follows from its series, and reads the term average
at each curve point (7, 30, 90, 180 and 365 days) and the market's unusual
state, all at one settled block through Multicall3. Each day's row keeps that
day's latest reading, so the history shows how the curve moved.

Each reference point now also states the long average the term average used
and its window in days, the unusual state, and the time and block of the
reading. The 90-day field is filled only when the long window really was 90
days, so a 60- or 30-day average is never shown under that name. An
unavailable term average carries no figure, only the weight setting.

What the pass could not read is a state, never a figure: no series for the
asset, no rate reference on the network, a reading the node did not answer, or
no reading recorded for the day. Rows written before this build took no
reading, and a migration relabels them "not recorded" instead of "not
published". A reading never overwrites the own-loans half, and the own-loans
pass no longer touches the reference half.

The reading's external reads are asked of the Worker's live subrequest
allowance before they are sent; when too little is left, the day keeps its
earlier reading. The new fields are additive on the wire, and the shared
reader fills them with null for an index that predates them.

An integration note, `docs/RateCurveIntegration.md`, documents the on-chain
read for integrators: the units, the states a reader must refuse to act on
(unavailable, and unusual or not known), the weight table and its delayed
change, that the figure adds no premium for the term and prices nothing on
the platform, and the public history reads.

Closes #3751 (the indexer half and part 3; the page is in the app's own PR).

> Caveat: one reading reads at most 40 assets; an asset the reference follows past that cap says "unread" for the day.

_Committed 2026-12-08 12:00 UTC (ebe858d5d)._
<!-- assembled-fragment: 3751-rate-curve-reference-reading.md sha256=50e87a0a479e7c95a52c51d84b6d41f342b7d6f929d5929ae025055b4da48135 -->

## For projects: how the platform treats any token

The site has a new page for teams behind a token or a collection, at /for-projects, in all ten languages and linked from the footer. It says what the platform reads about any asset (its price through the price guard, the depth of the market on the same network, and the keeper's confirmation, which can only hold a tier down), what each reading decides (what the asset is worth, the loan-to-value cap a new loan opens at, and which vaults may use it), and how an asset that is not liquid can still be lent or pledged when both parties agree.

Every For projects page shows one fixed statement from one component: anyone can use any token on the platform, and the platform does not list, review or endorse tokens or projects. The page gives no advice on pricing, token sales or rewards and makes no claim about demand.

Each claim on the page carries a row in the claim ledger, and every row is one the current Base Sepolia deployment carries, so the ledger check passes. The page is in the prerendered routes and the sitemap, and the plain-text index for language models lists it, with the fixed statement at the top of the published copy.

The three further pages (your token, your collection today, and building a collection that rents well) follow once the asset check page, the rental reader and the public rental feed they describe are live.

_Committed 2026-12-08 17:06 UTC (b818dcaaa)._
<!-- assembled-fragment: 3884-for-projects-any-token.md sha256=6c7f3308f7b163634de373b504b35e8e06a265d6d3fc36ac4f47ae1d7deeb7be -->

## Site — one word check and the claim ledger

The three wording checks the apps ran (the retired product label, the vault wording and the leverage wording) are now one check driven by a data file. Each rule in the file names its terms, the decision it comes from, what to write instead, the text it reads and the language it binds. The same check gains the site's own rules: no escrow, no syndicated loans, the instant market never called a pool, no trust or safety guarantees, no identity or country checks, and the rewards copy rules (never yield, income or price). The site's rules read its locale strings, its content pages and the text inside its components.

Files allowed to carry a refused term are listed beside the rules, each with its rule, its reason and its kind. Old wording waiting for a rewrite may only shrink: the count is held in the check itself, so adding one needs a reviewed change to the script. Text that must quote a term, such as the Terms saying the platform is not a custodian, is listed per file and per rule. An exception whose file no longer carries the term fails, so a fixed file cannot keep it.

The site now has a claim ledger: one file of the claims a page may make about a feature, for every language, each naming the feature, the cards that deliver it and whether it is true now or waiting. A page marks a claim by its id. A claim whose row is not true fails the build, an id with no row fails, and a row no page marks yet is reported. The rows are the ones the project kit design names: rentals, the check page, each link kind, each feed route, the access category, the integrator registry and the non-zero access wait.

Closes #3886

_Committed 2026-12-08 15:36 UTC (004883ea4)._
<!-- assembled-fragment: 3886-site-word-check-claim-ledger.md sha256=b97743cd432869c68282aaa07224d56e28cee4e984e28edb340ff75c367499ab -->

## Keeper: confidence-tier alert

The confidence-tier pass moves each collateral asset's keeper tier on chain, and a lower tier means worse loan terms for new borrowers. Until now nothing told an operator that a tier had moved, or that it had stopped following its evidence. The pass now has a read-only ops alert, behind its own switch (`LIQUIDITY_TIER_ALERT_ENABLED`, shipped off).

It reports two things to the ops chat. First, a change: the tier on chain differs from the one operators were last told of. It is read from the chain, so it reports what landed, whoever sent it, and never what the keeper only tried to send. The first tier the keeper sees for an asset is a baseline, not a change, and a post that fails, or one the ops chat is not set up to receive, is retried on the next run.

Second, a tier out of step with its evidence for longer than the rule needs to close the gap. Either the sale routes measure less and the step down (which the rule takes at once) has not landed after 6 hours, or both the sale routes and the chain's own measurement support the next step and it has not landed after the rule's own time at depth plus a day. The time is counted the way the rule counts time at depth, so a long gap between runs does not count and sparse runs never make a working keeper look stuck. This alert names what is keeping the keeper from sending, repeats every 24 hours while it holds, and is closed by one recovery message, also when the gap turns the other way. A tier held down by the chain's own measurement is not out of step, because the chain enforces that cap.

Each message states what the routes and the chain measured and the effective tier, and says when one of them is unknown. A change on a network whose tier-based opening cap is switched off says so, and that the liquidation threshold stamped on new loans still follows the tier. A run in which no route answered changes no out-of-step state. The alerts run in their own queue beside the run's tier work, so a slow ops chat never delays a tier change, and each starts only while it can still finish before the next run is due; an alert left over is assessed again on the next run. The state is kept in a new keeper-private table (keeper migration 0021), cleared with the rest when a network gets a new Diamond.

Closes #4075

_Committed 2026-12-08 19:23 UTC (95be8f802)._
<!-- assembled-fragment: 4075-keeper-tier-alert.md sha256=a07475f2ea2854e7fdce79837ae17d962b5dae559c84e270636be7917326071d -->

## Keeper: partial liquidation between the due date and the grace end

Since #4096 the contract lets a partial health-factor liquidation run until the loan's grace period ends, and a slice taken after the due date pays the late fee on the principal it retires. The keeper still tried a partial only while a loan was in term, so a loan past its due date but before its grace end went straight to a full liquidation, selling more of the borrower's collateral than the debt needed.

The keeper now tries a partial for the whole window the contract allows. Before sizing it reads the contract's own loan clock: the effective due date and grace end (a pause moves both later), the latest sequencer outage (no late fee runs for time a borrower could not act in), and the late-fee schedule. Past the due date it sizes the slice for the late-fee rate the slice will pay: the same sale proceeds retire less principal, so the slice is a little larger for the same health factor. In term nothing changes: the rate is zero and the sizing is the one used before.

The rate is taken two minutes ahead of the read, at the moment the partial is likely to land. The rate only rises with time, so a slice sized for the later moment still restores the health factor if it lands earlier, and a loan whose grace end falls inside those two minutes is treated as past it and goes to the full route. When any of these reads fails, the loan is skipped for that tick rather than sized against a date or a rate the chain may not hold it to.

The date and rate arithmetic is the contract's, written once in the shared loan clock module and pinned by tests to the contract's figures: nothing on or before the start, 1% on the first late day, 0.5% more each further whole day, capped at 5%, with the start moved by the part of a sequencer outage that falls after the due date.

> Caveat: the in-term sizing figure is the keeper's existing conservative one; the late fee is added to it, not re-derived from the live incentive and handling fee.

Closes #4110

_Committed 2026-12-08 19:06 UTC (6652703f5)._
<!-- assembled-fragment: 4110-keeper-partial-late-fee.md sha256=fe1ca535245c6f9067df01fd4d628be00957b5c54dc2986fecf537379a25e5f6 -->

### App: a warning before signing from a delegated wallet (#4339)

A wallet that has signed an EIP-7702 authorization runs another contract's code on that network, and that contract can take any step the wallet can, including every step on the wallet's vault. The connected app now reads the wallet's code on its network on every page, before anything is signed. When the wallet is delegated, a warning at the top of the page names the contract it is delegated to, says what that contract can do, and says that Vaipakam never asks for a delegation and does not know this contract.

When the code cannot be read, the app says that whether the wallet is delegated is unknown, and never treats it as not delegated; the same holds for a wallet on a network the app does not serve, which can still be asked for a signature. Until the first read answers, a quiet line says the check is running and asks the user not to sign unless they know the wallet has no delegation. A delegation already seen stays shown through a failed refresh. The read repeats every 30 seconds, so a delegation set or removed in the wallet shows up without a reload.

The app never asks for a 7702 authorization, and a test checks that no app source asks for one. Vaipakam keeps no register of delegates an owner chose, so every delegate is shown as one Vaipakam does not know. The agent's delegation alerts (#3434) are separate and unchanged.

_Committed 2026-12-08 10:06 UTC (39230d7c1)._
<!-- assembled-fragment: 4339-wallet-delegation-warning.md sha256=c98bff16a1a6fbdb8016175dce3d2afc328fc0fb326726865979dd2b1bf6ba38 -->

## alpha05 — a control scrolled into view no longer lands under the sticky actions

On a phone, a review's Confirm and Cancel stick above the bottom bar, and the header sticks at the top. The page's scroll padding covered only the bottom bar, so a control the browser scrolled into view (by focus, an anchor or a click) could stop underneath the sticky actions or the header, where a tap reached the bar instead of the control. The shell now measures the sticky actions, as it already measured the header, and the page's scroll padding includes both.

This also settles two intermittent phone failures in the end-to-end suite (the deposit's "Remind me later" and the escape withdrawal's Change and Cancel), whose clicks landed on the sticky bar.

Closes #4355

_Committed 2026-12-08 12:49 UTC (e2bc58753)._
<!-- assembled-fragment: 4355-alpha05-sticky-scroll-padding.md sha256=f4779a64b072e5a9fe0d33de33f81bf9c6a896dd46ac2786f1a05e69d53f76a7 -->

## Indexer, agent and app fixes — a public position lookup by link or wallet (PR #4363)

The old NFT verifier is now the app's public position lookup: a read-only page anyone can open without a wallet, under "Look up a position" in the menu, at /lookup. It no longer has a token-number box. Token numbers repeat on every network and on every NFT contract, so a number alone could not say which token someone was offered. The page has one paste box that takes either a token link from a marketplace or block explorer (OpenSea, Magic Eden, Rarible, the Etherscan family and Blockscout), read into network, contract and token number, or a wallet address, checked against its EIP-55 checksum when it carries one. A link to any contract that is not the Vaipakam position contract gets a red "Not a Vaipakam position" verdict that names the contract it points to beside ours.

A pasted wallet (/positions/wallet/<address>) lists only the Vaipakam positions it holds, on every network this site serves (mainnets on the live site, testnets on the test site), one card each with the side, status, loan and lock. Candidates come from the indexer's holder records, and each is checked on chain before it is shown, in one Multicall3 aggregate per network through the app's read transport, never the visitor's wallet. Each network gets one line: a count, "none", or "Couldn't check <network> right now". A network that could not be read, or whose list was cut short, is never shown as empty, and "Our record shows no Vaipakam positions held by this wallet on any of our networks" appears only when every network answered in full. Every negative is stated as what the indexer's record shows, never as a verdict on a token: a token offered from the wallet is checked by pasting its link. The page states that the indexer can trail the chain by a few minutes, with each network's current lag when it can read it, and that a position received in the last few minutes may not be listed yet, so a single token is checked by pasting its link.

The full check of one token lives at /positions/token/<network>/<id>, which the position page links to, and shows the holder's full address with its start and end marked. A token on another network names its loan and that network instead of linking to a loan page read from the connected one. The old /nft, /nft/wallet/<address>, /nft/<network>/<id> and /nft-verifier links redirect to the same views, and the old /nft/<id> lands on the network reads target. The page carries one plain line: Vaipakam never asks you to connect a wallet or sign anything to look up a position, and a lookup page that does is fake. The /lookup page stays listed for search engines like the old /nft page; its results, under /positions, are not, since they are an unbounded set of thin pages. Pasting the same wallet or link again re-runs the check, which is how a visitor retries after "couldn't check" or "too many checks".

Because the wallet check makes the two indexer holder routes callable by anyone, both now carry a per-IP budget of 60 a minute that fails closed like the other limiters, and a 200 answer is kept at the edge for 30 seconds per address, network and page. Pages are bounded (200 rows each, three pages per route per network on the app side, 100 tokens checked per network). When the budget is spent the page says "Too many checks, try again in a minute".

> Caveat: a position received in the last few minutes, or one that changed hands within the 30-second edge cache, can be missing from a wallet's list until the indexer catches up; the page says so. The marketing site's menu and user guides still say "NFT verifier" and link to /nft, which redirects; they move in their own change.

Closes #4358

_Committed 2026-12-08 17:44 UTC (61e14d89c)._
<!-- assembled-fragment: 4358-public-position-lookup.md sha256=0b1e72b663ad80f8e45c5cbc243d066688fcff75541d94ab2cf99ffc488fd38f -->

## alpha05 — a position token's network shown beside its id (PR #4367)

From the fresh deploy, a position token id starts with its network's chain id
times ten billion, so Base token 57 is 84530000000057. alpha05 now writes such
an id in full with a short form beside it, "84530000000057 (#57 · Base)", on
the repayment and give-away receipts, the position-token approval card and
the alerts page.

The short form comes from the one shared rule in the platform library and is
shown only when the id carries the network it was read on. An id from another
network, or one from before the network prefix, is shown in full alone and
never relabelled. Ids stay big integers or decimal strings throughout, so no
id is rounded.

_Committed 2026-12-08 18:07 UTC (b13061a32)._
<!-- assembled-fragment: 4365-alpha05-position-token-label.md sha256=f5735a3015d17e535b001176a605d8deefa9dffdd617080a9128779454edb7cd -->

## Indexer, agent and app — a position token's network and number beside its id (PR #4374)

From the fresh deploy, each network's position token ids start at its chain id times ten billion, so Base token 57 is 84530000000057. Ids then never repeat across networks, though they are long. The app now shows the short form, "#57 · Base", beside the full id. It appears on the position lookup's cards, on a token's own check, and on the position row of a loan's page.

The short form appears only when the id's network is the network the app read it on. An id below ten billion carries no network and shows its full id alone, as does an id whose prefix names another network. The full id is never replaced, because it is what a marketplace or explorer lists. Ids are handled as big integers or decimal strings throughout, never as plain numbers.

Today's testnet Diamonds and the test Diamond mint ids from 1, so nothing visible changes until the fresh deploy sets each network's base.

Part of #4365.

_Committed 2026-12-08 19:29 UTC (1f20d7a1d)._
<!-- assembled-fragment: 4365-position-token-short-label.md sha256=d67a8b654c4cfac7a40afe4e22403df52acaab9f387357adf1da851eb55f5b6e -->

## Website — "Look up a position" replaces the NFT verifier name (PR #4375)

The marketing site's Verify menu and footer now name the app's public position page "Look up a position", in all ten languages, and link to its new address on the app (`/lookup`). The old name suggested a separate checking tool; the page is a plain, read-only lookup inside the app, and opening it never needs a wallet.

The user guide's chapter on it is rewritten in both Basic and Advanced modes and every language. It explains that you paste a position link or a wallet address, that no wallet connection or signature is needed, that the record shown can trail the blockchain by a short while, and that a page asking you to connect or sign in order to "verify" a position is not ours. The chapter's anchor moved from the old verifier name to the position lookup name.

The whitepaper's mentions of the page use the new name too.

Closes #4366

_Committed 2026-12-08 19:49 UTC (ccda19e43)._
<!-- assembled-fragment: 4366-www-position-lookup-naming.md sha256=d490d6a84d16c8cbab63a87bed871cb5e0aa078a3c95cc5accd1f58ab70a0dd0 -->

## Indexer, agent and app — the old app host can now be retired (PR #4372)

The old connected app at defi.vaipakam.com was still serving, only because two sets of links pointed at it: the user guide's ten recovery-page links and the agent's notification and Frame links. Both now point at app.vaipakam.com, so the old host can be redirected there path for path.

The new app answers the old host's link shapes. The old app put its pages under `/app`, so `/app` now opens the home page and `/app/<page>` drops the prefix and opens the same page, keeping its query and anchor. Old aliases such as `/app/nft-verifier` still work. The Terms gate lets `/app/<page>` through only where `<page>` itself is let through, so the prefix does not open any page the gate holds.

The agent's first allowed origin is now app.vaipakam.com. Every deep link it builds (loans, the vault, vault protection) is a page the new app serves. The wallet Frame's drill-in now opens the public position lookup for the wallet it just checked, under the label "See these positions", with no "verifier" naming.

The user guide's recovery links move with the host retirement. They waited because the old recovery form kept its pending-recovery marker in that site's browser storage, which the new site cannot read. The old form signs each recovery with a 30-minute deadline, and the redirect turns the old form off. So 30 minutes after the switch, no old recovery can still go through. In the leftover case, someone signs a recovery on the old host and a second one on the new host within that window. Both share a nonce, so whichever mines first wins and the other reverts, costing its gas. The switch should be made at a quiet hour.

The redirect itself is an owner step in Cloudflare and is not part of this change. defi. and alpha02. stay on the agent and indexer origin lists until the redirect is live.

Closes #4370

_Committed 2026-12-08 19:23 UTC (1761de138)._
<!-- assembled-fragment: 4370-retire-defi-host-links.md sha256=44476f5b647182e15c55e541a62158913119c13549bc29ad72ba7495869507d7 -->

## Brand — stacked logo on the boot screens, the sign-in card and link previews

The brand files are replaced with the owner's new set. The horizontal logo
(mark beside the name) stays the default in every header. The stacked logo
(mark above the name and the "Vault-to-Vault" line) is now used where a
single centred mark reads better: the loading screen of the connected app
and of alpha05, the alpha05 sign-in card, and the picture a chat or social
app shows when a link to either app is shared.

The marketing site gets the same new horizontal, stacked and icon files, and
its stacked PNGs are re-rendered at 1200 by 1032 from the new artwork. Every
PNG is rendered here from the vector files, so none carries embedded content
credentials. The icon's description now reads "A shield-shaped vault forming
the letter V", with ", for dark backgrounds" on the dark one.

No behaviour changes: this is artwork, two image tags on each loading screen,
one on the sign-in card, and the link-preview tags.

_Committed 2026-12-08 14:44 UTC (b967b134b)._
<!-- assembled-fragment: brand-stacked-logos.md sha256=75252390af9a4e41d99683204f45ef8dc86ee72dd6b4b6f75824ab156e65acb0 -->

## Indexer, agent and app — the protection screens say what the wait does not cover

The protection offer at the first deposit and the Vault protection page now
say, in the same words, that the withdrawal wait covers withdrawals from the
vault and does not hold a holder's positions. Without the position NFT lock,
anyone with the wallet's key, or an approval it signed, can move a position at
once with the collateral or the repayments it carries. Switching protection on
also locks the position NFTs unless the holder unticks it, as a separate
approval, and unlocking waits the delay. When neither protection nor the
position NFT lock is on, the same key can open a position with the vault's
money and move it, so the wait does not keep that money either.

The emergency lock card now says that locking the vault also locks the
position NFTs, and the card shown while the NFTs are unlocked says plainly what
anyone with the key or an approval can do with them. The page's opening line
no longer says a stolen key "does not mean stolen funds", which was not true
for positions; it now says payouts wait the chosen delay so there is time to
cancel one the holder did not ask for.

The wording was settled by the design ruling on protection as a choice and
reviewed by Security. Translations are in the nine app languages. No step
changes. Withdrawal-limit screens will carry the same sentence when they are
built.

_Committed 2026-12-08 03:47 UTC (9703152cf)._
<!-- assembled-fragment: positions-disclosure-protection-copy.md sha256=7c3533a6d9fa1a4c73f3a948fcebb2ccc03884fbeea9fecc70fcb42c75f06ca4 -->

## Site — how to check a position, without a wallet (PR #4364)

The Security section of the public site now says how to check a position:
"To check a position, open it in the Vaipakam app at app.vaipakam.com.
Viewing a position never needs a wallet connection or signature." The
address is a link to the app. It is read from the same app-address helper
the rest of the site uses, so the text and the link follow the app host
together. The line is in every language the site ships.

The line comes from the work against fake NFT pages. A fake "verify your
position" page needs a wallet connection or a signature to do harm. Opening
a position in the app never asks for either, so the line gives readers a
test they can apply. There is no separate verifier page to point to, by
owner decision, and the top menu is unchanged.

Only the public site changes. Nothing in the app or the contracts changes.

_Committed 2026-12-08 15:06 UTC (aa787b55b)._
<!-- assembled-fragment: www-verifier-warning.md sha256=1aa938369a556946bc54cdcc43dce6ef25cb778d96fc7fd64e680abf12b86450 -->
