# Release Notes — 2026-12-14

Batch wave 8 landed today, with the loan-clock outage work, the auto-pause watcher and a run of alpha05 changes.

**Contracts (wave 8).**
- One helper now puts every asset into a vault and records what actually arrived.
- The loan opening fee is simpler, and its slices go to whoever holds each side now.
- The backstop's fill role, its vault and its absorb route are removed.
- A borrower can repay by selling a token from their own vault, with no wallet step.
- Anyone may now run a loan's extension by rule, and re-lending follows the Auto-lend slot's own setting.
- An asset's confidence tier is earned on the chain, one collateral asset has a limit on what it may carry, and a short pledged total stops new exposure until it is corrected.
- Late fees leave out every sequencer outage after the due date, and unread outage history counts for at most seven days.
- Vault VPFI figures leave out VPFI sent in from outside the platform; keeper rewards have a per-call ceiling.

**Loan clock.** Grace ends move for a sequencer outage in the indexer, reminders and app, the same way the contracts move them.

**Keeper.** The auto-pause watcher arrives, and the open extension gets its own switch.

**alpha05.** "Lend now" lets a lender fill waiting borrow requests by hand. The first screen loads half as much, with speed budgets checked in CI. A borrowing shows what it costs in all as one yearly figure, and an Auto-lend balance card gets "Start again".

**User guides.** The guides move into one shared package for the indexer, agent and app.

## Secured vault — one helper puts assets into a vault and books them

When the platform puts an asset into a user's vault from its own balance (a
sale's proceeds, a refinance payment to the old lender, the unused collateral
of a swap-to-repay, a collateral sale's proceeds, the lender's share of an
extension, a consolidation leg, a payment held for a sanctioned party, a
reward), it has to do two things together: move the asset, and raise that
user's recorded holding by what actually arrived. Until now each of those
places did both by hand, side by side, and a few recorded the amount asked
for rather than the amount received.

All of them now go through one helper. It checks that the vault it was given
is the named owner's own vault, moves the asset, and records what arrived (and,
for a payment that is the owner's to withdraw, adds it to their withdrawable
balance in the same step). A vault that is not the owner's is refused before
anything moves, so the asset and the record can never name different people.
The deposits a user makes from their own wallet go through the same helper.
The reward credit from the platform's balance now also refuses a delivery that
arrives short, instead of recording the full amount.

A new pre-deploy check (step 1d7) refuses any other place that raises a vault's
recorded holding, unless it is listed with its reason: the outflow rules that
move value from one vault to another, the owner's own NFT deposits, the
protected-account payment writer, the adoption of tokens already in a vault,
the flash-loan fee a vault measured itself, the reward custody release, and
the treasury's seeding of the protocol's own backstop vault.

Returning a swap-to-repay's unspent collateral to the borrower's vault and
putting it back under the loan's lien now runs in one place, on the collateral
lien facet, which both swap-to-repay routes call; the two swap-to-repay facets
had no room left for the check. They are refreshed together with it.

No amount any user receives changes. The sanctions exemption windows that some
of these places open now cover only the finding of the vault, never the token
transfer.

Closes #2624

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 2624-one-helper-for-vault-arrivals.md sha256=5d62a38449418928e6767d92edb802e87ec703c9c73ab30f2b9f616c5596eb32 -->

### A rental's KYC value counts its rent (#3044)

Closes #3044.

The value the KYC tiers are compared against now has one rule, used by every
step that asks it. For an ERC-20 loan it is the liquid value of the principal
plus the liquid value of the collateral, as before. For an NFT rental it is
the whole term's rent, the daily rate times the duration in the payment asset,
which is what the specification calls a rental's total value. Before, a
rental was valued by the rented NFT, which counts as zero, so with KYC
enforcement on a rental never asked either party for a tier, whatever the
rent.

The accept, the match, the previews and the time-based default use the rule
for a loan about to open or already open, and so do the steps where a new
party steps into a live loan (a sale, a takeover or a borrower handover),
which before valued a rental at zero too.

Nothing changes on the retail deployment, where KYC enforcement is off.

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 3044-rental-kyc-value-counts-the-rent.md sha256=d39f3de2c580f422d8541a9fd219ec6083a0a8398a3b35e957b885a1295a1451 -->

### The dashboard views follow the position holder (#3214)

Closes #3214.

The dashboard's loan and payout lists, and the counts on its headline,
looked for loans by the wallet each loan first recorded. A position token
moved to another wallet did not move with them: the sender kept seeing the
loan, the new holder saw nothing, and a payout was listed for a wallet the
claim no longer pays. They now walk the position tokens the wallet holds, so
each loan and each payout shows for the wallet that holds the position and
that a claim pays. A position already claimed (kept as a receipt) is not
listed.

The offer list and its counts now use the one rule for an offer's state. A
cancelled offer, whose record is gone, and an offer past its expiry are no
longer shown as open.

A new read, the claim-pending batch, answers for each loan side whether a
claim is still pending, using the same rule the claim itself applies. A wallet
holding a position it received on an ended loan can ask it directly instead
of guessing. Pending does not promise the claim pays now: the claim can still
refuse, for instance while a lender payment parked at settlement is still
refused by its token.

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 3214-dashboard-views-follow-the-holder.md sha256=fed03eb89792c7e9a3ca598b8ab999e08fa54e995ccb471c55aa1cf7c6549f28 -->

## Off-chain loan clock: grace ends move for a sequencer outage (PR #4513)

The shared loan clock that the indexer, the agent, the keeper and the app use now applies the same outage rule as the contracts. When a grace end falls inside the latest sequencer outage window, it moves to the end of that window, which includes the outage's recovery time. The due date and a periodic payment date never move for an outage. Only the grace end after them does.

The window comes from the chain's own published read. Each network is read once per pass, not once per loan, and nothing off-chain reads the sequencer feed itself. A network whose contracts predate the outage clock moves nothing.

Every reader of a loan's deadlines now has to pass that window. A reader that has not read it must say that the grace end can still move. The clock also gains the grace end of a missed periodic payment: the payment date, plus the grace for the interval, moved the same way. This matches the contract rule decided in #3525. The loan routes and the app still pass no window for now. They report the unmoved date and say, with each loan, that it can still move. A follow-up change wires the window into them, into the calendar notices and into the periodic reminder.

Advances #3525.

_Committed 2026-12-14 13:02 UTC (e59467e9f)._
<!-- assembled-fragment: 3525-loan-clock-outage-move.md sha256=a9df4cffea0704209e9e5fae6eb6f5f3f4b87510ba5133c795a9d10a3e16f8ef -->

## Grace ends follow the sequencer outage window everywhere they are shown (#3525, PR #4514)

On a network with a sequencer, a loan's grace end that falls inside the latest sequencer outage window moves to the end of that window. The contracts already do this. The indexer, the reminders and the app now do the same, so none of them shows or acts on a grace end earlier than the chain's.

The indexer reads the outage window once per network on every pass and stores it beside the loan clock it already keeps. No event announces an outage, so it cannot wait for one. The loan pages' grace end is moved by it, and each loan now says whether its grace end was computed with the window. When the window could not be read, the grace end shown is the unmoved one and is marked as able to move.

