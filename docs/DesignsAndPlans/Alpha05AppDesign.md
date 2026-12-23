# alpha05 — the connected app rebuilt from the functional specs

**Status:** Design v2.3 (2026-11-05), revised after three external review
rounds and a review against the functional specifications (note at the
end); owner direction approved, build not started.
**Module:** `apps/alpha05` (new), replacing `apps/app` at parity.
**Governing specs:** `docs/FunctionalSpecs/ProjectDetailsREADME.md` (canonical),
`TokenomicsTechSpec.md`, `KeeperOperations.md`, `VaultOperations.md`.

**Specification precedence.** The canonical spec decides intended behaviour.
`Alpha02ConnectedApp.md` and `WebsiteReadme.md` describe the current app:
their *presentation* (pages, layout, labels, component names) may change
here with a stated reason, but every *behavioural and funds-safety*
requirement in them stands until a recorded owner decision replaces it.
The feature matrix this design serves (one row per thing a
user does or must see, each with a status, a page, a data rail and its
contract entry points; 396 rows after the spec review and five review rounds) is kept in
the owner's private project files; its
shared rules are the ones below and rows cite them by name.

---

## 1. Why a new app

The current app grew one paragraph at a time. Every review that asked for
transparency added visible text, and the app had nothing that could fold text
away (one collapsible element, no help panel), so the loan page came to carry
ten option cards and about eleven thousand words of copy. Most money actions
take two wallet prompts. The owner's direction (2026-11-05) is to build the
app again from the functional specs, for a user with little DeFi or banking
knowledge, with guidance that does not clutter the page, confidence through
predictability, and the fewest clicks modern consumer finance expects, and to
do it architecturally clean and transparent on every fund movement. No logic
is carried over from `apps/app`: the old app is read for edge cases, never
imported, because many platform features are missing from it.

## 2. The rulebook

Every route PR cites these rules by name. A rule a PR cannot meet is stated
in the PR, never worked around.

### RB-TIERS — three text tiers

Every piece of text on a page is in exactly one tier.

- **Tier A, consent, funds and consequence, always visible in both modes.**
  Anything a signature or a decision depends on: the review receipt rows,
  the accept terms the signature binds, the risk consent, every "You can
  lose" line, the sanctions banner, the plain statement (where a side of a
  deal is not priced by the protocol) that default means the entire
  collateral transfers directly with no price-based liquidation, what a
  listing does to the counterparty, every stated unknown, and the
  *consequence* of a race or a hold (the cure window can close when the
  lender finalizes or opts into the backstop; an accepted sale holds
  settlement until it completes; a listing or a reward expires at a
  stated time). What may move off the page is the mechanism, never the
  consequence, the current blocker or the available remedy.
- **Tier B, status and next step, visible, one sentence.** "Due in 28
  days", "Grace ends Dec 7", "You can repay now", "Held: a sale is
  completing".
- **Tier C, mechanism and background, one tap away.** How the race arises,
  why the protocol holds the action, how listings expire, how a tier is
  computed.
  Tier C has two homes (#4518). A sentence's own explanation stays a copy
  entry behind its "Why?" button. How a whole feature works moves to the
  user guide, one section per topic, reached from the topic's heading
  (RB-HELP below), so the app keeps no second copy of the guide. Money facts
  never move there: every figure, consequence and remedy stays on the page
  as tier A or B.

**Tier A overrides every folding and word-budget rule.** A typecheck-time
guard refuses an inline Basic-mode paragraph over a word budget unless it is
tagged tier A, so long text has one legal home.

### RB-HELP — one help system

A one-line summary followed by a "Why?" (or "How does this work?") link that
opens a side panel (a bottom sheet on phones) rendering the full explanation
from the same copy key, so the copy catalog and the locale bundles stay the
one source. The panel ends with a deep link to the matching section of the
user guide. The same component serves Advanced mode: each Advanced feature
gets a one-screen primer (what it does, when to use it, what it costs, what
can go wrong) opened from its card header, and every protocol term shown in
Advanced mode is a tap target that opens its glossary entry. Tooltips are
not used: they fail on touch screens, cannot hold a long explanation and
are poor for screen readers.

**Topic headings (#4518).** A heading whose topic has a section in the
reader's mode of the user guide carries a guide icon right after it
(RB-ICONS). The icon opens the same panel on that section: the section's
summary first, a "Read the guide" button that shows the whole section, and
last the link to the whole guide at that section. The text comes from the
shared guide package (`@vaipakam/user-guide`) in the reader's language,
loaded when the panel first opens, with English shown and said to be English
where the guide has no translation. Which heading opens which section, per
mode, is one data file (`src/shared/help/guideTopics.json`); a heading whose
mode has no section shows no icon. The app's typecheck refuses an entry whose
section is missing, or has no summary, in any language the guide ships. The
section renders as plain elements only: no raw HTML, guide-section links go
into the guide page, other links only when they are https, pictures as their
alt text.

### RB-ACTION — action-first pages

One primary action per screen, chosen from the viewer's role and the
position's state through RB-ELIG; every other option in a list under "Other
options", each opening its flow in a panel. For a lender's running position
the first thing stated is the option that forfeits nothing, leaving it
alone: conditionally, never as a promise of repayment, saying when the
loan's own terms pay (during the term on a periodically settling loan, as
each part arrives on a loan that permits partial repayment), and saying so
while those terms are not yet known; every exit is then shown with its
cost, and whether it is open, before the tool behind it opens, and an exit
that is closed explains why, names what remains open, and names a remedy
only where this session can offer it. A status card stays on the page
only while something is pending (a listed sale, a pending refinance, a
close-out that is ready). Rarely used controls sit under an "Advanced
settings" fold inside the card, with a labelled safe default already set.

### RB-ELIG — one eligibility rule per action

Every action (repay full or partial, add or withdraw collateral, claim,
sell, list, refinance, offset, handover, extend, swap-to-repay, position
transfer) is admitted by ONE shared verdict, computed once in the
eligibility module and used by Home quick actions, Positions rows and every
panel alike. The verdict distinguishes at least: an open, unaccepted lender listing
(holds ONLY the offset close-out and excess-collateral withdrawal; full and
partial repayment, the direct early close and adding collateral stay open,
as the canonical spec states: "repayment is never held"; the lender's own
direct instant-exit sale is refused while their listing stands); an accepted
lender sale completing on a running loan (repayment and the other
settlement actions are held, with a fresh pre-send re-check; this hold is
sourced from the current-app specification's behavioural rule, "accepted-sale
pause of borrower settlement" (A02 L4969-4999), binding under RB-PRECEDENCE,
over a window the canonical spec permits but does not name: PD L2702
completes a listed sale in the buyer's acceptance transaction and PD L1100
names the accepted-sale state only to stop a time-based default);
fallback resolution (the borrower's cure stays open until the lender
finalizes the claim or opts into the backstop); a standing refinance
request; an offset link; a pending swap order; a protected-account lock or
queue (a lock blocks new payouts and new positions, taking a lender
position by sale or a borrower obligation by handover included, and never
blocks loan servicing); the Terms gate (which never holds taking one's own
free assets out, releasing an existing payout, withdrawing a settled claim,
a seller claim included, requesting an unlock or increasing protection);
the sanctions tier; and each switch in RB-SWITCH.
Where the Diamond exposes a verdict (the sale-exit verdict, the accept
preview, the preclose and claim previews) the app reads it; where it does
not, the rule is written once in the module and the gap is a recorded
finding. Where the verdict cannot be obtained (the read failed, or the
deployment cannot give it) the surface says so and does not offer the
action; a refusal the app has no words for is still a refusal, never
permission; and where the protocol names the earliest moment a refusal can
lift, that is stated as a time alone, never as a promise, with a note that
a step someone chooses (cancelling a listing) can lift it sooner.

### RB-SWITCH — action-by-switch table

Five classes of switch, each named by name wherever a row or a surface
mentions a pause. The effect is defined per ACTION, not per switch: an
origination control blocks new positions, a lifecycle-feature control
blocks that feature's action on an existing loan too (whoever initiates
it), and a keeper execution control never blocks a user action.

| Class | Examples | Effect on user actions |
| --- | --- | --- |
| 1a. Origination switches | offer creation or accept paused, auto-lend (intent fill) enable, partial-fill matching, lender-intent enable, periodic-interest admission, the fee-entitlement tariff, and the app's own operational switch over position-opening flows (posting and accepting offers, listing and renting NFTs, depositing VPFI) | Block new positions and new enablement only; everything on an open position stays available (repayments, claims and withdrawals included); a paused flow says that existing positions are unaffected |
| 1b. Lifecycle-feature switches | auto-extend enable, auto-refinance enable, internal-match liquidation, the discounted liquidation path, prepay-listing enablement, the backstop opt-in | Block that feature's action on EXISTING loans as well (an in-place extension reverts while auto-extend is off, whoever sends it; the auto-refinance switch stops the MATCHER filling a refinance request — a lender accepting the holder's tagged offer directly is not automation and is never blocked by it, per the canonical spec's Borrower Position Authority); the surface names the switch and what stays open (repay, add collateral, claim, the direct exits), and states the posture in every case, on, off, the protocol paused, or not currently known (still loading, or the latest read failed), never by silence, which would imply automation is available |
| 1a and 1b alike | any feature switch | A user can always revoke their own consent while the feature is off |
| 2. Global administrative pause | the protocol pause (manual, or a time-bounded automatic pause) | Stops new positions (offers, accepts, matches), claims, withdrawals, liquidations, defaults and the keeper-driven settlement steps; leaves full repayment, partial repayment and adding collateral open so a borrower can always lower their risk. The paused time is credited to every open loan's due date and grace end, and the surface shows the effective deadlines beside the original due date (offer, intent and listing expiries do not move). Stated exceptions, each named on its surface: after three unbroken days of an administrative pause the owner's escape withdrawal (bounded as a depository withdrawal, closed to a sanctioned wallet, not opened by an automatic pause, which also does not restart the count) and a protected account's queued payouts keep releasing; tearing down an expired or dead listing, and lowering or withdrawing one's own notification-fee consent, stay open. While the protocol is paused a preview reports the pause and nothing narrower |
| 3. Asset-level pauses and screens | token screen, distrusted price, deposit pause on an asset | Block that asset's new positions and the routes that need its price; the surface states what remains |
| 4. Keeper switches | each keeper pass's arming, the protocol-wide delegated-keeper pause | Never block a user action: position owners still act on their own positions directly and permissionless liquidation stays available, only third-party keepers are frozen; the keeper is a convenience service, so a switch only changes who runs a step; the Console names each |

A contract that diverges from this table is a recorded divergence in the
audit, never contradictory copy. (This table follows the canonical spec's
"Global Pause Leaves Repay And Add-Collateral Open" rule; an earlier
revision said claims and withdrawals stay open under the protocol pause,
which is the rule for the app's own operational switch in class 1a, not
for the protocol pause.)

### RB-REVIEW — review reads plus final authorization

The receipt is built from chain reads at review. Before the wallet opens,
the app re-reads every transaction-critical fact (the eligibility verdict,
amounts, deadlines, the current holder, protected-account state). Changed
economics or disclosures reopen the review and invalidate consent; an
unreadable safety prerequisite withholds signing; an advisory simulation
failure is shown, and the user may proceed only where the spec allows it,
stated per flow. The reason shown for a refusal is the platform's own
first refusal, in words the reader can act on, never re-ranked or reworded;
a refusal the app does not recognise still stops the action (the app can be
older than the deployment), and a measured figure is attached to a refusal
only when the platform supplied it. A change of network, deployment,
wallet, position or asset pair mid-flow clears every answer at once and
holds signing until the new context has its own. Once a transaction has
been handed to the wallet there is no silent retry that could leave it
ambiguous whether the action may still confirm. A Confirm that stops
without opening the wallet always says why on the review: what the re-read
found, or, when the consent was cleared while it ran (by the reader, or by
a re-read that found new figures), that the consent was cleared and the
wallet was not opened. A review never quietly resets.

### RB-GAS — every write carries the shared gas margin

Every contract write is sent with a gas limit of a fresh estimate plus the
margin every sender in the repository uses (30%, rounded up), never at the
node's bare estimate. An estimate is the least gas the call needs in the
latest block, and the write mines in a later one; a call whose cost grows
with time (an oracle read, accrual, a limiter that refills) can then run
short and revert with no reason. Unused gas is not charged. The estimate is
asked of the wallet's own provider first, then the app's endpoints. When the
call reverts on estimation, or nothing can estimate it, no limit is set and
the wallet estimates and reports the refusal itself, as it always did. A
batch whose estimate must be taken on a stricter form (claim everything)
sets its limit from that estimate with the same margin. There is one sender
for this, and a lint rule refuses any write that bypasses it.

### RB-CONFIDENCE — predictable confidence

The same four things on every write, so the app is learned once: a review
receipt before the signature (You receive / You lock / You may owe / You can
lose / Fees / When this ends, plus one plain line per Advanced option the user
changed from its default, plus a fixable-items eligibility checklist: wallet,
network, sanctions status, token validity on both legs, balance, consent,
with any shortfall named as an amount and an asset); receipt amounts are
exact to the token's smallest unit, never rounded, and a typed amount is
sent exactly as typed or refused with the token's decimal places named; the
flow says how many wallet confirmations may be needed and in what order,
and narrates the current wallet step; a simulation of what will happen; a
progress line while the transaction runs; a finish card that reports the *measured*
outcome (never the requested amount), what to watch next, and the next
action as a button. Errors are written as next steps. A first-run
introduction is three dismissable cards on first connect, never a tour over
the live page.

### RB-CLICKS — minimal clicks, measured

Every common job within three decisions from Home; a screen that only asks
the user to confirm what the app already knows is a wasted click. Home shows
each position with its next action as a button; Borrow and Lend open
prefilled from the last pair used; forms validate as the user types with the
fix stated inline (a field's error appears once the reader leaves it or asks
for the review, then follows each keystroke, so nobody is told off mid-entry); amounts carry a Max button and a numeraire equivalent;
impossible choices are greyed out with a count of what remains rather than
refused later. Where the wallet supports call batching or a permit the
contract path accepts, approval and action are one wallet prompt, with the
two-step path as the fallback and the receipt saying which it will be. A
signature-based approval is used only when live preconditions make it
valid; if it is declined or unavailable before any transaction is submitted,
the classic approval path follows. When a check made after a token approval
stops the action, the approval is put back to what it was (best effort, and
only if nothing else changed it), and a failure to put it back is said
beside the reason, never left silent; approval resets are named honestly.

