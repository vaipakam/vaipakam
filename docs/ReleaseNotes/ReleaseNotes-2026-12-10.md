# Release Notes — 2026-12-10

Batch wave 7 (PR #4405) landed today. In short:

**Payments to the lender side.**
- Every payment to a loan's lender side now goes through one place and states what it is for and how much of it is principal.
- A payment the lending token refuses no longer stops the step that makes it. It waits in the payer's own vault and anyone can release it once the token allows. The treasury's share works the same way.
- A lender position that takes a second advance keeps the first advance's figures readable.

**Borrowers.**
- The borrower-position holder can repay a loan, or add collateral, from the money in their own vault.
- Steps that move a borrower's money out of a vault for a loan wait out the withdrawal delay, and are refused while the account is locked.

**Prices.**
- A price can be required to be confirmed by a fresh reading from a second source, and is held until it is. Liquidations and defaults have a bounded way through when that source goes silent.

**Vaults and position tokens.**
- A vault can pin only a version that has passed the full code wait.
- A vault can't be created for addresses that cannot have one.
- A vault's orders can't fill while the platform is paused.
- Each position token's description names its genuine contract address.
- The contracts people check sit at the same address on every mainnet, and position token ids carry the network number.

**Loan creation.**
- The first stage of same-call loan creation is in. Nothing changes for users: the steps that open a loan now hand each other the terms directly, without first saving them.

### Every lender payment states what it is for and how much of it is principal (#3268)

Advances #3268.

Every payment owed to a loan's lender side now leaves through the one settlement
host, and every one of them carries its terms: the loan, the lender's position
token, the purpose of the payment (today always a repayment), the asset, the
amount, and the part of that amount that repays principal. The host refuses
terms that name another position token, carry no purpose, or claim more
principal than the payment holds. Each payment states the same terms in one
event, `LenderLegPaid`, with the payer and whether the payment was delivered or
left waiting in the payer's vault.

The routes that used to pay the lender side outside the host now go through it:
the discounted liquidation's lender share and the fallback retry's lender share
(both left waiting in the vault the money came from when the token refuses the
lender's vault), and an internal match's principal leg (vault to vault; a token
that refuses it undoes the match, which is optional, so nothing waits).

A payment the token refuses waits in the payer's vault as before, and its
record now keeps the purpose and the principal part with the amount. A waiting
record on a loan that stays open takes only payments of the same asset and
purpose, and its principal part adds up across them. The lender's claim now
moves a waiting payment after the claim-time fallback resolution rather than
before it, so a share the fallback retry left waiting in that same claim is
moved before the payout instead of being looked for in the lender's vault.

The in-kind default's collateral move and the fallback's collateral slices are
unchanged: they hand the lender collateral, not a payment, and are the in-kind
ending the receipt work will name.

An in-place extension's interest to the lender side now goes through the same
host. Open seller claims are paid first, then the holder's share reaches the
holder's vault; a token that refuses it undoes the extension, which is
optional, so the loan keeps its date. A refused collateral hand-over in kind
now waits with a mark that says it is collateral handed over, not a payment.

_Committed 2026-12-10 18:34 UTC (509bf10fc)._
<!-- assembled-fragment: 3268-lender-legs-carry-their-terms.md sha256=e057b2088c359bdaf631214ce5e4ad58999f16fa83afbc8fdd39d3199900a5e8 -->

## Cash-out — every lender leg parks instead of reverting

A lender payment the lending token refuses (a frozen lender vault, for instance) used to revert most open-loan and close-out steps that pay the lender side: partial repayment, periodic interest, the periodic forced sale, partial liquidation, swap-to-repay, the collateral sale, a filled swap intent, preclose, the obligation handover, the offset completion and the refinance payoff. Because some of those are a third party's step or not the borrower's choice at all, a frozen lender vault could push a borrower into a full liquidation or block someone else's fill. Every lender leg now leaves through one host, which delivers the leg or, when the token refuses it, leaves it in the payer's own vault under a lien for the lender side, and lets the step complete. The fixed gas allowance for the attempt and the rule that a leg parks only when the payer holds all of it apply to every route.

A payment on a loan that stays open parks as a held record keyed by the loan and the payer. A second refused payment from the same payer adds to it; a different payer gets its own record, so a later holder of the borrower side is never refused because an earlier payer's leg is waiting. Anyone may release a record once the token allows the move: it lands in the lender's vault and joins what the lender position holder is owed, exactly as if it had been delivered. The lender side's final claim waits until every held record is released, because it pays the sum of what arrived. A close-out keeps its one record per loan, released by the lender's claim as before.

The refinance payoff parks in the borrower's vault: the new loan's opening payment is delivered there and the old loan's payoff stays under the old loan's lien for the old lender, so the old loan is Repaid and the refinance completes. If the borrower's vault refuses too, the refinance reverts. Lender exits (sales, takeovers, the advance's lender leg) still refuse the whole step, since a payment for a lender's side is never held.

The treasury's share parks the same way on every settlement and payment step, so a frozen treasury stops none of them, a liquidation least of all: partial repayment, preclose direct, the handover, the offset completion, the daily rental deduction, the interest booking, the periodic forced sale's fee, partial liquidation, partial and full swap-to-repay, a filled swap intent, the discounted liquidation, the extension charge and the advance's fees. A refused share waits under a lien for the treasury where the money came from (the payer's vault, the stored borrower's for sale proceeds, the liquidator's for the discounted liquidation) and anyone releases it once the token allows. An interest payment parks both its legs by source too: a stranger paying from a wallet parks in their own vault, created if needed, and a reserve payment in the reserve holder's vault. The plain treasury helpers remain only for the treasury's own operations. The lender legs of an extension and an advance still refuse: the lender's own loan is simply not extended, or their advance not opened.

