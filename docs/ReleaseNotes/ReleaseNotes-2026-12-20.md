# Release Notes — 2026-12-20

No contract changes today. Most of the work went into the chain-only copy of the app, borrowings with several parts, and the keeper.

**Chain-only copy.** A copy of the app that reads only the chain, to be published on IPFS with each release so users can reach their positions when our hosting is down.
- It builds without any of our service addresses or provider keys. A CI job builds it twice and records its content address.
- It starts only on its own origin, carries its own page policy, works with browser wallets only and reads through the connected wallet.
- It carries the Terms it was built with and checks them against the chain.
- It handles NFT approvals left behind by a stopped step.

**Borrowings with several parts (alpha05).**
- A borrower can repay all parts of a borrowing in one step.
- Auto-refinance sends one pre-grace reminder per borrowing, which lists each part's own due date, and the reminders card says so.
- A borrow request can be due by a date instead of a term.

**Other app changes.**
- A lender's full-term offer can match shorter terms with "This term or shorter".
- Contacts are kept on this device only, and can be shared as signed lists of wallets.
- Claim-All no longer counts a leg it could not read.
- "Not on this network" is read only from the revert itself.
- The runner line now names the network scan, not the loan.

**Keeper and indexer.** The keeper can send from several wallets under one decider. Each keeper machine reports its own state, and the standby checks that it could take over. The indexer scans all three testnets every minute.

**Tooling.** The translations job keeps translations people wrote by hand.

## App: a chain-only build mode, first part (#4431, PR #4630)

The app can now be built as a copy that reads only the chain. That copy is meant to be published on IPFS with each release, so users can still reach their positions and the recovery page when our hosting is down.

The mode is selected at build time. It refuses to build if any of our own service addresses is set: the indexer, the agent or the read proxy. It also refuses any per-network provider address, so a copy that anyone can download carries no provider key. Instead it reads the public network endpoints the app already falls back to.

The copy routes on the part of the address after "#", because an IPFS gateway cannot send every path to the app. Its files are linked relative to the page. It installs no service worker and removes none: on a shared gateway address, those would reach other sites' pages.

The hosted app is unchanged. Still to come: the page security policy for the copy, the check that the copy contacts none of our services, the content-hash job, and the website line that states the current hash.

_Committed 2026-12-20 00:35 UTC (8656376ff)._
<!-- assembled-fragment: 4431-chain-only-build-mode.md sha256=bfb6c74459a5218f69aad5f4839ad8691da31ed0081b9149a765e842211f62c2 -->

## Chain-only copy: page policy and browser wallets only (#4431, PR #4633)

The chain-only copy of the app, the one that will be published on IPFS with
each release, now carries its own content security policy as the first
element of its page. It loads scripts and styles from the copy only, allows
no inline script or inline style beyond a hashed list, frames nothing, and
may connect only to the copy itself and the public chain endpoints of the
networks it serves.

