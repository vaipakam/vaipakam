# Release Notes — 2026-12-23

Much of this day followed up on wave 9, which merged the day before. Every step the sanctions screen covers now asks one of two questions, answered in one place. A borrower can add collateral without a price being readable, a part repayment reads no price, a due-by date is read by one rule from posting to filling, and a refused accept or post says why. The index's records now cover basket loans, it serves an Auto-lend slot's history, and money an offer returns can be found and collected by whoever holds the offer's token. The launch list gained rows for grace-period sales, for how a vault lien may grow and for the keeper steps a main network needs. Live networks, main or test, now take new contract code only by a fresh deployment.

The keeper can now move to a second network provider by itself when the first stops answering, gives every item on its lists a turn, holds each cross-network message to a fee ceiling, and takes confidence readings in a fixed order. The independent chain checker compares more and no longer loses what it knew between runs. In the apps, alpha05 loads each page's text with the page, opens the user guide from its headings and says when the index is rebuilding its records. The main app says where withdrawals, claims and collateral go, and ends an approval with the step that asked for it. Alpha06's notes cover its order book, borrowing across several offers, private offers, loan costs and the vault signatures that wave 9 asks for.

## Thread — The payout queue is on the Protection page with protection on or off (#3206)

A withdrawal over the platform's withdrawal limit waits in the account's payout queue before it is paid, also when vault protection is off. The Protection page now lists that queue in both cases.

Each row shows the amount, the address it pays, its request code and when it can be released. The owner can cancel it, which keeps the asset in the vault. Once it is ready, anyone can release it to the address shown.

With protection off, the page also explains why a withdrawal waits there, and that a release can pay part of it while the limit has little room. When nothing waits, the page shows only the option to turn protection on. When the queue can't be read, it says so.

No contract changes, and no funds move differently.

_Committed 2026-12-23 05:03 UTC (ec37ebd98)._
<!-- assembled-fragment: 3206-payout-queue-protection-off.md sha256=e0bd232531fb6e278d220d316e90ca7b72fc4060a5214b7e5d49d4031ba88199 -->

## Thread — The app says where a withdrawal goes, and how long it waits (#3206)

A withdrawal over the platform's withdrawal limit waits in the account's payout queue, whole, before any of it is paid. The vault page, the VPFI page and Claim all now say so before the user signs, with the wait. With vault protection on, they give the longer of the account's own delay and the limit's wait.

During a long pause, once the emergency exit is open, a withdrawal pays the account's recovery address if one is in force. The app names that address and says it is paid instead of the wallet. An account with protection on and no recovery address can't queue a new payout until the pause ends, and the app says that too.

If the app can't read one of these facts, it names the one that is missing and keeps the withdrawal off until it can. Just before sending, it reads everything again, and sends nothing if the answer is no longer the one shown.

After the transaction, the app says what the withdrawal's own record says: paid to the wallet, queued, or paid to the recovery address.

The three pages now share one rule and one set of texts. No contract changes, and no funds move differently.

The guides say the same, in all ten languages.

_Committed 2026-12-23 14:45 UTC (fb860aa1b)._
<!-- assembled-fragment: 3206-withdrawal-limit-in-app.md sha256=a4933fb957bd997bc896a2bfd7866f234a5f6f672c136cae369c5bcfa25be6b8 -->

## Thread — A withdrawal during a pause says who is paid (PR #5102)

When an administrative pause has lasted its escape period, a vault's free
assets can be withdrawn. Where they go depends on the account. A recovery
address in force is paid at once, in place of the wallet, whether protected
mode is on or off. Without one, a wallet without protected mode is paid at
once. A protected account without one can start no new withdrawal, because a
pause queues nothing; payouts it queued earlier can still be released once due.

The Vault page's pause notice, the withdrawal's review and its finish card in
alpha05 now all read that one rule. The notice and the review name the
recovery address in full, and the finish card measures what reached that
address. If the recovery address cannot be read, no withdrawal is sent. If it
changes while the review is open, the review says so and asks again.

The Basic and Advanced guides state the same rule. A new browser scenario
withdraws from a protected account through the open route and checks that the
recovery address is paid and the wallet is not. The contracts are unchanged.

_Committed 2026-12-23 12:11 UTC (3622b98b7)._
<!-- assembled-fragment: 3246-alpha05-escape-destination.md sha256=f4174acd669604d9d1cece94b3a9096dfd61ad8d9ceedb3a848e621e997ead19 -->

## Thread — Grace-period sale orders on the loan page and in the indexer (#3334)

Every amount on a loan's page, shown or typed, is in the units of the tokens the loan itself names on the chain. The page reads those tokens once from the loan's record. Until that read answers, no amount can be typed, and a card that waits for it says so.

Inside the grace period anyone may post an order for a loan's collateral. The review of that order now depends on who reads it. The holder of the borrower position sees that the order offers their own collateral, how much, at what start and end price, and what a default does with what stays unsold. Another wallet sees that only its gas is at risk. A wallet whose holding could not be read is told that, with both cases.

A holder's own order holds back repayment, interest payments and added collateral until it is taken down, also after its end time and after the position moves. The card and the order's review both say so for as long as the order is recorded. An order posted by anyone keeps its own line: a repayment, an interest payment or added collateral takes it down.

In the indexer, an order that ended stays ended when its posting is read again. Only a later posting opens it, and an earlier ending never ends a later posting.

No contract and no movement of funds changes.

The loan page keeps the loan's tokens up to date while it is open. A loan's collateral can be exchanged for another token, so the page reads the tokens again with every refresh of the loan. If the collateral token changes, amounts already typed for it are cleared, and adding or taking back collateral checks the token once more before the wallet is asked to sign. An amount of collateral is shown only with the token it was read with.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: 3334-grace-orders-loan-page.md sha256=f11a413e797f31bbd65dcda134e0f4d419328c6cd6c75103ab29940a978af637 -->

## Thread — One status for sending a grace-period sale order to buyers (#3334)

The agent sends grace-period sale orders to the 1inch order relay, and one answer now says how that goes. The keeper's hand-off, the agent's public read and the loan page all use the same status, the same reasons and the same rule for whether an order is sent again.

An order has one submission at a time. A submission takes the order for a minute before it uses the shared 1inch allowance, so the keeper's hand-off and the agent's retry pass never send the same order together, and one that never finished is taken over after that minute. The network read and the call to the relay share eight seconds, so the keeper gets its answer inside the ten it waits, and a relay that gave no answer in that time is reported as such. The retry pass stops starting orders after two minutes.

Before an order is sent, one call to the network answers whether it is live, what it holds and whether the borrower position it is bound to has moved. An order whose position moved is not sent. A buyback order's record and its validity are answered by one call as well.

The hand-off answers whether the agent will send the order again by itself. The public read lists each network the relay serves and whether the agent is set up to send there, and the loan's own record says the same. The keeper's answer names the exact reason.

The loan page says what stops the sending before anyone posts an order, and beside an open order whether it is sent again. It promises that only when the agent will do it. The texts are in all ten languages. Advances #3334.

> Caveat: the retry pass stays off until an owner turns it on, and until then the page says so. The relay serves mainnets only, so a testnet order reads as not sent.

_Committed 2026-12-23 05:58 UTC (0fb2b6c95)._
<!-- assembled-fragment: 3334-grace-sale-sending-status.md sha256=ef81a13378e40c58be19db683fda91bb377e1b9726ab6665994691ade605cef9 -->

## Thread — Vault record: one writer for what a position is owed, and rent under the loan's lien

A vault holds its owner's money beside money that is waiting for somebody else. What a closed loan owes the lender side, and payments held for the lender side while a loan runs, rest under a reservation in every asset, from the moment they arrive and at the amount that arrived. One place writes the claim and its reservation together, so the two figures are always the same, and the reservation ends only when the claim is paid. The surplus of a retried close-out sale is reserved for the borrower side in the same way.

A rental's prepaid rent and its buffer sit under a lien of the rental's own. Each day's rent, a part repayment and a late fee lower it. When the rental ends in time, what is left waits there for the holder of the renter's position. When a rental is handed to a new renter, the leftover goes to the vault of the leaving position's holder, and the new renter's prepayment is under the lien from that step. The lien is not collateral and does not count in the pledged totals.

A rental's default pays what the prepayment holds straight from the renter's vault to where it is owed: the lender side's rent first, then the treasury's fee on it, then the buffer. A payment the token refuses waits in the renter's vault under a lien for whoever it is owed to, so the default always finishes, and a short prepayment never holds it up.

Every step in which an owner uses balance already in their vault is bounded by one figure: what the vault's record says is their own. Where a step can take the rest from the wallet, it does.

The loan's reservations can be read in one call: what is held, the final claim, the borrower side's surplus and the prepaid rent, each with its asset.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: 3379-vault-owed-figures.md sha256=419a243c8c54555561fb605493626582edbf69a998b0eaf8abdc304293f4f13d -->

## Thread — Backup watcher keys and unused workflow (PR #5127)

The script that makes the backup watcher's two storage keys now saves them in
the `main-only` environment instead of at repository level, so only jobs that
run on main can read them. This is the rule every other secret already
follows.

It adds new keys beside the old ones and never replaces an old key itself. Each
new key's name ends with the time it was made, so the owner can tell old from
new. The script then prints the order to follow: run the backup check, wait for
it to pass, and only then delete the old copies and revoke the old keys. The
daily backup check keeps working throughout. If a new key cannot be stored
whole, the script revokes it, clears a half-replaced pair and leaves an
unchanged one working. No value is ever printed. A `--new-keys` option makes a later rotation the same single command.

The workflow that answered mentions of an AI assistant in comments is removed,
because nobody uses it, and so is its action from the allowed list. The owner
steps for the review-findings token now name the two environments that hold it,
instead of a repository secret.

_Committed 2026-12-23 11:38 UTC (24075d61d)._
<!-- assembled-fragment: 3541-backup-watcher-keys-in-environment.md sha256=7c1842ba967823bca6135a7c097d49058f11ed6ba9bd3b62e4db6cdbd0599e30 -->

## alpha05 — the app says when the index is rebuilding its records (PR #5148)

After a new deployment, or when recent blocks were replaced, the platform's index reads a network's records again from an earlier block. While it does, its lists can be short although the index itself is only seconds old. The app told only the age, so such a list looked complete.

