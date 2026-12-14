# Release Notes — 2026-12-13

No contract changes today. The work was in the apps, the website and operations.

**alpha05 keeps working when the index is down.**
- Claims, signed-order cancels, the offer book and a wallet's history read the chain when the index can't answer.
- The app can read a second index when the first can't be trusted.
- The offer book says where the index disagrees with the chain.

**Run it yourself.**
- When the platform's automatic runner is late or stopped, a party can send an overdue loan step from the loan page. This covers payments, a rental's rent, the top-up and the borrower's own exit instruction.
- Keepers the platform stopped are shown, and a replacement can be added.

**Cash-out in alpha05.**
- A listed loan can be bought from its offer page.
- "Sell now" lists every buyer.
- Keeping or changing a vault's code version stays open during a pause.

**Website and operations.**
- New support and official-contacts page, and a public incident page. The incident page says how a restart works on test networks.
- One published support address.
- The site's lead line is now "Fixed Rate. Fixed Term. Your Own Vault."
- A daily certificate watch looks for look-alike domains.
- The keeper names the six-hour grace behind its NFT listing pass.

## alpha05 — buy a listed loan from its offer page (PR #4440)

A lender who lists a running loan for sale creates an offer that another
lender takes. alpha05 used to send a buyer elsewhere for that kind of offer.
It now lets the buyer take it on the offer's own page, through the same
reviewed accept flow every other offer uses.

Before anything is signed, the page states the loan for sale from the chain's
own reads: the borrower, the principal outstanding, what the borrower owes now,
the collateral held, the health factor and loan-to-value, the due date and
grace end, interest owed to earlier holders that is paid to them first, the
seller's own unpaid interest (which becomes their claim at the sale and keeps
growing until the fill), funds
held for the lender that move with the position, and an open advance with what
it is owed. Where a figure cannot be read, it says so.

The review adds the sale's own lines: the buyer pays the principal and no
initiation fee, the listing's rate against the loan's, and the most the seller
can be asked to top up for a higher rate, from the listing's recorded floor (or
that no limit is recorded). It states every term the signature binds: the
loan's own term, how interest is charged, the schedule, partial repayment and
the listing and parallel-sale terms. The signature binds the running loan's
principal, term and collateral as reviewed, which is what the protocol checks
for a sale. The position bought is named by its loan, because the sale mints
the buyer a new position token. The route is re-checked before signing, and a loan
that changed or stopped running in between holds the review. The receipt
states what the transaction measured: the position now held and what was paid.

The review also states the interest the loan pays from now to its due date
and the treasury's share of it at the rate fixed when the loan opened, and
its "what happens if" section tests a price fall against the loan's own
liquidation ratio.

The page states the facts and does not recommend buying.

_Committed 2026-12-13 11:02 UTC (11c44418a)._
<!-- assembled-fragment: 3760-alpha05-buy-listed-loan-sale.md sha256=9d15e9291a10731b26fc8136e284d6474f37919706c2a7deb1c14ee4838f31be -->

## alpha05 — Sell now lists every buyer and sells through the lender's one door (PR #4419)

The "Get cash from this loan" door used to offer one buyer for "Sell now": the
first Auto-lend that would take the loan over at face value, or else the first
standing buy offer. It never looked at Auto-lends that buy existing loans at
their own price, and it chose for the lender.

It now reads every kind of buyer the protocol's cash-out door knows: Auto-lends
with the takeover consent, Auto-lends that buy loans, and standing buy offers.
It asks the door's own preview what each one would pay into the lender's vault
now, and lists them by that figure, with who each buyer is, what it costs in
interest difference and any held funds that move with the position. A buyer
that would refuse is listed with the protocol's reason. When there are more
candidates than the page reads, it says the list may be missing one.

The sale is one transaction through the door's `sellNow`: it tries up to eight
buyers in the order shown and stops at the first that pays at least what the
best one paid in the review. If none does, nothing moves. The review names the
first buyer, the least the lender receives, and how many others are tried. The
receipt states what the transaction measured into the vault.

The page states the figures and does not recommend a buyer.

