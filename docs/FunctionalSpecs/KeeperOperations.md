# Keeper Operations Functional Specification

This document describes the intended behavior of the protocol-operated keeper.
It consolidates the operational decisions in the release notes from August 13
through December 3, 2026, while retaining later recorded intent decisions.
The deployment destination incorporates the owner's
October 27 direction: a dedicated Cloudflare database and a separate always-on
keeper VM in Oracle Cloud. This is the required deployment arrangement, not
evidence that the migration has completed.

## Runtime, data, and authority

- The keeper runs on its own always-on Oracle Cloud VM. Its scheduled duties
  do not also run in a Cloudflare Worker. A legacy scheduled invocation does
  no keeper work and reports why it declined.
- Keeper operational state lives in its dedicated Cloudflare database. This
  includes scan progress, pending work, prior acknowledgement attempts,
  health-factor band memory, reward observation work, and the deployment each
  chain's records belong to. Other services must not write that state.
- User-facing records remain with their owning services: alert
  preferences, the inbox, indexed events, and shared oracle and liquidity
  observations. Telegram links, handshake codes, protected unlink requests,
  and LOCK requests live only in the agent's private store, outside shared
  database writes. A dedicated operational database does not turn
  those records into keeper-owned data. A keeper inbox notice must still reach
  the user's shared inbox.
- In ordinary operation the keeper requires both its operational store and
  the shared data it uses to be available. The separate chain-only mode
  follows the limits below. Missing access or required database changes hold the run
  and produce an operator-visible reason. The VM does not silently create,
  copy, or migrate state during a tick.
- Moving state must preserve completed-work and prior-attempt records. A
  verified copy is made while the keeper is stopped, so a restart cannot
  repeat paid acknowledgements or notifications because its memory was lost.
  Retired shared copies are not a fallback source and must not be recreated.
- Access must follow the separation of duties. If the VM's database
  credential can reach more than its dedicated database, that broader access
  is disclosed to operators; a dedicated database alone does not prove a
  credential is restricted to it. The VM administrator's ability to read its
  settings and signing key is disclosed as well.
- The keeper is a convenience service. Permissionless actions remain open to
  other eligible callers, and no keeper schedule guarantees a fill, an
  extension, or a successful liquidation.
- The global keeper pause stops every keeper-role action, including tier
  relays, reward reports, and keeper remittances. Owners, permissionless
  liquidation callers, and the administrator's own remittance retain their
  independent routes. Pausing does not revoke a compromised key: its role
  and remittance designation must be removed before resuming.
- Delegation permits only the actions the position holder granted. Keeper
  approval never permits claims, withdrawals, position transfers, or changing
  the destination of another person's funds. Position ownership and the
  protocol's live authorization rules remain authoritative.

## One runner and safe deployment adoption

- When the keeper is switched on but its signing key is missing or cannot
  sign, the keeper sends no transaction: every on-chain action is held,
  including the on-chain observers. The user notices that sign nothing (the
  health-factor and pre-grace warnings) still go out. Operators are told so once for the whole machine, and again every six hours until the key
  works, rather than finding out from each action's log line. The alert names
  only the kind of problem, never the key. Nothing is said while the keeper is
  switched off.
- Only one keeper runs for a signing key. A lease prevents another
  instance from starting ticks while the first owns the lease. A missing
  identity or unreadable lease holds the tick.
- The lease is kept where only the keeper can write it, never in a store the
  indexer, the agent or the app can write: a service that could write the
  lease could stop every keeper action, liquidations included, by holding it.
  A lease that claims to run longer than any keeper ever takes it for is not
  honoured; the next claim takes it.
- Lease time is judged by the database's clock. Renewal occurs every minute,
  including while a prior pass is running; an unrenewed lease expires after
  ten minutes. A renewal failure is logged and retried. The lease cannot
  cancel work that began before a handover, so operators still stop the old
  runner before bringing up its replacement.
- A slow pass does not start a second copy of itself. Other passes due that
  minute may run, and all sends on a network retain their common ordering.
- Each chain's operational records belong to a specific deployment. Before
  working, the keeper confirms that the indexer has finished adopting the
  same deployment. A disagreement or unreadable adoption state holds the
  tick across chains, including liquidations.
- A deployment change clears only the obsolete state for that chain, verifies
  the reset, and records the new deployment after the indexer has completed
  its own reset. Interrupted resets are retried. Unattributed existing state
  is a reason to stop, not a reason to assume it belongs to the new contract.
- Already-running work checks adoption again before signing or sending an
  alert. A shared-record write applies only if adoption still matches as
  part of that write. A reused loan number must never receive an old
  deployment's transaction or notice.
- Updating or stopping the VM lets work in flight finish. A failed build
  leaves the running release intact. Builds cannot read the keeper's key or
  settings, and the installed release uses its matching service settings.
  A hung stop requires operator action; it is not killed on a timer between
  sending a transaction and recording it.
- The VM installs a release built by CI from the main branch; it does not
  build the keeper itself. Installation requires verified provenance for the
  exact downloaded bundle, this repository's approved build workflow, and
  matching source on main. An uploaded asset alone is not authority to run it.
  Missing verification tools, an invalid attestation, a failed load check, or
  an unavailable bundle leaves the running release intact and states why.
  A merge that leaves the keeper's build source unchanged requires no new
  bundle or restart. The installed service settings belong to that release.

## Fresh decisions, bounded work, and transaction outcomes

- Transactions using one signing account on one network are submitted in
  order. Work on another network is independent. A rejected unsent action
  cannot reserve a transaction number indefinitely; a broadcast whose result
  is unknown must not be replaced as if it had never reached the network.
- Every transaction the keeper sends carries a gas limit above the node's
  estimate by the repository's fixed thirty-percent margin, unless the call names its
  own limit. A node estimates against the latest block with no margin, and
  the transaction mines in a later block, so a call whose cost moves with
  time would otherwise run out of gas at the bare estimate. Unused gas is
  not charged; the keeper's account must still hold the fee for the higher
  limit for a send to be accepted.
- Before the keeper's key signs any transaction, the network it is signing
  for and the fees the node proposed are checked against figures the node
  does not supply. The transaction must be for the network the keeper was
  configured to act on, and its fee per gas, its tip and the most its fee can
  cost (gas limit times fee per gas) must each be at or under that network's
  ceiling. Every network the keeper runs on has built-in ceilings well above
  what it charges in a busy hour; an operator may set others per network. A
  transaction outside them is not signed and not sent, its transaction
  number is released for the next send, and operators are alerted with the
  action and the figure that was over (at most once per network every ten
  minutes), so a genuine fee spike above a ceiling is a decision to raise
  it, never a silent stall. A ceiling that cannot be read holds every send on
  that network and says why. The value a transaction carries is not part of
  this bound: the keeper chooses it, and a paid cross-chain fee has its own
  ceiling. A rollup's charge for posting data to its parent chain is levied
  by the chain outside the transaction's fields and is not bounded here.
- Every pass has a finite deadline. Ordinarily it is the scheduled minute
  plus the pass's cadence, less a thirty-second margin. A send whose queue
  slot or preparation reaches that deadline is deferred without broadcast.
  The next run starts from fresh state. Logs distinguish this from a failed
  transaction and never imply a transaction exists when nothing was sent.
