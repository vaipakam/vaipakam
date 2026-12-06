# Release Notes — 2026-12-02

The third batch wave landed as one change (#4143). Each vault now keeps its own balance record. An open offer's money and rights follow its position token. Everything a user is owed now lands in their vault, and only the owner's Withdraw reaches a wallet. The internal match pays its submitter a fixed 1.5% of each leg, and the keeper keeps a record of which loans can be matched. Lenders gained new figures: how long their offers took to fill, the share of Auto-lend money lent, and a Rate Desk view of money waiting to lend on each pair and term. The alpha05 site added passkey sign-in, a private loan shared by link, and rules for passkey owners and the recovery address. Off-chain signature checks now accept accounts that are not deployed yet. User copy no longer uses leverage wording, and the testnet deploy plan no longer arms the backstop.

## Secured vault — each vault keeps its own balance record (Stage B3 part 1)

A user's vault now keeps the record of its own balances. For each holding it keeps three figures: what the platform put in, what is held under liens, and what is held back for the owner's queued payouts under protected account mode. Before, the platform kept these figures in its own storage and the vault trusted them. Now the platform books every change through one entry on the vault, and reads the figures back from the vault. The Diamond's three old figures are retired. They keep their storage places under declared retired names and nothing reads or writes them.

The record's code is a separate contract that the vault calls with delegatecall. It has its own storage namespace, a layout-guard root and a size test, because the vault code itself is close to the size limit. The vault's own withdrawal check reads the same record. So the owner's free balance and the figures the platform checks come from one source, and they cannot drift apart.

Booking a lien now means a call into the vault, which made two facets grow. The early-withdrawal facet's lien bookings go through one shared call site, and its split is tracked separately. The refinance facet's carry of the collateral lien, and its reservation of the old lender's proceeds, now run as self-calls to the collateral-lien host instead of being inlined. So the refinance facet and the collateral-lien host must be refreshed together.

This is a fresh-deploy change. A Diamond with open liens cannot be moved onto it in place, because those liens are in the retired figures and the new vault record would start empty.

Advances #3379. Later parts add signed terms at openings, vault-to-vault payments with receipts, and the order check, as the outflow policy design describes.

> Caveat: the depository holding and the Diamond pass-throughs that read it stay on the Diamond until part 3 (receipts).

_Committed 2026-12-02 00:39 UTC (88cfe45cb)._
<!-- assembled-fragment: 3379-vault-balance-record.md sha256=e7ff4b012879d444e9e76f90fd0eba534a9cb88fa39dc67ce1d49d1e45f2ec08 -->

## Keeper — standing instructions run over borrowings

The keeper gains a standing-instructions pass built on the borrowing form of the instructions (Borrowing A). A borrower's top-up and payment instructions are set on a borrowing, and each runs as one walk over the borrowing's loans: the top-up walk lowest health factor first, the payment walk over ended-period interest and due repayments in the order each fell due. The pass has two steps, each behind its own arming flag, `STANDING_TOPUP_ENABLED` and `STANDING_PAYMENTS_ENABLED`, as well as `KEEPER_ENABLED`. Interest and repayments are one step with one flag, as the borrowing design asks.

Every minute, the pass reads the borrowings the indexer's ledger of instruction settings names, and for each one asks the contract for its own plan of both walks, the same plan the walks carry out. A walk is sent only when that plan moves something. A walk that would only record skips (an empty or short reserve, a locked account, a moved token, a missing price) is not sent, because it would cost gas and change nothing; the run's line names each loan it holds and why. A walk that lands having moved nothing, for a reason the plan could not see, is held for thirty minutes before it is tried again.

The caller chooses nothing and receives nothing: the borrowing's settings, its loans and the owner's reserve fix every amount and the order. Every call is simulated first, and each step keeps its own share of a run's sends, top-ups first.

The permissionless-steps ledger now names this pass behind the two walks. The prune of a borrowing's list stays a recorded gap: every add prunes first and every walk skips a loan that no longer counts, so a keeper prune would buy nothing.

The pass ships disarmed. Arming either flag is the owner's call.

Advances #3681.

> Caveat: the per-loan pass's borrower alerts (a reserve that will not cover the next payment, a top-up that ran, a recorded skip) and the published per-network list of armed steps are not part of this change; both return with their own change.

_Committed 2026-12-02 00:39 UTC (88cfe45cb)._
<!-- assembled-fragment: 3681-keeper-standing-instructions-borrowing.md sha256=13c52a8acc6ddcc7c6d51d569d402cce4f99b1edd49558ec8fa466a1372a52b8 -->

## Open offers — the offer's escrow and its rights follow its position token (#3744)

An open offer has its own position token, and whoever holds it when the offer fills takes the loan position. Its escrow and its rights now follow that holder too (owner decisions of 2026-11-18 and 2026-11-19). Whoever holds the token cancels the offer, changes its terms, lowers its size, arms its price guard, stages it, chooses its keepers and lowers a collection offer's loans. The rule is written once and served by one host, `OfferBookFacet.requireOfferHolder`, which every facet asks. Anyone may still clear an expired offer, an offer whose route is dead, or an offer of a recovered account, and the holder's controller may cancel once a protected-account replacement retired the holder.

Everything an offer returns goes to the vault of the token's holder as free balance: a cancel, an expired-offer cleanup, a downward size edit, a collection offer's released backing, a match's unused collateral or closing remainder, and a direct accept's unused collateral. One host (`OfferCancelFacet.refundOfferEscrow`) does this for every step, and the outflow policy reads the holder from the token, so no step names a payee. While the creator still holds the token nothing moves: the escrow becomes free in the creator's own vault. Raising an offer pulls more from the creator's wallet into the creator's vault, so only the creator, still holding the token, may raise it.

A step someone else triggers is never blocked by a holder who cannot be paid, such as a sanctions-flagged wallet with no vault. The amount then stays in the creator's vault, reserved for the token so the creator cannot take it, and the token's holder collects it with `collectOfferRefund`. `OfferEscrowReturned` names the holder for a return that reached their vault, and `OfferRefundHeld` names them for one held for collection, so a held refund is never shown as paid; `OfferRefundCollected` records a collection.

A caller without the right is refused with `NotOfferHolder`. A cancel of an accepted or sold offer is refused for that before it asks who is calling. The cancel refusal `NotCreatorOrNotExpired` keeps its name for the decoders that read it, but its first field is now the token's holder. The rule and its reasons are in `docs/DesignsAndPlans/PositionSaleStateGuardDesign.md` §3.10.

At the fill, the holder of a borrower offer's token is the borrower. The net principal goes into the holder's vault, the initiation fee's hold discount is the holder's, and a holder that is sanctions-flagged or has not accepted the Terms in force makes the offer unfillable. The accept preview reports `SanctionedOfferHolder` or `TermsNotAccepted`, and the match and intent previews report `OfferHolderFlagged` or `TermsNotAccepted`. An offer's Full-tariff consent is now given by the token's holder, recorded with that wallet (`OfferFullTariffConsentBy`), and counts only while that wallet holds the token; after a transfer the fill runs on the standard tariff, and the VPFI is only ever drawn from the consenting holder's vault.

The loan's opening event now names both parties of each side. `LoanInitiated` keeps the loan record's lender and borrower (the wallets whose vaults fund the principal and hold the collateral) and adds `lenderHolder` and `borrowerHolder`, the wallets that take each side as the loan opens. When an offer's token changed hands before the fill, the borrower holder is the wallet the principal was paid to and the one that paid the opening fee, so an activity statement can credit it by name. The two are equal on every fill whose offer token never moved.

For an NFT rental, the use of the rented NFT is the borrower position holder's too: it is recorded for the holder at the fill and again at each daily or partial rent deduction, never for the creator whose vault funded the prepay.

The same holds for the lender side of a match: the new loan's lender position goes to the holder of the lender offer's token, whole or slice by slice, and a collection offer's slices go to the holder of the collection offer's token. The creator's vault still funds the loan and stays recorded as the funding vault. A flagged or Terms-stale holder makes the match refuse (`OfferHolderFlagged` or `TermsNotAccepted` in the match preview), and a match whose two sides would belong to one owner is refused as a self-trade.

A refinance request is the exception: it stands only while its creator holds both the loan's borrower token and the request's own token, each unmoved since the request was posted. A moved request token ends the request everywhere (accept and match refuse with `RefinanceRequestTokenMoved`, both previews refuse, and the loan is no longer held); its creator cancels it, a fresh pledge stays in the creator's vault, and the request's payoff permit is dropped with the cancel. `OfferCanceled` and `OfferModified` now also name the caller (`by`), since the holder may not be the creator.

A Full-tariff consent on an offer is recorded with the offer token's transfer count, so any move of the token, including a round trip away and back, lapses it; the fill then runs on the standard tariff. The accept and both previews (direct accept and standing intent) apply one KYC rule to the creator, the offer token holder and the counterparty, and the intent preview screens the holder for sanctions as the fill does, and the proceeds of a pre-loan collateral sale land as free balance in the holder's vault, withdrawable like any other holder payout.

_Committed 2026-12-02 00:39 UTC (88cfe45cb)._
<!-- assembled-fragment: 3744-offer-escrow-follows-holder.md sha256=1a1000671d6b19d69688d0fd51f361f228360d828c9ad65cb58978faeea66914 -->

## Notifications — a loan opening tells the offer's creator when another wallet holds the side

An open offer's rights follow its position token. When that token changed hands before the fill, the loan opens for the wallet holding the token, while the principal comes from the creator's vault (a lender offer) or the collateral stays locked in the creator's vault (a borrower offer).

Each side's holder still gets the "Your loan is now active" notice. The creator now gets one too, worded for what happened: a loan opened from the creator's offer, either lent from the creator's vault or with its collateral locked there, and another wallet holds that side. The notice carries the loan's terms like any loan-opened notice. When the token never moved, nothing changes: each wallet gets one notice.

The connected app shows the two new notices in English and the nine translated languages.

Advances #3744.

_Committed 2026-12-02 00:39 UTC (88cfe45cb)._
<!-- assembled-fragment: 3744-opening-notice-record-party.md sha256=ddd0cb0fe47e422e672845b37c84273de71cd759a593ebb8b83e36e6fedfc33a -->

## Activity statement — a loan's opening is credited to the side holders

An open offer's rights follow its position token, so the wallet that holds a side when the loan opens can differ from the wallet that created the offer. The opening event now names both, and the statement reads the holders where they are the ones who pay or receive: the borrower side's holder is shown receiving the principal and paying the opening fee, and each side's holder is shown paying its fee tariff in VPFI. The principal lent still leaves the loan record's lender, whose vault funded it. The activity feed lists the opening for both holders too.

When the token never moved, the holder and the record party are the same wallet and nothing changes.

Advances #3744.

_Committed 2026-12-02 00:39 UTC (88cfe45cb)._
<!-- assembled-fragment: 3744-statement-opening-holders.md sha256=40cb9011b5578672c7cd5daf2b23721073adf1418291ac47061240c2802bb71b -->

## Thread — Everything a user is owed lands in their vault; one Withdraw reaches a wallet (#3745)

The platform now has one rule for where it pays a user (owner decision of 2026-11-19, design in `docs/DesignsAndPlans/PayoutDestinationRuleDesign.md`). What a loan, an open offer, a reservation or a lock releases goes into the entitled account's vault as free balance. Only the owner's own Withdraw, or the release of a queued protected-mode payout, takes it to a wallet. So one action behaves the same for every account, and a step someone else triggers never pushes tokens at another person's wallet or opens a queued payout on their account.

The outflow policy gains an own-balance release. It is used when the amount is already in the entitled account's vault under a lien or a reservation: Auto-lend capital taken back, a loan reserve taken back, a prior seller's interest, and a sale vehicle's collateral. The caller first drops the lien or reservation by exactly the amount. The policy then checks that the vault holds it unencumbered and credits it to the free-balance ledger. Nothing moves, so no payout queue applies, and the credit never lifts the ledger above what the vault holds unencumbered. One `VaultOutflow` event records each release, with the account's own vault as the destination.

A taken-back loan reserve is released into the depositor's own vault, not paid to the borrower position's current holder. The depositor funded it, and the reserve does not travel with a position sold since. A prior seller's interest keeps its collect step (`claimAsSeller`), now into the seller's free balance: the reservation keeps the seller's own sanctions screen at collection rather than at whoever paid. A recovered account's capital and reserve can still be released by anyone, for the recovery sweep; the separate wallet branch for that case is gone because no release reaches a wallet.

The entry names `withdrawLenderIntentCapital`, `withdrawLoanReserve` and their events are unchanged, so callers and the indexer keep working; their meaning is now "take back into free balance".

Rewards, salary and the VPFI exit follow the same rule. An interaction reward is always credited into the claimant's vault, whoever the claimant is; the `Wallet` venue is refused, and a credit that cannot complete reverts the claim so the reward stays claimable (there is no wallet fallback any more, and the vault is created if the claimant has none). A salary stream's vested amount is paid into the beneficiary's vault. The VPFI exit (`withdrawVPFIFromVault`) is now the one Withdraw for the VPFI token, with the same bound, pause rule and protected-mode queue as every other withdrawal; its name and event are unchanged.

A user can collect and withdraw in one transaction. Inside a batch (`multicall`), the free-balance ledger counts what the batch credits to the caller, per asset, less what it debits. A last item `withdrawCredited(kind, asset, tokenId)` withdraws exactly that, never more than is withdrawable now, through the ordinary Withdraw. Outside a batch it does nothing. The figure only sizes the withdrawal and grants nothing.

A new build check (`check-wallet-payouts.mjs`, pre-deploy step 1d3b) allows the two wallet doors of the outflow policy only from the one Withdraw and the protected payout queue's release, and lists every direct push of value with its reason (a liquidator's or keeper's bonus, the admin's treasury claim, a credit into a vault).