In a flow built as a step wizard (RB-WIZARD), the decisions this rule counts
are the wizard's steps; the review and the signature are confirmations, not
decisions. "Prefilled" there means the asset pair only: an amount, a rate, a
term or a collateral is never filled in for the user, and a switch that
starts at a stated setting is listed at the review (#4520).

The numeraire equivalent (#3225) is one shared line under a typed amount,
and the same words in a review's rows. It is the protocol's own valuation
now, by the rule it uses for loan-to-value (a principal rounded up, a
collateral rounded down), in the numeraire's own symbol, read once typing
pauses rather than on every keystroke. An asset the protocol gives no price
is said to be valued at nothing, a price the protocol's sources dispute is
said to be why no value is shown, and a value that could not be read is said
to be unread: the line never shows a figure the protocol would not stand
behind. In a review the rows are informational, never binding, since the
price moves after signing. The borrow and lend forms and the take-an-offer
review carry it.

### RB-MODE — mode is defined per capability

Basic is the default. A capability is Basic when a first-time user needs it
to complete or stay safe in a plain borrow, lend or NFT-rental lifecycle
(post or accept an offer, see the position, repay, add collateral, claim, be
alerted, keep the vault safe), or it is a consent, a deadline, a held balance
with its recovery claim, a settlement outcome, or a risk disclosure.
Advanced is optional optimisation, alternative exit and settlement routes,
keeper and automation configuration, reward and tier mechanics, the trading
desk, protocol operations, governance and data-rights tooling. Navigation is
derived: Basic navigation shows a page when it holds any Basic capability,
and a Basic user following a claim, withdrawal or deadline link never lands
on a page that hides what the link promised. Advanced is the same guided
product with more unfolded: the same help system, primers and glossary
reach every Advanced control. Switching mode never navigates, and the
selected mode persists for the user. A Basic user who opens an Advanced
route directly is oriented and offered a path back to the guided flows. In
Basic, the advanced paths of a chooser share one explicit, labelled action
that switches the interface to Advanced in place, always the user's own
choice, never a side effect. The ways out of a lender position are not an
advanced topic: that each exit exists, what it costs and whether it is open
is Basic in every view; only the tool behind an exit may be Advanced.
Advanced is the same steps with more fields per step: a flow built as a step
wizard has the same steps in both modes, and Advanced shows its extra
choices inside them (RB-WIZARD).

### RB-WIZARD — one decision per step, in both modes

Every flow with more than one decision is a step wizard, in Basic and in
Advanced alike (#4520, owner decision 2026-12-14). Each step asks one
decision and carries its own info icon. The flow's page shows four stages:
what you want, amount and terms, review, sign. Rules:

- One form state, one set of checks and one review. The steps are a way of
  showing the form, not separate forms, so Back never loses a value, and the
  review can open any step and return to the review.
- Next shows the errors of the step being left and moves on only when it is
  complete. The review opens on a complete form only; otherwise the wizard
  returns to the first step that is not.
- Nothing is filled in for the user: amount, rate, term and collateral start
  empty. Switches that start at a stated setting (the expiry, how interest is
  charged) are listed at the review. Only the asset pair may come from the
  user's last use.
- The review lists every money fact and how many signatures follow; signing
  happens only after it.
- A change of network, wallet or deployment while a flow is open clears it,
  and the app says so; nothing is sent.
- Advanced offers "Show on one page", the user's own choice, off until
  turned on and remembered on their device. It is a layout of the same
  state, with the same checks and the same review.
- In Basic, a choice only Advanced shows that is still set is named by the
  notice that can clear it, on the last step, and its checks run there.

The request and offer form is the first flow built this way. The instant
borrow, Auto-lend set-up, the rental flows and the position actions follow
in later changes.

### RB-CLAIM — one claim flow, many entry points

One shared claim flow (eligibility, payout description, venue, measured
outcome, partial-failure handling) reached from Claims, Home, Position and
Rewards; Claims is the canonical list, not the only button. "Claim
everything" has one canonical inclusion list: loan proceeds (lender and
borrower claims), interaction rewards whose preview completes, eligible
held rewards, un-lent intent capital, free (unencumbered) vault VPFI (an
opt-in, off by default, because that balance backs the fee-discount tier and
pulling it lowers the tier) and, for a payee, withdrawable payroll (the
canonical spec's Batch Claiming names all of these); it excludes
seller-interest claims and anything whose preview cannot complete. The
payee's own page is not yet specified and is a proposed row; the batch leg
is canonical. Each payout is shown for individual include or exclude before
signing; the batch is offered only once every ready amount it would include
is known (a still-loading balance is never silently omitted, and a balance
that cannot be read is named as excluded); the batch is bounded, and a
remainder is collected in a second batch rather than in a transaction that
would fail; the same sanctions posture as an individual claim blocks it
before signing; a bounded rewards leg may leave a residual, which is shown
with a re-claim. The batch reports each leg's measured outcome; a payout
another party finalized between preview and signing is skipped, not fatal,
and anything skipped stays listed to claim on its own; a failed leg never
disappears.

### RB-CLAIM-WITHDRAW — claim and withdraw as one action, stated as two steps

A loan claim pays the position holder's own vault, and only a withdrawal
takes it to the wallet (the step a protected account's delay gates). Every
claim entry point (a payout's card on Claims, the loan page, Claim
everything) offers the choice up front: "Claim and withdraw" leads, "Claim to
my vault" keeps the payout there to lend or post as collateral. The review
states which: the two steps and the second confirmation, or the choice to
keep. Once the claim confirms, the app opens the ordinary vault withdrawal
for exactly what the transaction's logs show the claim credited to the vault
for the claimed loans, one asset at a time, each with its own review, dry
run, protected-mode route and finish card; never for the amount the review
promised. The credited assets are read from the transaction's own records,
so a token a claim-time match paid in is found too; a credited asset whose
standard the app cannot name is counted and left to the Vault page, never
guessed. Kept payouts are said to be in the vault and the withdrawal is
still offered. A withdrawal refused, failed or closed before it moved
anything leaves the claim done and the money in the vault, said so, and is
offered again; one that went through, was queued or could not be measured
is never offered again, so a second confirmation cannot draw other funds.
The withdrawals open only while the reader is connected as the network and
account the claim ran for; otherwise that is said instead. The claim's
finish card cannot be closed while a withdrawal it opened is out. In Claim
everything only loan payouts are withdrawn; every other leg goes where its
own row says, and the review says so. The wallet batching both steps into
one confirmation is a follow-up; until then the wallet asks twice and the
review says it will.

"Ready to claim" leads Claims and Home: the per-asset total of every loan
payout whose claim rule is open now (the same verdict its button reads),
ERC-20 amounts summed, each NFT its own entry. A payout that waits, could
not be read, or is a lender's on a loan in fallback (whose claim runs the
match first, so its asset and amount are settled only then) is counted
apart and named, never added in; an incomplete
position walk is said to limit the total; and the total is never called
received, since a claim pays the vault.

### RB-RAILS — three data rails

| Rail | What | Source | Freshness |
| --- | --- | --- | --- |
| World | the offer book, other users' loans, rates, activity, metrics | the indexer's database, invalidated by its push rail | the indexer's own ingest per chain (a few minutes on the current multi-chain rotation); the push rail announces changes and reports its own freshness, so a quiet rail is told from a stalled one; a stale-data notice once the index has not advanced for half an hour; a stalled or unavailable indexer is a degraded-source warning, never a confident empty list |
| Own, when connected | the user's positions, vault, allowances, claimables, pending rows | the chain, through the user's wallet provider first, the read-only proxy as fallback, and a user-supplied endpoint where the deployment's credential policy permits (the specs ask for provider failover; the order is this design's) | invalidated by signals (own receipt, push hint for the address, focus, reconnection) AND refreshed on a bounded safety interval while the tab is visible (default 60 s, rail-health dependent), paused while hidden; reads that gate an imminent money decision refresh per block while it is on screen; the user's own confirmed action refreshes its views at once in every open tab; a money action fired from a list row is re-checked against the chain at the click; a receipt triggers reconciliation, it does not carry every balance |
| Pre-sign | the receipt, simulation, gas | the chain, same provider order | at review, re-checked before signing per RB-REVIEW |

Every world-rail figure carries its block and age; a time the index does not
know is shown as unknown, never guessed. A figure the app could not read
says so; "nothing here" is shown only when the source positively returned
zero, and a failed or partly read list is unknown, never empty. The receipt
is never taken from the index; governance-tunable display values may come
from the indexer's configuration snapshot, with the chain as the fallback,
but anything the user signs against is read live from the chain. Public chain reads
without a wallet are allowed where verification or recovery needs them (the
NFT verifier, public analytics, the Console, independent recovery), through
the bounded read-only proxy or a public endpoint; "no platform RPC per
visitor" is an efficiency target for the world rail, not a prohibition.

### RB-A11Y — accessibility and i18n

Keyboard and screen-reader operable, WCAG AA contrast, from the first route
(a commitment of this design; the specifications are silent on it). Mobile
first: the same destinations on phone and desktop, with bottom navigation on
small screens and a persistent layout on larger ones (below 720 px a bottom
bar of the first four destinations and More; from 720 px a one-row header of
brand and wallet over a left column, a rail of icons above short names up to
1023 px and a panel of icons beside names from 1024 px, the pages only
Advanced adds grouped under their own label after the Basic ones, and the mode
and theme controls at the column's foot; from 1024 px the panel can be
collapsed to its icons by an icon-only main-menu button (three lines) at
the far left of the header, the pattern everyday web apps use, named "Main
menu" for screen readers with a hover tip and stating whether the panel is
expanded, the choice remembered per browser, and while collapsed a resting mouse (after about 0.3 s, hidden again
0.5 s after it leaves) or keyboard focus reveals the full panel over the page
without moving it, Escape hiding it; folding, revealing and unfolding
slide the panel and the page beside it over a quarter second on the standard
easing while the names fade and the icons stay put, with no motion at all for
a reader whose device asks for reduced motion; the breakpoints follow the common
compact, medium and expanded window classes); on a phone a form's primary
action, with its live summary, and a review's Confirm rest just above the
bottom bar at full width, where the thumb reaches, while the rest of the page
scrolls under them; an unknown route shows
a recovery page, and a display failure is contained to a recovery card that
says funds and on-chain positions are unchanged. Every string in the copy
catalog; locale bundles override per key, and the language rules of the
current-app specification stand: English is the source language; a language
whose translation is unfinished may be offered and then shows English, never
raw keys or a broken page; the chosen language applies at once, persists and
carries across the platform's own subdomains; a right-to-left language flips
the layout direction before the first paint; protocol terms (VPFI, HF, LTV,
asset and network names) and any word the user must type back as a
confirmation stay verbatim in every language; a language offered as
translated shows it everywhere, and a new surface is translated in the change
that ships it.

### RB-ICONS — icons with fixed meanings

An icon draws the eye to what a page needs from the reader; it never carries
a meaning on its own. Every icon sits beside the words that say the same
thing, and is hidden from screen readers, so the text is the whole message
and a reader who cannot see the icon loses nothing. The one icon that stands
without a word is the info button below, because the sentence it follows is
its label. The icon families are:

- **Meanings** (a closed list; one shape each, never reused for anything
  else): something to act on (the warn tone), something blocked (the danger
  tone), done (the ok tone), funds leave your wallet (a receipt row that
  moves funds out, or an approval that lets them move), a signature or
  wallet prompt (the confirm button), waiting on the chain (signing,
  submitted, mined), unknown (a figure the app cannot substantiate, beside
  the word "unknown"), and more about this (the info button "(i)" right
  after the sentence it explains, which opens the help panel of RB-HELP; its
  accessible name is "Why?", its description is that sentence, and its tap
  area is at least 44 px square; no hover tooltip, since touch has no hover).
  A second member of the same "more about this" kind, a topic icon (an open
  book, #4518), sits right after a topic heading and opens that topic's
  section of the user guide in the help panel (RB-HELP); its accessible name
  is "About" and the heading, and it has the same 44 px tap area. The info
  button explains one sentence; the topic icon opens the guide on a whole
  feature.
- **Places**: one icon per destination of the page map, beside or above the
  destination's name on the phone bar and the desktop column. The one place
  the names fold away is the desktop panel the reader has chosen to collapse:
  each link keeps its name for screen readers, and a resting mouse or
  keyboard focus brings the names back. The button that folds it is the
  main-menu button (three lines) at the far left of the header, the one
  control without a visible word: its name "Main menu" is spoken, with
  whether the panel is expanded, and the browser shows that name as a hover
  tip. The tip only names the control, never explains anything, so RB-HELP's
  rule against tooltips for explanations is not touched.

- **Settings topics**: a labelled Settings card or field can show a topic
  icon beside its heading, such as a bell for Alerts or a monitor for
  Display. Topic icons are hidden from assistive technology. The label
  still identifies the topic on its own.

A plain information notice carries no icon, so an icon always means the
reader should look. A new meaning is a change to this rule, not a local
choice. Counts on navigation (such as "Claims 2") arrive with the pages that
own them. Shapes come from one open icon set (ISC licence), drawn inline in
the current text colour, so they follow the theme and contrast of their text.

### RB-FUNDS — fund transparency

Every fund-moving flow states the movement in plain words on the receipt
(payer, receiver, token, gross, fee, reason) and the finish card reports the
measured outcome, never the requested figure: the protocol records a payment
or deposit only when all of it arrived, so what arrived is what is stated.
A route the app cannot drive says so instead of offering a
button that would fail. A feature whose prerequisite cannot be verified is
never an actionable signing step; an unavailable convenience may ship with
its gap disclosed.

A transaction that mined and reverted is reported as changing nothing, and
the finish card adds why where the chain lets it be read (#3482): when the
receipt spent the whole gas allowance, it names that allowance and says it
most likely ran out of gas; otherwise it replays the call on the state just
before its block and states the protocol's refusal as the likely reason,
since a transaction earlier in the same block, or the block's own later
time, can change it. A replay that goes through says that one of those two
changed what the call relied on, without claiming which; a replay that
cannot run says so. The reason never changes the verdict.

The protocol's dry run that follows an approval is asked only of a chain
source that has reached the block the approval landed in, at that source's
head, never at whatever latest a lagging or load-balanced node reports: a
source still behind it would read the allowance as it stood before the
approval and refuse a step the approval already allows, and the flow would
then put a good approval back. A source that is behind is passed over for
the next; when every source is behind, the flow waits briefly and asks
again, and a check that still cannot run is stated as unread, never as a
refusal. Each source gets a bounded time to answer one question (fifteen
seconds); one that has not answered by then is passed over like an outage,
so a wallet provider that never answers cannot hold a review's re-check
for minutes.

A token amount is written for reading: digit groups, and a fraction
shortened to four places once there is a whole part, or to four significant
digits below one, cut toward zero and never rounded up, so a small amount
never reads as zero. A figure that lost digits is marked approximate (≈),
and every receipt with such a figure offers its exact figures, every digit,
in place: its amount rows, and every figure written inside a sentence of it
(a row's text or a "You can lose" line), switch together. A figure the protocol will act on exactly as written (an approval,
a tariff ceiling) is always shown exact, in the review, in the wallet step
and in what a stop reports about putting it back; so are the two figures a
measured outcome compares when they differ, since shortened they could read
the same. In a receipt, labels and values
sit in two even columns so a long label never squeezes its value, with a
hairline between rows, the label above its value on a phone, and a number
is never broken across lines.

### RB-INTEGRITY — page integrity

The app runs only script it serves from its own origin; the few scripts
that must run before anything else loads (theme, language and direction,
start-up failure notice) are allowed by their exact content, so any other
script placed in the page is refused. The app never turns text into code at
run time, and its policy says so; a dependency that needs that is a finding
to investigate, never a reason to loosen the policy. Network destinations
are limited to the configured list: its own origin, the platform services
the build is configured with (the indexer, its live-update channel and the
alert service), the chain endpoints of the networks it supports (the
read-only proxy among them), the token-screening services it calls and the
services its wallet connectors need. The build writes that list from the
same settings the app reads, and a build that cannot name one of its own
endpoints stops instead of shipping. The policy ships report-only: requests
outside the list are reported and still made, a review of the deployed app
fails on any such report, and it is enforced only once a deployed build has
been reviewed clean; until then the Help page says the list is not yet
enforced rather than implying it is. No report is sent anywhere, since it
would carry the address a visitor was on. Nothing claims protection against
a compromised deployment, which serves its own policy, or against software
on the user's own device such as a browser extension. This is a deployment
acceptance criterion (§3.2): a route does not reach parity on a deployment
without it.

The review is taken with a wallet connected, since some destinations are
reached only then (#3476). A connected session must reach no host outside
the list, and a third-party library must not reach one on the app's behalf.
The wallet picker is used only to connect. The connected account surface
(the full address, a copy action, the network, a switch to each other
served network, and disconnect) is the app's own, because the picker's
connected surfaces look up a name-service name on a network the app does
not serve, from an endpoint the page does not name. The app shows the
address itself. The committed live driver `e2e/live/console-watch.cjs` walks
the main routes connected, on desktop and phone, and fails on any app console
error or warning, any report and any failed request.

### RB-GOVERNANCE-QUEUE — queued governance changes are public

Every change governance makes waits out the governance timelock's delay,
and the wait protects users only if they can see the change. So one public
page, reached from the footer without a wallet, lists every operation the
timelock holds on the chain the screen describes, soonest first, with when it
can run, in words what it will do, and its exact call. The queue is read from
the timelock's own storage, and every value on the page is read at one block,
which the page states. What a change will do is shown only when its calls,
read from the chain's schedule records, hash to the id the timelock stores;
a change whose records were not found or do not match is still listed, with
its id, its time and the reason its action is unknown. A call the app cannot
decode is named as such, never guessed. A chain with no timelock recorded, a
failed read and a failed re-read are each stated, never shown as an empty
queue. The page also says that a queued change does not expire: it stays
runnable until it is run or cancelled.

### RB-CONSOLE — the protocol's settings are public, with their source

One public page, reached by direct link with no wallet and never withheld
by the Terms prompt, states the protocol's settings and switches on the
chain the screen describes. It has no controls: every change goes through
the governance queue, which it links. Each value is labelled by name, and
a setting whose zero means none set is written as unset or off, never 0.
The settings come from the index's snapshot only while it is dated, at
most a day old by the reader's clock, not marked behind a governance
change, and labelled (the index tied its names to the code that
answered); otherwise from one read of the chain at one block, with the
reason stated. A chain answer from a block before the snapshot's (or
before the change the snapshot is behind) counts as failed, and with no
usable answer the settings are unknown, never unset. An answer whose time
is ahead of the reader's clock has an unknown age and is marked
unverified; one more than a day old is flagged. When this build's ABI does
not describe the code that answered the settings bundle, the page says
the protocol's code has changed since the app was built and lists the
bundle's settings as not answered. A setting that can change without an
on-chain announcement says so when shown from the snapshot. Every switch
of RB-SWITCH is named with its class and what it blocks; one the readers
do not publish yet is named with its state as not read, never left out.
The global administrative pause is read live at one block, never from the
snapshot, with what it stops, what stays open, and when an automatic pause
could next start against the reader's clock. Whether governance's pause,
which has no set end, is in force comes from the pause log, because it can
run together with an automatic window; a refresh that fails while an older
answer is held states the pause as unknown. Under governance's pause the
page states when its escape route reopens withdrawals of what is free, or
that none is scheduled, since withdrawals are not closed for good. A
snapshot that does not list the settings it left unanswered is not used,
so a setting it omits is never dropped from the page unnamed. The page says it shows a
subset and names what it omits, says a retune never reprices an open
loan, and lists no running total as a setting. Keeper posture waits on
RW-78.

### RB-STATUS — every matrix row has a status

`approved` (canonical intended behaviour), `proposed` (a departure or new
shape; built only after the owner records it), `blocked` (needs a contract,
keeper or indexer capability that does not exist; ships only with the gap
stated), `divergence` (code and spec disagree; recorded in the audit, the
app follows the spec). A `divergence` row is not outside parity: before
cutover each one carries an explicit disposition, which is one of a
verified resolution (code or spec corrected, row becomes `approved`), a
recorded owner decision, or a named release blocker. A release blocker is
tracking, not a disposition that releases: the domain does not switch while
any release blocker is unresolved.

### Named rules the matrix cites

The feature matrix cites some rules by shorter names than the headings
above. Each resolves here, so a route reviewer needs no private file:

- **RB-VISIBLE** = RB-TIERS applied to safety: deadlines (reward expiry
  soonest deadline and final warning, grace end, offset deadline, listing
  expiry), held balances with their recovery claim, settlement outcomes
  (debt cleared vs proceeds paid) and the consequence of a race (the cure
  window can close; a backstop opt-in closes it; an accepted sale holds
  settlement) are Tier A or B and stay on the page in Basic. Inbox and
  alerts supplement, never replace. Accounting detail and mechanism are
  Tier C.
- **RB-TIER-OVERRIDE** = the last paragraph of RB-TIERS: Tier A overrides
  every folding and word-budget rule.
- **RB-REFRESH** = the Own rail row of RB-RAILS: signals first, plus a
  bounded safety refresh while the tab is visible (default 60 s,
  rail-health dependent), paused while hidden; per-block refresh for the
  reads that gate an imminent money decision; own confirmed actions
  refresh every open tab at once; a receipt triggers reconciliation and
  carries no balance.
- **RB-PUBLIC** = the last paragraph of RB-RAILS: public chain reads
  without a wallet are allowed where verification or recovery needs them,
  through the bounded read-only proxy or a public endpoint.
- **RB-PRECEDENCE** = the "Specification precedence" paragraph at the top:
  the canonical spec decides behaviour; presentation in the current-app
  documents may change with a stated reason, behavioural and funds-safety
  requirements stand until a recorded owner decision replaces them.
- **RB-FOUNDATIONS** = §3.1 and the first sentence of §3.2: the capability
  service, identity-scoped reads, the eligibility module, transaction
  tracking and the claim model ship before any route, and keeper posture
  comes from the permissionless-steps ledger with "unknown" as the default.
- **RB-PARTIAL-SWAP** — partial swap-to-repay is sized from a simulation of
  the EXACT proposed call (collateral sold, principal repaid, charges,
  remaining debt), never from the full-settlement preview; a figure the
  simulation cannot give is stated unknown; a dedicated partial preview on
  the Diamond is a contract gap to file.

- **RB-RISK-STEP** — a risk-access block the connected wallet can clear
  itself (level too low, illiquid pair consent, strict-mode acknowledgement)
  is cleared in the flow that hit it, never by sending the reader to
  another page. Which step is the protocol's own answer for that flow (the
  accept preview, the create dry run), never a rule the app restates; the
  lender's own block is shown as the lender's. The step is one signed
  transaction through RB-CONFIDENCE (its reach, when it counts, no funds
  moved), a raise names the observed change counter and terms version, a
  waiting period is stated from the chain and the step is never offered
  twice while it runs, and the flow's review reads again afterwards.
- **RB-NFT-APPROVAL** — a flow that pledges an NFT asks the wallet to
  approve that one token, never the collection, and only when the token's
  own approval (or a collection approval the wallet set before) does not
  already let the protocol move it. Which standard a collection follows is
  the contract's own answer (ERC-165); a read that failed says the standard
  is unknown and offers nothing, never a guess. The approval counts only
  when it reads the protocol at the block its receipt mined in. When what it
  was for does not go through, it is put back, but only while it still reads
  the protocol and the wallet still holds the token; anything else is stated,
  never overwritten. The put-back reads the approval no earlier than the
  block the approval mined in (the same holds for an ERC-20 allowance), so a
  node that has not caught up can never pass a skipped reset as done.
  An ERC-1155 token has no approval for one token, only an operator approval
  over the whole collection. A flow that pledges a quantity of one grants it
  for that action alone and takes it back on every ending, the action's
  success included, as its own named wallet step (the review counts it); an
  operator approval the wallet had granted before is left exactly as set.
  The grant counts only when it reads back at its receipt's block, and the
  take-back reads no earlier than that block, so it is never skipped as
  already done. While the action's own receipt is unknown the grant still
  stands, and the page says so beside the transaction. A take-back that did
  not land or could not be read is stated with what to do in the wallet.
  An approval or grant that mined but could not be read back is put back
  (or taken back) at once, before the flow stops, since nothing else holds
  it to clean up; the stop states both. One whose receipt never read is
  stated with its transaction and what to do in the wallet, never reset
  while it may still be pending.
- **RB-RANGE** — a ranged offer (OFF-10) is shown at both ends it can be
  taken at, never as one figure: what a direct taker gets (for a borrower's
  request, the smallest amount against the floor collateral, the rest of the
  collateral back to the wallet) and the largest loan a match can make. The
  risk at each end is the protocol's own figure at today's prices; a
  collateral that values to nothing is said so, never shown as 0%. The
  create dry run checks the protocol's limit at the largest end only, so the
  direct end is asked as its own dry run, and an answer that says nothing
  about the limit is stated as unknown. A match locks the collateral its
  lender asks for, not what the request posts: at least the floor for a
  collateral range (so the largest match is stated from all the collateral
  down to only the floor), otherwise only the lender's requirement (so it is
  stated as able to lock less). The collateral a match does not lock stays
  committed to the request for later matches and comes back only when the
  request closes or is cancelled, never per match, and the review says so
  for every request a match can fill. Every request a
  match can fill therefore warns, in Basic, that a matched loan can start
  riskier than the figures shown, bounded only by the protocol's start-of-loan
  limit; the Advanced row for that limit states a failed read rather than
  dropping it. The matching switch (RB-SWITCH class
  1a) is stated beside every range, with what the range does while it is
  off. A fill mode (OFF-11) the protocol would refuse (all or none with a
  range, immediate or cancel without an expiry) is not offered, and the
  fill mode is said to be fixed once posted. A mode that promises parts
  (partial, immediate or cancel) needs a range (#3520): a match fills only
  between an offer's smallest and largest amount, so one size only ever
  fills whole. Without a range the form shows all or none as the mode,
  greys the other two with the reason, and posts all or none, the mode
  that says what one size does; a range carries the mode chosen for it.
  One rule in the posting model decides this for both guided forms, and
  the desk ticket applies the same rule through its smallest single fill. The amounts, the rate and the
  collateral are not fixed: the protocol lets the creator edit an open
  request, never below what matches have already used. Until the app offers
  that edit, the review says the protocol allows it and that the app does
  not, so a missing screen is never presented as a protocol rule. They are Advanced
  options; set in Advanced, they still apply in Basic, which says so and
  offers to clear them, and every risk warning they cause stays in Basic.
- **RB-CADENCE** — an interest schedule (OFF-14) is offered only where the
  protocol's own admission rule allows it for the terms typed, asked of the
  protocol (its admission preview runs the rule offer creation enforces) and
  never re-derived by the app. Every closed schedule says why under its
  name: the switch (RB-SWITCH class 1a), an unpriced leg, a loan over a year
  that must pay at least yearly, a principal under the threshold (both
  figures, in the numeraire), or a period not shorter than the loan. While
  that answer is loading or failed, only interest at repayment is offered,
  and a schedule already chosen holds the review until it is known. The
  review states the schedule, each period's interest as the protocol
  expects it (at both ends of a range), the grace a missed period gets
  (today's figure, or a plain "could not be read" when the read failed,
  never a silently missing row), that the amount owed is the whole term's
  interest plus principal with the instalments counting toward it (not a
  sum still due at the end), and, in Basic, that a period not paid by its grace end
  lets anyone sell part of the collateral to pay it, and that the schedule
  is fixed once posted. Who settles a missed period is Advanced detail:
  anyone may, and the keeper pass's arming is the capability service's
  answer (RB-SWITCH class 4, unknown by default). A schedule is an Advanced
  choice; set in Advanced, it still applies in Basic, which says so.
- **RB-TARIFF** — the creator's opt-in to the Full fee tariff on a request
  (OFF-22) is offered only while the protocol's switch is on (RB-SWITCH
  class 1a), and the form states the switch either way. Every figure is the
  protocol's: today's tariff from its own quote, at the smallest and the
  largest loan of a range, never re-derived. The creator sets the most VPFI
  one loan may take (left blank, today's tariff for the largest loan) and
  what a loan that cannot take the tariff does: it is refused, or it opens
  without it. The review states the choice, the switch, the tariff, the
  ceiling, the rule and the vault's free VPFI as the charge reads it, and,
  in Basic, that each loan pays its own non-refundable tariff priced at
  that loan's amount, that the loan fee is still charged in the lending
  asset with ten more points of discount up to the cap, and that the
  opt-in is a second transaction after posting, so a lender who takes the
  request before it confirms opens a loan without the tariff. Each
  condition the reads show failing is stated as what it does to a loan
  under the chosen rule; a choice under which every loan would be refused
  (switch off, unpriced or illiquid lending asset, a ceiling below the
  smallest loan's tariff, with loans not allowed to open without it) blocks
  the review. After posting, the opt-in opens as its own step below the
  request's finish card, bound to the network and wallet that posted the
  request (signing is withheld on any other), kept apart from that card so
  closing it never drops the step, and holding a second posting back while
  it is open. It re-reads the request before the wallet opens (taken, not
  the creator, already set), treats a routing table still loading as
  unreadable rather than refused, and is measured by reading the request
  back. Closing the step leaves its ending in place until dismissed: set,
  not set, skipped (the step sent nothing, so the tariff is off unless set
  some other way), or not known; a re-check that already read the choice on
  the request ends as set. Skipped and not known are read from the chain
  as the step closes, and offer that read again: one rule reads the request
  for the check and the read (another wallet's request, the choice already
  on it even if since taken, taken without it, open without it); a match
  settles the ending as set, anything else is stated with the time it was
  read, since a pending transaction can still land.
  The tariff is an Advanced choice; set there, it still
  applies in Basic, which says so. The backstop for requests nobody takes
  (OFF-26) is stated as not offered (#3181), never as a step.
- **RB-LEND-ACCEPT** — Borrow and Lend take an offer through one shared
  flow (matching list, review, signing, measured outcome) whose role is the
  acceptor's side: a borrower takes a lender offer, a lender funds a borrow
  request. The role decides which leg the wallet pays and so where funds,
  allowance and approval are measured (the collateral for a borrower, the
  lending asset for a lender), which offers are listed (the other side's,
  ERC-20 on both legs, not the reader's own), the order (lowest rate first
  for a borrower, highest for a lender) and the receipt. A lender's receipt
  states what leaves the wallet, what the borrower receives, the borrower's
  initiation fee and the share of it paid back to the sender, the
  collateral held for the lender, the interest owed at the due date, the
  protocol's share of interest at today's rate as an upper bound (fixed when
  the loan opens, lowered by the lender's fee-discount tier while the
  consent is on, and stated as off when it is), and what comes back if
  repaid on the due date. A request that refinances a loan does not pay the
  borrower: the amount less the fee pays the old loan's lender in the same
  transaction, so the list row and the receipt say whose loan it pays and
  never show it as the borrower's proceeds (the protocol's own rule, a
  borrow-side offer naming a target loan, read once). A borrow-side offer linked to a running loan is a
  sale of that loan's lender position, not a request: the list counts it
  apart and the review blocks it, because buying a running loan has its own
  terms and is not this flow. A request is funded whole, at its smallest
  amount and highest rate; matching is a later update. The amount less the
  fee is paid into the borrower's own vault, credited as the borrower's
  funds (RB-PAYOUT-ROUTE), never to the wallet: a borrower's receipt says
  so, and its finish card measures that credit from the protocol's own
  record of it, the fee share paid back to the sender beside it, the two
  plus the rest of the fee adding up to the principal the loan recorded,
  and offers the withdrawal.
- **RB-BORROW-WAYS** — Once the pair is chosen, Borrow names both ways
  up front, side by side on a wide screen and stacked on a phone: borrow
  now (take a lender's open offer whole) and set your own rate (post a
  request and wait), each in one sentence, before the list (#3319). A
  borrower's list reads as a ladder grouped by rate, lowest first; each
  step states how many offers it holds and the amount of each, never a
  sum, because one borrow takes one offer whole. The borrower may type the
  highest rate they accept, and in Advanced the highest loan-to-value:
  these only hide offers, the page states how many each hid, an unreadable
  limit applies none and says so, and an offer whose loan-to-value is not a
  figure is kept and counted apart rather than hidden on a figure the
  protocol did not report. The way to set your own rate, and the request
  form under its heading, state the lenders standing ready for the pair
  from the protocol's list of active, funded lender intents: how many, the
  most any one of them can lend now (never a sum, since one lender fills a
  request), and the lowest rate any accepts, with Advanced adding the
  longest term and highest loan-to-value they take. The line always says
  that a matching service fills a request against them only when its terms
  fit a lender's limits, so a fill is likely but neither instant nor
  guaranteed. That line needs the protocol not paused, both of the
  network's switches a fill against an intent passes, the matching switch
  and the standing-intent switch, and the network's keepers running: with
  the protocol paused the page says no request is posted or filled against
  them until it resumes; with either switch off it says no request is
  filled against them now; with every keeper paused it says the
  matching service fills none until they resume, while a lender can still
  fill from its own standing offer and anyone can for a lender that has not
  limited who fills it; and with any of these unread it says whether a
  fill would come is not known. While the network's aggregator lenders are
  paused, the intents those lenders own are left out of the figures, since
  the protocol refuses a fill against them; if which owners are aggregator
  lenders cannot be read, that too is said as not known. The reader's own intents are never counted,
  since the protocol refuses a match with oneself. A lender that lets only
  fillers it has chosen fill against it is stated apart, with its own
  figures, and the likely fill is never claimed for it: whether the
  matching service is among those fillers is not read, so the page says it
  is not known. Beside the way, the page
  states the terms every intent fill requires (the full term's interest, no
  partial repayment, no interest schedule); in the request form, terms that
  rule every intent out say so in place of the likely fill. That check
  reads the request's lifecycle terms from the one place the protocol call
  takes them, with one check per term, so a term added to the call cannot
  go unchecked. The list and the
  switches are read at one block, so an intent that moves while the pages
  are read is never skipped by a list that looks complete. A list longer
  than the page reads is stated, an unread list is stated as unread, never
  as no lenders, and a failed re-read keeps the last answer and says it may
  have changed.
- **RB-LEND-POST** — Borrow and Lend post the reader's own offer through
  one shared flow (form, review, signing, measured outcome) whose side is
  the poster's: a borrower posts a request, a lender posts an offer. The
  side decides what posting locks in the poster's vault, and so where the
  balance, the allowance, the approval, the shortfall and the measured
  lock are read: the collateral for a request, the amount lent for an offer
  (the protocol sets aside the offer's largest amount when it is posted). A
  lender's offer states one collateral figure that every borrower must
  lock; it is sent as both ends of the protocol's collateral range, as the
  protocol requires of a lender's offer. The lender's receipt states what
  locks now, the amount a borrower takes and the collateral they must lock,
  what the borrower would receive at today's fee and the fee itself (the
  borrower's, never taken from the amount lent), the interest at the due
  date, the protocol's share of it at today's setting as an upper bound
  (stated as unread, never as zero, when it cannot be read, and then no
  figure built on it is shown), what comes back if repaid on the due date,
  every term it binds, the loan-to-value at today's prices, and the
  lender's consequences: the lock while open, the lapse, a taker opening
  the loan at once, a match lending the whole amount at the offer's rate
  against at least the collateral asked (said only while matching is not
  known to be off), default, liquidation, the position token and the
  binding offer. A refusal whose remedy is the borrower's (lock more
  collateral) is never offered to a lender; the protocol's own reason is
  shown instead, except the protocol's collateral floor, whose remedy (ask
  for more collateral, or lend less) is the lender's and is named with the
  least collateral it asks. In Advanced a lender may lend the offer in
  parts (OFF-10): the amount typed stays the whole amount, which posting
  locks and a direct take borrows (the protocol sizes a direct take of a
  lending offer at its largest amount), and the lender adds the smallest
  part one match may lend. The receipt's figures are the whole amount's; it
  states the smallest part, the least collateral that part asks (the
  requirement pro-rated, rounded down, as the protocol does), that matches
  lend parts at the offer's rate while matching is on (the switch said in
  each state), that no borrower can take the rest directly once a match has
  lent a part (cancelling takes it back), and that the rest below the
  smallest part returns to the wallet as the offer closes. One
  loan-to-value is shown, since a part carries the whole amount's ratio.
  The fill mode (OFF-11) is offered on both sides, worded for each, and is
  stated as fixed once posted. The interest schedule (OFF-14) and the Full
  fee tariff (OFF-22) are offered on both sides in Advanced, through the
  same fieldsets and the same reads. A lender's schedule is admitted at the
  smallest part (or the whole amount without parts), the amount the
  protocol checks at posting, so a schedule the whole amount would clear
  stays closed with both figures while the part is under the threshold.
  The receipt states each period's interest on the whole amount and on the
  smallest part, the whole term's interest as a total the instalments count
  toward, and that a missed period sells part of the borrower's collateral
  to pay the lender while the loan stays open. The tariff is quoted in the
  form at the whole amount (a direct take, the largest loan) and in the
  review at both ends; the receipt states what it costs, what it gives the
  lender (10 more points of discount on the protocol's share of interest,
  up to the 50% cap, for the loan's term, lost on an extension, following
  the lender position), the gap before it is set, and each refusal under
  the chosen rule. It is set by its own measured transaction on the Lend
  page after the offer posts, worded for an offer, and a new offer is held
  back while that step is open. An offer that asks for an NFT is a later
  update.
- **RB-POSITIONS-LIST** — Positions lists the loan positions the connected
  wallet holds on its chain, read from the position tokens it holds (the
  same inventory Home reads, through one shared reader, so a transferred
  position leaves the sender's list and Home and Positions never disagree).
  It lists, in this order: payouts confirmed ready to collect (each names
  its loan and side and sends the reader to Claims, which states the
  amounts); live loans (the most urgent deadline first, the loans one offer
  opened grouped, each with its side, terms, due date and the consequence
  of missing it, any interest period, the health factor and an Open
  button); and ended loans (newest first, each with its side, terms and
  status in words: repaid, defaulted, settled, or closed by a match; a
  status the app does not know is shown by its number, never guessed),
  which point at Claims while a payout on them waits. A side choice (all,
  lent, borrowed) narrows all three lists at once. "Nothing" is said only
  when every walk completed and the latest read succeeded; a list that
  could not be read in full says so. Every row opens its position, where
  the protocol's verdict decides which actions are open (RB-ELIG): the list
  signs nothing and offers no action of its own.
- **RB-POSITIONS-SUMMARY** — With two or more live loans in the list as
  the side choice narrows it, Positions opens with one card that adds them
  up, per side (borrowed, lent): the principal still owed or still out, per
  token, never added across tokens (comparing values at today's prices is
  the exposure line's, which counts what it cannot price); NFT rentals
  counted, never totalled; the next date something falls due (a repayment,
  an interest checkpoint, or a rental's close, which is never called a
  repayment since a rental closes on its prepaid rent), with a link to its
  loan; and the loans that need the
  reader now, each linked (grace period over, past due in the grace period,
  in fallback; a loan in more than one stage is named once, under the more
  severe), plus a count of loans whose dates could not be read, since the
  next date may be one of them. Interest is not in the totals, and the card
  says so. It reads only what the list reads, shows nothing until that read
  answers, and says when the walk was partial. With one loan the card is
  not shown, since that row already says all of it. It manages no loan: every
  loan stays its own position and its own row.
- **RB-POSITION-VIEW** — a loan's own page states, in this order: its
  status in words (an adverse one, fallback or default, as a warning; an
  internal match as closed, with each side collecting on Claims); the
  reader's role, from the position tokens their wallet holds now (both
  holders read; "confirming your role" until they are, and a reader who
  holds neither is told they are viewing); the deadline that needs them,
  worded for the side they hold, with "can now be defaulted" and "anyone
  may now start the default" only when the protocol says the loan is
  defaultable, never "will be", and that verdict is every gate of the
  default a read can answer (the timing, the global pause, the sequencer
  and the lender admission), so the gate that refuses is stated as the
  reason the default cannot start (a grace end passed by the
  clock alone is
  stated as passed, with the protocol's verdict unread or not yet given;
  a list, which does not read the verdict, sends the reader to the loan's
  page);
  the dates from the protocol's loan clock alone (the current term's due
  date before pause credit, labelled as that term's and never as the
  opening one, since an extension or a borrower handover rewrites the
  term; the pause credit, the due date and the grace end; an unread date
  is unknown, never computed from the start and the term), and, for a
  loan with an interest schedule where periodic settlement is switched
  off, that no collateral is sold at a checkpoint; the terms as they stand
  now, said to be so (the protocol keeps no record of the amount first
  lent, and a partial repayment lowers the principal, collateral moves and
  a borrower handover can change the rate, so the principal is "still
  owed" on a live loan and "when it ended" on an ended one; an ended loan
  with no principal on its record says an internal match covered it when
  its status says so, and otherwise only that none is recorded, never
  calling it a write-off it cannot establish; never "you lent"; the
  protocol's share and the initiation fee rate as the loan's own
  snapshots, none for a loan that carries a lender sale, and a share
  recorded as 0 as the fixed legacy rate settlement charges for a loan
  that opened without one, never as 0%; an NFT rental's
  rent per day in its prepayment asset and whether returning early still
  charges every remaining day);
  its health (a failed reading is unknown; a loan with an unpriced leg,
  whose health and loan-to-value reads the protocol refuses, is "no
  price-based reading", never 0 and never unknown, while a successful
  reading of 0 on a priced loan is shown as 0; the liquidation
  threshold is the loan's stored
  snapshot, and the network's internal-match band above it, read from the
  protocol, in which no outside sale can close the loan, or that matching
  is off or holds no band; an initiation fee rate recorded as 0 is "not
  recorded", never 0%); where its collateral is held (the protocol's lien: held in
  the borrower's vault, on an ended loan until its claim is collected,
  released (checked before a zero amount, since a release zeroes it), or
  none, with an ERC-1155 lien's quantity); and, for a loan whose
  collateral has no price, that a default hands the lender the collateral
  itself, while an NFT rental, which has no collateral, states its own
  default instead (the renter's use ends, the prepaid rent goes to the
  lender less the protocol's share, the buffer to the treasury).
  The loan's actions follow the "now" lines, each offered from its
  eligibility rule; the actions still to come are said to be coming.
- **RB-POSITION-REPAY** — repaying a loan in full (LN-21, LN-16) is offered
  to anyone but the lender (recorded, or holding the lender position), and
  is left out for a reader who holds only the lender side. Its one rule
  (RB-ELIG) holds it on a running loan past its grace end (stated with the
  time, and that the loan goes to default), while a swap-to-repay order is
  pending on the borrower position, and for a rental (the app's own limit,
  said so); it never holds for a lender listing, a refinance request, the
  protocol pause, the Terms gate or the sanctions screen on the payer, and
  a loan in fallback stays repayable past grace, since repaying cures it.
  The hold LN-21 names while an ACCEPTED lender sale completes has no window
  on this protocol: the sale completes inside the transaction that accepts
  it, so the verdict reads nothing for it. A refinance request that still
  stands by the protocol's own rule is named on the review: the repayment
  ends it, but its offer stays posted until its creator cancels it. A
  recorded one that no longer stands (cancelled, taken, expired) is not
  named, since the record keeps the last id after a cancel, and an unread
  request is stated unread. The protocol's full repayment takes a plain approval; it has no
  Permit2 route, so none is offered.
  The review states two of the protocol's own payoff figures, now and as of
  a moment about thirty minutes ahead (never later than the grace end),
  the second read by asking the same view with the block time moved, on a
  connection that is checked to have honoured the move (one that ignored it
  is passed over, and if none honours it the repayment is not offered). The
  approval is exactly the later figure, LOWERED to it as well as raised:
  the protocol's full repayment takes no maximum or deadline of its own, so
  the allowance is the only cap on what a late confirmation can take, and a
  larger standing approval (an unlimited one included, named as unlimited)
  would void the stated maximum. The approval caps the AMOUNT, never the
  time, and the review says so: a repayment confirming after that moment
  goes through only while the protocol's figure stays within the approval.
  Where the two figures are equal (full-term interest before the due date)
  the review also says a later confirmation can still go through; it never
  promises a deadline the protocol does not enforce. Where that moment is
  the grace end, it is stated as the grace end as things stand, which a
  protocol pause before it moves later (the protocol checks the moving
  deadline, not the time the review read). It says that what
  the repayment does not use is put back afterwards, to the allowance as it
  stood before. The collateral is named by its asset type (an NFT by its
  token id, an ERC-1155 with its quantity), through the same rule as the
  loan page. A payer who does not hold the borrower position is told it
  gains no right to the collateral. A re-read does not count the payoff
  growing by the second as a change; the figure at the kept moment, the
  holders, the dates, the standing allowance (what a stop puts back) or its
  approval steps, or the verdict moving reopens the review, also when it
  moves between the review and the send, and the kept moment moves forward
  once it is closer than ten minutes. The finish card measures, from the
  transaction's own logs, the status its repayment left the loan in (not
  the status at the block, which both sides claiming later in that block
  moves on to settled), what left the wallet (within the two stated
  figures), and the approval put back.
- **RB-GRACE-CLOCK** — a full or part repayment of a loan in grace (past
  its due date, before its grace end) counts down to the end of grace by
  the chain's clock: the block time the review read plus the time since
  the read, never the reader's own clock alone. It says that after the end
  the protocol refuses a repayment and anyone can file a default, and that
  whichever transaction is mined first wins, so the repayment should be
  sent well before then. With an hour or less left it says to send now,
  since a repayment still waiting to be mined at the end is refused with
  nothing moved. The protocol accepts a repayment through the last second
  of grace, and the clock counts it the same way. When the clock passes the
  end after the read, it says grace has ended by the chain's clock and that
  a pause moves the end later, which the re-read before sending checks; a
  read already past grace shows no clock, since the review's own refusal
  says it. Before the due date, in fallback, or with the dates unread there
  is no clock. It is a statement, never a gate: the re-read verdict is what
  refuses (#3412).
- **RB-POSITION-SCHEDULE** — a running ERC-20 loan with an interest
  schedule (LN-24) shows its current period from the protocol's settlement
  preview alone: the schedule, the period's end and grace end (the loan's
  pause credit included), the interest for the whole period at the
  principal and rate as they stand now, what has been paid toward it and
  what is still owed, and whether the period can be settled now. The
  preview's "callable now" does not account for the deployment's
  periodic-settlement switch or the protocol pause, so the page reads both
  beside it and states the result in the order the settlement itself
  refuses: switched off (that sentence replaces any warning of a sale:
  nothing can be settled and no collateral is sold), paused (named; no
  sale is announced, and the paused time moves the period's dates), then
  the period's own time. A sale is announced only while the switch is on
  and the protocol is not paused; an unread switch, pause, period or chain
  time is stated as unknown, never assumed. A paid period is said to only
  move the checkpoint forward. The page states how the borrower pays a
  period (by partial repayment where the loan allows it, otherwise only by
  full repayment or by the sale), that a pause moves the period's dates
  later while the interest a period owes stays one period's worth (interest
  keeps accruing through the pause, and any interest a repayment pays counts
  toward the period), that settling is open to anyone and the keeper's posture is
  not known (the capability service does not yet report it), and the chain
  time the period is placed against. When the period itself cannot be
  read, the switch and the pause are still stated as read, so a switch that
  is off is disclosed even with the period's figures unknown. Every read on
  the loan page is pinned
  to the one block whose time is stated, so the loan's status, the preview
  and the chain time describe the same moment; the preview's "callable now"
  is then the last word, and a period past its grace that it does not call
  settleable belongs to a loan that is not running, stated as such and never
  as a sale. The card is read-only; paying a period and settling one come
  with their own actions.
- **RB-POSITION-DISCOUNT** — the wallet holding the lender side of a
  running ERC-20 loan (LN-18) sees its fee discount on that loan from the
  protocol's own per-loan view (#3562) alone, never worked out in the app:
  the holding discount that applies to the protocol's share of its
  interest, which is the lower of the discount recorded when it took the
  position and its discount now. Where the recorded figure is the lower,
  the page says it caps the discount and that VPFI added since does not
  raise it on this loan; where it is not, the page says a fall in the tier
  lowers it at the next settlement. Where the protocol recorded nothing for
  this wallet, the page says no holding discount applies, never a figure;
  where the network's contracts do not report the view yet, it says so,
  never a zero. The fee-discount setting gates the holding discount, so
  the page states when it is off (with the way to it) or could not be read.
  Advanced adds the two figures with their tiers and the time the first was
  recorded, how the deployment delivers the discount, and whether a Full
  fee tariff on the loan adds to it; each side figure that cannot be read
  is stated as unknown. Every figure is read at one block. The card is
  read-only and shown to no one else: the borrower and a viewer see none.
- **RB-POSITION-PARTIAL** — paying part of a loan (LN-22, LN-64) is
  offered to the borrower position's holder alone, since the protocol takes
  a partial repayment from that holder only. Its one rule (RB-ELIG) reads
  the protocol's checks in the protocol's order: a loan in fallback (only a
  full repayment, which cures it), a loan that is not running, a rental
  (the app's own limit, said so), a wallet that is not the holder, terms
  that do not allow it (fixed when the loan opened), past the grace end, a
  pending swap-to-repay order and a live refinance request; it also holds
  while an offset offer on the borrower position is live, since that offer
  was made for the loan as it stands (the app's own rule, said so). It
  never holds for the protocol pause or a lender listing. On the loan page
  only the reasons that close paying part but not repaying in full are
  stated for it, so a shared reason is said once. The principal part is
  checked as it is typed against the protocol's own bounds: more than
  nothing, at least the protocol's minimum part for the lending asset (an
  unread minimum is stated, and the amount is not taken), and less than
  the whole principal, which is sent to Repay in full. The payment adds the
  interest accrued since the loan's interest was last paid, and no protocol
  view gives that figure ahead of the call (#3299), so the review states it
  from the protocol's payoff figure less the principal: as an amount only
  where that is exactly a part payment's interest (a pro-rata loan, at or
  before its due date), and otherwise as "at most", with the reason (a
  full-term loan's remaining term, or a late fee past the due date, which
  a part payment does not charge). The approval is exactly the part plus
  the interest at most by the kept moment, lowered to it as well as raised,
  and it caps the amount, never the time: the approval row and the
  late-confirmation sentences are ONE rule shared with RB-POSITION-REPAY
  (`repayPartial` takes no maximum or deadline either), never a second
  copy. What the payment does not use is put back. The review also states the
  principal left, that the due date does not move, that the lender
  position's holder is paid with the treasury taking its share of the
  interest, and who receives it is settled only at confirmation (earlier
  holders still owed interest from before a sale are paid from it first,
  and a holder the protocol must freeze has the share locked in the
  lender's vault), that a full-term loan then counts the rest of its
  term on the lower principal, and that the interest counts toward the
  current interest period. The reader can go back and change the amount
  from the review. The finish card measures the principal the payment left,
  from its own log (not the loan at the block, which a later transaction
  there can move on), against the principal less the part; the standing
  allowance moving reopens the review, as for a full repayment; and the
  card measures what left the wallet (at
  least the part, at most the stated upper total), where the interest
  period stands afterwards, and the approval put back. The two repayment
  flows never run at once.
- **RB-POSITION-ADD-COLLATERAL** — adding collateral to a loan (LN-31) is
  the borrower position holder's alone, so the action is offered to that
  holder only. Its one rule (RB-ELIG) reads the inputs `addCollateral`
  checks, in its order: a pending swap-to-repay order on the borrower
  position, the holder, a loan that is neither running nor in fallback, a
  rental (no collateral leg), a collateral token governance has paused, and
  collateral the protocol does not price now. Both token checks are read
  live, not from the loan's recorded class at opening. It never holds for
  the protocol pause (a borrower can always lower their risk), a lender's
  listing, a refinance request or an offset, and the page states only the
  refusals no repayment shares (the token paused or unpriced). The amount
  is more of the loan's own collateral token, more than nothing and within
  the wallet's balance, checked as it is typed. The review states the
  collateral before and after, where it is held, the health factor and
  loan-to-value now, the approval, and every consequence. Where it is held
  follows the protocol: the top-up lands in the vault of the borrower the
  loan records, which for a running loan is the holder's own (the position
  is consolidated first), but for a loan in fallback whose position changed
  hands is the recorded borrower's, named, until the top-up cures it. The
  consequences, always shown: added collateral can be lost with the rest to
  a liquidation or default; no view gives the figures a top-up leads to, so
  the finish card states the protocol's own; added collateral can be
  taken back only within the protocol's limits while the loan runs; a loan
  in fallback returns to running only if the top-up restores its opening
  limits; and the pause posture, stated in every case (open, paused and
  still open, or unread). The top-up pulls exactly the amount, so a standing
  approval that covers it is left as it is and a smaller one is raised to
  exactly the amount, put back if the top-up does not go through. A re-read
  reopens the review when a stated loan field, the holder or lock, the
  pause, the allowance, the balance check or the verdict moves; the health
  factor and loan-to-value move with prices and are restated without
  reopening it. The finish card measures, from the transaction's own logs,
  the collateral the top-up left, the protocol's health factor and
  loan-to-value after, the cure of a loan in fallback, and what left the
  wallet.
- **RB-POSITION-TAKE-BACK** — taking back collateral from a loan (LN-32) is
  the borrower position holder's alone, so the action is offered to that
  holder only. Its one rule (RB-ELIG) reads the inputs
  `partialWithdrawCollateral` checks, in its order: the protocol pause, a
  pending swap-to-repay order on the borrower position, a standing refinance
  request, the holder, a loan that is not running (one in fallback
  included), a rental, collateral the protocol does not price now, and the
  protocol's own most that can be taken back now being zero. A lender's
  linked sale listing also holds it; no view exposes that link (#3308), so
  the review's dry run of this very withdrawal names it, and the send runs
  the dry run again. The page states a closed reason only where no action
  above already said it, and a hold said once for two actions (an unpriced
  token with the top-up, a refinance request with paying part) is said in
  words that name both. The amount is more than nothing and at most the
  protocol's limit now (`calculateMaxWithdrawable`), checked as it is typed;
  the form says the limit moves with prices and as interest accrues, and
  offers no "use the most" shortcut, since an amount at the limit is
  refused once a second of interest accrues. No approval is asked: the
  collateral goes from the borrower's vault to the wallet that asks, in one
  prompt. A wallet running protected account mode has it queued for the
  account's delay instead, stated by the one payout rule every flow paying
  the wallet shares (RB-PAYOUT-ROUTE below), and, while the account requires
  it, released only once a secondary signer approves, which the protocol
  checks at release. The withdrawal is always the holder's own: it first
  moves a bought position's collateral into the holder's vault, and every
  state that skips that move is one the rule or the dry run refuses. The
  review states that route, or that
  the mode could not be read, and the finish card measures where the
  collateral went and, when queued, from when it can be released. The review states the collateral before and after, where it goes,
  the limit, the health factor and loan-to-value now, and every
  consequence: the loan moves closer to liquidation; the protocol checks its
  limits again at confirmation, so a price move first refuses it with
  nothing moved; a pause before then does the same; and the finish card
  states the protocol's own figures after. A re-read reopens the review
  when a stated loan field, the holder or lock, the pause, the refinance
  request, the payout route or the verdict moves; the limit, health factor and loan-to-value
  move with prices and are restated, and a limit that falls below the
  amount blocks the review rather than reopening it. The finish card
  measures, from the transaction's own logs, the collateral the withdrawal
  left, the protocol's health factor and loan-to-value after, and what
  arrived in the wallet, was queued for it, or was paid into the vault.
- **RB-PAYOUT-ROUTE** — every flow that pays the wallet (taking back
  collateral, collecting a claim) states where protected account mode sends
  the payment with one rule and one set of words, so two flows cannot
  describe the same queue differently. The route depends on whose vault pays
  and on the receiving wallet's mode: a wallet without the mode is paid at
  once; a payment from the account's own vault is queued for its delay, or
  kept in the vault while the account is locked; a payment from anyone else's
  vault is paid into the account's vault. A queued payment that needs a
  secondary signer's approval to be released says so before signing and on
  the finish card. A payment queued for an account a replacement retired is
  released to the wallet that now manages it, so the review and the finish
  card name that wallet, never the old one. A mode that could not be read is
  stated as unknown, never as the wallet route. A change to the route, or to
  a queued payment's delay, signer requirement or release wallet, reopens the
  review. Some payments never reach a wallet at all: the protocol credits a
  loan claim to the current position holder's vault, and a new loan's net
  principal to the borrower's vault, as that owner's own free funds, whatever
  its mode. Such a flow names the vault as the destination and the mode as
  delaying only the later withdrawal, measures the credit from the
  protocol's own record of a movement into the reader's vault (one that
  stayed in the reader's own vault included, never one into another vault,
  for another loan, or of a class the protocol does not credit), states a
  credit to a vault it could not read as unmeasured, and offers the
  withdrawal on the finish card.
- **RB-POSITION-CLAIM** — collecting a loan payout (LN-48, LN-49, LN-50)
  is one flow under RB-CLAIM, opened from the loan's page and from Claims.
  Each side is decided by its own rule (RB-ELIG), read against that side's
  position holder, never the reader's overall role, in the order
  `claimAsLender` / `claimAsBorrower` checks: the protocol pause, a loan
  whose status pays no claim on that side (a running loan; a settled one; a
  loan in fallback, which pays the borrower only after the lender has
  collected or the loan is cured), a side already collected or with nothing
  recorded, and the holder. On the loan's page the borrower's payout stays
  shown while it waits on a loan in fallback, with that reason, so its
  holder is never left with no payout section and no explanation. The review names every payout the claim makes
  on that side: the lender's recorded row and funds held for the lender
  before the loan ended, a rented NFT back to its lender, the borrower's
  collateral row, collateral the borrower added in another token, and a
  surplus held for the borrower. A row recorded at zero says so, and that
  collecting still closes the position. It states where the payout goes by
  RB-PAYOUT-ROUTE (credited to the holder's own vault, whatever its mode;
  a matching reward a claim-time match pays goes to the wallet, or where
  protected mode routes it), what past sellers of the
  lender position take first (stated as unknown, with what it may take, when
  it could not be read), that collecting burns the position token,
  that collecting in fallback ends the fallback and the borrower's cure, and
  the pause posture. The protocol's dry run of this very claim is part of
  the review, and the send runs it again. The finish card measures, from
  the transaction's own logs, the claim recorded, what the protocol paid
  from the row against what was reviewed, each payout that arrived, was
  queued, kept or credited to a vault (each destination stated, since one
  payment can split between the queue and the vault), an NFT's arrival, and
  the loan's settlement once both sides have collected. A lender claim on a
  loan in fallback runs the protocol's match first with the claimant as its
  matcher. A match rewrites the payout in places the protocol records only
  in part (a full match the row, a partial one the funds held for the
  lender), so when the logs show one the card says the match changed the
  payout and states what each token delivered instead of comparing it with
  the review (a reviewed token that delivered nothing is still flagged), and
  states the matcher's reward each leg paid, in that leg's loan's principal
  token, the collateral token's included. A claim the review
  could not read is stated as unknown, never as zero. A claim flow in progress
  stays on Claims, drawn from the app's record of it, after its position
  token is burnt and the reader leaves and returns, until its finish card is
  closed. Claims lists the payouts of
  the positions the wallet holds now, so a bought position pays its new
  holder, and says "nothing to collect" only when every read completed;
  seller interest is RB-SELLER-CLAIM, an unused extension reserve is
  RB-RESERVE, and a payout frozen for a flagged wallet is RB-FROZEN.
- **RB-PAYOUT-QUEUE** — Claims lists a protected account's payout queue
  (LN-54, LN-55, LN-56): the wallet's own account, then an account it
  manages since a replacement retired it, and in Advanced mode any account
  looked up by address, for a secondary signer. Rows come in the order they
  fall due by the chain's clock, never the browser's. Each row leads with its
  request code exactly as the chain derives it and every alert prints it
  (`@vaipakam/lib/requestCode`), and states what it pays, its destination
  (the reader's wallet, the account's wallet, or an allowlisted address),
  when it can be released, and, where the account requires it, whether a
  signer has approved it. A row or list that could not be read is said so,
  never shown as empty. Each action has one rule (RB-ELIG) read in the order
  the contract checks it. Release is anyone's: held by a pause until the
  pause ends or its escape route opens; open at once for a row whose
  destination is no longer allowed, which the review and the button state
  cancels it instead of paying; otherwise only once due, the account
  unlocked, and approved where required. Cancel belongs to the account's
  manager wallet or a secondary signer and works during a pause. Approve
  belongs to a signer, only where the account requires approval and the row
  is not yet approved. Each runs through one flow (review, the protocol's
  dry run, one wallet prompt) and its finish card is measured from the
  transaction's logs: the release paid, with the protocol's measured
  delivery stated beside a short one; a cancel instead of a payment, stated
  as such; the cancel; the approval. The account's delay and approval rule,
  the keeper service's arming for releases (the capability service's
  answer, unknown by default) and the pause posture are stated above the
  rows. An action in progress stays on screen until its finish card is
  closed: after its row leaves the queue, after the lookup that found the
  account is cleared, and when that account's queue cannot be read. The
  sync stamp covers every queue the section shows, a looked-up one
  included.
- **RB-SELLER-CLAIM** — the interest a past seller of a lender position
  earned and was not paid (LN-52) is collected from Claims, in its own
  section. The loans come from the index (any step of a seller claim filed
  under the wallet); when the index cannot list them the section says so,
  never shows an empty list, and offers a lookup by loan number that reads
  the chain alone. A later poll that fails is said too: the last list stays,
  named as the last list, and "nothing owed" is withdrawn until the index
  answers again. Each loan is read from the chain as the withdrawal reads
  it, and only the chain decides: what the wallet is owed, stated net of the
  loan's own fee on interest (the legacy share said as such where the loan
  recorded none), what already waits in the wallet's vault, and on an ended
  loan the split. The withdrawal has one rule (RB-ELIG) in the order
  `claimAsSeller` checks it: the pause, then something to pay. On a running
  loan it pays what reached the vault, and with nothing there it says the
  claim is paid from later interest, oldest claim first, and offers no
  button; a loan in fallback waits. On an ended loan the withdrawal first
  splits what the lender side recovered (the holder's principal, then each
  claim oldest first, net of the fee), which closes every open seller claim
  on the loan: in the principal token the review states the wallet's part
  exactly and what stays unpaid, and in another token it states that the
  split pays by value when it runs. The protocol's dry run is part of the
  review and the send runs it again. The payment goes from the wallet's own
  vault to its wallet, so it follows RB-PAYOUT-ROUTE. The finish card
  measures, from the transaction's logs, each claim the split closed (paid
  in full, or short with what stays unpaid, and a figure other than the
  reviewed one said beside it) and each payment where it landed. A row that
  could not be read is said so, and a withdrawal in progress stays on screen
  until its finish card is closed, whatever the latest list or lookup shows.
- **RB-RESERVE** — an extension reserve (LN-62) is the depositor's own
  money, set aside in their own vault for a loan's extensions, and Claims
  lists every loan where this wallet has some left: found from the index's
  activity filed under the wallet (funded, charged, withdrawn), or looked
  up by loan number from the chain alone, never shown as empty while the
  index fails. Each row states the reserve and whether an extension can
  still draw on it: only on a running ERC-20 loan with no interest cadence,
  and only while this wallet holds the borrower position, since an
  extension charges the current holder's vault; with the holder unread on a
  running loan, it is said unknown, never safe. The whole reserve is taken
  back in one withdrawal, open whatever the loan's state and whoever holds
  the position, held by the protocol pause (it is one of the withdrawals a
  pause stops, as the protocol enforces) and refused for a flagged wallet
  (RB-FROZEN; an outage is the dry run's). The review says a running
  extension then loses the reserve, the dry run decides the rest (a wallet
  that no longer manages the account is told so), and the finish card
  measures where the money landed (RB-PAYOUT-ROUTE) and what stays
  reserved if more was set aside meanwhile.
- **RB-CLAIM-ALL** — Claim everything (LN-51) leads Claims and carries
  RB-CLAIM's inclusion list, read from the chain: each loan side the
  wallet holds whose claim the loan's own rule opens and that pays
  something; interaction rewards when the claim, run as its preview,
  completes, even paying nothing, since such a claim walks days that paid
  nothing to reach later paying ones (that claim also pays any held
  reward), or else a held reward
  the screen releases; the un-lent capital of each standing offer the wallet
  owns; free VPFI in its vault; and each payroll stream paying it (paid
  into a protected payee's vault, as any payment from outside its own
  vault). A lender
  claim on a loan in fallback is named as collected on its own, since that
  claim settles the fallback first and only then decides what it pays; a
  source or a loan that could not be read is named as left out, never
  dropped, and the other sources are still read and offered (the position
  book failing leaves out the loans only). Every payout has a switch; all are on except free vault VPFI
  and the capital of a standing offer that lends VPFI (both count toward the
  fee-discount tier, which the review says when either is sent; an offer's
  capital is also kept off, and said, while the VPFI token cannot be read)
  and the
  capital of a standing offer still lending (taking it out leaves the offer
  less to lend), which the reader turns on. A held reward the screen
  releases is offered even when the rewards preview cannot be read. The pause and a flagged wallet stop the whole batch before
  signing, said once; anything else is the protocol's call, payout by
  payout: the batch entry runs each payout as its own call with the wallet
  as caller and each allowed to fail, so the review's dry run of the batch
  answers for each one, a refused payout is left out of the transaction
  with the protocol's reason, and one refused when the transaction runs is
  skipped, moves nothing and stays listed. Because a call allowed to fail
  never reverts the batch, its gas limit is sized on the same calls each
  required to succeed, so no payout is skipped only for want of gas. One
  transaction carries at most
  the protocol's bound (30 calls); the rest wait for a second one, said in
  the list and the review. The review states where each payout lands, one
  row per destination when they differ, a queued one with its delay. A
  queued payout's delay or secondary signer
  changing while the review is open is a changed review. The finish card
  reports each payout collected or
  skipped from its own record in the logs, each NFT (collection and token
  id, summed across the payouts that paid it) where its routing records or
  transfer put it, each place with its own quantity, and each token measured where it
  landed (RB-PAYOUT-ROUTE) against what the collected payouts recorded,
  summed across them; a rewards claim that leaves more says so, and the
  rest is listed again, and when that cannot be read after the claim the
  card says it is not known rather than implying nothing is left. A payroll
  figure is a floor (the withdrawal pays all accrued when it runs), stated
  as such; its rise while the review is open is not a change to confirm, a
  fall is.
- **RB-VAULT** — the Vault page (ACC-20, ACC-21, ACC-24) shows the wallet's
  own vault on its chain: its full address with an explorer link, and that
  it is a contract kept for this wallet alone, nothing pooled, leaving only
  by the protocol's rules. With no vault yet the page says so and offers to
  create one (a deposit or a first offer would too); the review says nothing
  moves and no approval is asked, the protocol's dry run decides (a flagged
  wallet is refused before it, since the protocol creates no vault for one),
  and the finish card names the vault the transaction's record gives, or
  that it names none. Each asset row carries the protocol's figures at one
  block, never one worked out by the app: what the protocol counts as the
  wallet's there (the smaller of the vault's balance and the protocol's
  record, so a plain transfer never raises it), what may be withdrawn now
  (the protocol's own answer after every position and queued payout), and
  the rest as held by the wallet's positions; a vault holding less than the
  protocol counts shows both, a row whose figures could not all be read says
  so and shows none as free or held, and a fully held row says so. A part
  that reached the vault outside the protocol is stated as uncounted and not
  withdrawable until adopted, with the route to adopt or disown it. Assets
  come from the deposit record's list (paged to its stated length; an empty
  page before it, or the page cap, is said incomplete) and from the wallet's
  own records (every loan it was ever a party to or holds a position in and every offer it ever
  created, each read from its own record, a rental's prepaid fee token included, since an offer's
  set-aside stays in its creator's vault whoever holds its position; and the lent asset of every
  standing offer it owns, a cancelled one included, since funding one adds nothing to the deposit
  record), always from a list kept by the wallet that made the record; the page
  says that a plainly transferred asset shows only if one of those names it,
  says when either source was incomplete or failed, names every deposited
  NFT collection, since only a token a loan or offer names can be listed
  with figures (the record keeps no token ids). Empty rows and dust (below
  1e-11 of a whole token, never one with an uncounted part or a vault short
  of the count) are hidden behind a switch that counts them. VPFI in the
  vault is named as setting the fee-discount tier, holding it for that pledging nothing (VPFI
  pledged to a loan or offer shows as held), with a
  link to Rewards. Withdraw is the next slice; until then the page links the
  current app for it.
- **RB-VAULT-DEPOSIT** — a deposit into the wallet's own vault (ACC-22) is
  one asset, chosen from the suggested tokens and test collections or
  pasted, its standard the contract's own answer, then the amount, the NFT's
  token id, or the token id and quantity. An unaccepted Terms version is
  accepted first, and the Terms are read again as the last check before
  signing: a switch to a wallet that has not accepted them, or a version
  published while the form is open, sends the deposit back through the gate
  (a transaction already under way is left to finish). The review is read at
  one block: the wallet's vault (or that the deposit creates it), the
  protocol pause, the sanctions screen, whether a replacement retired the
  wallet, the account's protected mode, and the wallet's holding and
  approval. The receipt states how the deposit can leave again: to the
  wallet at once without protected mode, after the account's delay (and a
  secondary signer, where the account requires one) with it, not at all
  while the account is locked (the protocol still takes the deposit), and
  that it is unknown when the mode was not read; a change to any of these
  while the review is open is a change. A pause, a flagged wallet, a retired wallet or a shortfall stops
  it by name, and an unread pause or screen is stated and left to the
  protocol's dry run. The approval is exactly what the deposit takes (an
  ERC-20 amount, one ERC-721 token, or an ERC-1155 collection granted for
  this deposit and taken back after it unless the wallet had granted it),
  the dry run runs with it in place (so a token that does not arrive in full
  is refused before the deposit is sent), and an approval the flow made is
  put back when the deposit does not go through. The receipt states that no
  token-safety screening runs. The finish card states what the protocol's
  own deposit record credited and what the token's own logs moved into the
  vault. While the protocol is paused the panel says so, with what stays
  open, and offers no deposit. The form's balance check is read again each
  block, so a balance that grows lifts its refusal by itself.
