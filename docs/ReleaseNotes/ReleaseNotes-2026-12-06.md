# Release Notes — 2026-12-06

This day's notes are mostly batch wave 4 landing. Lenders get one place to take cash from a loan they made: an advance the loan repays, or a sale of the loan to an Auto-lend slot at a price. The worth of a position is now read in one place. An obligation handover takes only an offer that names its loan, and offers like that stay off the public book. Every price source is read through one safe rule. Four keeper permissions that had nothing left to do are retired. In a rental, the renter update sent to a collection is bounded.

Protected accounts also got more of their story told. The app shows protection levels and a security checkup. The indexer and the keeper now follow a protected account's vault events and delayed changes, and the activity list names each step in plain words. The app checks a wallet for a delegation before any signature.

On the operations side, the deploy rehearsal now runs the off-chain stack and the user flows on each fork. The release-gate secrets moved into environments. The daily launch check reads the price guard's sources. The wave suite runner splits a chunk the compiler cannot build. Read-only access links and dead-route verdicts also arrive in the app.

## alpha05 — protection levels and a security checkup (PR #4289)

The Protection page now opens with a protection level: Basic, Strong or Maximum. The level shown is worked out from the account's settings in force on the chain each time the page reads them. It is never stored, and a change that is still waiting counts only once it applies. If any setting could not be read, the level reads as unknown rather than guessing.

Picking a level lists the steps still missing, in the order they can be taken, and points to where each is done:
- a recovery address comes first, because a signer counts only once one is in force;
- Strong needs one signer and a Ready idle period of 1 to 30 days;
- Maximum needs two signers, co-sign on every payout, and the Ready balance moved back.

There is no one-button apply. A signer has to accept from its own wallet, and a weaker setting waits the account's delay, so a single button would claim an outcome it cannot deliver. Each level also says what no level covers: it never stops a payment a loan owes another party, and the escape route in a long pause still applies.