In the connected app, cancelling or cleaning up an offer, lowering an offer's amount, and taking back Auto-lend money not lent now say where the money goes: it is freed in the vault as the account's own funds, free to withdraw. The finish card measures it from the protocol's own record of the release, and it names the token holder's vault when the offer's token has changed hands. These steps no longer show a wallet or a protected-mode queue as the destination.

_Committed 2026-12-02 00:39 UTC (88cfe45cb)._
<!-- assembled-fragment: 3745-payout-destination-rule.md sha256=817f068feade9983b0b19155534a0e4d640985180ffd98e659f978f8f28d76f0 -->

## Activity statement — an internal match that clears interest is counted once

An internal match pays a loan's unpaid interest and late fee first, and books that part as an ordinary interest payment, with the treasury share and any seller claims, before it pays the rest of the leg as principal. The statement used to show the interest row and also a match row for the whole leg, so the interest appeared twice: on a debt of 1,000 carrying 100 of interest and a 10 treasury share, the lender saw 1,000 of match proceeds plus 100 of interest, where 990 arrived.

The match's rows now state only the principal part. The lender sees 900 of match proceeds and 100 of interest with its 10 fee, 990 in all, and the borrower sees the debt the match settled less that interest beside the interest row. Only the interest the match's own leg booked is taken off, never another payment in the same transaction; where more than one such booking is there, the row states no figure rather than guess one.