- **RB-VAULT-WITHDRAW** — a withdrawal from the wallet's own vault (ACC-23)
  takes what is free back to the connected wallet, and only to it: the
  protocol would pay any screened address for an account without protected
  mode, and the app offers none, so the receipt says the destination is the
  wallet that signs. It opens from an asset row with something free, or, for
  an NFT collection the deposit record names without token ids, from that
  collection with the token id typed. The form's limit is the protocol's own
  `withdrawableNow` figure for that asset and token, read again each block.
  The review is read at one block: the vault, the pause and whether the
  escape route is open under it, the sanctions screen, the account's
  protected mode (retired, on, locked, delay, secondary signer) and the free
  figure, then the protocol's dry run of this very withdrawal. No vault, a
  retired wallet, a flagged wallet, a pause that applies (every pause, except
  for a protected account once the escape route opens), a locked account, an
  amount above the free figure, or the dry run's refusal stops it by name;
  an unread pause, screen, free figure or dry run is stated. The receipt
  names the vault it leaves, where it goes (this wallet at once, or the
  account's payout queue for its delay, with a secondary signer's approval
  where required), the free figure before and after, that only what is free
  moves, that a queued withdrawal can be cancelled from the payout queue on
  the Claims page, and that no approval is asked. The finish card states the
  protocol's own withdrawal record (and whether it queued it), the queued
  payout with its release time, and what the token's own logs moved from the
  vault to the wallet.
