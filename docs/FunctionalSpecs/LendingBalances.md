# Lending Balances and Market Figures

This specification consolidates the shared lending balance and lender evidence
in the [December 1](../ReleaseNotes/ReleaseNotes-2026-12-01.md) and
[December 2](../ReleaseNotes/ReleaseNotes-2026-12-02.md), 2026 releases.
It preserves the earlier intent rules in the [platform specification](ProjectDetailsREADME.md).
Approved [canonical sections](../CanonicalSpec/README.md) govern covered behaviour.
A described capability does not establish deployment or keeper activation.

## Capital and terms

- Each lender has one lending balance for each lending asset, in that lender's
  own vault under one reservation. It serves all that lender's Auto-lend slots
  for that asset across collateral pairs. No balance is shared between lenders.
- A slot holds terms, not a separate pot of money: its rate floor, longest
  term, maximum loan-to-value, exposure limit, minimum fill, optional end time,
  and permissions. Registering or stopping a slot does not deposit or return
  capital. Funds remain discoverable and recoverable even with no active slot.
- Adding capital uses permitted free vault balance first and one wallet
  transfer for the rest. No slot needs to exist. Vault protection and Ready
  rules remain applicable; a balance labelled free is not by itself proof of
  authority to commit it immediately.
- Taking back unlent capital releases it as the lender's own free vault balance.
  It does not pay a wallet or open a protected payout. The owner then uses
  Withdraw under the ordinary protection, pause, sanctions, and recovery rules.
  Stopped slots and lending switches cannot strand unlent capital. A recovered
  account's capital can be released by anyone for the recovery sweep.
- A fill draws no more than the shared balance remaining and that slot's unused
  exposure. Slots compete for the same funds in execution order. A lender who
  wants capital available only to one slot must constrain the other slots'
  exposure; the protocol does not earmark a second copy of that capital.
- Takeover, final roll, and eligible held-payment recommit use the same balance.
  Re-lending follows the slot choice described below.
- The number of active slots per lending asset defaults to sixteen, governed
  between eight and thirty-two. Their end windows may span at most four
  distinct closing days, governed between two and four. These bounds limit
  work charged to transactions involving that lender, including repayment.
- Outstanding principal follows the loans a slot currently holds. Partial
  repayment reduces it immediately; terminal settlement and a sale release
  exposure before claim. An incoming takeover adds the outstanding amount.
  Moving a position does not leave the seller's capacity reserved until a buyer
  chooses to claim.
- These balances require a fresh deployment. Existing per-slot capital cannot
  be interpreted as a migrated shared balance without the required deployment.

## Discovery and execution

- Keeper discovery lists funded balances whose owner has an active slot with
  a minimum fill the balance can cover. Each balance's view supplies its slots
  and their current bounds. Keeper planning subtracts every earlier planned
  fill before considering another slot of the same owner.
- Instant borrowing respects the borrower's selected order, including the
  choice between cheapest rates and fewer lenders within a stated rate
  difference. Each alternative replays allocation independently against the
  shared balance, source by source. A slot below its minimum fill is skipped;
  a whole-amount offer larger than the amount still wanted is skipped too.
- Separate network limits govern the loans actually opened and the sources
  named. The December 7 measured bound is one fill on Ethereum, Base,
  Optimism and BNB Chain, and three on Arbitrum and Polygon. Governance may
  lower the fill bound to one, never raise it above measured capacity.
  Refused sources may be skipped, but the candidate list must fit its own
  readable limit. The app reads both limits and the market switch at one
  block, estimates only the sources it will send, states how much one
  transaction can cover, and
  offers a request for any remainder. An allocation estimate, a market total,
  or a source list is not a guarantee of admission or execution.

## Single-transaction lending

- Phase 1 includes flash lending on every launch network; the contract starts
  disabled until explicitly configured. Each owner may consent independently
  for an asset, including before creating a slot. Unlent shared lending
  capital is eligible even when its slots are paused; no free vault funds,
  collateral or reserves are included. Revocation remains possible in a
  pause. New consent and each draw require valid lender acceptance of Terms;
  the borrowing contract is not asked for Terms.
- The lender selects a fee inside governed bounds (zero to 100 basis points).
  Both bounds must be set before enabling the market; launch sets both to
  five basis points. A later change does not reprice an existing consent.
  A new consent waits its minimum age. Positive fees round up to at least
  one asset unit; zero remains zero. The platform's share starts at zero;
  any later share is bounded by the interest fee rate and belongs to treasury,
  not the shortfall reserve. The remaining fee becomes free lender vault funds.
