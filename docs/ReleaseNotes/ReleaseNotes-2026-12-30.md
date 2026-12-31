# Release Notes — 2026-12-30

These notes cover the changes merged on 30 December 2026. Almost all of them came in together as the tenth contract release and the readers that follow it. Each vault now keeps its own records of what it has promised, checks its owner's withdrawal limits itself, and can be locked by its owner. One rule decides how a late loan closes: a loan that was priced when it opened waits while a price it needs is missing, and a payment that a token refuses waits for its holder while the rest of the step goes on. The two sides of an open loan can agree on a new rate or a later due date, an extension charges each day once, and another wallet can send some signed steps and pay the network fee. A fee rise is announced 30 days before it applies.

The release also adds loans backed by several collateral assets, a falling-price sale for the NFT behind an overdue loan, a collateral reserve that can refill itself from the borrower's own vault, and a daily record of how far each asset's price moves. The apps, the indexer, the agent and the keeper now read these contracts. The contracts reach the test networks only with their next fresh deploy; no network is upgraded in place. Loans backed by several assets, rate auctions, the NFT sale and collateral listings stay switched off until their launch checks are done.

## Thread — The keeper says what became of each grace-period sale order (#3334)

When the keeper posts a grace-period sale order it hands the order to the agent, which sends it to the order book. The keeper's log line now gives the agent's answer for each order: the book acknowledged it, it is waiting for an answer, it was not handed over and why, it has ended, or the answer could not be read.

The line says that an order is sent again only when the agent's answer says so. A reason that holds until somebody changes the setup, such as a missing key or a network the book does not serve, is marked as one an operator has to act on. Advances #3334.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 3334-keeper-grace-handoff.md sha256=9b0ad18c440ee8267bf4e7f6cff63f36e181214bcb640c4c68f82da64e964c5e -->

## Overdue loans: an NFT is sold at a falling price (Issue #3334)

During the grace period of a loan backed by an NFT, anyone could already put the NFT on the marketplace, but only at a little above what the loan owed. A valuable NFT went to whoever was fastest. Now the price starts very high and falls to that same amount by the end of the grace period, so the NFT sells near what somebody will pay for it, and the rest is the borrower's.

The fall is the one of the last sale for loans whose price source has ended, from the same rule. Time while the platform is paused, or the network's sequencer is down, does not count.

There are three ways to buy, all at one price: directly from the platform's contract, through the sale's own marketplace order, or by a bid that reaches the price, which anyone may match. The sale no longer depends on the marketplace: if no order can be posted there, it starts anyway and says why.

A cheaper listing of the borrower's stays in place until the price reaches it. The borrower can opt out, or repay at any time. An unsold NFT goes to the lender's side after the grace period, as before.

Every purchase settles through the step that settles any sale of collateral, and one event states what was paid and what was handed over.

> Caveat: the sale has its own switch, and it is off on main networks until the operator turns it on. The keeper and the apps need their own changes before they use it.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 3334-nft-sale-falling-price.md sha256=8d9935ca923fd7e8383bd704500c77759081ff3ab3c3a168644d30a6ddac3c9f -->

## Rate reference — readings by index growth

The rate reference reads how much each market's borrowing index has grown since its last update, and states that as a simple yearly rate. The figure is what borrowers of that market owed over the hour, so a rate that stood high for a moment weighs only for the time it stood.

An index counts only when the market's own second figure confirms it, and only when it was noted at the reference's last update. A source that could not be read once is noted afresh and counts again from the update after. More than half of the sources a series names have to agree, whether or not they all answered. One market can be named only once in a series.

A proposed series starts without a figure and gets it from its first agreed update. On a test network the set-up script proposes the series in its first run and opens them in a second one, at least 15 minutes later. The deploy plan now holds that second run itself: it waits, opens the series on every test network and checks that each one is open.

A request to take over a loan's debt can't carry a market link: the handover books the rate the request states, so a link there is refused when the request is posted and when its rate is edited.

Operators: mute a rate source only when the reference should stop. For one bad source, propose a series without it.

> Caveat: a new network needs two runs of the rate reference set-up script (the deploy plan makes both) before its market-linked rates can be used.

Advances #3337

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 3337-rate-reference-index-growth.md sha256=bfe4d3661faf172ae52c357fd9968ed8909d2561acb3c5ebf4c20972d3e43f00 -->

## Secured vault — a lending balance renews only what its own loans returned, within the owner's terms

An Auto-lend slot can lend again what its loans return: the keeper's roll of a repaid loan and its re-commit of a payment held while a loan runs. Until now, the Diamond widened the owner's lending-balance row in the vault for both. Now the vault widens it itself, and only within the renewal terms the owner signed when they set the money aside to lend.

The vault keeps its own record of each loan the balance funded. When a slot fills, or takes over a loan, the row gives up the principal. In that same transaction the vault records the loan against the row. It takes the figure from its own note of what the row gave up, so a record can never claim more than actually left the row. For each row it also keeps what its loans still owe.