A new Security checkup page rates the account the same way and names the next step. It lists the recovery address, the signers, the alert channel, the anti-phishing phrase, token approvals and waiting changes. The alert channel row reports only what this browser has seen, and the anti-phishing phrase row says it is not available yet (#3346).

Advances #3345. The controls for the Ready balance itself (setting the idle period, moving Ready back) follow in the next change. Until then, those steps say so.

> Caveat: a Ready balance in an asset the vault page cannot find is not looked for; the level says when the asset list is incomplete.

_Committed 2026-12-06 09:38 UTC (34ddea360)._
<!-- assembled-fragment: 3345-protection-level-checkup.md sha256=cc2502acdf8cc355d4f01c12998b543e1671e65c37328287874245738c9ae6f4 -->

### Ready balance controls on the Protection page (#3345 part 2)

The Protection page now has a Ready balance section. It shows the idle period in force (after which an unused Ready balance stops counting) and any change still waiting, and lets the owner change it. A shorter period, or turning one on, applies at once; a longer one, or none, waits the account's delay, and the review says which.

Each asset holding a Ready balance is listed with what is recorded, whether it still counts, and any top-up still waiting. The owner can move the whole balance back to Protected at once, or cancel a waiting top-up. Each step is reviewed, checked against the protocol before the wallet opens, and its result is read from the protocol's own records. Nothing leaves the vault.

The protection level's Ready steps now point to this section instead of saying the control was coming. Adding to a Ready balance is not offered in the app yet, and the section says so.

Closes #3345

_Committed 2026-12-06 10:50 UTC (e70defc6a)._
<!-- assembled-fragment: 3345-ready-balance-controls.md sha256=8c26061f0dd5471639a4168da99dfac7a02eb1e0c5b8cf017c59f4b36d5850db -->

## The app checks a wallet for a delegation before every signature (#3434)

A single "upgrade your account" signature in another app can give an EIP-7702 delegation to a key wallet. The delegated contract can then act for that wallet, including on its vault.

The alpha05 app now reads the wallet's code on the network of each step before it asks for any signature or sends anything. If the wallet is delegated to a contract its owner has not confirmed in this browser, the step stops with no wallet prompt and says which wallet and which contract. The wallet notice at the top of the page names the delegate, says what it can do, and offers "I set this delegation". The confirmation is kept per wallet, network and delegate, so a changed delegate asks again. The same check covers the passkey account's co-signing wallet and the proof a new owner wallet signs.

A code read that fails does not stop a step, and the notice says the delegation could not be read. The app never asks anyone to sign a 7702 authorization; a test holds that over the source.

The alerts for a new delegation and for vault payouts are the agent's part of the card and are not in this change.

Advances #3434

_Committed 2026-12-06 12:27 UTC (dc52222f1)._
<!-- assembled-fragment: 3434-alpha05-delegation-warning.md sha256=93a736cae85c0e44e6a818a0ec39b40ad3569bc553a27e530af136b37fb6a520 -->

## CI — The last repository-level secrets move into environments (PR #4276)

The two remaining workflow secrets that were still read outside an
environment now come only from one. The weekly review-findings report reads
its read-only review token from the `main-only` environment, like every other
scheduled job, and the release gate's "review findings closed" check reads the
same token from a new `release-gate` environment that admits only the release
branches and the version tags. A branch's edited copy of either workflow
therefore receives no secret.

A pull request into a release branch cannot reach that environment, so the
findings check is skipped there and the gate accepts the skip on a pull
request only; the push of the release branch and the tag run the check and
decide. The procedures document lists both secrets in their environments and
the owner steps that finish the move: create `release-gate`, put the token in
it and in `main-only`, delete the repository-level copies, and protect the
release branches and version tags so only the owner can create them.

Closes #3541

_Committed 2026-12-06 06:11 UTC (00d03d45d)._
<!-- assembled-fragment: 3541-release-gate-secret-environment.md sha256=26d652550e3bad1fa40181eb2072b1883566081f66ecbecd0c779f2bb49c980f -->

## Thread — What a position is worth, read in one place (#3667 Parts A and D)

Anyone can now ask the platform what a position token is worth now, and what stops it moving, in one public read. This covers a marketplace, an aggregator, an outside lending platform or a buyer about to trade elsewhere. The read gives the side and the holder, the loan's state, the principal outstanding, the collateral, and what a full repayment pays now. It gives both sides' values, the loan-to-value, the health factor and each asset's liquidity tier. It gives the due date and grace end, whether the loan is past due, and what is claimable, held for the position and owed to earlier sellers ahead of the holder. It also gives the token's state number, the earliest time it may move, and the route open on it.

Each figure comes from the read the settlement paths already use, so the read and the platform cannot disagree. A figure the platform cannot know now, such as a missing price, is reported as unknown and never as a guess. Every reason the token cannot move now is listed as the refusal the transfer check gives: the wait after value left the position, the holder's lock, an advance against it, or a flagged holder.

A lender position with an open advance now says so, both in this read and in the token's metadata, together with what the advance is owed now. That amount is paid ahead of the holder from whatever next arrives. While a recorded lender claim still waits to be split with an advance, its holder's part is reported as not yet known instead of as the whole claim. The metadata shows "Pending the advance's share" in place of a figure.

The platform now refuses its own position tokens wherever an asset enters a vault, and as the lending or collateral asset of an Auto-lend standing order, the same refusal every offer already met. A token sent to a vault directly backs nothing; its owner may still adopt it to withdraw it.

Advances #3667 (Parts A and D). The "check before you buy" page and the lapse of standing permissions on transfer follow separately.

> Caveat: the read states the platform's own figures only. It sets no price and the platform acts on no price it publishes.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 3667-position-worth.md sha256=069b253d7abf1f5dc52a0aa0fa58d5e29b6998bb00ce4fb5d635a87325cf498f -->

## Thread — Sell a loan to an Auto-lend slot at a price (#3667 Part B)

A lender can now sell the lender side of a loan to an Auto-lend standing order that buys existing loans, in one transaction, at a price. Idle Auto-lend money is the deepest pool of buyers on the platform, and until now it could only take over instant-market loans at face value. The slot owner gives a separate consent, "buys existing loans", beside the instant market's takeover consent, and setting the slot's terms again or cancelling it clears that consent.

The price is set by one rule and never by hand. A loan whose rate is at or above the slot's minimum sells at par. A loan below it sells at par less the interest the slot would miss over the interest term left, rounded in the buyer's favour, so the slot earns at least its minimum on what it pays. That is the direct sale's rate shortfall, stated as a price. A slot never pays above par: interest is owed by time and a borrower may repay at any moment, so a premium could be lost to an early repayment. At or below par an early repayment can only leave the buyer better off.

The sale is the instant-market takeover with a price in place of face value, run by the same host. It uses the same opening checks (the direct-sale exit), the same as-new test of the buying slot (kind of loan, lifecycle terms, loan-to-value, health factor, due date inside the slot's term and lend-until, exposure room, the calm-price check), the same draw from the slot's capital and the same position move. The rate is the only part of the as-new test judged through the price instead. The price reaches the seller's vault and is measured on arrival. The seller's earned, unpaid interest stays theirs as a seller claim, the borrower signs nothing and no term changes. No fee is charged, because no loan is opened. The sale is open to ERC-20 loans with interest by time and no periodic cadence, with nothing held for the position. A seller whose positions are under the holder lock cannot sell at a discount (#3339).

The seller states the least that must arrive and a deadline. A keeper holding the holder's direct-sale mandate may run the sale, but only at or above a floor the holder set for that position (in basis points of the outstanding principal, with its own end time). The floor lapses when the position has another holder and is used up by the sale. A keeper never sets or lowers a price.

The lender's "Sell now" door now takes a buying slot as a source, with its preview running the same fill. The door's read offers that source to the holder, and to a mandated keeper only while the holder's floor stands.

Advances #3667 (Part B). Parts C and D, and the lapse of standing permissions on transfer (the holder epoch), follow separately.

> Caveat: a loan's price is stated for a fixed rate. Floating-rate loans do not exist yet; when they do, their price is stated on the margin over the reference (SecondaryDebtMarketDesign §14).
> Caveat: the keeper floor is keyed by loan and holder, so a holder who moves the position away and later gets it back may find a floor they set before still standing until its time passes (a sale to a slot, or a takeover, uses it up). The holder epoch (later in the lender-exit order) closes that.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 3667-sale-to-buying-slots.md sha256=b23fdcd328c00b15500026e92b02be39ee975d712a5f5561cd291c5a61e7612d -->

## Secured vault — handover requests and the pause escape for every owner

An obligation handover now checks who holds the incoming takeover request's
position. When that position has moved to a wallet other than the one that
posted the request, the handover is refused with its own error naming both
wallets, and nothing moves: the loan, the request and the position stay as
they were. Whoever holds the request's position can still cancel it and
collect what it holds into their own vault. Letting a handover follow the
position's holder, as loan opening already does, is left to the planned
restructuring.

The escape during a long pause now works the same way for every vault owner,
with protected mode on or off. The owner's ordinary Withdraw and the lending
balance withdrawal read one shared rule: while the platform runs they are
open as before, and under a pause they open once the escape period has
passed, measured from the pause's start with the period in force when the
pause began. Before this, the ordinary Withdraw opened during the escape only
for protected accounts, which left an unprotected owner relying on a separate
escape entry. Lending balance that an Auto-lend slot holds but has not lent is
the owner's own free money and is covered by the same rule.

When an account has a recovery address in force, a withdrawal made through
the escape pays that address on both routes, as the separate escape entry
already did. The clawback and payout release routes read the same shared
rule rather than their own copies of it.

Advances #3744.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 3744-handover-request-holder-and-escape-rule.md sha256=de559c5a383f0639b599852d53f0c1c13d21e7718cf201b464eafb586f624143 -->

## Thread — Get cash from a loan you made: one door, and an advance the loan repays

A lender who wants money back before a loan ends now has one door instead of a
list of route names. One read (`cashOptions`) answers, for a lender position
token and the wallet that would act, whether each of three choices is open:
"Sell now", "Sell at my price" (the existing listing) and "Borrow against it",
with every refusal the routes themselves would raise and the route that already
stands on the position. "Sell now" (`sellNow`) tries up to eight buyers the app
found, in the seller's order, through each route's own rules; a buyer that
refuses is skipped and reported, and the step fails only below the seller's
stated least. Its preview runs the same fills and unwinds them, so the figures
agree to the unit.

"Borrow against it" is a new advance from an Auto-lend slot whose owner has
consented to it. The slot pays the holder part of the loan's outstanding
principal at a fixed rate set as a loan from that slot would be (its minimum,
or the higher linked rate where the slot follows the market, refused while the
link cannot be read); everything the loan then pays its lender side
goes first to the advance's interest, then the advance, then the holder. The
holder may repay it from their vault at any time (a protected account from its
Ready balance only, as for any spend of its own vault balance). Interest stops on each amount
when the money arrives, and the advance's part is set aside in the same step,
so nobody needs to act afterwards. Booking never makes a borrower's step fail.
While an advance is open the position is locked: no transfer, sale, listing,
takeover, extension, roll or re-commit. Advances are top-tier pairs only and
ship behind their own switch, which is off.

The two places a lender side's money rests (held while the loan is open, and the
final claim) are now written by one library only, `LibLenderSide`, whose booking
host is the new `LenderSideFacet`; a new pre-deploy check (step 1d5) reads the
compiler's AST and refuses a write to either anywhere else. The old
`LibHeldForLender` is gone. To keep room under the contract size limit, the
listing and the full repayment now reach consolidation through
`ConsolidationFacet`, and the held-extra payout to the borrower runs on
`EncumbranceMutateFacet`, instead of each facet carrying its own copy.

Three new facets: `LenderCashOutFacet`, `LenderAdvanceFacet` and
`LenderSideFacet`. They reach a chain by fresh deploy. Design:
`docs/DesignsAndPlans/LenderCashOutDesign.md`. Advances #3760.

> A position sells whole: the part sale (#3674) was withdrawn on 2026-11-29, and "Sell now" refuses any other amount by name. The sale to an Auto-lend slot at a price arrives with #3667 Part B in the same batch. Renewal with another lender (#3763) is not built, so only the extension lock applies.

Bringing this work onto the batch put three facets over the contract size limit, so three pieces moved to a facet with room, each beside the code it belongs with and under its old name: the share-out of a fallback retry's proceeds now runs on the fallback host next to the retry itself, the two slot-route previews (the takeover and the sale to a buying slot) sit on the cash-out door next to its own preview, and the extension's lend-until read sits on the extension settings facet next to the other extension sizing read. Nothing they do changed.

When a loan with an open advance ends in kind without a fallback, the price for the split is read once, the way every close-out reads it: a distrusted price refuses the step, and a step sent with too little gas for the read is refused by name (`PriceReadOutOfGas`). Only a price that is genuinely unavailable lets the advance take the whole slice, and that answer is then final. If the loan's final claim is later written lower than was booked, the advance's added shortfall is stated by its own event, `AdvanceShortfallRaised`, and the interest that did not arrive no longer counts as paid. A holder's own repayment while the slot owner is flagged comes from free balance and leaves the reservation for the holder's claim as it was. Where money set aside for an advance waits for a flagged slot owner, the position, sale and advance reads say so (`AdvancePayeeFlagged`): that lock has no end date until the flag clears.

The position read (`positionWorth`) now says what a recorded claim is in, not only how much: `claimableNow` carries the asset, its type, the token id, the amount and the quantity. After an in-kind end the claim is in the collateral, and after a repayment or a retry that sold it is in the lending asset; the read used to give a bare number for both.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 3760-lender-cash-out.md sha256=f190acf3a4769b03567b2105d92ea5918d09b236977ae1eb3618426a5bdffdac -->

## Activity statement — lender cash-out, advance and slot-sale events (wave 4)

The statement now decides on every event the fourth wave added. An advance against a lender position shows on both sides: the slot owner's capital leaves as "Advance lent", and the holder receives the whole advance as "Advance received", with the initiation fee as the row's fee and a short arrival said where the token charges on transfer.

While an advance is open, a payment to the lender position is still shown in full as the holder's receipt, and the part that pays the advance first is shown as a separate "Advance repaid from a loan payment" row (or "Advance repaid in collateral" when the loan ends in kind). A repayment from the holder's own vault is "Advance repaid", stated once even when it is set aside for a flagged slot owner. When the set-aside money reaches the slot owner's vault it is "Advance repayment received", with the treasury's share of the interest as its fee.

A sale of a lender position to a buying slot is stated like a takeover: what reached the seller, measured, and the buyer's side as a named gap because the event does not state what the buyer paid. Sell-now, slot and sale-instruction settings, a skipped buyer, a deferred payout and the advance's closing record move nothing and are left out with their reasons.

Advances #3760.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 3760-statement-wave4-events.md sha256=6bc2710b6dbd59475ca18f22075c4301086d4a6a7876e572c719ea26f5178a6d -->

### alpha05: keeper settings stop offering the four retired actions

Advances #3790.

The keeper settings in alpha05 offered eight actions. Four of them no longer let a keeper do anything: finishing a sale of a lender position, finishing an early close by a new lender, starting a sale of a lender position, and starting an early close. Those steps are now the holder's own, or run through the holder's own sale instruction, and the contracts refuse to grant those four. Settings now offers only the four actions a keeper can still be given: extending a loan, filling standing lending offers, rolling repaid money back into them, and locking a protected account.

A keeper that still holds one of the retired actions from an older grant has them named in its row, marked as doing nothing. When the wallet saves that keeper's actions, they are cleared, and the review says so. The Auto-lend setup's re-lend step clears them the same way when it adds the roll, because the contracts would refuse a change that sent them back. The "what a keeper can and cannot do" text now uses extension as its example. It also says that closing early and selling need no keeper permission.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 3790-alpha05-retired-keeper-bits.md sha256=c79f61dc27ac19daf461dcf5490351cedf739c0a7e640b2028cce1bb15ae8e45 -->

## App — keeper settings offer only what a keeper can still do

Since the early-close (K1) and lender-exit (K2) changes, four of the five
keeper permissions the app offered had no contract path left that reads
them: starting an early close, finishing an offset close, listing a
position for sale and finishing a position sale. The last of these named a
`completeLoanSale` step that no longer exists outside the accept. A
keeper granted any of them could do nothing with it, while the settings
said it could.

The keeper settings now offer one permission, extending a loan in place,
which the auto-extension still checks. The opening text says plainly that
closing early and selling a position need no keeper permission: the
holder starts them, or sets their own sale instruction. A keeper that
still holds one of the four retired permissions is told so, and saving
its permissions clears them. Other permissions this page does not show
are still kept as they were.

The contracts now take the four bits out of their set of allowed actions
as well (see the keeper-bits note in this release), so a grant that names
one of them is refused on-chain too.

Advances #3790.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 3790-app-keeper-retired-bits.md sha256=a2d575657b86ca6cce6c24fe0fa6785bca188172e906ffb9b6bf41139a1b084e -->

## Thread — Lender exits: the holder's own sale instruction replaces keeper approval (#3790 K2)

A lender position now leaves without its holder only in the way the holder
stated, on-chain, for that loan. The holder sets one sale instruction per
loan: either hand the loan to an Auto-lend slot that agreed to takeovers, at
face value, or sell it to a slot that buys existing loans at exactly a price
the holder names (a share of the principal outstanding, never above par).
Anyone may then carry it out between the instruction's earliest time and its
end time. The person who runs it chooses only the slot, and that choice
cannot change what the holder receives: the holder gets exactly their price,
and a buying slot whose own rule would have paid more still pays that price.

The instruction lapses when the position changes hands by any route, when any
sale or takeover of the loan happens, and at its end time, which is at most 90
days after it was set; the holder can clear it at any time. Any lock of the
holder's positions ends it for good: lifting the lock revives nothing, and a
new one can be set only while the positions are free. The read of an
instruction says whether it can run now and, if not, why. A protected holder
under the lock may still sell by hand, but only at no discount. The keeper approvals that used to let a named key list a position for
sale, complete a sale or sell to a slot above a floor are gone from these
routes, and so is the separate keeper floor setting.

Listing a loan for sale is now the holder's alone, and the separate
"complete the sale" step is removed: the buyer's accept completes the sale in
the same transaction, and a test shows an accept cannot stand without its
completion.

Advances #3790. The keeper passes that run instructions are the keeper
thread's to add, unarmed. The keeper action constants and approval setter are
part K4.

> Caveat: no fee is charged on a sale to a slot today, so the instruction records no fee to hold it to.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 3790-k2-holder-sale-instruction.md sha256=7ef8e660524ae1bb0218e59df75d1597c83a70465fcdf50d1ec20fe627da383d -->

## Contracts — the four keeper permissions with nothing left to do are retired

A wallet can approve a keeper for named actions. Four of those actions no
longer had any contract step that reads them. The early-close change (K1)
made the direct close, the obligation handover and the offset close the
borrower position holder's own steps. The lender-exit change (K2, #3790)
did the same for listing a position for sale, and removed the separate step
that finished a sale. The permissions to finish a sale, finish an offset,
list a position and start an early close were still accepted as grants,
though they let a keeper do nothing.

They are now retired, the same way the refinance permission was before
them. A grant or a change that names any of them is refused with the
ordinary invalid-actions error, alone or beside a permission that is still
live. The set of permissions a keeper can hold is now four: extending a
loan in place, filling a lender's standing offer, rolling a lender's repaid
loan back into their offer, and locking a protected account. The platform
is not live yet and every chain gets a fresh deploy, so no existing grant
needs to change.

Advances #3790.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 3790-keeper-bits-retired.md sha256=46e0b4aa7c29ecaf8367ad230f479a74c931fb29545b0d6cae07c8b2bdbdfdf4 -->

## Keeper: alerts on every delayed change to a protected account

The protected account's owner alerts used to cover four events: a lock, a queued payout, a proposed replacement of the primary wallet and a loan queued to join a borrowing. Every other delayed change went unannounced, so an owner whose key was stolen would learn of it only once it was in force.

The alert pass now covers each change that waits before it applies. These are: a signer added or removed; a payout destination added; the protection delay lowered; protected mode switched off; an unlock; the co-sign requirement switched off; a recovery address set; the recovery claim switched on or its wait shortened; a recovery claim opened; the positions moved after a replacement; a Ready top-up; the Ready idle period lengthened or its expiry turned off; and a borrowing's exit instruction loosened. Each alert names the change, who asked for it and the earliest time it applies. It also says that cancelling it in the app before then, or locking the vault, ends it. A lock does end every one of them: the vault's epoch drops the vault's own pending changes, and the Diamond cancels its waiting changes by the lock that follows them. Where a LOCK sent from the owner's linked chat would lock the vault, the Telegram message offers that too.

The alert travels to the agent as one typed shape, with each field allowed only where its change carries it, and is rendered from the shared catalogue in all ten languages. A duration is shown in the largest unit that states it exactly, so the figure shown is the figure set.

Most of these events are emitted by the vault, not the Diamond, and the indexer's event ledger reads only the Diamond's logs. Those alerts begin once the indexer carries the vault's events into the ledger, checked against the vault the factory records for the account. That work is with the indexer. The co-sign switch-off, the Ready changes and the exit loosening come from the Diamond and are alerted now.

The alerts ride the existing PROTECTED_ALERTS_ENABLED flag, which ships unset. No new flag is added.

Closes #3797. Closes #4028.

> Caveat: the vault-emitted changes (and the existing lock and replacement alerts) stay dark until the indexer's ledger carries the vault's events.
> Caveat: changes that apply at once, such as the Ready window extension, are not alerted here (#3434).

_Committed 2026-12-06 07:01 UTC (137869052)._
<!-- assembled-fragment: 3797-4028-delayed-change-alerts.md sha256=87847c7ddb5e5fb9cfccfe758bf4c95172d0e7552561127d8fa285562952956d -->

## The indexer records the events a protected account's vault emits

A protected account's own vault announces its protection and recovery steps: a signer or payout address added or removed, a protection setting requested, a recovery address set, a recovery claim, a lock, a wallet replacement proposed, a move of positions. The indexer only read the platform's own contracts, so none of these reached the activity record, and the keeper's lock and replacement alerts and the protected-account finalize step had nothing to read.

The indexer now reads all 38 of these events by their topics on every scanned range. Anyone can send the same topics from a contract of their own, so a log is kept only when it came from the vault the platform's factory created for the account it names, and that vault was created earlier in the chain than the log. The record of each account's vault is a new table filled from the platform's own vault-creation event, as each block is scanned and, once, from the history already recorded. Checking against it needs no chain read and has no cap. A log from any other contract is counted on the health route and never written.

Until that one-time fill from history is complete, the scan stops before the first block carrying a vault event and continues on the next pass, so no event is dropped for want of a record.

Kept events are written to the activity record under the event's own name, filed under the account, with the vault that emitted them marked on the row. Each row is a hint: whatever acts on it still reads the vault's own state. The Activity page names the new kinds in all ten languages. A manager or recovery change still reaches the inbox, and can now be rebuilt from the record after a failed write.

The health route's report on this scan now says, per network, whether the record is complete, the last block that held a rejected log, and the last range a node refused to read by topic alone.

_Committed 2026-12-06 08:55 UTC (b660e4d67)._
<!-- assembled-fragment: 3797-indexer-vault-protection-events.md sha256=f2f9bd7c67402ec2d9df172d4be6d13fc7ab6201c7aa1557d501558ee0520bb5 -->

## alpha05 — takeover requests left out of the books; refusal words keyed by name

The alpha05 offer book and rate desk now check two chain records for every offer the index lists. One record says the offer is bound to a loan (a loan sale or an early-close offset). The other says it is a request to take over a named loan (#3844). The two are read separately. If either names a loan, the offer is left out of the book, and the page counts and states it. If the records cannot be read, the offer stays listed, because its own page reads the chain again before it offers anything. The index queries also ask the indexer to leave takeover requests out.

The refusal words for matching and for Auto-lend are now keyed by the refusal's name, not by its position number. A test reads each refusal list from the contract source and checks that the app's list matches it in order. A refusal added to the contract can no longer shift the words onto the wrong reason. Before this change, the match refusal list was missing four entries, so a collection-offer refusal was worded as the Terms refusal. The takeover refusal now has its own words in the accept, match and Auto-lend explanations.

Advances #3844.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 3844-alpha05-takeover-and-refusal-names.md sha256=a89e1e5156bda7ba13aab8d7ab2c4749762cd26e1c4d85f86a5ffd19aa194679 -->

## Thread — An obligation handover takes only an offer that names its loan (PR #4155)

An obligation handover moves a loan's debt from its borrower to a new borrower, who pledges collateral and receives no principal. Until now the leaving borrower could hand the debt to any matching open borrow request. A request to borrow is not a request to take over someone else's debt, so the handover now consumes only an offer its creator posted for that purpose, naming the loan.

The incoming borrower posts such an offer with a new entry, `createTakeoverOffer`, which takes the loan id beside the usual offer terms. The offer is a borrower offer in every other respect: the creator's collateral moves into their vault, and the book bounds and the Terms rule apply. The offer records the loan it names, a `TakeoverOfferPosted` event carries the same record, and `getTakeoverOfferLoan` returns it (0 for an ordinary request). That record is the creator's own statement that they take on the existing debt and receive no principal, so a review screen can say so from the record rather than from the route.

The handover refuses any offer that does not name the loan being handed over, before any state change. An offer that names a loan never opens a new loan: a direct accept and a match both refuse it, and their previews report it with new appended codes.

The app and the indexer do not yet offer the new posting or hide such offers from the order book; that is #3845.

Closes #3844

> Caveat: until #3845 lands, the app's handover screen lists ordinary requests the contract now refuses, so a handover can be attempted only from a takeover offer posted by direct contract call.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 3844-takeover-offer-names-its-loan.md sha256=5a33244af76465f377d08b54079e4242f4effae3a58a0a0fc21ee96f7d4275af -->

## Indexer, agent and app fixes — offers for a named loan stay off the book

A borrower can now post an offer for one named loan, which only that loan's obligation handover can consume. Accept and match refuse such an offer, so it is never borrow demand that a lender can fill.

The indexer records which loan such an offer names, from the event announcing it, in a new column (migration 0117). The book page, the market list, the nearest-opposite read and the offer counts leave these offers out, as they already leave out sale and offset vehicles. The offer record carries the loan as `takeoverLoanId`.

The app's order book leaves them out too. When it reads the book from the chain it asks each borrower offer whether it names a loan. If that read fails, the offer stays in, and the accept preview then gives the refusal by name: "This request is reserved for taking over a named loan, so it can't be accepted or matched." The creator's Open orders still list the offer, so it can be cancelled there. The activity feed labels the event "Takeover offer posted".

The loan page's handover card ("Hand this loan to another borrower") now lists only requests posted for that loan, and checks again on the chain before anything is approved that the picked request names this loan. An ordinary borrow request can no longer take over a loan, so it is no longer offered there, and the card's wording says a request must be posted for the loan.

Advances #3845. The screen for posting such a request is still to come; until it ships, the handover card finds a request only if one was posted some other way.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 3845-takeover-offers-off-book.md sha256=0197ea842d7edb50a38cdfc1ad84101ee52fbed840a1bc0c0aee8be20f19a088 -->

## Local testing — the deploy rehearsal runs the off-chain stack and the flows on each fork (PR #4294)

The deploy rehearsal now runs the off-chain stage after its readback. It
builds the indexer's local database from zero by the indexer's own deploy
path, then on each fork runs the real indexer pass and one tick of every
keeper pass, armed as the desired file's keeper list says, and builds every
Worker with its publish dry run. The runners were built in #3894; this wires
them into the driver, so a rehearsal that passes has shown the indexer adopting
each new Diamond and no keeper pass failing against the deployed contracts.

The report gains a section for the stage: per chain, how many keeper passes
ran, were not armed, were not rehearsed (named with the services off the fork
they tried) or failed, and what the stage changed on the fork (bot keys made
for the run and funded, their role grants, blocks mined). Every fork runs even
after one fails, so the report covers them all. A plan with no desired file or
no bundle step cannot run the stage, and its verdict is never green.

Then a smoke stage runs every staged positive-flow module on each fork. The
deployer and the admin now sign the flows through the signer seam, so in a
rehearsal they sign as their real addresses, impersonated on the fork, and no
key is read; the four test actors get keys made for the run, which no log
shows. The report lists each module's result per chain and what the stage
changed: the balances it set, the flows' own mock prices and tokens the
Diamond now points at, and how far the clock moved. A run narrowed to some
modules is for looking into them and never gives a green verdict.

The staged positive flows can now run on a rehearsal fork. The flows' chain
check accepts a node carrying the local-node marker, so no chain id has to be
allowed by hand, and the flow runner treats such a node's waits as clock
steps, through the rehearsal's own clock command when one is given, so every
fork keeps one time.

The flows were run on a local node carrying the marker, with the roles
impersonated. That run found and fixed four gaps: the run's actor keys were
cleared with every other key on entry, forge sends every transaction unsigned
in this mode so the actors are now impersonated too, the flows registered
their prices in a mock registry the price guard no longer accepts (they now use
the chain's own feed registry, as the testnet rig does), and a staged module
looked for forge's log of its last stage in the default folder rather than the
run's. Six of the eleven modules then stopped at one of their own checks,
each written for an earlier rule: the matcher's share (now sized on the fee
above the treasury floor), the opening fee (now the rate by term), where a
swap-to-repay's surplus and lender share go (held in the parties' vaults), the
refusal a former holder gets on a preclose, the lending-balance top-up (which
draws the vault's free balance first) and a slot fill (which needs two hours of
price checkpoints). Those flows are updated here, and all eleven modules now
pass on the local node. A mainnet rehearsal does not run the flows yet: its
forks keep the feed registry's and price guard's production delays, so the
stage is recorded as not covered there (#4295).

Testnets switch the risk access gate on, so every test wallet starts at the
blue-chip tier. The flows' fixture now has each test wallet opt up to the
illiquid tier and give its standing consent to the illiquid pairs its
module opens, as a user does in the app, and the scenarios start once the
chain's wait has passed. The smoke step also takes the role accounts again,
since the off-chain stage stops using the admin account when it is done.

Advances #3896. Still to come under that card: the cross-chain smoke (one
reward day across chains and the platform token sent to a mirror and back)
and the CI companion on bare local nodes. alpha05's subset is #3895.

> Caveat: the off-chain stage needs the workspace installed; the forks themselves need each chain's RPC. The driver was checked with its stub tests, and the flows on one local marker node; a full rehearsal against real forks has not been run yet.

_Committed 2026-12-06 11:49 UTC (db085c369)._
<!-- assembled-fragment: 3896-rehearsal-offchain-stage.md sha256=f7f4ef7fc1a0178ea3ebdf102d445cf3cdfb8a8a2f95b1291481c1ce79de1a0d -->

## Governance — the daily launch check reads the price guard's sources (PR #4155)

The daily launch check now also checks the price guard's secondary sources on
every chain it runs for. For every asset the guard's feed registry prices, it
reads the guard's new per-source view and asks one question: does each source
the guard is set to ask, and still counts, actually take part? A counted
source whose read fails, that has no reading, or that is not asked because
the asset has no pair name makes the cross-check weaker than its settings
say, with nothing on the chain saying so. The check now reports that as a
difference. A source that disagrees with the primary price is a difference
too, even if it is muted, because a muted source's disagreement still refuses
a price. A muted source that cannot read is not a difference: muting is a
governance step with its own event.

The public line and the issue carry counts only, and the issue key carries no
count, so the same weakness tomorrow is the same issue. Which asset and which
source differ is printed only in the operator's detailed read, because a
source that does not take part is a weaker cross-check and the workflow's log
is public.

The asset set comes from the registry's own history, read back to the
registry's construction. A history that does not reach it is unknown, never a
pass, because an asset set up before the scanned range would otherwise be
missed. A registry reused from an older deploy needs the starting block set
explicitly. Any read that fails makes the check unknown.

Advances #3937. Reads the view added for #4003.

> Caveat: the check covers the assets the feed registry prices. A token priced only through an exchange-rate binding is read through its underlying asset, which the registry does price.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 3937-launch-check-price-sources.md sha256=1c3837903905d648a9f11f0686023ac4c243dc22e95d19f236d406c5fe1188be -->

## Indexer, agent and app fixes — the pending lane keeps its room in the indexer's query allowance

Each indexer pass has an allowance of 50 database queries. The pending lane is the part that lists events not yet final. It is best effort and runs late in the pass, after the scan. In #3945 it had about one spare query left, so any new read added earlier in the pass would have made the lane skip on every pass. Its events would then always show as "unknown".

The pass now reads the rental and Auto-lend seed steps' progress marks in one query instead of two. A seed that is already done is not called at all. A quiet, up-to-date pass now spends 30 queries before the lane. That leaves the lane its own cost plus that much again to spare.

A test now runs such a pass with one lane's whole cost taken off the allowance and requires the lane to still refresh. A new read added ahead of the lane will fail that test. Before, it would have quietly starved the lane.

The lane still has no reserved share during the scan. On a busy block range, recording final events comes first. The lane skips that pass with a log line, and if it goes unrefreshed long enough it is shown as unknown, not as empty.

Closes #3945. Part of #2221.

_Committed 2026-12-06 05:13 UTC (4d70aaabd)._
<!-- assembled-fragment: 3945-indexer-pending-lane-headroom.md sha256=6b99164bcba79f118e2b74bb073da691769725c8958278a95642b6538583049d -->

## Canonical specification — function comments to one checked standard (PR #4057)

Every function a party can call is now measured against one comment standard of eight parts: purpose, inputs, what must be true before calling, the result and its event, the refusals, the read-only preview to call first, the statement it implements, and an example. A new pre-deploy step reads the compiler's own documentation output and checks it. The standard and an example comment are in `docs/procedures/FunctionCommentStandard.md`.

The check refuses a comment that states something wrong, wherever it is. That covers a statement id that does not exist, is retired or is held, a refusal the function cannot raise, a preview that is not a read-only function, an event that is not declared, and an example typed by hand. Examples are placed by a tool from the specification's worked examples, so until those exist the comment says the example is owed.

A function missing a part is refused only in an enforced path. The refactor adds its new directory there, so its code is written to the standard from the start. The code that ships today is in no enforced path, so a batch change or a facet split is not held up. Its gap is counted instead: 213 of 2,535 callable functions (getters included) meet the standard today.

Every action that names no preview is listed in a generated gap list for the refactor, 820 today. The ABI export rewrites the list, and the check refuses a stale copy.

Not yet compared: an input's unit and range against the input table, and an example's figures against the worked example. Neither source exists yet. The generated "Calling the contracts directly" reference and the wallet description files follow in later changes.

Advances #3951.

> Caveat: the unit, range and example comparisons wait for the input tables (#3950) and the worked examples (#3949).

_Committed 2026-12-06 06:56 UTC (b9ac90cad)._
<!-- assembled-fragment: 3951-function-comment-standard.md sha256=f073cfe71771506b0a168aa1f38a81c5f2d3790c05d6490273fc4ffab64c8d49 -->

## Price guard — one safe rule for reading every price source (#4003)

The price guard now reads every outside contract through one rule: the feed registry, each primary and peg feed, a rate source, the sequencer's state, the Pyth cross-check and each secondary source. Each read is handed a fixed amount of gas, and its reply is taken only when it is exactly the length expected, with every value checked to fit its type before it is used. A source that reverts, answers in another form, answers at great length or spends all its gas is a failed read, and the guard decides what that failure means source by source. The token-rate reference reads its sources by the same rule.

What a failed read means follows the price statements (PRC-030, PRC-040, PRC-041, PRC-130). A primary part that cannot be read is a distrusted price: the read refuses and the price status reads as distrusted, never as "no price". The same holds for a stale or zero primary answer, a sequencer that reads down, and a feed quoted in ETH where no ETH price is set. Only an asset whose settings name no price source at all reads as having no price. This matters where "no price" hands a lender the whole collateral: a step that meets a distrusted price now refuses and waits instead. A secondary source or a Pyth snapshot that cannot be read gives no information, and the read goes on under its other rules.

A read that could not be handed its full gas refuses by name (price read out of gas), so a low gas limit can never turn a source into a missing answer. The bounds of the longest read add up to less than the read's budget, and the Diamond now hands the guard the figure the guard needs for its deepest read. That figure is headroom, not gas spent. To keep the longest read inside the budget, the guard holds at most three peg references, and a rate source's bound is 150,000 gas.

When a source is set, the guard checks it answers in the expected form and refuses one that does not. A secondary or Pyth source that refuses the question is still accepted, since it may simply have no value yet. A new view reports what each secondary source's read gives for an asset (unset, removed, failed, no reading, agrees, disagrees), so the daily launch check can report a source that is set but never counts.

On a network that reports its sequencer's state, a sequencer feed that cannot be read is now distrusted too (owner decision 2026-11-29, PRC-135, PRC-136, PLT-090, PRM-106). While it cannot be read, no price is vouched for. The loan clock counts the time as an outage: an end of grace that falls inside it moves to its end, so no loan defaults because a broken feed hid an outage. Repayment and adding collateral stay open throughout. How long the feed was out is known from a record. Anyone may call the guard's new record step, and a keeper pass (shipped disarmed) and the default and liquidation steps also call it. The record opens an episode at the first failed read it sees and closes it at the first good read after. A caller that cannot hand the read its full gas is refused, so a low gas limit can never record a failure. Until a failure is recorded, the clock counts the outage from now. The episode's window runs through the usual one-hour recovery after the first recorded good read. The protection of one episode lasts at most 7 days past its first failure. Past that the episode protects no loan: deadlines run again and a loan may become defaultable, while prices stay distrusted until the state can be read. That cap is a bounded guard setting (1 to 30 days), changed only by the guard's delayed change. A lasting failure ends only through the guard owner's delayed change of the sequencer feed. Every record that finds the feed unreadable or answering down says so in an event, and the keeper alerts the operators.

Closes #4003

> Caveat: the daily launch check row that reads the new per-source view belongs to the launch check (#3937) and is not part of this change.
> Caveat: the per-facet ABIs and the error catalogue change (one error removed, five added), so the keeper bot needs an ABI sync with this build.
> Caveat: the sequencer record keeper pass ships disarmed (SEQUENCER_RECORD_ENABLED); until it is armed, an episode is recorded only by a default or liquidation, or by anyone calling the record step.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 4003-price-guard-safe-read.md sha256=d6a7bccea8a3518f86a851d2e88c99330ca500aeec3995cdf4feb4c04146ccd3 -->

## App — set a borrowing's settings again after a refinance (batch 2026-11)

A refinance closes the old loan and opens a new one. A borrower's standing
settings (collateral top-ups, interest and due-date payments from the reserve,
the exit instruction and automatic extension) belong to the borrowing the old
loan counted in, not to the loan, so the new loan starts with none. The loan
page of a loan a refinance opened now shows the borrower-position holder that
borrowing and its settings, and offers the one step that adds the new loan to
it. Nothing is copied or signed again and nothing happens on its own: the
borrowing's own settings act on every loan in it.

The card finds the earlier loan from the refinance event in the transaction
that opened the new loan, read from the chain's receipt, and finds the
borrowing from the membership history filed under the earlier loan. It never
asks the chain which borrowing the earlier loan counts in now, because a closed
loan counts in none. Before the holder confirms, the card lists every setting
that will act on the new loan with its figures, says that adding the loan
moves no funds, and says plainly that until it is added the new loan has no
standing settings.

When the owner's account is protected and adding the loan would loosen its
settings, the contract makes the change wait the protection delay. Loosening
is measured against the settings the loan has now: a sale instruction it does
not have, or one that acts sooner, more widely or in a fast market, and
renewal limits switched on or allowed a higher highest rate. The card applies
that same whole rule, written once for the app as the contract writes it
once, so it never omits the wait for a borrowing whose only new setting is
automatic extension. It says so before the step, then shows when the change can complete and offers
the completion once it is due, or a cancel. A lock of the protected vault
cancels a waiting change; the card then offers the step again. While the
vault is locked a change that would wait is refused, and the card names that
refusal as the lock rather than showing a bare error. A borrowing on
a different pair, or one another account owns, is named and not offered.
Every refusal (a setting that cannot act on this loan, a lock, a pause, a full
queue of waiting changes) is the contract's own, read by simulating the call
before the wallet is asked.

Advances #4068.

> Caveat: covered by unit tests only so far; an Anvil drive needs an indexer stub answering per-loan activity and a borrowing with settings set before the refinance.
> Caveat: when the indexer cannot answer, the card says it could not check, rather than showing nothing.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 4068-app-refinance-set-settings-again.md sha256=0a8bd4e770d4f19c12c0d1894cb8c4096994f1fb7d6cd3ecccdd7ead67deb5fc -->

## Keeper — one switch and one key per outside market-data source (#4077)

The keeper reads three outside market-data sources. CoinGecko and CoinPaprika feed the daily asset rankings, and CoinGecko and DeFiLlama feed the check that lets an asset reach the top confidence tier. All three were read through their free public access, which does not cover a commercial platform using them. Each source now has its own switch and its own key setting, shared by every pass that reads it, because a plan is bought from one source at a time. The switches are `MARKET_DATA_COINGECKO_ENABLED`, `MARKET_DATA_COINPAPRIKA_ENABLED` and `MARKET_DATA_DEFILLAMA_ENABLED`. The keys are `COINGECKO_API_KEY`, `COINPAPRIKA_API_KEY` and `DEFILLAMA_API_KEY`, set only in the keeper machine's env file. Every switch ships unset.

One rule decides how a source is read:
- A switch that is not on means no pass reads the source.
- With its key set, the source is read through its paid API.
- Without a key, a keeper with no mainnet RPC reads the public API as before, so testnets keep today's behaviour.
- Without a key, a keeper that serves a mainnet refuses the source by name. It says so once at start-up and again on every run. A mainnet uses a source only under a plan that allows it, and the key is the one sign of that plan the keeper can see.

The key never appears in a log line, an error or a stored row. CoinGecko and CoinPaprika take it in a request header. DeFiLlama's paid API takes it in the URL, so the keeper never prints that URL and removes the key from any failure text.

A source that is off or refused is read by no pass:
- The rankings write nothing for it, so its stored rows age out and the app stops showing them.
- The confidence tier does not ask it. Under the confidence-tier rule approved the same day (its own note), outside data only ever holds a tier back, so a source not read holds nothing back.

The asset rankings pass keeps its own arming flag, `ASSET_RANKINGS_ENABLED`, in front of the source switches.

Advances #4077. The badge's move to the platform's own liquidity tier and the app's handling of rankings as an optional extra line belong to the app's part of the card.

> Caveat: the paid hosts and key headers are the sources' published ones and should be checked against the plan actually bought before a mainnet source is switched on.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 4077-market-data-source-switches.md sha256=f2b9de05178c062dfbb4765dfcc10d7518ee98deff919e5ac5c7316a66146336 -->

## Contracts — the fallback side of a match leg gets its own facet, and a cash-out advance is settled when a match closes a fallback loan (PR #4155)

The internal match facet had grown past the contract size limit. The part
of a match leg that writes a waiting fallback loan's record now lives in its
own facet: ending the fallback as a cure does, closing the loan in kind, or
rescaling the record to what is left. The match facet reaches it with one
call per leg on a fallback loan. Nothing about a leg's outcome changes. The
match facet now has about 1.7 KB of room.

There is one fix in the same place. A match can leave a waiting fallback
loan with a row too small to use, and it then closes the loan in kind. If
that loan's lender position had a cash-out advance open, the final claim was
written while the fallback record was still active. The advance was not given
its part of the row, as if a retry were still to come, and none ever was.
Now the close settles the row in kind on the spot, at the rate the fallback
itself used, as the claim and the dated end already do. The advance takes
collateral worth what it is owed, and the holder keeps the rest.

The two internal match gas budgets were raised to the measured cost plus 10%.
The match was already over them before this change, and the new facet adds
one call per fallback leg.

The new facet must be refreshed together with the match facet and the rest
of the fallback custody family. The curated facet refresh refuses a Diamond
that does not already have it.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: 4155-fallback-match-leg-facet.md sha256=39cd0d6d65354c59da885eb2d3a4573c37daeb180a84e6cc42f5f18804e803c2 -->

## alpha05 and agent — read-only access links (PR #4257)

An owner can now give an accountant, a partner or a co-owner a link that opens a read-only view of the owner's address on one network: its loans, its open offers and its vault holdings. The page the link opens loads no wallet code at all, so it has nothing to sign with; the build walks every chunk that page can load and fails if any of it is a wallet library or the app's own wallet setup.

The owner makes, lists and withdraws links on Settings, each by signing a message, never a transaction. The link's secret is drawn by the owner's browser, and only its hash is signed and sent, so the alert service never receives the secret when a link is made. The link the owner shares carries the secret after `#`, which a browser never sends to a server; the page sends it once to the service's open route to learn which address and network to show. The service keeps the hash, the label, the network, the dates and when the link was last opened, and nothing else.

A link keeps the network it was made on and never widens. The create screen and the owner's list name that network, and the page says that it covers that network only and that the address may hold positions elsewhere. A loan, offer or vault read that fails is shown as unknown, never as empty or zero. The create screen also states the limit: the account's activity is public on the chain anyway, and withdrawing a link stops it at once but cannot make a person forget an address they have already seen.

A withdrawn, expired or never-made link answers the same "this link is no longer active" and shows nothing about the account; a link the service could not check is said to be unchecked, never withdrawn. Labels are shown only to the owner, never on the page. Opening is rate-limited per caller, links expire after the period the owner picks (one day to a year), a wallet may hold at most twenty live links, and deleting a wallet's data removes its links. The new shared table is not archived, so a restore can never bring back a withdrawn link.

Closes #4207

_Committed 2026-12-06 04:45 UTC (d04499e5f)._
<!-- assembled-fragment: 4207-read-only-access-links.md sha256=aa60c148a9aed4c262c615e858ca3e8c980fa55f64a35cf847ce8f738979555d -->

## Indexer, agent and app fixes — the app asks the chain whether a moved position's route is dead (PR #4251)

A position NFT can always be transferred, but a protocol route bound to it (a lender sale listing, a preclose offset, a collateral listing or a swap-to-repay order) can complete only while its token has not moved since the route opened. Until now the connected app learned whether a route was dead only from the indexer, which works it out from the transfers it scans. The Diamond now serves the rule itself (`isPositionRouteDead`, the same rule its permissionless teardowns apply), so the app asks the chain first.

The loan-sale and offset cards on a loan's page ask the chain's read for the route they have just found open, and fall back to the indexer's verdict only when that read fails. An answer neither source gives is still stated as unknown, never as "still live". The NFT verifier now states each token's own verdict beside the general rule. If the token has moved since its route opened, it says the route can no longer complete and anyone can cancel it to close it out. If the check does not answer, it says the app could not tell.

The read answers "dead" for a token with no route at all, so the app asks it only for a route it has established is open. The offer lists still read the indexer's verdict, so they need no chain read per row. The refinance card already reads the chain's own record of the request and is unchanged. The shared position-NFT library gains the call and the read, so the keeper, indexer and apps build it the same way.

This is the app part of #4245 (PR #4251). The keeper part shipped with #3336, and the indexer part follows separately.

_Committed 2026-12-06 00:20 UTC (d498adc39)._
<!-- assembled-fragment: 4245-app-dead-route-verdict.md sha256=944a50fe99007887ff557a6df09d03a014a6c6fea12c5fad21f2fa63ef69eb22 -->

## Indexer, agent and app fixes — a single-position screen states a dead route only from the chain (PR #4254)

The design ruling on #4245 says a screen about one position, the kind that offers "cancel to close it out", states that a route is dead only after asking the chain, and that lists use the indexer alone. The loan-sale and offset cards used the indexer's verdict as a fallback when the chain read failed. Now they say they cannot tell instead. The refinance card states the indexer's reason, that the position moved, only for a request the chain itself says no longer stands.

The ruling also says "cannot tell" is never presented as "can still be taken". The offer list and the marketplace used to show a position-bound row whose verdict the indexer could not give exactly like a live one. That row now says the app cannot tell whether it can still be taken, and that the review checks before anything is sent. The accept button stays, because the review and the protocol decide. A row from an older indexer that sends no verdict at all is treated the same way, unless its other markers show it is tied to no position, and the wording says "if it is tied to a loan position" because such a row may not be.

Part of #4245 (PR #4254).

_Committed 2026-12-06 02:38 UTC (da20abc95)._
<!-- assembled-fragment: 4245-dead-route-chain-only-on-single-screens.md sha256=51d5b531ac40478e8d1171d238ad688c71ee550e4cc7510152b93e14b770df3a -->

## alpha05 — Says when a listing or an order can no longer complete (#4245)

A loan-sale listing, an offset offer or a refinance request is tied to a
loan position. When that position moves to another wallet after the offer
was posted (or its loan closes, or a newer refinance request replaces it),
the offer can never complete. It stays on the book, holding what it
locked, until it is cancelled, and from then on the protocol lets anyone
cancel it; what it holds always goes back to its holder. alpha05 now reads
the protocol's own answer for this and says it, instead of relying only on
the index's word.

On an open offer's page, and against the row in Your offers, such an offer
now says it can no longer complete. Its creator is told to cancel it to
close it out. Any other wallet is told that anyone may cancel it now and
that nothing comes to whoever cancels, and gets the cancel itself, through
the same reviewed and measured flow. Taking an offer now refuses on the
protocol's word as well; where the protocol answers that the offer is
still live, an index that thinks the position moved no longer blocks it.

A swap-to-repay order works the same way: once the borrower position moves
after the order was placed, the order can never fill. Repaying, repaying
in part, adding collateral and taking collateral back already waited for a
pending order; they now say when the order is one that can no longer fill,
and that anyone may clear it, which this app does not offer yet. Where the
chain gives no answer, an offer's page, Your offers and these screens say
that the answer could not be read, never that the offer or order is live.

alpha05 has no collateral listing or batch sale surface, so there is
nothing to mark there.

_Committed 2026-12-06 02:15 UTC (c85c69ef2)._
<!-- assembled-fragment: 4245-dead-route-verdict.md sha256=bb41ef646d3a9d49059ba67f9995db177777c888b5992c12641556f3f84ebb7c -->

## The wave suite runner splits a chunk solc cannot compile

The step that runs the top-level suites a wave's change reaches now handles
solc's internal "Tag too large for reserved space" error itself. In the fifth
wave's run, three chunks of 25 suites stopped on it although each suite
compiled alone, and the chunks had to be run again by hand at half size.

When a chunk stops on that error, the runner splits it in half and runs each
half, down to one suite. Any other failure, a compile error or a red test, is
reported red as before, without a retry. The summary says how many chunks were
split, and a stub test of the runner now runs in CI.

Closes #4299.

_Committed 2026-12-06 16:27 UTC (f0a93dd13)._
<!-- assembled-fragment: 4299-wave-suites-split-on-tag-error.md sha256=4e19b4610f2b857d7cab6ce186cc62a6fb9fff28ac743d409a83e09b63dbf2c2 -->

## Keeper — the published rule for an asset's confidence tier

The keeper decides an asset's confidence tier, which caps how much a new loan against it may borrow, from the platform's own sale routes. The owner approved a new rule for it on 2026-11-29, with security's additions, and the keeper now follows it. Outside market data no longer decides any tier.

Each run asks every enabled sale route what a sale of each tier's test size would net. The measured step is the highest size that clears the slippage limit on at least one route. A run in which no route answers is no evidence and changes nothing. Runs come every minute, each starting at a random point in its first 20 seconds, so their times cannot be predicted.

A step up comes one at a time. The routes and the chain's own measurement of the same sizes must both confirm the step's depth for 24 hours, or for 7 days to reach the top tier. Time across a gap of more than 15 minutes between runs with evidence does not count, and a missing run does not end the count. A run that does not confirm the step ends it. A step down happens at once, by as many steps as the routes measure, and never waits for the chain. Each time can be set longer by the operator, never shorter.

DeFiLlama and CoinGecko stay optional, each behind its own switch and key. They are asked only about an asset the routes measure at the top tier. A clear answer against the asset holds it one step below the top at once. That means DeFiLlama finding it listed as collateral on no curated venue on that network, or CoinGecko not listing it or putting both its market cap and its volume under their thresholds. So with DeFiLlama on, an asset that no curated venue lends against on that network is held one step below the top. A "not found" from CoinGecko is a clear answer against; a failed request is not, and holds nothing back. A source that has given no clear answer for 7 days counts as off, which every run says and the operator chat hears once a day. Before this change, a source that was off or failed held every asset below the top tier.

The pass keeps its evidence in the keeper's private database, where no other service can write it, instead of the shared one. It always measures and records. It sends a tier change only when its new switch, `LIQUIDITY_TIER_ENABLED`, is on, which it ships off. Every change it would make is logged with the evidence behind it either way. The settings `LIQ_CONFIDENCE_MIN_CHECKS`, `LIQ_CONFIDENCE_MIN_WINDOW_DAYS` and `LIQ_TIER3_DISABLE_DEFI_LISTING` are gone.

There is no on-chain governance lowering of a tier yet. When one exists, the keeper will read it as a second ceiling beside the chain's own measurement.

The 30 days before a new top-tier asset counts toward the exposure limit is the contract's part of the rule and comes with the second wave.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: confidence-tier-rule.md sha256=c7b58f8e1fad49b20a15e60584b8f518ad59fba03a1c14fcf5d933948865fb77 -->

## Thread — Rentals: the renter update to a collection is bounded (PR #4155)

When a rental opens, ends or changes hands, the user's vault passes the renter to the NFT collection itself (the collection's own rental standard), so that marketplaces and games reading the collection see the right renter. That call now runs with a fixed gas allowance, and so does the check of whether the collection supports the standard.

Ending a rental (a repayment, a default, a close-out) no longer depends on the collection accepting the update. If the collection refuses, or uses up its allowance, the vault still clears its own renter record, emits a renter-forward-failed event naming the collection and token, and the loan settles as usual. The vault's own record is what the platform reads, so nothing the platform pays or releases depends on the collection's answer.

Opening a rental stays strict: if a collection that says it supports the standard refuses to take the renter, the rental is refused by name rather than opened with a renter the collection does not know about. A call that arrives with too little gas to give the collection its full allowance is refused by name too, so the outcome never depends on how much gas the caller chose to send.

> Caveat: a collection that refuses the clear keeps showing the old renter on its own records until it accepts a later update. The vault's record, the platform and the event all show the rental as ended.

_Committed 2026-12-06 00:21 UTC (84fc24462)._
<!-- assembled-fragment: rental-renter-forward-bounded.md sha256=0ad83b08e871e5917fbb523eb71ddaa4f202c143dfc1f63a4bb88e74234d8727 -->

## alpha05: plain words for every protected-account step in the activity list

The activity list now has its own line for each protected-account and
recovery step a wallet can take part in: protected mode switched on or off,
settings asked for, applied or cancelled, a recovery address proposed, set,
cancelled, dropped or cleared, the recovery claim and its setting, a move of
the account's positions, a confirmed destination, a cancelled signer change
and a recovered account. Before, these steps would have shown as a kind the
app has no words for. This lands ahead of the indexer change that starts
listing them for each wallet.

_Committed 2026-12-06 07:41 UTC (8de760d8f)._
<!-- assembled-fragment: vault-protection-activity-labels.md sha256=4aa4d207e379fafdd0ce020698ab168a1364eaf0cd90de2d634f9a8919ca34c4 -->