Advances #4103.

_Committed 2026-12-02 00:39 UTC (88cfe45cb)._
<!-- assembled-fragment: 4103-statement-match-interest-once.md sha256=b57d2c5970d08a5704f1f55dc72942ad237cedaa69e4a0c920c911c42ec32270 -->

## Activity statement — an offer's set-aside amount that follows its token

When an offer's position token is held by a wallet other than the offer's creator, returning the offer's set-aside amount moves it from the creator's vault into the holder's. The statement now shows that move on both wallets: the creator's row states what left its vault, and the holder's row states what arrived in its vault, each with its own figure. A return inside the creator's own vault, while the creator still holds the token, moves nothing between wallets and is not a row. An amount held for the token because its holder could not be paid stays in the creator's vault and is stated when the holder collects it. An offer's Full-tariff consent is a setting and moves nothing.

The connected app shows the two new row kinds in English and the nine translated languages.

Advances #4103.

_Committed 2026-12-02 00:39 UTC (88cfe45cb)._
<!-- assembled-fragment: 4103-statement-offer-set-aside.md sha256=89ed609585bc34500ceb18c1b751c9049e40a365ed6dac4e17cd6076a5e0542d -->

## Contracts — a match leg on a fallback loan pays what a cure would pay

A loan waiting in the fallback state can take an internal match. A leg used
to pay the lender side on the fallback record's basis: the interest frozen at
entry, then principal, then the fallback bonus last. A part leg could pay some
of the bonus, and could leave a waiting loan with no principal and some bonus
still due. Its interest also reached the lender with no treasury share.

Now a leg on a waiting loan pays what a cure of that part would pay: the
interest on the loan's own clock up to the leg, then principal (with the
cure's late fee on the principal it clears, if any). It never pays the
fallback bonus. The bonus pays a lender for being closed out in kind, and a
match pays the lender in the lending asset. The interest goes through the one
interest booking every repayment uses, so the treasury takes its share at the
leg and a later cure charges only the interest the leg did not pay.

A leg that clears the interest and the principal ends the fallback the way a
cure does: the fallback record is retired, the collateral set aside for it
returns to the loan's ordinary pledge, the lender side is paid principal and
interest less the treasury's share, and the rest of the collateral is the
borrower position's claim in the borrower's vault. No bonus is paid. A part
leg always leaves some principal, so no waiting loan can be left with none.

After a part leg the fallback record describes the principal left, the frozen
interest the leg did not pay, and the bonus rescaled to the principal left.
The treasury's fallback share and its part of the collateral scale with what
is left, and nothing else. The share of the interest the treasury took at the
leg is a different fee with a different payer: it comes out of the lender's
interest, while the fallback share is the borrower's, paid from the collateral
at a close-out in kind. So the two are never netted, and the borrower's part of
the collateral gains nothing from the leg's interest share.

A match also closes a loan it leaves with a crumb of collateral that a later
match could never size: one whose value buys back no whole unit of the asset
(a token with few decimals or a high price). Such a loan used to stay open
with collateral no match could use.

This replaces the separate interest record for fallback match legs from #4096
(its event, FallbackMatchInterestSettled, is gone; it never reached a chain).
The internal match stays switched off on every chain until this is deployed.

Closes #4127.

_Committed 2026-12-02 00:39 UTC (88cfe45cb)._
<!-- assembled-fragment: 4127-fallback-match-leg-pays-like-a-cure.md sha256=f2c381dc0f97fc8126303b4757f27516e717a219767cbd272f1269ea3bff5a91 -->

## Forced close-out card: the matcher fee is never the lender's

The lender's forced close-out card used to say that whoever submits the transaction is paid a small matcher fee if the loan is settled against an opposing position. With the internal match's fee rule, a party to the match is never paid that fee, and the card is only ever shown to the holder of the loan's lender position, who is always a party. The card now says so. A match pays its submitter a fee at the platform's rate, 1.5% of the debt each part clears unless the setting has been changed. It is taken from the collateral that pays that part, on top of what each lender receives. If the lender submits the close-out themselves, no fee is taken. Another wallet that submits it may be paid the fee, and what each lender receives is the same either way.

The statement no longer depends on the wallet's sanctions check, because the reader is not paid the fee in any case. The change is in English and the nine translated languages.

Advances #4131.

_Committed 2026-12-02 00:39 UTC (88cfe45cb)._
<!-- assembled-fragment: 4131-forced-close-matcher-fee-copy.md sha256=2959233a618d2f642765d5a3dc19ec838634790ef6caa4a3b7b798522c35dc29 -->

## Contracts — an internal match pays its submitter a fixed 1.5% per leg

The fee a matcher earns for submitting an internal match is now 1.5% of the
debt each leg clears, paid from that leg's paying collateral. It was 1%. A
fee that grew with how long a match waited would teach matchers to wait, so
the rate is fixed. The admin can set it anywhere from 0% to 3% (governance
later); 0% is a real setting, and the read-out says whether the rate is the
1.5% default or was set.

The lender is paid first. When a leg's collateral cannot cover both the debt
and the full fee, the fee is cut to what is left, never the lender's share.

No fee is paid to a flagged matcher, nor to a party to the match: the lender
or borrower of any loan in it, or the current holder of any of their position
tokens. In those cases the fee is not taken at all and stays in the
borrower's vault as part of the rest of the collateral.

Every leg now emits one event stating the debt it cleared, the fee paid and
why the fee is what it is: in full, reduced for the lender, withheld from a
flagged matcher, or withheld from a party.

The gas suite carries two new budgets, a two-loan match and a three-loan
chain, each with every leg clearing principal and the fee paid.

The internal match stays switched off on every chain until this is deployed.

Closes #4131.

