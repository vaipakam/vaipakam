# Alpha06 connected app

Alpha06 began as a testnet market and portfolio surface on Base Sepolia.
Its market data and signing coverage depend on the network and deployment.
Use the [December 18](../ReleaseNotes/ReleaseNotes-2026-12-18.md),
[December 19](../ReleaseNotes/ReleaseNotes-2026-12-19.md) and
[December 23](../ReleaseNotes/ReleaseNotes-2026-12-23.md) notes for rollout
context and the shared domain specs for the underlying rules.

## Markets and access

- Market pages compare lending and borrowing by pair, term and annual rate.
  Browsing works without a wallet and does not change the wallet network.
  Market and Orders share a network filter across the served testnets.
  Portfolio and Activity can filter separately. Browser and mobile wallets
  can reconnect a valid session, and disconnect clears the selection.
  Before a signature or send, the app checks the connected account and
  network and asks for a switch where needed.
- Show effective risk, strict mode, consent, required tier and any reported
  access delay. Current Terms acceptance skips repeat signing. A user may
  defer acceptance and retain safety routes. Wallet delegation recognition
  and confirmation stay separate from consent to a loan. Token review names
  the network, known contract and readable decimals. Risk findings and
  coverage limits are disclosed independently of listing status.
- The book shows individual orders and cumulative direct depth by APR.
  The rate gap uses unrounded direct rates. Weighted historical opening
  rates describe past loans. Indicative Auto-lend capacity counts each
  compatible shared balance once and remains separate from direct depth.
  It can include the user's funds, depends on current eligibility and
  provides no reservation or execution promise.
- A fixed term begins when the loan funds. Before native due-by execution
  is supported in Alpha06, a request may restrict fills to the current UTC
  day to land on the selected day. Remaining principal can be drafted
  again after expiry. The Wave 9 release excludes native due-by and basket
  records from execution views and reports omissions. A dated request can
  still be cancelled where supported without copying its stored term.
  NFT collateral and rentals remain separate journeys.

## Review and execution

- Direct fills review actual terms, principal, pledges, fees and earned or
  owed interest. Compatible direct combinations compare up to three offers
  among a bounded set, with weighted APR, per-loan terms and total cost.
  An atomic review signs the necessary terms and simulates the full call.
  A refusal undoes the batch. Separate confirmations can leave earlier
  loans open. Mixed direct and instant fills can create loans outside one
  borrowing. A receipt offers separate grouping when eligible.
- A single consenting instant slot can quote the entire principal at an
  effective minimum rate within the borrower's APR and collateral limits.
  The quote expires after five minutes and does not reserve funds. The app
  rechecks rate, collateral and eligibility before signing. Pledged funds
  can draw eligible vault balance first. Disclose the wallet split and
  measured net credit to the borrower's vault. No keeper is needed for
  this direct instant route. Slot changes clear instant permissions.
- Posting, funding the lending balance and funding reserves present the
  owner's vault commitment. Borrower review shows the lowest liquidation
  threshold and highest liquidation discount being accepted. Each opened
  loan records its own source and limits. A rule's reinvest choice persists
  when money is added. Recorded renewal fields do not establish vault
  enforcement. Standalone or combined routes must pass their own preview.
- Reviews show limits and estimated health at the current price, including
  the effect of changes in collateral and principal. A preview is separate
  from the final terms and result. Use protocol values where measured and
  label any estimate or unavailable figure.

## Portfolio, activity and controls

- Show position roles, current payoff or claim, effective deadlines, held
  payments, earlier sellers' claims and advances separately. Loan review
  shows opening and liquidation limits and refusal reasons. A lender sale
  transfers the whole position and reviews its minimum payout separately
  from a standing sale instruction. Renewal shows both sides' limits,
  funding and refusal, including scheduled-interest ineligibility.
- Pay interest, part principal where allowed, or the full payoff.
  Multi-loan repayment rechecks borrowing membership. Each loan retains its
  own deadline and risk alerts. Vault funding follows holder delay and
  available balance. Funding a reserve does not itself add pledged
  collateral. A ready top-up shows its own estimate and affected loans.
- Batch claim up to eight eligible positions with reviewed ownership.
  Claims settle into the holder's own vault. A later wallet withdrawal has
  its own review and outcome, including queue timing where applicable.
  Existing balances are not a second claim receipt. Adding collateral from
  free funds is a fixed pledge and can draw existing available funds.
  A withdrawal refusal leaves an already completed collection intact.
- Saved contacts are local. One-wallet private offers remain readable by
  anyone with the link and only the eligible wallet may take them.
  Replacing an offer requires confirmed cancellation. Signed contact
  lists can be shared as links or files and imported after reviewing
  authorship and changes. Preserve saved nicknames.
- A recent confirmed receipt may update the submitting tab while indexing
  catches up. Verified wallet reads can replace affected offers and loan
  statuses for a limited time. Unverified orders stay hidden in that view.
  Public history, other wallets and shared depth still rely on indexing.
  A verified recent Base Sepolia transaction can ask for an early scan
  with bounded, deduplicated requests. Market updates fall back to polling.
- Action reminders follow underlying loan, order and protection state.
  The keeper scan time refers to the whole network. Local browser
  notifications require permission and applicable connection context.
  Signed preferences and chat features are limited to supported services
  and networks. See [Alerts](AlertsAndAccountPreferences.md).
