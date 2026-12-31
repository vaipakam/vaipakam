# Activity Statements

This specification consolidates the statement decisions in
[November 30](../ReleaseNotes/ReleaseNotes-2026-11-30.md),
[December 1](../ReleaseNotes/ReleaseNotes-2026-12-01.md), and
[December 2](../ReleaseNotes/ReleaseNotes-2026-12-02.md), 2026.
It complements [public data and diagnostics](PublicDataAndDiagnostics.md).
Approved [canonical sections](../CanonicalSpec/README.md) govern covered rules.
A statement is a record of observed payments and receipts, without a score,
ranking, financial classification, or advice.

## Scope, snapshots, and export

- A statement concerns one wallet, network, and period of at most one year,
  optionally one asset or loan. It is a connected-app read, separate from the
  public feed; nothing lists wallets. The service can answer for a supplied
  address, so this placement is not a privacy or wallet-control guarantee.
  The app selects the connected wallet. The Activity page offers thirty days,
  last quarter, this year so far, last year, or two dates chosen by the user.
  An excessive period is refused before a read.
- One row represents one money event, identifying direction, asset, amount
  where stated, event-time value where known, loan, and transaction. Amounts
  and totals come from the index; the page does not reconstruct missing money
  figures. Every row kind and every reason is readable in all ten languages.
- The first page establishes the snapshot for all further pages and the
  period's totals. A reconnect cannot refresh only the first page behind
  already-shown later pages. Showing a statement explicitly always starts a
  fresh read and clears old pages and a file being prepared for the old read.
- CSV is streamed by the service; JSON joins the same paged rows. JSON reads at
  most forty pages and states when a busy period stopped the file early.
  CSV includes statement-level limitations even when there are no rows. Exports
  preserve safe plain token labels and cannot execute spreadsheet formulas.
- Activity statements and the wallet's own lending-share read share a caller
  budget of 120 requests per minute, separate from other public-read budgets.
  Too many requests is a rate refusal. A missing or unreadable limiter refuses
  service, rather than silently allowing unlimited reads. A download refused
  mid-read currently says it could not be read without identifying the limit.

## Attribution and event-time evidence

- An event's named payer or recipient takes precedence. A repayment by someone
  other than the borrower is charged to that payer. When only a loan is named,
  the side's holder at the event may be derived from recorded ownership and is
  visibly marked Derived. An unresolved same-second ownership tie is marked,
  never guessed.
- Loan opening distinguishes the funding vault's record parties from the
  position holders. Net principal and the initiation fee belong to the
  borrower holder; Full tariff belongs to each consenting holder; principal
  lent leaves the recorded lender's funding vault.
- Rental fees belong to the borrower record whose vault funded the prepayment,
  following recorded handovers or consolidation. A bare transfer of the
  borrower token does not charge its new holder for another wallet's prepay.
  Without readable opening history, holder-based attribution is marked.
- A retired account's holder-derived row states that replacement-manager
  attribution is unavailable and replacement may predate the observed event.
  It cannot identify that manager by reading the token holder alone. An actual
  named payer remains the payer.
- Prices are read at the event's own block, with no substitute from another
  block. After three failed historical attempts the price remains unreadable.
  Earlier events without a captured price are not backfilled into certainty.
  Empty value cells distinguish no price, distrusted price, not recorded, and
  not read yet.
- An event whose amount is not stated has a row with that reason and no
  invented number. A route may therefore have a known movement and unknown
  amount, including opening fees, sale prices, swap receipts, or an estimated
  matcher share when no authoritative event states the payment.
- A token's sender debit and receiver arrival are different facts. Receipts
  use the delivery's measured vault move when available; short arrival is
  explicit. A missing matching move gives an unknown receipt, not the sent
  amount. The sender's row stays at what left its vault.
- Related events are paired by their operation boundaries and transaction log
  order. Equal amounts do not establish that two events belong together. A
  filter to one loan cannot change attribution or omit another loan's boundary
  needed to explain a transaction.

## Counting a movement once

- Interest, late fee, principal, treasury share, and seller claims keep their
  own meaning. Each settlement uses its own interest and seller-payment
  companions, even when a transaction contains several payments, sales, or
  claims on the same loan. An ambiguous pairing leaves the figure unknown.
- An internal match's principal rows exclude the interest already shown by
  that leg's interest booking. The per-part debt and matcher-fee record adds
  no second statement row for the same amounts. The fee is paid on top from
  paying collateral after protecting the lender; it is not deducted from the
  lender's debt recovery.
- Releasing interest held for a selling lender is neither a second payment
  of that interest nor a payment against a past seller's claim. It cannot
  close another claim or reduce another settlement beside it.
- A treasury share parked at a settlement belongs to that settlement's debt
  and fee. Its later release does not charge it again. A parked share from
  another loan in the same transaction is never assigned to this one.
- Seller deductions use only that operation's payments in the same asset.
  A terminal seller close reduces the recovery it actually splits. A close in
  a later transaction leaves the earlier receipt marked as having a seller
  share still open. Gross and net entitlement, payments while open, and a
  terminal close's actual net receipt stay distinct; collateral and lending
  asset amounts are never added together.
