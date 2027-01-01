# Release Notes — 2026-12-31

These notes cover the changes merged on 31 December 2026. The main app says more about loans: the loan page states when a sale of the collateral failed, that nothing moved, and from when the loan may settle in kind. Loans backed by several collateral assets, which stay switched off on every network, now show each asset and its exact amount on the loan page, and the screen for accepting such an offer states every figure and checks them again just before signing. A borrower's account statement shows a loan closed by an offset once, with its full payoff.

The keeper reads large offer books with fewer requests, without changing how it reads loans for liquidations, defaults or repayments. Its programs also get a small service of their own that limits each of them to the database tables it uses; an operator still has to switch it on. The deploy steps now ask for no more gas than the networks allow in one transaction, and the rehearsal applies the same limit.

## Thread — The loan page states a failed collateral sale (PR #5343)

When a loan is liquidated or defaulted and every exchange route for its collateral fails, the first failure does not move the loan into settlement in kind. The contracts undo the sale, move nothing, and record that it failed. Settlement in kind opens only if a sale fails again once that record is old enough.

The loan page now tells anyone viewing an active loan that a sale of its collateral failed, that nothing moved, and from when the loan may move to settlement in kind. The time comes from the contract, read at the same block as the loan's status. If the page cannot check, it says so. On a network whose contracts do not have this record, the page shows nothing.

Closes #3538.

_Committed 2026-12-31 05:05 UTC (01df256c8)._
<!-- assembled-fragment: 3538-failed-sale-notice.md sha256=2903fa53ba03ad18b5ee45a00a2c6ebadb496cc59843627ba3d2139af83e1d14 -->

## Thread — The basket acceptance review states every figure exactly (#4537)

The screen that accepts a basket offer now shows the same six-row receipt as the other lending and borrowing reviews: what you receive, lock, may owe and can lose, the fees, and when the loan ends. Every amount is exact. A borrower sees the least that arrives, which is the loan amount less the initiation fee before any discount.

The grace window for the loan's term is shown and read from the network. Signing waits until that read succeeds.

Your agreement covers everything the screen states. Just before your wallet opens, the app reads the grace window, the rate's place against the market average, and the network's own check of the loan again. If any of them differs from what you agreed to, nothing is signed, both ticks are cleared, and the screen shows the new figures. A figure that moves and comes back also needs a new tick.

The review lists each wallet confirmation before the first one: the terms, each token that needs an approval (with a reset to zero counted when one is needed), and the final transaction. When an existing approval can't be read, the count is given as "up to".

An amount with more decimals than its token has is named as that, with the number of decimals the token supports.

In the Offer Book and the guided matches, the security badge now covers every token in a basket. A basket whose assets have not been read yet is marked as not screened. The guided matches also name a basket's assets, and choosing one opens the basket screen.

_Committed 2026-12-31 05:05 UTC (01df256c8)._
<!-- assembled-fragment: 4537-basket-accept-review.md sha256=07f25c7b2d4410a6637c18f3b93aee2bf331b6e665168be957f0bbba0a7ca531 -->

## Thread — The position page states a basket loan's collateral (#4537)

A loan secured by a basket of assets now shows every asset and its exact amount on its own page: in the "Locked" line, in the repayment and early-close confirmations, and in what a claim describes. The page asks one shared rule what a loan's collateral is: one asset, a basket, none, or not readable right now. When it can't be read the page says so and never says the loan has no collateral. Steps that need a single collateral asset (adding or taking back collateral, the grace-period sale and carrying collateral into a refinance) appear only on a loan that has one.

Closing out an overdue basket loan is a separate step on the contracts that this app does not send yet. The close-out card says exactly that in place of a check that never finishes. Baskets remain switched off on every network.

When a basket loan is closed out, shares of the basket are recorded for the lender before anyone claims. The page now presents them as part of the ordinary claim until that claim has run. A separate "try again" step appears only afterwards, for shares whose token refused the move. If the page can't tell whether the claim has run, it says so and offers nothing extra.

A token can charge for being moved, so less than the recorded share may arrive. The confirmation and the claim's notes now say this beforehand, and the result states how much arrived, how much the token kept back, and what is still recorded. The missing part is not recorded for a later claim. No fund movement changed: the contracts already measured the arrival, and the app now shows both figures.

In the basket top-up card, a funding step that is closed for now always has a way back to the other settings, with a retry when the account check failed. Both apps now say an asset's price could not be read when that is what happened, and say that no asset is priced only when every price check answered.

_Committed 2026-12-31 05:05 UTC (01df256c8)._
<!-- assembled-fragment: 4537-basket-position-page.md sha256=3f0389969c274e52a0bc9863f93fd61f3b47c7fec4e1a70bbc3c2f6dd7e1c824 -->

## Thread — A top-up's result is read for its own borrowing (#4537)

When a basket loan's top-up step completes, both apps read the result from the transaction's own record. They now match that record by the borrowing the step named, and by the token for a step that moves tokens. If the step opened a new borrowing, they find it by the loan that joined it. So a transaction that changes two borrowings states each result separately.

When a transaction does not state one clear result for the step, the app says the result is unknown and reads the current settings again.

The list of unused reserves in the main app now says how a reserve comes back: it is released to the vault's free balance first, then withdrawn to the wallet, and a release is refused while the platform is paused or the account is restricted.

No transaction changes, and no funds move differently.

_Committed 2026-12-31 05:05 UTC (01df256c8)._
<!-- assembled-fragment: 4537-topup-receipts-by-borrowing.md sha256=ef73c776d8f44367978c6872ca7b05833d0463457c3c25cb17e88a778b397274 -->