The grace reminders follow the moved grace end too. The "grace has ended" reminder states the contract's own test for when a loan can be defaulted, so it is held back while the window is not known, rather than sent early. The reminder pass picks loans by the same moved grace end, so loans already reminded inside the moved window do not crowd out others.

In the app, every check that refuses an action once grace has ended (repayment, refinance, close-out) and every figure bounded by the grace end (the refinance request's last fillable moment and its payoff bound) reads the window from the chain at the same block as the loan. A read that fails stops the action with a visible retry, as an unread pause record already does, rather than assuming no outage.

The agent's periodic interest reminder names the period's payment deadline, which an outage does not move, so it needs no change.

The Advanced user guide's two default sentences now say that a grace end falling inside a network outage moves to the outage's end, in every language.

Advances #3525.

_Committed 2026-12-14 14:35 UTC (c9e9ab403)._
<!-- assembled-fragment: 3525-loan-clock-outage-wiring.md sha256=c9a9bf3b87b99fb395b42b47996f0910b5ab882c1026018ab7701cb32d5bcd4f -->

### The default rate counts only loans that ended badly (#3616)

Closes #3616.

The protocol's default rate counted every loan that reached Settled, and an
ordinary loan reaches Settled once it is repaid and both sides have claimed.
So a deployment where every loan was repaid and claimed read a 100% default
rate.

It now counts only the two ways a loan ends badly: a default (a time-based
default or a liquidation) and a match liquidation. A loan counts once, when it
ends; claiming it afterwards does not count it again, and a repaid loan never
counts. This is the same rule an integrator's public record already used, so
the two figures cannot disagree about what a bad end is. A loan in the
fallback state is not counted until it actually ends badly.

The old counter's storage place is kept, unused, and the new count starts at
the next fresh deploy, so nothing is carried over.

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 3616-default-rate-counts-bad-ends-only.md sha256=af29658cb1b5c43857d2f85d4dead743eca2a9cc31ef13ebda454c9e464a75cf -->

## Offer and slot edits name their own assets and term (PR #4409)

An offer edit's event now states the offer's subject next to the new figures: its lending asset, its collateral asset and its term in days. These three travel together as one group in the event. A lending slot's rate-terms event now also states the slot's longest term, which is the term its rate warnings are judged at. With these fields, the platform's own alert for an edit can name what was edited from the event alone. It no longer has to rebuild that from earlier records, which go wrong whenever the index is behind.

The alert rows and the app's notification detail read the new fields. The notice "this edit does not name the assets or the term" now shows only for an edit recorded before this change.

Advances #3719

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 3719-edit-events-name-subject.md sha256=05a19b93aae916768387739b95a66c42645e9318c9d18c24bee4e70089084d4c -->

## Auto-lend — extension by rule and re-lending on a slot setting, both open to anyone (K3)

A loan's in-place extension now takes the loan alone, and anyone may run it. The caller chooses nothing. The rate is the loan's own rate where it lies inside both sides' limits; otherwise it is the midpoint of the range both sides allow, rounded down toward the borrower. With no rate in common there is no extension. The term is the borrower's "term after continuing", cut to the earlier latest date either side allows (and to an Auto-lend slot's end date while its owner still holds the loan), in whole days.

The term after continuing is the due-date plan's own setting, set beside the renewal limits. It takes one of the base terms the instant market offers (7 or 30 days) and reads 30 days when none is chosen; the read says when it is the default. Changing it neither sells collateral sooner nor raises a rate, so it applies at once, protected account or not. A later due-date plan step reuses the same setting.

One preview states the rate and the term the extension would take now, and when it would refuse, the refusal by name. A run by anyone other than the borrower position holder is an automated one: it is refused while the platform's automatic-extension switch is off, and it skips a locked or replaced borrower account. The holder may still extend while the switch is off. No keeper approval is read, and no service-capacity charge is taken. The step runs once per window, because a run moves the window.

An Auto-lend slot gains the setting "lend again what comes back". With it on, anyone may run the roll of a repaid loan and the re-commit of a held payment for that slot's loans; the money only ever goes back into the owner's lending balance. With it off, only the owner may, and what comes back stays free in the lending balance. A slot with no end date has it on unless the owner chooses otherwise; a slot with an end date has it off. A terms change keeps the owner's choice and a cancel clears it. The read gives the value in effect and whether it was chosen. A sold position never rolls, whoever runs it.

The keeper approval constants for these two steps stay until the last part of the keeper approvals review (K4) retires them. The keeper passes behind the two open steps get their own arming flags in the keeper's work, shipped disarmed.

Advances #3934.

> Caveat: the instant market does not yet refuse a borrow term outside the base terms; the term after continuing does.

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 3934-k3-extension-and-relend-by-rule.md sha256=5fac992c406bd7db68858654b8a16c9be9cf5e7a80a391930191c30be4325719 -->

## Keeper — the open extension gets its own switch, and rolls follow the slot's setting (#3934 K3)

The keeper's loan-extension pass now has its own arming flag, `AUTO_EXTEND_ENABLED`, on top of the keeper's main switch, and it ships unset. The extension became a step anyone may run, at a rate and term the rule sets, so running it for every borrower who turned on automatic extension is its own owner decision rather than something that comes with running the keeper at all. Before each extension the pass still asks the preview for the rule's rate, term and any refusal, and it still reads the admin's automatic-extension switch, which refuses automated runs on-chain while it is off. The pass does not read the keeper pause, because the open extension is not a delegated keeper action.

The matcher's roll pass, which re-lends a repaid Auto-lend loan and re-commits payments held on an open one, no longer looks for a lender's keeper delegation. It reads each slot's "lend again what comes back" setting once per run and runs the step only for slots where it is on; the loans of any other slot are left to their owners. A slot the chain still refuses during the run (its setting changed, or its owner's account is locked or retired) is skipped for the rest of the run. The roll pass no longer reads the keeper pause either, since the step is open while the slot allows it. The value-to-gas floor and the held-payment re-commit flag are unchanged.

The public keeper bot's ABI sync for these contract changes follows after the batch merges, together with the removal of the old automatic-lending consent read.

Advances #3934.

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 3934-k3-keeper-extension-flag-and-relend-read.md sha256=b83a561a381f0d1d8792d88550eb940262a909ac158718d91031f90bb9a263d1 -->

## Rate reference — an asset's confidence tier is earned on the chain (#4083)

How far the platform relies on an asset's measured depth tier used to be a
number the keeper set. It is now earned on the chain, by one rule every asset
is held to, as set out in `docs/DesignsAndPlans/OnChainConfidenceTierDesign.md`.
Anyone may record a reading of an asset's tier. A reading is the chain's own
measurement of the tier at each pool's average price over the reading window
(one hour). Each pool is read from its liquidity levels: the level at the
average price is rebuilt from the present one through the ticks between them,
and each stretch a sale from there meets is credited the lower of its own
level and the pool's average liquidity over the window. So a position added
for one transaction adds at most the average to any stretch, liquidity removed
lowers the reading by what was removed, and a dust position changes nothing
that matters. The walks are bounded; a walk that stops at its bound credits
nothing past it and the reading names the pool. A pool whose present price is
off the admission band, or whose level cannot be rebuilt, gives nothing: when
it is at least half as deep as the deepest pool (fixed in code) no reading is
taken at all and nothing is written, and otherwise the reading names it. A
reading moves no balance and gives the recorder nothing.

An hour's verdict is the lowest reading recorded in it, and only ended hours
count. A step is held once clearing hours add up to its time at depth (24
hours for the first two steps, 7 days for the top) inside twice that time,
one step at a time, after the step below was held; anyone may call a step
that is due. A new asset starts with no tier. With no reading for longer
than the confidence age (two hours) a held step reads as none until three
clearing hours in a row restore it; after a day of silence every step is
lost. Failing hours put new loans one step down and pause the count, and
three of them with no clearing hour among them lose the step at once.

The keeper's power is now only a hold: it may hold an asset below its
confidence tier with a reason from a fixed list (a sale route that does not
clear the size, or an outside source answering against the asset), and a
hold lapses by itself after the confidence age. Governance may lower an
asset's confidence tier, with its grounds, until it lifts the lowering;
lifting gives nothing back. The keeper's old tier setter and its getter are
removed. Each asset also keeps a proven tier, which the exposure limit (#4164)
will read: the first two steps are proven when held, and the top step only
after 30 days of clearing top hours inside 60.

Every step that reads an asset's tier now takes the lowest of its measured
tier and its confidence tier as it reads then, with any hold or lowering:
the cap on a new loan, the liquidation line, the discounted-liquidation
discount a loan stamps at its start, the floor of a forced sale and the
graded response to concentration. Open loans are not touched. An asset with
no confidence tier is given the most careful figures, as an untiered asset
already was.


The proven tier returns to none when the route the price guard prices the asset from leaves the register of feeds. The register records when each entry was removed, and is asked whether, since a given epoch, the asset was left with no entry on that route at the end of a whole proposal, so a change of source inside one proposal is not a departure, and an entry for another quote that the guard does not price from does not hide one. Which route that is comes from the same rule the price guard prices by: an asset priced through its underlying stands while that binding stands, and returns to none when the binding is gone; on a guard that reads prices in another currency first, an asset priced from its own direct feed stands while that feed is set, whatever the register's entries do, and returns to none when the feed is removed. Each confidence record keeps the register and epoch it was last written against; a departure after that, or a different register, puts the asset back at none, held steps and proven tier alike, and it earns them again from the next hour. Reads take an unreadable register as none; writes refuse until it can be read, so nothing is lost for good on a failed read.

Closes #4083

> Caveat: the keeper's reading pass ships disarmed; until it is armed (or
> anyone records readings), every asset reads with no confidence tier and
> new loans take the most careful figures.
> Caveat: the walks' bounds and their gas are not yet measured on real pools
> (tick density per network, and each venue's tick record checked against a
> fork); a pool past a bound reads below its depth and is named.

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 4083-onchain-confidence-tier.md sha256=9397fd2ff33724ee06db2a7986bb120d35a75376b2677aca37d9b2524b3be0f0 -->

## alpha05 — "Start again" on an Auto-lend balance card (PR #4506)

A stopped Auto-lend is no longer listed (the protocol drops it from the
wallet's list), so its money shows on its own balance card, "Set aside, not
lending". When nothing lends that asset, the card now carries a "Start
again" link. It opens the Lend page on Auto-lend for the asset: on the pair
the lender last used for that asset on this device, or, when there is none,
with the lending asset chosen and the collateral asked for, since the
protocol's list no longer names the pair.

On a pair whose Auto-lend is stopped, the Auto-lend form now opens on the
limits the protocol still records for it (the lowest rate, the loan-to-value
ceiling, the longest term, the end date, interest by time, and in Advanced
the most lent at once and the smallest loan) and says so. The money to add
is never prefilled. A recorded end date that has passed is kept, so the form
asks for a new one rather than dropping it. This holds for any new setup on
such a pair, not only one reached from the link.

The "start a stopped Auto-lend again" branch of the change form is removed,
with its wording: no listed Auto-lend is stopped any more, so nothing could
reach it. The review still names a record found stopped at review time.

Closes #4100

Starting again over a stopped Auto-lend replaces that record in place, as a change does: the fill restriction and market link it recorded are kept, the money already waiting counts, and adding more is optional. Following the link also closes any form on the Lend page that was opened and not sent, so the page opens on the Auto-lend setup; a step already with the wallet or sent is kept. An action held behind the Terms prompt is dropped with the prompt. While any transaction the Lend page started (a form's own, or a step inside one such as the Terms acceptance or a risk-access step) is with the wallet or the chain, or was sent and its receipt could not be read, the link waits and says so, so nothing that step belongs to changes under it. While the stopped record is still being read, the page says so instead of opening the form, so nothing typed is lost when the recorded limits arrive; if the token's decimals cannot be read, the form opens on the defaults and says why. A stopped record kept to the matching services the lender allowed keeps that restriction, so the instant-market switches are off with the reason, and none is sent.

_Committed 2026-12-14 12:15 UTC (8c5049a8c)._
<!-- assembled-fragment: 4100-start-again.md sha256=88d048195675fde511d85bc64cc13918561fc3fcf127d820f86dd32411b2670d -->

## Lender cash-out — the backstop's absorb route is removed (claims side of #4137)

The platform no longer buys a lender's share of a loan left in the fallback
state. Under the owner decision to retire the backstop before the tag, the
absorb route (Role B) is gone: the lender's opt-in, the keeper-run cash
buyout, the absorb cash buckets, caps and exposure figures, the warehoused
collateral count, the absorb switch, and the governance facet that seeded,
capped, swept and withdrew them. A loan in the fallback state now ends one of
three ways only: the borrower cures it, the lender claims (a retry swap, else
the split in kind), or the dated end finishes it in kind.

With only one place a fallback lender slice can go, the custody host's
disposal now takes the loan alone and always moves the lender slice into the
stored lender's vault. The `ToBackstop` custody move, the seller-claim split
of a backstop payment, the advance's booking of a backstop payment, the
registry-aware block the absorb needed, and the `BACKSTOP` outflow reason are
removed with it (reason 17 is left unused rather than reassigned). The
indexer, the app's activity labels and the shared activity tables drop the
two retired events, and the statement's fallback move table follows the
custody move list.

Every chain crosses this by fresh deploy: the change removes storage fields,
and the curated facet refresh now refuses any Diamond that does not already
route the new one-argument disposal entry. The origination side of the backstop (Role A, the
backstop vault, its daily limit and its keeper step) is removed separately on
the Auto-lend side of #4137.

Advances #4137.

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 4137-backstop-absorb-removed.md sha256=ef024bce5b0c87898dfcc7cf6767ddc77913fe660b54d2780c81ca75fdd6f0d3 -->

## The backstop's fill role and its vault are removed (fills side of #4137)

The platform never lends. Under the owner decision to retire the backstop
before the tag, its origination route (Role A) is gone with the vault that
held its capital: the borrower's opt-in on an offer and the time after which
the backstop could fill it, the fill itself, the governed intent, seeding,
caps and withdrawals, the per-asset daily limit and its second-oracle gate,
the switches and the delay, and the backstop vault contract with its template
and its provisioning step at deploy. With the claims side, nothing on chain,
in the keeper, in a deploy step or in the launch list names the backstop any
more.

The places that let the backstop vault act as a lender go with it. The
service-capacity rule, the Terms check, the price-move guard of an offer, the
standing-intent owner check and the sanctioned-lock classes no longer carry
an exception for it, and the vault code no longer knows a backstop endpoint.
The outflow class it used is kept as an unused position (it can name no
recipient, so it refuses every movement), and so is the instant market's old
daily-limit refusal code, so the apps and the indexer keep decoding by number.

The keeper's position upkeep pass now makes only the daily NFT-rental
deduction; its fill step and the `BACKSTOP_FILL_ENABLED` flag are removed.
The indexer no longer watches the three backstop settings events, and the
app, the alpha app, the user guides and the operator documents drop the
backstop rows, labels and sentences.

Every chain crosses this by fresh deploy: storage fields are removed and the
Diamond loses a facet.

Advances #4137.

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 4137-backstop-fills-and-vault-removed.md sha256=1de20b83aac961bc70c1ab8a45b6acaffefc6eb78f9c157760d6bb81702f5b74 -->

## Rate reference — a limit on what one collateral asset may carry (#4164)

No new loan may take the value pledged in one collateral asset past that
asset's exposure limit: a multiple (20 by default, admin-settable up to 100)
of the trade size its liquidity tier is measured at. The tier the limit sizes
from is the lower of the tier the asset measures now and the tier it has
proven over time; where either is none, the smallest probe size ($5,000) is
used. A loan that would cross it is refused as `ExposureLimitReached`, naming
the asset, the room left in the asset's own units and what the loan would
pledge. Loans already open are never touched: a fall in the tier can leave the
total above the limit, and then only new pledges are refused (PRC-540).

What counts is what a step adds. A refinance and a lender-sale vehicle count
only the increase over the loan they replace in the same asset; the obligation
handover asks only when the new borrower pledges more than the loan held, and
is checked inside the handover. Swapping a loan's whole collateral for
another asset is new exposure in the new asset and counts there in full: the
new asset's limit is asked after the sale, on the amount that arrived in the
vault and before the new lien is written, all in one transaction, so a
refusal undoes the sale. Releasing the old asset frees room only in the old
asset. A swap into an asset whose pledged record is short is refused; a swap
out of one goes through, because on that side it is a release. Adding
collateral, curing and repaying never ask (PRC-541).

The concentration ratio (the level a loan records and the High lowering of the
opening cap) now sizes from the same figure, which does not lapse when
readings stop. A lapse lowers the cap once, through the effective tier; High
does not lower it a second time. Caps and every other tier figure still read
the effective tier (PRC-522, PRC-526, PRC-610, PRC-615, PRC-630, PRC-632).

The accept, match and standing-intent previews ask the same rule through one
host, so each reports the refusal the opening would raise. The app can read an
asset's exposure (pledged, the tiers, the limit and the room) and whether a
given amount fits.

> Caveat: at a fresh deploy no asset has a proven tier, so every asset's limit is the floor ($100,000 pledged) until its tier is proven.
> Caveat: alpha05 names the new accept and match refusal with plain copy; the room figure is not shown yet.
> Caveat: one borrower can fill an asset's whole room under the limit, and others then find none until loans close. The owner accepted this trade-off on 2026-12-09, together with a two-day warm-up before launch.

Closes #4164

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 4164-exposure-limit.md sha256=dc2dd8ce3d35b97393932ee44acf7d589b34286635ce8eef4852c4f35d988cc1 -->

## Keeper — the auto-pause watcher (PR #4501)

The keeper machine gains a third process, the auto-pause watcher, started from the keeper's own attested bundle as `--auto-pause` under its own unit, env file, lease and key. Each minute it reads four signals on every network and, when one holds long enough to show a real fault, calls the Diamond's timed `autoPause` with a short fixed-form reason naming the signal, the asset and the figures. The pause ends by itself; every pause alert says when, and that a real fault needs a standing pause by the Pauser Safe before then.

The signals are: the price guard distrusting an open pair's asset for 15 minutes over at least three reads; an asset's withdraw room below 5% of capacity for 30 minutes; live code that no longer matches the network's storage-layout anchor, without the recorded owner's execution; and a vault or treasury record that says more is spoken for than the holder's balance, seen at two reads at least five minutes apart in different blocks. The first two alert only until the per-asset pause entry (#4498) is on chain, since pausing the whole platform for one asset is more than either justifies.

A code change whose owner-only step the recorded Timelock or admin took alerts that a record update is owed and never pauses; for the vault beacon, whose executions anyone may send after the wait, that step is the proposal the execution took. The watcher keeps the last block where the code matched and scans only from there after a restart. Any ownership move on a watched contract, and any gap in the watcher's own runs, alerts at once. A network with no anchor reports that it has none and never pauses on that signal, and a change the watcher cannot place (the code already differed when it first read it) alerts only. Where a second endpoint is set, a code change counts only once both agree.

The watcher's key holds `WATCHER_ROLE` alone. On a network where it holds any other role, or not that one, the watcher reads and alerts and sends nothing. It never runs beside the keeper or fee relayer key, and they refuse its key. Its settings are bounded, printed at start-up, and every change is posted to the operator chat. It keeps its state in the keeper's private database (migration 0022, which records every send with its reason and transaction) and writes nothing to the shared database. It writes a network's rows only once the keeper has adopted the same Diamond, so a new deployment is reset by the keeper as before, and it says when it is not watching a network for that reason.

It ships disarmed and disabled: the unit is installed with every kit and never enabled, and until `AUTO_PAUSE_ENABLED` is set it reads, counts and alerts, and sends nothing. The runbook is `docs/ops/KeeperMachine.md` §4c.

Advances #4190.

> Caveat: signals 1 and 2 alert only until #4498 lands; the withdraw-room signal's queue half waits for #4230.
> Caveat: the launch check's row refusing arming without an anchor is a separate card.

_Committed 2026-12-14 11:54 UTC (0f34b9c2c)._
<!-- assembled-fragment: 4190-auto-pause-watcher.md sha256=3506e9debd818f8e3f9fc84f0d016e1677ff57770482b4d823dc467358ad45fd -->

## Cash-out — repay by selling a token from your own vault

The holder of a loan's borrower side can now repay the loan, in full or in part, by selling a token they keep in their own vault. The sale and the repayment are one step: the token is sold for the loan's lending asset, the proceeds pay the ordinary repayment, and what is left over goes back into the vault in the lending asset. No wallet transfer and no approval are needed.

The sale sells exactly the amount the holder names, through the swap routes they list, trying each in turn until one completes. It must bring at least the higher of the holder's own least figure and the price guard's value of what is sold, less the widest slippage the swap-to-repay routes allow. Where either token has no price, the holder must state a least figure and agree to sell without a price. What the sale brings is measured on arrival and pays the repayment exactly as a wallet would: the same amounts, splits and events, with the holder named as the payer. If it falls short of what the repayment needs, nothing moves. The step then checks that the platform holds no more and no less of the lending asset than before it began, so no other money can pay and nothing is left behind. No fee is charged for the sale.

Only the holder's own free balance is sold: never the loan's collateral, a reserve, an offer's funds or money held for another party, and on a protected account only the Ready balance. The leftover is the holder's own balance, outside the Ready balance. The lending asset itself is not sold; it repays from the vault directly. Only the borrower side's holder whose vault holds the collateral may use this step, for loans of an ERC-20 lending asset, and a holder flagged by the platform's own list is refused; the plain repayment from a wallet stays open to them. The sale leaves the vault as a holder sale, so it waits the withdrawal delay after the borrower side was taken, and it is refused while the account is locked.

A new event, `RepaidWithVaultAsset`, records the token sold, what the sale brought, what paid the loan, the leftover, the route used and the least the sale accepted. A preview reports the first refusal, the figures, and when the holder-step wait opens.

The activity statement shows the step to the holder as two rows: the token sold, and what the sale brought in the lending asset, each set against the other. The repayment's own rows show what paid the loan, and the leftover stays inside what the sale brought, so it is not counted twice.

Closes #4210

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 4210-repay-by-selling-a-vault-token.md sha256=2bb3c12b677788ac67b63c8bb61fc3f41a86d587ab0b318ad8da55ff8f0947fe -->

## Opening-fee slices: a party is whoever holds a side now (PR #4409)

Advances #4226.

The opening fee pays a matcher slice only to a matcher who is not a party to
the loan, the integrator slice only when neither side is the integrator, and
the inviter slice only when the inviter is not the lender. Those checks
compared the caller against the wallets that created the offers. Since an
offer's position token can move before the fill, the side it opens belongs to
the token's holder, not its creator, so a holder could match its own held
offer and be paid the matcher slice as if it were a third party.

Each check now treats as a party every wallet on either side: the holder of
the lender position, the wallet whose vault funds the loan, the holder of the
borrower position and, on a borrower offer, its creator whose vault posts the
collateral. A slice refused for this reason stays in the remainder, half to
the treasury and half to the reserve, and the loan opens as before.

All three slices now ask the same party rule. The inviter slice used to
refuse only an inviter on the lender side, so a borrower offer's creator
who moved its token to the wallet it had invited still received the inviter
slice while its own vault posted the collateral; that inviter is now paid
nothing. The integrator slice likewise now refuses an integrator that holds
or funds either side, by its own address or one registered to it.

Found in review of the W9 automation-notice change (Codex, round 1) and of
the W8 batch (Codex, round 7).

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 4226-fee-slices-party-by-holder.md sha256=6249e0790a12a01868b4d95f418dec582ddfbcb330a898bf12407b246183eea5 -->

## Keeper thread — the simpler loan opening fee (PR #4409)

The loan opening fee now follows one plain rule, counted per day. A loan up
to the first period pays the first-period rate by the day; a longer loan
pays the first-period rate plus a yearly rate added by the day for each day
past the first period. The defaults are 0.2% for the first 30 days and 0.8%
a year after that, so seven days pays about 0.047%, thirty days 0.2% and one
year about 0.93%. There is no step anywhere on the curve, the amount is
rounded down, and an extension pays the fee at the new total term less the
fee already paid for. This replaces the term curve of #3649.

The fee is now divided in fixed slices of what the borrower is charged:
20% to a third party who made the fill, 20% to a named integrator, 10% to
the inviter during the referral period, and the remainder, never under half,
split half to the treasury and half to the reserve. An invited borrower is
charged 10% less. On $10,000 for 30 days, a borrower who was not invited is
charged $20 (matcher $4, integrator $4, treasury $6, reserve $6); an invited
one is charged $18 (matcher $3.60, integrator $3.60, inviter $1.80, treasury
$4.50, reserve $4.50). No slice depends on another. A slice with no payee,
or one that is refused or cannot be delivered, stays in the remainder and
the loan still opens. Nothing is paid to a party to the loan or to a flagged
wallet, so a borrower or lender who accepts an offer directly earns no
matcher slice. An extension's added fee has no slices and is split between
the treasury and the reserve. The 0.1% principal floor on the opening fee,
the part above it, the per-loan share ceiling and the order of reduction are
gone.

Every setting has coded limits: the first-period rate 0% to 0.5%, the first
period 7 to 90 days, the yearly rate 0% to 2%, each slice 0% to 30% with the
three together at most 50%, the invited reduction 0% to 30% and the
treasury's part of the remainder 25% to 75%. Zero is a valid value for every
rate. Each setter records who changed it and the old and new values, and
one read returns every value in force with its limits. A change applies only
to loans opened afterwards. The matcher's payment is now stated by an event
of its own, and the statement shows it as received.

The app, the alpha05 app, the indexer, the shared settings reader, the live
checks, the admin settings page and the error list follow the new rule. The
storage of the fee settings changed meaning, so this reaches a chain only by
fresh deploy.

Closes #4226.

> Caveat: the fee tier figure used for a party's full tariff still reads the first-period rate (#4185).

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 4226-simple-opening-fee.md sha256=007f39765b4b875c889920ed27dea0961d53667a7bd1059c570c688269860c6d -->

## Vault VPFI figures leave out VPFI sent in outside the platform (#4271)

VPFI that reaches a vault outside a platform step (a plain transfer from a wallet) counts for nothing: it earns no fee discount and is not the owner's to withdraw until adopted. The fee decision already ignored it, but three places still showed it as the user's: the discount-tier read, the dashboard's vault VPFI figure, and the balance carried by the VPFI deposit and withdrawal events. A user could see a higher tier than any fee would apply.

Each of these now shows the smaller of the vault's own record and what the vault actually holds, through one shared rule. A plain transfer into a vault no longer changes the figure or the tier shown, and a vault holding less than its record shows the holding.

Closes #4271.

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 4271-shown-vpfi-is-the-tracked-figure.md sha256=ca98d8329770b49e5cdd1ee15af1b07f697b7521686e7dee2a5122f37db1fe4f -->

## Keeper rewards: bounded sizing and a per-call ceiling (PR #4409)

A keeper reward is now sized at a gas price that has a ceiling: the network's base fee plus a governed priority fee per gas, set for each network. On a network whose base fee is zero, that priority fee is the whole price. A governed ceiling also limits how much VPFI one reward pays. A reward above that ceiling is reduced to it.

The reward's paid event now states the gas price the reward was sized at, and whether the per-call ceiling reduced it. Both settings have defaults (2 gwei and 50 VPFI) and bounded setters that only the admin can call.

Closes #4350

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 4350-keeper-reward-sizing.md sha256=e891303a6481d25bb86b3168650dcd469164bf5e79de580aaff137cf693451f7 -->

## Secured vault — the clawback's and sweep's screen, and the full queue's most

The clawback now refuses a flagged owner and a flagged trigger by name, as it already refused a
flagged recovery address. While the screen cannot be read, it stays open for any wallet never
confirmed flagged, the same rule the payee follows. The sweep of a recovered account refuses a
flagged owner, recovery address or caller. It also refuses every sweep while a screen is set
and cannot be read. A network with no screen set refuses neither step. A clawback asked with no
recovery address in force now states when the waiting one comes into force, or zero when none
waits.

The clawback, the sweep, and the escape when it pays a recovery address read the owner wallet
on its own listing only. These steps pay an address that was fixed in advance and is screened
itself. An owner wallet that is itself listed is refused in all three. Every other screen of an
owner is unchanged. Closes #4379.

A payout asked while the account's queue is full now states the queue's most (16), at both
places the refusal is raised. Closes #4380.

> Caveat: the clawback's and sweep's pause refusal does not yet state its time; #4269 adds it.

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 4379-4380-vault-refusals.md sha256=7f6ff11e46ed4f0bfe39dffc116900335f06fef814e1bea1af748ca08e41584d -->

## Rate reference — a short pledged total stops new exposure until it is corrected

The platform keeps, for each collateral asset, the total pledged under live collateral liens, and the exposure limit reads it. Until now a release of collateral that took more than that total held reverted, which would have held a party's collateral for a fault in the record. Now no release or close-out is ever refused for the total: it stops at zero, an event names the asset, the total recorded and what the release took, and the asset is marked short (PRC-635). A second short release says so again without restarting the stop.

While an asset is short, the exposure limit reads it as at its limit (PRC-636). Every loan opening that would add collateral in that asset is refused by its own name, `PledgeRecordShort`, with the asset. A loan that adds nothing, such as a same-size refinance, gets the High concentration response (the lowered cap). Top-ups, cures, repayments and releases are never refused for it, and no open loan changes. Events mark the stop's start and end. The exposure and concentration readings carry a "short" flag with no room, and the accept, match and intent previews report the stop as a new refusal member appended to their lists. The app and alpha05 say in words that new loans against the asset are stopped until the record is corrected.

Only a correction ends the stop (PRC-637, PRC-638). Anyone may run a count of the live liens on an asset, in steps of loan ids, at any time, including during a pause. A lien change on a loan the count has already passed moves its running total in the same step, including a refinance that carries a lien across the cursor. Only a finished count sets the total, and a count made while the total is not short sets it to what it finds and starts no stop. Governance's own step is the fallback: it sums the live liens in one call and refuses any figure below them. Every correction that changes the total states the figure before and after.

To keep facets near the EIP-170 limit within it, the common path of a lien change stays inline: the total moves and one more storage read says whether a count is running. The rare steps (a change while a count runs, a release larger than the total) self-call one host on CollateralLienFacet, which raises the events.

The keeper's protocol upkeep pass gains a step 8, behind two flags that ship unset: PLEDGE_SHORT_ALERT_ENABLED sends an ops alert for each short asset and clears it once corrected, and PLEDGE_COUNT_ENABLED runs the count on a short asset, or carries on one anyone started, at most three sends a run.

Closes #4399.

> Caveat: governance's step sums every loan id in one call, so its gas grows with the number of loans ever opened; at a scale past one block the stepped count is the route.
> Caveat: the count reads every loan id once per asset (about three storage reads each); on a deployment with many loans it takes several runs.

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 4399-pledge-record-short.md sha256=7ab1c405acacc25123bb5be50f66921e317166695a5c4556e598faf6c839f974 -->

## Rate reference — a late fee leaves out every sequencer outage after the due date

A loan's late fee used to leave out only the latest sequencer outage and its recovery window. If the network went down twice after a due date, the borrower paid a late fee for the first outage, a time when they could not act. Now the fee starts at the due date moved later by the total time between the due date and the moment the fee is priced that falls inside any outage window: every outage the sequencer uptime feed's rounds show, and an episode in which the feed could not be read (each such episode counted for at most its cap). An outage that began before the due date counts only from the due date.

The total comes from the same sequencer outage clock the cross-check wait uses (PRC-115), through a new price guard read and a new loan clock read, `getSequencerOutageBetween(from, to)`, which the app and the keeper can use to show the same figure. The clock reads the feed's rounds back a bounded number. Wherever the history is not read back to the due date, the unread time counts as outage, so the fee can only be lower than the exact figure, never higher. That holds the same way whether the walk stopped at its bound or an earlier round could not be read (a round missing, or the first round of a feed phase), and whether the last round read was down or up. All of the unread time counts; the unreadable-state cap bounds only the feed's current unreadable episode, not history the walk did not reach.

An end of grace still moves only by the latest outage window. An earlier window has already ended, so a deadline inside it is past either way.

The shared loan clock helper now takes that total in place of the latest window, and the keeper reads it from `getSequencerOutageBetween` before it sizes a partial liquidation past the due date. Where the keeper cannot read it, the loan's late fee is unknown and the keeper skips the loan for that run rather than guess. The app's late-fee figures are upper bounds that leave out every outage (a funding margin, a refinance payoff that only over-covers, an "up to" line), so they stay true and are unchanged. The indexer states only the late fees the contracts' events report.

Closes #4404

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 4404-late-fee-every-outage.md sha256=92e5c487a70e4a5e6eb010aaf88627a267ef4dfc766852bbd7e6a5f7757544bb -->

## alpha05 — "Lend now": lend to waiting borrow requests by hand

A lender who wants to put money out today had two ways in: take one borrow request at a time on the Lend page, or set up Auto-lend and wait for it to fill. There was no view of every request already waiting, and no way to choose several. A new screen, "Lend now" (linked from Lend, at /lend/now), lists the waiting borrow requests for one lending asset, oldest first by the time each was posted on the chain, so the borrowers who have waited longest are seen first. It reads merged contract code only.

Each row states the facts and picks nothing: the amount, rate, term and collateral asked, the loan-to-value with its liquidation level and the new-loan cap where a price exists, the health factor, how long the request has waited, its interest schedule and the block it was read at. A request that repays another loan says so, and one whose collateral has no price says that the lender takes the collateral itself on a default. Filters narrow the list (collateral, highest loan-to-value, longest term, lowest rate, amount range), and one button fills them from the limits of one of the lender's own Auto-lend slots; they never choose for the lender.

For each request the lender picks where the money comes from: the wallet, or one of their running Auto-lend slots on that pair, which lends from the slot's lending balance under the slot's own limits. Every source the protocol's own preview refuses is shown with its reason and cannot be picked. The picks section adds up what leaves the wallet and the lending balance, refuses a set that is more than the wallet, the balance or a slot's free room holds, and counts the wallet prompts it will take.

Sending goes one pick at a time, each through its own reviewed flow: a wallet pick through the existing accept (Terms, the exact approval, a fresh check and the receipt), a slot pick through a new step that checks the fill again with a dry run as the signer just before sending and measures the loan from the transaction's logs. One refused pick does not stop the rest, and the lender can stop between picks. The end shows what happened to each pick, and offers to set up lending on each pair just used.

A slot pick's review states the request's own terms the loan takes on (how interest is owed, its schedule, part repayment and the rest), as a wallet accept does, the borrower's opening fee and what the borrower receives, and the collateral the slot's route locks at today's prices (the protocol's preview; the rest goes back to the borrower). Its last check before sending stops if the fee rules or those terms changed. Each slot's loan-to-value is worked out from the collateral that slot locks, and the lender's loan-to-value filter is checked against it. The lowest-rate filter is checked against the rate each slot would fill at, which the row shows beside the slot. A wallet whose only refusal is a step the lender can take in the review (a risk acknowledgement or a pair consent) stays pickable, and the row names that step. The end list shows each measured step with its result or its reason. A new-loan cap of zero is shown as a cap of zero. The end list keeps each pick's result after its flow closes, states one still with the wallet or sent without a receipt read as possibly running, lets the lender reopen it to follow it, and holds Done until it has an outcome.

The list comes from the index, read in pages; if more requests wait than it read it says the oldest may be missing, and if the index cannot answer it reads the newest requests from the chain and says so. Everything else on a row is read from the chain at one block.

Each way of funding a request, your wallet or one of your slots, is held to your own limits on what it would actually lend: the loan-to-value, the lowest rate and the amount range. A slot fill stops if the collateral it would lock has changed since you reviewed it.

Closes #4436.

> Caveat: there is no Anvil spec for the screen yet; its rules, reads and the slot fill are covered by unit tests.

A refinance request now says, before the lender signs, what the borrower's own wallet still has to pay toward the old loan and whether the borrower's payoff permission covers it: none attached, already used, expired, too small, or attached until a stated time. The figures are the protocol's own read of the payoff and the permission, or are marked as unread. This shows on the review of a slot fill and on the ordinary review for taking a refinance request from the wallet, which is where Lend now's wallet picks go.

Picks and a running batch are now tied to the wallet and network they were made on. An offer number only means something on its own network, so after a switch the picks are not shown, and a batch started elsewhere is held with a note to switch back rather than opened against the wrong network. It can be set aside once nothing in it may still run. Rates, loan-to-value figures and the platform fee on the Lend now screen now carry their percent sign.

Picks are also tied to the lending asset whose list they were made from, and the batch cannot start while any pick is missing from the list as read now, since its amount would be in no total or check. Setting a finished batch aside clears each pick's finished review, so picking the same request again later opens a new review rather than the earlier outcome.

A slot fill that would go through only on one of the lender's priority credits, because their fill capacity is used up, now says so on its review, is checked again before sending, and reports the credit spent and the number left once it lands. For a refinance request, the borrower's wallet part is shown as a range, since the opening fee may be lowered by a discount the borrower holds; the screen says the permission falls short only when it falls short across that whole range, and otherwise says the answer depends on the fee charged and is checked by the dry run.

The loan-to-value filter now keeps a request while any of its ways to be funded opens under the limit, since a slot can lock more collateral than the request asks and so open at a lower ratio; each way is still held to the limit on its own figure. Picks are checked again against the current filters and the current list before the batch can start: a pick whose request or chosen source no longer qualifies is named, blocks the start, and can be dropped in one tap.

A pick stopped and then cancelled or replaced in the wallet now shows, in the batch results, what its clean-up did (an approval put back, or why it could not be) and any earlier step that landed, before Done clears it.

_Committed 2026-12-14 13:31 UTC (ced780bee)._
<!-- assembled-fragment: 4436-lend-now.md sha256=06f2447bdf039f0a87002b7945dc0bd1f3556fb99f85de38d811915f87695115 -->

## alpha05 — contract ABIs written once, pages load with their route (PR #4485)

Every facet's exported ABI used to carry the platform's whole shared list of
errors and events, so the same 2,075 entries were copied into 162 files. A
facet's file now holds only its own functions, and the shared errors and
events are written once, in one shared list beside them. The package composes
each facet's ABI from its own entries and that list, so every app, worker and
script reads the same entries it did before, and a facet ABI still decodes a
revert another facet raises through a self-call. The combined Diamond ABI
holds the same set of entries as before, in a different order. Standalone
contracts and the Diamond proxy keep their whole ABI in their own file. On
disk the facet files go from about 10.4 MB to 2.4 MB.

The ABI export writes the split itself, and the pre-deploy gate checks it
both ways: each facet's functions against the compiled facet, every compiled
error and event against the shared list, and nothing in the shared list that
no compiled contract declares. The keeper bot's own export is unchanged.

Each facet's composed ABI is its own small module, so a bundler puts it with
the page that reads it. In alpha05 every page except Home now loads with its
route, and the reads that only decode a revert or an event use the shared
list instead of the whole Diamond ABI. Measured on a production build of
alpha05, the first screen goes from 1,954 kB to 1,432 kB gzip (1,133 kB to
949 kB brotli), and the contract ABIs on it from 370 kB to 187 kB gzip.

> Caveat: under brotli the ABIs on the first screen grow from 85 kB to 144 kB, because brotli had already squeezed out the copies and the ABIs now travel in three files. The total first screen still falls, by about 184 kB brotli.
> Caveat: the Diamond's whole ABI still loads on the first screen, because the passkey confirmation decodes each call before signing and is mounted in the shell. Moving it off the first screen is a change to that confirmation, left for its own review.

Advances #4443 (part 2, speed budgets with a check, follows on top of this).

_Committed 2026-12-14 00:50 UTC (38d075e50)._
<!-- assembled-fragment: 4443-abi-shared-once-and-lazy-pages.md sha256=ffdb13655c9ee41b08666b070a5ff0b1a292411a257ac5a014bf972ffbc85a93 -->

## alpha05 first screen loads half as much (#4443 part 3, PR #4499)

A first visit to alpha05 now downloads about 694 kB of compressed scripts
and styles before the first screen can act, down from about 1,437 kB. The
speed checks from part 2 found that the first screen took about 11.7 seconds
on the slow phone profile with nothing cached, nearly all of it spent
downloading.

Three things the first screen did not need now load when they are used. The
wallet picker and its libraries load when the reader presses Connect, and
the app starts fetching them at that press. The passkey confirmation loads
when a passkey step waits for an answer. The whole contract interface, about
82 kB compressed, loads only with the pages that read it (the governance and
console pages, and the passkey confirmation).

The build also stopped forcing two vendor groups onto the first screen. They
had pulled in code that only those on-demand parts use, including a second
copy of the chain library.

If the wallet picker cannot load, the Connect area says so and asks the
reader to check their connection and reload. If the passkey confirmation
cannot load, the step is declined and the reader is told why: the passkey
never signs what it has not shown.

The first-load budgets are lowered to the new figures. The contract
interface budget now also counts the interface data that travels inside
other first-screen files, which it missed before.

Advances #4443.

_Committed 2026-12-14 12:55 UTC (06bea53e6)._
<!-- assembled-fragment: 4443-alpha05-first-load-part3.md sha256=d988676eb38385e0630226a1493cbf83fc3420f2627d40bfcc64f7825a579256 -->

## alpha05 speed budgets (#4443 part 2, PR #4487)

The alpha05 app now has written speed budgets, and CI checks them on every
change. The budgets and their history live in one committed file,
`apps/alpha05/perf/budgets.json`.

Two checks read it. The first measures what a visitor's browser downloads
before the first screen can act, compressed two ways, and the part of that
which is contract interface data. Its budgets are set at the figures after
part 1 of this work, with the figures from before part 1 kept beside them as
a record.

The second is a new speed tier in the alpha05 end-to-end workflow. It runs a
production build of the app, served compressed, on a phone-sized device under
a slow processor and slow mobile network profile. For borrowing, setting up
Auto-lend, repaying, claiming and withdrawing, it counts wallet prompts
(signatures and transactions apart) and chain reads. It also times how long
a figure-bearing review takes to appear and how long the screen takes to show
the new state after the transaction's receipt. It times a cold first load
too.

A change that makes a figure exceed its budget fails, unless the same change
raises the budget and gives a reason in the file's history. A budget that
rises without a reason also fails, even when the figures fit. The figures
are measurements of a test chain on an emulated phone, not claims about any
user's device.

_Committed 2026-12-14 04:51 UTC (d2b2d67f5)._
<!-- assembled-fragment: 4443-speed-budgets.md sha256=ba16ac5571820008358bd07f71003ceba4e5e3652e87da81b824252d7cb3e9a2 -->

## alpha05 — what a borrowing costs in all, as one yearly figure

The borrower's reviews showed the interest rate and the loan initiation fee apart, and nothing joined them. On a short loan the fee can weigh more than the interest, and two figures side by side do not show that. Each borrower view now carries one more line, "All in, a year": about X% a year, simple, if repaid on the due date, made of the interest at the agreed rate for the agreed term plus the fee, over the amount the borrower receives (the amount less the fee, the money in hand), scaled from the term in days to a 365-day year. It is not compounded, and it is rounded up to one decimal place so it never reads lower than the cost.

The line names the parts it is made of, and a tap opens the sum in words, one step per figure. Under it, always shown, is what it leaves out: the late fee if repaid late, the paid notification fee where the borrower turned it on, network fees and any change in the collateral's value. It also says how an early repayment changes it: with interest by time it costs less; with the full term's interest a full early close does not, though a partial repayment, where the loan allows one, still lowers the future interest on what it repays.

It appears on the review of taking a lender's offer (with the fee the protocol's preview gives this wallet, after any discount), on the instant borrow review (one line per loan, each at its own source's rate), on a borrower's own request before it is posted, and on an offer's page when the connected wallet would be the borrower of a plain loan. A refinance request gets no line: its new principal pays the old lender, so the borrower receives none of it. The last three use today's list fee and say that a fee discount can only lower it. It never appears on a lender's view: a lender's figure is what the loan pays them, which the lender screens already state.

When the fee rule cannot be read the line says "not known now" with the reason, never a figure; the rate and the fee rows stay as they were. The figure is worked out only from the reads each review already makes, so the existing check that refuses a signature when the fee or the fee rule changed since it was read covers it too. It is not compared with anything outside the platform.

Closes #4444.

> Caveat: the signed-order review on the desk shows the fee caps the order signs, not received figures, and carries no all-in line yet.

_Committed 2026-12-14 06:56 UTC (e70cab8b4)._
<!-- assembled-fragment: 4444-alpha05-all-in-cost.md sha256=b0ef19491de30924175b7ddbd1fea5c33aaa5a8833f99ac699f016c26e0d8174 -->

## Rate reference — unread sequencer history counts as outage for at most seven days

A late fee leaves out every sequencer outage after the due date. Where the outage clock cannot read the sequencer feed's history back to the due date (its walk reached its bound, or an earlier round could not be read, such as the first round of a new feed phase), the time it could not read counted as outage, all of it. After a feed upgrade or a busy run of outages, that could turn weeks of ordinary up time into outage and leave a whole late period's fee out.

Now that unread time counts as outage for at most the unreadable-state cap (seven days by default), measured back from the oldest round the clock did read. Every outage the clock did read still counts in full, and the feed's current unreadable episode keeps its own cap as before. The cross-check wait reads the same clock, so its unread time is bounded the same way.

This is the interim bound. The platform's own outage record, which keeps the history across feed upgrades and feed changes, follows before the tag.

Advances #4455

_Committed 2026-12-14 03:22 UTC (7e612c1aa)._
<!-- assembled-fragment: 4455-unread-outage-history-cap.md sha256=095cf3838d752c5e23eae2666ef668f6834136d573f6191f7c3fa264cb8e5ac0 -->

## Confidence tier: how it is earned and how often it is checked (PR #4508)

The whitepaper's "Effective tier" paragraph described a retired model, in which every new asset started at a keeper-set tier and the keeper could promote it. It now states the current rule: a loan uses the lowest of the tier measured on chain, the asset's confidence tier and any hold the keeper has placed; the confidence tier is earned only from depth readings recorded on chain; the keeper can hold an asset lower but never raise it; and governance can only lower a tier. It also says how often the readings are taken: every hour on most networks, and on Ethereum at least every 3 hours once an asset has earned its steps (at most 4 hours apart while gas is very high), with the sale routes checked every minute in between. The tier-measurement paragraph later in the whitepaper now points to this one instead of repeating the old rule.

In the app, the liquidity tier line shown for a pasted token, and the two refusals a confidence step can meet (the top step already held, or a step governance has capped), now carry one line saying the confidence tier is earned from hourly on-chain depth readings (at least every 3 hours on Ethereum once earned, or every 4 while gas is very high) and that the keeper can hold it down but never raise it. The line is translated into every app language that carries the tier copy.

Advances #4507.

_Committed 2026-12-14 10:21 UTC (fd54019e4)._
<!-- assembled-fragment: 4507-confidence-tier-disclosure.md sha256=e415e5c906f20cb8b8b5fad106a38e97fabe2c6e62f896152d37b7f44c8ec378 -->

## Indexer, agent and app — the user guides move into one shared package (PR #4532)

The Basic and Advanced user guides, in all ten languages, now live in their own
package instead of inside the website. The site reads them from there exactly as
before, so `/help/basic` and `/help/advanced` show the same text at the same
addresses. The app's info icons (built by the app side of #4518) and the help
desk (#4466) will read the same files, so the three can never show different
guide text.

Each guide section can now carry two optional markers. One marks a short
summary, at most 280 characters, that opens the section: the site shows it set
apart as the section's first paragraph, and the app's info icon will show it
alone. The other names the canonical statements the section describes. No
section carries either yet; the full guide revisit (#4516) writes them.

The package's check replaces the site's anchor-parity script and adds to it.
It still requires every anchor and chapter in every language. It now also
refuses a summary over 280 characters, a misplaced marker, a translation whose
markers differ from English, a held statement, a statement the canonical record
does not list or has not approved, and a statement whose approval hash no
longer matches the one recorded when its section was last checked. A recheck
in progress may be recorded against an issue, and a pre-mainnet mode refuses
any recheck still open.

Advances #4518 (the site side; the app's headings, icons and sheet are the
app's part).

> Caveat: the Workers Builds watch paths for the site may need
> `packages/user-guide/**` added, so a guide-only change rebuilds the site.

_Committed 2026-12-14 22:50 UTC (528e3f45a)._
<!-- assembled-fragment: 4518-shared-user-guide-package.md sha256=90346748c8c77bec9c43ad9fefc5c96da7a700c2c366fb22630a2af50b037916 -->
