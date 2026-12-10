# Release Notes — 2026-12-09

Most of this day is batch wave 6b landing.

**Cash-out.**
- Before the automatic grace-period listing starts, the borrower-position holder can now opt out of it.
- What a loan holds for the lender position, the automatic listing's settings and a loan's linked sale listing are now readable.
- A borrower can preview a part repayment, including one paid from collateral, and can swap the collateral of an open loan.
- A keeper clears an expired preclose offset.

**Secured vaults.**
- Withdrawals to a wallet have a limit, and an over-limit withdrawal waits rather than being refused.
- In a pause, no new payout is queued, safety steps stay open, and the vault says when the escape route opens.
- Every signature states a deadline and can be voided.
- Vault code gains security versions, patch successors and a bounded emergency switch. The guardian's emergency revoke ends any waiting change that names the revoked version, and an owner cannot pin a version still inside its wait.

**Security and lending.**
- Opening steps refuse while the sanctions screen cannot be read.
- One switch stops a keeper address everywhere.
- The platform refuses the network's own coin when nobody asked for it.
- The liquidation handling fee and the liquidator's incentive cap are fixed when a loan opens.
- The protocol registry holds only what the Diamond reads.
- The old auto-lend opt-in marker is retired, and lenders can now see how long their money has waited.

**Public text.**
- Banned wording is removed.
- The whitepaper and overview are brought in line with current decisions.
- The marketing site runs analytics only with the visitor's consent.
- The site holds its position-lookup links until the app serves that page.

## Cash-out — opt out of the automatic grace-period listing before it starts (#3182)

A borrower-position holder (or its manager) can now opt the loan out of the automatic sale listing the keeper posts during the grace period, at any time, with `optOutOfAutoList`. Until now the only way to opt out was to cancel a listing that had already been posted. The opt-out is stated by a new event, `AutoListOptedOut`, which the indexer, the activity feed and both apps name. `clearAutoListOptOut` still turns automatic listing back on.

Closes #3182

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3182-auto-list-opt-out.md sha256=72eef5446bda056f5ea9f94c1322564b58c166bd674f9b98eb3817e0c9305c48 -->

## Cash-out — what is held for the lender position is readable (#3183)

`getHeldForLender` on the claim reads states, per loan, what an open loan has paid toward the lender position and is holding in the stored lender's vault (interest, part repayments, a rental's daily rent): the asset, the amount, the flagged party it is reserved for when the holder was flagged at a payment, and whether it can be released now. An app can show the held balance as a figure instead of as unknown.

Closes #3183

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3183-held-for-lender-read.md sha256=4c4ca37d5b3447bc83e2287212ff7a078c4cf409332390edbcfd8439a7a180db -->

## Cash-out — the automatic listing's settings are readable (#3185)

Two reads on the NFT prepay-listing facet state the settings that shape the automatic grace-period listing. `getPrepayListingDutchGraceMargin` returns the configured safety margin before the grace end and the margin actually in force (an unset value reads as the one-hour default). `getPrepayListingAutoListConduit` returns the configured conduit and whether a fresh automatic listing can use it on this deployment, so an app never offers a listing that would be refused for an unset or unapproved conduit.

Closes #3185

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3185-auto-list-settings-reads.md sha256=358b7783c8b639bdc36321b52df8fdc99e3bd9d1431b58f2aae2c70fb725eb74 -->

## Cash-out — preview a part repayment from collateral before selling (#3186)

`previewSwapToRepayPartial` answers what selling a given amount of collateral to repay part of a loan would book now: the expected proceeds at the oracle price and the least the sale may deliver under the slippage cap; the interest charged (with any late fee), its treasury and lender shares, the principal retired and the principal left; what is held for the borrower position above both; and the principal a sale at the floor would retire. A sale the route would refuse is reported as that refusal instead.