- **RB-VAULT-SAFETY** — the Vault page's safety card (ACC-36 Basic face,
  ACC-37, ACC-43) reads the account's protected mode at one block, with the
  protocol's delay bounds, the pause, the sanctions screen and the queued
  payout count, on its own reads: it never waits on holdings discovery, so a
  failed holdings scan cannot hide Lock now. A Diamond without the feature reads "unavailable", never
  "off"; an unread mode offers no control and says not to assume it is off;
  a wallet a replacement retired names the wallet that manages the account
  and offers nothing. Off, it offers Turn on: in Basic the shortest delay the
  protocol allows and NFT protection off, both stated; in Advanced the delay
  in whole days inside the bounds and NFT protection. On, it states the
  delay, co-sign, NFT protection, queued count, lock (since when, by whom)
  and every pending change with its time, and offers Lock now (unlocked),
  Ask to unlock (locked, none asked) and Apply due changes (anything due).
  Each receipt states what the mode becomes and every consequence: turning
  on never delays what is owed to others, credits other vaults' payments
  into the vault, cancels any pending vault-code change and raises the wait
  on a future one (said, not read); a lock cancels every queued payout (counted), drops every
  pending setting change (counted) and voids every pending destination,
  signer and vault-code change (said, not counted), cancels a replacement
  this wallet proposed while one its signers proposed survives (said, not
  read), leaves repayment and
  adding collateral open and works during a pause; an unlock waits the
  delay; applying due changes applies every due change together, a shorter
  delay is always shown as the delay it sets beside the current one, and a
  switch-off waits for an empty queue and clears destinations, signers,
  their pending additions and any pending replacement. Every consequence is
  taken from the facet's own code path for that call, whole, not from one
  finding at a time. Each action is dry-run at review and again before the wallet
  opens, and the finish card reads the Diamond's own events for this
  account. The account's own payout queue (RB-CLAIM: the Claims component)
  is shown under the card.
- **RB-VAULT-ESCAPE** — while the protocol is paused, the Vault page
  states it at the top (ACC-30, ACC-31): withdrawals are closed, full and
  partial repayment and adding collateral stay open, and, under an
  administrative pause, when its escape route opens, from the protocol's own
  `escapeOpensAt` against the chain's clock, never a hard-coded period. A
  pause that schedules no route (automatic, or a protocol not yet launched)
  is said to schedule none. Once the route is open, the Withdraw button
  routes a wallet without protected mode through `escapeWithdraw`, and the
  receipt says the asset goes straight to this wallet through the escape
  route and that the route never returns what a loan, offer or claim holds;
  a protected account keeps the ordinary withdrawal, which keeps queueing.
  If the pause, the route or, under an open route, the mode is unread, no
  entry point is chosen and nothing is sent. The finish card reads
  `EscapeWithdrawal` and the token's own transfer to the wallet.
- **RB-RECOVER** — an asset sent straight to the connected wallet's vault
  (ACC-25, ACC-26, ACC-27, NFT-33) is found on the Recover page by its
  contract and, for an NFT, its token id; its standard is the one the
  contract claims, never chosen. The page states the protocol's own
  `untrackedHolding` figure, never a balance difference, and an unread
  figure is said to be unread, never zero. What stops adopting is stated
  in the order the protocol checks it (a retired wallet, a contract
  account, a barred vault, the wallet's own screen, no screen set, the
  pause, a declaration the protocol binds that differs from the app's),
  with each unread fact stated as unread. Adopting names the source,
  shows the declaration word for word, takes a typed CONFIRM, and signs
  the protocol's own EIP-712 type; a source the screen flags or cannot
  answer for is never sent, because sending would bar the vault or revert.
  The protocol's dry run passes for a flagged source (it bars rather than
  reverts), so the app asks the screen itself before the signature and
  again after it, as the last read before sending.
  Disowning asks no declaration, signature or screen and stays open to a
  replaced wallet, a barred vault and a pause. A vault is barred only
  while the screen still flags the source an earlier adoption declared:
  the protocol keeps that record after a de-listing, so the page reads the
  screen for it, states a barred vault's source, says when the bar has
  lifted, and treats an unanswered screen as unread. Both finish cards read `UntrackedAdopted`,
  `VaultBannedFromAdoption` or `UntrackedDisowned` for this account and
  asset. While the protocol is paused the page states the escape route
  (LN-57) and links the Vault page, which carries it.
