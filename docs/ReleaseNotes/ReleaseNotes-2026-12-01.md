# Release Notes — 2026-12-01

The second batch wave landed as one change (#4096), with forty-two notes below. The largest parts are borrowing (anyone may now pay toward a loan, a borrower can sell and repay before liquidation, and an early close is the borrower's own), the rate reference (cap and floor levels, an hourly keeper update, and working testnet settings), and a dated end for a loan left in the fallback state, with the keeper, indexer and alpha05 site following it. The internal match now pays the lender first, and a partial repayment or partial liquidation after the due date pays the late fee. Auto-lend keeps one lending balance per lender and asset. On the governance side, a mainnet now launches with the full 48-hour access wait, the timelock has two waits, the daily launch check reads a launch list and a network's wind-down state, and the main-network deploy can run without the platform token. The keeper also gained a decision record of why it did or did not act, plus notices for new Terms versions.

## Governance — a mainnet launches with the full 48-hour access wait

Closes #3266.

A wallet that raises its own asset access, or consents to an illiquid pair,
waits before the first deal that uses it, so a stolen key cannot open a risky
position at once. The deploy already set that wait to 48 hours on a mainnet,
and the launch check already refused a wait of zero. The setter allows a
mainnet wait as short as one hour, so a wait shortened before launch would
have passed the check.

The launch check now refuses a mainnet whose wait is under 48 hours, and
names the figure it read. The deploy and the check take the 48 hours from one
place. Governance can still shorten the wait after launch through its
delayed route, never below one hour. Test networks are unchanged.

The public threat model now lists this defence as in place.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3266-risk-access-wait-launch-floor.md sha256=5a29eda3991262a93a9dda0b6513d7a2c9e34d45a3319533c2874c54f19729c9 -->

## Thread — Cap and floor levels on the rate reference (PR #4096)

The rate reference now carries the cap and floor levels a floating-rate loan
will be bounded by (#3337 part 2, the levels step; design:
FloatingRateCapFloorLevelsDesign). Each level belongs to one asset, has a
permanent id and a fixed rate that never changes after it is added. The owner
adds or retires a level only through the reference's existing delayed-change
path, so every change is visible before it takes effect.

For each series the reference keeps two running totals per level: how far the
index has run above each cap, and how far below each floor. They are accrued
in every update before the new reading is stored, so a loan's clamped sum is
the index's sum less the excess over its cap plus the shortfall under its
floor, read once at any time with no per-loan work. The two Diamond-only
entries that open and close a floating loan also count the loans on each
level, so a level with open loans cannot be retired.

The derived reads (the unusual-market flag, the series status, the term
average, a linked rate and the warning band) moved to a stateless companion
contract, RateReferenceReads, which the reference creates in its constructor.
That keeps the reference under the EIP-170 size limit with room for the
levels; the deploy-sanity suite now measures both contracts.

Nothing opens a floating loan yet: the loan side is the next part of #3337.
Advances #3337 (part 2).

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3337-floating-rate-levels.md sha256=eeeae852e98d6b41cbedb68cc66739c2438abc2727e752cfdeb31d5a0157e75f -->

## Keeper — the rate reference's hourly update pass (#3337)

The rate reference keeps one or more series of a market lending rate for each asset. Nothing in the protocol writes a series by itself: someone has to call the permissionless update for each asset. Until now nothing did. A series therefore went stale three intervals after it opened (three hours at the default hourly interval). From then on every read reported the reference unavailable, so every market-linked rate limit was refused and no band was offered.

The keeper now has a pass for this, `rateReferenceUpdate`, which runs every minute on every chain with a Diamond (a run with nothing due only reads). It finds the reference in force through the Diamond's own pointer, not through the deployment record, which can lag it. It then reads every series at the head block. For each asset with a pending or live series it reads which series an update would actually write, and each one's spacing and interval. An asset is due when one of those series is past its minimum spacing and would pass its interval before the next run. So an hourly series is written once an hour, within a minute of its interval.

Each due asset gets its own simulated update call, at most ten a run, in an order that rotates. The pass checks each landed call's events and states what the quorum decided for every series it wrote. Where the update was held, it says why: a muted source, too few readings, or no agreement. That puts disagreeing sources in front of an operator without anyone opening the contract. The run line also names any newest series that was already stale when read, whose rate links stay refused until this run lands, and any series another caller wrote first.

The caller chooses nothing but the moment. The reference forms the value from its own sources and bounds it by the series' own step limit and ceiling. The call moves no value, and the keeper pays only gas. The permissionless-steps ledger now shows the update as keeper-backed instead of a recorded gap.

The pass ships disarmed behind `RATE_REFERENCE_UPDATE_ENABLED` as well as `KEEPER_ENABLED`, like every new pass. Arming it is the owner's call. Until it is armed, testnet series configured by the batch still go stale three hours after they open.

> Caveat: a Diamond whose registry pointer is unset, or that predates the rate reference, is skipped with that reason, and nothing is written for it.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3337-keeper-rate-reference-update.md sha256=873767c9eb1130ad48959e0b868f36a7ebc501af05f5373c47316e9c2dac3fd9 -->

## Thread — Testnets get a working rate reference

The rate reference that market-linked rates and floating loans read is
deployed with every Diamond, but it starts with no series, and an asset with
no series refuses every rate link as "reference unavailable". Testnets are
meant to run every feature, so the testnet configure step now sets one up.

A new configuration step, run by the testnet deploy's configure phase,
deploys four test rate sources on each testnet, sets each liquid test lending
asset's rate on them with a small spread between sources, opens one series
per asset at the design's default settings (hourly updates, a half-point step
limit per hour, a three-point agreement tolerance, the protocol's maximum rate
as ceiling) and adds the standard cap and floor levels: caps two, five and ten
points above the asset's base rate, floors two points below it (never under
half a percent) and at half a percent. It does nothing a second time.

The base rates are 5% for the test dollar coin, 2.5% for test ether and 8% for
the volatile test token. The volatile token's level list is marked test-only:
the rule gives level lists to top-tier assets only, and the token carries one
here only so levels on a volatile asset get exercised.
The design takes a level list's base from the 30-day average of the
reference; a fresh testnet has no history, so the base is the figure the test
sources are set to. The test sources refuse to deploy on any mainnet, and so
does the step.

> Caveat: a series stays usable only while someone runs the reference's
> hourly update. The keeper's update pass ships disarmed, so until it is armed
> on a testnet a series goes stale three hours after it opens and the links
> refuse again.

On testnets the test rate sources stay with the admin wallet through the
governance handover, so the test admin can keep moving their rates. This is
the handover's one listed exception, recognised by chain id and by the test
source's exact code, and both the handover and its check name each source it
leaves behind. A source can do nothing but set its own test rate, and every
change is a public event. Everything governance owns still moves to the
Timelock: the rate reference itself, so its source bindings, unmutes, step
limit and series changes. The exception never applies on a mainnet, where a
test source cannot be deployed at all.

Advances #3337.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3337-testnet-rate-reference-config.md sha256=64d1ccbfd57b62fdf3f70b93c99dc383030f0c7bc4a81b9829e6da38d29c0b66 -->

## Thread — the platform's own record of terms and protection steps in the inbox (#3719)

A user who opens a loan, posts an offer or sets a lending slot through another website sees only what that website shows. The in-app notification centre now carries the platform's own record of each such step, built from the chain event alone, so the true terms reach the user whichever front end was used. A loan opening adds its terms to the existing "your loan is now active" row for both parties: both assets by name, the amounts, the rate (and whether a rate link set it), the term and due date, the integrator named, and a plain line for each warning the step accepted. An offer created or edited and a lending slot's rate terms each get a row of their own, to the creator or owner.

Each step that lowers a user's protection gets a row too: an illiquid pair consent given, asset access raised, NFT protection or protected mode switched off, keeper access switched on, a keeper given more actions or enabled on one loan or offer, and an approval over a position token to anyone but the platform itself. These rows end with "Not you? Review your account in Settings now."

A change to who controls a protected account (its owner, a signer, the recovery nominee or the recovery address added, replaced or removed) gets its own row, naming the role and both addresses, with the same "not you?" line. That record is emitted by the account's own vault, not by the main contract, so the indexer reads it from every contract on the network and keeps a log only when the vault the platform records for that account emitted it; anyone can emit a look-alike from a contract of their own. Each range reads at most 25 vaults to check this. A range that hits that limit, or a network whose node refuses such a read, is stated on the indexer's ingest health page, and on such a network the inbox has no role-change rows. These rows are not in the indexer's event archive, so a failed inbox write loses that range's role-change rows rather than replaying them.