- A pass's reads stop early enough to leave its sends their time: every read,
  of any kind (a view, the chain's clock or id, a simulation), stops at the
  read cutoff, which sits a send reserve before the deadline. A read not yet
  started there is not made, and one still waiting is abandoned. Either way
  the value counts as unread and is read again next run. A pass that reads in
  stages gives each earlier stage an earlier cutoff, so a slow stage cannot
  use the time of the stages after it.
  This covers the reads an action makes just before it sends, its route
  quotes included: a default, liquidation or periodic settlement whose
  checks are not finished by the read cutoff sends nothing that run and is
  tried again on a later one. A scan that runs out of time keeps the loans it
  did read and reports the rest as unread.
  The chain's finalized block, which decides whether a stored floor may
  move, is read under the same rule: when it does not come back in time the
  floor stays where it is until a later run.
- Once a read attempt is abandoned at its cutoff, a late answer must not
  start another network request or quote. A send already started is allowed
  to resolve under its own outcome rules. The active-loan scan has an earlier
  cutoff than the checks it feeds; timely chunks of eligibility answers are
  retained even when another chunk times out.
- Event-ledger duties share one rotation rule: read a bounded page per run,
  rotate above a stored completed floor, and move that floor only past rows
  finished both at the head and at the finalized block, with the row's own
  event finalized. Index reads and progress writes obey the stage cutoff.
  An unfinished write leaves the same work reachable next run. This applies
  to buyback expiry, prepay-sale offers, removed destinations, stranded
  returns, and owed-tier discovery.
- The daily oracle snapshot has a separate deadline one hour before the end
  of the UTC day being captured. It records the day the mined block actually
  filed, reports a different day explicitly, and records no successful
  capture for a reverted transaction.
- Chains run independently. Long lists rotate their starting point between
  runs, including within pages, so a repeated time limit cannot starve the
  same tail. Reading stops early enough to leave time for actions already
  planned. A partial scan is reported as partial and retains its progress.
- Open work stays queued until chain state proves completion. Age, a fixed
  recent-history window, or the size of a backlog cannot erase it. One
  unreadable or permanently blocked item cannot hold up the rest.
- A submitted or mined transaction is not automatically a success. A revert
  is reported as a failure; an unanswered broadcast or missing receipt has
  an unknown outcome until chain evidence resolves it. A later receipt has
  the same status as one seen immediately.
- A transaction that landed stays reported as landed. When the keeper reads
  the chain afterwards to see what the transaction did, and that read fails
  or the run's time runs out, the report still lists the landed transaction
  and says its result is unknown. It never drops the transaction, and never
  presents an earlier reading as the result.
- Operator-managed tuning survives deployment. Shipping a release must not
  silently reset liquidation thresholds, confidence windows, or arming
  choices. Signing keys and settings whose presence enables transactions
  are treated as secrets.
- A chain can be given a private submission endpoint, so the keeper's
  liquidations and sales there are not visible in the public mempool before
  they land. On such a chain every transaction the keeper sends goes through
  that endpoint, because its sends share one nonce sequence; reads stay on the
  ordinary RPC. A failed private send falls back to the ordinary RPC only on a
  chain the operator has explicitly allowed, and then sends the same signed
  transaction, never a second one. Settings the keeper cannot read stop every
  send rather than sending publicly. The keeper remembers, durably, which
  nonce a private transaction holds, so a restart never replaces a private
  transaction that is still pending, and a later run counts a private
  transaction it sent and has not yet seen mined as pending, so it does not
  send the same action again behind it; if it cannot keep that record, it sends
  nothing on that chain. A fallback to the ordinary RPC is a new broadcast and
  is not made once the run's deadline has passed. Each run states every chain's route.
  Which chains need a private route at mainnet is an owner decision (#3408:
  Ethereum and BNB Chain, with Polygon PoS chosen before mainnet; the
  sequencer chains need none).
- A chain's private route may name several endpoints, tried in the order the
  operator wrote them, each with the same signed transaction and a bounded
  time to answer, so one endpoint that refuses or does not answer is not the
  end of a protective send. An endpoint may be a provider's dedicated
  private-transaction method as well as an ordinary submission endpoint.
- On a chain the operator allows a public fallback, a transaction the private
  route accepted but that is still not mined after a stated time (the
  operator's setting, bounded well inside the time the keeper keeps that
  nonce reserved) is sent through the ordinary RPC as the same signed
  transaction, once. A fallback for either reason (every endpoint failed, or
  the accepted send did not land) tells the operator, naming the transaction,
  because the transaction is then public, and does so even when the keeper
  cannot update its own record of the copy. No public copy is sent once the
  keeper may have given the nonce to a later send, nor so close to that point
  that the copy could arrive after it; that point is measured from when the
  nonce was reserved, not from when an endpoint accepted the send. A send that
  reaches it unmined and never copied is reported as such, with its outcome
  stated as unknown, and its record is kept until that report is made, never
  dropped silently; where a public copy was attempted and its answer was
  lost, the report says the transaction may be public. One chain's failing
  RPC never uses up the time another chain's public copies need. A public copy, like any send, is not made once the run's
  deadline has passed. These rules cover every transaction the
  keeper sends on that chain, including the Telegram LOCK and forced sales.
- Error reports, stored failure reasons, and operator alerts remove provider
  addresses and credentials before becoming text. They retain useful refusal
  names and identifiers, so redaction does not hide why an action was skipped.

### Signing ceilings and private-send timing

- Built-in fee ceilings are 20 gwei, a 2 gwei tip, and 0.01 ETH total per
  send on Base and Arbitrum; 30 gwei and 0.03 BNB on BNB; and 300 gwei,
  a 20 gwei tip, and 0.3 ETH on Ethereum. Operators may set per-chain
  overrides. The guard compares fixed bounds, not a second fee source.
- Private endpoints get eight seconds each in configured order. Accepted
  signed bytes are retained in the private database for restart-safe fallback.
  An explicitly enabled public fallback waits 24–180 seconds, default 60,
  then runs on the next minute tick, potentially another minute later.
- The nonce window lasts seven minutes from its durable reservation before
  the first private attempt. No public copy is sent in its last minute.
  Unknown outcomes, including possibly public copies, retain that status.
  Public-fallback alerts name the transaction, at most once per chain per
  ten minutes, while every occurrence is logged. Route reports show provider
  domains and methods without credentials. The recorded testnets have no configured private route; this capability
  requires explicit configuration and its private-state migration before use.

## Liquidation, default, and standing intents

- Liquidation and past-grace default follow the loan's authoritative status,
  effective deadlines, current position ownership, sale holds, and protocol
  previews described in [the platform spec](ProjectDetailsREADME.md).
  Collateral changes invalidate an old quote. A failed or unanswered venue
  lookup is not proof that no venue will quote.
- The keeper must be able to pay for the liquidations it may have to send.
  When the keeper wallet's native balance on a chain falls below the cost of
  a stated reserve of liquidations at the fee a send is prepared at now
  (twenty by default, each assumed to need a generous fixed amount of gas),
  operators are told in the ops chat, and told more urgently, without waiting,
  once it cannot pay for even one. The message states the balance, how many
  liquidations it pays for, the assumptions the reserve rests on and what it
  leaves out (an OP-stack chain's L1 data fee and operator fee). It repeats every six hours
  while the shortfall lasts, and one message says when the wallet has
  recovered with a margin above the reserve, so a balance sitting on the line
  does not alternate. A balance or fee that cannot be read changes nothing
  and is said in the run log; it is never treated as either low or
  recovered. The check sends no transaction and is switched on separately,
  shipping off.
- Illiquid loans and rentals with no collateral have no price-based health
  factor. That is an expected result, not a zero health factor or an RPC
  outage. It does not remove time-based default handling.
- Registered, enabled liquidation routes come from live protocol
  configuration. A venue failure does not authorize an arbitrary recipient,
  swap destination, or weaker repayment protection.
- Matching and standing-intent fills respect solver capacity. Once ordinary
  capacity is exhausted, the pass still considers opted-in intents whose
  priority credit the protocol says would unlock a fill. Each fill is
  previewed, and shared per-run time and action limits still apply.
- The per-run preview budget is shared across offer creators, not across
  offers. Every pair of counterparties (a lender creator and a borrower
  creator in one offer bucket, or a standing intent and a borrower creator) is
  looked at once before any pair is looked at a second time, and the starting
  point moves from run to run. So one wallet posting many offers cannot use up
  a run's previews and keep other people's offers from being matched. Many
  wallets each get their own share; the minimum offer size is what bounds
  that.
- A priority credit is consumed only when a fill would otherwise be refused
  for capacity. It grants no exemption from offer bounds, collateral safety,
  sanctions, or another authorization requirement. If the deployment cannot
  answer whether a credit unlocks the fill, the keeper sends no such fill.
- A partial liquidation is sized from the liquidation threshold recorded on
  that loan. An unreadable loan is left alone. A refused slice is resized
  within the known lower and upper bounds rather than retried unchanged on
  every tick. A slice must cover accrued interest in full; a short slice is
  increased using the refusal's stated repayment and interest due. The keeper
  moves to a split or full close only when no permitted partial slice remains.
  The keeper now attempts partial liquidation throughout the permitted grace
  window. It reads the effective deadlines, outage and late-fee schedule,
  includes the late fee in sizing at the expected landing time (two minutes
  ahead), and skips an unread clock or fee. When grace would end within that
  window, it follows the full route instead. In-term sizing retains its
  existing conservative deductions; the late fee is an additional charge.
- Each split-sale leg must independently clear its proportional oracle floor,
  rounded up, as well as the combined floor. The keeper chooses the best
  qualifying pair only when its improvement justifies splitting. No qualifying
  split means a single-route attempt; a later on-chain refusal can still occur
  because prices move before inclusion.
- The discounted flash-loan route requires the operator's selected-chain
  enablement, a deployed receiver and provider, and the protocol's own switch.
  An empty chain selection arms nothing. Start-up and skipped-loan reports
  disclose missing enablement or infrastructure. The route respects the same
  internal-match priority window as every external liquidation route.
- A discounted run uses the protocol's debt and seizure preview, sells only
  that seizure through a registered, enabled swap venue, and simulates the
  exact call with its real flash-loan fee. The required profit covers the
  keeper's whole transaction fee in principal-token units. An unpriceable fee,
  a refused preview, an unprofitable simulation, or a short token arrival
  prevents the run. Prior profit or collateral cannot subsidize a losing run.
- Offer matching considers each live offer once per run and each eligible
  pair at most once. A maker's own opposite-side offers are skipped together.
  Standing-intent sizing searches upward after a minimum-size refusal and
  downward after a capacity, collateral, or risk refusal; a dust refusal is
  not proof that every larger fill would fail.
- Offers created or re-priced in the last few minutes are looked at first
  each run, once their terms are old enough for the protocol's terms-age
  rule, so a new offer with a resting counterparty is matched on the next
  run. That first look takes at most a fixed minority share of the run's
  previews, matches and time (a quarter by default, never more than half),
  and the rotating walk keeps the rest whether or not the share was used, so
  every pair of counterparties is still reached in turn. An offer gets that
  priority once for its creation; re-pricing it earns it again only after an
  hour, so repeated re-pricing buys no standing priority. One wallet's burst
  of new offers counts as one counterparty, as in the walk.
- Auto-roll is reserved for proceeds worth at least one hundred times the
  complete transaction fee, using protocol prices and every fee component
  the chain charges. An unreadable fee component is not zero. VPFI-principal
  loans, transferred positions, reserved or held proceeds, and other loans
  requiring the ordinary claim are left to their owners and counted as such,
  rather than reported as failed fee estimates.
- A loan carrying open seller-interest claims is left to the ordinary claim,
  even if its current owner sold and later bought the position back. Auto-roll
  must not reinvest interest owed to a previous seller.

- Matching gives each lender-wallet/borrower-wallet pair one preview per
  round in a market bucket; standing intents share the borrower-wallet rule.
  Buckets and starting points rotate and a borrower in flight is excluded
  across lenders. This limits repeated candidates, not multi-wallet Sybils.
- Defaults and liquidation use the published sequencer-recovery deadline.
  Own-funds full and partial repayments remain possible during the recovery
  hour; price-dependent sales wait, and the keeper does not invent an earlier
  grace end from the original term alone.

### Matching across terms and prioritizing changed offers

- Ordinary matching groups by asset pair, not exact term. Equal terms are
  eligible; different terms are previewed only when both offers chose pro-rata
  and the borrower requested the shorter term. The loan runs that borrower
  term. The live contract preview remains binding, so older deployments may
  refuse these candidates without any match being sent.
- A fresh-offer lane considers offers created or repriced in the last ten
  minutes once terms seasoning has passed. It receives at most a configured
  share of preview, match, and time budgets: one quarter by default, zero
  disables it, and one half is the maximum. The ordinary rotating walk keeps
  its reserved remainder even if the fresh lane leaves some unused, and does
  not preview a pair twice in the same run.
- Creation earns one priority turn. Repricing earns another only an hour
  after its previous turn; both lanes keep creator-pair fairness. This memory
  is process-local, so restart may grant one additional recent turn, bounded
  by the same share. No strict chain-level price/time priority is promised.
  On a large book the ordinary walk may take more runs because it retains
  at least one minus that share, not its former entire budget.
- Intent candidates apply their lend-until and pro-rata choices before
  preview. Expiring intent capital is never silently withdrawn or rolled
  past its permissible one-day-loan window. Partial repayment immediately
  reduces the intent's outstanding principal. Recommitting its held payment
  is a separate, explicitly armed duty, not an automatic result of repayment.

### Periodic settlement and in-place extension

- Periodic-interest settlement has its own fifteen-minute duty and ships
  disabled independently of the master keeper switch. It advances a fully
  paid checkpoint without a sale, or quotes exactly the collateral the
  protocol sizes for the unpaid interest. It leaves an unhealthy loan to
  liquidation and a loan past maturity grace to default handling.
- Immediately before sending, it rechecks those conditions and the sale size
  at one fresh block, and simulates the exact settlement. A changed size or
  failed simulation holds the send. A price change before inclusion can
  still cause a revert and cost gas; a preview is not a completion guarantee.
- An in-place extension is considered only inside the protocol's
  [term-scaled window](BorrowingOperations.md#risk-reduction-grace-sales-and-repayment-windows).
  Its new maturity plus grace cannot precede the current grace end.
  An unreadable window holds the loan.
- An extension is sent only when it is funded: the borrower-position
  holder's reserve for the loan plus their other free balance of the
  principal asset must cover what the extension would charge now. A loan
  that falls short is skipped with the three figures named, and a loan whose
  funding cannot be read waits for the next run. This precheck does not yet
  include the added-term initiation fee, so the contract may still refuse
  an apparently funded extension. The keeper cannot describe that gap as a
  reliable insufficient-funding skip.

### Required deployment capabilities

- Served testnets were freshly deployed with the all-waves contracts in
  November. Forced sales always use the protocol's sized, sell-to-need plan,
  and simulate that exact call before sending. The old whole-collateral
  fallback is retired; an unsupported preview sends nothing.
- Extension windows and funding are always read from the protocol. There is
  no keeper-computed interim window or permission to skip the funding check.
  An unreadable answer leaves the loan for a later run.
- Reward day closing uses the one current report format at both ends.
  A missing or unreadable report channel holds the close and identifies the
  affected end, rather than falling back to an older report.

### Liquidity-confidence relay

Anyone can record on-chain depth. The keeper records qualifying readings and
may apply a temporary hold below the earned tier using route or optional
outside-source evidence. It cannot promote the tier. See the canonical
[price specification](../CanonicalSpec/price.md) and the
[confidence and exposure summary](ProjectDetailsREADME.md#settlement-receipts-confidence-and-opening-risk).

## Reward delivery proofs and acknowledgements

- A mirror lands each budget delivery's one day in the transaction the
  delivery arrives in (#2828), so no indexing or proof is left for anyone to
  send afterwards, and the keeper has no delivery-proof pass. A day waits
  only on its own parts arriving.
- A mirror day whose delivered parts disagree on the day's whole never
  opens, and nothing can repair it. Operators are alerted as soon as the
  conflict is recorded, told when the day may be skipped or what the skip
  still waits on, which the keeper reads from the contract itself. Once the
  contract allows it, the keeper skips the day (closing it unpaid on that
  mirror, so later days move again) and then moves whatever landed for it
  into that mirror's recycling pool, until nothing is left. "Nothing left"
  is judged from the day's whole list of landed value, not from one draw
  coming back empty: a draw looks at only part of the list at a time, so the
  keeper first moves past value already spent and draws again, and value
  still waiting for its packet's attestation keeps the day in its work until
  it can move. What was given up
  and what moved is reported from the chain's own records, never from the
  keeper's estimate, and a transaction that landed is always reported, even
  when a read after it fails; the day then stays in the keeper's work. A day that opened before its parts disagreed stays paid
  and is reported as a source fault. A day that cannot be skipped because a
  side whose claims may already have paid carries recycled funding is an
  incident for a person: the keeper reports it and never retries the skip.
  Such a day, and a source fault, leaves the keeper's work only once its
  report has been delivered, so a failed post is posted again. A part that
  lands on such a day later brings it back for another look. This is its own
  pass behind its own switch, shipped off; it pays no fee, and every read
  stops at its stage cutoff so its sends keep their time.
- Each canonical remittance records the destination messenger it was bound
  to. Quoting and sending require a known route before any value moves.
  Replacing a receiver behind the same messenger and replacing the messenger
  itself have different reachability consequences; the route record proves
  only the latter.
- A receipt on the configured destination drives acknowledgement, including
  a delivery that arrived after its reservation was released. Ordinary
  pending acknowledgements have first call on the send budget; late work and
  slow destinations cannot block them or other destinations.
- An acknowledgement without final evidence waits one hour before retry,
  three times the slowest source finality window. An overdue remittance is
  still reported at eight hours; an unknown broadcast is not presumed unsent.
- Acknowledging is armed separately from sending new remittances. An
  acknowledgement only completes a remittance already sent, so an operator
  can stop new remittances, for example to drain them before a fresh
  deployment, while the keeper keeps acknowledging the ones already in
  flight until none is pending. Each switch stops only its own work.
- A missing receipt behind a retired messenger is reported to operators.
  A pending remittance without a receipt after eight hours is reported even
  on an unchanged route. The cause may be manual-execution delay or a
  replaced receiver and is stated as unknown where the keeper cannot tell.
- Reports name destination, amount, age, message identity, original and
  current routes, and any stranded share or compensation gate still held.
  Unreadable values remain unknown. Acknowledgement never proceeds on an
  unread compensation gate or unread attempt history.
- Recovery is an operator decision. Recording an old route does not make
  that route a trusted current peer. Remittance automation stays off while
  an operator temporarily restores an old route to recover a delivery.
- A released remittance is finished only when a current read shows no
  stranded amount and no compensation gate. A missing figure stays unknown.
  Alerts close once current chain evidence establishes completion, without
  requiring a reconstruction or stamping of retired remittance history.

- A remittance refused by the contract produces a per-lane operator alert
  naming the refusal and its figures, repeated every six hours while it
  persists and cleared after the lane next completes. Provider or transport
  failures are reported separately, never attributed to a contract refusal.

## Sending reward budgets

- Each send funds at most one reward day; days that only close and move no
  value may accompany it. A day's budget may travel in several parts, under
  the source-split, whole-day reservation and delivery rules in
  [the tokenomics spec](TokenomicsTechSpec.md#4-platform-interaction-rewards).
  The keeper sends at most one part per mirror per run, respects configured
  limits and live lane capacity, and continues days already partly sent.
- A day remains owed until all of its parts are accounted for. A send is not
  described as covering the day merely because one part arrived. Part sizing
  also follows the current tokenomics requirements for both lane ends and
  avoiding uneconomic small parts; unread capacity does not become infinite.
- Each part is bounded by the source's available outbound room and the
  destination's inbound capacity, rather than the destination's temporary
  remaining room. A non-final part below the configured minimum waits for
  refill; the default minimum is 1,000 VPFI and never exceeds lane capacity.
  The final part is sent even below that minimum. Partly sent days come from
  the public owed-day list and are continued oldest first regardless of age.
  On an older deployment without these reads, each run names the missing
  capability and the limited scan or sizing fallback; it cannot claim that
  old partly sent days are fully covered.
- For each day, the protocol's own verdict distinguishes already sent or
  closed, nothing owed, manual-funding-only, awaiting commitments, short of
  backing, partly sent, and ready. Only outstanding obligations are reported
  as blocked work, with their actual reason. An older deployment without that
  verdict retains a qualified warning rather than an invented explanation.

## Closing, finalizing, and broadcasting reward days

- The daily cycle reports each elapsed day's interest from every reward
  chain, finalizes eligible days on Base, and broadcasts finalized totals
  to their mirrors. The keeper checks every fifteen minutes, catches up
  missed days after downtime, and revisits at least the most recent fourteen
  days. Older held days rotate through bounded work after recent days.
- A chain is worked only after its identity, role, reward clock, pause state,
  and reporting configuration are readable for that run. A clock must be
  known to cover the same UTC hours as Base's. Missing knowledge holds
  irreversible steps and is reported.
- Both ends of the reporting channel must be readable and correctly wired
  in the same run. Base must be confirmed canonical. Expected sources must
  be readable, nonempty, and include Base; the keeper assesses coverage
  chain by chain rather than assuming a report count proves coverage.
- Fresh deployments use the single current day-report format. A mirror's
  close checks its destination against the Base the protocol names at execution;
  incompatible reward clocks do not count toward Base's daily figures.
  Authenticated chain-wide accounting still applies to a late or mismatched
  report. A report received before Base's clock is set remains retryable.
- Every chain the keeper serves runs that one format; the keeper sends no
  older-format report. A close goes out only when both ends of the reporting
  channel are confirmed to carry the current format. An unreadable or
  unsupported channel holds every close and names the broken link.
- Every report or broadcast pays at most its configured per-chain send-fee
  ceiling, defaulting to 0.002 native token. An excessive quote holds the send
  and names both amounts; malformed fee settings hold all affected sends.
  Fee-free finalization can proceed while a broadcast is held. A mirror absent
  from the expected-source list is reported explicitly.
- Finalized days are broadcast to every destination owed them, including
  destinations with standing in the day beyond today's lists. Served
  mirrors are read to confirm receipt. A missing receipt is flagged after
  two hours; a resend after six hours targets only still-missing mirrors.
  An unanswered submitted broadcast counts as sent for the retry interval.
- Completion requires confirmation for every owed destination. A destination
  list change before settling leaves the added work owed. Older deployments
  unable to address a destination separately retain the conservative owed
  state and explain the limitation.
- Notices about chains omitted at finalization use that finalization's own
  evidence. If the keeper never saw the day open, it states the basis it can
  use. Whether a landed report contributed to an already-finalized day is
  not claimed when the protocol cannot answer it.
- Held steps, unread lists, persistent send faults, and pending transactions
  produce standing operations alerts. A failed read cannot clear an alert.
  Deployment or role changes close obsolete alerts with an explanatory
  notice and start work under the new deployment's identity.

- Reward close-out simulates retirement and forfeiture sweeps and sends only
  when the protocol's own progress result says settlement state would advance.
  Preparing records or advancing a cursor can count even with zero value paid.
  It repeats within the run while progress remains; no-progress work costs a
  simulation and no send. All served chains must support that progress result;
  an older shortened result cannot be interpreted as completion.

## Closing out finished reward days

- Every permissionless step that retires a finished reward day, or releases
  value the day no longer needs, has a keeper backstop, so nothing waits on
  someone choosing to make the call. The close-out duty checks every fifteen
  minutes on every chain it serves.
- It proves an elapsed day closed only when the day is reached by both
  interest frontiers and every reward entry covering it has ended. Before
  opening a proof it checks, from its own reading of the chain, that the
  covering entries sum exactly to the day's recorded totals; when they do
  not, it opens nothing and reports the shortfall, because a proof started
  on an incomplete reading could never finish. A day with an entry still
  running is counted as waiting, not attempted. Its own unfinished proof
  for a day is continued rather than replaced.
- However many reward entries cover a day, its proof is reached. A day
  covered by more entries than one run can read is checked, and then
  proven, over several runs: each run carries on from where the last one
  stopped, keeping the day's running sum and the position its proof has
  reached, and never starts the reading again. A day whose reading carries
  on is named on the run's report.
- It finalizes a retired custody era once every day of the era's span is
  proven closed and no staging hold remains on its row, and never touches
  the live era. On a chain with an active reward role it drains the whole
  pending surplus into the live baseline. On a detached chain it leaves the
  pending surplus for the return transport and reports how much waits
  there.
- It parks a transport epoch's remainder once every day the epoch lists is
  proven closed, the epoch's day membership is complete and no staging
  record references it. Releasing a parked remainder stays the
  administrator's acknowledgment; the keeper never makes it, and each run's
  report names every epoch parked.
- It advances a still-open day's transport cursor past an epoch that is
  plainly exhausted: nothing left and unreferenced. An epoch
  exhausted only by its caps is not detected by the keeper; the day's next
  draw passes it.
- On Base, when a remit destination has been taken off the expected-source
  list and the pool room Base held for its abandoned days is not yet fully
  released, it continues that release. It finds the removed chains from the
  indexer's record of removals, but decides from the chain's own record of
  each release. A release that is waiting for an abandoned day to finalize
  costs nothing: the keeper sends only a call that would move the release
  forward, and the run's report names what it is waiting on. A removal is
  treated as finished for good only once the removal itself, and not just its
  release, is in the chain's finalized block.
- It writes each reward reconciliation queue's pending takes into their
  records while any remain, because the administrator's corrections on that
  side refuse until they are written. This moves no value and changes no
  total. It uses only what the run's send budget leaves after the other
  steps. The run's report states how many of its calls landed and the
  pending figure it read before and after them. It does not present the
  difference as its own work, since other payouts can add pending takes, and
  anyone can write them, between its reads. When the read after its last
  call fails, it reports that figure as unread rather than repeating the
  earlier one.
- How long the chain's history grows never stops the duty, and no day, era
  or epoch is ever left out for good. Its work per run is bounded, and each
  bounded read resumes where the previous run stopped, wrapping round, above
  a floor of what is finished for good: the days not yet proven closed are
  read sixty at a time by default, every provable day is read the same way
  for parking, the retired eras not yet finalized are read thirty-two at a
  time, the recorded removals of remit destinations are read a page at a
  time, a day's transport epochs are read a page at a time, and its reading
  of the reward entries starts past the entries that ended before the oldest
  day still open. A day that stays open therefore does not hold back the
  days after it. Where the bound keeps something from being reached in one
  run, the run's report says so.
- None of these steps pays a fee or moves value to the keeper. A paused
  protocol, a missing signing key, an unread value or a Diamond that names
  another chain stops the affected step and is stated in the run's report,
  never treated as nothing to do.

## Recovering deliberately zeroed reward days

- A mirror chain may report a reward day as deliberately zeroed. That day's
  users are owed compensation from Base, and if none comes in time, the day
  is retired as a recorded loss. Each step of that process is permissionless.
  The keeper has a backstop for each one, so a zeroed day never waits for
  someone to decide to make the call. The zeroed-day duty runs on mirror
  chains only and checks every fifteen minutes. It reads sixty elapsed days
  a run by default, resuming where the previous run stopped and wrapping
  round above a floor of days already settled, so a zeroed day of any age
  is reached.
- **Quoting.** Once the day's own interest close has run and its pool stamp
  is installed, the keeper builds the day's compensation quote. It submits
  the covering reward entries page by page, in ascending order, and then
  dispatches the finished quote toward Base, paying the lane fee. Before it
  dispatches, the accumulated conservation must equal the day's recorded
  totals on both sides. A day covered by more entries than one run can
  read is summed and submitted over several runs, each carrying on from
  where the last stopped, so no day is out of reach because it was busy. A day whose quote comes to nothing on both sides is
  resolved as zero and needs nothing more. The fee for each send is held to
  this duty's own ceiling. A send whose quoted fee is above that ceiling is
  refused and stated, and it is tried again on a later run.
- **Lapsing.** A day that is never compensated is lapsed once its frozen
  lapse window has passed. This happens even if no quote was ever sent, and
  the loss is then recorded as a partial figure. The keeper then keeps
  accumulating the day's quote to completion, so the recorded loss becomes
  exact. After a lapse, no quote is dispatched.
- **Short lapsing.** A day that was compensated below its quote on either
  side is short-lapsed once its deadline has passed.
- **Waiting.** A provisional compensation credit waits for its broadcast,
  and a day with no lapse clock waits for one. In both cases the run's
  report says what the day is waiting for, and the keeper does not send
  into a call it knows the chain would refuse.
- **Wedged sides.** Accumulation is permissionless, so a third party could
  move a side's cursor past covering entries that were never submitted.
  When the keeper finds a side whose conserved figure no longer matches the
  covering entries up to its cursor, it raises an operator alert. Only the
  administrator's reset can free that side, and the keeper never attempts
  it.
- Each lapse or short lapse the chain records, whoever made it, is
  announced to operators with the loss it recorded, in VPFI, and again once
  a partial figure becomes exact. A day whose announcement has not gone out
  is kept in view and announced again until it is delivered. None of the
  zeroed-day calls refuses on its own while the protocol is paused, so the
  keeper checks the pause itself and makes none of them while it is set.
  A paused protocol, a missing signing key, an unread value, a
  chain without a live reward role, or a Diamond that names another chain
  stops the affected step, and the run's report says so. None of these
  conditions is ever treated as nothing to do.

## Returning reward VPFI to Base

- Reward VPFI that a mirror holds for Base, and the messages that let Base
  release what it reserved, move only when someone makes a permissionless
  call and pays its cross-chain fee. The keeper has a backstop for each such
  call, so nothing waits for someone to decide to pay. This duty checks
  hourly and pays each fee from the keeper's own key, held to the duty's own
  ceiling.
- **Repatriation.** Only the administrator issues or cancels a repatriation
  authorization; the keeper never does either. For each authorization Base
  holds pending, the keeper sends its instruction to the mirror, executes it
  on the mirror once the mirror's outbound lane can carry the whole amount,
  and, for an authorization the administrator cancelled, sends the mirror's
  cancellation acknowledgement so Base can release the reserved amount.
- **Each message once.** An instruction or acknowledgement is sent once. One
  that has not landed within a day is announced to operators instead of
  being paid for a second time, because a cross-chain message that failed on
  arrival stays there for manual re-execution. A send whose outcome the
  keeper did not see counts as sent, since it may still land; only a send
  that reverted, or that the node refused, is sent again. The keeper stops
  counting a send as made only once the chain's final state shows the
  authorization finished, so a finish that a reorg undoes does not lead to a
  second send. A repatriation the lane can
  never carry, or one the mirror cannot yet fund, is stated rather than
  attempted.
- **One route.** A mirror returns VPFI, and acknowledges cancellations,
  only toward the chain that issued the instruction (#3015), so no caller can
  redirect one. So an instruction the mirror has already recorded is
  executed, or its cancellation acknowledged, toward the issuing Base even
  after the mirror detached and reattached elsewhere. A new instruction is
  different: a mirror records one only from the Base it is bound to now, so
  when a mirror's current Base is not the Base that issued an authorization,
  the keeper sends no instruction for it (the delivery would be refused and
  its fee lost) and alerts operators, because cancelling the authorization is
  then an operator decision. A chain that has become Canonical holds no
  instruction to act on, and is alerted the same way.
- **The right Base Diamond.** Every return names the Base Diamond that is
  meant to credit it: the Base that issued an authorization, the Base that
  remitted a quarantined compensation, or the Base a retired mirror detached
  from. Base credits only a return naming itself. Before sending any return,
  the keeper checks that it serves that Base chain, that the Diamond it
  serves there is the one the return names, and that the Base Diamond's
  return receiver delivers to it. When any of these fails, as after a Base
  Diamond rotation or a mirror that reattached to another Base, the keeper
  sends nothing and alerts operators: the VPFI stays on the mirror, where an
  operator can recover it, instead of travelling to a Base that would refuse
  it. When the keeper cannot make the check (it does not serve Base, or a read
  failed), it sends nothing and says so.
- **Chunked returns.** Compensation a mirror quarantined, and a retired
  mirror's pending surplus, go home in parts. Each part is bounded by the
  sending chain's outbound lane and by the receiving chain's inbound
  capacity where that can be read; where it cannot, the run says the part
  was sized by the outbound lane alone. A part too small to be worth its fee
  that would leave something behind waits for the lanes to refill; the last
  part is always sent.
- Every send that moves VPFI is announced to operators with its amount and
  transaction, whoever made it, including the administrator's own return of
  a released transport remainder, which the keeper never sends. The announcement comes from the chain's own
  record of the send, as the indexer recorded it, not from what the keeper
  saw when it sent: a send whose confirmation the keeper never saw is still
  announced, once it is recorded. An announcement that does not go out is
  posted again on later runs until it is delivered, and those after it wait
  behind it. Base's own authorization count names every authorization, so
  the keeper reads them from the chain a bounded number a run, resuming where
  it stopped above a floor of settled ones. Quarantined compensation, which
  no view lists, comes from the indexer's record of on-chain events, read a
  page a run in the same way. That covers both events that quarantine
  value: an arrival quarantined on landing, and a provisional credit demoted
  by its day's broadcast. No authorization or quarantine is left out for good, however long
  the history grows. Every decision comes from an on-chain read, and the
  keeper's own record of what it sent keeps it from repeating a message
  before the indexer has seen it. A paused protocol, a missing signing key, a
  fee above the ceiling, an unread value or a Diamond that names another
  chain stops the affected step and is stated in the run's report.

### Returning a closed mirror day's leftover

- The return-transport pass has an additional, separately armed step for a
  mirror's delivered reward batches. It reads indexed batches a page at a
  time, verifies on chain that every obligation for the day has ended and
  nothing can claim again, and returns the remaining value only to the Base
  deployment that delivered it. Amounts trimmed by per-loan or daily caps
  remain accounted in that batch until this proof permits return.
- Each part fits the batch balance, its unclassified delivery, and both
  transport lanes. Base must be served, its Diamond must match the issuer,
  and its receiver must deliver there. Unread or mismatched routes hold funds.
- Operator-acknowledged leftovers are left for operator classification.
  Staging references and live stranded-recovery records must resolve first.
  The keeper pays transport fees, announces sends, and requires the return
  pass, this subsidiary step, and its mirror role to be armed. It ships off;
  until arming the leftover remains held on the mirror.

## Claim-horizon and sanctions observation

- The reward heartbeat discovers all unsettled reward entries and touches
  each about every twelve hours, within the maximum seven-day observation
  gap. While the horizon is off it maintains discovery and completes removals
  already begun; it does not invent claimable time.
- Clock time counts only under the claimability rules in
  [the tokenomics spec](TokenomicsTechSpec.md). A pause causes no sends and
  neither raises nor clears heartbeat alerts. Failing entries yield their
  turn so they cannot consume the whole round's capacity.
- Alerts identify refused touches, entries unreached for two rounds, and
  clocks that did not advance across two landed touches. Reports distinguish
  an owner who could not claim from touches that should have advanced the
  clock. The capacity limit of 300 entries per hour per chain, approximately
  3,600 per twelve-hour round, is disclosed when a backlog exceeds coverage.
- The heartbeat also closes out the entries it reads, behind its own switch.
  A closed entry whose remaining window is worth nothing payable is retired,
  which moves no value and only releases the commitments it still carried;
  an entry that retires a day at a time is retired again until it is done.
  The loan of a forfeited entry is swept once for all its entries, sending
  the forfeited reward to the recycle bucket. Either call can make progress
  while moving nothing (a sweep preparing its records or advancing its own
  cursor, a retirement advancing the pricing cursor it depends on), so the
  keeper judges each call by the progress the protocol reports for it, not
  by the amount it moves. A call is sent only when it would make progress,
  and repeated within the run while it still does; a loan whose sweep cannot
  progress yet costs no transaction.
  A forfeited entry stays in the heartbeat's queue until that sweep has
  processed it, whether or not the switch is on, so turning the switch on
  later reaches every forfeited entry already found. A forfeited entry has no
  expiry clock, so any paused-clock or touch report it carried is cleared.
  Each run states
  whether the close-out switch is on, and the form of a value it refuses. The run states how many entries were retired
  and the commitments released, and how much each sweep moved, as reported
  just before each call was sent. A refused call is alerted for each entry
  it covers, naming the call and the reason, until the entry runs clean or
  settles; a call that reverts on chain keeps it open. Every one of these calls is open to anyone, and none moves value
  to the keeper.
- The sanctions-hold pass observes held claimants and advances settlements
  only under the protocol's final verdict. Notices state amounts held, paid,
  or forfeited from the transaction's own evidence. A transaction-wide
  recycle credit is not presented as an additional wallet-specific payment
  when figures overlap.
- Sanctions-hold conditions are delivered as one operator digest per chain,
  with chain-wide conditions first and wallets grouped by reason. Omitted
  chat lines are counted, and every line remains in the journal. A condition
  repeats every six hours while it persists. A failed message records no
  delivery, and a failed read cannot clear the condition.
- A restarted observation chain is reported with its new beginning. An exact
  preceding gap is stated only when observed; an already-lapsed chain reports
  only what is known. Notices are best-effort and cover the claimants touched
  by that run, not every claimant on the network.

## User risk and pre-grace warnings

- The keeper and payment-reminder service use the same Push channel identity.
  The keeper publishes its sending readiness without publishing its key.
  Whole-service Push is available only when both senders can send on the same
  channel. A missing or unreadable keeper record, or one older than fifteen
  minutes, proves nothing about its rail; a payment-only answer states that
  limitation. Skipped sends and failures are counted separately from delivery.
- A withdrawal of a nonexistent indexed loan clears only health-band memory
  learned before that withdrawal under the same deployment. It prevents a
  pending obsolete warning from being posted, but preserves observations of a
  real loan later given the same number. An earlier deployment's withdrawal
  cannot clear the current loan's warning history.
- An auto-refinance borrower inside the day before effective maturity is
  warned even when the order book contains a seemingly suitable lender offer.
  An unfilled offer never proves a refinance will happen. Existing throttles
  still apply, and an active protocol pause holds a warning whose date is
  still moving. An unreadable pause record holds the warning and says why.
- The keeper sends the Telegram half of these warnings through the alert
  service, never to a chat itself (#1722): it says which warning it is (the
  loan, the band and the health factor, or the hours left before grace),
  and the alert service writes it in the owner's language and sends it to
  the chat linked to the wallet then, or answers that none is linked. The
  keeper's own record of which band it last warned about is the only guard
  against a repeated warning; the alert service does not filter them.
  Without a way to reach the alert service the keeper sends no Telegram
  warning, still sends Push, and says so once per run.

## Protocol upkeep outside the reward system

- Protocol upkeep checks seven permissionless steps every hour: buyback
  expiry, tier-LTV refresh, prepay sanctions sync, owed tier pushes, tier
  exclusion refresh, reward-index compaction, and sanctions-registry refresh.
  All seven require the master keeper switch and the protocol-upkeep pass
  to be armed. Buyback expiry and tier-LTV refresh arm together with that
  pass; the other five also require their own subsidiary switches. Every
  step has its own send share, independently of those activation gates.
- A buyback intent that has passed its expiry while still pending is rolled
  back, so the unfilled part of its reservation returns to the spendable
  buyback budget and its allowance and commitment slot are released. The
  keeper finds intents from the indexer's record of commitments, but decides
  each one from the intent's own on-chain record and the chain's own clock.
  An intent that is still live, filled or already expired is left alone.
- The per-tier loan-to-value cache is refreshed from the peer protocols
  before it can lapse; a cached tier stops counting after fourteen days and
  the tier's default, clipped to its governance ceiling, applies instead. The keeper first previews the
  refresh and sends it only when it would write a tier whose value changes,
  or one cached long enough ago to need renewing, so a chain whose peers give
  no reading costs nothing. Each tier the refresh rejects is reported with
  the protocol's own reason. Nothing is refreshed while peer readings are
  paused.
- The default renewal age is one week, leaving one week before a cached tier
  lapses. If the connection cannot simulate the refresh and show what it
  would write, the result is unread and no refresh is sent.
- Neither step pays a fee or moves value to the keeper. The keeper works a
  chain only when its connection answers for that chain, and a value it
  could not read stops the affected step and is stated in the run's report.
- The upkeep pass bounds its sends per chain per run, and each of its steps
  (these two, and the sanctions, tier and reward-index steps below) has its
  own share of that bound. A long backlog in one step therefore cannot take
  the sends another step needs in the same run; a step that reaches its
  share stops, the run's report says so, and the rest waits for the next
  run.
- Where a step works through a list of candidates and cannot send to all of
  them in one run, it starts at a different place in the list each run, so
  the candidates at the end of a long list are not skipped run after run.

## Committing flagged prepay-sale recipients

- A prepay sale pays its recipients inside the marketplace fill. The fill's
  own recipient screen reads the sanctions oracle, so during an oracle
  outage it cannot tell a flagged recipient from a clean one, unless that
  recipient is already in the protocol's fail-closed registry of confirmed
  flags. The protocol offers a permissionless sync, by loan and by sale
  offer, that commits any recipient the oracle confirms flagged to that
  registry and cancels the listing. Without a caller nothing commits the
  flag. The keeper is the caller.
- It checks every hour, on every chain it serves that has a sanctions oracle
  set, as a step of protocol upkeep that is armed on its own. Without an
  oracle no address can read as flagged, and the report says so.
- It reads the live listings and, for each, the exact recipients the sync
  would screen, from the protocol's own read of that set. Loans are read a
  window of the active list at a time. Sale offers are nominated by the
  indexer's record of listings posted, and each is decided from the
  protocol's own record. It screens each recipient and calls the sync only
  for a listing with a recipient that reads as flagged. The protocol then
  decides: it re-reads every recipient, commits only a confirmed flag, and
  cancels only then.
- Each recipient is screened by the protocol's own three-way read, the one
  the sync acts on: clean, flagged, or not answerable. An oracle that cannot
  answer for a recipient is never read as clean. A listing with no flagged
  recipient but one the oracle could not answer for is reported by name as
  not screened that run, so an outage cannot show up as "nothing flagged".
- Its reads stop in time to leave its sends their time. Each read stage,
  the oracle setting and the loan window included, stops at its own cutoff,
  whether the read has not started or is still waiting.
- Each sync that lands is reported as having cancelled its listing or as
  having left it live. A listing left live means the protocol found no
  confirmed flag at that moment. A listing whose recipients all read clean
  costs reads, not transactions. The keeper pays only gas and moves no
  value.

## Delivering owed tier pushes

- Base carries a user's effective discount tier to each mirror chain inside
  the user's own action. A mirror lane that cannot be paid or reached then
  stays owed, and the protocol says so with a deferral record naming the
  user, the lane and the reason. Anyone may deliver an owed push later.
  Without a caller nothing does, and the mirror keeps the tier it last
  received until the user's tier changes again. The keeper is the caller.
- It checks every hour, as a step of protocol upkeep that is armed on its
  own. The indexer's record of deferrals nominates the users; each is
  decided from the protocol's own record of which lanes are owed and when
  the protocol's broadcast budget may next pay each one.
- The keeper attaches no value of its own. So it calls the delivery only
  for a user with a lane the protocol budget may pay now and whose quoted
  fee the budget still covers, counting what earlier deliveries in the
  same run actually spent: a delivery that sends no lane holds back no
  later user. Users are tried from a point that moves each run, so one
  whose delivery keeps failing cannot always go first. A user whose owed
  lanes all wait on spacing, or on a budget that cannot cover them, is
  reported as waiting, with why, and costs no transaction.
- A user whose status lists no lane at all is reported as not known: the
  protocol gives that answer both where no lane is configured and where
  the destination list could not be read, so it is never counted as owed
  nothing.
- The delivery spends the protocol broadcast budget: each lane delivered
  pays its cross-chain fee from it, under the protocol's own rule (a push
  that lowers a lane's tier at once, any other at most once per spacing
  window per lane). The report names each lane delivered and each lane
  left owed with its reason, from the transaction's own records, and a
  delivery that found every lane already delivered by someone else as
  exactly that, never as lanes left owed. A record
  of a deferral is passed for good only once the finalized chain shows that
  push delivered, superseded, or no longer owed.

## Keeping each loan's fee-tier exclusion derived

- VPFI held in one wallet's vault but owed to another (a closed loan whose
  position changed hands, or a loan's fallback custody) must not count
  toward the vault owner's fee-discount tier. The protocol derives that
  exclusion from the loan's own state at every event that changes it, and
  offers a permissionless refresh that re-derives it for any loan. A loan
  that was already closed when the rule was installed passes none of those
  events again, so only the refresh brings it into line. The keeper is the
  caller.
- It checks every hour, as a step of protocol upkeep that is armed on its
  own. It reads a page of every loan the protocol has created, of any status,
  from a position that moves each run and starts over at the end of the
  range.
- It previews the refresh for the whole page and calls it only for the loans
  whose exclusion the preview shows would change. A page with nothing to
  change costs one preview and no transaction. A loan the refresh would
  leave as it is is never sent.
- A page is passed only once it is settled: previewed with nothing due, or
  refreshed and landed. A page the keeper could not preview, or whose refresh
  was refused or did not land, is read again the next run. Each side the
  refresh re-derived is reported with the wallet charged and the amount
  excluded, from the transaction's own records.
- The keeper pays only gas and moves no value.

## Keeping reward-entry indexes to unsettled entries

- Each wallet's list of reward entries is meant to hold only the entries
  still to settle, so a claim and the Claim Center's countdown cost what the
  wallet has live, not its whole history. A settled entry leaves the list
  only through the wallet's own claim, which retires a bounded number of
  positions, or through a permissionless compaction that moves no value.
  Entries settled any other way (an expiry, a forfeit, a retirement of an
  entry worth nothing) stay until one of those runs. The keeper is the
  caller of the compaction.
- It checks every hour, as a step of protocol upkeep that is armed on its
  own. Every reward entry belongs to a loan party, so the keeper reads a
  slice of the chain's loan parties (every lender and borrower, and every
  wallet that ever held a position) from a position that moves each run.
- For each party with entries it previews the compaction on the current
  state and calls it only where the preview would retire at least one
  entry, and only while the call's own simulation still would. A party whose
  list holds nothing settled costs reads, not a transaction.
- One call examines a bounded number of positions from the start of the
  list. A party whose list is longer than that and whose examined positions
  hold nothing settled is reported by name as beyond one call's reach, never
  as clean.
- A party due a compaction that was not sent or did not land is read again
  the next run. The keeper pays only gas and moves no value.

## Keeping the sanctions registry in step with the oracle

- The protocol keeps a record of wallets an authoritative oracle read has
  shown flagged. It is consulted only while the oracle is set but cannot
  answer, and then it decides: a recorded wallet cannot move a position, is
  refused as a recipient of payouts, sale proceeds and keeper rewards, and
  has its close-out proceeds frozen; a wallet not recorded passes. So the
  record must follow the oracle while the oracle answers. A wallet flagged
  that no other path recorded would pass through an outage, and a recorded
  wallet the oracle has since cleared would be refused through one. A
  permissionless refresh copies the oracle's answer for one wallet into the
  record; it cannot record anything the oracle does not confirm, and it is
  refused while the oracle cannot answer.
- The keeper's sanctions observer for rewards also writes this record, but
  only for loan parties, only while that observer is armed, and not while the
  protocol is paused. The sale-recipient sync records only a flagged
  recipient of a live listing and never clears one. Neither covers every
  wallet whose record matters, so the keeper also refreshes the record as its
  own step.
- It checks every hour, on every chain with a sanctions oracle set, as a step
  of protocol upkeep that is armed on its own. Without an oracle the record is
  not consulted and the report says so.
- The wallets it screens are those the chain's own events name as ones the
  protocol deals with: every vault owner, every recipient of a position,
  every recipient of a protected payout, every keeper paid a keeper reward,
  and every wallet anyone has refreshed. They are read a page of events at a
  time, from a position that moves each run and starts over at the end. No
  wallet is ever passed for good, because an oracle's answer changes without
  any event on the chain.
- For each wallet it reads the protocol's own three-way answer (clean,
  flagged, or not answerable) and the record together, and calls the refresh
  only where they disagree: flagged and not recorded, or clean and recorded.
  A wallet the oracle cannot answer for is not sent, and is counted as not
  screened that run, never as clean. Each refresh is simulated first, and
  the report names each wallet recorded or cleared, from the transaction's
  own records.
- A wallet the protocol has never dealt with, such as an address a vault
  owner pays for the first time, is outside what the keeper can screen in
  advance; through an outage it passes unless some earlier read recorded it.
  This is the protocol's stated outage rule, not a gap the keeper closes.
- The keeper pays only gas and moves no value.

## Listing NFT collateral during grace

- While a loan backed by an NFT is in its grace window, anyone other than the
  borrower-position holder may put the collateral up for sale at the protocol
  floor: the asking price that pays the lender and the treasury what they are
  owed plus the configured buffer. Without a keeper nobody makes that call,
  the grace window passes unsold, and the lender takes the NFT in kind at
  default even when a buyer at the floor existed. The keeper makes it.
- It checks every minute, on every chain it serves, because the shortest
  configured grace window is six hours and every minute of it without a floor listing is
  a minute a buyer cannot take the NFT.
- It works only loans whose terms allow a prepay listing, whose collateral is
  an NFT and whose principal is a token, and whose borrower has not opted out
  of auto-listing. Whether a loan is in grace comes from the loan's own
  deadlines, pause credit included, against the chain's clock. With no
  listing up it posts one at the floor; a listing above the floor, or built on
  amounts that have since grown, is moved down to it. A listing already at or
  below the floor on current amounts is left alone.
- The price is always the protocol's floor at the moment the call lands; the
  keeper never chooses one. Each listing is reported with its asking price,
  and each loan the protocol declines is reported with the protocol's own
  reason and tried again later.
- Nothing is listed on a chain where prepay listings are switched off or no
  buffer is configured, and the report says so. The keeper pays only gas and
  moves no value to itself. It does not withdraw a listing once grace ends;
  the default that follows is a separate duty.
- The duty tries at most six loans per chain per run. Active-loan windows
  rotate, so a busy chain can take several runs to reach a loan; a minute's
  schedule is not a promise that every eligible NFT is listed that minute.

## Position upkeep: daily rental deductions

The daily rental deduction has a keeper runner (owner
decision on #3097, November 4), checked every hour on every chain the keeper
serves. Each ships switched off behind its own flag.

- **Daily rental deduction.** An NFT rental is prepaid: the renter's vault
  holds the whole rental plus a buffer from acceptance. Each elapsed rental
  day is meant to move one day's fee out of that prepayment to the current
  lender-position holder, less the treasury's share at the loan's own
  snapshotted rate. The deduction that uses the last agreed day closes the
  rental as repaid and leaves the buffer to the renter. Without a keeper the
  lender is paid only when the renter repays, and a rental whose days are all
  used is never closed. The keeper makes the call.
- The keeper deducts a day only when the loan's own record shows one is due:
  an active NFT rental, a whole day since its last deduction, an agreed day
  still unused, and a prepayment that covers the day. It never charges a day
  past the agreed term: rent past maturity is the late fee's concern, never an
  extra rent day. It never touches a loan whose deduction clock is behind its
  start, because there each deduction would charge a day without counting it.
  It deducts at most one day per loan per run, so a rental several days behind
  catches up a day an hour.
- The contract also refuses a deduction after all agreed days have been paid
  or when its clock is earlier than the rental's start. A rental prepaid in
  full by a partial payment does not acquire another rent day or an automatic
  maturity close: the borrower closes it, or it defaults after grace. The
  keeper's prefilter preserves those same limits.
- Each deduction is reported with the fee the chain recorded for it, and
  with whether the rental closed, read from the loan's status afterwards for
  every deduction (another caller may have taken a day in between, so the
  keeper's own count of days is not what decides it), or as unknown when that
  read could not be made. A rental held back on its own record is reported
  with why. The renter, the lender and the treasury are the only parties
  whose balances move; the keeper pays only gas and receives nothing.
The treasury-funded fill and fallback buyout are removed on fresh deployments.

## Tearing down expired listings and intents

- Three things can outlive their use and keep holding a position until
  someone clears them: a prepay listing nobody filled once its loan's grace
  window has ended, a lender's sale listing that has expired on a live loan
  or still stands after the loan closed, and a swap-to-repay intent past its
  order deadline plus the borrower's own cancel grace. Each teardown is open
  to anyone and moves no value. Every hour, on every chain it serves,
  the keeper finds the ones that are due from the chain's own records and
  clock, asks the protocol whether each teardown would succeed, and sends it
  only then, a few per kind per run. During a loan's grace window a prepay
  listing is left to the grace auto-list duty, so the two never act on the
  same listing. Each teardown is reported from the protocol's own record of
  it. The duty ships switched off behind its own flag and pays only gas.
- Once a position changes hands, every flow bound to it that the former
  holder started can never complete: a prepay listing, a swap-to-repay
  intent, a preclose offset, a lender's sale listing, and a refinance request
  (which also ends when a later request replaces it). Anyone may clear such a
  flow at once, with no window to wait for, and the refund of anything it
  locked goes to whoever posted it. The same hourly duty clears them. It
  finds them with the protocol's own answer to whether a flow's route is
  dead, so a flow that is still live costs nothing, and it still asks the
  protocol whether each teardown would succeed before sending it. Clearing
  an offer is refused while the protocol is paused, so those go last, with
  the intents.

## Applying vault-beacon changes once their delay has passed

- The vault beacon holds three kinds of change that wait out a delay before
  anyone may apply them: a new current vault version or a revoke the
  Timelock proposed (waiting the beacon's minimum code delay, during which
  it can still be cancelled), a vault owner's signed pin or unpin (waiting
  that vault's own pin delay), and a vault owner's signed lowering of that
  pin delay (waiting the current delay). Applying one only carries out what
  its owner already decided and waited out; it moves no value. Every hour,
  on every chain whose Diamond names a beacon, the keeper applies each one
  that is due, so a matured change does not depend on someone remembering
  to apply it.
- The keeper must never apply a change before the time the beacon itself
  records for it. It asks the beacon whether each application would succeed
  and sends it only then, a few per kind per run. A change someone else
  applied or cancelled first, and one the beacon says is not yet due, are
  reported as such rather than as failures; each applied change is reported
  from the beacon's own record of it.
- The vaults to look at are found from the beacon's own request records, read
  up to the chain's finalized block. A vault is dropped from the keeper's
  list only when nothing is pending for it both at the latest block and at
  the finalized block, so a change a reorganisation brings back is never
  forgotten.
- The duty ships switched off behind its own flag and pays only gas.

## Writing hourly price checkpoints for the forced-sale floor

- The tighter forced-sale floor counts a pair as calm only when its oracle
  rate now is close to its rate at both of the last two hourly checkpoints.
  Anyone may write a checkpoint; until someone does, every forced sale uses
  the full slippage allowance. The keeper writes them so the floor can work.
- The maker's price-move guard on an offer reads the same checkpoints, the
  other way round: a guarded offer fills only when both its assets have a
  checkpoint for each of the last two hours, so a missing checkpoint refuses
  the fill however calm the market is.
- Twice an hour, on each chain whose Diamond carries the floor, the keeper
  records the hour's checkpoint for every asset that is a token leg of an
  active loan or of an open offer that carries a price-move guard, has none
  for the current hour yet, and has an oracle price that reads. Which open
  offers carry a guard is read from the chain, not assumed; on a Diamond
  without the guard the keeper says so and still records the loans' assets. It simulates first and sends a bounded batch per transaction;
  the second run in the hour sends only what the first left.
- An asset whose price does not read is not sent. A missed hour can only
  return a sale to the full allowance for the next two hours, never make a
  floor tighter. A checkpoint stores only the oracle's own reading and moves
  no value. Each run reports the hour, how many open offers carry a guard
  (or why that could not be read), what was already recorded, what it
  recorded, what landed in the next hour, what another caller recorded first
  and what had no price.
- A checkpoint batch sent with too little gas fails with a named reason
  rather than landing with assets silently skipped (#3504), so a gas
  estimate finds the batch's real cost and "landed" means "written" for
  every asset whose price reads.
- The duty ships switched off behind its own flag and pays only gas.

## Refreshing the market-cap rankings behind asset trust tiers

- The app shows each token's trust tier (blue chip, top 100 to top 500) from
  two public market-data sources' rankings, matched by the token's contract
  address on the chain, never by its name or symbol. The keeper keeps those
  rankings fresh. Nothing on-chain reads them; they decide no loan term and
  no liquidity rule.
- Once a UTC day, for each source and each mainnet chain (Ethereum, Base,
  Arbitrum, Polygon, Optimism and BNB Chain), the keeper takes the source's
  top 500 coins by market-cap rank and the contract address each has on that
  chain, and replaces that source's list for the chain in one step, so a
  reader sees either the old list or the new one. Every entry of a list
  carries the time it was fetched. An address listed for two coins keeps the
  better rank.
- A day whose fetch fails, whose ranked list contains fewer than 400 coins, or whose chain maps
  to no address at all keeps the last good list and records that the day
  failed and why, so the app can state the date of the list it shows. The
  keeper retries a failed day hourly and fetches a successful one once a
  day.
- Names and symbols are stored as the source gives them, without control,
  direction-changing or invisible characters, and length-capped; the app
  escapes them when it shows them.
- The duty sends no transaction and ships switched off behind its own flag.

## Moving held reward claim days on to payment

- A reward claim day that one call could not settle is held in a staging
  record, alone or inside a claim domain that gathers a claimant's held days.
  From then on only permissionless calls move it: preparing it, reserving
  what it pays once its day is covered, resolving it page by page until it
  pays and closes, and stepping a legacy slice until it is consumed. If
  nobody makes those calls, the claimant waits indefinitely, and a record
  that has started resolving has no deadline that would release it. The
  keeper makes them (owner direction on #3097: every permissionless step gets
  a keeper backstop).
- Every hour, on every chain it serves, the keeper finds the open records,
  domains and legacy slices from the indexer's record of staging events, and
  decides each from its own on-chain state and the chain's own clock. It
  takes a few pages per subject and a bounded number of subjects per run. A
  page that changes nothing the keeper can read leaves that subject alone
  until its state changes or a day has passed, because whether a day is
  covered depends on sources outside the record.
- When a released transport batch is contested, the protocol gives its
  oldest registered record a priority window. The keeper registers a record
  for that window only when doing so makes it the oldest registrant, and once
  the window closes it uses that record's priority on the record's next
  preparation, and only when that preparation would actually stage
  something.
- A record or domain past its deadline that cannot be covered, one the
  protocol itself finds stale, and an unwind already under way, are unwound
  page by page. An unwind returns exactly what the record held to where it
  came from; it is a release, never a payout, and a record that has started
  resolving is never unwound. Unwinding is armed by its own switch,
  separately from the rest of the duty; while it is off, the keeper names
  each unwind it would have made.
- The keeper moves nothing of its own and receives nothing: every payout is
  the record's own, made by the protocol from its own storage. A claim
  payout the sanctions screen would hold is left to the sanctions-hold duty,
  which observes the screen on it. Every call is simulated on the current
  state first and sent only when the simulation succeeds; a refusal is
  reported with the protocol's reason, and a paused protocol stops the run.
  The duty ships switched off and pays only gas.

## Recording what backs each permissionless step

Every permissionless step that keeps the protocol moving has the keeper as
its backstop: anyone may call it, and if nobody does, the keeper does (owner
direction, October 27). To keep that true as the protocol grows, every entry
point anyone may call, on the Diamond and on the contracts shipped beside it,
is recorded with what backs it:

- a keeper duty, named with the duty and the switch that arms it;
- a keeper duty still under review, named with its change;
- another committed service, such as the sanctions delister;
- another route to a step that is already backed;
- the party it serves, with the reason no keeper is owed;
- a one-time initializer the deployment runs, or a caller restriction the
  automatic reading cannot see, stated in words for review; or
- a recorded gap: a step nothing drives yet, with the issue that decides
  whether the keeper takes it or the party it serves does.

Whether an entry point is open is read from the compiled contracts, not
claimed. The pre-deployment checks refuse a new open entry point with no
record, a record for a function that has become restricted or no longer
exists, and a keeper record whose duty, switch or sending code is missing.
The keeper's own checks run the keeper half, so a keeper change that stops
sending a recorded step fails there too. A recorded gap passes: what this
prevents is an unrecorded one. A deployed switch being off still means the
step is not being driven on that deployment, as the activation rules below
state.

## A backup runner on an outside automation network

The keeper runs on one machine, so a step can stay undone while that machine
is down, out of gas or stuck. A second runner, driven by Chainlink Automation
(owner choice, November 8), covers that gap for a set of steps. It is a
backup, not a second keeper:

- It acts only on steps the protocol itself says are due right now. It keeps
  no rule of its own about when a step is due; it asks the protocol by trying
  the step in a way whose effects are always undone.
- It waits. A due step is first noted, and is run only if it is still due
  after a delay set per step (one hour by default, and at most half an hour for the grace auto-listing, whose own window can be one hour) and within a set window after that. The runner takes the noted steps whose window closes first first, so a full queue still reaches each one in time.
  If the keeper runs the step meanwhile, the backup does nothing and lets the
  note go. A noted step is checked again on every look until it is run or let
  go, however far the backup's scan of loans, offers and days has moved on. A
  step that recurs waits the full delay every time.
- It finds reward-day steps on recent days and on older days alike, because a
  day's lapse becomes possible only long after the day itself.
- It covers only steps anyone may call that need nothing computed off-chain
  and can be found from on-chain reads: daily rental deductions, expired
  listing and intent teardowns, the grace auto-listing of NFT collateral, a
  past-grace default that needs no sale, a periodic-interest stamp that needs
  no sale, the reward-day close where the chain charges no fee for it, the
  lapses and skips of finished reward days, the recycling of a skipped day's
  value while a recycle still moves some, the vault-code changes whose
  delay has passed, the release of a protected account's held payout once
  its delay is over, and the cancel of an offset, lender-sale or refinance
  offer whose position has moved (or, for a refinance request, that a later
  request replaced). A collateral listing or a swap-to-repay intent whose
  position moved is covered by the listing and intent teardowns, which the
  protocol allows at once for a moved position. The backup cancels an offer
  only while the protocol reports its route dead, never one that has merely
  expired: anyone may clear an expired offer, and no keeper is owed that.
  Value of a skipped day that sits beyond spent transport
  records waits for the keeper, which first moves the day's reading point
  past them; the backup cannot tell when that move is needed.
- To find held payouts without knowing whose they are, the protocol keeps one
  list of every payout still waiting, across all accounts: a payout joins it
  when it is held back and leaves it when it is released or cancelled. A
  payout still in its delay, on a locked account, waiting for a co-signer or
  addressed to a screened-out recipient is not due, so the backup leaves it.
  The owner can still cancel a held payout during its delay, exactly as
  before; the backup only adds its own wait after the delay ends.
- It does not cover liquidations or matching, which stay open to anyone;
  anything that needs a swap route, a price quote or a cross-chain fee;
  steps found only from event history; the irreversible reward-day finalize;
  or lending treasury capital.
- It holds no funds, attaches no value to any call, and can call nothing but
  the steps it lists. Tokens a step pays it, such as a matcher's bonus, can
  go only to the treasury fixed when it was deployed, and anyone may send
  them there.
- Every step starts switched off and is switched on by the owner one at a
  time, as each keeper duty ships disarmed. Registering it with the network
  and funding it are owner decisions per chain.
- Each time it notes a step as due, and each time it runs one, it says so
  publicly, so operators can see from its records alone that the keeper was
  late.

## Releasing protected payouts and applying matured protected-mode changes

- When an account runs in protected account mode, a payout from its vault is
  held back for the delay the owner chose, and the settings that loosen
  protection take effect only after that delay. Releasing a held item and applying a matured change are open to
  anyone. Without a keeper nobody makes those calls on time, so a payout the
  owner waited out stays in the vault until someone makes the call by hand.
  The keeper makes them.
- It checks every minute, on every chain it serves, because each item is due
  the second its delay ends.
- A held payout is released only when the protocol's
  own record says it can go: still held, past its release time by the chain's
  clock, the vault account not locked, and co-signed whenever the protocol
  reports that this individual payout needs it. That includes unverified
  destinations while signers exist; the account-level switch alone is not
  sufficient to decide it. A co-signer cannot be the payee. A payout whose destination has since left the account's allowed
  destinations is cancelled by the release itself, and the asset stays in the
  vault; the report names it apart from a paid one. A payout to a recipient
  the sanctions screen flags is refused by the protocol and stays held; the
  keeper reports the refusal and tries again later. Each paid payout is
  reported with what the recipient actually received.
- A matured change is applied only when the protocol's own record still holds
  the change its announcement named, at the time it named: a change that was
  cancelled or asked again with a later time is not applied early. Settings
  changes (a lowered delay, the co-sign requirement switched off, an unlock,
  an unpin, switching the mode off) are applied together, one
  call per account. Switching the mode off waits while the account still has
  open payouts; the keeper reports it as waiting, applies the
  account's other due settings meanwhile, and never reports the switch-off
  as applied until the protocol shows it so. More generally, a change is
  reported as applied only when the transaction's own record shows it
  applied: a call that went through can still apply nothing, for example
  when a replacement finalized first dropped the account's pending
  settings, or the owner cancelled the change in between. A new allowed destination that
  has not expired, a signer addition the nominee has accepted and that has
  not expired, and a signer removal are applied only while the account is
  not locked. Each addition expires one delay after it matures; the keeper
  does not try an expired one and reports it as expired. A scheduled replacement of the
  primary wallet is applied only while it still has the approvals it needs.
  Every change left waiting is reported with the protocol's reason.
- Each kind of work (Telegram locks, releases, applied changes) has its own share of the calls the keeper makes in a run, so a long queue of one
  kind never holds back another: an unlock, a replacement or a signer
  addition that would expire is not left waiting behind payouts. The kinds
  also take turns going first, every other run each, because each call
  waits to be confirmed: on a chain with slow blocks the kind that always
  went first could use the whole run's time, so a due item waits at most a
  couple of runs, never indefinitely. Within one kind, each run starts at a
  different item of its queue, spread evenly round it, so a run of items the
  protocol keeps refusing (each refusal costs time if not a call) cannot
  hold back an item behind them run after run. An item's own record and its
  account's settings are always read together, in the same request, and
  each item carries its own read of the settings even when several items
  belong to one account. So a run whose reading time covers only part of a
  long queue still reads whole items it can send, every item it reached
  can be sent, and no item is left waiting run after run because its
  account's settings were read in some other part of the queue.
- The keeper pays only gas and moves no value to itself: a release pays the
  account's own recipient from the account's own vault. It needs no
  permission from the owner.

- Position NFTs have a separate holder lock. The platform's former queued
  NFT transfers are not payout work. Executing a matured position-NFT unlock
  or lock-delay lowering is permissionless, but its automatic keeper pass
  remains a separate follow-up; payout processing does not imply that service.

## Locking a protected vault from Telegram, and owner alerts

- An owner who has linked their wallet to the user bot in a private chat can
  lock their protected vault by sending `LOCK` there, without opening the
  app. The bot records the request for every wallet linked to that chat, on
  every chain on which a keeper able to make the lock is working these
  requests now, and replies that it has been recorded; it signs nothing. For
  a chain where no such keeper is working (the duty switched off, no signing
  key, the keeper stopped), the bot records nothing and says so, telling the
  owner to lock from the app: an owner is never told a lock is coming when
  nothing will make it. A
  `LOCK` sent from a group is refused with a reply saying to use the private
  chat, and a `LOCK` from a chat with no linked wallet is answered saying so.
  Only the wallet's holder can link a chat, because linking needs the
  wallet's signature.
- The keeper then makes the lock on the owner's behalf, oldest request first.
  An owner who sends `LOCK` again before it answers asks for the same thing:
  one lock answers all of that wallet's open requests, so no owner's repeated
  requests can use the locks another owner is waiting for. It answers in the
  chat the wallet is linked to at that moment with what it found: locked; locked again, when the vault was locked before the request
  (a lock also cancels any unlock or other loosening change asked for since,
  so one cannot take effect after the owner asked to lock); already locked,
  when a lock set since the request has done all it asked (nothing is sent,
  and a change asked for after that lock is left alone); protected mode not
  on; no lock permission granted; or refused with the protocol's reason. A
  request is recorded as handled before it is answered, and a lock whose
  confirmation arrives late in a run is still recorded, so a slow
  confirmation never leads to a second lock for the same request. It can lock only for an owner who has granted the keeper
  permission to lock their vault; without that grant the protocol refuses
  and the owner is told so. A lock is a safety action and works while the
  protocol is paused. Locking cancels every queued payout and applies the position-NFT
  holder lock, so the lock is made before any release in the same run. A
  request the keeper could not reach in a run (its share of calls used, the
  run's time spent) still holds back that account's payouts until it is handled: an owner's lock is never overtaken by the
  payout it was sent to stop. When the keeper cannot tell which requests are
  still open, it releases nothing that run. This hold binds the keeper only:
  release is permissionless, so another caller can still release a payout already past its delay until the lock lands on chain. The request
  promises protection from the lock, not from the moment it is sent, which
  is why the bot's reply says nothing is locked yet; every surface showing a
  request must say the same (owner decision #3177). The keeper starts locks only in
  the first half of what is left of a run's reading time, so a stream of
  lock requests whose confirmations are slow cannot use every run's time and
  hold back other owners' payouts, transfers and matured changes; requests
  it did not reach wait for the next run, with their accounts held as
  above.
- A request's age is measured from when the owner sent the LOCK, not from
  when it reached Vaipakam, so a LOCK delivered late (after an outage) is
  as old as it really is. One that arrives already more than an hour old is
  not recorded, and the owner is told why and to send LOCK again or lock
  from the app.
- A request the keeper reaches more than an hour after it was made is not
  acted on, and the owner is told it expired and should lock from the app.
  One more than a day old is dropped without a message, so a backlog found
  late never messages owners about old requests. Each request records when it
  was handled and how, so it is answered once, and a rebuilt database cannot
  leave new requests unread behind an old position. A request keeps no chat
  of its own: an owner who unlinks Telegram gets no further message about
  it, even about a request still waiting, while the lock they asked for is
  still made. The record says what the
  keeper did even when its answer did not reach the chat, and the run's
  report names an answer that did not arrive.
- The keeper also alerts the owner of a protected account, on every channel
  they subscribed (Telegram and Push), when their vault is locked (naming
  the wallet that locked it when it was not the owner, as a wallet allowed
  to lock it, without claiming a role the keeper has not read), when a payout from it is queued,
  and when a replacement of the primary wallet is proposed. The replacement
  alert tells the owner to cancel it in the app if they did not ask for it,
  and says that while one of their signers holds a lock on the vault only a
  signer can cancel it, since the owner's own cancel is refused then. A payout alert
  names the asset, the amount, the destination, the release time and the
  payout's request code, written exactly as the app writes it for that payout, so the
  owner can tell a payout they asked for from one they did not and lock in
  time. An alert waits until the request code can be read; it is never sent
  without one.
- The owner an alert goes to is whoever manages the account now: its own
  wallet, or, once a replacement has retired that wallet, the wallet that
  replaced it. The alert still names the vault by its original wallet. The
  retired wallet lost every right over the vault, so its channels are not
  alerted. A lock made by the managing wallet reads as the owner's own lock.
  A payout alert suggests sending LOCK only where it would work, and every
  condition must hold: the keeper is working LOCK requests on that chain; the
  vault is managed by its own wallet (sending LOCK from a chat locks only the
  wallets linked to that chat, so it cannot lock a vault whose wallet was
  retired); that wallet is linked to a Telegram chat to send LOCK from; and
  the protocol would take a lock from the keeper now, which the keeper asks
  the protocol itself by simulating the lock without sending it (this covers
  the owner's grant, protected mode and a pause of all keepers). Wherever any
  of these fails or cannot be told, the alert tells the owner to cancel the
  payout or lock the vault in the app instead.
- An event more than an hour old when the keeper first reads it is not
  alerted, because late news is no longer a warning; the keeper counts those.
  An alert is counted as sent only when a channel accepted it. One that no
  channel accepted but one may on another try (a rate limit, a server fault,
  a Push send that may not have gone) is tried again on the next run, and the
  alerts after it wait behind it rather than overtake it, until it is an hour
  old. The alerts take only a share of a run's time, so a slow channel
  cannot hold back the lock step; what they did not reach waits for the next
  run, and where they stopped is saved after each alert sent, so a run cut
  short never sends the same alert twice. One every channel refused for good (a chat that blocked the bot) is
  counted undelivered and passed over. The alerts send nothing on chain, and
  run before the lock and every release in a run, so no wait for a
  transaction to confirm can hold a warning back.
- Each of the two duties ships switched off behind its own flag, and runs
  only while the protected account duty is switched on too.
- The keeper does not hold Telegram chats or LOCK requests itself (#1722).
  It collects a network's open LOCK requests from the alert service, reports
  how each ended there, and asks the alert service to send each owner alert;
  the alert service sends to the chat linked to the wallet at that moment.
  Every one of these requests names the deployment the keeper is working
  for, and one the alert service does not serve is refused. A report the
  alert service has already recorded is answered as recorded, with nothing
  sent again. The alert service reports each alert as sent, to be tried
  again, refused, or with no chat to send to, and the keeper counts it
  exactly as it counts a Push send. An alert whose owner has no linked chat
  and no Push subscription is counted as having nobody to tell.
- A health-factor or pre-grace warning that no channel accepted, while one
  could on another try (the alert service or the Push rail was unreachable),
  is not recorded as sent: the next run sends it again.
- A payout alert names the asset in full where it fits. An amount or NFT id
  too long to show whole keeps its first and last digits around an ellipsis,
  so a shortened identifier never reads as complete.
- Only the alert service knows whether an owner linked a chat, so the
  suggestion to send LOCK goes in the Telegram message alone, which reaches
  only a linked chat. The Push copy of the same alert always gives the
  advice to act in the app.
- An outcome the alert service recorded but whose answer did not reach the
  chat is not answered again later; the keeper's run says the answer did not
  arrive. Without a way to reach the alert service the keeper does not work
  LOCK requests at all (the alert service then tells owners to lock from the
  app) and says so each run.

## Keeping the testnet sanctions stand-in fresh

On test networks the delisting timelocks' cross-chain clearance check reads a
stand-in for RedStone's Sanctions Oracle, and refuses an answer whose list is
older than the timelock's age limit. The stand-in is only as fresh as its last
publication, so one nobody refreshes closes automated delisting once that age
passes. The keeper keeps it fresh (owner decision 2026-11-04), so the
rehearsal does not go stale by accident.

- Each hour, on each test network that hosts a clearance attestor, the keeper
  reads the stand-in that attestor actually reads, and checks that it says it
  is a testnet stand-in. It reads the age limit of every delisting timelock it
  serves whose clearance comes from that attestor; the smallest limit binds.
  When it can read no such timelock, it judges nothing that run and says why.
- Once the stand-in's list is within a day of that limit, the keeper
  re-publishes it unchanged. The keeper may do this only when the stand-in's
  owner has named it the stand-in's refresher. A refresher can re-publish the
  owner's list and do nothing else: it can never flag or clear an address.
- The operators' chat is told when the stand-in is past the limit (automated
  delisting is closed until it is refreshed), when the keeper is not the
  named refresher, when a refresh is refused, and when a refresh that is due
  could not be sent for a reason that will recur (no signing key, an RPC that
  does not answer, a transaction of its own still unmined). That last alert
  comes inside the one-day margin, before delisting closes. Each alert clears
  once its condition does.
- The duty refuses every mainnet, where the check reads RedStone itself. It
  ships switched off behind its own flag, and pays only gas.

## Activation and operator visibility

The master keeper switch and each duty's own arming choice are separate.
The periodic-interest settler and grace auto-list each have their own
disabled-by-default activation.
Late acknowledgements, sanctions observation, reward-day
automation, reward-day close-out, zeroed-day recovery, the return transport, the reward heartbeat and its entry close-out, protocol upkeep, its prepay-sale sanctions sync, its tier-push retry, its tier-exclusion refresh, its reward-entry index compaction and its sanctions-registry refresh, rental position upkeep, vault-beacon upkeep, the hourly price checkpoints and the daily asset rankings must each
disclose whether they are armed on the selected deployment. Reward-day
automation, close-out, zeroed-day recovery, the return transport, the heartbeat and its entry close-out, protocol upkeep, its sanctions sync, its tier-push retry, its tier-exclusion refresh, its index compaction and its sanctions-registry refresh, rental position upkeep, vault-beacon upkeep, the hourly price checkpoints and the daily asset rankings ship disabled and require
deliberate activation. Deploying their software does not prove they run, that rewards have launched, or that custody or the
expiry horizon has been activated. The mirror's day-delivery protection is
required by its reward role, as stated in the current tokenomics spec; it is
not an optional keeper setting.

Before a claim horizon is enabled, operators must verify timely observations
on that chain, with the relevant alerts clear. A mirror's funded day lands
with its delivery (#2828), so mirror operation needs no keeper proof for
it. Reports retain
unknowns and partial coverage. An unreadable
dependency is never turned into an empty queue or a successful run.

## Vault-held protection coverage at Stage B2

- Protection state is read from the vault, not a second platform record.
  Locks and the required platform effects are applied atomically, and payout
  release observes the vault lock even before a row's cancellation is recorded.
  A replaced account routes only to its latest manager and stays protected.
- The keeper's linked-chat lock goes through the vault. General relay support
  in the contract is not support for arbitrary user-signed lock delivery in
  this keeper; that surface awaits Stage B4 along with the app's relayed forms.
- Finalization requires discoverable ledger work; no service claims complete
  discovery from unavailable vault history. Owner alerts now include locks,
  queued payouts, proposed replacements, and queued borrowing gathers, under
  their separately disarmed switch. Authenticated role-change inbox coverage
  remains bounded and distinct from those delivered alerts.
- The agent owns the user bot and its links; the keeper has no user-bot handle
  or token role. The keeper's operator-alert bot remains an independent route.

## New capabilities and independent activation

- Private Telegram notices use the phrase that chat was last told for the
  wallet and network; a manager's chat uses its manager's phrase. Groups and
  Push receive no phrase. The shared
  [alert phrase rules](Alpha05ConnectedApp.md#alert-phrase-and-chat-change-notices)
  govern change notices and confirmation; sending a notice is not an on-chain
  lock or a guaranteed delivery.

- Multi-slot matching names one of the lender's eight independent intents on
  a pair. Cheapest rate floor is tried first while preserving wallet fairness;
  eight slots do not count as eight distinct lenders. Aggregator
  intent routing remains slot zero. Candidate checks use exact outstanding
  principal, not original principal retained until claim.
- Ordinary matching respects an offer's either-choice partial-repayment and
  prepayment-listing terms, exact NFT identifiers and multi-token quantities.
  Collection-offer matching is a separate follow-up, not a capability inferred
  from its ordinary matching support.
- The keeper re-commits held payments only while the active slot permits
  re-lending, inside its end window, with unpaused assets and no seller
  interest still owed. The held-payment recommit duty ships off. Final roll
  includes still-held receipts but obeys all its own eligibility checks.
- Closing mode refuses both recommit and roll. Opening passes stand down on
  a Closing network while its debt-reducing passes remain served. Claims and
  taking back free funds remain the owner's separate routes. A recorded Closed
  network is omitted from all passes until its reviewed record is reopened.
- A lender-sale mandate never permits a listing above the loan's own rate.
  Auto-extension needs both holders' latest explicit caps; a missing or zero
  cap is not unlimited consent. A borrower instruction near due conflicts
  with auto-extension or auto-refinance limits as specified by the platform.
- The borrowing instruction, collateral exit, rate-reference update, and
  fallback-end executors are built and ship disarmed as detailed below.
  Parked treasury release and delayed recovery position movement retain
  separate coverage; an available contract entry does not arm a service.
  The optional recovery claim likewise has no implied keeper automation.
- [Public data and diagnostics](PublicDataAndDiagnostics.md) specifies the
  independent failure service, issuer checks, read coverage, node capability
  measurements, and deployment assurance. Running on the same VM grants the
  failure service neither a keeper key nor keeper-state access. The issuer
  check runner is not built, so no check results are implied.
- The exclusive runner lease exists only in the dedicated keeper store.
  A retired copy in the indexer store is not a fallback. Other services may
  neither acquire it nor seed a shadow copy during deployment adoption.
- Backup and restore preserve decision order, legal holds, and completed work.
  All retention settings have an eight-day minimum; an existing thirty-one-day
  monthly setting is preserved. A backup credential cannot cover multiple
  buckets. Startup settings are parsed as data, all-or-none, without executing
  assignments or startup hooks.
- Fresh-deployment rehearsal and readback disclose each capability they have
  actually checked, including required-but-unset values. They do not prove
  that keeper duties are armed, that a token is fully registered for live
  cross-chain transport, or that the new build is serving production.

## Shared lending balances and borrower-only authority

- Slots on the same lending asset spend one owner balance. Discovery enumerates
  funded balances and their settings; after each planned fill the next slot
  sees what is left. Fairness remains per wallet, not per slot. Taking back
  capital frees that owner's vault balance and is not a keeper withdrawal.
- Contract membership and reserve order follow [Borrowing Operations](BorrowingOperations.md).
  The keeper's extension read distinguishes the whole shared reserve from the
  drawable amount after due payments and earliest-loan priority. Another loan's
  promised payment is never counted as this loan's free extension funding.
- A direct early close, obligation handover, or offset initiation is holder or
  replacement-manager only. Earlier keeper bits do not grant those actions,
  even if still accepted by a permission-setting screen. Offset acceptance
  completes atomically; a separate keeper completion route is not available.
- An asset pause permits debt-reducing top-ups, reserve funding, instructions,
  and repayments, but refuses extension and handover. A protocol-wide pause,
  holder lock, or unread price retains its distinct refusal. A pause message
  does not claim governance was the actor without evidence.

## Rate-reference updates

- The independently switched update pass runs every minute and resolves the
  current reference from the chain's registry pointer. An unset or unsupported
  reference is skipped by name. It checks pending and live series, minimum
  spacing, and the interval before the next run, so an hourly series is due
  approximately hourly, not once every minute.
- At most ten due assets are simulated and sent in rotating order. Receipt
  events establish which series updated and the quorum's result. Muted sources,
  missing readings, disagreement, already-stale series, and another caller's
  earlier update are named. The caller sets no value and receives nothing;
  the keeper pays gas.
- Both this duty and its master switch must be armed. Testnet configuration
  can open test series, but a default hourly series still becomes stale after
  three intervals without updates. Mocks and test-only level lists are not
  mainnet rate evidence; initial mainnet launch does not install the reference.

## Borrowing instruction and exit runners

- A minute pass reads borrowings discovered from instruction-setting events
  and asks the contract's own plans for the collateral and payment walks.
  Top-ups and payments have independent disarmed switches, with one payment
  switch for both interest and repayment, plus the keeper master switch.
- A walk is sent only when its plan moves funds; an empty, short, locked,
  transferred-token, or unread-price plan records skips without spending gas.
  Each send is simulated. A landed walk that unexpectedly moved nothing waits
  thirty minutes before retry. Top-ups have first share of sends, without
  taking the payment step's reserved share. Callers earn nothing and choose
  no loan, amount, or destination within a shared walk.
- Borrowing pruning remains permissionless without a dedicated keeper duty:
  adds prune and walks skip invalid members. Reserve-shortfall, top-up, and
  per-loan skip alerts and a published armed-step list are separate work.
- The separately switched exit runner runs every minute. It uses the lowest
  health factor due loan first, rotates ties, and makes one attempt per network
  per run. It rereads form and preview at one fresh block, quotes exactly the
  sized collateral at the owner's tolerance, simulates, and sends the close
  or reduction. Global pause, ownership or lock, price, calm-market, and
  top-up-first refusals stay separate; an asset pause alone does not block it.
- Receipt outcome, not simulation, establishes completion. Price and interest
  can change before inclusion, cost gas, and require a fresh next attempt.
  The exit runner and its required hourly checkpoint service being built do
  not establish that either is armed.

## Terms notices and fill refusals

- During an announcement's notice period, an independently disarmed duty checks
  hourly and continues next minute while wallets wait. Networks take turns
  first and receive fair time shares. It reads at most sixty subscribed wallets
  per run, with 500 delivered alerts per network per day by default.
- It reads each wallet's full relevant commitments: ordinary and signed offers,
  active slots, borrowing instructions including exit, and held-side extension
  or due-date refinance limits, including pending protected limits. Partial
  reads are unknown and retried, not a wallet with no exposure.
- Each affected wallet without an acceptance valid for the announced minimum
  is told once per version and
  effective UTC date, with only its own affected actions and continuing exits.
  A withdrawn and reannounced date is a new notice. Existing instructions run
  as set; changing a standing commitment can require acceptance while switching
  it off stays open. Accepting is the wallet's own transaction; the keeper
  neither accepts nor writes acceptance on chain.
- Retryable delivery waits for another run; a daily cap says how many wait.
  A Terms-refused match or slot fill identifies the wallet and required version
  and skips its other candidate pairs for this run. Extension refusals are named too, without persisting a guessed acceptance.

## Borrowing gather and protection notices

- The existing independently disarmed owner-alert service includes a queued
  gather. It reads the borrowing owner and alerts the current manager through
  Telegram and subscribed Push with loan, borrowing, initiator, and earliest
  UTC time, cancellation instructions, and the effect of a vault lock.
- An unread owner holds the event for retry; events over an hour old are
  skipped under the owner-alert limit. A lock or replacement cancels every
  waiting gather and pending exit, even a matured but unapplied exit. Notices
  say those changes need setting again after unlock.
- Other delayed protection settings, signer or destination additions, and
  looser exit instructions are not thereby covered. The chain-backed inbox
  and delivered alert service remain separate evidence.

## Finishing fallback loans and announcing their date

- An hourly duty in position upkeep reads one rotating active-loan window at
  a pinned block. Observing and sending have separate switches, both off by
  default; arming one does not arm the other. Unsupported deployments are
  skipped by name.
- With sends enabled, at most five protocol-finishable loans are simulated and
  finished. Only that loan's finish event counts as completion. Another caller
  winning first or a new parked leg is a race, not a second completed finish.
  A blocked parked lender leg is reported as held past the end.
- Each live holder is notified at first sight, roughly a week before, and
  roughly a day before, by Telegram and subscribed Push. Notices pause while
  protocol pause moves the date, state that the date can change, name the
  holder's remaining cure or claim choice, and quote no amount.
- Stages are private per episode, role, and holder. A new episode after cure
  notifies again; a holder first seen late gets only the current stage. The
  payment-reminder opt-out does not suppress this non-payment deadline notice.
  A book larger than one scan window can delay a notice or finish by hours.

## Internal-match availability observations

- A separately disarmed, read-only duty runs after all networks' liquidation
  sends and health-band work, never in the submission path. It observes each
  priority-window loan at the original scan block, before those sends, using
  the same match preview. An explicit no-match refusal differs from unread.
- Each run has at most twenty match previews and one hundred loan looks per
  network, all bounded by the liquidator deadline. When existing episodes
  would consume every look, new candidates retain half the budget. Unused
  room moves across; attempted failed looks still rotate priority so unread
  subjects cannot starve others. Preview and closing-route work rotate too.
- An episode ends by internal match, cure, entry into outside liquidation,
  another terminal close, or switch-off. Partial reductions that leave the loan
  open are not closes. A closing route not found within seven days is unresolved.
- Each Monday one operator report per network gives last week's observed
  availability and matched shares, outside-matcher share, unmatched and still
  open episodes, median observed available duration, and unread counts and
  their denominator. About-minute observations can miss an episode entirely;
  a budget-skipped episode's end remains unknown until a later read. The
  service is meaningful only with internal matching enabled, not proof of
  exhaustive or continuously available matching.

## Keeper decisions, sends, and service state

- Every pass records its run, served networks, switch state by name without
  secret values, result, available read evidence, and build. An off pass still
  records at most once an hour, so disabled is an observed state, not silence.
- Decisions distinguish action with transaction, own-rule skip, contract refusal,
  unread input, and sent failure. Repeated unchanged decisions increment a
  count. Every broadcast names its pass and known subject; an unknown subject
  is explicitly unattributed. Arming changes are recorded at startup and change.
- Subjects are identifiers, not wallets. Addresses in reasons are withheld
  unless they are the network's own contracts. Runs, sends, and decisions
  remain for 180 days; switch history lasts for the deployment. Redeployment
  keeps retired deployment history for its retention period in the private
  keeper database, with restore handled as keeper state.
- Per-subject coverage includes the shared step sender's decisions and active
  loan-window reads. Other liquidator, matcher, grace-default, settlement, and
  direct reward passes record runs and broadcasts but not every skip or feed
  read yet. A decision record cannot claim exhaustive reasons for those passes.
- Recorded Closed networks are not served. Closing networks retain exits and
  opening passes stand down. Reopening needs the reviewed deployment record
  changed first and a keeper deployment carrying it; a global keeper switch
  alone cannot silently reopen service.

## Current service permissions, price evidence and alerts

- Standing lender-offer fill and protected lock retain delegated authority.
  Extension and roll/re-commit use their permissionless rules. Sale instructions are holder-authorized
  permissionless actions, not keeper approvals; dedicated execution passes
  are not established as armed by the contract capability. Expired offsets
  join the disarmed teardown pass. A globally stopped keeper cannot exercise
  keeper authority or receive new grants, including through an adapter.
  The pauser may stop it; only governance admin restores it. Stopped grants
  stay visible but do not occupy the five usable keeper slots. A lender
  adapter's own appointed keeper follows the adapter's route where applicable,
  with its separate checks and activation; unread ownership or
  keeper identity skips the work.
- The keeper records route evidence in its private database. The chain
  alone earns confidence through ended hours of measured depth. Optional
  outside sources can supply negative evidence for a temporary hold at the
  top tier. Failed reads are unknown. Source switches and credentials
  remain separate and off by default. Test-only deployments can use public
  access where available. Reports distinguish measured changes from sends.
- The feed-registry service runs daily beside the keeper on its own authority,
  proposing only reviewed eligible low/medium price bindings vetted against
  the source directory, with public delay and veto. Open-loan changes or
  removals, high/custom categories, more than three removals and mismatched
  directory evidence go to the owner; rate entries are untouched. Vetoed
  proposals are not repeated. It is disarmed until appointed and enabled;
  chains without bindings are excluded. The signed safety-step fee relayer
  has separate activation and spending caps; intake is unavailable until the
  required contract interface is deployed and bound. A restored database may
  reset spending records, so those limits are not a guarantee across restores.
- Every delayed protection change is covered by the protected-alert pass,
  using verified vault-origin records and current state. Notice states actor,
  change and earliest effective time. Owner cancellation or lock cancels
  waiting changes under their respective rules. The pass ships off; deployment
  of the indexer vault-event coverage is required. The agent's outflow,
  delegation and code-version notices each have independent activation and
  are described in the app's notification requirements.
- The read-only sanctions freshness pass is hourly and ships off. It reports
  unread, absent or more-than-nine-day-old publication evidence, and more than
  a day of outstanding additions or removals, counting only from its first
  observed partial application. It asks operators to check, not asserting a
  new publication. Reminders repeat every twelve hours until recovery; an
  unread network preserves prior alert state. Test-list alerts say that the
  deployed screen does not use the list.
- Lease ownership must still be valid before signing and sending. A stalled
  pass cannot broadcast after losing its lease; a new lease holder reconciles
  network nonce evidence before signing. Uncertain reconciliation stops sends
  and alerts the operator. A replacement receipt cannot confirm an original
  send. Standby activation requires a testnet failover drill. Keeper evidence
  and lease state remain in its dedicated database, separate from app data.

## Sources

- [August 23](../ReleaseNotes/ReleaseNotes-2026-08-23.md) and
  [August 28](../ReleaseNotes/ReleaseNotes-2026-08-28.md): keeper workload,
  scans, and bounded acknowledgement discovery.
- [October 14](../ReleaseNotes/ReleaseNotes-2026-10-14.md) and
  [October 15](../ReleaseNotes/ReleaseNotes-2026-10-15.md): defaults,
  internal matching, ordered transactions, and runner exclusion.
- [October 18](../ReleaseNotes/ReleaseNotes-2026-10-18.md): dedicated state,
  machine runtime, deployment adoption, and retained open work.
- [October 19](../ReleaseNotes/ReleaseNotes-2026-10-19.md): deadlines,
  fair scans, and priority-credit-backed intent fills.
- [October 20](../ReleaseNotes/ReleaseNotes-2026-10-20.md): proof alerts,
  reward heartbeat, and sanctions settlement notices.
- [October 21](../ReleaseNotes/ReleaseNotes-2026-10-21.md): remittance routes,
  reward-day automation, and retirement of shared keeper state.
- [October 22](../ReleaseNotes/ReleaseNotes-2026-10-22.md): send-fee ceilings,
  finalization evidence, and sanctions-hold digests.
- [October 23](../ReleaseNotes/ReleaseNotes-2026-10-23.md) and
  [October 24](../ReleaseNotes/ReleaseNotes-2026-10-24.md): Push readiness,
  withdrawal-safe warning memory, and verified release installation.
- [October 25](../ReleaseNotes/ReleaseNotes-2026-10-25.md): partial sizing,
  periodic settlement, collateral evidence, bounded matching, and loan clocks.
- [October 26](../ReleaseNotes/ReleaseNotes-2026-10-26.md): split-leg floors,
  extension windows, credential-safe errors, and older-testnet compatibility.
- [October 27](../ReleaseNotes/ReleaseNotes-2026-10-27.md): partial-day reward
  remittances and VPFI loans left to their owners' ordinary claims.
- [October 28](../ReleaseNotes/ReleaseNotes-2026-10-28.md): both lane ends,
  retained owed days, reward and protocol upkeep, tier-push retries, grace
  auto-listing, resumable entry reads, bounded stage reads, and gas margins.
- Issue #2984 and the owner's October 27 direction: every permissionless step
  recorded with what backs it.

- [October 29](../ReleaseNotes/ReleaseNotes-2026-10-29.md): extension reserves
  and funding checks.
- [November 2](../ReleaseNotes/ReleaseNotes-2026-11-02.md) and
  [November 3](../ReleaseNotes/ReleaseNotes-2026-11-03.md): protected accounts,
  permissionless service coverage, and retirement of delivery proofs.
- [November 4](../ReleaseNotes/ReleaseNotes-2026-11-04.md): independent remit
  acknowledgements, protected releases and locks, fair upkeep budgets,
  staging, rental limits, sanctions freshness, and required current interfaces.
- [November 5](../ReleaseNotes/ReleaseNotes-2026-11-05.md) and
  [November 6](../ReleaseNotes/ReleaseNotes-2026-11-06.md): close-out progress,
  lock races, remittance refusal alerts, and acknowledgement retry timing.
- [November 7](../ReleaseNotes/ReleaseNotes-2026-11-07.md) and
  [November 8](../ReleaseNotes/ReleaseNotes-2026-11-08.md): fair matching,
  private sends, delayed vault code, checkpoints, and holder locks.
- [November 9](../ReleaseNotes/ReleaseNotes-2026-11-09.md) and
  [November 10](../ReleaseNotes/ReleaseNotes-2026-11-10.md): moved-route
  cleanup, backup automation, guarded-offer checkpoints, rankings, and pause.
- [November 11](../ReleaseNotes/ReleaseNotes-2026-11-11.md): private leases,
  agent-owned Telegram state, fee and chain checks, private fallback timing,
  sequencer recovery, budget-paid tier reductions, and closed-day returns.
- [November 12](../ReleaseNotes/ReleaseNotes-2026-11-12.md): tier defaults
  clipped to ceilings and fixed seven-day vault-code changes.
- [November 15](../ReleaseNotes/ReleaseNotes-2026-11-15.md): cross-term
  pro-rata candidates, bounded fresh-offer priority, intent end dates, and
  vault-owned protection with explicit discovery and alert limitations.

Additional sources: [November 19](../ReleaseNotes/ReleaseNotes-2026-11-19.md)
(matching, held receipts, fee and instruction boundaries), and
[November 22](../ReleaseNotes/ReleaseNotes-2026-11-22.md)
(closing mode, lease isolation, diagnostics, and restore).

Additional sources: [December 1](../ReleaseNotes/ReleaseNotes-2026-12-01.md)
and [December 2](../ReleaseNotes/ReleaseNotes-2026-12-02.md). The
[source map](README.md#release-note-consolidation-november-22-through-december-3-2026)
records the full continuation; a built pass is not an armed pass.

## Current automation permissions and monitoring

- Anyone can run a due extension using the loan's recorded limits. The
  protocol keeps its current rate if both sides allow it and otherwise uses
  the midpoint of the common range rounded down. No overlap refuses. The
  borrower's continuation term is seven or 30 days (30 if unset), cut in
  whole days to the earliest applicable cap including the holding slot's
  end date. A borrower holder may run while the automatic switch is off.
  Other callers require it on and an unlocked, current borrower account.
  An extension needs no keeper delegation or capacity charge. Its keeper
  pass ships separately disarmed and rechecks the actual plan and funding.
- Rolls and held-payment re-commitment follow the slot's re-lending choice,
  without a keeper delegation or keeper pause check. Retained grant names
  do not authorize these open steps. The keeper skips a slot once it
  refuses and retains the separate value and re-commit checks.
- The price monitor observes active loan assets (rate-priced tokens through
  their underlying binding), records only changes in silent or divergent
  cross-checks and tells operators. It ships disarmed. The depth recorder
  also ships disarmed. The canonical rule requires at least two keeper
  readings per hour at unpredictable times for each covered asset. Only
  those readings establish hourly verdicts and maintain confidence. Other
  readers can publish observations. Record before launch and while paused,
  disclose omissions and alert when confidence evidence ages out. Route
  checks run each minute and can support a downward hold. The slower
  schedule in the December 14 disclosure was superseded by the December 22
  confidence cadence. Separate disarmed upkeep passes notify and count
  short pledged records.
- The auto-pause watcher has its own isolated key, lease and private state.
  A verified unapproved code change or persistent accounting shortfall can
  trigger a timed pause. Price distrust and depleted asset withdrawal room
  alert only at this cutoff. Missing anchors, changes predating the first
  read, authorized changes and observation gaps are reported separately.
  Role mismatch permits observation only. The watcher ships disabled and
  disarmed. A timed pause names when it ends and a persistent incident
  needs the Pauser Safe's action.
- Pass posture is public per network, with pass, reported state, time and
  keeper build only. A report expires after 15 minutes or three pass
  intervals, whichever is longer. Missing, stale or inconsistent evidence
  is unknown. Only a current keeper report can establish off. Both the
  writer and indexer read must be deployed to establish activity.

## Failover, degraded operation, and confirmed decisions

One machine decides work for a network. Multiple sending wallets can
run separate transactions under that decision and each keeps its own
nonce order. A standby checks readiness and the active machine's health
before takeover. Cross-watchers report outages independently. The recorded
machine failover drills apply to the testnets; mainnet activation requires
its own readiness evidence.

Ordinary operation requires both the dedicated Cloudflare database and
the shared service reads it uses. An optional chain-only mode ships off.
It can run individually enabled chain-backed safety passes such as
liquidation, default, periodic servicing, exits, matching, extension,
fallback and reference or sequencer maintenance within approved time and
spend limits. A denied database access is a refusal. Loss of the shared
database alone keeps the normal lease and nonce controls. Loss of the
keeper database requires waiting a full lease interval and holding any
network with a pending takeover or an unresolved private send. A sale
that requires unavailable private send evidence waits. An unread spend
record stops sending. Keep the spend counters through a restart and
upload the local send journal before normal work resumes.

Read each decision against the right network and a coherent block. A
provider failure allows a fresh coherent read on a capable alternate.
Use the same signed transaction for any permitted rebroadcast. A lagging
provider cannot advance a scan or claim recovery. Report the coverage and
age of observations without exposing service credentials. Public pass
posture identifies the network and current keeper deployment. Fleet
activity and a confirmed transaction are separate facts.

Fee quotes use the deployment's wrapped gas token and the applicable cost
components, including rollup data fees. An unread cost cannot authorize
a spend. Keeper-paid messages have a ceiling. Exchange-rate observations
run hourly. Work selection rotates through waiting items within pass
budgets, including due protection changes and partial payouts. A live
Auto-lend readiness run verifies a fill, partial re-commitment, a full
repayment roll and another fill funded by that roll.

For confidence observations, cover operator-declared launch assets first,
then both sides of active loans, then assets named only by open offers or
eligible Auto-lend slots, including basket slots. A slot counts while its
owner's lending balance can fund the smallest fill. Rotate up to twelve
assets per network in that last group. A turn spans twice the time to
earn the first confidence step, 48 hours by default. Report how many are
waiting. Send privately wherever a public pending transaction would reveal
the reading. The declared BNB
testnet exception permits public sends and identifies them. Elsewhere
a required private route that is unavailable stops the send. Report runs
of hours without a verdict, the reason and the expected confidence lapse
when that alert pass is armed. A refused or undecided hour cannot renew
confidence. Observe within each network's approved activation posture.