_Committed 2026-12-13 05:33 UTC (7e4c398e5)._
<!-- assembled-fragment: 3760-alpha05-sell-now-every-buyer.md sha256=9c66e5a2f55683ea0b052801d93547d1e8f28118a1fcc43b78532893c28fb60f -->

## Indexer, agent and app fixes — the incidents page states how a restart works on test networks

The incidents page said a pause other than the automatic one is lifted through the platform's timelock after a restart delay of "48 hours by default". That is the main-network rule, but on today's test networks the admin can restart at once. Under the disclosure rule a deployment's own configuration that changes what a user may rely on is stated, so the page now says the delay is at least 48 hours on main networks and that on test networks the admin can restart at once.

The page is English-only, so there is no translated copy to change.

Advances #4324.

_Committed 2026-12-13 17:45 UTC (4f012dd6f)._
<!-- assembled-fragment: 4324-incidents-restart-on-test-networks.md sha256=cead292373166256b02a7bfb4c9daf2396ba0490b1ce154168647b9d5dcfa698 -->

## Site — support and official contacts page, public incident page

Two new pages on the site, linked from the footer.

**Support and official contacts** (`/support`) names the one support
channel, helpdesk@vaipakam.com, which the Vaipakam team reads. It states no
hours and no deadline: we aim to respond. It says what to include in a
request, that nobody should ever send a recovery phrase or a private key,
and that support cannot reverse a transaction, pause the platform, or move,
freeze or return funds. Security problems go to security@vaipakam.com. It
lists the only official contacts (the site, the app, X, Discord and the two
email addresses) and says we never write to anyone first and never ask for
a recovery phrase or a key. The footer reads its X address from the same
list.

**Incidents** (`/incidents`) states where incident updates appear, what a
pause stops and what stays open (repaying, adding collateral, the time
given back to every open loan, and the escape withdrawal after a long
pause), what does not move during a pause, what an asset pause does, how a
pause ends (an automatic pause at the end of its window; any other only
through the timelock after its restart delay), how to check that a message
is official, and that a report of each incident is published there once it
ends. It states rules only and promises no safety; the operators' own
response steps stay private.

Both pages are in English for now, with the translation notice in other
languages.

Advances #4324.

_Committed 2026-12-13 14:08 UTC (96177e47e)._
<!-- assembled-fragment: 4324-support-and-incident-pages.md sha256=c4b9588338b8bfe6171c66c332e99991aa8ed4b4d1c82316e80b95eebf6f3986 -->

## alpha05 — keeping or changing your vault's code version stays open in a pause (PR #4415)

Closes #4377

The vault code panel in alpha05 used to refuse a request to keep, update or
stop keeping a code version while the platform was paused. The platform's
rule says the opposite: a version choice is a safety setting, so it stays
open during a pause, and the vault code registry does not check the pause
for these steps.

The panel now offers the choice during a pause as it does at any other time.
Its review says the platform is paused and that the change stays open. The
other refusals (a locked account, a cool-down, a change already waiting) are
unchanged, and the protocol's own dry run still checks the signed call before
it is sent.

_Committed 2026-12-13 04:11 UTC (8f8614b00)._
<!-- assembled-fragment: 4377-alpha05-vault-pin-open-in-pause.md sha256=983d0816659ccea666b3617314d8a382f75dbbf485144fd4021caedeb4726c07 -->

## alpha05 — keepers the platform stopped are shown, and a replacement can be added (PR #4416)

Closes #4378

The platform can stop a keeper address for every account. A stopped keeper
can take no step, and it no longer counts toward the five keepers a wallet may
approve, though it still takes one of the list's ten places until it is
removed.

alpha05's keeper settings now read that stop for each keeper on the wallet's
list. A stopped keeper is marked on its row, its actions are no longer offered
for change (removing it still is), and the count of approved keepers counts
only the live ones. Approving a new keeper is offered while fewer than five
live keepers are approved and the whole list has room; the page says which
bound is reached when one is. Where the stop could not be read, the keeper is
counted as live and the row says so. The Auto-lend re-lend step uses the same
rule.