## The deploy asks for no more gas than one transaction may have

Networks refuse a transaction that asks for more than about 16.8 million gas, even when it would use less. Two steps of a fresh deploy read the platform's whole function table and need about 14 million; with the usual safety margin they asked for 18 million, and Base Sepolia refused the first of them. Both now name their own gas, which fits. The part-finished deploy on Base Sepolia is left unused.

The rehearsal did not show this, because its copies of the networks did not apply that limit. They do now.

The six contracts that sit at one address on every test network move on to their fourth planned address, because the third is used up on one of them. The main networks' plan is unchanged.

_Committed 2026-12-31 00:02 UTC (b57594faa)._
<!-- assembled-fragment: 5225-one-transaction-gas-limit.md sha256=01320f5f9ed130e0d61fa1a51f006dfc5d9e5eff9b369533b87335d828c7a438 -->

## Thread — The loan page starts fresh when the network or the wallet changes

What the loan page says about a visit, such as which payout was just collected and how much arrived, belongs to one wallet and one loan. The same loan number names a different loan on each network. The page now starts fresh when the network, the connected wallet or the loan changes.

When basket collateral is collected in more than one transaction, the page adds each transaction's amounts to what it already listed.

_Committed 2026-12-31 05:05 UTC (01df256c8)._
<!-- assembled-fragment: APP-loan-page-starts-fresh.md sha256=aec4ea1a698288d68e8a3157f53a0043b210b0b09b0128d47efb30627b0e49a5 -->

## Thread — The keeper reads large offer books with fewer requests

The keeper matches lender and borrower offers and checks how well each loan's assets can be sold. Both jobs used to ask the network about everything again each minute, so their cost grew with the number of open offers and loans. They now remember what cannot have changed and ask only about what is new.

For matching, the keeper first compares two offers itself and leaves out a pair the contracts refuse whatever the market does, such as two rates that do not meet or two terms that differ. Every remaining pair is still judged by the contracts' own preview before anything is sent. A pair the contracts refused is asked about again after a few minutes, or at once when either offer changes. A sample of the pairs left out is put to the contracts regularly; if the contracts ever accept one, the keeper stops using its own comparison and tells the operators.

A match can also be refused while its transaction is being prepared, after a preview that allowed it. The keeper used to try such a pair again every minute, and the other side of it waited for that run. It now leaves the pair alone for a few minutes; where the contracts confirm that a wallet on the sanctions list is the reason, that wallet's other offers wait too and the other side stays free.

The keeper fits the size of its requests to what the network node answered the last time.

A large offer book is followed through the network's event records and read whole again every fifteen minutes, or earlier when the number of open offers does not agree. A small book is still read whole.

For the sale check, the keeper asks for the largest and smallest test sizes first and stops as soon as the answer is settled. The result is the one that asking for every size gives. The list of assets that loans name is kept between runs and read whole again every fifteen minutes.

None of this memory is used for liquidations, defaults or repayments. Those still read each loan from the network on every run.

> Caveat: a pair the contracts refused for a reason outside the two offers can wait up to five minutes before it is tried again.

_Committed 2026-12-31 05:04 UTC (2fa9611ce)._
<!-- assembled-fragment: keeper-many-open-offers.md sha256=a5b537582c0d2b0e07cddae7881f18547e2b6e053045163b03942ebfbcc4cc19 -->

## Thread — The keeper's programs get their own way to their databases

The keeper, the auto-pause watcher and the safety relayer run on an always-on machine and keep their state in two databases. Until now the machine reached them with an account token, which cannot be limited to those two. There is now a small service of the keeper's own that is bound to the two databases and to nothing else.

Each program has its own token for the service, and the service holds it to a written list of the tables that program reads and writes. A statement outside the list, or in a form the service does not know, is refused before anything runs. Changes to a database's structure are always refused. Taking one program's token away at the service stops that program without touching the machine.

The programs use the service once its address and token are set, and the earlier way until then. If only one of the two settings is present, no database is opened, so a mistyped setting never brings the account token back into use.

The keeper's emergency mode, which keeps liquidations and other closing steps going while a database is away, now also starts when the shared database answers that it cannot take more work.

Each program can count its database requests, and the keeper can tell the operators when there are more than they set. Both are off until switched on. An operator publishes the service and sets the tokens; the steps are in `apps/keeper-db/README.md`.

> Caveat: a pass that starts using a new table needs that table added to the service's list in the same change, or its statement is refused. The keeper's tests check this.

_Committed 2026-12-31 07:49 UTC (e2b0b4aae)._
<!-- assembled-fragment: keeper-own-database-service.md sha256=c253443187a075e1e0e36a3498cf5babfd2d7ac26343090d26912c689178b3fb -->

## Indexer — the account statement states an offset and an unsold lot once, and as received

When a borrower closes a loan by an offset, the statement now takes the whole
payoff from its breakdown: the principal, the interest and any late fee are
one row each for both sides, in whichever order the transaction states them.

When a price source has ended, nobody buys in the last sale and the
collateral goes to the lender's side, the lender's row is what arrived in the
vault. The borrower's row stays what left. If the token refused the move, the
lender's row says that the collateral waits for the claim and gives no figure.

Rows are computed when a statement is asked for, so nothing has to be read
again from the chain.

_Committed 2026-12-31 05:05 UTC (a5f5f3149)._
<!-- assembled-fragment: w10-statement-offset-and-unsold-lot.md sha256=ad0173afb2cb6fad750d9d470c8bd2cb477154279cd591dfd725e24a4b59db1d -->