The network line now says that the records are being rebuilt, why, and how many blocks are left. It also says when the index is many blocks behind without a rebuild, and when the index did not say whether it is rebuilding. The offer book, markets, rates, rate desk, orders, activity, alerts and the other lists read from the index carry the same warning above them.

Where a list came back empty during a rebuild, the app no longer says that there is nothing: it says that nothing has been found so far. The offer book and the requests waiting for a lender are then read from the chain as well, and Activity offers its search of the chain. Where the build names more than one index, one that is rebuilding is not chosen while another is complete.

Advances #3733.

_Committed 2026-12-23 16:55 UTC (2c45d7044)._
<!-- assembled-fragment: 3733-alpha05-index-rebuilding.md sha256=f5094fbdc188ed3156110e6c1f61c9be14a6ef9f848e54db842ffca0f93e832a -->

## alpha05 — Returned offer money can be collected from Claims (PR #5157)

What an open offer returns goes to the holder of its position token. When that holder's vault cannot be paid at the moment someone else clears the offer, the protocol sets the amount apart in the offer creator's vault, for that token. Claims now lists such amounts for the wallet that holds the token, and collects them.

Each line shows the offer, the amount, since when it waits, the token's full address and its trust tier. Anyone can make an offer in any token, so the page says to check the address, reads a long list in steps and always says how many lines are left. The index names the lines; the amount and the holder are read from the chain, and again before signing.

The review says where the money is, and that it goes into the holder's own vault as free balance, never to a wallet. For an account whose wallet was replaced, the wallet that manages it now collects it into that account's vault. An outdated Terms acceptance does not stop it.

A list that cannot be read, or that was cut short, is said, never shown as empty.

Advances #3744

_Committed 2026-12-23 21:51 UTC (b7331e8f3)._
<!-- assembled-fragment: 3744-alpha05-kept-offer-money.md sha256=03bba0fe1c7052cc717e6757dab4500961499d73c49bb2f3227ffacf7cc7767e -->

## Thread — Amounts an offer keeps for its token's holder can be found and collected (PR #5156)

An open offer belongs to whoever holds the offer's position token. When a step someone else started, such as clearing an expired offer, returns part of the offer's money or collateral and that holder can't be paid right then, the protocol keeps the amount for the token. It stays in the vault of the wallet that made the offer, set apart from that wallet's own balance, until the token's holder collects it.

The indexer now records each kept amount and serves the list for one holder: the offer, the position token, the asset, the amount and since when. The list follows the token: whoever holds it now is the one who sees the amount, also after the offer has closed. A line leaves the list when it is collected. The record of a cancelled offer is kept for as long as an amount is kept for it.

The main app's Claims page shows these amounts, each with a Collect step. Collecting moves the amount from the offer maker's vault into the holder's own vault, as free balance. Nothing is paid to a wallet; the ordinary withdrawal does that.

The figure on the page is the contract's own, read when the page opens and again before signing. If it can't be read, the page says so and offers no button.

Each line shows the token's contract address, and a token the app does not list carries a mark saying so, because anyone can make a token and give it any name. A refusal is worded only from the protocol's own reasons. A long list is served in pages, newest first; the page reads amounts in listed tokens first and the rest on request, and says how many it has not read. Asking for more goes further back in the list each time, with no last page, so every kept amount can be reached in the app.

Every screen in the main app now cleans a token's symbol the same way before showing it, and shows the token's address when nothing usable is left.

For an account that was moved to a new wallet, the wallet that manages it sees and collects the account's amounts, and they go to that account's vault.

_Committed 2026-12-23 22:38 UTC (a58b5daeb)._
<!-- assembled-fragment: 3744-offer-kept-amounts.md sha256=fe6377d4e6959116e50264a09f4eb65540d928758196ac60311468378f4b6278 -->

## Thread — An Auto-lend slot's history, served by the index (PR #5151)

The index now serves one Auto-lend slot's history at `/loans/slot-history`. A history card can show it without working anything out itself. Every figure describes past loans and is labelled "past loans, not a forecast"; nothing in it suggests a rate to the slot's owner.

The slot's terms come from its own set and cancel records, with the time the terms in force were first set. Setting the same terms again keeps that time. Any changed term, a changed market link, or a set after a cancel starts it again. When the slot has more terms records than one answer reads, and they don't reach that moment, it is stated as unknown. When the slot's lowest rate follows a market rate, the answer says so.

The rate comparison covers loans opened on the same pair in the last 30 days that the slot could have made. It gives the lowest rate, the highest, and the rate below which half the amount opened. A loan counts only when its opening terms and amount are confirmed, its term is one the slot accepts, it is at least the slot's smallest fill, and its lender and borrower were different wallets. Loans left out are counted by reason, also those whose terms or amount are not confirmed. With fewer than five such loans, or fewer than three borrowers, the answer says there are not enough and gives no figure.

The share of time lent is the slot's principal out on loan divided by the money behind the slot, weighted by time. The money behind it is that principal plus what the slot could still lend: the lesser of its unused limit and its owner's lending balance in that asset, or nothing when that is under its smallest fill. One balance stands behind all the owner's slots in an asset, so it may count for several of them. The share covers up to 30 days, never from before the terms in force, and ends when the slot was cancelled or its lending window closed. When the record doesn't cover the period, the share is stated as unavailable with its reason, never estimated.

Every period ends at the time the index has read to, and the answer states that time. Until the index has first caught up with a network, the route gives no figure.

A slot that accepts several assets together is not covered and is refused by name. The route shares the lender reads' limit per address, and a migration adds two indexes so each read starts at the owner's own records.

_Committed 2026-12-23 20:14 UTC (6df8d3744)._
<!-- assembled-fragment: 3770-auto-lend-slot-history-read.md sha256=e6f8bdf0a686bd106aa851d8e9074b41c415fbd20012995281eb7ed336a2cbf6 -->

## Thread — A reserve step acts on the borrowing that was reviewed (advances #3808, #4537)

A borrower can group loans into one borrowing and set aside a reserve for it. Adding to that reserve, choosing its asset and setting its standing instructions now name the borrowing the review showed, both in the signature and in the transaction. A loan that is in no borrowing yet is still named as the loan, and the step opens a borrowing for it.

Right before it asks for a signature, the main app checks that the loan is still in the borrowing it showed. If it is not, it says so and sends nothing. An approval given for the step is put back.

The rule lives once in the shared package, for the payment reserve and the collateral reserve alike.

One message is also clearer: a signed offer that names both a wallet and a list, without a time for the list to start, now says that this time is what it lacks. It is updated in every language.

_Committed 2026-12-23 03:57 UTC (044a19b2a)._
<!-- assembled-fragment: 3808-reserve-names-its-borrowing.md sha256=e292bf916028666767a17d4e5c31df026f3ac43acc52fe7f14ddbca60dbb0404 -->

## Thread — The failed transaction pass describes a failure in its own words (#3919)

The failed transaction pass reads transactions from a network node and, on some networks, from a block explorer. When one of them does not answer or refuses a request, the pass records why, and the reason appears in its gap records and its operator alerts.