_Committed 2026-12-13 04:11 UTC (ddae14b09)._
<!-- assembled-fragment: 4378-alpha05-stopped-keepers.md sha256=e014c63a6fbf06fa9e4f971ac0d171bc135647962169c1110815f628c9b9c490 -->

## Keeper — the NFT listing pass names the six-hour grace

The keeper explains why its NFT collateral listing pass runs every minute.
That explanation, in the pass schedule and in the pass's own notes, now names
the shortest grace in the deploy settings: six hours for a loan under seven
days. It used to name one hour. The pass still runs every minute; no keeper
behaviour changes.

Advances #4423.

_Committed 2026-12-13 06:14 UTC (74efb4285)._
<!-- assembled-fragment: 4423-keeper-grace-wording.md sha256=42d2fab2288a4403e8290b3525cd4d0bb605b8db2f27abe4ec77c7ae633a7875 -->

## alpha05: the offer book says where our index disagrees with the chain (#4427 item 6)

The offer book is listed from the index, which only suggests what to look at.
Each listed offer is now read again from the chain: its terms and its state.

Where the two differ on the offer's state, creator, amounts, rate, collateral,
term or expiry, the row is kept and shows the chain's answer, with a notice
that our index disagrees with the chain here and which parts differ. An offer
the chain no longer holds open (filled, cancelled or sold) shows the chain's
state instead of the index's terms. While the chain is being read, the book
says the figures shown are the index's; an offer whose chain records could not
be read shows the index's figures with a notice that they are unchecked, never
as if the two agreed. The comparison covers a rental fee's payment asset too,
and the chain is read again whenever the index files new terms for an offer.

No row is dropped for a disagreement, and no contract changes.

_Committed 2026-12-13 23:14 UTC (2eb366250)._
<!-- assembled-fragment: 4427-alpha05-index-disagrees.md sha256=fa03b4c8622eb763eb74bd2b17a44ee4e8dd3ba0b94899d90fb25590f0b786de -->

## alpha05 — claims and signed orders keep working when the index is down (#4427, part 1) (PR #4442)

When the index cannot list the loans a wallet sold, or the borrowings it set a reserve aside for, the Claims page now reads the chain as well. A position token the wallet holds names its loan, and a lender position the wallet sold stays with it as a retired token, so the loans it sold are found without the index. The page also reads the loans and borrowings this browser has shown the wallet before. It says what it read, how many tokens it read, and what this way cannot find (a token moved to another wallet, or a loan seen only in another browser), and the lookup by number stays.

The rate desk's signed orders depend on the offer book alone. When the book does not answer, the desk now says the orders cannot be shown, that a signed order sets nothing aside, and that they can still be stopped on the chain. A new "Cancel every order signed here" raises the wallet's cancel floor past every nonce this app signs with, so one transaction stops every order signed in the app, listed or not, with no list needed. Its review states the floor before and after, and that an order signed with another tool may sit above it. The result is measured from the transaction's own log.

The per-order and per-nonce cancels no longer wait for the protocol to be unpaused: the chain takes a cancel while paused, and the app had said it could not.

Later parts of #4427 add the market book read from the chain, a second index, and the note where the index and the chain disagree.

_Committed 2026-12-13 10:35 UTC (5dfcb62ea)._
<!-- assembled-fragment: 4427-alpha05-index-down-fallbacks.md sha256=957546c28bcd85c26fec84d3d36aab82c058c714e8ab9f1a1f2a356437f26042 -->

## alpha05 reads a second index when the first cannot be trusted (#4427 A5) (PR #4465)

A build can now name more than one index origin: the first in `VITE_INDEXER_ORIGIN`, the rest in `VITE_INDEXER_FALLBACK_ORIGINS`. The app asks every origin for its health and reads the one that proves it describes this build's protocol contract and is furthest ahead. When two are level, the earlier one in the list is read.

An origin that cannot prove it describes this build's contract is never read, whatever block it reports. When no origin proves it, the app stays on the first and the freshness stamp says unknown or unavailable, as before.

Under the stamp, a line says which index is read and why each other one was not: not proven (with the reason), behind, or level with an earlier one. Changing index refreshes every index read, and the live update stream is kept per index, so one index's updates never age another's stamp.