A renewal names the loan whose return it sets aside again. The vault refuses it unless the row funded that loan. It counts as principal only what has arrived for the lender. The vault keeps that figure for each loan, and it goes up only when a payment of principal is booked as arrived, never when the debt falls. So a payment still waiting to be delivered, because the token refused the lender's vault, does not count until it is released, and a token that takes a cut on the way counts for what was received. Each record is for one purchase of the loan, named by the lender position it bought. If the loan is sold and the same owner buys it again, a payment still waiting from before the sale does not count for the new purchase. If the loan only moves to another of the owner's slots, its record moves with it unchanged, whatever else the owner did in that transaction. Of what arrived, only the part not already renewed or paid out can be renewed. When the lender claims, while the loan runs, a payment held for them, the vault counts the principal in it as back, so a later renewal can never count that principal again. For a loan a slot bought below par, each unit of principal repaid returns its share of what the row paid; the discount comes back as interest. An advance the lender takes against the position is principal back too, since the loan repays that principal to the advance; if the lender repays the advance from their own money, that principal can be renewed again. Anything above that is interest. If the owner chose to lend interest again too, it is set aside with the principal. If not, only the principal is set aside, and the interest stays in the owner's vault as theirs to withdraw. A return that is only interest is then refused, so it stays claimable. The row, plus what the loans and the advances it funded still owe, must stay within the ceiling the owner signed. The renewal must come before the owner's end date. The vault must not be locked or recovered, and must not have been locked or replaced since the owner signed. The amount must also be free in the vault. Every renewal emits one event naming the row, the loan, the amount, the row after and the room left under the ceiling. Interest left out has its own event, and the roll and re-commit events state both amounts. A loan that ends without a renewal (the lender's claim, a sale, a takeover away) ends its record. A refused renewal reverts with the vault's reason.

The renewal now runs on one Diamond host on the lending-balance facet, and the roll and the re-commit call it. The aggregator adapter signs renewals without a bound or end date, because its own keeper or principal runs its rolls.

The rule for widening a row without a fresh owner proof is one shared helper in the vault. The borrowing reserve's refill rule will use it next.

The vault code now creates its small swap and flash-loan contract itself, and the vault code set creates the two large ones. The set was about to pass the size limit on creating contracts. Nothing changes in how a vault's code is chosen or upgraded.

The keeper pays for a roll or a re-commit only when it is worth at least a hundred times its gas. It now counts only the amount the contract reports it sets aside to lend again, read from a dry run of the same call, so interest left free in the owner's vault no longer makes a small renewal look worth paying for. A loan outside the terms its owner signed is left to that owner.

The launch list's row for this rule now reads on, and every network expects it.

The Auto-lend form and its review now say so: the vault applies the signed limit, the interest choice and the end date, a limit of 0 stops re-lending even with the re-lend setting on, and interest left out stays the owner's. "Lend this again", the owner's own step for a payment a running loan already made, says the same before it is signed: interest goes into the lending balance only if the signed terms put interest back, and otherwise stays free in the vault. Its result shows both amounts, what was set aside and what stayed free.

Advances #3379.

> Caveat: the interest part of a renewal is bounded by the owner's ceiling and the vault's free balance, not by the loan's rate. The lender's vault does not record the rate.
> Caveat: "returned" means free in the vault. Arrivals are still booked by the Diamond until those bookings move into the vault.
> Caveat: the slot's own renewal switch stays in the Diamond for now.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 3379-vault-lending-renewals.md sha256=c922e55d8e09d9bc385fcb987f483ea4cb679c17f24df37355d991ce87b39427 -->

## Keeper: a new asset's past price days are filled in (#3384)

The platform keeps 30 days of an asset's prices before a new loan may count on more than the lowest liquidity tier for it. A newly listed asset therefore waited a month, although its price source still knows what the price was on those days. The platform can take those days from the source itself, when someone names the source's answers. Until now nobody was sure to do that.

The keeper does it with a new pass, `priceDayFill`. Each hour it looks for assets with fewer than 30 days on record. It finds which answers of the price source were in force at each full hour of the missing days and sends the newest days first, at most ten an hour on each network. The platform reads every answer from the source and refuses a day that is not covered, so the keeper cannot influence a price.

A filled day never replaces a day the platform recorded itself. Until an asset has 30 days of its own it can reach the second tier at most, as before.

The step moves no funds. The keeper pays the network fee, once per asset, and receives nothing. A source that keeps no past answers, or answered too rarely, is named in the log and the asset waits for its own days.

The pass ships switched off behind `PRICE_DAY_FILL_ENABLED`.

Advances #3384.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 3384-past-price-days-pass.md sha256=d35e32aad213c40faf088ccc429f8b25f233f795fc69824482e888df6296c15c -->

## Keeper: payments a token refused are moved on once the token allows it (#3396, #3669)

When a token refuses a payment inside a larger step, the step still completes. The amount stays in the vault it came from, reserved for whoever it is owed to, as a record of its own: a lender payment on an open loan, a past lender's share of the interest, or a treasury share. Anyone may later release it, and the destination and the amount are the record's.

The keeper now does that step for all three with one new pass, `parkedRelease`. It finds the records in the platform's own events, read up to the finalized block, and keeps them in its own work queue. Each open record is tried without sending first, and a release is sent only when that trial succeeds, so a token that still refuses costs nothing. After a refusal the record waits an hour before its next try, then twice as long each time, up to a day. A paused platform stops the run and lengthens no wait.

A record leaves the queue only once both the latest and the finalized block show it gone, and one that someone else released first is reported as such, not as a failure.

The pass runs in the hourly position upkeep slot, at most eight releases per network per run. The passes in that slot now share its time by turn, so a slow one never leaves the next no time. The keeper pays only the gas and reports what arrived from the release's own event. It ships switched off behind `PARKED_RELEASE_ENABLED`.

Advances #3396. Advances #3669.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 3396-parked-release-pass.md sha256=cdaae22bdd138d58c8b70a455f90a996c4b62f4a85b21bf371adade22306be51 -->

## The app signs a rate-linked offer at the rate you reviewed (PR #5309)

Some offers follow a market rate. Their typed rate is only the maker's outer limit; the loan opens at the rate the market link gives when the offer is taken. The app showed and signed the typed rate. The contract reads the signed rate as the taker's own limit, so it refused the loan as soon as the market rate differed. No loan could open at a worse rate than the one shown, but the signature, and sometimes an approval's network fee, was wasted.

The review now reads the rate the loan would open at, shows it with a note that it is your limit, and works out the interest from it. You sign exactly that rate. If it moves against you before the wallet opens, the app stops and shows the new one. If it moves in your favour, the loan opens at the better rate. When the market rate cannot be used, the review says why and nothing is signed. Offers with a typed rate and no link are unchanged.

This covers taking an offer directly and filling a signed order. Offers backed by several assets already worked this way.

> Caveat: the offer lists still show a rate-linked offer's typed limit; the live rate appears once the offer is opened.

Advances #3635.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 3635-app-linked-rate-accept.md sha256=aacab8b011be8e91282461d96f3329c2ab7134d6cf2cd8b9696688d2f7dcd7fa -->

## Keeper: silent price sources are recorded, and last sales are started (#3640)

A loan whose price source has ended can close through a last sale. That takes three open steps: someone records that the source is silent, someone confirms it once the whole waiting time has passed, and someone starts the sale. Until now nobody was sure to send them.

The keeper does it with a new pass, `priceSilence`. Four times a day it looks at every asset in use and records a silence the price guard can prove. A silence without a date is recorded only for an asset a loan is waiting on. It confirms a record on the hour its wait is complete, and starts a last sale as soon as the platform would accept one. It also ends a record whose price has come back.

None of these steps moves funds. The keeper pays the network fee and receives nothing. The operators are told when a source is recorded as silent, how long is left to give the asset a new source, and when a sale starts.

Overdue loans are also read better. A loan that waits for a price is now reported as waiting, with the reason and the date, instead of as a failed read. After a last sale that nobody bought, the keeper's default pass now closes the loan; before, it would have waited for ever.

The pass ships switched off behind `PRICE_SILENCE_ENABLED`.

Advances #3640.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 3640-price-silence-pass.md sha256=ad10d83978fdb72b697cadd501f46ed3fbffc053b90291b8478b0065a7be1ac9 -->

## Thread — Error texts name the cause and the next step (#3916)

About 130 refusal messages were read against the contracts and reworded. Each now names what stopped the step and what can be done about it. Where a refusal has several causes, the message names all of them instead of only the most common one.

Messages about who may act say who that is: the holder of a position, the account that manages the holder, or the recorded borrower. Where a step involves two people, the message says that the wallet concerned may be the other party's. Messages no longer point to a figure on the screen unless one is shown, and no longer suggest sending the same thing again where that cannot help.

The five messages about a loan's sale listing and refinance, and one about editing an offer, used to show only the error's name. They now have a text. Settings that only an operator can correct, and faults that nobody using the app can clear, are marked as such.

Nothing about what the platform accepts or refuses has changed. The texts are in all ten languages of the main app, and alpha05 reads the same source.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 3916-error-texts-rest.md sha256=e37348d7556f1ee9eaef6f39e1d688d51f0ceac9f9f369d8ebd2015e3d64b823 -->

## Thread — Error texts say when repaying stays open (#3916)

When a step on a loan is refused, the message now says whether the loan can still be repaid from the wallet. A refusal that stops another way of repaying (from the vault, by selling a token, or by swapping collateral) carries one shared line: a payment that is due can usually still be made from the wallet before the loan's deadline, once an open sale or swap order on the loan is cancelled.

The two cases where that is not always true are worded on their own. A pause can be of the platform, which leaves wallet repayment open and adds the paused time to loan deadlines, or of a token, which can stop the wallet too. The borrower's own open order on the loan stops repayment itself, so the message about an open order says that the loan's dates keep running and that such an order is cancelled before repaying.

Messages about a paused asset, a network outage and a sale during the grace period now say what happens to the loan's deadline. Adding collateral is no longer offered as an answer to a passed due date, because it does not move the deadline. A basket sale with nothing to collect now says that the loan can still have a balance.

The shared line is left out for loans with a basket of collateral, whose full repayment from the wallet is not built yet.

A check keeps this complete: every error that can stop another way of repaying, and not a repayment from the wallet, must either carry the shared line or state why it does not. The texts are in all ten languages of the main app, and alpha05 reads the same source.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 3916-repayment-error-texts.md sha256=1be9e936be8b00f7927ac63b4bf72dab531735788fceeefab77993971c0656e4 -->

## alpha05 — switch "lend again what comes back" on a running Auto-lend (PR #5309)

Each Auto-lend has a setting for what happens when one of its loans is
repaid: the money can be lent again inside the same limits, or it can wait
for the lender as a claim. The app offered the choice only while an Auto-lend
was being set up. Now each running Auto-lend on Positions says which applies,
and whether that is the usual setting or the lender's own choice.

One button switches it. The review shows the setting now and after, says that
no money moves and no limit changes, and says when the platform's keeper does
not run the step on this network. The app checks the setting again before the
wallet is asked, and the finish card reports what the protocol recorded.

For VPFI, which is never lent again, and where the setting cannot be read, the
card says so and offers no button. The user guides now describe the setting as
it works: it belongs to each Auto-lend, and no keeper approval is involved. The
app's words about it are corrected too: money that is not lent again waits in
the lender's vault as a claim, and does not join the lending balance.

Advances #3934.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 3934-alpha05-lend-again-card.md sha256=2a36ee9fd38d15bb0311e969e965c7bd2d0d435941d3b156524644e21c492762 -->

## Governance — the per-asset pause names its ground, and the watcher gets a timed one

A per-asset pause now names one ground from a fixed list, and the contract refuses a pause that names none. The three grounds are: the token's own code takes, freezes or blocks what vaults hold, or breaks a close-out; a reading the platform uses for the asset (its price, its liquidity reading, or a limit taken from an outside reading) is shown wrong or manipulated; and the token presents another token's name or symbol while not being that token's contract on the network. Each pause and each lift carries the keccak-256 of its public notice, the block of text committed to the public pause log, so anyone can check a notice against the chain. A pause for a wrong reading must carry its notice at once; the other two may have it attached once afterwards, and the app shows "notice to follow" until then.

A further pause of a paused asset records its own ground and notice and moves the asset's pause count; the time the asset was first paused stays. A lift that names an earlier count can then no longer run.

The watcher can now pause one asset for a short time instead of the whole platform. This timed pause takes no ground: it names a signal (the asset's price sources disagree, or withdrawals of it run at the speed limit), its figures and its end, and it ends by itself. At most three open in one cooldown period (governance can set 1 to 10), and one asset's next timed pause waits a full cooldown after its last one, so the watcher can never keep an asset paused. The last place of a period is kept for a price signal: a pause for fast withdrawals can use one place fewer. It cannot lift anything. One read shows both pauses side by side, and the indexer's `/assets/pauses` lists both.

The app no longer refuses a collateral top-up while the collateral token is paused. The contract leaves top-ups open under a pause, so a borrower can always add backing to an open loan.

Closes #3978.
Closes #4498.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 3978-asset-pause-grounds.md sha256=6a478834dd305bdfe228176a2ab14af19170731120e31783fa218585db5fc0cd -->

## Thread — The retail build carries no identity or country-pair switches

The build no longer contains the dormant identity-tier check or the
country-pair trading rule. Both were switched off everywhere, but their
setters, their admin role and the checks behind them were still in the code.
All of it is removed: the setters and views, the admin role, the storage
fields, a wallet's self-reported country, the checks on accepting an offer,
on a sale or takeover of a loan, on an obligation handover, on a default and
on a liquidation, the offer list filtered by country, and the value reads that
existed only to size such a check.

Sanctions screening is unchanged. Every step that screened a wallet still
does, in the same place and with the same answer. No movement of funds
changes.

One side effect is an improvement. A time-based default that sells nothing (a
rental, or a loan that ends in kind) used to value the loan only for the
identity check, so an unreadable price stopped it. It no longer does. A
default that sells collateral, and the opening of a priced loan, still refuse
an unreadable price by their own rules.

The launch check gains one requirement: it refuses a platform that still
routes any function of the removed surface, and names the first one it finds.

The accept preview's refusal list loses three members that nothing can return
any more (the two identity and country refusals and an older retired one), so
the codes after them move down once. Apps and services read the new numbers
from the shared definitions of this release.

This is a fresh-deploy change.

Closes #3979. Closes #5024.

_Committed 2026-12-30 08:23 UTC (33c5f271e)._
<!-- assembled-fragment: 3979-retail-build-without-identity-switches.md sha256=552b622cc3a40bce22d03b9e0add5bcd5fa9ebf7ca56bac8e5a77e2a3f6a2022 -->

## alpha05 — set up lending for several collaterals at once (PR #5309)

A lender can now set up lending in one go: one lending token, one balance, and
separate limits for each collateral they accept. Lend links to a short guided form.
The amounts, rates, terms and loan-to-value limits are the lender's own; nothing is
filled in for them. A pair that already lends opens on the limits recorded for it,
and what is typed replaces them.

Beside each collateral the form states what the platform says of the token now: its
price, its liquidity tier and its highest loan-to-value for new loans. Rates that
past loans opened at are shown as a fact beside the rate field, or the form says
that there are too few loans to show them.

The review has one part per collateral. It says how the parts share one balance: a
pair's largest exposure limits what it can lend and sets no money aside for it.
Everything is recorded in one transaction, so if one part cannot be recorded, none
of it is. The finish card reports each part as the transaction recorded it.

Positions now shows one card for each token a lender lends: the balance not lent, and
for each collateral what is lent and what could be lent now. Where a collateral lends
nothing, the card names the first reason, such as new terms still waiting, a paused
token or a missing price. A figure that could not be read says so and is never shown
as zero. "Stop new fills" switches off one collateral in one step, also while the
platform is paused, and says what continues: the open loans and the balance.

Advances #4102.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4102-alpha05-set-up-lending.md sha256=6e2b7f54d037733657d34e5c039f910085078bc32b877634724db61a371838ea -->

## The keeper compares the vaults' pause record with the platform's pause log

The vaults read the platform's manual pauses from a record of their own. A new keeper step compares that record with the platform's pause log once an hour on each network that has one. When the record is behind, the keeper calls the step anyone may call to bring it into step. While the two differ, the operators get an alert, again once a day, that says what differs.

It doesn't make that call when the platform reports a pause that its own log speaks against. The alert then says that the call was not made, and why. If the record itself holds a pause the log doesn't have, that doesn't hold the call back for a real one, since owners would then only wait longer for their escape. The call replaces the wrong entry, so the operators are told of it first, and that alert is never cleared by itself.

A record of too much paused time is told again only when it has grown.

A read that fails is never taken for "no pause". After three hours without a finished comparison the operators are told that too.

The step moves no funds and pays only the network fee. It has its own switch, `PAUSE_RECORD_ENABLED`, and ships switched off. Networks without the record are left alone.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4230-keeper-pause-record.md sha256=6774e8e4a3b6a7dbdc3a760193b89aeee119c9bcdefd71bc841626cdfecb5762 -->

## Thread — A payment never opens a vault for the one it pays (#4302)

Some payments used to open a vault for a wallet that had none. Now no platform step does that. A step opens a vault only for the wallet that sent it. A payment to a wallet without one is not made: what it is owed stays on record, and its own claim opens the vault and collects it.

Repayments, defaults and other closing steps still complete, because the borrower's and the lender's vaults exist since the loan was opened. A step that would make a wallet without a vault a party to a loan is refused by name, and the previews say so first. The wallet can open its vault and take the step in one transaction. An integrator's payout account needs a vault before it registers.

No amount changes. Only when, and by whose step, a vault is opened does.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4302-a-payment-never-opens-a-vault.md sha256=909fbbf1561d10e813f4da5b026ee5ce1725cc4bf3f312e3b8fa4928322b6249 -->

## Thread — The recovery page checks the declared sender before you sign (PR #5309)

Recovering tokens that landed in a vault asks the user to declare who sent
them. The network's own sanctions list and a second screen, where one is set,
have different effects on that declaration: a sender on the own list would add
nothing and lock the vault, while a sender only the second screen flags is
refused with nothing recorded.

The recovery page now asks both, in the order the contract does, before the
signature and again before the transaction is sent. In either case it stops
there and says which one it is. If the answer can't be read, it says so and
sends nothing.

The page's availability check asks for both answers too, so it opens only on a
network whose list can answer them.

Advances #4319.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4319-recovery-declared-sender.md sha256=08257f578ae52c36234a86bec0d170f419e05c27c5447fe0e36e8f603b1f491d -->

## Rate reference — sequencer outage history is kept by feed round

The platform's record of sequencer outages follows the sequencer uptime feed round by round. It keeps the last round it took in and reads on from there, so a round counts whenever the feed publishes it, and a long run of rounds is taken in over several calls with nothing lost. When the price guard's feed is replaced, the outages and the recovery hour already recorded stay in force for all three uses: the late fee, the end of a loan's grace, and whether prices may be used. The change itself records them first, and it is refused while more rounds of the outgoing feed are waiting than one update reads. Anyone may bring the record up to date, and the change then goes through. A feed that cannot be read never holds its own replacement up.

Time in which the sequencer's state could not be read is one episode. It begins at the first failed read and ends at the first good read, whichever feed is being read by then. A failure inside the recovery hour after that good read carries the same episode on, with the same start and the same limit. Every finished episode is stored, so a later one never replaces it.

Prices wait for that recovery hour too. While an episode is open no price may be used, even if the feed answers again, until somebody records the good read; anyone may, and the keeper does. The hour starts at that record and always runs in full. The limit on an episode's length applies to deadlines, not to this hour.

One rule says what the sequencer's state is: up, down, or not readable. The price check, the health read, the record and the outage clock all take their answer from it. A round whose start is missing or lies in the future is not readable.

The record keeps two lists. Outages the feed shows and unreadable episodes count in late fees and can move an end of grace. Time nobody read counts in late fees only, for at most the guard's limit, and never moves an end of grace. Stored and live outages are joined before they are counted, so no second counts twice.

A periodic interest settlement reads the sequencer once, before it is known whether a sale is needed. When the read finds the sequencer readable again, the settlement records it, also during the recovery hour. The read never stops a settlement that needs no sale.

The keeper's `sequencerRecord` pass now makes one call, the record's own, under the existing `SEQUENCER_RECORD_ENABLED` flag. It alerts operators when the state cannot be read, when it can be read again, when a stretch of time was never read, and when the record falls behind. The price guard, its reader, the outage clock and the record are pinned to each other, so this reaches a network by a fresh deploy.

The confidence tier's view states the hours toward a restore only while the run still stands, and the keeper's alert for hours with no verdict says when the step has lapsed.

Advances #4455

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4455-sequencer-outage-rounds.md sha256=e6a330991f377124e56cb357583ebf14fd6b15526249c81101e40af293d722ce -->

## Sequencer uptime feed: a testnet one to rehearse with, and a launch check (#4455)

Networks run by a sequencer publish an uptime feed, which the platform reads to give borrowers back the time an outage took and to stop using prices while the sequencer is down. No testnet has a published feed, so that behaviour could not be rehearsed on a live network. There is now a small feed contract for testnets that the admin key switches between up, down and not readable. It keeps every past status, as a published feed does, and neither the contract nor its deploy script can be used on a main network.

The launch check that must pass before a main network opens has a new row: the feed in use must be the one published for that network (Arbitrum One, Base or OP Mainnet), and a network without a sequencer must have none.

A new test reads the three published feeds on the real networks and checks that the platform's outage record matches their real past outages. It runs before a main network launch.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4455-testnet-sequencer-feed.md sha256=131244c6daf3fecb644d7916d17c3661f1c3575c559bdd90c40ac5f28883a77d -->

## Thread — A fee rise waits 30 days (#4525, #4536)

Every fee the platform can change now follows one rule. A change that can
make anyone pay more is announced on the chain with its date and applies
30 days later. A change that only lowers a fee applies at once. A change
that raises one part of a fee and lowers another waits whole. The wait
comes on top of the governance delay, and no faster route skips it.

Anyone can read, for every fee, what is in force, its fixed limits and what
is coming with its date. Lowering a fee while a rise waits withdraws the
rise, and the chain records that too.

Every loan records its fees when it opens, and no later change raises them.
When a lender sells their side of a loan, each of the loan's figures becomes
the lower of its own and the one in force, so a sale can lower a loan's fees
and never raise them.

The opening fee gains a limit per year of term, and the fixed limits of the
fees are narrower than before. Before a network first opens, nothing waits,
so launch settings apply as written. Test networks wait one hour.

Closes #4525. Closes #4536.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4525-fee-rises-wait.md sha256=dc04fba94fc6a6ed6a4cc83559c173c739071d27e853f2e821fc8d90363635be -->

## An advance follows the funding slot's own terms (PR #5309)

An advance against a lender position now meets every term of the Auto-lend slot that funds it, as a loan opened from that slot does.

- The loan's loan-to-value now is at or below the slot's own limit.
- The loan is due within the slot's longest term, counted from now.
- A slot that lends for full-term interest only funds no advances.
- No payment for the position is still waiting in a payer's vault.

The preview names each refusal in the order the advance meets them. The advance's event also states since when the lent money had waited.

The admission rule and its previews moved to their own contract part, `LenderAdvanceRuleFacet`, because the rule and the opening step no longer fit in one. The calls and their answers are the same.

Part of #4530.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4530-advance-slot-terms.md sha256=801e52f1c90942d5f344bf08493cf675e6d21363596236a4bd4322af024c36ab -->

## alpha05: set, see and end a reserve refill rule

On a loan whose borrowing has a collateral top-up, its owner can now set the refill rule from the position page. The form has three steps: the health factor levels, the limits (what always stays free, the most per refill and the most per 24 hours) and the end date. Nothing is filled in for a first rule. Replacing a rule starts from the owner's own current values.

Setting a rule takes one signature for the owner's vault and one transaction, and moves nothing. The review states each limit, that a refill locks free tokens into the reserve, that reserved tokens can later become collateral and be sold in a liquidation, and that a refill does not promise to stop one. Ending a rule is one transaction on the owner's own vault.

The card states the rule's state with its reason and any wait, what is left of the 24-hour limit, and what a refill would do now by the platform's own plan. While the network has refills switched off, it says so, offers no new rule, and still lets the owner end one. A read that fails is stated as a failure, never as "no rule". On a basket loan, the card and the top-up token step both say that naming a different token ends the rule.

The Alerts page reads the four new refill alerts: a rule was set, a refill ran (with the amount and what the reserve then held), a due refill did not run (with the reason), and the platform ended a rule, because a loan of the borrowing got a new holder or the reserve is to hold another asset. They name a borrowing rather than a loan, so they open the owner's positions.

The read and the rules behind it are one shared module that the connected app uses too.

Advances #4534.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4534-alpha05-reserve-refill.md sha256=13f776b6cdbf803836a3d58c86411fe2098ae8f8fad82b96717eb4bf918f1693 -->

## Borrowing — fund a collateral reserve from your own vault (PR #5309)

A borrowing's collateral reserve could be funded only from the owner's wallet. It can now also
be funded from the owner's own free vault balance. Nothing moves: the amount stops being the
owner's withdrawable balance and is reserved for the borrowing in the vault where it already
lies. With the existing reserve withdrawal, which returns an unused reserve to the owner's own
balance, the app can move an unused collateral reserve from one borrowing to another in one
signed batch, as the owner's own act.

The step follows the rule for collateral added from the vault. Only what the owner could
withdraw now can be reserved, never a loan's collateral, another reserve or money held for
someone else. A protected account reserves only from its Ready balance. A locked account
cannot reserve from its vault; funding from the wallet stays open. A wallet permit is refused,
since it would pull from the wallet. One event names the source, separate from the wallet
funding's event.

The payment reserve is not offered from the vault. A draw on it pays the lender without the
wait that a repayment from the vault takes, so funding it from the vault would carry vault
balance past that wait.

This is the first part of the shared top-up. Advances #4534.

> Caveat: the payment reserve stays wallet-funded only; the design question of a vault-funded payment reserve that keeps the repayment wait is open.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4534-collateral-reserve-from-vault.md sha256=338db6c81bbdbdb47a559a86d5deacc8c6ca0235bbdff90f5f200c47c457118d -->

## Thread — Keeper: the top-up pass knows about reserve refills (#4534)

A borrower can sign a rule that refills a borrowing's collateral reserve from free money in their own vault. The keeper's top-up pass now works with it: a borrowing whose reserve is short but can be refilled is run, and the refill happens first inside the same step.

When a refill is due and cannot run, the pass's log says why, how much is lacking, and from when it is possible if it is only waiting. When one ran, the log states the amount set aside beside what each loan received.

Refills are off until an administrator switches them on. While they are off, or where the borrower signed no rule, the pass behaves exactly as before. No new arming switch is added.

Advances #4534.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4534-keeper-reserve-refill.md sha256=92bab4cad802a573f1cf764d6b0d979549ce4ea0d2f5d358aefc6378ab37e2a7 -->

## Keeper: the top-up pass sees the shared top-up (#4534) (PR #5309)

The keeper's standing-instructions pass decides whether to send a borrowing's
collateral top-up walk from the contract's own plan. Until now it read only
the reserve's plan, so a borrowing whose reserve was empty was held even when
its shared top-up would move spare collateral from its healthier loans into
the weak one.

The pass now also reads the shared step's own plan (`previewSharedTopUp`) for
every borrowing with a loan below its trigger, at the same block. The walk is
sent when either plan moves something. A loan the shared step covers is no
longer named as held for the reserve's skip, and the shared step's own skips
are named on the run's line as "shared top-up". A landed walk reports each
shared move as the loan it went to, the amount and the loan it came from, so
a walk that moved collateral only through the shared step is not held as one
that moved nothing.

On a Diamond without the shared step the read fails and the walk is judged on
the reserve's plan alone, as before; the unread plan is named only where it
could have sent the walk. Nothing new is armed: the pass still runs under
`STANDING_TOPUP_ENABLED`, and the shared step itself stays behind its owner's
setting and the contract's own admin switch.

Advances #4534.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4534-keeper-shared-topup.md sha256=a49ff67fa897fea51cb0a09d588ea5beb5d8bc5ff2588fb86e888fd3dfbacd02 -->

## The owner is told when the platform ends a refill rule (PR #5309)

A reserve refill rule can end without its owner doing anything: a loan in the borrowing changes holder, or another asset is named for the reserve. The owner now gets a notice each time, saying which of the two it was and that no more refills run under that rule. The activity history shows the same step.

Every ended rule is shown, even when several end on one day. When an owner ends their own rule, only the vault's own record is shown. Nothing moves when a rule ends: what is already in the reserve stays there.

Advances #4534.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4534-refill-rule-ended-indexer-app.md sha256=c65a49193103704154a6052b18ed8772a1c5c4bc705dafd63ed04a2a6705eb80 -->

## Borrowing — a vault-funded reserve stays in the vault that holds the collateral (PR #5309)

Funding a borrowing's collateral reserve from the owner's vault is now refused while any loan
the borrowing counts keeps its collateral in another vault. That happens when the borrower side
of a loan has changed hands and its collateral has not yet been moved to the new holder's vault.
The reserve would otherwise sit in a vault where no loan of the borrowing has its collateral.
The refusal names the loan and the vault owner, as the same check on collateral added from the
vault does. Funding from the wallet is unchanged.

Nothing changes for the top-up run: it already moves a reserve into a loan only once that loan's
collateral sits in the owner's vault, and otherwise skips the loan with its reason.

Statements: VLT-166, VLT-422, VLT-423. Advances #4534.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4534-reserve-from-vault-collateral-place.md sha256=212942cf5b0a3c39c08440795686ca325be949c5141c1cc4b9ea37c3cec7cd15 -->

## See, sign and end a reserve refill rule in the app (PR #5309)

The loan page now shows the refill rule on a borrowing's collateral reserve: the most per refill, the most in 24 hours and what is left of it, the amount always kept free, the levels it acts between and its end date. It reads the rule from the owner's own vault, so what is shown is what the vault will check. When the network's switch is off, the page says so, and a rule can still be ended.

The owner sets a rule by typing its limits, reviewing them and signing. Nothing is filled in for them. Anything the contracts would refuse is said before the wallet opens. Setting a rule moves nothing; a later refill moves free balance into the reserve inside the same vault, and nothing leaves it. Ending a rule takes effect at once and needs no acceptance of the terms.

On a loan backed by several assets, the page warns that naming another asset for the reserve ends the rule.

The owner's inbox gets a notice when a rule is signed, when a refill runs, with the amount, the reserve after it and the limit that held it, and when a refill was due but did not run, with the reason. Skipped refills are shown at most once a day for each reason. The activity history lists all three.

Advances #4534.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4534-reserve-refill-indexer-app.md sha256=3706314b37f1d3d42589fe5d0d246935c52ff9332f2a1801efdf57e34faa0720 -->

## A borrowing's collateral reserve can refill itself from your vault (PR #5309)

A borrower who set a collateral top-up can now sign a refill rule for that borrowing. When a loan falls below the level the rule names and the reserve cannot cover it, free money of the same asset in the borrower's own vault joins the reserve, and the reserve then tops the loan up as before. The order is always the refill and the reserve first, and collateral from the borrower's other loans last.

No money leaves the vault. The amount stops being free and becomes part of the reserve, which the borrower can still withdraw while it is unused. The vault checks every refill against the signed rule: the most per refill, the most per 24 hours, the free money that must stay, and an end date. The platform decides only when one is due and how much the loans lack.

Each refill is stated once by the platform with the amount, the reserve after it and which limit set the amount. A refill that was due and could not run says why, and when a wait ends. The shared top-up between a borrower's own loans now waits while a refill is due.

The rule ends when the owner ends it, at its end date, when the vault changes hands or is recovered, and when any loan of that borrowing moves to another holder. A loan backed by several assets refills the one asset its owner chose for the reserve, and choosing another ends the rule. The feature ships switched off.

Advances #4534.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4534-reserve-refill.md sha256=1b007df08c15450e744606d0a21e332539b81f04fcf720534f889f4a708d1f4c -->

## Indexer and app — the shared top-up between a borrower's own loans (PR #5309)

The indexer now records each shared top-up move. When spare collateral moves from one of a borrower's loans to another in the same borrowing, both loans' recorded collateral is set to the figure the move's event states for each, so the loan pages and lists show where the collateral backs now. The move gets no inbox row of its own yet; the reason is written down beside the other top-up events, which get theirs together.

On a loan's page, every viewer of an active ERC-20 loan, the lender first, is told whether the loan's collateral may move to the borrower's other loans and the lowest health factor it may fall to that way. A change still waiting counts, so the level shown is the lowest the loan may reach. The same statement sits on both lender sale screens. When the network's switch is off the page says so, a network without the feature says that, and a failed read says it failed rather than reading as off. Each statement also says that a move changes only which loan the collateral backs inside the borrower's own vault, and that no tokens leave it.

The borrowing's owner gets the setting on the same card: whether it is on, waiting the protection delay (and from when), or ended by a lock of the account, the collateral top-up it serves, the keep level with the lowest one allowed now, whether setting it waits the delay, and the switch when it is off. Turning it on or saving a keep level is checked against the contract before the wallet is asked; turning it off is always offered while something is set.

A loan secured by a basket of tokens shows none of this, in either app: the protocol refuses the shared top-up on its borrowing, because that borrowing holds only the one loan. Where the app cannot read how a loan is secured, it says the shared top-up could not be read.

Advances #4534.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4534-shared-topup-indexer-app.md sha256=8f5c1af24c4bcc2d3f5a59067ed567ba871a3bf3212a0c6872c7b43ab5fc6a24 -->

## Auto-lend — the shared top-up between a borrower's own loans (PR #5309)

A borrower who has gathered several loans into one borrowing can now turn on a shared top-up. When a loan in that borrowing falls below its top-up trigger and the borrowing's collateral reserve cannot bring it back to target, collateral moves from the borrower's healthiest loans in the same borrowing to the weakest ones. The move happens inside the existing permissionless top-up run, straight after the reserve has been used, so the order is always reserve first, then the shared draw.

The move stays inside the borrower's own vault. Nothing leaves it and no token is transferred: the source loan's collateral lien goes down by the amount moved, the destination loan's lien goes up by the same amount, and both loans' recorded collateral change through the one collateral writer. Each move emits one event naming the borrowing, both loans, the owner, the asset, the amount, both loans' health factors before and after, both loans' collateral after, and who ran the step. A preview returns the moves the next run would make and the reason each loan would be skipped.

A source never gives below the owner's keep level, which must sit at least a margin above the top-up target, and never more than the ordinary withdrawal limit for that loan allows at the time of the move. Its room is also sized against the lower of the live price and the last hourly checkpoint, so a price spike cannot inflate it. A loan that received collateral cannot give it back in the same run, a loan listed for sale is not a source, and the run is skipped as a whole when the account is locked, a party is flagged, the price is unreadable or the pair is not calm. Turning the shared top-up on, or lowering the keep level, waits the protected account's delay; turning it off is immediate. The setting lapses when the account's lock generation changes.

Lenders of a source loan can read whether their loan may give collateral to the borrower's other loans, and at what keep level, through a dedicated view. The feature has its own admin switch and ships off.

The design and the alternatives considered are in docs/DesignsAndPlans/BorrowingDesign.md, section 19. Advances #4534 (steps 1 and 2).

> Caveat: the owner-signed refill (step 3b) is not in this change; the shared draw does not yet refuse a run that should wait for a refill.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4534-shared-topup.md sha256=f40d3da73472cacbe5dc771f398a53b55164fabefbc5b5830e1d5aca67fa8414 -->

## Your vault keeps your reserve refill rule (PR #5309)

A borrower can now sign a refill rule once, for one borrowing. It tops up that borrowing's collateral reserve from free money in the same vault. The vault records the rule against the reserve and, from then on, moves money into the reserve only inside that rule. The rule sets a most per refill, a most per 24 hours for the asset (counted across every rule in the vault), and a floor of free money that must stay behind. Refills are at least one hour apart, and the first one after the vault is unlocked waits one hour.

The vault refuses every refill while it is locked or after it was recovered. The rule ends by itself at its end time, when the owner wallet or its signers change, or after an escape or claw-back pays out of the vault. The owner, or the platform for the owner, can also end it at any time. Each refill emits one event that names the amount, the reserve after it, what is left of the 24-hour limit, and the free money left. A read reports how much a refill could move now and, if none, the reason and the time the wait ends.

The vault does not price the borrowing. The platform decides when a refill is due and how much it needs, and the vault caps it at the room the rule leaves.

Advances #4534

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4534-vault-reserve-refill-rule.md sha256=dcf86d54eef1ba6de1ed2e54e96f137f960640e53274b67b4a19baada67cfdfe -->

## Thread — A borrower's basket claim says what is still held (PR #5309)

A claim on a basket loan moves each collateral asset on its own. If one
asset's token refuses the move, that share stays held for the borrower and the
borrower's position stays open; the rest of the claim still pays.

The alpha05 claim screen now says so before the claim is sent, on the
borrower's side as it already did on the lender's. After the claim, the finish
card names each share that did not move, with its amount and where to collect
it. The loan stays on the Claims page until nothing is held, and a later claim
collects only what is left.

A claim in which every held share is refused moves nothing, and the app says
so and that the shares can be claimed later. The app also says when the asset
to lend cannot be sold easily enough right now for a loan backed by a basket.

Advances #4537.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4537-alpha05-basket-claim-rest.md sha256=fb749ae8611fcdff488119027feb0fe11731c125404f1511542380713c9a4d2f -->

## alpha05 adds to and takes back a named asset of a basket loan (#4537)

The page of a basket loan now lists each collateral asset the loan holds and how much of it can be taken back now. The holder of the borrower position chooses what to do, then the asset, then the amount, and reviews it before signing.

More of an asset the loan already holds can be added from the wallet or from the holder's own vault balance. From the vault no token moves: the amount becomes locked to the loan. Adding stays open while the protocol is paused.

Taking back is limited by what the whole loan needs, and the amount goes to the holder's vault. The page says why it is closed when it is, such as a pause or an open refinance request.

The actions for a single collateral token no longer appear on a basket loan, where they reported that the collateral could not be read.

A browser test adds to and takes back from a basket loan, and buys one listed for sale, on a local chain. No test network has a basket loan yet, so none of this has been tried on one.

Advances #4537.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4537-alpha05-basket-leg-moves.md sha256=f48672866c89070cfb04c900423a641c64bd9e894585dde573d53774e0c82c20 -->

## alpha05 states each collateral asset of a loan for sale (#4537)

The page of a loan-sale listing and its review now read a basket loan's collateral asset by asset: the amount of each and its value now, or that its value could not be read. Before, a basket loan would have shown one collateral with an amount of zero, because the protocol states no single collateral for it.

The lender of such a loan can sell it from the loan's page, now or at their own price. A standing basket offer on the same lending asset can buy it now, and only such an offer is shown. The purchase review shows each asset, the amount the loan holds of it, and the limit it opened at: the share of its value that counted toward borrowing. The buyer signs exactly those figures, as the least amount and the highest limit they accept. If the loan holds less of any asset when the purchase confirms, it stops and nothing moves. The app never signs "any limit". If a figure cannot be read, the loan cannot be bought until it can.

Before signing, the review names whatever would refuse the purchase now, such as a paused asset or an asset the buyer has not yet agreed to take.

The wallet's own list of position tokens, used when the index is unavailable, now asks for each token's summary where the protocol serves it.

alpha05's typecheck now fails when a contract function the app names has moved or gone. It follows names shared between files and choices between two functions, which the earlier check did not.

Advances #4537.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4537-alpha05-basket-sale-facts.md sha256=c12cd75cee15ff40ea9abb541a68ddbd1aad2fb6127236e4a43f73063023f647 -->

## The position lookup shows what a loan holds as collateral (PR #5309)

Anyone offered a position token can check it on the public position page. That page did not say what collateral stood behind the loan. For a loan backed by several assets, the default-payout warning was also silent, because the loan names no single collateral asset to check.

The page now lists the collateral locked for the linked loan at that moment. A loan backed by several assets shows each one with its amount and its contract address. A token whose own details can't be read shows its address and no amount, and if the collateral itself can't be read the page says so. A closed loan, an open offer and a rental show no collateral line.

For a lender position, the default-payout warning now checks every asset. If at least one has no market to be sold in now, the page says the claim may be paid in the collateral assets instead of the lent one.

Advances #4537.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4537-app-lookup-collateral.md sha256=92355fc2d78fd961e76d93632d708f2b81294a4ae5f07cbe8dcafdd43bb1d7cb -->

## Thread — A basket claim that pays in part stays open in the app and the indexer (PR #5309)

A claim on a basket loan moves each collateral asset on its own. When one
asset's token refuses the move, that share stays held for its side, the
position token is kept, and the same side claims again later. A claim that ran
is therefore not the end of that side.

The indexer's claim list now follows the position token alone: a loan stays
listed for the lender or the borrower until their token is retired, which
happens only when nothing is left to collect. Claim events no longer remove a
loan from the list.

The main app says after a borrower's claim whether anything stays held, read
from the chain at the claim's own block. While a share is held, the claim
button and the card with the held amounts stay on the position page. If the
record could not be read, the app says that too, and does not call the claim
complete.

Activity rows for a share handed to the lender's side, or released to the
borrower's side, now carry the amount that arrived.

The app also has words, in every full language, for a claim where every held
share was refused (nothing moved, claim again later) and for an asset that
can't be sold easily enough right now to be lent against a basket.

Advances #4537.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4537-basket-claims-paid-in-part.md sha256=d799a621fb4bc2bf1f2ce97ae9ed260adb96d88edf0c3273a1046f0827abf363 -->

## Basket loans: claims one asset at a time, sized sales and matching previews (#4537)

After a basket loan closes in kind, the borrower's claim now moves each held
asset on its own. If one token refuses the transfer, that asset stays recorded
and locked for a later claim; the other assets, and any cash owed, are paid by
the same claim and only once. The loan is settled when nothing is left for
either side.

A partial liquidation of a basket sells what its health target needs, within
the ceiling every partial liquidation follows, and becomes a full close when
the remainder would be too small to keep open. An exit instruction that reduces
a basket finds a workable size with coarse token units too, and the smallest
partial repayment is one figure for every route.

The previews of a basket match, a slot fill and a partial repayment give the
same answer as the step they describe. A basket loan's lending asset must be
one with a live market.

VPFI that waits in a vault for someone else's basket claim does not count
toward the vault owner's fee tier.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4537-basket-claims-sizing-previews.md sha256=bd474908a1c2030b07a9d5651f77d45e127f2c2be9a0995268fdb19ed9bd0a87 -->

## Thread — Adding to and withdrawing from a named asset of a basket (PR #5309)

A borrower with a basket loan can now add more of any asset already in the
basket, from the wallet or from the vault, and withdraw some of one asset
while the loan is open. Each step names the asset. No other asset moves, and
an asset that is not in the basket is refused by name.

Adding puts the tokens in the vault that holds the basket and raises that
asset's own lock by what arrived. It is allowed at any time the loan is open,
also while that asset is paused, because it only makes the loan safer.

A withdrawal is judged on the whole loan at what would be left: the health
factor and the borrowing power, with the limit on the weakest asset counted.
A read states the most that can be withdrawn of each asset now. The tokens go
to the vault of whoever holds the borrower position.

Each step reports one event naming the loan, the asset, the amount and what
the basket then holds of it. A pause of any asset in a basket now stops the
same steps a pause of a single collateral stops.

Advances #4537.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4537-basket-leg-moves.md sha256=e8e5b7115b4558655dec66e86c284651dfd045dd8745035d9fa62022f66a7aaf -->

## Thread — A lender can sell its side of a basket loan (PR #5309)

A lender can now leave an open basket loan early, in the two ways a lender
leaves any loan. It can sell at once to a lender's standing basket offer, or
list the position and let a buyer accept.

The basket never moves in a sale. Its assets, their lock and the vault that
holds them are the same before and after. Only the lender position and the
principal change hands: the buyer's principal pays the seller, into the
seller's vault, and earned interest is settled as it is on any other sale.

The buyer's terms are held to the loan as it stands. A standing basket offer
buys the loan only if it names every asset the loan holds and each asset
opened at no more than the offer's limit for it. The buyer of a listing signs
every asset, the least the loan must hold of it and the highest opening limit
it accepts. If the basket fell below what was signed, the purchase is refused
with the asset named.

A sale needs the loan to be as sound as a new one: the health factor, each
asset's recorded limits against today's, and the whole basket's borrowing
power against the debt. A listing works even when new basket loans are
switched off, because it opens none. A matcher cannot fill a listing.

The reads a lender's screen uses now answer for a basket loan. The cash-out
options offer the sale to an offer only, and an advance is refused by name,
where before the reads failed. Selling to an Auto-lend slot and taking an
advance stay refused on a basket.

With this part a build carries everything an open basket loan needs: the seven
steps, the payments from the reserve and the public reads.

When a basket loan that was sold ends in collateral, the former lender is
still owed the interest they earned. What the lender's side recovered, the
cash and a slice of each asset, is valued together at the prices recorded when
the loan ended. The principal comes first, then former lenders, oldest first.
A former lender's part is taken from the cash and from every slice in the same
proportion and goes into their own vault, whoever collects first. A read gives
the part of each slice, and each piece paid has its own event.

Advances #4537.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4537-basket-lender-sale.md sha256=8eab9550f164243c5dd2dc061fdfcbd86e14613bd62341bd6af5b95e7de3b638 -->

## Indexer, agent and app fixes — Basket collateral added or released shows in the app (#4537)

The holder of a basket loan can add to one of its collateral assets or release part of one. The indexer now follows both steps. It does not take the new amount from the event: the step marks the loan as changed, and the indexer reads the loan's collateral from the chain again at a settled block. Until it has, the loan's collateral is served as not read, never as the old figure.

Both steps appear in the connected app's activity history, in every language, with the asset and the amount that moved. The collateral normally sits in the holder's own vault. When it sits in another wallet's vault, the row names that wallet, for an addition as the vault that received it and for a release as the vault that held it.

A lender selling their side of a basket loan lists it as an offer that names the loan's assets with no amounts, because the loan holds them. The indexer now serves such a listing with the loan's own collateral, so no surface shows it as backed by nothing. When the loan is not known or its collateral is not read yet, the listing says so.

Advances #4537. Basket loans stay switched off on every network.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4537-basket-moves-indexer-app.md sha256=384563901b1479b16c83b288e0770bec509b2ad3097504989bb92a5cada93c90 -->

## Thread — Basket loans can be repaid, and the reads answer for them (PR #5309)

A loan with a basket of collateral can now be repaid in every way a loan with
one collateral can: in full from the wallet, from the payer's own vault or
from the payment reserve on the due date, in part from the wallet or the
vault, and by an early close. Before this, each of those steps refused a
basket by name.

Every closing repayment gives the collateral back through one shared step. A
basket's assets go straight to the vault of whoever holds the borrower
position, one event per asset, and the borrower has nothing more to claim. If
that holder is flagged by the sanctions list, the repayment still completes
and the assets stay held until the flag clears. A part repayment moves no
collateral and needs no collateral price, so a missing price never stops a
borrower from paying down a loan. The payment reserve also pays a basket
loan's interest.

Settings that could never act on a basket loan are now refused when they are
set: the automatic extension limits of both sides and the lender's sale
instruction. Repaying by selling another asset from the vault stays refused
on a basket, by its own name.

Network totals, wallet summaries and a position's summary, picture and worth
used to fail when a basket loan was open. They now count or list every asset.
A value or a health figure is stated only when every asset in the basket has
a price. The position summary moved to the contract part that serves the
position's worth; anything that reads it by that part's own interface must
follow.

A new check lists every step whose code can refuse a basket and requires a
recorded decision for each one, so a step cannot be left out unnoticed again.
A network can also be asked which of the nine things an open basket loan needs its build
carries. Baskets stay switched off everywhere until all nine are carried.

Advances #4537.



_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4537-basket-repayment.md sha256=cd52ca01bbb4592fa8dd172743d2ebb2d490cee6dc74f3908a5d387bb82d3444 -->

## How much of each asset a basket sale may sell (PR #5309)

When a loan backed by several assets has to sell collateral, each asset is
sold only for what is still needed. Whoever runs the sale builds a swap quote
for each asset beforehand, so the sale accepts a small range of amounts.

The least is unchanged: the amount that is sure to cover what is still
missing after the earlier assets were sold. The most is now judged over the
whole sale, the way a loan backed by one asset is judged: everything sold,
each amount at its lowest accepted price, is worth at most what is needed plus
2%, and never more than is pledged. Before, the most also moved with what the
earlier asset happened to raise, so a quote built from the preview could be
refused although every swap went well.

The 2% is counted once, however many assets are sold, including when a partial
sale goes on to close the loan. Where the money goes does not change: the
lender side is paid what it is owed, the fee is on the debt, the caller's
reward stays within its limit, and any extra belongs to the borrower side.

A liquidation of such a loan either sells part of it and leaves the loan open,
or closes it. The chain now decides which one from its own preview before
anything is sold, and the preview tells the caller which quotes to send. The
liquidation's partial sale moved to its own module, so each part stays within
the contract size limit.

After a partial liquidation brings a loan's health back to 1, the record of
earlier failed sales for that loan ends, for loans with one asset or several. A
later fall in health starts a new record.

The launch check for loans backed by several assets now asks for this too, and
expects every step to work on test networks as well as main networks.

Advances #4537.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4537-basket-sale-range.md sha256=e57c1421bbbd4f37c43fd2703d7b0b56c2e132f8b0321172e3a352fc1c2a9685 -->

## Keeper — single-collateral passes leave basket loans alone (basket loans, part D1)

A basket loan keeps its two or three collateral tokens in its own record, and
its single collateral field is empty. Every keeper pass that sells a loan's
collateral quotes that single field, so on a basket loan it would quote a sale
of nothing or retry a refused call on every run. Until the basket close-out
routes exist and the keeper is taught to use them (parts D2 and D3), each of
those passes now checks the loan first, at the point where it has decided the
loan's step is due: the health-factor liquidation, the past-grace default and
the in-kind close, the periodic interest sale and the exit instruction run.

The check reads the loan's collateral kind from the contract rather than
inferring it from an empty field, and it fails closed. A basket loan is
skipped with the reason "basket-no-route". A loan whose kind cannot be read,
or whose signals disagree, is skipped as "basket-check-unread" and is never
treated as single collateral. The one exception is the contract's own answer:
a contract with no collateral-kind view predates baskets, so a loan there that
names its collateral is single.

Two reads come before that point and are refused by the contract for a basket
loan: the health factor the liquidator scans, and the exit preview, which
refuses a basket loan whose holder has set an exit instruction. The keeper
reads both refusals as what they are. In the liquidator a basket loan is a
named gap: its health is unwatched, so the scan is not reported complete. In
the exit runner it is a basket skip, kept apart from the unread loans.

Because a pass only asks once the loan's step is due, every such skip is one
the operators need to know about. Each is counted and kept during the pass,
and after the pass's loans the run sends one alert listing them, bounded by
the pass's own deadline so a slow alert channel never takes time from the
loans. Each loan re-alerts only after thirty days per pass and state. Price
checkpoints no longer list an empty collateral address as an asset to
record.

The collateral top-up and the dated fallback end are not changed here: both
simulate before sending, so on a basket loan they send nothing, and their
alert and basket routing come with part D3. The keeper health page's skip
column arrives when the basket branch takes the latest main. No new switch:
the check runs inside passes that already have their own.

Advances #4537.

> Caveat: a basket loan whose liquidation, default, periodic sale or exit run is due is skipped, not acted on, until parts D2 and D3 land; the basket branch must not go to a wave before they do.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4537-keeper-basket-d1.md sha256=c2ba03700b83a300d1ec9ff48117d35ef30eba4503b54377f3a525ed2726e666 -->

## Keeper — basket loans are liquidated, defaulted, settled and exited (basket loans, part D2)

The keeper can now run every step that sells a basket loan's collateral: the health-factor liquidation, the default after grace, the interest sale and the borrower's exit instruction. Each pass reads the loan's kind first. An ordinary loan is handled as before; a basket loan goes to the basket form of the same step. It ships disarmed behind one new setting, `BASKET_SERVICING_ENABLED`, on top of each pass's own. The keeper never reads the switch that admits new basket loans, so open ones are still served after that switch goes off.

A basket sale needs a swap quote for each asset it sells, and the contract decides which assets those are as it sells. The keeper finds them by simulating the step and quoting what the contract asks for. In a close-out each amount covers the need plus 1%, less what the assets already quoted are sure to raise. If the price moves past a quote before sending, the keeper takes a fresh preview and quotes again at once, and it sends only a call whose final simulation shows what it does. No funds pass through the keeper: the contract sells from the borrower's vault and pays the parties itself, less the caller's incentive it already states.

When no route works, the contract records the failed sale, and only a second failure at least ten minutes later lets the lender receive the collateral itself. The keeper sends that first failure, since it is what starts the wait, but only when every swap venue the network lists was asked in that run and every one answered. If one was silent, rate limited or could not be asked, nothing is sent, the keeper alerts, and the next run tries again, so a fault on our side cannot start the wait. The later send that hands the collateral over passes the same check. The past-grace default now looks on every network, on each run, for sales recorded as failed in that window, whoever recorded them, and tries them again with fresh quotes. This applies to ordinary loans as well: until now a loan's next turn could come after the window had passed.

Health readings and alerts now cover basket loans, and the hourly price checkpoints, the liquidity checks and the daily price snapshot include every asset in a basket. The keeper's published step list gains the four basket steps, each judged late by its own interval. The ledger of open steps records all five basket entry points as backed by the keeper, and a recorded gap can now name the switch it holds: the check refuses a deployment that turns that switch on.

Advances #4537.

> Caveat: a basket loan with an asset the contract cannot price has no health figure, so its health is not watched; it is named in the log and alerted.
> Caveat: arm `BASKET_SERVICING_ENABLED` on a network, and see the four basket steps running there, before new basket loans are switched on.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4537-keeper-basket-d2.md sha256=9cac98956b412dc8365788a93f4c73e0f1249049d7ff50de4e2bbee49c1b1fe5 -->

## Auto-lend — loans opened in one transaction go into one borrowing (PR #5309)

A borrower who opens several loans in one transaction, for example by accepting two offers in one multicall, can now put them all into one borrowing in that same transaction. The new BorrowingFacet entry groupOpenedLoans is meant as the last item of the borrower's own multicall. It reads the loans that this transaction opened for the account and puts them in one borrowing: the borrowing this transaction opened for that account if there is exactly one, otherwise a fresh borrowing with default settings and no reserve. It never adds them to a borrowing an earlier transaction opened, and it copies nothing from one.

The contract keeps the list itself. Loan creation notes every loan it records under the borrower position's holder, and opening a borrowing notes the borrowing under its owner. Both lists live in transient storage, so they exist only for that transaction and nothing is written to lasting storage. The caller cannot supply or edit them. Lender-sale vehicles never reach the loan record, so they are never listed.

Each loan joins through the ordinary add rule, with the existing BorrowingLoanAdded event: the eligibility check, the pair check, the most loans a borrowing may hold, and the settings-carry check all apply. No value moves. Only the account's manager may call it. It refuses, by name and moving nothing, when the transaction opened no loan for the account, when it opened more than one borrowing, when a loan is already in an earlier borrowing, when the loans are on different pairs, when a loan's borrower position has left the account, or when, for a protected account, a join would loosen a setting that must wait. In that last case the borrower adds the loan later through the ordinary gather, which applies the wait. Because the step is part of the same multicall, a refusal undoes the whole route, including the loans it opened.

Statement VLT-169. Design note: docs/DesignsAndPlans/GroupOpenedLoansDesign.md. Closes #4786.

> Caveat: the app routes (the borrower's multicall that ends with this step) are owned by the app threads and land there.

In alpha05, "Borrow now" can now take signed lender orders beside the instant market, behind a build switch that ships off (VITE_GROUPED_BORROW). A signed order is taken whole, at its own amount, rate and collateral, and the borrower signs their terms for each one. The borrow goes as one transaction: each signed fill, then the instant borrow for what is left, then the grouping step where the network routes it, so either every step lands or none does. The review states each signed loan on its own line, how the loans will be kept, and an order book it could not read as unread, never as "no signed orders". Where the network has no grouping step, the receipt offers a separate step afterwards that moves the signed loans into the borrowing; it moves no tokens, and a loan that must wait a protected account's delay is said to wait. The outcome of every step is read from the transaction's own logs.

Every limit the transaction meets is known before the app picks a signed order. With the instant market off, its standing lenders displace no signed order, so a borrow from signed orders alone still works. Signed and instant loans count together against the most loans one transaction and one borrowing can hold. One lender's signed orders share that lender's free vault balance, so the app never plans two orders the balance covers only once. A borrow with no instant part asks the wallet for the signed orders' own collateral and no more.

Signed orders and standing lenders are now planned as one list, in the order the borrower chose: with "fewest lenders", one lender covering the amount is taken over several signed orders that are slightly cheaper. The review's comparison of the two orders covers the whole borrow, signed orders included. An offer that is past its own expiry, or that would lend less than its own smallest part, is no longer counted as a lender. When the protocol passes over a lender the app had counted on, or answers with another rate, the app plans again without it, up to four times, so a lender that cannot fill never pushes out a signed order that can. If a signed order takes so much of the collateral that the rest cannot be borrowed, the app also asks for the borrow without signed orders and uses it only when it gives more. A signed order above the borrower's highest rate, or needing more collateral than the wallet holds, is not used.

With the switch off, the review now says that signed lender orders are switched off in this app and were not looked for, instead of leaving them out silently. A borrower or lender who takes an offer whose rate follows a market link now signs the rate the review showed. The app signed the offer's own typed rate before, which the protocol reads as the taker's limit there, so an order lending above its floor could be refused after signing.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4786-group-opened-loans.md sha256=d6c34d34b26b3b0e6045b2c21d78c9e2caa456c0717cb077a8e904587d38df28 -->

## Thread — One rule for a forced sale that fails (keeper and both apps)

When every route of a forced sale fails, the protocol undoes the sale and records the attempt. After a second recorded failure at least ten minutes later, the loan can close in kind instead, which hands over the collateral rather than the sale's proceeds. The keeper used to decide in several places whether such a sale was worth sending, and the answers differed. A default was held back forever when every exchange said it had no route, so the in-kind close could never open; a liquidation could be sent and recorded as a failure although one exchange had simply not answered.

There is now one rule, used by the default and liquidation steps for loans with one collateral asset and with several. A sale that works in the dry run is sent. A sale that would fail is sent only when every exchange the network lists was asked in that run, every one answered, and no earlier failure is still inside its ten-minute wait. Otherwise nothing is sent, and the next run asks again.

The wait for a silent exchange has a stated end. While another exchange answered, it is six hours for an overdue loan and one hour for a loan under its liquidation line, both adjustable up to a ceiling. While none answered, it is twenty-four hours and six hours. Only time in which the keeper could read the network counts, and the count goes on after a restart or on the standby machine. The sale is then sent as the same real call it would have been. A list of exchanges that could not be read in full does not end the wait.

An exchange now counts as having answered only when it clearly says it has no route. A refusal the keeper or the apps do not recognise, such as a bad request or a rate limit, counts as no answer. The keeper logs what the exchange said, so a new kind of refusal can be recognised later. When every exchange declines, the keeper sends one real route on an enabled exchange, because the protocol does not accept an empty list.

A close in kind also needs the protocol to have a failed sale on record already and its wait to be over, and no accepted sale of the lender's position to stand in the way. While one failure is on record and its wait still runs, a second failing sale is not sent.

A sale held back this way is logged as `sale-held` with its reason and raises an urgent operator alert: one for each silent exchange and network, with the number of loans waiting and the time left, again halfway and in the last hour. The skip count in the keeper's log is now `loan-skips` instead of `basket-skips`.

Both apps read the same dry-run ending. When a close-out would sell nothing and only record a failed attempt, they now say so and send nothing. Closes #4960.

> Caveat: a network whose exchanges all need a quote has no route to send when every one of them declines, so its loans stay held, with an alert, until an exchange gives a route.
> Caveat: when the node cannot run the dry run and an exchange did not answer, the sale is held for the same stated time.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4960-one-rule-for-a-failed-sale.md sha256=aebf677a7445027897cbd664a538fede081e7b79ec853a466cfb2fee02b71bdf -->

## Thread — A co-signature or a cancel of a waiting payout can be signed and sent by another wallet (#4973)

A signer of a protected account can now sign a co-signature of one waiting payout, or a cancel of it, and let any wallet send it and pay the network fee. Until now a signer had to send both itself, so a signer whose wallet held no network coin could not act. The signer's own call still works.

A signer sees only the message. So the co-signature states the whole payment: whose payout it is, which one, the token, the most that may still be waiting, and who is paid. If any of these differs from the waiting payout, nothing changes. After a payout was released in part, less is waiting, so a co-signature signed before still stands.

Every rule is asked of the signer, never of the sender: it must still be a signer when the message arrives, it never approves a payout to itself, and a signer on the sanctions list may cancel but not co-sign. The sender chooses nothing and receives nothing. A signature is good for one use until its deadline, and the signer can void an unused one, also during a pause.

No funds move in either step: a co-signature lets a later release pay, and a cancel leaves the asset in the vault. One event names who sent the message.

> Caveat: the platform's own sender does not carry these two messages. Another wallet has to send them.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4973-signed-payout-steps.md sha256=c28915b219c75c2fab2cf6db322a2e252af856d3b3270f49921f04f0f6713555 -->

## Signed safety steps: someone else may pay the network fee

A holder can now sign one of three steps, and any wallet may send it and pay
the network fee: repay a loan from their own vault (in full or in part), add
collateral from their own vault, or collect a repaid loan's side into their
own vault. A signed step is the signer's own step: every balance, claim and
wait reads as if the signer had sent the ordinary step. One extra event names
who sent it.

**Where the money goes.** A repayment and a top-up take only the signer's own
free vault balance, and a repayment never takes more than the most the signer
allowed. A claim pays the position holder's own vault. The sender chooses
nothing but the moment and is paid nothing.

**What each message says.** It names the loan, the token and the amounts, has
a last second, and works once. A signer can cancel a message before it runs. A
claim also names how often the position had changed hands, so it ends for good
when the position moves.

**What stays as it is.** All the ordinary step's rules apply to the signer:
the wait of a newly held position, the account lock, the screens and the
lender's agreement to part repayments. Signed claims work only for loans that
were repaid, and only while collections run by others are switched on.
Repayments and top-ups stay open in a pause.

A preview for each step says what it would meet now and, where the refusal
lifts by itself, when.

Advances #4973 (#4201).

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4973-signed-safety-steps.md sha256=785456f6c4ed49532b9508ea2c390f775285cca36db8488dec189a60192a28f6 -->

## The interest ledger says what is already paid (PR #5309)

The public read of a loan's interest ledger now also states how much of what the lender position earned has already been paid by the borrower and waits in the money held for that position: once before the platform's fee, and once as it is held. Both are zero when nothing waits, and after the loan has closed.

A screen for selling a lender position can now show two figures apart: what the seller is paid at once when the sale completes, and what stays as the seller's claim on the loan, paid from later payments.

The sale itself and the read use one rule, so they cannot disagree. No money moves differently.

Advances #4977

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4977-ledger-held-interest.md sha256=07bacc7994a9d3696118009178d1b54e10d2bb83dbd842ec6c7657a6077ba98c -->

## Thread — alpha05 follows the new contracts: NFTs are sent, settings are named, repayments wait (PR #5309)

An NFT is no longer approved for the protocol to pull. Wherever a flow sets an NFT aside (as collateral, for rent, or simply added to the vault), the wallet sends it to the owner's own vault, and that one send names exactly what it is for. An NFT that already rests free in the vault is set aside by a signature instead; a protected account always sends. If something stops the flow after the NFT has arrived, the page says so: it rests in the vault, set aside for nothing, and can be withdrawn.

Every step that adds to a vault now states the version of the account's settings the owner was shown. If the account was loosened in between, the step stops once with plain words before anything is asked of the wallet.

Repayment stays open while a loan can't default because a price is missing, and the pages say so. A claim can be collected in parts when a token refuses one of them. The fee texts follow the yearly limit and announced rises, and the loan page states a very small opening fee as such instead of calling it unrecorded.

"Run it yourself" carries the keeper's four new steps, and the guide describes all of the above.

The app also says less when it knows less. A finished step calls a part "not done" only when something shows it: the transaction failed, its own record says otherwise, or the chain still shows the old value; a missing record alone is "not known". A step's review and result now belong to one network and one wallet, so the same loan number on another network never shows them. Contacts, shared lists and alert settings kept in the browser that can't be read are said to be unreadable and are never written over; starting a new list is its own confirmed step. When a network doesn't answer while a passkey account is looked up, the app says that instead of "no account".

A withdrawal stops before the wallet when the protocol's own test run would send it somewhere else than the review said. Any second signer may co-sign a waiting payout, also after another one has. A contract wallet may now take back an asset it sent straight to its vault.

An NFT behind an overdue loan can be sold on its loan's page where the borrower allowed it: anyone starts the sale, and any wallet buys at the falling price, stating the most it takes. An NFT that its own contract kept in an ended listing's locker is shown with the step that brings it home. A secondary signer can sign an approval or a cancel of a waiting payout and pass it as a link for any other wallet to send. A waiting change of the Ready period can be cancelled, and a new vault's first higher risk level is shown as counting at once.

Before an NFT leaves the wallet, the app works out the vault's address from its own record of the network and stops when a node names another one. Withdrawals name the least that must arrive, and a payout that would deliver less is cancelled and asked for again.

Advances #4988.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 4988-alpha05-wave10.md sha256=8510eebf15e61a70f3d4de1d5d8601a4fb5213a20cd70f26fe948e56a33c54f2 -->

## One withdrawal path for the lending balance (PR #5309)

Taking money out of the lending balance now goes through the same Withdraw as every other asset in a vault. The amount leaves the lending balance and is then paid to the owner's wallet at once, or waits as a queued payout with its own number, by the rules the vault's other withdrawals follow. A locked or recovered account's amount stays in its own vault as free balance.

The step says what happened: its result and its event name one of three outcomes (paid now, queued, or kept in the vault) and the queued payout's number. A new reading, `lendingBalancePayableNow`, gives the amount that would be paid at once. The transfer itself is recorded where it happens, by the vault.

The vault adapter for outside aggregators follows: the most it offers to withdraw is what can be paid in one transaction, and a new step asks for a larger amount, which waits in the queue and can be taken out once it is released. Its share value does not change while the amount waits.

Every payment from a vault to its owner's wallet, to an address on the account's list or to its recovery address now carries a permission for exactly that payment, used once, which the place that pays asks for. The withdrawal limit gives it for what may leave now, and for the way out during a long pause, which it counts and never holds. The recovery of an account by its recovery address carries its own and is not counted. The Diamond states the rule in `withdrawalLimitRule`, so a launch check can read it.

Advances #5003.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 5003-lending-balance-withdraw.md sha256=eaddf79205af4010c4fba5a943a9703cfa2a999bb882b479711ba640728f393b -->

## Thread — Activity says what an Auto-lend withdrawal did (#5003)

Taking money out of the Auto-lend balance can now end in one of three ways: it is paid at once, it waits as a queued payout, or it stays in the account's own vault. The main app's Activity page names which one happened, in every language. A withdrawal that was paid keeps its earlier label.

The whole step is one row, named for the Auto-lend balance rather than for the vault withdrawal recorded beside it.

The app also explains, in every language, a withdrawal that is refused because part of the amount has to wait first.

Advances #5003.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 5003-lending-withdrawal-activity.md sha256=6eebd8dfb115cd0c020cda45902a39fdb20edf78567d73047f68eee6aa915cd0 -->

## alpha05 — a withdrawal says when it waits (PR #5309)

Money an Auto-lend owner takes back now leaves through the same withdrawal as anything else in the vault. alpha05 follows: the Vault page's Withdraw, an Auto-lend take-back and the withdrawals inside Claim everything all read one rule for where the money goes.

Without protected mode a withdrawal is paid at once, unless the platform's withdrawal limit applies. Then the whole amount waits in the payout queue. The review says so before signing, with how long it waits, and on the Vault page and in Auto-lend how much could be paid at once as a smaller withdrawal. A protected account is told the longer of its own delay and the limit's.

In Claim everything each withdrawal's destination comes from the dry run of the whole batch, because several withdrawals in one transaction count together. The finish card says which were paid, which wait and which stayed free in a locked account's vault.

During a pause, a protected account's withdrawal can still join its payout queue, before and after the escape route opens, and the Vault page says so. Money can be taken back from Auto-lend once the escape route opens. If a recovery address is in force then, the review names it as the address that is paid, and the transaction names it too, so another address is refused. A locked account withdraws nothing, and the page says that as well.

The payout queue is no longer described as empty for an account without protected mode, and a release that pays only part says what stays queued. In Activity, a take-back from Auto-lend leads its line and says whether it was paid, queued or kept in the vault.

Advances #5003.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 5003-withdrawal-wait-alpha05.md sha256=ffc6f129857a4e1ce9a595b23837acdd445bffe1c41eb1051737508f00f04ba9 -->

## Thread — A loan opens on its assets as both sides agreed them (#5018)

Every loan now passes one question about its assets at the moment it opens, whichever route brought the two sides together. No asset the loan uses may be paused, and each asset's market standing at that moment must be the one each side's own terms state. If either differs, or the standing can't be read, the loan does not open and nothing moves.

A signed offer now carries the standing of both assets, and an Auto-lend slot records it when the lender sets it. A lender or borrower whose terms no longer fit posts or signs them again.

A position sale into a slot and a takeover ask the same question against the loan's record. The previews give the same answer before anything is sent, naming the asset and what each side recorded.

No money moves in this check.

Closes #5018.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 5018-loan-assets-as-agreed.md sha256=2c4d30c324b39b27d0674324f2d0677dda7341e2d6eb0f1b37f8dc56f443bdd2 -->

## Thread — The loan page names the asset a close-out waits for (Issue #5020)

When a loan that opened with prices can't be closed out because one of its assets has no usable price, the loan page now says so. It says the close-out waits for everyone, that nothing moves, and names the asset it waits for. There is no button while it waits. The page reads the price again by itself and offers the close-out once the price is back.

The page no longer describes a close-out without a price, because that outcome no longer exists for such a loan. The activity list drops the matching line.

The grace-period sale card reads the default's route by its name, held to the contract's own list by a test.

The Advanced guide, in all ten languages, and the whitepaper describe the wait in place of the old outcome.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 5020-close-out-waits-app.md sha256=749fde80560c017c43ffa696aa8fbd3096b86fbfa06c89c180b25ce743959c81 -->

## Thread — Fixed ranges for three settings, and an unused role removed (#5058)

Three admin settings accepted any number. Each now has a range that no change can leave without new code: the lowest health factor for a repay-with-collateral order (1.0 to 2.0), the trade sizes used to judge how easily a token sells (1,000 to 100,000,000 PAD, still rising from the smallest to the largest), and when the treasury may convert a fee token (a value of 100 to 10,000,000 and a longest wait of 1 to 365 days). A value outside the range is refused, and the refusal names the setting and both ends. Zero still means the default. No default changed.

A few settings have no fixed range for a stated reason, such as limits counted in a token's own units. The settings guide now names each of them and says why.

The oracle-admin role is removed. It controlled nothing: price settings live on the price guard and change only through its own delayed changes. The handover, its checks, the shared queue reader, the watcher and the operations guides no longer mention it.

The treasury conversion settings now sit with the treasury's other functions in the code. Their names and behaviour are otherwise unchanged.

Closes #5058

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 5058-setting-ranges.md sha256=87ab9817c4bae6175c1660935ae79f66bc2b7e8df317c474e71769b36536d215 -->

## alpha05 — rental reviews say whether other apps can see the renter (PR #5309)

When an NFT is rented, the owner's vault records who may use it. Some collections
keep their own record of a user, and the vault then writes the renter there too.
Many collections keep none, and an NFT with several copies never does, so a game
or an app outside Vaipakam may not see the renter.

All four rental reviews in alpha05 now say which it is: renting an NFT, asking to
rent one, listing one and taking a renter's request. A running rental's page says
it as well. When the collection could not be asked, the line says that, never "no".

It is information only and never stops a rental. If the collection's answer
changes before the wallet signs, the review shows it as a change. The user guide's
rental pages say the same.

Closes #5062.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 5062-alpha05-renter-record.md sha256=06da939b24d870c50e6d6a4453ed4891fbfba5feab77329ca9aeabd814bc76ad -->

## Thread — Rate auctions: name the bids to settle, and widen the borrower's limits (#5078)

After a rate auction closes, whoever settles it now names the bids whose loans should open, in any order and a few at a time. The close has already fixed the one rate, each amount and each share of the collateral, so the order changes nothing for anyone. A loan that cannot open at that moment is reported with its reason, changes nothing, holds back no other bid, and may be tried again until the auction's end time.

A bid loses its turn only for a reason of its own, such as the bidder's account being locked. A pair that asks for a higher access level than it did at the open no longer costs a bidder its turn. The settle is finished when every filled bid has had its turn, and only then, or at the end time, is the collateral that no loan took released.

While an auction is open, a move in a market reading no longer refuses new bids. The check a bidder makes before bidding now names what would keep the loan from opening at that moment, and the bidder decides. What the pair asks of a bidder is what it asked when the auction opened, or less where it asks for less today.

The borrower may widen the two limits it set at the open, the lowest liquidation line and the largest liquidation discount, for as long as a loan may still open. A limit can never be made narrower, no money moves, and one event states both limits before and after.

An auction's loans were sized at the open against the smallest loan the platform opens. That test is no longer repeated when each loan opens, so a small fall in the lending asset's price does not leave a bid of exactly that size behind.

Closes #5078.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 5078-rate-auction-settle-and-limits.md sha256=b6fe2a95886419a63e094be91aa79654a25510b510570fd5899e46ca8d6bd7cc -->

## Thread — The keeper tells an owner when a protection change can be applied

When the owner of a protected vault asks for a change that loosens its
protection, the change waits, and the owner then applies it. It lapses if it
is not applied within one more delay. The keeper no longer sends the step
that applies such a change. It tells the owner instead, on Telegram and Push,
that the change can be applied now and the last date it can be.

The notice covers a lowered delay, switching protection off, an unlock,
switching the second signature off, a shorter replacement delay, a recovery
claim setting, adding a destination, adding or removing a signer, and a
replacement of the owner's wallet, which the new wallet completes.

Whether a change can be applied is asked of the chain, as the wallet that
would apply it. While something still holds the change back, such as a payout
that is still queued, no notice goes out. Each change is told once, and once more
if a different delay has moved its last date.

This runs with the owner alerts and adds no switch. The agent is published
before the keeper, because it writes the message. Advances #5092.

> Caveat: the unlock of position tokens that waits in the same way is not told
> yet.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: 5092-keeper-change-ready-notice.md sha256=64e0c0f1f583d4d6c1f1ac19806efe858c27d20ee9cfaa61514c235a5cff6e3b -->

## Preparing a deploy on GitHub has the memory its build needs

The build that prepares a deploy compiles the whole contract tree at once. With
the tree's present size that takes all the memory of GitHub's standard machine,
and the machine was shut down in the middle of the build. The normal checks
already add swap space before the same build. The deploy build, its checks and
its rehearsal now use that same step. Nothing about the contracts, the deploy
plan or the signed result changes.

_Committed 2026-12-30 15:33 UTC (52ce1bc2b)._
<!-- assembled-fragment: 5225-deploy-build-memory.md sha256=22e5915d8d00a5ce58cf38367abb900204eb2298641340210e36f77650374910 -->

## The 0x and 1inch adapters call one fixed contract

The two adapters that sell collateral through 0x and 1inch now take one
address when they are deployed: the contract that venue asks us to approve,
which is also the contract its quotes tell us to call. The adapter approves
and calls that contract and nothing else, and refuses by name a quote that
points anywhere else.

Before this, each adapter kept a list of contracts it was allowed to call,
which governance had to fill and keep up to date. Our 0x quotes always name
0x's allowance holder, but the deployment steps filled the list with other
0x contracts, so every sale through 0x would have been refused and sold
through the next venue instead. There is no list any more, so there is
nothing to fill in wrongly and nothing to keep up to date when 0x releases a
new version.

The adapters no longer have an owner or any setting. If a venue ever moves
its contract, a new adapter is deployed and registered in place of the old
one, by the same governed step and wait as any other change of route. Until
then that route is skipped and sales use the others.

A new read-only check compares each registered adapter with a live quote
from its venue. The deployment guide asks for it after the adapters are
registered and again before launch.

The adapter for Uniswap V3 style venues works with both kinds of router in
use. Some networks run the newer router, whose call has no deadline of its
own, and some venues keep the older one. The deployment reads which kind the
router is and refuses one that is neither, so a venue can't be registered with
calls its router does not know. On both kinds the swap runs in the
transaction that asks for it, so it needs no deadline of its own.

The adapter for Balancer is removed. No network used it, and nothing could
quote it reliably. The flash loans a liquidator may take from Balancer are
not touched.

Funds move as before: a sale approves the exact amount for one call, the
approval is cleared afterwards, and anything unsold goes back to the seller.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: aggregator-adapter-one-venue.md sha256=ab451de3161c3539ef80b72d217c1be472df1f438b44a3aa81d64e94cbe40a9f -->

## Recover says which sanctions answer would bar your vault

Adopting an asset sent straight to your vault asks you to say where it came from. The protocol checks that address twice: against the platform's own sanctions list, and against a second screen where a network has one.

The Recover page now asks the same two questions. Only the platform's own list can bar your vault, so the page says so only then. If just the second screen refuses the address, the page says the adoption is refused, nothing is recorded and your vault is not barred.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: alpha05-adopt-own-list.md sha256=288d7877189eb78b3a47fe52836d6a4971a2bb04c93226dad7f627fdae570a64 -->

## alpha05 — You apply each waiting safety change yourself, by a stated last date (PR #5309)

A change that loosens a protected account waits the account's delay first. When the wait is over, the account's owner now puts the change in force, and has one more delay to do it. A change not applied by then lapses: nothing changes, and the owner can ask again.

The Account safety card shows both dates for every waiting change: when it can be applied and the last moment it can. Each change that is ready has its own Apply button and its own review, because the vault applies one change at a time. The review names the change, its last date and what it does. For a shorter delay it also says that other waiting changes then have less time left to be applied.

The unlock is asked for and applied from the same card. Both steps work while the protocol is paused. The other changes wait until the pause ends.

Payout destinations and secondary signers follow the same rule. A request that lapsed no longer holds a place and does not have to be cancelled first: the page says that it lapsed and offers to ask again. A signer's removal shows the date to carry it out by; if it is not carried out, the wallet stays a signer.

The recovery claim setting and the replacement wait, which this app does not change yet, are still only listed while they wait.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: alpha05-apply-waiting-changes.md sha256=c233305a774f1a8ada2e382f5d252f82bc5874fb2374f50a9c2cfc742b8881c4 -->

## alpha05 — what an Auto-lend's lent share means (PR #5309)

An Auto-lend's history states how much of the money behind it was out on loan, on
average, over the period the index covers. The card now says that this money is
what the Auto-lend had lent plus what it could still lend, and that one lending
balance stands behind all the owner's Auto-lends in a token, so the same money can
count for several.

When the minimum rate follows a market link, the card says that it can be higher
than the figure shown. An Auto-lend against a basket is named as having no such
history, not as a failed read.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: alpha05-auto-lend-history-words.md sha256=2a0b70d3d235be2323753681e6e66f869e1911819991abf0163cdae018bc9f81 -->

## alpha05 — a lock on every account, and reviews that ask again (PR #5309)

Any account with a vault can be locked, with or without protected mode. The Account safety card now offers the lock and its unlock to both, says when an account without protected mode is locked, and states how long the unlock waits. Payouts and NFT withdrawals say they are held while the account is locked.

During a pause the card keeps open every step that makes an account stricter: switching protected mode on, locking position tokens, accepting to be a signer and asking for a second signature on every release. Only the steps that loosen an account wait for the pause to end, except the unlock, which can be asked for and applied.

When a review is read again and a figure changed, the reader's earlier consent is taken back, or the next press of Confirm only acknowledges the new figures. This now holds in every review, and a send that stopped before the wallet says that nothing was sent.

The fee explanation shown when accepting an offer no longer mentions a share paid to the person who accepts: no such share is paid.

A browser that can read its storage but not write to it is warned of a changed setting once, not each time.

Closes: n/a

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: alpha05-lock-without-protected-mode.md sha256=883c019ada605c5610882cfa5da2ec15d786b202320d631e91ec12c570f001ae -->

## Collecting a payout keeps the position token as a receipt

The claim pages and the user guide now say what happens to a position token when its payout is collected. The position closes, and the token stays in the holder's wallet as a receipt that can collect nothing more. It is not burned.

The guide also says where a lender's payout goes: into the lender's own vault, to withdraw from there.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: alpha05-position-token-receipt.md sha256=7a979e4582c4081d0ada7e8819195acf4d21bf0b08423735f6dc19642655e061 -->

## alpha05: a lighter first visit after wave 10

The new contracts made alpha05's first screen heavier. Two things it does not need there have been taken out, about 40 kB of download: the parts of the contract error list that no page shows, and the steps that change a protected vault, which now load with the pages that send them. Error messages read as before.

The first screen's size budget rises by about 2% for what the new features do need there, and the budget file says why.

Closes: n/a

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: alpha05-wave10-first-load.md sha256=f78ae03735589d822bf9b70f01c956b7d610d6f30022e854c9575394320e3f2b -->

## alpha05: four pages and the browser scenarios follow the new contracts

Setting up lending now refuses a collateral the protocol has no price for as soon as it is chosen. Before, the refusal came only at the review.

The most a wallet can agree to pay for a paid push alert is 5 VPFI per loan side, the protocol's own ceiling. The page still named the old, higher one, and an agreement above 5 VPFI could not be recorded.

A full repayment reviewed after the grace period now says that it goes through only if it is mined before a default. Before, the review showed no such line.

When a change of a loan's terms waits only because the borrower side is newly held, the review now says from when the vault can pay. Before, it asked for more to be added.

The browser scenarios follow the protocol's current rules: a full repayment is taken until a default lands, a fee rise is announced before it applies, a wallet's first risk choice counts at once, and a maker who raises their risk level signs their orders again.

Closes: n/a

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: alpha05-wave10-page-fixes.md sha256=178de68fa4651de8733644b80e3bbacedff391b47fe6ee77e6e209b9ce099ce1 -->

## App: buying a listed lender position signs the loan's due date

When you buy a lender position that its holder has listed, your signature now
names the day the running loan is due, as the review shows it. The app reads
that day again just before it asks for the signature. If the day has changed
since you looked, for example because the loan was extended, nothing is signed
and the app asks you to review the listing again.

The rule is the same for every offer the app signs: the due date is one of the
terms the review and the signature must agree on.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: app-listed-position-due-date.md sha256=3e7c91eef1a3a995585be897b0e609429594c57014c75bbd00edd804ca56f909 -->

## Messages that say what the platform knows, and no more

**Repaying while the platform is paused.** When the borrower has an open order that sells their own collateral, the app's messages now say what happens to it during a platform pause: a full repayment takes the order down by itself, and so do a part repayment, an interest payment or added collateral from the holder of the borrower position or its manager. Outside a pause the order is cancelled first, as before.

**Claims.** A claim is shown as "nothing to claim" only when the chain answered so. A read that failed, or came back empty, is shown as not confirmed and asked again.

**Rental listings.** When a listing was sent and its result did not reach the page, the app says the listing could not be confirmed and asks the owner to check their wallet and offers before posting again.

**Smaller ones.** A loan change that would leave the loan late asks for more days in plain words, and the build refuses an error message with an unfilled value in it. The note about loosened account settings appears once also in a browser that cannot save it. Operator alerts name the platform's main contract by its own name on every test network. The website's overview states the opening fee's yearly limit in all ten languages.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: app-notes-that-say-what-is-known.md sha256=8b5313896532642bdb8ff7ff6c8a5dcd747257e9b056d14a41073b5afb366a01 -->

## Price settings — an approved change is open for 14 days

A change to the price guard, the feed register or the rate reference that has waited its time can be applied for 14 days. After that it reads as no change at all: nobody can apply it, and it can be proposed again with a full wait. Raising the wait of the price guard or the rate reference ends a shorter wait that was still pending. In the feed register a proposal is refused once any pair it names was changed after it was made, and the daily feed service withdraws such a proposal of its own and proposes afresh.

Advances #3337

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: approved-price-changes-open-14-days.md sha256=81bde8307cc4b5b374eb0cd112b7b8e4cac306ddbfccc77a0efd3dde2c31cd50 -->

## One network can be shut off from the others at once

Until now the only way to stop messages or VPFI moving between networks was to
pause a whole contract, which stopped every network. Now one network, or one
kind of message, can be closed on its own while the rest goes on.

The guardian (the Pauser Safe) or the owner closes, with no wait. Only the
owner opens again, through the governance wait, and the opening names the
closing it ends, so an opening decided for one closing never ends a later one.
VPFI moved by the token pool has its own lane, closed the same way at the
pool's rate guard, which now has the same guardian.

Nothing is lost by a closing. A send to a closed network is refused by name
before a token or a fee is taken. A delivery from it is kept by the bridge as
failed and can be run again once the lane is open.

The messenger's rules are stricter too. A channel's local contract can be
changed only while that channel is closed or the messenger is paused. New code
with another router or message version is accepted only during a pause. The
guardian can't be set to nobody, and ownership can't be given up. A pause made
on top of a pause counts, so a restart asked for the first one doesn't end the
second.

Each token that crosses is now stated by an event of its own on both sides:
the token, the amount measured, and the contract that sent or received it.

`close-network.sh` prints the calls that shut one network off on all the
others and reads them back. Closings and openings are sent to the operators'
alert chat. The indexer, the apps and users' positions are not changed by any
of this.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: close-one-network-lane.md sha256=d4fd9b0238080f65c63b949532b10d7676a2767fc687ca90e4de3cca9c8a6d9a -->

## Thread — The app shows a loan's figures as a close-out would read them (PR #5309)

The loan page, the positions list and the overdue-loan card now read a loan's health factor, its loan-to-value and the size of a default's sale through the platform's one close-out read. They therefore show the figure the liquidation or the default itself would use at that moment. Most of the time this is exactly the figure shown before.

When one of the loan's assets has only one price source answering, a liquidation may go ahead on that one price for a limited time. The loan page then says so, and until when.

A loan whose assets have no price still reads as not priced. A price that can't be used just now is a different thing: the page says it could not read the loan's health and keeps trying. It never reads as "no automatic liquidation applies".

A loan backed by several assets shows its health factor. It has no single loan-to-value, so none is shown.

The Farcaster card reads the same way. When a loan's health factor could not be read, the card says so in place of naming the lowest of the others.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: close-out-figures-in-the-app.md sha256=7e73c35e70e187c9a66376ffe006928b1873f52f51d0500676ef284b60da687f -->

## Close-out in kind — the ten-minute wait counts only usable time

When every swap route of a forced sale fails, the loan can move to a close-out in kind only after an earlier failed sale of it is ten minutes old. The wait gives anyone with a working route the chance to sell in between.

That wait now counts only time in which a sale could be sent. While the platform is paused, or while a network's sequencer is down or in its recovery window, the wait stands still and the stated opening time moves on with it. If a pause and an outage overlap, the overlap may be counted twice: the wait can come out longer, never shorter.

The opening time is worked out in one place. The single-asset sale, the basket sale, the event that reports a failed sale and the public read all give the same time.

No amounts change, and no funds move differently.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: close-out-in-kind-wait-counts-usable-time.md sha256=f3105c56d7635fdb57df7856c633993943560bb83ea1406826a2aefc2db7905e -->

## Thread — alpha05 reads what a close-out would do (PR #5309)

A loan's page, the loan lists and the steps a party may run themselves now take their figures from the platform's one close-out read. The health factor and loan-to-value a borrower sees are the ones a liquidation or a default would use at that moment. If an asset rests on one price source because the second one is silent, the page says so and until when.

The top-up, the exit and the default cards read their plans in the same place. A top-up plan that could not be read is stated as unread, on the card and in the reserve facts. It is no longer possible to mistake it for "nothing due", and no step is offered on it.

A default whose sale the protocol would not size now is told apart from a read that failed. The page gives the protocol's reason and names the asset where the refusal does, then asks again on each read. No sale venue is asked while it waits.

For a loan with several collateral assets, the exit card says whether the instruction is due, skipped, waiting or refused, and that this page does not send it. No single-sale figures are shown for such a loan. Its default is described the same way.

The shapes of these answers now come from the exported contract interface, so a later change stops the build and not the reader. Screens that prepare adding or taking back collateral keep the ordinary reads.

> Caveat: on a network whose contracts do not have the close-out read, these figures are shown as unknown. alpha05 is published again only after the fresh testnet deploy, which has it.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: close-out-previews-alpha05.md sha256=b38a941ea253f5c7e29fe125a3a202277cca61faebfd0b2367d6e336dd41175d -->

## Thread — Previews that answer as a close-out would (PR #5309)

Some assets are priced by one main source and confirmed by a second. When the second source goes silent, anyone may announce it, and after a full wait a liquidation or a default may go ahead on the main source alone for a limited time. New borrowing and withdrawals may not.

The platform now has one read that answers as those close-outs would. A keeper, an app or the flash-loan liquidator asks it for a loan's health, the size of a sale, the terms of a discounted liquidation, or what an instruction would do, and gets the figure the step itself would use at that moment. It also says whether that figure rests on one source, and until when. Outside such a silence each answer is exactly the ordinary view's own. A question that cannot be answered comes back with the step's own refusal, and never holds up the others asked with it.

A borrower's own protection uses the same prices. The collateral top-up runs during the silence. The exit instruction runs only where the holder has switched the calm-market wait off; that switch now also covers a sale priced by one source. With the wait on, the exit skips and says why. The plans, the previews and the events of both instructions say when a run rested on one source, and a top-up's event says when the health after it could not be read, in place of a bare zero. The event for collateral added by hand says the same of its two figures. A top-up's event also names the account that ran it.

Basket liquidations and basket defaults follow the same rule as single-collateral ones. Repaying from collateral by hand, setting an instruction, the periodic interest sale, new borrowing and withdrawals keep asking for both sources.

The three open steps that save a price for later readers now take the platform's reentrancy guard, so they can only ever save an ordinary answer. The check over open steps compares the entries that may rest on one source with the ledger, in both directions.

> Caveat: the exit instruction's preview called on its own reports no price during the silence; an app or a keeper must read it through the new read.

The same read answers for a loan backed by one asset and for a basket loan: the loan decides which view is used, and every answer names it. A question a basket has no view for is refused by name. What a collateral top-up would move now is read in this one place; the reserve's own view states the reserve and its instructions, and no longer repeats the plan.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: close-out-previews-one-source.md sha256=89164b28888718f2f56e9f1a837f2062a8df6e6a84c6bfd361d89f6bdaaf4216 -->

## Thread — Confidence readings: whole answers, exact sizes, one lapse time (PR #5309)

Four changes to how the platform reads a token's liquidity on chain and to
what it states about a confidence step.

Each size is now measured in units far finer than the token's own, so the
small roundings along a sale's path can no longer decide a size that sits
right at the limit. Liquidity added to a market never lowers its reading.

When none of a token's markets keeps a price and liquidity record over the
reading window, or a price the reading needs can't be read, no reading is
recorded, whoever asks. A missing price is never taken for thin liquidity. The attempt is refused
by name, the hour gets no verdict, and nothing about the token's steps
changes. The keeper logs the reason and sends nothing.

What a market answers about its past is read whole or not at all: both of its
lists must be complete and in place, and its average price and its present
price must be ones such a market can have. A market whose answer is malformed
is left out, and the others still count.

The confidence view states one time for the held step, `heldLapseAt`: when it
lapsed, or when it will unless an hour clears it. Hours that clear a lapsed
step on its way back do not move that time. The keeper's alert for hours with
no verdict now names when the step lapsed. This replaces the earlier field,
`heldClearedUntil`.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: confidence-readings-whole-and-stated.md sha256=6d64273d70a97fda04fc43a15abe942eead899fd2ffd6baa62d0abad5a8613ac -->

## Price feed register — a token with an owner's feed is the owner's

Some price feeds may be entered only by the register's owner: those Chainlink marks as high risk, new or custom, and exchange rates. Once a token has one, every change of that token's feeds is now the owner's, in whatever currency the feed is quoted. The proposing key can't add a second feed beside it. The proposing key also can't replace a feed with one of another pair name.

On main networks a proposal must name the directory file it was checked against. The register's symbols for the US dollar and ether can't be changed. The daily feed service follows the same rules and lists such changes for the owner.

Advances #2880

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: feed-proposer-scope-by-token.md sha256=7b09960d27a8b40219c0cbc97cf64b118deb45d97241674aa9011e5ba6d8c5be -->

## Price feed register — a proposer can be stopped at once

The key that proposes price feed changes can now be switched off at once by the Pauser Safe or the owner. Everything it had waiting ends with it and never comes back, even if the owner appoints the same key again. Only the owner appoints a proposer, and the owner's own right to propose can't be switched off.

A proposer can have at most four proposals waiting, so everything that needs reading before it takes effect stays a short list. A proposal that was withdrawn, vetoed, applied or can no longer be applied holds no place. The Pauser Safe can veto a list of proposals in one step. The daily feed service names the changes that found no place and proposes them later.

Advances #2880

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: feed-proposer-stop-and-cap.md sha256=2fdaa7e0f30c7890704e4f75a42630139daeabc6e5430e2817348cfdc0d447c4 -->

## Thread — The chain decides whether a loan is brought back or closed

The contracts now decide what a liquidation does to a loan: sell a part of the collateral so the loan is healthy again and stays open, or close it. The keeper reads that decision and the amount to sell from the chain, and no longer works out a part of its own.

One consequence is easy to see in the keeper's log: each liquidation it sends names the decision, "bring-back" or "close". The route that pays off the whole loan at once is only tried when the decision is to close.

Three things the keeper used to do are retired, because the contracts changed underneath them. It no longer sends a liquidation without a selling route in the hope that the contract pairs the loan with another one, since a liquidation no longer looks for a pair. It no longer records how often such a pair was available, since the time window that record measured is gone. And it no longer has a setting for how unhealthy a loan may be before a part sale is skipped.

> Caveat: the keeper does not look for pairs of loans that could be matched with each other. Matching is switched off on every network, and a finder is separate work. The database tables of the retired record stay in place, unused.

The settings `PARTIAL_LIQ_MIN_HF_BPS` and `MATCH_AVAILABILITY_ENABLED` do nothing any more and can be removed from a machine's file at any time.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: keeper-chain-decides-liquidation.md sha256=be9446b5e4b20b7fcf9a20f019d07ebcb96ddf23cdbb445c4ce7d2d9edda9cf3 -->

## Thread — The keeper reads a close-out's figures as the close-out would (PR #5309)

Every keeper pass that decides a liquidation, a default, an exit instruction or a collateral top-up now reads its figures through the platform's one read that answers as that step would. The keeper asks it always. In ordinary times each answer is the ordinary one. While an asset is priced by its main source alone, the keeper sees the figure the step itself would use, so it acts when the step can go ahead.

Many loans are asked about in one call. A page the network cannot answer in one go is read in smaller ones, and a loan that could not be read is reported as unread, never as healthy. A top-up plan the platform refuses is reported as not known, and nothing is sent on it.

The answer names the view it came from, so the keeper tells a loan backed by several assets from one backed by a single asset. The single-asset passes leave the first kind alone and say so.

A health warning to an owner now says when its figure rests on one price source and that a liquidation can go ahead on it, in every language the alerts have. If that cannot be read, the warning still goes out without the sentence.

The periodic interest sale, new loans and matches keep the ordinary rule and wait until both sources are back.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: keeper-close-out-previews.md sha256=08bcdef7edfffcb0f5bafac44e70a7876ba7b1c7d3ddd6a3ea57907ae236489f -->

## Keeper: past-grace loans wait for a missing price without holding others up (Issue #5020)

A loan priced at opening is closed out only at a price the guard vouches for, or once its last sale is over. Until then its default is refused. The keeper's default pass tries one loan a run, and a loan that waits for a price could take that try from one that can close.

- The pass now asks which loans wait before it picks one, by the same rule the attempt itself uses, and sets them aside. Its log names each and says what it waits for.
- The retry of sales that failed does the same when there are more loans than tries.
- Operators get one alert for each asset that has no price source, or whose token does not answer its decimal count, naming the loans it holds. It is repeated once a day while it lasts. When the asset reads again the alert is forgotten, so the next time is reported at once.
- A price that exists but is not trusted now also sets the loan aside. It raises no alert of this kind, because the price watchers already report it.

Nothing new is sent, and no switch is added: this is the existing default pass, behind its existing switch.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: keeper-default-waits-for-price.md sha256=982dace1c31a10734eeb55eba26f6e691452d5bc7f1996371262cec449a0419b -->

## Thread — The keeper follows the vault contracts' new payout, lock and sale rules

A withdrawal can now be held for two reasons: the platform's or the account's
withdrawal room is used up, or the token's price cannot be trusted now. The
keeper reads which one applies before it sends a release, sends a part where
the contracts allow one, and names what holds the rest. The owner's alert for
a new payout says when it is the price that holds it.

Locking an account from Telegram works for every wallet with a vault, whether
or not its protected mode is on. Only a wallet with no vault is told that
there is nothing to lock. The alert texts say "vault" instead of "protected
vault" for the same reason, in all ten languages. The agent is published
before the keeper, because it writes these messages.

The grace step for NFT collateral now starts the falling-price sale and
renews its marketplace order as the price falls (#3334). The price is the
contract's; the keeper never chooses one. Where the marketplace order cannot
be posted, the sale still runs on the platform and the keeper's log names the
reason. The switch keeps its name and stays off until it is turned on.

The auto-pause watcher gained a fourth alert beside its signals: a payment to
a wallet that took more of a token than all vaults together had left of it
for now. The contracts allow this in three named cases, so an operator checks
which one it was. This alert never pauses anything.

> Caveat: while a payout's holding reason cannot be read, only the
> contracts' own check decides whether a release goes out.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: keeper-follows-the-vault-changes.md sha256=a7d1c0402adc38b73250b669022f82c8af0f123942feae5e647f631c06351c4e -->

## Thread — A close-out that would hand over the collateral is recognised as one

Before a program closes a late or unhealthy loan it tries the call out and reads how it would end. When every sale fails and the loan would enter the in-kind settlement, the contracts now undo the failed sale together with its records. The trial therefore shows only that the loan entered that settlement, and the shared reader still looked for the failed sale's own record.

It now reads the settlement's record itself. The keeper's rules for such an ending apply again: the switch for settling in kind, every sale venue heard, and no accepted sale of the lender's position. The apps, which use the same reader, name the ending correctly too.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: keeper-in-kind-ending-recognised.md sha256=a894a7d36a260f1ee41d7a7cfc2dd3eed2d35148c0217155553a314713b0d09c -->

## Thread — One rule for how a late loan is closed

When a loan has to be closed by somebody else and every venue refuses to buy its collateral, the platform first writes the failed sale down. Only after a waiting time may the loan be settled in kind, which means the lender takes collateral instead of money. Until now each program decided by itself what to do with such a loan.

The decision now lives in one shared function. It reports whether a call would be a sale, a settlement in kind, only a record of the failure, or nothing yet, and says why. A settlement in kind is allowed only when the chain's own opening time has come, the call still tries a sale first, every venue the platform lists gave an answer, a trial run of exactly that call ends that way, and nobody has bought the lender's position. Anything that can't be read counts as "wait".

The keeper's two programs for late loans both ask this function. The one for unhealthy loans still settles in kind when all of that holds, and now waits where a venue was silent. The one for loans past their grace period can do it too, behind a new switch, `GRACE_SETTLE_IN_KIND_ENABLED`, which ships off. While it is off such a loan is skipped and the log says why. The switch is no guarantee: a sale that fails on its way to the chain can still end in kind.

A sale of only a part of the collateral never opens a settlement in kind, so when no venue would buy the part, nothing is sent and the next run asks again.

Funds move exactly as before. The contracts are not changed, and they check the opening time again when a call arrives.

> Caveat: the two apps still decide by their own rule and will move to the shared function separately.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: keeper-one-rule-for-late-loans.md sha256=08728738ae11a298177c4ddf22ee703189d2b07ee7b34a5cc8be7dd92f4546e9 -->

## Keeper: refusals are read as the contracts state them

When the keeper asks whether an Auto-lend slot can fill a request, the answer now names the exact rule that refused. The keeper reads that name. A refusal that is about the slot itself (its owner's account is locked, one of its assets is paused, its owner's risk settings do not admit the pair) ends the slot for that run, and one that is about the request only passes over that request, so other requests are still tried. While a network is closing, the fill passes stop for the run instead of asking about every pair.

Two sale passes say more plainly why a loan is left for now: nothing of its collateral is left to sell, the holder's account is locked, another sale of the same collateral is already live, or the network is recovering from an outage. None of these is reported as a fault.

The watcher for unusual withdrawals now says that no withdrawal room applies to an asset where that is so, and does not judge the zeros the contract gives in that case.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: keeper-reads-refusals-as-stated.md sha256=b4cbab60357ebe042da95ecd65ff534a8cefe1f783b51f81e983165c92a4d101 -->

## Keeper: a payout that would arrive short is told to its owner once (keeper)

Some tokens deliver less than is sent. When a queued payout is due and less would arrive than its owner accepted, the platform refuses it and nothing leaves the vault. Until now the keeper would have tried such a payout again every minute.

The keeper now treats that answer as final until the owner acts. It records the payout, stops trying it, and tells the owner once, with the least that has to arrive and what would arrive. The owner can cancel the payout in the app, ask again and accept the smaller amount.

The record is tied to the payout as it stood, so a payout that changed since, for example because a part of it was paid, is tried again. Other payouts are never held back. If the owner alerts are off, the payout is recorded and the owner is told once they are on.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: keeper-short-payout-told-once.md sha256=1b545272811ea31f30bd8c8d2e5489137b88d12e7d290a53255805366b781b04 -->

## The auto-pause watcher reads each kind of signal on its own

The watcher reads the platform's code, prices, and the vaults' own records. It used to read them all in one run and act at the end, so a run with many vaults to look at answered late for everything else. It now runs three passes side by side: one for the code and who owns it, one for prices and withdraw room, and one for the vault records. None waits for another, and each signal is acted on as soon as it is read.

The vault pass has a time limit for each run and a limit for each vault. It keeps its place, so the next run goes on from where the last one stopped. In each vault it reads only the assets that vault's own account has used in a loan, an offer or Auto-lend, plus the few assets the operators list.

A vault or treasury record that reads short can pause the platform only in an asset the price guard has a price source for, in VPFI, or in an asset the operators list. A shortfall in any other asset is told to the operators in one notice a run. Assets that can pause are read first, together with the ones the operators marked as alert only, and each of those has a notice of its own. The others use the time left. The rent a rental holds is now read too.

A step that fails is posted to the operators, and the steps after it still run. Two passes that both find a fault send one pause, not two.

No setting changes. The watcher is not installed yet.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: keeper-watcher-order.md sha256=a015f435d6860de75c06ec73bb6ea19db04a6a288641c23abbe12664b2d27890 -->

## Price settings — a waiting change ends when the owner changes

When the price guard or the rate reference gets a new owner, every change still waiting ends: settings, the removal of a price source, a proposed rate series and the unmuting of a rate source. Each reads as no change, nobody can apply it, and the new owner can ask for the same at once with a full wait. A source muted by a proposed removal stays muted. An offer of ownership that is not accepted ends nothing. Both contracts say how many changes wait, so a handover can be checked before it starts.

Advances #3337

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: price-changes-end-with-owner.md sha256=ed737337f957b735923d907021ae408fdf9ef4fe392e03a2f4319b8f95e59720 -->

## The price guard's rules for its settings have their own contract

Before the price guard accepts a change to one of its settings, it checks that the new value may stand: a number is within its fixed bounds, an address is a contract, and a price source answers now in the form the guard reads. Those rules now live in a contract of their own, next to the one that reads prices, together with the rules about a price source that has gone silent. The rules are the same as before, and the guard asks them at the same moments: when a change is proposed, when it is carried out, and for the settings a new guard starts with.

The reason is room: the guard had reached the network's limit on a contract's size, and the next safety rule did not fit. No price read passes through the new contract, so reading a price costs what it did.

A guard names both contracts when it is created and keeps them for life. It refuses one built for another currency or network, and the deployment checks the code of each before the guard is created. The deployment record lists the new address.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: price-guard-setting-checks-own-contract.md sha256=9968271c381dead498c55b8be49538645f64f547acdb1201d8691370886d66ff -->

## Price settings — the owner proposes a removal, the guardian stops it

Removing a second price source from the price guard is proposed by the guard's owner only. The guardian can still mute a source at once and cancel a removal while it waits its 48 hours. In the feed register the guardian's address can't also be an appointed proposer, so no appointed key both proposes a feed change and holds the veto over it.

Advances #3337

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: price-source-removal-owner-proposes.md sha256=51a01668edf21ae6808591a17a084f7a4f5e188602722198c74a4766565841ae -->

## Stopping one feature, or one sale venue, and starting it again

Six features can be stopped alone, without pausing the platform: delegated keepers, one sale venue, the adapters of outside lending products, the readings of outside lending limits, the automatic extension and the automatic refinance. One shared check now decides who may do it. The pause wallet or the admin stops a feature at once. Only the admin starts one, which after the handover is the governance timelock. Until now the pause wallet could not stop them after the handover.

Each stop is counted, and every event says the count and who acted. A stopped feature that ran before can be started again after 48 hours by a call that names the stop it ends. If the feature is stopped again meanwhile, that call changes nothing. A feature or venue that never ran starts only with the standard seven days.

A sale of collateral needs a venue that is on. The platform now says how many are on. The operators are told when one of several is left, and urgently when none is. A script prints the call that stops a venue and how many remain, and for the last one also the call that stops new loans. A loan's page says how many markets are open for a sale. A mainnet launch needs two venues on, one of which sells without a quote from an outside service.

While the readings of outside lending limits are paused, a tier's limit is the lower of its set cap and the last reading, so a pause never raises a limit.

Advances #3824.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: stopping-one-feature-or-sale-venue.md sha256=35bfb400591786a0882d5aa651da19fbed6c2a866b4c2e9887e6aeb7549a1703 -->

## A queued unpause names the pause it lifts, and queued changes lapse

An unpause that waits in the governance timelock now names the one pause it lifts. If the platform, an asset or a cross-chain contract has been unpaused and paused again by the time it runs, it does nothing. Only an unpause of the platform or of one asset that names the pause in force may use the short 48-hour wait. A plain unpause waits the standard seven days like any other change.

Every queued change now has an end. It can run for 14 days after its wait, and after that it can't run at all. The timelock says when each one lapses, and a lapsed one can be queued again with a full new wait, or cancelled to take it off the list. The same rule, from one shared place, now holds for the protocol registry's changes, the outflow limits and the rooms of single tokens, a new vault code, the replaceable parts of the position tokens and the sanctions delistings: a change nobody applied in its 14 days reads as none and has to be asked for again. A tighter outflow limit also ends an older, looser one that was still waiting. No change can be queued with a wait longer than 30 days.

The switch that closes a network to new positions counts its uses too, so a queued reopening can name the closing it ends and never lifts a later one.

Before the platform has opened for the first time, only the launch step can open it. A plain unpause is refused until then. The named test networks are the exception.

An urgent approval is now given for the calls themselves, not for a bare id, and the approval record shows every call. The timelock also refuses to lose its last proposer, canceller, executor or administrator, and refuses an outside administrator.

Every cross-chain contract now counts its pauses in one shared place. The scripts that print an unpause for the timelock read the pause in force first and write nothing if they can't. The queued changes page and the operators' alerts show which pause an unpause lifts and when each change lapses.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: unpause-names-its-pause.md sha256=5a777fba779acfcf65cdbf657f796fc53f90c3b0418cd7ae143bddb9e327a1fb -->

## Thread — alpha05: what the seller is paid and what moves to the buyer, apart

A listed loan now shows two figures apart on its page and in the buyer's review: the seller's interest that the borrower has not paid yet, which stays the seller's claim on the loan, and the seller's interest that is already paid and waits in the held funds, which the sale sends to the seller's vault.

The held funds are now stated as the part that moves to the buyer. The review no longer has to say that some of them may go to the seller.

Advances #4977

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-4977-sale-figures-alpha05.md sha256=bfce16a65a94284183aa49f03f79b94498b214c8d3f2203b97bab811e7f4b456 -->

## alpha05 — reserves, top-ups and stray assets follow the account's own state (PR #5309)

A reserve set aside for a loan stays with that loan while its owner's account or position tokens are locked. Claims now says so before the wallet opens, and the reserve can be taken back once the lock is lifted.

An automatic top-up is described from the loan's own plan. A locked account no longer makes the page say a top-up will be skipped, because a top-up still runs then.

Giving up an asset sent straight to the vault is stopped, with the reason, when the wallet has been replaced or when its account state cannot be read.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-account-rules-alpha05.md sha256=58f18b5c62baba94dbb1e79e6b80e93785df2f279c3bb12ce4a34924eef2023e -->

## Thread — A loan just below its line is brought back, not closed

When a loan's health falls below 1 but stays at or above 0.95, a liquidation now sells only the part of the collateral that brings its health back to 1.05. The loan stays open, and the rest of the collateral stays with it. The whole loan is closed when its health is below 0.95, when it owes a very small amount, when a part sale cannot bring it back or would leave a very small amount, or when its grace period has ended.

The platform decides which of the two it is before anything is sold, and one read says so with the reason. The person who sends the liquidation does not choose. The rule is the same for a loan with one collateral asset, for a basket, for a sale over several venues and for a match between two loans. The route where a liquidator pays the whole debt and takes the collateral at a discount is refused while a part sale can bring the loan back.

After a part sale the health is read again, and the step is undone if it is not at the target. A part sale that fails is recorded, but the loan does not go to the lender in kind while its health is at or above the line and its grace runs.

One event states how the proceeds of a part sale were divided: principal, interest, late fee, the lender's part, the treasury's part, the handling fee and the reward of the sender. It is the same event for one collateral asset and for a basket. The separate partial liquidation, whose sender chose the size, is gone, with its settings.

An open loan keeps the line and the target it opened with.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-bring-a-loan-back.md sha256=834ae85c6b081ea198b19097bb88c605395118182ccf3ffc0177e3de01a57a5c -->

## Thread — Change a loan's terms from its page in the main app (PR #5309)

The page of an open loan now has a card for changing its terms with the other side. It shows what each side has agreed to, from when that agreement counts and when it ends. Either side can name a new interest rate, a later due date or both, or agree to what the other side named.

Before anything is signed, a review states the terms before and after, what is owed now and at the due date, the interest, any late fee and the opening fee paid at the change, what leaves the borrower's vault and from which part of it, and what the lender's side receives. The borrower sets the most that may leave the vault. The review also says whether the step changes the loan at once or only records the agreement.

A rate far from the average has its own confirmation. For a loan that is late, the card states the least number of days to add so that it is on time again, counted from the end of an account's waiting time where one applies, and a new rate alone is not offered.

The app reads everything again when the person confirms. If the loan, an agreement, a date, a fee or a waiting time moved, it asks for a new look instead of sending. It then checks that the signed step would do what was reviewed. When it is done, the card states from the transaction itself what left the vault.

Taking an agreement back is always offered while one stands, also when the figures cannot be read. On a network whose contracts do not have the change yet, the card is not shown.

This advances issue #4192.

> Caveat: the card has not been driven against deployed contracts; that waits for the fresh testnet deploy.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-change-a-loan-card.md sha256=fc961d50e8c9a4a8ac1cf78f3f965b53ff1de5853c6ff5bc972a0dda59316041 -->

## Thread — Notices and records when an open loan's terms change (PR #5309)

When an open loan gets new terms, both sides now find a notice in their inbox. It says whether both sides agreed to the change or the loan was extended within the limits they had set, and names the old and the new rate and the days added to the due date.

When one side agrees to new terms, the other side is told, with the rate, the days, when the agreement starts to count and how long it can stand. It is told again if that agreement is taken back. An agreement that completes the change at once gives no notice of its own: the change says it all. A notice states what happened at that moment; the loan's page says where the loan stands now.

The indexer records a change from its one event, whichever way it came about: the loan's rate, start and length are updated and a sale listing priced on the old terms is dropped. The rate and length the loan opened with stay on record as before, so the charts and the market's history do not change.

The Activity page and the account statement know the new steps, and the interest paid for a change stands as its own payment.

The refusals a change can meet are explained in all ten languages. This advances issue #4192.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-change-a-loan-notices.md sha256=ef925a6192591bd2309a81ad23f95938790ee07a348c8c6ac7d6b6d6cba60e20 -->

## Thread — Change an open loan by agreement (PR #5309)

The borrower and the lender of an open loan can now agree on another interest rate, a later due date, or both, without closing the loan. The loan keeps its number, its start, its principal, its collateral and both position tokens. This advances issue #4192.

Each side records its agreement to the same terms, from its own wallet and proven to its own vault. When the second agreement arrives and neither side has to wait, the same call makes the change; otherwise either side completes it once both count. An agreement stands for at most 14 days, can be taken back at any time, and ends by itself when either position changes hands.

What moves at the change is stated before it is signed. The borrower's side pays, from its vault, the interest and any late fee up to that moment at the old rate, and the opening fee for the days added. Its agreement carries the most that may leave the vault, and a change that would take more is refused. The lender's side pays nothing. The platform's share is the share of the interest it always was, so a lower rate lowers it too. The preview also says what of it the lender's side receives, what the borrower's reserve and other free balance can pay and from when, and what is owed at the due date before and after the change. Each payment has its own event where the money moves.

The due date can only move later, by whole days, and never so that the grace period ends sooner. After the change it lies ahead, so a loan past its due date is changed by adding enough days, not by the rate alone. The time left after a change is within a new loan's longest term, and the rate within a new loan's highest. An open offset, a sale listing of the lender's position or a similar step on the loan is ended first.

The automatic extension now goes through the same single step, so an open loan has one place where its rate or its end can change, and one event for it. That event replaces the extension's own, and says whether both sides agreed or the limits they had set applied.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-change-a-loan.md sha256=7a0212dbe9282d1f425ef14f36f070ff2b77cda7413a7babfce638bef595b6ae -->

## Thread — alpha05: change a loan's terms together (PR #5309)

The page of a running loan has a new card, "Change the terms". It shows what each side has agreed to and whether that agreement counts now, and lets the holder of either side name a new rate, a later due date, or both.

The steps ask one thing at a time and fill nothing in. The borrower also sets the most that may leave their vault, and each side chooses how long its agreement stands.

Before the wallet opens, the review states every part the change would take from the borrower's vault now, what the lender's side would receive, the amount owed at the due date before and after, and both due dates. It says plainly whether this step changes the loan or only records an agreement. On a loan past its due date it states what is owed now and right after the change, and says when the loan stays past due and a new late fee starts.

The other side sees the same terms on its own page and can agree to exactly those, name others, or do nothing. Either side can take its agreement back. The card says that a transfer, a sale or a payment on the loan ends an agreement.

The user guide explains the feature in both its Basic and Advanced parts, and the activity list names the new events.

The Alerts page has words for these steps too: a loan extended within the limits both sides had set, new terms both sides agreed to, and the other side's agreement or its taking that back. Each shows the terms as they were at that moment and opens the loan's page.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-change-terms-alpha05.md sha256=cd744bd2dc5c56237ce12b98f5d506851769c2ba5a18474f5c9d3f7265306305 -->

## Thread — A claim permission belongs to one position token, and small corrections

- The permission that lets anyone collect a repaid loan's side for its holder now names the position token it was given for.
- A refinance whose payoff needs nothing from the wallet no longer keeps an unused permit, and the old lender must receive the full payoff.
- When the last loan of a collection offer opens, the offer's own token is closed.
- A collateral withdrawal is refused, and shown as zero, while the account of the borrower position's holder is locked or recovered.
- When an account's owner wallet was replaced and the account is unlocked, the new wallet can sell a loan's collateral to repay it and take spare collateral back. Both stay in the account's vault. Orders, listings and automatic runs for that account stay stopped.
- A collateral listing is refused when it is placed if its sale could not be completed because the account is locked or was replaced.
- A position's page answers for every asset. A token symbol that cannot be read is shown as "?".

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-claim-permission-and-small-corrections.md sha256=8efab0642cacd1f25c2f6db20c8ac4e29b49d0669026d917b08566428dc12987 -->

## A lender's claim that brings routes sells, or changes nothing

After a failed sale, a lender's claim may bring sale routes. That sale now follows the one plan every forced sale follows: it sells the part of the collateral that covers what the loan owes and the handling charge, within the stated range, under the same floor rule. The claim names the amount its routes were quoted for, and the preview of forced sales states the range for this case too. Collateral that wasn't needed, and any collateral added later, stays in the borrower's vault for the borrower side to claim.

When no route fills, the claim is undone whole and says so by name. The lender may try again with other routes, or claim without routes and take the collateral share as before. There is no limit on tries before the date the waiting loan is finished.

The sale is stated by the same event as every forced sale. The separate event for a second try, the mark that one was used and the step that put collateral back are gone. The numbering of the kinds of collateral moves on a waiting loan changes with it.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-claim-with-routes-sells.md sha256=56e517da91019d5d455ff8cb6e2e3a6170faaa5a8ba0c873841bb399bbfc6759 -->

## Claims are paid part by part, and money held for a borrower always has a place (PR #5309)

A refused payout stops nothing else. Money a sale leaves over for the borrower's side of a loan is held in the borrower's vault, as before. When the token refuses that vault, it is held in the lender's vault instead, under a lien of its own, until the borrower's side collects it. A record on the loan names whose vault holds it, and the money can never be withdrawn, lent or claimed by that vault's owner.

A claim now pays each part it owes separately: the final claim, amounts held while the loan was open, the collateral, and what a basket close left. A part the token refuses stays on record under its lien, the other parts are paid, and the position token stays with its holder. The holder claims again for the rest, and the loan is settled when the last part is out. If every part is refused, the claim says so and names the asset. A lock, a sanctions flag, a short delivery or too little gas is never treated as a refusal.

How the funds move: a held amount goes straight from the settling step into the vault that holds it, stated by one event with the vault's owner, the amount and the reason the first vault refused. The claim moves it from that vault into the holder's own vault, measured on arrival, with its own event. A new read lists every part a side is still owed, what it is for, where it waits and how much.

A sale that succeeds during a claim now leaves the borrower's part on the same record as every other sale, so the borrower's claim screen reads one place.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-claims-part-by-part.md sha256=dde5bd6a0a5d45b5a3622c33748b57b3672d4bf0c9c59f4ef12c66147bd5bfbd -->

## Every close goes on when a token refuses the holder's vault

A step that closes a loan, sells from it or pays it first moves each side to the vault of the wallet that holds the position. If the token refuses that vault, the side now stays whole where it is and the step goes on from there. The holder claims from that vault. This is one rule for liquidations, defaults, interest sales, repayments, matches and the last sale.

Nothing is moved in part, and any other failure still stops the step. A holder who asks for the move directly is told that the token refused it.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-close-from-the-stored-vault.md sha256=7c888e79b222388c942ad39a2ea5e9dff03c94c7365fe4b3831b14fc82c205b9 -->

## A late loan keeps its collateral

A borrower can take collateral back only while the loan is on time: not past its due date, and with no interest payment past its date and short. This is the rule a collateral swap already follows, and both now read it from one place. It covers a loan with one collateral asset and each asset of a basket. The figure for how much may leave is zero while the loan is late.

Repaying, repaying with the loan's own collateral and adding collateral stay open as before. A borrower who pays an overdue interest payment may take collateral back again. No other movement of funds changes.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-collateral-of-a-late-loan.md sha256=46090b3e0732a3e602b6a4cdad883bc6045a5d613472847f6978339963728ecd -->

## Thread — An exchange rate read at an older version asks the source in force

A price built from an exchange rate can be read at the version a loan opened with. Such a read now also asks the rate source in force today, so a fall that source reports holds the price at every version. A source in force that does not answer leaves the older version's own reading as it is.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-exchange-rate-older-version.md sha256=f220f8ea798f9ed7e3ba03d6abe2e9291825d8ffafec6b6729216888162cda9e -->

## Extending a loan — each day is charged once (Issue #5079)

An extension of a loan in place now charges the interest for the time that has passed, less what is already settled, plus the late fee where one is due. The new term's interest starts at the same moment, so each day of the loan is charged once.

A loan with a full-term interest minimum follows the same rule. The minimum belongs to closing the loan before its due date. After an extension it runs from that day to the new due date, at the new rate. Repaying, closing early and refinancing keep the minimum as before.

The wait before a borrower may pay a loan from their vault counts from the loan's opening, or from the day they received the position. An extension no longer starts it again.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-extension-charges-each-day-once.md sha256=c8361aecb396f5fd3c85a7ccf29b2bfcd42987772a004f279fa4a916db90cc56 -->

## Rewards — an extension within the grace period continues both sides' rewards

A loan extended after its due date but within its grace period now treats rewards like a repayment on the same day: the finished term's reward is kept, and both sides earn for the new term from the day it starts. The days between the due date and the extension earn nothing.

A change that leaves the loan late, for example only a new rate, starts no new term. The reward entries then stay as they are, and a later default still ends the borrower's reward.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-extension-in-grace-rewards.md sha256=8d2f4ec64c577775c2dc3c0f1c6cc6e264e46c906db72313af8b0b56f44755b7 -->

## A record of failed sales ends when the loan is well again

When every listed route of a liquidation or an overdue close-out fails, the
sale is undone and recorded. A second failure at least ten minutes later may
close the loan by handing over the collateral itself.

That record now ends when a step brings the loan back: more collateral, which
includes the top-up that takes a loan out of the hand-over state, or a partial
liquidation. It ends only when the health factor then reads 1 or more and the
loan is not past its grace period. A later fall starts a new record. An event
states each end with the health factor that was read.

The ten minutes, and the time after which an old record no longer counts,
leave out paused time and the time of a network outage with its recovery
window, because no sale can run then. The view that reports the opening time
gives the time counted this way.

No funds move in any of this.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-failed-sale-record.md sha256=2a3876616cf428aa8e3d3f76413f9a135e994a40b8c29022583f2c9e3ec038c9 -->

## Auto-lend — the fill preview runs the fill's own checks

The preview of an Auto-lend fill used to keep its own copy of the checks. It now runs the live step's checks and gives their answer, so the two can't differ. When a fill would be refused, the preview hands back the refusal itself, with its figures.

> Caveat: the preview's result carries the refusal as an extra field, so callers must read the new shape.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-fill-preview-runs-the-fill.md sha256=3181e2a1278f2480d3f6706855fc3d41277a27e226d22c9d1261cbb3fdc1d9d4 -->

## A close costs the same whoever holds the position

A liquidation, a default or any other step that moves a position to its holder's vault lists the loan for that holder. The step now looks at one flag to see whether the loan is already listed, so its cost doesn't depend on how many loans the holder has.

A new pre-deploy check reads every list the platform keeps per wallet and refuses a step that walks one, unless the check names what bounds that list.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-forced-close-cost.md sha256=774fe847bb951929e13914cffbf688da7bf6bd756e3faffd85a9c928b1ec535f -->

## Close-outs: a sale is one attempt, and the fallback starts where the collateral stands

A liquidation or a time-based default sells the collateral in one attempt.

- When every route fails, or the collateral's token refuses to leave the borrower's vault, the attempt is undone whole. The collateral never leaves its vault or its reservation for the loan.
- Such a failed sale follows the rule every failed sale follows: the first one is only recorded, and the fallback opens once a later attempt fails at least the waiting span after it. Until then the loan stays open and the borrower can repay it.
- When the fallback opens, the loan enters it with the collateral in place. No token moves, so a token that charges a fee on each transfer charges nothing there. The step asks that the vault really holds the whole collateral under the loan's reservation.
- A basket follows the same rule asset by asset: an asset that can't be sold is undone alone, nothing after it is sold, and what the earlier assets raised is booked as usual.
- When a position has changed hands and its collateral or held money can't follow it to the new holder's vault, that side stays where it is and the close goes on from there. The new holder's claim is paid from that vault.
- A part of the collateral whose token still refuses at the fallback's dated end stays reserved for the side it belongs to, and is released later.

Funds: the only movements are the ones a sale that succeeds makes. A failed sale and the fallback's entry move no token; the entry is stated by the custody event with the whole collateral.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-forced-close-one-attempt.md sha256=5d557a9a1c41b7c79e00ad4f0d6073bb9a21c14a1cc4d062a48b3f2d04ea714c -->

## Main app: repaying in full after the grace period

After its grace period a loan of tokens can still be repaid in full, until its
default or another close goes through. The loan page in the main app now follows
that rule from the contract's own answer. It keeps the repayment on offer and
says that a default can happen at any moment.

A part of the debt is taken after the grace period only while the loan waits
for a price. Otherwise the page says that only the whole debt is taken, before
anything is signed.

No funds move differently. A test compares the app's list of repayment states
with the contract's list, so both stay the same.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-full-repayment-after-grace-app.md sha256=59c469c3793e964074bda4663d3984c2029838bf83a53c95eaacc228df962ac8 -->

## Thread — What a grace-period sale order needs before it sells

An order that sells collateral in the grace period is priced from the same guarded price reading as every other sale, and compares what it would bring with the whole debt by one rule, both when it is posted and when it is filled.

No order that sells a loan's collateral fills while the network's sequencer is out, in the recovery time after an outage, or while that state cannot be read. The order stays and may fill afterwards, within its time.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-grace-sale-order-conditions.md sha256=803459d708369b6e456b7cb88d5682e6da910b6c0a0cab12cf9f19b9dace690a -->

## App: which borrow requests can take over a loan

The screen for handing a loan to another borrower now lists a request only
when it pledges the loan's own collateral. For an ERC-20 that is the same
token and at least the same amount. For an ERC-1155 it is the same token id
and at least as many units. The same check runs again on fresh figures right
before the handover is sent.

A loan secured by a single NFT can't be handed over, because that NFT is
already pledged to the loan. The page then shows no handover card, and the
list of ways to repay or exit early says why.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-handover-collateral-app.md sha256=91faaa2bccafacb75dd10232beb8171c7e4fc67b8b5829b6ee0128edac75de87 -->

## A handover keeps the loan's pledge (PR #5309)

When a borrower hands a loan over to a new borrower, the new borrower's
collateral must cover what secures the loan: the same asset, no less of it, and
for an NFT the same token. For a token held in several units, the new borrower
brings at least as many units as the loan holds. One rule decides this, asked
when the takeover offer is posted and again at the handover, against the loan as
it stands then.

A loan secured by a one-of-a-kind NFT therefore can't be handed over, because
nobody else can bring that NFT. Its borrower can still repay it. The refusal has
its own name, so the apps can say what is missing. No funds move when it is
refused.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-handover-keeps-pledge.md sha256=27bb9c481c48e2dddae95d9c2db719ac5905c137c5d5011f1fe05e65d44fe8c5 -->

## Thread — Money held for a lender moves and is paid in one step (PR #5309)

While a loan is open, money can wait for its lender: a part repayment, a top-up at an early close, a matched liquidation. It sits in the lender's vault under a reservation until the holder of the position takes it.

When a lender position is sold, that waiting money goes with it. The money and its reservation now move in one shared step, used by the instant sale and the listed sale alike. If the buyer is the wallet the money already waits with, nothing moves.

The final claim now takes the waiting money off the books as it pays it, the way every other step that pays it out does. After the claim, the public figures show nothing held.

The figures for a loan's automatic extension follow the same limits as the charge. What the vault can pay now counts only what the borrower may withdraw, and the preview says when the balance falls short, naming what the extension costs and what is available. The preview, the funding figures and the extension itself give one answer.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-held-money-steps.md sha256=ce0f8519dde6397e95b1ccb851685a52a6bff67f93b4e4f38cd3a6dd242df781 -->

## Indexer: the figures of a loan that is still open

The indexer now has one list of the steps that change the size of an open
loan: a part repayment, a part repayment from collateral, a partial
liquidation, a periodic interest sale, a partial withdrawal of collateral, and
collateral that moves between vaults. After each of them it reads the loan's
own record at that block and stores the principal, the collateral, the start
and the term from there. No step works its figures out from an event, so
a rental keeps its daily rent when some of its days are paid.
Where the node keeps no state for that block, the loan's newest record is taken.

Rows stored before this are read again once. That starts an hour after the
new version first runs, takes a few loans at a time, and then never runs again.

In the statement of a wallet, a part repayment belongs to the wallet that paid
it, for the principal and for the interest. In an internal match, the
borrower's debt goes down by what the match paid the lender; the matcher's
share is not part of it.

The lending volume in the public figures counts what each loan opened with.
What is still owed today plays no part in it. A loan whose opening figure
the chain has not confirmed is counted in a field of its own and is in no sum.
The figures over time follow the same rule, use the rate the loan opened with,
and leave out the bookkeeping entry of a lender's sale.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-index-live-loan-figures.md sha256=b98ac8988f681795fc993475685b4bee1f43354a05ce0546938420d1a9ea818d -->

## Thread — alpha05: a loan that waits for a price, and its last sale

The page of a loan whose price has gone missing for good now says where it stands: which asset has no price, since when that is on record, how much of the wait has passed, and the earliest moment a last sale could start. Every date and length comes from the protocol's own record.

When the last sale can start, anyone can start it from the loan's page. Starting it moves no money and pays nothing to the wallet that sends it.

While the sale runs, the page shows the price now, what it falls to and when it ends, and any wallet the protocol allows can buy the whole collateral. The review states the most that can be paid and the least that must arrive. It also says that the protocol vouches for no price of that asset. The approval is exactly the price in the review, and what the purchase does not use is put back.

A loan past its grace period no longer reads as open to a default when a missing price or a running last sale would stop it. The page gives that reason instead.

While such a loan waits, its page still offers to repay it in full or in part, and says that this can end in any block. Whether a repayment is open is the protocol's own answer, not worked out from the date.

Advances #3640

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-last-sale-alpha05.md sha256=83a16eae81d8d2785fa080830a30c4ef766c16de4930daeccc1449e83208e610 -->

## Thread — The last sale and signed steps in the indexer and the app (PR #5309)

A loan that was priced when it opened can end in a last sale of its collateral once a price source is gone for good. The indexer and the main app now follow that sale from its start to its end.

- **The loan page.** A card says why nobody can close the loan yet, from when the collateral can go on sale, and, once the sale runs, what is for sale, its price now, the price at three later times and when the sale ends. Anyone can start the sale and anyone can buy. A purchase shows the most the buyer pays, what they receive and where the money goes, and warns that what they buy can be worth less than they pay. It also gives the independent security check's result for each token bought, or says that the token was not checked and why. The price is read again before anything is signed, and a sale that changed since the review is not sent. After the purchase the card states what each side received.
- **Repaying late.** The page asks the contract whether a loan can still be repaid, in place of comparing dates. A borrower past the grace period can repay while the loan waits for a price or its last sale runs, and the page says that this can end in any block. If the answer can't be read, the page says so.
- **Notices and records.** Both sides of a loan are told when its last sale starts. The activity list and the loan's history name the start, the purchase, a handover without a buyer, and each signed step that was run or withdrawn. The statement lists the price paid for the collateral.
- **Selling a loan with kept interest.** Interest the borrower has already paid and that waits for the lender is paid into the seller's vault at the sale. The seller's quote now counts it once, apart from the interest still owed, and says how much it is.

The buyer's page doesn't say what the collateral is worth: one of its assets has no price, and the app has no figure to offer.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-last-sale-indexer-app.md sha256=1a79820572f8f2721c1c46d963796e23e9efbb7d9a377cbb592fe579559a7f80 -->

## Overdue loans — the last sale when a price source has ended (Issue #3640)

A loan priced at opening waits while one of its assets has no price the guard vouches for. This change ends that wait when the source is gone for good.

- **The record.** Anyone records on the price guard that an asset's source is silent, and anyone confirms it once it has stayed silent for the whole waiting time. One answer of the source ends the record. The guard keeps the dates and the source's address, and they can be read at any time.
- **No price for a long time.** The guard also records that it vouches for no price of an asset, whatever the reason: a source it refuses for good, sources that disagree, a stop, or a token that no longer states its decimals. After 180 days of daily sightings, and once confirmed, the asset counts as one whose source has ended. The first price the guard vouches for ends that record.
- **The last sale.** Once a record is confirmed and the loan is past its grace period, anyone can start a sale of the whole collateral. The price starts very high, at about four thousand times what the loan opened with. It comes down to four times the debt in the first third of the sale and takes the other two thirds from there to exactly what the loan owes. Part repayments don't lower the start. Anyone buys from the platform's contract, in one transaction, with no price source and no outside order service.
- **Where the money goes.** The buyer's payment must arrive whole. The treasury takes its part of the interest, the lender's side everything else that is owed, and the rest is held for the borrower's side. The collateral then goes from the vault to the buyer. One event states each of these amounts.
- **A basket** is one lot. If its assets with a price cover the debt, the ordinary default sells them and the other asset goes back to the borrower's side. If they don't, the whole basket is offered in the last sale. The other assets can lose value while it runs. If nobody buys, the assets with a price are sold for the lender's side, and the rest goes to it whole.
- **If nobody buys,** the loan's default hands the whole collateral to the lender's side, as for a loan agreed without a price. The treasury takes nothing of it.
- **Advances.** No advance is given to a lender on such a loan while a record that a source is silent stands, whether or not it is confirmed.
- Every step asks the guard again. An answer of the source, or a price the guard vouches for, stops the sale, a purchase and the end in kind.
- **Repaying while the loan waits.** Past its grace period a loan priced at opening can still be repaid, in full or in part, while one of its assets has no price a close-out may use or its last sale runs, until the collateral has left. The late fee applies as before. Once both assets have a price again, only the default ends the loan. A view says which of these holds, and the previews refuse what the repayment would refuse.

The hold for an announced move comes with the announced move itself (#3437). Until then the launch list refuses a main network.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-last-sale.md sha256=56a464cc451e396093324cc1d3640023641e1f187fcf32b4cf6867bf3a450392 -->

## Late fees — the days a borrower couldn't act are left out exactly once

A late fee doesn't count time in which the platform was paused or the network was out. That time is now measured from one fixed moment, the moment the loan fell due, and each second is left out once.

- An outage shortly after the due date keeps its credit when a pause follows later.
- A pause and an outage at the same time are counted once, not added together.
- With no pause and no outage after the due date, the fee is the same to the second.

One read on the contracts gives the start of the late fee, and every fee and every event uses it. Apps and the keeper should read it too instead of adding the parts up themselves.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-late-fee-start.md sha256=e03ff0d528a7adbdd4542bb74721a39c17c954f35fac8cc3b6bac9a6768d59a8 -->

## Thread — A lender's interest-fee discount is always a lower fee (PR #5309)

A lender who has earned a discount on the platform's fee on interest now always receives it the same way: the fee taken in the lending asset is lower, and the difference stays with the lender. The second way, in which part of the fee was paid in VPFI from the lender's vault once an operator had set a VPFI price, is removed.

No VPFI leaves a lender's vault for a discount any more, and the platform needs no VPFI price to give one. Whether VPFI can be moved at that moment has no effect on repaying, closing, selling or liquidating a loan.

How large the discount is does not change: it is still the tier earned by holding VPFI, for a lender who agreed to use it, plus the added part for a loan opened in the full mode, up to the same limit.

Each time a discount lowers a fee, the platform records one event with the loan, the holder of the lender position, the asset, the full fee and the amount it was lowered by. The records that described the VPFI payment are gone.

The operator settings, the deploy step and the deploy environment values for the VPFI price are removed with it. A deployment has nothing to set for this any more.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-lender-discount-one-way.md sha256=5392cf1fc188b18c081aa3ea7d2208a35afc52a96239e0cf5b6512f398a93a1d -->

## Thread — A lender's sale waits for payments still on their way

When a lending token refuses a lender's vault, the borrower's payment waits in the payer's vault, and anyone can release it later. While such a payment waits, the lender position can't be sold, listed, taken over or lent against. The exit choices, the previews and the entries name the same reason. Once the payment is released, the holder claims it and every route is open again. A listing made earlier can be bought only after the release.

A takeover at face value now always pays the whole principal into the outgoing holder's vault, whoever starts it. If less would arrive, the takeover is refused.

No new movement of funds: a waiting payment still goes from the payer's vault to the lender's vault, with the same event.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-lender-sale-waits-for-payments.md sha256=312fba24dd7057eb4a20d90761b0d101f3bea08086d289e4d471fc4789ae417f -->

## Thread — Access levels follow an asset's market, and a purchase is tested like a sale

An account starts at the first access level, which takes assets of the top two liquidity tiers. The second level adds every other asset with a price and enough market depth, and the third adds assets without a price and NFTs, with the account's consent to that exact pair. No asset is let in by name any more, the network's own coin and the listed quote assets included. The instant market, advances and flash loans take only assets of the first level.

An asset whose tier lapses only because no reading was made keeps its level for up to seven days, and after the first new reading for up to twice the time the tier takes to earn. It keeps it only while its market passes the live test of that tier. A failed reading, a hold or a lowering ends it at once, and so do more than 24 hours without a reading in that time. This concerns the level only: the figures of a new loan follow the tier in force.

A size now counts in a liquidity reading only when both a sale and a purchase of that size stay within the allowed price movement, the pool's fee included. Each direction takes its own best pool. A purchase also needs the pool to hold enough of the asset, as a sale needs enough of the other token. An asset still has one tier. The reading keeps its total limit on pool reads, and each direction has its own share of it.

The launch check has a new row: on a main network the levels must be on, and the network's own coin and at least one quote asset must be in the first level.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-levels-follow-the-market.md sha256=99658d115e772cafa145c3de902d4040f8950bf3e02ce94620c2f99284a3809d -->

## The buyer of a listed loan signs the day it is due

Someone who buys a loan from its lender signs what they are buying: the principal, the collateral, the rate and the term. They now also sign the day the loan is due.

If the loan's end moves between the signature and the purchase, for example because the borrower extended it, the purchase is refused. The refusal states the day that was signed and the day the loan is due now. The buyer looks at the new day and signs again if it suits them. The borrower's right to extend is unchanged, and the listing stays open.

The read behind the purchase preview states the due date to sign. No signed message changes its shape: the terms already had a date field, which was empty for a loan sale. A refused purchase moves no funds.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-listed-loan-buyer-signs-due-date.md sha256=6dbfab1423dfce4851cb5c1b7f6bd838c83f4531acf1b7ffc45bfe36fe669ca9 -->

## Three small loan rules

- An automatic refinance can now match an offer whose assets have no market price, as an ordinary refinance already could. The borrower's own rate and date limits still hold.
- A lender's offer for a listed set of NFTs must publish the ids when the list is short enough to publish (up to 256). A longer list still names only its fingerprint.
- Whoever sends the discounted liquidation states the most debt they pay and the least collateral they accept. If either figure has moved past its limit, the call is refused before anything moves.

> Caveat: the discounted liquidation's arguments changed, so tools that send it must be updated together with the contracts.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-listed-sets-and-discounted-limits.md sha256=98fce4446f75ab1b553b1c93f4aea849ae4699b72629f1c3efc8fc36fbf52fa5 -->

## Thread — One rule for a live sale order when another step arrives

A borrower's collateral may stand under an order that waits for a buyer: an order that repays the loan with its own collateral, or a sale order that anyone may post in the grace period. One rule now says what happens when another step on the same loan arrives.

- An order posted by anyone comes down in the same transaction as a repayment, an interest payment, added collateral, an extension, a refinance or a sale the borrower instructed.
- An order the borrower's side posted stays, and the other step is refused with a plain reason, until its holder cancels it or its time is over. While the platform is paused it comes down for a full repayment by anyone, and for a part repayment, an interest payment or added collateral by the holder or their manager.
- A step that needs the collateral itself, such as a withdrawal, a swap or a hand-over, is refused while an order is live.
- An order whose time is over never holds a step back.

The previews of these steps give the same answer as the steps. An event names the step that ended an order. An order's sale window is at most one hour and its waiting time at most 24 hours, whatever the settings say.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-live-order-gives-way.md sha256=172eba11023958909fb7ad80276c3c633b869449e234cdb327233ea97de971ef -->

## Indexer: an open loan's figures name the block they are of

What is still owed on a loan, its collateral, its rate and its dates are now
stored with the block they were read at. A figure is replaced only by one of
the same block or a later one, in whatever order the indexer reads them.

These figures come only from blocks the network has settled. When a node no
longer keeps the state of an event's own block, the loan is read at the settled
block the indexer is working to. If that can't be read either, the indexer
stops there and tries again. A new offer is read at the settled block too.

The database gets one new column. Rows without it take the next figure read.

_Committed 2026-12-30 08:23 UTC (33c5f271e)._
<!-- assembled-fragment: w10-loan-figures-name-their-block.md sha256=31928f1ce26de88c270f3be81717515d108c492c46ca14a9b3cfaf33709d719a -->

## Loan-to-value — the figure is rounded up

The loan-to-value figure is given in whole hundredths of a percent. It is now rounded up instead of down, at the one place that works it out. A loan exactly at its limit still opens; one a single unit over it doesn't.

The offer form's smallest collateral and largest loan now agree with the opening check to the unit. The match between two loans that are ready to be closed asks for a loan above its line, the same line the ordinary liquidation uses.

Displayed figures may read one hundredth of a percent higher than before.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-loan-to-value-rounding.md sha256=dc415fc726c753a3548ac32645f233c46a3fafe1bc3622b097f35c8e0248f613 -->

## A lock for every vault

The owner of a vault can lock it whether account protection is on or off. The owner's own transaction, a signed lock that anyone sends to the vault, or a keeper the owner approved for locking only does it, and it applies at once, also while the platform is paused.

A lock ends every withdrawal that waits. While the vault is locked nothing is withdrawn from it, the emergency withdrawal included, and no new position is opened from it. Money still arrives, and loans go on being repaid, claimed and settled.

With protection off, an unlock is asked by the owner and applies after the withdrawal delay in force when it was asked, 24 hours today. A shorter delay set later never brings it earlier. The owner can cancel it, and a new lock ends it. A recovery address stays where it is while the vault is locked.

A payout that waits also follows a raise of the account's delay: it waits the longer of the two, counted from when it was asked. The room of one vault, and its count of NFTs, refill in 24 hours at the longest.

The emergency withdrawal of a long pause is paid also when the limit's settings can't be read. It is then stated as uncounted. It never depends on how much gas the caller sends.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-lock-for-every-vault.md sha256=539bd35fe66eaed107a1754ae3dc9b8ccce09bc67d865e7f4465080a22f44556 -->

## Offer matching lends ERC-20 tokens only

A match of two offers opens a loan of an ERC-20 token. Two offers for an NFT rental are not matched: the match preview says so, and a match of them is refused by name. A rental starts when one side accepts the other's offer directly, as before.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-match-lends-erc20.md sha256=528c3bd230c52edbca3fd114ca635009b59eeb48259e46b83990254a1b712f79 -->

## Internal matching happens in one place, for the loans its caller names

Two or three loans that owe what the others hold can settle against each other.
That now happens only in the call that names them. A liquidation, an overdue
close-out or a claim always takes the loan's own route. The band past the
liquidation line in which only a match could close a loan is gone, and so are
the on-chain list of open loans by pair and the search over it. Matcher bots
find pairs off chain and try the match before the normal route.

A named loan may be matched when it is unhealthy, when it is in the fallback
state, or when it is past its grace period, by the same clock as the overdue
close-out. An overdue loan is matched only if it was opened with a market on
both sides, because otherwise its parties agreed to settle in the collateral
itself, and only at two trusted prices. An open limit-order repayment on it is
cancelled as overdue.

A match that leaves a loan open follows the same rule for the loan's record of
failed sales as every other step: the record ends when the loan is well again
and is not overdue.

The money flow of a match is unchanged: each borrower's vault pays the other
loan's lender side, with the late fee, the treasury's share of interest and the
matcher's fee as before, and one event for each movement.

The setter of the matcher's fee takes that fee alone, and the settings view
returns three values: whether matching is on, the fee and whether it was set.
Matching stays off on every network.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-match-one-entry.md sha256=9d4784a82f4ac77c4398b6f665cb9f382594894688c86aedac6d9425ac3b0acd -->

## Refusals — one name for each cause

Each of these refusals has a name of its own, so an app can give the reader the reason and the step that helps. None changes who is refused or what moves.

- Collateral whose liquidity tier allows no borrowing is named as the cause when an offer, an auction or a loan opens on it, because no larger amount of it would help.
- A rental's part payment for more days than the rental has left says so.
- A match names an offer number it does not find, a loan-to-value above the collateral's tier, and an accept that stopped without a reason. A match verdict that has no name of its own is given by its number.
- A Permit2 acceptance says when the offer takes no wallet payment it could make.
- A side built in the call says when it asks for something only a posted offer may carry.
- A loan's own borrower who tries to buy its lender position is told that.
- The legs of a basket acceptance are asked to be a basket at the acceptance's entry: two or three, each with an asset and an amount.
- A refinance that could not record the lender's fee discount names that step.
- A step on a closed position says that the position is closed. Its NFT stays with the holder as a receipt. A number that was never minted is still refused as no NFT.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-named-refusals.md sha256=6a2f3cd28a0e9f594b1d280dbd2b5ed5af3bfab50c512206658a4cc55eb0da0a -->

## Thread — New loan-to-value figures, and limits that look at both assets

How much a new loan may borrow, and the line at which it can be liquidated, now follow the lower of its two assets: the collateral and the asset it lends. For each, the platform takes the tier its market depth has earned, and the tier its price record allows. The new caps are 50, 60 and 65 percent for the three tiers, and the liquidation lines are 75, 80 and 85 percent. A priced asset with no tier may be used at a cap of 40 percent and the lowest line, and such a loan opens only at a health of 1.5 or more.

Every cap stays at least 10 points under its line, whichever setting is changed, and a change that would break this is refused. When much of an asset is already pledged as collateral, new loans against it get the cap of the next lower tier. That step now begins at three times the size the asset's market is measured at, with a notice at two times, and no new loan is taken past five times.

There is a second limit of the same kind for the asset that is lent. The platform adds up what open priced loans owe in one asset, and a new loan that would take the sum past five times the size that asset's market is measured at is refused, with the room that is left. Repayments, sales, write-offs and matches lower the sum in the same step.

Each loan records the figures it opened with, and later changes of a setting do not touch it. One read gives all of them for a pair of assets before an offer is made, and the previews, the offer book and the opening itself ask that read.

The settings moved to a contract of their own, which also tells every value in force.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-new-loan-figures.md sha256=4e4f915a0a612995c454cc6e6519707aaeb8090b213d668c69cbdc2f0f227101 -->

## A new vault's first choices apply at once, and a step that adds money names the settings (PR #5309)

The owner of a new vault can make three choices once each, and each applies at once: raise the withdrawal threshold up to a fixed ceiling, name one trusted address, and choose a risk level. A vault is new until the first time money or an NFT is recorded in it, or its owner first holds a position or an offer, posts an offer, or sets Auto-lend. It is never new again, and a recovered or adopted account is not new.

Only a call from the owner's own wallet makes these choices, not a signature that somebody else sends and not a keeper. They are not open while the vault is locked or the platform is paused. Every other loosening waits as before.

Every change that loosens a vault now makes a new version of its settings. A step of the owner that adds money or an NFT to the vault names the version the owner was shown, and is refused, with nothing moved, when the settings have changed since. This covers accepting a loan whose money is paid into the vault.

A step that only collects, releases or cancels what is already the owner's names no version and is never refused for it. Money that arrives without a step of the owner names none either.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-new-vault-first-choices.md sha256=e94f1adc9b40596e23f6df1e8e346712c6b3572e897c1bd9280103bd6a923df1 -->

## An NFT enters a vault by its owner's own send (PR #5309)

The owner sends an NFT from its wallet to its vault with an ordinary NFT transfer. The vault measures what arrived, the platform asks every check a deposit asks, and the NFT is booked as the owner's to withdraw, all in the same transaction. When any check refuses, the transfer is undone and the NFT stays in the wallet. A send by anyone else is refused.

A send may name one commitment, for example the offer or the acceptance the NFT is meant for. The vault then accepts that commitment once, for that NFT and that number of units, until the commitment's deadline and only while the NFT stays in the vault.

Posting or accepting an offer sets aside an NFT that is already in the vault and free. The platform never takes an NFT from a wallet on an approval. On a protected account, an NFT is committed only by the send that brings it, so one that already rests in the vault is first withdrawn, with its wait, and sent again.

Advances #4988.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-nft-own-send.md sha256=6c76d7613c5263873e1adc9ab5afea341af673757fbfac9a11ad505847e3752c -->

## Thread — alpha05: whether a listed collateral can still be sold (PR #5309)

A loan request against an NFT may carry a sale listing of that NFT. alpha05 now asks the protocol whether that listing can still sell, in every review that states it: taking an offer, buying a loan and filling a request from an Auto-lend setting.

The review says one of four things: no listing is live, a listing is live now, the last listing has ended and can no longer sell, or this could not be read. If the answer changes between the review and the signature, the reader is asked to look again.

An ended listing still locks the terms of its offer. The edit screen says so, and says that the way to other terms is to cancel the offer and post a new one.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-offer-listing-alpha05.md sha256=f2d792b315ee5efe54c1bfb83dbb924231190573a77a4d17dd0a65429b160799 -->

## Thread — A collateral listing posted on an offer belongs to one position (PR #5309)

A borrower who posts a loan request against an NFT may also list that NFT for sale, so the request ends in a loan or a sale, whichever comes first, and a sale after the loan opened repays the loan. That listing now belongs to one position token at one point in its transfer history: the request's own token at first, and the loan's borrower token once a loan opens from it.

While the listing's position has not moved, everything works as before. The wallet holding the position is the seller: the protected-account rule and the sanctions screen are asked about that wallet, and the proceeds are that wallet's. When the position is transferred, the listing sells nothing any more. Its fill, its marketplace check, the one-transaction release of the NFT and the settlement all refuse, and anyone may end what is left of it. The new holder can list for themselves without a step in between.

A loan's opening moves a live listing to the loan's borrower position, also when a match gives that position a new token, and ends any other. Handing the loan over to another borrower ends the listings on both sides first, and an ERC-1155 lot held for its listing returns to the vault it came from. The settlement also asks that the item sold is the loan's collateral.

A position has one open route at a time, and a live listing now counts as one. A borrower who wants to open an offset, a sale of the position or a second listing ends this one first.

A listing also ends when its seller locks their account, and unlocking does not bring it back: the seller lists again. Once a loan has opened from the request, a sale through the listing follows the same rule as every other step that takes value out of a position: it waits until the position has been held for the set time, and it does not run while the holder's account is locked. That holds for single tokens and for ERC-1155 lots.

A marketplace sale of a listed NFT that runs inside one of the platform's own transactions is accepted only for the one loan that transaction is selling. A sale of any other listing in the same transaction is refused.

A new read states an offer's listing: the order, whether it can still sell, its seller, the loan opened from the offer, whether it can sell at this moment, and if it is waiting, when it can. The position's own summary names the listing too.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-offer-listing.md sha256=9d77cb406187f1a584cdc448f34a74b2c86245feb8fc0cea3cf40f7867bdfd9a -->

## An offer's refund follows the shared payout rules

When someone else's step returns what an open offer still held, the payout to the holder of the offer's position token uses the same two rules as a loan's payouts. It asks the closing rule whether that wallet may be paid, and it tries the move with a set amount of gas. A refused payout is held for the token, and its holder collects it later. A step sent with too little gas, or a delivery that arrives short, is undone.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-offer-refund-attempt.md sha256=bf48f5c610295f0b3749a01ece592e1e0c0f86be99a918a0053b6ec51c8d44bc -->

## An offer with an ERC-1155 token states at least one unit

An offer backed by an ERC-1155 token, or an offer to rent one out, must state at least one unit. This holds for a posted offer, a signed offer and every edit, and the refusal names the figure to enter. An ERC-721 token is always one, and an ERC-20 amount already had to be above zero.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-offer-units.md sha256=ddc5c63dac2b0ff83caf1f4118d1f8825c3b70d0f016c601bbe5f488f87e5030 -->

## Closing a loan by an offset pays the lender what an early close pays

A borrower can close a loan by becoming a lender: they post a new lending offer, and when somebody takes it, the old loan closes in the same transaction.

The old lender leaves the loan at that moment, so they get exactly what the direct early close pays on the same day. On a loan with full-term interest that is the full term's interest. On a loan with interest by time it is the interest so far, and nothing on top. The rate of the borrower's new offer plays no part in it.

**Funds.** When the offer is taken, the principal and the interest go from the borrower's wallet: the platform's share of the interest to the treasury, any earlier seller's part to that seller's vault, and the rest to the lender's vault, for the holder to claim. The collateral stays in the borrower's vault for the borrower to claim. The completion states the principal, the interest, the late fee and the split between lender and treasury, as the direct early close does. The event for posting an offset no longer carries an amount, because posting pays nothing.

While an offset can still be taken, the loan is not extended in place. Once the borrower cancels it, or its last date passes, the loan can be extended again.

The handover of a loan to a new borrower is unchanged: there the lender stays on the loan, and a lower rate is still made up to them.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-offset-exit-pays-as-early-close.md sha256=0dd839cba4ca6a648b1159a1495d93b3fb9e0060a2eacf45d289e8823addddbe -->

## One health rule for a partial repayment from collateral

A borrower who repays part of a loan by selling some of its collateral is now held to one rule, the same on a single asset and on a basket: after the sale the loan's health is no lower than before it. Everything owed at that moment counts, interest and any late fee included, and the two figures are compared as they stand.

The limit the loan opened with is no longer asked for at this step, so a borrower whose loan stands above that limit can still improve it by any amount. The previews apply the same rule and name the same refusal.

The standing instruction that reduces a loan before liquidation now sizes its sale to the holder's own target alone. Its preview and its event no longer carry a mark for the opening limit.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-one-health-rule-for-partial-repayment.md sha256=403ce43c948fb02268d7e3148dedc8d772f4d2c56d859eed57db55456b6858f1 -->

## Thread — One recorded rate for a loan that ends in collateral, and a stated split for a partial liquidation (PR #5309)

When a loan ends by handing collateral to the lender's side, more than one
party can be owed a part of it: the lender who holds the position, past
lenders whose interest is still unpaid, and a lender who advanced money on the
position. Their parts are now worked out at one rate, recorded once when the
loan ends. The order is fixed: the principal first, then past lenders, oldest
first. It does not matter who collects first or when, and no price is read
when they collect.

The rate is recorded for every way a loan can end in collateral: a sale that
found no route, a default settled in collateral, and what a match leaves over.
A loan that ended without a price, because it was agreed without one or its
price source has ended, records that too; the holder then keeps the
collateral. A fallback that is cured clears its record. The record can be read
and has its own event.

A partial liquidation now states how its proceeds were divided: the caller's
reward, the handling fee, the platform's cut, what reached the treasury, and
the lender side's part, beside the principal, interest and late fee they
settle. The parts add up to the proceeds.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-one-in-kind-rate.md sha256=bb3b2db55e6958d0635921f62b45f8ec52cb27db9928d2420565c55e5a5d2a39 -->

## A borrower's sale order is posted only when it can be filled

A borrower can post an order that sells collateral to repay the loan, or a sale order in the loan's grace period. Such a sale takes collateral out of the vault, so it follows the same short wait as other steps after the borrower position changes hands, and it stops while the holder's account is locked.

Posting now asks that rule too. While the wait runs, or while the account is locked, no order is posted and the refusal says when it opens. The lot preview refuses in the same way, and the grace-sale window read states the time from which the holder may post. Repaying from a wallet is open throughout.

A grace-period order posted by anyone for the lender's protection does not wait, as before. Posting an order moves no funds.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-orders-posted-when-fillable.md sha256=1253124a2d89e3d262a555187a56dfa66fe31cd68839a475d7f2f4cbee57c7f1 -->

## Your own recent addition needs none of the shared room

The withdrawal limit has two rooms for each asset: one of the vault, and one all vaults share. An owner who withdraws what they added from their own wallet within the last day needs none of the shared room for that part, and draws none of it.

The part is looked up when the withdrawal is asked, and kept with it when it has to wait. Its release pays that part first. Each unit counts once, the oldest first, and a cancelled withdrawal does not bring it back. A claim, a refund or any other payment into the vault is not an addition of the owner's.

The threshold and the vault's own room apply as to any other withdrawal. A record of the payment states the part that was the owner's own addition, and a read tells the app how much of it is left.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-own-additions-need-no-shared-room.md sha256=0bafd1471d36ecbf4ea2e3250b2cdd3c97046e614c814c161a32cca289e83141 -->

## A listed borrower can repay from their own vault

A borrower whose address is on the sanctions list may always repay what they
owe. This holds for the money in their own vault as it does for the money in
their wallet, for a full repayment and for a part of one, and while the list
cannot be read.

The money goes only to the loan's payment: the lender's share to the lender's
vault and the platform's share to the treasury, each delivered at once. What
the repayment leaves over and the collateral it releases stay in the
borrower's vault, where they wait until the listing ends.

Nothing changes in who may ask for such a repayment. Only the borrower's own
step pays from the vault; the wait after a position changes hands and the lock
of an account apply as before.

One shared step opens the vault for that single payment and closes it again.
A repayment and an interest payment from a borrower's set-aside payment money,
and a rental's daily rent, use the same step.

Funds: the payments, their receivers and their amounts are the ordinary
repayment's, and each movement is recorded by the same events.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-own-vault-repay.md sha256=45c96e4399b0516eae412e46427542c3cfb4c6e1edff97be7d0ea00df3ee6a23 -->

## Owners can set their own withdrawal limits (PR #5309)

An owner can now choose their own withdrawal settings: from which value a withdrawal waits, how long it waits, and how much may leave for each asset. They can also name a few trusted addresses.

Making a setting tighter works at once, also while the account is locked or the platform is paused. Making it looser waits the longest withdrawal delay in force, and the owner or one of the account's signers can cancel it meanwhile. Locking the account ends every looser change that still waits. Replacing the owner's wallet ends every looser setting and every trusted address.

A withdrawal to a trusted address doesn't wait because of its size. It still counts, the limits on how much may leave still apply, and so does a protected account's own delay. Only the owner's own wallet or an address already on the account's withdrawal list can be trusted.

The settings live in the owner's vault. The platform keeps its own date for each change that loosens, and a looser setting counts only when both dates have passed. If the platform can't be told, it keeps its own setting until anyone tells it.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-owners-own-withdrawal-settings.md sha256=8da533b48756adace1ef571d68e059b3f824d0188ad3746df73220e5789b2280 -->

## Thread — A new test network admin takes over the carried sanctions contracts inside the deploy plan

A fresh test network deploy carries on two contracts from the deployment before
it: the sanctions list the listing services work on, and the stand-in for the
second screen. The admin has to own both alone, or the later sanctions steps
refuse to run.

When the admin wallet changes, the admin before it starts the two transfers by
hand. The deploy plan now completes them: right after the preflight checks and
before anything is deployed, the admin accepts what is waiting for it, and the
plan reads back that it owns both with no transfer open. If the admin owns them
already, the step sends nothing. A contract that belongs to somebody else, with
no transfer to this admin, stops the deploy by name before anything is sent.

This changes no contract and only concerns test networks. No behaviour of the
platform changes.

_Committed 2026-12-30 08:23 UTC (33c5f271e)._
<!-- assembled-fragment: w10-plan-accepts-sanctions-handover.md sha256=83cc7cb5421d5d75b4430f67fb8ff36a8d9df24efab7cb01e14c0ae22219026b -->

## Position tokens stay while their account is locked

While an account is locked, and for good once it was replaced or recovered, its position tokens make no plain move and grant no approval. The token contract asks the holder's own vault at the moment of the move, so nothing has to be passed on for the lock to hold. When the account is unlocked its tokens can move at once, unless the owner's own lock on the tokens is on too.

An approval given earlier, an unlock that is waiting and a shorter lock delay that is waiting all end at the next lock, whether that lock is the account's or the owner's own on the tokens. A vault that does not answer keeps the tokens where they are. Locking, cancelling an unlock and choosing a longer delay never depend on the vault's answer.

An unlock or a shorter delay that has finished its wait can be applied for seven days. After that it has lapsed and is asked for again. The token contract shows both dates.

`PositionNFT.holdOf(address)` says whether a holder's tokens are held and which of the three reasons applies.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-position-lock-at-the-vault.md sha256=c3561175458d886dde316ecf40734c2a110e5ba95cf42e3fe1433abda76bbb14 -->

## Position tokens — the page states everything that waits for the holder

The page a wallet or marketplace shows for a position token now states every amount waiting for its holder: the claim, a surplus and any refund, each in its own token and with its own unit.

- An amount already paid is no longer listed as waiting.
- Where a token doesn't tell its number of decimals, the page gives the raw units and says so, instead of assuming eighteen.
- A token whose offer has no loan yet says that there is no loan. A loan closed by a match between two loans says so by name.
- A position whose collateral is an NFT keeps its id and number of units on the page after the loan ends.

A loan's reads name every asset held for an offer token, so an app can list the refunds without searching the history.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-position-page-states-what-waits.md sha256=06c8216d71f76534fc2a5c3cd412ff8820b5efa280dac326e9197733d9c81dee -->

## Thread — A position token is minted without asking the receiver (PR #5309)

A position token goes to its holder in the same step that opens or moves the
position: posting an offer, accepting one, a match, a sale, a takeover, a
handover. The platform mints it without calling the receiving account, so no
code of the receiver runs inside that step.

An account that is a contract and cannot send tokens on still holds its
position. What the position is owed goes to its vault, and it claims the same
way as any other holder. A holder's own transfer to somebody else can still ask
the receiver first, as wallets and marketplaces do today.

The vault adapter for outside aggregators no longer answers the token question
at all. A token sent to it with a safe transfer is refused, and its own lender
positions arrive as before.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-position-token-minted-without-asking.md sha256=c8c8096cc0514a83aa124955cba14a43e04cf8564853379094847becca414e49 -->

## Keeper: an alert for price changes that nobody carried out

A change of a price feed or of a price setting waits out a delay before it can be applied, and lapses if nobody applies it in the days after that. Nothing told the team when such a change was ready and still waiting.

The keeper can now tell the operators' chat, once a day for each such change: what it changes, since when it is ready, when it lapses and which step applies it. It covers proposals on the price-feed registry, setting changes on the price guard, and the removal of a second price source.

The alert only reads. Applying a change, or cancelling it, stays a person's decision. It ships switched off, behind its own setting (`PRICE_CHANGE_DUE_ALERT_ENABLED`).

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-price-change-due-alert.md sha256=9502bfb475c7367e464923dfba8f93aff2465131b98c3595cd8d9d3959e88f6d -->

## Openings — an asset whose price can't be used now is refused, not treated as unpriced

A step that opens a position asks whether each asset is liquid. That question now has three answers instead of two: liquid, not liquid, and "its price can't be used at this moment". The third one refuses the step and names the asset.

- Posting an offer, changing its amount, accepting, matching, borrowing on the instant market and opening an auction loan all ask the same read, so all give the same refusal. The same call goes through once the price can be used again.
- Two situations count as the third answer that were read as "not liquid" before: a network outage and the time just after it, and a price that is out of date.
- The refusal covers every loan with such an asset, including an NFT rental or a loan with an NFT leg, because the outage affects all prices.
- Repaying and claiming don't ask this question and stay open. A default that needs the answer waits, and goes through once the price can be used.

A second read gives the answer without refusing, for pages that show it.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-price-not-usable-refuses.md sha256=5ffeb2b83490c9a5613349668e5d3a5ab424a0ac4f5ae2d16c48aebb92d4fe59 -->

## Thread — A record of how far each asset's price moves in a day

The platform now keeps, for each asset, the lowest and highest price of the running UTC day and the swing of each finished day, for the last 90 days. The same call that records the hourly prices writes it: anyone may make it, and the price recorded is always the platform's own reading at that moment. A caller chooses only when a price is recorded. The first price of an hour stays that hour's price, and a later one can widen the day and change nothing else, so nobody can make a day look calmer than it was.

A day needs prices in at least 20 of its hours. A day with fewer counts as missing, and a missing day counts as a wide one. Hours covered by a recorded outage of the network's sequencer are not held against the day. When the source of a price changes, the running day starts again and the finished days stay as they are.

A day before the platform's own record can be filled from the price source's own past answers, where the source keeps them. Anyone may send it, and the source says what each answer was and when. The day is entered whole: every full hour needs the answer that was in force, or the proof that there was none, and the usual 20 hours with a price. Anyone may add another answer of that day later, which can only widen it. Filled days count toward the 30 days, but until 30 days are the platform's own an asset has at most the second tier, and the full 90 count own days only. A price that rests on an exchange rate is not filled this way, and a day of the platform's own record is never replaced.

One read answers which tier the record allows a new loan to read, and why: the days on record, the missing ones and the swing that decided. Under 30 days on record it is at most the first tier. From 30 days the second widest day decides, and with all 90 the fifth widest. Governance sets the three steps within fixed bounds. New loans do not use the answer yet; that follows with the new loan-to-value figures.

The hourly prices keep only the last four hours, which is all the calm test reads, so a recording after the first day overwrites old rows and costs less. The recording call and its reads moved to a contract of their own. A recording made from inside another running step of the platform writes nothing.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-price-record.md sha256=2c91924b3908ddcf104228da9b89ee04ef390f8bca8f625e3a547efe1b890f4c -->

## Close-outs — a loan priced at opening waits for its price (Issue #5020)

A loan has one standing, priced or unpriced, fixed when it opens. A loan priced at opening is now closed out only at a price the guard vouches for.

- Where an asset of the loan has no price source, or a token's decimal count can't be read, the default or liquidation refuses, names the asset, and moves nothing. The same call goes through once the price reads. The preview gives the same refusal as the step.
- Loans with one collateral asset and basket loans follow the same rule. For a basket it covers each collateral asset and the lending asset.
- The grace-period sale anyone may post waits in the same state, because it follows the default's route. The lender position's holder can still post their own.
- Repaying, adding collateral and closing early need no change and stay open until the grace period ends.
- A loan agreed as unpriced at opening settles in kind, as both parties agreed.

The event that marked a close-out done without a price, and the default route of the same name, are retired.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-priced-loan-waits-for-price.md sha256=9abb6e48bcdb317fd7c8c95c96f985160b036114285b26cede82fe0dbe405865 -->

## Thread — A rate-priced token's feeds have a margin that follows their window, and pointers must be contracts

The feeds behind a token priced through an exchange rate are now read for their stated window plus a tenth of it, at least two minutes and at most an hour, instead of the window plus a flat hour. The feed register refuses a window longer than 24 hours. The setting is also refused when the underlying token has no price source of its own. If that source is removed later, the token reads as one whose price cannot be trusted, never as one that has no price.

The protocol registry refuses to propose or apply a pointer to an address that holds no contract. A rate reference that points at such an address reads as broken, never as absent. The forced-sale preview says that an asset has no price before it looks at the loan's health.

The ownership handover refuses to run on a main network while a delayed change waits on one of the contracts it hands over, because the handover would void that change. On a test network it prints a warning and goes on.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-rate-priced-window-and-named-contracts.md sha256=8a3eb342ee29f9e6a5dd6b3847d87ee05cb68922689d1d3a95c937c428184c63 -->

## Thread — The indexer, the main app and the website read this release's contracts (PR #5309)

Signed offers carry the maker's limit on price moves, the version of the maker's vault settings, and whether each asset was easily sold when the maker agreed. The shared library, the indexer and the app sign, store and check all of them. Signed offers stored in the earlier form are removed from the book, because the contracts no longer accept them; their makers can post them again.

Each open loan keeps the grace schedule it opened with, and the app and the indexer date a loan by its own schedule. The last interest period of a loan is shown as paid with the loan. Early repayment, taking collateral back and the grace-period sale card each say why a step is refused, and until when, from the contract's own answer. A grace-period sale order says before it is signed that repaying waits until the order's deadline.

A claim lists every part that is still owed. If a token refuses to move, the other parts are paid, the refused part stays recorded, and the page offers the claim again. A payment that waits in the payer's vault is shown with its amount, and anyone can release it to the lender's side. A seller's share that still waits is stated apart from what can be claimed now.

The protocol console shows announced fee rises with the date each takes effect, the yearly limit on the opening fee, and how many fees the treasury figures could not value, so those totals read "at least". The interest fee is no longer payable in VPFI; the lender's discount for holding VPFI is stated as what it is, a lower fee.

An NFT enters a vault by its owner's own send, with no approval. New activity entries, order endings and account-protection steps are named in the activity list, the statement and the notices.

A withdrawal names the least that has to arrive, and the payout list shows it. The vault protection page says when a lock's platform side is still waiting and lets anyone finish it, and marks a payout that a release would only close. Taking an offer whose holder has no vault says so and offers to make that vault. The lender's close-out card decides by the same shared rule as the keeper. Added collateral is sent once more by itself when the wallet's vault settings changed in between.

> Caveat: the screens have been checked with unit and browser-script tests against the contracts' interface, not yet against deployed contracts of this release.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-readers-app-indexer.md sha256=2bbe48b4d608986b47f9e3aaedee7061597ace6fd53b5a27d57dd41f63f87465 -->

## App: the payoff permit of a refinance request

The most your wallet can owe when a refinance completes now counts the new
loan's opening fee at the term you ask for. The review shows that figure
before you post, for a single request and for several at once.

After the request is posted, the app reads the request and its figure from the
protocol again, both at the same moment. If it is the same or lower, that figure is what you sign.
If it is higher than the one you were shown, nothing is signed: the request's
card shows the new figure and asks.

The card now also states the most you sign for beside its button to sign the
payoff permit. That button follows the same rule: if the request
can't be read, the card says so and nothing is signed.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-refinance-permit-figure-app.md sha256=fd471ae14ac9a8791b8d493d05b04dadf02347e85898b1b65ea3ac2fcedfc335 -->

## Thread — The rehearsal tools fit the new contracts

The rehearsal flows and the fork scenario driver now follow the contracts they run against. Both are test tools; nothing a user holds or pays changes.

A step that puts more money to work in a vault names the owner's settings version once the vault has one. The two recovery flows and every offer the scenario driver posts or dry-runs now do that, so they no longer depend on running on a vault whose settings were never touched.

A new loan records more of the settings it opened under than it used to. The scenario driver states each of those figures from its own getter, and an automatic test holds the driver's list to the loan record the contracts compile to, so a field added later fails there and not in the middle of a rehearsal. The same test covers what posting an offer sets aside, including a refinance request whose collateral carries over.

A withdrawal can now wait instead of arriving at once. One shared step reads which of the two happened from the waiting list itself, checks it, and releases a waiting withdrawal in the next step. The disown flow brings its own stray token and checks the event and the unchanged books. The fee flow is skipped, saying why, where a change of that fee is already announced or where no allowed cut would lower the loan's fee, and it never overwrites a change somebody else made meanwhile.

The script that leaves two opposing loans matched on a testnet reports the caller's reward each leg really paid, read from the loan and from the settlement itself.

Running every flow and scenario against a local deployment of the new contracts showed where the tools still followed older rules, and they now follow the new ones. An NFT enters a vault by its owner sending it there, a buyer of a listed loan signs that loan's due date, money a loan returns goes back into the lending balance only under renewal terms its owner signed, and a side with nothing left to claim has its position token retired at the close. The flows also keep the collateral they pledge small enough, and close the loans they no longer need, so a rehearsal on a fresh deployment, where no asset has a proven liquidity tier yet, no longer runs into the lower borrowing limits that apply when much of one collateral is pledged.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-rehearsal-tools-fit-the-new-contracts.md sha256=c573c9db5efb6519392648bdbd9d507f17a036f4a82520509e16f99a29a09eee -->

## The acceptance preview answers for NFT rentals (PR #5309)

The preview the apps ask before accepting an offer failed for every NFT rental,
because it asked the lending limit about a collateral a rental does not have. It
now asks that limit only for a loan of one ERC-20 against another, as opening a
loan does. A rental's preview says again whether the rental can be accepted.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-rental-accept-preview.md sha256=c0255dcb1fd1387ab39de951a3f7a8c0a644c9bae60ab03adebf518bd5b339ee -->

## Thread — A collection that keeps its own renter record is told of the renter (PR #5309)

Some NFT collections can say who may use an NFT for now, by the common ERC-4907
standard. When such an NFT is rented, the owner's vault is meant to write the
renter there as well as in its own record.

The vault asked a collection for a slightly different version of that standard
than the published one, so collections made elsewhere answered no and were not
told. It now asks for the published one. The vault's own record, the payments and
the return of the NFT were not affected.

The test NFTs answer to the published standard too, so a testnet deploy with this
change needs new rental test NFTs.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-rental-collection-id.md sha256=93a17c69045841f1678635bc91943d163267acf33917ae9f87ad737ffddede21 -->

## A second sale at the lender's claim is divided like every forced sale

While a loan waits after a failed sale, the lender's claim may try the sale again. When that sale works, its proceeds are divided as at every other forced sale that ends a loan: the lender side receives what the loan owes at that moment (principal, unpaid interest and any late fee), the platform its handling charge on that debt, and everything left is held for the borrower side. The caller earns nothing.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-second-try-divides-debt.md sha256=addc50958522cd8436d7bab5eec4a39bdac1b826b988977aaf2e70057c5eb5a8 -->

## Automatic settings — a setting asks what its own run will be asked

Turning on an automatic step, or changing it while it is on, now asks what the step itself will be asked. A step that opens a loan or a new term needs the current Terms accepted and a network that isn't closing. One that only helps a loan end asks for the Terms alone, and a sale only that the network isn't closing. Switching a setting off never asks anything.

On a protected account, every limit of an automatic renewal counts when a change is weighed: a higher rate, a later last date or a higher fee limit is a loosening and waits its delay. Tightening a limit still applies at once.

Editing an open offer asks the same as posting one: the current Terms, and a network that isn't closing. Cancelling an offer asks nothing.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-settings-ask-what-the-run-asks.md sha256=44e99825ef79b377dff87f9fce8c04999b33b1d0e6bc44ebdfff88de5dce4092 -->

## A sold collateral NFT leaves every record of the vault

When a listed collateral NFT is sold, the seller's vault now states the sale the same way whichever listing sold it. The sold lot is booked out of the vault once: for a listing on an open loan, for a listing on an offer that became a loan, and for a listing on an offer nobody has taken yet. This holds for single NFTs and for multi-unit (ERC-1155) lots.

The sale also ends the lot's role as security for the loan in the same transaction that repays the loan. A second loan secured by more units of the same token keeps its own lot, and its lender receives that lot if the second loan defaults.

One collateral carries one listing at a time. That rule is asked at one place, for every step that opens a listing on a loan: a fixed-price listing, a falling-price listing, a match with a marketplace offer, and the listing anyone may post in the grace period. While a listing posted on the loan's offer is live, each of these is refused by name, and its seller can end that listing first.

No event, entry or price changes.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-sold-lot.md sha256=6dbf6d282c51594648581d8f60a3fe37db3daa93583ea7f1207d1ce338a6943b -->

## A standing buyer of loans is held to the terms they gave

Some lenders let other lenders sell them open loans without picking each one: an Auto-lend slot that takes loans over or buys them, and a standing lending offer.

A loan is sold to such a buyer only when its last day fits their terms. The last day is the end of the loan's grace period. It may not be later than that of the longest loan the same terms would open now. The refusal names both days, and the previews and the "Get cash from this loan" options state the loan's due date and the last day of its grace period.

A sale also compares the rates recorded on the loan for a close-out (the lender's fallback bonus, the handling fee and the incentive limit) with today's. A loan whose recorded rates are worse for the lender than today's is not sold to a new lender.

The consent to buy existing loans now carries a last date to send it by, like the other signed steps, and a slot kept for authorized solvers can't give it. No funds move differently: what is paid, and to whom, is unchanged.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-standing-buyers-terms.md sha256=7b71f6512494583aed7101406753b422d0a933d7a51096589e05594b732cb717 -->

## Payments to past sellers, salaries and refunds — the record states what arrived

Some tokens deliver less than is sent. Every place that pays a past seller, a salary or a refund now states the amount that arrived.

- A loan's payment counts a past seller's part as delivered by what the seller received. A payment somebody chose to make is refused when a part arrives short; a forced one goes on and records what arrived.
- The price of a sold loan must reach the seller in full. If the token delivers less, the sale is refused and nothing moves.
- A salary withdrawal and an offer's refund pay what arrives, and their events state both figures: what was taken and what was received.

Ordinary tokens see no change.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-state-what-arrived.md sha256=c8ebca09299a36472f59a68af8eac3e2e656dc8e6094f137c4d6c346e9fc6abf -->

## Standing instructions while an account is locked

Three automatic steps go on while the owner's account is locked, was replaced or was recovered: the collateral top-up, the interest payment and the repayment at the due date. Each one only moves what was already set aside for that borrowing into the owner's own loan. A reserve that falls short is never made up from the free balance.

The exit before liquidation, the shared top-up from another loan and the automatic extension do not run then. An extension opens a new term, so it is refused while either side's account is locked or recovered, whoever asks for it. Every kind of lock counts, the lock of the position tokens alone included.

Under a lock or a recovery the settings stay where they are. A new instruction, a higher figure, a new reserve asset, or a loan joining a borrowing that has an instruction on is refused.

The reserve and the three steps also stay in place then, for as long as a loan of the borrowing is open and the account still holds its borrower side. Nobody takes the reserve back, lowers or clears one of the three steps, or takes the loan out of the borrowing, the owner and the signers included. More may be put into the reserve from a wallet, and anyone may repay the loan. Once no such loan is open, the owner takes the reserve back into the vault. The other settings may still be lowered and cleared. The wallet that replaced an account's owner manages the settings as its own.

The reserve of a recovered account serves its loans first. Anyone may return what is left of it to the account's vault once no loan counts in the borrowing; it then goes to the recovery address like everything else that is free. No other payment changes.

A locked account's position tokens stay with it too. A move, a listing or a sale of a position is refused by name while the account is locked, whatever the lock of the tokens themselves says. Repayment, default, liquidation and claims go on as before.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-steps-while-locked.md sha256=282ee0e3c083e86fc13238db0cd94eade6094a07c8cf8e22f6c9c91802ae1cbc -->

## The test networks get new addresses with the next fresh deploy

The next deploy of the test networks is a fresh one, so the six contracts that sit at one address on every test network move to a new planned address: the platform contract, the position token, the vault beacon, the platform token, the cross-chain messenger and the timelock. The plan now names their third version, together with the fingerprint every user's vault address follows from.

The settings also name the accounts the deploy uses. The six contracts are now deployed by an account that does nothing else; before, the account that deploys the rest did that too.

The main networks' plan is unchanged.

_Committed 2026-12-30 08:23 UTC (33c5f271e)._
<!-- assembled-fragment: w10-testnet-address-plan-v3.md sha256=271b95ceb6880dc1741074702021d4411911ab83b37e435ac812af8783835916 -->

## alpha05 — What holds your position tokens, and how to unlock them (PR #5309)

A wallet's position tokens can be held in two ways: by the lock set on the tokens themselves, and by the wallet's own vault while its account is locked, replaced or recovered. alpha05 now reads both from the token contract and says which one applies.

The Account safety card no longer says that the tokens are free to move while the account's own state holds them. The card also offers to unlock the tokens' own lock. The request waits, and the card shows the date it can be applied and the last date it can; a request not applied by then lapses and can be made again.

With protected mode on, the request goes to the account's vault, waits the account's delay, and only the owner applies it. With protected mode off, tokens that were locked earlier keep their lock, so the card now says so and offers the same unlock at the token contract, which has its own wait and gives seven days to apply it.

Asking to unlock an account states what the tokens do after it: they can move again at once, or they keep their own lock until a separate request.

Giving a loan's lender side away names each reason in plain words, a vault that gave no answer included.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-token-hold-alpha05.md sha256=968f7ec0402e590b6cda56358860fa42f1fb06ce4b3de23eea3ec179dce7a892 -->

## The platform's share of a settlement waits in the first vault that takes it

When a token refuses the platform's share of a repayment, a sale or a liquidation, the step completes and the share waits in a vault, reserved for the platform. It waits in the vault it came from; when the token refuses that vault too, it waits in the lender's vault of the same loan. Only when both are refused does the step refuse, naming both vaults. Anyone can move the share on once the token allows it, as before.

The event that records a waiting share names whose vault holds it.

At a sale of a lender position, interest already paid and held for the seller moves to the seller's vault. When the token refuses that vault, the sale goes on: the interest stays where it is, set aside for the seller at the same figure, until it can be moved.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-treasury-share-second-vault.md sha256=7aa54e378eb74b20e14ddf9f9f96a3ea1fc5fc0f107105241445c06ce5e0dcbf -->

## Stating what an untracked asset in your vault is

Only the wallet that manages an account states that an untracked asset in its vault is not its own. The statement names an asset the vault does hold untracked; with none there, it is refused and nothing is recorded. It moves nothing, and the asset may still be adopted later.

An adoption that asks for more than the untracked amount is refused with both figures: the amount asked for and the amount there is.

Adopting, disowning and pinning a vault version now name the account they act for. The wallet that replaced an account's owner can do all three for that account with its own signature; nobody else can.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-untracked-assets.md sha256=06beed951ac4b75c66050625001d9886fc08d3142f4a1b8c23431cf4aa747dea -->

## Each vault checks the withdrawal limit itself (PR #5309)

A withdrawal to a wallet is measured against the withdrawal limit twice: by the platform, and by the owner's vault on its own records. The vault keeps its own 24-hour total, its own room for each asset and its own list of waiting withdrawals. It reads the price and the limit's settings itself, and decides at the moment it pays.

A withdrawal that waits is recorded in both places. It is paid when both allow it, and only for the asset, amount and recipient it was asked for. Where only a part fits, the smaller part is paid and the rest keeps waiting.

The owner, or one of the account's signers, can end a waiting withdrawal at the vault directly, also while the platform is paused. The platform then ends it too, and the money stays in the vault. Locking an account ends everything that waits.

During a long platform pause owners can still take their money out without waiting for the limit. A small public record with no owner notes when each pause began, by its own clock, and the vaults read that. A protected account's own delay always applies.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-vault-own-withdrawal-limit.md sha256=8ce132c15534178e43797243ca016cf8f7d0300073f6ea5d6d17912e0c77ff12 -->

## Vault versions: pins, proposals and what a version is

The registry that decides which code a vault runs now asks the vault itself before a pin changes. While a vault is locked, or its new owner's waiting time runs, no pin is set, changed or removed, and its pin delay stays as it is. A cancel always stays open, and it ends everything that waits for the vault. An additional signer can use it too. What waited when a vault was locked, or its owner wallet replaced, never applies later: it is asked again. A vault goes on running whatever it answers.

A pin delay longer than two days is the owner's own choice, and it counts for the wallet that chose it. When another wallet takes the account over, the delay is two days until that wallet chooses its own.

A version is the code it was registered with. The registry records a fingerprint of the code, shows it in the registration event, and compares it again before any vault moves to that version. A wallet that only points at code cannot be registered.

A proposed change of the vault code can be applied for fourteen days once its wait is over. After that it has lapsed and is proposed again. A pinned vault follows up to thirty-two security patches of its version, and runs the current version past that; a revoke is never refused for the length of that line.

No funds move in any of these steps.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-vault-version-registry.md sha256=fc0101526e04463ec621e8b1768bc37924192c33d133faf7314bd740ea4937ac -->

## A waiting withdrawal has a last date

A withdrawal the limit holds carries a last date from the moment it is asked: its own time, and 48 hours more. The setting lies between 24 hours and seven days. A later change of it never moves a withdrawal that already waits.

Until the last date a waiting withdrawal needs a price that is vouched for and room in every limit. From that date it waits for neither the shared room of all vaults, nor a room in the token's own units, nor a price. Only the vault's own room still holds it, at the lower of the value when it was asked and the value now. A withdrawal with neither value is paid whole. Whatever is left 30 days after the last date is paid whole.

Time in a pause since the withdrawal was asked is added to both dates, and a raise of the account's own delay moves both. A lock, a cancel, a flagged recipient and a removed destination still stop the payment, on any date.

A read says for each waiting withdrawal what can be paid now, why nothing can, when to look again, and both dates. A payment whose value is not known empties the vault's own room and leaves the room other vaults share alone. Both the platform and the vault keep the dates, and a payment needs both.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-waiting-withdrawal-last-date.md sha256=796e132d81034e8be6b1481fe6f0d17427dbddeb106fbe32ef357a68626b4726 -->

## Withdrawing a token whose price source has ended

A withdrawal of a token with a price waits while that price is not vouched for. When the guard's own record says the token's price source has ended, waiting for a price would have no end. Such a withdrawal is now released once it has served its ordinary delay.

It is paid whole, with no price and no room asked. It counts as the whole daily limit and empties both rooms for that token, so the account's next withdrawals wait. Whether the source has ended is asked when the withdrawal is released, never when it is requested: if the source answers again first, the ordinary rule applies.

Every other hold stays: what a loan or an offer has reserved, a locked account, a protected account's longer delay, the sanctions screen and a pause. A record that cannot be read refuses the release by name. The release has its own event, which names the source.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-withdraw-ended-source.md sha256=200f89309927f2e2909db8de05c970499010197285c633c0616129951d4b9cad -->

## Withdrawal limit: one read for everything a value needs

The withdrawal limit values a withdrawal from three things: the token's guarded price, that price's scale and the token's own number of decimals. All three are now read in one place, and a price counts as vouched for only when all three read.

When they do not all read, the limit does what it does for any price that is not vouched for: an ordinary withdrawal waits and says why, a queued one keeps its place until the value can be given, and an escape withdrawal pays at once and counts as the whole daily limit. A transaction sent with too little gas for these reads is refused by name and changes nothing.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-withdraw-limit-decimals.md sha256=fc6f941044ff105a1c696107b1502ae994dab1a572db52be9f3eb73df65cabb9 -->

## A withdrawal limit can count a token in its own units

Governance can give a token two rooms counted in the token's own units: one for each vault, and one all vaults share. They need no price, so they also cover a token that has none. No token has them until they are set.

A withdrawal past either room waits, as it does for the limit's other rooms. From its last date neither room holds it: a token with no price is then paid whole, and one with a price in parts of the vault's own room.

Giving a token its rooms, or making them smaller, applies at once. Making them larger or taking them away waits three days, and the platform's guardian can cancel it. The shared room is at least twice one vault's, and both refill within 1 to 24 hours.

An escape withdrawal is never held by them. A payment that takes more than the shared room had left is stated in its own record. A read gives both rooms and what is left of each.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-withdrawal-rooms-in-a-tokens-units.md sha256=bdd38d2b0b3375ca8698ca9b9efde9358b38bc5ed9080dd79402c96666e13fa6 -->

## Withdrawals and recovery steps name who is paid (PR #5309)

Every way of taking money out of a vault now names the address it pays, and pays only that one. During a long platform pause an account's recovery address, where one is in force, is the one paid; otherwise it is the owner's own wallet. The step works out which applies when it runs. If that is not the address the owner named, it refuses, shows both, and changes nothing. This holds for the withdrawal during a long pause, the ordinary withdrawal, and taking money out of the lending balance.

Moving a locked account's assets to its recovery address, and clearing a recovery address, name the address in the same way, and the owner's signature covers it.

Apps read who will be paid just before signing and show it to the owner.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: w10-withdrawals-name-who-is-paid.md sha256=048439fdf181232bf87da014d6ae75f06c64f40747de3780ed474660013f64d1 -->

## A waiting change counts only while the right behind it stands

A change that waits before it applies was approved by somebody with the right to ask for it. It now ends with that right. In the protocol registry, the withdrawal limit settings, the vault code beacon, the position tokens and the sanctions delisting contract, everything that still waits becomes void when the contract gets a new owner. In the governance timelock, an operation counts only under the proposer grant it was queued under. If a wallet loses the role, what it left waiting stays void, also when the role is granted to it again.

Each of these contracts says how many changes wait. The handover to governance reads that figure from every contract it moves and refuses while one is above zero, naming the contract. So nothing proposed during setup can be lost or carried over without notice.

The registry now looks at what it is about to point to. A new price guard or settings contract must state its unit of account, and all parts must state the same one. The withdrawal limit settings keep their unit for good, because the same figures in another unit are other limits. A new unit needs a new settings contract. The sets of approved members, which nothing read, were removed from the registry.

An adder on the sanctions list can now be stopped at once by the owner or by a remover, without a new appointment. The delisting contract has no way to do so. Screening goes on while an adder is stopped.

A tighter withdrawal limit ends an older, looser change of the same setting that was still waiting.

Operators get an alert when a change ends this way, and when an adder is stopped. The app's page of queued governance changes says that such a change can never run. It also tells the timelock's two waits apart: the standard one for ordinary changes, and the short one for lifting a pause or an approved urgent fix. The governance runbook has the order of steps for a planned change of the governance wallet.

A closed token lane no longer gets in the way when the token pool changes. If the pool has lost that lane, the owner can take the closing off the list, naming its number. A change of pool closes the lanes the new pool has and skips the ones it lacks. Before, such a lane could not be opened, and the pool change failed.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: waiting-changes-follow-the-right-behind-them.md sha256=1907ebe807b52140a756f33ec7bd164c4bded33f79f0ad0d30d257b2ebdb61d4 -->

## Auto-pause watcher: collateral sold to a buyer is set beside the buyer's payment (keeper)

Three steps sell a loan's collateral to the person who calls them: the discounted liquidation, the last sale and the grace-period NFT sale. In each the buyer's whole payment arrives first and the collateral leaves after it, and the chain records both.

The auto-pause watcher now reads both records and sets them beside each other, per loan and transaction. It logs one line for each collateral asset: what went to buyers, and what was received for it. When collateral left with no payment before it, the operators are alerted at once with the loan, the amount, the receiver and the transaction.

The check alerts only. It never pauses the platform. It remembers the last block it read, and blocks it could not read are reported and read again, never skipped. It works on networks whose contracts record the buyer's payment, which starts with the coming contract release.

_Committed 2026-12-30 05:38 UTC (649d849fe)._
<!-- assembled-fragment: watcher-buyer-payment-check.md sha256=a325e763867070fb36e60bf6b7f3573fa4c09c0aea81f19cceb9340930017519 -->