Every figure is the event's own. Where an event does not carry a fact, the row says so rather than filling it in from other records: an offer edit names neither the assets nor the term, so its amounts are not shown. An NFT rental is shown as what it is: the rented NFT by its token id and, for a multi-copy NFT, its quantity, then the daily fee in the token it is paid in. An offer's event does not name that token, so a rental offer's fee is said to be not stated rather than shown as a bare figure. An NFT taken as collateral is shown by its id and quantity, never as an amount. An amount whose token details the app has not read (still loading, or the read failed) is not shown, and the row says why, rather than showing a figure in the token's smallest units. The warnings a step accepted are read by the #3719 table: an illiquid or unusual pair consent, a fixed rate far above or far below the term average, and collateral at or above the concentration caution level. A set flag this build does not know is shown as such, never dropped.

When the inbox holds a protection step, or a loan or offer whose own amount the platform values at 100 numeraire units or more, and this device shows no linked alert channel, the panel asks once to link one, with a link to Settings and a "Not now" that hides it for that wallet. An amount the platform cannot value (an NFT, or an asset with no price) counts as above that figure, since an unknown value must not hide the ask. The ask never blocks anything. "No linked channel" is this device's own record, because the alerts service has no read-back of a link, and the wording says so.

The rows are free and informational, so they ship on. Sending the same record through a linked channel (Telegram or push) is a separate alert pass in the agent and keeper, which ships disarmed.

Advances #3719.

> Caveat: the e2e stub derives only the keeper-access event from the local chain; the loan, offer and slot rows are pinned by unit tests.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3719-terms-alert-inbox.md sha256=b5cb36425468a9beb58dcb425737f608a01916d7a0e0ddd7914a95087326d0a4 -->

## #3734 — the keeper tells committed wallets about a new Terms version (PR #4096)

When a new version of the Terms of use is announced, a wallet that has not
accepted it will find, on the date it comes into force, that its open offers
and its Auto-lend stop filling and that a loan set to extend or roll no
longer starts a new term. Until now nothing told it so ahead of time.