- Only eligible top-tier assets other than VPFI can be lent; both global and
  asset switches, network wind-down, and screening apply. The borrowing
  contract supplies unique willing lenders in its own order within the
  published source limit and fee ceiling. Refused sources are skipped; if
  the exact requested amount is not available, the transaction refuses.
  Principal plus fee must return in full to each lending vault within that
  transaction. Independent vault checks reject short delivery and repayment.
  Other platform actions and reads are unavailable while the loan is open.
  There is no persistent loan, position token, lien or change to lent capital.
  Fresh deployments are required. Alpha05 now reports consent and draw
  eligibility separately and offers reviewed consent changes. See [December 7](../ReleaseNotes/ReleaseNotes-2026-12-07.md).

## Capital waiting time

- Each asset balance reports the amount-weighted arrival time, rounded up.
  Partial spending or withdrawal preserves the time of the remaining money.
  A fill's waiting time is measured from the later of that time and its slot's
  last terms change. New funding and filled-loan records disclose these facts.
  They do not establish queue priority or a promised fill; lender turn-taking
  is not adopted by this record. There is no separate old Auto-lend opt-in
  marker: funded standing slots and their actual consents govern the service.

## Market accounting

| Figure | Meaning |
| --- | --- |
| Set aside | Every lender's balance counted once for the lending asset |
| Available | The ledger's allocation against active slots' remaining room and fill windows, counted once per lender |
| Lent | Outstanding principal, with slot-originated and instant-market portions separately stated |

- Declared exposure limits are not a current capital total. The former
  Declared market figure is retired. A pair retains Lent, without claiming a
  share of a balance that can also serve other pairs.
- Closing-day changes apply on the stated UTC-day basis without requiring a
  transaction. Views state their time basis. Ledger Available can still include
  terms still too new to fill or a balance too small for the slots that retain room;
  only the actual borrow preview answers whether a particular borrow can fill.
- Positions shows a separate asset card for set-aside money not represented
  by listed settings. It explains whether the money is idle or settings lie
  beyond the list's coverage, and offers taking back money not lent. Doing so
  changes no slot and does not end loans already made.

## Rate Desk depth

- The pair view separates slots, on-book offers, and signed offers. Term
  ranges are up to seven days, eight to thirty, thirty-one to ninety,
  ninety-one to 180, 181 to 365, and over 365 days. A slot appears in every
  applicable range up to its longest term, at most 365 days for slot depth,
  and its end window; the same capital
  appearing in alternative ranges is not additional capital.
- Within a pair and range the index counts an owner's balance once, allocating
  it to lowest-rate slots first, respecting minimum fills. The page discloses
  this allocation and that actual fills are first come, first served.
- Fixed-rate rows have running totals and a chart from those rows. Market-linked
  terms appear at their floor as at least that rate, outside the fixed running
  totals. An offer whose link is unknown cannot be presented as fixed.
- Signed-offer amounts are commitments whose money is checked when taken,
  not reserved funds proven available at the displayed block. Each source
  names its indexed block and time, counts lenders and offers
  without listing addresses, and states lag, incomplete backfill, and unread
  source state. Records newer than the completed scan or with an unknown read
  block hold the affected answer back. Oversized books are too large, never a
  partial total. Signed orders awaiting revalidation after a reorg are not
  shown, not counted as zero.
- The page reads pause, Auto-lend, instant-market, and matching switches from
  the chain and refreshes them every minute. It states the instant market's
  blue-chip rule without claiming the view checked pair eligibility. New
  commitments obey the network term cap; a previously listed offer's stated
  exception remains visible where applicable.
- The asset-wide view keeps live chain Set aside, Available, and Lent apart
  from indexed on-book and signed-offer totals. Their times differ, so the page
  never adds them into one available figure. A failed refresh is unread, not
  a retained figure presented as current. Flash-lending capacity is a separate
  measure and is not established by ordinary lending depth. App capacity
  reporting remains owed until its own evidence is provided.

## Historical lending facts

- Pair time-to-fill covers thirty- and ninety-day windows. It shows nearest-rank
  median and middle-half times alongside posted, filled, cancelled, expired,
  still-open, and distinct-maker counts. Filled offers' times never stand in
  for a promise that other offers will fill.
- Both books contribute, with signed originals counted once. Synthetic copies,
  instant and collection slices, self-first-filled offers, sale and refinance
  vehicles, offset offers, and non-token lending legs do not manufacture waiting
  history. Self-first-filled offers have a separate exclusion count.