The choice is made per network from the same health answers, so a page showing another network (the rates page) reads the index that proves that network. An origin whose latest check failed gives way to one that answered, even if its last answer was further ahead. When the choice changes, reads still in flight from the old index are cancelled before everything is read again.

The signed-order book and every write stay on the first index whichever one is read for the chain: an order lives only in the database of the index that received it, so moving the book with the chain reads would hide orders on a switch. While another index is read, the source line and the rate desk's market list both say that its totals may leave signed orders out, and that a market with only signed orders may be missing.

A malformed fallback origin, or fallbacks named with no first origin, stops the build with a message that does not echo the value. The content security policy lists every named origin.

Advances #4427.

_Committed 2026-12-13 13:50 UTC (fc2742bba)._
<!-- assembled-fragment: 4427-alpha05-index-failover.md sha256=3b8c571bc9913a7a696d30d78a486cfe778ca7ef505e0bb707faf1c3a67acde9 -->

## alpha05: the offer book reads the chain when the index is down

When the offer index cannot answer and the app holds no earlier copy of the
book, the Offers page used to say only that the book could not be read. It now
reads the protocol's own list of open offers from the chain instead.

The read is one moment of the chain: every figure comes from the same block,
and the page names that block. It reads the newest 60 open offers and says how
many it shows out of how many the chain lists, and how many older ones are left
for the index. Offers bound to a running loan or reserved for a takeover are
left out, as the index-fed book leaves them out, and an offer whose record
could not be read is counted rather than dropped.

Two things only the index records, whether the position behind an offer has
moved and the maker's standing on the Terms, are shown as unknown in this
list. An offer's own page still reads it from the chain before anything is
offered.

_Committed 2026-12-13 16:34 UTC (7059fcff8)._
<!-- assembled-fragment: 4427-alpha05-offer-book-from-chain.md sha256=6ace4011746098d3dbd49d61bdefc85505f4c37d75caad0613f96ec8a0403261 -->

## alpha05: search the chain for a wallet's history when the index is down

When the activity index cannot be read, the Activity page now offers to
search the chain itself. The search reads the protocol's own contracts from
the newest block back to the deployment, 2000 blocks at a time, through the
app's read service and never through the wallet. It shows how far it has got,
can be stopped and continued, and says exactly which blocks it covered or
where it stopped.

It finds the events whose details name the wallet and the position tokens
sent to the wallet, which is how a bought position is found. The page says
what it cannot find: an event on a loan the wallet held that does not name
the wallet, and any amounts. Events the app could not read are counted, not
dropped. A seller claim the search finds is remembered, so the claims list
reads that loan from the chain while the index stays down.

_Committed 2026-12-13 17:50 UTC (a0a70c3ac)._
<!-- assembled-fragment: 4427-alpha05-search-the-chain.md sha256=ae04c58742ee291419278011a7541f9d39d28220b58c45ed20ba6fe23a2ce76e -->

## alpha05 — run it yourself, part 2: payments, rental rent and the top-up