- **RB-ANALYTICS** — the Analytics page (RW-74, RW-75) is public: it
  needs no wallet, reads through the network's read-only proxy or its
  public endpoint (RB-PUBLIC), and lets the reader pick any network the
  app serves, describing the screen's network until they do. Every figure
  is read from the protocol contract at one block, and the page states
  that block, its age (a block time ahead of the device clock is an
  unknown age, never fresh), and the deployment's first block, where every
  counter starts. Each group of figures stands on its own: a view that
  failed is said to be unread in its place, a rate with nothing to divide
  by (no loan opened, no priced collateral) says there is none yet, and
  zero is shown only where the protocol answered zero. The lifetime totals
  are valued now by the protocol's own rule, so the page lists each asset
  ever lent with its own amounts and value at the same block, and names
  every asset the rule cannot value as left out of the totals. Interest
  counts what borrowers paid: a lender's recovery of collateral after a
  default is not interest, and the page says so. Fees are valued when each
  was collected, with their caveats beside them (an unvaluable fee counts
  as nothing; the day and week windows are a lower bound past the scan
  limit). Every figure is written with its significant digits, so an
  amount under one cent is never shown as 0.00. No default rate is shown:
  the protocol's counter for it also counts loans settled after an
  ordinary repayment (#3616), and the page says so instead. The treasury
  current vault code pays is named and linked, and the fees the protocol
  contract holds are always shown with why (a vault on older code pays its
  own code's treasury, and fees that reached the contract stay there),
  counting only assets of open loans. A treasury that differs from the deployment record is
  flagged. The pause is read at the same block: an unread pause is said,
  never shown as not paused, and under a pause the page says whether
  withdrawals of free holdings have reopened by the escape route, when
  they do, or that none is scheduled, and points to the Vault page for the
  reader's own account. The page says nothing comes from the indexer database, shows
  no price, return, buyback or chart across networks, and states the
  treasury is not invested to earn a return.
- **RB-ANALYTICS-VPFI** — the Analytics page's VPFI section (RW-60) reads
  the token the protocol names (`getVPFIToken`) from the token contract at
  the page's block, and takes which network is VPFI's home from the
  protocol's own flag (`isCanonicalVpfiChain`). Decimals are the token's
  own; unread decimals show base units, never an assumed 18. Only the home
  network shows the cap, what is still mintable under it, the launch mint
  and the minter; every network shows its supply and the token's owner,
  naming the protocol contract or the governance timelock when it is one.
  A change of minter is said to wait out the timelock only when the owner
  is the governance timelock. A bridged network says the cap belongs to
  the home network and never shows a cap of zero; a network with no token
  set says so; an unread fact is said to be unread. A token that differs
  from the deployment record, or a cap that differs from the published
  allocation, is flagged. The record's VPFI address on every served
  network is listed with an explorer link and marked home or moved from
  home. The published allocation is shown as caps on what may be minted,
  the 24% reserve as undecided, the bug bounty as a multisig-held bucket
  for security reports (never insurance), and no price, return or scarcity
  claim is made.
- **RB-ADDRESS-GUARD** — every address a user enters to receive funds or
  control (#3415) goes through one address box. It shows the address in
  full, with the first and last digits set apart and never shortened. It
  refuses a broken checksum, and it refuses, with no override, a look-alike:
  an address whose first three and last three hex digits match one the
  reader already uses (their own wallet, a saved address, a destination, a
  waiting request, a signer, a wallet asked to be one, an approved keeper,
  the network's own keeper)
  while the rest differs. Every box checks against that same one list, read
  from the chain at one block, and lets no address be used until all of it
  has been read: a list it could not read is stated, never treated as
  empty. A first-time address needs an explicit "I checked the full
  address" tick, which editing the address clears. The Protection page (ACC-41) keeps the
  reader's saved addresses, per network and wallet, in this browser only,
  and says so. A wallet joins only after it proves control: the app makes
  an EIP-712 request naming the account, the address, the network and the
  Diamond, with a nonce and a seven-day lifetime, carried as a link to the
  wallet that holds the address. That wallet signs only when it is
  connected as that address on that network; the signed answer comes back
  as a code to paste, checked by the signature (a smart wallet answers
  through ERC-1271) and saved only when it answers that same request. An
  exchange deposit address, which cannot sign, joins unverified under the
  exchange's name, after the reader acknowledges three risks: a wrong
  address loses what is sent, an exchange may not credit a deposit from the
  vault, and an exchange may reassign the address. A payout destination is
  chosen only from the saved addresses. Asking to add one, cancelling a
  request, making a matured one active and removing one are each one signed
  transaction through RB-CONFIDENCE; the review states the address in full,
  its saved name, when it becomes usable or by when it must be applied, the
  payouts a removal cancels, and an exchange address's risks again. The
  page states when protected mode is off and destinations do not apply,
  each request's wait, readiness and lapse by the chain's clock, and the
  at-most-five limit; a lapsed request still holds a waiting place, so it
  can be cancelled as well as asked for again.
  A secondary signer is likewise chosen only from the saved wallets that
  proved control by signing, never an exchange address. Asking a wallet,
  cancelling the request, making it a signer, asking for its removal,
  cancelling or carrying out that removal, and switching the co-sign on or
  off are each one signed transaction through RB-CONFIDENCE; every review
  states what a signer can do (cancel a waiting change, lock the account,
  cancel or co-sign a queued payout, remove a destination, with the other
  signers approve replacing the main wallet) and what it cannot (move
  anything, open a position, add a destination or signer). The page shows
  each asked wallet's acceptance and gives the link it opens to accept
  (`?signer=<account>&chain=<id>`); that page names the account in full and
  offers to accept only to the asked wallet, connected on that network,
  while the request waits. A wallet becomes a signer only once it accepted
  and the delay passed, within one further delay; a lapsed request must be
  cancelled before the wallet is asked again. A removal waits the delay,
  and removing the last signer also stops the co-sign, which the review
  says.
- **RB-OFFERS-MINE** — the Offers page (OFF-46) lists every offer the
  connected wallet created, from the protocol's own per-creator index
  (which keeps a cancelled id), together with every offer whose position
  token it holds now, read in one bulk call with the protocol's own state
  for each, newest first. Filters by state (open, filled, sold, expired,
  cancelled, all) carry each one's count. A request whose collateral sold
  through its parallel listing before any accept opened no loan, so it is
  "sold" with its own note, never counted or described as filled; a list that could not be read to its end says so, and
  nothing missing is reported as none. Each row is matched to the id it was
  asked for, never to the id the view reports: an offer cancelled with
  nothing filled has its record cleared, so the row says the protocol
  cleared its terms and shows only its number and state, never rebuilt
  terms. An offer held by one wallet but created by another says who may
  cancel it and where its return goes. The offer line is one shared helper,
  the same as Home's open offers. Each row opens the offer's own page
  (RB-OFFER-PAGE).
- **RB-OFFER-GATE** — no part of the offer book is read before a wallet
  connects (owner decision 2026-11-09): not the book on Offers, not an
  offer's page, and not the offers or requests Borrow and Lend list for a
  pair; the pair picker shows only once a wallet is connected on a served
  network. Until then each of those pages says to connect a wallet, and a
  wallet on a network the app does not serve is told to switch, with
  nothing read for it on another network.
- **RB-OFFER-BOOK** — the offer book (OFF-39, OFF-40, OFF-43) is on the
  Offers page below the wallet's own offers and is read once a wallet is
  connected (RB-OFFER-GATE): every open offer the index files on the
  screen's network, newest first, a page at a time ("Show older offers"),
  in two tabs (loans of a token, NFT rentals), with a side filter and a
  switch that hides the wallet's own offers. The filters apply to what has been
  read so far, and the count line says how many that is and whether older
  offers remain. The index only names candidates: no row carries an action,
  and each opens the offer's page, which reads the chain. A lapsed offer the
  index still files as open is tagged expired, with anyone allowed to clean
  it up; a refinance request, a loan sale, an offset and an offer whose
  bound position moved are tagged by kind, and a request the index has not
  read as refinance or not says it may be one. A borrower request's
  collateral reads as its range when it has one, and as "at least" its
  floor when the index has not read the ceiling, never as the floor alone;
  an ERC-1155 leg, rented or pledged, states its unit count.
  A row the index returned in
  a shape the app cannot read is counted as unread, never dropped silently;
  a failed read is a degraded-source warning ("nothing here means no
  offers"), and a failed re-read behind a list already shown says the list
  may be out of date. The book refreshes on the index's push signal and on
  a bounded interval while visible (RB-REFRESH). Advanced sorting and the
  remaining filters (asset, duration, amount, liquidity) are later work.
- **RB-OFFER-PAGE** — an offer's page (`/offers/:id`, OFF-41, OFF-45) reads
  it from the chain at one block once a wallet is connected (RB-OFFER-GATE): the stored
  terms, the protocol's state, and the running loan a loan-sale or offset
  offer is tied to. The protocol keeps no count of offers and clears the
  terms of an offer cancelled with nothing filled, so an id with no stored
  terms says exactly that: cancelled, or never posted, and the protocol does
  not say which. The page states the side, the creator, the amount (a range
  when it has one), what is already filled, the collateral asked for or
  pledged (a request's range when it has one, and what of it is already
  committed to loans), the term and when the offer lapses, and what a refinance
  request, loan sale or offset would do. What the reader may do follows
  from that read: take an open loan offer of a token against token
  collateral whole, through the same acceptance flow and Terms gate as
  Borrow and Lend (OFF-50, kept in its own store so a review in flight on
  another page never shows here, and one review at a time); cancel their
  own open offer, or clean up an expired one whoever created it, through
  RB-OFFER-CANCEL; or, for a rental, an NFT-collateral offer, a loan sale or
  an offset, be told it is taken in the current app for now, with a link.
  An ended offer says how it ended and offers nothing. A take, cancel or
  clean-up that is open or in flight keeps its panel, finish card included,
  after its own transaction changes the offer, even when a cancel cleared
  the terms, and a take whose offer the creator cancels under the review
  keeps its panel and its Close. Without a wallet the page asks for one at the action, never
  before reading, and a failed re-read behind terms already shown says the
  terms are the earlier read and may be out of date.
- **RB-OFFER-CANCEL** — cancelling an offer (OFF-48) or cleaning up an
  expired one (OFF-49) is one flow, keyed by the offer, opened from its row.
  The review is read at one block: the offer, the protocol's state for it,
  the loan a sale or offset listing is tied to, the pause and the creator's
  protected mode, then the protocol's dry run. A filled, cancelled or unread
  offer, a pause (or an unread one), a non-creator before expiry, the
  protocol's five-minute cool-down on an unfilled offer (with the time it
  ends, lifting by itself as the chain passes it) or the dry run's refusal
  stops it by name. A row whose cancel is open or in flight stays on screen
  whatever the filter, and even after the refreshed inventory drops it,
  until the finish card is closed. The receipt states what returns, sized from the offer's
  own terms by the facet's own branches (unlent principal, the NFT, unused
  collateral, a rental request's prepay and buffer at its stamped rate), or
  says it cannot be sized (an offer tied to a running loan, a refinance
  request that carries its collateral, a rental request posted before the
  buffer stamp) and leaves the figure to the finish card. It states where
  the return lands: for the creator, its own payout route; for anyone
  cleaning up someone else's offer, the creator's wallet, queue (with their
  secondary signer's approval where required) or vault, named as the
  creator's, never "yours". It also says a filled part stays
  filled, the return leaves the creator's vault, the position token is
  retired, a cancel past the cool-down races an accept and either may win,
  and that no approval is asked. The finish card reads the Diamond's cancel
  event, the routed payout and what the token's own logs moved to the
  creator. A return it could not size is measured in the asset the offer
  itself can return, an ERC-20 or an NFT, and one that moved nothing is
  stated as nothing returned.
- **RB-OFFER-EDIT** — the creator of an open loan offer or request can
  change it in place (#3659): its rate range, its amount range and its token
  collateral, through the protocol's `modifyOffer`, opened from the offer's
  page and kept in its own store keyed by the offer. A refinance request
  changes only its rate; a sale or early-close listing, an offer locked by a
  standing sale order, a rental, an expired or ended offer, another
  wallet's offer and a pause are refused by name, and the term and the
  repayment options are said to stay as posted (to change those, cancel and
  post again). The form starts from the offer as the chain holds it and
  applies the protocol's own shape to the figures that change: a floor
  above zero and not above its ceiling, a rate of at most 100% a year, one
  amount for an all-or-nothing offer, one collateral figure for a lending
  offer, and never below what is filled. The review is read at one block
  and states each figure before and after, the term unchanged, and what
  moves: a raised lending ceiling or request collateral ceiling pulls the
  difference from the wallet into the vault through an exact approval (the
  wallet's balance is checked first), a lowered one returns the difference
  from the vault on the creator's payout route, and a rate change moves
  nothing. It says that the offer cannot be taken for the protocol's
  terms-age wait after the change (read, or said to be unread), that a
  backstop opt-in ends, that filled loans keep their terms, and that a
  full take before the change lands refuses it. The protocol's dry run
  runs before the wallet opens; for a pull the approval does not cover, it
  runs after the approval and before the change, and the receipt says so.
  An approval the change did not use is put back. The finish card checks
  the protocol's record of the new figures against the review and measures
  what left or reached the wallet. The why-match panel's rate gap links to
  this flow filled in with the rate that closes the gap: the bound of the
  reader's range on the counterparty's side moves to their nearest bound.
- **RB-AUTOLEND** — the Lend page asks once how a lend runs (#3624,
  IdleLiquidityMatchingDesign §4a): a one-time offer, or "keep lending when
  repaid", which sets up Auto-lend, the lender's standing intent. Auto-lend is
  the intent everywhere in the app; the old auto-post-on-deposit switch is
  named as unused in the console and is not built on (#3691). The option is
  closed, with the reason, while the protocol is paused or matching or the
  intent switch is off, and when the pair already carries an intent (shown on
  Positions); an unread switch leaves it open and the review reads it again.
  The form parses every figure exactly and checks the term against the
  network's maximum; an end date is a local day, refused before today. The
  review is read at one block and is the protocol's dry run of `setLenderIntent`
  and `fundLenderIntent` batched through the multicall, from the wallet: the
  terms alone while the allowance does not cover the amount, the whole batch
  after an exact approval. It states every bound figure (the smallest loan
  resolved from the network floor, or said to be unread), the first fill
  time after the terms-age wait, and the consequences: nothing promises a
  fill, the collateral is sized at fill prices, repaid money is lent again
  until stopped or the end date, the money stays in the wallet's own vault,
  the end-date copy follows AutoLendLendUntilDesign §3 ("no new loan will be
  agreed to run past" it, never a return date), and pro-rata follows §9. The
  matcher pass's state is disclosed, and so is whether the protocol's keeper
  may roll repaid loans for the wallet (keeper access and the auto-roll
  action): without it repaid money comes back as a claim, and the review says
  so instead of promising relending; with it, the review still says the
  keeper re-lends only a repayment worth a hundred times its fee (and none
  while it cannot price the fee), a skipped one waiting as a claim; a VPFI lend is never rolled, and the
  review says that whatever the keeper settings. The smallest loan defaults
  to a tenth of what can be lent from the start (the funding or the most at
  once, whichever is smaller), and one above the funding is refused, since
  no fill can exceed the money set aside. The review reads the protocol's
  own loan-start bound for the pair (`initRiskBounds`, valued with
  `getNumeraireValue`) and refuses a ceiling above it at today's prices, or
  any setup when the network opens no loan against the collateral; an
  unread bound is stated. A risk-access step a fill would need
  (the level, the illiquid pair consent, the strict acknowledgement) is
  offered before the setup, since the protocol checks it at each fill. A
  failed re-read on Positions is stated beside the figures it kept. The
  terms and the money go in one transaction, so neither lands alone; an
  unused approval is put back. The finish card measures the set and funded
  events and the token's move into the vault. Positions lists each intent
  with its waiting amount, the amount counted against its most at once (each
  loan counts in full until its repayment is claimed or lent again, so it is
  never called "lent now"), and its state; above the cards it reads the
  same fill gates at the same block and says when the network does not fill
  Auto-lend now (paused, switched off, the service paused, or unread) (lending, ended, stopped).
  Each card then offers the steps that fit where its Auto-lend stands: add
  money while it can still lend, take back money not lent while some waits,
  and stop while it runs. Each step has its own review read at one block and
  the protocol's dry run from the wallet, and states the figures it binds and
  its consequences: money added above the most at once waits until loans
  end; nothing promises a fill; a stop ends new loans at once and leaves open
  loans to run, and the money it does not take back stays set aside. Adding
  needs a running Auto-lend that has not ended, neither asset nor the
  protocol paused, and an exact approval put back if the step fails. Taking
  back is capped at the money not lent, stays open while an asset is paused
  but not while the protocol is, and states its route the way a vault
  withdrawal does (paid now, queued behind the protected-mode delay, or held
  in the vault). A stop alone stays open while the protocol is paused; a stop
  that takes the money back goes as one batched transaction, so the
  Auto-lend is never stopped with its take-back failing alone. A stop that
  leaves nothing set aside ends the Auto-lend and the protocol drops it from
  the wallet's list; its finish card stays, saying so, until closed. Each finish
  card measures the step from the transaction's own logs and the token's
  moves. A card also changes the limits, or starts a stopped Auto-lend
  again: the setup's own form opens on the limits recorded now, money may be
  added in the same transaction, and a limit not typed (the most at once, the
  smallest loan, the keeper-only setting) keeps its recorded value. The
  protocol replaces the terms in place, so the review states what that
  resets: the wait before the next loan starts again even for limits kept,
  a priority-routing opt-in is switched off (or that it could not be read),
  loans already made keep their own terms, and a most-at-once at or below
  the amount counted against it makes no new loan until enough loans end.
  A smallest loan above the most at once, or above the money that would
  wait, is refused before the dry run. Like a setup it is new exposure, so
  newer Terms in force are accepted first, through the same prompt.
  A 0% lowest rate is taken, as the protocol takes it, and shown as any
  rate. While the token's decimals are read, or when they cannot be, the
  change says so and can be closed, which keeps the card's other steps.
  Above the cards, Positions states per lending asset how much of the money
  behind Auto-lend is in loans (#3664): the share in loans, the amount in
  loans and the amount waiting in the wallet's own vault, read at the same
  block as the cards. A share is rounded down, never up. Amounts in
  different assets are never added together, since no total across assets
  exists without a price. Waiting money behind a stopped or ended Auto-lend
  is named on its own, as money that will not be lent until it is taken
  back or the Auto-lend starts again. When the wallet has more Auto-lend
  settings than one read lists, the figures say they cover only those listed.
  The figures always say they cover only the listed settings: the protocol
  drops a stopped Auto-lend with nothing left waiting from the wallet's list
  while its loans run on, and no on-chain list of those loans exists, so the
  page names that gap and points to each loan's own page rather than
  presenting a share that silently leaves them out. The figure is what the
  protocol counts against the Auto-lend's limits, not what the wallet owns:
  a loan the lender has sold keeps counting until its repayment is claimed,
  so the page says "counted in loans" and states that a sold loan still
  counts though it is no longer the wallet's.
- **RB-PRICE-GUARD** — the maker's price-move guard (#3358) is shown on the
  page of an open or ended loan offer of a token against token collateral.
  Read at the offer's own block, it states the limit, when it was set, and whether
  the guard would refuse a fill now, and why (its own verdict only, never a
  claim that the offer can be filled): the price moved past the limit
  (by how much), the pair's hourly price checks are missing, the pair is not
  calm, or a price cannot be read. A taker sees the same, so a refusal is
  never a surprise at signing, and a guard that could not be read is said to
  everyone, never shown as no guard. Only the creator of an open offer may set,
  change or remove it, from 0.5% to 50%, through one flow keyed by the offer:
  the review is read at one block (the offer, its guard, the pause), then the
  protocol's dry run, and a non-creator, an ended or NFT offer, a pause, a
  limit out of range, removing a guard that is off and the dry run's refusal
  each stop it by name. The receipt states that a fill is refused while
  either price moved past the limit since the change in either direction, or
  while the pair is not calm against its two last hourly checks; that the
  prices are recorded at the change; that the guard only refuses fills and
  moves nothing; whether the offer has a guard now, as read (never a claimed
  history, and an unread guard said as unread), so a fill can still happen
  until the change lands; and that a change replaces the current guard. The finish card reads the change from the
  transaction's own event. A change open or in flight keeps its panel, finish
  card included, even after a cancel clears the offer's terms. Where the
  network's protocol has no guard yet,
  the creator is told so and nobody else sees a section. A guard can also be
  armed at posting (Advanced, a token against token collateral only): the
  post is then the protocol's batch of the arm and the create, as one
  transaction, and the review's dry run and the write send exactly that
  batch, so its verdict covers the guard. Because that dry run stops at the
  token pull while an approval is owed, both tokens' prices are also read on
  their own, and a pair that cannot be priced is named as a blocker with
  its remedy (post without a guard). The receipt carries the limit as a
  bound row and the guard's consequences; the finish card reads the guard
  from the transaction's event for the offer it created.
- **RB-FROZEN** — money the protocol holds for a wallet the sanctions
  screen flags (LN-53) is stated as "Frozen, awaiting de-listing": locked
  where its loan keeps it, in a vault, not lost, and released once the
  wallet is de-listed. The wallet's standing is read once, from the
  protocol's own views (whether a screen is configured, the screen's answer
  for the wallet, and the registry of wallets confirmed flagged while the
  screen could be read), and is one of four: flagged; an outage, meaning the
  screen cannot be read and the wallet was confirmed flagged before, so a
  payout frozen for it stays locked until the screen answers (release is
  fail-closed), and a payment due to it during the outage is parked too,
  since the protocol keeps treating a registered wallet as flagged; unknown, when the standing could not be read, said and never
  assumed either way; or nothing frozen. An outage alone never freezes
  anyone, so a wallet never confirmed flagged reads as nothing frozen in an
  outage. Claims and the loan's page show a notice for the first three, to
  the wallet itself only. Every claim's rule (RB-ELIG) refuses a flagged
  wallet right after the pause, in these words, and a seller's withdrawal
  also refuses in an outage for a wallet confirmed flagged, as
  `claimAsSeller` checks it; a loan claim's caller check lets an outage
  through, so its dry run decides. A dry run refused for a sanctions reason
  is said in the same words: a party the protocol recorded as frozen on that
  loan side (the app cannot read who, since the protocol keeps no view of
  it), or a release waiting for the screen. On a running loan the page
  states what the loan already paid that is reserved for the lender
  position in the lender vault the loan records, such as a payment made
  while the holder was flagged, until the lender's claim pays it; when that
  amount could not be read it says so, and only a zero read shows nothing. A repaid
  loan whose borrower surplus is still held says that surplus is one of the
  payouts left to collect before it settles (never that collecting it alone
  settles the loan, since the lender's side may be open too), so its status
  reads true. A change to the wallet's
  standing reopens a claim's review. Repayments and close-outs are never
  held for a flagged party; only what it is owed waits. The surfaces never
  promise the other party more than its side recovers: a default or a
  liquidation can recover less than is owed. A standing whose latest read
  failed is unknown, even with an earlier answer in hand.
- **RB-RATE-CHECK** — the rate warning before posting (#3357, OFF-15) sits
  under the rate on both posting forms, a lender's offer and a borrower's
  request. It compares the typed rate with the middle rate of loans that
  started on the same pair and term in the last 30 days, read from the
  index (the lower of the two middles for an even count, so no rate is
  invented). Only agreed rates the index's ledger backs count, and loans a
  lender sale opens are left out, since a sale is not a fresh rate. Loans
  on the pair whose terms the index has not confirmed belong to no term;
  the index counts them and the form states that count beside the
  comparison, so "no confirmed loans" never hides loans of unknown term. More
  than five points either way is a warning that says which way it cuts: a
  lender far under the market or a borrower far over it is the offer taken
  first when rates move; the other way the offer may sit untaken. Within
  five points it is a note with the middle rate and the count. No loans to
  compare, NFT collateral, and an index that cannot be read each say so, so
  a missing comparison never reads as a clean one, and an index answer not
  scoped to the pair and term asked for is refused rather than compared.
  When the read reached its sample cap the note says only the latest loans
  were read. It warns and never blocks: the review still opens. An offer's
  expiry defaults to 7 days; choosing "until taken or cancelled" is
  explicit and shows a note that such an offer keeps its rate as the
  market moves.
- **RB-ASSET-TRUST** — a chosen ERC-20 in the pair picker shows its trust
  tier (#3446, OFF-02, OFF-03), read from the public market rankings the
  keeper fetches once a day from two lists and the index serves
  (`GET /assets/rankings`), matched by contract address on the token's own
  network, never by name or symbol. Where both lists rank it, the better
  rank counts. Blue chip is the top 20 with a price feed the protocol holds
  for that exact address; then the top 100, 200, 300 and 500. When another
  list puts the same symbol at a different address and neither list knows
  both, the token is unverified and both addresses are shown. An unranked
  token whose name or symbol matches a ranked one is a possible copy, with
  the ranked token's address; any other unranked token is used at the
  reader's own risk. A test token the deployment record publishes says so;
  a network with no stored list says a test network's tokens have no
  market value, or on a main network that no ranking is stored. Each tier
  states the date of every list it rests on, and a refresh of either list
  that failed after its date is a warning, so an old list never reads as
  current; a list never stored whose fetch failed is named as left out, so
  a verdict from one list never reads as from two; an index that cannot answer is
  stated with its reason. The lists are named by place, never by provider.
  The tier rule is the app's (the route carries ranks only), and the tier
  is display and warning only: whether the protocol prices and accepts the
  token stays its own answer, shown beside it. The "another token" field
  searches by name or symbol unless the text starts like an address:
  ranked tokens first, best rank first, each with its tier and full
  address (or marked unverified, never with a tier, where the lists
  disagree under the same rule as a chosen token), then suggested tokens that match, with their label; a pick fills
  the address. NFT collections carry no tier yet (#3433).
- **RB-PUBLIC-QUEUE** — on a network that holds a sent transaction in a
  public queue before it is included (Ethereum, BNB Chain, and BNB Testnet
  so it can be seen before mainnet; #3357; Polygon PoS and Polygon Amoy,
  listed before the app serves them, #3445), the review of a write that a
  watcher could act on first says so before the wallet opens: posting,
  taking or cancelling an offer, repaying in full or in part, and adding
  collateral. It names the exposure (anyone watching, bots included, can
  see the transaction and act first, such as taking an offer before its
  cancel lands) and its help says some wallets can send privately, that
  neither the protocol nor the app can choose that route, and that the
  usual route changes only who sees the transaction before it lands. No
  private sending service is named or set by the app. The single-sequencer
  rollups the app serves keep no public queue, so nothing is said there.
  The list of networks is one rule (`publicQueue.ts`), and a test fails if
  a served network is not decided.
- **RB-INBOX** — Alerts (ACC-54) lists the free inbox the protocol's index
  keeps for the connected wallet on its network, newest first, a page at a
  time: loans starting, repaid in part or in full, defaulted or liquidated,
  nearing their due date, entering or leaving grace, and health crossing
  1.5, 1.2 or 1.05; reward entries nearing or past their claim deadline. Each
  row is one outcome sentence with its time and a link to the loan's page
  (which reads the loan from the chain) or to Claims for a reward entry; a
  row is a pointer, never a figure, and it is written as history: it says
  how the loan or entry stood when the row was written, never that the state
  still holds, and the page says to open the loan for where it stands now. A
  reward entry past its claim window says its return has begun, not that it
  is done. An answer for another network or wallet
  is refused, a row whose shape cannot be read is counted and the count
  stated, and a kind the app has no words for is shown and named, so nothing
  is dropped in silence. A row the index wrote when its own check found an
  outcome no event announced says so, with when it was found and that when
  it happened is not known. A failed read is said, never shown as an empty
  inbox. The header carries a bell beside its word, shown while a wallet is
  connected on a served network and the build reads an index, with the
  count of rows the index wrote after the newest one recorded as seen. The
  index counts them over every row by its row id, which only grows in write
  order, so a row stamped with an older block still counts even when it
  sorts below the first page; a count taken from a page is never used. The
  seen record is kept in this browser only and only moves forward; opening
  the page records every row written so far as seen (as a notification
  centre clears its count when opened), states how many were new, and
  marks those it shows as New for the visit. When the latest count failed,
  the bell says the alerts could not be read and shows no count, even with
  an earlier count in hand. Telegram, push, health warnings and payment
  reminders are set up below the inbox (RB-ALERT-CHANNELS).
- **RB-ALERT-CHANNELS** — Alerts › Telegram, push and warnings (ACC-50,
  ACC-52) sets up the alerts that reach a wallet outside the app. Every
  change is a free signature over a plain message that names what it does,
  taken from the one shared source the alert service rebuilds it from; the
  service accepts each signed request once, and a repeat is refused with
  "sign again". A settings save carries only the setting it changes, and an
  absent setting keeps its stored value. The page states in one sentence
  what the service stores (the wallet, the network, the settings and, once
  linked, the Telegram chat id). The service does not report back what it
  holds, so each card states what THIS browser has done, with its time, and
  says a link or setting made on another device may exist. Telegram is
  linked with a one-time code that lasts ten minutes, opened in the bot
  through the service's link when it gives one (a link of any other shape is
  not shown); the link is called proven only once a test alert reaches the
  chat, and a test before the bot has the code says so. Unlinking states the
  scope the service applied: every network for an ordinary wallet, this
  network only for a smart account; a network whose protected mode holds
  the chat names it and says the chat keeps every alert until the delay
  ends, with the time the service gives, or says the delay has not started
  because the chat has not yet been told. Those holds are kept apart from
  the link's state, so a new code or a test alert never erases them; only a
  later unlink answer replaces them (a one-network answer only that
  network's). Push is offered only when the
  service's current answer, read successfully, says it can send now; when
  its answer covers the reminder sender only, the page says warnings may not
  reach push; when it cannot send, push is not offered, the service's
  reason and the sender it concerns are named, a setup reason is said to be
  this deployment's configuration rather than an outage, and an earlier
  switch-on made here is said to stay stored; when the service cannot be
  asked, that is said and push is not offered. Push also needs the channel
  subscription in the wallet's push app, and it stops by unsubscribing
  there, which the page says. Health warnings are always on once a channel
  is set up and have no off switch; the three lines (the service's 1.5, 1.2
  and 1.05 unless changed) are fixed in Basic and editable in Advanced,
  each above the next and the last above 1.0; a warning is not a promise
  that anyone will act. Payment reminders switch off and on. Linking
  Telegram and switching push on ask for the Terms first (ACC-15), and the
  action asked for survives leaving the page mid-acceptance; switching
  anything off never does. A declined signature sends nothing,
  and every refusal has its own words and remedy. A build with no alert
  service says Telegram and push alerts are not set up and sends nothing.
- **RB-PAID-PUSH** — Alerts › Paid push alerts (ACC-53) is the wallet's
  on-chain agreement to pay for push alerts the alert service charges for.
  The card states the fee per loan side the protocol holds on THIS network,
  in VPFI, and that it is taken from free vault VPFI at most once per loan
  side on the first paid push alert, is not refunded once charged, and that
  Telegram is free. Whether the service charges here comes from its push
  status answer; when that answer cannot be read, that is said and agreeing
  is not offered. The stored cap is shown with the contract's own word on
  whether it covers the fee now; the protection is stated against the CAP (a
  fee rise within it is charged without a new agreement), and a cap at the
  protocol's ceiling is said to accept any fee governance can set. Free
  vault VPFI below the fee is warned; an unread figure is "could not be
  read", never zero. Agreeing is offered only where the service charges, at
  or above the fee and within the ceiling, never to a wallet the sanctions
  screen flags; Basic agrees at the fee now, Advanced types a cap. Agreeing
  asks for the Terms first (ACC-15), and reads them again right before the
  wallet opens, so a version published during the review, or a wallet
  switched to, stops it; withdrawing is offered whenever a cap
  is stored, whatever the Terms, a pause or the service say. The review and
  the protocol's dry run come before the wallet, and the fee is read again
  right before it opens (RB-REVIEW). The finish card names the cap the
  transaction's record stores, and says a mined agreement sets the cap only.
  On a deployment without the consent record, nothing is offered and the
  card says whether the deployment can still charge the fee.

- **RB-SETTINGS** — Settings (ACC-06, ACC-13, ACC-14, ACC-15 status,
  ACC-35, ACC-61) is reached from the navigation's foot on every width; it
  holds no money action, so it is not a primary destination. Mode, theme and
  language need no wallet, apply at once and persist in this browser; the
  theme follows the device until chosen and says which it is following; the
  language picker offers the ten languages, says when the one chosen is not
  translated yet and so shows English, and the document's own language
  stays English until it is. For a connected wallet the page shows the
  Terms state on its network: none in force; accepted, with the version and
  the text's fingerprint; or in force and not accepted, which is asked at
  the first action that needs it and never here, while repaying, claiming
  and withdrawing never need it; a read that failed says it could not
  confirm, which is not "not accepted". The fee-discount consent is the same
  setting as on Home (RW-07). The page says what this browser keeps for the
  app, that nothing secret is stored and that this build sends no
  diagnostics.
- **RB-DATA-RIGHTS** — Your data (ACC-55) needs no wallet and no Terms. It
  states what this browser keeps for the app (its own records, the wallet
  connection's items, this tab's items, the site's databases or that they
  cannot be listed, the shared language cookie, and the service worker's
  saved copies of this build's files, counted file by file) and how many
  items an erasure would remove, before the reader confirms. The download carries
  the app's own records only, names the wallet addresses in them, and counts
  without copying the wallet connection's session material. Erasure ends
  every wallet connection first so nothing is written back, then sweeps this
  site's storage, databases, saved-file stores and the shared language
  cookie at every scope (saved files come back as the app is used),
  writes back only the wallet libraries' "disconnected" markers (for every
  connector that was connected or already marked, so the reload's automatic
  reconnection cannot reconnect a wallet that still authorises the site),
  and reloads so each preference visibly resets. Every step reports what it
  removed, kept and could not, each refusal with its reason; nothing is
  claimed that was not measured, and the report survives the reload in that
  tab. When the browser will not keep the report for the reload, the page
  does not reload: it shows the report and says why. The confirmation says what erasure does not reach: the chain, the
  alert service's records, the marketing site and the wallet app.
- **RB-RISK-SETTINGS** — Settings › Risk access (ACC-33) states, for the
  connected wallet on its network and from one block's reads, the level
  that counts in words, and why it differs from the level chosen: a raise
  still in its waiting period, with the time it counts, or new risk terms,
  under which it counts as blue-chip until confirmed. It says whether this
  network enforces levels at all; where it does not, the page and every
  receipt say a change is saved and counts only if the check is switched on.
  Strict mode is stated as on, off, or switched off and still applying until
  a stated time. A level stopped by new risk terms is confirmed in one step
  in either mode; changing the level or strict mode is Advanced. Each change
  is one signed transaction through RB-CONFIDENCE (what counts now and after,
  its reach, when it counts, no funds moved); a level change names the change
  counter and terms version it was read with, so a write from elsewhere or
  new terms refuse it and change nothing. A raise still waiting is never
  offered again; lowering says pairs above the new level close to new offers
  and requests, the wallet's own open ones included, and that open loans are
  not affected; switching strict mode off says it is a check removed and
  when it stops applying. Per-pair agreements and acknowledgements stay in
  the flows that need them (RB-RISK-STEP).
- **RB-APPROVALS** — Settings › Approvals (ACC-32) lists the standing
  approvals the connected wallet gives the protocol on its network: an ERC-20
  allowance (stated as unlimited at half the largest value or above), a
  Permit2 allowance with its expiry where Permit2 is deployed, an operator
  approval over an NFT collection, and a single ERC-721 token's approval.
  No chain read lists every approval a wallet has given, so the page checks
  the suggested assets and every asset the wallet's deposit record, loans,
  offers and standing offers name on this network (a standing offer's lent
  asset and the collateral it asks for), plus any contract the
  reader adds, and says what it checked and that an approval outside that
  set is not found. A record that could not be read to its end, or an asset
  that did not answer, is stated; neither is ever "no approval" (a token the
  wallet owns whose approval did not answer is counted unknown). Each
  approval is withdrawn in one signed transaction through RB-CONFIDENCE (what
  it lets the protocol move now, what still lets it move the asset after, no
  funds moved), read again before the wallet opens and measured at the
  receipt's block. "After" is read with the row at one block: another
  approval of the same asset (the collection's operator approval for one NFT,
  the single-token approvals found for a collection, the Permit2 allowance
  for an ERC-20, the token's own allowance for a Permit2 one) is named as
  staying, one that did not answer makes it unknown, and only when each was
  read and none stands does it say nothing remains; a change in it before
  the signature stops the signature as a change. The receipt
  says that anything relying on it refuses until approved again, and a
  Permit2 withdrawal leaves the token's own approval for Permit2, which other
  apps may use, unchanged.
- **RB-KEEPERS** — Settings › Keepers (ACC-34) shows the wallet's keeper
  settings on its network in one block: the master switch, each approved
  keeper (at most five) and the actions it holds, each action with whose side
  it drives and where it reaches. Everything starts off, and the section
  states that a keeper acts only while access is on and it holds the action,
  that a step on a loan also needs that loan or offer to name the keeper
  while an account action (the signed fill, the auto-roll, the lock) does
  not, and the receipt of a grant that adds an account action says so; that
  a keeper never receives funds and
  cannot claim, withdraw or transfer, that a position follows its current
  holder's settings, and when the protocol has paused every keeper. This
  app's keeper on a network is named only from the deployment record.
  Turning access off and removing a keeper are offered in either mode;
  turning access on, approving a keeper and changing its actions are
  Advanced. Only a change that gives a keeper more (access on, a new keeper,
  an action it did not hold) asks for the Terms where a version is in force;
  taking a permission away never does. Each change is one
  signed transaction through RB-CONFIDENCE, built from settings read when the
  review opens, refused before the wallet where the protocol would refuse it,
  read again before the wallet opens and measured at the receipt's block.
  The protocol's pause closes every change, removing included, and is stated
  rather than offered.
- **RB-INSTALL** — The app is installable (ACC-11): a manifest names it,
  its icons (a maskable one among them) and four shortcuts (Offers,
  Positions, Vault, Alerts). Settings › Install the app is Advanced. It
  offers the browser's own install prompt only where the browser offered
  one, and states the browser's answer; otherwise it says which case this
  is (already installed, an iPhone or iPad with the Share route, or a
  browser that has not offered it), never a button that does nothing. A
  production build ships a service worker written from that build's output:
  it keeps a copy of one of this build's hashed files once the page asks for
  it, answers later requests for that file from the copy, deletes every
  earlier build's store when it takes over, and lets everything else pass
  uncached: a page load, any request to another origin (RPC, Workers), any
  file not on the build's list. A file is kept only when the answer is that
  file (never the host's HTML fallback), and a store that fails to open,
  read or write is a miss, never a failed file. Before registering its own
  worker, each load removes every other worker on this origin, one refusal
  not stopping the rest. The section says what is kept on the device
  and that pages and every figure are always read from the network, and
  states when the browser cannot keep files or refused the worker. Data
  rights count and erase the saved files (RB-DATA-RIGHTS).
- **RB-RENT** — Rent (NFT-02, NFT-03, NFT-04, NFT-38) uses rental words,
  never a loan's. Every rental term is stated as days of use: a pause moves
  only the late-fee and default dates, never the end of the renter's use,
  and the term says so. The Rent page lists the rentals tab of the offer book
  alone, owners' listings first; an empty book on a test network offers the
  faucet. A rental row and an offer page state "no collateral and no ratio",
  never a zero ratio. An owner's listing is rented from its offer page
  through its own review: the up-front total is the daily fee times the term
  plus the buffer, by the protocol's rule on the listing's own figures, and
  the buffer says whether the listing fixed it or today's setting applies.
  The receipt states what the renter gets (the right to use the NFT, which
  stays in the owner's vault), the rent rule, what comes back on a timely
  close, the late fee from the buffer, the grace as today's setting, that a
  rental closes by itself only once every agreed day has been settled
  (which anyone may do, and which returns the buffer to the renter as a
  claim) and otherwise needs the renter's close (RB-RENT-CLOSE) or a
  default, and what a default takes. A listing that fixed no buffer says the protocol applies
  today's setting at the start: the app re-reads it just before sending, a
  change after that is refused under an exact approval and taken under an
  earlier one that covers it, and the outcome states what moved. A wallet short of
  rent plus buffer is told so before any wallet step. The flow is the
  acceptance's (sign the exact terms, approve exactly, dry run, send, put an
  unused approval back), and the outcome is measured: the rental opened,
  the payment into the renter's own vault, and the owner's vault naming the
  renter as the NFT's user (for an ERC-1155, the units rented out grew by
  the rental's quantity). A renter's request is not taken here yet, and
  says where it is.
- **RB-RENT-LIST** — An owner lists an NFT for rent (NFT-01) on the Rent
  page, behind the Terms gate. The form has no collateral or rate fields
  and one daily fee, never a range. The review states that the NFT moves
  from the wallet into the owner's own vault and stays there while the
  listing is open and while it is rented, what a renter pays up front with
  the buffer share the listing fixes at posting, what the owner receives
  (the rent due less the protocol's share, named as today's figure fixed at
  the rental's start) and what a default does; a token the wallet does not
  hold, or too few units, is said before any wallet step. The approval is
  the one ERC-721 token, or for an ERC-1155 the operator approval for this
  listing alone, taken back afterwards whatever happens; the outcome is
  measured (the listing recorded and the NFT in the owner's vault).
  A click on review that cannot go on always says why: a field's own
  error, a failed read of the network's longest term (stated with a
  retry), or that a read the listing needs has not answered yet, in which
  case the click is kept and the review opens by itself once it answers
  (any edit withdraws it).

- **RB-RENT-REQUEST** — A renter posts a request to rent a named NFT
  (NFT-02) on the Rent page, behind the Terms gate, through the same form
  as a listing worded for the renter. Only one of the two forms is open at
  a time, and the rental book steps aside while either is. The review
  states that the rent for the whole term and the buffer move from the
  wallet into the renter's own vault now and stay there while the request
  is open, the buffer share at today's setting (the request keeps the
  setting in force when it lands, and the review states that a change in
  between is refused under an exact approval, taken under an earlier one,
  and stated in the outcome, so neither the buffer nor the total is shown
  as bound), that the term
  runs from when an owner takes it and that taking it starts the rental at
  once with no further step from the renter, and what closing late or a
  default does. A shortfall is said before any wallet step; a token that
  does not exist yet is noted, and a token the wallet already holds is
  refused. The approval is exactly the rent and buffer, put back if the
  request does not go through; the outcome is measured (the request
  recorded and the rent and buffer in the renter's vault).

- **RB-RENT-TAKE** — An owner takes a renter's request (NFT-01 / NFT-02)
  from the request's own page, which names it a renter's request and offers
  "Rent out your NFT", behind the Terms gate. The review states that the NFT
  moves from the wallet into the owner's own vault and stays there until
  the rental ends, who the renter is and that the renter becomes its user
  at once, the term from now, the rent and buffer already in the renter's
  vault with the buffer share the request fixed, what the owner receives
  (the rent less the protocol's share, fixed at this start, paid into the
  owner's vault as each finished day is settled, the rest at close as a
  claim), the three ways a rental ends (every agreed day settled, the
  renter's close, a default) and what a default does; a token the wallet
  does not hold, or too few units, is said before any wallet step. The terms are signed, the approval is the one
  ERC-721 token (or for an ERC-1155 the operator approval for this rental
  alone, taken back afterwards whatever happens), and the acceptance is
  sent only after a dry run with that signature; the outcome is measured
  (the rental, the NFT in the owner's vault, the renter as its user).

- **RB-RENT-CLOSE** — The renter closes a running rental (NFT-05) from its
  position page with "Close the rental"; a rental is never offered a
  repayment, and anyone else reading it is told the three ways it ends.
  The rule is the protocol's: the renter-position holder only, the rental
  running, and not past the end of its grace period. After that the
  review says the rental ends by its remaining days being settled one at
  a time (anyone may) or by a default, whichever comes first, never by a
  default alone. The close is the
  protocol's repayment of a rental, paid from the rent and buffer already
  in the renter's own vault, so the review states that nothing leaves the
  wallet and asks for no approval. It states the rent owed now and at the
  latest moment it reaches, counted by the protocol's own rule from the
  rental as stored (the protocol publishes no figure for it, and the
  review says how it is counted), the days already settled, the late fee
  as the protocol quotes it now and at that moment, what comes back to the
  renter as a claim, what the owner receives (the rent and late fee less
  the protocol's share, as a claim), and that the use ends when the close
  lands. The later moment is not a limit: the close carries no deadline
  or minimum refund, so the review says that a close landing later is
  counted then and can take more. A prepayment that cannot cover the close
  is refused before the wallet opens. One prompt, sent only after a dry
  run; the outcome is measured from the close's own log (the rental's
  status and its rental update revoking the renter, never the owner's
  vault totals, which expired and same-block rentals move) and the
  renter's claim (inside the range the review stated).

- **RB-REWARDS-PROGRAMME** — The Rewards page opens with whether the
  reward programme runs on the wallet's network (RW-43) and the network's
  reward role (RW-44), read from the Diamond at one block: the launch time,
  the resolved role (`getRewardRole`, never inferred from the reporter's
  two raw fields) with the retirement record, the reporter's home network,
  custody activation, the claim horizon and the VPFI a claim may draw now
  (`getRewardReservations`: delivered and recycled, each net of what
  staging records reserved; the delivered figure is the lowest of every
  programme-wide limit a claim checks before it pays fresh VPFI: the fresh
  VPFI held, the delivered allowance it charges (`getDeliveredFreshBound`)
  and the pool's available headroom (`poolAvailable`), so VPFI held beyond
  any of them is never counted as payable, and the card says how much is
  held beside it). These are standing funds only: a mirror's claim can also
  draw on VPFI its home network sent with a particular day's rewards
  (transport epochs), which is held per day and has no programme-wide
  figure, so on a mirror the card says so beside the figure and an empty
  standing figure never reads as nothing to pay; the wallet's own claim
  figure (the claim run in a reverting frame) is what shows what a claim
  pays now. A mirror whose home network cannot be read keeps its
  role and states the missing reading. Every amount is formatted in the VPFI
  token read in the same snapshot. Basic shows one sentence: running only when the
  launch has passed by the read block's own clock, the role pays here and
  something is held to pay; a network with no reward role set says that no
  reward day there can be finalised or claimed yet, whatever else reads
  (`finalizeDay` needs the canonical flag); otherwise running with
  nothing held (a home network), running on a
  mirror with no standing VPFI while VPFI sent for a day can still pay, no start date, a stated start, or left the reward network
  (detached: nothing new becomes claimable). A deciding fact that is unread
  makes the sentence unknown, never running, never zero. A global pause is
  stated by name with what stays open (RB-SWITCH class 2), and an unread
  pause is stated too. Advanced lists every fact; a fact the contracts do
  not route says so rather than "could not be read". Whether the daily
  close runs is not read (the keeper posture, RW-78, is blocked) and the
  card says so instead of implying it. Rewards are rebates on the wallet's
  own use, never yield (RL-6).

- **RB-REWARDS-WAIT** — A reward claim that cannot run now says why, by
  name (RW-28). The reason is the claim's own preview refusal; what a
  waiting day waits on is read at the preview's own block, so both describe
  one chain state. A day waiting for its global figures (the known-global
  flag the claim checks, never a zero total) states, on a home network,
  the finalisation's own readiness answer
  (`isDayReadyToFinalize`: no listed report, reports within their grace
  time, an unusable expected-source list, or ready to run), on a mirror
  whether the home network's figures arrived (`getBroadcastV2Applied`), and
  on a detached network that nothing new becomes claimable there, and on a
  network with no reward role set that no day can be finalised there until
  one is set (in both, no step anyone may run clears it, so none is
  offered). A
  day waiting for funding states whether the home network priced it here,
  whether this network's report was sent, and the parts landed, the new and
  the recycled VPFI each against its own declared whole, since the day opens
  only once both are whole and an excess in one never covers the other
  (`getDayDeliveryState`, `getDayDeliveryParts`). The report
  is named only for an armed day (from `getGovernorCommitState`'s arming
  day on): an unarmed day is funded without it and its report cannot be
  sent, and an unread arming day is stated as unread; a day whose
  parts declared different wholes is disclosed as one that cannot be
  repaired and can be closed unpaid after a waiting period. Every waiting reason ends with: later days
  wait behind it, no step of the wallet's own clears it, and anyone may run
  the step that does. A funding refusal is named with the protocol's own
  figures: the pool of new VPFI paid out with no recycled part in the claim
  (it does not lift; recycled VPFI still pays later rewards), pool or
  recycled VPFI reserved for pending settlements (needed against free), or
  the fresh backing short (needed against available). The global pause is named with what stays
  open (RB-SWITCH class 2), as the claim's own refusal measured it. Any
  fact that does not answer is stated as unread, never guessed.
- **RB-REWARDS-VENUE** — A reward claim names where it delivers, and the
  receipt binds it (RW-26). The venue is always passed explicitly, never
  the protocol's `Default`, so the destination never depends on something
  the receipt does not show. It starts on the protocol's own default rule:
  the vault for a person's own account (no code, or exactly an EIP-7702
  delegation designator, as `LibAccountShape.isEoaStyle` reads it), the
  wallet for a contract account. An account whose shape is not read yet
  starts on the vault, which takes a claim from every kind of account and
  falls back to the wallet when it cannot. Advanced offers the choice
  before the review; the vault option says it is not a lockup. A separate
  tier note follows the network's VPFI role, read through `readVpfiHome`:
  on VPFI's home network vault VPFI counts toward the fee-discount tier and
  wallet VPFI does not; on a mirror network the tier comes from the home
  network, so neither choice changes it there; unread, it says so. The
  re-check simulates the chosen venue;
  the preview runs with the vault whichever is chosen, since the venue
  changes only where a payment lands, never its amount. The outcome is
  measured where the VPFI actually arrived. Protected mode sends every
  reward claim to the vault whatever venue is passed, so while the mode is
  on, or cannot be read, the claim names the vault, its line says
  withdrawals wait the account's delay (when on), and Advanced offers no
  choice but says why; the re-check reads the mode again and re-shows the
  review when the destination changed. Claim everything keeps the vault for
  its reward legs and says so on its own receipt.
- **RB-REWARDS-LIFETIME** — What a wallet has claimed over its lifetime
  on a network, and the part delivered to its vault (RW-31), comes from the
  index (`GET /rewards/claimed`), never from a client-side event scan. It
  counts every claim paid to the wallet, held releases included, whichever
  venue each chose; the vault part is what `RewardDeliveredToVault`
  recorded, so a vault credit that fell back to the wallet is not in it.
  Each claim counts on the UTC day it was paid (the claim day), never the
  reward day. The figures are stated with the moment the index has recorded
  every claim up to; while it has none, or is still replaying the chain's
  history, the line says the total is not known yet, and an index that
  cannot answer is stated as such, never as zero. A confirmed action of the
  wallet's own re-reads it at once; a figure kept after a failed refresh is
  said to be from an earlier read.
- **RB-REWARDS-VPFI** — The Rewards page (RW-01, RW-02, RW-04, RW-05,
  RW-06, RW-07) shows the wallet's rewards through the shared claim widget,
  its VPFI in its own vault and the fee-discount consent. On a network with
  no VPFI token set it says so and offers no deposit or withdrawal. Otherwise
  it reads, at one block, the VPFI in the wallet, counted in the vault (what
  the tier reads), free to withdraw, held, and any VPFI sitting in the vault
  uncounted (sent there directly, never raising the tier, with the way to
  adopt it from Vault; when that figure cannot be read the panel says so
  rather than showing nothing, which would read as none). VPFI in the vault
  is not collateral. Deposit and
  withdrawal use the vault's own generic deposit and withdrawal for this one
  token, not the VPFI-only entries: those count VPFI for the tier just the
  same, and the generic withdrawal also has the escape route while the
  protocol is paused, which the VPFI-only one has not. A deposit is behind
  the Terms gate; a withdrawal never is. Each receipt adds the tier's side:
  deposited VPFI counts toward the tier under the holding rules and pledges
  nothing; a withdrawal works the tier out again from what stays counted,
  and taking the counted VPFI to zero restarts the holding time; whether the
  consent is on, off or unread. A protected account's withdrawal is only
  queued: the protocol lowers the counted VPFI when the payout is released,
  never when it is queued, and a cancelled one never lowers it. So its
  receipt puts each tier effect on that release, and when the route is
  unread it names neither. The tier copy follows the contract's three
  gates (a minimum continuous holding, a recency-weighted average, a clamp
  to the lowest tier held over the current holding) and names no fixed
  window for the average. Only VPFI in the vault on VPFI's home network
  (the protocol's own flag) sets the tier; other networks apply a copy of
  the tier worked out there. Away from it the panel says so, and the
  receipts say a move there changes no tier instead of the tier effects;
  when the flag is unread they say that. No VPFI pause exists apart from the protocol's,
  so only that one is named. Nothing on the page buys, sells, prices or
  stakes VPFI, and its copy follows RL-6.
- **RB-REWARDS-TIER** — The Rewards page's tier card and tier table (RW-08,
  RW-09, RW-10), shown on a network with VPFI set up. The card states the
  tier and discount the protocol's own fee path applies now
  (`getEffectiveDiscount`), never one worked out by the app: none while the
  consent is off, with the tier that would apply with it on (or that it
  could not be read); on VPFI's home
  network, with one line naming the holding rule that holds the effective
  tier below what the counted VPFI alone would give (no holding recorded,
  the minimum holding period with its end, the weighted average's tier, or
  the lowest tier in the look-back); elsewhere, the copy sent from the home
  network, or that none applies when none was sent or it lapsed. The rule
  comes from the protocol's own explanation (`explainTier`, #3459), read at
  the same block, and is used only when it resolves the tier the fee path
  applies; unread or different, the card says why could not be read and
  names no rule. Advanced shows, on the home network, each rule's figure
  for the wallet and this network's settings for the rules
  (`getTwaConfig`), the average's window and the look-back stated as two
  separate lengths. The table is shown on the home network
  only, where tiers are set: for each tier, its VPFI band with the
  protocol's exact boundaries (tiers 1 to 3 start at their figure, tier 4
  above its own, every digit shown), its discount after the 50% cap, and
  the loan initiation fee and the fee on interest with that discount,
  computed exactly from the live settings read at one block. Copy follows
  RL-6.
- **RB-REWARDS-ELSEWHERE** — The wallet's tier on the protocol's other
  networks (RW-11, RW-13, RW-14), from the protocol's own status
  (`getTierPushStatus`, #1277) read at one block with the tier applied now
  and the messenger's fee quote for each owed network. Since #1277 the
  protocol pays for a message only when it lowers what another network
  grants; a raise, a first discount or a new tier table goes out only with
  a paid send. So this section is shown in Basic as well, a departure from
  the matrix's Advanced mode (the matrix rows predate #1277): a user whose
  tier rose must act, or their other networks keep the older copy. On VPFI's
  home network it states the tier recorded for sending, says when it differs
  from the tier applied now (the recorded figure capped at 50% before
  comparing), and offers the update (`pokeMyTier`, gas only) only where
  this Diamond routes it; the tier table's version has no reader, so the
  update stays offered when the two match and the copy says a version
  change cannot be seen here. The update and the send are gated on their
  own routes: where the update is not routed and the record differs, the
  section says only a VPFI deposit or withdrawal records the tier now and
  that a send waits until the record matches. It lists
  each network the protocol sends to with what this network last sent it
  (whether it arrived and applies there is read on that network, and the
  section says so; a copy there lapses at the end carried in the message
  or earlier at that network's own maximum age, 60 days unless it set
  another) and whether it is current, owed a lower tier the
  protocol sends at its own cost, or owed one that goes only with a paid
  send. A lane counts as sent only from its send time: one settled without
  a message (its record grants no discount, so its record number moves and
  nothing goes) is shown as nothing sent and nothing owed, never as a sent
  tier 0. Every discount shown is capped at 50%, as the fee path applies it.
  A review whose record moved, or that has nothing left to send, is closed
  to signing rather than refreshed in place. The paid send
  (`deliverTierPush`) is offered only once the record matches the tier now
  and every owed network's fee is quoted; its value is the sum of every owed
  network's quote plus 20%, because the protocol spends the value on owed
  networks in its own order, and the receipt states that each fee pays one
  message, is not refunded once sent, and that the unspent value comes back
  in the same transaction. Because the networks share one value, a fee
  that rises after review is met from the margin first by earlier
  networks, so a later one can stay owed; the copy says so rather than
  promising every network goes. The send is re-read and dry-run first; the
  outcome is measured per network from the status at the receipt's block,
  and the fees paid from the `ProtocolTierBroadcastSent` events the wallet's
  value funded; a network counts as sent only from such an event, and one
  whose record number moved without one is reported as settled with
  nothing sent. The status lists no network alike when no messenger is
  set, when the messenger's list refuses and when it is empty, so the
  section reads the messenger and its list directly and says which; a list
  that could not be read is stated as unknown, never as no network. With
  no network listed, nothing is recorded or sent, so no action is offered. A
  home network whose Diamond does not route the status says the section
  cannot read or send the tier there, rather than hiding it, since the
  vault card points to it. Away from the home network the
  section says a higher tier is sent from there. Copy follows RL-6.
- **RB-REWARDS-SIGN** — Signing instead of approving a VPFI deposit (RW-03).
  The deposit review offers "Sign instead of approve" only when the asset
  is this network's VPFI, Permit2 has code at its canonical address, and the
  wallet's own approval for Permit2 over VPFI already covers the amount,
  all read at the review's block. The app never asks for that approval
  itself: it is open-ended and shared with other apps, which is the
  opposite of the exact one-off approval it would replace. The classic
  approval of exactly the amount stays the default and is always
  available; Advanced says which condition is missing when signing is not
  offered. The wallet signs one `PermitTransferFrom` for exactly the
  amount, with the Diamond as the only spender, a nonce checked unused
  against Permit2's bitmap and a deadline 30 minutes from the latest block;
  the receipt states what the signature allows, that only a transaction
  this wallet sends can use it, and when it lapses. The signed call is
  dry-run before it is sent, and the outcome is measured from the entry's
  own `VPFIDepositedToVault` event and the token transfer into the vault.
  The same Terms gate, pause, sanctions and protected-mode statements apply
  as on the approval route.

- **RB-DESK-LADDER** — The rate desk's market list and rate ladder
  (OFF-73), read from the index once a wallet is connected on a served
  network, as the offer book is. A market is one lending token against one
  collateral token for one term, both legs fungible, as the index groups
  the open book; the list states each side's count and best rate, says
  when the index listed only its deepest markets, and counts rows it could
  not read. One completeness note stands above every view: the index lags
  the chain, and its market counts include signed orders, which the desk
  does not list yet; where a market's count differs from what its ladder
  lists, the ladder states both numbers. The ladder reads the market's own
  open offers a bounded number of pages deep and says when the market held
  more. A lender's offer stands at its lowest accepted rate and a
  borrower's request at its highest, the rate each side is held to when the
  other takes it. Each rate step states how many offers stand at it and
  their open amounts added up, as depth: every offer is still taken on its
  own, so a step's total is never offered as one amount. Expired offers,
  sale and early-close vehicles, offers bound to a loan position that
  moved, offers with nothing left open and offers on other terms are left
  out and counted by reason. The middle rate is worked out from the best
  two rates and labelled so; a crossed ladder is stated, never acted on.
  Every offer opens its own page, which reads it from the chain before
  anything is offered. A failed read is a degraded-source warning pointing
  to the guided pages, never an empty desk.
- **RB-ORIENTATION** — A Basic reader on an Advanced page (ACC-07) sees a
  card on top of it saying what the page is, linking the guided pages that
  do the same job, and offering the switch to Advanced. It is never shown
  in Advanced mode, hides for good per page once dismissed (for the visit
  where browser storage is blocked), and hides nothing on the page under
  it. A page shows the card once its own entry names what it is and its
  guided equivalent.
- **RB-TERMS-AGE** — An offer or request whose terms were set or
  changed too recently to be filled (#3443) is refused in its review with
  the protocol's own figures: how long terms must stand, and how long was
  left at the block the review read (the offer's terms time, the minimum
  age and the block's time, read at one block). No step to sign is shown
  while it stands; the review reads the chain each block, so the refusal
  lifts by itself. When the figures cannot be read, or nothing was left at
  that block, the refusal still says it lifts within seconds.
- **RB-DESK-TAPE** — Below a market's ladder (OFF-75) the desk shows the
  viewer's own offers on it, the market's recent loans and the rates loans
  were agreed at over time, all from the index. An own offer states how
  much was taken against the most it can lend or borrow and how much is
  open, as the index last recorded it, and opens its own page. A fill is a
  loan's terms as agreed when it opened (its rate and amount at opening),
  never the live terms that repayment or an extension rewrite; an amount
  the index cannot confirm is stated as not confirmed, not guessed. A loan
  belongs to a market only where the index places it, and the pair's loans
  it places nowhere are counted beside the tape and the chart, never filed
  under a term. The tape says when the market has none and when it has
  older loans than it shows, with the last fill's rate and age on top. The
  chart is a stepped line of each period's last agreed rate, joined only
  across periods that follow one another, so a period with no loan is a
  gap, never interpolated; a shaded bar spans each period's low and high;
  the ladder's middle rate is a labelled reference; no change figure is
  shown. Every figure is also in a table, and hover or focus shows a
  period's figures. The period choice lives in the page address. A failed
  read is a degraded-source warning, never an empty tape or chart.
- **RB-DESK-HISTORY** — Below a market's activity (OFF-76) the desk shows
  the viewer's live loans in that market and its desk history. The live
  loans come from the viewer's own chain read of its positions, the same
  inventory Positions reads, never from the index: each states the side
  held, the amount and rate, and its health reading (or that there is
  none), and opens the loan's page, where the protocol's verdict decides
  what can be done. The section carries that read's own age, source and
  refresh, never the index's freshness. A read that did not complete says
  a loan may be missing. The history is the index's append-only record of the loans the
  wallet has held a side of, token loans against token collateral only,
  any status, newest participation first, a page at a time. A row names
  its market by the term agreed at opening, only where the index confirms
  it, and otherwise says the agreed term is not confirmed; never the live
  term an extension rewrites. Its status is
  labelled as the index's record, which can trail the chain, and each row
  opens the loan's page, which reads the chain. An older page is offered
  only when the index returned a row past the current one, never on a
  full page alone; a row the reader refuses is counted, never dropped
  silently. A failed read is a degraded-source warning, never an empty
  history.
- **RB-DESK-TICKET** — Below a market's ladder (OFF-74) the desk offers an
  order ticket: an exact-rate offer or request on that market, typed in one
  compact form. The market fixes the lending token, the collateral token
  and the term; the ticket adds the side, the amount, the collateral, the
  rate, how long it stays open and how matches may fill it. The rate is
  one exact rate and is labelled so, never as a lowest or highest: a match
  needs the other side's rate range to include it. A partial or
  immediate-or-cancel ticket also takes the smallest single fill, below the
  whole amount: a match fills only between an offer's smallest and largest
  amount, so a fill mode that promises parts must post a range, never one
  size that only ever fills whole. Everything else is the guided flows'
  default and is stated on the ticket in words, never implied: full-term
  interest, no partial repayment, interest paid at repayment, no rate
  range, no collateral range, no fee tariff, no price guard. Only the FIRST
  thing that stops the ticket is shown, beneath the action, in a fixed
  order: the wallet, the network, the market, the reads the ticket needs,
  the term, then each field in the order it is typed. "Fill to balance"
  types the wallet's whole balance of the token posting locks, exactly,
  every digit. Fees are stated at today's list rates, and a figure that
  could not be read is said to be unread. The mode sent is the mode
  shown: a ticket is posted on the chain unless the reader chooses to sign
  it instead (RB-DESK-SIGN), and each choice says in words where the stake
  waits and who pays gas. A posted ticket's review, consent, dry run and risk
  warning are the guided flows' own (RB-REVIEW), never a second copy, and
  the Terms are accepted before that review opens. A ticket's typed state
  and consent are kept per market, so a market change never carries one
  across.
- **RB-DESK-SIGNED** — On a market's desk (OFF-61) the viewer's own gasless
  signed orders are listed from the offer book read scoped to the viewer as
  signer, so other makers' depth never pushes one out. Each row is kept only
  when its hash is the order's own and it names this viewer and this
  market; a row the app cannot read so is counted and said, and a list the
  book cut short is said. Before any cancel is offered the panel states
  that nothing is set aside for a signed order and that the cancel on the
  chain is the only way to stop one: taking it off the book alone would
  not, since anyone holding the signature can still fill it. Each order's
  standing is read from the chain at one block, because the book can lag
  both ways: used (its fill has reached its ceiling: filled, or cancelled,
  one mark for both), its nonce cancelled, lapsed on the chain's clock,
  partly filled (a match took a slice; the rest stays fillable), or open. Each row states both
  ends of every range the order allows. When the latest standing read
  failed, the last good standings are shown with a notice that they may be
  stale and no cancel is offered. A cancel is offered only
  on an order that can still be filled (open or partly filled), and on a nonce when the book lists two or more open
  orders under it. The review says what the cancel does, that it moves
  nothing and returns nothing because nothing was held, that a fill already
  sent can land first, what a fill would have drawn from the viewer's own
  vault (one order only; for a partly filled order, the share filled and
  only what the rest could still draw), and, for a nonce, that it also stops orders under
  that nonce this page does not list. The protocol's own dry run runs
  before the wallet opens, a pause or an unread standing blocks the send,
  and the outcome is measured from the transaction's own cancel event,
  never assumed from its inclusion. One cancel is open at a time, and its
  finish card stays on screen when the book drops the order. An order the
  book holds out of the shared book while it re-checks it after the chain
  replaced recent blocks is marked so on its row. Its standing still comes
  from the chain, and only a fresh standing that can still be filled adds
  that anyone holding the signature can fill it and that its cancel stays
  offered.
- **RB-DESK-BOOK-SIGNED** — On a market's desk (OFF-60) every maker's
  gasless signed orders are listed from the offer book's market read, apart
  from the ladder of posted offers, which says where they are. Lenders'
  orders run from the lowest rate, borrowers' from the highest (the higher
  of a borrower's two rates), the book's own order kept between equal
  rates. A row is kept only when its hash is the order's own, it names
  this market and it carries a readable signature; anything else is counted
  and said, and a list the book cut to its best-priced rows is said. Each
  row names its maker (the viewer's own as theirs), states both ends of
  every range and when it lapses, and shows where the chain stands on it,
  read at one block by the same rule as the viewer's own orders
  (RB-DESK-SIGNED); a partly filled order says what is left. Because a
  signed order sets nothing aside, each order that can still be filled
  states what its maker's vault holds free of the stake, read from the
  protocol at that block, against what a fill of the rest would draw:
  enough, short (a fill now would fail), or unread. The section says that
  one maker's orders share one vault and are each weighed alone. While the
  book holds orders out for a re-check after the chain replaced recent
  blocks, the section says how many, so a shorter list is never read as
  the whole book; a count the app cannot read is said as unknown.
- **RB-DESK-FILL** — An open signed order someone else signed is filled
  whole from its row on the desk (OFF-60). The fill opens the same
  acceptance review as a stored offer (RB-ACCEPT), but its figures come
  from the protocol's preview of the signed fill, never from the order as
  the book lists it: the review names the maker and the order's hash, what
  the fill takes from the maker's vault against what that vault holds free,
  and that a fill takes the whole order in one transaction, so a fill that
  loses a race opens no loan and puts back any approval it made. Any
  refusal the preview reports, the maker's vault short among them, is
  stated by name and blocks consent and the send. The Terms the taker
  signs are keyed to the order's hash. The risk-access check is read with
  the review from the protocol's own preview of the signed fill (#3577),
  which reports the maker's block and the taker's apart: the maker's is
  stated and blocks consent with no step offered, since nothing the taker
  does clears it; the taker's offers the step that clears it, for the pair
  the preview names, before anything is signed, as a stored offer's review
  does. Where that preview cannot be read (a deployment without it, or a
  failed read), the review says the dry run after signing makes the check
  instead; a refusal there sends
  nothing, puts back any approval, and offers the step that clears it for
  the order's pair where the flow stopped, which returns to a fresh review
  of the same order. The step is offered only when the refusal, decoded
  from its own bytes, names the taker's wallet; one naming the maker says
  no step of the taker's can clear it, and an unreadable one offers none. The finish card reads the
  loan from the fill's own log; a transaction with no such log says no loan
  opened. A partly matched order is not offered (a fill takes the whole
  order), nor the viewer's own, and Terms not yet accepted are accepted
  first (OFF-35).
- **RB-DESK-MATCH** — Under a market's ladder (OFF-63) the desk shows a
  match band. While the two sides overlap (the highest borrower rate at or
  above the lowest lender rate), the best-priced pairs whose rate ranges
  meet by the protocol's own rule (the higher floor at or below the lower
  ceiling), at most twelve, never a pair from one wallet and never a pair
  holding an offer the viewer posted, are asked of
  the protocol's own match preview as the viewer would send the match, at
  one block; where the sides overlap but no ranges meet, the band says
  nothing can be matched. Matching one's own offer would make the viewer
  the lender or the borrower with its own funds in the loan, which the
  gas-only receipt below does not describe, so such a pair is never offered:
  the band says when it left one out, and a review left open for a pair the
  connected wallet now holds an offer in is closed with that reason. The band offers only a pair the preview
  confirms, the first in price order, and names it, the loan amount, the
  middle of the rates both accept, the collateral the borrower
  locks and the term. When the best-priced pair is not the one offered, its
  refusal is stated; when no pair checked can be matched, the best-priced
  pair's refusal is the band. The matching switch is read on its own: with
  it off (or unread) the band says so instead of disappearing. The
  sender's share is stated as an upper bound, the matcher's part of the
  full initiation fee, because the borrower's fee discount is settled only
  at the match; the band also says whose matching capacity a match counts
  against (the sender's own) or that no limit is in force. The review says
  the loan belongs to the two who posted the offers, the sender pays only
  the gas and takes no side, the share is paid only if the match lands,
  and someone else may match or take either offer first: if that uses an
  offer up the match fails and moves nothing, and if part is left the
  match can open a smaller loan and pay a smaller share. It is re-read
  each block and dry-run before the wallet opens. The outcome is measured
  from the transaction's logs: the match of this pair by this sender, and
  the share as the vault's own outflow record of the incentive kind, from
  the lender's vault in the lending token, to the sender's wallet or its
  vault under protected mode. Refunds and the loan amount are other kinds
  of outflow, so they are never counted as the share.
- **RB-DESK-SIGN** — The ticket (OFF-59) may sign a new order instead of
  posting it: no gas, nothing set aside, listed on the offer book, and the
  stake drawn from the signer's own vault when someone fills it. The app
  signs only an order a fill can draw in one piece: token legs on both
  sides, one size, all or none (a ranged or partial order could be filled
  in slices by a match), no fee tariff and no price guard. A signed order
  must lapse: "until taken or cancelled" is refused, because only a cancel
  on the chain would ever stop it, and its signature lapses with it. The
  order and its nonce are built once, when the review opens, and the
  receipt and the signature both read that one order: what the reader
  reviews is what the wallet signs. The review states the order, when it
  lapses, that it fills whole, that nothing is set aside now, what a fill
  draws from the signer's own vault, and what the vault holds free of that
  token now, read from the protocol; a shortfall is named with the amount
  to add, never a block, since a fill draws on the vault as it stands
  then. It also states that the protocol checks the order only at a fill,
  that the cancel on the chain is the only way to stop it, and that the
  signature binds this network and this deployment. One consent to the
  Risk Disclosures and Terms, one wallet signature, then one send to the
  offer book. The book's answer is stated as it came: listed (or already
  listed), refused with the book's own reason, or unknown. A refusal of
  the order drops the signature: it either fails checks an earlier send
  would have failed too or says the order can no longer be filled. A
  refusal of the request (rate limited, timed out) proves nothing about an
  earlier send whose answer was lost, so it reads as unknown. An unknown
  answer keeps the signed order on this device with a way to send it
  again, because the book lists an order once. The signed order and the
  flow's step (the wallet asked, its refusal, the book asked, its answer)
  are kept above the router, so a reader who leaves the page mid-flow finds
  the same step on return, with no second signature or edit offered while
  the first may still complete. A listed order shows under the
  viewer's signed orders (RB-DESK-SIGNED).
- **RB-PRORATA-TERM** — Where a lending offer or a borrow request
  chooses pro-rata interest (#3615), the form says what that does to the
  term as soon as it is chosen, and the review says it again. A lender is
  told that the term it sets is the longest it lends for: a match can pair
  its offer with a pro-rata request for that term or a shorter one, and
  that loan runs, and earns interest, only for the borrower's term, while a
  borrower who takes the offer directly gets the whole term. A borrower is
  told that a match can also pair its request with a longer pro-rata
  lender offer, and that its loan always runs for exactly the term it
  asked for. Full-term interest keeps the terms equal, so nothing is added
  for it. No figure changes: the review's interest figures are for the
  offer's own term.
- **RB-TAKE-NOW** — Before a new lending offer or borrow request is
  posted (#3622 B1), the page looks through the other side's open offers it
  has already read for the pair. An offer is shown first only when a direct
  accept of it stays inside every limit the reader is about to post: the
  same pair (both legs tokens) and the same term in days, the same interest
  mode, partial repayment and interest schedule, no prepay listing, no
  refinance and no linked loan, the accepted amount within the reader's
  amount range, a rate no worse than the reader's, and collateral no worse
  than the reader's for that amount. It must also be open and takeable by
  this wallet as it stands. A draft that opts into the Full fee tariff is
  never offered a take, because a direct accept here never opts into it,
  and neither is a draft that arms a price-move guard, because a direct
  accept carries no guard.
  Each fitting offer (at most three, in the list's own order) is shown as
  the offer list shows it, with its own take button, which opens the
  ordinary accept review on that offer's own terms. Beside it the page says
  that posting waits for a taker or, while matching is on, a match with an offer whose rate range includes the reader's rate, which
  lends at that rate (a match lends at the midpoint of where the two rate
  ranges overlap, and a draft posts one rate). If the latest re-read of the
  offers failed, the step says the list is from the read before. "Post anyway" opens the post
  review the reader asked for, and "Back to the form" keeps what was typed.
  Nothing is taken or posted from this step without a press. An offer that
  stops fitting while the reader decides is dropped, and the step says so.
- **RB-WHY-MATCH** — The page of an open token-for-token offer the reader
  posted (not a sale or early-close vehicle, not a refinance request) says
  why it is not matching (#3623). The index ranks the other side's open
  offers on the same two assets, closest rate range first, then closest
  term (`/offers/:id/nearest`); it leaves out lapsed offers, the vehicles and
  the reader's own wallet, and counts every one it could rank. The page reads
  up to five of them from the chain at one block and asks the protocol's own
  match preview for each pair, with the reader's wallet as the one who would
  send it. It then states one thing: that no open offer stands on the other
  side; that matching is off on the network (or could not be read); that a
  pair would match now, naming the offer and the rate the match would lend
  at, and that anyone may send it; or the closest open counterparty's first
  refusal. A refusal on rate gives both rates from the two offers' own terms
  (the counterparty's best for the reader and the reader's own nearest
  bound), a refusal on term gives both terms (a pro-rata lender's term is
  "up to"), a refusal on lifecycle terms names the first option that
  differs (interest mode, partial repayment, prepay listing, the interest
  schedule), and any other refusal is given in the preview's own words. The
  count of open offers on the other side is shown, and the closest offers,
  each with its verdict, sit behind a tap. The page never promises a match,
  and says that another taker can reach an offer first. A rate gap links to
  the offer's change filled in with the rate that closes it (RB-OFFER-EDIT);
  a term or option gap says those stay as posted, so closing it means
  cancelling and posting again; any other gap links to the change unfilled.
  A failed index read says the closest offers are unknown, never that
  there are none; an index that does not list the offer as open yet says it
  may be catching up. The Offers list links each open token-for-token offer
  the reader created to its page with one line, "Why isn’t it matching?".
- **RB-KEY-RISKS** — What can go wrong is said plainly, once with the
  Terms and once in every review that opens a loan or a rental (#3661). The
  Terms prompt shows the short key-risk list above the accept step: funds
  can be lost and nothing is insured or reversible; what a lender receives
  when a borrower does not repay; what a borrower can lose; that the
  software, price feeds, tokens and networks can fail; that only the user
  controls their wallet; and that nothing here is financial advice. Every
  review that opens a loan (taking an offer, posting an offer or a request,
  filling or signing a signed order) or a rental carries ONE "If things go
  wrong" line for its side and for how that loan settles: by a sale of the
  collateral when both legs are liquid, in kind when either leg is
  illiquid, and stated without a settlement for a posted offer or request
  or a signed order, which fill later: the protocol classes both legs again
  at fill and keeps those classes on the loan. The line links to the risk page, which
  is public, needs no wallet, is linked from the footer, and adds a
  pegged token losing its value, a late or wrong price feed, tax and local
  rules, and the services run by others. No extra signature is asked per
  loan: the signed review carries the line. The list is part of the Terms
  text from version 2, so accepting that version records it, and a change to
  the list is a new version that every wallet accepts again.
- **RB-WALLET-KEYS** — The platform creates and holds no wallets (owner
  decision 2026-11-15, #3662 parked), so the app says what a visitor needs
  before anything connects (#3671). The wallet picker and Home, while no
  wallet is connected, state that a self-custody wallet is needed, that the
  platform never holds its keys and cannot recover them, and that losing the
  keys loses access to the funds, linked to a public key-safety page. That
  page needs no wallet, is linked from the footer, explains a recovery
  phrase and how to keep it, and names no wallet brand. The connect button
  is never disabled and reads "Connecting…" only while an earlier session
  resumes: a connect the picker started (a phone connection prepares its
  link as the picker opens) can stay pending after the picker closes, and
  must never leave the visitor with a button that cannot be pressed.
- **RB-TERMS-CONNECT** — Connect opens the wallet picker directly.
  Owner decision recorded for PR #4681 (2026-12-17), superseding the
  pre-Connect display in ProjectDetailsREADME.md lines 401–403 for Alpha05:
  “show the risks and terms only after connecting to the wallet if not agreed
  already, not every time while clicking the connect button.”
  Opening the site or the picker does not imply agreement. Once connected,
  the app checks the wallet’s acceptance on its current network. A current
  wallet or a network without Terms in force needs no review. When the
  wallet needs to accept and has an unconfirmed delegation, show the
  wallet check first in the same dialog. Confirming the delegate saves a
  browser preference for that wallet and network. It never signs or
  accepts Terms. Allow cancellation at either step. In the Terms step,
  show the version, fingerprint, pinned link,
  privacy notice, key risks and network fee together in the review for
  the wallet’s own `acceptTerms` transaction. The
  platform and its keeper never record an acceptance for a wallet. Until the
  acceptance is read back from the chain, every page but the public ones
  shows a hold in place of its body: checking, unreadable with a retry (never
  "accepted"), or not accepted with three choices: accept, only close out
  what the wallet has, or disconnect. The close-out choice is the exception
  the Terms never take away (design section 3.2): repay, close, add
  collateral, claim, withdraw and cancel stay open with a standing notice,
  and every action that takes on a position keeps its own Terms gate, as the
  contract does. A wallet short of gas for the fee is told the fee it needs
  and what it holds before it tries.
  Each network keeps two numbers, the latest version and the minimum that
  still counts, and the protocol's own verdict decides whether a wallet is
  current; the app never recomputes it. After a small update a current
  wallet sees a quiet line and may accept the new text; it is never asked.
  During the notice of a material change, the review shows the date, and a
  current wallet sees what stops on that date unless it accepts, with a
  "Remind me later" that changes nothing before it; a wallet accepting in
  that window accepts both versions in one transaction. The other networks
  where the wallet is current, has not accepted the change and has an open
  offer or an active Auto-lend are walked one at a time (switch, accept
  there, next), each read from that network alone, its standing now and
  the announced status shown apart. The step says that loans set to extend
  and standing instructions are not checked there.
- **RB-ACTIVITY** — The Activity page (#3677) reads one wallet's history
  from the index's own wallet filter, never by paging the whole network's feed
  and keeping the rows that look like the wallet's. The index answers with the
  events on any loan the wallet ever held a position in and the events that
  name it by the shared participant rule, and says when its record of the
  second part is still being filled from older history: the page then says
  older activity may be missing and never claims the list is complete. Events
  of one transaction are one line, led by the event that says what happened
  (a loan's start before the accept or match that opened it), with the rest
  listed under it. The wallet a line names is the one the shared actor rule
  files the event under, said as "recorded for", never as its sender. Every kind the index can file for a wallet
  has words (a test holds the catalog to the shared rule's kinds); a kind
  without words is named, never hidden. A kind whose meaning turns on a
  yes/no its event states (a step that worked or failed, a permission or
  consent given or withdrawn, a setting on or off, a claim paid in full or
  not, a withdrawal paid or queued) reads it from the event and says which,
  or that it was not recorded; no line asserts one direction for both, and a
  test holds every such kind of the contract's events to a decision. The
  index reads a wallet's page, and its repaired endings, from that wallet's
  own rows, so its cost follows the wallet's history, not the network's. An amount is shown only when the
  index recorded one, otherwise the line says none was recorded, and a
  multi-copy token's unrecorded quantity is said, never read as one; events in
  blocks not yet final are marked so, with no time; a loan whose ending a
  check found says what was and was not seen, and when those endings could
  not be read the page says some may be missing and claims no end; a failed
  read is never shown
  as an empty history, and unreadable rows are counted.

## 3. Companion specifications

### 3.1 Deployment and service capabilities

A capability service, read by every route, publishes per chain: the Diamond
and its routed selectors, the satellite addresses, listing and executor
availability, alert channel coverage, keeper posture per pass (from the
permissionless-steps ledger and a keeper health endpoint, with "unknown" as
the default when neither answers), provenance (build commit, deploy record)
and an expiry. A route that needs a capability the service reports absent or
unknown says so on the surface and withholds the signing step; it never
guesses.

### 3.2 Frontend architecture and acceptance criteria

Domain boundaries follow the matrix: account, offers, loan, exits, nft,
rewards. Shared modules ship before any route: the capability service,
identity-scoped reads (every answer bound to the connected identity and the
chain), the eligibility module (RB-ELIG, RB-SWITCH), transaction tracking
(submitted, mined, measured outcome, partial success), the claim and payout
model (RB-CLAIM), the help panel and copy tiers (RB-TIERS, RB-HELP), the
receipt and finish card (RB-CONFIDENCE). Scenario tests every route must
pass: stale world data with a fresh own state; a wallet change mid-flow; a
partial batch success; an unavailable indexer, proxy or capability service;
each switch class in RB-SWITCH; a review left open past a change in
economics. Deployment acceptance: the page-integrity policy of RB-INTEGRITY
is verified report-only on a deployed build of the new app (a review of that
build fails on any report outside the list) and enforced before the domain
switches.

## 4. Page map

| Page | Basic capabilities | Advanced capabilities |
| --- | --- | --- |
| Home | what needs you now, your money at a glance (four totals), a short positions list with See all, first-run cards | per-asset totals behind each figure (RB-GLANCE) |
| Borrow, Lend, Rent | guided flows, review, finish | ranges, fill modes, cadence, keeper flags, tariff |
| Positions, Position | list with quick actions; one loan, action-first; add or take back collateral; consequences of holds and races; every exit named with its cost, whether it is open and why not (the protocol's verdict), a lender's leave-it-alone statement first, an unavailable exit explained rather than hidden | the exit and settlement tools themselves (sale, listing, preclose, refinance, offset, handover, swap-to-repay), automation, liquidation routes, accounting detail |
| Claims | the canonical claim list, Claim everything, seller claims (settled funds owed to the wallet, collected one by one), an extension reserve once nothing can draw it | reserve funding and detail, payout queue detail |
| Offers | my offers and the book | signed orders (Desk) |
| Vault | holdings, deposit, withdraw, untracked, safety card | protection detail (Protection page) |
| Rewards | VPFI deposit and withdraw, discount consent, expiry warnings, held-reward recovery, claim | tier mechanics, day cycle, recycling detail |
| Alerts, Settings, Help, Verifier, Activity | all | — |
| Protection, Desk, Console, Recover, Analytics (public, Advanced navigation) | — | all |

### RB-GLANCE — Home is the dashboard (#4521)

Home is the user's dashboard, in this order: "What needs you now" first,
then "Your money at a glance", then a short list of positions (five loans,
counted as loans, not offer groups, with a link to see all on Positions), then the rest as before. The glance
holds four figures, each one total in the numeraire: Free in your vault (what may be withdrawn now, per asset, VLT-011
and VLT-013), Lent out (principal outstanding on the lender positions the
wallet holds), Borrowed (owed now: principal plus interest to date, the
protocol's own repayment amount) and Ready to claim (the RB-CLAIM-WITHDRAW
total). Assets are valued by the protocol's own rule, debt rounded up and
assets rounded down. The prices and the borrowed amounts are read at one
stated block and time; the balances come from each page's own latest read,
and the as-of line says they can be a few blocks apart. An NFT collection
whose tokens the vault's record does not list is named in Free in your
vault as held with no price and not counted, never left out. An asset with
no price is never counted as zero: the figure reads "plus N assets with no price" and lists
them; a figure whose every asset is unpriced reads "no price"; a figure
any part of which could not be read reads "not read", never zero, and so
does a figure whose last refresh failed (a cached answer is never shown
beside fresher prices as if current). A payout whose amount is not known
yet (a lender claim on a loan in fallback, whose claim runs a match first)
is not counted, and Ready to claim says how many there are. Each
figure links to where it is acted on: Vault, Positions filtered to lending
or borrowing, or Claims. Vault, Claims and Home read through the same shared
hooks, so the three cannot disagree.

Advanced adds the per-asset amounts behind each figure. The amount out per
lending setting and the export link (#4103) are planned and not yet built.
Charts, percentages, rankings and nudges stay off Home: it states facts and
the user decides.

Two presentation departures from the current-app specification, each with its
reason (RB-PRECEDENCE): Activity is Basic, where the current app lists
activity history under Advanced, because a user's own history of fund
movements is RB-FUNDS transparency, not an optimisation; the Offer Book is
in Basic navigation, where the current app keeps it out while still showing
a plain newest-first book in Basic, because RB-MODE derives navigation from
the capabilities a page holds and that book is one. The Analytics view and
the Console render fully without a wallet, are reachable by direct link, and
are never withheld by the Terms prompt or by a connected wallet.

## 5. Delivery

- `apps/alpha05` is a new workspace package with its own hosting and domain
  until parity; `apps/app` keeps serving. The custom domain switches when
  every `approved` row has parity, every `blocked` row is disclosed, every
  `divergence` row has a disposition that is not an unresolved release
  blocker (RB-STATUS), the page-integrity policy is enforced on the
  deployment (RB-INTEGRITY), and the e2e suite passes against the new app; then `apps/app` is retired.
  Rollback is the domain pointing back at `apps/app`, which stays deployed
  until one clean week after the switch.
- The shared modules of §3.2 ship first, with the design system (shell, help
  panel, receipt, action list, form fields, step nav, freshness stamp), the
  wallet-first transport and the word-budget guard.
- Then one PR per route, in this order: Home, Borrow, Lend, Positions,
  Position, Claims, Vault, Offers, Alerts, Settings; then Rent, Rewards,
  Protection, Desk, Console, Recover, Analytics, Verifier, Activity, Help.
  Each PR carries its matrix rows with their status, its e2e spec and
  coverage row, its live review on the deployed testnet, and its user-guide
  section (Basic and Advanced) on the marketing site, because the help
  panel deep-links those sections. A delivery ledger keyed by matrix row id
  records acceptance criteria, shared dependency, guide anchor, evidence and
  blockers.
- Gaps the matrix found (spec features with no contract entry point, user
  entry points no spec covers) are issues, not app workarounds.
- Deployments: a mainnet gets one fresh deploy and every later change is an
  in-place facet refresh or an upgrade of the per-user vault implementation
  (owner decision 2026-11-05), so a chain has one Diamond for its life and
  no user ever has to reach a retired deployment. The app therefore binds
  to one Diamond per chain, re-reads the routed selectors after a refresh
  (and the vault version a user's vault reports) and names what changed
  instead of failing on a missing function (matrix row ACC-65). Testnets
  are reset by fresh deploys, which carry no position or balance over from
  the retired Diamond; retired testnet Diamonds are hidden.
  What makes the one-Diamond rule hold (the enforcement, not the intent):
  every post-launch contract change must keep the storage layout
  append-only (the storage-layout guard refuses a refresh otherwise), must
  refresh each refresh-together family whole, must keep the routed
  selectors and events the app and indexer already consume (a retired
  selector is removed by an explicit cut and announced, never left routed
  to old code), and must preserve every open position and claim as it
  stands, and must keep every routed function's argument and return
  encoding and every event's meaning unchanged (a selector that survives
  while its returned tuple changes would make an older app or indexer
  decode plausible but wrong fee or balance fields; the pre-deploy ABI
  drift check compares the compiled ABIs against the ones the apps and the
  keeper carry, and a change it flags ships only as a coordinated,
  versioned app, indexer and keeper release that lands before the refresh);
  a change that cannot meet those five is not a mainnet change, and the
  refresh gate fails it rather than the app working around it.

## Spec review 2026-11-05

Every behavioural statement in §2 to §5 was checked against
`docs/FunctionalSpecs/` (ProjectDetailsREADME canonical; TokenomicsTechSpec,
KeeperOperations and VaultOperations for their domains; Alpha02ConnectedApp
and WebsiteReadme binding on behaviour and funds safety). One line per change;
PD = ProjectDetailsREADME.md, A02 = Alpha02ConnectedApp.md, VO =
VaultOperations.md, WR = WebsiteReadme.md, KO = KeeperOperations.md, by line.

- Header: matrix size corrected from 388 to 390 rows (owner decision log,
  third-round totals); version to v2.3.
- RB-TIERS: added two Tier A items, the unpriced-side default statement (A02
  L4228-4230) and what a listing does to the counterparty (PD L2704).
- RB-ACTION: added the lender's leave-it-alone-first statement, cost before
  the tool, a closed exit explained and never hidden, no remedy the session
  cannot offer (PD L2704).
- RB-ELIG: the lender's direct instant-exit sale is refused while their
  listing stands (PD L2702); the accepted-sale hold is sourced to A02
  L4969-4999 (behavioural, binding under RB-PRECEDENCE) because PD L2702
  completes a listed sale in the acceptance transaction and PD L1100 names
  the accepted-sale state only for the default; a protected-account lock's scope (VO L68-71); the Terms gate's
  exceptions (VO L131-134; A02 L2950-2951); an unobtainable verdict
  withholds the action, an unfamiliar refusal is a refusal, an earliest
  lift time is stated as time alone (PD L2704; A02 L1600-1603).
- RB-SWITCH 1a: the app's own operational switch over position-opening
  flows added, with its "existing positions unaffected" statement (A02
  L3395-3403).
- RB-SWITCH 1b: the posture must be stated in every case including "not
  currently known", never by silence (PD L1225); consent revocation while a
  feature is off now applies to 1a and 1b alike (PD L1225).
- RB-SWITCH 2: corrected. The protocol pause stops claims and withdrawals as
  well as new positions, liquidations, defaults and keeper settlement, and
  leaves full repayment, partial repayment and adding collateral open, with
  pause credit on every open loan's deadlines (PD L3154); the exceptions
  are the three-day escape withdrawal and queued protected payouts (PD
  L3105; VO L112-115), expired-listing teardown (PD L2708) and
  notification-fee consent (PD L2974); a preview under pause reports the
  pause alone (PD L2702). The "Tier-2 close-outs" phrase was the sanctions
  wind-down set, not a pause rule, and is removed.
- RB-SWITCH 4: wording from the keeper global pause (PD L1228) and "the
  keeper is a convenience service" (KO L38); the code identifier in the
  examples column replaced with plain words.
- RB-REVIEW: the platform's own first refusal, never reworded; an
  unrecognised refusal stops the action; a measured figure only when
  supplied; identity change clears answers and holds signing; no silent
  retry after submission (A02 L331-339, L1591-1607).
- RB-CONFIDENCE: the fixable-items eligibility checklist with named
  shortfalls (A02 L4219-4227); exact receipt amounts and typed amounts
  sent as typed (A02 L1494-1530); wallet-confirmation count, order and
  narration (A02 L1582-1586).
- RB-CLICKS: signature approval only on live preconditions with the classic
  path as fallback (A02 L1588-1590); approval put back best effort after a
  late check, failure said (A02 L4590-4595); approval resets named
  honestly (A02 L1587).
- RB-MODE: mode persists, orientation for a Basic user on an Advanced
  route (A02 L28-31); the one labelled switch-to-Advanced action, never a
  side effect (A02 L4596-4600); lender exits are not an advanced topic (PD
  L2704).
- RB-CLAIM: "the free VPFI opt-in" restated as free vault VPFI, opt-in and
  off by default with its reason (A02 L2966-2970); per-payout include or
  exclude, offered only when every amount is known, bounded with a second
  batch, sanctions posture, skipped payouts stay listed (A02 L2971-2982);
  rewards residual and re-claim (PD L1924).
- RB-RAILS World: freshness restated from the specification (ingest per
  chain on the current rotation, A02 L372-373; push rail reports its own
  freshness, A02 L1447-1449; half-hour stale notice, A02 L402-406; degraded
  warning never an empty list, A02 L380-381); the "chain webhook" and
  "cron backstop" wording came from implementation knowledge, not a spec.
- RB-RAILS Own: provider failover and a user-supplied endpoint where the
  credential policy permits (WR L1240-1243; the provider order is this
  design's, the specs set none); per-block refresh for money-gating reads,
  own actions refresh every tab, list-row actions re-checked at the click
  (A02 L1470-1479).
- RB-RAILS text: unknown times shown as unknown (A02 L382-387); honest
  empty states (A02 L4231-4233; VO L123-124); configuration snapshot with
  the chain as fallback, signing reads live (A02 L1459-1462).
- RB-A11Y: accessibility marked as this design's own commitment (no spec
  statement found); navigation and recovery behaviours (A02 L33-45); the
  Display Language rules (A02 L3404-3431).
- RB-FUNDS: a payment counts only when all of it arrived, so the finish
  card states what arrived (PD L486-487).
- RB-INTEGRITY and §3.2: aligned to A02 L293-325 (chain endpoints rather
  than a single proxy; the build writes the list and stops if it cannot
  name an endpoint; a text-to-code dependency is a finding; reported
  requests are still made; the review is of the deployed build; the
  documentation says "not yet enforced" until then; no protection claimed
  against a compromised deployment).
- Named rules: RB-REFRESH alias carries the per-block and every-tab rules
  (A02 L1470-1479).
- §4 Position: taking back excess collateral is Basic (A02 L2036-2039);
  exits named with cost and availability in Basic, tools Advanced (PD
  L2704). Claims: seller claims and a drained reserve's withdrawal are
  settled funds owed to the wallet (A02 L2938-2951, L2957-2964) and so
  Basic under RB-MODE. Footnote: Activity Basic and the Offer Book in
  Basic navigation stated as presentation departures with reasons (A02
  L26-28, L1624-1625, L1641-1643); public surfaces never withheld (A02
  L56-63).
- §5: later mainnet changes are facet refreshes and vault implementation
  upgrades (owner decision 2026-11-05; VO L116-119 for the vault pin and
  upgrade rule); the hosting term replaced by a vendor-neutral word; testnet
  sentence restated (VO L146-148).
- Checked and left unchanged: RB-HELP (no tooltips, A02 L1763-1765);
  RB-SWITCH 1b auto-extend and auto-refinance (PD L1217, L1225, L3781);
  RB-SWITCH 3 (PD L448, L1221, L1992-1997); RB-ELIG listing hold set (PD
  L2728); RB-VISIBLE and RB-PUBLIC (A02 L47-63, L2820-2823; WR L1240).