The sizing is one rule shared by the preview and the sale, so the two cannot disagree. The preview states what it does not cover: who may run the sale and the checks made after it (health factor no worse, loan-to-value back inside the loan's opening limit). The loan's term and due date do not change.

Closes #3186

The settlement of a part repayment from collateral (sizing the proceeds by that rule, the treasury share, what is held for the lender and borrower positions, the principal and collateral reductions, and the checks after the sale) moved to its own facet, the swap-to-repay settlement facet, beside the preview, because the part repayment facet had run out of contract size room. The sale still runs and decides who may sell exactly as before, then hands the measured proceeds to the settlement in the same transaction; no tokens move between the two, and the events are unchanged.

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3186-partial-swap-preview.md sha256=24e0d14f01586ecb26f6ca3308a488347c6e44d841fbc27abbef5bed61614a0a -->

## Cash-out — an expired preclose offset is cleared by the keeper (#3188)

Every preclose offset carries an expiry, the last moment it can still be accepted, and once it passes anyone may cancel it, which unlocks the borrower position, drops the link and returns the offer's principal to its holder. The keeper's expired-teardown pass now sweeps such offsets, so a borrower whose offset lapsed never has to act to free the position and the lender's exits are no longer refused for it. `getLoanOffsetOffer` states the offset linked to a loan. The pass ships disarmed with the rest of the teardown pass.

Closes #3188

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3188-expired-offset-clear.md sha256=752222e44e039b89d53537d80189c0c1ebf9d1b026f9d2efe53663035cfd7e4b -->

## Secured vault — a limit on withdrawals to a wallet, which waits rather than refuses (stage 1)

A vault's withdrawals to a wallet now pass through a limit. Only three steps pay a wallet: the owner's Withdraw, the release of a queued payout and the escape withdrawal during a long pause. Since the payout rule, everything a loan, an offer or a claim owes a party lands in that party's vault, so repayments, liquidations, claims and every payout into a vault are never limited. The design is `docs/DesignsAndPlans/OutflowLimiterDesign.md`, with the owner's decisions of 2026-11-06 and the rulings of 2026-12-02.

A withdrawal waits when any of these holds. The account's withdrawals to a wallet over the last 24 hours, plus what it already has queued, plus this one, pass $1,000. Or the vault's room for that asset is spent: $250,000 per vault per asset. Or the room all vaults share for that asset is spent: $500,000 on a production chain at launch, $2,000,000 on a testnet. Or, for an NFT, the vault's count of 20 is spent. Or the asset's price is not vouched for. Every room refills over 24 hours.

A waiting withdrawal is queued whole, for every account, protected or not. It is never refused for the limit and the limit never pauses the platform. Its release pays what the rooms allow and keeps the rest in the row, with the time it already served, so the row shows what is left. A run of withdrawals waiting on the shared room is the signal the pause watcher (#4190) reads. No wallet can release a waiting withdrawal early. The escape pays at once and is counted. When its asset has a price that is not vouched for, it counts as at least the whole threshold and empties both rooms for that asset, so the account's later withdrawals and other vaults' withdrawals of that asset wait. It still honours a lock and a protected account's own delay. A full queue (16 rows) still refuses by name.

Values are in the unit of account, from the price guard. A price that is not vouched for delays a withdrawal and is never valued at zero. An asset the guard has no price for counts zero and has no room. NFTs count zero toward the threshold and are bound by the count. If the settings are ever in another unit of account than the platform's, valued withdrawals wait until they are set again.

The settings live in a new standalone contract, owned by the governance owner and guarded by the Pauser Safe. The protocol registry names it, and no facet can change it. Every value has a coded floor and ceiling and none can be switched off. The shared room is never below two vault rooms, so one vault can never use the whole line. A tightening applies at once. A loosening waits three more days, and the guardian can cancel it. The reads show the threshold, the account's 24-hour total and what it has queued, the wait, both rooms, and whether a given withdrawal would wait and why.

Closes #3206. The vault's own second line, which also bounds a fault in the platform's code, is #4230: until it lands, this limit does not bound a fault in the Diamond.

> Caveat: until #4230, the limit is enforced by the Diamond only; a fault in the Diamond's code is not bounded by it.
> Caveat: the testnet numbers equal the mainnet defaults except the shared room ($2,000,000 on a testnet), so a testnet withdrawal above $1,000 in 24 hours waits a day.

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3206-withdrawal-limit-stage-1.md sha256=3a0c101b065d16490aeebaf313ac78df9ecd05b9798ddd1e1c21636d47683106 -->

## Cash-out — read when a pair consent or mid-tier acknowledgement takes effect (#3229)

The risk-access facet now returns the stored time at which a wallet's recorded illiquid-pair consent, and its strict-mode mid-tier acknowledgement, start to count (`getPairConsentUnlockAt`, `getMidTierAckUnlockAt`), or zero when none was recorded. An app can now tell a user when their agreement takes effect from any device, instead of only in the session that recorded it.

These are the raw stored times: a revoked consent or one a terms change has made stale keeps its old time, so they are read with the existing "pending" and "has consent" views, which say whether the record is live.

Closes #3229

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3229-pair-unlock-reads.md sha256=54b11e4c00819ae714154e333f4f2879b6462910925efc77894f905cdc6d6902 -->

## Cash-out — preview a part repayment before paying (#3299)

A borrower or an app can now ask what a part repayment would do before sending it. `previewPartialRepay` on the periodic-repayment facet answers with the refusal the payment would meet now, or, when it would go ahead, the interest it charges (including any late fee past the due date), how that charge splits between the treasury and the lender side, the total that leaves the payer, and the principal (or rental days) left afterwards.

The refusals and the charge are one rule, shared by the preview and the payment itself, so the two cannot disagree. The payment's own checks were moved onto that rule unchanged in substance; the "retires the whole principal" refusal is now raised before the health-factor read instead of after it.

The preview says what it does not cover: who may pay, the payer's balance and approval, the health-factor check, and which periodic-interest periods the payment closes. The treasury and lender split is reported before any lender yield-fee discount, with a flag saying whether one may apply; a discount only moves part of the treasury share to the lender side, so the payer's total is exact either way.

Closes #3299

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3299-partial-repay-preview.md sha256=b8d004041df56cf005e1cdcdc2e01f44108914c1fad834ea7a7257f648311d49 -->

## Cash-out — read a loan's linked sale listing (#3308)

`getLoanSaleOffer(loanId)` on the sale-verdict facet returns the lender sale listing linked to a loan, or zero when none. While a listing is linked the loan's collateral cannot be taken back, so a loan page can now state that hold from the protocol's own record before any dry run.

Closes #3308

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3308-loan-sale-offer-read.md sha256=2df167e09a84fc6e020fbbd7e88196945899b97c3ea10ebd8ebafaa3ccc6247a -->

## Cash-out — read the party a frozen payout was recorded for (#3340)

`getFrozenClaimant(loanId, lenderSide)` on the claim-reads facet returns the party a loan side's frozen payout was recorded for, or zero when none. That side's claim is released only once the recorded party reads clean, whoever holds the position by then, so an app can now say ahead of a claim that a position a clean wallet bought is frozen for an earlier holder, and name that holder.

Closes #3340

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3340-frozen-claimant-read.md sha256=08a6c44636f1e14286c3088018e8bf59e323e1efee157b9052f2ed689be01a0a -->

## Protected account — a replacement delay of its own (W6)

A protected account's owner can now set a replacement delay: how long a
replacement of the owner, proposed by the account's signers, waits before it
can complete. It is unset by default, and when set it lies between 7 and 28
days. A signer-majority replacement then waits the longer of this delay and
the account's payout delay, so an owner who wants more time to notice and
answer a replacement they did not ask for can have it without slowing their
own payouts. A replacement the owner proposes themselves still waits the
payout delay only.

Raising the delay takes effect at once. Lowering it waits the current
replacement wait first, and the waiting change can be withdrawn by setting
the value in force again. A lock of the account drops a lowering that is
still waiting, and a matured lowering stays in force.

The delay cannot be changed while the account is locked, or while a
replacement is proposed. This differs from the first design sketch, which
allowed the change at any time: refusing it then means a stolen owner key
cannot lengthen the wait of a recovery already under way. Turning protection
off unsets the delay.

Closes #3350.

> Caveat: the vault protection contract has about 36 bytes of room left under the contract size limit after this change.

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3350-replacement-delay.md sha256=3299c6c79e2b8336dd647f23783294f686d9f4b670364ed33f4aebf5989ec52b -->

## The protocol registry holds only what the Diamond reads (#3391)

A fresh deploy no longer has to wait out a three-day delayed change before it is usable. The protocol registry is built with every entry the Diamond reads already set: the price guard, and the rate reference on a chain that has one. The deploy checks each reads back, and the deploy test now checks the rate reference too.

The three entries that were meant for the vault (the backstop, the swap adapters and the marketplace conduits) are retired. Since the vault was changed to check outcomes rather than trust addresses, nothing reads them: the backstop, the order protocol and the default conduit are fixed in the vault's code, and the Diamond keeps its swap adapters itself. An entry nothing reads would only invite a setting nobody checks, so the names are gone and the deploy's description no longer promises a readiness check that does not exist.

Closes #3391.

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3391-registry-seeds-what-the-diamond-reads.md sha256=03794c733d220128489404bb01d480d46cb1e5d240c84e153d9c99325d6dcd1c -->

## Secured vault — the guardian's emergency revoke ends a waiting code change that names the revoked version (PR #4345)

When the guardian revokes a vault code version during a pause, a waiting code change can no longer apply if it names that version, either as the version it changes or as the successor it would run. The same goes for a waiting change that would make current the successor the guardian just made current. Before this change such a proposal stayed in its slot and blocked every new proposal until someone cancelled it by hand.

The revoke now ends that waiting change in the same call and states it with the existing cancellation event, naming the guardian. A waiting change that names neither version stays. This follows vault statement VLT-224.

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3422-beacon-revoke-ends-waiting-change.md sha256=23a89f5c0ecf6a58bcd6373693d14abe2d422d320840444ca7f720da50a4c3de -->

## Lending — the liquidation handling fee and the liquidator incentive cap are fixed when a loan opens (#3534)

Each loan now records, at origination, the treasury's liquidation handling fee and the protocol cap on the liquidator's incentive, as it already records the treasury fee on interest and the discounted-liquidation discount. Every forced sale, partial liquidation and forced-sale plan reads the loan's own figures, so a later change to either setting applies to new loans only and never re-prices an open loan's close-out. A collateral's own incentive ceiling still lowers the cap where one is set. Both figures are on the loan record.

Closes #3534

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3534-close-out-settings-stamped.md sha256=6fba1bbc9daedd8e302cd83a6ef8cd1a2c667ffcec143781f2ec43615963f55c -->

## Vault code — security versions, patch successors and a bounded emergency switch (W6)

Every vault code version now records its class when it is registered: a
feature version, or a security version that names the version it patches and
the hash of its review note. Both are readable on the vault code registry and
are carried in the registration and proposal events, so an alert can tell a
vault owner exactly what their vault would run.

A revoked version can now name a successor whether or not it is the current
version. A vault pinned to a revoked version runs the security patch named for
it, following a chain of patches at most eight steps long, and keeps the
features its owner chose; it falls back to the current version only when no
patch is named. A feature version can never be named as the successor of a
version that is not current, so a feature version never overrides a pin.
Every named successor must have been registered for the full code delay
(seven days), on every path.

The guardian's emergency revoke, which works only while the platform is
paused, may now move vaults only onto a security version that patches the
version it revokes. It can no longer move vaults onto a feature version, or
send the vaults pinned to a version back to the current one. These are the
owner's decisions of 2026-11-09 on the vault code registry.

The registry is not upgradeable, so this reaches a chain by fresh deploy.

Closes #3536.

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3536-vault-security-versions.md sha256=e613637f127e41004a03998e5efbd6370dfd1e238faceb3b239e185d8a4acff9 -->

## Auto-lend — retire the old opt-in marker

The contracts carried two things called auto-lend: the product, a lender's funded standing intent (slots, lend-until, the instant-market setting), and an older per-user opt-in flag with a platform switch beside it. Nothing in the contracts read the flag; it was a marker an app could have used to post offers when a deposit landed, and no app did.

The flag, its setter and getter, the platform switch with its setter, getter and event, and the error the setter raised while the switch was off are removed. Auto-lend now means one thing: the standing intent. A user consents by setting and funding a slot, as before.

The two storage places keep their positions under retired names and are no longer written or read. The next deploy is fresh, so nothing is migrated.

Advances #3691 (the contract side). The protocol console row, the indexer's config field and the app and guide copy that name the old switch are removed with their own surfaces.

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3691-retire-auto-lend-marker.md sha256=ae7416d6af553744e6cdf8e9b654d4330818180798a9c2a6f96e3e5dc2668659 -->

## Secured vault — a pause queues no new payout

A protected account's payout to its owner waits a delay in a queue before
it is paid. During a pause the queue now takes nothing new, the escape
window included. Before the escape opens an owner's own withdrawal is refused
with the time it opens. In the escape window it pays the recovery address in
force at once, which needs no queue, and any attempt to queue there is refused
with a reason that says no payout can be queued in a pause.
A payment the platform owes the owner during a pause, from a step that stays
open, is kept in the owner's vault as free balance rather than queued, so
the step that pays it never fails because of the pause.

A payout queued before the pause is not paid while the pause lasts. It is
released once the pause ends or the escape route opens, whichever comes
first, and its own waiting time keeps running through the pause.

Closes #3968

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3968-no-payout-queued-in-pause.md sha256=daa606c9f9cf57cf91a8c2439a3cff45dbcbe5ac062678c57e331f81a0fecc22 -->

## Secured vault — safety steps stay open in a pause, and say so

A pause is meant to stop value leaving, so a step that can only stop value
leaving has no reason to wait for the pause to end. Seven such steps were
refused in a pause and are now open: putting an account's position tokens
under the holder lock, turning the co-signature requirement on, asking for a
vault version pin and asking to remove it, cancelling a signed offer
on-chain, voiding a signed-offer nonce, and raising the floor below which
every signed offer is cancelled. Asking to turn the co-signature
requirement off is a loosening change and is still refused in a pause.
Asking for a pin now needs the vault to exist: it used to create the vault
first, and creating a vault is a step a pause refuses.

Each step that stays open now says so in its own description, beside the
steps that already did: locking a vault, cancelling a pending setting
change, cancelling a queued payout, closing an open allowance and applying a
vault's posture. The tests take each newly opened step in a pause.

Closes #3969

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3969-safety-steps-open-in-pause.md sha256=e984f6cdda38c3881ee2027d681c662694835e574dccfc697e546b07d158ecab -->

## Secured vault — the platform refuses the network's coin nobody asked for

The platform's main address used to take any plain transfer of the
network's own coin from anyone. Coin sent that way had no owner on the
platform's books and no way back to its sender. It is now refused: a plain
transfer reverts with the sender and the amount, and the sender keeps the
coin.

A step that asks for coin still takes it. Every payable step takes coin with
its own call and is unchanged. Only one step takes a plain transfer: the tier
push, whose cross-chain messenger returns the unspent fee to the platform.
That step names the messenger for the length of the call, and coin from
anyone else is still refused during it. The survey that found it covered
every place the platform sends coin out and every refund that could come back.

Coin forced in without a call, which no contract can refuse, is outside this
rule. No figure on the platform reads the raw balance except the tier push's
own before-and-after measure of its fee.

Closes #3970

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3970-diamond-refuses-unasked-coin.md sha256=a0b797a49783670db177ad5378d81becfb7f813f60d02ae0e605a24e3105875f -->

## Governance — reward custody is activated by the fresh deploy

A fresh Diamond on a reward chain (Base as the canonical chain, or a mirror) now
has its reward custody activated by the configure step, right after the reward
role is set and while the Diamond is still in the pause it is born with. Until
now a fresh deploy left the activation to the separate ceremony, so a chain
could reach launch with reward reads and debits running on the Diamond's own
balance, and funding the reward pool refused until someone remembered it.

The new step reads every reward figure first and acts only when all of them are
zero, which is what a fresh deploy looks like. A chain with any reward money or
record on it is refused and sent to the ceremony, which takes an explicit answer
for each figure. A deployment with no reward role is left alone, and a re-run on
a chain already active does nothing. It moves no funds, adds no pause of its
own, and writes the same durable activation record the ceremony keeps.

The launch readiness list gains a fourteenth check, "reward custody is active".
It is not met on a canonical or mirror Diamond whose custody was never
activated, so neither the launch script nor the Timelock's launch gate will
unpause one. A Diamond with no reward role, or a detached one, is reported as
outside the check.

Closes #3971

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3971-reward-custody-fresh-activation.md sha256=31957b490dd247e3ebcbbd5e188bde09d05eec81de1a7e333d83e538c071f4ef -->

## Secured vault — every signature states a deadline and can be voided

A survey listed every signature the platform accepts. Three had no deadline:
the vault owner's signed requests to pin or unpin a vault version, to cancel
a pending pin, and to set the pin delay. Anyone could submit one of these, so
a signed request left unused stayed good for as long as its nonce did. Each
now carries an expiry. A request is refused once its expiry has passed, and
a request with no expiry is refused outright. The expiry bounds only when a
request may be submitted; a change already requested keeps its own wait.

A vault owner can now void an unused pin signature directly, by moving the
vault's pin nonce on by one, without signing another change. Two other
signatures gained a void too: an account can mark one of its own accept
nonces used, so an unused acceptance signature is never taken, and it can
move its own adoption nonce on by one, so an unused adoption acknowledgement
is never taken. All three voids stay open while the platform is paused,
because a void only ever refuses an action.

The three pin signatures, their digest views and the platform's version pin
entries all take the expiry as a new argument. No app signs these requests
today, so only the exported interface changed.

Closes #3973

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3973-signature-deadlines-and-voids.md sha256=c54ab976d0477391817437435e80ec12a6184780cfcf9a40948c14eb8c121022 -->

## Security — opening steps refuse while the sanctions screen cannot be read

Until now every sanctions check let a step through when the screen was set but its read failed, so a step that opened a new position ran unscreened for as long as the screen was down. Now the steps that open a position, take a new commitment or bring new money into a vault (new offers, accepts, matches, loans, refinances, extensions, deposits, Auto-lend slots and consents, perks, the incoming borrower of a handover) ask one strict opening screen. It refuses a flagged wallet, and while the screen is set but cannot be read it refuses with "the sanctions screen cannot be read". Nothing moves.

Everything that helps a position end stays open while the screen is down: repayments, cures, liquidations, close-outs, collections and a wallet's own withdrawals. A setting is screened strictly only when it widens what the wallet commits (turning a consent on, raising a cap). Turning one off or narrowing it is always possible. A network with no screen set checks nothing, as before.

When a vault adopts an asset from a source the screen flags, that source is now registered as confirmed flagged. While the screen cannot be read, the account still cannot move a position. The bar lifts once the source is cleared and refreshed (VLT-173).

Setting the screen address now refuses an address without code, or one whose test read does not return a plain yes or no. The screen is left as it was. A bad address used to make every screened step fail outright instead of following the outage rule.

A new pre-deploy check (step 1d3s) reads every sanctions read in the contracts. Each read of the lenient screen or the raw status must be listed with the reason it may pass while the screen is down, and the confirmed-flag registry is read for an account only through its one reader. A new opening step that asks the lenient screen therefore fails the check.

Previews still report only a flag. While the screen is down, the step itself states the outage when it refuses. A distinct preview code for "screen unreadable" is a follow-up (#4293), because it needs app copy.

Closes #3974
Closes #3929

> Caveat: preview refusal codes do not yet distinguish "screen unreadable" from "flagged"; the entry's own refusal does.

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3974-strict-opening-screen.md sha256=61f203b12ecfbc326cb233f266a303a3bdc9b9b1992ab4872a54e5eab5fbd352 -->

## Secured vault — a paused protocol says when the escape opens

When the protocol is paused by hand, a vault owner's own withdrawal stays
closed until the escape window opens, a set time after the pause began. The
refusals said only that the step was closed. Both now carry the time the
escape opens: the escape withdrawal's refusal, and a new refusal raised by
the steps that stay open during the escape and are refused before it. A zero
time means no escape applies (the pause was not a manual one, or the
platform never launched), so the app can tell "wait until this time" from
"this pause has no escape".

Nothing about who may withdraw, or when, has changed; only what the refusal
tells the owner.

Closes #3976

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3976-escape-states-its-time.md sha256=031bd26a300e5dabe5b57bcec9b2d1d9031dce374fc2397167e1a10a643d1517 -->

## Secured vault — a vault owner cannot pin a version still inside its wait

A vault owner may pin their vault to one registered code version. Until now
that pin could name a version registered moments ago, so an owner could be
moved onto code that had not yet passed the seven-day wait every new version
serves before it may become current. The pin request now asks the same
question the move to current asks: has this version served its wait? A pin
to a version still inside it is refused, and the refusal states the version
and the time it becomes usable, so the app can say when to try again.

The one exception is the first version a fresh deployment starts with. It is
current from the deployment itself, before any vault exists, so it has no
wait to serve, and a pin to it is admitted as before.

Closes #3983

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 3983-pin-waits-for-seasoning.md sha256=5d6ecb9f0c98c641a5e1503129cbba314dbd24a793d92b60835870f710373c28 -->

## Auto-lend — how long a lender's money has waited

Each lender's lending balance on an asset now carries a "waiting since"
time, read with a new view on the lending balance facet. It is the
amount-weighted average of when the money in the balance arrived, rounded
up so it is never earlier than the exact average. The first money into an
empty balance waits from that moment. A fill that draws part of the balance,
or a withdrawal, leaves the time where it was, so the money still waiting
keeps its place.

Every arrival emits an event that states the amount added, the new balance
and the new time, from the one place that writes the balance. Every fill
from an Auto-lend slot (an instant borrow, a keeper intent match, a takeover)
also emits an event that names the loan, the lender, the slot and the time
the fill counts as having waited: the later of the balance's time and the
moment the slot's terms were last set. So re-setting a slot's terms counts
from the new terms, never from older money.

This is step 1 of lender turn-taking. Nothing chooses a source by this time
yet. Step 2, which serves lenders in standard classes in order of how long
their money has waited, follows the floating instant loans work and ships
behind the floating-rate switch.

Advances #4163

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 4163-lending-waiting-since.md sha256=d866e5f7f4b5ac8efbf019122bc8fa80397ad5c5a2755dcc52f747b2804fbc5b -->

## Cash-out — swap the collateral of an open loan

A borrower can now swap the whole collateral of an open loan for another
token in one step, without repaying and borrowing again. The swap sells the
whole collateral through the usual swap routes, keeps the output in the same
vault under the loan's lien, and the loan carries on as the same record with
the same lender, principal, rate and due date. There is no opening fee and no
platform fee; the borrower bears what the route costs, and the sale must
reach at least the higher of the borrower's own minimum and the oracle's
expected output less the swap-to-repay slippage cap.

The lender agrees in advance, never in the moment. The lender position's
current holder turns on a swap-in consent on their Auto-lend slot for the
lending asset and the new collateral. The loan must then meet that slot's
terms as if it were opened now: its rate, its term, its lifecycle settings,
the calm-price check and, after the swap, the slot's loan-to-value ceiling.
The consent waits the same settling time as the slot's terms, and setting the
slot again or cancelling it clears the consent. No money leaves the slot's
lending balance. A loan that an Auto-lend slot holds moves to the consenting
slot with the swap, so it counts toward that slot's amount and exposure
limits, and it must fit them; a loan no slot holds stays held by none.

After the swap the loan is checked as a new loan on the new collateral: its
collateral stamps (the liquidation threshold, the opening cap, the
concentration level and the discounted-liquidation tier) are taken again by
the same rule origination uses, now shared in one library, and the loan must
pass the opening check. A swap is therefore no rescue for a weak loan: the
holder adds collateral first. If anything fails, the whole call reverts, the
sale with it.

A swap is refused while the loan counts in a borrowing (take it out first),
is past its due date or owes interest for an ended period, is under another
open step (an offset offer, a sale listing of either side, a commit or a
refinance request), has an advance open on its lender side, or when the new
asset is not a liquid token. A preview states the expected output, the
least accepted, the loan-to-value and health factor after, the opening cap,
the slot's ceiling and the first refusal, by running the step itself and
unwinding it.

The step lives on two new facets, the swap and its rules, refreshed
together. The loan's collateral asset now has one writer, shared with the
collateral amount, and a swap moves the loan's pair-keyed records (the
internal-match candidates and the market ledger) to the new pair. The
indexer updates the loan's collateral asset and amount, and the activity
statement shows the sale and the purchase and names the new asset on every
later row of the loan. A lender inbox notice for a swap is a follow-up.

Closes #4191

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 4191-swap-collateral.md sha256=952cf6a666814cdc6427db82bd885c3b6eaa40a41ca36bbd204bb2b2eb19193a -->

## Security — one switch to stop a keeper address everywhere

Governance can now stop a single keeper address for every account at once. The pause role may stop an address straight away; only the admin may lift the stop. Each stop and each lift is recorded as an event naming the address, which way it went and who made the change, and anyone can read whether an address is stopped.

A stopped address cannot do anything a keeper does. It cannot act on a loan someone enabled it for, cannot act for an account that approved it, and cannot lock a vault, even with the lock permission. Steps that need the keeper role refuse it by name while the stop holds. A borrower's or lender's own actions are unaffected.

No one can newly approve a stopped address. An address already on an account's list stays there, but it no longer counts toward the five keepers an account may approve, so the account can approve a replacement without removing it first. The list as a whole stays bounded. A keeper that was enabled on an offer before it was stopped is not carried onto the loan the offer opens.

A lending adapter keeps its keeper in its own record. It now asks the platform whether that keeper is stopped before each keeper step, and the adapter's principal can name a new keeper, which may not be a stopped address.

This implements statement VLT-420 (a stopped keeper cannot lock a vault). Closes #4325.

> Caveat: the stop takes effect from the block it lands in. On a network with a public mempool it should be sent privately, so the stopped key does not see it coming and act first.

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: 4325-keeper-stop-list.md sha256=3126470dd55f782e65f8764df83e0f5959a922ab4f12f0c3b7eff34b1dcbf130 -->

## Marketing site analytics: page actions stated, search text kept out

Google Analytics on vaipakam.com (only with the visitor's consent) now also records a few actions on a page, as the analytics property is set: which outside links are clicked (the link's address, such as GitHub or a social network), how far down a page a visitor scrolls, which files are downloaded, and that a help search box was used. Both help search forms now name a fixed destination, so the form event reports the search page's address and never the last search typed into it.

What visitors search for in the help is reported by the site itself, so the most-asked topics can be seen: the term is trimmed, lowercased and stripped of anything that could identify someone (addresses, long tokens, anything with "@", runs of six or more digits) and capped at 60 characters, with whether the search found anything. Google's own site-search measurement stays off, because it would read the raw text from the address. The "Search the web" link on the search page is now a button that opens Google in a new tab, so analytics never records its address, which carries the raw text.

The privacy policy (page and policy file) says so.

Part of #4389

_Committed 2026-12-09 11:01 UTC (fde6d23ef)._
<!-- assembled-fragment: 4389-www-analytics-page-actions.md sha256=fd70b134fb8f5754886e93830db3cde2f56b9689717657f3daa63e2598cc1969 -->

## Marketing site: Google Analytics, only with the visitor's consent

The marketing site (vaipakam.com) can now count which pages are read with Google Analytics, so the site can be improved. It runs only after the visitor says yes. Until then no Google script is on the page and nothing is sent to Google; rejecting or closing the banner sends nothing. The connected app loads no analytics.

The consent banner now asks one question. Its Customize view shows Essential (always on: theme, language and the choice itself) and Analytics (off unless turned on). The Personalization and Advertising rows are gone: the site has no ads, so those categories stay denied. Visitors who chose under the old banner are asked again once, because Analytics now means something.

What is sent is kept small. A page view carries the page's path only, never anything after a "?" or "#", so no search terms, campaign tags or click identifiers reach Google, and a path that could hold something typed (an address, an email, an encoded value) is sent as "/other". The referring site is sent as its domain only. No user id and no wallet address are sent, Google signals and ad personalisation are off, and the analytics cookies stay on vaipakam.com rather than the shared parent domain. Turning Analytics off, or erasing your data on the data-rights page, stops sending and deletes those cookies.

The site's content policy names Google's tag host for scripts and the Google Analytics collection hosts for requests and images, and the policy check accepts exactly those. The privacy policy (version 6) describes all of this, and says analytics data is kept for 2 months.

Closes #4389

_Committed 2026-12-09 10:39 UTC (7d52f01b3)._
<!-- assembled-fragment: 4389-www-google-analytics.md sha256=43840bd16a01c59270d0ad3bea54eb6bc403f368e84053ad1557f769a99d4f2a -->

## Website — position-lookup links held until the app serves the page (PR #4393)

The marketing site now ships before the connected app's next release, and that release is the one that adds the public "Look up a position" page. Until it is deployed, the menu and footer no longer link to it, so a visitor is not sent to the app's not-found screen. The user guide keeps its chapter on looking up a position, marked as available with the next app release.

The links return, and the guide line goes, in the same change that deploys the app with the page.

Closes #4392

_Committed 2026-12-09 11:07 UTC (1fa7d565f)._
<!-- assembled-fragment: 4392-www-hold-lookup-links.md sha256=18bbfb0130d2e82597b5899387d8aa0f80e74865987cebc95b9f89430298564c -->

## Banned wording removed from public text (#4394)

The website's overview page in every translation no longer carries the old "What protects me?" section, which promised more than the platform can. It now matches the English section: what the protocol does and what risk remains, with the vault described as the user's own vault that only they withdraw from.

The app's activity line for an offer's returned amount no longer says "escrow"; it says the set-aside amount is free in the vault again, in all ten languages. This copy reaches users with the next app release.

Design documents, test scopes, the to-do list and older release notes that used retired labels or promised more than the platform can were reworded. Notes that quote the wording rule itself were kept. The old docs/OlderDocs folder was removed from the public repository.

The site wording rules now bind the app as well as the website, in every language, and a new check runs over every public document on each pull request, so the words cannot come back unnoticed.

Closes #4394

_Committed 2026-12-09 13:49 UTC (072c73c09)._
<!-- assembled-fragment: 4394-banned-word-sweep.md sha256=7b21e46afa62ba158d9a1c6c98c032e8e9e5058d6c9918b933d1b7192a2abdc1 -->

## Whitepaper and overview brought in line with current decisions (#4397)

The website whitepaper now opens with a note saying it describes the design as of December 2026 and that an updated paper will be published before launch. It no longer says the loan amount goes to the borrower's wallet: it goes to the borrower's own vault. The planned mainnet set now includes BNB Chain, the retired treasury backstop is no longer listed, and the borrower's opening fee is described without the old term-based schedule, which is being replaced before launch. A few loose uses of "pool" for token allocations and reward budgets were renamed.

The overview page, in all ten languages, makes the same corrections: claims and the loan amount land in the user's own vault, collateral unlocks in the vault, BNB Chain is listed among the networks, and the opening fee is described as a one-time fee whose schedule is being updated, with today's figure for the worked example.

The same change fixes what Google's Search Console reported about the website. Pages in other languages now carry their own title, description and sharing preview in that language instead of the English ones, so search engines stop treating them as copies of the English page. The help search results page tells search engines not to list it and is left out of the sitemap, and the Discord page is listed in English only, with its language copies pointing to the English page. An address that matches no page now shows a "Page not found" page with a real not-found status instead of the home page, and the short addresses /overview and /whitepaper forward to the overview and the whitepaper. The site build now checks that every sitemap address names itself as the main copy, is open to search engines and carries a title in its own language.

The home page heading no longer leaves one word alone on a line on phones. "Fixed Rate." and "Fixed Term." each stay whole, so a phone shows the heading on three lines and a wider screen keeps the phrases together where they fit, in every language, and both heading lines share one font scale that keeps "Vault-to-Vault" on one line from the smallest phone width up.

New features are not added to either document here; the overview is rewritten from the final feature set at the tag, and a new whitepaper follows the refactor.

Closes #4397

_Committed 2026-12-09 14:03 UTC (cb05c9f30)._
<!-- assembled-fragment: 4397-whitepaper-truth-pass.md sha256=3a76e23f6073c6d913565c70e84f23404bcaebea6b04d7f1a0636aaabe84d013 -->

## An advance's payout in the holder's step is never deferred for want of gas

When a lender position with an open advance settles, the slot owner's payout runs inside the holder's own step and, if it is refused, waits for the anyone-can-call payout instead of holding up the holder. A payout that failed only because the transaction carried too little gas used to be deferred the same way. It now reverts the whole step with a named error, so the gas a sender picks never decides whether the payout runs now. A payout refused for any other reason still waits, as before.

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: advance-payout-gas.md sha256=fba7fe0701141cfd43b80e2c34be62a6d895b6ebc505ac02a095de475e33e08f -->

## Activity — the new account events are named (PR #4345)

Nine events added in this wave name a wallet, and each now has a decision on whether it reaches that wallet's Activity page.

Seven of them concern the account's own money or protection settings, so they are filed under the account and shown with a label in all ten languages. They are:

- part of a queued payout released;
- a payout counted toward the 24-hour withdrawal limit;
- a payout held by that limit;
- an accept-terms or adoption signature voided by its owner;
- the three changes to a protected account's replacement wait (set, a shorter wait asked for, and a shorter wait withdrawn).

The three replacement-wait events come from the account's own vault. The indexer now reads them with the other vault events, keeping each one only when it comes from the vault recorded for that account.

None of these events moves money in a way the statement does not already show. The statement leaves each one out and says why: what left the vault is stated by the outflow row.

A keeper stopped or released for every account is a step taken by the admin or the pauser. It is recorded as protocol administration and does not appear on any wallet's page.

_Committed 2026-12-09 04:01 UTC (8c3320f79)._
<!-- assembled-fragment: w6b-activity-account-events.md sha256=0d64579cb2d9cc265cdf3687dc31f6001e4c00ac0bc25707b2022273afb19876 -->
