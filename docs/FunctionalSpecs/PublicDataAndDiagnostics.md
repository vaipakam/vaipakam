# Public Data and Diagnostics Functional Specification

This document consolidates public evidence and operational disclosure decisions
from [November 19](../ReleaseNotes/ReleaseNotes-2026-11-19.md) through
[December 3](../ReleaseNotes/ReleaseNotes-2026-12-03.md), 2026. It complements
[the platform](ProjectDetailsREADME.md), [the app](Alpha05ConnectedApp.md), and
[keeper operations](KeeperOperations.md). Approved [canonical sections](../CanonicalSpec/README.md)
govern covered behaviour. A specified service is not proof that it is deployed,
that a check has run, or that its history is complete.

## Public read-only feeds

- The public feed is a versioned, allowlisted, read-only view of the same
  public records the app uses. An unknown route returns not found; malformed,
  repeated, or unsupported parameters are refused. It exposes no private
  wallet convenience reads or alert preferences.
- Every answer identifies its version, network, read-start time, scan floor,
  source blocks, omissions, and coverage. It states that the data is not a
  benchmark, recommendation, executable offer, or assurance of availability.
  Missing evidence is unknown, never a zero rate or empty complete market.
- The book excludes expired offers; a caller cannot request their inclusion
  as current liquidity. Pair and term aggregates keep different assets and
  terms separate. Signed-order data is withheld when its backing cannot be
  established at the claimed block.
- Totals use each asset's raw units. They do not add amounts across assets,
  value them using a current price, or average unlike assets and terms into
  one rate. Rate candles exclude self-originated loans; records whose
  origination parties are unknown have a separate count. Address comparisons
  cannot establish whether different wallets belong to one human.
- The per-IP allowance is 120 requests per minute across public routes at the
  serving location. The limit is approximate across locations. A refusal gives
  a retry time. Missing rate-limit service configuration refuses requests;
  deployment must provide it rather than quietly serving an unlimited feed.
- The catalogue includes market data, address repayment records, and the two
  rental-rights views. Adding a named public view does not authorize arbitrary
  access to internal records.

## Address repayment records

- A request concerns one address. There is no ranking, score, colour grade,
  combined credit index, address search list, or filter for discovering people
  by their repayment record.
- A repayment belongs to the borrower that held the obligation at close, even
  when another address paid. The record distinguishes obligations opened from
  those taken over and follows ownership history through transfers.
- Outcomes distinguish on-time and late repayment, repayment by a sale of
  collateral, refinance, liquidation, default, and unclassified outcomes. Open obligations and
  periodic interest are separate. Amounts stay per token; rentals are separate
  from token loans. The first observed loan is reported within the stated
  history coverage. Each answer names its sources, classification-rule version,
  and history floor, and includes the required limitations on coverage,
  classification, address identity, and the absence of a credit assessment.
- Self-originated loans, bookkeeping or sale vehicles, and unknown origination
  parties are excluded from ordinary counts and reported separately. If
  holder events in one block cannot be ordered confidently, the outcome is
  unclassified, never assigned to a guessed borrower.
- A recorded late-fee start determines timing when available. For legacy
  records, a positive late fee establishes lateness; closing by the original
  due time establishes on-time repayment; the rest is unclassified. Curing a
  fallback does not determine how a later close is classified. Platform fee
  totals are
  not yet reported because the events do not state each loan's fees; a partial
  sum cannot stand in for that missing record.

## Public rental rights

- Each rental has its own row, including concurrent rentals of the same
  multi-token asset. It identifies the collection, token, vault, owner, user,
  expiry, and quantity. A cleared user is retained as a cleared row, not
  silently confused with missing history.
- Events apply in chain order. Older events cannot overwrite a later right.
  A right is active through its expiry, inclusive, judged at the later of the
  service clock and last observed block time. The answer gives that judgement
  time and chain coverage, and discloses that an early revocation can precede
  the next indexed update.
- A query names exactly one collection, optionally a token, and a may-use
  lookup names one address. Wildcards and repeated identities are refused.
  Public chain identity does not authorize joining private preferences.
- Answers come from replayed chain rights. Historical backfill must finish
  before the service returns a rights list; it cannot present a partial list
  as complete. Removing a nonexistent or withdrawn loan removes its derived
  right as well.

## Issuer powers and token labels