- Fewer than ten counted offers gives counts only. Incomplete history gives
  neither counts nor times. The index retains cancelled offers posted within
  ninety-one days and states its complete-history floor. A scan behind by more
  than thirty minutes, rebuilding signed state, or a figure over three hours
  old withholds the times. A busy run that cannot read the whole bounded input
  writes no replacement figure. Signed cancellation time is observed time and
  can lag the chain.
- The market's Auto-lend share is per asset across pairs over thirty days.
  Each day samples slot principal and Available with the source block, time,
  and whether the chain confirmed it settled; an estimated reading is not
  presented as confirmed.
  It averages the daily shares, rounding down. Missing days are omitted, days
  with no money have no share, fewer than twenty usable days is insufficient,
  and a latest reading older than yesterday withholds the figure.
- Each answer carries the samples so its share can be checked. These live
  readings cannot be replayed after restore: their history restarts, with
  insufficient activity until twenty usable days accumulate. This mean of
  daily market shares differs from the wallet's ratio of sums in the
  [activity statement](ActivityStatements.md#the-wallets-own-share-of-money-lent).

## Re-lending and waiting balance evidence

A slot's “lend again what comes back” choice permits anyone to roll repaid
money or re-commit eligible held payments into that owner's shared lending
balance. If off, only the owner may do so. A slot without an end date defaults
on and a slot with an end date defaults off. Edits retain the owner's choice
and cancellation clears it. A sold position never rolls. Separate keeper
arming, account restrictions and value bounds still apply.

Alpha05 shows waiting balance and its amount-weighted age, actual flash
eligibility, owner fee and receipts to date and over the last 30 days. The
30-day window ends at the latest indexed chain time. Incomplete history
withholds the sum. Outside-venue holding remains unavailable at this cutoff.
A balance known to have no draws receives nothing while it waits. Consent and
fees are reviewed with no prefilled price or acceptance. The receipt records
what changed and an unread setting is shown as unknown.

## Term flexibility, access, and same-transaction fills

A lender can offer the full term or allow a match at a shorter borrower
term. Direct acceptance uses the lender's full term. A native due-by
request derives its term from whole days remaining at fill. It requires
at least one full day remaining. Its offer end must be set no later than
one day before the repayment date. The request carries either a fixed term
or a date. Editing keeps the date and uses the live whole-day term. When
less than a day remains, the holder can cancel the request. NFT, refinance
and obligation handover offers do not support due-by.
Preview, book, matcher and acceptance use the same cutoff. Show the live
term and review again if it changes. An unread deadline cannot be counted
as a known tenor.

Named takers may take from the first stage. Where a list stage follows,
list members become eligible at its signed time. A public stage widens
access again at its signed time, strictly after the list stage if present
and before the effective end. A named wallet stays eligible as access
widens. A reserved order needs the maker's separate signed publication
consent to enter the shared book. Public discovery and waiting time begin
at the later of the signed public stage and publication. An order that
never becomes public contributes no public waiting time. List membership is proven at the take against the signed
list fingerprint. An unlisted any-wallet link may be forwarded. Review
must reject a tampered, expired or wrong-deployment link. Matching checks
the current holder of the opposing offer, subject to the separate
refinance-creator rule. Withdrawn signed orders stay withdrawn after
service restore. Count currently eligible offers separately from orders
that are only known to exist.

Slot-backed and instant fills may open the loan in one transaction
without persisting a lender offer or minting its offer token. The usual
funding, authority and opening checks remain, and the loan records the
source of the fill. Keeper batches are bounded and distinguish eligibility,
send and confirmation. At the current testnet settings an instant request
can fill at most one lender part on Base or BNB testnet and three on
Arbitrum Sepolia. Show a fresh network limit before confirmation.

## Renewal and withdrawal

The vault tracks each loan or purchased position funded by the balance.
A roll or re-commitment can use only returns from that funding record.
Count principal actually received after token deductions. A refused
delivery counts only on release. Exclude amounts already paid out or
renewed. A sale ends the record, even if the lender buys back later.
Moving between the same owner's slots preserves it. On a discounted
purchase, principal returns the proportional cost and the discount
counts as interest. Advances count as returned principal until repaid
from the lender's funds.

The signed ceiling covers the balance and outstanding loans and advances.
Zero prevents renewal. Check free funds, expiry, the owner's interest
choice and uninterrupted authority since signing. A lock or replacement
invalidates the old permission. Show reinvested and freely available
amounts separately. Keeper economics count only the amount actually
reinvested. A slot funding an advance or buying a loan must meet its
own agreed limits. Its fill preview reports the live admission decision.

Returning lending capital uses Withdraw. Report immediate payment,
a numbered queue entry or release to free vault balance for a locked
or recovered account. Count each outcome once. An average lent share
describes the indexed period and the shared balance behind a slot.