_Committed 2026-12-02 00:39 UTC (88cfe45cb)._
<!-- assembled-fragment: 4131-internal-match-fee-1-5-percent.md sha256=3541c63d97a6612ad7f3b01a5bf4c31a9c6f05d5ba267e4914970e798a523695 -->

## Index and statement: an internal match's per-part record

The internal match now records each of its parts separately: the debt the part cleared, the fee paid to the matcher and, where the fee is below the rate, the reason. The index files that record under the loan whose debt it cleared, and the matcher's activity shows it too, as "Internal match part settled", in English and the nine translated languages. The activity statement does not add a row for it, because the match's own record already states the same debt and fee, and stating them twice would double them.

Advances #4131.

_Committed 2026-12-02 00:39 UTC (88cfe45cb)._
<!-- assembled-fragment: 4131-match-leg-event-index.md sha256=145cee04450c6c9415d3e3800e411ef5ef8bf9e98dcda20810ad2ca1a9a650fb -->

## Local testing — the testnet deploy plan no longer arms the backstop

The owner has retired the backstop (#4137). The testnet desired-state file no longer arms the keeper's backstop fill pass on any chain. The file records why, so the deploy plan and its rehearsal leave the backstop's switches off. Neither the plan nor its rehearsal had a step that funds or seeds the backstop vault, so nothing else in them changes.

The deploy script still creates the backstop vault while it builds the Diamond, because the vault code records the backstop vault's address as fixed at build time. Removing it is contract work, which belongs to the backstop's own retirement card and not to the plan.

Advances #4137.

_Committed 2026-12-02 06:21 UTC (f558279f5)._
<!-- assembled-fragment: 4137-plan-no-backstop.md sha256=6b8c706dd0da3854bfb4bb8ab38c8833371bb8e2c887310a81ad8cd726b96d59 -->

## Keeper — internal match availability record (PR #4143)

While a liquidatable loan's LTV is below its liquidation threshold plus the priority window, the outside liquidation routes refuse it and only an internal match may close it. The keeper now measures how that window behaves: how often a match was there to be had, how often one was made and by whom, and how long a match stayed available.

It runs as the liquidator's last phase, after every network's liquidation submits and the health-factor band pass, so it never sits on the liquidation path. It reads at the block the liquidator's scan was pinned to, so it sees each loan before anything the keeper sent in that run. Every loan in the window is asked the same match preview the liquidator uses before an internal match. It is read-only and sends nothing, and it returns by the liquidator's run deadline: every chain read it makes is bounded by that deadline, and a read still unanswered then is an unread look. Inside the window, the contract's refusal that it found no match counts as "no match", not as unread.

Each stretch a loan spends in the window is one episode in the keeper's private database: when it opened and at which LTV, the looks that found a match, and how it ended. An episode ends matched (by the platform's keeper or by an outside matcher), cured, left upward into the outside routes, closed another way, or with the switch turned off. The closing route is read from the event log, from the transaction whose status change took the loan out of Active, so a partial match or partial liquidation that leaves the loan open is never taken for its close. A route not found within seven days is recorded as unresolved. A look that could not tell whether a match was there is counted as unread, never as "no match". Each run previews at most 20 loans, longest-unpreviewed first, so with more loans in the window the previews rotate and every episode is read in turn, while every open episode is still checked for its end.

Each Monday the keeper posts last week's figures for each network to the ops chat, once: episodes seen, episodes with a match available, and of those the share matched, the share matched by an outside matcher, the share that left unmatched and the share still open, plus the median time a match stayed available. The report states its limits. Every time is a look's, about a minute apart, and a loan in and out of the window between two looks is not seen.

It ships disarmed behind `MATCH_AVAILABILITY_ENABLED`. There is nothing to measure until the internal match switch is on, so it is armed with the switch. It adds keeper migration 0013. Closes #4142.

> Caveat: durations are known only to within the keeper's look interval (about a minute), and a look past the run's deadline or its 20-preview budget is unread.

_Committed 2026-12-02 00:39 UTC (88cfe45cb)._
<!-- assembled-fragment: 4142-keeper-match-availability.md sha256=1912a3ccfc7f4838470553d0cd342f7e34212e2ce10b4692eb2f03d5ab25364f -->

## Keeper — the match availability record no longer misses new loans when its look limit fills (PR #4143)

The keeper's internal match availability record reads at most 100 loans a network each run. Open episodes used to go first and could take the whole limit, so a loan that newly entered the priority window was never read while that lasted, and the weekly report did not say so.

Loans with no open episode now keep half the limit while open episodes would fill it, and either side's unused room goes to the other. Within each side, the loans least recently looked at go first. Every attempted look counts, whether its reads succeed or not and whatever they found, so a loan whose reads keep failing, or that keeps reading outside the window, cannot hold its place and starve the rest; the window's own figures still come only from looks that read. Route lookups rotate the same way, so episodes whose closing route is never found cannot hold up newer ones.

Whatever the limit leaves unread on a run is counted per network and week, and the weekly report states it: how many sightings of liquidatable loans not yet in an episode, and of open episodes, went unread, over how many looks. An open episode the limit skips stays open until a later look reads it, so its end is known only to within those looks.

It adds keeper migration 0014. It is still read-only and still disarmed behind `MATCH_AVAILABILITY_ENABLED`. Closes #4144.

_Committed 2026-12-02 00:39 UTC (88cfe45cb)._
<!-- assembled-fragment: 4144-keeper-match-availability-look-limit.md sha256=249f5a56975974b1dae3a6d19be1ca8bf5da6525895d55f6fcb9703d3c8904e7 -->

## Lender panel: the share of Auto-lend money lent, per lending asset (PR #4149)

The lender panel now also states, for the lending asset, how much of the money in Auto-lend slots was lent over the last 30 days, across all pairs. It is per lending asset and never per pair, because one lending balance serves every pair with a slot: a per-pair figure would count the same money several times. Money in offers on the book is not in it; the time-to-fill figure above covers that.

The indexer reads the market ledger once a day per lending asset, at a block the chain calls settled, and stores lent from slots and available with the block, its time and whether it was settled. One network is read per hourly run, the first still lacking that day's reading, and the reads are asked of the run's allowance before they are sent. The assets are those the ledger has reported a lending balance or a slot for.

Each day's share is lent from slots over lent plus available. The figure is the mean of those daily shares, rounded down. A day with no reading is left out, never filled in, and a reading that held no Auto-lend money has no share and is counted on its own line. Below 20 days with a share it says there is not enough activity. When the latest reading is older than yesterday it states no figure, because the missed days are not known to be quiet. The answer carries every reading, and the shared parser recomputes the share from them and refuses an answer whose stated share differs.

Advances #4145 (part 2a).

> Caveat: the readings are live contract state, so a restore of the index clears them and the history starts again; the figure reads "not enough activity" for 20 days after a restore.

_Committed 2026-12-02 05:21 UTC (0faee9ee9)._
<!-- assembled-fragment: 4145-auto-lend-share.md sha256=4d03735f2f1f13d3a6a36d3243b6c5b80e517cb14db7245f64c06b11c6857579 -->