- An issuer-power check records network, asset kind, block, check time,
  check version, completeness, and public evidence. It distinguishes proxy
  upgrades, forced transfer, freezing, pausing and current pause, NFT transfer
  validators, non-transferability, and vault-to-vault transfer simulation.
- Finding a function does not prove who can call it or that a power is active.
  For transfer simulation, found means refused and not found means the transfer
  succeeded. Neither finding establishes general safety. Unknown, unchecked, failed, and
  not applicable are distinct; failed and unrecognised checks remain in the
  returned record. Marketplace
  conduit simulation is not run for the stated NFT-check version, and a
  missing route is unavailable, not passed.
- The issuer-check runner is not yet built at this source cutoff. Empty
  tables therefore establish no checked assets and no safety conclusion.
- Token names and symbols are untrusted plain text. Shared display rules
  remove controls, formatting characters, bidirectional and zero-width text,
  keep one line, and bound names to forty characters and symbols to twenty.
  An empty result uses the shortened address. Comparisons clean both sides;
  labels are never interpreted as links or markup. Exports neutralize leading
  spreadsheet formula characters so labels cannot execute as formulas.

## Evidence of failed transactions

- A shared error catalogue supplies known meanings and platform messages.
  Unknown errors remain unknown. An internal misuse or arithmetic panic is a
  platform fault, not invented advice for the user. Possible raising contracts
  are clues, not proof of which path ran.
- A transaction trace is the strongest path evidence. Without one, a local
  reconstruction may replay the parent state and earlier transactions and
  compare success, gas, and every event. An unmatched reconstruction is
  explicitly approximate and cannot be described as actual chain execution.
- Receipt-only evidence identifies the route's start and end and leaves the
  internal path unknown. Events undone by a revert are marked undone. Where
  a layer translates an error, both the original and translated errors are
  shown when substantiated. Keys and private node endpoints are never shown.
- Node capabilities are measured per network: transaction and call tracing,
  historical trace search, historical state calls, block receipts, and their
  cost. A successful ordinary read does not imply complete tracing support.

## Failure discovery and retention

- The failure service runs independently on the keeper machine with its own
  bounded writer identity. It has no wallet key, database credential, or
  keeper-state access. It submits only to its specific authenticated ingest
  route, with at most twenty records and bounded payloads per submission.
- Records bind to the current deployment and cannot precede its deployment
  block. Discovery names its source: keeper, explorer, audit, historical trace
  search, or block scan. Decoding separately names trace, reconstruction,
  replay, or none. Better evidence may replace weaker evidence; a weaker
  result cannot overwrite a stronger one.
- A replaced block is marked rather than erased. The same transaction mined
  again belongs to a separate block record. Gaps, late discovery, and failed
  scans are visible; an unavailable node retries without downgrading evidence.
- BNB testnet discovery can use historical trace search. The observed Base
  Sepolia and Arbitrum Sepolia paths use explorer discovery for user-facing contracts every five minutes
  and other deployment contracts hourly. Each day a randomly selected
  thirty-minute window is audited by scanning every block. Audit results
  measure missed records; this is sampled coverage, not a daily full-chain
  audit or a promise of completeness.
- Without an explorer key, the audit path is the source until a keeper-source
  decision is recorded; the declared sampling fraction remains visible.
  Checkpoint changes require two confirming reorg reads. Local reconstruction
  is operator-only. Installing the service or its ingest token does not prove
  any production instance is running.
- Failure records remain for 400 days, survive a fresh deployment, and have
  nightly backups. Restore
  preserves the whole evidence payload, including records split into pieces,
  and does not silently discard inconvenient or unreadable rows.

## Event, state, and build provenance

- Platform-contract event history preserves decoded events or their raw data,
  including settings changes in transaction order. Code changes use the actual
  selector timeline. An end-of-block settings read states only end-of-block
  context; it cannot establish the setting used earlier within a transaction.
- Historical state still unread after three attempts is recorded as unknown.
  Coverage starts at the first indexed block without a promise of earlier
  backfill. Reorg and deployment replay clear affected derived state; private
  service history stays separate. Price-guard settings history remains a
  follow-up at this source cutoff.
- A derived row's source block, transaction order, and log order advance
  monotonically. A pinned state read is end-of-block evidence, without an
  invented event position. A head read lacking a known block has unknown
  provenance; a later attributed read can replace it. An unattributed write
  clears stale attribution rather than inheriting it from an older value.