An open-loan payment is booked into the held store in one place on the lender side's own host, whether it was delivered at once or released later, so the settlement host and the lender side's host are refreshed together. The curated in-place refreshes refuse a Diamond from before this change; it reaches a chain by fresh deploy. The keeper pass that releases held records is a recorded gap and ships disarmed. The design is in `docs/DesignsAndPlans/RefusedSettlementLegDesign.md`, sections 2, 8 and 10.

Two orderings hold across the wait. First, an advance against the lender position is paid before the loan's end closes it. When the final payment arrives while an earlier payment is still parked, the final payment pays the advance at once (so its interest stops on that money), but the advance stays open. Each parked payment pays the advance first when it is released, and the last release closes it, stating any part still unpaid as its shortfall. An in-kind end waits whole and is split at the last release. The wait is stated by its own event, and the lender side's claim already waits for every parked record. Second, a seller is paid before the buyer. A parked payment's interest was earned by whoever held the position when it was paid. If the position is sold before the payment is released, the sale turns that interest into the seller's claim, and the release pays the open seller claims first out of what arrived, from the stored lender's vault into the seller's own, as a delivered payment does. The holder's held store books only the rest, so the interest is never counted to both.

Closes #3396

_Committed 2026-12-10 18:34 UTC (509bf10fc)._
<!-- assembled-fragment: 3396-park-every-lender-leg.md sha256=97f198902244593f25b41b307a8847709774151de6e1febac356a788ae561212 -->

## Thread — Same-call loan creation, stage 1: the offer and the fill travel as values

Stage 1 of the same-call loan creation work changes how a loan's terms move between the steps that agree it. It changes nothing a user sees: the same loans open on the same terms, with the same events. The change is in what the steps hand each other.

Until now, a match wrote its agreed figures (amount, rate, collateral, matcher, the lender offer) into storage, called the accept, and deleted them afterwards. A signed-offer accept stored its real taker the same way, and the fee charge stored the loan id it had charged for and the integrator it had paid, for loan creation to read back. Each of those was a stored record whose only job was to carry a value to the next step in the same transaction. They are retired. The fill's figures now travel as one value from the step that agrees them to the steps that open the loan, and whether the fill is a match is a field of that value, not something read from storage.

The accept now reads the stored offer once, when it starts, and hands that value whole to loan creation. Loan creation no longer reads the offer record at all. The other steps it calls (the origination rate, the cadence rule, the initiation-fee charge) are handed only the figures they read, each as a named set declared in one file. This is what the next stage needs: a fill from an Auto-lend slot or an instant borrow will build its lender side in the call and never store it, so no step after the builder may depend on a stored record.

