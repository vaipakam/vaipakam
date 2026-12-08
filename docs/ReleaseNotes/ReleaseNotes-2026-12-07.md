# Release Notes — 2026-12-07

Two batch waves dominate this day. Wave 5 turns flash lending on for launch. It is drawn from lenders' lending balances, charges a fee from the first day, and pays all of that fee to the lenders. The floating-rate parts are removed, the urgent governance route is switched off for launch, and the gas suite now measures on one pinned forge version. Wave 6a gives the accept-terms check its own facet and bounds the instant borrow to one fill per transaction on standard networks. It also moves toward one price per asset per transaction. The forced-sale waterfall moves into its own library, and four money rules now come with machine-checked proofs. The price guard's reads of outside sources are hardened.

Off-chain, the keeper gains several pieces. These are the fee relayer for signed safety steps, a feed registry service, a sanctions-list freshness alert, Auto-lend rolls for aggregator adapters, and a lease fence. The fence means a stalled pass can never send once its lease has lapsed. The app shows the network fee before you send, and alpha05 has a switch for new passkey accounts. The wording now says vault-to-vault throughout, and the Terms start again at version 1. The logo is redrawn from vector files.

## Thread — Flash lending from lenders' lending balances

A lender may now let its lending balance in one asset be lent for the length of a single transaction, at a fee it chooses. The lending balance is the un-lent capital behind all of the lender's Auto-lend slots in that asset, paused slots included. There is one consent and one fee per lender and asset, never one per slot. Changing a slot's terms leaves the consent alone, and the consent may be given before any slot exists. When the consent is given, its fee must sit inside two bounds governance sets, a floor and a ceiling between 0 and 100 basis points; the launch configuration sets both to 5, and a consent keeps its own fee after a later change of the bounds (see the #4150 note). A draw also waits the usual minimum age after the consent is given, so a consent cannot be set and used in the same block. Turning the consent off is always open, during a pause too; only turning it on waits for the platform to be unpaused.

A borrowing contract names the lenders it wants, each once, and they are drawn in the order it gives (the platform does not re-sort them by fee), together with the most it will pay in fees. It receives the exact amount and is called back through the standard single-transaction lending interface. The amount plus each lender's fee is then pulled back from it to each lender's vault. A lender without a usable consent, asking more than the borrower's fee limit, blocked, or holding no balance is skipped and reported. Naming the same lender twice is refused outright. If the named lenders together give less than the amount, the whole call reverts. A draw is never more than a lender's lending balance, so a flash loan never reaches free balance, collateral, a reserve or any other balance the lender did not offer.

Each lending vault checks its own result. It measures what it holds, sends its part, lets the rest of the loan run inside its own call, and measures again at the end. If it holds less than it started with plus its fee, the whole transaction reverts, whatever the platform's bookkeeping says. The vaults are nested, so each keeps its check open around everything that follows it. A token that delivers less than it was sent fails at delivery.

While a flash loan is open, the platform admits only its own internal calls and the lending vaults' continuation call. Every other call is refused at the platform's single entry point, including views (which revert with a named refusal, so a borrower reads the fee and limit views before the call), batches, limit-order hooks and settlement callbacks from marketplaces. So borrowed money cannot be used on the platform in the same transaction, and nothing can settle against a vault that is out of balance. A flash loan and a limit-order fill can never be open together.

The platform's part of the fee is its own setting, 0 by default, so the whole fee lands in the lender's vault as free balance under the payout rule; a part above 0 goes through the one fee path (see the #4150 note) as a fee the treasury keeps whole: a flash fee is not interest, so none of it goes to the shortfall reserve. Nothing else lasting changes: no loan, no position token, no lien, no slot capital and no market-ledger figure. Flash lending is off in the contract under its own master switch, and the launch configuration switches it on (#4150). It covers only assets in the top liquidity tier, never the platform token, and governance can switch off any single asset.

Advances #3748. The lending balance is read in one place, which becomes the stored balance figure when the one-lending-balance build (#3811) lands. Indexer and app consumers follow in their owning threads.

> Caveat: this is a fresh-deploy change. The platform's entry point (the Diamond contract itself) and the vault code change. The all-facets in-place refresh refuses a platform built before flash lending, by name, so the flash step can never be installed behind an entry point that would refuse its continuation call.

_Committed 2026-12-07 02:18 UTC (95cc1f3fb)._
<!-- assembled-fragment: 3748-flash-lending.md sha256=d861b501332f40a5ea4a45a4055afb59afecbaf3b6ac66f63a46428f0e0ecfab -->

## Contracts — the accept-terms check gets its own facet

Advances #3851. The next step of the same-call loan creation work hands
the accepted offer to loan creation as a value, which adds code to the
accept facet and would have taken it past the 24,576-byte contract size
limit. This change makes room first, as a pure move with no change in
behaviour.

The check every accept runs on the acceptor's signed terms (the signing
deadline, the acceptor binding, the one-time nonce, the signature, the
field-by-field match against the stored offer, and the acknowledgements it
hands to the accept) moves from the accept facet to a new facet, the accept
terms facet. The rule, the order of its checks and its errors are
unchanged. The direct accepts, the signed-offer fills and the collection
fills all reach it through the same internal call that only the Diamond
itself may make, so there is still one copy of the rule.

The four errors the check raises (a term that does not match, a signature
that does not verify, a signer who is not the acceptor, a nonce already
used) are now declared in the shared error list, so every facet's ABI,
the accept facet's included, still decodes them by name. Their selectors
are unchanged.

The accept facet is now about 20.0 KB on its own, and the new facet about
4.5 KB. The accept facet, the new facet, the signed-offer facet and the
collection offer facet carry one behaviour and must be refreshed together;
the all-facets refresh carries all four, and the curated stale-facet
refresh now carries the new facet beside the accept facet. The moved
selector changes host by a replacement; no selector is new.

_Committed 2026-12-07 18:53 UTC (f6e97ba4b)._
<!-- assembled-fragment: 3851-accept-terms-split.md sha256=301ffab4400afe60d601135582acc5c3ec19ab0d7f52407514fe1f9df090ec70 -->

## Instant borrow: one fill per transaction on standard networks until loans are opened in one step (#3851 stage 0)

An instant borrow fills one source per transaction on networks with the
16.7M per-transaction gas limit (Ethereum, Base, Optimism, BNB Chain), and up
to three on the 32M networks (Arbitrum, Polygon). The fill cost the bound is
computed from now uses the cost measured on a live fork (about 7.5M per fill),
so the bound no longer admits a second fill that the network would refuse. The
lowest bound governance may set is now one.

This is the first stage of opening a loan in the same call that agrees it,
which removes the resting offers a fill creates today and brings two sources
back under the standard limit.

The inventory of every place that reads a loan's offer id, and what each does
for a loan opened in one call, is in
`docs/DesignsAndPlans/SameCallLoanCreationOfferIdReads.md`.

_Committed 2026-12-07 18:53 UTC (f6e97ba4b)._
<!-- assembled-fragment: 3851-same-call-stage0.md sha256=a0ab2fa4398e21c1876cdc0f0af39a6b4e29524bc429c149cc63aa41a5b09912 -->

## Thread — alpha05 reads the network's instant source limit

The protocol no longer takes a fixed list of up to sixteen sources in one
instant borrow: each network now has its own limit, worked out from its
per-transaction gas limit (the fill bound plus a small allowance for
sources that refuse), and a longer list is refused. alpha05's "Borrow now"
used to send up to sixteen sources, so on today's networks every borrow
with more than two to four sources standing would have been refused.

The app now reads the limit from the protocol at the same block as the
market's switch and fill bound, names no more sources than it allows, and
estimates the fills from the same shortened list, so the estimate and the
transaction cannot disagree on which sources are tried.

Advances #3985.

_Committed 2026-12-07 20:15 UTC (ecc36aa55)._
<!-- assembled-fragment: 3985-alpha05-instant-source-limit.md sha256=f643493222fba461384a774cc19ab37087c1b020c135f13d9e93947e80848aa6 -->

## Rate reference thread — one price per asset per transaction, first cut

Within one transaction, an asset's price is now read from the price guard once and reused, instead of up to thirty times. The rule is "the first answer the guard gave in this transaction". The kept answer is the guard's whole reply: a price, or the guard's own refusal. A refusal stays refused for the rest of the transaction, even if an outside source a caller can move (a Pyth push) would cure it later in the same transaction.

A kept answer is stored with a stamp the guard now publishes. The stamp combines the guard's settings epoch, the feed registry's epoch, and a new count that every guard write raises. Every reuse compares the stamp. A changed stamp, or a stamp that cannot be read, means the guard is read again as before. The kept answer is also bound to the guard that gave it, so during a unit-of-account change two guards never share an answer.

Views cannot keep anything, because a view reaches the guard through a static call. So the four entries that price many times keep their two assets' answers first, and every read after that, including the views those entries call, uses them. The four entries are the instant borrow, the accept, the match, and the Auto-lend slot match.

An answer is kept only when the guard's read completed under the usual gas checks. If it cannot be kept, the entry refuses by name (PriceNotKept, naming the asset) and does not fall back to slower reads that could run out of gas without explanation. With no guard configured there is nothing to keep, and every read refuses with the guard lookup's own error, as before.

Once a transaction has kept answers, a read needs to hold only enough gas for the guard lookup and the stamp, not the whole guard read budget. A read that turns out to need the guard (nothing kept for that asset, another guard, a moved stamp, or a stamp read that fails or runs short) still needs the whole budget and otherwise refuses by name (PriceReadOutOfGas). A best-effort self-call that fails with no revert data is never kept and never read as a price or a refusal: it refuses by name, PriceReadOutOfGas when it ran out of gas, PriceReadEmptyRevert otherwise. So the answer never depends on the caller's gas; only the gas a transaction must carry goes down. The guard's unit-of-account answer is also kept per guard address for the transaction, so it is asked once; the registry pointer is still read on every lookup, and a change of the recorded unit mid-transaction is checked again. Reads at a stated price version, used by the calm-pair rule, are not kept in this first cut.

Still owed before the tag, as design asked:
- a pre-deploy check that every state-changing entry which reaches a price read keeps its answers first;
- a source-change test for one entry per family, liquidation and default included.

Advances #3987.

> Caveat: entries other than the four named above still read the guard on every price read until the pre-deploy check lands.

_Committed 2026-12-07 18:53 UTC (f6e97ba4b)._
<!-- assembled-fragment: 3987-one-price-per-asset-per-transaction.md sha256=d88ccadb9d22e2360e5940821aeee86edbf802fb3e355b2209ecaf9ed0b2de6c -->

## Governance — the urgent route is off at launch

At launch the governance Safe is 2-of-3 with signers who are related to each other, so the two Safes' signers are not independent. The 48-hour urgent route relies on exactly that independence: once the Pauser Safe holds both the veto and the urgent approval, the two Safes together can run a change after 48 hours. So the Timelock now goes live on a production chain with no urgent approver. The Pauser Safe can pause and cancel, and nothing else, and every fix waits the full 7-day standard wait; only the unpause itself keeps the 48-hour restart wait.

One setting decides it, read in one place: TIMELOCK_URGENT_APPROVER. Unset, it is off on a production chain and on elsewhere. Off, the timelock deploy builds the Timelock with no urgent approver, the handover refuses before anything moves a Timelock that grants the role to the Pauser Safe, and the handover gate fails if anyone holds the role. On, all three require the Pauser Safe to be the one urgent approver, as before.

An outside signer will be added to the governance Safe. Only after that, and only once the two Safes' signer sets are disjoint, may the route be switched on, and only by a queued Timelock grant at the 7-day wait, so the change is public before it takes effect. The public key page, the multisig setup and the governance runbook now describe this launch setup instead of the larger signer sets they used to name.

Closes #4124

_Committed 2026-12-07 02:18 UTC (95cc1f3fb)._
<!-- assembled-fragment: 4124-pause-only-at-launch.md sha256=73c5b09fafa857e5d67e76d3b84e12ed1e1428b3e12a02d7c1bdcbd338a85d5a -->

## Governance — flash lending on at launch, and the launch check reads its switches

Flash lending is approved for phase 1 and goes live switched on, on every network (owner decision of 2 December 2026), with a lender fee of 5 basis points and no platform part of that fee. The launch list says so: a new row, flash-lending, expects on everywhere, and the deploy reads that row, sets the lender fee bounds from a new settings file and turns the Diamond's switch on while the deployer still holds the admin role. A second new row, internal-match, expects the internal liquidation match off on every network until its build ships.

Each row is read from the Diamond's own settings getter. A switch that disagrees with its row is a difference in both the handover gate and the daily launch check, which share one comparison; a getter that cannot be read is reported as unknown, never as off. The public lines carry only the row and the two states, as for every other row.

Where flash lending is on, the daily check also compares the lender fee bounds with the governed values in that settings file (5 and 5 at launch, never above a 100 basis point cap) and the platform part of the fee (zero at launch, both as set and as in force), and runs five probes on its own local copy of the chain, sending nothing: a lender who has not consented lends nothing, a lender can withdraw consent while the platform is paused, a sanctioned caller is refused, a closing network refuses every caller, and a one-unit flash loan from a lender who has consented on the chain, repaid with its fee, leaves the treasury's and the Diamond's balance of the asset unchanged. On a Diamond still paused before launch, the borrowing probes lift the pause on the local copy first. A probe it cannot set up is reported as unknown, never as a pass. Until the changes that make these rules true have shipped, the check reports the difference, which is what it is for.

Because a flash loan reaches every other feature in the same transaction, the launch list now refuses a main network where another feature is on beside flash lending without naming its flash-reach review. A feature with no row yet gets a row and that review before its switch goes on.

Turning any switch on or off is a recorded decision: its row changes first, so the list stays the record of what each network is meant to run.

Advances #3937
Closes #4129

_Committed 2026-12-07 02:18 UTC (95cc1f3fb)._
<!-- assembled-fragment: 4129-launch-switch-rows.md sha256=72944d3016fd6cb2aaf14dddc9ce4754fc6d462d061cecf17a5104f7a5f9fb6e -->

## Secured vault — flash lending at launch: a fee from the start, all of it to lenders, no Terms call for the borrower

Flash lending goes live from the first day with a fee. A lender's flash fee must sit inside two bounds the admin sets (governance later): a floor and a ceiling, each from 0 to 100 basis points, the floor never above the ceiling, with an event naming both. There are no default bounds: until the admin sets them, the master switch cannot be turned on (a setting of 0 and 0 is a real setting, not "unset"). The launch configuration sets both to 5 basis points before it switches lending on. The bounds are tested when a consent is set and never again: a consent outside the bounds in force is refused, and a draw charges exactly the fee the lender consented to, whatever the bounds are by then. So a lender's price changes only by that lender's own act; a change of bounds reprices no consent already given and only refuses new consents outside them. A change of the bounds goes through the timelock, and the master switch stops every flash loan at once. A borrower's own fee limit still skips a lender that costs more than it will pay. The settings read reports the master switch, the two bounds in force and the source limit.

The platform's part of a flash fee is its own setting, from 0 up to the yield fee rate in force, with an event naming the old and the new value. It is 0 by default, and stays 0 at launch: the lender's vault keeps the whole fee as free balance, and the platform's fee path is not called at all. A later cut to the yield fee rate caps the part a draw takes at the rate then in force; the read reports both the setting and the part in force. Before this change the platform always took the yield fee's share of every flash fee.

A fee rate above zero is rounded up to at least one unit. A fee of zero is still zero and still possible (the bounds admit 0): it is not rounded up, makes no call to the fee path and books no fee. Each lending vault checks its own outcome, and at zero fee that check is that it ends holding at least what it held, so a short repayment or a token that loses part of a transfer still reverts the whole loan.

The borrower is no longer asked for the Terms: a borrower is a contract, and most cannot make the acceptance call. Every other screen on the borrower stays: the sanctions screen, the pause and asset pause, the refusal while the network is closing, the borrower being a contract, and the borrower not being one of the lenders it names. A lender's own consent keeps its Terms condition, at the consent and at every draw.

The master switch stays off in the contract, so a deployment that misses its configuration fails closed; the launch configuration switches it on. While a flash loan is open, every read of the platform reverts, so integrators read the fee and limit views before the call.

Advances #4150.

> Caveat: the vault code changes (a zero fee is accepted at the vault), so this reaches a chain with the fresh deploy.

_Committed 2026-12-07 02:18 UTC (95cc1f3fb)._
<!-- assembled-fragment: 4150-flash-lending-launch-fee.md sha256=6d4adfce5e9af08efee6cd0f7777ea7a49c6ecb741e22839e56fea71e86172f7 -->

## Rate reference — the floating-only parts removed

Floating-rate loans were not adopted, so every part of the rate reference that existed only for them is gone. The reference stays the check against outside markets for fixed-rate uses: the market link on a rate limit, the warning band, the term average and "market unusual" read as before.

Removed: the cap and floor levels (their proposals, their per-series running totals and their reads), the Diamond's two loan-count entries and the reference's knowledge of the Diamond, the clamped sum, the open-loan count per series, and the rule that kept several older series written while they still had open loans (with its setting and its bound). The errors and events that only those parts used are gone with them. The reference's constructor no longer takes the Diamond's address.

The one change of rule: an asset has one live series and at most one waiting to open. Opening the new series retires the old one in the same step (it says so with its retirement event), and an update writes the newest series and the waiting one. A retired series keeps its checkpoints, and a long average still reaches back through earlier series exactly as it did. A new differential test replays one recorded history, including a new series opened over a live one, and checks that every fixed-rate read gives the figures it gave before this change.

The testnet configuration script no longer seeds levels. The keeper's update pass reads the newest and the waiting series in place of the old list of live series. The unused cap-level preselection helper in the shared library is removed.

Closes #4173

_Committed 2026-12-07 18:53 UTC (f6e97ba4b)._
<!-- assembled-fragment: 4173-rate-reference-floating-parts-removed.md sha256=e7d809c011940254ea68e94982f75ef40da36f12ead28bfaa45be7ea8a583115 -->

## Launch list — the floating-rate row is removed

Floating-rate loans were retired on 2026-12-02, so the launch list no longer carries a row for them. The row could never be read on any network (its switch was to ship with a floating core that will not be built), so it only ever reported "unknown". The launch check now compares three rows: the platform token and its transport, the backstop, and the rate reference.

The rate reference row is unchanged. It stays not installed on main networks until a network has real outside sources, and it is installed then by a delayed change through the governance timelock.

Closes #4175.

_Committed 2026-12-07 02:18 UTC (95cc1f3fb)._
<!-- assembled-fragment: 4175-launch-list-floating-row.md sha256=adccc4f4d2ec72f50aaaba76be0e8358c36e99d6112b33be998223e56ba242a3 -->

## Tooling — the gas suite measures on one pinned forge

Gas budgets are now tied to the forge version they were measured on.
The same action costs very different amounts on different forge releases.
Forge 1.5.1 does not fully charge the first touch of storage in an isolated
call, so it read 20% to 89% below forge 1.8.6 across the suite, even though
every action took exactly the same path on both. The internal match budgets
had been measured on 1.5.1 while the rest were measured on 1.8.x. That is why
the match looked about 40% over budget when it had not changed at all.

The budgets file now names the forge release and build the budgets were
measured on: 1.8.6, the version CI pins for the release gate. Every file the
gas suite writes records the forge that produced it. The budget check refuses
a measurement taken on any other version, or one that names no version,
instead of comparing it against budgets set on a different meter.

Every budget row was measured again on 1.8.6 and set to that figure plus 10%,
with the reason recorded on each row. The Auto-lend instruction rows and the
late-skip instant borrow row are left as they are. They will be re-measured on
1.8.6 together with the test changes that go with them.

Closes #4178.

_Committed 2026-12-07 02:18 UTC (95cc1f3fb)._
<!-- assembled-fragment: 4178-gas-suite-forge-pin.md sha256=f5c4a9d75d19bafda3fec2578074f315f0d7e36c47ebcbeedbbb87b92fe4e918 -->

## Rate reference thread — the fee-discount tier record writes only what a read needs

Refreshing a party's VPFI fee-discount tier record used to write daily rows on every refresh, even when nothing had changed. Loan creation refreshes both parties, so each fill paid for rows no read ever looks at. That was up to 29 rows for a party not refreshed in the last month, and the same rows were written on networks that never read them.

On the networks that are not the token's canonical network, a refresh now does nothing. The tier applied there is always the one the canonical network last pushed, so nothing is written, queued or announced. On the canonical network, a refresh whose balance equals the last recorded balance writes nothing. A party with no stake, for whom no tier was ever pushed, is not queued for a cross-network push when nothing changed. Any real change of balance is still written and pushed as before. That includes the withdrawal that ends a holding, and a party who had a tier pushed before is still queued, so a lowering that was not yet delivered is tried again. A holding that starts writes only its own day, not the days before it, which no read looks at.

One behaviour moves toward the functional specification. When the first write of a day was a rise in balance, the day's lowest balance used to be recorded as the new, higher balance. It is now the lower of the balance carried into the day and the new one, as the specification asks. Before, that result depended on whether something else had refreshed the record earlier that day. This divergence was found and closed: the same holding now gets the same tier whatever ran first. The effect is at most one day of the look-back, and only in the stricter direction.

A differential fuzz test drives the same tier reads (the effective tier and discount, the tier explanation and the lender's entry reading) over random balance histories. It runs them against today's rule with a refresh before every change and requires equality. It runs them against today's rule as driven and requires the new rule to be never more generous. Two cross-network tests cover a holder who withdraws everything: in one the other networks receive tier zero at once, in the other the first delivery fails and a later refresh delivers it.

Closes #4184.

_Committed 2026-12-07 18:53 UTC (f6e97ba4b)._
<!-- assembled-fragment: 4184-tier-record-writes-only-changes.md sha256=2520c06aeacf2c0476addbe520f72a14d67f17d7f0ef9c121db7606c91fafcea -->

## Thread — Forced sale waterfall moved into its own library (PR #4318)

The four-way division of a forced sale's proceeds (the caller's incentive,
the lender's side up to the debt, the treasury's handling charge, and the
borrower's extra) moved unchanged out of the forced-sale facet into a small
pure library, `LibForcedSaleSplit`. The facet still resolves the caller's
incentive rate and reads the handling-fee setting, then hands both to the
library.

Nothing a user or keeper sees changes: same order, same rounding, same
figures, same events. The move exists so the order can be proved on its
own: the machine-checked proofs of #4188 check this library directly, and a
proof over a pure function is far smaller than one over the whole sale.

Advances #4188.

_Committed 2026-12-07 18:53 UTC (f6e97ba4b)._
<!-- assembled-fragment: 4188-forced-sale-split-library.md sha256=8618181590986fa213c85eaeeb41a6bd296f62f0c7d1cd15991ceca5f6246dde -->

## Thread — Machine-checked proofs of four money rules (PR #4318)

Four rules about how money moves are now proved by a symbolic checker
(halmos, with the z3 solver) over the real contract code, rather than tested
on chosen examples: a vault pays out for a loan at most what it holds for it;
a loan closes once, and its borrower claim pays at most the collateral lien
it stood on, a lien is released once and a released lien arms no claim; a
forced sale pays the caller's capped incentive first,
then the lender's side up to the debt, before the treasury's handling charge
and the borrower's side; and every fee rate stays within its coded ceiling
for every setting the setters admit.

Three of the rules are proved by induction: the starting state holds the
rule, every function that writes the value keeps it, and a static check in
the run script confirms those functions are the only writers in the source,
so a new writer fails the run. Each proof states its bounds and what it does
not prove; the docs page `docs/procedures/Proofs.md` lists them together.
Amounts (fees, incentives, the claim amounts the repay, preclose,
liquidation and sale steps set) are covered by the tests, not by the proofs:
a rate times an amount is beyond the solver, and the rates are proven. Also
not proven: that each outflow path calls the lien guard. The property first
named on the card, that no claim row is paid twice, does not hold of the row:
three steps re-arm a borrower claim from the live lien after a terminal, so
the bound is the lien, which is what is proven. One writer for claim rows is
refactor work.

Each rule has a recorded mutation, a patch that breaks it in the source; the
run applies each one and requires its proof to fail, so a proof cannot go
quietly vacuous. The proofs run in their own CI workflow (not the fast lane)
with halmos pinned by hash, on contract changes, nightly and on request. No
contract source changes in this PR.

Advances #4188.

> Caveat: halmos 0.3.3 cannot track mapping slots the compiler folds into constants across an external call; proofs keep loan ids open for that reason (documented on the docs page).

_Committed 2026-12-07 18:53 UTC (f6e97ba4b)._
<!-- assembled-fragment: 4188-money-rule-proofs.md sha256=3d372608452c7a8982fd805a0b9370b84e4d4320da6109b7c323662c2a234e1f -->

## Keeper — the fee relayer for signed safety steps, intake and machine side

A position holder will be able to sign one typed message for one safety step
on one loan (repay, add collateral, or claim into the vault) and have it sent
by someone else. This change builds everything off chain except the call
itself: the shared admission rule, the agent's intake route and queue, and the
fee relayer that sends a queued message and pays its network fee. Design:
`docs/DesignsAndPlans/SignedSafetyStepDesign.md`. Advances #4201.

The agent takes a message at `POST /safety-step`, checks its shape,
recomputes its digest, checks the signature with the shared off-chain rule (a contract wallet's
through a read call), its deadline (at most an hour ahead) and that its nonce is unused,
and queues it. A signature wrapped for an account that is not deployed yet
(EIP-6492) is accepted only once the account has code on that network: the
wrapper is removed and the inner signature is checked and queued, because the
contracts read only that one. Before then the intake answers that the account
is not set up on this network yet. It is metered per address of origin and per signer, and stores
no address of origin. It refuses to queue, saying the relayer is not running,
unless the relayer reported itself armed on that network in the last ten
minutes, so the app never tells a holder a message is on its way when nothing
will send it. `GET /safety-step/<digest>` says where a message stands, and
`GET /safety-step/status` shows the relayer's address, balance, today's spend
and limits per network.

The relayer is a separate service on the keeper machine, built from the same
attested bundle, with its own env file, key and lease; the keeper never holds
its key and it never holds the keeper's. Each run it re-checks a message with
the same rule the agent used, simulates the call, and refuses one whose fee
would pass the per-send cap, today's cap, the balance it keeps, or the
signer's daily count. It records a reservation in its private spend ledger
before sending, and settles each send from its receipt. A send whose record
was lost is concluded only after the message's deadline, from its nonce.

The service is installed with every kit and enabled by no one; it ships
disarmed (`SAFETY_RELAYER_ENABLED`), sends nothing on a network without an
operator-set limits row, and sends nothing at all until the safety-step facet
exists and its interface is bound from the compiled facet. Runbook:
`docs/ops/KeeperMachine.md` §4b.

> Caveat: no message can be sent yet: the facet is not built, so every network reports itself unbound and the intake refuses to queue. Binding the interface and the permissionless-steps rows follow the facet.
> Caveat: clearing the off-chain databases in a restore resets the day's spend and each signer's count, so on that day the relayer may spend up to one more day's limit.

_Committed 2026-12-07 02:18 UTC (95cc1f3fb)._
<!-- assembled-fragment: 4201-signed-safety-step-relayer.md sha256=7b70596854fb4005bc16837f7e0c15f2513de0bc56c88d1c8cd9aa027363017b -->

## Keeper — the feed registry service (#4228)

Each chain's feed registry now has a service that keeps it in step with the chain's reviewed bindings file. Once a day, for every chain whose installed release carries a bindings file, it reads Chainlink's directory for the chain, compares the bindings with what the registry holds, and proposes the adds, changes and removals that a proposer may make. Every proposal records the hash and date of the directory file it was checked against, waits the registry's delay in public, and can be vetoed by the Pauser Safe in that time. The service executes its own proposals once the delay has passed and withdraws any of its own that the plan no longer makes.

It proposes only low- and medium-category price entries. A high, new or custom category is reported for the owner, and rate entries are never touched. A change or removal of a token with open loans is reported for the multisig instead of proposed; an add goes ahead, because a loan's liquidity is fixed when it opens. More than three removals on one chain in one run are all held for a person. A binding the directory no longer agrees with is never proposed and its registry entry is kept, and the report asks for the bindings file to be re-drafted. A change the Safe vetoed is never proposed again.

The service runs on the always-on machine beside the keeper, with its own key, env file, memory cap and units, from a named commit on main. It ships disarmed: nothing runs until the owner appoints its key as a proposer on each chain and an operator enables its timer. The steps are in `ops/feed-registry/README.md`.

Closes #4228. Advances #2880.

> Caveat: where the service runs for mainnets is the same open question as the sanctions services' host (#2443). The Polygon RPC variable, `RPC_POLYGON`, is a new name. BNB Chain has no bindings file yet, so the service never runs there.

_Committed 2026-12-07 02:18 UTC (95cc1f3fb)._
<!-- assembled-fragment: 4228-feed-registry-service.md sha256=e5846dfb7dcb01e6f912c3ed644df38c7e4c7fb4273f62827e75e900f99999d6 -->

## Vault-to-vault wording, and the Terms start again at version 1 (#4305)

The app, the website, the share images, the public data API's description, the
icons' descriptions and the repository's own descriptions no longer call
Vaipakam a "peer-to-peer" or "P2P" lending platform, and no longer say
"person-to-person". They describe it as non-custodial, vault-to-vault lending
and borrowing at a fixed rate and term that the lender and borrower agree, with
no pool and no middleman. The app's ten editions say the same thing in their
own words. The website's search no longer matches "p2p".

A new check in the app, website, alpha05, agent and indexer typechecks refuses
those words, including the translated forms the editions used, so they cannot
return.

Because the platform is prelive, the Terms of Service start again at version 1
with the fresh deploys. Version 1 is the last test edition's text with one
change: its opening line now reads "a non-custodial, on-chain protocol for
vault-to-vault lending, borrowing and NFT rental". The test editions 1 to 4 are
no longer served; git keeps their texts. The rules that keep a published
version frozen are still tested, against sample versions. The testnet deploy
plan now names version 1, and the governance runbook states the order for a
fresh deploy: the website serves version 1 first, then the chain publishes it,
then the chain's record is read back.

_Committed 2026-12-07 02:45 UTC (a2fd8b31a)._
<!-- assembled-fragment: 4305-vault-to-vault-wording-terms-v1.md sha256=45fceaefb15f0c8daf635c66db8233ec97ec7909b66fa8e70393cda385a183fe -->

## Thread — Vault wording sweep on the website and the app (PR #4312)

The website and the app now use one vocabulary for the vault. Assets are
"added to your vault", never "deposited": the Vault page's controls, the
VPFI page, the activity labels, the error meaning for a wallet with no
vault and every edition of the website's navigation say so. Function and
event names keep their own spelling. The vault is "your own vault" and is
never described as custody; the only custody words left are
"non-custodial" and "self-custody".

The website no longer promises safety. The hero reads "Fixed Rate. Fixed
Term.", the security section describes how each layer is built and says
it does not remove smart-contract, price or market risk, and the KYC lines
are gone from the hero, the footer and the security cards. The English
overview, both user guides, the whitepaper and the admin runbook follow
the same rules. The overview's minimum-holding note for a fee-discount
tier is corrected (the tier starts to count after a short holding period,
not at once). The whitepaper no longer says the treasury may place assets
in outside venues, which was retired before launch, and the guides no
longer quote the retired "$1M pool depth" liquidity test.

The logo lockups and the share banner read "Vault-to-Vault" with hyphens,
and the banner's "Secure Vaults" line now reads "Your Own Vault".

The lender-side fee is now called the "interest fee" in every locale, and
each page defines it at first use as the platform's share of the interest a
lender receives. A lender's interest is called interest, not earnings. The
website's alerts card names only the channels that can send today, Telegram
(free) and Push (paid only with the wallet's consent), and only the alerts
sent today; the "platform-funded SMS and email" line is gone, because no SMS
or email sender exists. The public admin settings page drops its KYC
section, and its sanctions entry is now the setting alone; the list's
operational setup moved to an operations file the website does not mirror.

The positioning-words check, already run by every app's typecheck, now
also reads the English copy (the locale files and the English pages) for
"deposit" used for the vault, custody words and "secure", "trustless",
"risk-free" or "guaranteed" in a heading, so the wording cannot drift back.

Closes #4310

> Caveat: the translated user guides, overview and some long translated strings still carry the older words; they are listed on the PR for a translation top-up.
> Caveat: contract names and code comments still say "yield fee" until the refactor.

_Committed 2026-12-07 04:04 UTC (fd2f6bd62)._
<!-- assembled-fragment: 4310-vault-wording-sweep.md sha256=df6e12b81330776610879d570b0be520311e4c2b5d64387a8285f19db8f67dd0 -->

## Thread — Sanctions banner points to support for a mainnet list

On a mainnet the app screens against the platform's own sanctions list, and
on some networks that list also checks a secondary screen. When either flags
a wallet, or the sender it declared during token recovery, the banner used to
tell the user to contact "that list's provider", which it cannot name and
which on a mainnet is the platform itself. It now says the wallet (or sender)
is on a sanctions list this network screens against, and gives the support
address, support@vaipakam.com, for a flag the user believes is an error. The
test-network lines are unchanged. The banner still names no provider.

Advances #4319

_Committed 2026-12-07 16:07 UTC (7274ebf36)._
<!-- assembled-fragment: 4319-sanctions-banner-support-contact.md sha256=4fc5a215f7e7ff6fd612b2eeb4d5e9eca30447f4c3ba362f4c52f84f52bf809c -->

## Keeper — sanctions list freshness alert (#4319)

The keeper has a new read-only pass that watches each network's own sanctions list and tells the operator chat when it has fallen behind OFAC. It never sends a transaction. It ships disarmed: it runs only when the keeper is armed and `SANCTIONS_FRESHNESS_ALERT_ENABLED` is set on the machine.

Once an hour, for every network whose deployment records a sanctions list, it reads the publication the list was last built from: its date of issue, its hash and the update number. It also reads how many additions and delistings from that publication are still outstanding, and whether the Diamond actually screens against this list. On a testnet the list is a rehearsal list the Diamond does not screen, and the alert says so.

There are two alerts, each on its own key. A stale alert fires when the recorded publication is more than nine days old, or when the list has never been updated or records a date that cannot be read. OFAC does not publish on a schedule, so this alert asks the operator to check whether a newer publication exists. It does not claim that one does. A part-applied alert fires when a publication has had additions or delistings outstanding for more than a day. Additions wait on the adder; delistings wait on the remover.

The list does not record when a publication's first batch landed, so the keeper keeps its own record of the first run that saw it part applied, in its private database. The alert states that time as a lower bound. While a condition holds, its alert is sent again every twelve hours, and one recovery message closes it once it clears. A network whose list cannot be read is reported in the run line, and its alert state is left as it was.

Closes #4319

> Caveat: the part-applied time counts only from the keeper's first run that saw it, so time before that run, or before a restore cleared the record, is not included.

_Committed 2026-12-07 16:31 UTC (46b56aa31)._
<!-- assembled-fragment: 4319-sanctions-freshness-alert.md sha256=7f57375e35c4d0e0f300529c50c62ae0e71b310034094702ea043a9b75b8caee -->

## Keeper — a stalled pass sends nothing once its lease lapses, and a new holder settles the nonces first (PR #4331)

The keeper's one-runner lease used to stop a second runner from starting
ticks, but not a pass that outlived the lease from finishing. A pass stuck on
a slow network call for more than ten minutes could still sign and send after
another runner had taken over, on the same key. This is the groundwork for a
standby keeper host that signs with the same key and takes over by itself.

Now every pass is fenced by the claim its tick made. Before each signature the
pass renews the lease, and only if the lease is still its own: the same runner,
the same acquisition, not yet expired by the database's clock. If not, nothing
is signed. Before each broadcast at least five minutes of the lease must
remain, measured on the machine's monotonic clock from when that renewal was
issued; otherwise the signed send is discarded and its nonce released.

A runner that starts a new acquisition settles the key's nonces on each
network before its first send there. It reads the counts from at least two
RPCs (the network's own and the new `NONCE_CHECK_RPCS` setting), clears the
record of nonces already mined, and fills every nonce the old holder may have
reserved but not sent with a zero-value transfer to itself. Until a network is
settled the keeper signs nothing there and the operators are alerted. The
state is kept in the keeper's private database (migration 0018), so a restart
during a takeover still finds it pending.

Because such a fill can replace a transaction the old holder sent, every wait
for a receipt now refuses a receipt that belongs to a replacement. Before, a
cancelled send would have read as landed.

The second machine itself runs only after a testnet failover drill.

_Committed 2026-12-07 16:05 UTC (de53cb304)._
<!-- assembled-fragment: 4320-keeper-lease-fence.md sha256=9cb2f50349e4f099f2ca1d58a71c91c9cd7c60d0886397776d9966a83db52d6b -->

## Indexer, agent and app — network fee before you send (PR #4330)

On Ethereum, a step in the connected app that opens or changes a loan now stops once before the wallet prompt on a short card. The card states the loan amount and the step's estimated network fee three ways: in the network's coin, in the unit of account, and as a share of the loan amount. It says nothing has been sent yet, that the figure is an estimate at the current fee level which can change before the transaction is confirmed, and it checks the estimate again every 30 seconds while it stays open. Continue goes on to the wallet; Cancel sends nothing.

The estimate is taken from the exact transaction about to be sent, after any token approval and, for an accept, after the user has signed the terms, because the network refuses to estimate a step whose approval or signature is still missing. For an accept the card also says the signature works only from the user's own wallet and only until its stated time, so stopping there leaves nothing to undo. When the network refuses the estimate (the offer was taken, the price moved), the card shows the reason and no fee, and Continue stays unavailable. A part it cannot read (the coin's value, the share) is said to be unread, never filled in.

Whether the card shows is a per-network setting in the app's chain list: on for Ethereum, off elsewhere, where the fee is small and the card would only add a tap; there the wallet shows the fee as before. The Help page lists the setting for every network. Where the card shows on a network that also charges a data fee for posting to Ethereum, it says the figure leaves that fee out. The card states facts only and suggests no other network, size or timing.

The steps covered are the accepts (including a signed order fill and a rental), a desk match, repay and partial repay, adding and withdrawing collateral, early close, obligation handover, offset, the periodic-interest settlement, the direct loan sale, the default trigger and the batch close-out. Funding or withdrawing a loan's payment reserve moves the user's own money and is not covered.

> Caveat: there is no Ethereum deployment yet, so the card is proved by component tests on chain 1 and by a test with the setting off; the live review happens on the first Ethereum deploy.

Advances #4321 (the two app rows; the launch-wave row is governance's).

_Committed 2026-12-07 16:37 UTC (fcc9e0084)._
<!-- assembled-fragment: 4321-network-fee-before-send.md sha256=a2c123fad9d2e4b4e2c03ba8b2caa89673f2742341b34e75458788c0592c4ee7 -->

## A switch for new passkey accounts (alpha05 and the agent)

The operator can now stop alpha05 from offering new passkey accounts without rebuilding anything. The switch is one setting on the agent service, read by the app each time the passkey dialog opens. Unset, it stays as before: new accounts are offered.

When the switch is off, the dialog no longer shows "Create a new passkey account" and says that new accounts are not offered here for now, as a setting of this service. If the app cannot read the switch, it offers no new account and says it could not check. A misspelt setting also reads as off.

The switch never touches an existing passkey account. Continuing with a known account, finding one with a passkey, resuming one that was set up and funded, signing, relays, the any-wallet route and the way out all stay as they are. The relayer keeps its own separate switch.

_Committed 2026-12-07 15:47 UTC (a8f104154)._
<!-- assembled-fragment: alpha05-passkey-signup-switch.md sha256=97e084ada86089655c13c68a762144581ccba1f1d5b6964e89b64a1514c9059c -->

## Revised logo and share banner (alpha05 and the website)

The horizontal logo in alpha05 and on the website, and the website's share banner, are replaced with the revised brand files the owner approved on 2026-12-07. The logo keeps its navy version for light backgrounds and its white version for dark backgrounds, chosen by the page's theme as before. The banner carries the tagline "Vault-to-Vault" and the line "Fixed-Rate Loans · NFT Rental · Your Own Vault". File names are unchanged, so no page code changed.

_Committed 2026-12-07 10:13 UTC (9d0539986)._
<!-- assembled-fragment: brand-2026-12-07-logo-banner.md sha256=adfb9726125c03e5fc623cad3da806676ca2efd02e494fca4c1730beaafd6557 -->

## Logo drawn from vector files (alpha05 and the website)

alpha05 and the website now draw the horizontal logo from the owner's final vector files, the navy version on light backgrounds and the white version on dark, chosen by the page's theme as before. The logo stays sharp at any size and on any screen. The vector files were stripped of their embedded content-credential metadata before commit, taking each from about 25 KB to under 6 KB. The image versions kept for other uses are replaced with the owner's 2400-pixel exports. The share banner is unchanged.

_Committed 2026-12-07 11:53 UTC (8cfdef846)._
<!-- assembled-fragment: brand-2026-12-07-svg-logos.md sha256=cc42e28f47372cc469ebb8e3549032e98a5f4abb3fb8d90172769b75fe8057c3 -->

## Keeper — Auto-lend rolls and re-commits for aggregator adapters

The keeper's roll pass now serves slot loans owned by an aggregator adapter.
An adapter cannot grant the platform's keeper delegation, so sending its
roll or re-commit straight to the platform was refused. The pass now asks
which loan owners are adapters and, for each, who the adapter's keeper is.
Where this keeper is that keeper, a repaid loan is rolled through the
adapter's own roll step and an open loan's held payments are re-committed
through the adapter's own re-commit step, with the same value-to-gas and
pause checks as before. An adapter another keeper runs is left to it, and
an owner whose answer could not be read waits for the next run; the pass
summary counts the first.

The re-commit still runs only while its arming flag is set, as before.

_Committed 2026-12-07 02:18 UTC (95cc1f3fb)._
<!-- assembled-fragment: keeper-adapter-roll-route.md sha256=259d1292b1881598c3792e55d9c78c91eab8d598bb3627a10c06a32f9fe9f857 -->

## Rate reference thread — outside-source reads in the price guard, hardened

This change follows the price guard's safe read. Every outside source the oracle code asks now goes through that one read. Each call has a fixed gas bound, at most the length the caller expects is copied, and every word is checked. Any other reply is a failed read, and the read that asked never reverts because of it.

Tellor is read in the shape its deployed oracle answers with: a found flag, the value and its time. A reply in any other shape counts as no information. When a new Tellor source is set, the check accepts that shape, either with a reading or with nothing found.

The rate readers now use the same read: the per-second utilisation market reader, the annual-rate reader and the vault-share reader. A market or vault answering in another shape gives no rate. The vault-share reader refuses by name, and the guard reads that refusal as no rate. The feed registry's checks on a newly proposed feed copy only the reply length they expect.

A new pre-deploy check (step 1g2) reads the oracle code's syntax tree. It refuses three things: a `try` on an outside call, a high-level call on a converted address, and a raw call outside the safe read. The few calls to the platform's own code are listed, each with its reason.

Tests now cover every kind of secondary source and each rate reader. The bad replies are short, of another shape, with a bad offset, huge, or a revert. Each one reads as a failed read, the price still stands, and another source still agrees.

Advances #4003.

_Committed 2026-12-07 18:53 UTC (f6e97ba4b)._
<!-- assembled-fragment: price-guard-outside-reads-hardened.md sha256=6644c93b252ff5a5194f78d5b4d59d2d786db8c70e6bbc90c70a416cfe035758 -->
