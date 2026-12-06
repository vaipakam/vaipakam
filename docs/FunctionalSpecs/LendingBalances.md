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
  An owner's roll permission never grants claims or withdrawals. Returned money
  does not gain a separate automatic re-lending choice merely because that
  choice is planned; the additional choice is not built at this source cutoff.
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
- The limit is on loans actually opened in a transaction, not on sources named.
  Refused sources may be skipped. The network's readable bound uses at most
  eighty percent of its assumed transaction gas capacity and measured base
  and per-fill costs. Defaults are two loans on Ethereum, Base, Optimism, and
  unnamed networks, and five on Arbitrum and Polygon. Governance may lower
  the bound, never raise it above the measured network bound.
- The app reads that bound, states how much one transaction can cover, and
  offers a request for any remainder. An allocation estimate, a market total,
  or a source list is not a guarantee of admission or execution.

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
  a retained figure presented as current. Flash-loan capacity is unavailable
  until that capability and its evidence exist.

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
