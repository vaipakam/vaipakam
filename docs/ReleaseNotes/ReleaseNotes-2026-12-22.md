# Release Notes — 2026-12-22

Most of this day is one large batch, wave 9 (PR #4944), and the work around it. A loan can now be backed by a basket of two or three collateral tokens, from posting and accepting through liquidation, default and repayment by selling collateral. Baskets stay off on every network until the remaining steps on an open basket loan are built. Borrowers can also open a rate auction, name a date their loan is due by, sell ERC-20 collateral during the grace period where the loan's terms allow it, and let anyone collect a repaid loan's money into their own vault. Signed offers can be made for a list of wallets, or open to more wallets in stages. Posting, accepting, adding to a lending balance and funding a reserve are now each proven to the owner's own vault, which checks the owner's consent itself. A borrower's signature also limits the liquidation line and discount a loan may open with, and loans shorter than seven days get six hours of grace.

The services around the contracts changed too. The keeper sends its alerts as plain facts that one shared writer turns into messages, alerts an owner to every step of a protected-account change, counts a notice as sent only when it arrived, and began the work of using a second network provider. Confidence readings are taken twice an hour and sent unseen, the platform keeps its own record of sequencer outages, and an independent checker compares the public figures with the chain. The nightly backup and the restore now judge an archive by the same rules, the Telegram link shows which account it reaches, and one license map covers the repository. Merging wave 9 deployed no contracts: they reach the test networks with the next fresh deployment.

## Thread — Payment reminders go out only on settings that were read (#1033)

The agent reminds both parties of a loan before a periodic interest payment is
due. Each wallet can switch these reminders off. The agent now reads both
parties' settings before it messages either of them, and it messages only on
settings it has read.

When either party's settings can't be read, nothing is sent for that loan and
nothing is marked as sent. A later run reads the settings again, well inside
the reminder window. The run's summary counts these loans separately, so an
operator can see that reminders are waiting on the database.

The reader for databases without the reminder switch is gone. Every
deployment has that column, and the agent runs no scheduled work on an older
database. No funds move here.

_Committed 2026-12-22 21:53 UTC (89d43145b)._
<!-- assembled-fragment: 1033-agent-reminder-settings-unread.md sha256=6233ee85f8066c9726a869268411db11011812b358079a022d30e373199391e0 -->

## Thread — The backup and the restore ask the same first questions of an archive (advances #1477, #4944)

Before either looks inside an archive, the nightly backup and the restore converter now ask the same four things. Every table's columns are named exactly as the database names them, each once. Every row's key is in its column's own type. The list of migrations is a list of migration names, each once. Every table whose migration ran is there. The restore refuses an archive that fails one before it writes a file; the nightly publishes nothing, or, where one row's key is at fault, names that row for the operator to repair.

The list of keys is stated once, with each column's type, and a test compares it with the database the migrations build, so a new table cannot be archived without it.

The nightly now reads the recorded service errors and their hourly counts together, so an archive holds both as of one moment.

An archive from before backups stated their migrations is read as before: a table it predates is only warned about.

Support tickets stay out of the monthly and yearly archives by design.

_Committed 2026-12-22 21:53 UTC (d44531f55)._
<!-- assembled-fragment: 1477-one-archive-check.md sha256=29a9b8a35449d5083b2e2a90328591ed217341357b832e6ad16d0bb4d52371d3 -->

## Thread — A restore writes back any text the database holds (advances #1477, #3918)

The restore script turns an archived row into SQL. It wrote text as a quoted string only, so it refused a value that quoted SQL cannot carry. Such a value is now written as its bytes and comes back as the same text.

A row too large for one statement is imported in pieces. The script split only values that were each over the limit, so a row made too large by two or more values together was refused. It now moves the longest values out of the first statement until that statement fits, and appends each in pieces.

The nightly backup asks the same rules whether an archive restores, so it reports these rows as restorable too.

> Caveat: checked by a full round trip on a local D1 database (backup, conversion, import, comparison), not on the live one.

_Committed 2026-12-22 21:53 UTC (d44531f55)._
<!-- assembled-fragment: 1477-restore-any-text.md sha256=74dcb668c63d97186082e755b4070bd940a38e39dab3e2f73c6ff8796f7aa8e3 -->

## Several services now read an order or a loan at one moment, and say so when they can't tell

**Handing grace-period sale orders to the order relay (#3334).** The service that passes these orders to the outside order book read an order's identifier and its contents in two separate calls. If the order was replaced in between, it could have passed on one order's identifier with the other's contents. Both are now read at the same block. The same change covers the platform's own buyback orders.

The waits between retries now match what was documented: 5 minutes after the first try, then 10, 20 and 40, then every hour. Before, the first retry waited 10 minutes. A try that the shared request budget refused never reached the relay, so it no longer counts and no longer lengthens the wait.

**Collateral of basket loans and offers (#4537).** A passing fault at the network provider could be taken as the chain saying "no collateral here", which removed a basket's correct collateral from the records. Now only the contract's own answer that it doesn't have this read counts, and even that never removes collateral already recorded. After a passing fault the record is read again. One loan or offer that keeps failing no longer holds up the others.

In the app, the card for collateral still waiting for a lender reads everything at one block. If the part held for the borrower can't be read, the card says the amounts couldn't be read, instead of showing too much.

**Private orders on the offer book (#4810).** After the chain replaces recent blocks, the book checks again whether an order was filled or cancelled. During that time the order's status said it was listed and open. It now says the book is checking, and the maker can still take the order off. An order withdrawn while its status was being read now always shows as withdrawn.

**Liquidation figures.** A basket loan closed by handing over its collateral, with nothing sold, no longer counts as a liquidation sale.

No funds move differently.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3334-4537-4810-reads-from-one-moment.md sha256=c88949fb38efe7e3e9e74c4635367c2ccf29cecd81bdf7ddd076135c5fb3d639 -->

## Cash-out — sell ERC-20 collateral during the grace period (PR #4944)

A loan whose terms allow a sale before default (the lender's existing
"sale before default" term, until now offered only for NFT collateral) can
now have its ERC-20 collateral sold through the limit-order route while the
loan is still open. The borrower position's holder may post their own sale:
an amount of the collateral, a starting price that falls to a lowest price by
an end time before the grace period ends, and optionally one named buyer.
Once the due date has passed, anyone may post a sale ending the second
before the grace period ends, unless the holder has turned the automatic sale
off for the loan. Its size and price follow what a default of the loan would
do at that moment. Where the default would sell the collateral, the sale
offers only the amount a forced sale would sell to repay the loan and the
rest stays the borrower's collateral. Where the default would hand the whole
collateral to the lender, the sale offers all of it, starting at its value
from the price feeds (the higher of the value now and at the last hourly
check) and falling to the floor, the amount that repays the loan plus the
listing buffer, by the end; with no price at all it asks the floor. Where
the default would be refused, or a price is distrusted, nobody but the holder
may post a sale. Posting a priced sale needs prices that have been steady
over the last two hours. While the price feeds vouch for a price, the sale
never accepts less than the collateral's value less the forced-sale
allowance of its tier. A whole-collateral sale stops filling if the loan's
default would come to sell instead. The posting states which default it read
and how the amount was set. A sale anyone posted is neither posted nor filled while
the network is recovering from a sequencer outage, since that time is the
borrower's. It is a forced close, so the borrower locking their account does
not stop it; the holder's own sale still waits for the lock to lift.

A fill pays the platform, which settles the loan as repaid in the same
transaction, exactly as the repay-with-collateral route does; the price
asked never falls below the floor. The holder's own sale reads no price
feed: its price is the holder's, never below the floor. If nothing has sold when the grace period
ends, the order stops filling and the default goes ahead as before, taking
the order down. A repayment in full or in part, a periodic interest payment
or added collateral takes down a sale anyone posted at once; the holder's own
order still refuses them until the holder cancels it, as any live order
does. The holder can cancel either order at any time; nothing moves, since
the collateral never left their vault.

Every fill on the limit-order route, the repay-with-collateral route
included, now re-checks at the fill that the order pays the platform and
sells from the loan's own vault, and screens the buyer against the list in
force at that moment, refusing the fill when the list cannot be read. A named
buyer who becomes unfillable after posting is reported to the holder by the
sale read.

The sale ships behind an admin switch that is off by default. The sale's price and route reads sit in a separate read facet. The shared
order registration of the repay-with-collateral route moved into one library
both routes use, with no change to that route's rules. The app copy for the
term is: "The collateral may not sell. If it has not sold when the grace
period ends, the loan can be closed out as a default." At a default,
collateral with a usable price is sold only as far as the debt and charges
need, and the rest stays with the borrower; collateral that had no deep enough
market when the loan opened, or is worth well below the debt, goes to the
lender whole; and when no usable price can be read, or no exchange can sell
it, the collateral stays in the borrower's vault for the lender's claim, which
can cover all of it. The keeper pass that posts the
sale anyone may post, the indexer's handling of the two new events and the app
screens follow in their own changes.

Advances #3334

> Caveat: the keeper does not post this sale yet; until its pass ships, anyone may post it by hand.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3334-grace-period-sale.md sha256=80d465d78bf2763f31134ca1cd41b9aca38db3324b57ab2df7058c1ae78797f3 -->

## Indexer, agent and app — the grace-period sale of ERC-20 collateral (PR #4615)

The indexer now records every grace-period sale order the Diamond posts
(`GraceSaleOrderPosted`) and how each one ended: cancelled by the holder,
taken down by a repayment or a cure, filled, cancelled at expiry,
force-cancelled at default, or stopped with its loan. The loan route serves
the loan's live order together with the agent's record of handing it to the
order relay. A new shared table holds that record per order hash.

The agent is the one sender of a grace order to the 1inch order relay. It
rebuilds the order from the chain by its hash, so an order posted by anyone,
however it was posted, reaches the relay the same way. The keeper's
hand-off right after it posts is the fast path (`/keeper/intent/posted`); a
retry pass over every open order is the guaranteed one, and it backs off and
stops when the order ends. The record says sent, acknowledged, failed (with
the reason) or ended, and is never moved back from acknowledged. An order the
agent's node does not show live yet is not sent and stays retryable; only
the indexer's end record or the order's own end time ends it. The pass
runs in a minute of its own, apart from the agent's other passes, and
ships disarmed behind `GRACE_SALE_RELAY_ENABLED`; networks the relay does not
serve (the testnets) record "network not served" without calling it. A
public read (`/intent/grace/relay-posture`) states whether the retry pass is
armed, whether the agent holds a relay key and which networks it serves.

The loan page gains a card for the sale. Anyone viewing an active ERC-20
loan sees the open order, who posted it, the collateral offered, its price
now, its end and any named buyer, and whether buyers are shown it: "yes"
only when the relay acknowledged it, "unknown" when there is no record or
the record failed to refresh. When buyers are not shown it, the card says
what stops the sending (the network is not served, no relay key, the
automatic sending is off) or that this could not be read. An order past its
end, or one whose borrower position moved after it was posted, reads as
unfillable, not as live. An order by anyone that cannot fill for now (a
default would now sell a whole lot, or the network is in its recovery time
after a sequencer outage) reads as posted but not fillable now. So does the
holder's own order while their positions are locked, which stops every sale
of the collateral that the holder chose; it can still be cancelled. When a
check could not be read the card says so. The
borrower position's holder can cancel the open order, their own or one
posted by anyone, opt the loan out of
(or back into) the order anyone may post, and post their own order. Inside
the grace period anyone can post the order anyone may post, with the route,
the collateral and the start and end prices the network reads now. The card
states that the collateral may not sell, that the loan can then be closed out
as a default when the grace period ends, and what happens to the collateral
in that default. Cancelling one's own order is
allowed without current Terms, since that order holds back a repayment.

Advances #3334.

> Caveat: no inbox notification yet for an order someone else posts on your loan; the relay pass stays dark until an owner arms it; the app does not call the agent itself after a post (the retry pass picks the order up within minutes once armed).

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3334-grace-sale-indexer-agent-app.md sha256=47408312967a1ef75f3964991a241c55e7a098511b669ad7f0739920717f4b7a -->

## Keeper: posting the grace-period sale of ERC-20 collateral (#3334) (PR #4944)

Advances #3334.

The keeper has a new pass, `graceSale`, that posts a loan's grace-period sale
order when no one else has. While an ERC-20 loan on ERC-20 collateral is in its
grace period and its terms allow a sale before default, anyone may post an
order, signed by the borrower's own vault, that offers the collateral for the
lending asset until one second before the grace end. Without a poster the grace
period passes with no market attempt. Every minute the pass reads a window of
open loans, finds those in grace with no live order and a holder who has not
opted out, and asks the contract to post. The contract sizes the lot and sets
the price from the default the loan would take now; the keeper chooses
neither, and builds only the order fields the contract requires.

After a post lands, the pass hands the order's hash to the agent, which is the
one submitter to the order book that resolvers read. The hand-off is the fast
path only. The agent's own pass over posted orders is what makes sure every
order reaches the book, because anyone may post one. A refused or unanswered
hand-off is named on the run's line and changes nothing on chain.

The pass pays only gas and moves nothing to the keeper. It is armed by
`GRACE_SALE_ENABLED` and ships unset; it stays unset until the indexer's
handler for posted orders and the agent's pass that submits them both exist.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3334-keeper-grace-sale.md sha256=35bed96bbb5d40591f9060d77654c51d2e813cba783df1523af81d439320d4b9 -->

## alpha05 — accepting is proven to your own vault (PR #4944)

When you accept an offer, take a rental or take a rental request in alpha05, your wallet now signs the acceptance to your own vault rather than to the platform's main contract. The prompt shows the vault's name ("Vaipakam Vault") and your vault's address. It no longer shows "Vaipakam AcceptOffer" and the platform contract's address.

What you sign is the same set of terms as before, taken from the offer as stored on chain. It also names what the acceptance sets aside in your vault, so the vault will hold nothing for terms you did not sign. If you have no vault yet, the prompt names the address where the acceptance will create it.

Advances #3379.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3379-alpha05-accept-proof.md sha256=7eca99fae62c96063b51c4f34fbb75016d68363e25db44a66e0addc5cdfd6e5a -->

## Thread — Adding to a basket top-up reserve signs the vault commitment in alpha05

On wave 9, a borrowing's reserve is funded only with the owner's own signature, made in the owner's own vault over exactly the token and the amount (#3379 B3 part 2c-3a). The basket loan top-up screen in alpha05 was written before that rule, so its "Add to the top-up reserve" step would have been refused. It now asks for the signature between the approval and the transaction.

The signature names the top-up token the owner chose for the basket. What is signed and what is sent come from one shared value, so the two cannot differ. The review counts the extra free signature among its prompts, and its dry run assumes the signature, so every other check runs before anything is signed. The signature moves nothing, is good once and lapses at its deadline. If the step stops after an approval, the approval is put back as before.

When a top-up step is refused or stopped, the message now speaks of the step; it used to speak of a repayment.

Advances #3379 and #4537.

The activity page in alpha05 now also has words for the record made when a loan's term is worked out from its offer's due-by date.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3379-alpha05-basket-topup-proof.md sha256=ec439be34b495d020416994d61c87d5ab97b32e44e9d7abb0c27fd42cfb378a4 -->

## alpha05 — posting signs the vault commitment (PR #4558)

Posting now asks the creator's own vault for consent, as the protocol requires since the vault commitment's second part: the post names exactly what it sets aside in the vault, and the vault checks the owner's signature before anything is put under a lien. alpha05's three posting flows (an offer or request on Lend and Borrow, an NFT listing for rent, and a rental request) now ask the wallet for one signature, in the vault's own domain, after any approval and before the post. The signature is free: it is not a transaction. Each flow's step counter counts it.

What is signed is built from the compiled offer layout, so a change to the offer's fields reaches the signature with the contract interface. What is set aside follows the protocol's one rule: a lender's largest amount or the NFT it lends, a rental request's rent for the whole term plus the buffer, or a borrower's collateral. A unit test holds the field list to the protocol's own type statement and the digest to the protocol's way of computing it.

The review before posting still runs the post as a dry run, but signs nothing: it runs with the signature assumed valid for this wallet only, so every other check the protocol makes (the open-offer limit, the value floor, the Terms) still answers in the review. The dry run just before the post carries the real signature and is the full verdict. When the vault's address cannot be read, the flow stops before asking for the signature and says so; a refused signature stops the flow and returns any approval it set, as a refused post always has.

The shared test harness posts the same way, so every scenario that posts an offer signs the commitment as a wallet does.

Advances #3379.

> Caveat: The connected app (apps/app) posts offers in several places and is not changed here; it fails closed on posting until it signs the commitment too.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3379-alpha05-vault-proof.md sha256=8a3c45c6bbb2d260660f3a43f39b2007c6944c0c356bfdcf113a79351b010c3c -->

## Thread — the app signs accepts in the acceptor's own vault (#3379 B3 part 2c-2)

Since part 2c-2 the contract no longer checks an accept signature in a domain of its own. The acceptor proves the accept to their own vault, the same way an offer post is proven: the signature is an "Accept" commitment in the vault's domain ("Vaipakam Vault", version 1, the acceptor's vault as the verifying contract). It carries the vault header (the nonce, the deadline and what the accept sets aside) and then every accept term except the acceptor, the nonce and the deadline.

The shared library gains one builder for that commitment, used by the connected app and by every test driver, so the field list exists in one place. A test reads the contract's own type string and the accept's ABI and fails if either drifts. The rule for what an accept sets aside mirrors the contract's: only a borrower taking a token lender offer sets aside its collateral.

The connected app signs both accept routes (the direct accept and the signed-offer fill) this way. A wallet with no vault yet signs against the address the accept will create it at, so there is still no separate vault step. The e2e desk driver, the live seed and refinance drives (whose write plans now expect the lender's vault domain and refuse any other) and the Anvil harness sign the same way.

The Advanced user guide's two sentences naming the old signature domain now name the vault's, in every language.

Advances #3379. The alpha05 app's accept signer is updated separately.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3379-app-accept-proof.md sha256=6750d37f56798d4f0f8312d66a9c47fa3f5b564e970d1981da0189119332c5c8 -->

## Thread — Adding to a lending balance and funding a reserve sign the vault commitment (PR #4612)

Since the vault commitments of #3379 (part 2c-3a), money is added to a lending balance, and a borrowing's reserve is funded, only with the owner's own proof: a signature made in the owner's own vault over exactly the asset and the amount, and for a lending balance also the renewal terms the balance will stand under. The two apps now ask for it wherever they make those steps.

In alpha05, setting up Auto-lend with money and adding money to a running Auto-lend both show a new part of the form, "Lending repaid money again". The owner types the most that may be kept lending by putting repaid money back; the app never fills it in, not even from the terms signed last time, and the step cannot be reviewed until it is typed. Typing 0 states that no renewal is wanted, but for now the vault only records that limit, and the Auto-lend's own setting for lending returned money again (called Reinvest in alpha06) decides whether that happens. Above 0, the owner also says whether interest may be put back too and the last day it may happen. The review lists these terms as binding rows and says that they replace the terms signed before for that asset's balance. A change that adds no money signs nothing and asks for none of this.

In the connected app, funding the payment reserve from the auto-extension card asks for the reserve signature between the approval and the transaction.

The wallet shows one extra free signature on each of these steps, which the review counts among its prompts. The review's dry run assumes the signature, so every other check runs before anything is signed. The signature moves nothing, is good once, and lapses with the transaction's deadline.

The test scenarios now sign the same commitments through one shared harness step, and the live auto-extension driver expects the reserve signature in the borrower's vault and a transaction carrying exactly that signature.

Advances #3379. Lands with the contract change in the same wave branch.

> Caveat: the vault records the renewal terms but does not yet enforce them; keeper renewals stay platform-written until the next step of #3379. The relend choice on an Auto-lend slot is separate from the renewal limit, so once the vault enforces the limit, a limit of 0 stops renewals even with relend on.
> Caveat: these steps use the signature route only; the one-signature Permit2 route that offer posting has is not wired for them yet.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3379-app-balance-reserve-proof.md sha256=e4b1f7c0f9941e5aa51d512e212aaf39db2a00426616661c13b8895e003ef89e -->

## Thread — Offer posting in the app signs the vault commitment (PR #4559)

Since the vault commitments of #3379 (part 2c), a new offer is posted only with the creator's own proof: a signature, made in the creator's own vault, over exactly the offer and over what the offer sets aside in that vault. The connected app now asks for it on every route that posts an offer: the offer form, the Rate Desk ticket, the refinance request (alone and in a batch) and the NFT listing. The wallet shows one extra free signature, named "Sign the offer you just read", between the approval and the post.

A first-time creator has no vault yet, but its address is already fixed: the platform creates every vault at an address worked out from the owner's wallet. So the app signs against that address, and the post itself creates the vault in the same transaction, before the vault checks the signature. There is no separate vault-creation step.

When the wallet has a standing Permit2 approval, the post still takes one transaction: the Permit2 signature now names the creator's vault as the receiver and carries the commitment as its witness, so the same signature is the proof. The separate posting entry that took a Permit2 signature is gone from the contracts, and the app no longer calls it.

A refinance request sets nothing new aside, because it carries the loan's own collateral over. Its commitment says so (an amount of zero), which is what the vault checks. A batch refinance asks for one signature per loan before each transaction. If a signature is declined after an earlier transaction of a large batch went out, the loans not yet sent are listed as left out with the reason, and the requests already posted still get their payoff permits.

The dry runs that check an offer before it is posted still reach the book and Terms checks: for the check only, they place a stand-in at the creator's address that accepts the placeholder proof and the new position token, so neither stops the check early. Nothing is signed or sent by a dry run.

The live test drives for the refinance and the illiquid-collateral seed now expect the commitment signature in the borrower's vault (the existing one, or the address the post creates it at) and a post carrying exactly that signature.

Advances #3379. Lands in the same wave as the contract change (#4557); the alpha05 side is its own change (#4558).

> Caveat: no browser test drives a batch refinance's per-loan signatures. A Safe whose other owners must still approve the signature cannot post yet (#4561).

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3379-app-vault-proof.md sha256=8156f223efcbe8eaa3b32559bb43841e0fb2376dfc50fce7c58e62299bc8ba8d -->

## Launch list — a main network waits for the owner's renewal terms

When a lender sets money aside to lend, they sign how far repaid money may be put back to lend again: a limit, whether interest may be put back too, and an end date. The launch list now has a row for whether the vault itself applies those terms. The launch check reads a rule number from the vault's own code. Vault code that states no such rule only records the terms, so the row reads off.

A main network needs the row on, so the launch check refuses mainnet until the vault applies the terms. Test networks expect it off for now and are not held up.

The reading of the vault code is one shared step for this row and the signed-collateral row.

Advances #3379.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3379-launch-row-signed-renewals.md sha256=32352aa4b03c3bd5cfa9e6ddbbf7dbd802bfecb8ce4f86bcd354cfcdb3f0a163 -->

## Secured vault: accepting an offer is proven to the acceptor's own vault (Stage B3 part 2c)

Accepting an offer now presents the acceptor's commitment to its own vault. The acceptor already signed every term of the loan it accepts, so that wallets show the real terms. That one signature is now made in the vault's own signing domain, as a commitment of a new kind, an acceptance, and the acceptor's vault checks it. The Diamond still checks that the signed terms equal the offer's, field by field, and still keeps the acceptor's replay number, so voiding an acceptance signature works as before. The acceptor signs once, as before. A wallet that sends several calls as one may authorize the acceptance in its vault in the same transaction instead of signing. A contract wallet that approves what it signs in its own records may also accept with an empty signature: with nothing authorized in the transaction, the vault asks the wallet whether it approves the acceptance, and refuses if it does not.

A borrower who accepts a lender's offer names, in that commitment, the collateral it pledges. The loan has no number yet when the acceptance is checked, so the vault holds that commitment for the rest of the transaction. The loan's collateral lien then opens under it, as exactly the collateral it names, and only from the vault's free balance. Any other collateral opening while the vault holds one is refused, and so is a second acceptance while the first is still waiting. A lender who accepts a borrower's offer, and anyone who accepts a rental, sets nothing aside in this way.

This applies to every route that takes the acceptor's signed terms: the direct accept, signed offers and collection offers. Matches and Auto-lend fills, where the borrower committed when it posted and the lender committed through its lending mandate, follow in the next slice, together with the mandate, the reserves, the due-date plan and the refinance request.

This is a fresh-deploy change, carried with B3. Advances #3379.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3379-vault-accept-commitment.md sha256=3043db2c015d8bb20823583e87a9e7dd89f01aad785d1ab0478591d5c7a35860 -->

## Secured vault — lending balance and reserves under the owner's commitment (PR #4944)

Adding to a lending balance and funding a borrowing's reserve now work like posting an offer: the owner signs a commitment (or authorizes it from their wallet in the same transaction, or signs the transfer permit that carries it), and the vault itself widens the matching set-aside row only under that commitment. Before this change the platform wrote those rows on its own word. Now a lending balance or reserve the owner did not sign for cannot be set aside, and the vault refuses a commitment that the platform tries to apply to a different balance or reserve than the one the owner named.

Two new commitment kinds carry these steps. A lending balance commitment names the asset and the amount, and also the owner's renewal terms: the most the balance may be lent out in total through keeper renewals, whether interest may be renewed, and the date renewals stop. A ceiling of zero states that no renewal is wanted, but for now the vault only records the terms, beside the row and in an event, and the Auto-lend's own setting for lending returned money again decides whether that happens. A reserve commitment names the borrowing or loan and which reserve it funds.

Renewals themselves (the keeper rolling a repaid loan back into the same balance) are still written by the platform in this step. The next step moves them into the vault, which will only widen a balance by an amount it measured coming back from a loan that balance funded, each return used once, and never past the owner's ceiling or after the end date. The commitment already carries those terms, so the owner's signature does not change again.

Advances #3379.

> Caveat: keeper renewals of a lending balance are still platform-written until the next step of #3379 lands; the vault records the owner's renewal terms but does not yet enforce them.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3379-vault-balance-commitment.md sha256=1f9d2ec488a172ae1996d18e7610e6fefa9e36a98b36a22ffee24ec9cd32d637 -->

## Secured vault: the owner's commitments, proven to the vault itself (Stage B3 part 2)

Each vault now has its own record of what its owner has committed to, and the proof that the owner did. A commitment is typed data that the owner's wallet shows in full: the asset, the amount and the terms. The vault accepts it once, under one of three proofs. The first is a call from the owner's wallet earlier in the same transaction, for wallets that send several calls as one. The second is the owner's signature in the vault's own signing domain; a contract wallet is asked by static call, so it cannot act during the check. The third is a Permit2 transfer in which the vault itself is the spender and the commitment is part of what the owner signed. A used or revoked commitment can never be used again, and an authorization does not outlive its transaction.

A vault still refuses an NFT sent straight to it, by its owner or by anyone else. An NFT enters through a deposit or by posting it with an offer, where every check runs and every record sees it. Accepting the owner's own send comes in a later part.

Every step that takes an asset in now also checks its kind. An asset that answers as an NFT can never be taken as an amount of tokens, and an asset stated to be an NFT must answer as that standard. This covers deposits, permits, adopting an asset that was sent to the vault directly, lending balances, offers and raises of them, baskets, and both sides of every new loan, whichever way it opens. It is never asked on a loan that is already open, so an asset that changes its answer later can't block a repayment, a claim or a withdrawal.

The rules live in a new code contract, fixed in the vault code and reached by delegatecall, with its own storage namespace, layout-guard root and size test. The vault's NFT receive hooks moved into it, to keep room in the vault code for the later parts.

Each vault now also keeps one row for each lien it backs: a lender offer's principal, what an open offer holds, a loan's collateral, the amount set aside to lend in each asset, and each reserve of a borrowing. The total the vault holds under liens moves with these rows in the same step. The vault refuses any change that names a different asset, releases more than the lien holds, or touches a lien it does not hold. So a booking error on the platform's side fails loudly instead of drifting.

A collateral lien's row also has room for the loan terms the borrower signed. From those terms the vault will work out, at any moment, the most the loan can owe: the principal still owed, plus interest at the highest rate the terms allow for the real time elapsed, plus the late-fee cap and the fees. Interest runs until the loan is closed, so this figure is never fixed in advance. The signed terms are recorded when openings present their commitments, and no check reads this figure before the receipts arrive.

Posting an offer now presents the creator's commitment. The creator commits to the offer's own terms, and to what the post sets aside in its vault. The vault checks the proof, and holds the offer's stake from that commitment in the same step. So a post whose terms differ from what the creator committed to, even by one field, is refused by the vault itself. An offer to take over a named loan's debt has its own kind of commitment, which names the loan. A commitment to an ordinary borrow request can therefore never be used to take on an existing debt, which pays the creator no principal. The signed terms also cover the two opening bounds an offer may now carry: the lowest liquidation line and the largest liquidation discount the creator accepts. The separate permit route for posting is gone. A permit is now one way of proving the commitment: the creator's vault draws the stake from the wallet itself, for exactly the token and amount committed to. The other opening routes follow in this part.

This is a fresh-deploy change, carried with B3. Advances #3379: accepting, the lending mandate, the reserves, the due-date plan and the refinance request present their commitments in the next slices of this part, as the outflow policy design describes.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3379-vault-commitments.md sha256=a8fda56bd4f1f9f1ad158127d2bcea80186742d2a541a61df725f70ea3c7d018 -->

## Secured vault: the collateral row records the loan terms the borrower signed (PR #4944)

When a borrower accepts a loan offer, they sign the terms in their own vault. Before this change the vault used that signature only to check the collateral being set aside. The loan the collateral backs (how much was lent, at what rate, for how long) was left as the platform's word, and nothing wrote those terms onto the vault's record at all. Now the vault reads the principal, the rate, the term and the full-term interest choice from the signed terms and writes them on the collateral row when it opens.

The platform then states the loan it actually opened, once, at the opening, and the vault checks that statement against what the borrower signed:
- the principal lent may be at most the signed amount (a ranged offer may lend less);
- the rate may be at most the signed rate, and the row keeps the signed rate as the highest the loan may reach;
- the term and the full-term choice must match;
- no fees may be added;
- the collateral may not be taken for a missed due date before the term ends.

Every statement also keeps the late-fee cap within the most any loan may carry on its principal, keeps the loan-to-value limit at or under 100%, and names the borrower's position token. A statement that breaks any of these is refused, so the loan does not open. The platform can no longer change the commitment a row stands under.

A collateral row opened another way (a match, a slot fill, a handover) still takes the platform's statement alone, with the same bounds, until a later step binds every opening to the owner's signed terms. The launch check carries a new row for this: a main network needs every collateral row bound, and it is refused until that later step ships.

Advances #3379.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3379-vault-signed-collateral-terms.md sha256=cc1f104a840adf6914ccbdb83cf829e859633128b10a6a94b2609bde32b8ac33 -->

## alpha05 — grace ends an outage can move (PR #4512)

Since #3410 the loan clock moves a loan's grace end past an L2 sequencer outage and its recovery hour, and alpha05 already reads every loan's due date and grace end from that clock. This change closes the places that still stated a grace period without saying so, or worked one out from the clock's dates.

The review of a loan bought by sale stated the loan's grace period as the grace end less the due date. After an outage move that difference is longer than the loan's grace period, so the review now reads the period for the loan's own term from the configuration, the same figure the clock adds to the due date.

The late-repayment lines of "What happens if" now say that a pause or a network outage can move the end of the grace period later, as the grace row on every review already did.

The grace for a missed interest period is moved by a pause but not by an outage on chain, so its review line now names only the pause instead of borrowing the loan's wording.

Advances #3525. The connected app, the shared loan clock helpers, the keeper and the indexer parts of the issue belong to their own areas.

> Caveat: by design ruling, a missed period's grace end also moves past a network outage's recovery time. The contract change that does this is built separately; until it reaches a network, that end moves only for a pause there.

_Committed 2026-12-22 22:25 UTC (0d81e0cb9)._
<!-- assembled-fragment: 3525-outage-aware-grace.md sha256=ae663075d5bba1e38681c3c6fe3cb53c452220f4980b27e4abdb312dfe43c941 -->

## Same-call loan creation, stage 2: fills no longer leave offers on the book (#3851)

A loan opened from an Auto-lend slot, or from the instant market, used to
create an ordinary offer for each fill, accept it in the same call and leave
its record behind. Each fill now builds the offer as a value and opens the
loan from that value directly. No offer record, offer id or position token
is created for the slot's side, and the loan records which kind of source
it came from on its opening record.

An offer id of zero now stands for "no stored offer" everywhere. Loan
creation, the fee step and the match core refuse to look up a stored row
under id zero, and the accept refuses an offer value whose creator is
empty. A stored offer and a built one go through the same checks.

The refusals an accept of a stored offer runs (is it open, may this caller
take it, does it match) move to the accept-terms facet, which the accept,
match, signed-offer and collection routes reach by one self-call each.
This brings the accept, match and collection facets back under the
contract size limit.

The curated facet refresh refuses a Diamond from before this stage: it
refreshes loan creation but not the accept or the fill hosts, so the
crossing is a fresh deploy or the all-facets refresh.

Advances #3851 (stage 2 of 5).

> Caveat: Slot and instant fills no longer emit offer-creation events; a reader that followed those fills through offers sees only the loan and its opening record.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 3851-same-call-stage2.md sha256=76e189c2e4944096d6b53062c06eab939ed90b0fc4c24b0a96f54b5818c9e1dd -->

## Rate auction — open, bid, improve, close and release (step 1)

A borrower can now open a rate auction: they name the amount they want, the
least amount they will take, the highest rate they will pay, the term and a
closing time, and post collateral enough for the whole amount at the highest
rate plus a safety margin. Lenders bid an amount at one of the auction's
rates (the ladder: up to 256 equal steps down from the borrower's highest
rate), may improve a bid by lowering its rate or adding money, and a bid in
the last ten minutes moves the closing time by ten minutes, never more than
one hour past the first closing time. The design is
`docs/DesignsAndPlans/RateAuctionDesign.md`.

Nothing leaves the owners' vaults while an auction runs. The collateral and
every bid rest in their owners' own vaults under two new lien kinds in the
one encumbrance ledger, so the Diamond holds nothing. Money a party has not
yet put in its vault is drawn from its wallet into the vault first, and the
event that records each hold states what came from the vault and what from
the wallet, measured as it arrived. Each release states the owner, the
token, the amount and the reason (lapse, above the clearing step, not filled, the end
time, or a cancel), and the freed amount is the owner's free balance again,
ready to withdraw. Views report each auction, its ladder totals, each bid
and what each wallet holds in auctions per token.

The smallest bid must be at least twice the amount wanted divided by the
borrowing's cap on open loans in force at the open (25% at the default cap
of 8, 12.5% at 16), so the loans of one auction always fit one borrowing.
That figure and the smallest loan the platform opens are fixed for the
auction when it opens, and the open reports the smallest loan so the review
can show any possible shortfall as an amount. Where the cap is 1 no auction
can fit, so the open refuses with its own named refusal stating the cap.

Anyone may close an auction from its closing time. The close moves no funds
and gives the same result whoever calls it: it records a lapse when the bids
total less than the least amount, otherwise the amount to fill and the
clearing step, the lowest rate at which the bids reach that amount. Bids
below the clearing step fill in full and bids above it fill nothing. On the
clearing step bids fill earliest first, in the order they joined the step (an
improved bid joins the back again): each in full while it fits, then one in
part, and the rest nothing, so at most one bid is filled in part. A share
for that one below the smallest loan is not filled and lowers the amount to
fill. That can leave the fill below the least amount by less than one
smallest loan; the auction still fills, and the close event states the
remainder. The close writes each fill against its bid and names them in its
event; a bid it filled nothing can be released at once. Releases need no pause check, so a held amount can always
come back to its owner's free balance, including while the platform is
paused or the network is closing. From the end time (the closing time plus
the settle window recorded at the open) everything not lent can be released.

The feature ships switched off. Its settings (the smallest auction, the
smallest bid share, the longest closing time, the settle window, the
collateral margin and how many auctions one wallet may have open) are
bounded, and the settle window is fixed for each auction when it opens.

Anyone may settle a closed auction until its end time; it refuses while the
network's sequencer is down or recovering. A settle call names only how many
loans to open, never which: it takes the next filled bids in the close's own
order (lowest rate first, and on each rate in the order the bids joined), so
no caller can choose an outcome. How many one call may open is a bounded
admin setting (1 to 2, default 2, because one loan costs about 5 million
gas; it rises only after the fill gas work is re-measured), readable on
chain, and a larger or zero count is refused by name with the limit and the
count sent; a caller may always settle fewer. The call returns each bid's
outcome (loan opened, skipped with its reason, or waiting with its reason),
the same as its events, and whether the settle is complete; the last call
states the loans opened and the bids skipped. Each filled bid becomes
its own loan at the one clearing rate, whatever rate the bid named: its
principal is lent from the bidder's vault to the borrower's through the
ordinary match, with no matcher share, its collateral is that loan's share of
the posted collateral, and the part of a bid that was not filled is released
in the same step. A bid that cannot open for a reason of its own (its money,
its bidder flagged, its Terms or risk standing, its own limits) is skipped
and its reason reported, the rest go on, and the skip is final: its turn is
spent and its money can be released at once. A refusal the bid shares with
the auction (the pair's price, the borrower, a paused asset, or any refusal
not known to be the bid's own) spends no turn: the settle reports the bid
waiting and stops there, and the next call tries it again once the condition
clears. At the end time whatever is still unsettled lapses and every held
amount can be released. Once
the settle is complete the borrower can release the collateral no loan took.
The first loan opens a borrowing for the borrower and the rest join it; until
the end time the borrowing keeps a place for every loan still to open (a
skipped bid gives its place back), and the auction's loans join under the cap
recorded at its open. A party is held to what it committed to, and to nothing
else: a Terms version that comes into force after it committed, or a change
to its risk level, stops no loan of the auction, while sanctions, the pause,
the closing switch, the price guard, loan-to-value, health factor, cadence
and the concentration cap are all asked at the settle as they stand then, and
its next step outside the auction asks Terms and risk afresh. Each loan
states the auction, the bid, the bidder, the amount, the collateral, the rate
and the borrowing.

The keeper passes for close, settle and release are recorded as gaps on the
same card and will ship disarmed.

At the settle, each loan's two sides are built in the call and never rest on the book. The filled part of a bid moves from the bid's hold to a hold for that one loan, the rest of the bid is released to the lender, and the loan names its source as a rate auction bid. The money never leaves the lender's vault unheld.

Advances #4132.

> Caveat: a release returns money to the owner's free vault balance, not to a protected Ready balance it may have been drawn from.
> Caveat: a filled bid the settle does not reach by the end time is released, not lent.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4132-rate-auction-open-bid-release.md sha256=a4bb9d6e9ab94ac1de2a2f60dc49be2c34cec7e815b066c3967a8df53bf522a9 -->

## Rate auction — the borrower's bound on each loan's opening stamp (PR #4951)

A loan records the collateral's liquidation line and liquidation discount
when it opens and keeps them for its life. Every way a borrower agrees to a
loan carries a bound on those two figures, and the rate auction was the one
way that did not ask for it. Its loans were therefore built with a largest
discount of zero, which loan creation reads as "no discount accepted", so an
auction on collateral with a liquidation discount could never lend: its first
bid waited until the end time, when everything was released. No funds were at
risk, but the auction could not do its job.

The borrower now states both figures when opening an auction: the lowest
liquidation line and the largest liquidation discount they accept. They are
fixed for the auction, readable on its record, stated by the event that
gives the auction's loan limits, and carried on the borrower's side of every
loan the settle opens. The view that checks an open before it is signed
takes the same two figures.

An open, a bid and an improvement are refused while the collateral's figures
are outside the bound, with both the present figures and the bound named, so
no one's money is held for an auction that could not lend at that moment. If
the figures move outside the bound later, the settle reports the bid waiting
and opens it once they are back inside. If they never are, the bids and
the collateral stay held until the auction's end time, as for any refusal all
bids share, and are then released in full.

Advances #4132.

> Caveat: no app opens an auction yet; the screen that will must show both figures before the borrower signs.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4132-rate-auction-stamp-bound.md sha256=c7cc760c189ad01eadf861ccfd46098497d14a63bd4c0c7155f456755bddb83f -->

## Thread — A bot's account is made on the machine that uses it

The auto-pause watcher and the safety relayer each need an account of their
own. Until now the owner made the account elsewhere, typed its key into the
machine and passed the address to the deploy by hand, so a slip in either step
gave the role to an address the machine does not hold.

A small script now makes the account on the machine itself. It writes the key
into that bot's settings file and shows only the address. The key is never
shown and never leaves the machine, and running it again never replaces a key.
A second command shows the address of the key already there, which is how the
address in the deploy plan is confirmed.

It starts nothing and arms nothing. If the machine is lost, the account is
replaced: a new one is made and the role is moved to it. Advances #4190 and
#4201.

_Committed 2026-12-22 23:14 UTC (b9aadd5eb)._
<!-- assembled-fragment: 4190-bot-account-on-machine.md sha256=cb55e191e40743fc4808c176f4430c99176416febae075bfca839012f69ab409 -->

## Governance — the launch checks that the Timelock's urgent route is off

A production chain now goes live only when the Timelock's urgent route is
off. The launch readiness list gains a fifteenth check, "the Timelock's
urgent route is off". It reads who holds the urgent approver role on the
Diamond's owner and is met only when no one holds it, or when every holder
appears in the owner's reviewed exception for that chain. On a testnet the
route may run, and the check reports how many accounts hold the role.

The Timelock could not answer this before, because its roles are plain
access-control roles and cannot be listed. It now keeps its own list of the
urgent approvers. Each grant, revoke and renounce updates the list, and a
new read returns it. The list holds that one role and nothing else.

The exception is a reviewed file per chain, never an environment flag. It
must say who decided and why, and it names the accounts allowed to hold the
role. The launch carries the named accounts into the on-chain launch gate,
so the gate checks the same rule again. The printed Timelock proposal names
the allowed accounts, or says that none are allowed.

Before the handover the Diamond's owner is the deploy key, not a Timelock,
so no urgent route exists and the check says so. The handover checks
decide who owns the Diamond, and a production launch refuses before the
handover anyway. An owner contract that cannot report its urgent approvers
shows as not checked, never as met, and a production launch cannot pass
that state.

Closes #4273

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4273-urgent-route-launch-check.md sha256=7ea98f757df1c720ac741d3ddc2d13f746d107e92ab84d41bd2da5a343373f4e -->

## Forced sale: the floor reads the higher of the loan's recorded tier and the tier now (#4422) (PR #4944)

A forced sale's tight slippage floor now reads the higher of two tiers: the effective tier the loan recorded for its collateral when it opened, and the effective tier of that moment, with depth read as a close-out reads it. Before, the floor read only the tier at the moment of the sale. So nothing that happens after a loan opens can widen the room its forced sale is given: a lower confidence tier, a keeper hold or thinner measured depth can no longer move a loan's floor out. A later rise in the tier can still tighten it. A sale that cannot clear at its floor takes the failed-sale rules that exist today.

The tier of that moment is the effective tier (the close-out depth tier, lowered by the asset's confidence tier and any hold), so a live reading narrows the floor only once the asset has earned that tier. A loan that opened with no tier, on an asset that later earned one, gets that tier's floor. A collateral swap re-records the tier for the new asset, and the floor reads the loan's collateral as it stands with that record. Collateral with neither tier keeps the full floor. The calm test and the cushion test are unchanged and still widen to the full floor when they fail.

The floor now takes the loan itself and reads the recorded tier from the loan, so no caller can hand it another tier. It reports the recorded tier, the tier of that moment, the tier it was read at and whether the record set it. A swap that is no loan's sale carries no record. Every forced sale and its preview read the same rule: the periodic sale, the liquidation on each route, the part liquidation and the default by time.

Statements: PRC-650 and PRC-621 (changed), with PRC-620 unchanged.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4422-forced-sale-floor-recorded-tier.md sha256=27d9addf5fc855f0ea1cd5f19d621a31278e41dc5c0b92ef08bc13ae3d08771b -->

## Deploy — six hours of grace for loans under seven days

Loans shorter than seven days now get six hours of grace after the due date instead of one hour. The owner chose this on 2026-12-13: an hour is too short for a borrower to notice and act, and automatic steps are meant to run before the due date rather than lean on grace. Longer loans keep their grace unchanged, and a one-day minimum grace was considered and not adopted.

The change is a setting, not new code. The compiled default stays one hour; the six-row grace schedule is written through the existing admin setter. Grace is read live, so once the schedule is set it applies to loans already open too. It reaches a network at the next fresh deploy.

On the test networks, the desired-state file gains the schedule as a step on every network, read back at 1, 6 and 7 days (6 hours, 6 hours, 1 day). To carry a schedule, a setting row may now take a list argument (sent as one list to the setter) and extra read-backs of the same getter at other arguments. The check on a row's words is now an allow-list (letters, digits and a few separators), since a word reaches the shell unquoted.

On a mainnet the schedule is an owner step before launch. The launch settings file records the six rows for both classes, and the daily launch check reads the schedule back (the rows and the grace at 1, 6 and 7 days) and reports a network still on the compiled one-hour default as a difference, with its own line in the check's output.

The off-chain readers (the shared loan clock, the indexer's grace window and the app's live grace label) already take the configured rows first. The website's FAQ grace row and one keeper description that names a one-hour shortest grace are updated by their own areas.

Closes #4423

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4423-grace-six-hours-under-seven-days.md sha256=323648fdc0ff4a4708f8c87337cb62d9706598bce623cdf212e99e85a5cc7150 -->

## Auto-lend — one due-window rule, scaled to the loan's term

The automatic steps around a loan's due date now share one rule, and the
rule scales with the term. The lead is the shorter of three days and half the
loan's current term. A continuation step (today the in-place extension) may
run from that lead before the due date. The reserve's repayment at the due
date may run from the borrower's own lead, cut to a third of the term-scaled
lead. Every window still closes at the grace end, so a step that could not
run before the due date can still run in grace, with the late fee.

On loans of six days or longer nothing changes: the extension opens three
days ahead and the repayment at most one day ahead, as before. On shorter
loans the windows shrink with the term, so no automatic step runs in the
first half of a loan. That replaces the old rule that an extension could not
run within a day of the loan's start, which on a two-day loan left only a few
hours and on a one-day loan none.

The rule lives in one library, and a new read on the loan clock reports it
for any active loan: when a continuation step may first run, when the
repayment may first run for the borrower's own lead, the due date, the grace
end and the lead itself. The keeper and the app read it instead of computing
the window. Pauses and a sequencer outage move it with the loan's deadlines.

The extension, its window read, the settings funding view and the standing
instruction plan all read the same library, so they cannot disagree. The
change reaches a chain by fresh deploy or the all-facets refresh; the curated
refresh scripts carry none of these facets.

Advances #4424. The keeper (#4425) and the app (#4426) move onto the new read
in their own changes.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4424-term-scaled-due-window.md sha256=c10f4f21ad1c4022be2a532fa9c4be3f3a4cab11992a641474b324b4291973e9 -->

## Keeper — notices on the term-scaled due window

The pre-grace warning now opens when the repayment steps open, a third of the
term-scaled lead before the due date, read from the loan clock's new due
window. That is one day ahead on loans of six days or longer and four hours
ahead on a one-day loan, where the old fixed 24-hour window covered the whole
loan. The due date it measures to is the contract's own, so paused time and a
sequencer outage are already in it.

A new notice tells the borrower-position holder when an automatic step they
set has not run. It goes once when the repayment steps open while an
extension or refinance is still pending, and once at the due date when
nothing has run and the loan is in its grace period. Each step's reason is
the contract's answer at the moment the notice goes: the network switch, the
lender's consent, the extension preview's refusal, the funding of the
holder's vault, an unfilled refinance request, or the payment plan's skip.
A reason that cannot be read is said to be unread. No amount is named.
Where the keeper's own pass for a step is not running on that network (the
keeper off, or the extension or payment pass not armed), the notice says the
step is not being tried there and the holder can act themselves, instead of
promising another try.

"Has not run" is read from the loan as it stands: an extension moves the due
date, which makes a new notice key, and a refinance or repayment closes the
loan. So the notice is right whoever ran the step. No offer in the book
silences it, the holder's due-date opt-out applies, and nothing is sent while
a pause is in force.

Each notice is recorded once per loan, due date, stage and holder in the
keeper's private database (migration 0023). A notice no channel took,
whatever the reason, is not recorded and is tried on the next run while it
still holds, so an owner who links a chat meanwhile gets it; one a channel took
is never sent twice for the other. The notices are read-only and ship
disarmed behind `AUTOMATION_NOTICE_ENABLED`.

Advances #4425.

> Caveat: the reasons are the contract's answers now, not a record of the last attempt's skip; between the pass's runs they can differ.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4425-automation-not-run-notices.md sha256=e01dcc85c3f7c61be48cf5769010232351574065d2046f4bfbc01becec7b1f34 -->

## Operations — an independent chain checker

Every screen, every keeper pass and the public figures read the indexer, so a
quiet indexer mistake would be repeated everywhere. A new hourly job compares
what the indexer serves with what the chain itself says, through its own node
from a second provider, and imports nothing from the indexer's code, so the
indexer's builder is not the one checking it.

At one pinned block per chain (the indexer's own last block, or the latest
block when the index is more than 30 minutes old, which is reported too) it
compares the open loans and offers, each open loan's status, principal and the
two position-token holders, the Auto-lend capital against the lend book, and a
random sample of activity rows against their receipts. It also counts steps
that are overdue (loans past grace, periodic payments past grace, missing
hourly price checkpoints), only on chains whose reviewed settings arm the
keeper pass that should have acted.

A difference is raised only when seen two runs running, and so is a chain that
could not be checked two runs running. A part the chain cannot answer is said
to be unchecked, never read as agreement. Problems open the same self-closing
alert issue as the indexer ingest probe and post to the ops chat; every run's
per-chain status and a one-line summary are published on the branch
`chain-checker-status`.

Before it can check a chain, the repository needs the checker's own node URLs
as the secret `CHAIN_CHECKER_RPC_URLS`. Against the current testnet Diamond,
which runs older code, the loan and Auto-lend parts report that they cannot be
read; they become comparable after the fresh deploy.

Advances #4430.

> Caveat: overdue steps are counted from the reviewed desired settings, not from the keeper machine's live flags, which the checker cannot read.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4430-independent-chain-checker.md sha256=164d585f07be00fdd70b5fbdedb7e5e169145ea2bd92b3da828e989f57d23b03 -->

## alpha05 first screen loads half as much (#4443 part 3) (PR #4944)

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

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4443-alpha05-first-load-part3.md sha256=5f8cc89e16751e2069e932a5b0e297c6333cccc15fbff48e88b7b1d12c278a46 -->

## Governance — one license map: BUSL-1.1 changing to GPL-3.0-or-later, integration surface under Apache-2.0

The repository now has one map of which license covers each path, `licensing.json`, with `LICENSING.md` generated from it and `licensing/check-licenses.mjs` holding the tree to it in CI, in the pre-deploy check (step 1g4) and on every release ref. A header, a package license field or a license file that disagrees with the map is a red check.

Most of the repository stays under the Business Source License 1.1, with its parameters fixed. The Licensor is the person who owns the code, named in the copyright line of every license and notice file. The Additional Use Grant is written out: production use is allowed except running a competing lending, borrowing or rental deployment, or helping move users or funds to another platform; further grants are listed at a published address, which the website redirects to the list in the repository, a list CI only lets grow and whose redirect CI checks. The Change Date is a concrete date, each released version's release day plus four years, and the release gate refuses a version tag whose date does not match. On that date the version changes to GPL-3.0-or-later, with an additional term that keeps the original author's credit visible, in place of MIT.

The integration surface moves to Apache-2.0: the ABIs and typed loaders, the platform's own Solidity interfaces, the messenger port, the embedded lending kit and the public data feed's format. Each of those folders carries its own license and notice files. An Apache-2.0 Solidity file may import only files under the same license, outside copies or dependencies, so the surface can be taken under Apache-2.0 alone; the two interfaces that are internal plumbing built on BUSL types stay under the BUSL as listed exceptions. Copies of outside code keep their upstream license and are listed in the map with their origin. Three interface files that carry types copied from Seaport 1.6 are among them: they now state its MIT license in place of ours. Every MIT copy also keeps its upstream copyright and permission notice, under `licensing/third-party/`, which the checker requires.

About sixty of our own files that carried a stray MIT header now carry the license the map gives them, and every package declares its license. `licensing/apply-headers.mjs` made those changes and is the tool for the next one. The apps show the copyright line from one shared constant, which the checker holds to the same holder as the map. ADR-0012 records the decision and supersedes the protocol half of ADR-0009; the public keeper bot stays MIT, with its copyright line and a notice file updated in its own repository.

The owner approved the wording of the credit term and the credit line. The grants address goes live with the next website deploy. The website FAQ no longer calls the contracts open source, which the BUSL is not; it says their source code is public, in every language. A later change switches the Licensor and the copyright holder when ownership of the code moves to a company.

Closes #4447

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4447-licensing.md sha256=1b2f50cd238f65afaa781caf5931109418c865188cde89d69df30134ded247ce -->

## Confidence tier: the hour's verdict comes from the keeper's readings only (#4451) (PR #4944)

A liquidity reading now gives two figures. The capped figure credits each stretch of a pool with the lower of its depth now and its average depth over the reading window; it is the only figure that can clear a step. The live figure credits each stretch with its depth as it stands; it is the only figure that can fail a step. Liquidity added for one transaction cannot raise the capped figure past the average, and liquidity pulled for a few blocks cannot lower the live figure when the pool stands deep.

Only the keeper's readings decide an hour. An hour fails a step when two keeper readings, at least five minutes apart in different blocks, are both below it at live depth. An hour clears a step when two keeper readings, the same gap apart, both clear it at capped depth and no keeper reading in that hour is below it at live depth. Anything else says nothing on that step. Readings by anyone else are still taken and published, and change nothing: they clear nothing, fail nothing and keep nothing from lapsing.

A size a reading cannot decide within its fixed limits says nothing on that step when the keeper reads it; anyone else's reading in that case is refused, with nothing written. The ceiling bound (a size the unread range could not carry at average depth fails) applies to the capped figure only.

When the keeper's reading is refused because a material pool is off the admission band, the refusal is recorded instead of reverting: the hour is marked refused unless a keeper reading is recorded in it. A refused keeper reading counts against loss through silence, and does nothing else.

A held step now lapses when no ended hour has cleared it within the confidence age, counted from the end of the last hour that cleared it. The platform records that hour for each step, and a clearing hour clears every step up to its level. Keeper hours that give no verdict, refused hours and anyone else's readings no longer keep a step from lapsing. While a held step is lapsed, a lower step that hours still clear keeps reading. The confidence age is now six hours by default, never below six hours and never above the first steps' time at depth. A lapse is still not a loss: three clearing hours in a row, with no other hour among them, restore the step, but only while it has been lapsed no longer than the first steps' time at depth. Past that, with the keeper still reading, the step goes back to waiting and is earned again by its own time at depth; the lower steps and the proven tier stand, and an event says so. Steps are lost only by failing hours, by the keeper's silence (no reading recorded or refused) past the first steps' time at depth, or by governance. The confidence view now says when the held step lapses unless another hour clears it. A stranger's refused reading still reverts and marks nothing.

A reading's walk through a pool is now bounded once per pool, counted in reads: every tick record and every bitmap word it reads counts one, shared by the walk to the average price and the walk toward the sale. The bound is sized for each reading from the pool's tick spacing so that the pool's whole reach fits, under one fixed ceiling. The old separate caps on ticks crossed and empty words are gone, so initialized dust can make a walk read more but can no longer stop it sooner on any pool whose reach fits the ceiling. A walk stopped at the bound before it reaches the average price no longer leaves every size undecided: a size the pool's whole range could not carry even at its average depth still reads failing in the figure that can clear a step, and only the other sizes are undecided.

A reading now also has one total bound on its reads across all pools. It reads first the pool that cleared the highest size in the asset's last recorded keeper reading, then the others by what they hold of the quote token, largest first. A pool holding less of the quote token than the least a sale must be paid fails that size without being walked. Reaching the total bound never fails a size and never refuses the reading: a size some pool read clears is cleared, a size no pool read clears is undecided, and the pools not reached are named. The total bound is the same on every network and is sized so that the worst reading stays under three quarters of the gas a transaction may carry on Ethereum. Measured on the pools of all six main networks, the worst reading at that bound costs between 8.3 and 10.8 million gas. The walk stops as soon as every tested size is cleared, so a steady reading walks the one pool that led the last one. Each pool's state is read once per reading, and every pool found still has its price band checked, so a material pool away from its average refuses the reading as before.

Pool and token answers that feed the liquidity tiers and the confidence reading are now read word by word with range checks instead of being decoded whole. A venue whose answer carries a wider field than another venue's, or a value outside its expected range, now reads as unreadable for that pool rather than stopping the whole check.

The settings may no longer put the walk across a 0.05% pool's whole reach past one pool's bound: the probe slippage and price band setters refuse such a value. The launch check gains two rows: that reach, and the operator's declaration that keeper readings are sent privately at varied times within each hour (no chain record can show how a transaction travelled, so this is declared for review, and a mainnet launch needs it).

To keep within the contract size limit, the per-pool reading now lives in its own Diamond-only part, split off the confidence tier's part; nothing about what a reading does changes. A deployment refreshes the two together with the price reader that calls it.

The confidence reading event now carries the capped figure's tier and its highest possible tier, the live figure's tier, and whether the reading counted; a new event names a refused keeper reading and the pool behind it. The hour view also says whether an hour was refused. One rule moved with this: at tier none, an undecided size now refuses a stranger's reading only when it could decide the tier, as at every other tier.

Statements: PRC-524, PRC-527, PRC-528, PRC-544, PRC-545, PRC-546, PRC-552, PRC-553, PRC-554, PRM-065, PRM-116.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4451-keeper-hour-verdicts.md sha256=7ecca62a7229953d646956e059a3944a2354ce4e1ad9fdf2ffa2c70d45b88175 -->

## Keeper: two confidence readings an hour, sent unseen, and an alert for hours with no verdict (#4451, #4450) (PR #4944)

An hour now fails or clears a confidence step only from two keeper readings at least five minutes apart, so the keeper's confidence pass takes two readings of each asset it covers every hour instead of one. Both times are drawn at random when the pass first sees the hour, the first in the first 38 minutes and the second at least seven minutes later and never past minute 49. The second goes only once the first has landed on chain and six minutes have passed since it, so a first reading that lands late does not leave the two too close to pair. A sent reading that has not landed holds the next one back for up to seven minutes (the private nonce window), after which it counts as lost and is sent again.

A reading's time must not be foretold, so on a network whose pending transactions anyone can see, a reading goes only by the chain's private route, with no public fallback: no public copy when every private endpoint fails, and no public copy of an accepted reading that stays unmined. Every other keeper send on that chain keeps the chain's own route and fallback. Base, Arbitrum and OP Mainnet, with their Sepolia networks, have no public pending transactions and send as before; every other network, including any network not yet listed, counts as public. Where such a network has no private route, the reading is not sent: each run says so in the log, and the ops chat is told (repeated every six hours while it lasts). Steps are not earned while readings stop, and a held step lapses once no hour has cleared it for the confidence age, so this is a setting an operator must act on. Testnets follow the same rule with one exception (owner decision, PRC-528): BNB Chain testnet, where no provider offers a private route, sends its readings in the open, and the keeper says so in its route line at start-up and in each send's log. That exception is a fixed list in the keeper's code, never a setting, and holds no main network; Ethereum Sepolia stays strict and takes no readings without a private route.

Behind a new switch, `CONFIDENCE_NO_VERDICT_ALERT_ENABLED` (shipped off), the pass tells the ops chat when the keeper's readings gave no verdict on an asset's held step for as many ended hours in a row as a loss needs (the loss hours setting, three by default): every reading refused, no reading landed, or the readings did not settle the step (a deciding size undecided, or readings not paired). The message names each hour and its reason, repeats once a day while the run lasts, and a single message says when it has ended. It reads the hour view the chain now publishes (the step an hour fails down to, and whether it was refused) and sends no transaction. Such hours do not keep the step from lapsing, so the message also says when the step lapses unless an hour clears it, from the confidence view, or that it already has.

The app also gains the message for the new reading refusal (a size left undecided refuses anyone else's reading) in every translated language.

Advances #4451 and #4450.

> Caveat: the list of networks without public pending transactions is kept in the keeper's code; a network added later counts as public until it is listed with its reason.
> Caveat: the keeper reads the chain's hour view rather than the reading events, so the events' new fields need no keeper change.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4451-keeper-two-readings-private.md sha256=0852bde8ae75d3e2adaa153af1db1d6ac789d13ba49a28906e47cbb8a22aefdb -->

## Rate reference — the platform keeps its own record of sequencer outages

A late fee leaves out every sequencer outage after the due date. The outage clock read that history only from the sequencer uptime feed, which holds a limited number of recent rounds and only for its current phase. A feed upgrade, a change of the feed the price guard reads, or a busy run of outages could leave part of the history unread, and that unread time then counted as outage.

Now the platform keeps its own outage record, a small contract deployed beside the price guard. Anyone may bring it up to date: it reads the guard's current sequencer feed back to the point it last recorded and appends the outage windows it finds, each with the outage time recorded before it, so a read for any span is two searches. The windows are facts about the sequencer, not about one feed, so they survive a feed upgrade and a feed change. Where one update cannot read back far enough (a round that cannot be read, the first round of a new phase, or more rounds than one update reads), the gap counts as outage for at most the unreadable-state cap in force when it is written, seven days by default, and the record names that gap in an event.

The outage clock now reads the record up to the time it was last brought up to date, joins the unreadable-feed episode's window to it without counting any time twice, and reads the feed's own rounds only for the time after. A span that starts before the record began, and a network with no record, read the feed alone as before, with the seven-day cap on unread time.

The record is bound once, by its deployer, to the guard whose reader's clock pins it. The keeper's sequencer record pass will bring it up to date when the feed has a newer round, shipped disarmed; until then the step is listed as owed.

A missed interest period's grace end now moves the same way as a loan's grace end: when it falls inside the latest sequencer outage or its recovery window, it moves to the window's end. Nobody can settle a period against a borrower who could not pay during the outage. The settlement preview and the check that sends a refinance request to settle first both read the moved date.

Advances #4455

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4455-sequencer-outage-record.md sha256=84c3e99239c6d5c0870af1aa1c3946ea4ea3f2072763a650294359e88c4731d2 -->

## Close-outs — a live depth read no longer refuses or reroutes a loan liquid at opening

A health-factor liquidation (full, partial or split) of a loan whose collateral was liquid when the loan opened is no longer refused because a live read of the collateral's market depth finds it thin. The sale is tried and held to its least output. When no route can make the sale, the existing failed-sale rules take over and share the collateral by its worth.

The time-based default of a loan priced and liquid at opening now always takes the sale route. It moves the whole collateral in kind only when the loan's value has collapsed (its loan-to-value is above the volatility threshold), which reads price, not depth. Before, a live depth read that found the collateral illiquid sent such a loan to the whole-collateral transfer, or refused the default.

Depth can move between a loan's opening and its close-out, so it must never decide who is paid what. This brings the code to the stated rules (PRC-514, PRC-525, PRC-534, PRC-622). What stays: a distrusted price still refuses a close-out until the feeds agree, a pair with no usable price still takes the unpriced fallback, and a loan that was illiquid at opening is decided from that recorded standing too: no health-factor liquidation (full, partial or split) can be run on it even if its collateral later passes the depth test, and its default keeps the route it was opened under.

Adding collateral to a loan whose collateral was liquid at opening now reads only its price, so a thin market at that moment no longer refuses a top-up or a cure (PRC-533, PRC-541, PRC-636). Collateral that was illiquid at opening still needs the live check before it can be added.

The liquidation discount stamped at opening still reads the close-out tier. Changing that waits for the owner.

Advances #4474

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4474-close-out-depth-never-refuses.md sha256=357685433dcc2221e149b3a868770a1b8b0ba2db5b50e3665f63f1a978c143a9 -->

## Indexer, agent and app fixes — forced close-out card follows the default's route rule (#4474)

The lender's forced close-out card predicted its outcome from a live liquidity probe of the collateral, so a loan that was liquid when it opened could show "in kind" or "refused" while the contract would in fact sell. After #4474 the default decides from what the loan recorded at opening and from the price status of both assets, and the card now asks the same facts.

For a loan liquid at opening the card reads the price status of the collateral and the lending asset and both tokens' decimals. A price that is unavailable (or a token whose decimals cannot be used) means the default moves the whole collateral into the fallback without a sale, and the card says so with its own receipt and offers the button without a route. A price the sources disagree on is asked again as a close-out's, from the price guard the platform reads, because a close-out may use the primary price once an announced silence of the cross-check source has run its wait. Only when that is refused too does the card say the default cannot run now; an answer it could not get keeps the card at "still checking". Otherwise the card shows a sale, or the in-kind transfer when the loan's value has collapsed past the threshold. A loan illiquid at opening keeps the consent rule. A fact the card could not read keeps it at "still checking".

The new copy is in every locale. alpha05 needed no change: its in-kind notice already reads the liquidity the loan recorded at opening.

Advances #4474.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4474-forced-close-route.md sha256=1c488ca0e83e8ff0dd5435d977db83c68c299a8a471a993d65f88259a35888b3 -->

## alpha05 — the borrower signs the liquidation line and discount they were shown (PR #4490)

A loan on priced collateral fixes two figures at opening: its liquidation
line and the discount a liquidator may buy the collateral at. The contracts
now let the borrower set a bound on both, and refuse an opening outside it.
Until now alpha05 signed the bound that accepts anything.

Each borrower review in alpha05 now reads those two figures as the protocol
would record them now, states them in plain words as binding rows, and signs
exactly them as the bound. That covers taking a lender's offer, posting a
borrow request, Borrow now, and a borrower's signed order on the rate desk.
A closed discounted sale is signed as "no discount", so the loan opens only
if it is still closed. If either figure moves before signing, the review
names it as a change.

All four routes read the figures and both assets' classes by one rule. The
classes come from the same liquidity check that loan creation records, which
reads the pool's depth now, not the slower check a close-out uses. If either
class changes, the review also names it as a change, because the wording of
the rows depends on it.

Collateral with no market price records neither figure, and the review says
the line does not apply. This holds on Borrow now too, which signs no
bound for such collateral. When the borrowed asset has no market price, the
figures are still recorded and signed, but the review says the loan is never
liquidated on them: it settles in kind at default. When the borrowed asset's
price is not trusted now, the review says liquidation waits on a trusted
price. The discount row also says the discounted sale runs only while the
network's setting for it is on. That setting can change while the loan is
open, and the app cannot read it yet. For a posted request or a signed
order, which a lender fills later, the review shows the figures and the bound
but says that whether they can be used is settled by both assets' prices at
the fill, since the loan takes its classes then. A lender's offer or acceptance, a rental and an NFT
request sign no bound, since no borrower's figures are in question there.

The bound is the exact figure shown, with no tolerance. If the figures get
worse between the review and the transaction, the step fails rather than
open on terms the borrower did not see. A posted request or a signed order
keeps the figures it was made with.

Advances #4475.

> Caveat: a long-lived request or signed order stops filling if its collateral's figures worsen after posting; the borrower posts again to accept the new ones.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4475-alpha05-stamp-bound.md sha256=63ffadbfa0c5b00980d7c88ee2318d0f46263710f6141fdb31c7471a8cbefdf9 -->

## Indexer, agent and app — the app signs and posts the borrower's bound on the opening stamp (PR #4944)

A loan on liquid collateral records its liquidation line and liquidation
discount when it opens and keeps them for its whole life. Since #4475 a
borrower's accept carries a bound on those two figures, but the app signed
"no bound" for now.

The accept review now shows a borrower accepting a lender's offer, on the
direct accept and on a signed-offer fill, the liquidation line and the
discount the loan would record if it opened now, read from the Diamond's
`getOpeningStamp`, with a plain note that both stay fixed for the loan's life
and that the loan does not open if either moves the other way first. The
signature binds exactly those figures as the bound: this line or higher, this
discount or lower. A closed discounted route is shown as no discount and
signed as a zero ceiling.

Before the wallet is asked to sign, the signer reads the figures again and
refuses when they have moved against the borrower since the review, when the
review did not show figures the signature would bind, or when the read
fails, so the review is shown again rather than signing a bound the loan
cannot meet or one the borrower never saw. New figures withdraw a consent
given against the old ones.

A borrower posting an offer from the app now carries the same bound: the
guided borrow form, the desk order ticket (on chain and as a signed order)
and a refinance request, on its own page and in a batch, show the figures the
new loan would record and post them as the bound, re-read just before the
post with the same refusals. A refinance request states the figures in its
notes. A lender's offer binds nothing, because the borrower who accepts it
signs their own bound. NFT collateral, collateral that reads as not liquid,
and rentals record neither figure, so they carry "no bound" (0 and 10000) as
before.

Advances #4475.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4475-app-accept-signs-stamp-bound.md sha256=684108e03239b1f10a170a8455c85795d843afe7cd09dc6ad05d757f296ee96b -->

## Auto-lend — the borrower's bound on a loan's opening stamp (PR #4944)

When a loan opens, it records the collateral's liquidation line and the
liquidation discount it will use for its whole life. Both come from the
collateral's market depth at that moment. Until now the borrower agreed to
an offer without any say over those two figures, so a loan could open on a
lower line or a larger discount than the borrower saw when they signed.

Every way a borrower agrees to a loan now carries a bound: the lowest
liquidation line and the largest discount they accept. A borrower offer
(posted or signed) stores it, a borrower accepting a lender, collection or
signed lender offer signs it in the accept terms, the instant market takes it
per call, and a collateral swap takes it on the call. Loan creation checks
the stamp against the bound in one place, where the stamp is written, and
refuses with `OpeningStampBelowBound`, naming the stamped figures and the
bound. In the instant market a source that would break the bound is skipped
and reported like any other refusing source. A handover moves no stamp, so
it carries no bound.

A loan whose discounted liquidation route is closed has no discount, and so
always meets a discount bound. "No bound" is the explicit pair of 0 and
10000; a zero discount ceiling refuses every loan with a discounted route, so
a caller that forgets to set the bound fails closed instead of opening
unprotected.

A new view, `getOpeningStamp(collateralAsset)`, reports the figures a loan
opening now would record, and the collateral-swap preview reports the
figures after the swap, so apps can fill the bound from what the borrower
was shown.

The signed types change: the accept terms, the signed offer, the signed
offer set and the Permit2 witness each gain the two fields at the end, so
signatures made before this change do not verify. That is fine at the fresh
deploy. The off-chain signers (the shared wire format, the indexer's book,
the test harness, both apps) are updated; the apps sign "no bound" for now.

The keeper's matcher reads each collateral's opening stamp once per pass
and leaves out a borrower's offer whose bound the stamp would miss now, so it
does not pay for a preview or a match that would be refused.

To make room, the cadence rule's two Diamond-only checks moved, unchanged,
from the offer preview facet to their own facet, `CadenceAdmissionFacet`.

Advances #4475.

> Caveat: the apps sign "no bound" until their own follow-up fills it from the preview and shows it in plain words; until then a borrower using the apps has the same protection as before this change.
> Caveat: an offer edit keeps the bound the offer was posted with; changing it means cancelling and posting again.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4475-opening-stamp-bound.md sha256=2ae8c3cb45f24a38214ce7e138f3bc762111796ab757977d5a1a118962f32ebe -->

## User guide: the borrower's limit on the liquidation line and discount

The Basic user guide's "Borrow: Review and Signing" section, in all ten languages, now says what the borrower's signature records about the collateral when it is priced. The signature records the liquidation line and discount shown in the review. The loan does not open if either has since moved against the borrower, meaning the line is lower or the discount is larger. A borrow request the borrower posts records the same limit.

This is copy only. The contract change that adds the limit and the app change that signs it are separate entries.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4475-www-guide-borrower-stamp-bound.md sha256=66de01db23ba94e482be267957e6b0c97b5303ae0e8ba2a6f0572790bc63e67a -->

## Token decimals read with a range check everywhere (#4497) (PR #4944)

A token or price feed whose `decimals()` answer was too large to be a decimals count made some reads stop with an error the caller could not catch: the metrics token view, the fee entitlement and activity reward valuations, and the VPFI discount quote. These reads now go through the same checked reader as the price and liquidity checks. An answer that cannot be a decimals count, a short answer and a failed call are all read the same way as a token whose decimals cannot be read: the metrics view falls back to 18, and the valuations treat the amount as not valued.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4497-decimals-word-range.md sha256=59ec2f27308a45d5d0bcce97478e25bc84a36459ec4e923ec6eba27ad78df1e9 -->

## Confidence readings — cheaper walk reads (#4510)

A confidence reading walks each pool's liquidity from its average price
toward the sale. Two parts of that walk cost more gas than they needed to,
and this change removes both. Each pool's decisions do not change.

The price at each tick the walk crosses was worked out by a long loop of
repeated multiplication. It is now taken from a fixed table of factors,
one per bit of the tick, generated by a script in the repository and
checked against the old method across the whole tick range. The two
answers are at most a few parts in 10^30 apart, and the table is the nearer
to the exact price. Every figure worked out from the tick price moves by that
much. That includes the least payment a pool must be able to make, below which
a size fails there with no walk. That figure is rounded in two steps, so it
can also move by one unit of the first step carried through the price. A pool
whose quote balance sits within that distance of the cutoff can read the other
way than before.

The reading also walked each pool once to build its path and then went over
that path eight more times, once for each of the four tested sizes in both
figures (the figure capped at the average depth and the live one). It now
walks once and decides every size in both figures as it goes. It stops as
soon as each size is either absorbed or shown to fail. A differential test
checks that the one-pass walk gives every size the same verdict and the
same impact as the old eight passes. The check for a size that can no
longer pass starts only once the price has moved far enough for any size to
fail. It then looks at the largest open size first, because within a figure
the larger sizes fail first.

A whole reading on dense synthetic pools that spends the total read bound
costs about 6.3 million gas, against about 8.5 million for the old code on
the same pools and reads. A comparison test runs the old reading code against
the new one end to end on fuzzed pools.

Because a pool's walk now ends once its sizes are decided, the reads it did
not need stay in the reading's total bound for the pools read after it.
That is intended, under the reading gas ruling: a later pool can now decide
a size that the old walk, which spent a pool's whole bound, would have left
undecided. It decides it only from its own reads, and a size no pool reaches
stays undecided as before. A two-pool test at the shared bound covers this.

The total read bound per reading stays at 320 for now. It can rise again
only on new fork gas figures taken on this code.

Closes #4510

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4510-cheaper-confidence-reads.md sha256=78b8458086c639668089e9227fe6bdd3da4bca006fc7e1147e86989eba608ac1 -->

## Auto-lend — basket loans, part A1: the record and the one collateral reader (#4537)

A loan or an offer can now carry a basket record: two or three ERC-20
collateral legs, each with its asset, its amount, the cap stamped at
opening and the lender's own cap. Nothing creates one yet; offers,
acceptance and matching come in the next part. Whether a loan or offer is
a basket is read from that record itself, so no separate field can
disagree with it.

Every read of a loan's or an offer's collateral now goes through one
library, which answers for a single collateral as before and refuses a
basket by name, naming the step that asked. So a step that has not been
taught about baskets stops instead of acting on an empty single
collateral. A new pre-deploy check reads the compiled syntax tree and
refuses any collateral read outside that library, and the existing
collateral-writer check now also refuses any touch of the leg records
outside it.

A new switch admits basket offers and loans. It ships off. Turning it on
is the administrator's (behind the timelock once handed over); turning it
off is the administrator's or the pauser's, at once. Two new reads state
how a loan's or an offer's collateral is held: single or basket, with its
legs.

Routing every read through one place cost bytes in the facets closest to
the size limit, so one offer-building step moved from the offer book
facet to the offer creation facet, under the same selector, and a few
repeated reads were folded together. Every facet stays under the limit.

Advances #4537.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-a1-foundation.md sha256=305cd02c80d61f69f058e45382f2200312a62dd0ba9405666e37d70cd3812f35 -->

## Rate reference — basket loans, part A2: what a basket is worth (#4537)

A basket loan's collateral is now valued by one rule, kept in one place
that every opening, preview and health check asks. Each asset in the
basket opens at its own limit: the lower of the limit its market depth
allows today (crowding included) and the lender's own limit for it. The
borrowing power adds each asset's value at its own limit, with one
safeguard: the thinner assets may add at most a set share beside the
deeper ones. With the share at 50%, each thinner tier may count at most as
much as all the deeper tiers above it count. The deepest tier always
counts in full, so a basket of equally deep assets is not held back, and a
small deep asset cannot be used to lift a large thin one. The share is
50% by default, can be set between 25% and 75% by the admin behind the
time lock, and its changes are on record.

A basket opens only when every asset has a trusted price now, each asset's
limit is above zero and no higher than the limit in force, each asset's
amount fits under that asset's exposure limit (one asset over its limit
refuses the whole basket; nothing is shrunk to fit), the debt fits
inside the borrowing power, and the opening health is at or above the
floor a single-asset loan meets. A preview reads exactly the same figures
and names the first reason a basket would be refused.

At opening, each asset's depth tier and its liquidation line are recorded
on the loan, and stated in an event. The borrower may name, for each
asset, the lowest line they accept; the opening refuses, naming the asset,
if the line recorded for it would be lower. A basket's health is each asset's
value times its own line, added up, against the debt; the thinner-asset
share does not apply to it, since it bounds what may be borrowed, not what
a sale can recover. Later changes to tiers or lines never move an open
loan's figures. The health check can also judge the loan as it would stand
after a change to its assets or its debt, by the same rule. It refuses,
by name, a loan that holds no basket or carries no record, and an asset
with no price is never counted as worth nothing; an asset whose amount is
zero is simply worth nothing.

The opening steps (part A3) and the basket close-out (part C) call these
reads; nothing opens a basket loan yet.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-a2-value.md sha256=1bccfc23f9667df1e6c36bd95f6e94c8ba7806a5de707517858913f888cd00fe -->

## Auto-lend — basket loans, part A3a: posting and cancelling a basket offer (#4537)

An offer can now name a basket of two or three collateral assets instead
of one, through a new entry that takes the basket beside the ordinary
offer terms. A lender's basket offer names the assets it accepts, each
with the lender's own limit above zero, and locks the principal as any
lender offer does. A borrower's basket offer names each asset with its
amount, is filled whole, and states the most it will borrow. The single
collateral fields stay empty on a basket offer, and every basket asset
must be a plain token with a trusted price that can be sold readily,
other than the asset being lent. The entry refuses everything while the
basket switch is off.

A borrower's basket offer cannot be posted yet: the step that places one
lien over every asset in the basket comes in a later part, and until then
the entry refuses by name rather than leave an asset unprotected. The
value rule that sets each asset's opening limit and the basket's health
at opening is likewise a later part, and its placeholder refuses.

Cancelling a basket offer returns what it holds the same way as for any
offer. Basket offers are listed in the offer and loan pair lists under no
collateral asset, so every basket offer of one lending asset is listed
together, and the offer's creation event names no collateral asset or
amount. A new event, emitted with the offer's creation, states its
basket: the assets, the amounts and the lender's limits.

Advances #4537.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-a3a-offers.md sha256=6f797cff31339f3ceefd31e560f03d7176dc08066583e4f92e160d461a4682d8 -->

## Auto-lend — basket loans, part A3b: accepting a lender's basket offer (#4537)

A borrower can now accept a lender's basket offer through a new accept
entry. The borrower signs one typed acceptance: every term an ordinary
acceptance carries, with its single collateral fields empty, and the
basket as a list the wallet shows asset by asset. The borrower pledges any
two or all three of the assets the lender named, each with an amount above
zero, and the lender's own limit for each asset applies. The acceptance
uses the same signing domain and the same one-time numbers as an ordinary
acceptance, so one signature can never be used as the other.

The accept then runs the ordinary accept from start to finish (screening,
the opening fee and the delivery of the loan, the position tokens, loan
creation), and only the collateral steps differ: each signed asset is
moved from the borrower's wallet into the borrower's own vault, and the
loan opens with the basket recorded as its collateral. Opening the basket
checks every asset again (the switch, a trusted price, ready sale, pause),
then asks the one basket opening rule before anything is recorded or
locked: the room left under each asset's exposure limit, the basket's
borrowing power with the weakest-asset limit, and its opening health. It
then records each asset's liquidity tier and liquidation line, locks the
assets and checks the interest schedule for each asset. The loan's
opening events state no single collateral amount for a basket; a new
event beside them states the basket: each asset, the amount pledged, the
limit that governs it and the lender's own limit.

The checks on the two parties run for a basket exactly as for a single
collateral, before its collateral opens: the acceptor's acknowledgement of
an illiquid lending asset, and, when the risk-access gate is on, each
party's risk level and pair consent, asked once for the lending asset with
each asset of the basket. A basket can never open on a pair either party
may not enter.

The borrower can protect itself per asset (#4475): with each asset it
states the lowest liquidation line it accepts, and the opening refuses,
naming the asset, if that asset's line is lower. A basket offer and a
basket acceptance leave the single-collateral bound fields at zero, and a
lender's side never carries a line bound; a borrower's basket offer
carries one per asset, and its event states them.

Every other accept route, including the ordinary accept, refuses a basket
offer by name and points to the basket accept. A basket loan cannot be
given an automatic refinance. The lock over a basket's assets is a later
part; until it lands, the opening stops there and refuses by name, so no
basket loan can open yet. A lender accepting a borrower's basket offer
comes with the lock part.

Advances #4537.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-a3b-accept.md sha256=4c25d663d86df7d1a5f404f75d9d5ea96a413321a2152757cf82ae8e855fcd4f -->

## Auto-lend — basket loans, part A3b-2: matching two basket offers (#4537)

A lender's basket offer can now be matched with a borrower's basket offer by
anyone, in one transaction, through a new match entry. The caller is the
matcher and is paid the matcher's share of the opening fee, exactly as on the
ordinary match. The same switches apply: the pause, the matcher's sanctions
screen, the matching switch and the matcher's service charge.

The borrower's basket offer is all or nothing, so a match fills it whole: its
amount, each of its legs as posted, and each leg's lowest accepted
liquidation line from its own record. Every leg must be an asset the lender's
offer names, and the lender's own cap for that asset governs the leg. A leg
the lender did not name refuses the match as an asset mismatch. The other
terms are checked by the ordinary match's own rules: both offers live and not
expired, no self-trade, the same lending asset, durations and lifecycle terms
that agree, the amount inside the lender's range and remaining capacity, the
lender's all-or-nothing rule, the rate overlap (including a rate linked to the
reference) and the terms' minimum age.

The loan opens through the ordinary accept of the borrower's offer with the
match as the fill, so the fee charge, delivery, screening, position tokens and
loan creation are the single loan's own, and the collateral is opened by the
one basket opening rule (each leg's price, exposure limit and line bound and
the basket's opening health factor). Each party's risk access is asked for the
pair of the lending asset and each leg when that gate is on.

The ordinary match refuses a basket offer, and the new entry refuses two
offers that are not both baskets, by name. A preview reports the entry's
switches, the match checks and the service charge; it does not report the
checks loan creation runs after them, and says so.

Until the collateral hold on a basket (part B) lands, no basket loan can open,
and a match that passes every check here stops at that step. The keeper's
basket pass (part D) will call this entry; until then it is recorded as owed.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-a3b2-match.md sha256=8ba343c3e830e2cb5723a0bbbc6ed95c0b7c0f395a490c93f231c9597668612d -->

## Auto-lend — basket loans, part A3c: a lender's signed basket offer (#4537)

A lender can now agree a basket offer off the book by signing it, and a
borrower can fill it in one transaction. The lender signs one typed order:
the loan's terms as in an ordinary signed offer, with the single collateral
fields empty, and the two or three assets the lender accepts listed one by
one with the lender's limit for each. It is its own signed type in the same
signing domain as other signed offers, so a single signed offer's signature
never fills a basket and a basket order's never fills a single loan.

When a borrower fills it, the order passes the same checks a signed offer
always passes (its deadline and expiry, the lender's cancelled numbers and
cancel floor, the fee limits, the allowed taker, the co-signature, whether it
was already filled or cancelled), the lender's signature is checked, and the
order is marked filled before anything moves. The offer is then made from
the lender's own vault, and the borrower's typed basket acceptance, which
names the order, runs the same basket accept as a posted basket offer: any
two or all three of the named assets, each moved from the borrower's wallet
into the borrower's own vault.

Only a lender's order, paid from the lender's vault, signed on its own and
without the full-fee option is admitted; anything else is refused by name.
The lender can cancel an order on-chain, also while the platform is paused.
The borrower states the lowest liquidation line it accepts for each asset
in its signed acceptance (#4475), and the opening holds it to that; the
lender's listed assets carry no such bound, and the order's single bound
fields stay at zero. As with a posted basket offer, the lock over the
basket's assets is a later part, so no basket loan can open yet.

Advances #4537.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-a3c-signed.md sha256=dc8088fed02af321113cd78488bd2f546a1c99e6d6d19c1a31590f7c5e31c6c8 -->

## Auto-lend — basket loans, part A3d-1: a lender's basket Auto-lend slot (#4537)

A lender can now set an Auto-lend slot that lends against a basket instead
of one collateral asset. The slot names two or three accepted assets, each
with the lender's own limit (above zero and at most 100%), and the slot's
usual terms: the most it may have lent at once, the rate floor and its
market link, the longest term, the smallest fill, the solver-only switch,
the lend-until time and the pro-rata choice. There is no loan-to-value
ceiling to set: the limits per asset replace it. A later fill may use any
two or all three of the named assets.

A basket slot is checked like a single-asset slot (the deadline, the opening
screen, the account rules, the Terms, the consent, the bounds, the lending
asset priced and the smallest fill worth at least the floor, the rate band),
and its assets like a basket offer's (the basket switch on, two or three
different assets that are not the lending asset, each unpaused, liquid and
priced now). It shares the lender's one lending balance with their other
slots and counts in the same limits: the number of active slots and of
closing days per lending asset, the balance's smallest fill, the keeper's
list of funded balances and the market ledger. On the ledger its row is the
lender's basket slots for that asset, never a pair with an empty asset, and
the asset's totals include it. Cancelling stays open while the switch is off
or the platform is paused.

Every step built for one collateral asset now refuses a basket slot by name
instead of reading it as an empty slot: setting, cancelling and the priority
choice of a single-asset slot, the slot fill and its preview, the instant
market and its consents, advances, buying and swap-in slots, the relend
setting, the calm-price switch, the integrator naming, and the roll and
re-commit of a slot's loan. The keeper's list of loans to roll leaves basket
loans out. A lender's basket offer now also refuses a limit above 100% when
it is posted, not only when it is filled.

Nothing fills a basket slot yet: the fill comes with the basket match in a
later part.

Advances #4537.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-a3d-slot.md sha256=7f13d66e2a5a1d2f8a0cd07199e87f8c6a66dec3b715a4a9b316ccbac6235796 -->

## Auto-lend — basket loans, part A3d-2: filling a borrower's basket from a basket slot (#4537)

A lender's basket Auto-lend slot can now fill a borrower's basket offer. Anyone
may send the fill, as with an ordinary slot fill; the caller is the matcher and
is paid the matcher's share of the opening fee. The same switches apply: the
pause, both parties' sanctions screens, the matching switch, the slot switch
and the pause of platform-run slots.

The slot is checked by the ordinary slot rules: it must be active, its terms
must have stood the minimum age, its owner must be able to open a loan, and a
slot that asks for keeper consent is filled only by its owner or an approved
keeper. The borrower's offer is filled whole, so its amount must be at least
the slot's smallest fill, must fit in the slot's exposure room, its term must
be within the slot's longest term and lend-until date, and its interest mode
and repayment shape must be ones the slot accepts.

Before any money moves, each of the borrower's legs that the slot accepts must
pass the calm-price check against the lending asset: no move past the calm
bound against either of the last two hourly checkpoints, both checkpoints
present and both prices readable. A refusal names the pair. A basket slot's
calm check cannot be switched off.

The fill then runs the basket match: every leg must be an asset the slot
names, the slot's own cap for that asset governs the leg, the rate is the
slot's floor or the market link, and the lent money comes from the owner's
lending balance in the step that delivers it. The loan opens through the
ordinary accept with the one basket opening rule, and the fill records the
slot as the loan's source, counts its principal against the slot and reports
it with the same slot-fill event as a pair slot, naming no single collateral
asset. A preview reports the switches, the slot's presence and the match
checks, and says which checks it does not report.

Until the collateral hold on a basket (part B) lands, no basket loan can open:
a slot fill that passes every check here stops at that step, with nothing
moved. The keeper's basket slot pass (part D) will call this entry; until then
it is recorded as owed.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-a3d2-slot-fill.md sha256=9f413444fc8ccc476cf9d7c55fe4883ed867b236271325a1601ea1ee59d838e1 -->

## Indexer, agent and app fixes — basket loan collateral top-up in both apps (advances #4537)

A borrower holding a basket loan can now set up a collateral top-up from the loan's page in both the app and alpha05. The steps are: name one of the basket's priced collateral tokens as the top-up token (the loan's borrowing opens in the same step if it has none), add some of that token to a reserve in the borrower's own vault, set a start level and a target level for the health factor, and later turn the top-up off or take the reserve back.

Each step shows the facts it depends on before anything is signed: the basket's tokens and whether each has a price the protocol reads, the borrowing, what is reserved now, the current levels, and what a top-up would move if it ran now. A step that cannot be taken says why. Adding to the reserve asks for an exact approval only, and puts it back if the step stops part-way.

What happened is read from the transaction's receipt, never assumed: the token named, the amount added and the total now reserved, the levels recorded, the top-up turned off, and the amount taken back. If the receipt does not show the expected change, the page says so.

The read of the loan's top-up state, the receipt readers and the calls each step sends now live once in the shared library, so both apps read the same facts and send the same calls. Each call names either the loan or its borrowing, never both. When a top-up run now would move nothing, both apps show the reason the protocol's own plan gives (for example, a price that could not be read), and fall back to the general sentence only when the plan names none. A top-up run on a basket loan is reported in the basket token it moved.

The reserve stays in the borrower's own vault, locked for this loan's top-up until it moves into collateral or is taken back. A top-up does not promise to stop a liquidation.

A reserve stays reachable once its loan ends. The loan page finds the reserve through the loan, and a loan that has ended, or whose borrower position moved, counts in no borrowing, so in alpha05 the basket card now says so and points to Claims. Claims in alpha05 now lists both kinds of borrowing reserve, the payment reserve and the collateral reserve (for a basket, the named top-up token), each as its own row that can be taken back whatever the state of its loans. This also covers a collateral reserve set aside for a single-asset loan. The app's own reserve list already showed both kinds.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-a4-topup-apps.md sha256=57ffa8b80f684bfa0f026e0f68a35f5818a27017cc5e744cc5c03d1a99e7a194 -->

## Basket loans: one read for what a basket accept would meet (#4537)

The app can now ask, in one read, what accepting a stored basket offer would
run into before anyone signs. Give it the offer, the party who would accept
and the legs they would sign. It answers with each leg's asset, in the order
the loan would open them, and with two codes per leg: the risk-access block
of the offer's holder and that of the acceptor, each for the lending asset
paired with that leg. It also gives the basket's opening verdict: its
borrowing power, its opening health factor, and the refusal the accept would
raise, if any.

The read uses the accept's own code, so the two cannot drift. The legs are
composed by the accept's leg rule, which refuses by name a leg the offer does
not allow. Each pair is read against the same live tier and standing consent
the accept's gate reads; every code is 0 while the gate is off. The admission
and the opening verdict are the ones the opening runs. An admission refusal
(the basket switch off, a leg without a price, the wrong basket shape) comes
back as the refusal, with power and health factor 0, not as a failed read.
A read that runs short of gas is not a refusal: it fails by name, so the
answer never depends on how much gas the caller gave it. When the verdict is
clear, each leg is also checked against the lowest liquidation line the
borrower accepts for it, the same check the opening makes when it records the
legs, and the first leg below its bound comes back as that refusal.

It does not check the acceptor's signature or nonce, whether the offer is
still open, or the funding, and it says so. An offer that does not take a
basket is refused by name. Until part B's collateral hold lands, an accept
that this read clears still stops at that step.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-accept-preview.md sha256=2d314379c73e4f14f78addcf19cf5edc3cd4407b0458d881a47a4f75ad41b9da -->

## Basket accept screen: the chain's own preview of the accept

The basket accept screen and its signer now ask the chain one question, `previewBasketAccept`, which runs the accept's own code for exactly the assets being signed. It answers whether the loan would open, names the first asset whose liquidation line is below the borrower's lowest accepted line, and gives each asset's risk-access result for the offer creator and for the connected wallet. Before this, the screen could not check access beforehand and said so; now an asset that the access rules block is named before anything is signed or approved, with the same wording the single accept uses (a block on the creator's side, a tier the wallet can raise, or an acknowledgement the screen cannot collect).

When a price read runs short of gas, nothing is decided, so the screen says to read again and offers a button for it; it never shows that as a verdict, and the signer refuses to continue on it. An offer that is not a basket now has its own message in the translated languages. No funds move differently: this changes only what the screen reads and shows before the wallet opens.

When a network has the risk-access check switched off, the preview checks no asset and reports none blocked. The screen reads that switch at the same block as the preview and says plainly that no asset was checked, instead of saying every check passed.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-accept-screen-preview.md sha256=3e348d750b0a62b29255f13c509e05cde6880424ce939a0cfa03a4f7e4547132 -->

## App — the basket offer accept screen (basket loans part F)

A basket offer can now be accepted in the app. The contract refuses a basket
offer on every route but its own basket accept, so the Offer Book sends a
basket row to a new screen, `/basket-accept`, whichever side posted it, and an
old `/borrow` or `/lend` link to a basket offer lands there too. The book
states a basket row's collateral as its assets (a lender's offer) or its
amounts (a borrower's offer), or says its legs are not read yet, instead of
"no collateral".

Accepting a lender's basket offer, the borrower chooses two or three of the
assets the lender named and an amount of each. Each leg's lowest accepted
liquidation line is filled from one source only: the line the chain reports
for that asset when the screen reads it. It is never typed, and if it falls
before the loan opens, the loan does not open. Accepting a borrower's basket
offer, the lender may set their own cap per asset, or leave it to the tier's
cap.

Before anything is signed the screen shows the loan's terms and fee, each
leg's cap and line now, and what the chain answers for exactly these legs at
this principal: the borrowing power and the opening health factor, or the
reason it would refuse. Right before the wallet opens, the signer reads the
offer, its legs, the lines and the verdict again, refuses to sign anything
that moved since the review, screens every token, and then asks for the typed
basket acceptance, so the wallet shows each leg. The access check for each
asset has no preview for a stored basket offer; the screen says so.

The single accept's stale-offer checks and its creator tariff check moved
into shared functions both signers call, with no change in behaviour. The
basket error messages the base branch carried in English only are now
translated with the new screen's copy.

Before any wallet prompt the screen also refuses what the opening would refuse: a leg whose liquidation line is below a borrower offer's own bound, a market-linked rate whose reference cannot be used now, and a rate far from the term average unless the acceptor ticks that they accept it. A market-linked offer is signed at the rate it opens at now, as the acceptor's limit. It names a token whose details cannot be read instead of showing a blank amount, and states when the operators have switched accepting off. The network-fee card shows before the send, and a basket offer the indexer has not served yet still opens this screen.

Advances #4537. Still to come in part F: the borrow wizard's basket shape,
the lender's basket offer and Auto-lend slot screens, and the loan view per
leg.

> Caveat: there is no per-asset access preview for a stored basket offer, so a blocked asset is learned from the refused transaction (nothing moves).

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-accept-screen.md sha256=e17c712c93d29fd40f3f3f2d265b5c8205b6f07c8ca568cb1e69f641408b90b0 -->

## Secured vault — a basket's lien in the owner's vault (#4537 part B)

A basket of collateral assets is now locked by ONE lien that names each asset with its own amount, both in the platform's records and in the owner's own vault. The vault keeps one row per basket, listing each leg's asset, its amount and (on a loan) the loan-to-value limit it opened under; each leg also counts in that asset's own "set aside" figure, so the vault never lets a leg be spent while the lien holds it. A borrower's basket offer locks its legs when it is posted and frees them when it is cancelled or fills; a basket loan locks its legs when it opens, states the loan's terms to the vault once, and counts each leg in its own asset's pledged total.

The lien moves with the collateral, never behind it. A forced sale of a leg lowers that leg's lien before the leg leaves the vault. When a basket loan closes and what is left goes back in kind, the lien is released first and each leg then moves from the stored borrower's vault to the borrower position holder's vault through the vault's payout rules, one event per leg naming what was sent and what arrived.

When a borrower position changes hands while the loan is open, the basket follows it: the lien moves whole to the new holder's vault first, then each leg moves through the vault's consolidation route. A leg that arrives short (a token that takes a fee on transfer) lowers that leg's lien and the loan's leg record to what the holder's vault actually holds, so the health checks that follow run on real balances. Each leg's move is one event naming the old and new vault owner, the amount asked and the amount that arrived.

The pledged-total recount now counts basket legs, and a basket loan is read as a priced loan for that total (a basket only ever holds liquid, priced tokens).

Accepting a basket offer is now proven to the acceptor's own vault, as a single acceptance already is. The acceptor signs a basket acceptance in the vault's own signing domain that lists every term and each leg by name (asset, amount, cap, lowest liquidation line), and the vault uses it once. When the acceptor is the borrower, the vault holds exactly those legs for the rest of the transaction and opens the loan's basket lien under that acceptance only if the lien names the same assets and amounts and the vault holds each of them free; the lien then records the loan terms the borrower signed, which the platform's later statement of the loan must agree with. The old acceptance signature, checked by the platform in its own domain, is retired along with its error.

Two steps serve the basket close-out. A leg drawn off its lien for a sale that no route took can be put back under the lien once it is back in the borrower's vault, never beyond what that vault holds free. After the close-out divides what is left, the lien is marked split: what the split recorded waits in the borrower's vault under the lien, the lender's slices until the lender claims them and a flagged borrower's held rest until the borrower side's own claim. A claim's hand-over of a recorded item, to its own side and never past the record, is the only step that may lower them; every other step on that lien is refused, and the lien ends once the last item has left. A new read states a basket lien as the platform records it: whose vault it holds, whether it has ended, whether it is split, and how much of each leg it holds.

Advances #4537 and #3379. Still to come: the vault's own checks on a basket's partial release, and the owner-signed basket offer posting of the later vault-binding steps.

> Caveat: a basket leg in the platform's own token does not yet count toward the fee-tier exclusion that a single collateral in that token does.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-b-lien.md sha256=4533aa58ead108f4152f842e43f56726cf626e3d07eb7f89fedbeb312c60f03c -->

## Cash-out — basket loans, part C1: the close-out sale of a basket (#4537)

A basket loan's collateral can now be sold to close it, through one new
internal sale step that the basket liquidation and the basket default
(part C2) will call. The chain, never the caller, sets the order: the
asset with the deepest market at close-out goes first, ties to the larger
value. Each asset is sold under its own sale floor, read for that asset
against the lending asset, and only for what the step still needs: the
debt, the handling fee and the largest reward, the same need a
single-asset sale covers. Selling stops as soon as that is covered, so a
later asset is touched only for what is left.

What is left of every asset after the close goes back, in kind, to the
borrower position holder's vault, released from the loan's lien, and one
event states each asset sold and each asset returned. The caller's
reward is reckoned once, on everything the sale raised against the
oracle value of everything it sold, and capped once at the lowest of the
protocol's cap and each basket asset's own cap, so it is never summed per
asset. The proceeds are divided and booked by the same rule a
single-asset close-out uses, now one shared library that both sales
call, so the two cannot drift.

When every sale route for an asset fails, the sale never moves on to
another asset in its place. In this part the whole step is refused and
nothing moves; part C4 turns that branch into the basket's in-kind
close-out. Steps that leave the loan open (the periodic interest sale,
partial swap-to-repay, the exit instruction's reduce) are refused by name
here and come in part C3.

A preview returns the plan the sale enforces: the debt, the need, the
reward cap, whether the assets cover the need, and per asset in sale
order its tier, floor, the least amount sold and the largest quote
accepted. The basket's lien draw and in-kind return are a seam that part
B hosts; until it does, every basket sale fails closed.

Advances #4537.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-c1-close-out-sale.md sha256=084690f039caaa92f74563e7e159294cc2410e3331b0a711f97b2791e2f19870 -->

## Basket loans: the one liquidation entry and the default (#4537 part C2) (PR #4944)

A basket loan (two or three ERC-20 collateral assets) now has its own two
close-out steps. The single-asset liquidation and default steps refuse a
basket by name, as before.

The liquidation step opens when the basket's health factor is below 1, and the
chain, never the caller, picks what happens. Below the closing line the loan
closes by selling its assets to need through the basket sale (deepest
close-out tier first, each asset under its own floor, the rest returned to the
borrower position holder's vault, one capped reward). The closing line is 0.90
of a health factor of 1 by default, settable by the admin through the timelock
between 0.80 and 0.95. Between the closing line and 1 the loan is to be
reduced rather than closed; that form comes in the next part, and until then
the step refuses in that range, so nothing sells on a form not yet built.

The default step closes a basket loan past its grace period the same way.

The health factor is read from the basket valuation step, which a separate
part fills; until it does, the read refuses and no basket liquidation runs.
Each step names its caller and the proceeds in one event, and the loan's
position tokens are marked liquidated. A basket loan now also leaves the
active-loan count cleanly when it closes.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-c2-liquidation-entry.md sha256=c77e7a9ace2b970d32ab022bc938cb88bdb4a3272177a66fde5071619f628ade -->

## Basket loans: the reducing form of the liquidation (#4537 part C2b) (PR #4944)

When a basket loan's health factor is between the closing line (0.90 by
default) and 1, and its grace period has not ended, the liquidation step now
reduces the loan rather than closing it. Past the grace period, or below the
closing line, it closes the loan as before. With the default close factor of
100% the slice is the whole debt, so the reduce is the close: the step closes
directly, with one set of quotes, and never leaves an open loan that owes
nothing. A reduce happens only where governance has set a lower close factor;
the app never promises one.

The chain sizes the reduce; the caller gives no amount. It sells collateral to
cover a slice of the debt: the debt now times the close factor in force, the
same setting the single-asset partial liquidation reads, plus the handling fee
and the largest reward on that slice (and the late fee on it past the due
date). The assets sell in the basket sale's order, each under its own floor.
The slice is then booked once, as a single-asset partial liquidation books
its slice: interest first, then the late fee, then principal, with the
treasury's share and the lender side's part held for the lender position. The
loan stays open on the smaller debt and collateral. As on the single-asset
partial, the step sells no further asset once the health is back to the target
(1.20 by default).

The step reads the basket's health after every asset it sells, through the
basket valuation's one read, at the asset amounts left and the debt the
proceeds so far would leave. It goes on to close the loan in the same step
when an asset's sale would lower the health, when the health after the reduce
is still below 1, or when the slice cannot be booked as a partial. The close counts what the reduce already raised, and the reward is
paid once over the whole step, at most 3% of the smaller of the proceeds and
the debt.

Below a 100% close factor the caller sends two sets of quotes: one for the
reduce and one for the close.
A new preview reports the reduce plan, whether the step will go on to close,
the asset amounts at that point and the close plan the second set must match.
A quote outside the plan's range stops the whole step by name with nothing
sold. An escalation without close quotes also stops by name. A reduce that
leaves the loan open is stated by one event naming the health before and
after, the proceeds and the principal retired, and the sale's own event
states how the proceeds divided.

The reducing form took the basket sale's contract over the size limit for one
contract, so the booking of a reduce and the two sale previews (the close-out
plan and the reduce plan) moved to a new part of the platform contract, the
basket reduce part. The previews read the same plan the sale enforces. The
two parts are deployed together.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-c2b-reducing-form.md sha256=d4165262776468c43d10594176abf8ffaeca9ff509ac0932149da11140be3b9b -->

## Cash-out — basket loans: the periodic interest sale (PR #4775)

A basket loan (two or three collateral assets) can now settle a period's
unpaid interest the way a single-asset loan does. Once the period's grace is
over, anyone may run the basket's periodic settlement: a fully paid period
only closes, and a short one sells the basket's collateral to the shortfall,
leg by leg in the order the chain sets (deepest tier first), books the
proceeds through the same interest booking the single-asset sale uses, and
advances the period once. The loan stays open; nothing is returned in kind.

Each leg sale states the loan, the asset, the vault it left, the amount sold,
the measured proceeds and its floor, and the step ends with one settled event
naming the keeper, the borrower-position holder and every unit of the
proceeds (lender, treasury share, the runner's reward counted once, any
borrower extra), plus the periodic settlement event the single-asset step
also gives. The close-outs' settled event gains the same treasury interest
figure, so on every basket sale the proceeds equal the lender's net, the
handling fee, the treasury's share of the interest, the reward and the
borrower's extra, and the debt the sale settled can be read from the event.

On an open loan a sale must never leave the basket less healthy. If a leg
sale at its floor, with the reward and the fee, would lower the basket's
health factor (a loan close to its liquidation line), the whole step is
refused by name and nothing moves; the period then follows the ordinary grace
and default path. The keeper's preview names that refusal so its pass can
skip the loan.

Every basket sale, the close-outs included, now reads its slippage floor from
one rule: each leg's own pair and its own calm test, at the stricter of the
tier recorded when the loan opened and the tier now, with the 110% cover test
read on the whole basket through the basket valuation against the debt.
Before, a basket close-out read the single-asset floor per leg, which tested
the cover on that leg alone. An unstamped basket is refused rather than read
at no tier.

The keeper has no pass for this step yet, nor for a basket's liquidation or
default; those passes come in the next wave, and baskets stay off on every
network until they are live. The indexer and app handlers for the new and
changed events follow in parts E and F.

Advances #4537.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-c3a-periodic-sale.md sha256=71c63ea369a1fc6292e14de62cf59c167cbdbffc0d725611aac02d3d156a49d8 -->

## Basket swap-to-repay in the indexer, statements and activity (#4537 C3b)

A basket loan's holder can now repay it by selling its collateral legs, in full or in part. The full form closes the loan without the ordinary repaid event, so the indexer now marks the loan repaid from the new basket repayment event and clears its side tables; the partial form leaves the loan open, and the indexer reads its new principal and start time from the chain at that block, the same way it does for a basket reduce.

The notification inbox tells both parties when the full form closes the loan, and tells the lender about a partial one. The statement states the whole division of the sale: the principal repaid, the interest paid (late fee included) with the treasury's share as its fee, and any extra held in the borrower's vault. The holder who ran it is a party of the activity row, and both apps label it.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-c3b-offchain.md sha256=2e13a9be91c93b15dc39089b843824842492d61e58a8b2c50e25691c540425c8 -->

## Cash-out — basket loans: swap-to-repay in full or in part

The holder of a basket loan's borrower position (a loan backed by two or
three collateral assets) can now repay it by selling its collateral, as a
single-asset borrower can. The full step sells the legs, in the order the
chain sets (deepest tier first), only for the whole debt now (the principal,
the interest and any late fee), each leg under the same price limit the
single-asset swap-to-repay uses, and closes the loan. What is left of every
leg goes back in kind, released from the loan, to the holder's own vault.
The partial step sells the legs for an amount the holder states and books it
by the single-asset partial rule: the interest due first, then principal,
with the same lower and upper bounds. The loan stays open.

Both steps have the same gates as their single-asset twins: only the
borrower position's holder, within grace, not while an intent or (for the
partial step) a refinance request is live, not from a held account or the
lender side. The sale leaves the vault as the holder's own sale, so the wait
for a newly received position and the account lock apply as on the
single-asset route. If the legs cannot raise the amount within the price
limit, the step is refused before anything moves.

On the partial step the basket must never end less healthy: after each leg
sale the basket's health is read with the debt the proceeds would leave, and
once more from the loan after the booking. A sale that would lower it (a loan
close to its liquidation line) is refused by name and nothing moves. A
preview gives the amount needed, each leg's quote range, the health before
and after, and any refusal.

The money moves through one settlement for every swap-to-repay. The
single-asset full route's settlement (the treasury share of the interest,
the lender side's part held for the lender position, any extra held for the
borrower position, both position tokens marked repaid, the loan closed and
its reward entry closed) now lives beside the partial booking and is called
by both the single-asset and the basket full steps; the partial booking is
shared the same way. Nothing in a swap-to-repay pays a wallet. Each leg sold
states the loan, the asset, the vault, the amount, the measured proceeds and
its floor; each leg returned states the amount and the holder; and one
settled event states the proceeds, the principal retired, the interest paid,
what was held for the lender side, the treasury's share and what was held
for the borrower position, which together are every unit of the proceeds.

The indexer and app handlers for the new event follow in parts E and F.

Advances #4537.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-c3b-swap-to-repay.md sha256=40c6a38b7c1f5eb2ba46225de69d6df6acb1e9e1671edf6aef855e298c2429c7 -->

## Basket loans: the "sell and repay before liquidation" instruction on a basket (#4537 part C3c) (PR #4944)

A borrower can now set the exit instruction on a loan backed by a basket of two or three collateral tokens. The level and the target are read as the basket's health factor, the price tolerance applies to each token sold, and the fast-market switch covers every token in the basket. A basket loan joins a borrowing keyed on its lending asset alone. The other standing instructions (top-up, interest payment, repayment at the due date) are still refused on a basket by name.

Anyone may run the instruction once the basket's health falls to the level. The close form sells the tokens in the chain's order, deepest market first, only up to what clears the loan, and returns every token not sold to the borrower side's vault. The reduce form sells just enough, in the same order, to bring health up to the instruction's target and then stops. If no sale can reach the target, or selling a token would lower health, the reduce does not run and nothing is sold: a reduce never turns into a close.

Each token sold is reported with its own event, and the step ends with one settlement event naming the holder, the lender's payment, the treasury share and any surplus left for the borrower. A run that cannot go ahead (prices not calm, no checkpoint yet, a price unreadable, the account locked, the side newly held) reports why with the shared skip event. The runner is paid nothing, as for a single-collateral loan.

A preview reports, before anyone runs it, whether the run is due, the sale plan per token and any refusal. The keeper's basket pass ships switched off.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-c3c-exit-runs.md sha256=3ba963c312db4f918946bf3babd3fb0a2648dc36e4acd85cb16418efa81c55da -->

## Basket loans: exit-instruction runs off-chain (#4537 C3c)

The exit instruction can now run on a basket loan. When it does, the chain
announces the run once and settles it through the same basket repayment
record the borrower's own sale uses, with two new kinds: a close and a
reduction. The indexer now reads those two kinds the way it reads the
borrower's own full and partial repayment: a close marks the loan repaid,
tidies its listing and sale intent, and tells both sides; a reduction
records the new principal and tells the lender a part was repaid.

Which kind means a close and which a reduction is now stated once, in the
shared library, so the indexer's status, notification and statement code
read one rule instead of three copies of the numbers.

The run's own announcement names the holder and whoever ran it, so it
appears in both wallets' activity, with a label in the app and the alpha
app. The loan's figures come from the settlement record in the same
transaction, so the run itself carries no amounts on screen.

The app's nine translated languages also gain the three basket sale refusals
the earlier basket steps added in English only, so every language explains
why a basket sale on an open loan stopped.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-c3c-offchain.md sha256=003c74229561d594f89fd7a7ede6ec783bb00e75d3402d30c58ce7bd41eb2185 -->

## Basket loans: the borrower's held rest, claimed from the loan page (#4537 C4) (PR #4944)

When a basket loan is closed out with its collateral split in kind, each
collateral asset's rest normally goes free to the borrower position's holder
at once. If that holder was flagged at that moment, the rest is held for the
borrower's side instead, in the borrower's own vault under the loan's lien,
until the holder claims it once the flag clears.

The loan page now shows that held collateral to the borrower position's
holder, asset by asset, as the chain records it. The borrower's ordinary
claim releases it (there is no separate claim), so the claim list and the
loan page's claim count the held collateral as something to claim and name
each amount; the claim makes each one free balance in the holder's vault.
The page names only what is held; the reason for a flag appears only in the
flagged wallet's own banner.

A lender share whose token refuses the move at the lender's claim stays
recorded for the lender's side, and the lender position token is kept. The
claim's done message now says so, and the loan page shows the lender
position's holder each share still waiting, whatever the loan's status, with
a button to try again. What a try moved (as measured on arrival) and what was
refused again are read from the transaction itself.

The activity feed labels the hold and the claim, and the indexer reads the
loan's collateral again after either. The account statement shows a claim
as money moving only when the claimer is not the wallet whose vault held it
(the borrower position changed hands after the close-out); a claim in the
same vault is no money row, and a short arrival is said. Plain-language
messages for the in-kind close-out's refusals (nothing held to claim, a
lender share its token refused, a price not trusted) are added in every
language.

The lender's claim on a basket loan closed in kind now names the basket
collateral it moves to the lender's vault, leg by leg, on the Claims page, in
Claim everything and in the confirmation, even when the claim row itself is
zero; amounts the app cannot read are said to be unread. After a partial
retry of the basket collateral still to collect, the result stays on the card
beside the retry for what remains. The account statement charges a lender's
basket share and the treasury's share to the vault they actually leave, the
loan record's borrower, even after the borrower position changed hands.

A lender whose claim ran while a token refused part of the basket collateral
keeps that loan on the Claims page and in Claim everything until the rest is
collected; the batch collects it with the retry, never a second lender claim,
and the loan page offers only the retry for it.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-c4-held-rest-offchain.md sha256=3954ada2b71238cf012b667f9e78e94755ed1041a0d09a1ae0d7ac1c27fd6ecd -->

## Basket loans: closing in kind when a collateral token cannot be sold (#4537 part C4) (PR #4944)

When a basket loan is liquidated or defaulted and one of its collateral tokens finds no route that will buy it, the loan now closes in the same transaction instead of the whole step failing. The token is put back under the loan's hold in the borrower side's vault, no further token is sold, and every sale already made in that step stands: its proceeds pay the lender first, after the one capped reward, exactly as before.

What the lender is still owed, and the treasury's share on the principal, are then split over what is left of every token, leg by leg. Each token is priced once, by the same rule a single-collateral loan uses: a token with no price is left to the borrower whole, and a price that is not trusted stops the whole step, naming the token, so nothing moves. When the priced tokens cannot cover what the lender is owed, every token goes to the lender.

In that same transaction each token's treasury share leaves for the treasury (a share the treasury cannot receive waits under its own hold, as it does elsewhere), and the borrower's part is released to the borrower side's vault. Only the lender's part of each token stays held, recorded against the loan. The loan ends Defaulted. A basket has no retry, cure, match or dated end of this state.

The lender's ordinary claim moves every held part to the lender side's vault. A part whose token refuses the move stays recorded, and the lender position token is kept, so a later claim of those parts moves it once the token allows; the position token is retired with the last part.

Every movement is stated by its own event: the token put back unsold, the split per token (lender part, treasury share, borrower part), each treasury share taken, and each part handed over or kept. A preview shows the split before anyone acts. The new statement this depends on awaits the owner's approval before this part joins the basket branch.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-c4-in-kind-split.md sha256=eac3f6b7fb4df1efd6ff54a26dab5a01136d104774899176aa170b9e2a1b1385 -->

## Basket loans: in-kind close-outs off-chain (#4537 C4)

When a basket loan is liquidated or defaulted and one of its collateral
assets finds no sale route, the chain now closes it out in kind: what the
earlier sales raised stands, and the rest of the debt is split over what is
left of every asset. The indexer now reads that close-out. The loan is
marked defaulted on the split itself as well as on the liquidation or default
announced beside it, its listing and sale intent are tidied, and its
collateral record is read again.

After the split, only the lender side's slices are left in that record. They
stay in the borrower's vault under the loan's lien until the lender position
holder claims them. Each slice that moves to the holder's vault updates the
record again, so a slice no longer shows as waiting once it has gone.

The statement shows the two moves the close-out makes: each asset's
protocol share leaving the borrower side, and each lender slice leaving the
borrower side and reaching the lender holder's vault, with a short arrival
said on the row. The split itself, the asset that found no buyer, and a slice
whose token refused the move are recorded but are not money rows.

Both parties are told once, by the liquidation or default the split rides in.
The slice hand-over is the lender holder's own claim, so it shows on the
Activity page rather than in the inbox. The app and the alpha app label all
six new events, in every language. A slice waiting for the claim is always
called collateral owed to the lender's side, never the borrower's collateral.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-c4-offchain.md sha256=ac4b1d7260c5d6f80b48c0cbfff6183639a06126d329610a0aa8e33c037bb5e2 -->

## Keeper — the matcher's basket match step (basket loans part D)

The keeper's matcher can now match a lender's basket offer with a borrower's basket offer through the permissionless basket match. It ships disarmed: the step runs only once an owner sets `BASKET_MATCH_ENABLED`, on top of `KEEPER_ENABLED`.

A basket offer names two or three collateral assets in place of one, and its single collateral reads as zero. Each run the matcher asks every such offer for its kind and legs, and keeps the basket offers out of the ordinary walk, where the single match would only refuse them. An offer whose kind could not be read stays in the ordinary walk, as before, and is read again next run.

For each pair of a lender's and a borrower's basket offer, the step first checks for free what it can read from the offers: the same lending asset and term, the borrower's whole amount within the lender's range and remaining room, and every asset the borrower pledges named by the lender. It then asks the contract's basket preview. That preview does not run loan creation's own checks (each leg's price and limits, the price-move guards, the opening health factor), so before sending the step simulates the match from the keeper's account. A refusal there costs no gas and is logged by its error name. Pairs are walked fairly across lender and borrower wallets, at most 100 previews and 5 sends a run.

The step moves no funds of its own. The loan opens through the borrower offer's ordinary acceptance, from the two parties' own vaults, and the keeper receives the matcher's slice of the opening fee the protocol sets. The permissionless-steps ledger now records the basket match as backed by this step.

Advances #4537. The basket Auto-lend slot fill follows with part A3d-2.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-d-keeper-match.md sha256=0ec9e0946313c466b7940f258acea102987e311ed6eb445e4964470846dec8d5 -->

## Basket loans: the index, statements and activity read the sale events (#4537 part E) (PR #4944)

The indexer now handles the basket form of the periodic interest sale. When a basket-backed loan's interest is paid by selling some of its collateral, the loan's last settled period moves forward the same way it does for a single-collateral loan, and the loan stays open.

A borrower's statement now states the debt a basket sale paid as what reached the lender plus the treasury's share of the interest, matching the sale's own event. The periodic checkpoint itself adds no row: the sale's figures come from the leg sale and sale settlement events, and the interest from the one interest booking, all in the same transaction.

The activity feeds name the position holder of a basket sale as a party, and treat the vault a leg was sold from as a contract, not a person. The connected app and alpha05 have words for the basket events they did not name before (the periodic sale, the basket recorded at opening, its risk levels, and a lender's basket Auto-lend slot being set or cancelled).

No funds move differently; this change only reads and states what the contracts already emit.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-e-offchain.md sha256=4c27003d73fe74ccc8ec6bf4d4b3b3b49252457014998df16272c4b3ccff8c7f -->

## Basket loans: the acceptance is proven to the acceptor's vault, and the legs follow the borrowing (#4537 part B, off-chain) (PR #4944)

Accepting a basket offer is now signed the way a single accept is: the
acceptor signs a basket acceptance in their own vault's signing domain, each
of the basket's assets (up to three) shown in the wallet as its own named
fields. One builder in the shared library makes that signature for every app,
and its test pins the signed type to the contract's own. The accept call
itself is unchanged; only the signature moved.

When a basket loan's borrowing changes hands, its collateral assets now follow
it, one move per asset, each stating what left and what arrived. The indexer
reads the loan's assets again after each such move, the statement shows the
move as the previous holder's out and the new holder's in (and says so when
less arrived than left), and the activity feed names it in every language.
The same holds when what is left of the assets goes to the borrowing's holder
after the loan closes.

A claim on a basket that was closed out in kind now states what the split
still holds for that side, asset by asset. The lender's claim shows each share
owed to the lender's side, waiting for that claim. When the borrower's wallet
was flagged, the borrower's claim shows the rest held for the borrower's side
until that claim. The two are told apart from the close-out's own record of
the lender's shares, never from the lien's totals, so neither side's amount
is ever shown as the other's. The reason for a flag is stated only in the
flagged wallet's own banner.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-part-b-offchain.md sha256=09c13b3af62b2e1df250b6369c458d18b9861dab0d535da021a58b58f1a2aa27 -->

## Indexer and lib — basket loans part E (indexer, lib)

Basket loans pledge two or three ERC-20 collateral legs, and their
single-collateral fields are empty. The indexer now keeps those legs: a new
table holds each basket loan's and basket offer's legs, read from the
Diamond's own collateral views at the pass's settled block, with a record of
when each was last read and what the read found. A holder is read again only
after an event has touched it and the settled block has reached that event,
so a read never stands in for a state it did not see.

The loan and offer routes now carry a `collateralLegs` field. It is empty
(null) for single collateral. For a basket it is either the legs as last
read, with the block they were read at, or a plain statement that the legs
have not been read yet, which is never served as "no collateral". A database
before the new migration answers the same way rather than failing.

A basket is no pair, so it never counts toward a pair's depth or best rates:
the market summary leaves basket offers out, the nearest-counterparty route
answers a basket offer with the reason `basket`, and the rate-candle route
refuses the zero collateral address instead of charting baskets as a market.

The basket switch is published in the indexer's settings snapshot, refreshed
whenever the switch changes, so a reader can say whether basket offers may be
posted now.

The shared library gains the basket valuation the design states: each leg's
opening cap is the lower of its tier cap and the lender's cap, borrowing power
counts the weakest tier's capped part only up to a governed share of the rest
(the limit does not apply when every leg is in one tier), the health factor
adds each leg's value at its liquidation line over the debt, and every figure
is unknown when any leg's price is not vouched, never with that leg counted
as zero. Its tests are the design's worked figures.

Each leg also carries its line bound, the lowest liquidation line a lender
accepted for it: a basket offer states it in its leg event, and a basket
loan's is read once from the loan's own leg view. The tier and line each leg
was stamped with at opening are kept beside the loan's legs. A basket loan
that is liquidated or defaulted is marked defaulted, with the same
notifications and side-table clearing as a single-collateral default; a
reduce keeps it open and re-reads its principal. Statements show each leg
sold, the sale's costs, the keeper's bonus, the lender's share and the
borrower's extra, and a reduce's interest is stated once.

Advances #4537. Deferred: the app screens that show a basket's collateral
and the basket accept screen come in a later part.

> Caveat: the legs between events are as fresh as the indexer's last settled read, not the live chain.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-part-e-indexer-lib.md sha256=034634afa0b7a3597a1b234757c4587735a054f13778ef1ce26f11b7b919017e -->

## Keeper — the matcher's basket slot fill step (basket loans A3d-2)

The keeper's matcher can now fill a borrower's basket offer from a lender's basket Auto-lend slot through the permissionless basket slot fill. It ships disarmed: the step runs only once an owner sets `BASKET_SLOT_FILL_ENABLED`, on top of `KEEPER_ENABLED`.

A basket slot names two or three accepted assets, each with the lender's own cap, in place of one collateral asset. The slot feed lists it with a zero collateral key, so the Auto-lend fill pass now sets these slots aside from the ordinary pair walk and reads each one's accepted assets. A slot whose read fails is left out for the run and read again next run.

The step runs inside the fill pass, after the ordinary slot fills, and shares their limits: the run's previews and sends, each owner's lending balance as the run has drawn it, the record of wallets not current on the Terms and the borrowers left in flight. It takes the borrower basket offers the basket match step left open. For a slot and a borrower it first checks for free what it can read: the same lending asset, the term and rate within the slot's, the borrower's whole amount at least the slot's smallest fill and within its room, and every asset the borrower pledges named by the slot. The fill is all or nothing: the borrower's whole amount comes from one slot.

It then asks the contract's basket slot preview. That preview does not run the slot's own admission, the owner's keeper consent, the per-asset calm check or loan creation's own checks, so before sending the step reads the keeper pause again and simulates the fill from the keeper's account. A refusal there costs no gas and is logged by its error name; a refusal that holds for every borrower of the slot (keeper consent, an inactive slot, paused swap routes) sets the slot aside for the run. A refusal that names an account (a retired or locked account, a freshly changed slot) sets the slot aside only when that account is the slot's owner; when it names the borrower's side, that borrower is passed over for the run and the slot stays in the walk. At most 100 previews and 5 sends a run.

The step moves no funds of its own. The loan opens from the slot owner's and the borrower's own vaults, under the protocol's ordinary fill. The permissionless-steps ledger now records the basket slot fill as backed by this step, which closes the gap row left open with part D.

Advances #4537.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-slot-keeper-fill.md sha256=f0162d5bf172e7fadddcf84a39da89e7672d8b490db1c145e104387615f63570 -->

## Indexer, lib and app — basket Auto-lend slots (basket loans A3d-1)

A lender's basket Auto-lend slot accepts two or three collateral assets, each
with the lender's own cap, in place of one collateral asset. On chain it is
keyed by the lending asset with the zero address where a pair slot names its
collateral, so the lending asset's totals already include it. The indexer now
folds the two basket slot events (set and cancelled) into the same slot book
as the pair slots, under that zero key, and keeps the accepted assets and
caps in a new table, one row per asset.

The assets follow the same ordering rule as every other slot column: the rows
always mirror the set event that is the slot's current stored terms. An older
or out-of-order event never replaces them, a later set replaces the whole
list, and a cancel removes them. The table is rebuilt by replay from the
activity record, like the rest of the slot book, and the restore procedure
clears it before replay.

The zero key is never shown as a pair with asset zero. The lending-book pair
read refuses it by name, saying the zero address keys basket slots, which
accept two or three collateral assets each. The activity feed labels the two
events as a basket Auto-lend slot set or cancelled, in every app language,
and the shared participant list names the slot owner as the one party.

Advances #4537. Deferred: a read route for a lender's basket slots and their
assets, and the app screens that show them, come with the basket fill (A3d-2).

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-basket-slots-indexer-app.md sha256=1997ea182f77b0a10a7925d7cf0967c3efef2c9d1eae2e0dd74ce405d2fff9f5 -->

## Thread — A wallet confirmed on the sanctions list stays refused when the list can't be read (PR #5012)

Anyone may liquidate an unhealthy loan or settle an overdue interest period, and is paid a reward for it. A wallet on the sanctions list was already refused. When the list itself could not be read, though, these steps let everyone through, including a wallet already confirmed as listed. They now remember that confirmation, as the default and the exit runs do.

This covers every liquidation (whole, partial, split, discounted, internal match and basket), the periodic settlement of a single-collateral loan and of a basket, and listing an NFT at its floor price during a loan's grace period.

The same rule now decides who is paid. A keeper, a matcher, an integrator or its payout account, or an inviter confirmed as listed is paid nothing while the list can't be read. The step still completes and the loan still opens: the unpaid share stays where it already goes for a listed wallet.

Every withdrawal uses the same screen.

Nobody else is affected. A wallet never confirmed as listed can still run every one of these steps while the list is down, so an outage never leaves a loan stuck. A listed lender or borrower never holds back somebody else's call. With no list set, an old confirmation refuses nobody.

A pre-deploy check now tells the two rules apart, so a step anyone may send, or a reward, can't be built on the rule that forgets.

Advances #4537.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-confirmed-sender-and-reward.md sha256=908379a1d518d88ff2af08360bd22c93585cb7d9f3fc15916a6744ef95eeec93 -->

## Thread — A wallet on the sanctions list can't send a default or an exit run (PR #4983)

Anyone may close a loan once its grace period has ended, and anyone may run a borrower's exit instruction once its level is reached. Both steps sell collateral on routes the sender picks. A sender on the sanctions list is now refused on all six of them: the default and the basket default, and the exit instruction's close and reduce on a single collateral and on a basket. It makes no difference whether the sender is a party to the loan. The liquidations and the periodic settlements already refused one.

A refused call changes nothing. No collateral moves, no failed sale is recorded, and the loan stays open for anyone else. Only the sender is checked. A lender, a borrower or an instruction's holder who is on the list never holds back somebody else's call, and what such a party is owed is held for them as before. The keeper's default and exit passes send from their own wallet and are not affected.

While the list can't be read these steps stay open, so an outage never leaves an overdue loan stuck. The exception is a wallet already confirmed as listed, which stays refused.

Two steps stay open to every sender on purpose: running a loan's payments on its owner's instruction, and finishing a fallback in kind. Their sender picks nothing and is paid nothing. A listed borrower can still repay by hand.

A pre-deploy check now holds the rule: a step anyone may send that takes a sale route from its sender must screen that sender.

Advances #4537.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-flagged-sender-default-and-exit.md sha256=9063e110bdba4b4f24aaecdc023543aa9c540b98f602c93ea417c4d9fc02b0b8 -->

## Launch list — basket loans stay off until every step works

A basket loan is backed by two or three collateral assets. Some steps on an open one are not built yet: repaying it in full or in part in the lending asset, adding or withdrawing collateral by hand, closing it early, the lender selling it directly or by listing, and paying from the reserve. Eleven public reads also fail once a basket loan is open: six for the whole network, two for the wallet and three for the position.

The launch list now has a row for this. It is on only when the deployed code states that all the steps and reads work, so repayment alone does not turn it on. A main network needs the row on, so the launch check refuses mainnet until then.

Test networks keep the basket switch off as well. The testnet settings file writes it as off with the reason, so a fresh testnet deploy does not switch baskets on. While the switch is off, no basket offer or Auto-lend slot can be created and no basket loan can open by acceptance, matching, a signed offer or a slot. Tests now cover each of those routes.

Advances #4537.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4537-launch-row-baskets-complete.md sha256=ac0126956864dc599faf06880d2c61330ac089df01821cb65c299d8e394bcc11 -->

## Keeper — the offer matcher can send several matches in one transaction (PR #4594)

The keeper's offer matcher used to send each match it found as its own
transaction. With the new `MATCH_BUNDLE_ENABLED` flag armed, it queues the
matches it clears and sends them several at a time, as one call to the
Diamond's multicall with one match per item. Each item is allowed to fail on
its own, so one match the book has moved past does not undo the others.
The flag ships unset, so nothing changes until an owner arms it.

Each pair is previewed against the book as it will be once the matches
already queued have run (one read through the same multicall, made from the
keeper's own address), so a borrower or lender that an earlier queued match
fills is not matched twice. Before a pair joins a bundle the keeper works out
the gas limit it would be sent with; if that would pass `MATCH_BUNDLE_GAS_CAP`
(15.6 million by default, never above what a network takes in one transaction), the bundle goes first and the pair is previewed again on its own.
A bundle holds at most `MATCH_BUNDLE_MAX_ITEMS` matches (5 by default, never
more than the Diamond's limit of 30). The whole bundle is simulated once more
just before it is sent, and any match the simulation refuses is left out.
Both the gas check and the gas limit the bundle is sent with are measured with
every match required to succeed. A node's own estimate for a bundle whose
matches may fail can be far too low, and the matches would then run out of gas
inside a transaction that still succeeds. This is the rule the connected app
already uses for its batches; both now read it from one shared place.

Which matches landed is read from the receipt's match events, never assumed
from the transaction's success. The amount each borrower offer has filled is
taken from the same events, because a match can fill a different amount than
its preview when an earlier one in the bundle fails. A match that did not land backs its lender
off for the rest of the run and gives the borrower back the room the preview
had counted. A bundle whose broadcast failed, or whose receipt did not arrive
in time, is treated like an uncertain single match: its lenders back off and
its borrowers are held in flight, so the intent pass does not fill them
against a state that may still change. The matcher stops queueing about
twelve seconds before its time is up so the last bundle can still be sent and
waited on.

The gas saving per match has not been measured yet; it will be measured on
testnet once the flag is armed there.

Advances #4540. Bundling the standing-intent fills the same way is left for a
later change.

> Caveat: the per-match gas saving is not yet measured.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4540-match-bundle.md sha256=e123ad6e3e9cbd978bb6d142cb42ffc29b0c04f35db896af4b9fbbe8a59c3e00 -->

## Repay-with-collateral limit orders: no admin token lists (#4572)

Committing a repay-with-collateral limit order no longer asks whether the
loan's lending asset and collateral are on two admin-kept token lists. The
lists, their setters and getters, their two events and the refusal for a
token not on them are gone. The platform does not gate which assets may be
used, and the lists were the one place this route did.

The route already measures every amount it moves, and that measurement is
what keeps an odd token from settling a loan wrongly. At the fill, the
borrower's vault must drop by exactly the committed lot; the lending asset
that reaches the platform must be exactly the order's taking amount, and at
least the live floor; and each payout leg (the lender's and the treasury's)
is measured as it arrives. A token that moves other than asked makes the
fill revert by name, and the commit stays cancellable with nothing moved.

New tests drive a fee-on-transfer token and a rebasing token, as the
collateral and as the lending asset, through the commit, the fill and the
settlement.

The two storage slots that held the lists keep their places under retired
names and are no longer read or written. This reaches a chain by fresh
deploy.

Advances #4572

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4572-intent-route-no-token-lists.md sha256=a6a424fcc50d4e49b07eebb65fd681ef3a422a9314bcede1b944137ef23f7eeb -->

## Keeper: whether each pass is on, readable outside the keeper (#4584) (PR #4944)

The app could only say "not known" when asked whether a keeper runner, such as the standing instructions or the exit runner, is on. The keeper keeps that fact in its own run record, and nothing outside the keeper may read that database.

Each time a keeper pass decides whether its switch is on, the keeper now also writes that decision into a new table in the shared database, one row per pass per network. Where two passes share one schedule slot, as the position upkeep and the fallback end do, each has its own row from its own switch. The row holds the pass name, on or off, how often the pass runs, when it was written and which keeper build wrote it. It never holds a setting's value, a figure or a wallet. A run that made no switch decision writes nothing, so its row grows old instead of claiming a state nobody decided. The indexer will serve these rows for the app and read a row older than the larger of 15 minutes and three intervals as unknown; that route is a separate change.

Each write carries the same epoch guard as the keeper's other writes to shared tables. A report from a process still serving a Diamond the indexer has left is refused, not written. A failed write is logged and never affects the pass.

The matcher's held-payment re-commit step now reads its own switch as a step of the matcher pass, as other passes' steps already did. Before, an unset step switch recorded the whole matcher run as switched off, so the new row would have read off while the matcher was running. A check now refuses any pass that judges its own switch more than once.

Advances #4584 and #4582.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4584-keeper-pass-posture.md sha256=8a04fe4456b33341a1d29f113be3501a802806589241969dd8b52355e7789cac -->

## Full-term lender offers can say "this term or shorter" (#4733)

A lender offer that charges interest for the whole term could only match a
borrower request for exactly the same term. A lender who would happily lend
30 days on those terms also could not meet a request for 20 days, so requests
and offers that differed by a few days never met.

A lender posting or signing a full-term-interest offer can now mark it "this
term or shorter". Such an offer matches a full-term borrower request for its
own term or any shorter one. The loan runs for the borrower's term, and the
borrower owes interest for exactly that term at the agreed rate. The lender
offer keeps its own term for later matches. A request longer than the offer's
term is still refused, and the mark never joins a full-term offer to a
pro-rata request.

The mark is off by default and is a new bit in the offer's existing options
field, so the signed-offer format does not change. Only an ERC-20 lender offer
may carry it, and only when it charges full-term interest: an offer that
charges interest only for the time held already accepts shorter terms, so the
mark is refused there by name. Slots already fill shorter requests and are
unchanged. A direct accept still opens at the offer's own term.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4733-term-or-shorter.md sha256=e1f4eaef2fe71ddfffc9d9bbcf5e952f6aa09dc2868fa4e96f0c43b8930dff3d -->

## Indexer, agent and app fixes — "Due by" requests reach the off-chain surfaces (#4734)

A borrower request may now name the date it must be repaid by in place of a term. The protocol keeps the term as of creation or the latest fill on the offer, and a fill binds the whole days left to the date at that fill. Every off-chain surface that builds, signs, stores or accepts an offer now carries the new date field.

The signed-offer wire format gains the date as its last field (52 fields). The indexer's signed-offer intake applies the book's date rules before storing an order, so an order no fill could take is refused by name: a date beside a term, a date on anything but a borrower's request, less than one whole day left, or an order with no end or ending later than one day before the date.

The indexer stores each offer's date (migration 0163, unknown until read, never assumed to be "no date") and serves it on the offer routes. The connected app and alpha05 read the date and show, price, review and sign the term a fill would bind now, never the stored figure; a signature made just before the next whole day passes and filled after it is refused and the reader signs again. alpha05 names the new standing-intent refusal for a request less than a day from its date.

Neither app posts a dated request yet; every offer either app creates carries no date. The new loan event that states a loan's term came from a date is decoded but not yet stored, since the loan's term already arrives with the opening events.

> Caveat: the typed ABI modules in alpha05 were generated from a local stand-in of the export; they are regenerated from the real export when the contract change lands.

The market summaries are now refreshed one pair at a time, every tenor of it, by the sweep and by every off-chain step on a signed order. A request due by a date moves to a shorter tenor as each day passes, so a refresh that cleared only the tenor it could name left an old row standing when a sweep ran late across several days. Signed orders stored in the shape before this release (which the book can no longer read) are removed, with the summaries that counted them; the next sweep recomputes them from the book. The due-by rule now takes the screen's clock with fractions of a second and rounds it down once, where it used to fail. After a private order is scheduled on the book or taken off it, the maker's controls come back beside the result.

The indexer's signed-order intake now holds a dated request's term (the whole days left to its date) to the same 4,385-day ceiling as a named term, so a request due further out is refused by name instead of stored for a fill that would always fail. It also accepts the lender's "this term or shorter" mark, which the intake had been refusing, and refuses that mark on an offer that owes interest by time, as the protocol does. Every fixed bound the intake mirrors (the term ceiling, the marks, the enum ranges, the rate ceiling) now lives in one place that a test checks against the contract source. A maker's withdrawal of a private order now clears it from the market summary in the same write, so the two can never disagree; if that write fails the withdrawal is refused and can be tried again. alpha05's "Lend now" review records a dated request's term as of the block it was read at and compares those recorded terms when it checks the review again, so the device's clock no longer decides whether the terms moved.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4734-due-by-downstream.md sha256=1169f68c765cf455dde405271f130b122091eb66655a94df5ea738ec4eafeba6 -->

## A due-by request's term is read the same way everywhere (#4734, #4810)

A borrower request that names the date it must be repaid by has no fixed term: a fill binds the whole days left to that date. The apps and the indexer now read that term through one rule shared from the common library, so what a reader sees, what they sign and where the request is listed always agree.

In alpha05 the take-offer review states the term as of the chain's clock, every figure on the receipt (interest, fee, grace period) is computed on it, and the signature carries the same term. If a whole day passes between the review and the signature, the page stops before the wallet opens and asks for a fresh review. In the app, the basket take signs the term at the fill too, and its review reads the rate, its warning and the fee on that term.

In the indexer, a dated request is listed and counted under its term now, both in the signed-offer book and in the market summary, and it moves down one tenor as each whole day passes, with no write needed. A stored on-chain request whose date the indexer has read is grouped the same way.

Two #4810 fixes ride along. Posting an order and withdrawing it can no longer race: the check that the order was not withdrawn and the write are one statement, so a withdrawal is always final. And the lender wait figures count an order that was posted after its open time from when it was posted.

In the app, the take-offer review now keeps the term it showed and signs that same term: if a whole day of a dated request passes while the review is open, the receipt updates, the consent is withdrawn, and a signature started on the older receipt is refused before the wallet opens. The check that the offer creator's fee choice can still be paid is quoted on the term at the fill, for a single offer and for a basket. Withdrawing a dated order now refreshes every tenor of its market, so the tenor it was counted under no longer keeps it after the withdrawal.

The rate desk in both apps now lists a dated signed request under the term a fill would bind now, where it had dropped such requests because their stored term reads zero. The rows, the tenor list and your own open orders all read the term through the same rule. Checking whether you may take a signed order now follows the same staged taker rule the contract applies: a named taker or a listed one first, then everyone from the order's open time. The app tells you when an order is reserved for its maker's chosen wallets and when it opens to all, and it checks against the chain's clock before the wallet opens. The indexer checks a posted order's taker stages with the same shared rule.

The marketplace, the offers and rental pages, the early-exit and handover flows and the alpha05 offer lists, edit page and positions now read the term through the same rule too, and the indexer's nearest-match and offer reads do the same in SQL. Two checks keep it that way: one reads every term read in the app, alpha05 and the indexer by its type and refuses any that skips the rule without a stated reason, and one refuses an indexer or agent query of the offer tables that reads the stored term directly.

A privacy fix rides along. A lender's own-share statement, which anyone may ask for any address, counted a signed order still held for its maker's chosen takers, so its amount could be read before the order opened to everyone. It now counts only orders open to anyone, by the same rule the book uses, and a check refuses any public query of signed orders that leaves that rule out.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4734-due-by-term-everywhere.md sha256=e595d07999f65b6e25b156ab91263e808db4f983787f3ae7281eefafba492455 -->

## Auto-lend — a borrowing request can name the date it is due by (PR #4944)

A borrower request for a token can now name the date its loans must be repaid by, in place of a term in days. Each loan that opens from it runs for the whole days left to that date at the moment it fills, rounded down. A borrowing filled in several parts over several days is therefore due on or before one date, and lenders with longer terms that accept a shorter loan (interest by time, or "this term or shorter") can fill it. The loan clock itself does not change: each loan still has a whole-day term, a due date and the usual grace period.

There is one rule for the term at a fill, used by every route that fills a stored request: the direct accept, the match, the Auto-lend slot fill, the basket fills and every preview. A signed acceptance must name the term at the fill, so a taker never agrees to more days than the loan will run. Cadence checks and the price-move guard read the same term.

A request with a date may not also name a term, must close to fills at least one whole day before the date, and is refused once less than one whole day is left. In this first version a date is refused on lender offers, NFT requests, requests that move an existing loan to new terms, and offers that take over an existing loan. The offer still shows a term in days: the days left when it was posted.

When a loan opens from such a request, a new event states the loan, the request, the date and the term the fill gave it, so the books show why the loan runs for the days it does. No funds move differently.

Closes #4734.

Signed lender offers and the signed basket offer carry the date too, as a field of their signed types.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4734-due-by.md sha256=890f490aa4651f12cd7212a72c898f694b79c80201638048af1ef376f9a70752 -->

## Keeper — the matcher reads a request's due-by date

The keeper's matcher now reads a borrower request's due-by date. Before it spends a preview on a pairing, it checks the term the request would take at a fill (the whole days left to its date, the same rule the platform uses), not the term the request showed when it was posted. Because the keeper's clock and the block that runs the fill can differ by a little, it keeps a pairing when any term within a few minutes either side would fit; the platform's own preview still decides.

A request with less than one whole day left is passed over, and an Auto-lend slot whose longest term is shorter than the days left skips it. When the slot preview refuses a request for being too close to its date, the keeper skips only that pairing and moves the slot on to its next request.

No funds move differently.

Advances #4734.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4734-keeper-due-by.md sha256=e5b7afaf5affb341752964cf3bf59a31f25dc9a560d9730090521300a7c7406a -->

## Offers — four reads and one signed fill moved to new hosts, selectors unchanged (PR #4944)

To make room for the due-by date and the signed list offer, five functions moved between facets. Each keeps its selector, arguments and result, so a caller reading through the combined Diamond ABI sees no change. A caller that reads through one facet's ABI must switch to the new host's ABI.

The match preview, `previewMatch`, is now on its own `MatchPreviewFacet` (it was on `OfferMatchFacet`). The cadence preview, `previewCadenceAdmission`, is now on `CadenceAdmissionFacet`, beside the rule it previews (it was on `OfferPreviewFacet`). The transaction value an identity check reads, `calculateTransactionValueNumeraire`, is now on `OfferAcceptTermsFacet` (it was on `OfferAcceptFacet`), and the accept and its preview now value a fill through one rule. The signed collection offer's fill and its fill key (`fillSignedCollectionOffer`, `signedFillKey`) are now on `SignedCollectionOfferFacet` (they were on `CollectionOfferFacet`).

The signed offer's taker rule (the named wallet, the wallet list and the two stage times) is now answered by one host on `SignedOfferFacet`, which every signed route and its preview ask, so the rule cannot differ between routes.

The keeper and the alpha05 app read the moved previews from their new hosts. No funds move differently.

Advances #4734 and #4810.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4734-preview-hosts-moved.md sha256=3a42b7898723da6668c7d7f56ee0b0e7d9b2688a786c3f4d455b527014bfd5ca -->

## Indexer, agent and app fixes — An order nobody can take leaves the book (#4734)

A borrower request due by a date loses a day of term each day. When it also asks for interest payments on a schedule, the protocol refuses it once the days left are no longer more than the schedule's interval: a monthly request stops being takeable one second after 31 whole days are left, and nothing happens on chain to say so. Until now such a request stayed in the shared book and could show as the best bid when nobody could take it.

The indexer now stores, for every signed order and every offer posted on chain, the shortest term its interest schedule admits (migration 0165), and applies one rule wherever offers are ranked or counted: the signed book, the market summary behind best rates and counts, the open offers list that leaves out expired offers, and the nearest matching offers. The maker still sees the order in their own list, so it can be cancelled. An offer whose schedule has not been read yet is held back by nothing, as before.

Two gaps around the upgrade are closed. One malformed stored order can no longer stop the migration that dates public orders before the later step removes it. And an order that the release being replaced stores after the migrations have run is left out of every shared read, because it lacks the new figure; its signature covers the older order and could never be filled. Best rates and counts are recounted once for every pair when the new release starts, so a figure the replaced release counted under the old rules does not stand.

A check in the indexer's typecheck refuses a new read that places offers by their term without this rule, unless the read states why it does not need it.

> Caveat: an open offers list asked for without leaving out expired offers, and an app reading offers straight from the chain while the indexer is unavailable, still show such a request; taking it is refused with the protocol's own reason. The maker's own list shows it as open.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4734-untakeable-dated-orders.md sha256=42caf7738252fe5748366977f0cf88d799eced1d3b922d6e11c1d7ddf2ddaedb -->

## Cash-out — a side's collection run by another, into the holder's vault (PR #4944)

A position holder can now allow, for one side of one loan, that anyone run
that side's collection once the loan is repaid. It saves the holder a step
after a repayment: a keeper (or anyone) can run the claim, and the money lands
where the holder's own claim would put it, in the holder's own vault.

The run is the holder's ordinary claim, done for the holder's manager. It pays
exactly what that claim pays and to the same place. The caller names no
recipient, no swap and no route, and is paid nothing. A new event names the
loan, the side, the holder paid and who ran it, beside the side's ordinary
claim event.

The allowance is the side's manager's own step. It names the holder and the
position token as held at that moment, so it lapses as soon as the token moves
(also when it moves away and back). A run uses it up, and the manager of the
named holder can withdraw it at any time, also while the platform is paused or
the feature is switched off.

Only a repaid loan can be collected this way. After a default, a liquidation
or a fallback the holder collects for themselves, so no caller can drive a
claim-time step that would pay it. A run with no allowance in force, on a loan
not repaid, or with the switch off is refused with one named refusal that
gives the loan and the side. A flagged caller or holder is refused. The rule is
vault statements VLT-036 and VLT-046.

The feature has its own ADMIN switch and ships off. Off refuses new
allowances and runs, never the holder's own claim.

Advances #4736. The keeper pass that runs these claims is #4738 (it ships
disarmed).

> Caveat: the switch ships off; the deploy record of the switch and its state at launch is still owed (DPL).

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4736-collection-run-by-another.md sha256=844ef2afbde5667163f8aefe16073f05cae727721a8b0502a9a467b8d28b6867 -->

## Keeper — the collection run for an allowed side (PR #4760)

A holder can now allow anyone to run their side's collection once the loan is repaid (#4736). The keeper backs that step as step 9 of its protocol upkeep pass. It reads the indexer's record of each allowance, and for a repaid loan whose allowance is still in force and whose claim nobody has taken yet, it calls the run. The payout is the holder's ordinary claim, paid into the holder's own vault. The keeper names no recipient, moves no value of its own and is paid nothing.

Every decision is the chain's own. Before it runs a side, the keeper reads the allowance (the holder it names and whether it is still in force), the loan's status, whether the side's claim was already taken, and the chain's switch for these runs. A run counts as done only when its receipt carries that side's own run event. If the holder claims, or the allowance lapses, between the read and the send, the keeper treats it as a race and not a fault.

The step stops reading an allowance once nothing can ever be run for it: the allowance was used, withdrawn or lapsed because the position moved, the claim was taken, or the loan ended in a state other than repaid. A default, a liquidation or a settlement stays the holder's own claim. An allowance on a loan that is still open keeps waiting. The record of where to read from next only moves past an allowance on what the chain's finalized block shows.

The step sends at most three runs a chain each hour, from a starting point that moves each run. It ships disarmed: it needs `CLAIM_RUN_ENABLED` as well as `PROTOCOL_UPKEEP_ENABLED`, and it does nothing on a chain whose switch for these runs is off. The run's log line says so when that is the reason.

Closes #4738.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4738-keeper-claim-run.md sha256=6fb6615fb532dc6d25735eee3984e133d3a105710646439d1c6292abd09527ce -->

## alpha05 — collection by anyone on the loan page (advances #4739)

The loan page now carries the screens for a side's collection run by someone
else (#4736). The holder of a side on a running or repaid loan can allow
anyone to collect that side once the loan is repaid, and withdraw the
allowance at any time. An allowance that lapsed because the position token
moved is said as such, and the holder can give it again.

Another wallet sees a repaid side whose holder allowed it, with the holder
named, and can run the collection. The screen and the review say what the
protocol does: the run is the holder's own claim, it pays exactly that into
the holder's own vault, the runner names no recipient, swap or route, and the
runner is paid nothing beyond paying their own network fee.

The network's switch for this feature ships off. The holder is told when it
is off, rather than the choice being hidden; an allowance already given stays
recorded and the screen says nobody can run it while the switch is off. A
default, a liquidation, a loan in fallback and a side already collected offer
nothing, as the protocol refuses a run on them.

Every step is offered on the protocol's own dry run, re-read each block while
under review, and its outcome is measured from the transaction's own record:
the allowance change, the run, and the side's claim record with what it paid.
The indexer and activity rows for these events were already in place. The
reserve refill screens stay with #4534.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4739-collection-by-anyone-screens.md sha256=d3f04d9fb229449ff85e0b6479ed6b1972f6eec5dd6d7a754d7bc64436433137 -->

## alpha05 — a private order that opens to any wallet, and its place on the offer book (#4810)

A private order made on alpha05 can now open to any wallet after a set wait (1 hour, 1, 3 or 7 days), never at or after it lapses. The review states that time as part of what is signed. When the maker keeps the offer book choice on (the default once a wait is set), a second signature gives the book the maker's consent: the book keeps the order out of every list until that time and then lists it. With the choice off, the order stays link-only, and the review says that anyone holding the link can take it once it opens.

Your private orders now reads the book's status of each such order by its hash: not kept, kept until it opens, listed, or taken off. A kept order the book does not hold can be scheduled there later with the same consent. A scheduled or listed one can be taken off the book. That step is final for the order and removes the listing only: the note beside it says that whoever already has the order can still take it until it lapses, and only the cancel on the chain stops that.

The private link's page states when the order opens to any wallet and, from that time on the chain's clock, offers the review to any wallet but the signer; before it, another wallet is told until when the order is reserved.

Private links and the device's kept orders move to a new format, since every order now carries the taker-list fields. A link of the earlier format says the order was signed for an earlier version and cannot be taken; kept orders of the earlier format are left on the device untouched and counted with the same sentence. The ticket refuses to sign on a deployment that does not yet run the new signed-order format, rather than produce an order the chain would not take.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4810-alpha05-private-open-to-all.md sha256=fe77720550a797d2debd5c308ea4d27a01eec949698b804edd75bd3742ce4aaa -->

## Indexer: the market sweep reads its watermarks once (#4810)

The market summary sweep now reads its three watermarks (the server-time
window, the chain-time window for held signed orders, and the chain's indexed
time) in one statement, and advances its two watermarks together in one
statement. The #4810 chain-time window had raised the sweep from two
statements to five, which left a quiet pass on its 50-query allowance before
the stub heal lanes ran, so a placeholder offer row waited longer to be read.
The sweep now spends the same as before #4810.

The activity statement also records its decision on five newer events (the
term worked out from a due-by date, the collection-run consent and run, and
the grace-period sale order posted and ended): none of them moves an amount
of its own.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4810-market-sweep-one-read.md sha256=534826d38ba865afd047e2517aaee931e704e7e8fcc94b08ca975408218395e0 -->

## A restore accepts everything the services store, and the last backup before the update (#4810, #2197)

The restore checks every row against what the service that wrote it can produce,
and stops when a row does not fit. Two of those checks were narrower than the
services. A signed offer from a smart-contract wallet can carry a signature of
any length, or an empty one when the wallet approved the offer on chain, and
one such offer stopped the whole restore. So did a record of a loan withdrawn
from publication, since that record began to keep rental rows. Both are
restored now. An offer reserved for a named wallet or a list must carry its
maker's signed consent to be listed later, as the service requires.

The rules are now stated once and used by both sides, and each service's own
tests pass every row it writes through the restore, so the two cannot drift
apart unnoticed.

The last backup made before this update can be restored. Its signed offers are
in an earlier format that the contract no longer accepts, so they are left out
and counted, and everything else is brought back. An archive that has merely
lost the list of withdrawn offers is still refused, because which offers their
makers withdrew would be unknown.

The nightly backup now stops when anything it needs cannot be read, instead of
treating it as absent: the list of database updates already made, a table's
rows, or a listed legal document. Each archive also records which updates had
been made, so a later restore can tell a table that did not exist yet from one
that is missing.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4810-restore-accepts-what-is-stored.md sha256=12aa8399a73298494a87a9b8a6cb58aafc7b3857c34117eb679032e9aa7c6f12 -->

## Withdrawn signed offers stay withdrawn after a restore, and the Terms notice counts only offers that can fill (#4810, #4734)

A signed offer its maker withdrew is gone for good. The nightly backup read the
offers and the list of withdrawals one after the other, so a withdrawal landing
between the two could leave both in one archive, and a restore would have put
the offer back in the book as live. The backup now reads tables that depend on
each other at one moment. That covers this pair, a wallet's alert settings with
their per-loan state, legal holds with their audit record, and the failed
transaction record with its position. The restore also leaves out any offer the
same archive says was withdrawn, so archives already written are safe to use.

During an update, the release being replaced can still store a signed offer in
its own older format, which the contract no longer accepts. One such offer used
to make the whole restore stop. The restore now recognises exactly that format,
leaves the offer out, and prints how many it left out and why. A row it does
not recognise still stops the restore.

The notice that new Terms are coming goes to wallets with open commitments. It
counted signed offers nobody could take any more: ones in the older format, and
requests whose due date is now too close for their interest schedule. Those no
longer count. Offers held for a named wallet or a list still do, because that
taker can fill them.

The check that every read of the offer books applies these rules now covers the
keeper as well as the indexer and the agent.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4810-restore-and-terms-notice.md sha256=ed9c97c7c1a147dc83de3f11ab175d8081d874e645e1901456072ccc25f1a45a -->

## A signed offer can be made for a list of wallets (PR #4944)

A maker's signed offer could already be left open to anyone or be made for one named wallet. It can now also be made for a list of wallets: the maker signs a short fingerprint of the list, and a taker shows that their wallet is on it when they fill. The list itself is never stored on the network; only the fingerprint is part of the signed offer.

There is one rule for who may take a signed offer, used by every way of filling one (taking it directly, matching it, and the previews). An offer with neither a named wallet nor a list may be taken by anyone. An offer with a named wallet may be taken only by that wallet. An offer with a list may be taken only by a wallet that shows it is on the list. An offer that carries both a named wallet and a list is refused by name, since the maker's intent is unclear.

Being on the list only answers who may take the offer. Every other check still applies to a listed wallet: the sanctions screen, the Terms, the offer's fill limits and the loan's own opening checks. Once an all-at-once offer has been filled, no other listed wallet can fill it again.

A maker can also run the offer in stages that only widen: first one named wallet, then the list from a time the maker sets, then everyone from a later time. The named wallet may take it in every stage. A listed wallet that tries before the list time is told when the list opens. An offer naming both a wallet and a list without a list time, a list time without both, or an open time not after the list time is refused by name.

A maker who names a wallet or a list can also set a time when the offer opens to everyone. Before that time only the chosen wallets may take it; at and after it, anyone may, read the same way as the offer's expiry. A time at or after the expiry never arrives, so the offer stays for the chosen wallets. An offer that sets an open time but names no wallet and no list is refused by name, so the time has one meaning.

The signed offer's typed shape gains three fields, after the repay-by date: the list fingerprint, the list time, then the open time, so apps, the keeper and anyone signing offers must use the new shape.

Closes #4810

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4810-signed-offer-taker-list.md sha256=f21bccb5c5ce92991d06074233e43e03d8531d3958f560028eb68c6de33a0022 -->

## Indexer, agent and app fixes — who may take a signed order, in stages (#4810)

A signed order can now be reserved for one named wallet, for a list of wallets, or for one then the list then everyone, each stage opening at a time the maker signs. Every off-chain surface that builds, signs, stores or fills a signed order now carries the three new fields (the list's root and the two opening times), and a fill carries the taker's proof that it is on the list.

The indexer's signed-offer intake applies the protocol's taker rules before storing an order and refuses, by name, each form no fill could take: a list time without both a named wallet and a list, a named wallet and a list with no list time, an open-to-everyone time with nobody reserved, and an open-to-everyone time not after the list time. The book holds only orders that become public: it also refuses, by name, an order reserved for a wallet or a list with no time to open to everyone (that is a private order, which travels as a private link), and one that opens to everyone only at or after it ends, by its expiry or its signature deadline.

A reserved order stays out of the shared book until it opens to everyone (migration 0161 records when that is, or that it never is). The shared book, its count of orders awaiting replay, the lend book, the asset depth figures and the market summary leave it out until then, and the market summary picks the order up when its time comes. A read for one maker's orders leaves it out too, since anyone can ask for any maker: the maker's app keeps its own held orders and reads each one's state by its hash.

The book stores a reserved order only with the maker's own consent to publish it: a second signature, over the order's hash, under the network's signing domain, which the indexer checks before storing (an account contract's consent is checked on that network, and a consent that cannot be checked there is refused with its reason). The maker can withdraw a stored order from the book with a signature of the same kind. A withdrawal is final: the indexer drops the order, keeps its hash and the time, and refuses the order if it is posted again (migration 0161). A new status read takes an order's hash and answers whether the book holds it, scheduled or listed (and from when), or withdrew it, and, for an order it holds, whether it is open, partly filled with what remains, filled, cancelled or expired, all judged by the chain time the index holds. The nightly backup and the restore carry the withdrawals.

The lenders' waiting-time figure counts a reserved order from when it opens to everyone, as if posted then. One that filled, was cancelled or expired before it opened never waited in the market, so it is left out and counted on its own line (migration 0162); the connected app states that line when it is not zero.

The connected app and alpha05 sign every new order with no list and fill with an empty proof, so nothing either app creates changes. Both name the six new acceptance refusals; alpha05 gives each its own words.

> Caveat: the typed ABI modules in alpha05 were generated from a local stand-in of the export; they are regenerated from the real export when the contract change lands.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4810-taker-stages-downstream.md sha256=8a6faa21110c05b618722f2813ef2541831d4acc655bcf7043651f133eea407e -->

## Thread — A private order for several contacts in alpha05 (#4811)

A private order on the rate desk could name one wallet. It can now be for several of the reader's own contacts. They tick the contacts, or tick every contact on one of their shared lists at once, and sign once, without gas. It stays one order and one loan: the first of those wallets to take it gets the whole of it, and the protocol refuses any other wallet.

One of the ticked wallets can have the first turn alone, from an hour to seven days, after which the others may take it too. The order can still open to any wallet later, as before. A time that would never come, or would come in the wrong order, stops the ticket with a sentence saying what to change. The review names every wallet and every stage before anything is signed.

The order itself carries one value standing for the whole list, never the list. After signing, the app makes one link per wallet, shown one at a time under the wallet it is for, and each link carries only that wallet's own proof. The page a link opens says when that wallet may take the order and that others may too, without naming them. If the wrong wallet opens it, the page says the link is for another wallet. The page also asks the chain whether the order can still be taken. It says so when the order is already taken, cancelled or lapsed, or when it could not tell, and never calls a closed order open.

The review also says what a link does reveal. Someone holding one can tell roughly how many wallets are on the list, and may be able to check whether an address they already know is one of them. A wallet given the first turn is written in the order, so everyone with a link can find its address.

The wallets behind each list are kept on the maker's device only, with the order, so the links can be shown again. When a wallet is taken off a shared list, the app now asks the chain whether any private order signed on that device can still be taken by it, says so (or that it could not tell), and points to where that order can be cancelled. A signed order keeps the wallets it was signed for.

No change to what moves at a fill or when: nothing is set aside at signing, and a fill draws the maker's side from the maker's own vault, as for any signed order. Advances #4811.

> Caveat: the maker's device is the only place that holds the wallets behind an order's list. If its browser data is cleared, the links cannot be made again; the order still binds until it lapses or is cancelled on the chain.

_Committed 2026-12-22 22:03 UTC (819be97e7)._
<!-- assembled-fragment: 4811-alpha05-private-order-several.md sha256=556eb7d2d655ed21c57a938da89755d684ff8708524e148f451232ba29f2c1ef -->

## Thread — Basket lowest tier in the apps and the activity feed

The lowest liquidity tier an asset may have to be named in a basket is now
shown beside the basket switch. The connected app's Protocol Console has a
"Lowest tier in a basket" row, read from the indexer's settings snapshot or
from the Diamond when the snapshot is missing, with a hint that states the
scale (1 is the thinnest tier, 3 the deepest) and that loans already open
keep every step. alpha05's console lists the same setting under offers.

The setting's change event, which names who changed it, is recorded among the
admin events the activity feed attributes to the person who made the change.

The two refusals the setting adds read as plain text in all ten app
languages: an asset below the lowest tier (the user removes it or picks a
deeper asset), and a value outside 1 to 3 (an operator's mistake).

Advances #4829.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4829-basket-lowest-tier-offchain.md sha256=7a8c4725b546a89a6f5a1849359526bf8ede73e09b3153ee0cdc82ca1d45fc93 -->

## Keeper: the basket steps pass over assets below the lowest basket tier (PR #4944)

Advances #4829.

The contract checks at every basket fill that each asset the borrower pledges meets the lowest liquidity tier allowed in a basket, but neither basket preview reports it. Without a check on the keeper's side, a borrower's basket offer pledging a thinner asset would use a preview and a simulation on every run, each refused.

Before the basket steps start, the keeper now reads the lowest basket tier and the effective liquidity tier of every asset the borrower basket offers pledge, in one read. Both steps, the basket match and the basket slot fill, take their borrower offers through that one filter, so an offer pledging an asset below the tier reaches neither. An asset whose tier could not be read counts as below, the way the contract reads it. If the setting itself cannot be read, both steps wait for the next run instead of guessing. The run's log states how many offers were passed over.

Every basket read the matcher makes may use at most a quarter of the time left in its run. A slow or stuck basket read therefore cannot take the time the ordinary matches, the Auto-lend fills and the rolls need.

The contract remains the judge: this only keeps the steps' preview and send budget for offers it could admit. Both steps are still disarmed behind their own switches, and nothing here moves funds.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4829-keeper-basket-lowest-tier.md sha256=f624ac15887a67b0014ba92c4e555998c0ac1f5c7ca8afa164ed393623116f92 -->

## alpha05 — collecting a basket loan closed in kind

A basket loan whose collateral could not all be sold at a liquidation or default is closed in kind: what the earlier legs raised pays first, the rest of the debt is split leg by leg, the borrower's part of each leg is held for the borrower's side, and the lender's shares stay recorded under the loan until collected. alpha05's claim flow did not know about either part, so it could not show them, measure them, or collect a share a token had refused.

The lender's review now lists each leg's share after its own payouts, worked out the way the contract does (the leg's record less the rest held for the borrower), read from the chain at the review's block. When the record says shares remain but their amounts cannot be read, the review says so and shows no figure. The borrower's review lists each rest held for that side, and a held rest on its own keeps the borrower's payout open, as the contract's close-out rule does.

Each token moves on its own. If a token refuses the move, the lender's claim still completes, the share stays recorded and the lender position token is kept. The position then stays listed on Claims and on the loan page, also after the loan has settled, and its action becomes "Basket collateral still recorded for you": the retry, `claimBasketSlices`, reviewed and checked with the protocol's dry run first, like any claim. Once no share is left recorded, the position token is burned.

The finish card reads the transaction itself: each share handed over and what arrived in the holder's vault, each share a token refused again (stated as still recorded, to collect later from the loan page), and each held rest released. A reviewed share or rest the transaction recorded nothing for is stated as not done. Claim everything leaves basket loans out and names them as collected on their own, because each leg's outcome needs its own card.

Closes #4843.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4843-alpha05-basket-claims.md sha256=14162548abac4e4303ca15c6c58ab01ae55cf657918e0beddd4ade4afaf9de3e -->

## Keeper alerts — sent as data only, Push written by the shared renderer

The keeper no longer writes any alert wording or link of its own. Each of its alert passes (health factor bands, the reminder before a due date, the dated end of a fallback loan, a new version of the Terms, and the protected account alerts) now hands the alert seam only what happened and who should hear of it. The agent writes the chat message from that, as before, and the keeper's alert seam now writes the Push notification from the same message through the shared renderer that the agent uses. So a Push notification follows exactly the same content rules as the chat: at most one view link, on the app's own address from the deployment's configuration, chosen by the kind of alert and never by event data, and no request to sign or connect.

Before this, the health factor alert built its own Push title, body and link from the keeper's copy of the wording, and the other passes built their Push links by hand. Some of those links pointed at the app's home page rather than the page the alert is about. Now every Push link opens the page the alert names, and when the configured app address cannot be linked the notification carries no link rather than a bare path.

A keeper test renders the Push notice for every alert kind the keeper sends and checks it against the shared content rules. The keeper's leftover copy of the health factor wording is removed.

Advances #4889

_Committed 2026-12-22 02:43 UTC (6f7152e74)._
<!-- assembled-fragment: 4889-keeper-alerts-as-data.md sha256=2e7e83189dd1aa7ef69f4daeb0500ac383e1bb2d95d57cd32ec122e2942410e1 -->

## The keeper alerts every protection step (#4890) (PR #4916)

The keeper's protected-account pass now tells the owner of every step of a change to their protected account, not only the request that starts it. It reads the same list of events the app's bell reads and names each step with the one shared classifier, so the chat, Push and the bell agree on what happened: a change asked for, asked again, cancelled, dropped by another step, or in force. That covers a signer change cancelled, a recovery address set or cleared, a clawback, a recovery claim run, an owner replacement completed, the asset access level raised, an illiquid pair consent given or taken back, and a payout paid out in full or in part, with what the recipient measurably received and what stays queued.

A lock, a queued payout with its request code, the first proposal of an owner replacement and a queued gather keep their own alerts. A role change recorded in the same transaction as a more specific step is not sent twice, and when a page of events stops in the middle of a transaction, the rest of that transaction waits for the next run so it is read whole. Only a step that still waits offers the LOCK advice, since nothing is left to stop once a step is done.

A step of the recovery address, a recovery claim or a clawback is also sent to the account's signers and, on a recovered account, to its recovery address in force, as the vault rules ask. These copies are best effort: the owner's alert is never held back by them, and the run's log counts the copies sent and missed.

One moment is still not announced: a recovery address coming into force by its wait alone, which no transaction records. The keeper says a step is in force only when the chain says so, never from the clock alone, so this notice needs a read of the vault's own record at that time and is tracked in #4915.

Advances #4890.

_Committed 2026-12-22 03:14 UTC (173f30edf)._
<!-- assembled-fragment: 4890-keeper-protection-step-alerts.md sha256=c0584e01610723a29db7f3d1c2f7eff8d9237954184ca16f2fb3eb27c5315384 -->

## Agent: every page-facing route is behind the one origin rule (#4911)

The agent's diagnostics record (`/diag/record`) and three public reads (whether the 1inch key is held, whether Push can be sent, and whether passkey sign-up is open) were served ahead of the agent's one origin rule. The reads answered any site, and the diagnostics record answered another site's browser preflight with a success that named no allowed origin, instead of refusing it. Browsers still refused to send, so nothing was exposed, but the routes did not follow the rule every other page-facing route follows.

They now sit behind it. Another site's preflight and request to any page-facing route are refused, the apps we deploy are answered as before, and only the server and embed callers (the Telegram webhook, the keeper's routes and the Frames) are answered ahead of the rule. A test refuses any other route placed ahead of it.

Closes #4911

_Committed 2026-12-22 02:01 UTC (ac4694d2d)._
<!-- assembled-fragment: 4911-agent-routes-behind-origin-rule.md sha256=2d0ed0fe2af1964329b21026372ee2d6ef1f3e0cd491ecccf6a5092c31e319eb -->

## Thread — Keeper: one place builds every chain client (stage 1 of a second read provider) (PR #4925)

The keeper reads each network through a single provider, so when that provider is down or limiting requests, every pass on the network skips its work until it recovers. A second provider needs more than a list of addresses: a pass must not mix one provider's older answers with another's newer ones, and a transaction must not be sent twice because the second provider had not seen it yet.

This is the first of three stages. The keeper's settings can now name several providers for a network, in order, and one module turns that list into a client. Every pass and every host tool that reads or sends on a network's own provider goes through it. The addresses are held inside that module, so no pass can build its own connection, and a check in the keeper's typecheck refuses one that tries.

The module also holds the rules the later stages rely on. A timeout, a failed connection, a rate limit or a server error counts against the provider; the read fails, as it does today, and the next read may go to the next provider. A revert, an empty result or "not found" is the chain's answer and never moves on. A provider whose head falls well behind what the network has already served counts as lagging. A decision can be held to one provider and one block.

Only the first provider in each list is used for now, and that is fixed in code, so behaviour is unchanged for every network. The one visible difference is a new operator alert when a provider refuses the keeper's credentials; it names the network and the provider's position, never its address.

The private submission endpoints, the nonce-check endpoints and the auto-pause second reader keep their own lists. The sending rules and the agreement check for auto-pause come in the next two stages. Advances #4921.

> Caveat: a second provider named in the settings is counted and logged, but not used until the third stage.

_Committed 2026-12-22 05:37 UTC (58e372f92)._
<!-- assembled-fragment: 4921-keeper-provider-builder.md sha256=5512664c42357aa1a1339141e3850754c8f61e5f1fddb7b3541ce94d3ebd5af7 -->

## Thread — Keeper: sending over more than one provider (stage 2 of a second read provider, first part)

Each provider of a network knows only the transactions it was given or has heard of. If the keeper moved to a second provider and simply trusted its answers, it could reuse the number of a transaction still waiting at the first one, and replace it or send the same step twice.

The keeper's sends now follow one set of rules, in one place. A signed transaction that a provider does not answer is handed to the next provider as the very same signed bytes, so a second transaction can never come of it. A provider that refuses the transaction ends the attempt. If the first provider may already have passed it on, that stays the recorded outcome whatever the next one says.

Before choosing the next number, the keeper hands the provider it is now using every earlier send that provider does not show and has not answered for, including one it was asked to take and never answered. Each such number is then held for a minute, and given up only if the send still does not appear. When the send handed over is older than that minute, the keeper signs nothing behind it in that turn: the step waiting may be the same one, so the next run looks again and decides. The number, the gas and the fees of a send all come from one provider, or the send is not made.

The fee relayer follows the same rules. It also no longer treats "no receipt" as proof that a transaction was dropped unless the same provider reported the account's finalized count, so a fee is never released on two providers' mixed answers. The emergency-pause watcher hands an unanswered pause to the next provider at once; it never waits behind an earlier transaction.

Only the first provider in each list is still used, so nothing moves to a second one yet. Three things change today: a send the provider did not answer is given to it again before the next one is signed, the fee relayer holds the number of its own recent send for a minute, and a pass that waits for the keeper's earlier transaction now counts a public send made in the last minute even when the provider does not show it. Private submission is unchanged. Advances #4921.

_Committed 2026-12-22 23:22 UTC (7d999a09e)._
<!-- assembled-fragment: 4921-keeper-send-session.md sha256=08985fb23b82fdb47a108e60afe3d450fb67af1d51d0e4ad0b4526bb5eccd424 -->

## alpha05 — a flagged wallet's refusal is worded for the step it was taken on (PR #4944)

When the protocol refuses a step because the sanctions screen flags a wallet in it, alpha05 showed a text written for matching two parties of an offer. On a withdrawal of a wallet's own lending balance that text made no sense.

alpha05 now says that the screen flags a wallet in the step, and that a flag confirmed earlier still counts while the screen can't be read. Pages that know whose wallet it is keep their own, more exact words.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4944-alpha05-flagged-refusal-text.md sha256=324a311bb9dfa6fda12e7dd8554a41a5651fa69c84d26ac31eef49e2a34ea4da -->

## alpha05 — a flagged wallet is told it can't send a default, a settlement or an exit run (PR #4944)

The protocol now refuses a default and an exit run from a wallet the sanctions screen flags, as it already did for settling an overdue interest period. alpha05's "Run this step yourself" cards didn't know that: a flagged wallet was offered the review, and only the protocol's own check then refused it.

The card now says so up front. A flagged wallet sees that the protocol refuses this step from it and that anyone the screen does not flag can still send it. No review is offered. A review already open reads the wallet's standing again before anything reaches the wallet.

When the screen can't be read, these steps stay open, except that a wallet the protocol had already confirmed as flagged still can't send any of them. The standing payments and the dated finish of a loan in fallback stay open to every wallet.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4944-alpha05-flagged-sender.md sha256=0639e51cc05789a26670dfed3b8c1eaf9dbfa6f169335b1c261f6160697d32f0 -->

## alpha05 — a signed order's end counts its deadline's own second (PR #4944)

A signed order can carry two limits: the offer's expiry, which ends it at that second, and the signature's deadline, which still counts during its own second. alpha05 took the earlier of the two as they stand, so an order limited by its deadline was given an end one second early in its cancel receipt and wherever its end is named. When the deadline fell on the last second of a minute, the page named the minute before.

It now uses the one shared rule the order book already follows, so the time shown is the first second at which nobody can take the order.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4944-alpha05-signed-order-end.md sha256=dea5680ed389c72acc43ea24db616faaf5abb381ec2d2d062b1365dd71c34c37 -->

## Thread — A backup refuses what a restore would refuse, an order's status matches the book, and failing rows no longer hold a queue (#4944 review, advances #4810, #4537)

The nightly backup and the restore script judged an archive by separate rules. With the database's upgrade stopped part-way, the backup reported success on an archive the restore then refused. Both now read one set of rules. A database between migrations stops the nightly before anything is written, the alert says so, and the last good archive stands.

Where the restore would refuse one record rather than the whole shape, the backup still writes the archive, because it may be the only copy of everything else. The report then says it was written but cannot be restored as it is, and names the record without showing its contents.

The status of a signed order could say "listed" for an order the public book leaves out: one signed in an earlier format, or one whose due date had come too near for its interest schedule. "Listed" now means the public book lists it at that moment, decided by the book's own rules. An order the book keeps but will not list is answered as not listed, with the reason: closed, lapsed, earlier format, or too short a term. The alpha05 private order page shows each reason in words.

The indexer re-reads a few rows per run in several places: who holds a basket loan's collateral, offer and loan details, unpublished listings, and whether a settled row still exists on the chain. Rows that kept failing stayed first in line and could hold back every row behind them. Each of these now takes turns: a run starts after the last row tried, stops after a few failures so the next task keeps its share, and comes back to the failed rows on their next turn.

> Caveat: the shared backup rules were tested against the real migrations on a local database, not by a nightly run or a restore on the live one. The first nightly after the backup Worker is published should be checked.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4944-r5-backup-status-turns.md sha256=49fde63234c8db805a9e13fa248c498560b6b0cfd762b77e48e32ef760c1e008 -->

## Thread — Order ends, reserved orders, withdrawn loans and flagged senders (#4537, #4810)

**When a signed order ends.** The contract accepts a signature through the whole second of its deadline, while an offer's expiry ends the offer at that second. The books, the depth and market figures, a maker's order status and the keeper's count of a wallet's open orders each ended both at the same moment, so an order disappeared a second before the contract stopped accepting it. One shared rule now says when a signed order ends, and a check refuses a query that compares a signature deadline by hand.

**A reserved order is signed on its own.** Orders signed together each carry the identities of the others. If one of them was public, any reader could look up the reserved one's status. The indexer now refuses a reserved order that was signed in a set with others, and the restore tool refuses a stored one. No Vaipakam screen signs orders that way.

**How long lenders wait.** A reserved order joins the market when it opens to everyone. The wait figures now judge that by the indexer's own time, as the order book does, rather than the server's clock. An order partly taken by its reserved borrower counts from its opening with what is left; before, that private match removed it from the figures. Only an order used up, cancelled or expired before it opened is listed as ended while reserved.

**A withdrawn loan leaves nothing behind.** When a chain reorganisation removes a loan, its open sale order and its other records are now removed with it, so a new loan given the same number can't show the old loan's sale. Every table that names a loan is listed with what happens to it, and a test fails if a new table isn't.

**A loan page doesn't depend on tables that aren't there yet.** If the indexer were published ahead of its database changes, a loan's page would have failed because the sale-order table was missing. The loan is now served with its sale order left out, which the app reads as not known. A test asks for every public read on the previous release's database and on each step up to today's, and names the few that need the new columns.

**In the app.** The form for a holder's own sale order refuses a zero address as the named buyer, because that would open the sale to anyone. The confirmation names the buyer, or says anyone may buy, and stays open only for the order that was reviewed. A wallet flagged by the sanctions screen is told on the overdue-loan card and on the interest-payments card that it can't send that step and that any other wallet can, and it is shown no button.

> Caveat: withdrawing a signed order from the book still removes it from past lender wait figures. Keeping that history needs a database change and is left for the next wave.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4944-r6-orders-loans-and-senders.md sha256=b0859a1539ef9f3a451412d53518fed7a406de5158f506cc8c5ce5f846c31e15 -->

## Thread — Order times, the nightly backup and the interest card (PR #5001)

How long lenders wait for a borrower is now worked out from the network's own times throughout. When an offer was cancelled, the service used to record the moment it read the cancellation. If it was running behind, an order kept for one person and cancelled before it opened to everyone could be counted as one that had been on the market. The service now records the time of the block that ended the order. If that time is ever missing, no figure is written, because a guess could go either way.

A signed order is valid through the last second of its signature. The order book refused a reserved order that opened to everyone in exactly that second. It now accepts one, by the same rule the contracts use.

The nightly backup made 51 database requests on a full night, one more than the free plan's limit of 50. It now makes 44. It reads the columns of related tables together, and it counts open support tickets from the copy it has already taken.

The interest-payments card now follows the rule the contracts use for who may record a payment while the sanctions list can't be read. A wallet that was confirmed as listed before is told it can't record the payment, instead of being offered a button that would fail.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: 4944-review-7-off-chain.md sha256=d7bdc5cddaa900517b9fbd8ddc6f640edccb9b7baf722a561174d5cae7b77ded -->

## Thread — Contracts CI runs in parallel parts

The contracts check on a pull request had grown past two hours as one job, close to its time limit, and a job that hits its limit keeps none of its work. It now builds once, saves that build, and runs the remaining checks and each group of deploy tests side by side from it.

Nothing is left out. The required check keeps its name and passes only when every part passed, and the list of test groups comes from the same script a deploy machine runs. An operator's own pre-deploy check is unchanged.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: CI-contracts-split.md sha256=96a9c1ce6614b2214cf33d5b5b681d2e370b3388c5a0a96660c9e4a5b9018c54 -->

## Thread — The alert bot's name is kept in the repository (PR #5001)

The "Open Telegram" button needs the public name of the alert bot. That name was set in the Cloudflare dashboard, while the alert service's own settings file listed it as empty. A setting the file lists is written again on every deploy, so the next deploy would have cleared the name and the app would have gone back to asking people to copy a code by hand. The file now holds the testnet bot's name. Mainnet will use a separate bot, so a production settings file must name its own.

The check that every service keeps its dashboard settings on deploy now also refuses a setting listed with an empty value, in any service. The setting must either have its value in the file or not be listed there at all.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: agent-bot-username-in-config.md sha256=dec585173f85d42d92a13fa4949bad6ddd498a66912c12c46620157eb3613427 -->

## Price confidence readings cover every asset the platform lends

An asset earns its confidence tier from hourly readings the keeper records. The keeper now takes readings for the assets people lend as well as those they pledge, and for the assets named in active Auto-lend slots, basket slots included. A step that asks for both of a loan's assets at the top tier can therefore be reached.

Operators can name extra assets for one network only. On a fresh deployment they name the assets that should start earning a tier before the first loan or offer exists. An entry the keeper cannot read is reported and left out.

_Committed 2026-12-22 23:14 UTC (111d92e7b)._
<!-- assembled-fragment: keeper-confidence-lent-assets.md sha256=10724f5f728f41c786ad2e18c89337f3e889ec58fc660dcc4d68e6823ba5fda1 -->

## Keeper: a notice counts as sent only when it arrived somewhere

A keeper notice is now recorded as sent only when Telegram or Push accepted it. Before, a notice that no channel could take at that moment (no chat linked, the chat refusing the bot, a channel switched off) was recorded as done, so an owner who linked a chat an hour later never got it.

This holds for the health factor warnings, the warning before a loan is due, the notice that an automatic step has not run, the notices of a loan in the fallback state, and the alert about announced Terms. An undelivered notice is tried again on the next run for as long as it still applies, with the figures of that moment. A Terms alert that no channel could take is tried again after six hours.

A notice that one channel accepted is never sent again because the other failed. Notices that cannot be delivered do not hold back the others when a run has more to send than its limit. The run's log line counts them apart from the ones sent.

Alerts of protected accounts are unchanged: they follow the event record in order, keep no "sent" mark, and count an alert nobody could receive as not delivered.

No setting changes and nothing new to arm.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: keeper-notice-delivery.md sha256=00c5a918622b22e69703fdc4a2050c1fc1ba73424f2198c5c1b507a07fd3d76a -->

## Keeper: a read left for the next run says why (PR #4922)

When a keeper pass ran out of its read time, the reads it had not finished were logged as a bare "Error", which looked like a provider failure. A check of the keeper machine found such lines on Arbitrum Sepolia for two reads of the matcher pass, with nothing to say whether the provider or the deadline was the cause.

Those reads now carry their reason, so the line says the read was past the run deadline, or still in flight when the deadline came, and is read again next run. A read that came back with no result says that too. Nothing else changes: the reads are still treated as unread for this run, exactly as before.

_Committed 2026-12-22 03:34 UTC (16775a5e6)._
<!-- assembled-fragment: keeper-read-cut-reason.md sha256=0574d66c9ab9350cab8815e4866aa8366800518bbea8d7bfaaac69737170f7b7 -->

## Thread — A price the platform refuses is never read as a healthy loan

The keeper decides which of its steps may close a loan by reading the loan's health factor. When the platform refuses the price behind it, because it is old, disputed, waiting for a second source or no longer has a source at all, the keeper now treats the health factor as unknown and leaves the loan for its next run. The due-date step, the interest sale and the close without a sale all follow this one rule.

A loan that has no health factor at all is still handled by the due-date steps, as before: one whose assets were not priced when it opened, or one with no collateral of its own.

_Committed 2026-12-22 23:14 UTC (111d92e7b)._
<!-- assembled-fragment: keeper-refused-price-unknown.md sha256=e007d45c6807b4f197055e6acef60dee131847a08c825c24bcf14b2e0947a218 -->

## Thread — The keeper counts every send once, and says plainly whether each pass is on

The matcher sends at most a set number of transactions per network each run. That number now covers every stage of the run together: the fresh lane, the ordinary walk, bundles, basket matches, Auto-lend fills and rolls. It counts what was sent, whether or not it landed, because a transaction that reverts costs the same as one that does not. A place comes back only when it is known that nothing reached the network.

A bundled match is measured against the configured gas ceiling at the moment it is sent, a bundle of one pair included. The ceiling is on the gas limit actually sent, and is never above what a network takes in one transaction. Past the ceiling the later pairs wait for the next run, and a single pair that does not fit alone is not sent.

Listing the offer book now leaves time for the reads that follow it. An offer that may pledge several assets, but whose kind could not be read, is walked by no step that run, and the log says how many there were. The lane for new offers takes its share of the time in which pairs can really be queued.

A match run stops at the first answer that holds for every pair: the platform is paused, matching is switched off, or the sanctions screen refuses the keeper or cannot be read.

The keeper reads each wallet's notice choices in one way. If they cannot be read, it sends nothing on that network in that run.

The public keeper health page states each pass's own reported switch, on or off, with when it was reported and by which build. What a pass's steps then did stays on the separate steps page.

A message about a loan's due date is put together from one block, so the plan, the due date and the wallet it names agree with each other. Just before it goes, the loan is read once more. If the position moved, the loan was extended or closed, or a setting changed, the message is not sent and not recorded, and the next run starts afresh.

The notice that an automatic step has not run now says where a refinance stands: no request was posted, the request is no longer open, it cannot be accepted as things stand, or it is open and no lender offer has filled it. Setting refinance limits alone is no longer described as a request waiting for a lender.

_Committed 2026-12-22 23:14 UTC (111d92e7b)._
<!-- assembled-fragment: keeper-w9-review-fixes.md sha256=4111a153a404478f31593720d83cdfae4af6b885b81fcbb9294b805f87b486b3 -->

## Thread — Telegram link shows which account it reaches (PR #4918)

An owner who had linked a wallet to Telegram could not tell which Telegram account the alerts went to, and linking again from the app seemed to happen without any choice of account. The code step now says plainly that a code links the Telegram account that sends it. The app's "Open Telegram" button sends it from whichever account is signed in on that device. To link another account, the step shows the exact message to send to the bot from that account.

The alert service now keeps the label of each chat that sends a link code: the account's @username or name for a private chat, or the group's title. The owner's signed "Check link status" read returns it, with whether the chat is private or a group. The card states it as "Linked Telegram account: …" and adds how to switch. The chat id itself is still never returned. A chat linked before this record existed reads as unknown, and the card says why an alert phrase cannot be set for it.

The card also shows a refusal from Link Telegram, the status check, the test alert or unlink right beside those buttons. Before, it showed far below them, under the alert switches, so a refused link looked like nothing had happened.

_Committed 2026-12-22 03:51 UTC (f4831ee55)._
<!-- assembled-fragment: telegram-link-which-account.md sha256=fc6680013cb11cf07d2d012134611de14138f50cf51f9e82598b51c126ed0014 -->

## Thread — alpha05 knows the due-by term record and the basket match step

The activity page in alpha05 now has words for the record made when a loan's term is worked out from its offer's due-by date. The record is listed as a detail under the loan's start, never as the transaction's headline.

Matching two basket offers is a step the keeper can run. alpha05's "run it yourself" list now places it with the other matching steps, which that list does not offer: matching opens a new loan between two offers, it does not move an existing one along.

Advances #4734 and #4537.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: w9-alpha05-due-by-and-basket-match.md sha256=b4473439299365dc719bf29e344e940e8835b0e4f7ccf5ae32bcaea15109f1c4 -->

## Basket loans: the close follows the same fallback gate as a single-asset loan

When a liquidation or a default of a loan with one collateral asset finds no
working sale route, the collateral is not split in kind at once. The failed
sale is undone and recorded, and only a sale that fails at least ten minutes
after the first recorded failure settles in kind. A loan backed by a basket of
assets now follows the same rule.

Until that time passes, a basket sale with no route for one of its assets
changes nothing: sales of the other assets in the same step are undone too, the
loan stays open, and anyone with a working route can still sell. The same event
and the same read that a single-asset loan uses say when settlement in kind can
open.

An asset with no price cannot be sold at all, so it does not wait: the basket
settles in kind over it as before.

_Committed 2026-12-22 18:19 UTC (10da432b1)._
<!-- assembled-fragment: w9-basket-close-fallback-gate.md sha256=641c11aa8256a7c7bcf6c07b4a5ea285b5fa624641cde1c5e61e18513a7c1039 -->