A new keeper pass, the Terms announcement alert, looks at each network every
hour (and again the next minute while wallets are still waiting) while an
announcement is in its notice period. The networks share each run's time in
fair parts and take turns going first, so a slow network cannot hold the
others back for an hour. It looks at the wallets subscribed to
alerts on each network, and tells those that hold something the change
affects (an open offer, on the book or signed off it, an active Auto-lend
slot, standing instructions on a borrowing it owns, the exit instruction
among them, or a loan whose position it holds that is set to extend or
to refinance at its due date on its side, extension limits still waiting
out a protected account's delay included) and have not yet accepted a version that will count. The
message names the version, the date it comes into force (UTC), what stops
until the wallet accepts, and what does not, each only for what the wallet
holds: a loan set to extend or roll runs to its agreed end, and a standing instruction keeps running as set,
though setting or changing one waits until the wallet accepts and switching
one off is always open. Accepting is the wallet's own
small transaction; the keeper accepts nothing for anyone and writes nothing
on-chain.

Every source of a wallet's commitments is read in full. A wallet whose
commitments could not all be read is named in the run's report and read again
on a later run; it is never taken to have none.

Each wallet is told once per announcement. An announcement is its version
and its date, so a version withdrawn and announced again with a new date is
told again. A delivery that may succeed later
is tried again on the next run. A run looks at no more than 60 wallets, and
a daily limit per network (500 delivered alerts by default) bounds the whole
pass; a run that reaches it says how many wallets wait for the next day. The
pass ships switched off, behind its own switch.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3734-keeper-terms-announcement-alert.md sha256=6ead6949d0c9b0c5056d734735a0d37e976facbe6d0791b4443eb3fb182cf83e -->

## The keeper names a Terms refusal and passes over that wallet for the run (#3734)

A wallet that is not current on the Terms takes on no new position: its offers
and its Auto-lend stop filling, and an extension does not start a new term. The
keeper's fill passes now say so instead of treating the refusal as an ordinary
mismatch.

When an offer match or an Auto-lend fill is refused because a party has not
accepted the Terms, the keeper asks the contract which side it is and passes
over every other pair of that wallet for the rest of the run, without spending
a preview on each. One line per run names the wallets and the version each
needs. A backstop fill or an auto-extension that the rule refuses is named the
same way, with the wallet and the version.

The keeper records nothing and accepts nothing for anyone: only the wallet's
own transaction makes it current again.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3734-keeper-terms-refusals.md sha256=40803f0ba29a176ce5e7a5d8782cb2c91ce010142669e2362f367daff9420462 -->

## Thread — Terms standing in the offer book and a wallet read (#3734)

The contracts are gaining the Terms of Service rule: a wallet that takes on a new position must have accepted, by its own transaction, a version that is in force on that network, numbered from the network's minimum version to its latest. This change gives the indexer the matching record and the book's marks, ahead of the contract events (design: TermsAcceptanceEnforcementDesign.md, sections 3, 5, 7 and 8).

Two new tables hold each network's Terms changes (publications, announcements with the time they come into force, withdrawals, comings into force) and each wallet's own acceptances with the version, fingerprint, time and transaction. Both are rebuilt from the chain and reset with a new Diamond; there is no other store of acceptances. The versions in force, the minimum and the latest are worked out from the change log when read, so an announced change counts from its time even before any later event is seen, and a withdrawn version never counts.

Every open offer in the offer lists, and every order in the signed book, now carries its maker's standing. A lending, borrowing or rental offer, an offer to buy a loan, an offset offer, and every signed order is marked not fillable now, with the reason, while its maker is not current. A lender's sale listing of its own loan is never marked by the lister's standing. Signed orders are still stored whatever the maker's standing; they read as fillable once the maker's acceptance is indexed. While no version is in force nobody is marked.

A new read, `/terms/{address}?chainId=`, answers one wallet's acceptances on one network, the network's record, and whether the wallet is current now, including the date an announced change would stop it counting. When the record cannot be read it answers 503 with the standing stated as unknown, which the apps treat as not current.

The scan stores the LegalFacet events (TermsAccepted, TosPublished, TosAnnounced, TosAnnouncementWithdrawn, TosVersionInForce) as they are read.

> Caveat: the indexer decodes those events only when the Diamond ABI it is built with declares all five. A build whose ABI predates them reports every standing as unknown rather than "no Terms in force", so nothing is shown as fillable on a guess. Diamonds deployed before these events (which announced versions with the retired CurrentTosUpdated event) are not read.

Advances #3734.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3734-terms-standing-index.md sha256=8d943593f8bbe26ae7f0892f47e1b72c8039d1fc33fc1dee0f50fa629adcdd29 -->

## Thread — Public rate curve: history and public read (indexer)

The indexer now publishes a rate curve for each lending asset at 7, 30, 90, 180 and 365 days, through two public reads: the current curve and one point's daily history. Each answer carries two halves side by side and labelled apart: the outside-source term average the rate reference reports, and a figure built from the platform's own loans. The two are never blended into one number, and every answer says the figures are observed averages, not advice, a forecast or an offer.

The platform's own figure follows the standing rule in TermAverageAndLinkGuardsDesign.md §8, with the settings the design thread gave: only loans closed by repayment, each weighted by the interest actually paid on it (read from the settlement and interest-booking events the indexer already records), unconfirmed terms and loans under three days old left out, loans whose opening rate a rate link set left out (read from the opening event, and a loan whose opening event the index does not hold is left out too, since that is not known), one wallet capped at a fifth of the weight on each side, at least five distinct lenders and five distinct borrowers per point, and a quartile band rather than a mean. Because the lender cap and the borrower cap share one set of weights, a point can have five wallets on each side and still have no weights that keep every wallet within a fifth on both sides at once; such a point is withheld and says so, rather than published as if it met the cap. It also applies the counting rule every public figure follows: a loan whose opening named the same address as lender and borrower, or whose opening parties the index cannot establish, is left out and counted on its own line at each point, and a later sale or handover moves a loan neither in nor out. The rule cannot see two addresses that belong to one person, and each answer says so. Each point covers a stated range of loan durations and looks back over the larger of 90 days and twice its term. Every setting is stated in each answer, so the page's "how this is computed" note reads them rather than restating them.

An hourly pass writes one row per asset, point and day into a new history table, recomputing today and yesterday and filling up to seven missing earlier days each run, so the history rebuilds itself after a restore or a fresh deploy. The reads only read stored rows, are cached for five minutes, and sit behind a new per-caller request limit that refuses when it cannot count.

The outside-source half reports "not published" on every deployment for now: the rate reference's term-average view (#3713 with #3337 part 1) is not built yet. When it is, the pass reads it into the same columns and the answer's shape does not change.

The shape of both answers is now defined once, in the shared library, together with the one reader every app uses to check an answer before showing it. The indexer builds its answers against that shape and its tests run its real answers through that reader, so a renamed or added field fails there instead of making the rates page refuse every answer. A point withheld now must name one of the rule's stated reasons, and a point never computed states that nothing was counted rather than a zero left out.

> Caveat: interest paid through a refinance payoff, a swap-to-repay or a partial repayment is not yet counted toward a loan's weight, because those routes report no interest figure the indexer can read; such loans weigh less than they should or drop out. The answer names these routes.
> Caveat: all settings are provisional and await real readings.

Advances #3751.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3751-public-rate-curve-indexer.md sha256=4b82df783c448835c1826f6ab018e75eb6aefd13032c82ef9480a3fe43fa0d92 -->

## Thread — Sell and repay before liquidation (PR #4096)

A borrower can now leave a fourth standing instruction on a loan: when the health factor falls below a level they choose, sell enough of the loan's own collateral to repay, at no worse than a price tolerance they choose. It needs no money set aside, and it costs the borrower the tolerance instead of a liquidation's keeper bonus and handling fee. It comes in two forms: close the loan (sell the least that repays the whole debt), or, where the loan allows partial repayment, reduce it (sell the least that restores the holder's target, and at least the loan's opening loan-to-value limit). Design: `docs/DesignsAndPlans/ExitBeforeLiquidationDesign.md`.

There is no second settlement path. The two manual "repay with collateral" routes each gain one more authority, the holder's live instruction, reachable only from the new executors, and take the holder's tolerance in place of their cap. Sizing, settlement and events are theirs, so the lender is paid exactly as a manual repayment pays, and what the borrower side is left with is held for the borrower position and collected into the holder's vault.

Anyone may run it, and the caller chooses only the swap routes and receives nothing. Unless the holder switches it off, a run waits for a calm market, measured against the last two hourly price checkpoints with the forced-sale floor's bound; with the switch on, the reading is still taken and stated with the run. On a protected account every change that could sell more or at a worse price waits the account's delay. A preview states whether a run is due, why it would be skipped, how much it would sell and the least a route must deliver.

The new facet is its own (about 20 KB, where the standing-instruction facet has about 5 KB of room), and the skip reasons every standing instruction reports now live in one list in the shared library. It must be refreshed together with both swap-to-repay facets and the standing-instruction facet. Advances #3752.

> Caveat: the keeper step that runs it is not built yet; until it is, a run needs someone to call it. The hourly price checkpoint pass must be armed on a network for the calm wait to be satisfiable there.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3752-exit-before-liquidation.md sha256=7c86f2464dee5596d806f79126b90e32da6eea5de5f66152a3ff4fec663eb24b -->

## Keeper — the exit-runner pass (#3752)

A borrower can leave an exit instruction on a loan. When the health factor falls below the borrower's level, the instruction sells the least collateral that repays the whole debt and closes the loan, or the least that brings the health factor back to the borrower's target and keeps the loan open. Anyone may run it. Until now nobody did, so an instruction did nothing and the loan drifted on to the liquidation the borrower set it to avoid.

The keeper now has a pass for this, `exitRunner`, which runs every minute on every chain with a Diamond, because the instruction has to act before a liquidation does. For each active loan it asks the contract's own preview whether the run is due. A loan the contract would skip right now is counted under its reason and not sent: the platform-wide pause, a price or health factor that cannot be read, a locked or replaced account, a market that is not calm, a collateral top-up that has to act first, and the rest. A pause of the loan's own lending or collateral asset is not one of those reasons. The exit opens nothing, so it runs under an asset pause the way a borrower's own repayment from collateral does.

For a due loan the pass reads the preview and the instruction's form again at one fresh block. It quotes a swap route for exactly the collateral the preview names, at the borrower's own tolerance, simulates the call and only then sends it: the close for a close instruction, the reduction for a reduce instruction. It makes one attempt per chain per run, on the due loan with the lowest health factor first, the one closest to liquidation; loans with equal health factors take turns. Each run line states how many loans carry an instruction, how many are due, every skip by name and loan, and what happened to the attempt.

The caller chooses only the swap route. The amount, the price floor and where the money goes are fixed by the loan and the borrower's settings, and the keeper receives nothing and pays only gas. The permissionless-steps ledger now shows both executors as keeper-backed instead of a recorded gap.

The pass ships disarmed behind `EXIT_RUNNER_ENABLED` as well as `KEEPER_ENABLED`, like every new pass. Arming it is the owner's call.

> Caveat: a run can still revert at inclusion if interest or the price moves between the simulation and the block. The keeper then pays the gas, and the next run quotes the loan again.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3752-keeper-exit-runner.md sha256=a82120d740be0bdcd5bc48847394595d90fa56c7092bd4d60f8801cd633745a4 -->

## Anyone may pay toward a loan, and the interest can be paid at any time (#3779) (PR #4096)

A part repayment of an ERC-20 loan is now open to the same people as a full repayment: anyone who is not on the lender's side. A relative, an employer or a friend can pay toward a loan as well as close it. The collateral, the position and anything the loan releases stay with the borrower position, and the payment's record now names who paid.

A new payment pays the interest accrued so far, at any time inside the repayment window, on any ERC-20 loan. It needs no agreement to part repayment, because it retires no principal. The payer names the most they will pay and the platform takes that or the interest owed at that moment, whichever is less, so nothing is ever taken in advance. A payment of less than the whole interest so far must be at least the asset's smallest part payment. It is booked by the same rule the periodic sale and the payment reserve use, counts once against everything the loan later charges, and counts toward the current interest period, which then closes with no sale of collateral when it is covered.

Payers who are not the borrower position's holder are now screened against the sanctions list on all three wallet payments, the full repayment included. The holder is never refused, so a lender can always be made whole; an outsider owes the lender nothing. This tightens the full repayment on purpose for a flagged outsider.

What an interest period owes is now read from the loan's own record instead of a per-period counter: the interest accrued since the loan's interest clock last restarted, up to the period's end, less the interest already settled. The counter it replaces was priced on the whole period at the principal outstanding at the moment of reading, so a part repayment in the middle of a period could make the period read short by interest the repayment had just paid, or cover it with interest it had not. A payment covering more than one period now closes each, and a part day paid past a boundary counts toward the next one. A pause does not stop the interest; it moves the period's end later, and the period owes for its real length.

Every step that restarts a loan's interest clock now does it through one rule, which charges what accrued less what was already settled and carries anything paid ahead into the new stretch. Two steps had their own versions and are corrected: an in-place extension charged interest already settled by a forced sale or the payment reserve a second time and then left that credit standing against the new term, and an obligation handover cleared interest paid ahead instead of carrying it. A new pre-deploy check refuses any other way of restarting the clock.

The full repayment's record now also states the loan's due date, the moment a late fee starts, so an on-time repayment can be told from a late one directly (#3778).

Design: `RepaymentByOthersDesign.md` (card #3779).

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3779-wallet-repayments-by-others.md sha256=3ecd4a0d945b3956d092f4cd6157d16ca07a9800553d05dcdb30a2daae0c726a -->

## Thread — A contract wallet can adopt an untracked asset

Adopting an asset that reached a vault outside the protocol needs the
owner's signed acknowledgement of the warning text. That check used to
recover a plain key from the signature and compare it with the caller, so
a contract wallet (a multisig, or the group and team accounts of #3770)
could never adopt anything sent to its vault by plain transfer.

The adoption now checks the signature the same way every other signed step
on the platform does: a key's signature is recovered as before, and a
contract wallet answers through the standard contract-signature check
(ERC-1271). What is signed is unchanged: the same acknowledgement, the same
per-account nonce and the same deadline, so a used signature still cannot
be replayed. A malformed signature is now refused with the adoption's own
"signature invalid" error rather than a low-level recovery error.

Closes #3780.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3780-contract-wallet-adoption.md sha256=11dcaff4a02a88ac76e7a91a89502faecb2262223fb98c9c3cd9d734f2e54e1a -->

## Thread — An early close is the borrower's own (PR #4096)

A keeper the borrower had approved could start an early close on the borrower's behalf: a direct close, a handover to another borrower, or an offset with a new offer. The handover and the offset choose terms the borrower is then bound to, so a leaked or misused keeper key could close a loan on terms the borrower never picked. All three now take only the borrower position's holder (or, for a protected account whose old wallet was replaced, its controller). Someone else who wants to pay a loan off uses the ordinary repayment, which now takes any payer.

The external "complete an offset" entry is gone too. Accepting an offset offer has completed the offset in the same transaction for some time, and the accept reverts whole if the completion fails, so the entry had no work left. The internal completion the accept calls is unchanged, and a direct call to it from anyone but the platform itself is refused.

The two keeper action flags these entries read (start an early close, complete an offset) now grant nothing. They can still be approved until the approval setter learns to refuse them, which is a later step of the same review.

This is the first build item of the keeper approvals review (KeeperApprovalsReviewDesign.md, sections 4, 6 and 7). It advances #3790.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3790-early-close-holder-only.md sha256=44cdfc1184a6a62875f36a18c77b2e8019c9a5610ebb3b4e9844dda594fdd635 -->

## Indexer, agent and app — the downstream half of Borrowing A (#3808)

Borrowing A moves a borrower's reserves, limits and standing instructions from the single loan to the borrowing, a group of one owner's loans that share them. The connected app now follows that model. A reserve deposit from a loan page names the loan, which funds the borrowing the loan is in or opens one for it. The borrower's automatic-extension limits are saved through the borrowing-first setter. Because those limits belong to the borrowing, saving or turning them off from one loan's page changes every loan in it. When the borrowing holds more than one loan, the card names the borrowing and lists its loans before a save, the review says the consent covers all of them, and turning them off first asks, naming every loan it stops renewing. Until the app has read which loans the limits reach, it offers neither step. With a single loan the wording stays the loan's. A withdrawal names the borrowing and the kind of reserve.

The loan page's reserve panel now states two different figures. One is the borrower's whole reserve for the borrowing. The other is what this loan's next extension may draw from it now. That second figure can be lower: payments the standing instructions owe now are kept back first, and only the borrowing's earliest-due loan draws on it for an extension. When other loans share the reserve, the panel says so. Before this change one figure stood for both, which the contract no longer supports.

The Claims page lists reserves by borrowing and kind, with the loans in each. That includes a collateral reserve, which the old per-loan list never showed. A reserve with no loan left in its borrowing is listed as one nothing will draw. The app no longer refuses a reserve deposit under a per-asset pause, matching #3887.

On a protected account whose borrowing carries an exit instruction, adding a loan to the borrowing waits the account's delay. That queued change now gets an inbox row like other delayed changes on a protected account. It names the loan and the borrowing, lists what the borrowing's settings will switch on for the loan (read live from the chain), says when the change can take effect and who scheduled it, and offers Cancel while the chain still shows it waiting. The same row updates when the loan joins, when the change is cancelled, or when a later change replaces it, including the loan being added at once to a different borrowing, which ends the waiting change on chain without a separate cancellation record. A lock or replacement of the protected vault cancels every gather still waiting, and the row says so. When an account already holds the most waiting changes of one kind, the app explains the refusal. Activity shows a waiting exit-instruction change cancelled by a lock, and one recorded as in force once due. An immediate addition is recorded in Activity only. Wherever the app first explains a borrowing, it now says what one is: your loans on one pair, managed as one.

The indexer allowlists the other borrowing membership events with reasons, since it does not model borrowings yet. The shared activity rules file the borrowing events under the wallets they name. The Activity page labels them in all ten locales.

Advances #3808. Follow-up: an indexer table for borrowings and their loans (BorrowingDesign §236), tracked in #4027.

> Caveat: the live auto-extend drive is updated but cannot run until a testnet carries Borrowing A.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3808-borrowing-reserve-downstream.md sha256=6fa5793b6d391d553b2d334b179b2e859a5d62a7f83d664fbd418d00be996e1b -->

## Keeper — protected-account owners are told when a loan is queued to join a borrowing

On a protected account, adding a loan to one of the account's borrowings is a delayed change: it is queued first and can complete only after the account's delay. Once it joins, that borrowing's exit instruction can sell the loan's collateral, so it is a change the owner needs to hear about while there is still time to cancel it, the same as a queued payout or a proposed replacement of the primary wallet.

The keeper's owner alerts now carry it. When the shared event ledger records a queued gather, the keeper reads the borrowing's owner (the event itself names only the borrowing and the loan), and tells whoever manages that account, on Telegram through the agent and on Push when subscribed: which loan, which borrowing, which wallet queued it, and the earliest time it can join, in UTC. The message says to cancel it in the app before then if it was not asked for, and says that locking the vault also cancels it. The wording is in all ten app languages.

The lock now settles a borrowing's waiting changes in the locking transaction: every waiting gather and every waiting exit-instruction change is cancelled, including an exit change whose wait has ended but which has not been applied. On a protected account even a first exit instruction waits the delay, so a lock after that wait but before anything wrote it cancels it too; the lock alerts tell the owner to set such changes again after unlocking. The lock alerts (the keeper's answer to a LOCK from Telegram, and the notice that the vault was locked) now say so, beside the queued payouts and position transfers they already named.

If the borrowing's owner cannot be read, the alert waits and is sent on a later run rather than skipped; the events behind it wait too. Rows older than an hour are passed over without the read, like every other owner alert. Nothing is sent on chain, and the alert rides the existing `PROTECTED_ALERTS_ENABLED` arming, which ships unset.

Advances #3808 and #3088.

> Caveat: the other delayed changes of a protected account (setting changes, signer and allowlist additions, loosening an exit instruction) are still not alerted; only the lock, a queued payout, a proposed replacement and now a queued gather are.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3808-keeper-gather-alert.md sha256=b8f2bfae5baffbf22e30866c7140cc58b6f0608b11fad088b2aa289c849b6c32 -->

## Auto-lend — one lending balance per lender and lending asset (PR #4096)

A lender's Auto-lend slots no longer each hold their own capital. A lender now
has one lending balance per lending asset: an amount in the lender's own vault,
under one lien, that only that lender's slots on that asset may lend. A slot
holds terms only (rate, term, loan-to-value, exposure limit, smallest fill,
lend-until time). Money added once serves every slot, so a lender with a term
slot and a second slot on the same asset no longer has to split funds between
them, and switching a slot off leaves nothing stranded in it. The first fill is
served; a lender who wants an amount kept for one slot sets the others' exposure
limits so they cannot reach it. Nothing is held together across lenders.

Adding to the balance takes free balance already in the lender's vault first,
then one transfer from the wallet for the rest, and needs no slot to exist.
Withdrawing is open at all times, whatever the state of the slots or the
switches, on the same callers, recovered-account rule and protected delay as
before. A fill draws from the balance and may take no more than the balance or
the slot's unused exposure. The roll of a repaid loan, the re-commit of a held
payment, the backstop seed and the takeover's incoming slot all use the same
balance. A lender may have at most 16 active slots on one lending asset
(governed, 8 to 32) and those slots may close on at most 4 different days
(governed, 2 to 4), so every walk over them is bounded. Each closing day adds
cost to every repayment, slot fill and liquidation of that lender's slot loans,
paid by whoever sends that transaction, which is why the day limit stops at 4.

The keeper feed now lists funded balances instead of slots: a balance is listed
while its owner has an active slot on the asset and the balance covers the
smallest fill of at least one of them, and the reader returns each owner's slots
with what each could fill now. Within one run the keeper draws each fill it
sends from the owner's balance, so a second slot of the same owner is planned
against what the first left, never against the whole balance. The common ledger states, per lending asset, Set
aside (every balance, counted once), Available (per lender, the lesser of the
balance and the open room of its active slots, zero below the smallest fill,
leaving at the end of a slot's closing day with no transaction) and Lent, which
is unchanged. Declared is retired, and the per-pair view keeps Lent only, since
one balance serves several pairs and per-pair availability would count it more
than once. New events state each balance change and each lender's share of the
ledger.

An instant borrow now opens at most as many loans as fit within 80% of the
network's per-transaction gas limit, worked out from the measured cost of a
borrow and of each fill: 2 on Ethereum, Base, OP and any network not named
(EIP-7825), 5 on Arbitrum and Polygon (32M). Governance may set a lower bound,
never a higher one, and a view states the limit, the network limit it assumes
and the two costs it is worked out from. A request may still name more sources,
since a source that refuses is skipped. The app sizes its source list from the
same bound.

The "lend again what comes back" setting from the keeper-approvals design does
not exist yet; until it does, a roll returns money to the balance as before.
Closes #3811. Design: LendingBalanceDesign §3.

> Caveat: storage changed in place of the per-slot capital; reaches a chain by fresh deploy only.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3811-one-lending-balance.md sha256=57792385857e4657ecf1cc37d4510243ea52fc2717149ad9916923db666531d4 -->

## Thread — Internal match pays the lender first (PR #4096)

An internal match now settles each loan in the same order as every other
close-out: the matched loan's unpaid interest is cleared first, then any
late fee, then principal. The interest is booked through the same
interest booking a repayment uses, so the treasury takes its ordinary
share of it and nothing more. A partial match restarts the loan's
interest clock, which replaces the interim scaling of settled interest
from #3810.

The matcher's fee is no longer taken out of the lender's proceeds. It is
paid on top, out of the collateral that pays each side, so the lender
ranks first and receives the whole of what the match clears. Each leg of
a match is sized against the whole value of the paying collateral, and
the fee takes only what that collateral has left after the leg. Where
the collateral covers the debt but not the debt plus the fee, or the loan
is under water, the fee shrinks, to nothing if need be, before the lender
loses anything, and the match's event states the fee actually taken.

A loan whose collateral the match uses up, without clearing everything it
owed, now closes in that match instead of being left open with nothing
behind it. This holds for an active loan and for a loan already waiting
on a failed forced sale. The lender's claim is everything the matches
paid plus any collateral left, and the record of what matching cleared
states the principal left unpaid. For a loan waiting on a failed sale,
the treasury's share of that episode is forfeited, any top-up the
borrower added goes back to the borrower's claim, and a new event,
FallbackShortfallAtInternalMatch, states the lender's due left unpaid
and the principal left unpaid as two separate figures.

Inside a leg that pays a loan waiting on a failed sale, the order is
interest, then principal, then the lender's fallback bonus last. A
lender paid every unit of principal and interest but not the bonus
therefore shows no principal left unpaid, and a partial match followed
by a cure has paid no bonus.

When a partial match leaves a loan waiting on a failed sale open, the
shares of the collateral left are recomputed from what is still owed.
The lender's share follows the due still unpaid, and the treasury's
share falls with the lower of the collateral left and the debt left.
The borrower's share takes the rest.

The record of what matching cleared gains two figures, the matcher's fee
and the principal left unpaid, and the app's claim note now states them
instead of describing the fee as part of the lender's proceeds.

Closes #3819

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3819-internal-match-lender-first.md sha256=67de889ef3b03991042c3ee160733ce634f31c86e857015f5dbf070ee5d1b044 -->

## Thread — indexer read: open loans of a pair due on one date (#3822)

The indexer has a new read, `GET /loans/due-on`, for the app's optional "Due on a shared date" choice. For one pair and one UTC date it answers how many open loans fall due that day and their total outstanding amount, so a user sees "Already due on this date" before picking a date.

The due date it counts is the one the indexer already states for each loan: the original due date moved by the protocol's paused time since the loan started, never start plus term worked out again. A loan falls due at its own opening time of day, so a loan counts when its due moment falls inside the UTC day. Sale vehicles, unhealed records and closed loans are not counted.

When the indexer does not know the chain's pause log or grace schedule, the read says it cannot answer and why, rather than serving a date that might be early. While a pause is in force every open loan's due date moves with the clock, so the answer is dated and says so. A day holding more loans than one read takes is answered the same way rather than with a partial count. The read is not part of the public feed.

Advances #3822 (the app form is the app thread's).

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3822-due-on-date-read.md sha256=70e0dbc5a4db2da82b7a1fbfb4a0a48bfe7f94accf770f7285a4fe8ed92cf9ff -->

## Governance — the launch list, the "not installed" declaration and the daily launch check

Advances #3824.

What each chain is meant to carry at launch is now written in one committed
file, the launch list. Each row names a feature and its value on a main
network, on a test network and, where needed, on one chain: on, off or not
installed. There is no default: a chain the row says nothing about reads
"unanswered", which a production chain may not be handed over with. The
first rows are the platform token and its cross-network transport (not
installed on main networks: it arrives with the rewards phase), the
backstop, the rate reference (not installed on main networks) and
floating-rate loans (off until that feature ships).

A chain now records which rows it does not carry in its own address file,
and the record is written from the list and the live chain together, never
from a deploy flag alone: every row the list expects not installed must
read not installed on the chain before it is written, and a half-installed
or unreadable row refuses the whole record. The deploy refuses a
`--skip-vpfi` choice that disagrees with the list in either direction,
deploys the rate reference only where the list expects one, and the launch
step, the handover plan and the handover gate all read the same record.
The record reaches the app's deployment bundle, and the platform token page
uses it to say "not installed" without waiting on a live read.

The handover gate and a new daily launch check share one comparison of a
chain with the list, so the two cannot disagree about what "matches" means.
When the gate passes, the deploy keeps a record of the principals it proved,
and the daily check replays that record into the gate's own topology check.
The check runs on every active chain, opens or updates one issue per chain
when anything differs, and treats an unknown read as never passing. Its
issue and public log name only row ids and states; what was read stays in
an operator's own run.

The deploy for main networks always installs the platform token today, so
it now refuses every main network until the deploy path that leaves it out
is built (deploy step 4).

> Caveat: the backstop row has no answers and no on-chain read yet; it reads unanswered until both exist.
> Caveat: floating-rate loans read "unknown" on every chain until the floating-rate switch ships with that feature.
> Caveat: the current test networks were deployed before the list and carry no rate reference; they read a difference on that row until the next fresh deploy.
> Caveat: the daily check needs its RPC URLs set as the `LAUNCH_CHECK_RPC_URLS` secret in the `main-only` environment.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3824-launch-list-not-installed.md sha256=fc5b9704bc1984c8b9f628581c210f94103858081f19cd2583007e8579898681 -->

## Main-network deploy without the platform token (deploy step 4) (PR #4096)

The launch list says the platform token and its transport are not installed on any main network at launch. Until now the main-network deploy script always installed them, so it refused every main network. It now reads the launch list's row for the chain itself, once, and every phase follows that answer. There is no flag to keep in agreement with it.

Where the row says not installed, the contracts phase deploys the Diamond, the timelock, the launch gate and the feed registry but no platform token and no cross-chain stack, and the wiring phase has nothing to do. Preflight and configure no longer ask for the token's, the transport's or the rewards' settings, and pricing the token is refused. Any cross-chain values left in the shared settings file are cleared, so the launch declares no pool or lane, and the verify phase reports the rate-limit check as not applicable. An artifact that records a pool anyway, or a row the list leaves unanswered, stops the run.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3824-mainnet-deploy-without-token.md sha256=bade6d0708e004872eb5324605eadb0b679eabbf5ece0773699421b594ce690a -->

## Thread — Governance timelock: two waits

The governance timelock now has two waits instead of one. Every queued change waits the standard wait, 7 days on a production chain. Only a short, fixed list of calls that restart something already built may run after the shorter restart wait of 48 hours: unpausing the platform, unpausing an asset, and the pause-epoch unpause. The timelock matches these calls exactly, with no value attached, and a batch counts only if every call in it is one of them.

An urgent fix can also run at 48 hours, but only when the Pauser Safe has approved that exact operation, by its id, before the governance Safe queues it. The approval is used up by that one operation and shortens nothing else; it can be withdrawn while unused, and it cannot be given to an operation already queued. An approval counts only while the account that gave it still holds the approver role and for three days after it was given, so revoking a rotated or compromised Pauser Safe voids every approval it left. Granting the role back to the same account later does not bring those approvals back. The proposer and the urgent approver can never be the same account, so a fast change always needs both Safes; this holds only while their signers are independent, which the runbook states as an off-chain requirement.

Both waits are fixed floors set at deploy and can only be raised, the standard wait never above 30 days, and the restart wait never above the standard one. The restart calls must reach the Diamond's pause facet (the facet behind its pause call); the deploy, the handover and the handover gate refuse a Diamond that routes them anywhere else. The timelock deploy, the handover and the handover gate refuse a production chain whose standard wait or its floor is under 7 days, or whose Pauser Safe does not hold the urgent-approver role. Testnet rehearsals can shorten both waits.

The launch proposal now asks the timelock which wait the launch needs and prints that delay (the standard one, since the launch is not a restart), so a proposal can no longer be printed with a delay the timelock would refuse. The governance queue reader looks for queued changes at both waits, and the governance page now states both: the standard wait every change needs, and the shorter wait only lifting a pause or an urgent fix approved by the pause wallet may use. The incident recovery drills print the standard wait for their unpause batch, because it also restarts the cross-network contracts, and say that it runs at 48 hours only after the Pauser Safe approves it as urgent.

This is what the public upgrade-lock statement promises: a change that can move user funds waits 7 days, and only restarts and jointly approved urgent fixes are faster. The switch host's start call joins the restart list when that host is built (card #3824).

Closes #3828

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3828-timelock-two-waits.md sha256=94e7c246ce9e5dee524853d4635f56a2609d0b3576f13dba08c95f952e9d17f8 -->

## Keeper — the backstop fill follows the daily limit (#3849)

The backstop now lends at most a governed share of its capital in each lending asset per UTC day, and the fill preview does not show that limit. The keeper's backstop fill step therefore reads each lending asset's room left for the day before it fills anything.

It takes the due offers oldest first. An offer larger than the room left is passed over, and a smaller, later offer that still fits is filled. Before, each run started at a different offer to spread the tries; now the oldest waiting offer gets the day's room and the run's sends first.

An offer the limit holds back is not an error. The run's line names it, with the room left, the day's limit and when the day ends. If the contract refuses a fill because the room moved since the keeper read it, the offer waits in the same way. When an asset's room cannot be read, its offers are still tried, and the contract's own check decides.

The step stays behind `BACKSTOP_FILL_ENABLED`, which ships unset.

Advances #3849.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3849-keeper-backstop-daily-room.md sha256=48b1477cb37bf3fd56a5573bc14521b32495cc0b76658b34fe4498e41c09fdc0 -->

## Keeper — a closed network is no longer served (#3858)

When a network has finished winding down, governance records it as Closed in its deployment record, in a reviewed commit, only after the chain shows the closing switch on and no loan open. The keeper now leaves such a network out of the networks it serves, so all of its passes stop there. Each run says which configured networks it is not serving because they are closed.

A network that is only Closing is still served. Whether a network is closing is the chain's own fact. The passes that would open a position read it and stand down, and the passes that help a loan end keep running.

Reopening works in reverse. The record is set back to open first, and the keeper serves the network again from the deploy that carries that record.

Advances #3858.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3858-keeper-closed-network.md sha256=cea53bbc9b90e07250d131aa1bb1f939b37cba995c10d02606388c7bd3d071cf -->

## #3858 — The daily launch check reads a network's wind-down state

**What changed.** Each network can now be recorded as closed in its
deployment record, and the daily launch check compares that record with the
chain every day. A network that is open reports so. A network whose closing
switch is on reports, each day, how many loans and offers are still open and
the earliest day it can be closed; that day is an earliest day, never a
promise, and it reads "unknown" while any loan has no dated end. A network
recorded as closed must still show the switch on, no open loan, its
withdraw, claim, cancel-offer and slot-withdraw paths still available, and
its ownership unchanged; if the chain says otherwise, the check fails by
name. An open offer or capital left in a slot never holds a network back
from closed.

The governance runbook gains the steps for winding a network down, with the
signer and the readback for each, and the list of networks says that a main
network that has opened to users is never removed from it.

The check reads the closing switch (#3864). A network deployed before the
switch existed reports "closing switch not routed": it cannot be closing, so
an open record agrees with it, and a record set to closed fails the check.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3858-network-wind-down-check.md sha256=e20c52b1725d170523a0a7f14aae793f5172e20b7393640147f5f7de6800783f -->

## alpha05 — the dated end of a loan in fallback (#3865)

The loan page now shows, for a loan in fallback, when it can be finished in kind. The date comes only from the protocol's own read, because it moves later by any time the platform is paused and past a network outage window it falls in; the page says so, along with when the loan entered fallback and the wait recorded then. The index does not store the date for the same reason.

Before the date, the lender's screen says plainly that after it anyone can finish the loan in kind, so the lender would receive the collateral split recorded at fallback instead of principal and would lose the swap the lender's claim can try again.

Once the protocol says the loan can be finished, anyone may finish it from the page. The review states that the caller receives nothing and pays only the network fee, that the recorded split is applied as it stands with nothing sold or priced, that the loan becomes Defaulted and each side collects its part with its own claim. The finish is sent only after the protocol's dry run passes, and the finish card shows the record and the split from the transaction's own log. The borrower claim's waiting note now names the dated end as a third way the fallback ends.

Advances #3865.

> Caveat: no Anvil end-to-end spec covers it yet, because no scenario can put a loan into fallback (every swap route must fail); the rules are covered by unit tests.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3865-alpha05-fallback-dated-end.md sha256=5004b5b35377eebd0e253a89adbe51a490a7846a9e13a0f10f655c6744375178 -->

## Thread — a dated end for a loan left in the fallback state (PR #4096)

A loan reaches the fallback state when a liquidation or a time-based default could not sell the collateral through any route. The collateral then waits in the borrower's vault under the loan's lien, split three ways (lender, treasury, borrower), until the lender claims it, the borrower cures, or a later match or retry resolves it. Until now nothing ended that wait if no one acted, so a loan could sit in the fallback state indefinitely, with the borrower's part and the treasury's part held up behind a lender who never claimed. From now on every entry into the fallback state records a date, and once that date has passed anyone may finish the loan in kind.

The date is the entry time plus a governed wait, counted on the loan clock. The wait is 30 days unless governance sets otherwise, within 14 to 90 days, and it changes only through the admin role, which the handover gives to the governance timelock. It is recorded on the loan at entry, so changing the setting never moves a date already running. Paused time does not count, as it counts for no loan deadline, and a date that falls inside the latest sequencer outage or its recovery window moves to the window's end, as a grace period does. A cure ends the count, and a later entry records a fresh date. A top-up that does not cure and a part internal match leave the date where it was.

Finishing a loan in kind does what the lender's claim without a swap route already does, and stops before anyone is paid. The recorded split is applied as it stands (it is never worked out again from a price): the treasury's part goes to the treasury, the lender's part goes into the lender's vault to wait for the lender's claim, and the borrower's part stays in the borrower's vault, together with any top-up that did not cure, as the borrower's claim. The loan becomes Defaulted, both position tokens read Loan Defaulted until their claims close them, and the lender's request to be bought out by the backstop lapses. Nothing is sold, matched or priced, the caller is paid nothing, and no wallet receives anything. A flagged holder does not hold the step up: both holders go under the usual sanctions hold, and a flagged holder's part stays locked until its own claim clears the screen. A token that refuses the lender's vault is parked for the lender side and released by the lender's claim, as a refused repayment leg already is. A token that refuses the treasury no longer stops anything: on the finish and on the lender's claim alike, the treasury's part then waits in the borrower's vault under a lien for the treasury, the borrower's claim does not pay it out, and anyone may release it to the treasury once the token allows, as every other forced close-out already does. The finish event then reports zero for the treasury's part, and the park's own event names the waiting amount. The step stays open while a network is closing and refuses a legacy Diamond-held fallback row by name.

A new view reports a loan's date (entry time, recorded wait, the date as it stands now, and whether the step would run now), reporting nothing for a loan that is not in the fallback state under a live snapshot, so a record left by a cured episode is never shown as current. Events mark the entry's date and the finish. The connected app's Activity feed labels both (in English and its nine translated languages), and the shared activity rules count whoever finished the loan as that event's actor.

The keeper pass that calls the step on loans whose date has passed, the alerts before the date, the indexer's handling of the finish event and the loan page's display of the date are owed by their own threads; the step is listed as a recorded gap in the permissionless-step ledger until the keeper pass lands.

Advances #3865.

> Note: no step parks a lender payment on a loan that stays open, so a loan in the fallback state never carries one. The finish still refuses by name if it ever finds one, as a guard rather than a case that can arise today.
> Caveat: the curated facet refresh does not carry the settlement-leg facet the finish uses for its park; only the finish fails there, by a missing route.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3865-fallback-dated-end.md sha256=fda4c4118cfbe1ef7b3e119dd45c28849004a43e3bd49585ea7c898e8a5a41a1 -->

## Thread — the keeper finishes and announces a fallback loan's dated end

A loan left in the fallback state (every swap route failed at its liquidation
or default) now has a dated end, after which anyone may finish it in kind. This
adds the keeper pass that backs that step, so a loan does not stay in the
fallback state past its end only because nobody called the finish, and so both
of its holders hear about the date before it arrives. It advances #3865.

The pass runs hourly in the position-upkeep slot, after that pass's own steps:
every minute of the hour already carries a scheduled pass, and finishing a
fallback loan is the same kind of step position upkeep exists for, a
permissionless step on one loan that nothing else calls on a schedule. It
remains its own module with its own two switches, so arming one never arms the
other. It reads one window of the active-loan list at a pinned block and asks
the contract for each loan's fallback end. With the finish switched on, it
finishes up to five loans a run that the contract reports finishable,
simulating each first, and counts one finished only when the receipt carries
that loan's finish event. Another caller finishing first is treated as a race. A loan whose lender leg is parked cannot be finished until that leg is collected: the contract reports it not finishable, so the pass skips it and lists it as held past its end, and a leg parked between the read and the send is treated as a race too.
A Diamond from before the dated end is skipped and named.

The notices go to the live holder of each position, lender and borrower: once
when the end date is first seen, once about a week before it and once about a
day before it, by Telegram through the agent and by Push to a holder subscribed
to the channel. They are held while the protocol is paused, since paused time
moves every date later. Each notice names the date as it stands, says it can
still move, says what that holder can still do before it (the lender can claim,
the borrower can cure), and names no amount, because the split is the
contract's record. A holder first seen late is told from the current stage
only. The stage sent is kept per loan episode, role and holder in the keeper's
private database, so a loan that is cured and later falls back is a new
episode and is told again. The payment-reminder opt-out does not apply: the
end of the fallback is not a payment date, and a holder who turned off payment
reminders still needs to know their loan is about to be closed in kind.

Both switches ship off: the reads and notices behind one, the finish sends
behind the other. The permissionless-steps ledger now records the finish as
keeper-backed by this pass instead of as an open gap.

> Caveat: on a book larger than one scan window, a loan is read only when its window's turn comes, so a finish or a notice can wait a few hours beyond its mark.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3865-fallback-end-keeper-pass.md sha256=c159c7587507a0e112d5d5397a280e0e27706c9ca5d52e9968e4ab310c3e92e4 -->

## Indexer — a loan finished in kind after its fallback date

When a loan left in the fallback state is finished in kind after its date, the indexer now closes it: the loan shows as defaulted, and anything still listed against it (a collateral sale listing, a pending swap action) is cleared, as for every other default. The finish's three parts (the lender's, the treasury's and the borrower's) are kept in the activity record with the event, which is what the Activity feed shows.

Both position holders get an inbox row saying a loan defaulted and they should see what they can claim, because after the finish each side collects its part with its ordinary claim. The person who ran the step is not a party and gets no row.

Advances #3865.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3865-fallback-finish-indexer.md sha256=b85a3c2a4b87f9493cbc7c85c3f87dd414567a38fe0938cd386348b89fdd2a8e -->

## Thread — The per-asset pause on open loans (PR #4096)

The per-asset pause now applies one rule to loans that are already open. While an asset is paused, on any open loan whose principal asset or collateral asset it is, a step that lets backing leave the loan or opens a new term on it is refused by name (the existing asset-paused error), and a step that adds backing or pays the loan down stays open. Repayment, default, liquidation, claims and every other close-out stay open as before.

What stays open under the pause: adding collateral by hand, funding either of the loan's reserves, the standing instructions that top up collateral and pay interest or the due repayment from those reserves, and repaying in full or in part (including from collateral). Before this change the pause refused the first four, which only held borrowers back from lowering their own risk. Only the protocol-wide pause skips the standing instructions now.

What is refused under the pause: a partial collateral withdrawal (its size is worked out from the loan's two prices, and a paused asset's price may be the thing that is wrong), the in-place extension (it starts a new term), and the obligation handover to a new borrower. The sizing view for a withdrawal reads zero while the pause stands. Refinance and offset were already refused through offer creation and acceptance; tests now pin each route.

The extension window read now also names the paused asset that blocks an extension, so the keeper can skip the loan without a failed transaction and the app can show why. A pause ends nothing: both sides' extension limits stay, no due date or grace end moves, and the extension runs as usual if the pause lifts before grace ends.

Separately, a borrower whose positions are held by a vault lock (a retired account, a locked protected vault, or a holder lock without protected mode) can no longer sell collateral to repay through either swap-to-repay route or the limit order, and an order committed before the lock does not fill while it stands. A protected holder under the payout delay is unaffected. The rule is the same one a position handover already applies, now written once.

> Caveat: the pause never stops liquidation, default or repayment, so it gives no protection against a price that reads falsely low; that case relies on the price guard and the protocol-wide pause.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3887-per-asset-pause-open-loans.md sha256=8a006e1b238c9333be90dcbd880df1ba32facdd77c97e64ca58d5461f1cc31ac -->

## Two near-full facets split along a seam (#3902)

Two facets had reached the contract size limit, so every queued change to them was undeployable. Each now hands part of its surface to a new facet. Nothing changes in behaviour: every function keeps its name, arguments and results, every event and error keeps its signature, and no storage moves.

- The listed lender sale's settlement (completing a sale after a buyer accepts the sale offer, and the manual recovery entry for it) moved off the early-withdrawal facet to a new settlement facet. The listing step stays where it was. Accepting a sale offer still completes the sale in the same transaction.
- The reward staging reads (a claim domain's and a legacy slice's state, a transport batch's priority window, the count of live reservations, and a staging record with its paged lists) moved off the staging domain facet to a new view facet.

The issue's third seam, the in-place extension's reads, was already taken by the Borrowing A change: the funding read moved to the auto-lifecycle settings facet and the window and charge rule became one shared library there. This change leaves that seam as it is.

The keeper reads the staging figures through the new view facet's interface. Anything that calls the moved functions through the old facet's interface needs the new one or the combined Diamond interface. The new facets are registered in the deploy, the all-facets refresh and the curated lender-exit refresh, which moves the two settlement entries by replacement. Each must be refreshed together with the facet it came from.

Closes #3902.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3902-facet-splits.md sha256=1dc91527f61cfbe4846bf3442a5d29f1bf9d76ada321d3b80b6c7acf377c437a -->

## Keeper — the decision record: why the keeper did or did not act (#3920)

The keeper now keeps a record that answers "why did the keeper not act on this loan at that time" from records alone. Every run of every pass writes one row: the pass, the networks it served, whether its switch was on (and which flag held it when off, never a value), how the run ended, what it read and which build ran it. A pass that is switched off writes such a row at most once an hour, so a dark pass is a stated fact rather than a silence.

Decisions are kept by change. For each pass, step and subject, the keeper records whether it acted (with the transaction), skipped by its own rule, was refused by the contract (with the decoded error, its selector and its values), could not read what it needed, or sent and failed. The same decision seen again only adds to a count, so a pass that looks at a thousand healthy loans every minute writes nothing new. Every transaction the keeper broadcasts is recorded with the pass and, where the pass names one, the subject; a send without a named subject is marked unattributed rather than guessed. The arming switches are recorded by name, on or off, when the keeper starts and whenever one changes.

No wallet is stored. Subjects are ids, and any address inside a reason is written as "withheld" unless it is one of the network's own contracts. Runs, decisions and sends are kept for 180 days; the switch history is kept for the life of the deployment, and a redeploy does not erase the retired deployment's rows before then. The records live in the keeper's private database, and the restore runbook clears them with the rest of the keeper's state.

What is covered now: every decision of the passes that use the shared step sender, every send of every pass, and the reads of the passes that walk the active-loan window. The per-subject skip decisions of the other passes (the liquidator, the matcher, grace defaults, periodic settlement and the reward passes that send directly) are a follow-up, as is "what it read" for their feeds. Design: TroubleshootingPictureDesign §4.4.

Closes #3920

> Caveat: per-subject decisions are recorded for the shared step sender's passes only; other passes record their runs and sends, not yet each subject's skip reason.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3920-keeper-decision-record.md sha256=907f8cb8724ffe8e4b0f7105a6a9d604aafdd088e1bbe5e1aebc7c8b993ebaf3 -->

## Launch check: review findings closed (#3937)

Mainnet now waits for every finding of the review coverage pass to be
closed. The new check refuses a launch while any of these is true:

- a review-only pull request is still open;
- a review thread is unresolved, or has no closing line;
- a closing line names a fix that is not in the code being launched;
- a `review-finding` card is open in either repository;
- the coverage report is below 100% and an exception lacks the owner's
  acceptance;
- the committed findings report no longer matches the threads.

Any part the check cannot read also refuses, including a missing token.

The check runs in three places. The release gate requires it, and so does
the gate at the top of every broadcasting phase of the mainnet deploy. A
weekly run only reports.

This repository shows only the verdict and the counts per area. The
findings themselves stay in the private review repository, and the same
command writes the findings report for the auditors. The operating notes
are in `docs/ops/ReviewFindingsCheck.md`.

Closes #3937

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 3937-review-findings-closed.md sha256=6525ed46441fda3b9d11d841235fd299600fda3dcc1a062973b258ffecedd70e -->

## Auto-lend money set aside is never hidden (alpha05)

On Positions, the Auto-lend section used to appear only while the wallet had a listed Auto-lend setting. Money kept set aside when the last setting on an asset was stopped could therefore drop off the screen, together with the step that takes it back.

Each lending asset with money set aside that no listed setting names now gets its own card. The card states the amount, says it is set aside and not lending (or that the settings lending it are beyond those listed), and offers "Take back money not lent". The take-back is reviewed and measured like any other: its receipt names the balance rather than a pair, and says it changes no setting while loans already made run on.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 4096-alpha05-autolend-balance-card.md sha256=0daa4ed15dd6cff444c6cb688eb277b2b8b6289f4f382d00679d9da7a72c4dc8 -->

## Borrow now: a lender's shared balance follows the order the borrower chose

When one lender has several Auto-lend settings on the same asset, they all lend from one balance. The borrow screen used to split that balance cheapest first whatever order the borrower picked, so choosing "fewest lenders" could still open two loans where one of the lender's settings could have lent the whole amount alone.

The screen now hands the balance to the lender's settings in the order the borrower chose, which is also the order the platform fills them in. The estimate shown for the other order is worked out on its own split, so comparing the two choices shows what each would really give.

The estimate now replays the platform's own fill, source by source. Each of a lender's settings tries to lend what is still wanted, up to what that lender's balance has left after the earlier fills. A setting whose smallest loan no longer fits is skipped, and the lender's other settings stay in the list to take its place. So the screen no longer promises the whole amount when the platform would lend only part of it. The same holds for a lender offer that lends only its whole amount: once less than that is still wanted, the platform skips it, and so does the estimate.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 4096-alpha05-borrow-now-order.md sha256=464ea1884029051f32fc20b87c4b67fcfb23deda286fa6435d37458dbffb9acb -->

## Observed rates page reads the index's answer through one shared reader (alpha05)

The Observed rates page read the index's rate curve answer through its own copy of the answer's shape, and the two had drifted: the index named its lists "interest not yet counted" and "withheld reasons", while the page expected another name and refused every list it did not know. Every answer was therefore refused, and the page showed no figures at all.

The page now reads the answer through the one reader the index itself is tested against, so the field names exist in one place. The page states what the index sends: each point's loans left out by cause (opened by one address on both sides, or with opening parties unknown), the settlements whose interest is not yet counted, and the reasons a point may be withheld. It no longer states a count of loans left out for unconfirmed terms, which the index does not send.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 4096-alpha05-rates-shared-reader.md sha256=60fe2d4116d7b69779578c0dc49be04e4c152da82098f37812a1d4f99287c07c -->

## alpha05 — contract structs typed from the compiled ABI (PR #4096)

Every instant borrow and every instant-borrow preview in alpha05 failed
before the wallet was asked. The borrowing record added a borrowing
reference to the instant request (#3808), and alpha05 still built the request
without it, so encoding the call threw. The app's typecheck did not catch
this, because alpha05 typed each contract struct it builds by hand, and the
exported ABIs are JSON files whose types are too wide for the compiler to
check against.

The request now carries the reference, set to "a new borrowing". The fix
also goes after the cause. alpha05 keeps typed copies of the functions of the
twelve facets it calls with a struct. A generator writes them from the
exported ABIs, the ABI export runs that generator, and alpha05's typecheck
refuses a copy that is missing or out of date.

Every struct the app builds is now typed from those copies: the instant
request, its sources and both results, offer creation and editing, rental
listings and requests, the Auto-lend setup call, the batch's calls, the
acceptance terms, a signed offer's set placement and fill authorisation, the
risk pair and the transfer permit. A field the contract adds, drops or
renames is now a compile error at the place that builds the struct. Two
structs are written in a shared package, the signed offer and the vault
protection authorisation. alpha05 does not change those; it checks both
against the ABI in both directions at compile time.

A new test encodes the instant borrow and its preview against the real ABI
and decodes them back, so the run-time encoding is also checked.

Advances #3808.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 4096-alpha05-structs-from-abi.md sha256=9535b30a8e6c9485ffeb85f8d21fa7e67cc84e1817ef027291f9695f8ce6500d -->

## Desktop — Late fee on a partial liquidation and the automatic reduce (PR #4096)

A partial health-factor liquidation was closed from the due date on, so a
loan that fell below its liquidation level in the days between the due date
and the end of grace could only be liquidated in full. It now stays open
until grace ends, as the default does. Past the due date it charges the late
fee on the principal the slice retires, through the same rule every partial
repayment uses, in the order interest, late fee, principal. The fee is the
borrower's: the liquidator's bonus and the handling fee are sized on the
interest and principal only, and the lender's interest and principal are
never reduced by it. The slice's split is one closed form, so a slice always
covers interest, fee, principal and its charges, and is never short. A new
statement of the late fee is emitted beside the partial-liquidation event.
After grace ends the partial is refused by a renamed error, and the default
route applies as before.

The late fee is rounded down on each part, so several partials and a final
repayment never charge more than one settlement of the whole principal on
the same day, and fall short of it by at most one unit per part.

The automatic reduce in the exit instruction sized its sale as if every unit
of proceeds after interest retired principal. Since the partial swap-to-repay
now also takes the late fee from those proceeds, a reduce run after the due
date could undersize the sale and be refused by the loan's opening limit, or
stop short of the holder's target. The sizing now counts the late fee with
the same rule and split the partial route uses. Inside the term nothing
changes. Past the due date, where the late fee widens the search beyond the
checks a run makes, the run takes the conservative sale, which reaches both
bounds and is the least to within one unit.

The reference keeper still tries a partial only before the due date, because
its sizing does not yet count the late fee; past it, loans go to the full
route as before.

Advances #3819.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 4096-partial-liquidation-late-fee.md sha256=8a347b53a4b2a3ea81d82c326eb66f0c972c5280643050f53dec44eb5e0d636a -->

## Desktop — Partial repayment after the due date pays the late fee (PR #4096)

A borrower who repaid part of a loan after its due date used to retire
that principal without the late fee the loan had started to carry. A full
repayment charged it, so splitting a late repayment into parts avoided it.

Both partial routes now charge the late fee on the principal they retire:
a partial repayment from the wallet, and a partial swap-to-repay from the
collateral. The fee is the loan's late-fee rate at that moment, applied to
the retired principal only, through the same rule a full repayment uses.
It is booked with the interest the payment settles, so the treasury share,
the lender's yield-fee discount and any earlier seller's claim follow the
usual rule.

A partial payment that charges a late fee states it in a new event naming
the principal retired, the fee and the time the fee started to run. The
app sizes the approval for a late partial repayment with the same rule, so
the payment does not fall short by the fee.

Advances #3819.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 4096-partial-repay-late-fee.md sha256=0625b1b869a21c79c6abe25c1ed6b58f9fda15ae13677c4c113ff2b16e47b38c -->

## Activity statement — the second wave's events (PR #4096)

With the second wave's events, the statement decides on every new event. Interest paid from a wallet is stated as paid by the wallet that paid it, which may not be the borrower; interest drawn from a reserve or a forced sale stays with the borrower position's holder. The new borrowing, exit-instruction and renewal-limit events are settings and move nothing. Lending-balance and reserve moves stay inside the owner's own vault; a move to another wallet is stated by its vault outflow. A fallback finished in kind is stated by its custody moves, and a part repayment's late fee is inside the interest already shown.

Advances #4103.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: 4096-statement-wave2-events.md sha256=403c8dcd06a45297758649940884fb816ec244eeb4023fa14b4765935b7bba3f -->

## Deploy step 4: the collateral listing executor and the sanctions list at handover

The collateral listing executor is the Seaport zone that the prepay
collateral sale trusts. Until now no deploy script created it. The Diamond
deploy now creates it on every chain, with these properties:

- It is built and initialized in one step, so nobody can initialize it
  first.
- It is bound to the Diamond, and the admin owns it.
- It approves exactly one conduit, the one the vault code fixes, on the
  vault code's Seaport.

Ownership is now two-step, so the handover to the timelock completes only
when the timelock accepts it.

The Diamond's executor setter now refuses an address that is zero, has no
code, or is bound to another Diamond. That check catches a wrong address;
the authority is still the admin role. Unsetting the executor is no longer a
way to stop the listing path: the pause stops it, and for a narrower stop
the executor's owner revokes the vault conduit (the pause runbook names
both).

The handover now also treats the executor as required on every chain. The
handover gate refuses any chain that does not record one, testnets
included. It also refuses a chain whose Diamond trusts a different
executor, whose executor is bound elsewhere, serves another Seaport, does
not allow the vault code's conduit, or ever approved a second conduit
without revoking it.

For the sanctions list, the handover first makes the governance Safe its
direct remover. It then removes the admin's adder and remover roles, and
moves ownership to the timelock. The gate checks all three, and it checks
that the list can still change without a timelock proposal: the automated
adder must hold the adder role and the delisting timelock the remover role.
A production chain must record a sanctions list, name its automated adder
and record its delisting timelock before its handover passes.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: deploy-step4-listing-executor-and-sanctions-handover.md sha256=d53b0f59ac95231600a610bcadfedfe0162a2547ba4ec51981f3d1fa102e7c8a -->

## Thread — Auto-lend slot figures stated as an event (PR #4096)

Every Auto-lend slot now states its outstanding principal and its reserved capital in one event, `SlotLedgerSet`, each time either figure may have moved. The event names the slot by its owner, lending asset, collateral asset and slot number, and names the loan whose move caused it, or zero when no loan moved (a slot's terms or capital changed).

It is emitted from the one place in the market ledger every slot figure passes through, and every writer of either figure reaches that place in the same step: setting, funding, withdrawing and re-committing a slot, the backstop's seed, a fill, a takeover, a roll, a release, and every principal move of a held loan inside a repayment, default, claim, liquidation or sale. So the last event for a slot always states the figures that are stored for it, and an indexer can follow each slot without reading the contract.

Nothing else changes: no figure and no fund flow moves, and the event is emitted after the figures are written.

The planned single lending balance per lender and asset (LendingBalanceDesign) removes a slot's own capital, so this event's capital figure is short-lived: that change drops it from this event and adds a balance event in its place.

_Committed 2026-12-01 08:54 UTC (e38cddda8)._
<!-- assembled-fragment: slot-ledger-event.md sha256=ab31ab36c53a4e2b35d4c876b512d93b09d70cb4763b43a24b4efafc290c379e -->