The loan page now offers three more steps that anyone may send, so a party is not stuck when the platform's automatic runner is late or stopped. The payment walk of a borrower's standing instructions (interest at each period's end and the repayment at the due date, drawn from the payment reserve) and a rental's daily rent from the prepaid amount are offered to either party once they are overdue: past the runner's own interval plus a 15-minute margin, on the chain's clock, the same rule part 1 uses.

The collateral top-up has no due time on chain, so it follows a separate rule from the design thread. It is offered as soon as the protocol's own plan says a run would move collateral now, with no margin, and only to the borrower position holder who owns the borrowing, never to the lender side. The copy says the step is open to anyone, that the runner may send it too, that the wallet pays the network fee, and that a send that arrives second does nothing but still costs that fee. It is never called late. When the plan would skip the top-up (for example, because the price moved too far against a recent checkpoint), the page says why and offers no button.

Every figure comes from the protocol's own plan for the borrowing, read at one block, and from its dry run. The review states that a walk pays or tops up every loan the plan lists in the borrowing, not only the one on screen, and that the amounts come from the borrower's reserves, never from the sender's wallet. Right before sending, the page reads the plan and the dry run again; if the step is no longer due, it says so and sends nothing. The outcome is read from the transaction's own events, including each skip with its reason.

The exit instruction's run and reduce need a sale route and stay for part 3.

Advances #4428.

_Committed 2026-12-13 15:12 UTC (361e1ecd3)._
<!-- assembled-fragment: 4428-alpha05-run-it-yourself-2.md sha256=f1b6b41a136492f1e189381a0d83941899b5574902124f50f471a06ff3e7da07 -->

## alpha05 — run it yourself, part 3: the exit instruction

The loan page now offers the borrower's own exit instruction ("sell and repay before liquidation") as a step they can send themselves, so a borrower is not left waiting when the platform's automatic runner is late or stopped. It follows the design thread's rule for steps set off by a condition rather than a date: it is offered as soon as the protocol's own preview says the run is due, with no margin, and only to the borrower position holder who owns the instruction. It is never called late or missed.

The form in force decides the call: a close sells enough collateral to repay the whole loan, a reduction sells part of it to bring the health factor back to its target. The review states the health factor against the instruction's level, the collateral to sell, the least the sale must return, the debt it pays, the holder's tolerance, the calm check's answer, the target for a reduction, that the wallet pays the network fee, and that a send arriving after the runner's does nothing but still costs that fee. The sale and its least proceeds are stated as the protocol's plan at the block read: the run works both out again from the prices when it lands, so they can differ if prices move while the borrower signs.

The sale route is quoted for exactly the amount the preview sells, and the protocol's dry run is read with it at the same block. Right before sending, the page reads the preview again; if the run is no longer due, sells a different amount or would take another form, it says so and sends nothing. When the preview would skip the run (for example the calm check), the page shows the reason and no button; a reduction inside its interval shows when it may run again. A loan whose collateral or lending asset is not a token cannot be sold this way, and the page says so.

The outcome is read from the transaction's own events: what was sold and for how much, the debt paid, any surplus and collateral returned, or for a reduction the principal retired and the health factor before and after; a skip shows its reason.

Closes #4428.

_Committed 2026-12-13 16:51 UTC (e7615abae)._
<!-- assembled-fragment: 4428-alpha05-run-it-yourself-3.md sha256=a24451ee129bd84a06923bbe864313282916d0cb7b800de8c86dbe07aa411701 -->

## alpha05 — a party can run an overdue loan step themselves (PR #4448)

Advances #4428

Some steps on a loan are open to anyone, and the platform's automatic runner
sends them: defaulting a loan after its grace period, settling an interest
period past its grace, and finishing a fallback in kind after its dated end.
The runner can be late or stopped, and until now a party to the loan had no
way to see that or to act.

alpha05's loan page now offers such a step to the lender and the borrower
once it is overdue: due, by the protocol's own verdict, for longer than the
runner's interval plus fifteen minutes, counted on the chain's clock. The
card says the step is open to anyone and opens a review built from the
protocol's own dry run: how the step would end (a sale, the period closed
with nothing to sell, or every sale route failing), the most collateral it
sells, that the reader's wallet pays the network fee, and what the step pays
its caller, taken from the sale ahead of the lender. A default whose dry run
would leave the loan in fallback, or whose ending the node did not show, is
not sent from here, and an unread or refused dry run offers no send and says
why. The fallback card says when the in-kind finish is overdue.

When no sale route is found, the review says why: the venues declined, a
venue did not answer, or this app's deployment cannot ask them at all, which
says nothing about the market. A settlement is tied to the period reviewed:
if someone else settles it first, the review stops and asks for a fresh one,
and the outcome says if a later period was settled instead. The outcome
reports every ending a default can have once it lands (defaulted, settled by
an internal match, a failed sale recorded with the loan left open, or the
fallback state), never "nothing changed". An NFT rental's default is not sent
from here.

Part 2 (the standing-instruction and exit runs) follows. Every keeper step in
the permissionless ledger is placed by a unit test as offered, offered later,
or not offered with its reason.