- A sale's held-interest release, a zero-interest repayment, a prior partial
  payment, and a later full payment each keep their own boundaries. A loan's
  status event between its breakdown and final close does not lose the
  settlement or attach a seller close to the wrong payment.
- A discounted liquidation or fallback handover uses measured receiver arrival,
  less applicable seller claims in that asset. Collateral left in the
  borrower's own vault after liquidation is not reported as money received.
- An offer's return to a different token holder has a debit from the creator's
  vault and a credit of actual arrival to the holder's. A return within one
  account merely frees its own funds and has no external movement row. A held
  refund is reported when collected, not as delivered at the earlier refusal.
- Lending-balance and reserve movements within the owner's vault and changes
  to borrowing membership, limits, instructions, and offer consent are not new
  external payments. A vault outflow to another account is recorded for both.
  Integrator income belongs to the payout account registered when paid, not
  to an identifier mistaken for an address.

## Totals and the per-loan view

- Totals cover the whole selected period per asset and direction. An unread
  event, missing monetary amount, unsettled seller share, incomplete scan, or
  ownership ambiguity marks the relevant totals incomplete. Silence is not
  evidence that the amount is zero or that a quiet period has complete history.
- The per-loan view names the wallet's sides, known terms, opening time,
  recorded due date, and whether it remained open or how it ended within the
  period. Seller payments and closes stay separate by asset and net payment.
  Missing dates are named as missing.
- It does not reconstruct a held-for-lender balance: several routes change
  that balance without enough historical events. The loan page's current
  chain read is the source for that figure. Historical statement rows do not
  become a binding payoff, claim, or withdrawable balance.
- A quiet period does not require replaying every loan's entire lifetime to
  manufacture a result. Bounded inputs that cannot produce the whole requested
  statement are reported as such rather than returned as a complete subset.

## The wallet's own share of money lent

- This is the selected wallet's own past activity for each lending asset,
  sampled at midnight UTC over the statement period. It is not the market's
  mean daily share, a rate, forecast, recommendation, or ranking.
- Lent is principal still owed on open loans whose lender side the wallet held
  at that sample. Waiting is unfilled lender offers it held, plus its shared
  lending balance only while an eligible active slot can fill and the recorded
  Auto-lend switch is on. Absence of an enabling record counts as off.
- Ranges count their upper amount, collection offers their remaining loans,
  and signed originals once through their valid deadline. Signed Waiting is
  the signed commitment, not proof that it was funded at that sample. An offer's money
  follows its position holder, using the retained historical token identity.
  Slot capital never also backs an ordinary offer in this calculation.
- The share is the sum of sampled Lent divided by the sum of Lent plus Waiting
  over days with either. The page shows the share, both sums, and days counted;
  it never adds different assets. The shared answer check recomputes the result
  and verifies the wallet, network, and period before showing it.
- A day with unread or ambiguous inputs is omitted with its reason. Reasons
  include incomplete indexing, missing opening or offer-token history,
  uncertain ownership, unknown outstanding principal or offer bounds, and a
  missing post-match principal read. No estimate fills an omitted day.
- Principal observed at the end of a match's block already includes a later
  reduction in that block; it cannot be reduced a second time. While older
  event-party recording is incomplete, no own-share figure is published.

## Lender cash-out and account activity

- An advance has a lent row for the slot owner and a received row for the
  position holder, stating actual receipt and its initiation fee. Payments to
  the lender position are recorded gross, with a separate repayment of the
  advance from that payment, or repayment in collateral on an in-kind end.
  A holder's own advance repayment is counted once even if held temporarily
  for its payee. The slot owner's receipt includes the actual interest fee.
- A slot sale states the measured amount reaching the seller; the buyer's
  amount is marked incomplete when event evidence cannot substantiate it.
  A collateral swap records sale and purchase and associates later rows with
  the new collateral asset. Settings, skipped buyers, deferred payout and
  closure records alone do not move money.
- Protection and recovery steps, partial queued releases, withdrawal limit
  notices and signature voids are account activity under authenticated vault
  records. The statement does not add money rows for those notices: the actual
  outflow is counted once from movement evidence. A governance keeper stop
  belongs to protocol administration, not each user's monetary history.

## Measured receipts and repaying from a vault asset

A repayment funded by selling a free vault asset records the asset sold
and the measured proceeds as paired movements. The actual repayment appears
on its usual rows. Surplus remains part of the proceeds and is not a second
receipt. A lender leg identifies principal separately and distinguishes
parked value from delivered value. Release of a parked payment is traced to
its original purpose and reports the amount actually delivered, without
counting the original booking twice. Seller and advance allocations remain
distinct. Same-loan advances keep separate current and historical balances.

## Partial periods and confirmed movements

State which part of a requested period was read. Totals over an incomplete
period are partial and identify the missing scope. For a confirmed vault
movement show the destination when the receipt establishes it. A sale or
listing receipt states an amount only when the transaction evidence
measures it. Otherwise show the unread result and its explorer reference.

## Servicing receipts

A shared top-up records both loans and the amount reassigned inside the
vault once. Returning Auto-lend capital names immediate payment, a queued
withdrawal or money kept free in the vault. Credit actual receipts for
refunds and past sellers. For a partial basket claim list what arrived
and what remains held per asset. A change of terms states whether it was
agreed or automatic and separates payment from the new accrual period.