- Existing rows remain unattributed until refreshed. Signed orders begin as
  signed evidence without an invented chain birth block; replay resets their
  provenance and reapplies actual events. Reward and recycling ledgers also
  name their latest contributing event. Every chain-event-derived table carries
  this provenance or a stated non-event reason. A rebuild from the activity
  feed has block and log position but no transaction position; that missing
  detail stays unknown. Attribution does not establish complete older history.
- Backing measurements distinguish settled, estimated, and not recorded.
  Estimated backing is not confirmed backing. A confirmed measurement can
  replace a newer-block estimate; an estimate cannot displace fresh confirmed
  evidence, although a newer estimate may replace stale confirmed evidence.
- Build history records successive serving periods, including a rollback as a
  new period. Dirty or unstamped sources remain explicit. The indexer and
  agent report their own builds on scheduled runs; failure evidence names
  its bundle commit. Public website, current app, and alpha05 stamps are read
  uncached hourly. Keeper build coverage remains a follow-up. Build records
  contain no users, remain for the deployment lifetime, and are backed up.

## Deployment and restore assurance

- A rehearsal is explicitly local, records whether it uses a fork, and keeps
  scratch output separate from committed records, production data, and keys.
  Its evidence binds the commit, tracked tree, inputs, and planned steps.
  Uncovered steps cannot receive a successful overall verdict. Every signed
  role, expected result, and actual receipt is accounted for.
- Reused deployment identities are re-established from current deployment
  records, not inherited from stale environment settings. Readback names the
  desired state, current fees, roles, funding, anchor, cap day, peer settings,
  routed capabilities, and complete artifacts it actually checked. An allowed
  unset value needs its reason; unread does not become zero.
- Token-pool limits and administration, token cross-chain registration,
  clearance-feed bindings, and keeper arming are not all covered by these
  readbacks. A mainnet venue requires owner-accepted evidence. A relay rehearsal
  checks actual router, token, limit, message, gas, and risk-curse behaviour,
  while disclosing its substitute receiving component; it cannot prove live
  network verification, delay, or manual execution.
- Gas measurements are bounded observations. Instant borrowing uses the
  network-specific measured loan bound in [Lending Balances](LendingBalances.md).
  A successful suite does not establish that every larger proposed operation
  fits a network's transaction capacity.
- Backups preserve legal-hold decision times, record identities, and ordering.
  Restore rejects invalid rows individually and preserves valid historical
  decisions. All retention tiers have a minimum of eight days; a thirty-one-day
  monthly setting stays thirty-one days. Daily observation covers all versions.
- A backup credential is confined to one bucket with the allowed capabilities
  and no prefix restriction; multi-bucket authorization is refused, including
  the newer credential form. Environment settings are data, never executable
  startup instructions. Loading either accepts the complete permitted settings
  or changes none of them.

## Request references and service failures

- Each indexer or alert-service response has a random ten-character reference,
  derived from no user identity. A write returns the reference the app sent;
  a read creates one at the service without adding a custom read request.
  The browser can read the response reference.
- A failed or refused request records the service, method, masked route pattern,
  status, reference and its origin, build, and time. Path identities are replaced
  by placeholders; queries and network addresses are not read into the record.
  Success records no service error. All server failures count; client refusals
  count only from the apps' own origins.
- The private error record keeps at most twenty-five rows per service per hour
  and 300 per day, while counters continue to state how many were omitted.
  Retention defaults to ninety days, bounded from seven to 400. Nightly backup
  and restore preserve it; no public route serves it. Recording follows the
  response, so missing record tables cannot change the caller's result.
- A thrown request still returns the ordinary readable reference and browser
  access headers. The app displays a reference only for a service failure,
  never success, a wallet refusal before send, or an ordinary chain read.
- A write with no response shows its sent reference because it might have
  arrived. A read with no response has no service-generated reference; a
  service error without a reference is a different explicitly stated case.
  A successful chain fallback shows data; if both sources fail, the app
  distinguishes the service's reference from the chain failure without one.
- References remain in memory, outside browser storage, review probes, and the
  app's separate error record. The current app's covered lists and detail
  pages and the new app's service writes have this support. Protection, vault,
  approval, and several Desk read panels, the proxy's read reference, and
  alpha05's failed-read display retain their stated follow-ups. A genuine
  no-such-loan answer is not reclassified as a failed request.