_Committed 2026-12-13 11:56 UTC (a9495a59b)._
<!-- assembled-fragment: 4428-alpha05-run-it-yourself.md sha256=16b73a27ed3f1221d18baf07c2b255074cf855140ac9a092ec5c523dfede57ea -->

## Indexer, agent and app — the site's lead line: Fixed Rate. Fixed Term. Your Own Vault.

The landing page heading under "Vault-to-Vault" now reads "Fixed Rate. Fixed Term. Your Own Vault.", the lead line the owner approved ahead of the landing page rewrite. It replaces the two-phrase line rather than repeating it in a second line, and it is in all ten languages. Each phrase is its own unbroken piece, so a narrow screen breaks between phrases, never inside one.

The site's claim list gains two rows, both marked true because both are true on the platform today: fixed terms (every loan's rate and term are agreed before either side signs and stay as agreed) and own vault (each user's assets wait in their own vault and back only that user's own loans). The heading's phrases carry those claims, so the build check refuses the line if either row is ever set back.

This advances #4437 (its lead line part); the rest of the rewrite waits for the tag.

_Committed 2026-12-13 07:13 UTC (362f0e838)._
<!-- assembled-fragment: 4437-lead-line.md sha256=7852f5feed33c581b90d5c8f66bb15c1dc634195cad5aa367fa25f52fc2f9ab9 -->

## Governance — daily certificate watch for look-alike domains

A new scheduled job, `ops/cert-watch` run by `.github/workflows/cert-watch.yml`,
asks a public certificate search once a day for certificates naming our name
or any spelling one edit away from it, and tells the operators' chat when one
is for a look-alike domain. A copy of the app on a look-alike domain needs a
certificate before a browser shows it without a warning, so this is an early
sign of one. It needs no machine of its own; its only credential is the ops
bot token.

The rule is the card's: names are lower-cased and decoded, characters from
other alphabets are mapped to their Latin look-alikes along with the common
look-alike sequences, and a name matches when any label contains our name or
its registrable label is one edit away from it. Our own domains and the
look-alikes registered in advance never match. Each look-alike domain is told
once. The searches use the search's wildcards, so 23 of them cover every
one-edit spelling.

It fails loudly rather than staying quiet. A search that fails after three
tries, lists that cannot be fetched, a search that answers nothing, or our own
site's live certificate missing from the search two days after it was issued
each open an alert issue and post to the ops chat. So does every day with no
complete run, named once by date, and a run after such a gap searches back to
the last complete one. An alert the chat does not accept is sent again on the
next run.

The repository and its logs are public, so look-alike domains go to the ops
chat only, never to the run's log or an issue. The state carried between runs
holds domains, so it is stored only encrypted.

It ships off. The owner sets the search address and our domains, runs a
90-day backtest by hand, runs it silent once, sends the test alert (a reserved
`.invalid` name), and then arms it.

Advances #4460 (part 3).

_Committed 2026-12-13 20:17 UTC (de265e467)._
<!-- assembled-fragment: 4460-certificate-watch.md sha256=154fa9c1d9da8fd880535496f2a30a6271e0e2f18ac549ea7d68b64234bdcf44 -->

## Off-chain — one published support address (PR #4472)

The apps and the website now publish helpdesk@vaipakam.com as the only
support address. The address lives in one place, a small contacts module in
the shared library, and every surface reads it from there: the connected
app, the website, alpha05, the privacy page, the code of conduct and the
support links. Changing the address later is a one-line change.

Translated copy no longer carries the address as text. Each locale string
uses a placeholder that the translation layer fills from the same module, so
no language can fall behind when the address changes. Strings read before
the translation layer starts are filled the same way.

The old support address stays an alias that still reaches the team, but it
is no longer shown anywhere. The wording check now refuses it in copy and
docs, apart from dated release notes and the privacy policy file, which
changes with the Terms restart. The security address is unchanged and
separate.

Closes #4471

_Committed 2026-12-13 15:02 UTC (f36bedc92)._
<!-- assembled-fragment: 4471-helpdesk-address.md sha256=e7e2e42699ea4c844116af9cf6970373b85c8d7779e92b4f1fa64d941a1b53d9 -->