To keep that policy without exceptions, the copy offers only wallets that
announce themselves in the browser (a desktop extension, or a mobile
wallet's own browser). QR-code connections and the hosted app's wallet
dialog are not part of the copy, and the disclosure line on every screen
says so. A phone browser with no wallet sees that line and a button to copy
the link, to open it inside a wallet app.

The Rate Desk's chart draws its own styles, so the copy shows a table of the
figures instead, each with the time it was read, and "unknown" where the
figure needs a service the copy does not use.

A new check, run on a built copy, refuses a page without the policy, any
bundle code that injects styles or names one of our services, and any policy
violation while the main screens load and a browser wallet connects. The
hosted app is unchanged.

_Committed 2026-12-20 04:10 UTC (55ba45f59)._
<!-- assembled-fragment: 4431-chain-only-page-policy.md sha256=53b3fb331f2bc4f9e87d939904120a7bcedf40afa25e5e4c6794d12118124dce -->

## Chain-only copy: a CI job builds it and records its content address

A new workflow builds the chain-only copy of the app on every change to the app, its shared packages or the Terms pages, then builds it a second time from the same commit and packs both builds into IPFS content-addressed archives. The job fails unless the two builds give the same address, so the address a reader is told can be reproduced from the source.

The copy no longer carries the hosting files the hosted app uses (`_headers`, `_redirects`); they mean nothing on IPFS, and the copy's own check refuses a build that still has them.

The job publishes nothing. It keeps the archive and a small record (address, commit, packing tool) as a build artifact for 90 days. Pinning the copy, and pointing a name at it, are owner steps taken by hand; when a copy is published, its address goes in the www release notes and on the anti-impersonation record (#4460).

Advances #4431.

The packer and a separate checker now each have their own pinned dependency tree (their own lockfiles, installed with no install scripts). The checker reads the archive without the packer, hashes every block against its address and requires the files inside to equal the build, none extra or missing; the job proves the checker refuses an altered build. The record now lists the tool versions, the archive's checksum and every file's checksum. The owner's publishing steps, which re-run the checker before pinning and point names only at that address, are written down in the procedures.

_Committed 2026-12-20 07:48 UTC (878c44584)._
<!-- assembled-fragment: 4431-chain-only-publish-job.md sha256=9547d9b9fe9606d3f2f89f4178e68678885300d7a6659881c4ca9695c1769d57 -->

## App: where the chain-only copy starts, and the line it shows (#4431, PR #4631)

The chain-only copy now checks, before it reads any browser storage or reaches a wallet, whether it has a browser origin of its own.

It starts at the root of its address: a subdomain gateway address, a local IPFS node, a browser that opens ipfs:// links, or localhost. Under a path such as /ipfs/<content id>/ it does not start. Such an address gives every piece of content on the gateway the same origin, so other content there could read what the copy stores. In that case the copy explains how to open itself at its own address. The copy never tries to recognise particular gateways.

It also does not run inside another page's frame, and it treats a frame whose outer page cannot be read as a frame. A page policy delivered in the HTML cannot forbid framing, so this check is in the code.

The copy's page has no inline scripts. It starts from its own boot file, which loads the app only after these checks pass.

Every screen of the copy states that it reads only the chain, through the user's wallet or public network endpoints. It also states that those endpoints see what the user looks up, that features needing our services are off, and that a mobile wallet's relay sees connection details but never the user's keys.

The hosted app is unchanged.

_Committed 2026-12-20 02:06 UTC (defa85254)._
<!-- assembled-fragment: 4431-chain-only-start-rule.md sha256=99d2c5f4c0e37c745d5bd3e14fde711172e97eeefea7ae0b6ee7d98c5c8734ee -->

## Chain-only copy: carries the Terms and checks them against the chain (#4431, PR #4639)

The chain-only copy of the app now carries the text of every Terms version
it was built with, and shows it on its own Terms page with the version, the
date it took effect and its full fingerprint. Every Terms link in the copy
opens that page, so a reader sees the exact text the chain's fingerprint
covers without leaving the copy. The build refuses to produce a copy if any
carried text does not match the fingerprint registered for its version.

When the Terms gate or a Terms notice asks a wallet to accept, the copy
first checks the version and fingerprint the chain names against the text
it carries, computing the fingerprint again from those bytes. Accepting is
offered only when they match. If the chain names a newer version than the
copy carries, the copy says it predates the current Terms; if the text does
not match, it says so. In both cases no accept is offered and opening a new
position is not available in that copy, while steps that end or protect a
position (repaying, adding collateral, claiming, withdrawing) do not wait on
the Terms, as in the hosted app. The send path refuses the same case, so no
other control can record acceptance of a text the copy did not show.

The check reads only the chain. The hosted app is unchanged: it still links
the marketing site's pinned Terms pages.

Beside the carried fingerprint, the Terms page shows the version and
fingerprint the chain records now, read like every other figure in the copy,
and says whether they match the text on the page (computed again from it),
differ, or belong to another version. If the chain's record cannot be read,
it says so.

_Committed 2026-12-20 06:34 UTC (e382e22eb)._
<!-- assembled-fragment: 4431-chain-only-terms.md sha256=717dc77eeb9f6a91c6fb6ed393e0446cd566f27a8537d67a2035ca9acca6dc85 -->

## Chain-only copy: reads through your wallet, token check not run (#4431, PR #4636)

The chain-only copy of the app now sends its reads to the connected wallet
first, when the wallet is on the network being read, and only what the
wallet cannot answer goes to a public network endpoint. A line on every
screen says which: reads go to your wallet first, or to a named public
endpoint, which sees what you look up. A page that reads another network
(a position looked up on another chain, say) names that network's public
endpoint on its own line once it has answered. A wallet that does not
answer a read within 15 seconds is passed over for that read, which then
goes to the public endpoint and is shown as such.

The copy does not run the independent token security check (its page
policy does not reach that service). A token outside the curated list is
therefore unverified in the copy on every network, including networks the
hosted check does not cover, and opening a position with it (posting
or accepting an offer, a match, a fill, a rental) is held back, with a
message that says the copy does not run the check and that curated tokens
can still be used. Steps that end or protect a position, such as repaying,
adding collateral, claiming or withdrawing, never ask the check and go
through as usual. The hosted app is unchanged.

When the wallet connects, leaves or switches network, the copy drops every
figure it had read and reads it again, so what the screens show came through
the source the line names. Before any transaction or signature, the copy
checks that the wallet is reading on that network and that no figure on it
was answered by a public endpoint since; if one was, it refuses by name and
offers to read everything again through the wallet.

The screens themselves start over at that moment too: every page under the
menu is rebuilt, so a form filled from an earlier read is filled again from
the new one rather than keeping the old figure. If you had typed into the
form, a one-line notice says the figures were read again and the form was
reset, so you can check them and fill it in again.

A step that was already under way when the figures were read again cannot
carry on with them. Each step remembers, from the moment you click, which
read it started in, and every transaction or signature it would ask for is
refused if the figures were read again since, with the message "The figures
were read again; start this step again." A transaction you had already sent
still finishes, and what it did shows on the new screen only once that
screen reads it from the network. A figure that arrives late from the
dropped read is thrown away rather than shown on the new screen.

The connected account is part of what the copy reads through: switching
to another account in the same wallet on the same network reads every
figure again, and a step started under the old account is refused. If a
step was stopped before it could put back a token approval it had given
the platform, the new screen says so: it reads that approval from the
network, shows what it stands at, and offers to remove it as a step of its
own, or to keep it. This holds for any approval a step gave before it was
refused, not only one it was putting back: a deposit or an offer that asked
for an approval and was then stopped before its own transaction shows that
approval on the new screen the same way. A wallet read that fails after the
copy started reading again is asked again through the current wallet, and is
never passed on to a public endpoint, so it cannot mark the new figures as
publicly read.

A read that was already on its way when the copy started reading again is never handed to a screen after it. The library under the app shares one request among everyone asking the same thing, so a new screen could otherwise take a late answer from the source it had just dropped; the copy now asks such a read again through the current source, and keeps no block-number answer between calls. An approval the copy could not put back is now shown on every screen whenever its cleanup failed, not only when the read-again stopped it, so an outage or a network switch during the cleanup no longer hides it.

An error a public endpoint answered with, such as a contract call that reverted, now counts as a public answer like any other: some screens turn such an error into a figure, so it is disclosed and refuses the send in the same way. A request that got no reply at all is not counted. Each recorded approval is now read under its own record, so an earlier record's answer never shows for a later one. A zero reading no longer clears the notice at all: the approval's own transaction may not have settled, or the node may lag, so the notice says it reads zero just now and asks the user to check their wallet before dismissing it. Pressing Remove clears the record only when a removal was sent and confirmed: if the removal's own read gives zero and it sends nothing, the record stays and the notice shows that zero reading with its Dismiss.

Three more paths now follow the same rules. The Rate Desk's match opens a loan without going through an offer review, so the copy now checks both matched offers' tokens before offering the match: a token outside the curated list holds the match back with the same message. Name lookups for addresses, which resolve on Ethereum, now go through the wallet first like other reads and are named on the screen when a public endpoint answered them. The VPFI token address and the claim checks the app keeps between refreshes are now dropped when the copy reads again, so a figure read from an earlier source is never reused for a withdrawal limit or a claim.

Three structural rules now hold these guarantees in one place each, so a later change cannot route around them. Every network client in the copy is made by one factory, which reads through the wallet first and counts and fences every answer, and every request to a service off the chain goes through one door that the copy refuses; a test walks every module the copy reaches and fails on any other client or network call. Every module-level memory of read figures is kept through one helper that starts it fresh when the copy reads again and drops a write from an older read; a test fails on any other module-level state that is not a constant or listed with its reason. And every step that opens a position is decided by one opening rule at the point of sending: in the copy, a transaction or signed offer that opens a position, including one inside a batch, is refused unless every token it opens with is curated, read from the step itself or from the chain by offer or loan id, never from what the screen showed. A step that asks for a token or NFT approval or a permit first asks the rule before that prompt, so the copy never asks for an approval it would then refuse to use. Steps that end or protect your own position are never held back by it, whatever their tokens: listing or selling a loan you lent, handing over or offsetting a borrowing, standing and exit instructions on a borrowing, and extending a loan on its own terms. A request to refinance your own borrowing is not held back either, when it keeps the loan's own tokens and you hold the borrower position, both read from the chain; any other refinance request is held like an ordinary offer. The rule's list of opening steps is checked against the compiled contracts, so a new opening step cannot be left out of it.

_Committed 2026-12-20 05:39 UTC (c01018190)._
<!-- assembled-fragment: 4431-chain-only-wallet-reads.md sha256=623733fbc72e244e5a971e87c7473402886e71cf91d38243659f1c6f78889936 -->

## App — Claim-All never counts an unread leg (PR #4774)

The Claim-All card batches loan claims with two other legs: pending
interaction rewards and free vault VPFI. If one of those reads failed, the
card already said it could not check that leg. But a read that failed after
an earlier success still held the earlier amount, and the card put that amount
in the batch while saying the leg was left out.

Each leg is now read as one of three things: an amount, a feature this network
does not have, or unread. A failed read is unread even when the query still
holds an earlier answer. An unread leg brings nothing into the batch, and the
card states that it was not checked and is not in the batch. A leg the network
does not have leaves without a line. A failed read is never shown or counted
as zero.

Closes #4643.

_Committed 2026-12-20 08:50 UTC (65b458737)._
<!-- assembled-fragment: 4643-claim-all-unread-leg.md sha256=00bbe443a7c5b1b0cfce1d994d89cf42eb64e64744a175ad98de983b4aa1910b -->

## App — "not on this network" read only from the revert itself (PR #4773)

The app hides a feature when a read shows the Diamond has no route for it.
That check looks at the revert's structure first (the Diamond's own
`FunctionDoesNotExist`), then fell back to matching the error's message text
for every error. For an error the viem library produced, the structural check
is already the answer, and its message can carry text a node wrote: a phrase
there could make a working feature look absent and hide it.

The text fallback now runs only for errors viem did not produce. A viem error
whose message merely quotes the phrase or the selector reads as "could not
read this now", never as "not on this network". The real revert, decoded or
not, is still recognised.

Closes #4645.

_Committed 2026-12-20 08:30 UTC (5420f5711)._
<!-- assembled-fragment: 4645-missing-route-text-fallback.md sha256=d5d788783d12d0bc89c5fc08f18ff38e9cdf54012e049a1baa34e06ea12029db -->

## Chain-only copy — NFT approvals left by a stopped step (PR #4772)

In the chain-only copy, a step stopped when the figures are read again could
leave an ERC-20 approval behind, and the copy already recorded it and showed a
notice to remove it. NFT approvals had no such record: a vault deposit or a
rental offer stopped after its approval left the platform approved to move the
token (or the whole collection) with nothing on screen saying so.

Every NFT approval send now goes through one module, which records the
approval against its step the same way the ERC-20 path does. The depository
deposit no longer carries its own approval code: an ERC-721 deposit still asks
for a single-token approval, and an ERC-1155 deposit the operator approval the
standard needs, now through the shared module.

The notice reads an NFT approval from the chain (the token's approved address,
or the operator flag) and says whether it is in force, not in force, or could
not be read. Removing it is its own step, started by its own click: it sends
`approve` to the zero address for one token, or turns the operator flag off,
then reads the chain again at the block the removal mined in and keeps the
record if the approval still stands. A record is never dropped by a reading
alone; only the removal or the user's dismissal drops it.

Records are kept per kind, so an ERC-20 and an NFT approval on the same
contract and spender never stand in for each other.

Closes #4730.

_Committed 2026-12-20 08:50 UTC (b26d4c245)._
<!-- assembled-fragment: 4730-chain-only-nft-standing-approvals.md sha256=63726d8a63c10d20aed888665a0fafbe918b23ea879c8575d0ef222001933863 -->

## alpha05: "this term or shorter" on a lender's full-term offer

A lender posting an offer with full-term interest can now tick "This term or shorter". The offer then also matches full-term requests for a shorter term: the loan runs for the borrower's term, and the borrower owes the whole interest for that term, which is less than for the lender's own. Someone who takes the offer directly still gets the lender's whole term. The review page shows the choice as its own row, and the list of what a match may do with the offer says it plainly.

The option is sent as the offer's lifecycle setting for both posted and signed offers, and only where it applies: a pro-rata offer or a borrower's request never carries it. A network whose contracts do not support it yet refuses the offer, and the app says so and asks the lender to turn the option off.

The "why isn't this matching" view now treats such an offer's term as the longest it lends for when the request is also full-term, and names the interest mode when a pro-rata request asks for a shorter term.

_Committed 2026-12-20 04:09 UTC (b6a65871f)._
<!-- assembled-fragment: 4733-term-or-shorter-alpha05.md sha256=6c42764115c7261b9f20f11c20e06301d445a998d2f9be5de3c849c4e5e1404c -->

## Keeper sender pool: one decider, several sending wallets (#4783, PR #4784)

Closes #4783.

The keeper sent every transaction from one wallet, one nonce after another. A
single send stuck at a low fee held every later keeper send on that network
behind it, and on a falling market those are the liquidations.

The keeper can now send its health-factor liquidations from a small pool of
extra wallets. One keeper still decides what to do, under the one-runner
lease; the pool only adds senders. Each loan is always sent from the same
wallet, chosen from its loan id, so two wallets never act on one loan. Every
other keeper step keeps the main keeper key. Each pool wallet has its own
send queue, is checked at a lease takeover like the main key, and gets its
own low-gas alert. The pool wallets are funded with gas only. Like the main
keeper key today, a pool wallet receives the liquidation incentive the
contract pays to whoever sends a liquidation, for the loans it sends; each
liquidation event names that wallet as the liquidator. Nothing moves those
incentives on automatically yet.

It ships switched off. It needs both the `SENDER_POOL_ENABLED` switch and the
`KEEPER_SENDER_KEYS` keys on the keeper machine. A pool that is switched on but
cannot be used sends everything from the main key, as before, and raises one
operator alert. The number of liquidations sent per network per run is now a
setting, `LIQ_MAX_SUBMITS_PER_TICK`, still 12 by default and at most 100. Each
wallet still sends at most 12 a run, so a higher figure is reached only across
the pool. On a network where the flash-loan discount route is switched on,
liquidations stay on the main key, the only one that route accepts.

_Committed 2026-12-20 10:14 UTC (d03eb96d8)._
<!-- assembled-fragment: 4783-keeper-sender-pool.md sha256=55ded52c5de86cc5263e5f7b104b00cf2be7096352c4215732011303d05a9efb -->

## Keeper machines report their own state, and the standby checks it could take over (#4795, PR #4800)

Closes #4795. Advances #4429.

The keeper runs on one machine at a time, with a stopped standby beside it.
Until now the only way to know which build each one ran, whether its updater
worked, or whether the standby could take over was to log in and read the
journals.

Each machine now keeps a private status row in the keeper's own database:
whether it holds the one-runner lease or was turned away (naming the holder),
the build it runs, the address it signs with, and when its updater last ran
and how that ended. The machine holding the lease raises an operator alert
when the standby says it is not ready or stops reporting, or when an updater
fails or stops running. Each alert clears once the problem is gone. A sent
alert means Telegram accepted it; whether anyone read it is checked by hand.

The standby gets a readiness check on its own five-minute timer. It reads the
lease without ever taking it, checks that its key signs as the same address
as the holder's, that each network's RPC answers for the right chain and that it has an RPC
for every network the keeper ran on in the last hour, that at least two RPCs
answer for each network's nonce takeover, that the indexer has settled on the
Diamond it names, that
its updater is running, and that its arming switches match the keeper's. It
records ready or not ready with every reason. When no machine holds the lease,
it alerts the operator that the keeper is running nowhere; it never starts the
keeper itself. A status command prints every machine's row and, per network,
the last scan of that network, the last send the RPC accepted and the last
skip with its reason.

Both switches, `OPS_STATUS_ENABLED` and `STANDBY_READINESS_ENABLED`, ship
off, and the readiness timer is installed but never enabled. Nothing here is
public, sends a transaction or moves funds. The new private table must be in
place before this code reaches a running keeper, since the keeper declines
every tick while one of its migrations is missing.

_Committed 2026-12-20 15:13 UTC (f97b08f14)._
<!-- assembled-fragment: 4795-keeper-machine-status.md sha256=a3a720264f022d012a43e1894726d7478d579062a21ab115bb0101669e0adc96 -->

## Translations job keeps hand translations and the file's register

The Translations workflow translated every string whose English had changed, even when the person who changed the English had already translated it in the same pull request. Its first such pull request replaced hand translations of the chain-only copy notice, and in German, Korean, Chinese and Hindi it switched from formal to informal address, out of step with the rest of each file.

The record a run writes now also names, for each language file, the English it was completed against and the file as that run left it. A run that fails for some languages still records the ones it finished, without moving the English record, so the failed ones are found again. The next run compares each file with the recorded version. A changed string whose translation was edited since then is kept as the person wrote it. The run's own output, including what a pending translations pull request carries forward, is not taken for a hand edit, so a second change to the English is still translated. Records written before this change name no language files, so for those a run reads from git how the file stood when the English was last fully translated. The same rule applies to the user guides, section by section. When the history cannot show that point, the run says so and translates as before.

Each strings request also carries the existing translation of the sections it touches as reference. The model is asked to match its form of address, tone and terms, and to keep the existing wording where the English meaning did not change.

Closes #4808

_Committed 2026-12-20 13:44 UTC (40875abab)._
<!-- assembled-fragment: 4808-translations-keep-hand-translations.md sha256=047cfc14e6faf25edd4d483ba16eb8f76a2b01522813437a3709a4b1303ba4e9 -->

## Thread — Contacts on this device (alpha05, part 1 of #4811)

The app now keeps a list of contacts: wallets the reader deals with, each under a nickname of their own. The list lives only in this browser on this device. Nothing about it is sent anywhere, the app keeps no copy, and Settings › Contacts says so first, together with the fact that clearing the browser's data removes it. Moving the list is the reader's own step: export it to a file and import that file elsewhere. A browser that refuses to store it keeps it for the visit only, and the page says that too.

Saving a contact checks the address the way the app's other wallet fields do. A broken checksum, something that is not an address, the zero address, the connected wallet and an address already saved are refused. So is an address that starts and ends like a saved contact without being it, with no way past, because address poisoning relies on exactly that likeness. A nickname used twice is allowed with a warning. An import shows every contact it would add and every row it leaves out with the reason before anything is saved.

The private offer ticket now offers the saved contacts beside its wallet field. Picking one fills the field; the field's own checks still run on what it holds. A typed address that is a contact is named, and one that only looks like a contact gets a warning to check every character. A private link's page names its maker by the reader's nickname for them, but only once the maker's signature is proven, so an unproven link never borrows a familiar name. Your private orders names the wallet each order is for the same way.

Advances #4811. Still to come: owner-signed shared lists (part 2), and one link per contact when an offer goes to several (after #4810).

> Caveat: the contacts card has unit and component tests; its browser end-to-end spec lands with part 2, which extends the same card.

_Committed 2026-12-20 14:53 UTC (b856af2f9)._
<!-- assembled-fragment: 4811-contacts-on-device.md sha256=b14221c50c5776b227b3b1f82b547f536f8f5fbbd964dad97b1a511b76462b76 -->

## Thread — Shared lists of wallets (alpha05, part 2 of #4811)

A reader can now make a shared list from their contacts: a name everyone it is shared with sees, and the wallets on it, each with the reader's nickname as a suggestion. The list is signed with the connected wallet as a message, never a transaction, and shared as a link, a scannable code or a file. The link keeps the list in its fragment, which the browser never sends, so no server holds a copy. Settings says before a list is made that anyone holding the link sees every wallet on it. Changing a list signs it again as a newer version.

Opening a list's link, or picking its file in the contacts import, shows one review before anything is saved. It says what a list is and that its owner has no say over the reader's funds, offers or loans. It states the list's name, who signed it (by the reader's nickname for them, but only once the signature is proven), its version and when it was signed, and how it stands against a list already kept: new, a newer version with the wallets added and removed, the same version, or an older one, which is refused. Each wallet says what importing does with it: added under a nickname the reader may change, already a contact (the reader's name stays), left out as a look-alike of a contact, left out as the reader's own wallet, or left out because the contacts are full. Only a list whose signature is proven can be imported.

The signature names no network and no contract. It covers the list's owner, id, name, version, the number of wallets, one hash of the wallets with their suggested nicknames (sorted, so order does not matter) and the time it was signed, under a fixed name of its own that no offer or transaction shares. So a list outlives any fresh deployment, and a relay cannot change a name or a nickname. A plain wallet's signature is checked without the network; a contract wallet is asked on the reader's network, and one that has no account there is shown as not confirmed and cannot be imported. A list only fills the picker: an offer sent to its wallets keeps its own record of them.

A list is identified by its owner and its id together, so a list signed by anyone else can never replace it. A damaged list, one naming too many wallets, one naming a wallet twice, two look-alike wallets, or its own owner is refused by name. A kept list can be forgotten on this device; removing a wallet from a list never changes an offer already sent.

Advances #4811. Still to come: one link per contact when an offer goes to several (after #4810). The browser end-to-end spec for both parts lands with this change.

_Committed 2026-12-20 17:03 UTC (ec2fdbceb)._
<!-- assembled-fragment: 4811-shared-lists.md sha256=9e9aba966245c84a1a2978d8e5a4dcab4c4ce8e1660fc536084d7631f653e4fd -->

## alpha05: the runner line names the network scan, not the loan (PR #4798)

The line under a borrowing's standing and exit instructions that says when the platform's automatic runner last reported now reads "Last scan of this network". The keeper reports each pass once per network, not per loan, so the old wording could be read as saying this loan was looked at, which the report does not show.

_Committed 2026-12-20 12:40 UTC (d67b1a3e4)._
<!-- assembled-fragment: alpha05-runner-scan-line.md sha256=7a7b2f39f317481e13ca1bc35df6664fde9373ae771ea2918d7cbd8115c41054 -->

## Indexer: all three testnets scanned every minute

The indexer's one-minute trigger now scans Arbitrum Sepolia and BNB Chain testnet as well as Base Sepolia, so a missed or early webhook on any trading testnet waits at most a minute for the next scan instead of five. The chains that get the faster scan are listed by name in one place; mainnets stay on the five-minute backstop until their cadence is decided at launch. Connected clients read each chain's scan cadence from the indexer, so their freshness windows follow the change on their own. Maintenance passes keep their five-minute cadence.

_Committed 2026-12-20 01:48 UTC (6736c0118)._
<!-- assembled-fragment: indexer-testnet-minute-scan.md sha256=40183c02d16653f59f3246c2b442fe13a2e0fa5732085e8d8120d0e83a4aa755 -->

## One pre-grace reminder per borrowing

A borrower whose loans are gathered into a borrowing now gets one auto-refinance pre-grace reminder for the borrowing instead of one message per part. It goes when the borrowing's earliest part comes within a day of its due date, and lists every part set to auto-refinance, earliest first, each with the hours left to its own due date and its own link. Parts already past their due date are counted on their own line, with a pointer to repay them before their grace period ends. Other parts it does not list (not set to auto-refinance, or not read that time) are counted too, so the message never implies it shows the whole borrowing when it does not. A part due years later is still listed.

Each part keeps its own due date and grace period, and the message says so. A later part whose window opens on another day gets its own reminder then. A loan in no borrowing still gets the single-loan warning as before, and so does any loan whose borrowing could not be read: a failed read never silences a warning.

The Telegram wording lives in the shared alert catalogue, so the agent renders it the same way as the Push message. The agent must be deployed with this change before the keeper sends the new reminder; until then its Telegram copy is refused and only the Push copy goes out.

_Committed 2026-12-20 01:58 UTC (41e616ee1)._
<!-- assembled-fragment: pregrace-by-borrowing.md sha256=0d4d5bd3c28b1094ddfd30e18c9a206a225f79797b2e7bcdbc16eb18619c41de -->

## Payment reminders card names the one reminder per borrowing (alpha05)

The Payment reminders card on the Alerts page now says that loans of one borrowing set to automatic refinance share a single reminder, which lists each loan with the time left to its own due date. Each loan keeps its own due date; nothing is merged into one shared date.

The reminder itself was already grouped by the keeper and rendered by the alert service. The in-app alert list is unchanged and still shows one row per loan, as the index writes it.

_Committed 2026-12-20 03:05 UTC (7fbbc4895)._
<!-- assembled-fragment: reminder-per-borrowing-alpha05.md sha256=c48a088864124ada30807fe68f0c82b5e80fe2d3263b7cb38b20402f559e90ae -->

## Repay all parts of a borrowing in one step (alpha05)

A borrower whose borrowing has two or more running parts can now repay all of them in one transaction from the position page of any part. The review reads every part at the same block and shows, for each part, what is owed now and the most it can cost by one shared moment, which never falls past the earliest grace end among the parts. It also shows the total, the collateral that comes back, what each lender receives, the wallet balance and the exact approval the step needs.

Before anything is signed, the app runs the whole batch as a dry run. When the approval does not exist yet, the dry run states the allowance it would have, so a part that would refuse is named up front. The repayment itself is one all-or-none batch: if any part refuses on chain, nothing is repaid. Any approval left unused is put back afterwards.

Only the borrowing's owner sees the step, and it pays from the wallet only. Paying from the vault, and paying on behalf of someone else, are not offered here yet.

_Committed 2026-12-20 05:49 UTC (609404635)._
<!-- assembled-fragment: repay-all-parts.md sha256=bde35354a68bd118c7f90501b1a07d2be62378b5101311407e89666a3f7561f9 -->

## Borrow request due by a date (alpha05 bridge)

A borrower posting their own request in alpha05 can now pick a date instead of a term. The protocol still stores a term in whole days counted from when a lender takes the request, so the app turns the date into two stored figures: the term is the whole days left to the end of that date, and the request's expiry is the end of the date less that term. A lender cannot take the request at or after its expiry, so every part taken is due on or before the date, plus any time the protocol is paused. Both figures are fixed from the chain's clock when the review opens, as every expiry already was.

The limitation is stated on the screen rather than hidden. Because the expiry falls within a day of posting, a part not taken by then lapses, and the rest has to be posted again, with one day fewer, after its own review. On the creator's own lapsed request that was posted by date, the offer page now offers to post the rest for the same date: it fills the borrow form with the amount not taken, collateral at the request's own ratio, and the same rate and terms, and nothing is posted until the borrower reviews it.

The date is the reader's local calendar day, the same rule the instant borrow and Auto-lend dates use. A date with less than a whole day left, or one past the longest term open on the network, is refused by name rather than given a different term. No contract changes.

A request due by a date is not offered the "take an open offer now" shortcut, because a direct take runs for the offer's own term and nothing on that route holds it to the date. Posting the rest keeps the amount range and smallest part a request allowed. A request is recognised as posted by date from any time zone; when the reader's zone differs from the poster's, the rest is due by the last day in the reader's zone that ends before the original cutoff, and the page says so.

This is a bridge until the contract change that sets the term at each fill lands; it advances #4734.

> Caveat: a request posted by date stays open for at most a day; the rest must be posted again each day until the date.

_Committed 2026-12-20 12:17 UTC (75309584b)._
<!-- assembled-fragment: request-due-by-date-alpha05.md sha256=7d685195b46fea7d30aca4a0a94aede1a591005707f75c1fce111493879cc68d -->