## Indexed Terms and due-date evidence

- The index replays network publications, announcements, withdrawals, effective
  changes, and wallet acceptances from the chain. Acceptance has version,
  fingerprint, time, and transaction; browser state is not an acceptance store.
  A new deployment rebuilds those records.
- Standing is evaluated at read time, including a pending change whose date
  has arrived. A withdrawn version does not count. A record that cannot be
  read, or a build unable to interpret the complete event set, gives unknown
  standing, never a guess that no Terms are in force.
- Ordinary and signed offer books mark a stale maker as not fillable with the
  reason. Signed orders remain stored and can become fillable after acceptance
  is indexed. A lender's own sale listing is not blocked by the lister's Terms
  alone. Current holder checks still apply where an offer token moved.
- A same-pair, single-UTC-day read reports open loans falling due on that date
  and outstanding principal. It uses indexed pause-adjusted deadlines, not a
  fresh calculation from the original term. Sale vehicles, unhealed records,
  and closed loans are excluded. Unread pause or grace history, or a result
  beyond the read's bound, withholds the whole answer. A running pause makes
  dates move; the answer states its time. This is an app read, not a public
  feed route.

## Observed rate curves

- Each lending asset has seven-, thirty-, ninety-, 180-, and 365-day points.
  Outside-source term averages and platform-loan evidence are labelled apart,
  never blended. Each point states its duration range, settings, omissions,
  and that it is an observed fact rather than advice, forecast, or offer.
- The platform band uses only eligible repaid loans with confirmed terms and
  at least three days, weighted by interest actually paid. A linked opening
  rate or missing opening is excluded. Self-originated loans and unknown
  opening parties have separate exclusion counts; later sales do not alter
  that origination test. Multiple addresses cannot prove independent humans.
- Each point needs at least five lenders and five borrowers. A wallet may
  supply at most one fifth of weight on either side, with both constraints
  satisfied on the same weights; infeasible weights withhold the point. The
  result is a quartile band, not a mean. Look-back is the larger of ninety
  days and twice the point's term. Settings remain provisional and disclosed.
- Missing interest evidence from refinance, swap repayment, and partial
  repayment can lower a loan's weight or exclude it; those omissions are named.
  The hourly reference reading now fills the outside-source half independently
  at a settled block for each supported asset and term, at most 40 assets per
  run. It records the latest daily reading, long average and actual window,
  unusual-state verdict, block and time. An unavailable average has no figure.
  Missing series, missing reference, unread source and not recorded day are
  distinct states; earlier history is not retrospectively filled. The reference
  adds no term premium and does not set a platform loan price.
- The hourly writer refreshes today and yesterday and fills at most seven
  missing earlier days. Reads use stored history, cached five minutes, with a
  caller limit that fails closed. A never-computed point states that nothing
  was counted. Withheld points name a defined reason.
- Apps validate the same answer shape and show only supplied counts and facts.
  The page does not invent an unconfirmed-terms count that its answer lacks.
  Shared lending depth and historical lending figures follow
  [Lending Balances](LendingBalances.md); wallet statements follow
  [Activity Statements](ActivityStatements.md).

## Rehearsal and launch evidence

- A fresh live deployment requires a successful rehearsal of the same commit,
  tree, inputs, plan, chain set, and network, with forks less than twenty-four
  hours old. Changed desired state or inputs invalidates coverage. An uncovered
  emergency requires a written reason retained with every deployment record;
  a local verdict guards mistakes, not an operator intending to bypass it.
- A relay plan actually installs its supported receiving components on every
  fork, checks chain identity, and delivers unsent messages in sending order.
  Installation or delivery failure fails the step. The report names lanes,
  messages, fee and gas evidence, and limitations. No relay step means no
  installation or claim that a message was delivered.
- An ordinary pre-deploy verdict is reusable only for the identical tree,
  build-tool version, and build settings. The tree includes non-ignored new
  files and submodule state. Mainnet full regression still runs every time;
  chain-dependent evidence cannot be cached as a tree-only result. A changed
  tree during testing, an isolated shard, or a special layout-break run cannot
  certify an ordinary reusable verdict.