## Statement: your own share of money lent (part 2b of #4145)

The statement page now shows, for the period you picked, how much of the money you had out to lend in each asset was actually lent. It is about your own money only. It is past facts, never a rate, a forecast or a ranking.

The figure is sampled once a day at 00:00 UTC. Lent is the principal still owed on your open loans where you held the lender side at that moment. Waiting is what the open lender offers you held still had to lend. An offer's money goes with its position token, so an offer whose token was sent to another wallet counts for whoever held the token at that moment: an offer with a range counts up to its larger amount, a collection offer by the loans it has left, and a signed offer once. Your lending balance counts as waiting only while an Auto-lend slot on that asset could fill (it stops a day before its lend-until time) and Auto-lend was on. Auto-lend counts as off until a recorded setting turned it on, as it starts on the network. A lending balance only ever backs slots, never an offer, so no money is counted twice. The share is the sum of the daily lent amounts over the sum of lent plus waiting, across the days that held either. The page shows the share, the days counted and both sums, so the figure can be checked by hand.

A day whose inputs cannot be read exactly is left out and counted by its reason, never estimated. The reasons are: the index had not read that far; a held loan has no readable opening; who held a loan or an open offer is not known exactly (more than one wallet took a loan's lender side in the same second and the lender token's transfers do not settle it, or an offer's token id was not recorded); a loan's principal is not stated by the stored events; an open offer's amount or end could not be read; and a loan's principal after an internal match was not read.

That last reason needed new data. An internal match states no principal for the loans it changes. So when the indexer handles a match it now stores the principal it reads at the end of that match's block, one row per loan and match. A reduction later in the same block is already in that read and is not taken off again. If that read is missing, the day is left out.

For the same reason the indexer now keeps each offer's position token id in its own record, which is never pruned: a cancelled offer's row is removed after its retention, but a statement can cover any earlier period, and the token id is what lets the figure follow who held the offer. An offer whose token id was not recorded has its days left out. A signed offer counts during its signature deadline's own second, as the contract accepts it then.

The app checks every answer with the shared parser before showing it. The parser works the share out again from the two sums and refuses an answer whose stated share differs, or one for another wallet, network or period. While the index is still recording which wallets older events name, no figure is given and the page says why.

Advances #4145 (part 2b).

_Committed 2026-12-02 05:21 UTC (0faee9ee9)._
<!-- assembled-fragment: 4145-lender-own-share.md sha256=3fd5263bc48b525d0d3d5d9396fbbdcd18d4fa72cfc267da1b8cb0d3fd4071e3 -->

## Lender offers: how long they took to fill, per pair (PR #4148)

A lender posting an offer now sees what happened to lender offers on the same pair over the last 30 and 90 days: how long the filled ones took (the median and the middle half), beside how many were posted, filled, cancelled, expired or are still open, and how many different wallets posted them. The counts sit next to the times on purpose: the times describe only the offers that filled, so a pair where most offers never fill would otherwise read as fast. It is past facts only, and the panel says so; it never states an expected time, a forecast or a ranking.

The index computes the figure once an hour per network from both books, the on-chain offers and the signed offers, and keeps one row per pair and window per day. An offer made at the moment it filled (a signed offer's on-chain copy, a standing-instruction, instant-market or collection slice) never waited on the book, so it is left out; a signed original is counted from the signed book instead. An offer whose first fill was taken by the wallet that posted it is left out and counted on its own line, so one wallet cannot set the figure. Sale, offset and refinance offers and non-ERC-20 legs are not lending offers waiting for a borrower and are not counted. Times are read by nearest rank, so every time shown is one an offer actually took. A lender offer filled through a match is found from the match itself, since the loan records the borrower's offer.

Below 10 counted offers a window says there is not enough activity and shows only the counts. A network whose index has not caught up with the chain in the last 30 minutes, or is rebuilding its signed book after a reorg, or whose figure is more than three hours old, says the index is behind and shows no figure; the hourly pass writes nothing for it meanwhile.

The index used to drop cancelled offers 30 days after they were cancelled, which would have made the 90-day window read as if those offers never existed. It now keeps every cancelled offer posted within the last 91 days. Because offers dropped before this change cannot be recovered, the index records from when its history is whole, and a window reaching back before that says its record is incomplete and shows no counts and no figure until the history covers it. On a network the indexer adopted fresh within the retention period the history is whole from the start. A pair the pass has not written says so. The read's answer has one shared shape, checked by one parser in the shared library, and the app states an answer that parser refuses as unreadable rather than showing a number.

This is part 1 of #4145. The share of Auto-lend money lent per lending asset, and the lender's own share of money lent in the statement, follow as parts 2a and 2b.

Advances #4145.

> Caveat: the signed book records a cancellation when the index sees it, not at the block's time, so a cancelled signed offer's time can be late by the index's own lag.
> Caveat: a pass that would read more rows than its caps writes nothing that run and logs it, so a very busy network shows the last figure written, and says the index is behind once that figure is three hours old, until the caps are raised.

_Committed 2026-12-02 05:21 UTC (0faee9ee9)._
<!-- assembled-fragment: 4145-lender-wait-facts.md sha256=01803ccb3046ab424fd97f7a0185bbb00440b350c6085a1e119a72f13a7ccd33 -->

## Rate Desk: lending in one asset on one network (PR #4159)

Beside the pair view, the Rate Desk now shows the lending asset across every pair on the active network. Under "waiting to lend" it shows what the chain's ledger counts as available in Auto-lend slots, the money set aside in lending balances, the open offers on the book and the signed offers. Under "already lent" it shows what is lent on every route, and the parts lent from Auto-lend slots and through the instant market.

Each figure names its source. The slot and lent figures are the contracts' own market ledger, read from the chain with the time of the read, and a refresh that fails is stated rather than leaving older figures in place; the chain counts Auto-lend as of the start of today (UTC) and counts each lender's balance once. The offer figures come from the indexed record through a stated block and that block's time. The two are read at different times, so they are shown apart and never added together. A figure that cannot be read says so and is never shown as zero.

The index answers the offer figures from a new read that sums open lender offers in the asset across every collateral asset, on-book and signed apart, with the same filters as the pair view. It is held back while the index holds events past the block it has finished scanning, or an open offer it recorded from a read whose block is not known, and a book with more open offers than the read takes is stated as too large rather than summed from part of it. The signed total is stated as not shown while the index re-reads, after the network replaced recent blocks, which of its orders were taken or cancelled. A signed offer posted after part of it was taken carries the block at which its taken part was read, so that read holds the total back until the scan reaches it.

The line for flash loans reads "not available yet": flash loans are not on any network yet, and the line shows their figure once they are.

Advances #4147. The flash-loan figure follows #4150.

> Caveat: money set aside in lending balances can serve every pair a lender has a slot on, so it is stated for the asset and not split by pair.

The Auto-lend line is the ledger's figure, not what a borrow will get. The view says so beside it: the ledger can count a lender's balance that is below the smallest fill of every slot with room left, and slots whose terms are still too new to fill, so a borrow preview is the binding answer for one borrow.

_Committed 2026-12-02 12:06 UTC (baa2c990a)._
<!-- assembled-fragment: 4147-asset-depth-view.md sha256=c5da841528ab8a9014a5951e373849deff47d019b88b4d99507e359a1bf6c33d -->

## Rate Desk: money waiting to lend on a pair, by loan term (PR #4158)

The Rate Desk now opens with a market view of one pair: the money lenders could lend now, by rate and loan term range (up to 7 days, 8–30, 31–90, 91–180, 181–365, over 365). It shows three sources in their own columns, never folded into one unexplained figure: Auto-lend slots, offers on the book and signed offers. Each fixed-rate row also gives the running total up to that rate, and a depth chart is drawn from the same rows. Money in slots and offers that follow a market rate is stated beside the running totals, never in them, because its rate may be above the rates listed after it. Every figure carries its source and time: the indexed record through a stated block and that block's time. A network whose index is behind says so, and while the index holds events past the block it has finished scanning, or an open offer it recorded from a read whose block is not known, the view is held back rather than shown at the wrong block. No lender is named; the view counts lenders, slots and offers only.

Auto-lend slots were not visible anywhere before. The index now keeps a book of every slot's terms, market link, live principal and instant-market consent, and every lender's lending balance. It builds this from the market ledger events that state each fact whole. Each group of facts keeps the position of the event that last wrote it, so a re-scan or an out-of-order batch never puts an older state back. On networks already indexed, the book is filled from the recorded events in bounded steps. Until that is done, the read says the book is still filling rather than show a thin one.

The rules follow the contracts. A slot lends at any term from one day to its longest, and never past 365 days or its lend-until time, so it appears in every range up to its longest term. Each row says which longest terms it holds. One lending balance can serve several slots on several pairs. On a pair and range it is counted once, going to the lender's lowest-rate slots first. A slot whose share would fall below its smallest fill takes nothing. That allocation is stated on the page; the contracts serve whichever fill comes first. A slot or an offer that follows a market rate is shown at its floor as "at least". The index now records each lender offer's market link from the offer's own events; an offer whose link it has not recorded is shown the same way, never as a fixed rate. An offer sits under its own loan term. A signed offer's money is checked only when it is taken, and the page says so. Whether slots fill at all depends on the network not being paused and on the Auto-lend, instant-market and matching switches, which the page reads from the chain, states and re-reads every minute while it stays open, so a switch turned off never reads "on" beside fresh figures. New offers, signed offers and Auto-lend slots cannot open a loan above the network's longest loan term, though an offer listed before that limit was lowered still can. Beside a range that the term cap cuts, the page states the cap and that exception, or that the cap has not been read yet. The instant market's blue-chip pair rule is stated, not checked.

In Basic mode the same view is a simple read-only list of rate, amount and running total, shown with the existing time-to-fill facts for the pair. The trading ladder below is unchanged and still lists one loan length at a time. Its description no longer claims the matcher requires equal loan lengths: a pro-rata lender offer also fills shorter borrower terms.

The read is one shape, checked by one parser in the shared library, used by both the index's tests and the app. An answer the parser refuses is stated as unreadable and never rendered. A source with more rows than the read takes is answered as too large, never from part of it. After the network replaces recent blocks, the index keeps signed offers whose fills and cancellations it has not re-read yet; until it has, the signed source is stated as not shown, never summed without them. A signed offer posted after part of it was taken now records the block at which the index read how much was taken, so a remainder read past the scanned block holds the view back like any other later event. While a source is left out the view never says nothing is waiting: it says no rate can be shown from the sources that were read.

Advances #4147. The per-asset, per-network depth view (available to lend, already lent, available for flash loans) follows in its own change; its flash-loan figure waits for #4150's events.

> Caveat: the instant-market column is the consent the slots gave; whether the pair is eligible for the instant market (both assets blue-chip) is stated as a rule and not checked by this view.
> Caveat: amounts come from the indexed record, so they can trail the chain by the index's own lag; the as-of block and time say how far.

_Committed 2026-12-02 10:48 UTC (3e51a880c)._
<!-- assembled-fragment: 4147-rate-desk-market-view.md sha256=b3e9974c9c662d40471f38f747baffef65e5912a6e7900ac1ecb822db2ae77d0 -->

## Indexer — per-caller limit on the wallet statement reads (PR #4177)

The indexer's two wallet statement reads, the activity statement and the lender's own share shown beside it, now take a per-caller budget before they do any work. Every other public read already took one. Each statement read runs several bounded queries, so a single request is cheap, but until now nothing limited how many requests one caller could send.

The two reads share one budget of 120 requests a minute per address, with its own namespace. The app's JSON download walks at most 40 pages of one statement, so the budget covers a whole download with the page's own reads beside it. Like every limiter here it fails closed: a caller over the budget is told so (429), and a deployment missing the limiter, or one whose limiter cannot answer, refuses with a named 503 rather than serving without a limit.

A new structural test checks every caller budget the indexer takes. Each must be declared in the Worker configuration under its own namespace, and must be carried into the environment the routes receive. A budget left out of either would make its route refuse every request, and the routes' own tests could not see that, because they build their environment by hand.

> Caveat: a statement page that runs out of budget mid-download reads as "could not be read" in the app, which does not yet name the limit.

Closes #4157

_Committed 2026-12-02 08:39 UTC (8caa22968)._
<!-- assembled-fragment: 4157-statement-route-limiter.md sha256=a2d199df7e7090a4401654a62cdeda01f98e90d32e062fc0a8f38ce810fbed81 -->

## alpha05 — sign in with a passkey (#4203)

A person without a wallet can now sign in with a passkey. The passkey is the only key to a published, reviewed open-source smart account that owns the person's vault. Vaipakam writes no wallet code and holds nothing for it, and offers no recovery. The account is created from the key-safety page, or from Connect after the Terms. Setup offers three ways to control it, with none pre-selected: the passkey alone, the passkey plus protected mode (recommended for a new account), or the passkey plus a second signer, where every step needs both. The weak points are stated before the passkey is made and again in Settings, including that the passkey's own prompt does not show what is being signed.

The account pays its own fees, so setup shows its address and the most its creation can cost. It waits for that coin, then deploys the account with its first operation before any message is signed. The app treats the account as a passkey account only when the chain itself shows it was built as the app would build it: the pinned contracts and their code, the one module, the fallback handler, no guard, the owners and threshold, and the passkey's key with the pinned verifiers. That check runs again on every network before the first step there. A synced passkey finds its account on a new device the same way, from the chain, never from the app's own record.

Every step is shown in the app before the passkey is asked: each call decoded, the most it can cost, and when it expires. The account never delegatecalls anything but the pinned call-only batcher, and the app never signs a change to the account's signer, modules, guard, fallback handler, owners or threshold. Signatures last minutes. Relays are configured per build, behind the RPC proxy. With none, or when every relay refuses, the signed step is shown so any ordinary wallet can send it. The step is followed by the EntryPoint's own log, whoever sends it, and read as ended once its window has passed.

Closes #4203.

> Caveat: no relay is configured in any build yet; until the owner picks the services, every passkey step is sent from an ordinary wallet, and the RPC proxy's relay route is a follow-up.
> Caveat: adding an ordinary wallet as an owner from Settings is not built; the stated way out is to withdraw to an ordinary wallet.

_Committed 2026-12-02 14:39 UTC (08814abf4)._
<!-- assembled-fragment: 4203-passkey-sign-in.md sha256=c95d145a592dca0ee5b21226e63cf599215913c5cbc69b1fbaac4e48b2e1166a -->

## alpha05 — a private loan by link (PR #4239)

Two people who already agreed a loan can now do it without posting to the shared offer book. On the rate desk's ticket a third way to send, "for one wallet you know", takes the other person's wallet address and signs a gasless order that names that wallet as the only one allowed to take it. The protocol already checks that named taker at the fill, so no contract changed. The review says which wallet it is for, that the order is listed nowhere, and that the platform knows neither party and vouches for neither.

After the one signature the app shows a link, a copy button and a scannable code. The link carries the signed order and its signature after the `#`, which a browser keeps to itself, so no server holds it on the way. To keep the code easy to scan, the order travels as its field values in the signed type's order, compressed; reading it back rebuilds the order's canonical text and refuses anything that does not round-trip to exactly that text. An edited link reads as a different order whose hash the signature does not cover, so the fill refuses it.

The order is kept on the signer's device under "Your private orders" on the desk, with where the chain stands on it, the link again, the ordinary on-chain cancel, and a way to forget it on that device (which changes nothing on the chain). The list lives in that browser only and says so, and it is among the app's records that Settings lists, downloads and erases; a change made in one tab starts from what another tab stored, so two open tabs never drop each other's orders; losing it loses the link, not the order, which still binds until it lapses or is cancelled.

The link opens a page that first checks the signature against the maker the link names (a wallet's own signature on the device, a smart account's through the network); only a matching signature lets the page present that wallet as the one offering, a mismatch is shown as not an offer from it with no review, and a check that cannot be made is said so. The page states, before any wallet step, the network, the maker, the one wallet that may take it, the terms, until when it can be taken, the fee limits the signature carries, what happens if the loan is not repaid (a sale of the collateral only when both tokens had a price and enough market depth at the start, otherwise the collateral itself goes to the lender), and that the platform vouches for neither party. Any other wallet is told the offer is for another wallet and is offered no review; the protocol's own preview of that wallet's fill refuses it as well. The named wallet gets the ordinary signed-order review, with every check an accept runs.

On a repaid loan, either party can choose "Lend again" (or "Borrow again") on the same terms: it fills the desk ticket for a private order with the other party's wallet, the same tokens, term, rate, amount and collateral, and signs nothing until the person reviews it there. "The same terms" includes how the loan ran: a loan that charged interest by time used, allowed part repayments or paid interest in periods carried settings the ticket does not set, so it says it cannot be repeated on the same terms from there, as does a loan with non-token collateral.

Closes #4204.

> Caveat: the private-orders list is per browser; a link made on one device cannot be shown again on another, and the order can then only be cancelled from a device that still holds it, or left to lapse (the ticket's longest choice is 30 days).
> Caveat: "Lend again" appears on a loan whose status is repaid; once both parties have claimed and the loan reads as settled, it is no longer offered.

_Committed 2026-12-02 23:12 UTC (5ed23b7cc)._
<!-- assembled-fragment: 4204-private-loan-by-link.md sha256=cf3c7ad473c6d79f5ccef5d5cbcd34b57f9d90e1d121418869164c669f6ffe05 -->

## Thread — No leverage wording in user copy (PR #4215)

Closes #4214.

The owner set a wording rule: the app, the website, the agent and the guides never mention leverage, loops or "multiply", and the platform builds no leverage button. Showing a way to borrow against borrowed money reads as guidance from the platform, which the "no guiding" principle rules out. A user who does it anyway, after the initiation fee, does it on their own judgement.

The website overview carried a bullet saying leveraged loops are off by default. It is removed from all ten editions. The whitepaper and the admin runbook used "loop" and "multiplied by" in unrelated senses (a three-loan match cycle, the swap failover order, two fee formulas); those now read "cycle", "sequence", "scaled by" and "times", so the check below can stay strict. The runbook change was made in its canonical copy and synced to the website mirror.

A new check, run in the app and website typechecks, refuses any of those words in the English source copy: the app's and website's English locale files, the app's copy module and the website's English content pages. Translations are made from that source, so the English check covers them going forward.

Two uses are allowed by name: React's own "infinite render loop" message quoted on the support page, and the rewards recycling metric "Loop closure", which is about the reward cycle rather than borrowing. That metric's name is kept as it is and held for the owner's word. The agent sends no copy with these words.

_Committed 2026-12-02 13:17 UTC (c8cb78d0b)._
<!-- assembled-fragment: 4214-no-leverage-wording.md sha256=1f7847a9af0dc1e854250971f8eec8a2e9c5e41b7aa082089acd65008c80349b -->

## alpha05 — add an ordinary wallet as an owner of a passkey account (#4217)

A passkey account created without a second signer can now add one ordinary wallet as an owner, from Settings, one network at a time. The person picks what the wallet can do, with nothing pre-selected: alone, where either the passkey or the wallet can move the account's funds by itself, or together, where every step needs both. Settings then says which applies on the current network, and the stated way out now includes adding an owner as well as withdrawing to an ordinary wallet.

Before anything is built, the new wallet signs a short message naming the account, the network, the threshold and an expiry, and the app refuses the change unless that signature comes from the address being added. The address must be an ordinary key wallet: a contract is refused, and so are the account itself, the passkey signer, any account the same passkey controls, and the account's recovery address. A read that fails refuses too.

The change is exactly one plain call from the account to itself, with no value and nothing batched, shown in the app before the passkey is asked. The rule that keeps every other step from changing the account's owners stays in force; only this flow, with this shape, may make the change. Afterwards the app reads the whole account back from the chain with the new owner and threshold, and only then updates the device's record and reconnects, so later steps are checked and co-signed with the new owners.

Owners are kept per network. The screen lists every network and says, for each, whether the change is done, not done, or not possible there because the account does not exist on it. The added owner is always read from the chain, never only from the device: finding the account with the passkey on another device shows the added owner and its threshold before the account is used, and a change whose confirmation was lost is recorded on the next try instead of being made again. Only the one shape this app makes is accepted (the original owners plus exactly one wallet that still passes the refusals above, at threshold 1 or 2); anything else is refused.

> Caveat: a recovery address that is already an owner of the account is not yet refused (#4223).

Closes #4217.
Closes #4224.

_Committed 2026-12-02 16:33 UTC (3af00502f)._
<!-- assembled-fragment: 4217-passkey-add-owner.md sha256=5432dfbaaf133d8822f7dceeab4c63d97a62053cba652567502297708cb16a1b -->

## A passkey account's recovery address cannot be one of its owners

Adding an owner to a passkey account (#4217) already refused the account's recovery address. This adds the reverse check: the account cannot name as its recovery address a wallet that is already one of its owners. The app reads the owners from the chain on the current network, so an owner added on another device is caught too. Before the account exists on a network, the app checks against the owners its setup will install. If the owners cannot be read, the address is refused.

The same check covers an answer link from the recovery wallet. If that wallet has since become an owner, the link is refused with the reason.

Closes #4223.

_Committed 2026-12-02 19:32 UTC (1636a07bd)._
<!-- assembled-fragment: 4223-recovery-not-an-owner.md sha256=21f3bdd9116f44a25a5f3a0b11a4ff3460ed93e88282770bd5e9241753f9125a -->

## The paused-collateral message no longer says who paused the token

When a loan's collateral token is paused on a network, the app refuses a top-up of it and says why. The message used to say that governance had paused the token. A token can now also be paused for a set time by the automatic pause watcher (#4190), so the message now says only that the token is paused on this network, which is true whoever paused it.


The same change makes one passkey message clearer. A passkey account exists on a network only once its setup there is complete. Asking it to sign or send anything on a network where it is not set up was already refused, but the refusal named an internal check. It now says the account is not set up on this network yet, and explains how to finish the setup: send its address a little of the network's coin, then find the account with the passkey.

Closes #4231.

_Committed 2026-12-02 17:43 UTC (05aa0c0a9)._
<!-- assembled-fragment: 4231-paused-collateral-wording.md sha256=c27b7fd43a1b6d3876ee73f570319259d8d24ba707cefb2ead84e22c39410422 -->

## Indexer, agent and app — off-chain signature checks accept accounts not deployed yet

Every off-chain check of a wallet's signature now goes through one shared rule in the shared library. A plain wallet signature is checked locally, with no network call. Anything else is decided by one read-only simulated call on the right chain, which runs the standard universal signature validator without deploying it. That one call answers for a deployed contract account (EIP-1271) and for an account that does not exist on chain yet, whose signature carries the call that would create it (EIP-6492). Nothing is sent and nothing is written.

The check has three outcomes, not two: yes, no, and "could not check" (the endpoint failed, timed out, or serves a different chain). A blind service never tells an account its signature is bad. The agent's Telegram link and diagnostics erasure accept both kinds of contract account.

The signed-offer book is different, because what it stores is later replayed to the contracts, and the contracts accept EIP-1271 signatures but never read the EIP-6492 wrapper. So the book stores only a signature the contracts accept as stored. A plain wallet signature works as before. A contract account's signature is checked by the simulated call. A wrapped signature from an account that already has code on that network is unwrapped, and the inner signature is checked and stored. A wrapped signature from an account with no code yet is refused with "this account is not set up on this network yet; set it up, then post again" (409 `account-not-deployed`), and nothing is listed. The order ticket shows that sentence.

A failed check answers 503 `signature-check-unavailable`, never "bad signature". A signature that is not a plain wallet signature costs the intake one or two reads, metered by the existing per-caller limit.

Closes #4233. Advances the #4203 condition. The #4201 safety-step intake should use the same shared check when it is built.

_Committed 2026-12-02 21:32 UTC (61c8817e4)._
<!-- assembled-fragment: 4233-erc6492-offchain-signature-checks.md sha256=53abde6a7085bff3e8046dedde3bc213c629e4ac703667d7ed0bfc16eb41db87 -->

## A signed order from an account not set up on the network says how to proceed

The offer book now checks a signature from a contract account against the chain. It refuses one from an account that is not set up on the network yet. When it does, the app now says the account is not set up on this network yet. It explains how to set it up: an account wallet usually does this with its first transaction there, and a passkey account by finding it with the passkey. Then the order can be signed again. Previously the refusal showed only its code.

If the offer book could not run that check, the app now says the signature could not be checked against the chain. It treats the result as unknown, not as a refusal, and offers to send the order again.

_Committed 2026-12-02 20:49 UTC (f516ed685)._
<!-- assembled-fragment: 4233-signed-order-account-not-set-up.md sha256=6e2d181929061b4019a6d3c7aee809ea05fb0520d23e286b49d63e2281dd20da -->

## Thread — Terms check waits for its first read (PR #4241)

The connected app checks that a wallet has accepted the Terms before every write that opens or adds to a position. It checked only the answer already held in the page. The Terms read goes out a few seconds after the page loads, so a click that came first was refused with "we couldn't confirm the Terms". Users who acted quickly hit that refusal, and the vault-protection end-to-end scenario failed on it now and then.

Now, when the answer is not in yet, the check waits for it. It joins the read that is already running, or starts one, for up to 20 seconds, then decides by the same rule as before. A wallet that has accepted goes ahead. A wallet that has not is refused. When no answer comes in time, the action is still refused, so the gate stays closed whenever the app does not know.

The same waiting check is used when a transaction is sent and in every flow that asks before an approval: deposits, listings, refinance and offset requests, desk orders and amends, signed fills, the restore buttons on pending requests, the batch listing and refinance panels, the extension reserve and alert enrolment. Each of those buttons stays busy while the check waits, so a second click cannot start a second send.

The alpha05 app does not have this race: it reads the Terms afresh at the moment of signing rather than relying on a cached answer.

Closes #4240

_Committed 2026-12-02 23:01 UTC (6dd55dd5c)._
<!-- assembled-fragment: 4240-terms-check-waits-for-read.md sha256=ccea254462a6938b7daf5df110d776956cd7ed15769ed6b4aeec629edf01c2b0 -->

## Contracts — the in-place extension's charge gets its own facet

The auto-lifecycle facet had grown past the 24,576-byte contract size limit,
so it could not be deployed. It is now split along the seam between deciding
an extension and paying for it. The auto-lifecycle facet keeps everything
that decides: who may extend, both parties' limits, the extension window,
the rewrite of the loan's term, the interaction rewards and the keeper
reward. A new facet, the auto-extend charge facet, holds everything that
moves money: the closing window's interest and any late fee (the lender
side after open seller claims, and the treasury's share), and the
initiation fee for the added term, all drawn from the borrower-position
holder's payment reserve first and then their other free balance.

The extension reaches the charge through one internal call that only the
Diamond itself may make, at the same point in the step where the charge
used to run inline, so the order of checks, payments and the term rewrite
is unchanged. The events stating the draw and the added fee, and the error
refusing a fee above the borrower's limit, are declared on the new facet
with the same signatures, so their topic hashes and selector are unchanged
and nothing that reads them needs to change.

The auto-lifecycle facet is now about 17.7 KB, leaving about 6.8 KB of room,
and the charge facet is about 10.8 KB. The two carry one behaviour and must
be refreshed together; the all-facets refresh carries both, and the new
facet's one selector is an addition.

This is a structural change with no change to what an extension charges or
pays.

_Committed 2026-12-02 00:39 UTC (88cfe45cb)._
<!-- assembled-fragment: autolifecycle-charge-split.md sha256=70018718ca866807cdd016b3e00dffd8c38cb194d7ad2f7d65a9c49a13da1dc2 -->