That reason is now always written by the platform: which read failed, the kind of failure (no answer, rate limited, the block's state is no longer held, the call reverted, refused), and the numeric code. The other service's own error text is used only to tell those kinds apart. An unexpected program error is named by its type and place, without the value it failed on.

The rule lives in one shared node client, which the hourly chain checker uses too. What the pass does on each kind of failure is unchanged.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: 3919-failure-words.md sha256=ff113eb9a4afbef1a00a354db96caca8b49a41122e60b9db753a9837b704dbd3 -->

## Review coverage follows what code depends on (#4007, #4008)

The review coverage record can now take its first marks. Each piece of
contract code is identified by what it means: its own code and everything
its names resolve to. An edit to a shared check, a constant or an inherited
function therefore asks for a new review of the code that relies on it, and
of no other. A comment changes nothing, and code moved to another file keeps
its review.

Interfaces, copied upstream code and the linked libraries have no review of
their own. An edit to one of them asks for a new review of the code that uses
it. A reader's mark is refused unless it names the thread that read.

Inherited code that behaves differently in two contracts is reviewed once
for each. Each mark names the contract it was made in, and the report lists
every other place the same code sits.

The main storage record is longer than one review may be, so it is reviewed
in parts, cut at its fields. It counts as reviewed when every part is
reviewed and one reader has read the whole, and an edit to one field asks for all of them again. A function
that is too long is still refused: it is split in the source.

The pre-deploy check confirms every recorded mark against the code at the
commit it names, without building that commit. The reasoning is in
`docs/DesignsAndPlans/ReviewCoveragePassDesign.md`, sections 2.1, 3.2 and 4.

Closes #4007. Closes #4008.

_Committed 2026-12-23 01:09 UTC (3b7bce657)._
<!-- assembled-fragment: 4007-review-coverage-hash.md sha256=5cfb93a8287b096dcd231022cbc3b5773db0ea1a7b43c56d03924e3dd55194b7 -->

## Thread — A mainnet names its launch assets before confidence readings start

The keeper's confidence readings start with the assets it finds on loans and
offers, and a fresh network has neither. Every launch asset must therefore be
named to the keeper before the readings are switched on there.

A mainnet's desired-state file now carries that list for each network, and the
deploy plan refuses a file that switches the readings on for a network without
one. The plan also prints the assets to set on the keeper machine. This follows
up on #4083.

> Caveat: the plan checks the desired-state file, not the setting on the keeper machine itself.

_Committed 2026-12-23 01:00 UTC (284ccbb2d)._
<!-- assembled-fragment: 4083-launch-assets-before-readings.md sha256=5c0eb9124fe49d7ccf6963618cdf38e21f15c6f41a4f37ec8328749df09cfe95 -->

## Thread — The services can read a network's launch assets

The launch assets of each network are named once, in the network's
desired-state file. The shared contracts package now carries a generated copy
of that list, so a service can read the assets of the network it works on
instead of relying on a setting copied by hand. A check fails when the copy
and the desired-state files differ, so there is never a second list to keep.

The keeper's confidence readings are the first reader; that change follows
separately. Until it is in, the keeper setting is still needed. This follows up
on #4083.

_Committed 2026-12-23 01:00 UTC (284ccbb2d)._
<!-- assembled-fragment: 4083-launch-assets-readable.md sha256=725a5b9192933f9ea6dde18b3b2b67dc59946012ecf53c687749dc522873a84b -->

## Thread — The app asks the platform's own screen for each kind of step (#4319)

The platform has two sanctions rules, and the main app now asks the one the contract asks for the step in hand.

The opening screen covers a step that opens a position, takes a new commitment or brings new money into a vault: posting, accepting, matching and filling an offer, renting, refinancing, listing a position for sale, adding VPFI to a vault, adopting a token, a lending slot, a service deposit, and turning on a setting that commits the wallet to more. It covers the platform's own list and a second list where the network has one. The step is refused for a flagged wallet, and for every wallet while a list can't be read. Where a step opens a position for another party, that party is asked about as well.

Every other step asks whether the wallet is barred: withdrawing, claiming, repaying, closing out, moving a position, rewards and funding a reserve. These stay open while the list can't be read, except to a wallet that was confirmed flagged earlier. A wallet flagged only by a second list keeps all of them.

The app says which of the cases applies. An opening that waits because the screen can't be read says so and that repaying and closing stay open; one the app itself could not check says it will check again. The banner on a flagged wallet states the restriction that applies to it: new positions alone, or claims and payouts too.

The banner says when the wider restriction could not be read yet, and claims nothing about it then.

Both answers are read in one place in the code, and a test keeps it that way. Each has its own read and its own refresh, so a step waits only for the screen it uses. Advances #4319.

> Caveat: the opening read exists on the contracts this release is built with. An app build with this change needs a deployment that has it, and opens nothing on one that hasn't.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: 4319-app-opening-screen.md sha256=3dae223eb5b6df9a05c8771e289c91b831878523e7c2d941587c1df3a99cb796 -->

## Thread — The chain checker compares every lending pair beside basket slots (advances #4430, #4537)

The independent checker compares what lenders can lend on each pair, as the chain holds it, with what the index shows. An Auto-lend slot that accepts a basket of collateral assets belongs to no pair, and the index's lend book answers pairs only.

The checker now leaves basket slots out of the pairs it asks for. When there are any, its status line counts them among what was not compared, so it never reads as agreement.

Each pair is also asked on its own. If the index refuses to answer for one, that pair is reported as not checked, a difference found there earlier stays open, and every other pair is still compared.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: 4430-checker-basket-slots.md sha256=ba9545df8ebdcee67f843f85034cc5ceec8600bf193dd6b01bf03d989070738a -->

## Thread — The chain checker keeps what it knows and compares more (#4430)

The hourly chain checker raises a difference only when two runs in a row see it, so each run depends on the status the last one published. A run now needs that status whole. If the status branch does not exist, it is the first run. If it exists and cannot be read, or this run's own status cannot be published, the run is reported as not completed: it closes no alert and leaves the history as it was.

Anything a run could not compare stands as it was. That now covers a chain with no node configured, a chain that drops out of the indexer's list, and an activity row past the block the run reads at, which is read again once the index has caught up.

How far behind the index is comes from the chain's own block times, so an indexer that writes every minute while working through old blocks is reported as behind, and overdue steps are then counted at the chain's current time.

Two comparisons were added. An active loan must appear in the indexer's active list, not only under its own number. Transfers of position tokens are compared with the position token's own events, and a row that could not be compared is no longer counted as checked.

Failures are described in the platform's own words: which read, what kind of failure, and the numeric code.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: 4430-checker-keeps-what-it-knows.md sha256=664c6d3e95e97d4bf6ba6a3182bd03cf0995a430880f0ca09f0a9b15a7c1ecc3 -->

## Thread — The chain checker names a loan that no longer exists (#4430)

The hourly chain checker compares the indexer's active loans with the chain. When the indexer still listed a loan that the chain does not hold, for example after a chain reorganisation removed it, the checker reported it as a loan that is active on the chain but missing from the chain's own active list. That pointed the reader at the contracts when the stale row was in the index.

The checker now tells the two apart by the loan record's own number. A loan the chain does not hold is reported as active in the index with no such loan on the chain. An answer for a different loan than the one asked for is refused, and the loans part is then reported as not checked.

If the chain's own active list names a loan it has no record of, the checker reports that as its own difference and still compares every other loan.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: 4430-checker-missing-loan.md sha256=1de79f35cb56340def9777e17830f5f7211b892434ff621bc1293b6b3fef3bbf -->

## Thread — The checkers read a reverted call as reverted, whatever it says (#4430)

The off-chain checkers share one client for talking to a blockchain node. When
a node answers with an error, the client sorts it: ask again later, the node no
longer holds that block, the call reverted, or something else.

A reverted call is now recognised before anything else. A revert carries words
chosen by the contract that was called, so those words are never used to decide
whether the node itself was busy or missing a block. Answers that really are
about the node are sorted as before.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: 4430-revert-read-first.md sha256=bae45db9b7d8572ade98701eb7db902b2a972ebfdd5be6dc9907ea0d37fe1381 -->

## alpha05 — topic headings open the user guide

A heading in the app can now carry a guide icon that opens the user guide's
section on that topic inside the existing help panel. The panel shows the
section's summary first, a "Read the guide" button that shows the whole
section, and last a link to the whole guide at that place. The text comes
from the shared guide package in the reader's language, loaded only when the
panel opens, and the panel says so when it falls back to English.

Which heading opens which section, per mode, is one data file. A heading
whose mode has no section shows no icon, and the app's typecheck refuses an
entry whose section is missing or has no summary in any language the guide
ships. The registry starts empty: the guide's summaries are written in the
guide revision (#4516), and each screen's icons are added as its chapter
gets them.

Money facts stay on the page. The guide explains how a feature works; every
figure, consequence and remedy keeps its place as visible text. The section
is rendered as plain elements only: raw HTML is dropped, guide links stay in
the guide, other links only when they are https.

The design rules gain the topic icon (an open book beside the existing info
button), the guide sheet in the help system, and tier C's second home in the
guide.

Advances #4518.

_Committed 2026-12-23 04:01 UTC (8e1c4cbea)._
<!-- assembled-fragment: 4518-alpha05-guide-topic-icons.md sha256=bd8992e6b48c42546c49926579bd367b0d0fc5186c262ea70a211f3dd14bf7e6 -->

## Thread — Basket loans in the index's records (#4537)

A basket loan takes two or three collateral assets. Every record the index keeps or serves about a loan now covers basket loans by their own events, so a figure or a notice reads the same way whatever the loan's collateral.

Statements record what arrived on each move of a basket's assets, and name the fees the platform took from a basket sale. Collateral a token kept back during a move is its own line. A lender's share, the list of what a wallet can claim and the money a lender has lent out count baskets and basket slots.

The inbox names every asset of a basket, with its amount, the share of its value it counts at, the lender's own cap and the borrower's lowest accepted liquidation line, on a loan opening and on an offer. Setting a basket lending slot writes the same kind of row as any other slot, with its lowest rate, longest term and accepted assets. When the event that names the assets is not at hand, the row says the assets are not stated.

The repayment record places a basket loan by how it closed: repaid from a sale, liquidated or defaulted. It also counts interest periods that a basket sale paid or collected. Its rules are now version 2, described in the derivation document. The liquidator figures count a basket's periodic interest sale on the same route as any other loan's.

Reads about one lending pair answer for one collateral asset. The zero address stands for all baskets together, so a pair read asked for it is refused by name, and the market summary leaves baskets out. Totals over a whole lending asset keep them.

The market depth and lending book are held back only for records in the public book. An order that is still reserved for someone does not hold them back. The source check that guards those reads now looks at each query inside a statement.

> Caveat: an edit to an offer does not restate a basket's assets, so the inbox row for an edit says they are not stated.

_Committed 2026-12-23 00:14 UTC (5f94e8f22)._
<!-- assembled-fragment: 4537-basket-records-in-the-index.md sha256=845c673b88fc0ec4c1066a79b31f4080a6b1be8770cfea7d07a1ba1ee087fb2e -->

## Thread — alpha05: each page's text loads with the page (PR #5142)

The first screen of alpha05 used to download the text of every page in the app. It now downloads only the text it shows, and each page brings its own text when it is opened. The first screen is about a fifth smaller to download, and new wording on one page no longer slows the first visit to another.

Nothing in the wording changed, and the text stays in one file. The app's speed budget is lowered to the new figure, so the gain can't be lost unnoticed.

Closes #4587

_Committed 2026-12-23 14:25 UTC (b141032b3)._
<!-- assembled-fragment: 4587-alpha05-copy-with-page.md sha256=c4ea0d887a164dbd5adcc37cf6e450f652179eda62e04ff9003bd7cde7e2195b -->

## Alpha06 — Borrowing across offers and repaying several loans (PR #4953)

A borrower can review eligible direct offers together. Alpha06 checks the total collateral approval, collects the required signatures and simulates the full transaction. If one acceptance fails, none of the loans opens. Separate confirmations remain available and can leave earlier loans open (#4714).

The route review also compares eligible direct offers with instant Auto-lend slots. It shows the cost, collateral and terms of each resulting loan. Borrowers can compare total cost and the number of loans. A mixed fill can leave separate loans outside the same borrowing. When eligible, the receipt offers a separate grouping transaction (#4769, #4771, #4781).

For a verified borrowing, one reminder lists the parts and the earliest deadline. Repay all parts checks membership again before submission. Each loan retains individual repayment controls and its own risk alerts (#4750, #4762).

A borrower can restrict a request to fills during the current UTC day so the whole-day term lands on the selected repayment day. A remaining amount can become a new draft after expiry. The shortfall view compares a borrowing’s collateral reserve with its target and prepares an amount within the available wallet balance. Funding still needs confirmation (#4721, #4726).

The separate designs in #4725 and #4782 describe additional permissions and grouping at opening. Those proposals do not grant permission or turn on automation.

_Committed 2026-12-23 03:49 UTC (861dbe5f0)._
<!-- assembled-fragment: 4714-alpha06-borrowing.md sha256=84bd075d4d81d7500f70ddd510c14bc5cea90d3cfa81275116747b4e000eac0d -->

## Alpha06 — Repeatable wallet and browser checks (PR #4953)

The regression suite runs lender and borrower journeys with disposable accounts on isolated chain snapshots. Browser tests exercise the built site through a wallet provider, check receipts and restore state between cases. They also cover closing a wallet dialog, retaining a refinance tab and recovering from a failed funding-window read without submitting a transaction (#4716, #4718, #4727).

Fast checks run on proposed changes. A separate release rehearsal exercises the browser journeys, and changes to user flows require corresponding tests and testing notes. Pinned archive reads can be reused by network and block identity. Recent-state checks refresh the selected block every six hours. The cache never preserves an account’s test transactions between runs (#4720, #4832).

_Committed 2026-12-23 03:49 UTC (861dbe5f0)._
<!-- assembled-fragment: 4716-alpha06-regression.md sha256=44e9da033188119e22697ad8be1661ba1b65b8a79a751f20e74fa0a9c3599e8b -->

## Alpha06 — Wallet connections, network selection and account access (PR #4953)

The wallet picker supports browser and mobile connections. A refresh can restore the selected wallet while its session remains valid. Disconnecting clears that selection. Restoring a connection does not authorize a transaction (#4717, #4724).

Markets and orders share a network filter. Base Sepolia, Arbitrum Sepolia and BNB Testnet show their own offers and rates, including a comparison for pairs available on more than one network. Browsing does not switch the wallet. Before a transaction or typed signature, Alpha06 checks the active account and network and requests a switch on mismatch. This supersedes the alternate signing path explored in #4874 (#4851, #4867, #4881).

Market access shows saved and effective risk tiers, Strict mode, pair consent and pending changes. Token checks separately examine the selected network, contract code and decimals. The review distinguishes a contract listing from a risk finding and identifies limited coverage. Severe findings can block new exposure (#4822, #4826).

The home page separates lending, borrowing and renting. Settings brings together language, appearance and help. The header adjusts to available space, and the market calendar and rate controls work at phone widths (#4729, #4732, #4821, #4823).

_Committed 2026-12-23 03:49 UTC (861dbe5f0)._
<!-- assembled-fragment: 4717-alpha06-account.md sha256=e4319c9afc35aea8973b6e0ed614e0a1ae235f4eaa47335d6a8599286e5fe91b -->

## Alpha06 — Confirmed activity and network updates (PR #4953)

On Base Sepolia a recent, successful transaction with a protocol event can request an earlier index scan. The service verifies the chain, block and receipt, limits requests and suppresses repeats. Market subscriptions can signal changes to the other wallet, with polling when the connection is unavailable (#4780, #4790, #4794).

Portfolio and recent loans check the affected records after a counterparty transaction. A loan being checked can show a pending status while the shared index catches up. Activity reconciles the immediate receipt with the indexed vault movement (#4801, #4812, #4885).

The keeper can continue recording prices for eligible active rules when a temporary balance shortfall prevents a fill. Alpha06 shows which completed hourly records are missing and lets the lender recheck the rule. Filling still depends on eligibility and available funds (#4779, #4856).

Wallet history includes terms changes and protected-account events. The scan time describes the network. Notification settings explain local history, browser permission and signed chat preferences within Alpha06. The external preference controls depend on testnet access and configuration (#4719, #4892, #4893).

_Committed 2026-12-23 03:49 UTC (861dbe5f0)._
<!-- assembled-fragment: 4719-alpha06-updates.md sha256=ba89682ec189f85a315ce62d9e1d3d8a5745988a0c68415742e09ff46ff8086b -->

## Thread — A due-by date is read by one rule before, during and after posting (PR #5112)

A borrower's request may name a date to repay by in place of a term. Posting,
filling, the preview of a signed order and an edit all read that date by one
rule.

The preview of a signed order answers for its term as the fill does. It reports
the order as one that cannot be taken when a lender names a date, when a term
and a date are both named or neither is, when a dated request names no end or
one inside the last day before the date, and when the term is longer than the
longest one offered.

An edit of a posted request is checked on the whole days left to its date at
that moment: the interest-payment schedule, the warning about a rate far from
the average for its term, and the term the edit's record states. The date
itself does not change. Once less than one whole day is left, the request can be
cancelled but not edited.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: 4734-due-by-term-rules.md sha256=f0af6953e7f534d56926dac7259137eb887788459d51e995dd7feccfa563fd3a -->

## Thread — A request read from the chain carries its due date (advances #4734, #4884)

A borrower's request may name the date it must be repaid by instead of a term. Its term is then the whole days left to that date. Lists the main app builds from the chain, such as the Rate Desk's order book and a wallet's own offers, now carry that date for each request, so they show and group it by the days left.

The list view on chain does not carry the date, so each request's date is read from its own record. If one cannot be read, the list falls back to its other source, as for any failed read. It never states the stored term as the request's term.

The shared package now has one reader for these dates, and one type that tells a date that was not read from an offer that has none.

The check that guards how terms are read now also covers records read untyped from the chain, offers built without stating their date, and the local test harness.

_Committed 2026-12-23 03:57 UTC (044a19b2a)._
<!-- assembled-fragment: 4734-due-date-in-chain-rows.md sha256=72863890c07c5e8ced1495e8c162270bd34377861e013391cc730ec5135aa693 -->

## Alpha06 — Offers to chosen wallets and signed wallet lists (PR #4953)

A lender can save contacts on the device and sign an unlisted offer for one wallet. Anyone with the link can read its terms. Only the named wallet can take it. Each signed offer can fill independently (#4815).

The review checks remaining principal and the lender’s available funding at the same block. It distinguishes an offer tied to a retired deployment from a reusable contact list. Replacing an offer requires confirmed cancellation of the original (#4817).

Signed lists can be shared as files or links. Importers can review a newer version from the same owner without overwriting saved nicknames. Earlier list formats remain local and read-only. Compatibility tests check the published reference files, links and refusal cases (#4834, #4840).

_Committed 2026-12-23 03:49 UTC (861dbe5f0)._
<!-- assembled-fragment: 4815-alpha06-private-offers.md sha256=6f032a54cb6cc2690b064631a59306572af796bcd46d4020a23d499291c228ae -->

## Alpha06 — Market reviews, Portfolio and position management (PR #4953)

Lender offers and borrower requests meet at the centre of the order book. Both sides display descending annual rates, with cumulative direct amounts measured from the centre. The rate gap uses unrounded direct rates. Draft reviews show collateral requirements, borrowing limits and estimated lender interest after fees. A smaller compatible offer can be reviewed without changing the original request (#4869, #4728).

Portfolio separates positions, orders, funds and automation. Portfolio and Activity can filter networks independently of the market selection. Contextual explanations link to guide topics, and transaction reviews describe fund movements and permissions. Vault balances explain which reserved amounts include unclaimed proceeds. Account changes appear alongside the relevant account controls (#4863, #4871, #4883, #4887).

The loan review uses effective deadlines and the holder’s role. Depending on the loan state, it can show early access, extension, grace, default, fallback settlement and claims. A lender can compare simulated sale proceeds, review a minimum payout or manage a separate standing sale permission. A sale transfers the whole position once (#4914, #4920).

NFT collateral and rental journeys cover both sides of order creation and management. Holders can review applicable deadlines, prepaid rent, returns and settlement. Availability depends on the asset, network and current position (#4821, #4823, #4920).

_Committed 2026-12-23 03:49 UTC (861dbe5f0)._
<!-- assembled-fragment: 4863-alpha06-portfolio.md sha256=b926a917611ff29e224e99db236af0fcb49611202125a17f45d434cf00c16bd1 -->

## Thread — Keeper: one provider from the first read to the signature (stage 2 of a second read provider, second part)

A keeper step reads a loan, asks the exchanges for a price, checks everything once more and then sends. With two providers per network, those reads could come from one provider and the send go through another that is a few blocks behind, so the last check might see less than the first one did.

Each step the keeper takes on a loan, an offer or a reward day is now one attempt on one provider, from its first read until the transaction is signed. If that provider fails on the way, the whole attempt is dropped, even when only an optional read failed, and is made again once from the start on the next provider if the run still has time. Nothing learned from the failed one is carried over. A provider that answers from an older block than it gave at the start counts as failed too.

The last check now matches what each step needs. Where the contract checks everything itself and refuses, the gas estimate is the last check. Where a call can succeed without doing anything, or the contract cannot check what the step rests on, the keeper reads again at one fresh block after its last price quote.

Two steps change today, with one provider. A borrower's "sell and repay before liquidation" run is now judged after the exchanges answered instead of before, so it is not sent when the price, the instruction or the loan changed meanwhile, and it sells the amount the contract gives at that moment. The keeper's hold on an asset's liquidity tier is likewise judged on the tier record read again after the quotes. A step also waits for the next run when one of the keeper's earlier transactions had to be handed over after the step made its own check.

Only the first provider in each list is still used, so no attempt is made on a second one yet. Advances #4921.

_Committed 2026-12-23 00:52 UTC (1655ff3c4)._
<!-- assembled-fragment: 4921-keeper-one-provider-per-attempt.md sha256=b066d6bd173700fd044dc9343b36c9dc2389ba4d053e697026576be79af60edc -->

## Thread — Keeper: a second read provider takes over by itself (stage 3 of a second read provider)

The keeper can now use every provider named for a network, not only the first. While the first one answers, nothing changes. When it stops answering, limits the keeper or falls behind the chain, the next one serves until the first is well again, with no restart and nobody at the machine.

A provider that is a few blocks behind can never make the keeper miss events. The newest block and the events up to it come from the same provider, and one that has not reached a block is not asked for that block's events.

The operator chat is told when a provider refuses the keeper's credentials, and when a provider has kept failing for five minutes while another one covers for it. It is told at once when a provider serves another network or its address cannot be used; such a provider is never used. It is told once more when a provider answers again. A message names the network and the provider's place in the list, never its address. Each machine's status also shows which provider answered last. All of this works while the keeper's databases are down.

The automatic pause watcher now confirms a changed contract with two different providers at the same block, taken from the network's own list, and decides nothing if one of them does not answer. Two addresses at the same company count as one. Its separate second-endpoint setting is retired. The watcher also tests that pair every few minutes and tells the operator chat when one stops answering. A watcher that still has the old setting refuses to start and says what to do, so nobody is left believing it is in use.

A standby that takes over still checks the keeper's account with two different companies before it sends anything. Each provider now answers that check for itself, so one that is covering for another is never counted twice.

No network has a second provider set yet, so the keeper reads from the same provider as before until the owner adds one. Advances #4921.

_Committed 2026-12-23 05:12 UTC (a4d02ff29)._
<!-- assembled-fragment: 4921-keeper-second-provider.md sha256=c67a60bac109d0058ea5ab8171ffe852b22aad320e6f1aecd43f8cfa3bc189b1 -->

## Thread — Alpha06 prepares for Wave 9 vault signatures (PR #4941)

Alpha06 now asks for the vault owner’s signature when posting an offer, adding to the lending balance or funding a reserve. Borrowers see the minimum liquidation threshold and maximum discount before signing. Each loan opened in a combined transaction retains its own source and terms.

Each Auto-lend rule’s Reinvest setting controls whether returned funds can be lent again. Adding funds leaves that setting unchanged. The app sends the protocol’s neutral values for the three renewal fields that Wave 9 records without applying.

Market and execution screens exclude due-by orders and loans with multiple collateral assets. Portfolio reports omitted records. A holder can still review cancellation of a supported pair’s dated request without copying its stored term into a new request.

Closes #4933.

_Committed 2026-12-23 08:14 UTC (42f0c2642)._
<!-- assembled-fragment: 4933-alpha06-wave9.md sha256=38527a72ca02f3e8b7f7dbc3862b62f71ff7116fdde4f462928411b508744c81 -->

## Thread — One rule for each kind of step the sanctions screen covers (PR #5112)

Every step the sanctions screen covers now asks one of two questions, and
every answer is read in one place.

A step that opens something (posting, accepting or matching an offer, taking
a new commitment, bringing new money into a vault, a flash loan's lenders, a
service deposit) asks the whole screen: the platform's own list and, where a
network sets one, a second screen. It is refused when either flags the wallet
or when the screen cannot be read.

Every other step (a withdrawal, a claim, a payment, adding collateral, moving
a position, any close-out, and the paid-notice fee) asks the platform's own
list alone, so a second screen never holds one back. While that list cannot be
read, only a wallet confirmed flagged earlier is refused. Only the own list's
flag is ever recorded as confirmed. The paid-notice fee is still not taken
while the list cannot be read.

An answer counts only when it is one word holding yes or no and comes within a
fixed gas limit. Anything else reads as "cannot be read", and the rules above
decide what that means for the step. A list must answer both questions to be
set, and the launch check and the testnet setup ask the same of it.
The previews of a match or an instruction's fill ask the opening question, as
the step itself does.

Adopting tokens into a vault asks the whole screen about the named source; only
a flag from the own list bans the vault. In a sale of collateral, a flag on an
earlier holder counts only before the offer has become a loan (the seller and the
holder of the offer's token are both screened then, and both are kept in sync); after that the
current holder is the one screened.

ProfileFacet has a new public read, `openingSanctionsStatus`, that answers the
opening question: 0 passes, 1 flagged, 2 cannot be read. `isSanctionedAddress`
gives the same answer as `isRecipientBarred`, for every other step.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: 4980-one-sanctions-screen-rule.md sha256=e84d5c81f717228bb04ff06904e9a9ff05401a31284f6b140f37ed4f04845337 -->

## Thread — A refused accept or post says why (PR #5112)

Accepting or posting an offer first finds, or creates, the wallet's vault.
When the vault step refused, the offer steps replaced its reason with one
general message, "could not resolve your user vault". A wallet the sanctions
list names saw that message instead of the refusal that names it.

Every offer step now asks for the vault through the one shared call the rest
of the platform uses, and the vault step's own reason comes through. This
covers single and basket offers, accepted or posted, for a wallet with or
without a vault. No check is added, removed or reordered, and nothing that was
refused before is allowed now.

The general error is removed, with its text in every language of the app.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: 5013-vault-refusal-reason.md sha256=35720e9eb3790a8d46917308d4106713745709ea84c45493a8d38b8baf69f4e2 -->

## alpha05 — adding collateral needs no price, and an order anyone posted does not hold a repayment (PR #5112)

A borrower can add more of the ERC-20 collateral a loan already has whether or not its price can be read, and while that token is paused. alpha05 offers it in each of those cases. When the health factor or the loan-to-value can't be read, before or after, the page says so and shows no figure. A loan backed by an NFT can't be added to, and the page says that by name. A loan backed by more than one token is not offered this step, or taking collateral back, and the page gives that as the reason.

In a loan's grace period anyone may post a sale order for its collateral. Repaying in full, paying part or adding collateral takes that order down, so alpha05 offers all three while one is open and the review says the order ends. An order the borrower placed still holds them until it fills, expires or is cancelled. If whose order it is can't be read, the page says that and offers nothing yet.

A loan in the fallback state returns to running only when the added collateral restores the opening limits and both figures can be read. The English user guide says the same.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: 5015-alpha05-add-collateral-and-repay.md sha256=64772756c3db0fd8e74e56debcd9c628d75571f1e72e861ed97b59ebfcf7ebb1 -->

## Thread — The main app adds collateral whether or not its price can be read (#5015)

A borrower can add more of the collateral their loan already has at any time, and the main app follows that rule: a top-up asks who holds the borrower position and whether the wallet has the amount, and asks for no price.

While the protocol has no usable price for the loan's assets, the loan page says that the health factor and the loan-to-value aren't known, and that the loan can't be liquidated for its health while that holds. The top-up's review says the same before the wallet opens, and that the collateral is added all the same. The finish message reads the top-up's own record: it says the loan is safer where both figures are stated, and that they aren't known where the record carries 0.

A loan in the failed-liquidation state comes back only when both figures can be read and meet its limits, and the warning on that review now says so.

The other languages of the user guide state the same rule as the English guide. Advances #5015.

> Caveat: a loan backed by an NFT takes no top-up, and the app offers none for it.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: 5015-app-add-collateral-without-price.md sha256=2f7ec6ec14acf379f5ee53c0bd51f3251cb4fb66099a321dbca8c4bd495d4a70 -->

## Review coverage asks for two security reads of our own (#5016)

A piece of contract code now counts as reviewed only after two security
reads by two threads that did not write it, each handed in before its reader
sees the other's result. The outside reviewer's normal pass is still
required beside them. The rule used to rely on the outside reviewer's
security pass for the second look. That pass is not always available, so
coverage no longer waits for it, and it counts as the second read whenever it
finishes.

The coverage record keeps the two reads as separate marks, so the report
shows which one a piece of code still owes. It refuses a second read by the
thread that made the first, or by the thread that wrote the fix under review.
The closing cross review by the fix's own writer is refused too. A second read
carries its own date, and none counts until a test of the readers, with faults
planted for it, has been caught in full.

One review now holds at most 1,000 lines, counted as the file stands with its
comments. A file that fits stays in one review, and a longer one is cut
between whole declarations with no line counted twice.

The check that stops a mainnet launch looked for the coverage figure under an
old name, so it would have refused even a complete record. It reads the
figure the tool writes now, and refuses a report that did not ask for every
mark.

The reasoning is in `docs/DesignsAndPlans/ReviewCoveragePassDesign.md`,
sections 2 and 3.2.

Advances #5016.

_Committed 2026-12-23 14:51 UTC (725c7ec05)._
<!-- assembled-fragment: 5016-second-security-read.md sha256=b629223163ea2c8ef058772ea8ff589b3f677b73adc8d97a5df8414cb098b311 -->

## alpha05 — basket payouts, top-up levels and re-checks

A payout from a basket loan is never missing from a total without a word. If the network does not say whether basket collateral is recorded for you, the payout is shown as not read. If shares are recorded but their amounts are not read, the Home and Claims totals say they are incomplete, and Claim everything names the loan as collected on its own.

Collecting a basket payout says that your side closes, and your position token is burned, once every basket share has reached your vault. When collecting the last share settles the loan, the finish card says so.

A basket's top-up levels are written with every digit you enter, in the review, the current setting, the limits and the finish card. The approval row states the exact amount.

A step you run yourself on a borrowing is reviewed again if the token it moves, or the borrower it runs for, has changed since the review, even when the amount is the same.

_Committed 2026-12-23 19:07 UTC (a15c916ae)._
<!-- assembled-fragment: alpha05-basket-claims-and-levels.md sha256=1892159deefa719ee978856ef2def481adc2ac80a3d6d7f721bb2e4c0c4b5737 -->

## alpha05: what you confirm is what you last saw (PR #5159)

Two steps in alpha05 ask for a tick before they go on: lending waiting money within one transaction, and saving an exchange's deposit address. The tick now belongs to exactly what the step shows. If the fee, the platform's share, the address or the exchange's name changes, the tick comes off and is asked again.

A review reads the chain again while it is open. When a figure, an address or a payee in it changes, the review now says what changed, and the next press of Confirm only says you have seen it. The press after that goes on. Figures that move by themselves, like interest by the second, a health factor or an amount that follows a price, are brought up to date without asking again, and so are dates that a pause pushes later. A lock never waits for a second press. Steps with a tick keep their own rule: the tick comes off and is asked again.

_Committed 2026-12-23 22:57 UTC (df6dac98f)._
<!-- assembled-fragment: alpha05-consent-reset.md sha256=6f95ea3288b92b84dc7ac8d89c163d6443cf590f4232643121471f512d3d678d -->

## alpha05 counts a request whose due date is not read yet

A borrower's request can name the date it must be repaid by, and its term is
then the days left to that date. When the index has not read the date yet, the
offer book and the markets count the request among the offers they could not
read, and never show the stored term as its term. An offer that cannot name a
date shows as before.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: alpha05-due-date-unread.md sha256=2c91256a835d0310cfd27b6c3b0d50184108a06be09fc4e39c984357fb21e0b8 -->

## alpha05: collecting for an account you manage

When a protected account's wallet is replaced, the new wallet manages the
account, while its loans and its vault stay where they were. Claims now lists
each account the connected wallet manages, under its own heading, with that
account's loan payouts and its borrowing reserves.

Collecting uses the same review as the wallet's own payouts. It names the
account, says that everything is paid into that account's vault, and offers no
withdrawal afterwards. A borrowing reserve is released into the same vault. None
of it is counted in the connected wallet's totals or in Claim everything.

A loan's page offers each side's payout to the wallet that manages the holder's
account. A replaced wallet that still holds the position is told that the other
wallet collects it. If who manages an account cannot be read, the page says so
and offers nothing for that side. If the manager changes while a review is open,
the review opens again on fresh figures.

_Committed 2026-12-23 20:28 UTC (4472b00aa)._
<!-- assembled-fragment: alpha05-managed-payouts.md sha256=4a7180c2610b43d0744273c06b3ad64f662654260f6befb09e80cab6f92d26ee -->

## alpha05 — reviews state what a new loan will carry

Every review that opens a loan, and every review that posts an offer or a
request, reads a token's liquidity by the rule a new loan is recorded under.
The screens for picking a pair, lending now, filling a request from a lending
slot, renting and listing follow the same rule, and so do the values shown
beside amounts.

A posted offer can open later, so both posting reviews now say that each
token's liquidity is decided again when the loan opens, and what an illiquid
token then means at default.

An approval made for a step follows one rule in every flow. When the step was
not sent, or had no effect, the app asks the wallet to put the approval back
as it was and says whether that worked. When the wallet does not say whether
it sent the step, the approval is left, because the step may still use it,
and the screen says so. This covers a decline on the second of several
approval steps, single NFTs and whole collections, and the approval Borrow now
makes ahead of its figures.

Settings › Approvals also checks every token and NFT this app asked the wallet
to approve on this device, so an approval left by a closed tab is listed.

A signed order's review, its link and its place in Your private orders say the
same thing about who may take it and from when. The times are checked again
just before the wallet is asked to sign. Listing an order on the offer book,
or taking it off, is asked for only on a status read just before. Orders kept
from an earlier version are stated by what the protocol on this network does
with them. A fill opened from the Rate Desk stays in the market it was opened
from.

Allowing anyone to collect one side of a repaid loan is offered to the wallet
that manages the holder's account, including one that replaced the holder's
own. The review names the account and says the money goes to its vault.

_Committed 2026-12-23 19:07 UTC (a15c916ae)._
<!-- assembled-fragment: alpha05-review-screens.md sha256=b3f81efe989f508aa4cd3ace00b8c43a5d83539906d58bc2fc0acc19edca252d -->

## alpha05 — the sanctions screen's two answers (PR #5112)

alpha05 takes both of its sanctions answers from the protocol.

For a wallet's own money, and for steps on a loan that is already open, it asks whether the protocol bars the wallet now. A wallet is barred when the screen flags it or a source it declared in an adoption. While the screen can't be read, a wallet confirmed flagged before stays barred. The page says which of these applies, and in both cases it offers that wallet no claim, no reserve withdrawal and no new vault.

For new money, meaning a deposit into the vault, a VPFI deposit or an adoption, it asks the protocol's stricter answer. That answer covers the whole screen, and it refuses while the screen can't be read. The Vault and Rewards pages then say so instead of offering the deposit. A withdrawal or a claim is not affected by the stricter answer.

If the answer for a wallet's own money can't be read, the page says it is unknown and the protocol's own check decides. If the answer for new money can't be read, the review stops before the wallet is asked for an approval.

Taking an offer or a signed order, renting an NFT in or out, lending from Lend now, matching two offers and lending through an Auto-lend setting all ask the opening answer beside the protocol's own preview. Taking an offer asks it for every wallet the protocol screens: the one taking it, the one that made it and the one that holds it now. When the screen cannot be read, the review says that and offers no signature, and it never calls the wallet flagged. A step refused later for the same reason says so in the same words.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: alpha05-sanctions-answers.md sha256=c007b4e348af7d6905147fc4778721001b19e7952489d381004327186018cf7b -->

## Thread — A top-up step in alpha05 acts on the borrowing its review names

Naming the top-up token, adding to the top-up reserve and setting the levels each act on one borrowing, which the review names. alpha05 now asks the chain which borrowing the loan counts in again, right before the wallet is asked to sign or send. If that borrowing changed, the step stops, nothing is sent, and any approval it made is put back; the reader is told to review the step again. If the chain can't be read, the step stops too.

Turning the top-up off and taking the reserve back name the borrowing directly, so they stay open wherever the loan counts.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: alpha05-topup-borrowing-check.md sha256=8f1f443e322ad67d06051765848beb1e1660dedf8ede5ac89c7a97164e426335 -->

## Thread — Alpha06 shows loan costs and renewal conditions (PR #4978)

Borrowers can see the principal and interest in a full repayment. After the due date, the review shows interest and late charges together. It also shows how much collateral the borrower position holder can claim after repayment.

Lenders can see the asset and amount of a recorded claim when known, earlier sellers’ claims and outstanding advances. Interest earned can include interest already held. The two figures appear separately. Advance searches check provider consent and indicate when more pages or incomplete checks remain.

Both sides can see renewal limits, funding and the first known reason an extension is unavailable. Loans with scheduled interest payments cannot be extended, even when payments are up to date.

The collateral release review shows estimated health before and after release. Batch claims settle in the vault. An optional wallet withdrawal now has its own review and transaction, so refusing it leaves the claim intact.

_Committed 2026-12-23 10:33 UTC (59fbba7c7)._
<!-- assembled-fragment: alpha06-loan-actions.md sha256=445d4ded9979780f8c36abbf547f0fe2604dda15b9423acd9f5a5ae65b158dbe -->

## Thread — Alpha06 explains loan management (PR #4971)

Lenders and borrowers see their position, payment records or payoff, and the due and grace dates together. Short explanations and linked guide topics describe payments, early exits, advances, permissions and settlement. Returning from listing review retains the rate and duration and asks for consent again.

Borrowers can preview partial payment costs and review a release of eligible collateral to their vault. Lenders can see listing proceeds and check advance providers where enabled. Every transaction still requires a separate review. Quotes can change before confirmation.

_Committed 2026-12-23 10:02 UTC (5747d3652)._
<!-- assembled-fragment: alpha06-loan-management.md sha256=f75aaa145780822b462f3ed0bb23d6459549fda4b742562e462fbb34f49d9f60 -->

## Thread — Alpha06 shows opening limits and estimated loan health (PR #4963)

Priced token markets show the opening limit and liquidation threshold before amounts are entered. Lenders and borrowers can hold either amount fixed and adjust the other with a loan-to-value or health target. The LTV scale runs from 0% to 100%. Its marker shows the opening cap. Colors and text show distance from the cap, with a separate warning for typed amounts above it.

Price scenarios show how a change in collateral value affects estimated health. Reviews include individual loan estimates when prices are available. Auto-lend retains a maximum LTV per rule. Borrowers can preview extra collateral or partial repayment for a target health factor and see estimated health when refinancing. Estimates can change before execution.

_Committed 2026-12-23 09:25 UTC (d2a937b72)._
<!-- assembled-fragment: alpha06-risk-controls.md sha256=90c10a61f0f27b405ed789d86d811a64c2f294315ecb06429c4e01f32241753e -->

## Thread — Opening checks repeat before every wallet prompt (app)

Opening a position can take several wallet prompts: a signature, one or two
approvals, and the transaction. The app checks the same things before each
of them: that both sides may open a position, that none of the assets is paused, and that the wallet still holds
what the opening takes. If something changes while a prompt is open or an
approval is being confirmed, the next prompt doesn't appear, the page says
why, and an approval already given is put back.

The other side of an offer is the wallet that posted it and, when the offer
has changed hands, the wallet that holds it now. Both are checked.

The balance and the paused assets are read before the acceptance is
signed, so nobody signs terms they can't complete. Renting reads the
rental buffer and the prepayment token before the signature.

This covers posting and accepting offers, desk orders, basket acceptance,
renting and listing an NFT, offset offers, refinance requests (one loan or
several at once), and adding assets to your vault.

Running a match on the Rate Desk opens a loan between two posted offers. It
checks the wallets behind both offers, the assets of both, and that the two
still match, and asks again after the network fee card closes.

Once a refinance request is posted, the signature that funds its payoff
completes it, so these checks no longer hold that signature back.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: app-opening-checks.md sha256=c600136dbc9836226ef1d6f472280bd33440ca35af6eea911e6ba9c20be782a8 -->

## Thread — Approvals end with the step that asked for them (app)

Many actions in the app need two wallet prompts: an approval that lets
Vaipakam move an asset, then the transaction that uses it. If the second one
is declined, stopped by a late check, or fails on the network, the app now
always asks the wallet to put the approval back to what it was before. An
approval you had already given for something else is restored to its earlier
figure, never set to zero.

The same rule now covers every action that approves first: posting, accepting
and renting, repaying and adding collateral, preclosing, handovers and
refinancing, top-ups, vault additions, desk orders and the "all my loans"
actions. It covers token approvals, collection approvals and single-NFT
approvals.

When a transaction was sent but its result is not known yet, the approval is
left in place, because the transaction may still need it, and the page says
so. When putting an approval back is itself declined, the page says that the
approval still stands. If the page is closed part-way, the Approvals list
shows what is still in place.

A signature is offered instead of an approval only when the app has read that
no direct approval is in place and that the wallet's one-time approval for
signatures covers the amount. If either can't be read, the app takes the
ordinary approval route and reads it again there.

_Committed 2026-12-23 03:57 UTC (044a19b2a)._
<!-- assembled-fragment: app-step-approvals.md sha256=11c01affe9bc9bc9a62620fe01b2f1050de5c6ce225f8da007a2d9010a55dbc0 -->

## Thread — Where collateral, claims and reserves go, in plain words (app)

The close-out card and the grace-period order now say what a default does with
the collateral, by the route it takes. With a usable price, only as much is
sold as the debt and charges need, and the rest stays with the borrower.
Collateral that had no deep enough market at the start, or whose value has
fallen well below the debt, goes to the lender whole. Without a usable price,
or when no exchange can sell it, the collateral stays in the borrower's vault
for the lender's claim, and the borrower can still repay until then.

When the figure that decides between a sale and a hand-over can't be read, the
close-out card names that figure, offers no close-out until it can be read,
and says this is not a refusal by the protocol.

Claims on a loan say that they pay into your vault as free balance, and that
moving the money to your wallet is a separate withdrawal. With vault
protection on, only the VPFI withdrawal in a claim-all batch waits in the
queue, and the page names the wait.

Adding to a borrowing's reserve says how unused reserve comes back: you
release it to your vault's free balance and then withdraw it, and a release is
refused while the platform is paused or your account is restricted.

A signed order that this version of the app can't read is left out of the
order book. The rest of the book stays, and your own list says that some of
your orders are not shown. One-time token approvals by signature are offered
only for ordinary tokens, never for an NFT. All texts are in every language
the app supports.

_Committed 2026-12-23 03:57 UTC (044a19b2a)._
<!-- assembled-fragment: app-where-funds-go-wording.md sha256=ceb8d09ac62ded82709bf278581601bafa49d4bfbae2c1c7fc5bcaa3a3e21c23 -->

## Price confidence readings follow a fixed order

The keeper records the hourly readings an asset's confidence tier is earned from. It now takes them in a fixed order on every run: the assets the operator names come first, then the assets of active loans, then the assets that only an open offer or an Auto-lend slot names.

The last group is limited to twelve assets at once on each network, taken by turns. A turn lasts twice the time a first confidence step takes, 48 hours by default, so an asset has the hours it needs to earn a step within its turn. An Auto-lend slot counts only while its owner's lending balance can fund its smallest fill. The keeper states how many assets wait for a later turn.

_Committed 2026-12-23 03:17 UTC (8272ec33d)._
<!-- assembled-fragment: keeper-confidence-order.md sha256=082d042fda02b31d799ec91d1847f36378c821befc21fe2a28f4598bae0a9921 -->

## Thread — Every message the keeper pays for has a fee ceiling (PR #5095)

The keeper pays the fee of the reward messages it sends between networks from
its own wallet. Each of those messages is now held to a ceiling at one place:
the check every keeper transaction passes just before it is signed. A
transaction that carries a payment is signed only when its call is on the list
of paid messages and the payment is at or under that call's ceiling.

Budget remittances, remittance acknowledgements and commitment reports gain a
ceiling setting each, in the same form and with the same default as the day
close, the zeroed-day quote and the returns: 0.002 of the network's coin per
message. A message quoted above its ceiling is not sent and stays owed. The
operator chat is told the call, the quote and the ceiling, at most once every
six hours for each call on each network.

A held message takes no place in the run, so one expensive
network does not hold up acknowledgements on the others.

The default is one figure for every coin. The mainnet checklist now asks for a
figure per network before the reward steps are switched on there, and names
Polygon, where the default is too low to send anything.

_Committed 2026-12-23 13:12 UTC (a06de5d4d)._
<!-- assembled-fragment: keeper-message-fee-ceilings.md sha256=c2ef86c37e551eeb5abd28707ccffb83ad72aad6f19111d84dc1c79add196204 -->

## Keeper: matured protection changes and part payouts

The protected-account pass finishes these six kinds of change an account's vault announces, once the waiting time has passed: an unlock, a switch-off, a lowered delay, an allowed destination, a signer added or removed, and a replacement. It reads each request by the names the vault's own events use, and a test holds those names to the contract's interface.

When the withdrawal limit has room for only part of a queued payout, the pass's run report states what that part delivered and how much stays queued. A receipt with no payment event reads as "not known", never as zero.

The legal-hold tests use the restore's own full check of the legal record, including the documents each hold names. The pass still ships switched off.

_Committed 2026-12-23 05:52 UTC (82e4e884f)._
<!-- assembled-fragment: keeper-protected-changes.md sha256=4a46240bd1de8d5b302c34860f9c152c1e1573d0af3f41291ff278c3112d8a00 -->

## The keeper gives every item on its lists a turn

Keeper steps that work a list a part at a time now share one rule for whose turn is next. The step's own order stands for items it has not tried lately. An item it tried and could not finish goes after those, the least recently tried first. Nothing is dropped.

It applies to liquidations and exits before liquidation (still closest to liquidation first, with every second attempt going to the loan that has waited longest), LOCK requests from Telegram, owner alerts of protected accounts, notices that a fallback is ending, and the signed safety steps the relayer will send once it is installed. An owner's own alerts still arrive in order, and each owner's alerts wait only for their own. That holds for an event that names only a borrowing too: its owner is looked up first. A notice that went out but could not be recorded also gives up its place to the others. Safety steps whose deadline has passed are now marked expired wherever they stand in the queue.

No setting changes and nothing new to arm.

_Committed 2026-12-23 11:51 UTC (756dfbb5c)._
<!-- assembled-fragment: keeper-queue-turns.md sha256=a144b86edddd23acb0c477a19371b06405531ed7143468a75af15a76e62f7220 -->

## Keeper: each reward step asks the sanctions question its contract step decides on (PR #5112)

The keeper's reward staging step leaves a claim payout to the sanctions-hold
step whenever the contract would hold that payout: the claimant is flagged, or
the platform's list cannot be read and the claimant carries a confirmed flag.
It asks with the same contract read the payout itself decides on.

The sanctions-hold step records an observation of a wallet only while the
platform's own list answers for that wallet, using the three-way read the
observation is recorded from. No other keeper step changes.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: keeper-sanctions-reads.md sha256=1c03cac5ee26674f65bc4ef17e9ffcaba53174f27499136dcb56e74106530ceb -->

## One list of keeper flags a main network needs

Some steps that keep loans moving are run by our keeper, and each is switched on by its own setting. There is now one list of the settings a main network must have on, each with its reason: a loan could otherwise stay open, a close-out would cost more, a user was promised it, sanctions screening runs on it, or a feature needs it. A promise covers what a user set in advance (an exit, a top-up, a payment from their reserve), what is due to them on a date, the market rate a linked Auto-lend slot follows, and the warnings about their protected vault; the plan says whether the apps offer the lock by chat, and then its step is required too. The list lives with the record of every step anyone may take, so no second list has to be kept in step.

The deploy plan refuses a main network that leaves one out. It also refuses, on any network, a setting for a step whose own pass is off, because that step would never run. It refuses the asset rankings without a market-data source they read, because they would then write nothing. The check of a step's own pass found one case in the test networks' plan: the reward close-out step was listed without the pass it belongs to. The pass is now listed too. The test networks' plan also gains four settings from the list that it lacked, so the rehearsal runs those steps, and drops the asset rankings, which cover main networks only.

Every setting the keeper reads is now either on the list or has a written reason for not being on it, so a new one can't be forgotten. And no network can turn on a feature while a step it needs has no keeper to run it: today that holds basket loans, rate auctions and lender advances. A test network may differ only where its plan states the missing step and why that is safe to rehearse, as it does for lender advances; a main network may not.

The mainnet operations checklist has a line to compare the list with what the keeper reports after a start, and one for the keeper's own alerts. Nothing changes on a running network until its next planned deploy.

Advances #3824

_Committed 2026-12-23 17:07 UTC (5da4310bc)._
<!-- assembled-fragment: launch-keeper-flags.md sha256=fc4b52dd881e87cb526638e549531a6a2deb327fbbf460a79c790a1758342f5c -->

## Thread — The loan page shows the loan-to-value the protocol reports (PR #5146)

The loan page and the positions list state a loan's health factor and its loan-to-value. The protocol reports the loan-to-value in hundredths of a percent, and the app now shows it on that scale: a loan at 40% reads 40%.

Nothing else on the page changes. The health factor, its label and the liquidation price don't use this figure.

_Committed 2026-12-23 16:46 UTC (22ce47b62)._
<!-- assembled-fragment: loan-to-value-shown.md sha256=1c1ce7458442d75ae9a58a0d8530fde073357aa479ef0065f0d77416b8dc1dc9 -->

## The release gate uses no cache

The release gate already built the contracts from the commit alone, with no build cache. It now takes its build tool the same way: the pinned version is downloaded on every run, and its digest and build provenance are checked before it is installed. The everyday checks keep their cache, with the same digest check.

_Committed 2026-12-23 16:33 UTC (f077ea2cd)._
<!-- assembled-fragment: release-gate-no-cache.md sha256=c89983e606de29d0a5311ac8bd7458b487f54fa38fda89b4ce1c23feecd36aa1 -->

## The restore guide names every keeper and agent switch

The restore guide's table of keeper switches to record, and its list of switches to turn off before a restored keeper starts, now each name every switch the keeper has. The table also says what stops while each one is off, one switch to a row.

The guide has a table for the agent's own switches too, among them the one that sends open grace-period sale orders to the order book until they are accepted. That switch is separate from the keeper's, which posts the orders on chain, and the agent's README, its configuration notes and the keeper machine guide now say so.

A check in the keeper's typecheck compares both keeper lists and the agent's table with the switches in the code. A new switch that is not in the guide, or a name the code no longer has, fails it. CI runs it when only the guide changes as well.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: restore-guide-every-switch.md sha256=5a1d4de401e6474a3babbe910e20b43b5bef8719a972417b3ae70c8955dbe4ca -->

## Thread — The review findings report and the deploy-lag check run again (PR #5126)

Two scheduled checks stopped before they judged anything.

The weekly review findings report, and the release gate's job of the same name, read the contracts with the Solidity compiler, but neither job installed it. The weekly report never got as far as reading a finding, and the release gate would have refused every release. The compiler is now installed by one shared step, pinned by version and digest. The canonical spec's tests, which carried their own copy of that step, use the same one.

The hourly deploy-lag check refused the workspace file, because one folder is listed there by its own path instead of a pattern. It now reads both forms and still refuses any other by name.

Both gaps reached main because a pull request's run did not exercise the step that broke. It does now: the review findings self-test makes the coverage report, and the deploy-lag self-test reads the tree's own workspace and Worker list. Closes #5064.

_Committed 2026-12-23 11:33 UTC (5d52f8199)._
<!-- assembled-fragment: review-findings-compiler.md sha256=03c89d6761930251ad84a89d9e6e7f296cfc6a43ae21e185f2b728ac0d5b9c8d -->

## Thread — Fresh deploys only on live networks, and every switch stated

A live network, main or test, now takes new contract code only by a fresh
deploy. The scripts that change deployed code in place run on a local node or
a local fork, and stop on any other network before they read a key. One rule
decides it for all of them, and the pre-deploy check refuses a new script of
this kind that does not ask it.

The launch check's row for basket loans now reads the basket switch together
with the list of steps the deployed code carries. The switch may be on only
once every step works; on any network where it is on earlier, or can't be
read, the row differs. The row for the internal match switch reads the
settings in their present shape again.

The testnet deployment file now states every on/off switch an admin can set,
on every network: a setting that is applied and read back, or an entry that
says who decides it. Claim runs by others, grace-period sales and rate
auctions are off on purpose at the next testnet deploy, and the readback
checks that they are. A switch the file leaves out stops the plan.

The testnets run with every feature on that is ready to run: matched
refinances, interest by period, lender advances, prepay listings (at a 2%
buffer), the keeper reward and the discounted liquidation, and swap-to-repay
by limit order on Base Sepolia, the one testnet with the order protocol.
Loan-to-value caps by liquidity tier follow later on each network, once its
test assets have earned a tier; the keeper's hourly readings that earn it are
armed at the deploy. The discounted liquidation has no read of its own, so the
readback tells its state from the error a simulated call answers.

The fork scenarios, which drive a deployed Diamond as a user would, now state every field of the offer and the acceptance they sign, and a test holds those fields to the checked-in contract interfaces. A deploy rehearsal can run them on its own forks before a deploy (`RH_FORK_SCENARIOS=1`); the result is a line of its report. The settings file's malformed read-backs are reported by name, and the check on collateral reads counts a value that is updated in place as read.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: testnet-deploy-rules.md sha256=487aa69f8a06f171c27c1138d62c3fa62cccc19286487e0799bc0388e6284a6e -->

## The test networks' plan lists the keeper passes agreed for them

The file that states what the next test network deploy should look like had fallen behind the agreed list of keeper passes. It now also names the passes that run a user's exit, top-up and payment instructions, the protected vault's waiting changes, its owner's warnings and its lock by chat, the re-lending of returned money, the vault code's waiting changes, the warning before new Terms, the notice that an automatic step has not run, the market rate reference, the upkeep of fee tiers and pledged totals, the refresh of sanctions flags, the closing, return and staging steps of the reward days, and the operator's own alerts. The keeper's own hold on an asset's liquidity tier joins it too, and the sequencer outage record stays in: it skips a network that has no such feed. The asset rankings leave it, because they cover main networks only. The file only records the plan: nothing is switched on until the deploy itself.

The vault risk levels now start off on the test networks, like the loan limits by liquidity tier. No asset has earned a tier on a fresh network, so with them on a vault at the default level could open no loan. The deploy guide says when each goes on and who does it.

The keeper's account no longer gets the auto-pause watcher's role at the deploy; it never used it. That role belongs to the watcher's own account, which may hold no other role, and the admin grants it when that account exists. The plan refuses a file that gives the role to an account holding another one, also when two entries name the same account.

Advances #3824

_Committed 2026-12-23 17:07 UTC (5da4310bc)._
<!-- assembled-fragment: testnet-keeper-plan.md sha256=c2993cc43d050b8923a5713f16391ec88b48d822ac192d2a147af918ef305ebf -->

## Thread — The advanced guide names the acceptance a wallet signs (user guides)

When someone accepts an offer, a rental or a refinance request, the wallet shows a signature request called Accept. The advanced user guide used an older name for it in three places. It now uses the name the wallet shows, in all ten languages, and a check keeps the older name out of every guide.

Nothing changes in the apps or in what is signed.

_Committed 2026-12-23 04:24 UTC (024154889)._
<!-- assembled-fragment: user-guide-accept-name.md sha256=8f3da68c850f57d373adb8b5cdb488af4d19c63efdb337d464bfbba4a25d1c3d -->

## Adding collateral needs no price

A borrower can add more of the collateral a loan already has at any time, from the wallet or from the vault. Neither a price nor market depth is asked, whatever the asset's standing when the loan opened. The pledge must be a token counted in amounts; a loan backed by an NFT refuses the step by name.

The collateral-added event states the loan's health factor and loan-to-value after the step. When either could not be read, both are logged as 0, which means "not read".

A loan in the fallback state returns to active only when both figures were read and both are inside the loan's own limits. The automatic top-up still waits for a price, because it sizes what it adds by the price.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: w9-add-collateral-any-time.md sha256=2ffb54868008b6ec618470179637f040449ae982db3448ba525dc580accac0d1 -->

## Grace sales have a row on the launch list

The launch list has a new row for the switch that allows sale orders in a loan's grace period. It is expected off on every network, and the launch check and the handover gate refuse a main network where it is on. The row waits for card #3334 and changes when that card closes.

The switch starts off on a new deployment. The settings file for test networks names it as off, so a test network where it is on is reported.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: w9-launch-row-grace-sales.md sha256=626f64e7a68e39df18051537576c00d53130771262df15c9c268c87bf367709b -->

## The launch list has a row for how a vault lien may grow

The launch list has a new row for the vault's own rule on lien increases. A lien of any kind may grow only with the owner's authorization, a draw on one, or a proven move of money already held, and only as far as the vault's free balance covers it. The rule also asks that money held for a rate auction has records of its own.

The launch check reads the rule from the vault code and refuses a main network until that code states it. Test networks are expected off. It waits for card #3379.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: w9-launch-row-vault-lien-increases.md sha256=1d23b7b9905075d086080f48598bbb4eb449a3271d079def1e3788ca9df02612 -->

## Thread — Live test scripts match what the app now shows and sends

The borrower's automatic-extension limits now name the loan's borrowing whenever the loan is in one, also when it is the only loan there. They already did so for a borrowing of several loans, and the reserve's deposits did so for both. The app and the live script take that choice from one function.

The live script for automatic extension follows the same rule. A loan that is in no borrowing yet gets one when its limits are saved, so the script reads the borrowing again after that step and holds every later deposit, withdrawal and event to it. It also checks the borrower's limit on the added opening fee.

A live run reports how many transactions each wallet sent. That number now comes from the script's own plan of allowed steps, counting transactions and leaving signatures out.

The script that watches overdue-loan cards on the deployed site now knows every text the card can show and all four confirmation receipts, from one table checked against the app. A sale the card offers is judged by the chain facts at the block the card names. A trial run without exchange routes describes a different transaction, so it no longer counts for or against a sale.

In the refinance script, the request a borrower sends must carry exactly the terms that borrower signed, the expiry included.

None of these scripts has been run on a live network with this change.

_Committed 2026-12-23 06:09 UTC (38d3a8932)._
<!-- assembled-fragment: w9-live-scripts.md sha256=b0dc69bfc97f2125c090e5b3d62ecc2d23ec01cb39d1d44dad9a2d2559bf643a -->

## One admission rule each for rate auctions and Auto-lend slots

Every step that sets money aside for a rate auction (opening it, adding collateral, bidding, improving a bid) asks the same three things before any balance is touched, whether the money comes from the vault or the wallet: the opening sanctions screen, which refuses a flagged wallet and refuses while a list cannot be read; that the account is not locked; and that the network is not closing. Adding collateral does not ask the Terms again, because the borrower is bound by the opening. Settling an auction opens its loans, so whoever sends it passes the same opening screen. Closing an auction and releasing what it held stay open to anyone.

The kind of an asset is asked wherever an asset is admitted: both assets of a rate auction, both assets of an Auto-lend slot, the asset a basket slot lends, and the new asset of a collateral swap. One that answers as an NFT is refused as a token. It is asked at admission only, never on an open loan, a cancellation or a payout.

Auction parties have one rule, used by every step and preview, and so do slots. The two rules can be read before a transaction is sent.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: w9-one-admission-rule-per-step.md sha256=eceff06ec84f3cafe5011f5c8c604596641d981c33d51004b476d58069227453 -->

## Loans — a part repayment reads no price

A part repayment lowers a loan's debt and leaves its collateral where it is, so its outcome depends on no price. The step reads none: it is open whenever the loan itself accepts a part repayment, from the wallet and from the vault, as a full repayment is. The preview reports the same rule.

A part repayment made by selling collateral keeps its own health check, because it changes the collateral too.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: w9-part-repayment-no-price.md sha256=d4e8904d77c99df7b5554360de859e413aac99b810bf93c3965ea7ec8cfc415c -->

## Releasing a queued payout: who may send it, and which co-signature counts

Anyone may still release a queued payout once its wait is over, except a wallet on the sanctions list. A payout whose destination is no longer allowed can be cleared by anyone, because nothing leaves the vault then.

When a payout needs a co-signature, the release judges it at that moment. It counts while its giver is one of the account's signers and reads clean on the sanctions list. While the list cannot be read it does not count, and the payout keeps its place and its amount. Each signer's co-signature is kept on its own, so another signer can sign at any time, and one signer leaving never affects what another gave. A flagged signer cannot co-sign.

A queued payout's public read says whether it has a co-signature that counts now. The apps and the keeper read the same field as before.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: w9-payout-release-rules.md sha256=84261ab2ee53edda8a9417f7e4faab08274cbf029acbd680b65ac4561b45b3e3 -->

## Signed offers — the taker rule asks the current holder of the matched offer

A signed offer can name one wallet that may take it, a list of wallets, or a co-signer that approves each fill. When a keeper matches such an offer with an offer stored on chain, all three ask about the current holder of the stored offer's position token. That holder is the party the match opens the loan for, and the same holder the sanctions, Terms and risk checks ask about.

A refinance request belongs to its creator for as long as it stands, so for a request the rule asks the creator.

A service that co-signs fills names the stored offer's current holder when it signs. If the token changes hands before the fill, the fill is refused and the service signs again for the new holder. A direct fill is unchanged: its taker is the caller.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: w9-signed-match-taker.md sha256=a576187c2cc27099766e313f39171ccd9a4c9b15cb202f3054655e59938b842e -->

## Standing payments and top-ups run through a grace-period order anyone posted

In a loan's grace period anyone may post a sale order for the lender's protection. A borrower's standing instructions follow the same rule as steps made by hand: a due repayment, an interest payment and a collateral top-up, funded from the borrowing's reserve, take such an order down and go ahead. The order comes down inside that loan's own step, so a step that fails or is skipped leaves it standing.

An order the borrower's side posted itself still holds the loan until it is cancelled. The two exit instructions wait while any order is live, because they sell the same collateral.

_Committed 2026-12-23 11:46 UTC (c28cf3e19)._
<!-- assembled-fragment: w9-standing-steps-and-grace-orders.md sha256=2e201c815b1fd68451d6e53d1b3e140885d3503dea70fad7009b0a07dd6e1ef3 -->

## Thread — The website FAQ says what a pause stops and what stays open

The FAQ answer on who holds your funds now describes an emergency pause the same way in every language. During a pause, new loans, claims and ordinary withdrawals wait. Repaying a loan from your own wallet and adding collateral stay open.

Searching the FAQ for "open source" now finds that answer, which says the contracts' source code is public. That part changes only the hidden search words; the shown text never says "open source".

_Committed 2026-12-23 00:36 UTC (3023aa28d)._
<!-- assembled-fragment: www-faq-pause-wording.md sha256=5f249fbcadb20d7555b8a2919198238fbda170133506acf76414bd2ba7f2cc01 -->