- Leaving an old test deployment's open offers and loans behind needs the
  owner's explicit recorded decision and reason in the plan. Absence of that
  decision preserves the refusal; an old deployment is not silently migrated.
- Mainnet release and broadcasting gates require review findings closed with
  fixes present in the launched tree, resolved threads with closing evidence,
  closed review cards and review-only proposals, and matching coverage and
  findings reports. Coverage below the required complete result needs the
  owner's accepted exception. Unread evidence, including missing access,
  refuses launch. Public results expose verdict and counts; private findings
  remain private. A successful weekly reporting run is not deployment approval.

Additional sources: [November 23](../ReleaseNotes/ReleaseNotes-2026-11-23.md),
[November 28](../ReleaseNotes/ReleaseNotes-2026-11-28.md),
[November 30](../ReleaseNotes/ReleaseNotes-2026-11-30.md), and
[December 1](../ReleaseNotes/ReleaseNotes-2026-12-01.md) and
[December 2](../ReleaseNotes/ReleaseNotes-2026-12-02.md).

## Public position evidence and rehearsal coverage

- A public position lookup needs neither connection nor signature. It accepts
  a marketplace or explorer link identifying network, token contract and
  number, or a wallet address. Wrong contract is explicitly refused. Wallet
  candidates come from the index and are verified against the chain; each
  served network states count, none, or unread/incomplete, with lag and the
  limit of the indexed record. A recent transfer may be missing. A targeted
  token check is distinct from a negative wallet list. Results are bounded and
  rate limited; retry repeats the read. Full identifiers remain visible; fresh
  network-prefixed identifiers also display their matching network and short
  number, never a rounded or mislabelled number. Position worth is the
  protocol's read of current holder, state, debt, assets, risk, dates, held
  and claimable amounts, earlier seller claims, movement restrictions and
  any advance. Unknown prices or unresolved splits remain unknown. It is not
  a marketplace valuation. Claims name asset and quantity, not a bare number.
- A named loan route is dead only from the chain's current answer on its
  single-position page. Lists use indexed verdicts; unread is neither alive
  nor dead, and the review checks before sending. Known dead routes can be
  cancelled by anyone with no reward to the caller. An indexer's older verdict
  cannot override a current chain answer. The lookup never asks for a signature.
- Vault-origin activity is admitted only from the recorded vault of the
  account, with creation established before its event. Incomplete history
  delays the scan; unverified events are not published. Health reports
  incomplete coverage and read failures. Final events take precedence over
  pending observations on a busy scan; stale pending evidence is unknown.
- The deployment rehearsal includes the actual local indexer and configured
  keeper passes, off-chain build checks and staged functional flows on every
  eligible fork. Reports give coverage, exclusions, failures and changes made
  solely to the fork. A missing desired deployment plan or narrowed smoke set
  never establishes readiness. Mainnet smoke coverage and cross-chain flows
  remain owed at this cutoff; a local rehearsal is not evidence of live deploy.
- The daily launch check verifies participation and disagreement of configured
  price sources, with complete registry history or an unknown result; public
  reports contain counts only. Flash lending is expected on, internal matching
  off until its approved build; fee settings and consent/repayment invariants
  must pass launch checks. Unknown cannot satisfy a gate. Feature activation
  beside flash lending requires a recorded review. Governance launch has no
  urgent approval on production; only restart retains its separate short wait.

## Index disagreement, continuity and loan-clock evidence

- Select the furthest proven index for each network and deployment, using
  configured order for a tie. Disclose source and reason for selection.
  Unproven identity cannot establish a current read. With none proven,
  the primary remains the configured origin with unknown or unavailable
  freshness. Switching cancels stale reads and refreshes the page. Writes
  and signed-order books remain at the primary. Secondary market totals
  can omit signed orders and markets that have only those orders.
- The book compares indexed offers with chain state and terms including
  rental payment asset. Disagreement shows the chain value and identifies
  the changed fields without dropping the row. Pending and failed chain
  checks label indexed facts as unchecked. When the index and cached book
  are unavailable, the chain supplies the newest 60 open offers at one
  block. Show omitted, unread and older rows as limits and exclude
  loan-bound and takeover requests. Maker Terms and moved-route status
  remain unknown in that fallback list.