Building an offer and storing it are now two steps. Every check that makes an offer valid runs when the offer is built; the one writer of a new offer record is on the offer book facet. The offer creation and materialize hosts both use it, which also brought the materialize host back under the contract size limit. The accept facet's room for reading the offer once came from a separate pure move, which put the accept-terms check on its own facet first.

Every entry point that takes one of these carried values refuses any caller but the platform itself. A new pre-deploy check reads the compiler's syntax tree and refuses a build where such an entry point is open, and a test shows each refusal at run time. The retired storage fields keep their slots under retired names, so the storage layout only grows.

Advances #3851 (stage 1 of 5). Stage 2 makes slot fills and instant-borrow fills stop creating a resting offer for each fill.

> Caveat: the maker's price-move guard and the Full-tariff charge still read records keyed by the stored offer's id. Both are properties only a stored offer can carry, and a fill built in the call has neither.

_Committed 2026-12-10 18:34 UTC (509bf10fc)._
<!-- assembled-fragment: 3851-same-call-stage1.md sha256=affde4e643f13a3ea0145aaa5b585b4c5c072254970e0c8e6ffa74852992a818 -->

## Rate reference — every price confirmed by a fresh cross-check reading, or held (PR #4405)

The price guard can now hold a cross-check source for each asset. Where one
is set, a price is trusted only as the guard's rule allows: a fresh reading
from that source that agrees confirms the price, a fresh reading that differs
beyond the limit refuses it, and a price that has not moved for longer than a
general limit (one hour by default, settable between ten minutes and two
hours under the guard's delay) is refused until a reading confirms it. A
price within a currency peg needs no reading. A reading counts only when it
is positive, sure of itself within the confidence bound, not dated in the
future and fresh within the reading limit; an older reading never displaces
a newer one. Nothing new is gated: the rule applies only where a step
already asks the guard for a price, so repayments, added collateral and
exits are unaffected.

A price refused for want of a reading is a distrusted price in every place
that sorts prices, never a missing one, so a close-out never reads it as "no
price" and hands the lender all the collateral. Its refusal names the asset
and the source. The divergence refusal now names the asset too, so its
selector changed; the price cache keeps the longer refusal whole.

A silent source cannot stop close-outs for ever (PRC-113). Anyone may
announce on-chain that an asset's source holds no counting reading while
its price needs one. From one full wait after that announcement (PRM-114:
one hour by default, settable between thirty minutes and six hours under the
guard's delay) until two waits after it, a liquidation, a time-based default
or a fallback split may use the primary price alone, where that price is
still inside its own feed's update window. Any reading the source publishes
after the announcement ends it, an unsure one included: the source keeps
only its newest reading, so a newer unsure one could otherwise hide a
differing one and revive the announcement. Bringing the source's last stale
reading again does not end it. Time inside any sequencer outage window after the
announcement, every one and not only the latest, does not count toward
either wait (PRC-115), and no announcement can be made during one. The
guard walks back over the sequencer feed's recent rounds to find them; time
it cannot account for counts as outage, so the wait opens later, never
sooner. Those outage reads live in a small stateless contract of their own,
the sequencer outage clock, which the reader pins at deploy and only reads
from: the reader had no room left for the walk. New borrows and withdrawals never proceed on an unconfirmed price,
however long the source is silent.

A differing reading is never lifted by time (PRC-114): it refuses until it
stops counting, or the cross-check is removed under its announced wait. A
removal waits a fixed 48 hours, the same wait as a secondary source's
removal and not the guard's delay, and the owner or the guardian may cancel
it until it is carried out; once carried out it reaches every price version
at once. Setting or restoring a cross-check waits the guard's delay
(PRC-213).
Anyone may record whether such a hold is in progress; the guard then
announces when it starts, while it continues and when it ends, which the
keeper's operator alert follows. The guardian can mute an asset's
cross-check at once, but a mute only refuses more (PRC-122): it lifts
neither refusal, and a muted reading still confirms.

Close-outs are recognised by the outermost entry of the transaction: the
reentrancy guard now records the entry's selector beside its caller, and
the oracle facet retries a close-out's read on the close-out form only
when the ordinary read refused for want of a reading (or, for a price
status, read it as distrusted). The guard's read
budget now covers the cross-check reading and the outage check (855,000 of
the 1,000,000 a price read now holds, raised from 900,000 so the read's own work keeps its room; the Diamond hands the guard 1,190,000 per read, up from 1,080,000).

Closes #4009. The keeper pass that announces silences and records
divergences ships with it, disarmed (the cross-check reading pass, armed by
its own switch); it reads each active loan's assets every minute, sends a
note only when the guard's record would change, and tells the operators.
A token priced by rate is watched through its binding: the pass reads each
nominated token's rate binding and watches the underlying asset in its
place, each asset once however many tokens reach it, and its alerts name
the tokens priced from that asset. A binding it cannot read is named in the
run's log, and the token is not watched in its place.
Attaching the signed reading to liquidations and defaults is #4010.

> Caveat: a rate-priced token is cross-checked on its underlying asset, so its cross-check is set, read and announced on the underlying.
> Caveat: the guard has about 80 bytes of size room left; the new notes and five plain reads run through its reader to fit, with the same interface.

_Committed 2026-12-10 18:34 UTC (509bf10fc)._
<!-- assembled-fragment: 4009-cross-check-reading.md sha256=f683a4b8fc4a289407c062eaa7200c65f9a8addb6aef151a73c6c5bdf4efe098 -->

## Cash-out — repay and add collateral from your own vault

The holder of a loan's borrower side can now repay the loan, in full or in part, from the money in their own vault. They can also add collateral from that vault. No wallet transfer and no approval are needed, because the money is already in the vault.

The repayment is the ordinary one, paid from a different source. The new entries name the holder as the payer and the vault as the source, then run the usual full or part repayment, with every check, figure and event of a wallet repayment. The money leaves the vault once, whole, then the treasury share and the lender's due go on from there; a full repayment's leg the token refuses waits in the payer's vault under a lien, as after a wallet repayment. Only the holder's own money can pay: what they could withdraw right now, never a loan's collateral, a reserve, an offer's funds, a claim held for another party or a parked leg. A protected account spends only its Ready balance. Only the holder may pay this way, from the vault that holds the loan's collateral, and only for loans of an ERC-20 lending asset. Anyone else repays from a wallet.

A repayment from the vault opens once the borrower side has been held for the withdrawal delay, and a locked account pays only from a wallet. The rule is not tied to these entries: it judges every movement out of a vault by its shape. A movement (or an allowance) that leaves a vault and names a loan whose borrower side that vault's owner holds, or once held as the stored borrower, waits and is refused while the account is locked, unless it returns the value to the owner's own side or is a step the platform forces. The forced steps are one closed list kept beside the rule: liquidation and default legs, the fallback's retry sale, claims, backstop legs, a prior seller's claim, a rental's daily deduction or its settlement at default, a recovery's clawback or sweep, a consolidation, and VPFI into the recycle bucket. A reserve draw, or the release of a parked repayment leg, passes only for the money its own lien released in the same step. A rental's return, at term or early, is servicing too: it pays only the rent owed then (all of it where the rental charges the full term) and releases the rest, so its lender share is credited in the same step, and it never waits and is not refused while the account is locked. Everything else waits, whatever route sends it: a renewal's charge beyond its reserve, swap-to-repay (full and part), the exit instruction's runs, the limit-order swap-to-repay, a swap of the whole collateral into another asset, rent paid ahead from a rental's prepayment, and the listing of a loan's NFT collateral for sale. A repayment from a wallet never waits. A lender leg the rule refuses is refused outright, never parked in the vault as if the token had refused it, and the part repayment's preview names that refusal for rent paid ahead.

The delay is one value, read through one getter: the account's own where protected mode set one, else the platform's governed withdrawal delay, 24 hours by default and settable by the admin between 12 and 72 hours. It is counted from the loan's opening or the holder's receipt of the borrower token, whichever is later; the position token contract records that receipt at every mint, transfer and recovery, so a replacement wallet waits again. A movement into the platform, or an allowance, that should name a loan and names none is refused.

An exit run that would be refused is skipped with a new reason, the side is newly held. A new read, `holderStepBlocker`, says what stops such a step and when it opens, and `withdrawalDelayOf` gives the delay in force for an account. A new build check keeps the forced reasons to the steps the platform forces, and keeps the rule's lists and the build check's lists the same.

Adding collateral from the vault moves the holder's own balance under the loan's collateral lien; nothing leaves the vault, so it does not wait, but it is refused while the account is locked and when the collateral sits in another party's vault.

Closes #4211

_Committed 2026-12-10 18:34 UTC (509bf10fc)._
<!-- assembled-fragment: 4211-repay-and-add-collateral-from-the-vault.md sha256=4fc845728fa58e23385589db0d04b4d473214b94887853a942eac5d77db1d683 -->

## Secured vault — pins wait for new code, vault creation refusals, orders unsigned in a pause

A vault owner's pin now names only a version that has been visible in the version registry for the full vault code wait. The pin is refused before that, naming the time from which the version can be pinned, and a pin that waits behind the owner's delay is checked again when it is applied. Before this change the pin was the one route by which a vault could run code the moment it was registered.

A waiting pin to a version that governance revoked since it was asked now reads as lapsed straight away: the pending-pin read shows nothing, a cancel finds nothing to cancel, and a new pin ask clears it instead of being refused as "a change is pending". The vault never runs the revoked version either way; this only stops the owner from being told to cancel something that can no longer apply.

Vault creation now refuses an address that cannot have one: the zero address, a vault, and the platform's own addresses (the Diamond, the vault beacon, the position token core and the treasury), with an error naming the address. This applies to the public creation step and to a creation a platform step makes for its own caller. No vault is created there for a flagged wallet, even inside a close-out that may still reach a flagged wallet's existing vault. In a pause, the public creation step is refused, and a platform step still creates its own caller's vault, so a payer's first vault inside a repayment or a collateral top-up goes ahead. A vault a platform step creates to pay someone else keeps its earlier behaviour for now, so no payment newly fails; holding such payments for a payee with no vault is a separate, later change (#4302), so #4267 is advanced here rather than closed. An existing vault is always returned.

While the platform is paused, every order a vault made (a marketplace listing or a swap order) reads as unsigned to the protocol asking, so none can fill during the pause, including one whose fill never calls the platform. The orders come back with the unpause. A pause that cannot be read counts as a pause.

To make room in the vault code for that check, the vault drops an unused example read of an offer amount through the Diamond; nothing in the platform called it, and the same figure stays readable from the Diamond itself.

Closes #4266. Advances #4267 (the held payout for a payee with no vault is #4302). Closes #4268.

> Caveat: the vault code and the vault beacon change, so this reaches a chain with the fresh deploy.

_Committed 2026-12-10 18:34 UTC (509bf10fc)._
<!-- assembled-fragment: 4266-4268-vault-guards.md sha256=b40511c734bec2f3da4a42fa5fe6f3812faffec128fa578adf014b2c1aafa656 -->

## Position tokens — the description names the genuine contract

Every position token's description now ends with one sentence: "Only the
Vaipakam contract <address> on this network is genuine; names and pictures can
be copied." The address is the position token contract's own, written with its
checksum as wallets and marketplaces show it, so a buyer can compare it with the
collection a marketplace shows. A copied collection can reuse the name and the
pictures, but not that address. The sentence states a fact and makes no safety
claim.

The base for the tokens' `external_url` link is now checked when an admin sets
it. It must start with `https://`, hold only plain printable characters with no
quote or backslash, and not end in a slash; anything else is refused with an
error that names the first character at fault. An empty base still clears the
link. The base is the app's origin, with no path; the setter's notes, the
configuration script and the deploy runbook say so.

The collection description no longer uses the retired positioning label.

Closes #4362. Advances #4306 (part 1, the collection description).

_Committed 2026-12-10 18:34 UTC (509bf10fc)._
<!-- assembled-fragment: 4362-position-token-names-its-contract.md sha256=49a431c7fa8c2a089cd6b9063a65e718cc65124a1204730b7fc39296226beb77 -->

## Local testing — the same addresses on every mainnet (PR #4405)

The contracts people see and check now sit at one address on every network of a namespace: the Diamond, the position token contract (`PositionNFT`), the vault beacon, the VPFI token, the cross-chain messenger and the Timelock. Each is deployed through a new factory, `AddressPlanFactory`, which places a contract at an address that depends only on the factory, the caller and a salt, never on the contract's code or constructor arguments. Their constructor arguments and immutables stay exactly as they are, so a network-specific router or treasury still differs where it must. Facets, implementations and token pools keep the ordinary deploy and may differ. Because the vault beacon and the Diamond match, every user's vault has one address everywhere too.

The plan is a file, `contracts/deployments/address-plan.json`: one row per contract with its salt label, whether it must match and its version per namespace. Mainnets and testnets are separate namespaces, so a testnet address never equals a mainnet one. A replacement bumps the row's version on every network of the namespace in one release; a must-match contract is never redeployed on one network alone. The factory has no owner and binds every salt to its caller. It is deployed through the standard keyless deployer at a fixed salt, so it has one address on every network, and the plan records that address: a changed factory build fails a test instead of quietly moving every planned contract.

The plan rows are deployed by a dedicated plan caller, `PLAN_CALLER`, a cold key that holds no role. A production chain requires it and refuses the everyday deploy key in its place; once the plan records a namespace's caller, no other key may deploy its rows. The deploy rehearsal impersonates it like the other roles.

The launch check gains two lines. The address-plan line holds each recorded address to the plan's prediction (the same on every network, so a passing network matches every other) and compares the code at it with this build's, immutables aside, since the address no longer proves the code. A plan caller or multisig address the plan does not record yet reads as unknown, never a pass. The token-id line reads the position token id base.

Position token ids now carry the network number: a network's ids start at its chain id times 10^10 (Base's token 57 is 84530000000057). The deploy sets the base once, before the first id, through a one-time admin setter that refuses any base other than this network's and any chain id whose range would pass the largest whole number a JavaScript number holds exactly. One allocator takes every id and refuses once the network's range is used. Test Diamonds that never set a base keep ids from 1, and so do the two test networks whose chain ids are too large for a base (Sepolia and OP Sepolia, outside the launch set); a production chain with such an id is refused. The app's "never minted" check reads the base.

A new pre-deploy guard (step 1d7) refuses a planned contract whose constructor or initializer reads `msg.sender`, which under the factory is a throwaway proxy, and holds the plan and its list of construction entry points together. Owner steps before mainnet: create the plan caller key, record its address in the plan's mainnet namespace, and record the governance multisig address once made with the multisig app's same-address option.

Closes #4365

_Committed 2026-12-10 18:34 UTC (509bf10fc)._
<!-- assembled-fragment: 4365-same-address-deploy.md sha256=fcb489aaa48b119330d6b0616be147267053060d0e0269abc1b7d1f8574b628b -->

## Cash-out — a second advance keeps the first one's figures readable

A lender position can take an advance, repay it, and later take another on the
same loan. The record of an advance is one per loan, and opening the second used
to start that record again, so the first advance's principal, interest paid and
stated shortfall were left only in its events.

Opening a new advance now first adds the closed one's figures to a per-loan
summary of earlier advances (how many, principal advanced, interest paid,
shortfall), readable at any time through the new `getPastAdvances` read beside
`getAdvance`. The latest advance stays in its own record as before, and nothing
about payment order or amounts changes.

A shortfall is stated only when a loan ends, and a new advance opens only on an
active loan, so the summed shortfall is zero today; it is carried so no figure
of a closed advance is ever dropped.

Follow-up from the W4 security review (fund transparency: readable state, never
a log replay).

_Committed 2026-12-10 18:34 UTC (509bf10fc)._
<!-- assembled-fragment: advance-past-figures.md sha256=78b59b0e355eb96620dd14a83ee5a2cd0995e6540c4943fad8caad63c6568c83 -->