- Claims fallback uses held and retired position tokens, remembered local
  records and explicit lookup. State what it can miss. Activity fallback
  searches the protocol's history backwards in resumable bounded ranges
  and reports blocks covered and unread events. Wallet-named events and
  incoming positions can be found. This scan cannot reconstruct amounts
  or every event linked only by loan. A found seller claim can be checked
  directly. Signed orders set aside no funds and can be stopped on chain
  during an index outage or platform pause. Bulk cancellation states its
  nonce floor and scope, including that other tools can sign above it.
- Index and reminder passes read the published outage window per network.
  A grace-end reminder is held if default eligibility cannot be verified.
  The periodic payment date retains its own clock. A default-rate count
  includes actual time defaults, liquidations and match liquidations
  once at the bad end. Waiting fallback, clean repayment and subsequent
  collection add nothing.
- Address-plan readiness checks both expected common production addresses
  and the deployed code. An incomplete plan is unknown. Position metadata
  names its genuine contract on the network and points only to an approved
  HTTPS app origin where configured. The token number allocation is
  network-prefixed on supported fresh deployments, with legacy numbering
  on unsupported test networks. A familiar picture does not verify a token.

## Read coverage, rebuilding, and service evidence

A result reports the block or coverage its facts come from. Separate safe
or final evidence, partial observations and unknowns. Testnet scans are
scheduled each minute on Base Sepolia, Arbitrum Sepolia and BNB testnet,
with five-minute fallback scans on mainnet. Show rebuilding until a
current safe range has been read through a healthy provider. Historical
market figures wait for their backfill. Retry gaps in ownership, rental
and vault-protection evidence. Unread ownership cannot establish that a
position closed or never existed. A separate chain checker reviews loans
including basket parts and known pairs and distinguishes a discrepancy
from a failed read.

A diagnostics request uses one-use signed authorization where required.
Clean every recorded free-text field and return only supported request
references and measured evidence. Legal holds require a configured
authorized operator; an absent operator list refuses the action. Report
the verified minimum active-loan count and any unknown coverage. Request
traces stay off. Monitoring states the coverage of each check, repeats
blindness notices on prolonged gaps and requires a complete judging
run before closing an incident. Scheduled checks and machine cross-watch
also observe one another.

The same archive admission rules apply at backup and restore. A service
update starts with a verified current backup. A reread explicitly reports
which network records are rebuilt and which independent user data is
retained. Restore preserves recorded signed-offer withdrawals. Operator
reports distinguish complete, partial and unread restoration evidence.

## Live deployment readiness

Live networks take fresh deployments. Forks are the place for simulated
mutations. The settings under review state every relevant switch or the
owner decision that supplies it. Rehearsal covers the complete deployment
with the same build and inputs, carries its verified checkpoints across
machines, and exports the addresses and readback a real run would
produce. A separate sender can resume only from an authorized signed
plan after owner approval. Preparation and verification need no live
sender authority. A rehearsal pass is evidence for the reviewed inputs,
build and settings. The current address plan describes the live testnet
deployments.

Launch review names the exact commit and reviewed settings and covers
every listed network. Missing records and unread checks remain visible.
Check independently reviewed wrapped ETH, the priced network gas token,
vault proxy identity and code, custody roles, exact lanes and launch
switches against the deployment. Mainnet readiness also requires the
applicable vault renewal and lien authority, basket coverage, and the
approved launch posture for urgent operations, grace sales and
notification billing. New testnet deployments start with grace sales,
basket loans, rate auctions and claim by anyone off. The December 25
wave reported all 343 intended setting checks on the three testnets.
The December 28 signed rehearsal ran against copies of the testnets. The
restored live address plan is for checks and refuses a new rehearsal or
deploy until fresh addresses are planned.

## Open positions and loan history

Publish outstanding debt, collateral, rate and dates with their observation
block. Older evidence cannot replace a newer observation. Refresh both
loans in a shared top-up and all affected basket legs after a change.
Separate accrued unpaid interest, amounts paid and waiting, earlier
seller entitlements and money still held for each side. Partial collection
keeps the claim open for the remaining assets. Report a closed position
as a receipt with its history.

Rate references annualize growth of each market's borrowing index between
observations, with independent confirmation from that market. Require
agreement from more than half the configured sources. Count each market
once. A missed observation requires a new baseline before contributing.
Daily price history records UTC highs and lows and retains 90 days of
completed swings. Newly supported assets need 30 days of evidence before
qualifying above the lowest tier.
